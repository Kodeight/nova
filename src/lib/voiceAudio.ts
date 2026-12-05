let sharedOutputCtx: AudioContext | null = null;

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

export function createSafeAudioContext(preferredSampleRate?: number): AudioContext | null {
  const AudioCtx = getAudioContextCtor();
  if (!AudioCtx) return null;
  if (preferredSampleRate) {
    try {
      return new AudioCtx({ sampleRate: preferredSampleRate });
    } catch {
      // Fallback to device default sample rate (e.g., iOS Safari hardware 48kHz)
    }
  }
  try {
    return new AudioCtx();
  } catch {
    return null;
  }
}

/**
 * Must be invoked synchronously inside a user tap/click handler on iOS Safari / PWA
 * so Web Audio playback stays unlocked after async getUserMedia / WebSocket setup.
 */
export function unlockVoiceOutputContext(): AudioContext | null {
  if (!sharedOutputCtx || sharedOutputCtx.state === 'closed') {
    sharedOutputCtx = createSafeAudioContext(24000);
  }
  const ctx = sharedOutputCtx;
  if (!ctx) return null;

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const silent = ctx.createBuffer(1, 1, 24000);
    const src = ctx.createBufferSource();
    src.buffer = silent;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // Ignore unlock failures on restricted contexts
  }

  return ctx;
}

export function getVoiceOutputContext(): AudioContext | null {
  if (!sharedOutputCtx || sharedOutputCtx.state === 'closed') {
    sharedOutputCtx = createSafeAudioContext(24000);
  }
  return sharedOutputCtx;
}

export async function suspendVoiceOutputContext(): Promise<void> {
  if (sharedOutputCtx && sharedOutputCtx.state === 'running') {
    await sharedOutputCtx.suspend().catch(() => undefined);
  }
}

export function downsampleFloat32ToInt16(
  samples: Float32Array,
  fromRate: number,
  toRate = 16000
): Int16Array {
  if (!fromRate || fromRate === toRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = fromRate / toRate;
  const newLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Int16Array(newLength);

  if (ratio > 1) {
    // Average across sample window for cleaner downsampling (44.1kHz / 48kHz -> 16kHz)
    let offsetResult = 0;
    let offsetBuffer = 0;
    while (offsetResult < newLength) {
      const nextOffsetBuffer = Math.min(samples.length, Math.round((offsetResult + 1) * ratio));
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
        accum += samples[i];
        count++;
      }
      const avg = count > 0 ? accum / count : 0;
      const clamped = Math.max(-1, Math.min(1, avg));
      out[offsetResult] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
  } else {
    // Upsample linearly if hardware rate < 16kHz
    for (let i = 0; i < newLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = samples[idx] ?? 0;
      const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
      const interpolated = Math.max(-1, Math.min(1, a + (b - a) * frac));
      out[i] = interpolated < 0 ? interpolated * 0x8000 : interpolated * 0x7fff;
    }
  }

  return out;
}

export function int16ToBase64(int16: Int16Array): string {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + CHUNK)));
  }
  return btoa(binary);
}

export function base64PcmToFloat32(base64: string): Float32Array<ArrayBuffer> {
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

export function parseSampleRateFromMime(mimeType?: string, fallback = 24000): number {
  if (!mimeType) return fallback;
  const match = mimeType.match(/rate=(\d+)/i);
  if (!match) return fallback;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000 ? parsed : fallback;
}

export function encodeWavFileFromInt16Chunks(chunks: Int16Array[], sampleRate = 16000): File {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;

  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  const outInt16 = new Int16Array(buffer, 44, totalSamples);
  let offset = 0;
  for (const chunk of chunks) {
    outInt16.set(chunk, offset);
    offset += chunk.length;
  }

  return new File([buffer], `voice-turn-${Date.now()}.wav`, { type: 'audio/wav' });
}

export function sanitizeSpokenText(input: string): string {
  return input
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+•]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[*_~>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
