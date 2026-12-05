import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  AudioLines,
  Camera,
  FileText,
  Film,
  FolderArchive,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  Plus,
  Square,
  X,
} from 'lucide-react';
import { formatMmSs, useLiveDictation } from '../hooks/useLiveDictation';
import type { UploadedAttachment } from '../types';
import { NovaGlassBar, useElasticInteractive } from './LiquidSurface';

interface ComposerProps {
  value: string;
  onChange: (val: string) => void;
  attachments: UploadedAttachment[];
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onRemoveAttachment: (id: string) => void;
  uploading: boolean;
  uploadProgress: number;
  isStreaming: boolean;
  onSend: () => void;
  onStop: () => void;
  onOpenVoice: () => void;
  onQuickImagePrompt: () => void;
  isLight?: boolean;
  disabled?: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const Composer: React.FC<ComposerProps> = ({
  value,
  onChange,
  attachments,
  onUploadFiles,
  onRemoveAttachment,
  uploading,
  uploadProgress,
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
  const holdTimerRef = useRef<number | null>(null);
  const triggeredByHoldRef = useRef<boolean>(false);

  const [menuOpen, setMenuOpen] = useState(false);

  const focusInputAtEnd = () => {
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // Ignore selection errors
      }
    });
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

  // Cleanup hold timer on unmount
  useEffect(() => {
    return () => {
      if (holdTimerRef.current !== null) {
        window.clearTimeout(holdTimerRef.current);
      }
    };
  }, []);

  const hasText = value.trim().length > 0;
  const canSend = (hasText || attachments.length > 0) && !uploading && !disabled;
  const isDictating = dictation.status !== 'idle';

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

  const triggerStartDictation = () => {
    if (disabled || uploading || dictation.status !== 'idle') return;
    setMenuOpen(false);
    void dictation.startDictation();
  };

