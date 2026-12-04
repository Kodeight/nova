import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, X } from 'lucide-react';
import { apiFetch, ensureFreshAccessToken } from '../lib/authClient';
import type { MessageItem } from '../types';

export type VoiceOrbState = 'idle' | 'connecting' | 'listening' | 'processing' | 'speaking' | 'interrupted';

interface VoiceModeOverlayProps {
  open: boolean;
  conversationId: string | null;
  voiceName: string;
  onClose: () => void;
  onTurnPersisted: (payload: {
    conversationId: string;
    userMessage: MessageItem | null;
    assistantMessage: MessageItem | null;
  }) => void;
}

function pcmFloat32ToBase64(float32: Float32Array): string {
  const len = float32.length;
  const int16 = new Int16Array(len);
  for (let i = 0; i < len; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const bytes = new Uint8Array(int16.buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64PcmToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(new ArrayBuffer(int16.length * 4));
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }
  return float32;
}

export const VoiceModeOverlay: React.FC<VoiceModeOverlayProps> = ({
  open,
  conversationId,
  voiceName,
  onClose,
  onTurnPersisted,
}) => {
  const [orbState, setOrbState] = useState<VoiceOrbState>('connecting');
  const [muted, setMuted] = useState(false);
  const [userTranscript, setUserTranscript] = useState('');
  const [assistantTranscript, setAssistantTranscript] = useState('');
  const [statusError, setStatusError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const fallbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const fallbackAbortRef = useRef<AbortController | null>(null);
  const fallbackModeRef = useRef(false);
  const activeConvRef = useRef<string | null>(conversationId);

  const mutedRef = useRef(false);
  const orbStateRef = useRef<VoiceOrbState>('connecting');
  const inputEnergyRef = useRef(0);
  const outputEnergyRef = useRef(0);
  const speakResetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    activeConvRef.current = conversationId;
  }, [conversationId]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    orbStateRef.current = orbState;
  }, [orbState]);

  const stopOutputPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // Ignore already stopped nodes
      }
    }
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextPlayTimeRef.current = outputCtxRef.current.currentTime;
    }
    if (fallbackAudioRef.current) {
      fallbackAudioRef.current.pause();
      fallbackAudioRef.current = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    outputEnergyRef.current = 0;
  }, []);

  const cleanupSession = useCallback(() => {
    fallbackModeRef.current = false;
    if (speakResetTimerRef.current) {
      window.clearTimeout(speakResetTimerRef.current);
      speakResetTimerRef.current = null;
    }
    fallbackAbortRef.current?.abort();
    fallbackAbortRef.current = null;
    try {
      recognitionRef.current?.stop();
    } catch {
      // Ignore
    }
    recognitionRef.current = null;
    stopOutputPlayback();
    try {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'stop' }));
      }
      wsRef.current?.close();
    } catch {
      // Ignore close error
    }
    wsRef.current = null;

    try {
      processorRef.current?.disconnect();
    } catch {
      // Ignore
    }
    processorRef.current = null;

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => undefined);
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => undefined);
      outputCtxRef.current = null;
    }
  }, [stopOutputPlayback]);

  // Connect microphone + WebSocket session when overlay opens
  useEffect(() => {
    if (!open) {
      cleanupSession();
      setUserTranscript('');
      setAssistantTranscript('');
      setStatusError(null);
      setOrbState('idle');
      return;
    }

    let cancelled = false;
    setOrbState('connecting');
    setStatusError(null);
    setUserTranscript('');
    setAssistantTranscript('');

    async function startLive() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Microphone access is not supported in this browser context.');
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;

        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const inputCtx = new AudioCtx({ sampleRate: 16000 });
        const outputCtx = new AudioCtx({ sampleRate: 24000 });
        await inputCtx.resume().catch(() => undefined);
        await outputCtx.resume().catch(() => undefined);
        inputCtxRef.current = inputCtx;
        outputCtxRef.current = outputCtx;
        nextPlayTimeRef.current = outputCtx.currentTime;

        const freshToken = await ensureFreshAccessToken();
        if (cancelled) return;

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const params = new URLSearchParams();
        if (freshToken) params.set('token', freshToken);
        if (conversationId) params.set('conversationId', conversationId);
        if (voiceName) params.set('voice', voiceName);

        const ws = new WebSocket(`${protocol}//${window.location.host}/ws/live?${params.toString()}`);
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (cancelled) return;
          try {
            const msg = JSON.parse(event.data) as {
              type: string;
              text?: string;
              data?: string;
              message?: string;
              conversationId?: string;
              userMessage?: MessageItem | null;
              assistantMessage?: MessageItem | null;
            };

            if (msg.type === 'ready') {
              setOrbState('listening');
            } else if (msg.type === 'inputTranscript' && msg.text !== undefined) {
              setUserTranscript(msg.text);
              if (orbStateRef.current !== 'speaking') {
                setOrbState('listening');
              }
            } else if (msg.type === 'outputTranscript' && msg.text !== undefined) {
              setAssistantTranscript(msg.text);
            } else if (msg.type === 'audio' && msg.data && outputCtxRef.current) {
              const float32 = base64PcmToFloat32(msg.data);
              // Compute RMS for orb animation
              let sum = 0;
              for (let i = 0; i < float32.length; i += 4) {
                sum += float32[i] * float32[i];
              }
              const rms = Math.sqrt(sum / Math.max(1, Math.floor(float32.length / 4)));
              outputEnergyRef.current = Math.min(1, rms * 3.8);

              const ctx = outputCtxRef.current;
              const buffer = ctx.createBuffer(1, float32.length, 24000);
              buffer.copyToChannel(float32, 0);
              const source = ctx.createBufferSource();
              source.buffer = buffer;
              source.connect(ctx.destination);

              const startAt = Math.max(ctx.currentTime + 0.015, nextPlayTimeRef.current);
              source.start(startAt);
              nextPlayTimeRef.current = startAt + buffer.duration;
              activeSourcesRef.current.add(source);

              source.onended = () => {
                activeSourcesRef.current.delete(source);
                if (activeSourcesRef.current.size === 0) {
                  outputEnergyRef.current = 0;
                }
              };

              setOrbState('speaking');
              if (speakResetTimerRef.current) {
                window.clearTimeout(speakResetTimerRef.current);
              }
              const msUntilDone = Math.max(300, (nextPlayTimeRef.current - ctx.currentTime) * 1000 + 250);
              speakResetTimerRef.current = window.setTimeout(() => {
                if (activeSourcesRef.current.size === 0 && !cancelled) {
                  setOrbState('listening');
                }
              }, msUntilDone);
            } else if (msg.type === 'interrupted') {
              stopOutputPlayback();
              setOrbState('interrupted');
              window.setTimeout(() => {
                if (!cancelled) setOrbState('listening');
              }, 350);
            } else if (msg.type === 'turnComplete') {
              if (msg.conversationId) {
                onTurnPersisted({
                  conversationId: msg.conversationId,
                  userMessage: msg.userMessage ?? null,
                  assistantMessage: msg.assistantMessage ?? null,
                });
              }
            } else if (msg.type === 'error') {
              const startedFallback = activateBrowserVoiceFallback();
              if (!startedFallback) {
                setStatusError('Real-time voice is temporarily unavailable.');
                setOrbState('idle');
              }
            }
          } catch {
            // Ignore malformed socket message
          }
        };

        const activateBrowserVoiceFallback = (): boolean => {
          if (fallbackModeRef.current || cancelled) return true;
          const SpeechRec =
            (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
              .SpeechRecognition ||
            (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

          if (!SpeechRec) return false;

          fallbackModeRef.current = true;
          setStatusError(null);
          setOrbState('listening');

          const rec = new SpeechRec() as {
            continuous: boolean;
            interimResults: boolean;
            lang: string;
            onresult: (ev: {
              resultIndex: number;
              results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
            }) => void;
            onerror: () => void;
            onend: () => void;
            start: () => void;
            stop: () => void;
          };
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = 'en-US';
          recognitionRef.current = rec;

          rec.onresult = async (ev) => {
            if (cancelled || mutedRef.current) return;
            let interim = '';
            let finalText = '';
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
              const res = ev.results[i];
              if (res.isFinal) finalText += res[0].transcript;
              else interim += res[0].transcript;
            }
            const combined = (finalText || interim).trim();
            if (combined) {
              setUserTranscript(combined);
              if (orbStateRef.current === 'speaking') {
                stopOutputPlayback();
                fallbackAbortRef.current?.abort();
                setOrbState('interrupted');
              }
            }

            if (finalText.trim()) {
              const spokenPrompt = finalText.trim();
              setOrbState('processing');
              setAssistantTranscript('');
              const abort = new AbortController();
              fallbackAbortRef.current = abort;

              try {
                const res = await apiFetch('/api/chat/stream', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                  },
                  signal: abort.signal,
                  body: JSON.stringify({
                    conversationId: activeConvRef.current,
                    content: spokenPrompt,
                  }),
                });
                if (!res.ok || !res.body) throw new Error('Stream failed');

                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buf = '';
                let reply = '';
                while (true) {
                  const { value, done } = await reader.read();
                  if (done) break;
                  buf += decoder.decode(value, { stream: true });
                  const chunks = buf.split('\n\n');
                  buf = chunks.pop() ?? '';
                  for (const c of chunks) {
                    const line = c.trim();
                    if (!line.startsWith('data:')) continue;
                    try {
                      const p = JSON.parse(line.slice(5).trim()) as {
                        type: string;
                        text?: string;
                        conversationId?: string;
                        userMessage?: MessageItem | null;
                        assistantMessage?: MessageItem | null;
                      };
                      if (p.type === 'init' && p.conversationId) {
                        activeConvRef.current = p.conversationId;
                      } else if (p.type === 'retry_reset') {
                        reply = '';
                        setAssistantTranscript('');
                      } else if (p.type === 'delta' && p.text) {
                        reply += p.text;
                        setAssistantTranscript(reply);
                      } else if (p.type === 'done' && activeConvRef.current) {
                        onTurnPersisted({
                          conversationId: activeConvRef.current,
                          userMessage: p.userMessage ?? null,
                          assistantMessage: p.assistantMessage ?? null,
                        });
                      }
                    } catch {
                      // Ignore
                    }
                  }
                }

                if (reply.trim() && !cancelled) {
                  setOrbState('speaking');
                  outputEnergyRef.current = 0.45;
                  if ('speechSynthesis' in window) {
                    const utter = new SpeechSynthesisUtterance(reply.replace(/[#*`]/g, ''));
                    utter.onend = () => {
                      outputEnergyRef.current = 0;
                      if (!cancelled) setOrbState('listening');
                    };
                    utter.onerror = () => {
                      outputEnergyRef.current = 0;
                      if (!cancelled) setOrbState('listening');
                    };
                    window.speechSynthesis.speak(utter);
                  } else {
                    outputEnergyRef.current = 0;
                    setOrbState('listening');
                  }
                } else if (!cancelled) {
                  setOrbState('listening');
                }
              } catch {
                if (!cancelled) setOrbState('listening');
              }
            }
          };

          rec.onerror = () => {
            if (!cancelled && fallbackModeRef.current) {
              setOrbState('listening');
            }
          };
          rec.onend = () => {
            if (!cancelled && fallbackModeRef.current) {
              try {
                rec.start();
              } catch {
                // Ignore restart collision
              }
            }
          };
          try {
            rec.start();
          } catch {
            return false;
          }
          return true;
        };

        ws.onerror = () => {
          if (!cancelled && !fallbackModeRef.current) {
            const started = activateBrowserVoiceFallback();
            if (!started) {
              setStatusError('Unable to reach live voice right now.');
              setOrbState('idle');
            }
          }
        };

        ws.onclose = () => {
          if (!cancelled && !fallbackModeRef.current && orbStateRef.current !== 'idle') {
            const started = activateBrowserVoiceFallback();
            if (!started) {
              setOrbState('idle');
            }
          }
        };

        // Start 16kHz PCM audio streaming
        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        // Keep muted gain node to prevent mic echo into speakers
        const silentGain = inputCtx.createGain();
        silentGain.gain.value = 0;
        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(inputCtx.destination);

        processor.onaudioprocess = (e) => {
          if (cancelled) return;
          const samples = e.inputBuffer.getChannelData(0);

          // Real mic RMS level for orb
          let sum = 0;
          for (let i = 0; i < samples.length; i += 8) {
            sum += samples[i] * samples[i];
          }
          const rms = Math.sqrt(sum / Math.max(1, Math.floor(samples.length / 8)));
          inputEnergyRef.current = mutedRef.current ? 0 : Math.min(1, rms * 4.5);

          if (mutedRef.current) return;
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            const base64 = pcmFloat32ToBase64(samples);
            wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
          }
        };
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'Microphone permission denied or unavailable.';
          setStatusError(msg);
          setOrbState('idle');
        }
      }
    }

    startLive();

    return () => {
      cancelled = true;
      cleanupSession();
    };
  }, [open, conversationId, voiceName, cleanupSession, stopOutputPlayback, onTurnPersisted]);

  // Animated Canvas Voice Orb (organic fluid blue energy)
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let animId = 0;
    let phase = 0;
    let smoothedEnergy = 0.08;

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = 300;
      if (canvas.width !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, size, size);

      const state = orbStateRef.current;
      const targetEnergy =
        state === 'speaking'
          ? Math.max(0.28, outputEnergyRef.current)
          : state === 'listening'
            ? Math.max(0.12, inputEnergyRef.current)
            : state === 'processing' || state === 'connecting'
              ? 0.22
              : state === 'interrupted'
                ? 0.35
                : 0.05;

      smoothedEnergy += (targetEnergy - smoothedEnergy) * 0.14;
      phase += prefersReducedMotion ? 0.006 : state === 'speaking' ? 0.045 : 0.024;

      const cx = size / 2;
      const cy = size / 2;
      const baseRadius = 74 + smoothedEnergy * 24;

      // Ambient outer blue aura
      const aura = ctx.createRadialGradient(cx, cy, baseRadius * 0.3, cx, cy, baseRadius * 1.75);
      aura.addColorStop(0, state === 'speaking' ? 'rgba(96, 165, 250, 0.55)' : 'rgba(59, 130, 246, 0.42)');
      aura.addColorStop(0.55, 'rgba(30, 64, 175, 0.16)');
      aura.addColorStop(1, 'rgba(5, 7, 12, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius * 1.75, 0, Math.PI * 2);
      ctx.fill();

      // Organic fluid orb perimeter
      const points = 72;
      ctx.beginPath();
      for (let i = 0; i <= points; i++) {
        const angle = (i / points) * Math.PI * 2;
        const wobble = prefersReducedMotion
          ? 0
          : Math.sin(angle * 3 + phase) * (3 + smoothedEnergy * 9) +
            Math.cos(angle * 5 - phase * 1.4) * (2 + smoothedEnergy * 6);
        const r = baseRadius + wobble;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();

      const coreGrad = ctx.createRadialGradient(
        cx - Math.cos(phase) * 18,
        cy - Math.sin(phase) * 18,
        10,
        cx,
        cy,
        baseRadius + 18
      );
      if (state === 'interrupted') {
        coreGrad.addColorStop(0, '#bae6fd');
        coreGrad.addColorStop(0.5, '#3b82f6');
        coreGrad.addColorStop(1, '#1e3a8a');
      } else if (state === 'speaking') {
        coreGrad.addColorStop(0, '#dbeafe');
        coreGrad.addColorStop(0.4, '#60a5fa');
        coreGrad.addColorStop(0.75, '#2563eb');
        coreGrad.addColorStop(1, '#0f255e');
      } else {
        coreGrad.addColorStop(0, '#93c5fd');
        coreGrad.addColorStop(0.45, '#3b82f6');
        coreGrad.addColorStop(0.8, '#1d4ed8');
        coreGrad.addColorStop(1, '#0a1942');
      }
      ctx.fillStyle = coreGrad;
      ctx.fill();

      // Subtle inner specular highlight
      ctx.beginPath();
      ctx.arc(cx - 18, cy - 20, baseRadius * 0.42, 0, Math.PI * 2);
      const highlight = ctx.createRadialGradient(cx - 22, cy - 24, 2, cx - 18, cy - 20, baseRadius * 0.45);
      highlight.addColorStop(0, 'rgba(255, 255, 255, 0.42)');
      highlight.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = highlight;
      ctx.fill();

      ctx.restore();
      animId = requestAnimationFrame(draw);
    };

    animId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(animId);
  }, [open]);

  if (!open) return null;

  const stateLabel =
    orbState === 'connecting'
      ? 'Connecting...'
      : orbState === 'listening'
        ? muted
          ? 'Microphone muted'
          : 'Listening'
        : orbState === 'processing'
          ? 'Thinking'
          : orbState === 'speaking'
            ? 'Speaking'
            : orbState === 'interrupted'
              ? 'Listening'
              : 'Voice paused';

  return (
    <div
      className="fixed inset-0 h-dvh min-h-[-webkit-fill-available] z-50 nova-atmosphere-dark flex flex-col justify-between pt-[max(14px,calc(env(safe-area-inset-top)+6px))] pb-[max(24px,calc(env(safe-area-inset-bottom)+8px))] pl-[max(20px,env(safe-area-inset-left))] pr-[max(20px,env(safe-area-inset-right))] overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Voice Conversation"
    >
      <div
        aria-hidden="true"
        className="nova-diagonal-sheen pointer-events-none fixed -top-1/4 -left-1/4 w-[140vw] h-[75vh] bg-[linear-gradient(135deg,rgba(147,197,253,0.28)_0%,rgba(96,165,250,0.24)_28%,rgba(59,130,246,0.16)_54%,transparent_80%)] blur-3xl"
      />
      {/* Top Bar */}
      <div className="relative z-10 flex items-center justify-between max-w-2xl w-full mx-auto">
        <div className="flex items-center gap-2.5">
          <span className="font-display text-sm font-semibold tracking-tight text-white">Voice</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-white/8 hover:bg-white/15 text-white transition-colors cursor-pointer"
          aria-label="Exit voice mode"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Center Conversational Orb + Real-Time Progressive Transcript */}
      <div className="flex-1 flex flex-col items-center justify-center gap-6 max-w-xl w-full mx-auto text-center">
        <div className="relative flex items-center justify-center">
          <canvas
            ref={canvasRef}
            className="w-[260px] h-[260px] sm:w-[300px] sm:h-[300px]"
            aria-hidden="true"
          />
        </div>

        <p className="text-sm font-medium text-blue-200/90 tracking-wide">{stateLabel}</p>

        <div className="min-h-[84px] max-h-[180px] overflow-y-auto nova-scroll w-full space-y-2.5 px-2">
          {userTranscript && (
            <p className="text-sm text-slate-300 leading-relaxed">
              <span className="text-slate-500 mr-1.5">You:</span>
              {userTranscript}
            </p>
          )}
          {assistantTranscript && (
            <p className="text-base text-white font-medium leading-relaxed">
              {assistantTranscript}
            </p>
          )}
          {statusError && (
            <p className="text-sm text-rose-300 bg-rose-950/40 border border-rose-500/30 rounded-[50px] px-5 py-3">
              {statusError}
            </p>
          )}
        </div>
      </div>

      {/* Bottom Controls (No phone/call icons) */}
      <div className="flex items-center justify-center gap-6 max-w-md w-full mx-auto">
        <button
          type="button"
          onClick={() => setMuted((m) => !m)}
          className={`min-h-[56px] min-w-[56px] flex items-center justify-center rounded-[50px] border transition-all cursor-pointer ${
            muted
              ? 'bg-rose-500/20 border-rose-400/40 text-rose-200'
              : 'bg-[#141924] border-white/12 text-white hover:bg-[#1c2333]'
          }`}
          aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
        >
          {muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
        </button>

        <button
          type="button"
          onClick={onClose}
          className="min-h-[56px] px-8 flex items-center justify-center rounded-[50px] bg-white/10 hover:bg-white/18 text-white text-sm font-medium transition-colors cursor-pointer"
        >
          Done
        </button>
      </div>
    </div>
  );
};
