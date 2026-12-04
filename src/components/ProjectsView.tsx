import React, { useState } from 'react';
import { FolderKanban, MessageSquarePlus, Plus, Trash2 } from 'lucide-react';
import type { ProjectItem } from '../types';

interface ProjectsViewProps {
  projects: ProjectItem[];
  activeProjectId: string | null;
  onCreateProject: (input: {
    name: string;
    description: string;
    techStack: string;
    architectureNotes: string;
    constraints: string;
  }) => Promise<void>;
  onUpdateProject: (
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      techStack: string;
      architectureNotes: string;
      constraints: string;
    }>
  ) => Promise<void>;
  onDeleteProject: (id: string) => Promise<void>;
  onStartProjectChat: (projectId: string) => void;
  isLight?: boolean;
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  projects,
  activeProjectId,
  onCreateProject,
  onUpdateProject,
  onDeleteProject,
  onStartProjectChat,
  isLight = false,
}) => {
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [techStack, setTechStack] = useState('');
  const [architectureNotes, setArchitectureNotes] = useState('');
  const [constraints, setConstraints] = useState('');

  const resetForm = () => {
    setName('');
    setDescription('');
    setTechStack('');
    setArchitectureNotes('');
    setConstraints('');
    setCreating(false);
    setEditingId(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (editingId) {
      await onUpdateProject(editingId, {
        name,
        description,
        techStack,
        architectureNotes,
        constraints,
      });
    } else {
      await onCreateProject({
        name,
        description,
        techStack,
        architectureNotes,
        constraints,
      });
    }
    resetForm();
  };

  const startEdit = (p: ProjectItem) => {
    setEditingId(p.id);
    setCreating(true);
    setName(p.name);
    setDescription(p.description);
    setTechStack(p.techStack);
    setArchitectureNotes(p.architectureNotes);
    setConstraints(p.constraints);
  };

  const cardClass = isLight
    ? 'liquid-glass text-slate-900'
    : 'liquid-glass text-slate-100';

  const inputClass = isLight
    ? 'w-full rounded-[50px] liquid-glass-subtle px-5 py-3 text-sm text-slate-900 outline-none focus:border-blue-500'
    : 'w-full rounded-[50px] liquid-glass-subtle px-5 py-3 text-sm text-white outline-none focus:border-blue-500';

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-6 pb-[max(28px,calc(env(safe-area-inset-bottom)+16px))] space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Projects</h1>
          <p className="text-sm text-slate-400 mt-1">
            Establish persistent project contexts so your assistant retains architecture decisions and constraints.
          </p>
        </div>
        {!creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="min-h-[44px] px-5 rounded-[50px] bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>New project</span>
          </button>
        )}
      </div>

      {creating && (
        <form onSubmit={handleSubmit} className={`rounded-[50px] border p-6 sm:p-8 space-y-4 ${cardClass}`}>
          <h2 className="font-display text-base font-semibold">
            {editingId ? 'Edit project context' : 'Create project workspace'}
          </h2>
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Project name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Mobile Telemetry App"
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Description</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Core purpose and goals"
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Technical stack</label>
              <input
                type="text"
                value={techStack}
                onChange={(e) => setTechStack(e.target.value)}
                placeholder="e.g., TypeScript, React, Express, SQLite"
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Architecture decisions</label>
              <textarea
                rows={2}
                value={architectureNotes}
                onChange={(e) => setArchitectureNotes(e.target.value)}
                placeholder="Key conventions, APIs, patterns"
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Constraints</label>
              <textarea
                rows={2}
                value={constraints}
                onChange={(e) => setConstraints(e.target.value)}
                placeholder="Performance budgets, compliance, compatibility rules"
                className={inputClass}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={resetForm}
              className="min-h-[42px] px-5 rounded-[50px] text-sm text-slate-400 hover:text-white hover:bg-white/8 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[42px] px-6 rounded-[50px] bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium cursor-pointer"
            >
              {editingId ? 'Save changes' : 'Create project'}
            </button>
          </div>
        </form>
      )}

      {projects.length === 0 && !creating ? (
        <div className={`rounded-[50px] border p-8 text-center space-y-3 ${cardClass}`}>
          <FolderKanban className="w-8 h-8 text-blue-400 mx-auto" />
          <p className="text-sm text-slate-400">
            No project workspaces yet. Create one to scope conversations and long-term project memory.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {projects.map((p) => {
            const isSelected = p.id === activeProjectId;
            return (
              <div
                key={p.id}
                className={`rounded-[50px] border p-6 sm:p-7 flex flex-col justify-between gap-4 ${cardClass} ${
                  isSelected ? 'ring-1 ring-blue-500/60' : ''
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-display text-base font-semibold">{p.name}</h3>
                    <button
                      type="button"
                      onClick={() => onDeleteProject(p.id)}
                      className="p-2 rounded-full text-slate-500 hover:text-rose-400 cursor-pointer"
                      aria-label={`Delete ${p.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {p.description && <p className="text-sm text-slate-400">{p.description}</p>}
                  {p.techStack && (
                    <p className="text-xs text-slate-400">
                      <span className="text-slate-500">Stack · </span>
                      {p.techStack}
                    </p>
                  )}
                  {p.architectureNotes && (
                    <p className="text-xs text-slate-400 line-clamp-2">{p.architectureNotes}</p>
                  )}
                </div>

                <div className="flex items-center gap-2 pt-3 border-t border-white/8">
                  <button
                    type="button"
                    onClick={() => onStartProjectChat(p.id)}
                    className="min-h-[40px] px-4 rounded-[50px] bg-blue-600/18 hover:bg-blue-600/28 text-blue-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    <span>Open chat</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => startEdit(p)}
                    className="min-h-[40px] px-4 rounded-[50px] text-xs text-slate-400 hover:text-white hover:bg-white/8 cursor-pointer"
                  >
                    Edit context
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
