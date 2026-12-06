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
import { ErrorNotice } from './ErrorNotice';
import { NovaGlassBar, useElasticInteractive } from './LiquidSurface';

interface ComposerProps {
  value: string;
  onChange: (val: string) => void;
  attachments: ComposerAttachmentItem[];
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onRemoveAttachment: (localId: string) => void;
  onRetryAttachment: (localId: string) => void;
  isStreaming: boolean;
  onSend: (overrideText?: string) => void;
  onStop: () => void;
  onOpenVoice: () => void;
  imageMode?: boolean;
  onToggleImageMode?: (next: boolean) => void;
  onQuickImagePrompt?: () => void;
  focusSignal?: number;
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
  const [imgLoaded, setImgLoaded] = useState(false);
  const previewSrc = att.localPreviewUrl || att.uploaded?.previewUrl || att.uploaded?.url || '';
  const extLabel = getAttachmentExtensionLabel(att.name, att.mimeType);

  useEffect(() => {
    setImgFailed(false);
    setImgLoaded(false);
  }, [previewSrc]);

  if (att.category === 'image') {
    return (
      <div
        className={`group relative w-[60px] h-[60px] sm:w-16 sm:h-16 rounded-[12px] shrink-0 overflow-hidden select-none nova-checkerboard ${
          att.status === 'error'
            ? isLight
              ? 'border border-[#FF3B30]/45'
              : 'border border-[#FF453A]/45'
            : isLight
              ? 'border border-slate-200/90'
              : 'border border-white/12'
        }`}
        title={att.name}
      >
        {previewSrc && !imgFailed ? (
          <>
            {!imgLoaded && (
              <div
                aria-hidden="true"
                className={`absolute inset-0 animate-pulse ${
                  isLight ? 'bg-slate-200/70' : 'bg-white/[0.06]'
                }`}
              />
            )}
            <img
              src={previewSrc}
              alt={att.name}
              referrerPolicy="no-referrer"
              onLoad={() => setImgLoaded(true)}
              onError={() => setImgFailed(true)}
              className={`w-full h-full object-contain block transition-opacity duration-150 ${
                !imgLoaded
                  ? 'opacity-0'
                  : att.status === 'uploading'
                    ? 'opacity-65'
                    : 'opacity-100'
              }`}
            />
          </>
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
      return (
        <AlertCircle
          className={`w-4 h-4 ${isLight ? 'text-[#D70015]' : 'text-[#FF453A]'}`}
        />
      );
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
        ? 'bg-[#FF3B30]/12'
        : 'bg-[#FF453A]/16'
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
            ? 'bg-white/95 border border-[#FF3B30]/40 text-slate-900 shadow-xs'
            : 'bg-[#1B1D26]/92 border border-[#FF453A]/40 text-slate-100'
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
                ? 'text-[#007AFF] hover:text-[#005BBF]'
                : 'text-[#60A5FA] hover:text-[#93C5FD]'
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
  imageMode = false,
  onToggleImageMode,
  onQuickImagePrompt,
  focusSignal = 0,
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
  const stopDictationBtnRef = useElasticInteractive<HTMLButtonElement>({
    pressScale: 0.9,
    pressSquish: 0.08,
    ripple: false,
    sheen: false,
  });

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

  // Focus composer input when Create image mode or focusSignal triggers
  useEffect(() => {
    if (focusSignal > 0) {
      focusInputAtEnd();
    }
  }, [focusSignal]);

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
            void dictation.stopDictation().then((finalText) => onSend(finalText));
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

  const handleStopDictationClick = () => {
    focusInputAtEnd();
    void dictation.stopDictation().then(() => {
      focusInputAtEnd();
    });
  };

  const handleSendFromComposer = async () => {
    if (!canSend) return;
    if (isDictating) {
      const finalText = await dictation.stopDictation();
      onSend(finalText);
      return;
    }
    onSend();
  };

  return (
    <div className="w-full max-w-3xl mx-auto pl-[max(14px,env(safe-area-inset-left))] pr-[max(14px,env(safe-area-inset-right))] sm:px-6 nova-composer-shell pt-2 relative z-20 shrink-0">
      {/* Inline Speech-to-Text Permission / Support Alert */}
      {dictation.error && (
        <ErrorNotice
          variant="compact"
          icon="mic"
          title="Voice input unavailable"
          message={dictation.error}
          onDismiss={dictation.clearError}
          dismissLabel="Dismiss speech recognition error"
          isLight={isLight}
          className="mb-2.5"
        />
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
                if (onToggleImageMode) {
                  onToggleImageMode(!imageMode);
                } else {
                  onQuickImagePrompt?.();
                }
              }}
              className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 rounded-xl text-sm transition-colors text-left cursor-pointer ${
                imageMode
                  ? isLight
                    ? 'bg-blue-50 text-blue-700 font-medium'
                    : 'bg-blue-500/15 text-blue-300 font-medium'
                  : isLight
                    ? 'hover:bg-slate-100'
                    : 'hover:bg-white/8'
              }`}
            >
              <ImageIcon className="w-4 h-4 shrink-0" />
              <span>{imageMode ? 'Exit image mode' : 'Generate image'}</span>
            </button>
          </div>
        )}

        <NovaGlassBar
          isLight={isLight}
          borderRadius={hasAttachments || isDictating || imageMode ? 28 : 50}
          className={`w-full transition-shadow ${
            isLight
              ? 'shadow-[0_6px_18px_rgba(15,23,42,0.07)]'
              : 'shadow-[0_10px_28px_rgba(0,0,0,0.34)]'
          }`}
        >
          {/* Active Inline Image Mode Indicator */}
          {imageMode && (
            <div className={`px-3.5 ${hasAttachments ? 'pt-2.5' : 'pt-2.5'} pb-0.5 flex items-center gap-2`}>
              <span
                className={`inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full text-xs font-medium border ${
                  isLight
                    ? 'bg-blue-50 border-blue-200 text-blue-700'
                    : 'bg-blue-500/15 border-blue-400/30 text-blue-200'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                <span>Create image</span>
                <button
                  type="button"
                  onClick={() => onToggleImageMode?.(false)}
                  className={`w-4 h-4 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                    isLight
                      ? 'hover:bg-blue-200/70 text-blue-700'
                      : 'hover:bg-white/15 text-blue-200'
                  }`}
                  aria-label="Exit image creation mode"
                  title="Exit image creation mode"
                >
                  <X className="w-3 h-3" strokeWidth={2.5} />
                </button>
              </span>
            </div>
          )}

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

          {/* Main Input Row (Text streams live into this textarea during dictation; buttons stay vertically centered at any line count) */}
          <div className="flex items-center gap-1.5 pl-2.5 pr-2.5 py-1.5">
            {/* Left Slot: Always keep (+) Attach button vertically centered on the left */}
            <button
              ref={plusBtnRef}
              type="button"
              disabled={disabled || isDictating}
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((prev) => !prev);
              }}
              className={`self-center h-[42px] w-[42px] min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full transition-colors shrink-0 cursor-pointer disabled:opacity-45 ${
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
              placeholder={
                isDictating
                  ? 'Speak now — words appear here...'
                  : imageMode
                    ? 'Describe the image to create or edit...'
                    : 'Ask anything...'
              }
              aria-label="Message"
              className={`self-center flex-1 resize-none bg-transparent border-0 outline-none py-2.5 px-1 text-[15px] leading-6 max-h-[150px] nova-scroll ${
                isLight
                  ? 'text-slate-900 placeholder:text-slate-500'
                  : 'text-white placeholder:text-slate-400'
              }`}
            />

            {/* Right Slot: Stop Recording + Send during dictation, or Mic/Voice/Send in idle */}
            <div className="flex items-center gap-1.5 shrink-0 self-center min-h-[42px]">
              {isDictating ? (
                <>
                  <button
                    ref={stopDictationBtnRef}
                    type="button"
                    onClick={handleStopDictationClick}
                    disabled={dictation.status === 'finalizing'}
                    className={`min-h-[42px] min-w-[42px] flex items-center justify-center bg-transparent transition-opacity cursor-pointer disabled:opacity-40 ${
                      isLight
                        ? 'text-slate-800 hover:text-slate-950 hover:opacity-80'
                        : 'text-white hover:opacity-80'
                    }`}
                    aria-label="Stop recording and keep typing"
                    title="Stop recording & keep editing"
                  >
                    <Square className="w-[18px] h-[18px]" strokeWidth={2} />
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
