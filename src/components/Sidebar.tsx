import React, { useState } from 'react';
import {
  Brain,
  Check,
  Download,
  FolderKanban,
  ImagePlus,
  LogOut,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { ActiveView, AuthUser, ConversationItem, ProjectItem } from '../types';

interface SidebarProps {
  user: AuthUser;
  onSignOut: () => void;
  openMobile: boolean;
  onCloseMobile: () => void;
  desktopCollapsed: boolean;
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  conversations: ConversationItem[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onRenameConversation: (id: string, title: string) => Promise<void>;
  onDeleteConversation: (id: string) => Promise<void>;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  projects: ProjectItem[];
  activeProjectId: string | null;
  onSelectProject: (id: string | null) => void;
  isLight?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  user,
  onSignOut,
  openMobile,
  onCloseMobile,
  desktopCollapsed,
  activeView,
  onSelectView,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  onRenameConversation,
  onDeleteConversation,
  searchQuery,
  onSearchChange,
  projects,
  activeProjectId,
  onSelectProject,
  isLight = false,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const navItems: Array<{ id: ActiveView; label: string; icon: React.ReactNode }> = [
    { id: 'chat', label: 'Chats', icon: <MessageSquare className="w-4 h-4" /> },
    { id: 'projects', label: 'Projects', icon: <FolderKanban className="w-4 h-4" /> },
    { id: 'create', label: 'Create', icon: <ImagePlus className="w-4 h-4" /> },
    { id: 'memory', label: 'Memory', icon: <Brain className="w-4 h-4" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
  ];

  const getProjectName = (projectId: string | null) => {
    if (!projectId) return null;
    return projects.find((p) => p.id === projectId)?.name ?? null;
  };

  const sidebarContent = (
    <div
      className={`h-full flex flex-col w-[min(280px,84vw)] border-r select-none backdrop-blur-2xl pl-[env(safe-area-inset-left)] ${
        isLight
          ? 'bg-white/70 border-white/70 text-slate-900'
          : 'bg-[#080B12]/78 border-white/10 text-slate-100'
      }`}
    >
      {/* Top Actions (No logo or NOVA text in front) */}
      <div className="pt-[max(14px,calc(env(safe-area-inset-top)+4px))] px-3.5 pb-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            onNewConversation();
            onCloseMobile();
          }}
          className={`flex-1 min-h-[42px] px-4 rounded-[50px] liquid-glass-subtle flex items-center gap-2 text-sm font-medium transition-all hover:brightness-110 cursor-pointer ${
            isLight ? 'text-slate-800' : 'text-slate-100'
          }`}
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span>New chat</span>
        </button>

        <button
          type="button"
          onClick={onCloseMobile}
          className={`lg:hidden min-h-[42px] min-w-[42px] flex items-center justify-center rounded-[50px] transition-colors cursor-pointer ${
            isLight ? 'hover:bg-slate-200/70 text-slate-700' : 'hover:bg-white/8 text-slate-300'
          }`}
          aria-label="Close sidebar"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Primary Navigation */}
      <nav className="px-2.5 pb-2 space-y-1" aria-label="Primary navigation">
        {navItems.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectView(item.id);
                onCloseMobile();
              }}
              className={`w-full min-h-[42px] flex items-center gap-3 px-4 rounded-[50px] text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? isLight
                    ? 'bg-blue-50 text-blue-700'
                    : 'bg-blue-600/18 text-blue-300'
                  : isLight
                    ? 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
                    : 'text-slate-400 hover:bg-white/6 hover:text-slate-100'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Active Project Scope Indicator */}
      {activeProjectId && (
        <div className="mx-3 mb-2 px-4 py-2 rounded-[50px] bg-blue-500/10 border border-blue-500/20 flex items-center justify-between gap-2 text-xs">
          <span className="truncate text-blue-300">
            Project: {getProjectName(activeProjectId)}
          </span>
          <button
            type="button"
            onClick={() => onSelectProject(null)}
            className="text-slate-400 hover:text-white shrink-0 cursor-pointer"
            aria-label="Clear active project"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Search History */}
      <div className="px-3 pb-2.5">
        <div
          className={`flex items-center gap-2 px-4 h-10 rounded-[50px] liquid-glass-subtle text-xs ${
            isLight ? 'text-slate-800' : 'text-slate-200'
          }`}
        >
          <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search conversations"
            className="w-full bg-transparent outline-none placeholder:text-slate-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="text-slate-500 hover:text-slate-200 cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Conversation History List */}
      <div className="flex-1 overflow-y-auto px-2.5 space-y-1 nova-scroll">
        {conversations.length === 0 ? (
          <p className="px-3 py-6 text-xs text-slate-500 text-center">
            {searchQuery ? 'No matching conversations' : 'No saved conversations yet'}
          </p>
        ) : (
          conversations.map((conv) => {
            const isActive = conv.id === activeConversationId && activeView === 'chat';
            const isEditing = editingId === conv.id;
            const projName = getProjectName(conv.projectId);

            return (
              <div
                key={conv.id}
                className={`group flex items-center gap-1 rounded-[50px] px-3.5 min-h-[42px] transition-colors ${
                  isActive
                    ? isLight
                      ? 'bg-slate-200/80 text-slate-950'
                      : 'bg-white/10 text-white'
                    : isLight
                      ? 'text-slate-700 hover:bg-slate-200/50'
                      : 'text-slate-300 hover:bg-white/6'
                }`}
              >
                {isEditing ? (
                  <div className="flex items-center gap-1 w-full py-1">
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && editTitle.trim()) {
                          onRenameConversation(conv.id, editTitle.trim());
                          setEditingId(null);
                        } else if (e.key === 'Escape') {
                          setEditingId(null);
                        }
                      }}
                      autoFocus
                      className="flex-1 bg-transparent text-xs outline-none border-b border-blue-500 py-0.5"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (editTitle.trim()) {
                          onRenameConversation(conv.id, editTitle.trim());
                        }
                        setEditingId(null);
                      }}
                      className="p-1 text-emerald-400 cursor-pointer"
                      aria-label="Confirm rename"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectConversation(conv.id);
                        onSelectView('chat');
                        onCloseMobile();
                      }}
                      className="flex-1 min-w-0 text-left py-2 cursor-pointer"
                    >
                      <div className="text-[13px] truncate">{conv.title || 'New conversation'}</div>
                      {projName && (
                        <div className="text-[11px] text-slate-500 truncate">{projName}</div>
                      )}
                    </button>

                    <div className="flex items-center opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(conv.id);
                          setEditTitle(conv.title);
                        }}
                        className="p-1.5 rounded-full text-slate-500 hover:text-slate-200 cursor-pointer"
                        aria-label="Rename conversation"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteConversation(conv.id)}
                        className="p-1.5 rounded-full text-slate-500 hover:text-rose-400 cursor-pointer"
                        aria-label="Delete conversation"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Footer Account + Install PWA */}
      <div className="p-3 border-t border-white/8 space-y-2 pb-[max(14px,calc(env(safe-area-inset-bottom)+4px))]">
        {!isInstalled && (isInstallable || isIOS) && (
          <button
            type="button"
            onClick={() => (isInstallable ? install() : setShowIOSGuide(true))}
            className="w-full min-h-[40px] flex items-center justify-center gap-2 rounded-[50px] bg-blue-600/18 hover:bg-blue-600/28 text-blue-300 text-xs font-medium transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isIOS ? 'Add to Home Screen' : 'Install App'}</span>
          </button>
        )}

        <div
          className={`flex items-center justify-between gap-2 px-3.5 py-2 rounded-[50px] liquid-glass-subtle ${
            isLight ? 'text-slate-800' : 'text-slate-200'
          }`}
        >
          <div className="min-w-0">
            <p className="text-xs font-medium truncate">{user.name}</p>
            <p className="text-[11px] text-slate-500 truncate">{user.email}</p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-full text-slate-400 hover:text-rose-400 hover:bg-white/8 transition-colors cursor-pointer shrink-0"
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {showIOSGuide && (
        <div
          onClick={() => setShowIOSGuide(false)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-[50px] liquid-glass p-7 space-y-4 text-slate-100"
          >
            <h3 className="font-display text-base font-semibold">Install on iPhone / iPad</h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              1. Tap the <strong>Share</strong> icon in Safari.<br />
              2. Scroll down and tap <strong>Add to Home Screen</strong>.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full min-h-[44px] rounded-[50px] bg-blue-600 text-white text-sm font-medium cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      {/* Desktop Collapsible Rail */}
      {!desktopCollapsed && (
        <aside className="hidden lg:block h-full shrink-0">{sidebarContent}</aside>
      )}

      {/* Mobile Slide-Over Drawer */}
      {openMobile && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            onClick={onCloseMobile}
            className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity"
          />
          <aside className="relative z-10 h-full">{sidebarContent}</aside>
        </div>
      )}
    </>
  );
};
