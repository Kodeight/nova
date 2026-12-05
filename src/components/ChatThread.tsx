import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Film,
  FolderArchive,
  Pencil,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { MarkdownMessage } from './MarkdownMessage';
import { formatAttachmentBytes, getAttachmentExtensionLabel } from '../lib/attachmentUtils';
import { apiFetch } from '../lib/authClient';
import { speakTextWithBrowserTts, unlockVoiceOutputContext } from '../lib/voiceAudio';
import type { MessageItem } from '../types';

interface ChatThreadProps {
  messages: MessageItem[];
  streamingText: string;
  isStreaming: boolean;
  errorBanner: string | null;
  onRetryLast: () => void;
  onRegenerate: (assistantMessageId: string) => void;
  onEditUserMessage: (messageId: string, newContent: string) => void;
  isLight?: boolean;
}

export const ChatThread: React.FC<ChatThreadProps> = ({
  messages,
  streamingText,
  isStreaming,
  errorBanner,
  onRetryLast,
  onRegenerate,
  onEditUserMessage,
  isLight = false,
}) => {
  const streamingAnchorRef = useRef<HTMLDivElement>(null);
  const lastTurnRef = useRef<HTMLDivElement>(null);
  const prevStreamingRef = useRef<boolean>(false);
  const lastConversationRef = useRef<string | null>(null);
  const wasStreamingJustDoneRef = useRef<boolean>(false);
  const lastMessageCountRef = useRef<number>(messages.length);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const browserTtsCancelRef = useRef<(() => void) | null>(null);

  // Scroll-to-start behavior: align viewport with the beginning of a new response,
  // and never hijack user scrolling downward on every streaming token delta.
  useEffect(() => {
    const startedStreaming = isStreaming && !prevStreamingRef.current;
    const stoppedStreaming = !isStreaming && prevStreamingRef.current;
    prevStreamingRef.current = isStreaming;

    if (stoppedStreaming) {
      wasStreamingJustDoneRef.current = true;
    }

    if (startedStreaming) {
      wasStreamingJustDoneRef.current = false;
      requestAnimationFrame(() => {
        streamingAnchorRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
      });
      return;
    }

    const activeConvId = messages[0]?.conversationId ?? null;
    const conversationSwitched = activeConvId !== lastConversationRef.current;
    if (conversationSwitched) {
      lastConversationRef.current = activeConvId;
      lastMessageCountRef.current = messages.length;
      if (messages.length > 0 && !isStreaming) {
        requestAnimationFrame(() => {
          lastTurnRef.current?.scrollIntoView({
            behavior: 'auto',
            block: 'start',
          });
        });
      }
      return;
    }

    const countIncreased = messages.length > lastMessageCountRef.current;
    lastMessageCountRef.current = messages.length;

    if (countIncreased && !isStreaming) {
      if (wasStreamingJustDoneRef.current) {
        // Streaming just finalized into a committed assistant message in place:
        // preserve the user's current reading position.
        wasStreamingJustDoneRef.current = false;
        return;
      }
      requestAnimationFrame(() => {
        lastTurnRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
      });
    }
  }, [isStreaming, messages]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      browserTtsCancelRef.current?.();
      browserTtsCancelRef.current = null;
    };
  }, []);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  const stopAllSpeech = () => {
    audioRef.current?.pause();
    audioRef.current = null;
    browserTtsCancelRef.current?.();
    browserTtsCancelRef.current = null;
  };

  const speakWithFallback = async (id: string, text: string) => {
    const controller = speakTextWithBrowserTts(text);
    browserTtsCancelRef.current = controller.cancel;
    const ok = await controller.promise;
    if (browserTtsCancelRef.current === controller.cancel) {
      browserTtsCancelRef.current = null;
      setSpeakingId((cur) => (cur === id ? null : cur));
    }
    if (!ok) {
      setSpeakingId((cur) => (cur === id ? null : cur));
    }
  };

  const handleSpeak = async (id: string, text: string) => {
    if (speakingId === id) {
      stopAllSpeech();
      setSpeakingId(null);
      return;
    }
    unlockVoiceOutputContext();
    stopAllSpeech();
    setSpeakingId(id);
    try {
      const res = await apiFetch('/api/audio/tts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        await speakWithFallback(id, text);
        return;
      }
      const data = (await res.json()) as { audioBase64?: string };
      if (!data.audioBase64) {
        await speakWithFallback(id, text);
        return;
      }
      const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
      audioRef.current = audio;
      audio.onended = () => setSpeakingId((cur) => (cur === id ? null : cur));
      audio.onerror = () => {
        void speakWithFallback(id, text);
      };
      await audio.play();
    } catch {
      await speakWithFallback(id, text);
    }
  };

  const renderAttachmentPreview = (att: MessageItem['attachments'][number]) => {
    const extLabel = getAttachmentExtensionLabel(att.originalName, att.mimeType);

    if (att.category === 'image') {
      return (
        <button
          key={att.id}
          type="button"
          onClick={() => setLightboxUrl(att.previewUrl || att.url)}
          className={`block rounded-[12px] overflow-hidden max-w-[240px] border cursor-pointer hover:opacity-95 transition-opacity ${
            isLight
              ? 'bg-slate-100 border-slate-200/90'
              : 'bg-[#13161F] border-white/[0.08]'
          }`}
        >
          <img
            src={att.previewUrl || att.url}
            alt={att.originalName}
            referrerPolicy="no-referrer"
            className="max-h-52 w-auto object-cover bg-black/30"
          />
        </button>
      );
    }
    if (att.category === 'video') {
      return (
        <div
          key={att.id}
          className={`rounded-[12px] overflow-hidden max-w-[300px] border ${
            isLight
              ? 'bg-white border-slate-200/90'
              : 'bg-[#13161F] border-white/[0.08]'
          }`}
        >
          <video
            src={att.url}
            poster={att.previewUrl || undefined}
            controls
            playsInline
            className="w-full max-h-52 object-contain"
          />
          <div
            className={`px-3.5 py-2 text-xs flex items-center gap-2 ${
              isLight ? 'text-slate-700' : 'text-slate-300'
            }`}
          >
            <Film className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="truncate">{att.originalName}</span>
            <span className="text-[10px] uppercase text-slate-400 shrink-0">{extLabel}</span>
          </div>
        </div>
      );
    }
    if (att.category === 'audio') {
      return (
        <div
          key={att.id}
          className={`rounded-[12px] px-3.5 py-2.5 max-w-[290px] border ${
            isLight
              ? 'bg-white/90 border-slate-200/90 text-slate-800'
              : 'bg-[#1C202E] border-white/[0.08] text-slate-200'
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <p className={`text-xs font-medium truncate ${isLight ? 'text-slate-700' : 'text-slate-200'}`}>
              {att.originalName}
            </p>
            <span className="text-[10px] font-medium uppercase text-slate-400 shrink-0">
              {extLabel}
            </span>
          </div>
          <audio src={att.url} controls className="w-full h-8" />
        </div>
      );
    }

    const iconBoxClass =
      att.category === 'archive'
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
      <a
        key={att.id}
        href={att.url}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-2.5 px-3 py-2 rounded-[12px] border max-w-[240px] transition-colors ${
          isLight
            ? 'bg-white/90 border-slate-200/90 text-slate-800 hover:bg-slate-100'
            : 'bg-[#1C202E] border-white/[0.08] text-slate-100 hover:bg-[#24293B]'
        }`}
      >
        <div className={`w-8 h-8 rounded-lg shrink-0 flex items-center justify-center ${iconBoxClass}`}>
          {att.category === 'archive' ? (
            <FolderArchive className="w-4 h-4 text-amber-400 shrink-0" />
          ) : att.category === 'code' ? (
            <FileCode2 className="w-4 h-4 text-cyan-400 shrink-0" />
          ) : (
            <FileText className="w-4 h-4 text-blue-400 shrink-0" />
          )}
        </div>
        <div className="min-w-0 flex-1 text-left">
          <p className="text-xs font-medium truncate leading-tight">{att.originalName}</p>
          <p
            className={`mt-0.5 text-[10px] font-medium tracking-wide truncate ${
              isLight ? 'text-slate-500' : 'text-slate-400'
            }`}
          >
            <span className="uppercase">{extLabel}</span>
            {att.sizeBytes > 0 && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="tabular-nums">{formatAttachmentBytes(att.sizeBytes)}</span>
              </>
            )}
          </p>
        </div>
      </a>
    );
  };

  const renderBrandMark = (pulsing = false) => (
    <img
      src="/nova-mark.png"
      alt=""
      aria-hidden="true"
      className={`w-[22px] h-[22px] shrink-0 mt-0.5 object-contain select-none pointer-events-none ${
        isLight ? 'invert brightness-50 contrast-125' : ''
      } ${pulsing ? 'animate-pulse' : ''}`}
    />
  );

  // Identify index of the latest turn anchor (prefer latest assistant message; fallback to latest message)
  let lastTurnIdx = messages.length - 1;
  if (messages.length > 0 && messages[lastTurnIdx]?.role === 'user' && isStreaming) {
    lastTurnIdx = -1; // Streaming block is the active turn anchor
  }

  return (
    <div className="w-full max-w-3xl mx-auto px-4 sm:px-6 pt-4 pb-10 space-y-7">
      {messages.map((msg, idx) => {
        const isLastTurnAnchor = idx === lastTurnIdx;

        if (msg.role === 'user') {
          const isEditing = editingId === msg.id;
          return (
            <div
              key={msg.id}
              ref={isLastTurnAnchor ? lastTurnRef : undefined}
              className="flex flex-col items-end gap-2 group scroll-mt-4"
            >
              {msg.attachments.length > 0 && (
                <div className="flex flex-wrap justify-end gap-2">
                  {msg.attachments.map(renderAttachmentPreview)}
                </div>
              )}

              {isEditing ? (
                <div
                  className={`w-full max-w-xl rounded-2xl p-4 sm:p-5 ${
                    isLight ? 'bg-slate-200/85 text-slate-900' : 'bg-[#1C202E] text-white'
                  }`}
                >
                  <textarea
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    rows={3}
                    className={`w-full bg-transparent text-sm outline-none resize-y ${
                      isLight ? 'text-slate-900' : 'text-white'
                    }`}
                  />
                  <div className="flex justify-end gap-2 mt-3">
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className={`px-4 py-1.5 rounded-xl text-xs cursor-pointer ${
                        isLight
                          ? 'text-slate-600 hover:bg-slate-300/60'
                          : 'text-slate-300 hover:bg-white/8'
                      }`}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (editDraft.trim()) {
                          onEditUserMessage(msg.id, editDraft.trim());
                          setEditingId(null);
                        }
                      }}
                      className="px-4 py-1.5 rounded-xl text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 cursor-pointer"
                    >
                      Save & resend
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-2 max-w-[88%] sm:max-w-[78%]">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(msg.id);
                      setEditDraft(msg.content);
                    }}
                    className={`opacity-0 group-hover:opacity-100 focus:opacity-100 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-full transition-all cursor-pointer shrink-0 mt-1 ${
                      isLight
                        ? 'text-slate-400 hover:text-slate-800 hover:bg-slate-200/70'
                        : 'text-slate-500 hover:text-slate-200 hover:bg-white/8'
                    }`}
                    aria-label="Edit message"
                    title="Edit and resend"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <div
                    className={`px-4 py-2.5 sm:px-5 sm:py-3 rounded-2xl text-[15px] leading-relaxed whitespace-pre-wrap ${
                      isLight
                        ? 'bg-slate-200/80 text-slate-900'
                        : 'bg-[#1C202E] text-white'
                    }`}
                  >
                    {msg.content}
                  </div>
                </div>
              )}
            </div>
          );
        }

        return (
          <div
            key={msg.id}
            ref={isLastTurnAnchor ? lastTurnRef : undefined}
            className="group space-y-3 scroll-mt-16"
          >
            <div className="flex items-start gap-3.5">
              {renderBrandMark(false)}

              <div className="min-w-0 flex-1 space-y-3">
                <MarkdownMessage content={msg.content} isLight={isLight} />

                {msg.generatedImages.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {msg.generatedImages.map((img) => (
                      <div
                        key={img.id}
                        className={`rounded-2xl overflow-hidden ${
                          isLight ? 'bg-white border border-slate-200/80' : 'bg-[#13161F]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setLightboxUrl(img.url)}
                          className="block w-full cursor-pointer"
                        >
                          <img
                            src={img.url}
                            alt={img.prompt}
                            referrerPolicy="no-referrer"
                            className="w-full h-auto object-cover"
                          />
                        </button>
                        <div className="flex items-center justify-between px-3.5 py-2.5 text-xs text-slate-400">
                          <span className="truncate">Generated image</span>
                          <a
                            href={img.url}
                            download={`nova-${img.id.slice(0, 8)}.jpg`}
                            className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Save</span>
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {msg.grounding.length > 0 && (
                  <div
                    className={`pt-2.5 border-t space-y-1.5 ${
                      isLight ? 'border-slate-200/80' : 'border-white/8'
                    }`}
                  >
                    <p className="text-xs font-medium text-slate-400">Sources</p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                      {msg.grounding.map((src, i) => (
                        <a
                          key={src.uri + i}
                          href={src.uri}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 underline underline-offset-2 max-w-[260px] truncate"
                        >
                          <span className="truncate">{src.title}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {/* Assistant Action Bar */}
                <div className="flex items-center gap-1 pt-0.5 text-slate-500">
                  <button
                    type="button"
                    onClick={() => handleCopy(msg.id, msg.content)}
                    className={`min-h-[34px] px-3 inline-flex items-center gap-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                      isLight
                        ? 'hover:text-slate-800 hover:bg-slate-200/60'
                        : 'hover:text-slate-200 hover:bg-white/6'
                    }`}
                    aria-label="Copy response"
                  >
                    {copiedId === msg.id ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span className="hidden sm:inline">{copiedId === msg.id ? 'Copied' : 'Copy'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSpeak(msg.id, msg.content)}
                    className={`min-h-[34px] px-3 inline-flex items-center gap-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                      isLight
                        ? 'hover:text-slate-800 hover:bg-slate-200/60'
                        : 'hover:text-slate-200 hover:bg-white/6'
                    }`}
                    aria-label="Read aloud"
                  >
                    {speakingId === msg.id ? (
                      <VolumeX className="w-3.5 h-3.5 text-blue-400" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" />
                    )}
                    <span className="hidden sm:inline">{speakingId === msg.id ? 'Stop' : 'Listen'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRegenerate(msg.id)}
                    className={`min-h-[34px] px-3 inline-flex items-center gap-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                      isLight
                        ? 'hover:text-slate-800 hover:bg-slate-200/60'
                        : 'hover:text-slate-200 hover:bg-white/6'
                    }`}
                    aria-label="Regenerate response"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Regenerate</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })}

      {/* Live Streaming Assistant Response (Scroll-to-start anchor) */}
      {isStreaming && (
        <div
          ref={streamingAnchorRef}
          className="flex items-start gap-3.5 scroll-mt-16 min-h-[38dvh]"
        >
          {renderBrandMark(true)}
          <div className="min-w-0 flex-1 space-y-2">
            {streamingText ? (
              <MarkdownMessage content={streamingText} isLight={isLight} />
            ) : (
              <div className="flex items-center gap-2 py-1.5 text-sm text-slate-400">
                <span className="inline-block w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
                <span>Thinking...</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Error State Banner */}
      {errorBanner && !isStreaming && (
        <div className="rounded-2xl nova-error-box px-4 py-3 text-sm flex items-center justify-between gap-3">
          <p className="leading-relaxed">{errorBanner}</p>
          <button
            type="button"
            onClick={onRetryLast}
            className="shrink-0 px-3.5 py-1.5 rounded-xl nova-btn-destructive text-xs font-medium cursor-pointer whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {/* Image Lightbox */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 cursor-pointer"
            aria-label="Close image preview"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxUrl}
            alt="Full size preview"
            referrerPolicy="no-referrer"
            className="max-w-full max-h-[88dvh] rounded-2xl object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      <div className="h-6" />
    </div>
  );
};
