import React, { useMemo, useState } from 'react';
import {
  Brain,
  Check,
  Download,
  FolderKanban,
  ImagePlus,
  MessageSquare,
  PanelLeft,
  Pencil,
  Search,
  Settings,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { ActiveView, AuthUser, ConversationItem, ProjectItem, SettingsSection } from '../types';
import { AccountMenu } from './AccountMenu';

interface SidebarProps {
  user: AuthUser;
  displayName?: string;
  onSignOut: () => void;
  openMobile: boolean;
  onCloseMobile: () => void;
  desktopCollapsed: boolean;
  onToggleDesktopCollapsed: () => void;
  activeView: ActiveView;
  imageModeActive?: boolean;
  onSelectView: (view: ActiveView) => void;
  onStartImageCreate?: () => void;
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
  isTemporaryChat?: boolean;
  onStartTemporaryChat?: () => void;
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
  displayName,
  onSignOut,
  openMobile,
  onCloseMobile,
  desktopCollapsed,
  onToggleDesktopCollapsed,
  activeView,
  imageModeActive = false,
  onSelectView,
  onStartImageCreate,
  onOpenSettings,
  conversations,
  activeConversationId,
  onSelectConversation,
  onRenameConversation,
  onDeleteConversation,
  searchQuery,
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

  const resolvedUserName = (displayName || user.name || 'Account').trim();

  const navItems: Array<{ id: ActiveView; label: string; icon: React.ReactNode }> = [
    { id: 'chat', label: 'Chats', icon: <MessageSquare className="w-[18px] h-[18px]" strokeWidth={1.75} /> },
    { id: 'projects', label: 'Projects', icon: <FolderKanban className="w-[18px] h-[18px]" strokeWidth={1.75} /> },
    { id: 'create', label: 'Create', icon: <ImagePlus className="w-[18px] h-[18px]" strokeWidth={1.75} /> },
    { id: 'memory', label: 'Memory', icon: <Brain className="w-[18px] h-[18px]" strokeWidth={1.75} /> },
  ];

  const handleNavClick = (id: ActiveView, closeMobile = true) => {
    if (id === 'create' && onStartImageCreate) {
      onStartImageCreate();
    } else {
      onSelectView(id);
    }
    if (closeMobile) {
      onCloseMobile();
    }
  };

  const isNavItemActive = (id: ActiveView) => {
    if (id === 'create') {
      return activeView === 'create' || (activeView === 'chat' && imageModeActive);
    }
    if (id === 'chat') {
      return activeView === 'chat' && !imageModeActive;
    }
    return activeView === id;
  };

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

  const mutedText = isLight ? 'text-slate-500' : 'text-slate-400';

  const sidebarContent = (
    <div
      className={`h-full flex flex-col w-full lg:w-[264px] lg:border-r select-none pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] lg:pr-0 ${
        isLight
          ? 'bg-[#f3f7fd] lg:bg-white/50 lg:border-slate-200/85 text-slate-900 lg:backdrop-blur-2xl'
          : 'bg-[#0B0D12] lg:bg-[#13161F]/55 lg:border-white/[0.08] text-slate-100 lg:backdrop-blur-2xl'
      }`}
    >
      {/* Top Brand Row: NOVA + Borderless Search + Collapse/Close */}
      <div className="pt-[max(34px,calc(env(safe-area-inset-top)+24px))] lg:pt-4 pb-3 px-4 min-h-[64px] flex items-center justify-between gap-2 shrink-0">
        <span
          className={`font-display text-[15px] font-bold tracking-widest px-1 ${
            isLight ? 'text-slate-900' : 'text-white'
          }`}
        >
          NOVA
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              onSelectView('search');
              onCloseMobile();
            }}
            className={`min-h-[40px] min-w-[40px] lg:min-h-[38px] lg:min-w-[38px] lg:w-9 lg:h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer nova-focus-ring ${
              isLight
                ? 'hover:bg-slate-200/70 text-slate-600 hover:text-slate-900'
                : 'hover:bg-white/[0.07] text-white/75 hover:text-white'
            }`}
            title="Search chats"
            aria-label="Search chats"
          >
            <Search className="w-[18px] h-[18px] shrink-0" strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={onToggleDesktopCollapsed}
            className={`hidden lg:flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg transition-colors cursor-pointer nova-focus-ring ${
              isLight
                ? 'hover:bg-slate-200/70 text-slate-600 hover:text-slate-900'
                : 'hover:bg-white/[0.07] text-white/75 hover:text-white'
            }`}
            aria-label="Collapse sidebar"
            title="Collapse sidebar"
          >
            <PanelLeft className="w-[18px] h-[18px]" strokeWidth={1.75} />
          </button>

          <button
            type="button"
            onClick={onCloseMobile}
            className={`lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg transition-colors cursor-pointer nova-focus-ring ${
              isLight ? 'hover:bg-slate-200/70 text-slate-700' : 'hover:bg-white/[0.08] text-white'
            }`}
            aria-label="Close menu"
            title="Close menu"
          >
            <X className="w-5 h-5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Primary Workspace Navigation (Gemini-clean: no persistent active pill box, hover-only highlight) */}
      <nav className="px-3 pb-3 space-y-1 shrink-0" aria-label="Primary navigation">
        {navItems.map((item) => {
          const active = isNavItemActive(item.id);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id, true)}
              className={`w-full min-h-[42px] flex items-center gap-3.5 px-3.5 py-2.5 rounded-xl text-sm transition-colors cursor-pointer whitespace-nowrap nova-focus-ring ${
                active
                  ? isLight
                    ? 'text-blue-700 font-medium hover:bg-slate-200/60'
                    : 'text-white font-medium hover:bg-white/[0.06]'
                  : isLight
                    ? 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
                    : 'text-white/70 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <span
                className={
                  active
                    ? isLight
                      ? 'text-blue-700'
                      : 'text-white'
                    : isLight
                      ? 'text-slate-600'
                      : 'text-white/75'
                }
              >
                {item.icon}
              </span>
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

      {/* Independent Scrollable Conversation History */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0 overflow-y-auto px-3 pt-1 pb-2 space-y-4 nova-scroll">
          {conversations.length === 0 ? (
            <p className={`px-3 py-8 text-xs text-center ${mutedText}`}>
              {searchQuery ? 'No matching conversations' : 'No saved conversations yet'}
            </p>
          ) : (
            groupedConversations.map((group) => (
              <div key={group.label} className="space-y-1">
                <p
                  className={`px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider ${
                    isLight ? 'text-slate-400' : 'text-white/40'
                  }`}
                >
                  {group.label}
                </p>
                <div className="space-y-0.5">
                  {group.items.map((conv) => {
                    const isActive = conv.id === activeConversationId && activeView === 'chat';
                    const isEditing = editingId === conv.id;
                    const projName = getProjectName(conv.projectId);

                    return (
                      <div
                        key={conv.id}
                        className={`group flex items-center gap-2 rounded-xl px-3 min-h-[40px] transition-colors ${
                          isActive
                            ? isLight
                              ? 'text-slate-950 font-medium hover:bg-slate-200/60'
                              : 'text-white font-medium hover:bg-white/[0.06]'
                            : isLight
                              ? 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-950'
                              : 'text-white/70 hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        {isEditing ? (
                          <div className="flex items-center gap-1.5 w-full py-1">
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
                              className={`flex-1 bg-transparent text-xs outline-none border-b border-blue-500 py-0.5 ${
                                isLight ? 'text-slate-900' : 'text-white'
                              }`}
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
                              <div className="text-[13px] truncate leading-snug">
                                {conv.title || 'New conversation'}
                              </div>
                              {projName && (
                                <div
                                  className={`text-[11px] truncate mt-0.5 ${
                                    isLight ? 'text-slate-400' : 'text-white/40'
                                  }`}
                                >
                                  {projName}
                                </div>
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
                                    : 'text-white/50 hover:text-white'
                                }`}
                                aria-label="Rename conversation"
                              >
                                <Pencil className="w-3.5 h-3.5" strokeWidth={1.75} />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDeleteConversation(conv.id)}
                                className={`p-1.5 rounded-lg hover:text-[#EF4444] transition-colors cursor-pointer ${
                                  isLight ? 'text-slate-500' : 'text-white/50'
                                }`}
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
              </div>
            ))
          )}
        </div>
      </div>

      {/* Anchored Footer: Install PWA + User Name + Settings Gear Icon */}
      <div className="relative px-3.5 pt-1.5 space-y-1.5 pb-[max(12px,env(safe-area-inset-bottom))] shrink-0">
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
                : 'text-white/70 hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            <Download className="w-4 h-4 shrink-0" strokeWidth={1.75} />
            <span>{isIOS ? 'Add to Home Screen' : 'Install Nova'}</span>
          </button>
        )}

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setAccountMenuOpen((o) => !o);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            aria-expanded={accountMenuOpen}
            aria-haspopup="menu"
            className={`flex-1 min-w-0 min-h-[44px] px-2.5 py-1.5 rounded-xl flex items-center gap-3 text-left transition-colors cursor-pointer nova-focus-ring ${
              accountMenuOpen
                ? isLight
                  ? 'bg-slate-200/75 text-slate-950'
                  : 'bg-white/[0.1] text-white'
                : isLight
                  ? 'hover:bg-slate-200/60 text-slate-800'
                  : 'hover:bg-white/[0.06] text-white'
            }`}
          >
            <span
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                isLight ? 'bg-slate-200/80 text-slate-700' : 'bg-white/[0.08] text-white'
              }`}
            >
              <User className="w-[18px] h-[18px]" strokeWidth={1.75} />
            </span>
            <span
              className={`block text-sm font-medium leading-tight truncate ${
                isLight ? 'text-slate-900' : 'text-white'
              }`}
            >
              {resolvedUserName}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setAccountMenuOpen(false);
              onOpenSettings('preferences');
              onCloseMobile();
            }}
            className={`min-h-[42px] min-w-[42px] rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer nova-focus-ring ${
              isLight
                ? 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-950'
                : 'text-white/70 hover:bg-white/[0.08] hover:text-white'
            }`}
            title="Settings"
            aria-label="Settings"
          >
            <Settings className="w-[18px] h-[18px]" strokeWidth={1.75} />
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

  const collapsedRail = (
    <div
      className={`h-full flex flex-col items-center justify-between pt-[max(12px,calc(env(safe-area-inset-top)+6px))] pb-[max(12px,calc(env(safe-area-inset-bottom)+6px))] w-14 border-r select-none ${
        isLight
          ? 'bg-white/40 border-slate-200/85 text-slate-900'
          : 'bg-transparent border-white/[0.08] text-slate-100'
      }`}
    >
      {/* Top: Borderless Expand Toggle + Search */}
      <div className="flex flex-col items-center gap-2 w-full px-2 shrink-0">
        <button
          type="button"
          onClick={onToggleDesktopCollapsed}
          className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer nova-focus-ring ${
            isLight
              ? 'hover:bg-slate-200/70 text-slate-700'
              : 'hover:bg-white/[0.08] text-white/75 hover:text-white'
          }`}
          title="Open sidebar"
          aria-label="Open sidebar"
        >
          <PanelLeft className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onClick={() => onSelectView('search')}
          className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer nova-focus-ring ${
            isLight
              ? 'hover:bg-slate-200/70 text-slate-700'
              : 'hover:bg-white/[0.08] text-white/75 hover:text-white'
          }`}
          title="Search chats"
          aria-label="Search chats"
        >
          <Search className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </button>
      </div>

      {/* Middle: Navigation view icons (no persistent active pill box, hover-only highlight) */}
      <div className="flex flex-col items-center gap-2 w-full px-2 my-auto">
        {navItems.map((item) => {
          const active = isNavItemActive(item.id);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id, false)}
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer nova-focus-ring ${
                active
                  ? isLight
                    ? 'text-blue-700 hover:bg-slate-200/60'
                    : 'text-white hover:bg-white/[0.06]'
                  : isLight
                    ? 'text-slate-500 hover:bg-slate-200/60 hover:text-slate-900'
                    : 'text-white/60 hover:bg-white/[0.06] hover:text-white'
              }`}
              title={item.label}
              aria-label={item.label}
            >
              {item.icon}
            </button>
          );
        })}
      </div>

      {/* Bottom: Settings + Account icon */}
      <div className="relative flex flex-col items-center gap-2 w-full px-2 shrink-0">
        <AccountMenu
          open={accountMenuOpen && desktopCollapsed}
          onClose={() => setAccountMenuOpen(false)}
          user={user}
          onOpenSettings={(section) => onOpenSettings(section)}
          onOpenMemory={() => onSelectView('memory')}
          onSignOut={() => onSignOut()}
          variant="sidebar-popover"
          isLight={isLight}
        />
        <button
          type="button"
          onClick={() => {
            setAccountMenuOpen(false);
            onOpenSettings('preferences');
          }}
          className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer nova-focus-ring ${
            isLight
              ? 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-950'
              : 'text-white/70 hover:bg-white/[0.08] hover:text-white'
          }`}
          title="Settings"
          aria-label="Settings"
        >
          <Settings className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setAccountMenuOpen((o) => !o);
          }}
          onPointerDown={(e) => e.stopPropagation()}
          className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer nova-focus-ring ${
            accountMenuOpen && desktopCollapsed
              ? isLight
                ? 'bg-slate-200 text-slate-950'
                : 'bg-white/[0.14] text-white'
              : isLight
                ? 'bg-slate-200/80 text-slate-700 hover:bg-slate-200'
                : 'bg-white/[0.08] text-white hover:bg-white/[0.12]'
          }`}
          title={resolvedUserName}
          aria-label={resolvedUserName}
          aria-expanded={accountMenuOpen}
        >
          <User className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Persistent Desktop Sidebar */}
      {!desktopCollapsed ? (
        <aside className="hidden lg:block h-full shrink-0">{sidebarContent}</aside>
      ) : (
        <aside className="hidden lg:block h-full shrink-0">{collapsedRail}</aside>
      )}

      {/* Full-Screen Closable Menu on Mobile / PWA */}
      {openMobile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className={`fixed inset-0 w-screen h-[100dvh] z-50 lg:hidden flex flex-col overflow-hidden ${
            isLight ? 'bg-[#f3f7fd]' : 'bg-[#0B0D12]'
          }`}
        >
          <aside className="w-full h-full flex flex-col">{sidebarContent}</aside>
        </div>
      )}
    </>
  );
};
