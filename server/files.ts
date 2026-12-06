import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  UPLOAD_DIR,
  createAttachmentRecord,
  getAttachment,
  type AttachmentRecord,
} from './db.ts';
import { getGeminiClient } from './gemini.ts';

const execFileAsync = promisify(execFile);

export type FileCategory = 'image' | 'video' | 'audio' | 'document' | 'code' | 'archive' | 'other';

const CODE_EXTENSIONS = new Set([
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.vue', '.svelte', '.html', '.htm',
  '.css', '.scss', '.sass', '.less', '.py', '.php', '.java', '.c', '.cpp', '.cc',
  '.h', '.hpp', '.cs', '.go', '.rs', '.sql', '.yaml', '.yml', '.toml', '.ini',
  '.conf', '.sh', '.bash', '.zsh', '.fish', '.ps1', '.rb', '.kt', '.kts', '.swift',
  '.r', '.lua', '.dart', '.scala', '.ex', '.exs', '.clj', '.hs', '.graphql', '.gql',
  '.dockerfile', '.gitignore', '.env', '.example', '.prisma', '.proto',
]);

const TEXT_DOC_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.json', '.xml', '.svg', '.log']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.tiff', '.tif', '.heic', '.heif']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac', '.opus', '.weba']);
const ARCHIVE_EXTENSIONS = new Set(['.zip', '.tar', '.tgz', '.gz']);

export function classifyFile(originalName: string, mimeType: string): FileCategory {
  const ext = path.extname(originalName).toLowerCase();
  const mime = (mimeType || '').toLowerCase();
  const base = path.basename(originalName).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext) || mime.startsWith('image/')) {
    return 'image';
  }
  if (
    AUDIO_EXTENSIONS.has(ext) ||
    mime.startsWith('audio/') ||
    (base.startsWith('voice-message') && (ext === '.webm' || ext === '.mp4'))
  ) {
    return 'audio';
  }
  if (VIDEO_EXTENSIONS.has(ext) || mime.startsWith('video/')) return 'video';
  if (ARCHIVE_EXTENSIONS.has(ext) || mimeType.includes('zip') || mimeType.includes('tar') || mimeType.includes('gzip')) {
    return 'archive';
  }
  if (CODE_EXTENSIONS.has(ext) || base === 'dockerfile' || base === 'makefile') return 'code';
  if (
    ext === '.pdf' || ext === '.doc' || ext === '.docx' || ext === '.rtf' ||
    ext === '.csv' || ext === '.xls' || ext === '.xlsx' || ext === '.ods' ||
    ext === '.ppt' || ext === '.pptx' || ext === '.odt' ||
    TEXT_DOC_EXTENSIONS.has(ext) || mimeType.startsWith('text/')
  ) {
    return 'document';
  }
  return 'other';
}

function safeBufferToUtf8(buf: Buffer, maxChars = 120_000): string {
  // Detect likely binary content by checking NUL bytes in sample
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  let nulCount = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) nulCount++;
  }
  if (nulCount > 4) return '';
  return buf.toString('utf8').slice(0, maxChars);
}

function stripRtf(rtf: string): string {
  return rtf
    .replace(/\\par[d]?/g, '\n')
    .replace(/\{\*?\\[^{}]+}|[{}]|\\\n?[A-Za-z]+\n?(?:-?\d+)?[ ]?/g, '')
    .replace(/\s+\n/g, '\n')
    .trim();
}

function ensurePdfDomPolyfills(): void {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.DOMMatrix === 'undefined') {
    g.DOMMatrix = class DOMMatrix {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
      is2D = true;
      isIdentity = true;
    };
  }
  if (typeof g.ImageData === 'undefined') {
    g.ImageData = class ImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    };
  }
  if (typeof g.Path2D === 'undefined') {
    g.Path2D = class Path2D {};
  }
}

async function extractSpreadsheet(filePath: string, ext: string): Promise<string> {
  if (ext === '.csv') {
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.slice(0, 120_000);
  }
  const excelMod = await import('exceljs');
  const ExcelJS = excelMod.default ?? (excelMod as unknown as typeof import('exceljs'));
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);
  const sections: string[] = [];
  workbook.eachSheet((sheet) => {
    const rows: string[] = [];
    const maxRows = Math.min(sheet.rowCount, 400);
    for (let r = 1; r <= maxRows; r++) {
      const row = sheet.getRow(r);
      const vals: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNum) => {
        if (colNum <= 25) {
          const v = cell.text ?? (cell.value !== null && cell.value !== undefined ? String(cell.value) : '');
          vals.push(v.replace(/\|/g, '\\|').replace(/\n/g, ' '));
        }
      });
      if (vals.some((v) => v.trim() !== '')) {
        rows.push(`| ${vals.join(' | ')} |`);
        if (rows.length === 1) {
          rows.push(`| ${vals.map(() => '---').join(' | ')} |`);
        }
      }
    }
    sections.push(
      `### Sheet: ${sheet.name} (${sheet.rowCount} rows × ${sheet.columnCount} cols)\n` +
        rows.join('\n')
    );
  });
  return sections.join('\n\n').slice(0, 120_000);
}

