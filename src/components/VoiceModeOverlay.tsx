import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Menu, Mic, MicOff, SquarePen, User, Volume2, X } from 'lucide-react';
import { apiFetch, ensureFreshAccessToken } from '../lib/authClient';
import { computeBackoffDelay } from '../lib/connectionManager';
import {
  base64PcmToFloat32,
  createSafeAudioContext,
  downsampleFloat32ToInt16,
  encodeWavFileFromInt16Chunks,
  getVoiceInputContext,
  getVoiceOutputContext,
  int16ToBase64,
  parseSampleRateFromMime,
  sanitizeSpokenText,
  speakTextWithBrowserTts,
  suspendVoiceInputContext,
  suspendVoiceOutputContext,
  unlockVoiceContexts,
} from '../lib/voiceAudio';
import type { AuthUser, MessageItem, SettingsSection } from '../types';
import { AccountMenu } from './AccountMenu';
import { AmbientBackdrop } from './AmbientBackdrop';
import { ErrorNotice } from './ErrorNotice';

export type VoiceOrbState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'processing'
  | 'speaking'
  | 'interrupted'
  | 'error';

interface VoiceModeOverlayProps {
  open: boolean;
  user: AuthUser;
  conversationId: string | null;
  voiceName: string;
  speechSpeed?: number;
  voiceLiveWebSocket?: boolean;
  voiceServerAvailable?: boolean;
  onOpenMenu: () => void;
  onNewConversation: () => void;
  onOpenSettings: (section?: SettingsSection) => void;
  onOpenMemory: () => void;
  onSignOut: () => void;
  onClose: () => void;
  onTurnPersisted: (payload: {
    conversationId: string;
    userMessage: MessageItem | null;
    assistantMessage: MessageItem | null;
  }) => void;
}

const SPEECH_RMS_THRESHOLD = 0.0075;
const MIN_SPEECH_MS = 140;
const MIN_PEAK_RMS = 0.011;
const BARGE_IN_RMS_THRESHOLD = 0.055;

