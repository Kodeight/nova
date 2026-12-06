import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../lib/authClient';

export type DictationStatus = 'idle' | 'starting' | 'listening' | 'finalizing';

const LEVEL_BAR_COUNT = 14;
const IDLE_LEVELS = Array.from({ length: LEVEL_BAR_COUNT }, () => 0.18);

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onsoundstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function joinSpoken(...parts: string[]): string {
  let out = '';
  for (const raw of parts) {
    const t = raw.trim();
    if (!t) continue;
    if (!out) {
      out = t;
    } else if (/^[,.;:!?)]/.test(t)) {
      out += t;
    } else {
      out += ` ${t}`;
    }
  }
  return out;
}

export function mergeBaseAndTranscript(base: string, spokenRaw: string): string {
  const spoken = spokenRaw.trim();
  if (!spoken) return base;
  if (!base) return spoken;
  const needsSpace = !/\s$/.test(base) && !/^[,.;:!?)]/.test(spoken);
  return needsSpace ? `${base} ${spoken}` : `${base}${spoken}`;
}

export function formatMmSs(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
  const sec = Math.floor(totalSeconds);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function pickSupportedAudioMime(): { recorderMime: string; extension: string } {
  const candidates = [
    { recorderMime: 'audio/webm;codecs=opus', extension: 'webm' },
    { recorderMime: 'audio/webm', extension: 'webm' },
    { recorderMime: 'audio/mp4;codecs=mp4a.40.2', extension: 'm4a' },
    { recorderMime: 'audio/mp4', extension: 'm4a' },
    { recorderMime: 'audio/ogg;codecs=opus', extension: 'ogg' },
  ];
  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.recorderMime)) return c;
    }
  }
  return { recorderMime: '', extension: 'webm' };
}

function detachRecognitionHandlers(rec: SpeechRecognitionInstance): void {
  rec.onstart = null;
  rec.onresult = null;
  rec.onerror = null;
  rec.onsoundstart = null;
  rec.onspeechstart = null;
  rec.onspeechend = null;
  rec.onend = null;
}

interface UseLiveDictationOptions {
  currentText: string;
  onTranscriptChange: (nextText: string) => void;
  onStopped?: () => void;
}