async function extractZipOfficeXml(filePath: string, ext: string): Promise<string> {
  const admMod = await import('adm-zip');
  const AdmZip = admMod.default ?? (admMod as unknown as typeof import('adm-zip'));
  const zip = new AdmZip(filePath);
  const entries = zip.getEntries();
  const texts: string[] = [];

  if (ext === '.pptx') {
    const slides = entries
      .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.entryName))
      .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }));
    for (const slide of slides.slice(0, 60)) {
      const xml = slide.getData().toString('utf8');
      const runs = Array.from(xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)).map((m) => m[1]);
      if (runs.length > 0) {
        texts.push(`Slide ${slide.entryName.match(/\d+/)?.[0] ?? ''}: ${runs.join(' ')}`);
      }
    }
  } else if (ext === '.odt' || ext === '.ods') {
    const contentEntry = entries.find((e) => e.entryName === 'content.xml');
    if (contentEntry) {
      const xml = contentEntry.getData().toString('utf8');
      const stripped = xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      texts.push(stripped);
    }
  }
  return texts.join('\n\n').slice(0, 120_000);
}

async function inspectArchive(filePath: string, ext: string): Promise<{ text: string; metadata: Record<string, unknown> }> {
  if (ext === '.zip') {
    const admMod = await import('adm-zip');
    const AdmZip = admMod.default ?? (admMod as unknown as typeof import('adm-zip'));
    const zip = new AdmZip(filePath);
    const entries = zip.getEntries();
    const treeLines: string[] = [];
    const fileExcerpts: string[] = [];
    let totalExtractedChars = 0;

    for (const entry of entries.slice(0, 300)) {
      treeLines.push(
        `${entry.isDirectory ? '[DIR] ' : '      '}${entry.entryName} (${entry.header.size} bytes)`
      );
      if (
        !entry.isDirectory &&
        totalExtractedChars < 80_000 &&
        entry.header.size > 0 &&
        entry.header.size < 256_000 &&
        !entry.entryName.includes('node_modules/') &&
        !entry.entryName.includes('.git/')
      ) {
        const entryExt = path.extname(entry.entryName).toLowerCase();
        if (CODE_EXTENSIONS.has(entryExt) || TEXT_DOC_EXTENSIONS.has(entryExt)) {
          const text = safeBufferToUtf8(entry.getData(), 10_000);
          if (text.trim()) {
            fileExcerpts.push(`--- ${entry.entryName} ---\n${text}`);
            totalExtractedChars += text.length;
          }
        }
      }
    }

    return {
      metadata: { entryCount: entries.length },
      text: `Archive directory structure (${entries.length} entries):\n${treeLines.join('\n')}\n\nExtracted readable file contents:\n${fileExcerpts.join('\n\n')}`,
    };
  }

  // .tar / .tgz / .tar.gz
  const treeLines: string[] = [];
  const fileExcerpts: string[] = [];
  let totalChars = 0;

  const tarMod = await import('tar');
  const tarList = tarMod.t ?? (tarMod as unknown as { t?: typeof tarMod.t }).t;
  if (!tarList) {
    throw new Error('Archive reader unavailable.');
  }

  await tarList({
    file: filePath,
    onReadEntry: (entry) => {
      if (treeLines.length < 300) {
        treeLines.push(`${entry.type === 'Directory' ? '[DIR] ' : '      '}${entry.path} (${entry.size} bytes)`);
      }
      const entryExt = path.extname(entry.path).toLowerCase();
      const stream = entry as unknown as NodeJS.ReadableStream & { resume?: () => void };
      if (
        entry.type === 'File' &&
        totalChars < 80_000 &&
        entry.size > 0 &&
        entry.size < 150_000 &&
        (CODE_EXTENSIONS.has(entryExt) || TEXT_DOC_EXTENSIONS.has(entryExt))
      ) {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => {
          const txt = safeBufferToUtf8(Buffer.concat(chunks), 8000);
          if (txt.trim()) {
            fileExcerpts.push(`--- ${entry.path} ---\n${txt}`);
            totalChars += txt.length;
          }
        });
      } else {
        stream.resume?.();
      }
    },
  });

  return {
    metadata: { entryCount: treeLines.length },
    text: `Archive directory structure (${treeLines.length} entries shown):\n${treeLines.join('\n')}\n\nExtracted readable file contents:\n${fileExcerpts.join('\n\n')}`,
  };
}