  const handleMicPointerDown = () => {
    if (disabled || uploading || dictation.status !== 'idle') return;
    triggeredByHoldRef.current = false;
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
    }
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      triggeredByHoldRef.current = true;
      triggerStartDictation();
    }, 240);
  };

  const clearMicHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const handleMicClick = () => {
    clearMicHoldTimer();
    if (triggeredByHoldRef.current) {
      triggeredByHoldRef.current = false;
      return;
    }
    triggerStartDictation();
  };

  const handleSendFromComposer = async () => {
    if (!canSend) return;
    if (isDictating) {
      await dictation.stopDictation();
    }
    onSend();
  };

  const renderCategoryIcon = (cat: string) => {
    if (cat === 'image') return <ImageIcon className="w-4 h-4 text-blue-400" />;
    if (cat === 'video') return <Film className="w-4 h-4 text-sky-400" />;
    if (cat === 'archive') return <FolderArchive className="w-4 h-4 text-amber-400" />;
    return <FileText className="w-4 h-4 text-slate-300" />;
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

      {/* Attachment Previews Strip */}
      {(attachments.length > 0 || uploading) && (
        <div className="mb-2.5 flex flex-wrap gap-2 px-1">
          {attachments.map((att) => (
            <div
              key={att.id}
              className={`group relative flex items-center gap-2.5 pr-3 pl-2 py-1.5 rounded-2xl max-w-[240px] ${
                isLight
                  ? 'bg-white/85 border border-slate-200 text-slate-800'
                  : 'bg-[#1C202E] border border-white/[0.08] text-slate-100'
              }`}
            >
              {att.previewUrl ? (
                <img
                  src={att.previewUrl}
                  alt={att.originalName}
                  referrerPolicy="no-referrer"
                  className="w-9 h-9 rounded-xl object-cover shrink-0 bg-black/40"
                />
              ) : (
                <div className="w-9 h-9 rounded-xl bg-white/8 flex items-center justify-center shrink-0">
                  {renderCategoryIcon(att.category)}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium truncate">{att.originalName}</p>
                <p className="text-[11px] text-slate-400 tabular-nums">
                  {formatBytes(att.sizeBytes)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onRemoveAttachment(att.id)}
                className="min-h-[28px] min-w-[28px] flex items-center justify-center rounded-full text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                aria-label={`Remove ${att.originalName}`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}

          {uploading && (
            <div
              className={`flex items-center gap-2.5 px-4 py-2 rounded-2xl text-xs ${
                isLight
                  ? 'bg-white/85 border border-slate-200 text-slate-600'
                  : 'bg-[#1C202E] border border-white/[0.08] text-slate-300'
              }`}
            >
              <div className="w-4 h-4 rounded-full border-2 border-blue-500 border-t-transparent animate-spin" />
              <span className="tabular-nums">Processing {uploadProgress}%</span>
            </div>
          )}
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

      {/* Compact Pill-Shaped Capsule Composer */}
      <div className="relative">
        {menuOpen && !isDictating && (
          <div
            onClick={(e) => e.stopPropagation()}
            className={`absolute bottom-full left-0 mb-2.5 w-64 rounded-2xl p-2 z-30 shadow-2xl ${
              isLight
                ? 'bg-white/95 border border-slate-200 text-slate-800 backdrop-blur-2xl'
                : 'bg-[#13161F]/95 border border-white/12 text-slate-100 backdrop-blur-2xl'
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
              <Paperclip className="w-4 h-4 text-blue-400 shrink-0" />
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
              <Camera className="w-4 h-4 text-sky-400 shrink-0" />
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
              <ImageIcon className="w-4 h-4 text-indigo-400 shrink-0" />
              <span>Generate image</span>
            </button>
          </div>
        )}

        <NovaGlassBar
          isLight={isLight}
          borderRadius={isDictating ? 28 : 50}
          className={`w-full transition-shadow ${
            isLight
              ? 'shadow-[0_6px_18px_rgba(15,23,42,0.07)]'
              : 'shadow-[0_10px_28px_rgba(0,0,0,0.34)]'
          }`}
        >
          {/* Slim Live Dictation Telemetry Bar (No red mic icon; clean waveform + timer) */}
          {isDictating && (
            <div
              className={`flex items-center justify-between gap-3 px-4 pt-2.5 pb-1 text-[11px] ${
                isLight ? 'text-slate-600' : 'text-slate-300'
              }`}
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
              onChange={(e) => onChange(e.target.value)}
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
              ) : hasText || attachments.length > 0 ? (
                <>
                  <button
                    ref={micBtnRef}
                    type="button"
                    onPointerDown={handleMicPointerDown}
                    onPointerUp={clearMicHoldTimer}
                    onPointerCancel={clearMicHoldTimer}
                    onPointerLeave={clearMicHoldTimer}
                    onClick={handleMicClick}
                    disabled={disabled || uploading}
                    className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-40 ${
                      isLight
                        ? 'text-slate-700 hover:text-slate-950 hover:bg-slate-900/6'
                        : 'text-slate-200 hover:text-white hover:bg-white/10'
                    }`}
                    aria-label="Dictate voice to text"
                    title="Tap or hold to dictate"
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
                    ref={voiceChatBtnRef}
                    type="button"
                    onClick={onOpenVoice}
                    className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full transition-colors cursor-pointer ${
                      isLight
                        ? 'text-slate-600 hover:text-slate-950 hover:bg-slate-900/6'
                        : 'text-slate-300 hover:text-white hover:bg-white/10'
                    }`}
                    aria-label="Start live voice conversation"
                    title="Live voice conversation"
                  >
                    <AudioLines className="w-[19px] h-[19px]" />
                  </button>
                  <button
                    ref={micBtnRef}
                    type="button"
                    onPointerDown={handleMicPointerDown}
                    onPointerUp={clearMicHoldTimer}
                    onPointerCancel={clearMicHoldTimer}
                    onPointerLeave={clearMicHoldTimer}
                    onClick={handleMicClick}
                    disabled={disabled || uploading}
                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer shadow-md shadow-blue-600/30 disabled:opacity-45"
                    aria-label="Dictate voice to text"
                    title="Tap or hold to dictate"
                  >
                    <Mic className="w-5 h-5" />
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
