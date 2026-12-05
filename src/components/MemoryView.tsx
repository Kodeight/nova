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

  const panelClass = isLight
    ? 'nova-panel text-slate-900'
    : 'nova-panel text-slate-100';

  const dividerClass = isLight ? 'divide-slate-900/10 border-slate-900/10' : 'divide-white/10 border-white/10';
  const mutedText = isLight ? 'text-slate-600' : 'text-slate-400';

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-4 sm:pt-5 pb-[max(72px,calc(env(safe-area-inset-bottom)+52px))] space-y-6">
      <div className={`flex flex-wrap items-center justify-between gap-4 pb-4 border-b ${dividerClass}`}>
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Memory</h1>
          <p className={`text-sm mt-1 ${mutedText}`}>
            Persistent personal context and project decisions.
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
                  className="min-h-[38px] px-4 rounded-xl nova-btn-destructive text-xs font-medium cursor-pointer"
                >
                  Confirm clear all
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className={`min-h-[38px] px-3 rounded-xl text-xs cursor-pointer ${
                    isLight ? 'text-slate-600 hover:bg-slate-900/5' : 'text-slate-400 hover:text-white hover:bg-white/8'
                  }`}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className={`min-h-[38px] px-3.5 rounded-xl border text-xs font-medium cursor-pointer transition-colors ${
                  isLight
                    ? 'border-[#DC2626]/30 text-[#DC2626] hover:bg-[#DC2626]/8'
                    : 'border-[#EF4444]/35 text-[#EF4444] hover:bg-[#DC2626]/12'
                }`}
              >
                Clear all memories
              </button>
            )}
          </div>
        )}
      </div>

      {/* Add Memory Form */}
      <form onSubmit={handleAdd} className={`rounded-2xl p-5 space-y-4 ${panelClass}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer ${
                category === cat
                  ? 'bg-blue-600 text-white'
                  : isLight
                    ? 'bg-slate-900/5 text-slate-600 hover:bg-slate-900/10'
                    : 'bg-white/[0.05] text-slate-400 hover:text-white hover:bg-white/10'
              }`}
            >
              {cat}
            </button>
          ))}

          {projects.length > 0 && (
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="ml-auto px-3 py-1.5 nova-input text-xs"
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
            className="flex-1 min-h-[42px] nova-input px-3.5 text-sm"
          />
          <button
            type="submit"
            disabled={!content.trim()}
            className="min-h-[42px] px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Remember</span>
          </button>
        </div>
      </form>

      {/* Memory List */}
      {memories.length === 0 ? (
        <div className={`rounded-2xl p-8 text-center space-y-3 ${panelClass}`}>
          <Brain className="w-7 h-7 text-blue-500 mx-auto" />
          <p className={`text-sm max-w-md mx-auto ${mutedText}`}>
            No stored memories yet. Useful preferences and decisions are captured automatically as you chat, or you can add them directly above.
          </p>
        </div>
      ) : (
        <div className={`rounded-2xl overflow-hidden divide-y ${panelClass} ${dividerClass}`}>
          {memories.map((mem) => {
            const projName = mem.projectId
              ? projects.find((p) => p.id === mem.projectId)?.name
              : null;
            const isEditing = editingId === mem.id;

            return (
              <div
                key={mem.id}
                className="px-5 py-4 flex items-start justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className={`flex items-center gap-2 text-xs ${mutedText}`}>
                    <span className="capitalize font-medium text-blue-500">{mem.category}</span>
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
                        className="flex-1 min-h-[36px] nova-input px-3 text-sm"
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
                        className="p-1.5 rounded-lg text-emerald-500 hover:bg-emerald-500/10 cursor-pointer"
                        aria-label="Save memory"
                      >
                        <Check className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className={`p-1.5 rounded-lg cursor-pointer ${mutedText}`}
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
                      className={`min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg cursor-pointer ${
                        isLight
                          ? 'text-slate-500 hover:text-slate-900 hover:bg-slate-900/5'
                          : 'text-slate-500 hover:text-slate-200 hover:bg-white/8'
                      }`}
                      aria-label="Edit memory"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteMemory(mem.id)}
                      className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-500 hover:text-[#EF4444] hover:bg-[#DC2626]/10 cursor-pointer transition-colors"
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
