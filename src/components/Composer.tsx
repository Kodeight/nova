import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  AudioLines,
  Camera,
  FileCode2,
  FileText,
  Film,
  FolderArchive,
  Image as ImageIcon,
  Loader2,
  Mic,
  Music,
  Paperclip,
  Plus,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { formatMmSs, useLiveDictation } from '../hooks/useLiveDictation';
import {
  formatAttachmentBytes,
  getAttachmentExtensionLabel,
} from '../lib/attachmentUtils';
import type { ComposerAttachmentItem } from '../types';
import { NovaGlassBar, useElasticInteractive } from './LiquidSurface';

interface ComposerProps {
  value: string;
  onChange: (val: string) => void;
  attachments: ComposerAttachmentItem[];
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onRemoveAttachment: (localId: string) => void;
  onRetryAttachment: (localId: string) => void;
  isStreaming: boolean;
  onSend: () => void;
  onStop: () => void;
  onOpenVoice: () => void;
  onQuickImagePrompt: () => void;
  isLight?: boolean;
  disabled?: boolean;
}

interface AttachmentThumbnailCardProps {
  att: ComposerAttachmentItem;
  isLight: boolean;
  onRemove: (localId: string) => void;
  onRetry: (localId: string) => void;
}

const AttachmentPreviewCard: React.FC<AttachmentThumbnailCardProps> = ({
  att,
  isLight,
  onRemove,
  onRetry,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const previewSrc = att.localPreviewUrl || att.uploaded?.previewUrl || att.uploaded?.url || '';
  const extLabel = getAttachmentExtensionLabel(att.name, att.mimeType);

  useEffect(() => {
    setImgFailed(false);
  }, [previewSrc]);

  if (att.category === 'image') {
    return (
      <div
        className={`group relative w-[60px] h-[60px] sm:w-16 sm:h-16 rounded-[12px] shrink-0 overflow-hidden select-none ${
          att.status === 'error'
            ? isLight
              ? 'bg-red-50 border border-red-300'
              : 'bg-red-950/40 border border-red-400/50'
            : isLight
              ? 'bg-slate-100 border border-slate-200/90'
              : 'bg-[#13161F] border border-white/10'
        }`}
        title={att.name}
      >
        {previewSrc && !imgFailed ? (
          <img
            src={previewSrc}
            alt={att.name}
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className={`w-full h-full object-cover block transition-opacity ${
              att.status === 'uploading' ? 'opacity-65' : 'opacity-100'
            }`}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-0.5 px-1">
            <ImageIcon
              className={`w-4 h-4 ${isLight ? 'text-slate-500' : 'text-slate-400'}`}
            />
            <span
              className={`text-[9px] font-semibold tracking-wide uppercase ${
                isLight ? 'text-slate-500' : 'text-slate-400'
              }`}
            >
              {extLabel}
            </span>
          </div>
        )}

        {att.status === 'uploading' && (
          <div className="absolute inset-0 bg-black/45 backdrop-blur-[1px] flex flex-col items-center justify-center gap-0.5 pointer-events-none">
            <Loader2 className="w-4 h-4 text-white animate-spin" />
            {att.progress > 0 && (
              <span className="text-[9px] font-medium text-white/90 tabular-nums leading-none">
                {att.progress}%
              </span>
            )}
          </div>
        )}

        {att.status === 'error' && (
          <button
            type="button"
            onClick={() => onRetry(att.localId)}
            className="absolute inset-0 bg-black/60 hover:bg-black/70 flex flex-col items-center justify-center gap-0.5 text-red-200 cursor-pointer transition-colors"
            aria-label={`Retry uploading ${att.name}`}
            title={att.error || 'Upload failed — tap to retry'}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="text-[9px] font-medium leading-none">Retry</span>
          </button>
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(att.localId);
          }}
          className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/75 hover:bg-black text-white border border-white/15 flex items-center justify-center shadow-sm transition-colors cursor-pointer z-10"
          aria-label={`Remove ${att.name}`}
          title={`Remove ${att.name}`}
        >
          <X className="w-3 h-3" strokeWidth={2.5} />
        </button>
      </div>
    );
  }

  const renderFileIcon = () => {
    if (att.status === 'uploading') {
      return <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />;
    }
    if (att.status === 'error') {
      return <AlertCircle className="w-4 h-4 text-red-400" />;
    }
    if (att.category === 'video') return <Film className="w-4 h-4 text-sky-400" />;
    if (att.category === 'audio') return <Music className="w-4 h-4 text-violet-400" />;
    if (att.category === 'archive') return <FolderArchive className="w-4 h-4 text-amber-400" />;
    if (att.category === 'code') return <FileCode2 className="w-4 h-4 text-cyan-400" />;
    return <FileText className="w-4 h-4 text-blue-400" />;
  };

  const iconContainerClass =
    att.status === 'error'
      ? isLight
        ? 'bg-red-100'
        : 'bg-red-500/15'
      : att.category === 'video'
        ? isLight
          ? 'bg-sky-100'
          : 'bg-sky-500/15'
        : att.category === 'audio'
          ? isLight
            ? 'bg-violet-100'
            : 'bg-violet-500/15'
          : att.category === 'archive'
            ? isLight
              ? 'bg-amber-100'
              : 'bg-amber-500/15'
            : att.category === 'code'
              ? isLight
                ? 'bg-cyan-100'
                : 'bg-cyan-500/15'
              : isLight
                ? 'bg-blue-50'
                : 'bg-blue-500/15';

  return (
    <div
      className={`group relative h-[60px] sm:h-16 min-w-[168px] max-w-[228px] shrink-0 rounded-[12px] flex items-center gap-2.5 pl-2.5 pr-7 py-2 select-none ${
        att.status === 'error'
          ? isLight
            ? 'bg-red-50/95 border border-red-300 text-slate-900'
            : 'bg-red-950/35 border border-red-400/45 text-slate-100'
          : isLight
            ? 'bg-white/95 border border-slate-200/90 text-slate-800'
            : 'bg-[#13161F]/95 border border-white/[0.08] text-slate-100'
      }`}
      title={att.name}
    >
      <div
        className={`w-9 h-9 rounded-[10px] shrink-0 flex items-center justify-center ${iconContainerClass}`}
      >
        {renderFileIcon()}
      </div>

      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium truncate leading-tight">{att.name}</p>
        {att.status === 'uploading' ? (
          <p
            className={`mt-0.5 text-[10px] font-medium tabular-nums truncate ${
              isLight ? 'text-blue-600' : 'text-blue-300'
            }`}
          >
            Uploading{att.progress > 0 ? ` · ${att.progress}%` : '...'}
          </p>
        ) : att.status === 'error' ? (
          <button
            type="button"
            onClick={() => onRetry(att.localId)}
            className={`mt-0.5 inline-flex items-center gap-1 text-[10px] font-medium cursor-pointer ${
              isLight
                ? 'text-red-600 hover:text-red-700'
                : 'text-red-300 hover:text-red-200'
            }`}
          >
            <RotateCcw className="w-2.5 h-2.5" />
            <span>Failed · Retry</span>
          </button>
        ) : (
          <p
            className={`mt-0.5 flex items-center gap-1 text-[10px] font-medium tracking-wide truncate ${
              isLight ? 'text-slate-500' : 'text-slate-400'
            }`}
          >
            <span className="uppercase">{extLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatAttachmentBytes(att.sizeBytes)}</span>
          </p>
        )}
      </div>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemove(att.localId);
        }}
        className={`absolute top-1.5 right-1.5 w-5 h-5 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
          isLight
            ? 'bg-slate-200/90 hover:bg-slate-300 text-slate-700'
            : 'bg-white/10 hover:bg-white/20 text-slate-300 hover:text-white'
        }`}
        aria-label={`Remove ${att.name}`}
        title={`Remove ${att.name}`}
      >
        <X className="w-3 h-3" strokeWidth={2.5} />
      </button>
    </div>
  );
};

