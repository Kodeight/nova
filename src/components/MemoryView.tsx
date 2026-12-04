import React, { useState } from 'react';
import { Brain, Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { MemoryItem, ProjectItem } from '../types';

interface MemoryViewProps {
  memories: MemoryItem[];
  projects: ProjectItem[];
  onCreateMemory: (input: {
    category: MemoryItem['category'];
    content: string;
    projectId?: string | null;
  }) => Promise<void>;
  onUpdateMemory: (id: string, patch: { content?: string; category?: MemoryItem['category'] }) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
  onClearMemories: () => Promise<void>;
  isLight?: boolean;
}

const CATEGORIES: MemoryItem['category'][] = ['preference', 'personal', 'project', 'decision', 'fact'];

export const MemoryView: React.FC<MemoryViewProps> = ({
  memories,
  projects,
  onCreateMemory,
  onUpdateMemory,
  onDeleteMemory,
  onClearMemories,
  isLight = false,
}) => {
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryItem['category']>('preference');
  const [projectId, setProjectId] = useState<string>('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    await onCreateMemory({
      category,
      content: content.trim(),
      projectId: projectId || null,
    });
    setContent('');
  };

  const cardClass = isLight
    ? 'liquid-glass text-slate-900'
    : 'liquid-glass text-slate-100';

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-6 pb-[max(28px,calc(env(safe-area-inset-bottom)+16px))] space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Memory</h1>
          <p className="text-sm text-slate-400 mt-1">
            Persistent personal context and project decisions stored on the server.
          </p>
        </div>
        {memories.length > 0 && (
          <div className="flex items-center gap-2">
            {confirmClear ? (
              <>
                <button
                  type="button"
                  onClick={async () => {
                    await onClearMemories();
                    setConfirmClear(false);
                  }}
                  className="min-h-[40px] px-4 rounded-[50px] bg-rose-600 text-white text-xs font-medium cursor-pointer"
                >
                  Confirm clear all
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="min-h-[40px] px-4 rounded-[50px] text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="min-h-[40px] px-4 rounded-[50px] border border-rose-500/30 text-rose-300 hover:bg-rose-500/15 text-xs font-medium cursor-pointer"
              >
                Clear all memories
              </button>
            )}
          </div>
        )}
      </div>

      {/* Add Memory Form */}
      <form onSubmit={handleAdd} className={`rounded-[50px] p-6 sm:p-7 space-y-4 ${cardClass}`}>
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`px-4 py-1.5 rounded-[50px] text-xs font-medium capitalize transition-colors cursor-pointer ${
                category === cat
                  ? 'bg-blue-600 text-white'
                  : isLight
                    ? 'liquid-glass-subtle text-slate-600 hover:brightness-105'
                    : 'liquid-glass-subtle text-slate-400 hover:text-white'
              }`}
            >
              {cat}
            </button>
          ))}

          {projects.length > 0 && (
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className={`ml-auto px-4 py-1.5 rounded-[50px] liquid-glass-subtle text-xs outline-none ${
                isLight ? 'text-slate-800' : 'text-slate-200'
              }`}
            >
              <option value="">Global memory</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  Project: {p.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Add something to remember across conversations..."
            className={`flex-1 rounded-[50px] liquid-glass-subtle px-5 py-3 text-sm outline-none ${
              isLight ? 'text-slate-900 focus:border-blue-500' : 'text-white focus:border-blue-500'
            }`}
          />
          <button
            type="submit"
            disabled={!content.trim()}
            className="min-h-[44px] px-5 rounded-[50px] bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Remember</span>
          </button>
        </div>
      </form>

      {/* Memory List */}
      {memories.length === 0 ? (
        <div className={`rounded-[50px] border p-8 text-center space-y-3 ${cardClass}`}>
          <Brain className="w-8 h-8 text-blue-400 mx-auto" />
          <p className="text-sm text-slate-400">
            No stored memories yet. Useful preferences and decisions are captured automatically as you chat, or you can add them directly above.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {memories.map((mem) => {
            const projName = mem.projectId
              ? projects.find((p) => p.id === mem.projectId)?.name
              : null;
            const isEditing = editingId === mem.id;

            return (
              <div
                key={mem.id}
                className={`rounded-[50px] border px-6 py-4 flex items-start justify-between gap-3 ${cardClass}`}
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <span className="capitalize font-medium text-blue-400">{mem.category}</span>
                    {projName && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{projName}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {new Date(mem.updatedAt).toLocaleDateString()}
                    </span>
                  </div>

                  {isEditing ? (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        className="flex-1 rounded-[50px] border border-blue-500/50 bg-transparent px-4 py-1.5 text-sm outline-none"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (editDraft.trim()) {
                            await onUpdateMemory(mem.id, { content: editDraft.trim() });
                          }
                          setEditingId(null);
                        }}
                        className="p-1.5 text-emerald-400 cursor-pointer"
                        aria-label="Save memory"
                      >
                        <Check className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="p-1.5 text-slate-400 cursor-pointer"
                        aria-label="Cancel edit"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <p className="text-sm leading-relaxed">{mem.content}</p>
                  )}
                </div>

                {!isEditing && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(mem.id);
                        setEditDraft(mem.content);
                      }}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-slate-500 hover:text-slate-200 cursor-pointer"
                      aria-label="Edit memory"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteMemory(mem.id)}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-slate-500 hover:text-rose-400 cursor-pointer"
                      aria-label="Delete memory"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
