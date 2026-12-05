import { useCallback, useEffect, useRef, useState } from 'react';

export type VoiceRecorderStatus = 'idle' | 'requesting' | 'recording' | 'review' | 'sending';

const LEVEL_BAR_COUNT = 22;
const EMPTY_LEVELS = Array.from({ length: LEVEL_BAR_COUNT }, () => 0.16);

interface AudioMimeChoice {
  recorderMime: string;
  cleanMime: string;
  extension: string;
}

function pickSupportedAudioMime(): AudioMimeChoice {
  const candidates: AudioMimeChoice[] = [
    { recorderMime: 'audio/webm;codecs=opus', cleanMime: 'audio/webm', extension: 'webm' },
    { recorderMime: 'audio/webm', cleanMime: 'audio/webm', extension: 'webm' },
    { recorderMime: 'audio/mp4;codecs=mp4a.40.2', cleanMime: 'audio/mp4', extension: 'm4a' },
    { recorderMime: 'audio/mp4', cleanMime: 'audio/mp4', extension: 'm4a' },
    { recorderMime: 'audio/ogg;codecs=opus', cleanMime: 'audio/ogg', extension: 'ogg' },
    { recorderMime: 'audio/aac', cleanMime: 'audio/aac', extension: 'aac' },
  ];

  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.recorderMime)) {
        return c;
      }
    }
  }

  return { recorderMime: '', cleanMime: 'audio/webm', extension: 'webm' };
}

function extensionForMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('aac')) return 'aac';
  if (lower.includes('wav')) return 'wav';
  return 'webm';
}