export function useLiveDictation({
  currentText,
  onTranscriptChange,
  onStopped,
}: UseLiveDictationOptions) {
  const [status, setStatus] = useState<DictationStatus>('idle');
  const [durationSec, setDurationSec] = useState(0);
  const [levels, setLevels] = useState<number[]>(IDLE_LEVELS);
  const [error, setError] = useState<string | null>(null);

  const statusRef = useRef<DictationStatus>('idle');
  const setStatusSync = useCallback((next: DictationStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const currentTextRef = useRef(currentText);
  currentTextRef.current = currentText;

  const onTranscriptChangeRef = useRef(onTranscriptChange);
  onTranscriptChangeRef.current = onTranscriptChange;

  const onStoppedRef = useRef(onStopped);
  onStoppedRef.current = onStopped;

  const sessionIdRef = useRef(0);
  const activeRef = useRef(false);
  const stoppingRef = useRef(false);
  const baseTextRef = useRef('');
  const lastEmittedTextRef = useRef('');
  const committedFinalRef = useRef('');
  const sessionFinalRef = useRef('');
  const sessionInterimRef = useRef('');

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const startWatchdogTimerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const speechPulseAtRef = useRef<number>(0);
  const chunkFlushTimerRef = useRef<number | null>(null);
  const fallbackBusyRef = useRef(false);
  const recStartedRef = useRef<boolean>(false);
  const pendingTeardownRef = useRef<Promise<void> | null>(null);

  const emitTranscript = useCallback((nextText: string) => {
    lastEmittedTextRef.current = nextText;
    currentTextRef.current = nextText;
    onTranscriptChangeRef.current(nextText);
  }, []);

  const syncManualEdit = useCallback((nextText: string) => {
    currentTextRef.current = nextText;
    if (!activeRef.current) return;
    if (nextText !== lastEmittedTextRef.current) {
      // User edited text manually while dictating: preserve their edit as the new base
      baseTextRef.current = nextText;
      lastEmittedTextRef.current = nextText;
      committedFinalRef.current = '';
      sessionFinalRef.current = '';
      sessionInterimRef.current = '';
    }
  }, []);

  const stopMeterAndTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (pulseTimerRef.current !== null) {
      window.clearInterval(pulseTimerRef.current);
      pulseTimerRef.current = null;
    }
    if (chunkFlushTimerRef.current !== null) {
      window.clearInterval(chunkFlushTimerRef.current);
      chunkFlushTimerRef.current = null;
    }
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (startWatchdogTimerRef.current !== null) {
      window.clearTimeout(startWatchdogTimerRef.current);
      startWatchdogTimerRef.current = null;
    }
    if (meterRafRef.current !== null) {
      window.cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    setLevels(IDLE_LEVELS);
  }, []);

  const stopMediaTracks = useCallback(() => {
    if (mediaStreamRef.current) {
      for (const t of mediaStreamRef.current.getTracks()) {
        try {
          t.stop();
        } catch {
          // Ignore already stopped track
        }
      }
      mediaStreamRef.current = null;
    }
  }, []);

  const startTimer = useCallback(() => {
    startedAtRef.current = Date.now();
    setDurationSec(0);
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      setDurationSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 250);
  }, []);

  // Gentle organic speech-activity level animation when Web Speech API owns the mic exclusively
  const startActivityMeter = useCallback(() => {
    if (pulseTimerRef.current !== null) window.clearInterval(pulseTimerRef.current);
    pulseTimerRef.current = window.setInterval(() => {
      const sinceSpeech = Date.now() - speechPulseAtRef.current;
      const activeEnergy = sinceSpeech < 650 ? 0.72 : 0.22;
      setLevels(
        Array.from({ length: LEVEL_BAR_COUNT }, (_, idx) => {
          const wave = Math.sin(Date.now() / 130 + idx * 0.75) * 0.22;
          return Math.max(0.16, Math.min(1, activeEnergy + wave));
        })
      );
    }, 85);
  }, []);

  const attachAudioAnalyser = useCallback((stream: MediaStream) => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.68;
      src.connect(analyser);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const timeData = new Uint8Array(analyser.fftSize);

      let lastSample = 0;
      const tick = (now: number) => {
        if (now - lastSample > 55) {
          lastSample = now;
          analyser.getByteFrequencyData(freqData);
          analyser.getByteTimeDomainData(timeData);

          let sumSq = 0;
          for (let j = 0; j < timeData.length; j++) {
            const c = (timeData[j] - 128) / 128;
            sumSq += c * c;
          }
          const rms = Math.min(1, Math.sqrt(sumSq / timeData.length) * 3.2);
          const half = (LEVEL_BAR_COUNT - 1) / 2;
          const next = Array.from({ length: LEVEL_BAR_COUNT }, (_, i) => {
            const dist = Math.abs(i - half) / half;
            const binIdx = Math.min(freqData.length - 1, 1 + Math.round(dist * 14));
            const combined = (freqData[binIdx] / 210) * 0.65 + rms * (1 - dist * 0.3) * 0.5;
            return Math.max(0.16, Math.min(1, combined));
          });
          setLevels(next);
        }
        meterRafRef.current = window.requestAnimationFrame(tick);
      };
      meterRafRef.current = window.requestAnimationFrame(tick);
    } catch {
      // Decorative meter only
    }
  }, []);

  const teardownAll = useCallback(
    (abortRecognition: boolean): Promise<void> => {
      activeRef.current = false;
      fallbackBusyRef.current = false;
      stopMeterAndTimer();

      const rec = recognitionRef.current;
      recognitionRef.current = null;
      const wasStarted = recStartedRef.current;
      recStartedRef.current = false;

      let recWaitPromise = Promise.resolve();
      if (rec) {
        recWaitPromise = new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            detachRecognitionHandlers(rec);
            resolve();
          };
          const guard = window.setTimeout(done, abortRecognition ? 240 : 320);
          rec.onstart = null;
          rec.onresult = null;
          rec.onsoundstart = null;
          rec.onspeechstart = null;
          rec.onspeechend = null;
          rec.onerror = () => {
            window.clearTimeout(guard);
            done();
          };
          rec.onend = () => {
            window.clearTimeout(guard);
            done();
          };
          try {
            if (abortRecognition || !wasStarted) {
              rec.abort();
            } else {
              rec.stop();
            }
          } catch {
            window.clearTimeout(guard);
            done();
          }
        });
      }

      const mr = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (mr) {
        mr.ondataavailable = null;
        mr.onstop = null;
        if (mr.state !== 'inactive') {
          try {
            mr.stop();
          } catch {
            // Ignore
          }
        }
      }
      stopMediaTracks();

      const tracked = recWaitPromise.finally(() => {
        if (pendingTeardownRef.current === tracked) {
          pendingTeardownRef.current = null;
        }
      });
      pendingTeardownRef.current = tracked;
      return tracked;
    },
    [stopMediaTracks, stopMeterAndTimer]
  );

  const transcribeBlobAndAppend = useCallback(
    async (
      blob: Blob,
      ext: string,
      targetSessionId: number,
      allowWhileStopping = false
    ): Promise<void> => {
      if (blob.size < 400) return;
      if (!allowWhileStopping && sessionIdRef.current !== targetSessionId) return;
      const cleanMime = (blob.type || 'audio/webm').split(';')[0].trim();
      const file = new File([blob], `dictation.${ext}`, { type: cleanMime });
      const formData = new FormData();
      formData.append('audio', file);

      const res = await apiFetch('/api/audio/transcribe', {
        method: 'POST',
        timeoutMs: 12_000,
        body: formData,
      });

      if (!allowWhileStopping && sessionIdRef.current !== targetSessionId) return;

      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Voice transcription is unavailable right now.');
      }

      const data = (await res.json()) as { text?: string };
      const piece = (data.text ?? '').trim();
      if (piece && (allowWhileStopping || sessionIdRef.current === targetSessionId)) {
        committedFinalRef.current = joinSpoken(committedFinalRef.current, piece);
        emitTranscript(mergeBaseAndTranscript(baseTextRef.current, committedFinalRef.current));
      }
    },
    [emitTranscript]
  );

  // Fallback dictation mode when Web Speech API is unsupported or blocked
  const startServerChunkFallback = useCallback(
    async (targetSessionId: number): Promise<boolean> => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function' ||
        typeof MediaRecorder === 'undefined'
      ) {
        setError('Live voice transcription is not supported in this browser.');
        return false;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });

        if (!activeRef.current || sessionIdRef.current !== targetSessionId) {
          for (const t of stream.getTracks()) t.stop();
          return false;
        }

        mediaStreamRef.current = stream;
        attachAudioAnalyser(stream);
        startTimer();

        const choice = pickSupportedAudioMime();
        fallbackBusyRef.current = false;

        const launchSegmentRecorder = () => {
          if (!activeRef.current || !mediaStreamRef.current || sessionIdRef.current !== targetSessionId) {
            return;
          }
          const rec = choice.recorderMime
            ? new MediaRecorder(mediaStreamRef.current, { mimeType: choice.recorderMime })
            : new MediaRecorder(mediaStreamRef.current);
          mediaRecorderRef.current = rec;
          const segmentChunks: Blob[] = [];

          rec.ondataavailable = (ev: BlobEvent) => {
            if (ev.data && ev.data.size > 0) {
              segmentChunks.push(ev.data);
            }
          };

          rec.onstop = async () => {
            const cleanMime = (rec.mimeType || choice.recorderMime || 'audio/webm').split(';')[0].trim();
            const blob = new Blob(segmentChunks, { type: cleanMime });
            const isStopping = !activeRef.current;
            if (blob.size >= 400 && (!fallbackBusyRef.current || isStopping)) {
              fallbackBusyRef.current = true;
              try {
                await transcribeBlobAndAppend(blob, choice.extension, targetSessionId, isStopping);
              } catch (err) {
                if (activeRef.current && sessionIdRef.current === targetSessionId) {
                  setError(
                    err instanceof Error
                      ? err.message
                      : 'Voice transcription is unavailable in this browser.'
                  );
                  await teardownAll(true);
                  setStatusSync('idle');
                  onStoppedRef.current?.();
                }
              } finally {
                fallbackBusyRef.current = false;
              }
            }
          };

          rec.start();
        };

        launchSegmentRecorder();

        // Periodically flush short segments so words stream into the input while speaking
        chunkFlushTimerRef.current = window.setInterval(() => {
          if (!activeRef.current || sessionIdRef.current !== targetSessionId) return;
          const cur = mediaRecorderRef.current;
          if (cur && cur.state === 'recording' && !fallbackBusyRef.current) {
            cur.stop();
            launchSegmentRecorder();
          }
        }, 3500);

        setStatusSync('listening');
        return true;
      } catch (err) {
        stopMeterAndTimer();
        stopMediaTracks();
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setError('Microphone permission was denied. Allow mic access in your browser settings.');
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setError('No microphone device was found.');
        } else {
          setError('Could not access the microphone for voice dictation.');
        }
        return false;
      }
    },
    [
      attachAudioAnalyser,
      setStatusSync,
      startTimer,
      stopMediaTracks,
      stopMeterAndTimer,
      teardownAll,
      transcribeBlobAndAppend,
    ]
  );

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      void teardownAll(true);
    };
  }, [teardownAll]);

  const startDictation = useCallback(async () => {
    if (statusRef.current !== 'idle' || stoppingRef.current) return;
    setError(null);

    // Wait for any previous SpeechRecognition teardown to finish before starting a new session
    if (pendingTeardownRef.current) {
      await pendingTeardownRef.current.catch(() => undefined);
    }
    if (statusRef.current !== 'idle' || stoppingRef.current) return;

    await teardownAll(true);
    const mySessionId = ++sessionIdRef.current;

    baseTextRef.current = currentTextRef.current;
    lastEmittedTextRef.current = currentTextRef.current;
    committedFinalRef.current = '';
    sessionFinalRef.current = '';
    sessionInterimRef.current = '';
    fallbackBusyRef.current = false;
    activeRef.current = true;
    setStatusSync('starting');

    const SpeechRec = getSpeechRecognitionCtor();
    if (!SpeechRec) {
      const ok = await startServerChunkFallback(mySessionId);
      if (!ok && sessionIdRef.current === mySessionId) {
        activeRef.current = false;
        setStatusSync('idle');
      }
      return;
    }

    const fallbackToServerOrReset = async (errorMessage: string) => {
      await teardownAll(true);
      if (sessionIdRef.current !== mySessionId) return;
      activeRef.current = true;
      const ok = await startServerChunkFallback(mySessionId);
      if (!ok && sessionIdRef.current === mySessionId) {
        activeRef.current = false;
        setError(errorMessage);
        setDurationSec(0);
        setStatusSync('idle');
      }
    };

    const startRecognitionInstance = (retryAttempt = 0) => {
      if (!activeRef.current || stoppingRef.current || sessionIdRef.current !== mySessionId) return;

      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
      recStartedRef.current = false;
      recognitionRef.current = rec;

      const clearStartWatchdog = () => {
        if (startWatchdogTimerRef.current !== null) {
          window.clearTimeout(startWatchdogTimerRef.current);
          startWatchdogTimerRef.current = null;
        }
      };

      rec.onstart = () => {
        if (!activeRef.current || sessionIdRef.current !== mySessionId || recognitionRef.current !== rec) {
          return;
        }
        clearStartWatchdog();
        recStartedRef.current = true;
        setStatusSync('listening');
      };

      rec.onsoundstart = () => {
        speechPulseAtRef.current = Date.now();
      };
      rec.onspeechstart = () => {
        speechPulseAtRef.current = Date.now();
      };

      rec.onresult = (ev) => {
        if (!activeRef.current || sessionIdRef.current !== mySessionId || recognitionRef.current !== rec) {
          return;
        }
        clearStartWatchdog();
        recStartedRef.current = true;
        setStatusSync('listening');
        speechPulseAtRef.current = Date.now();

        let finalInSession = '';
        let interimInSession = '';
        for (let i = 0; i < ev.results.length; i++) {
          const res = ev.results[i];
          const piece = res?.[0]?.transcript ?? '';
          if (!piece) continue;
          if (res.isFinal) {
            finalInSession = joinSpoken(finalInSession, piece);
          } else {
            interimInSession = joinSpoken(interimInSession, piece);
          }
        }
        sessionFinalRef.current = finalInSession;
        sessionInterimRef.current = interimInSession;

        const combined = joinSpoken(committedFinalRef.current, finalInSession, interimInSession);
        if (combined) {
          emitTranscript(mergeBaseAndTranscript(baseTextRef.current, combined));
        }
      };

      rec.onerror = (ev) => {
        if (!activeRef.current || sessionIdRef.current !== mySessionId || recognitionRef.current !== rec) {
          return;
        }
        const code = ev?.error || '';
        if (code === 'no-speech') {
          return;
        }
        clearStartWatchdog();

        if (code === 'aborted') {
          detachRecognitionHandlers(rec);
          recognitionRef.current = null;
          recStartedRef.current = false;
          if (retryAttempt < 2) {
            if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
            retryTimerRef.current = window.setTimeout(() => {
              retryTimerRef.current = null;
              startRecognitionInstance(retryAttempt + 1);
            }, 220);
            return;
          }
          void fallbackToServerOrReset('Speech recognition was interrupted. Please try again.');
          return;
        }

        if (code === 'not-allowed') {
          void teardownAll(true).then(() => {
            if (sessionIdRef.current === mySessionId) {
              setError('Microphone permission was denied. Allow mic access in your browser settings.');
              setDurationSec(0);
              setStatusSync('idle');
            }
          });
          return;
        }

        if (code === 'audio-capture' && !recStartedRef.current && retryAttempt < 2) {
          detachRecognitionHandlers(rec);
          recognitionRef.current = null;
          if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            startRecognitionInstance(retryAttempt + 1);
          }, 240);
          return;
        }

        const msg =
          code === 'network'
            ? 'Speech recognition network error. Please try again.'
            : code === 'audio-capture'
              ? 'No microphone input was detected. Check your microphone connection.'
              : 'Browser speech dictation is unavailable right now.';
        void fallbackToServerOrReset(msg);
      };

      rec.onend = () => {
        if (!activeRef.current || sessionIdRef.current !== mySessionId || recognitionRef.current !== rec) {
          return;
        }
        clearStartWatchdog();
        detachRecognitionHandlers(rec);
        recognitionRef.current = null;
        recStartedRef.current = false;

        // Commit anything heard in this continuous window before transparently resuming
        committedFinalRef.current = joinSpoken(
          committedFinalRef.current,
          sessionFinalRef.current,
          sessionInterimRef.current
        );
        sessionFinalRef.current = '';
        sessionInterimRef.current = '';

        if (retryTimerRef.current !== null) {
          window.clearTimeout(retryTimerRef.current);
        }
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          startRecognitionInstance(0);
        }, 120);
      };

      try {
        rec.start();
        clearStartWatchdog();
        startWatchdogTimerRef.current = window.setTimeout(() => {
          startWatchdogTimerRef.current = null;
          if (
            activeRef.current &&
            sessionIdRef.current === mySessionId &&
            recognitionRef.current === rec &&
            !recStartedRef.current
          ) {
            void fallbackToServerOrReset('Could not start microphone dictation. Please try again.');
          }
        }, 2500);
      } catch (err) {
        clearStartWatchdog();
        detachRecognitionHandlers(rec);
        recognitionRef.current = null;
        if (retryAttempt < 2 && activeRef.current && sessionIdRef.current === mySessionId) {
          if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            startRecognitionInstance(retryAttempt + 1);
          }, 220);
          return;
        }
        const msg =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Microphone permission was denied. Allow mic access in your browser settings.'
            : 'Could not start speech recognition. Please try again.';
        void fallbackToServerOrReset(msg);
      }
    };

    startTimer();
    startActivityMeter();
    startRecognitionInstance(0);
  }, [
    emitTranscript,
    setStatusSync,
    startActivityMeter,
    startServerChunkFallback,
    startTimer,
    teardownAll,
  ]);

  // Stop recording and KEEP all typed & transcribed text inside the input box, then focus input
  const stopDictation = useCallback(async (): Promise<string> => {
    if (statusRef.current === 'idle') return currentTextRef.current;
    if (stoppingRef.current) {
      if (pendingTeardownRef.current) {
        await pendingTeardownRef.current.catch(() => undefined);
      }
      return currentTextRef.current;
    }

    stoppingRef.current = true;
    activeRef.current = false;

    try {
      const mr = mediaRecorderRef.current;
      if (mr && mr.state === 'recording') {
        const stopSessionId = sessionIdRef.current;
        setStatusSync('finalizing');
        stopMeterAndTimer();
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const guardTimer = window.setTimeout(finish, 4000);
          const origOnStop = mr.onstop;
          mr.onstop = async (ev) => {
            try {
              if (typeof origOnStop === 'function') {
                await origOnStop.call(mr, ev);
              }
            } finally {
              window.clearTimeout(guardTimer);
              finish();
            }
          };
          try {
            mr.stop();
          } catch {
            window.clearTimeout(guardTimer);
            finish();
          }
        });
        if (sessionIdRef.current === stopSessionId) {
          sessionIdRef.current += 1;
        }
        mediaRecorderRef.current = null;
        fallbackBusyRef.current = false;
        stopMediaTracks();
        const preserved = currentTextRef.current;
        committedFinalRef.current = '';
        sessionFinalRef.current = '';
        sessionInterimRef.current = '';
        baseTextRef.current = preserved;
        setDurationSec(0);
        setStatusSync('idle');
        onStoppedRef.current?.();
        return preserved;
      }

      // Gracefully stop Web Speech API while letting any final buffered result flush briefly (up to 180ms)
      const rec = recognitionRef.current;
      if (rec && recStartedRef.current) {
        setStatusSync('finalizing');
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const timer = window.setTimeout(finish, 180);
          const origEnd = rec.onend;
          rec.onend = () => {
            window.clearTimeout(timer);
            finish();
            void origEnd;
          };
          rec.onerror = () => {
            window.clearTimeout(timer);
            finish();
          };
          try {
            rec.stop();
          } catch {
            window.clearTimeout(timer);
            finish();
          }
        });
      }

      sessionIdRef.current += 1;

      const finalMerged = joinSpoken(
        committedFinalRef.current,
        sessionFinalRef.current,
        sessionInterimRef.current
      );
      let finalText = currentTextRef.current;
      if (finalMerged) {
        finalText = mergeBaseAndTranscript(baseTextRef.current, finalMerged);
        emitTranscript(finalText);
      }

      committedFinalRef.current = '';
      sessionFinalRef.current = '';
      sessionInterimRef.current = '';
      baseTextRef.current = finalText;

      await teardownAll(false);
      setDurationSec(0);
      setStatusSync('idle');
      onStoppedRef.current?.();
      return finalText;
    } finally {
      stoppingRef.current = false;
    }
  }, [emitTranscript, setStatusSync, stopMediaTracks, stopMeterAndTimer, teardownAll]);

  // Cancel dictation and discard newly transcribed text (restoring pre-dictation text)
  const cancelDictation = useCallback(() => {
    if (statusRef.current === 'idle') return;
    sessionIdRef.current += 1;
    const baseToRestore = baseTextRef.current;
    void teardownAll(true);
    committedFinalRef.current = '';
    sessionFinalRef.current = '';
    sessionInterimRef.current = '';
    emitTranscript(baseToRestore);
    setDurationSec(0);
    setStatusSync('idle');
    onStoppedRef.current?.();
  }, [emitTranscript, setStatusSync, teardownAll]);

  return {
    status,
    durationSec,
    levels,
    error,
    clearError: () => setError(null),
    syncManualEdit,
    startDictation,
    stopDictation,
    cancelDictation,
  };
}
