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
  Pause,
  Play,
  Plus,
  Square,
  X,
} from 'lucide-react';
import { formatMmSs, useVoiceRecorder } from '../hooks/useVoiceRecorder';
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
  onSendVoiceMessage: (file: File, caption: string) => Promise<void>;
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
  onSendVoiceMessage,
  onStop,
  onOpenVoice,
  onQuickImagePrompt,
  isLight = false,
  disabled = false,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const previewAudioRef = useRef<HTMLAudioElement>(null);
  const holdTimerRef = useRef<number | null>(null);
  const triggeredByHoldRef = useRef<boolean>(false);

  const [menuOpen, setMenuOpen] = useState(false);
  const [reviewPlaying, setReviewPlaying] = useState(false);
  const [reviewTime, setReviewTime] = useState(0);
  const [reviewDuration, setReviewDuration] = useState(0);

  const recorder = useVoiceRecorder();

  // Elastic QuickLiquid interactive refs (strictly anchored, no drag/magnetism)
  const plusBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const voiceChatBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const voiceMsgBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const sendBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const stopBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const cancelRecBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const sendRecBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });
  const playPreviewBtnRef = useElasticInteractive<HTMLButtonElement>({ pressScale: 0.9, pressSquish: 0.08 });

  // Auto-resize textarea naturally on multiline input
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 24), 150);
    el.style.height = `${nextHeight}px`;
  }, [value, recorder.status]);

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

  // Reset preview audio state when leaving review
  useEffect(() => {
    if (recorder.status !== 'review') {
      setReviewPlaying(false);
      setReviewTime(0);
      setReviewDuration(0);
    }
  }, [recorder.status]);

  const hasText = value.trim().length > 0;
  const canSend = (hasText || attachments.length > 0) && !uploading && !disabled;
  const isRecordingFlow = recorder.status !== 'idle';

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      if (window.innerWidth >= 768) {
        e.preventDefault();
        if (canSend && !isStreaming) {
          onSend();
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

  const triggerStartRecording = () => {
    if (disabled || uploading || recorder.status !== 'idle') return;
    setMenuOpen(false);
    // Dismiss mobile keyboard smoothly before morphing into recording bar
    textareaRef.current?.blur();
    void recorder.startRecording();
  };

  const handleMicPointerDown = () => {
    if (disabled || uploading || recorder.status !== 'idle') return;
    triggeredByHoldRef.current = false;
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
    }
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      triggeredByHoldRef.current = true;
      triggerStartRecording();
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
    triggerStartRecording();
  };

  const handleSendRecordedVoice = async () => {
    if (disabled || recorder.status === 'sending') return;
    recorder.markSending();
    try {
      const file = await recorder.stopAndGetFile();
      if (!file) {
        recorder.finishSending();
        return;
      }
      await onSendVoiceMessage(file, value);
    } finally {
      recorder.finishSending();
    }
  };

  const toggleReviewPlayback = () => {
    const audio = previewAudioRef.current;
    if (!audio) return;
    if (reviewPlaying) {
      audio.pause();
    } else {
      audio.play().catch(() => undefined);
    }
  };

  const renderCategoryIcon = (cat: string) => {
    if (cat === 'image') return <ImageIcon className="w-4 h-4 text-blue-400" />;
    if (cat === 'video') return <Film className="w-4 h-4 text-sky-400" />;
    if (cat === 'archive') return <FolderArchive className="w-4 h-4 text-amber-400" />;
    return <FileText className="w-4 h-4 text-slate-300" />;
  };

  const reviewTotalSec =
    reviewDuration > 0 && Number.isFinite(reviewDuration)
      ? reviewDuration
      : Math.max(1, recorder.durationSec);
  const reviewPct = Math.min(100, Math.max(0, (reviewTime / reviewTotalSec) * 100));

  return (
    <div className="w-full max-w-3xl mx-auto pl-[max(14px,env(safe-area-inset-left))] pr-[max(14px,env(safe-area-inset-right))] sm:px-6 pb-[max(16px,calc(env(safe-area-inset-bottom)+8px))] pt-2 relative z-20 shrink-0">
      {/* Inline Voice Permission / Mic Error Pill */}
      {recorder.error && (
        <div
          role="alert"
          className="mb-2.5 flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl nova-error-box text-xs"
        >
          <span>{recorder.error}</span>
          <button
            type="button"
            onClick={recorder.clearError}
            className="min-h-[28px] min-w-[28px] flex items-center justify-center rounded-full hover:bg-white/10 shrink-0 cursor-pointer"
            aria-label="Dismiss microphone error"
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

      {/* Hidden Preview Audio Element for Review Mode */}
      {recorder.previewUrl && (
        <audio
          ref={previewAudioRef}
          src={recorder.previewUrl}
          preload="metadata"
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration;
            if (Number.isFinite(dur) && dur > 0) setReviewDuration(dur);
          }}
          onTimeUpdate={(e) => setReviewTime(e.currentTarget.currentTime)}
          onPlay={() => setReviewPlaying(true)}
          onPause={() => setReviewPlaying(false)}
          onEnded={() => {
            setReviewPlaying(false);
            setReviewTime(0);
          }}
        />
      )}

      {/* Compact Pill-Shaped Capsule Composer (Popover sits OUTSIDE LiquidGlass so it is never clipped) */}
      <div className="relative">
        {menuOpen && !isRecordingFlow && (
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
          borderRadius={50}
          className={`w-full transition-shadow ${
            isLight
              ? 'shadow-[0_6px_18px_rgba(15,23,42,0.07)]'
              : 'shadow-[0_10px_28px_rgba(0,0,0,0.34)]'
          }`}
        >
          {recorder.status === 'requesting' && (
            <div className="flex items-center justify-between gap-2 pl-2.5 pr-2.5 py-1.5 min-h-[54px]">
              <button
                ref={cancelRecBtnRef}
                type="button"
                onClick={recorder.cancel}
                className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full shrink-0 cursor-pointer ${
                  isLight ? 'text-slate-600 hover:bg-black/5' : 'text-slate-300 hover:bg-white/10'
                }`}
                aria-label="Cancel voice recording"
              >
                <X className="w-[18px] h-[18px]" />
              </button>
              <div className="flex items-center gap-2.5">
                <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" />
                <span className={`text-sm ${isLight ? 'text-slate-700' : 'text-slate-200'}`}>
                  Starting microphone...
                </span>
              </div>
              <div className="w-[42px] shrink-0" />
            </div>
          )}

          {recorder.status === 'recording' && (
            <div className="flex items-center justify-between gap-2 pl-2.5 pr-2.5 py-1.5 min-h-[54px]">
              {/* Left of Waveform: Cancel / Discard (X) */}
              <button
                ref={cancelRecBtnRef}
                type="button"
                onClick={recorder.cancel}
                className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full shrink-0 cursor-pointer transition-colors ${
                  isLight
                    ? 'bg-slate-900/6 text-slate-700 hover:text-[#DC2626] hover:bg-[#DC2626]/10'
                    : 'bg-white/[0.07] text-slate-200 hover:text-[#EF4444] hover:bg-[#DC2626]/15'
                }`}
                aria-label="Cancel and discard voice recording"
                title="Discard recording"
              >
                <X className="w-[18px] h-[18px]" />
              </button>

              {/* Active Pulsing Red Mic Indicator + Live Audio Waveform + Live Timer */}
              <div className="flex-1 min-w-0 flex items-center gap-2.5 sm:gap-3 px-1">
                <span
                  aria-label="Recording active"
                  className="w-8 h-8 rounded-full bg-[#EF4444]/16 ring-1 ring-[#EF4444]/45 flex items-center justify-center shrink-0 shadow-[0_0_12px_rgba(239,68,68,0.35)]"
                >
                  <Mic className="w-4 h-4 text-[#EF4444] animate-pulse" />
                </span>

                <div
                  aria-hidden="true"
                  className="flex-1 flex items-center justify-center gap-[2.5px] sm:gap-[3px] h-7 overflow-hidden"
                >
                  {recorder.levels.map((lvl, idx) => (
                    <span
                      key={idx}
                      className={`w-[2.5px] sm:w-[3px] rounded-full transition-[height] duration-75 ${
                        isLight ? 'bg-blue-600/85' : 'bg-sky-300/90'
                      }`}
                      style={{ height: `${Math.max(4, Math.round(lvl * 24))}px` }}
                    />
                  ))}
                </div>

                <span
                  className={`text-xs font-mono font-medium tabular-nums shrink-0 pr-0.5 ${
                    isLight ? 'text-slate-700' : 'text-slate-100'
                  }`}
                >
                  {formatMmSs(recorder.durationSec)}
                </span>
              </div>

              {/* Right of Waveform: Attach & Send Immediately */}
              <button
                ref={sendRecBtnRef}
                type="button"
                onClick={handleSendRecordedVoice}
                disabled={disabled}
                className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full bg-blue-600 hover:bg-blue-500 text-white shadow-md shadow-blue-600/30 shrink-0 cursor-pointer disabled:opacity-50"
                aria-label="Send voice message"
                title="Send voice message"
              >
                <ArrowUp className="w-5 h-5" />
              </button>
            </div>
          )}

          {recorder.status === 'review' && (
            <div className="flex items-center justify-between gap-2 pl-2.5 pr-2.5 py-1.5 min-h-[54px]">
              {/* Discard */}
              <button
                ref={cancelRecBtnRef}
                type="button"
                onClick={recorder.cancel}
                className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full shrink-0 cursor-pointer ${
                  isLight
                    ? 'bg-slate-900/6 text-slate-700 hover:text-[#DC2626] hover:bg-[#DC2626]/10'
                    : 'bg-white/[0.07] text-slate-200 hover:text-[#EF4444] hover:bg-[#DC2626]/15'
                }`}
                aria-label="Discard voice message"
                title="Discard"
              >
                <X className="w-[18px] h-[18px]" />
              </button>

              {/* Play / Pause & Progress */}
              <div className="flex-1 min-w-0 flex items-center gap-2.5 px-1">
                <button
                  ref={playPreviewBtnRef}
                  type="button"
                  onClick={toggleReviewPlayback}
                  className={`min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full shrink-0 cursor-pointer ${
                    isLight
                      ? 'bg-blue-600/12 text-blue-700 hover:bg-blue-600/20'
                      : 'bg-white/12 text-white hover:bg-white/20'
                  }`}
                  aria-label={reviewPlaying ? 'Pause voice preview' : 'Play voice preview'}
                >
                  {reviewPlaying ? (
                    <Pause className="w-4 h-4 fill-current" />
                  ) : (
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  )}
                </button>

                <div className="flex-1 min-w-0 space-y-1">
                  <div
                    className={`h-1.5 rounded-full overflow-hidden ${
                      isLight ? 'bg-slate-900/12' : 'bg-white/15'
                    }`}
                  >
                    <div
                      className="h-full rounded-full bg-blue-500 transition-[width] duration-100"
                      style={{ width: `${reviewPct}%` }}
                    />
                  </div>
                </div>

                <span
                  className={`text-xs font-mono font-medium tabular-nums shrink-0 ${
                    isLight ? 'text-slate-700' : 'text-slate-200'
                  }`}
                >
                  {formatMmSs(reviewPlaying || reviewTime > 0 ? reviewTime : reviewTotalSec)}
                </span>
              </div>

              {/* Send Voice Message */}
              <button
                ref={sendRecBtnRef}
                type="button"
                onClick={handleSendRecordedVoice}
                disabled={disabled}
                className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full bg-blue-600 hover:bg-blue-500 text-white shadow-md shadow-blue-600/30 shrink-0 cursor-pointer disabled:opacity-50"
                aria-label="Send voice message"
                title="Send voice message"
              >
                <ArrowUp className="w-5 h-5" />
              </button>
            </div>
          )}

          {recorder.status === 'sending' && (
            <div className="flex items-center justify-center gap-2.5 px-4 py-1.5 min-h-[54px]">
              <Loader2 className="w-4 h-4 text-sky-400 animate-spin" />
              <span className={`text-sm ${isLight ? 'text-slate-700' : 'text-slate-200'}`}>
                Sending voice message...
              </span>
            </div>
          )}

          {recorder.status === 'idle' && (
            <div className="flex items-end gap-1.5 pl-2.5 pr-2.5 py-1.5">
              {/* Left: Attachment Trigger (+) */}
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

              {/* Center: Auto-expanding Multiline Input */}
              <textarea
                ref={textareaRef}
                rows={1}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder="Ask anything..."
                aria-label="Message"
                className={`flex-1 resize-none bg-transparent border-0 outline-none py-2.5 px-1 text-[15px] leading-6 max-h-[150px] nova-scroll ${
                  isLight
                    ? 'text-slate-900 placeholder:text-slate-500'
                    : 'text-white placeholder:text-slate-400'
                }`}
              />

              {/* Right: Primary Microphone Entry + Send / Live Voice Action */}
              <div className="flex items-center gap-1.5 shrink-0 pb-[1px] min-h-[42px]">
                {isStreaming ? (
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
                      ref={voiceMsgBtnRef}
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
                      aria-label="Record voice message"
                      title="Tap or hold to record voice"
                    >
                      <Mic className="w-[19px] h-[19px]" />
                    </button>
                    <button
                      ref={sendBtnRef}
                      type="button"
                      onClick={onSend}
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
                    {/* Empty input: Microphone is the primary voice input trigger; live voice chat stays accessible alongside */}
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
                      ref={voiceMsgBtnRef}
                      type="button"
                      onPointerDown={handleMicPointerDown}
                      onPointerUp={clearMicHoldTimer}
                      onPointerCancel={clearMicHoldTimer}
                      onPointerLeave={clearMicHoldTimer}
                      onClick={handleMicClick}
                      disabled={disabled || uploading}
                      className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-full bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer shadow-md shadow-blue-600/30 disabled:opacity-45"
                      aria-label="Record voice message"
                      title="Tap or hold to record voice"
                    >
                      <Mic className="w-5 h-5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </NovaGlassBar>
      </div>
    </div>
  );
};