export function formatMmSs(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '0:00';
  const sec = Math.floor(totalSeconds);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function useVoiceRecorder() {
  const [status, setStatus] = useState<VoiceRecorderStatus>('idle');
  const [durationSec, setDurationSec] = useState(0);
  const [levels, setLevels] = useState<number[]>(EMPTY_LEVELS);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [recordedFile, setRecordedFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeChoiceRef = useRef<AudioMimeChoice>(pickSupportedAudioMime());
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef<number>(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const cancelledRef = useRef<boolean>(false);
  const stopResolveRef = useRef<((file: File | null) => void) | null>(null);

  const stopMeterAndTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (meterRafRef.current !== null) {
      window.cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    setLevels(EMPTY_LEVELS);
  }, []);

  const stopTracks = useCallback(() => {
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
  }, []);

  const revokePreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
    setRecordedFile(null);
  }, []);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      stopMeterAndTimer();
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // Ignore teardown stop error
        }
      }
      stopTracks();
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, [stopMeterAndTimer, stopTracks]);

  const startRecording = useCallback(async () => {
    if (status !== 'idle') return;
    setError(null);
    revokePreview();
    cancelledRef.current = false;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function' ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError('Audio recording is not supported in this browser or context.');
      return;
    }

    setStatus('requesting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (cancelledRef.current) {
        for (const t of stream.getTracks()) t.stop();
        setStatus('idle');
        return;
      }

      mediaStreamRef.current = stream;
      chunksRef.current = [];
      const choice = pickSupportedAudioMime();
      mimeChoiceRef.current = choice;

      const recorder = choice.recorderMime
        ? new MediaRecorder(stream, { mimeType: choice.recorderMime })
        : new MediaRecorder(stream);

      recorderRef.current = recorder;

      recorder.ondataavailable = (evt: BlobEvent) => {
        if (evt.data && evt.data.size > 0) {
          chunksRef.current.push(evt.data);
        }
      };

      recorder.onerror = () => {
        stopMeterAndTimer();
        stopTracks();
        recorderRef.current = null;
        setError('Recording encountered a microphone error. Please try again.');
        setStatus('idle');
        if (stopResolveRef.current) {
          stopResolveRef.current(null);
          stopResolveRef.current = null;
        }
      };

      recorder.onstop = () => {
        stopMeterAndTimer();
        stopTracks();
        recorderRef.current = null;

        if (cancelledRef.current) {
          chunksRef.current = [];
          setStatus('idle');
          if (stopResolveRef.current) {
            stopResolveRef.current(null);
            stopResolveRef.current = null;
          }
          return;
        }

        const rawMime = recorder.mimeType || mimeChoiceRef.current.recorderMime || 'audio/webm';
        const cleanMime = (rawMime.split(';')[0] || 'audio/webm').trim();
        const blob = new Blob(chunksRef.current, { type: cleanMime });
        chunksRef.current = [];

        if (blob.size === 0) {
          setError('No audio was captured. Speak briefly and try again.');
          setStatus('idle');
          if (stopResolveRef.current) {
            stopResolveRef.current(null);
            stopResolveRef.current = null;
          }
          return;
        }

        const ext = extensionForMime(cleanMime);
        const file = new File([blob], `voice-message-${Date.now()}.${ext}`, {
          type: cleanMime,
        });

        if (stopResolveRef.current) {
          const resolve = stopResolveRef.current;
          stopResolveRef.current = null;
          resolve(file);
          return;
        }

        const url = URL.createObjectURL(blob);
        previewUrlRef.current = url;
        setPreviewUrl(url);
        setRecordedFile(file);
        setStatus('review');
      };

      // Live audio waveform meter via Web Audio API
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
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
          const updateMeter = (now: number) => {
            if (now - lastSample > 50) {
              lastSample = now;
              analyser.getByteFrequencyData(freqData);
              analyser.getByteTimeDomainData(timeData);

              let sumSq = 0;
              for (let j = 0; j < timeData.length; j++) {
                const centered = (timeData[j] - 128) / 128;
                sumSq += centered * centered;
              }
              const rms = Math.min(1, Math.sqrt(sumSq / timeData.length) * 3.2);

              const nextLevels: number[] = [];
              const half = (LEVEL_BAR_COUNT - 1) / 2;
              for (let i = 0; i < LEVEL_BAR_COUNT; i++) {
                const distFromCenter = Math.abs(i - half) / half;
                const binIdx = Math.min(freqData.length - 1, 1 + Math.round(distFromCenter * 14));
                const freqNorm = freqData[binIdx] / 210;
                const combined = freqNorm * 0.68 + rms * (1 - distFromCenter * 0.35) * 0.48;
                nextLevels.push(Math.max(0.16, Math.min(1, combined)));
              }
              setLevels(nextLevels);
            }
            meterRafRef.current = window.requestAnimationFrame(updateMeter);
          };
          meterRafRef.current = window.requestAnimationFrame(updateMeter);
        }
      } catch {
        // Metering is decorative; recording works without AudioContext
      }

      startedAtRef.current = Date.now();
      setDurationSec(0);
      timerRef.current = window.setInterval(() => {
        setDurationSec(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }, 250);

      recorder.start(250);
      setStatus('recording');
    } catch (err) {
      stopMeterAndTimer();
      stopTracks();
      setStatus('idle');
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setError('Microphone permission was denied. Allow mic access in your browser settings.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setError('No microphone device was found.');
      } else {
        setError('Could not access the microphone. Please check permissions and try again.');
      }
    }
  }, [revokePreview, status, stopMeterAndTimer, stopTracks]);

  const stopForReview = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  }, []);

  const stopAndGetFile = useCallback((): Promise<File | null> => {
    if (recordedFile) {
      return Promise.resolve(recordedFile);
    }
    const rec = recorderRef.current;
    if (!rec || rec.state === 'inactive') {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      stopResolveRef.current = resolve;
      rec.stop();
    });
  }, [recordedFile]);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    stopMeterAndTimer();
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // Ignore
      }
    }
    stopTracks();
    revokePreview();
    setDurationSec(0);
    setStatus('idle');
    if (stopResolveRef.current) {
      stopResolveRef.current(null);
      stopResolveRef.current = null;
    }
  }, [revokePreview, stopMeterAndTimer, stopTracks]);

  const markSending = useCallback(() => {
    setStatus('sending');
  }, []);

  const finishSending = useCallback(() => {
    revokePreview();
    setDurationSec(0);
    setStatus('idle');
  }, [revokePreview]);

  return {
    status,
    durationSec,
    levels,
    previewUrl,
    recordedFile,
    error,
    clearError: () => setError(null),
    startRecording,
    stopForReview,
    stopAndGetFile,
    cancel,
    markSending,
    finishSending,
  };
}
