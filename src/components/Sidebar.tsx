import React, { useMemo, useState } from 'react';
import {
  Brain,
  Check,
  ChevronUp,
  Download,
  FolderKanban,
  ImagePlus,
  MessageSquare,
  PanelLeft,
  Pencil,
  Search,
  SquarePen,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { ActiveView, AuthUser, ConversationItem, ProjectItem, SettingsSection } from '../types';
import { AccountMenu } from './AccountMenu';

interface SidebarProps {
  user: AuthUser;
  onSignOut: () => void;
  openMobile: boolean;
  onCloseMobile: () => void;
  desktopCollapsed: boolean;
  onToggleDesktopCollapsed: () => void;
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  onOpenSettings: (section?: SettingsSection) => void;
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

function getBucketLabel(updatedAt: number, now: number): string {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const yesterdayMs = todayMs - 24 * 60 * 60 * 1000;
  const sevenDaysMs = todayMs - 7 * 24 * 60 * 60 * 1000;

  if (updatedAt >= todayMs) return 'Today';
  if (updatedAt >= yesterdayMs) return 'Yesterday';
  if (updatedAt >= sevenDaysMs) return 'Previous 7 days';
  return 'Older';
}

export const Sidebar: React.FC<SidebarProps> = ({
  user,
  onSignOut,
  openMobile,
  onCloseMobile,
  desktopCollapsed,
  onToggleDesktopCollapsed,
  activeView,
  onSelectView,
  onOpenSettings,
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
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const navItems: Array<{ id: ActiveView; label: string; icon: React.ReactNode }> = [
    { id: 'chat', label: 'Chats', icon: <MessageSquare className="w-[18px] h-[18px]" strokeWidth={1.75} /> },
    { id: 'projects', label: 'Projects', icon: <FolderKanban className="w-[18px] h-[18px]" strokeWidth={1.75} /> },
    { id: 'create', label: 'Create', icon: <ImagePlus className="w-[18px] h-[18px]" strokeWidth={1.75} /> },
    { id: 'memory', label: 'Memory', icon: <Brain className="w-[18px] h-[18px]" strokeWidth={1.75} /> },
  ];

  const groupedConversations = useMemo(() => {
    const now = Date.now();
    const groups: Array<{ label: string; items: ConversationItem[] }> = [];
    const byLabel = new Map<string, ConversationItem[]>();
    for (const conv of conversations) {
      const label = getBucketLabel(conv.updatedAt || conv.createdAt, now);
      let list = byLabel.get(label);
      if (!list) {
        list = [];
        byLabel.set(label, list);
        groups.push({ label, items: list });
      }
      list.push(conv);
    }
    return groups;
  }, [conversations]);

  const getProjectName = (projectId: string | null) => {
    if (!projectId) return null;
    return projects.find((p) => p.id === projectId)?.name ?? null;
  };

  const dividerClass = isLight ? 'border-slate-200/80' : 'border-white/[0.08]';
  const mutedText = isLight ? 'text-slate-500' : 'text-slate-400';

  const sidebarContent = (
    <div
      className={`h-full flex flex-col w-[min(272px,84vw)] lg:w-[264px] border-r select-none backdrop-blur-2xl pl-[env(safe-area-inset-left)] ${
        isLight
          ? 'bg-white/82 border-slate-200/85 text-slate-900'
          : 'bg-[#070A12]/90 border-white/[0.08] text-slate-100'
      }`}
    >
      {/* Top Brand Row + Sidebar Toggle */}
      <div className="pt-[max(12px,env(safe-area-inset-top))] px-3.5 h-14 flex items-center justify-between gap-2 shrink-0">
        <span className="font-display text-[17px] font-semibold tracking-tight px-1.5">
          Nova
        </span>

        <button
          type="button"
          onClick={onToggleDesktopCollapsed}
          className={`hidden lg:flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg transition-colors cursor-pointer nova-focus-ring ${
            isLight ? 'hover:bg-slate-200/70 text-slate-600' : 'hover:bg-white/[0.07] text-slate-400 hover:text-slate-200'
          }`}
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
        >
          <PanelLeft className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onClick={onCloseMobile}
          className={`lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
            isLight ? 'hover:bg-slate-200/70 text-slate-700' : 'hover:bg-white/[0.08] text-slate-300'
          }`}
          aria-label="Close sidebar"
        >
          <X className="w-5 h-5" strokeWidth={1.75} />
        </button>
      </div>

      {/* New Chat Action */}
      <div className="px-3 pb-2 shrink-0">
        <button
          type="button"
          onClick={() => {
            onNewConversation();
            onCloseMobile();
          }}
          className={`w-full min-h-[40px] px-3 rounded-xl border flex items-center gap-2.5 text-sm font-medium transition-colors cursor-pointer nova-focus-ring ${
            isLight
              ? 'bg-white border-slate-200/90 text-slate-800 hover:bg-slate-50 shadow-xs'
              : 'bg-white/[0.05] border-white/[0.09] text-slate-100 hover:bg-white/[0.09]'
          }`}
        >
          <SquarePen className="w-4 h-4 shrink-0 text-blue-500 dark:text-blue-400" strokeWidth={1.75} />
          <span>New chat</span>
        </button>
      </div>

      {/* Primary Workspace Navigation */}
      <nav className="px-2.5 pb-2 space-y-0.5 shrink-0" aria-label="Primary navigation">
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
              className={`w-full min-h-[40px] flex items-center gap-3 px-3 rounded-xl text-sm transition-colors cursor-pointer whitespace-nowrap nova-focus-ring ${
                active
                  ? isLight
                    ? 'bg-blue-600/10 text-blue-700 font-medium'
                    : 'bg-white/[0.08] text-white font-medium'
                  : isLight
                    ? 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
                    : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-100'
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
        <div
          className={`mx-3 mb-2 px-3 py-1.5 rounded-xl border flex items-center justify-between gap-2 text-xs shrink-0 ${
            isLight
              ? 'bg-blue-50 border-blue-200 text-blue-700'
              : 'bg-blue-500/10 border-blue-500/25 text-blue-300'
          }`}
        >
          <span className="truncate">Project: {getProjectName(activeProjectId)}</span>
          <button
            type="button"
            onClick={() => onSelectProject(null)}
            className="text-slate-400 hover:text-current shrink-0 cursor-pointer"
            aria-label="Clear active project"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Search History */}
      <div className="px-3 pb-2 shrink-0">
        <div
          className={`flex items-center gap-2 px-3 h-9 rounded-xl border text-xs transition-colors ${
            isLight
              ? 'bg-slate-100/80 border-slate-200/80 text-slate-800 focus-within:border-blue-500 focus-within:bg-white'
              : 'bg-white/[0.04] border-white/[0.08] text-slate-200 focus-within:border-blue-500/70'
          }`}
        >
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search chats"
            className="w-full bg-transparent outline-none placeholder:text-slate-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              className="text-slate-400 hover:text-current cursor-pointer"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Independent Scrollable Conversation History */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-3 space-y-2 nova-scroll">
        {conversations.length === 0 ? (
          <p className={`px-3 py-6 text-xs text-center ${mutedText}`}>
            {searchQuery ? 'No matching conversations' : 'No saved conversations yet'}
          </p>
        ) : (
          groupedConversations.map((group) => (
            <div key={group.label} className="space-y-0.5">
              <p className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-slate-500">
                {group.label}
              </p>
              {group.items.map((conv) => {
                const isActive = conv.id === activeConversationId && activeView === 'chat';
                const isEditing = editingId === conv.id;
                const projName = getProjectName(conv.projectId);

                return (
                  <div
                    key={conv.id}
                    className={`group flex items-center gap-1 rounded-xl px-2.5 min-h-[38px] transition-colors ${
                      isActive
                        ? isLight
                          ? 'bg-slate-200/85 text-slate-950 font-medium'
                          : 'bg-white/[0.1] text-white font-medium'
                        : isLight
                          ? 'text-slate-700 hover:bg-slate-200/55'
                          : 'text-slate-300 hover:bg-white/[0.05]'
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
                          className="p-1 text-emerald-500 cursor-pointer"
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
                          className="flex-1 min-w-0 text-left py-1.5 cursor-pointer"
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
                            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                              isLight
                                ? 'text-slate-500 hover:text-slate-900'
                                : 'text-slate-400 hover:text-white'
                            }`}
                            aria-label="Rename conversation"
                          >
                            <Pencil className="w-3.5 h-3.5" strokeWidth={1.75} />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteConversation(conv.id)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-[#EF4444] transition-colors cursor-pointer"
                            aria-label="Delete conversation"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* Anchored Footer: Install PWA (when available) + My Account Row */}
      <div className={`relative p-2.5 border-t ${dividerClass} space-y-1.5 pb-[max(12px,calc(env(safe-area-inset-bottom)+4px))] shrink-0`}>
        <AccountMenu
          open={accountMenuOpen}
          onClose={() => setAccountMenuOpen(false)}
          user={user}
          onOpenSettings={(section) => {
            onOpenSettings(section);
            onCloseMobile();
          }}
          onOpenMemory={() => {
            onSelectView('memory');
            onCloseMobile();
          }}
          onSignOut={() => {
            onCloseMobile();
            onSignOut();
          }}
          variant="sidebar-popover"
          isLight={isLight}
        />

        {!isInstalled && (isInstallable || isIOS) && (
          <button
            type="button"
            onClick={() => (isInstallable ? install() : setShowIOSGuide(true))}
            className={`w-full min-h-[38px] px-3 rounded-xl flex items-center gap-2.5 text-xs font-medium transition-colors cursor-pointer ${
              isLight
                ? 'text-blue-700 hover:bg-blue-50'
                : 'text-blue-300 hover:bg-white/[0.06]'
            }`}
          >
            <Download className="w-4 h-4 shrink-0" strokeWidth={1.75} />
            <span>{isIOS ? 'Add to Home Screen' : 'Install Nova'}</span>
          </button>
        )}

        {/* My Account Entry — Simple User Icon, No Profile Picture, Entire Row Clickable */}
        <button
          type="button"
          onClick={() => setAccountMenuOpen((o) => !o)}
          aria-expanded={accountMenuOpen}
          aria-haspopup="menu"
          className={`w-full min-h-[46px] px-2.5 py-1.5 rounded-xl flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer nova-focus-ring ${
            accountMenuOpen
              ? isLight
                ? 'bg-slate-200/80 text-slate-950'
                : 'bg-white/[0.1] text-white'
              : isLight
                ? 'hover:bg-slate-200/60 text-slate-800'
                : 'hover:bg-white/[0.06] text-slate-100'
          }`}
        >
          <span className="flex items-center gap-3 min-w-0">
            <span
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                isLight ? 'bg-slate-200/80 text-slate-700' : 'bg-white/[0.08] text-slate-200'
              }`}
            >
              <User className="w-[18px] h-[18px]" strokeWidth={1.75} />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium leading-tight truncate">My account</span>
              <span className="block text-[11px] text-slate-500 truncate mt-0.5">{user.name}</span>
            </span>
          </span>
          <ChevronUp
            className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${
              accountMenuOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
      </div>

      {showIOSGuide && (
        <div
          onClick={() => setShowIOSGuide(false)}
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl nova-panel p-6 space-y-4 text-slate-100"
          >
            <h3 className="font-display text-base font-semibold">Install on iPhone / iPad</h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              1. Tap the <strong>Share</strong> icon in Safari.<br />
              2. Scroll down and tap <strong>Add to Home Screen</strong>.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="w-full min-h-[44px] rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium cursor-pointer transition-colors"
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
      {/* Persistent Desktop Sidebar */}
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