async function transcribeAudioBuffer(audioBuffer: Buffer, mimeType: string): Promise<string> {
  const ai = getGeminiClient();
  if (!ai) return '';
  if (audioBuffer.byteLength > 18 * 1024 * 1024) return '';
  try {
    const res = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: audioBuffer.toString('base64'),
            },
          },
          { text: 'Transcribe this audio accurately.' },
        ],
      },
    });
    return (res.text ?? '').trim();
  } catch {
    return '';
  }
}

async function processVideoFile(
  filePath: string,
  baseId: string
): Promise<{
  extractedText: string;
  metadata: Record<string, unknown>;
  previewPath: string | null;
  framePaths: string[];
}> {
  let duration = 0;
  let width = 0;
  let height = 0;
  let hasAudio = false;
  let codec = 'unknown';

  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      filePath,
    ]);
    const info = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
    };
    duration = Number(info.format?.duration ?? 0);
    for (const s of info.streams ?? []) {
      if (s.codec_type === 'video') {
        width = s.width ?? 0;
        height = s.height ?? 0;
        codec = s.codec_name ?? 'unknown';
      }
      if (s.codec_type === 'audio') {
        hasAudio = true;
      }
    }
  } catch {
    // ffprobe unavailable or unsupported container
  }

  const framePaths: string[] = [];
  const frameCount = duration > 0 ? Math.min(6, Math.max(2, Math.ceil(duration / 8))) : 3;
  for (let i = 0; i < frameCount; i++) {
    const ts = duration > 1 ? ((i + 0.5) / frameCount) * duration : i * 0.5;
    const frameFile = path.resolve(UPLOAD_DIR, `${baseId}_frame_${i}.jpg`);
    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-ss', ts.toFixed(2),
        '-i', filePath,
        '-frames:v', '1',
        '-q:v', '4',
        '-vf', 'scale=720:-2',
        frameFile,
      ]);
      if (fs.existsSync(frameFile)) {
        framePaths.push(frameFile);
      }
    } catch {
      // Skip frame on seek failure
    }
  }

  let audioTranscript = '';
  if (hasAudio) {
    const audioOut = path.resolve(UPLOAD_DIR, `${baseId}_audio.mp3`);
    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i', filePath,
        '-vn',
        '-ac', '1',
        '-ar', '16000',
        '-b:a', '48k',
        '-t', '180',
        audioOut,
      ]);
      if (fs.existsSync(audioOut)) {
        const audioBuf = fs.readFileSync(audioOut);
        audioTranscript = await transcribeAudioBuffer(audioBuf, 'audio/mp3');
        fs.unlinkSync(audioOut);
      }
    } catch {
      if (fs.existsSync(audioOut)) fs.unlinkSync(audioOut);
    }
  }

  const summaryLines = [
    `Video metadata: ${width}x${height}, duration ${duration.toFixed(1)}s, codec ${codec}, audio stream: ${hasAudio ? 'yes' : 'no'}.`,
    `Extracted ${framePaths.length} representative keyframes for visual inspection.`,
  ];
  if (audioTranscript) {
    summaryLines.push(`Audio track transcript:\n${audioTranscript}`);
  } else if (hasAudio) {
    summaryLines.push('Audio track present; no spoken transcript was extracted or transcription was unavailable.');
  }

  return {
    extractedText: summaryLines.join('\n\n'),
    metadata: { duration, width, height, codec, hasAudio, framePaths },
    previewPath: framePaths[0] ?? null,
    framePaths,
  };
}

