export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const VIDEO_EXTS = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus']);
const IMAGE_EXTS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'heic',
  'heif',
  'svg',
  'avif',
  'bmp',
]);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'rar', '7z', 'bz2']);
const CODE_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'go',
  'rs',
  'java',
  'c',
  'cpp',
  'h',
  'hpp',
  'css',
  'scss',
  'html',
  'json',
  'yaml',
  'yml',
  'toml',
  'sql',
  'sh',
  'bash',
  'md',
  'xml',
]);

function getExtension(name: string): string {
  const base = name.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).trim().toLowerCase();
}

export function inferAttachmentCategory(name: string, mimeType: string): string {
  const mime = (mimeType || '').toLowerCase();
  const ext = getExtension(name);

  if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
  if (mime.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
  if (mime.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio';
  if (
    mime.includes('zip') ||
    mime.includes('tar') ||
    mime.includes('compressed') ||
    ARCHIVE_EXTS.has(ext)
  ) {
    return 'archive';
  }
  if (CODE_EXTS.has(ext) || mime === 'application/json' || mime === 'text/javascript') {
    return 'code';
  }
  return 'document';
}

const MIME_EXT_MAP: Record<string, string> = {
  'application/pdf': 'PDF',
  'text/plain': 'TXT',
  'text/csv': 'CSV',
  'text/markdown': 'MD',
  'application/json': 'JSON',
  'application/zip': 'ZIP',
  'application/x-zip-compressed': 'ZIP',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'application/msword': 'DOC',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'XLSX',
  'application/vnd.ms-excel': 'XLS',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'PPTX',
  'audio/mpeg': 'MP3',
  'audio/mp4': 'M4A',
  'audio/wav': 'WAV',
  'audio/webm': 'WEBM',
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
  'video/webm': 'WEBM',
};

export function getAttachmentExtensionLabel(name: string, mimeType: string): string {
  const ext = getExtension(name);
  if (ext && ext.length <= 6) {
    return ext.toUpperCase();
  }
  const mime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (MIME_EXT_MAP[mime]) return MIME_EXT_MAP[mime];
  if (mime.includes('/')) {
    const sub = mime.split('/')[1].replace(/^x-/, '').slice(0, 6);
    if (sub) return sub.toUpperCase();
  }
  return 'FILE';
}
