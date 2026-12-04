import React, { useCallback, useEffect, useState } from 'react';
import { Download, ImagePlus, Loader2, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/authClient';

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

  const cardClass = isLight
    ? 'liquid-glass text-slate-900'
    : 'liquid-glass text-slate-100';

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-6 pb-[max(28px,calc(env(safe-area-inset-bottom)+16px))] space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Create</h1>
        <p className="text-sm text-slate-400 mt-1">
          {imageCapability.available
            ? 'Create images from text descriptions.'
            : 'Image generation is temporarily unavailable.'}
        </p>
      </div>

      <form onSubmit={handleGenerate} className={`rounded-[50px] p-6 sm:p-7 space-y-4 ${cardClass}`}>
        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe the image you want to create..."
          className={`w-full rounded-[32px] liquid-glass-subtle px-5 py-3.5 text-sm outline-none resize-none ${
            isLight ? 'text-slate-900 focus:border-blue-500' : 'text-white focus:border-blue-500'
          }`}
        />
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-slate-500 pl-2">Saved automatically to your gallery</span>
          <button
            type="submit"
            disabled={!prompt.trim() || generating || !imageCapability.available}
            className="min-h-[44px] px-6 rounded-[50px] bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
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
          <p className="text-xs text-rose-300 bg-rose-950/30 border border-rose-500/30 rounded-[50px] px-5 py-3">
            {error}
          </p>
        )}
      </form>

      {gallery.length === 0 ? (
        <div className={`rounded-[50px] p-8 text-center text-sm text-slate-400 ${cardClass}`}>
          Your generated images will appear here.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {gallery.map((item) => (
            <div key={item.id} className={`rounded-[36px] overflow-hidden ${cardClass}`}>
              <img
                src={item.url}
                alt={item.metadata?.prompt || item.originalName}
                referrerPolicy="no-referrer"
                className="w-full aspect-square object-cover bg-black/40"
              />
              <div className="p-4 space-y-2">
                <p className="text-xs text-slate-300 line-clamp-2">
                  {item.metadata?.prompt || item.originalName}
                </p>
                <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                  <span className="truncate">Generated image</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <a
                      href={item.url}
                      download={item.originalName}
                      className="p-1.5 rounded-full text-blue-400 hover:bg-white/8"
                      aria-label="Download image"
                    >
                      <Download className="w-4 h-4" />
                    </a>
                    <button
                      type="button"
                      onClick={() => handleDelete(item.id)}
                      className="p-1.5 rounded-full text-slate-500 hover:text-rose-400 cursor-pointer"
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