export async function processUploadedFile(
  userId: string,
  file: Express.Multer.File
): Promise<AttachmentRecord> {
  const id = crypto.randomUUID();
  const rawName = file.originalname || 'attachment';
  const fixedName = Buffer.from(rawName, 'latin1').toString('utf8');
  const originalName = path.basename(fixedName);
  const ext = path.extname(originalName).toLowerCase();
  const category = classifyFile(originalName, file.mimetype);
  const storedFilename = `${id}${ext || '.bin'}`;
  const targetPath = path.resolve(UPLOAD_DIR, storedFilename);

  if (!targetPath.startsWith(UPLOAD_DIR + path.sep)) {
    throw new Error('Invalid storage path.');
  }

  fs.renameSync(file.path, targetPath);

  let extractedText = '';
  let metadata: Record<string, unknown> = {};
  let previewPath: string | null = null;
  let finalMime = file.mimetype || 'application/octet-stream';

  try {
    if (category === 'image') {
      previewPath = targetPath;
      if (ext === '.heic' || ext === '.heif' || ext === '.tiff' || ext === '.tif' || ext === '.bmp') {
        const converted = path.resolve(UPLOAD_DIR, `${id}_preview.jpg`);
        try {
          await execFileAsync('ffmpeg', ['-y', '-i', targetPath, converted]);
          if (fs.existsSync(converted)) {
            previewPath = converted;
            finalMime = 'image/jpeg';
          }
        } catch {
          // Keep original if ffmpeg cannot decode HEIC
        }
      }
      if (ext === '.svg') {
        extractedText = fs.readFileSync(targetPath, 'utf8').slice(0, 60_000);
      }
    } else if (category === 'video') {
      const videoRes = await processVideoFile(targetPath, id);
      extractedText = videoRes.extractedText;
      metadata = videoRes.metadata;
      previewPath = videoRes.previewPath;
    } else if (category === 'audio') {
      const cleanMime = (finalMime.split(';')[0] || '').trim();
      finalMime =
        cleanMime && cleanMime.startsWith('audio/')
          ? cleanMime
          : ext === '.m4a' || ext === '.mp4'
            ? 'audio/mp4'
            : ext === '.ogg'
              ? 'audio/ogg'
              : ext === '.aac'
                ? 'audio/aac'
                : 'audio/webm';
      const audioBuf = fs.readFileSync(targetPath);
      const transcript = await transcribeAudioBuffer(audioBuf, finalMime);
      extractedText = transcript
        ? `Audio transcription (${originalName}):\n${transcript}`
        : `Audio file uploaded (${originalName}, ${file.size} bytes).`;
    } else if (category === 'archive') {
      const arch = await inspectArchive(targetPath, ext);
      extractedText = arch.text;
      metadata = arch.metadata;
    } else if (ext === '.pdf') {
      ensurePdfDomPolyfills();
      const { PDFParse } = await import('pdf-parse');
      const buf = fs.readFileSync(targetPath);
      const parser = new PDFParse({ data: buf });
      try {
        const parsed = await parser.getText();
        extractedText = parsed.text.slice(0, 120_000);
        metadata = { pages: parsed.total };
      } finally {
        await parser.destroy().catch(() => undefined);
      }
    } else if (ext === '.docx') {
      const mammothMod = (await import('mammoth')) as unknown as {
        extractRawText?: (input: { path: string }) => Promise<{ value: string }>;
        default?: { extractRawText?: (input: { path: string }) => Promise<{ value: string }> };
      };
      const extractRawText = mammothMod.extractRawText ?? mammothMod.default?.extractRawText;
      if (!extractRawText) {
        throw new Error('DOCX parser unavailable.');
      }
      const result = await extractRawText({ path: targetPath });
      extractedText = result.value.slice(0, 120_000);
    } else if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') {
      extractedText = await extractSpreadsheet(targetPath, ext);
    } else if (ext === '.pptx' || ext === '.odt' || ext === '.ods') {
      extractedText = await extractZipOfficeXml(targetPath, ext);
    } else if (ext === '.rtf') {
      extractedText = stripRtf(fs.readFileSync(targetPath, 'utf8')).slice(0, 120_000);
    } else {
      const buf = fs.readFileSync(targetPath);
      extractedText = safeBufferToUtf8(buf, 120_000);
      if (!extractedText) {
        extractedText = `Binary file (${originalName}, ${finalMime}, ${file.size} bytes). Direct text extraction is not applicable for this binary format.`;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    extractedText = `File uploaded (${originalName}). Extraction encountered an issue: ${msg}`;
  }

  return createAttachmentRecord(userId, {
    id,
    filename: storedFilename,
    originalName,
    mimeType: finalMime,
    sizeBytes: file.size,
    category,
    extractedText,
    metadata,
    storagePath: targetPath,
    previewPath,
  });
}

export interface PromptAttachmentOptions {
  includeBinaryMedia?: boolean;
  maxTextCharsPerFile?: number;
  maxInlineImages?: number;
}

export function buildAttachmentPartsForPrompt(
  userId: string,
  attachmentIds: string[],
  options: PromptAttachmentOptions = {}
): {
  inlineParts: Array<{ mimeType: string; base64Data: string; filename?: string }>;
  contextText: string;
  hasVision: boolean;
  hasVideo: boolean;
  hasAudio: boolean;
} {
  const includeBinaryMedia = options.includeBinaryMedia !== false;
  const maxTextCharsPerFile = options.maxTextCharsPerFile ?? 45_000;
  const maxInlineImages = options.maxInlineImages ?? 8;

  const inlineParts: Array<{ mimeType: string; base64Data: string; filename?: string }> = [];
  const textBlocks: string[] = [];
  let hasVision = false;
  let hasVideo = false;
  let hasAudio = false;

  for (const id of attachmentIds) {
    const rec = getAttachment(id, userId);
    if (!rec) continue;

    if (rec.category === 'image') {
      const imgPath = rec.previewPath || rec.storagePath;
      const resolved = path.resolve(imgPath);
      if (resolved.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolved)) {
        const mime =
          rec.mimeType === 'image/svg+xml'
            ? 'image/svg+xml'
            : rec.previewPath
              ? 'image/jpeg'
              : rec.mimeType;
        if (
          includeBinaryMedia &&
          inlineParts.length < maxInlineImages &&
          mime !== 'image/svg+xml' &&
          fs.statSync(resolved).size <= 15 * 1024 * 1024
        ) {
          inlineParts.push({
            mimeType: mime,
            base64Data: fs.readFileSync(resolved).toString('base64'),
            filename: rec.originalName,
          });
        }
        if (mime !== 'image/svg+xml') {
          hasVision = true;
        }
      }
      if (rec.extractedText) {
        textBlocks.push(`[Attached Image: ${rec.originalName}]\n${rec.extractedText.slice(0, maxTextCharsPerFile)}`);
      } else {
        textBlocks.push(`[Attached Image: ${rec.originalName} (${rec.mimeType})]`);
      }
    } else if (rec.category === 'video') {
      hasVideo = true;
      hasVision = true;
      if (includeBinaryMedia) {
        const framePaths = Array.isArray(rec.metadata.framePaths)
          ? (rec.metadata.framePaths as string[])
          : [];
        for (const fp of framePaths.slice(0, 6)) {
          if (inlineParts.length >= maxInlineImages) break;
          const resolved = path.resolve(fp);
          if (resolved.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolved)) {
            inlineParts.push({
              mimeType: 'image/jpeg',
              base64Data: fs.readFileSync(resolved).toString('base64'),
              filename: path.basename(resolved),
            });
          }
        }
      }
      textBlocks.push(`[Attached Video: ${rec.originalName}]\n${rec.extractedText.slice(0, maxTextCharsPerFile)}`);
    } else if (rec.category === 'audio') {
      hasAudio = true;
      const resolved = path.resolve(rec.storagePath);
      if (
        includeBinaryMedia &&
        resolved.startsWith(UPLOAD_DIR + path.sep) &&
        fs.existsSync(resolved) &&
        rec.sizeBytes <= 12 * 1024 * 1024
      ) {
        inlineParts.push({
          mimeType: rec.mimeType || 'audio/mpeg',
          base64Data: fs.readFileSync(resolved).toString('base64'),
          filename: rec.originalName,
        });
      }
      textBlocks.push(`[Attached Audio: ${rec.originalName}]\n${rec.extractedText.slice(0, maxTextCharsPerFile)}`);
    } else {
      textBlocks.push(
        `[Attached File: ${rec.originalName} (${rec.category}, ${rec.sizeBytes} bytes)]\n${rec.extractedText.slice(0, maxTextCharsPerFile)}`
      );
    }
  }

  return {
    inlineParts,
    contextText: textBlocks.join('\n\n'),
    hasVision,
    hasVideo,
    hasAudio,
  };
}

export function loadUserImageInlinePart(
  userId: string,
  imageId: string
): { mimeType: string; base64Data: string; filename?: string } | null {
  const rec = getAttachment(imageId, userId);
  if (!rec || rec.category !== 'image') return null;
  const imgPath = rec.previewPath || rec.storagePath;
  const resolved = path.resolve(imgPath);
  if (!resolved.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(resolved)) {
    return null;
  }
  const mime =
    rec.mimeType === 'image/svg+xml'
      ? 'image/svg+xml'
      : rec.previewPath && rec.previewPath !== rec.storagePath
        ? 'image/jpeg'
        : rec.mimeType || 'image/jpeg';
  if (mime === 'image/svg+xml' || fs.statSync(resolved).size > 15 * 1024 * 1024) {
    return null;
  }
  return {
    mimeType: mime,
    base64Data: fs.readFileSync(resolved).toString('base64'),
    filename: rec.originalName,
  };
}

export function parseImageDataUrl(
  dataUrl: string | undefined
): { mimeType: string; base64Data: string } | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  return {
    mimeType: match[1],
    base64Data: match[2],
  };
}

