import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  FolderArchive,
  Pencil,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { MarkdownMessage } from './MarkdownMessage';
import { apiFetch } from '../lib/authClient';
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
  const bottomRef = useRef<HTMLDivElement>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: isStreaming ? 'auto' : 'smooth', block: 'end' });
  }, [messages.length, streamingText, isStreaming]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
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

  const handleSpeak = async (id: string, text: string) => {
    if (speakingId === id) {
      audioRef.current?.pause();
      setSpeakingId(null);
      return;
    }
    audioRef.current?.pause();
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
        setSpeakingId(null);
        return;
      }
      const data = (await res.json()) as { audioBase64?: string };
      if (!data.audioBase64) {
        setSpeakingId(null);
        return;
      }
      const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
      audioRef.current = audio;
      audio.onended = () => setSpeakingId(null);
      audio.onerror = () => setSpeakingId(null);
      await audio.play();
    } catch {
      setSpeakingId(null);
    }
  };

  const renderAttachmentPreview = (att: MessageItem['attachments'][number]) => {
    if (att.category === 'image') {
      return (
        <button
          key={att.id}
          type="button"
          onClick={() => setLightboxUrl(att.previewUrl || att.url)}
          className="block rounded-[32px] overflow-hidden liquid-glass-subtle max-w-[260px] cursor-pointer hover:opacity-95 transition-opacity"
        >
          <img
            src={att.previewUrl || att.url}
            alt={att.originalName}
            referrerPolicy="no-referrer"
            className="max-h-56 w-auto object-cover bg-black/30"
          />
        </button>
      );
    }
    if (att.category === 'video') {
      return (
        <div key={att.id} className="rounded-[32px] overflow-hidden liquid-glass-subtle max-w-[300px]">
          <video
            src={att.url}
            poster={att.previewUrl || undefined}
            controls
            playsInline
            className="w-full max-h-52 object-contain"
          />
          <div className="px-4 py-2 text-xs text-slate-300 flex items-center gap-1.5">
            <Film className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="truncate">{att.originalName}</span>
          </div>
        </div>
      );
    }
    if (att.category === 'audio') {
      return (
        <div
          key={att.id}
          className="rounded-[32px] liquid-glass-subtle px-4 py-2.5 max-w-[280px]"
        >
          <p className="text-xs text-slate-300 truncate mb-1.5">{att.originalName}</p>
          <audio src={att.url} controls className="w-full h-8" />
        </div>
      );
    }
    return (
      <a
        key={att.id}
        href={att.url}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-2.5 px-4 py-2 rounded-[50px] liquid-glass-subtle text-xs transition-colors ${
          isLight ? 'text-slate-700 hover:brightness-105' : 'text-slate-200 hover:brightness-110'
        }`}
      >
        {att.category === 'archive' ? (
          <FolderArchive className="w-4 h-4 text-amber-400 shrink-0" />
        ) : (
          <FileText className="w-4 h-4 text-blue-400 shrink-0" />
        )}
        <span className="truncate max-w-[200px]">{att.originalName}</span>
      </a>
    );
  };

  return (
    <div className="w-full max-w-3xl mx-auto px-4 sm:px-6 py-4 space-y-7">
      {messages.map((msg) => {
        if (msg.role === 'user') {
          const isEditing = editingId === msg.id;
          return (
            <div key={msg.id} className="flex flex-col items-end gap-2 group">
              {msg.attachments.length > 0 && (
                <div className="flex flex-wrap justify-end gap-2">
                  {msg.attachments.map(renderAttachmentPreview)}
                </div>
              )}

              {isEditing ? (
                <div className="w-full max-w-xl rounded-[28px] liquid-glass p-4 sm:p-5">
                  <textarea
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    rows={3}
                    className="w-full bg-transparent text-sm text-white outline-none resize-y"
                  />
                  <div className="flex justify-end gap-2 mt-3">
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="px-4 py-1.5 rounded-[50px] text-xs text-slate-300 hover:bg-white/8 cursor-pointer"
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
                      className="px-4 py-1.5 rounded-[50px] text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 cursor-pointer"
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
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-full text-slate-500 hover:text-slate-200 hover:bg-white/8 transition-all cursor-pointer shrink-0 mt-1"
                    aria-label="Edit message"
                    title="Edit and resend"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <div
                    className={`px-5 py-3 rounded-[50px] text-[15px] leading-relaxed whitespace-pre-wrap ${
                      isLight
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'liquid-glass text-slate-100'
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
          <div key={msg.id} className="group space-y-3">
            <div className="flex items-start gap-3.5">
              <div
                aria-hidden="true"
                className={`w-6 h-6 rounded-lg shrink-0 mt-0.5 flex items-center justify-center ${
                  isLight
                    ? 'bg-slate-200/80 text-slate-700 border border-slate-300'
                    : 'bg-white/[0.08] text-white/80 border border-white/15'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" strokeWidth={1.8} />
              </div>

              <div className="min-w-0 flex-1 space-y-3">
                <MarkdownMessage content={msg.content} isLight={isLight} />

                {msg.generatedImages.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {msg.generatedImages.map((img) => (
                      <div
                        key={img.id}
                        className="rounded-[32px] overflow-hidden liquid-glass"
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
                        <div className="flex items-center justify-between px-3 py-2 text-xs text-slate-400">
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
                  <div className="pt-2 border-t border-white/8 space-y-1.5">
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
                    className="min-h-[34px] px-3 inline-flex items-center gap-1.5 rounded-[50px] text-xs hover:text-slate-200 hover:bg-white/6 transition-colors cursor-pointer"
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
                    className="min-h-[34px] px-3 inline-flex items-center gap-1.5 rounded-[50px] text-xs hover:text-slate-200 hover:bg-white/6 transition-colors cursor-pointer"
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
                    className="min-h-[34px] px-3 inline-flex items-center gap-1.5 rounded-[50px] text-xs hover:text-slate-200 hover:bg-white/6 transition-colors cursor-pointer"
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

      {/* Live Streaming Assistant Response */}
      {isStreaming && (
        <div className="flex items-start gap-3.5">
          <div
            aria-hidden="true"
            className={`w-6 h-6 rounded-lg shrink-0 mt-0.5 flex items-center justify-center ${
              isLight
                ? 'bg-slate-200/80 text-slate-700 border border-slate-300'
                : 'bg-white/[0.08] text-white border border-white/20'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 animate-pulse" strokeWidth={1.8} />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            {streamingText ? (
              <MarkdownMessage content={streamingText} isLight={isLight} />
            ) : (
              <div className="flex items-center gap-2 py-2 text-sm text-slate-400">
                <span className="inline-block w-2 h-2 rounded-full bg-blue-400 animate-pulse" />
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

      <div ref={bottomRef} className="h-4" />
    </div>
  );
};
