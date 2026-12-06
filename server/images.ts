import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { UPLOAD_DIR, createAttachmentRecord } from './db.ts';
import { signFileAccessToken } from './auth.ts';
import { getGeminiClient } from './gemini.ts';
import { generateQuickText } from './providers.ts';

export interface ImageGenerationCapabilities {
  available: boolean;
  providerName: string | null;
  reason?: string;
}

export interface ReferenceImageInput {
  mimeType: string;
  base64Data: string;
  prompt?: string;
}

export interface GenerateImageOptions {
  referenceImages?: ReferenceImageInput[];
  temporary?: boolean;
  aspectRatio?: '1:1' | '3:4' | '4:3' | '9:16' | '16:9';
  isEdit?: boolean;
  onProgress?: (statusText: string) => void;
}

export interface GeneratedImageResult {
  id: string;
  url: string;
  mimeType: string;
  provider: string;
  temporary?: boolean;
}

function getHfToken(): string | undefined {
  const token = process.env.HF_TOKEN?.trim();
  return token && !token.startsWith('MY_') ? token : undefined;
}

export function getFreeImageGenCapabilities(): ImageGenerationCapabilities {
  return {
    available: true,
    providerName: 'Integrated Image Engine',
  };
}

function resolveDimensionsForAspect(aspectRatio?: GenerateImageOptions['aspectRatio']): {
  width: number;
  height: number;
} {
  switch (aspectRatio) {
    case '16:9':
      return { width: 1216, height: 684 };
    case '9:16':
      return { width: 684, height: 1216 };
    case '4:3':
      return { width: 1152, height: 864 };
    case '3:4':
      return { width: 864, height: 1152 };
    default:
      return { width: 1024, height: 1024 };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function synthesizeEditPromptForTextToImage(
  userPrompt: string,
  referenceImages: ReferenceImageInput[]
): Promise<string> {
  const priorDescriptions = referenceImages
    .map((r, idx) => (r.prompt ? `Prior image ${idx + 1}: "${r.prompt}"` : ''))
    .filter(Boolean)
    .join('\n');

  const ai = getGeminiClient();
  if (ai && referenceImages[0]?.base64Data) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const ref = referenceImages[0];
      const visionPrompt = [
        'Describe a single, highly detailed image-generation prompt that applies the user edit to the reference image.',
        priorDescriptions ? `Prior prompt context:\n${priorDescriptions}` : '',
        `Requested edit: "${userPrompt}"`,
        'Preserve the exact subject, pose, composition, style, and important visual details from the image unless explicitly changed by the edit.',
        'Output ONLY the final concise visual prompt (max 140 words), no quotes or commentary.',
      ]
        .filter(Boolean)
        .join('\n\n');

      const res = await withTimeout(
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: ref.mimeType || 'image/jpeg',
                  data: ref.base64Data,
                },
              },
              { text: visionPrompt },
            ],
          },
          config: { abortSignal: controller.signal },
        }),
        10_000,
        'Vision edit synthesis'
      );
      const text = (res.text ?? '').trim();
      if (text) return text.slice(0, 900);
    } catch {
      // Fall through to text synthesis
    } finally {
      clearTimeout(timer);
    }
  }

  if (priorDescriptions) {
    try {
      const merged = await withTimeout(
        generateQuickText(
          'Combine a prior image description and a requested edit into one cohesive, vivid image generation prompt. Keep existing subject, style, and setting unless changed by the edit. Output ONLY the final prompt under 120 words.',
          `${priorDescriptions}\n\nRequested edit: ${userPrompt}`
        ),
        9_000,
        'Text edit synthesis'
      );
      if (merged && merged.trim()) {
        return merged.trim().slice(0, 900);
      }
    } catch {
      // Fall back to deterministic merge
    }
    const base = referenceImages.find((r) => r.prompt)?.prompt || '';
    if (base) {
      return `${base}, edited so that: ${userPrompt}`.slice(0, 900);
    }
  }

  return userPrompt;
}

async function tryGeminiImageGeneration(
  prompt: string,
  options?: GenerateImageOptions
): Promise<{ buffer: Buffer; mimeType: string; internalProvider: string } | null> {
  const ai = getGeminiClient();
  if (!ai) return null;

  const parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [];

  for (const ref of (options?.referenceImages ?? []).slice(0, 2)) {
    if (ref.base64Data && ref.mimeType.startsWith('image/')) {
      parts.push({
        inlineData: {
          mimeType: ref.mimeType,
          data: ref.base64Data,
        },
      });
    }
  }
  parts.push({ text: prompt });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 16_000);
  try {
    const res = await withTimeout(
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite-image',
        contents: { parts },
        config: {
          abortSignal: controller.signal,
          ...(options?.aspectRatio
            ? {
                imageConfig: {
                  aspectRatio: options.aspectRatio,
                },
              }
            : {}),
        },
      }),
      16_000,
      'Gemini image generation'
    );

    for (const part of res.candidates?.[0]?.content?.parts ?? []) {
      const data = part.inlineData?.data;
      if (data) {
        return {
          buffer: Buffer.from(data, 'base64'),
          mimeType: part.inlineData?.mimeType || 'image/png',
          internalProvider: 'gemini:3.1-flash-lite-image',
        };
      }
    }
  } catch {
    // Gracefully fall through to open/keyless engines if paid image tier isn't enabled on key
  } finally {
    clearTimeout(timer);
  }

  return null;
}

