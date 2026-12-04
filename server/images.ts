import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { UPLOAD_DIR, createAttachmentRecord } from './db.ts';
import { signFileAccessToken } from './auth.ts';

export interface ImageGenerationCapabilities {
  available: boolean;
  providerName: string | null;
  reason?: string;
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

export async function generateFreeImage(
  userId: string,
  prompt: string
): Promise<{
  id: string;
  url: string;
  provider: string;
}> {
  const cleanPrompt = prompt.trim().slice(0, 1000);
  if (!cleanPrompt) {
    throw new Error('Image prompt cannot be empty.');
  }

  const hfToken = getHfToken();
  let imageBuffer: Buffer | null = null;
  let mimeType = 'image/jpeg';
  let internalProvider = '';

  if (hfToken) {
    try {
      const res = await fetch(
        'https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${hfToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ inputs: cleanPrompt }),
        }
      );
      if (res.ok) {
        const arrayBuf = await res.arrayBuffer();
        imageBuffer = Buffer.from(arrayBuf);
        mimeType = res.headers.get('content-type') || 'image/jpeg';
        internalProvider = 'hf:flux-schnell';
      }
    } catch {
      // Fall through to keyless image engine
    }
  }

  if (!imageBuffer) {
    const encoded = encodeURIComponent(cleanPrompt);
    const seed = Math.floor(Math.random() * 1_000_000);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35_000);
    try {
      const res = await fetch(
        `https://image.pollinations.ai/prompt/${encoded}?width=1024&height=1024&seed=${seed}&nologo=true`,
        { signal: controller.signal }
      );
      clearTimeout(timeout);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const ct = res.headers.get('content-type') || '';
      if (!ct.startsWith('image/')) {
        throw new Error('Invalid image response');
      }
      imageBuffer = Buffer.from(await res.arrayBuffer());
      mimeType = ct.split(';')[0];
      internalProvider = 'pollinations:flux';
    } catch {
      clearTimeout(timeout);
      throw new Error(
        'Image generation is temporarily unavailable. Please try again shortly.'
      );
    }
  }

  const id = crypto.randomUUID();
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
    metadata: { generated: true, prompt: cleanPrompt, providerInternal: internalProvider },
    storagePath,
    previewPath: storagePath,
  });

  const ft = signFileAccessToken(id, userId);
  return {
    id,
    url: `/api/files/${id}?ft=${ft}`,
    provider: 'NOVA',
  };
}
