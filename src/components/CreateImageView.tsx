import React, { useCallback, useEffect, useState } from 'react';
import { Download, ImagePlus, Loader2, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/authClient';
import { ErrorNotice } from './ErrorNotice';

interface GeneratedGalleryItem {
  id: string;
  originalName: string;
  url: string;
  metadata?: { generated?: boolean; prompt?: string };
  createdAt: number;
}

interface CreateImageViewProps {
  imageCapability: { available: boolean };
  initialPrompt?: string;
  isLight?: boolean;
}

export const CreateImageView: React.FC<CreateImageViewProps> = ({
  imageCapability,
  initialPrompt = '',
  isLight = false,
}) => {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gallery, setGallery] = useState<GeneratedGalleryItem[]>([]);

  const loadGallery = useCallback(async () => {
    try {
      const res = await apiFetch('/api/files');
      if (!res.ok) return;
      const all = (await res.json()) as GeneratedGalleryItem[];
      setGallery(all.filter((f) => f.metadata?.generated));
    } catch {
      // Ignore load failure
    }
  }, []);

  useEffect(() => {
    loadGallery();
  }, [loadGallery]);

  useEffect(() => {
    if (initialPrompt) setPrompt(initialPrompt);
  }, [initialPrompt]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || generating) return;
    setGenerating(true);
    setError(null);
    try {
      const res = await apiFetch('/api/images/generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt: prompt.trim() }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Image generation failed.');
      }
      setPrompt('');
      await loadGallery();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate image.');
    } finally {
      setGenerating(false);
    }
  };

  const handleDelete = async (id: string) => {
    await apiFetch(`/api/files/${id}`, {
      method: 'DELETE',
    });
    setGallery((prev) => prev.filter((item) => item.id !== id));
  };

  const panelClass = isLight ? 'nova-panel text-slate-900' : 'nova-panel text-slate-100';
  const dividerClass = isLight ? 'border-slate-900/10' : 'border-white/10';
  const mutedText = isLight ? 'text-slate-600' : 'text-slate-400';

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-4 sm:pt-5 pb-[max(72px,calc(env(safe-area-inset-bottom)+52px))] space-y-6">
      <div className={`pb-4 border-b ${dividerClass}`}>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Create</h1>
        <p className={`text-sm mt-1 ${mutedText}`}>
          {imageCapability.available
            ? 'Create images from text descriptions.'
            : 'Image generation is temporarily unavailable.'}
        </p>
      </div>

      <form onSubmit={handleGenerate} className={`rounded-2xl p-5 space-y-4 ${panelClass}`}>
        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe the image you want to create..."
          className="w-full nova-input px-4 py-3 text-sm resize-none"
        />
        <div className="flex items-center justify-between gap-3">
          <span className={`text-xs ${mutedText}`}>Saved automatically to your gallery</span>
          <button
            type="submit"
            disabled={!prompt.trim() || generating || !imageCapability.available}
            className="min-h-[42px] px-5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
          >
            {generating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Generating...</span>
              </>
            ) : (
              <>
                <ImagePlus className="w-4 h-4" />
                <span>Generate image</span>
              </>
            )}
          </button>
        </div>
        {error && (
          <ErrorNotice
            variant="compact"
            icon="image"
            title="Couldn’t generate image"
            message={error}
            onDismiss={() => setError(null)}
            isLight={isLight}
          />
        )}
      </form>

      {gallery.length === 0 ? (
        <div className={`rounded-2xl p-8 text-center text-sm ${panelClass} ${mutedText}`}>
          Your generated images will appear here.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {gallery.map((item) => (
            <div key={item.id} className={`rounded-2xl overflow-hidden ${panelClass}`}>
              <img
                src={item.url}
                alt={item.metadata?.prompt || item.originalName}
                referrerPolicy="no-referrer"
                className="w-full aspect-square object-cover bg-black/40"
              />
              <div className="p-4 space-y-2">
                <p className={`text-xs line-clamp-2 ${isLight ? 'text-slate-700' : 'text-slate-300'}`}>
                  {item.metadata?.prompt || item.originalName}
                </p>
                <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                  <span className="truncate">Generated image</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <a
                      href={item.url}
                      download={item.originalName}
                      className="p-1.5 rounded-lg text-blue-500 hover:bg-blue-500/10"
                      aria-label="Download image"
                    >
                      <Download className="w-4 h-4" />
                    </a>
                    <button
                      type="button"
                      onClick={() => handleDelete(item.id)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-[#EF4444] hover:bg-[#DC2626]/10 cursor-pointer transition-colors"
                      aria-label="Delete generated image"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
