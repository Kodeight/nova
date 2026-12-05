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

  const panelClass = isLight ? 'nova-panel text-slate-900' : 'nova-panel text-slate-100';
  const dividerClass = isLight ? 'border-slate-900/10' : 'border-white/10';
  const mutedText = isLight ? 'text-slate-600' : 'text-slate-400';

  const inputClass = 'w-full nova-input px-3.5 py-2.5 text-sm';

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-4 sm:pt-5 pb-[max(72px,calc(env(safe-area-inset-bottom)+52px))] space-y-6">
      <div className={`flex flex-wrap items-center justify-between gap-4 pb-4 border-b ${dividerClass}`}>
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Projects</h1>
          <p className={`text-sm mt-1 ${mutedText}`}>
            Establish persistent project contexts so your assistant retains architecture decisions and constraints.
          </p>
        </div>
        {!creating && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="min-h-[40px] px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>New project</span>
          </button>
        )}
      </div>

      {creating && (
        <form onSubmit={handleSubmit} className={`rounded-2xl p-5 sm:p-6 space-y-4 ${panelClass}`}>
          <h2 className="font-display text-base font-semibold">
            {editingId ? 'Edit project context' : 'Create project workspace'}
          </h2>
          <div className="space-y-3">
            <div>
              <label className={`block text-xs font-medium mb-1 ${mutedText}`}>Project name</label>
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
              <label className={`block text-xs font-medium mb-1 ${mutedText}`}>Description</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Core purpose and goals"
                className={inputClass}
              />
            </div>
            <div>
              <label className={`block text-xs font-medium mb-1 ${mutedText}`}>Technical stack</label>
              <input
                type="text"
                value={techStack}
                onChange={(e) => setTechStack(e.target.value)}
                placeholder="e.g., TypeScript, React, Express, SQLite"
                className={inputClass}
              />
            </div>
            <div>
              <label className={`block text-xs font-medium mb-1 ${mutedText}`}>Architecture decisions</label>
              <textarea
                rows={2}
                value={architectureNotes}
                onChange={(e) => setArchitectureNotes(e.target.value)}
                placeholder="Key conventions, APIs, patterns"
                className={inputClass}
              />
            </div>
            <div>
              <label className={`block text-xs font-medium mb-1 ${mutedText}`}>Constraints</label>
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
              className={`min-h-[38px] px-4 rounded-xl text-sm cursor-pointer ${
                isLight ? 'text-slate-600 hover:bg-slate-900/5' : 'text-slate-400 hover:text-white hover:bg-white/8'
              }`}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[38px] px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium cursor-pointer"
            >
              {editingId ? 'Save changes' : 'Create project'}
            </button>
          </div>
        </form>
      )}

      {projects.length === 0 && !creating ? (
        <div className={`rounded-2xl p-8 text-center space-y-3 ${panelClass}`}>
          <FolderKanban className="w-7 h-7 text-blue-500 mx-auto" />
          <p className={`text-sm max-w-md mx-auto ${mutedText}`}>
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
                className={`rounded-2xl p-5 flex flex-col justify-between gap-4 ${panelClass} ${
                  isSelected ? 'ring-1 ring-blue-500/60' : ''
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-display text-base font-semibold">{p.name}</h3>
                    <button
                      type="button"
                      onClick={() => onDeleteProject(p.id)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-[#EF4444] hover:bg-[#DC2626]/10 cursor-pointer transition-colors"
                      aria-label={`Delete ${p.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  {p.description && <p className={`text-sm ${mutedText}`}>{p.description}</p>}
                  {p.techStack && (
                    <p className={`text-xs ${mutedText}`}>
                      <span className="opacity-70">Stack · </span>
                      {p.techStack}
                    </p>
                  )}
                  {p.architectureNotes && (
                    <p className={`text-xs line-clamp-2 ${mutedText}`}>{p.architectureNotes}</p>
                  )}
                </div>

                <div className={`flex items-center gap-2 pt-3 border-t ${dividerClass}`}>
                  <button
                    type="button"
                    onClick={() => onStartProjectChat(p.id)}
                    className={`min-h-[36px] px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                      isLight
                        ? 'bg-blue-600/10 hover:bg-blue-600/18 text-blue-700'
                        : 'bg-blue-600/18 hover:bg-blue-600/28 text-blue-300'
                    }`}
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    <span>Open chat</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => startEdit(p)}
                    className={`min-h-[36px] px-3.5 rounded-lg text-xs cursor-pointer transition-colors ${
                      isLight
                        ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-900/5'
                        : 'text-slate-400 hover:text-white hover:bg-white/8'
                    }`}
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
