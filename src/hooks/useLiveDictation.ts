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

function isLikelyIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function joinSpoken(...parts: string[]): string {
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

function mergeBaseAndTranscript(base: string, spokenRaw: string): string {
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

  const activeRef = useRef(false);
  const baseTextRef = useRef('');
  const committedFinalRef = useRef('');
  const sessionFinalRef = useRef('');
  const sessionInterimRef = useRef('');

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const speechPulseAtRef = useRef<number>(0);
  const chunkFlushTimerRef = useRef<number | null>(null);
  const fallbackBusyRef = useRef(false);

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
        t.stop();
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

  // Gentle organic speech-activity level animation when Web Speech API owns the mic exclusively (e.g. iOS)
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

  const transcribeBlobAndAppend = useCallback(async (blob: Blob, ext: string): Promise<void> => {
    if (blob.size < 400) return;
    const cleanMime = (blob.type || 'audio/webm').split(';')[0].trim();
    const file = new File([blob], `dictation.${ext}`, { type: cleanMime });
    const formData = new FormData();
    formData.append('audio', file);

    const res = await apiFetch('/api/audio/transcribe', {
      method: 'POST',
      timeoutMs: 15_000,
      body: formData,
    });

    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(payload.error || 'Voice transcription is unavailable right now.');
    }

    const data = (await res.json()) as { text?: string };
    const piece = (data.text ?? '').trim();
    if (piece) {
      committedFinalRef.current = joinSpoken(committedFinalRef.current, piece);
      onTranscriptChangeRef.current(
        mergeBaseAndTranscript(baseTextRef.current, committedFinalRef.current)
      );
    }
  }, []);

  // Fallback dictation mode when Web Speech API is unsupported or blocked: captures speech chunks and transcribes text into composer
  const startServerChunkFallback = useCallback(async (): Promise<boolean> => {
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

      if (!activeRef.current) {
        for (const t of stream.getTracks()) t.stop();
        return false;
      }

      mediaStreamRef.current = stream;
      attachAudioAnalyser(stream);
      startTimer();

      const choice = pickSupportedAudioMime();
      audioChunksRef.current = [];

      const launchSegmentRecorder = () => {
        if (!activeRef.current || !mediaStreamRef.current) return;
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
          if (blob.size >= 400 && !fallbackBusyRef.current) {
            fallbackBusyRef.current = true;
            try {
              await transcribeBlobAndAppend(blob, choice.extension);
            } catch (err) {
              if (!activeRef.current) {
                setError(
                  err instanceof Error
                    ? err.message
                    : 'Voice transcription is unavailable right now.'
                );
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
        if (!activeRef.current) return;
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
  }, [attachAudioAnalyser, setStatusSync, startTimer, stopMediaTracks, stopMeterAndTimer, transcribeBlobAndAppend]);

  const teardownAll = useCallback(
    (abortRecognition: boolean) => {
      activeRef.current = false;
      stopMeterAndTimer();

      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        try {
          if (abortRecognition) rec.abort();
          else rec.stop();
        } catch {
          // Ignore stop/abort race
        }
      }

      const mr = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (mr && mr.state !== 'inactive') {
        try {
          mr.stop();
        } catch {
          // Ignore
        }
      }
      stopMediaTracks();
    },
    [stopMediaTracks, stopMeterAndTimer]
  );

  useEffect(() => {
    return () => {
      teardownAll(true);
    };
  }, [teardownAll]);

  const startDictation = useCallback(async () => {
    if (statusRef.current !== 'idle') return;
    setError(null);

    baseTextRef.current = currentTextRef.current;
    committedFinalRef.current = '';
    sessionFinalRef.current = '';
    sessionInterimRef.current = '';
    activeRef.current = true;
    setStatusSync('starting');

    const SpeechRec = getSpeechRecognitionCtor();
    if (!SpeechRec) {
      const ok = await startServerChunkFallback();
      if (!ok) {
        activeRef.current = false;
        setStatusSync('idle');
      }
      return;
    }

    const startRecognitionInstance = () => {
      if (!activeRef.current) return;
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
      recognitionRef.current = rec;

      rec.onsoundstart = () => {
        speechPulseAtRef.current = Date.now();
      };
      rec.onspeechstart = () => {
        speechPulseAtRef.current = Date.now();
      };

      rec.onresult = (ev) => {
        if (!activeRef.current) return;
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
        onTranscriptChangeRef.current(mergeBaseAndTranscript(baseTextRef.current, combined));
      };

      rec.onerror = async (ev) => {
        if (!activeRef.current) return;
        const code = ev?.error || '';
        if (code === 'no-speech' || code === 'aborted') {
          return;
        }
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          // On browsers where cloud SpeechRecognition service is disabled, try server transcription fallback before failing
          if (code === 'service-not-allowed') {
            teardownAll(true);
            activeRef.current = true;
            const ok = await startServerChunkFallback();
            if (!ok) {
              activeRef.current = false;
              setStatusSync('idle');
            }
            return;
          }
          teardownAll(true);
          setError('Microphone permission was denied. Allow mic access in your browser settings.');
          setStatusSync('idle');
          return;
        }
        if (code === 'audio-capture') {
          teardownAll(true);
          setError('No microphone input was detected. Check your microphone connection.');
          setStatusSync('idle');
          return;
        }
        if (code === 'network') {
          // Seamless fallback to server audio transcription if browser SpeechRecognition network backend is unreachable
          teardownAll(true);
          activeRef.current = true;
          const ok = await startServerChunkFallback();
          if (!ok) {
            activeRef.current = false;
            setError('Speech recognition network error. Please try again.');
            setStatusSync('idle');
          }
        }
      };

      rec.onend = () => {
        if (!activeRef.current || recognitionRef.current !== rec) return;
        // Commit anything heard in this session before transparently restarting continuous listening
        committedFinalRef.current = joinSpoken(
          committedFinalRef.current,
          sessionFinalRef.current,
          sessionInterimRef.current
        );
        sessionFinalRef.current = '';
        sessionInterimRef.current = '';
        try {
          startRecognitionInstance();
        } catch {
          teardownAll(true);
          setStatusSync('idle');
          onStoppedRef.current?.();
        }
      };

      try {
        rec.start();
        setStatusSync('listening');
      } catch {
        teardownAll(true);
        setError('Could not start speech recognition. Please try again.');
        setStatusSync('idle');
      }
    };

    startTimer();
    startActivityMeter();
    startRecognitionInstance();

    // On non-iOS browsers, optionally grab a lightweight AudioContext meter if permission already allows;
    // on iOS Safari/PWA, avoid dual-opening getUserMedia alongside webkitSpeechRecognition to prevent mic contention.
    if (!isLikelyIOS() && navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((stream) => {
          if (!activeRef.current) {
            for (const t of stream.getTracks()) t.stop();
            return;
          }
          mediaStreamRef.current = stream;
          if (pulseTimerRef.current !== null) {
            window.clearInterval(pulseTimerRef.current);
            pulseTimerRef.current = null;
          }
          attachAudioAnalyser(stream);
        })
        .catch(() => {
          // SpeechRecognition's activity meter remains active if dual mic capture is disallowed
        });
    }
  }, [
    attachAudioAnalyser,
    setStatusSync,
    startActivityMeter,
    startServerChunkFallback,
    startTimer,
    teardownAll,
  ]);

  // Stop recording and KEEP all transcribed text inside the input box, then focus input
  const stopDictation = useCallback(async () => {
    if (statusRef.current === 'idle') return;
    activeRef.current = false;

    const mr = mediaRecorderRef.current;
    if (mr && mr.state === 'recording') {
      setStatusSync('finalizing');
      stopMeterAndTimer();
      await new Promise<void>((resolve) => {
        const origOnStop = mr.onstop;
        mr.onstop = async (ev) => {
          if (typeof origOnStop === 'function') {
            await origOnStop.call(mr, ev);
          }
          resolve();
        };
        try {
          mr.stop();
        } catch {
          resolve();
        }
      });
      mediaRecorderRef.current = null;
      stopMediaTracks();
      setDurationSec(0);
      setStatusSync('idle');
      onStoppedRef.current?.();
      return;
    }

    // Finalize Web Speech API transcript cleanly
    const finalMerged = joinSpoken(
      committedFinalRef.current,
      sessionFinalRef.current,
      sessionInterimRef.current
    );
    if (finalMerged) {
      onTranscriptChangeRef.current(mergeBaseAndTranscript(baseTextRef.current, finalMerged));
    }

    teardownAll(false);
    setDurationSec(0);
    setStatusSync('idle');
    onStoppedRef.current?.();
  }, [setStatusSync, stopMediaTracks, stopMeterAndTimer, teardownAll]);

  // Cancel dictation and discard newly transcribed text (restoring pre-dictation text)
  const cancelDictation = useCallback(() => {
    if (statusRef.current === 'idle') return;
    const baseToRestore = baseTextRef.current;
    // Prevent fallback media recorder onstop from appending text after cancellation
    const mr = mediaRecorderRef.current;
    if (mr) {
      mr.onstop = null;
    }
    teardownAll(true);
    committedFinalRef.current = '';
    sessionFinalRef.current = '';
    sessionInterimRef.current = '';
    onTranscriptChangeRef.current(baseToRestore);
    setDurationSec(0);
    setStatusSync('idle');
    onStoppedRef.current?.();
  }, [setStatusSync, teardownAll]);

  return {
    status,
    durationSec,
    levels,
    error,
    clearError: () => setError(null),
    startDictation,
    stopDictation,
    cancelDictation,
  };
}