export const Composer: React.FC<ComposerProps> = ({
  value,
  onChange,
  attachments,
  onUploadFiles,
  onRemoveAttachment,
  onRetryAttachment,
  isStreaming,
  onSend,
  onStop,
  onOpenVoice,
  onQuickImagePrompt,
  isLight = false,
  disabled = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const [menuOpen, setMenuOpen] = useState(false);

  const focusInputAtEnd = () => {
    const applyFocus = () => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // Ignore selection errors
      }
    };
    requestAnimationFrame(applyFocus);
    window.setTimeout(applyFocus, 50);
  };

  const dictation = useLiveDictation({
    currentText: value,
    onTranscriptChange: onChange,
    onStopped: focusInputAtEnd,
  });

  // Elastic QuickLiquid interactive refs (strictly anchored, no drag/magnetism)
  const plusBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const voiceChatBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const micBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const sendBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const stopBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const stopDictationBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const cancelDictationBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });

  // Auto-resize textarea naturally as user types or live dictation streams in
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 24), 150);
    el.style.height = `${nextHeight}px`;
    if (dictation.status === 'listening') {
      el.scrollTop = el.scrollHeight;
    }
  }, [value, dictation.status]);

  // Close attachment menu when clicking outside
  useEffect(() => {
    if (!menuOpen) return;
    const handleClick = () => setMenuOpen(false);
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [menuOpen]);

  const hasText = value.trim().length > 0;
  const hasUploading = attachments.some((att) => att.status === 'uploading');
  const hasReadyAttachments = attachments.some((att) => att.status === 'ready' && att.uploaded);
  const canSend = (hasText || hasReadyAttachments) && !hasUploading && !disabled;
  const isDictating = dictation.status !== 'idle';
  const hasAttachments = attachments.length > 0;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      if (window.innerWidth >= 768) {
        e.preventDefault();
        if (canSend && !isStreaming) {
          if (isDictating) {
            void dictation.stopDictation().then(() => onSend());
          } else {
            onSend();
          }
        }
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      onUploadFiles(files);
    }
  };

  const handleMicClick = () => {
    if (disabled || hasUploading || dictation.status !== 'idle') return;
    setMenuOpen(false);
    void dictation.startDictation();
  };

  const handleSendFromComposer = async () => {
    if (!canSend) return;
    if (isDictating) {
      await dictation.stopDictation();
    }
    onSend();
  };

  return (
    <div className="w-full max-w-3xl mx-auto pl-[max(14px,env(safe-area-inset-left))] pr-[max(14px,env(safe-area-inset-right))] sm:px-6 pb-[max(10px,env(safe-area-inset-bottom))] pt-2 relative z-20 shrink-0">
      {/* Inline Speech-to-Text Permission / Support Alert */}
      {dictation.error && (
        <div
          role="alert"
          className="mb-2.5 flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl nova-error-box text-xs"
        >
          <span>{dictation.error}</span>
          <button
            type="button"
            onClick={dictation.clearError}
            className="min-h-[28px] min-w-[28px] flex items-center justify-center rounded-full hover:bg-white/10 shrink-0 cursor-pointer"
            aria-label="Dismiss speech recognition error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Hidden File Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Compact Capsule Composer */}
      <div className="relative">
        {menuOpen && !isDictating && (
          <div
            onClick={(e) => e.stopPropagation()}
            className={`absolute bottom-full left-0 mb-2.5 w-64 rounded-2xl p-2 z-30 shadow-2xl ${
              isLight
                ? 'bg-white/95 border border-slate-200 text-slate-800 backdrop-blur-2xl'
                : 'bg-[#13161F]/95 border border-white/12 text-white backdrop-blur-2xl'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                fileInputRef.current?.click();
              }}
              className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 rounded-xl text-sm transition-colors text-left cursor-pointer ${
                isLight ? 'hover:bg-slate-100' : 'hover:bg-white/8'
              }`}
            >
              <Paperclip className="w-4 h-4 shrink-0" />
              <span>Upload files & archives</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                cameraInputRef.current?.click();
              }}
              className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 rounded-xl text-sm transition-colors text-left cursor-pointer ${
                isLight ? 'hover:bg-slate-100' : 'hover:bg-white/8'
              }`}
            >
              <Camera className="w-4 h-4 shrink-0" />
              <span>Photos & camera</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onQuickImagePrompt();
              }}
              className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 rounded-xl text-sm transition-colors text-left cursor-pointer ${
                isLight ? 'hover:bg-slate-100' : 'hover:bg-white/8'
              }`}
            >
              <ImageIcon className="w-4 h-4 shrink-0" />
              <span>Generate image</span>
            </button>
          </div>
        )}

        <NovaGlassBar
          isLight={isLight}
          borderRadius={hasAttachments || isDictating ? 28 : 50}
          className={`w-full transition-shadow ${
            isLight
              ? 'shadow-[0_6px_18px_rgba(15,23,42,0.07)]'
              : 'shadow-[0_10px_28px_rgba(0,0,0,0.34)]'
          }`}
        >
          {/* Gemini-Style Horizontal Attachment Preview Strip (Inside Composer Top) */}
          {hasAttachments && (
            <div
              className="flex items-center gap-2.5 overflow-x-auto nova-scroll px-3.5 pt-3 pb-1.5"
              style={{ touchAction: 'pan-x pan-y' }}
            >
              {attachments.map((att) => (
                <AttachmentPreviewCard
                  key={att.localId}
                  att={att}
                  isLight={isLight}
                  onRemove={onRemoveAttachment}
                  onRetry={onRetryAttachment}
                />
              ))}
            </div>
          )}

          {/* Slim Live Dictation Telemetry Bar (No red mic icon; clean waveform + timer) */}
          {isDictating && (
            <div
              className={`flex items-center justify-between gap-3 px-4 ${
                hasAttachments ? 'pt-1.5' : 'pt-2.5'
              } pb-1 text-[11px] ${isLight ? 'text-slate-600' : 'text-slate-300'}`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {dictation.status === 'starting' || dictation.status === 'finalizing' ? (
                  <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
                ) : (
                  <span
                    aria-hidden="true"
                    className="w-2 h-2 rounded-full bg-sky-400 animate-pulse shrink-0"
                  />
                )}
                <span className="font-medium truncate">
                  {dictation.status === 'starting'
                    ? 'Starting speech recognition...'
                    : dictation.status === 'finalizing'
                      ? 'Finishing transcript...'
                      : 'Listening — speak naturally'}
                </span>
                <div
                  aria-hidden="true"
                  className="hidden sm:flex items-center gap-[2px] h-3.5 pl-1"
                >
                  {dictation.levels.map((lvl, idx) => (
                    <span
                      key={idx}
                      className={`w-[2px] rounded-full transition-[height] duration-75 ${
                        isLight ? 'bg-blue-600/75' : 'bg-sky-300/85'
                      }`}
                      style={{ height: `${Math.max(3, Math.round(lvl * 14))}px` }}
                    />
                  ))}
                </div>
              </div>

              <span className="font-mono font-medium tabular-nums shrink-0">
                {formatMmSs(dictation.durationSec)}
              </span>
            </div>
          )}

          {/* Main Input Row (Text streams live into this textarea during dictation) */}
          <div className="flex items-end gap-1.5 pl-2.5 pr-2.5 py-1.5">
            {/* Left Slot: Stop Dictation button while recording, otherwise (+) Attach button */}
            {isDictating ? (
              <button
                ref={stopDictationBtnRef}
                type="button"
                onClick={() => void dictation.stopDictation()}
                disabled={dictation.status === 'finalizing'}
                className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full transition-colors shrink-0 cursor-pointer disabled:opacity-50 ${
                  isLight
                    ? 'bg-blue-600 text-white hover:bg-blue-500 shadow-sm'
                    : 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/45 hover:bg-sky-500/30'
                }`}
                aria-label="Stop dictation and continue typing"
                title="Stop dictation & keep editing"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : (
              <button
                ref={plusBtnRef}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen((prev) => !prev);
                }}
                className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full transition-colors shrink-0 cursor-pointer ${
                  isLight
                    ? 'text-slate-700 hover:text-slate-950 hover:bg-slate-900/5'
                    : 'text-slate-300 hover:text-white hover:bg-white/10'
                }`}
                aria-label="Attach files or media"
                title="Attach files, photos, or generate image"
              >
                <Plus
                  className={`w-5 h-5 transition-transform duration-150 ${menuOpen ? 'rotate-45' : ''}`}
                />
              </button>
            )}

            {/* Center: Live Auto-expanding Multiline Input */}
            <textarea
              ref={textareaRef}
              rows={1}
              value={value}
              onChange={(e) => {
                const next = e.target.value;
                dictation.syncManualEdit(next);
                onChange(next);
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={isDictating ? 'Speak now — words appear here...' : 'Ask anything...'}
              aria-label="Message"
              className={`flex-1 resize-none bg-transparent border-0 outline-none py-2.5 px-1 text-[15px] leading-6 max-h-[150px] nova-scroll ${
                isLight
                  ? 'text-slate-900 placeholder:text-slate-500'
                  : 'text-white placeholder:text-slate-400'
              }`}
            />

            {/* Right Slot: Cancel/Send during dictation, or Mic/Voice/Send in idle */}
            <div className="flex items-center gap-1.5 shrink-0 pb-[1px] min-h-[42px]">
              {isDictating ? (
                <>
                  <button
                    ref={cancelDictationBtnRef}
                    type="button"
                    onClick={dictation.cancelDictation}
                    className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full transition-colors cursor-pointer ${
                      isLight
                        ? 'text-slate-600 hover:text-[#DC2626] hover:bg-slate-900/6'
                        : 'text-slate-300 hover:text-[#EF4444] hover:bg-white/10'
                    }`}
                    aria-label="Cancel and discard dictation"
                    title="Discard dictation"
                  >
                    <X className="w-[18px] h-[18px]" />
                  </button>
                  <button
                    ref={sendBtnRef}
                    type="button"
                    onClick={() => void handleSendFromComposer()}
                    disabled={!canSend || dictation.status === 'finalizing'}
                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer shadow-md shadow-blue-600/30 disabled:opacity-40"
                    aria-label="Send message"
                    title="Send"
                  >
                    <ArrowUp className="w-5 h-5" />
                  </button>
                </>
              ) : isStreaming ? (
                <button
                  ref={stopBtnRef}
                  type="button"
                  onClick={onStop}
                  className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full bg-white text-slate-950 hover:bg-slate-200 transition-colors cursor-pointer"
                  aria-label="Stop generating"
                  title="Stop generating"
                >
                  <Square className="w-4 h-4 fill-current" />
                </button>
              ) : hasText || hasAttachments ? (
                <>
                  <button
                    ref={micBtnRef}
                    type="button"
                    onClick={handleMicClick}
                    disabled={disabled || hasUploading}
                    className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-40 ${
                      isLight
                        ? 'text-slate-800 hover:text-slate-950 hover:bg-slate-900/6'
                        : 'text-white hover:bg-white/10'
                    }`}
                    aria-label="Dictate voice to text"
                    title="Dictate voice to text"
                  >
                    <Mic className="w-[19px] h-[19px]" />
                  </button>
                  <button
                    ref={sendBtnRef}
                    type="button"
                    onClick={() => void handleSendFromComposer()}
                    disabled={!canSend}
                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer shadow-md shadow-blue-600/30 disabled:opacity-45"
                    aria-label="Send message"
                    title="Send"
                  >
                    <ArrowUp className="w-5 h-5" />
                  </button>
                </>
              ) : (
                <>
                  <button
                    ref={micBtnRef}
                    type="button"
                    onClick={handleMicClick}
                    disabled={disabled || hasUploading}
                    className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-40 ${
                      isLight
                        ? 'text-slate-800 hover:text-slate-950 hover:bg-slate-900/6'
                        : 'text-white hover:bg-white/10'
                    }`}
                    aria-label="Dictate voice to text"
                    title="Dictate voice to text"
                  >
                    <Mic className="w-[19px] h-[19px]" />
                  </button>
                  <button
                    ref={voiceChatBtnRef}
                    type="button"
                    onClick={onOpenVoice}
                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer shadow-md shadow-blue-600/30"
                    aria-label="Start live voice conversation"
                    title="Live voice conversation"
                  >
                    <AudioLines className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>
          </div>
        </NovaGlassBar>
      </div>
    </div>
  );
};