export async function generateFreeImage(
  userId: string,
  prompt: string,
  options?: GenerateImageOptions
): Promise<GeneratedImageResult> {
  const cleanPrompt = prompt.trim().slice(0, 1000);
  if (!cleanPrompt) {
    throw new Error('Image prompt cannot be empty.');
  }

  const refImages = (options?.referenceImages ?? []).filter(
    (r) => Boolean(r.base64Data) || Boolean(r.prompt)
  );

  let imageBuffer: Buffer | null = null;
  let mimeType = 'image/jpeg';
  let internalProvider = '';

  // 1. Try Gemini native image generation/editing when key allows it
  const geminiResult = await tryGeminiImageGeneration(cleanPrompt, options);
  if (geminiResult) {
    imageBuffer = geminiResult.buffer;
    mimeType = geminiResult.mimeType;
    internalProvider = geminiResult.internalProvider;
  }

  // If falling back to text-to-image engines while user asked to edit/reference prior images,
  // synthesize a cohesive visual prompt preserving prior image context + edit instructions.
  const effectivePrompt =
    !imageBuffer && refImages.length > 0
      ? await synthesizeEditPromptForTextToImage(cleanPrompt, refImages)
      : cleanPrompt;

  // 2. Optional HF Inference FLUX.1-schnell
  const hfToken = getHfToken();
  if (!imageBuffer && hfToken) {
    try {
      const res = await fetch(
        'https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hfToken}`,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({ inputs: effectivePrompt }),
        }
      );
      if (res.ok) {
        const arrayBuf = await res.arrayBuffer();
        const ct = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
        if (ct.startsWith('image/') && arrayBuf.byteLength > 256) {
          imageBuffer = Buffer.from(arrayBuf);
          mimeType = ct;
          internalProvider = 'hf:flux-schnell';
        }
      }
    } catch {
      // Fall through to keyless image engine
    }
  }

  // 3. Keyless Pollinations image generation (with smart retry on transient error / short cooldown)
  if (!imageBuffer) {
    const { width, height } = resolveDimensionsForAspect(options?.aspectRatio);
    const encoded = encodeURIComponent(effectivePrompt.slice(0, 750));

    for (let attempt = 0; attempt < 3 && !imageBuffer; attempt++) {
      const seed = Math.floor(Math.random() * 1_000_000);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25_000);
      try {
        const res = await fetch(
          `https://image.pollinations.ai/prompt/${encoded}?width=${width}&height=${height}&seed=${seed}&nologo=true`,
          { signal: controller.signal }
        );
        clearTimeout(timeout);
        if (!res.ok) {
          let waitSec = 0;
          try {
            const errTxt = await res.text();
            const m = errTxt.match(/retry\s+after\s+(\d+)s/i);
            if (m?.[1]) waitSec = Number(m[1]);
          } catch {
            // Ignore body parse error
          }
          const maxWait = attempt === 0 ? 48 : 8;
          if (attempt < 2 && waitSec > 0 && waitSec <= maxWait) {
            let remainingMs = (waitSec + 2) * 1000;
            while (remainingMs > 0) {
              const step = Math.min(5000, remainingMs);
              await new Promise((r) => setTimeout(r, step));
              remainingMs -= step;
              if (remainingMs > 0) {
                options?.onProgress?.(options?.isEdit ? 'Editing image...' : 'Creating image...');
              }
            }
            continue;
          }
          throw new Error(`HTTP ${res.status}`);
        }
        const ct = (res.headers.get('content-type') || '').split(';')[0].trim();
        if (!ct.startsWith('image/')) {
          throw new Error('Invalid image response');
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength < 256) {
          throw new Error('Empty image payload');
        }
        imageBuffer = buf;
        mimeType = ct;
        internalProvider = 'pollinations:flux';
      } catch {
        clearTimeout(timeout);
      }
    }

    if (!imageBuffer) {
      throw new Error(
        'Image generation is temporarily busy. Please try again in a few seconds.'
      );
    }
  }

  const id = crypto.randomUUID();

  // Temporary Chat rule: keep zero persistent files/records in DB or gallery
  if (options?.temporary) {
    return {
      id,
      url: `data:${mimeType};base64,${imageBuffer.toString('base64')}`,
      mimeType,
      provider: 'NOVA',
      temporary: true,
    };
  }

  const ext = mimeType.includes('png') ? '.png' : mimeType.includes('webp') ? '.webp' : '.jpg';
  const filename = `${id}${ext}`;
  const storagePath = path.resolve(UPLOAD_DIR, filename);
  if (!storagePath.startsWith(UPLOAD_DIR + path.sep)) {
    throw new Error('Invalid image storage path.');
  }

  fs.writeFileSync(storagePath, imageBuffer);

  createAttachmentRecord(userId, {
    id,
    filename,
    originalName: `generated-${id.slice(0, 8)}${ext}`,
    mimeType,
    sizeBytes: imageBuffer.byteLength,
    category: 'image',
    extractedText: `Generated image prompt: ${cleanPrompt}`,
    metadata: {
      generated: true,
      prompt: cleanPrompt,
      effectivePrompt,
      providerInternal: internalProvider,
    },
    storagePath,
    previewPath: storagePath,
  });

  const ft = signFileAccessToken(id, userId);
  return {
    id,
    url: `/api/files/${id}?ft=${ft}`,
    mimeType,
    provider: 'NOVA',
    temporary: false,
  };
}