interface VoiceSpeechRecInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onsoundstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onresult: ((ev: {
    resultIndex: number;
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
  }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface RollingTranscriptProps {
  children: React.ReactNode;
  triggerKey: string;
  maxLines?: number;
  lineHeightPx?: number;
  className?: string;
}

const RollingTranscript: React.FC<RollingTranscriptProps> = ({
  children,
  triggerKey,
  maxLines = 3,
  lineHeightPx = 26,
  className = '',
}) => {
  const innerRef = useRef<HTMLParagraphElement>(null);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [boxHeight, setBoxHeight] = useState(lineHeightPx);
  const maxHeight = maxLines * lineHeightPx;

  const measure = useCallback(() => {
    const el = innerRef.current;
    if (!el) return;
    const totalHeight = el.scrollHeight;
    setBoxHeight(Math.min(Math.max(lineHeightPx, totalHeight), maxHeight));
    const excess = totalHeight - maxHeight;
    if (excess > 4) {
      const hiddenLines = Math.ceil((excess - 2) / lineHeightPx);
      setScrollOffset(hiddenLines * lineHeightPx);
    } else {
      setScrollOffset(0);
    }
  }, [lineHeightPx, maxHeight]);

  useLayoutEffect(() => {
    measure();
  }, [triggerKey, measure]);

  useEffect(() => {
    const el = innerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  return (
    <div
      className="w-full overflow-hidden transition-[height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
      style={{
        height: `${boxHeight}px`,
        WebkitMaskImage:
          scrollOffset > 0
            ? 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.72) 8%, #000 16%, #000 100%)'
            : undefined,
        maskImage:
          scrollOffset > 0
            ? 'linear-gradient(to bottom, transparent 0%, rgba(0,0,0,0.72) 8%, #000 16%, #000 100%)'
            : undefined,
      }}
    >
      <p
        ref={innerRef}
        className={`m-0 p-0 will-change-transform transition-transform duration-[360ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${className}`}
        style={{
          lineHeight: `${lineHeightPx}px`,
          transform: `translate3d(0, -${scrollOffset}px, 0)`,
        }}
      >
        {children}
      </p>
    </div>
  );
};

export const VoiceModeOverlay: React.FC<VoiceModeOverlayProps> = ({
  open,
  user,
  conversationId,
  voiceName,
  speechSpeed = 1.0,
  voiceLiveWebSocket = true,
  voiceServerAvailable = true,
  onOpenMenu,
  onNewConversation,
  onOpenSettings,
  onOpenMemory,
  onSignOut,
  onClose,
  onTurnPersisted,
}) => {
  const [orbState, setOrbState] = useState<VoiceOrbState>('connecting');
  const [muted, setMuted] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [userTranscript, setUserTranscript] = useState('');
  const [assistantTranscript, setAssistantTranscript] = useState('');
  const [statusError, setStatusError] = useState<string | null>(null);
  const [audioNeedsUnlock, setAudioNeedsUnlock] = useState(false);
  const [micNeedsUnlock, setMicNeedsUnlock] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const inputSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const recognitionRef = useRef<VoiceSpeechRecInstance | null>(null);
  const turnAbortRef = useRef<AbortController | null>(null);
  const turnModeRef = useRef(false);
  const speechRecModeRef = useRef(false);
  const isTurnBusyRef = useRef(false);
  const isAssistantSpeakingRef = useRef(false);
  const serverTtsUnavailableRef = useRef(!voiceServerAvailable);
  const browserTtsCancelRef = useRef<(() => void) | null>(null);
  const pendingSpeechTextRef = useRef<string | null>(null);
  const speechCommitTimerRef = useRef<number | null>(null);
  const speechRestartTimerRef = useRef<number | null>(null);
  const speechPulseTimerRef = useRef<number | null>(null);
  const speechPulseAtRef = useRef<number>(0);
  const interimBufferRef = useRef<string>('');
  const activeConvRef = useRef<string | null>(conversationId);

  const onTurnPersistedRef = useRef(onTurnPersisted);
  onTurnPersistedRef.current = onTurnPersisted;
  const speechSpeedRef = useRef(speechSpeed);
  speechSpeedRef.current = speechSpeed;
  const voiceLiveWebSocketRef = useRef(voiceLiveWebSocket);
  voiceLiveWebSocketRef.current = voiceLiveWebSocket;
  const voiceServerAvailableRef = useRef(voiceServerAvailable);
  voiceServerAvailableRef.current = voiceServerAvailable;

  const mutedRef = useRef(false);
  const orbStateRef = useRef<VoiceOrbState>('connecting');
  const inputEnergyRef = useRef(0);
  const outputEnergyRef = useRef(0);
  const liveModelTurnDoneRef = useRef(true);
  const ttsStreamInFlightRef = useRef(false);
  const speakResetTimerRef = useRef<number | null>(null);
  const processingTimeoutRef = useRef<number | null>(null);
  const interruptRecoverTimerRef = useRef<number | null>(null);
  const wsReconnectTimerRef = useRef<number | null>(null);
  const wsConnectTimeoutRef = useRef<number | null>(null);
  const wsHeartbeatTimerRef = useRef<number | null>(null);
  const wsPongTimeoutRef = useRef<number | null>(null);
  const recStartWatchdogRef = useRef<number | null>(null);
  const manualRetryRef = useRef<(() => void) | null>(null);
  const resumeSpeechRecRef = useRef<((immediate?: boolean) => void) | null>(null);

  useEffect(() => {
    if (!open || conversationId) {
      activeConvRef.current = conversationId;
    }
  }, [open, conversationId]);

  useEffect(() => {
    serverTtsUnavailableRef.current = !voiceServerAvailable;
  }, [voiceServerAvailable]);

  useEffect(() => {
    mutedRef.current = muted;
    if (muted && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'audioStreamEnd' }));
      } catch {
        // Ignore
      }
    }
  }, [muted]);

  const setOrbStateSync = useCallback((next: VoiceOrbState) => {
    orbStateRef.current = next;
    setOrbState(next);
  }, []);

  useEffect(() => {
    orbStateRef.current = orbState;
  }, [orbState]);

  const clearTurnTimers = useCallback(() => {
    if (speakResetTimerRef.current !== null) {
      window.clearTimeout(speakResetTimerRef.current);
      speakResetTimerRef.current = null;
    }
    if (processingTimeoutRef.current !== null) {
      window.clearTimeout(processingTimeoutRef.current);
      processingTimeoutRef.current = null;
    }
    if (interruptRecoverTimerRef.current !== null) {
      window.clearTimeout(interruptRecoverTimerRef.current);
      interruptRecoverTimerRef.current = null;
    }
    if (speechCommitTimerRef.current !== null) {
      window.clearTimeout(speechCommitTimerRef.current);
      speechCommitTimerRef.current = null;
    }
    if (speechRestartTimerRef.current !== null) {
      window.clearTimeout(speechRestartTimerRef.current);
      speechRestartTimerRef.current = null;
    }
    if (speechPulseTimerRef.current !== null) {
      window.clearInterval(speechPulseTimerRef.current);
      speechPulseTimerRef.current = null;
    }
    if (recStartWatchdogRef.current !== null) {
      window.clearTimeout(recStartWatchdogRef.current);
      recStartWatchdogRef.current = null;
    }
  }, []);

  const clearSocketTimers = useCallback(() => {
    if (wsReconnectTimerRef.current !== null) {
      window.clearTimeout(wsReconnectTimerRef.current);
      wsReconnectTimerRef.current = null;
    }
    if (wsConnectTimeoutRef.current !== null) {
      window.clearTimeout(wsConnectTimeoutRef.current);
      wsConnectTimeoutRef.current = null;
    }
    if (wsHeartbeatTimerRef.current !== null) {
      window.clearInterval(wsHeartbeatTimerRef.current);
      wsHeartbeatTimerRef.current = null;
    }
    if (wsPongTimeoutRef.current !== null) {
      window.clearTimeout(wsPongTimeoutRef.current);
      wsPongTimeoutRef.current = null;
    }
  }, []);

  const stopOutputPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already stopped nodes
      }
    }
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextPlayTimeRef.current = outputCtxRef.current.currentTime;
    }
    browserTtsCancelRef.current?.();
    browserTtsCancelRef.current = null;
    isAssistantSpeakingRef.current = false;
    pendingSpeechTextRef.current = null;
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    outputEnergyRef.current = 0;
  }, []);

  const handleUnlockAudioTap = useCallback(() => {
    const { inputCtx: unlockedInput, outputCtx: ctx } = unlockVoiceContexts();
    if (ctx) {
      outputCtxRef.current = ctx;
      if (ctx.state === 'running') {
        setAudioNeedsUnlock(false);
        if (activeSourcesRef.current.size > 0) {
          setOrbStateSync('speaking');
        }
      } else {
        void ctx
          .resume()
          .then(() => {
            if (ctx.state === 'running') {
              setAudioNeedsUnlock(false);
              if (activeSourcesRef.current.size > 0) {
                setOrbStateSync('speaking');
              }
            }
          })
          .catch(() => undefined);
      }
    }

    const activeInCtx = inputCtxRef.current || unlockedInput;
    if (activeInCtx) {
      if (activeInCtx.state === 'running') {
        setMicNeedsUnlock(false);
      } else {
        void activeInCtx
          .resume()
          .then(() => {
            if (activeInCtx.state === 'running') {
              setMicNeedsUnlock(false);
            }
          })
          .catch(() => undefined);
      }
    }

    if (
      speechRecModeRef.current &&
      !recognitionRef.current &&
      !mutedRef.current &&
      !isAssistantSpeakingRef.current
    ) {
      setMicNeedsUnlock(false);
      resumeSpeechRecRef.current?.(true);
    }

    const pendingText = pendingSpeechTextRef.current;
    if (pendingText && !isAssistantSpeakingRef.current) {
      pendingSpeechTextRef.current = null;
      setAudioNeedsUnlock(false);
      isAssistantSpeakingRef.current = true;
      setOrbStateSync('speaking');
      const ctrl = speakTextWithBrowserTts(pendingText, {
        rate: speechSpeedRef.current,
        onStart: () => {
          outputEnergyRef.current = 0.45;
          setOrbStateSync('speaking');
        },
      });
      browserTtsCancelRef.current = ctrl.cancel;
      void ctrl.promise.then(() => {
        if (browserTtsCancelRef.current === ctrl.cancel) {
          browserTtsCancelRef.current = null;
        }
        isAssistantSpeakingRef.current = false;
        outputEnergyRef.current = 0;
        resumeSpeechRecRef.current?.();
      });
    }
  }, [setOrbStateSync]);

  const cleanupSession = useCallback(() => {
    turnModeRef.current = false;
    speechRecModeRef.current = false;
    isTurnBusyRef.current = false;
    isAssistantSpeakingRef.current = false;
    ttsStreamInFlightRef.current = false;
    liveModelTurnDoneRef.current = true;
    interimBufferRef.current = '';
    resumeSpeechRecRef.current = null;
    clearSocketTimers();
    clearTurnTimers();
    turnAbortRef.current?.abort();
    turnAbortRef.current = null;

    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onsoundstart = null;
      rec.onspeechstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore
      }
    }
    stopOutputPlayback();

    try {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'stop' }));
      }
      wsRef.current?.close(1000, 'CLIENT_CLOSED');
    } catch {
      // Ignore close error
    }
    wsRef.current = null;

    try {
      inputSourceRef.current?.disconnect();
    } catch {
      // Ignore
    }
    inputSourceRef.current = null;

    try {
      if (processorRef.current) {
        processorRef.current.onaudioprocess = null;
        processorRef.current.disconnect();
      }
    } catch {
      // Ignore
    }
    processorRef.current = null;

    try {
      silentGainRef.current?.disconnect();
    } catch {
      // Ignore
    }
    silentGainRef.current = null;

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      micStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      inputCtxRef.current.onstatechange = null;
      if (inputCtxRef.current === getVoiceInputContext()) {
        void suspendVoiceInputContext();
      } else {
        inputCtxRef.current.close().catch(() => undefined);
      }
      inputCtxRef.current = null;
    }
    // Keep shared unlocked outputCtx alive across sessions, just suspend when closing overlay
    void suspendVoiceOutputContext();
    outputCtxRef.current = null;
  }, [clearSocketTimers, clearTurnTimers, stopOutputPlayback]);

  // Connect microphone + Gemini Live WebSocket (with seamless turn-based audio fallback)
  useEffect(() => {
    if (!open) {
      cleanupSession();
      setMuted(false);
      mutedRef.current = false;
      setAccountOpen(false);
      setUserTranscript('');
      setAssistantTranscript('');
      setStatusError(null);
      setAudioNeedsUnlock(false);
      setMicNeedsUnlock(false);
      setReconnectAttempt(0);
      setOrbStateSync('idle');
      manualRetryRef.current = null;
      return;
    }

    let cancelled = false;
    let attemptCount = 0;
    let isConnectingSocket = false;
    const MAX_WS_AUTO_RETRIES = 1;

    setMuted(false);
    mutedRef.current = false;
    serverTtsUnavailableRef.current = !voiceServerAvailableRef.current;
    setOrbStateSync('connecting');
    setStatusError(null);
    setAudioNeedsUnlock(false);
    setMicNeedsUnlock(false);
    setReconnectAttempt(0);
    setUserTranscript('');
    setAssistantTranscript('');

    // Immediately adopt pre-unlocked output AudioContext before async getUserMedia
    const preUnlockedOut = getVoiceOutputContext();
    if (preUnlockedOut) {
      outputCtxRef.current = preUnlockedOut;
      nextPlayTimeRef.current = preUnlockedOut.currentTime;
      if (preUnlockedOut.state === 'suspended') {
        void preUnlockedOut.resume().catch(() => undefined);
      }
    }

    const syncSpeakingEndCheck = () => {
      if (cancelled) return;
      const ctx = outputCtxRef.current;
      if (
        activeSourcesRef.current.size === 0 &&
        !ttsStreamInFlightRef.current &&
        (turnModeRef.current || liveModelTurnDoneRef.current)
      ) {
        outputEnergyRef.current = 0;
        if (orbStateRef.current === 'speaking') {
          setOrbStateSync('listening');
        }
        return;
      }
      if (ctx) {
        const remainingMs = Math.max(180, (nextPlayTimeRef.current - ctx.currentTime) * 1000 + 180);
        if (speakResetTimerRef.current !== null) {
          window.clearTimeout(speakResetTimerRef.current);
        }
        speakResetTimerRef.current = window.setTimeout(syncSpeakingEndCheck, remainingMs);
      }
    };

    const schedulePcmAudioChunk = async (
      base64Pcm: string,
      sampleRate = 24000
    ): Promise<boolean> => {
      if (cancelled) return false;
      let ctx = outputCtxRef.current || getVoiceOutputContext();
      if (!ctx) return false;
      outputCtxRef.current = ctx;

      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }
      if (ctx.state !== 'running') {
        setAudioNeedsUnlock(true);
      } else {
        setAudioNeedsUnlock(false);
      }

      const float32 = base64PcmToFloat32(base64Pcm);
      if (float32.length === 0) return false;

      let sum = 0;
      for (let i = 0; i < float32.length; i += 4) {
        sum += float32[i] * float32[i];
      }
      const rms = Math.sqrt(sum / Math.max(1, Math.floor(float32.length / 4)));
      outputEnergyRef.current = Math.min(1, rms * 3.8);

      const buffer = ctx.createBuffer(1, float32.length, sampleRate);
      buffer.copyToChannel(float32, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.02, nextPlayTimeRef.current);
      source.start(startAt);
      nextPlayTimeRef.current = startAt + buffer.duration;
      activeSourcesRef.current.add(source);

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0) {
          outputEnergyRef.current = 0;
          syncSpeakingEndCheck();
        }
      };

      if (processingTimeoutRef.current !== null) {
        window.clearTimeout(processingTimeoutRef.current);
        processingTimeoutRef.current = null;
      }

      if (ctx.state === 'running') {
        setOrbStateSync('speaking');
      }

      if (speakResetTimerRef.current !== null) {
        window.clearTimeout(speakResetTimerRef.current);
      }
      const msUntilDone = Math.max(250, (nextPlayTimeRef.current - ctx.currentTime) * 1000 + 220);
      speakResetTimerRef.current = window.setTimeout(syncSpeakingEndCheck, msUntilDone);
      return true;
    };

    const scheduleWavPlayback = async (base64Wav: string): Promise<boolean> => {
      if (cancelled) return false;
      const ctx = outputCtxRef.current || getVoiceOutputContext();
      if (!ctx) return false;
      outputCtxRef.current = ctx;

      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }
      if (ctx.state !== 'running') {
        setAudioNeedsUnlock(true);
      } else {
        setAudioNeedsUnlock(false);
      }

      const bin = atob(base64Wav);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      const audioBuffer = await ctx.decodeAudioData(bytes.buffer.slice(0));
      if (cancelled) return false;

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);
      const startAt = Math.max(ctx.currentTime + 0.02, nextPlayTimeRef.current);
      source.start(startAt);
      nextPlayTimeRef.current = startAt + audioBuffer.duration;
      activeSourcesRef.current.add(source);
      outputEnergyRef.current = 0.55;

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0) {
          outputEnergyRef.current = 0;
          syncSpeakingEndCheck();
        }
      };

      if (ctx.state === 'running') {
        setOrbStateSync('speaking');
      }
      return true;
    };

    const speakWithBrowserTts = async (text: string): Promise<boolean> => {
      if (cancelled) return false;
      const clean = sanitizeSpokenText(text);
      if (!clean) return false;

      // Pause SpeechRecognition while Nova speaks to eliminate speaker-to-mic echo self-interruption
      isAssistantSpeakingRef.current = true;
      if (speechRecModeRef.current && recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore
        }
      }

      const ctrl = speakTextWithBrowserTts(clean, {
        rate: speechSpeedRef.current,
        onStart: () => {
          outputEnergyRef.current = 0.48;
          if (!cancelled) setOrbStateSync('speaking');
        },
      });
      browserTtsCancelRef.current = ctrl.cancel;
      const ok = await ctrl.promise;
      if (browserTtsCancelRef.current === ctrl.cancel) {
        browserTtsCancelRef.current = null;
      }
      isAssistantSpeakingRef.current = false;
      outputEnergyRef.current = 0;

      if (!ok && !cancelled) {
        pendingSpeechTextRef.current = clean;
        setAudioNeedsUnlock(true);
      }

      return ok;
    };

    const streamTtsForSegment = async (
      segment: string,
      signal: AbortSignal
    ): Promise<boolean> => {
      const clean = sanitizeSpokenText(segment);
      if (!clean || cancelled || signal.aborted || serverTtsUnavailableRef.current) return false;

      try {
        const res = await apiFetch('/api/audio/tts/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({ text: clean, voiceName }),
        });

        if (res.status === 503) {
          serverTtsUnavailableRef.current = true;
          return false;
        }

        if (res.ok && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          let playedAny = false;
          let streamErrored = false;

          while (true) {
            const { value, done } = await reader.read();
            if (done || cancelled || signal.aborted) break;
            buf += decoder.decode(value, { stream: true });
            const events = buf.split('\n\n');
            buf = events.pop() ?? '';

            for (const evt of events) {
              const line = evt.trim();
              if (!line.startsWith('data:')) continue;
              try {
                const payload = JSON.parse(line.slice(5).trim()) as {
                  type: string;
                  data?: string;
                  sampleRate?: number;
                };
                if (payload.type === 'audio' && payload.data) {
                  const ok = await schedulePcmAudioChunk(payload.data, payload.sampleRate || 24000);
                  if (ok) playedAny = true;
                } else if (payload.type === 'error') {
                  streamErrored = true;
                }
              } catch {
                // Ignore partial JSON chunk
              }
            }
          }

          if (playedAny && !streamErrored) {
            return true;
          }
        }
      } catch (err) {
        if (signal.aborted || cancelled) return false;
        void err;
      }

      if (serverTtsUnavailableRef.current) return false;

      // Unary WAV fallback (/api/audio/tts) if streaming failed
      try {
        const wavRes = await apiFetch('/api/audio/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal,
          body: JSON.stringify({ text: clean, voiceName }),
        });
        if (wavRes.status === 503) {
          serverTtsUnavailableRef.current = true;
          return false;
        }
        if (wavRes.ok) {
          const data = (await wavRes.json()) as { audioBase64?: string };
          if (data.audioBase64) {
            return await scheduleWavPlayback(data.audioBase64);
          }
        }
      } catch {
        if (signal.aborted || cancelled) return false;
      }

      return false;
    };

    const runSpokenChatTurn = async (spokenPrompt: string, abort: AbortController) => {
      if (cancelled || abort.signal.aborted) return;
      setUserTranscript(spokenPrompt);
      setAssistantTranscript('');
      setStatusError(null);
      setOrbStateSync('processing');

      const ttsQueue: string[] = [];
      let textDone = false;
      let ttsWorked = false;
      const queueSignal: { resolve: (() => void) | null } = { resolve: null };

      const enqueueTtsSegment = (seg: string) => {
        if (serverTtsUnavailableRef.current) return;
        const cleaned = sanitizeSpokenText(seg);
        if (!cleaned) return;
        ttsQueue.push(cleaned);
        const wake = queueSignal.resolve;
        queueSignal.resolve = null;
        wake?.();
      };

      const ttsWorker = (async () => {
        if (serverTtsUnavailableRef.current) return;
        ttsStreamInFlightRef.current = true;
        try {
          while (!cancelled && !abort.signal.aborted && !serverTtsUnavailableRef.current) {
            if (ttsQueue.length === 0) {
              if (textDone) break;
              await new Promise<void>((resolve) => {
                queueSignal.resolve = resolve;
              });
              continue;
            }
            const nextSegment = ttsQueue.shift()!;
            const ok = await streamTtsForSegment(nextSegment, abort.signal);
            if (ok) {
              ttsWorked = true;
            }
          }
        } finally {
          ttsStreamInFlightRef.current = false;
        }
      })();

      let fullReply = '';
      let sentenceBuffer = '';
      let streamErrorMessage: string | null = null;
      let persistedUserMsg: MessageItem | null = null;

      try {
        const res = await apiFetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abort.signal,
          timeoutMs: 25_000,
          body: JSON.stringify({
            conversationId: activeConvRef.current,
            content: spokenPrompt,
            voiceMode: true,
          }),
        });

        if (!res.ok || !res.body) {
          throw new Error(`Unable to reach Nova (${res.status}).`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done || cancelled || abort.signal.aborted) break;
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
                message?: string;
                conversationId?: string;
                userMessage?: MessageItem | null;
                assistantMessage?: MessageItem | null;
              };
              if (p.type === 'init' && p.conversationId) {
                activeConvRef.current = p.conversationId;
                if (p.userMessage) {
                  persistedUserMsg = p.userMessage;
                }
              } else if (p.type === 'retry_reset') {
                fullReply = '';
                sentenceBuffer = '';
                setAssistantTranscript('');
              } else if (p.type === 'delta' && p.text) {
                fullReply += p.text;
                sentenceBuffer += p.text;
                setAssistantTranscript(fullReply);

                // Extract complete sentences early when server TTS is streaming
                const boundaryMatch = sentenceBuffer.match(/^([\s\S]{18,}?[.!?。！？\n])\s+([\s\S]*)$/);
                if (boundaryMatch) {
                  enqueueTtsSegment(boundaryMatch[1]);
                  sentenceBuffer = boundaryMatch[2];
                }
              } else if (p.type === 'done' && activeConvRef.current) {
                onTurnPersistedRef.current({
                  conversationId: activeConvRef.current,
                  userMessage: persistedUserMsg ?? p.userMessage ?? null,
                  assistantMessage: p.assistantMessage ?? null,
                });
              } else if (p.type === 'error') {
                streamErrorMessage = p.message || 'Nova could not respond right now.';
              }
            } catch {
              // Ignore partial chunk JSON
            }
          }
        }
      } catch (err) {
        if (!abort.signal.aborted && !cancelled) {
          streamErrorMessage =
            err instanceof Error ? err.message : 'Connection interrupted while generating response.';
        }
      } finally {
        if (sentenceBuffer.trim() && !abort.signal.aborted && !cancelled) {
          enqueueTtsSegment(sentenceBuffer);
        }
        textDone = true;
        const wake = queueSignal.resolve;
        queueSignal.resolve = null;
        wake?.();
      }

      await ttsWorker;

      if (cancelled || abort.signal.aborted) return;

      if (streamErrorMessage && !fullReply.trim()) {
        setStatusError(streamErrorMessage);
        setOrbStateSync('error');
        return;
      }

      if (fullReply.trim() && !ttsWorked) {
        // Speak using browser SpeechSynthesis (pauses SpeechRec while speaking so echo never self-interrupts)
        await speakWithBrowserTts(fullReply);
      }

      if (cancelled || abort.signal.aborted) return;

      syncSpeakingEndCheck();
      if (activeSourcesRef.current.size === 0 && !isAssistantSpeakingRef.current) {
        setOrbStateSync('listening');
        resumeSpeechRecRef.current?.();
      }
    };

    const activateBrowserSpeechRecBackup = (): boolean => {
      const w = window as unknown as {
        SpeechRecognition?: new () => VoiceSpeechRecInstance;
        webkitSpeechRecognition?: new () => VoiceSpeechRecInstance;
      };
      const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
      if (!SpeechRec || cancelled) return false;

      speechRecModeRef.current = true;
      turnModeRef.current = true;
      setStatusError(null);

      // Release any concurrent getUserMedia capture so SpeechRecognition owns the mic cleanly across iOS, Android & Desktop
      try {
        inputSourceRef.current?.disconnect();
      } catch {
        // Ignore
      }
      inputSourceRef.current = null;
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
        if (inputCtxRef.current === getVoiceInputContext()) {
          void suspendVoiceInputContext();
        } else {
          inputCtxRef.current.close().catch(() => undefined);
        }
        inputCtxRef.current = null;
      }
      if (speechPulseTimerRef.current !== null) {
        window.clearInterval(speechPulseTimerRef.current);
      }
      speechPulseTimerRef.current = window.setInterval(() => {
        if (cancelled || mutedRef.current || orbStateRef.current !== 'listening') {
          inputEnergyRef.current = 0;
          return;
        }
        const since = Date.now() - speechPulseAtRef.current;
        inputEnergyRef.current = since < 650 ? 0.55 : 0.14;
      }, 90);

      let fatalRecError = false;
      let hasStartedAtLeastOnce = false;

      const submitSpokenPrompt = async (promptText: string) => {
        const cleaned = promptText.trim();
        if (!cleaned || isTurnBusyRef.current || cancelled || mutedRef.current) return;
        interimBufferRef.current = '';
        if (speechCommitTimerRef.current !== null) {
          window.clearTimeout(speechCommitTimerRef.current);
          speechCommitTimerRef.current = null;
        }
        isTurnBusyRef.current = true;
        const abort = new AbortController();
        turnAbortRef.current = abort;
        try {
          await runSpokenChatTurn(cleaned, abort);
        } finally {
          if (turnAbortRef.current === abort) {
            turnAbortRef.current = null;
          }
          isTurnBusyRef.current = false;
        }
      };

      const startRec = () => {
        if (
          cancelled ||
          fatalRecError ||
          !speechRecModeRef.current ||
          isAssistantSpeakingRef.current ||
          mutedRef.current
        ) {
          return;
        }
        if (recStartWatchdogRef.current !== null) {
          window.clearTimeout(recStartWatchdogRef.current);
          recStartWatchdogRef.current = null;
        }
        const prevRec = recognitionRef.current;
        if (prevRec) {
          prevRec.onstart = null;
          prevRec.onsoundstart = null;
          prevRec.onspeechstart = null;
          prevRec.onresult = null;
          prevRec.onerror = null;
          prevRec.onend = null;
          try {
            prevRec.abort();
          } catch {
            // Ignore
          }
        }

        const rec = new SpeechRec();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
        recognitionRef.current = rec;
        let recStarted = false;

        rec.onstart = () => {
          recStarted = true;
          hasStartedAtLeastOnce = true;
          if (recStartWatchdogRef.current !== null) {
            window.clearTimeout(recStartWatchdogRef.current);
            recStartWatchdogRef.current = null;
          }
          setMicNeedsUnlock(false);
          if (!cancelled && !isTurnBusyRef.current && !isAssistantSpeakingRef.current) {
            setOrbStateSync('listening');
          }
        };
        rec.onsoundstart = () => {
          speechPulseAtRef.current = Date.now();
        };
        rec.onspeechstart = () => {
          speechPulseAtRef.current = Date.now();
        };

        rec.onresult = (ev) => {
          recStarted = true;
          hasStartedAtLeastOnce = true;
          setMicNeedsUnlock(false);
          if (
            cancelled ||
            mutedRef.current ||
            isAssistantSpeakingRef.current ||
            isTurnBusyRef.current
          ) {
            return;
          }
          speechPulseAtRef.current = Date.now();

          let interim = '';
          let finalText = '';
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const res = ev.results[i];
            const piece = res?.[0]?.transcript ?? '';
            if (!piece) continue;
            if (res.isFinal) finalText = `${finalText} ${piece}`.trim();
            else interim = `${interim} ${piece}`.trim();
          }

          const combined = (finalText || interim).trim();
          if (combined) {
            setUserTranscript(combined);
          }

          if (finalText.trim()) {
            void submitSpokenPrompt(finalText.trim());
            return;
          }

          if (interim.trim()) {
            interimBufferRef.current = interim.trim();
            if (speechCommitTimerRef.current !== null) {
              window.clearTimeout(speechCommitTimerRef.current);
            }
            speechCommitTimerRef.current = window.setTimeout(() => {
              speechCommitTimerRef.current = null;
              if (interimBufferRef.current && !isTurnBusyRef.current && !isAssistantSpeakingRef.current) {
                void submitSpokenPrompt(interimBufferRef.current);
              }
            }, 1350);
          }
        };

        rec.onerror = (ev) => {
          if (cancelled || recognitionRef.current !== rec) return;
          const code = ev?.error || '';
          if (code === 'no-speech' || code === 'aborted') return;
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            fatalRecError = true;
            recognitionRef.current = null;
            setStatusError('Microphone or voice recognition permission is blocked in this browser.');
            setOrbStateSync('error');
          } else if (code === 'audio-capture') {
            fatalRecError = true;
            setStatusError('No microphone input was detected.');
            setOrbStateSync('error');
          }
        };

        rec.onend = () => {
          if (
            cancelled ||
            fatalRecError ||
            !speechRecModeRef.current ||
            recognitionRef.current !== rec ||
            isAssistantSpeakingRef.current ||
            mutedRef.current
          ) {
            return;
          }
          if (!hasStartedAtLeastOnce) {
            recognitionRef.current = null;
            setMicNeedsUnlock(true);
            return;
          }
          if (speechRestartTimerRef.current !== null) {
            window.clearTimeout(speechRestartTimerRef.current);
          }
          speechRestartTimerRef.current = window.setTimeout(() => {
            speechRestartTimerRef.current = null;
            startRec();
          }, 160);
        };

        try {
          rec.start();
          if (!isTurnBusyRef.current && !isAssistantSpeakingRef.current) {
            setOrbStateSync('listening');
          }
          if (!hasStartedAtLeastOnce) {
            recStartWatchdogRef.current = window.setTimeout(() => {
              recStartWatchdogRef.current = null;
              if (!cancelled && !recStarted && speechRecModeRef.current && !mutedRef.current) {
                setMicNeedsUnlock(true);
              }
            }, 1300);
          }
        } catch {
          recognitionRef.current = null;
          if (!hasStartedAtLeastOnce) {
            setMicNeedsUnlock(true);
            setOrbStateSync('listening');
            return;
          }
          if (speechRestartTimerRef.current !== null) {
            window.clearTimeout(speechRestartTimerRef.current);
          }
          speechRestartTimerRef.current = window.setTimeout(() => {
            speechRestartTimerRef.current = null;
            startRec();
          }, 220);
        }
      };

      resumeSpeechRecRef.current = (immediate = false) => {
        if (cancelled || fatalRecError || !speechRecModeRef.current || mutedRef.current || isAssistantSpeakingRef.current) {
          return;
        }
        if (speechRestartTimerRef.current !== null) {
          window.clearTimeout(speechRestartTimerRef.current);
          speechRestartTimerRef.current = null;
        }
        if (immediate) {
          startRec();
          return;
        }
        speechRestartTimerRef.current = window.setTimeout(() => {
          speechRestartTimerRef.current = null;
          startRec();
        }, 120);
      };

      startRec();
      return true;
    };

    const processAudioTurnFromWav = async (wavChunks: Int16Array[]) => {
      if (cancelled || isTurnBusyRef.current || speechRecModeRef.current || wavChunks.length === 0) return;
      isTurnBusyRef.current = true;

      const abort = new AbortController();
      turnAbortRef.current = abort;
      setOrbStateSync('processing');
      setStatusError(null);

      try {
        const wavFile = encodeWavFileFromInt16Chunks(wavChunks, 16000);
        const sendTranscribe = () => {
          const formData = new FormData();
          formData.append('audio', wavFile);
          return apiFetch('/api/audio/transcribe', {
            method: 'POST',
            signal: abort.signal,
            timeoutMs: 16_000,
            body: formData,
          });
        };

        let transRes = await sendTranscribe();
        if (abort.signal.aborted || cancelled) return;

        if (transRes.status === 401) {
          const renewed = await ensureFreshAccessToken({ force: true });
          if (abort.signal.aborted || cancelled) return;
          if (renewed) {
            transRes = await sendTranscribe();
          }
        }

        if (abort.signal.aborted || cancelled) return;

        if (transRes.status >= 500 || transRes.status === 503) {
          if (transRes.status === 503) {
            serverTtsUnavailableRef.current = true;
          }
          const payload = (await transRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || 'Could not process speech right now. Tap Retry to try again.');
        }

        if (!transRes.ok) {
          const payload = (await transRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(payload.error || 'Could not understand speech right now. Please try speaking again.');
        }

        const transData = (await transRes.json()) as { text?: string };
        const spokenPrompt = (transData.text ?? '').trim();

        if (!spokenPrompt) {
          // Silence or background noise only
          if (!cancelled && !abort.signal.aborted) {
            setOrbStateSync('listening');
          }
          return;
        }

        await runSpokenChatTurn(spokenPrompt, abort);
      } catch (err) {
        if (!abort.signal.aborted && !cancelled) {
          setStatusError(
            err instanceof Error ? err.message : 'Voice response failed. Tap Retry to continue.'
          );
          setOrbStateSync('error');
        }
      } finally {
        if (turnAbortRef.current === abort) {
          turnAbortRef.current = null;
        }
        isTurnBusyRef.current = false;
      }
    };

    const activateTurnBasedVoiceMode = () => {
      if (turnModeRef.current || cancelled) return;
      turnModeRef.current = true;
      clearSocketTimers();
      try {
        wsRef.current?.close(1000, 'SWITCH_TO_TURN_MODE');
      } catch {
        // Ignore
      }
      wsRef.current = null;
      setReconnectAttempt(0);
      setStatusError(null);

      // Keep real getUserMedia + AudioContext WAV recording active in all environments
      if (micStreamRef.current && inputCtxRef.current) {
        setOrbStateSync('listening');
        return;
      }

      if (!activateBrowserSpeechRecBackup()) {
        setStatusError('Microphone access is unavailable in this browser.');
        setOrbStateSync('error');
      }
    };

    const connectWebSocket = async () => {
      if (cancelled || turnModeRef.current || isConnectingSocket) return;
      if (!voiceLiveWebSocketRef.current) {
        activateTurnBasedVoiceMode();
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setOrbStateSync('connecting');
        setStatusError('Waiting for internet connection to resume live voice…');
        return;
      }

      isConnectingSocket = true;
      clearSocketTimers();
      setOrbStateSync('connecting');

      try {
        await inputCtxRef.current?.resume().catch(() => undefined);
        await outputCtxRef.current?.resume().catch(() => undefined);

        const freshToken = await ensureFreshAccessToken();
        if (cancelled) return;

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const params = new URLSearchParams();
        if (freshToken) params.set('token', freshToken);
        if (activeConvRef.current) params.set('conversationId', activeConvRef.current);
        if (voiceName) params.set('voice', voiceName);

        try {
          wsRef.current?.close(1000, 'RECONNECTING');
        } catch {
          // Ignore
        }

        const ws = new WebSocket(`${protocol}//${window.location.host}/ws/live?${params.toString()}`);
        wsRef.current = ws;

        let opened = false;
        let switchedToFallback = false;

        wsConnectTimeoutRef.current = window.setTimeout(() => {
          if (!opened && ws.readyState === WebSocket.CONNECTING) {
            try {
              ws.close(4000, 'CONNECT_TIMEOUT');
            } catch {
              // Ignore
            }
          }
        }, 10_000);

        const startHeartbeat = () => {
          if (wsHeartbeatTimerRef.current !== null) {
            window.clearInterval(wsHeartbeatTimerRef.current);
          }
          wsHeartbeatTimerRef.current = window.setInterval(() => {
            if (cancelled || ws.readyState !== WebSocket.OPEN) return;
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
              if (wsPongTimeoutRef.current !== null) {
                window.clearTimeout(wsPongTimeoutRef.current);
              }
              wsPongTimeoutRef.current = window.setTimeout(() => {
                if (ws.readyState === WebSocket.OPEN) {
                  try {
                    ws.close(4008, 'HEARTBEAT_TIMEOUT');
                  } catch {
                    // Ignore
                  }
                }
              }, 8_000);
            } catch {
              // Ignore
            }
          }, 15_000);
        };

        const scheduleSocketReconnect = () => {
          if (cancelled || turnModeRef.current || switchedToFallback) return;
          attemptCount += 1;
          setReconnectAttempt(attemptCount);

          if (attemptCount > MAX_WS_AUTO_RETRIES) {
            switchedToFallback = true;
            activateTurnBasedVoiceMode();
            return;
          }

          const delay = computeBackoffDelay(attemptCount - 1, {
            baseMs: 750,
            maxMs: 8_000,
            factor: 2,
            jitterRatio: 0.25,
          });
          setOrbStateSync('connecting');
          setStatusError(null);
          wsReconnectTimerRef.current = window.setTimeout(() => {
            wsReconnectTimerRef.current = null;
            void connectWebSocket();
          }, delay);
        };

        ws.onopen = () => {
          opened = true;
          if (wsConnectTimeoutRef.current !== null) {
            window.clearTimeout(wsConnectTimeoutRef.current);
            wsConnectTimeoutRef.current = null;
          }
          startHeartbeat();
        };

        ws.onmessage = (event) => {
          if (cancelled) return;
          try {
            const msg = JSON.parse(event.data) as {
              type: string;
              code?: string;
              text?: string;
              data?: string;
              mimeType?: string;
              message?: string;
              conversationId?: string;
              userMessage?: MessageItem | null;
              assistantMessage?: MessageItem | null;
            };

            if (msg.type === 'pong') {
              if (wsPongTimeoutRef.current !== null) {
                window.clearTimeout(wsPongTimeoutRef.current);
                wsPongTimeoutRef.current = null;
              }
              return;
            }

            if (msg.type === 'ready') {
              attemptCount = 0;
              setReconnectAttempt(0);
              setStatusError(null);
              liveModelTurnDoneRef.current = true;
              if (msg.conversationId) {
                activeConvRef.current = msg.conversationId;
              }
              setOrbStateSync('listening');
            } else if (msg.type === 'interimInputTranscript' && msg.text !== undefined) {
              setUserTranscript(msg.text);
            } else if (msg.type === 'inputTranscript' && msg.text !== undefined) {
              setUserTranscript(msg.text);
              if (orbStateRef.current === 'connecting') {
                setOrbStateSync('listening');
              }
            } else if (msg.type === 'outputTranscript' && msg.text !== undefined) {
              setAssistantTranscript(msg.text);
            } else if (msg.type === 'audio' && msg.data) {
              liveModelTurnDoneRef.current = false;
              const rate = parseSampleRateFromMime(msg.mimeType, 24000);
              void schedulePcmAudioChunk(msg.data, rate);
            } else if (msg.type === 'modelTurnDone') {
              liveModelTurnDoneRef.current = true;
              if (processingTimeoutRef.current !== null) {
                window.clearTimeout(processingTimeoutRef.current);
                processingTimeoutRef.current = null;
              }
              syncSpeakingEndCheck();
            } else if (msg.type === 'interrupted') {
              liveModelTurnDoneRef.current = true;
              stopOutputPlayback();
              setOrbStateSync('interrupted');
              if (interruptRecoverTimerRef.current !== null) {
                window.clearTimeout(interruptRecoverTimerRef.current);
              }
              interruptRecoverTimerRef.current = window.setTimeout(() => {
                if (!cancelled && orbStateRef.current === 'interrupted') {
                  setOrbStateSync('listening');
                }
              }, 300);
            } else if (msg.type === 'turnComplete') {
              liveModelTurnDoneRef.current = true;
              if (msg.conversationId) {
                activeConvRef.current = msg.conversationId;
                onTurnPersistedRef.current({
                  conversationId: msg.conversationId,
                  userMessage: msg.userMessage ?? null,
                  assistantMessage: msg.assistantMessage ?? null,
                });
              }
              syncSpeakingEndCheck();
            } else if (msg.type === 'closed') {
              if (msg.conversationId) {
                activeConvRef.current = msg.conversationId;
              }
            } else if (msg.type === 'error') {
              if (
                msg.code === 'UNAUTHORIZED' ||
                msg.code === 'NO_LIVE_PROVIDER' ||
                msg.code === 'LIVE_CONNECT_FAILED' ||
                msg.code === 'LIVE_SESSION_ERROR'
              ) {
                switchedToFallback = true;
                activateTurnBasedVoiceMode();
              } else {
                if (processingTimeoutRef.current !== null) {
                  window.clearTimeout(processingTimeoutRef.current);
                  processingTimeoutRef.current = null;
                }
                stopOutputPlayback();
                setStatusError(msg.message || 'Voice session interrupted.');
                setOrbStateSync('error');
              }
            }
          } catch {
            // Ignore malformed socket message
          }
        };

        ws.onerror = () => {
          // Allow onclose to drive reconnect / fallback
        };

        ws.onclose = (ev) => {
          clearSocketTimers();
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          if (cancelled || turnModeRef.current || switchedToFallback) return;
          if (ev.code === 1000) return;

          if (
            !opened ||
            ev.code === 4000 ||
            ev.code === 4001 ||
            ev.code === 4003 ||
            ev.code === 1011 ||
            ev.code === 1006
          ) {
            switchedToFallback = true;
            activateTurnBasedVoiceMode();
            return;
          }
          scheduleSocketReconnect();
        };
      } finally {
        isConnectingSocket = false;
      }
    };

    manualRetryRef.current = () => {
      handleUnlockAudioTap();
      attemptCount = 0;
      turnModeRef.current = false;
      speechRecModeRef.current = false;
      isTurnBusyRef.current = false;
      isAssistantSpeakingRef.current = false;
      serverTtsUnavailableRef.current = !voiceServerAvailableRef.current;
      stopOutputPlayback();
      clearTurnTimers();
      clearSocketTimers();
      setReconnectAttempt(0);
      setStatusError(null);
      setMicNeedsUnlock(false);
      if (micStreamRef.current && inputCtxRef.current) {
        if (voiceLiveWebSocketRef.current) {
          void connectWebSocket();
        } else {
          activateTurnBasedVoiceMode();
        }
      } else {
        void startLive();
      }
    };

    const handleOnline = () => {
      if (cancelled) return;
      if (turnModeRef.current) {
        if (orbStateRef.current === 'error' || orbStateRef.current === 'connecting') {
          setStatusError(null);
          setOrbStateSync('listening');
          resumeSpeechRecRef.current?.();
        }
        return;
      }
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        attemptCount = 0;
        setStatusError(null);
        clearSocketTimers();
        void connectWebSocket();
      }
    };

    const handleVisibility = () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      inputCtxRef.current?.resume().catch(() => undefined);
      outputCtxRef.current?.resume().catch(() => undefined);
      if (!turnModeRef.current && (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)) {
        clearSocketTimers();
        void connectWebSocket();
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);

    async function startLive() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Voice chat requires a secure HTTPS browser with microphone support.');
        }

        // Adopt pre-unlocked input context BEFORE async getUserMedia so iOS Safari keeps audio active
        const preInputCtx = getVoiceInputContext() || createSafeAudioContext();
        if (preInputCtx) {
          inputCtxRef.current = preInputCtx;
          if (preInputCtx.state === 'suspended') {
            void preInputCtx.resume().catch(() => undefined);
          }
        }

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (constraintErr) {
          if (
            constraintErr instanceof DOMException &&
            (constraintErr.name === 'OverconstrainedError' ||
              constraintErr.name === 'NotFoundError' ||
              constraintErr.name === 'TypeError')
          ) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } else {
            throw constraintErr;
          }
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;

        const audioTrack = stream.getAudioTracks()[0];
        if (audioTrack) {
          audioTrack.onended = () => {
            if (cancelled) return;
            setStatusError('Microphone was disconnected. Tap Try again to reconnect.');
            setOrbStateSync('error');
          };
        }

        let inputCtx = inputCtxRef.current || getVoiceInputContext() || createSafeAudioContext();
        if (!inputCtx) {
          throw new Error('Web Audio input is unavailable in this browser.');
        }

        let source: MediaStreamAudioSourceNode;
        try {
          source = inputCtx.createMediaStreamSource(stream);
        } catch {
          // Handle hardware sample-rate mismatch cleanly by creating a fresh native-rate context
          if (inputCtx !== getVoiceInputContext()) {
            await inputCtx.close().catch(() => undefined);
          }
          const freshCtx = createSafeAudioContext();
          if (!freshCtx) {
            throw new Error('Could not initialize microphone audio input.');
          }
          inputCtx = freshCtx;
          source = inputCtx.createMediaStreamSource(stream);
        }

        await inputCtx.resume().catch(() => undefined);
        inputCtxRef.current = inputCtx;
        inputCtx.onstatechange = () => {
          if (cancelled) return;
          if (inputCtx.state === 'running') {
            setMicNeedsUnlock(false);
          } else if (inputCtx.state === 'suspended' && !mutedRef.current) {
            setMicNeedsUnlock(true);
          }
        };
        if (inputCtx.state !== 'running') {
          setMicNeedsUnlock(true);
        }

        const outputCtx = outputCtxRef.current || getVoiceOutputContext() || createSafeAudioContext(24000);
        if (outputCtx) {
          await outputCtx.resume().catch(() => undefined);
          outputCtxRef.current = outputCtx;
          nextPlayTimeRef.current = outputCtx.currentTime;
          if (outputCtx.state !== 'running') {
            setAudioNeedsUnlock(true);
          }
        }

        const inputSampleRate = inputCtx.sampleRate || 48000;
        inputSourceRef.current = source;
        let processor: ScriptProcessorNode;
        try {
          processor = inputCtx.createScriptProcessor(2048, 1, 1);
        } catch {
          processor = inputCtx.createScriptProcessor(4096, 1, 1);
        }
        processorRef.current = processor;

        // Retain GainNode in a ref so browsers never garbage-collect the active audio graph
        const silentGain = inputCtx.createGain();
        silentGain.gain.value = 0;
        silentGainRef.current = silentGain;
        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(inputCtx.destination);

        // Shared VAD state (time-based via chunkMs so 16kHz / 44.1kHz / 48kHz behave identically)
        let liveBargeInMs = 0;

        const preRollChunks: Int16Array[] = [];
        let preRollMs = 0;
        let turnCapturing = false;
        let utteranceChunks: Int16Array[] = [];
        let turnSpeechMs = 0;
        let turnSilenceMs = 0;
        let turnTotalMs = 0;
        let turnMaxRms = 0;
        let turnBargeInMs = 0;

        const resetTurnCapture = () => {
          turnCapturing = false;
          utteranceChunks = [];
          turnSpeechMs = 0;
          turnSilenceMs = 0;
          turnTotalMs = 0;
          turnMaxRms = 0;
        };

        processor.onaudioprocess = (e) => {
          if (cancelled) return;
          const samples = e.inputBuffer.getChannelData(0);
          const chunkMs = (samples.length / inputSampleRate) * 1000;

          let sum = 0;
          for (let i = 0; i < samples.length; i += 8) {
            sum += samples[i] * samples[i];
          }
          const rms = Math.sqrt(sum / Math.max(1, Math.floor(samples.length / 8)));
          inputEnergyRef.current = mutedRef.current ? 0 : Math.min(1, rms * 4.5);

          if (mutedRef.current) {
            liveBargeInMs = 0;
            resetTurnCapture();
            return;
          }

          const pcm16 = downsampleFloat32ToInt16(samples, inputSampleRate, 16000);

          // ---- Mode A: Gemini Live WebSocket Streaming ----
          if (!turnModeRef.current) {
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              wsRef.current.send(
                JSON.stringify({
                  type: 'audio',
                  data: int16ToBase64(pcm16),
                  mimeType: 'audio/pcm;rate=16000',
                })
              );

              // Client-side barge-in playback stop while server VAD drives continuous conversation
              if (orbStateRef.current === 'speaking') {
                if (rms > BARGE_IN_RMS_THRESHOLD) {
                  liveBargeInMs += chunkMs;
                  if (liveBargeInMs >= 180) {
                    liveBargeInMs = 0;
                    liveModelTurnDoneRef.current = true;
                    stopOutputPlayback();
                    setOrbStateSync('interrupted');
                    if (interruptRecoverTimerRef.current !== null) {
                      window.clearTimeout(interruptRecoverTimerRef.current);
                    }
                    interruptRecoverTimerRef.current = window.setTimeout(() => {
                      if (!cancelled && orbStateRef.current === 'interrupted') {
                        setOrbStateSync('listening');
                      }
                    }, 260);
                  }
                } else {
                  liveBargeInMs = 0;
                }
              }
            }
            return;
          }

          // When Browser SpeechRecognition owns input, only update orb energy meter — do not capture WAV turns
          if (speechRecModeRef.current) {
            return;
          }

          // ---- Mode B: Universal Two-Way Audio VAD + Streaming TTS Turn Pipeline ----
          // Maintain rolling ~320ms pre-roll buffer
          preRollChunks.push(pcm16);
          preRollMs += chunkMs;
          while (preRollMs > 340 && preRollChunks.length > 1) {
            const removed = preRollChunks.shift()!;
            preRollMs -= (removed.length / 16000) * 1000;
          }

          // Handle interruption while Nova is speaking or thinking
          if (orbStateRef.current === 'speaking' || orbStateRef.current === 'processing') {
            if (rms > BARGE_IN_RMS_THRESHOLD) {
              turnBargeInMs += chunkMs;
              if (turnBargeInMs >= 180) {
                turnBargeInMs = 0;
                turnAbortRef.current?.abort();
                turnAbortRef.current = null;
                isTurnBusyRef.current = false;
                ttsStreamInFlightRef.current = false;
                stopOutputPlayback();
                setOrbStateSync('interrupted');
                resetTurnCapture();
                turnCapturing = true;
                utteranceChunks = [...preRollChunks];
                turnSpeechMs = chunkMs;
                turnMaxRms = rms;
                if (interruptRecoverTimerRef.current !== null) {
                  window.clearTimeout(interruptRecoverTimerRef.current);
                }
                interruptRecoverTimerRef.current = window.setTimeout(() => {
                  if (!cancelled && orbStateRef.current === 'interrupted') {
                    setOrbStateSync('listening');
                  }
                }, 260);
              }
            } else {
              turnBargeInMs = 0;
            }
            return;
          }

          if (orbStateRef.current !== 'listening' && orbStateRef.current !== 'interrupted') {
            return;
          }

          if (rms > SPEECH_RMS_THRESHOLD) {
            if (!turnCapturing) {
              turnCapturing = true;
              utteranceChunks = [...preRollChunks];
              turnTotalMs = preRollMs;
            } else {
              utteranceChunks.push(pcm16);
              turnTotalMs += chunkMs;
            }
            turnSpeechMs += chunkMs;
            turnSilenceMs = 0;
            if (rms > turnMaxRms) turnMaxRms = rms;
          } else if (turnCapturing) {
            utteranceChunks.push(pcm16);
            turnTotalMs += chunkMs;
            turnSilenceMs += chunkMs;

            if (turnSilenceMs >= 750 || turnTotalMs >= 28_000) {
              const captured = utteranceChunks;
              const speechDuration = turnSpeechMs;
              const peak = turnMaxRms;
              resetTurnCapture();

              if (speechDuration >= MIN_SPEECH_MS && peak >= MIN_PEAK_RMS) {
                void processAudioTurnFromWav(captured);
              }
            }
          }
        };

        if (voiceLiveWebSocketRef.current) {
          await connectWebSocket();
        } else {
          activateTurnBasedVoiceMode();
        }
      } catch (err) {
        if (!cancelled) {
          const domName = err instanceof DOMException ? err.name : err instanceof Error ? err.name : '';
          let msg =
            err instanceof Error ? err.message : 'Microphone permission denied or unavailable.';
          if (domName === 'NotAllowedError' || domName === 'PermissionDeniedError') {
            msg = 'Allow microphone access in your browser or device settings, then tap Try again.';
          } else if (domName === 'NotFoundError' || domName === 'DevicesNotFoundError') {
            msg = 'No microphone was found on this device. Connect a microphone and tap Try again.';
          }
          setStatusError(msg);
          setOrbStateSync('error');
        }
      }
    }

    void startLive();

    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
      manualRetryRef.current = null;
      cleanupSession();
    };
  }, [open, voiceName, cleanupSession, clearSocketTimers, clearTurnTimers, stopOutputPlayback, handleUnlockAudioTap, setOrbStateSync]);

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
                : state === 'error'
                  ? 0.08
                  : 0.05;

      smoothedEnergy += (targetEnergy - smoothedEnergy) * 0.14;
      phase += prefersReducedMotion ? 0.006 : state === 'speaking' ? 0.045 : 0.024;

      const cx = size / 2;
      const cy = size / 2;
      const baseRadius = 74 + smoothedEnergy * 24;

      // Ambient outer blue aura
      const aura = ctx.createRadialGradient(cx, cy, baseRadius * 0.3, cx, cy, baseRadius * 1.75);
      aura.addColorStop(
        0,
        state === 'error'
          ? 'rgba(220, 38, 38, 0.36)'
          : state === 'speaking'
            ? 'rgba(96, 165, 250, 0.55)'
            : 'rgba(59, 130, 246, 0.42)'
      );
      aura.addColorStop(0.55, state === 'error' ? 'rgba(127, 29, 29, 0.16)' : 'rgba(30, 64, 175, 0.16)');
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
      if (state === 'error') {
        coreGrad.addColorStop(0, '#ff9c94');
        coreGrad.addColorStop(0.5, '#ff453a');
        coreGrad.addColorStop(1, '#6b141a');
      } else if (state === 'interrupted') {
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
      ? reconnectAttempt > 0
        ? `Reconnecting… (Attempt ${reconnectAttempt})`
        : 'Connecting...'
      : orbState === 'listening'
        ? muted
          ? 'Microphone muted'
          : 'Listening'
        : orbState === 'processing'
          ? 'Thinking'
          : orbState === 'speaking'
            ? 'Speaking'
            : orbState === 'interrupted'
              ? 'Interrupted'
              : orbState === 'error'
                ? 'Voice unavailable'
                : 'Voice paused';

  return (
    <div
      onPointerDown={handleUnlockAudioTap}
      className="fixed inset-0 z-40 nova-atmosphere-dark flex flex-col justify-between overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Voice Conversation"
    >
      <AmbientBackdrop variant="dark" />

      {/* Top Bar — identical baseline, padding, and action icons as the main chat header */}
      <header className="pt-[max(34px,calc(env(safe-area-inset-top)+24px))] lg:pt-2.5 pb-1.5 pl-[max(6px,env(safe-area-inset-left))] pr-[max(6px,env(safe-area-inset-right))] shrink-0 relative z-30">
        <div className="min-h-[48px] sm:min-h-[52px] px-3 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onOpenMenu}
              className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/8 text-white transition-colors cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="font-display text-sm font-semibold tracking-tight text-white/90 pl-1">
              Voice
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 relative">
            <button
              type="button"
              onClick={onNewConversation}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-white/[0.08] text-white/80 hover:text-white transition-colors cursor-pointer nova-focus-ring"
              aria-label="New chat"
              title="New chat"
            >
              <SquarePen className="w-[18px] h-[18px]" strokeWidth={1.75} />
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setAccountOpen((o) => !o)}
                aria-expanded={accountOpen}
                aria-haspopup="menu"
                aria-label="My account"
                title="My account"
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer nova-focus-ring ${
                  accountOpen
                    ? 'bg-white/12 text-white'
                    : 'hover:bg-white/[0.08] text-white/80 hover:text-white'
                }`}
              >
                <User className="w-[19px] h-[19px]" strokeWidth={1.75} />
              </button>

              <AccountMenu
                open={accountOpen}
                variant="mobile-dropdown"
                user={user}
                isLight={false}
                onOpenSettings={(section) => {
                  setAccountOpen(false);
                  onOpenSettings(section || 'preferences');
                }}
                onOpenMemory={() => {
                  setAccountOpen(false);
                  onOpenMemory();
                }}
                onSignOut={() => {
                  setAccountOpen(false);
                  onSignOut();
                }}
                onClose={() => setAccountOpen(false)}
              />
            </div>

            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-white/8 hover:bg-white/15 text-white transition-colors cursor-pointer"
              aria-label="Exit voice mode"
              title="Exit voice mode"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Center Conversational Orb + Real-Time Progressive Transcript */}
      <div className="relative z-10 flex-1 flex flex-col items-center justify-center gap-5 max-w-xl w-full mx-auto text-center px-5 min-h-0">
        <button
          type="button"
          onClick={() => {
            handleUnlockAudioTap();
            if (orbState === 'speaking') {
              stopOutputPlayback();
              setOrbStateSync('listening');
              resumeSpeechRecRef.current?.();
            }
          }}
          className="relative flex items-center justify-center rounded-full cursor-pointer focus:outline-none"
          aria-label={orbState === 'speaking' ? 'Tap to interrupt Nova' : 'Nova voice orb'}
        >
          <canvas
            ref={canvasRef}
            className="w-[248px] h-[248px] sm:w-[290px] sm:h-[290px]"
            aria-hidden="true"
          />
        </button>

        <p className="text-sm font-medium text-blue-200/90 tracking-wide">
          {stateLabel}
          {orbState === 'speaking' ? ' · Tap orb to interrupt' : ''}
        </p>

        {micNeedsUnlock && !muted && (
          <button
            type="button"
            onClick={handleUnlockAudioTap}
            className="min-h-[40px] px-5 rounded-[50px] bg-blue-600/85 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer transition-colors"
          >
            <Mic className="w-4 h-4" />
            <span>Tap to enable microphone</span>
          </button>
        )}

        {audioNeedsUnlock && (
          <button
            type="button"
            onClick={handleUnlockAudioTap}
            className="min-h-[40px] px-5 rounded-[50px] bg-blue-600/85 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer transition-colors"
          >
            <Volume2 className="w-4 h-4" />
            <span>Tap to play Nova’s voice</span>
          </button>
        )}

        <div className="min-h-[108px] w-full flex flex-col items-center justify-start gap-2.5 px-2">
          {userTranscript && (
            <RollingTranscript
              triggerKey={`${userTranscript}::${assistantTranscript ? 'with-reply' : 'solo'}`}
              maxLines={assistantTranscript ? 2 : 3}
              lineHeightPx={22}
              className="text-sm text-slate-300"
            >
              <span className="text-slate-500 mr-1.5">You:</span>
              {userTranscript}
            </RollingTranscript>
          )}
          {assistantTranscript && (
            <RollingTranscript
              triggerKey={assistantTranscript}
              maxLines={3}
              lineHeightPx={26}
              className="text-base text-white font-medium"
            >
              {assistantTranscript}
            </RollingTranscript>
          )}
          {statusError && (
            <ErrorNotice
              variant="centered"
              icon={
                statusError.toLowerCase().includes('microphone') ||
                statusError.toLowerCase().includes('permission')
                  ? 'mic'
                  : 'alert'
              }
              title={
                statusError.toLowerCase().includes('permission')
                  ? 'Microphone access needed'
                  : 'Voice unavailable'
              }
              message={statusError}
              actionLabel={orbState === 'idle' || orbState === 'error' ? 'Try again' : undefined}
              onAction={() => manualRetryRef.current?.()}
              isLight={false}
            />
          )}
        </div>
      </div>

      {/* Bottom Controls (No phone/call icons) */}
      <div className="relative z-10 flex items-center justify-center gap-6 max-w-md w-full mx-auto pb-[max(24px,calc(env(safe-area-inset-bottom)+8px))] px-5 shrink-0">
        <button
          type="button"
          onClick={() => {
            handleUnlockAudioTap();
            setMuted((m) => {
              const nextMuted = !m;
              mutedRef.current = nextMuted;
              if (nextMuted) {
                try {
                  recognitionRef.current?.abort();
                } catch {
                  // Ignore
                }
              } else {
                resumeSpeechRecRef.current?.();
              }
              return nextMuted;
            });
          }}
          className={`min-h-[56px] min-w-[56px] flex items-center justify-center rounded-full border transition-all cursor-pointer ${
            muted
              ? 'bg-[#DC2626] border-[#EF4444]/60 text-white hover:bg-[#B91C1C]'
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
