import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Database,
  Download,
  HelpCircle,
  LogOut,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
} from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { apiFetch, saveRememberedLogin } from '../lib/authClient';
import type { AuthUser, NovaSettings, SettingsSection } from '../types';

interface StoredFileSummary {
  id: string;
  originalName: string;
  sizeBytes: number;
  category: string;
  createdAt: number;
}

interface SettingsViewProps {
  user: AuthUser;
  initialSection?: SettingsSection;
  onUserUpdated: (user: AuthUser) => void;
  onAccountDeleted: () => void;
  onSignOut: () => void;
  onBackToChat: () => void;
  settings: NovaSettings;
  onUpdateSettings: (patch: Partial<NovaSettings>) => Promise<void>;
  onClearAllConversations: () => Promise<void>;
  onOpenMemory: () => void;
  isLight?: boolean;
}

const VOICES = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede', 'Leda', 'Orus'];

const SECTIONS: Array<{
  id: SettingsSection;
  label: string;
  subtitle: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'account',
    label: 'My Account',
    subtitle: 'Name, email, and account management',
    icon: <User className="w-[18px] h-[18px]" strokeWidth={1.75} />,
  },
  {
    id: 'preferences',
    label: 'Preferences',
    subtitle: 'General, appearance, voice, notifications',
    icon: <SlidersHorizontal className="w-[18px] h-[18px]" strokeWidth={1.75} />,
  },
  {
    id: 'ai',
    label: 'AI & Personalization',
    subtitle: 'AI preferences, memory, conversation style',
    icon: <Sparkles className="w-[18px] h-[18px]" strokeWidth={1.75} />,
  },
  {
    id: 'data',
    label: 'Data & Privacy',
    subtitle: 'Chat history, uploaded files, export data',
    icon: <Database className="w-[18px] h-[18px]" strokeWidth={1.75} />,
  },
  {
    id: 'about',
    label: 'About',
    subtitle: 'Help center, about Nova, version',
    icon: <HelpCircle className="w-[18px] h-[18px]" strokeWidth={1.75} />,
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  initialSection = 'preferences',
  onUserUpdated,
  onAccountDeleted,
  onSignOut,
  onBackToChat,
  settings,
  onUpdateSettings,
  onClearAllConversations,
  onOpenMemory,
  isLight = false,
}) => {
  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection);
  const [mobileSubpageOpen, setMobileSubpageOpen] = useState(false);

  const [accountName, setAccountName] = useState(user.name);
  const [savingAccount, setSavingAccount] = useState(false);
  const [accountFeedback, setAccountFeedback] = useState<string | null>(null);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  const [files, setFiles] = useState<StoredFileSummary[]>([]);
  const [micPermission, setMicPermission] = useState<string>('unknown');
  const [notifPermission, setNotifPermission] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );
  const [confirmClearChats, setConfirmClearChats] = useState(false);
  const [exportingData, setExportingData] = useState(false);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  useEffect(() => {
    setActiveSection(initialSection);
    if (initialSection === 'account') {
      setMobileSubpageOpen(true);
    }
  }, [initialSection]);

  useEffect(() => {
    setAccountName(user.name);
  }, [user.name]);

  const loadFiles = useCallback(async () => {
    try {
      const res = await apiFetch('/api/files');
      if (res.ok) setFiles((await res.json()) as StoredFileSummary[]);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    loadFiles();
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => setMicPermission(status.state))
        .catch(() => setMicPermission('prompt'));
    }
  }, [loadFiles]);

  const handleSaveAccountName = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = accountName.trim();
    if (!trimmed || savingAccount) return;
    setSavingAccount(true);
    setAccountFeedback(null);
    try {
      const res = await apiFetch('/api/auth/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      if (res.ok) {
        const data = (await res.json()) as { user?: AuthUser };
        if (data.user) {
          onUserUpdated(data.user);
        }
        setAccountFeedback('Saved');
        window.setTimeout(() => setAccountFeedback(null), 2000);
      } else {
        setAccountFeedback('Retry');
        window.setTimeout(() => setAccountFeedback(null), 3000);
      }
    } catch {
      setAccountFeedback('Retry');
      window.setTimeout(() => setAccountFeedback(null), 3000);
    } finally {
      setSavingAccount(false);
    }
  };

  const handleToggleRememberMe = async () => {
    const nextRemember = !user.rememberMe;
    saveRememberedLogin(user.email, nextRemember);
    try {
      const res = await apiFetch('/api/auth/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rememberMe: nextRemember }),
      });
      if (res.ok) {
        const data = (await res.json()) as { user?: AuthUser };
        if (data.user) {
          onUserUpdated(data.user);
        }
      }
    } catch {
      // Non-critical if offline
    }
  };

  const handleDeleteAccount = async () => {
    if (deletingAccount) return;
    setDeletingAccount(true);
    try {
      const res = await apiFetch('/api/auth/me', { method: 'DELETE' });
      if (res.ok) {
        onAccountDeleted();
      } else {
        setConfirmDeleteAccount(false);
      }
    } catch {
      setConfirmDeleteAccount(false);
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleDeleteFile = async (id: string) => {
    await apiFetch(`/api/files/${id}`, { method: 'DELETE' });
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const handleRequestMic = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setMicPermission('granted');
    } catch {
      setMicPermission('denied');
    }
  };

  const handleToggleNotifications = async () => {
    const nextEnabled = !settings.enableNotifications;
    if (nextEnabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        const perm = await Notification.requestPermission();
        setNotifPermission(perm);
      } catch {
        // Ignore permission prompt errors
      }
    }
    await onUpdateSettings({ enableNotifications: nextEnabled });
  };

  const handleExportData = async () => {
    if (exportingData) return;
    setExportingData(true);
    try {
      const [convRes, memRes] = await Promise.all([
        apiFetch('/api/conversations'),
        apiFetch('/api/memories'),
      ]);
      const payload = {
        exportedAt: new Date().toISOString(),
        account: { name: user.name, email: user.email },
        settings,
        conversations: convRes.ok ? await convRes.json() : [],
        memories: memRes.ok ? await memRes.json() : [],
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nova-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExportingData(false);
    }
  };

  const dividerClass = isLight ? 'border-slate-200/80' : 'border-white/[0.08]';
  const divideYClass = isLight ? 'divide-y divide-slate-200/75' : 'divide-y divide-white/[0.07]';
  const mutedText = isLight ? 'text-slate-500' : 'text-slate-400';
  const secondaryBtn = isLight
    ? 'border border-slate-300/90 bg-white/75 text-slate-800 hover:bg-slate-100'
    : 'border border-white/[0.12] bg-white/[0.04] text-slate-200 hover:bg-white/[0.08]';

  const renderToggle = (checked: boolean, onToggle: () => void, label: string) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 nova-focus-ring ${
        checked ? 'bg-blue-600' : isLight ? 'bg-slate-300' : 'bg-slate-600'
      }`}
    >
      <span
        className={`block w-5 h-5 rounded-full bg-white shadow-xs transition-transform duration-150 ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  );

  const renderSectionContent = () => {
    if (activeSection === 'account') {
      return (
        <div className={divideYClass}>
          {/* Account Information */}
          <div className="py-4 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold">Account information</h2>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Your personal account details used across Nova.
              </p>
            </div>

            <form onSubmit={handleSaveAccountName} className="space-y-3 max-w-md">
              <div>
                <label className={`block text-xs mb-1.5 ${mutedText}`}>Name</label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={accountName}
                    onChange={(e) => setAccountName(e.target.value)}
                    placeholder="Your name"
                    className="nova-input flex-1 px-3.5 py-2.5 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={savingAccount || !accountName.trim() || accountName.trim() === user.name}
                    className="min-h-[40px] px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white text-xs font-medium transition-colors cursor-pointer shrink-0"
                  >
                    {accountFeedback || (savingAccount ? 'Saving…' : 'Save')}
                  </button>
                </div>
              </div>

              <div className="pt-1">
                <label className={`block text-xs mb-1 ${mutedText}`}>Email</label>
                <p className="text-sm">{user.email}</p>
              </div>

              <div className="pt-1">
                <label className={`block text-xs mb-1 ${mutedText}`}>Member since</label>
                <p className="text-sm tabular-nums">
                  {new Date(user.createdAt).toLocaleDateString()}
                </p>
              </div>

              {user.lastLoginAt && (
                <div className="pt-1">
                  <label className={`block text-xs mb-1 ${mutedText}`}>Last sign-in</label>
                  <p className="text-sm tabular-nums">
                    {new Date(user.lastLoginAt).toLocaleString()}
                  </p>
                </div>
              )}
            </form>
          </div>

          {/* Remember Login Details */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Remember login details</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Pre-fill your email on the sign-in screen on this device.
              </p>
            </div>
            {renderToggle(
              Boolean(user.rememberMe),
              handleToggleRememberMe,
              'Remember login details'
            )}
          </div>

          {/* Account Management */}
          <div className="py-5 space-y-3">
            <div>
              <h3 className="text-sm font-medium">Account management</h3>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Permanently delete your account, conversations, uploaded files, and stored memories.
              </p>
            </div>

            {confirmDeleteAccount ? (
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleDeleteAccount}
                  disabled={deletingAccount}
                  className="min-h-[40px] px-4 rounded-xl nova-btn-destructive text-xs font-medium cursor-pointer"
                >
                  {deletingAccount ? 'Deleting account…' : 'Confirm delete account'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteAccount(false)}
                  className={`min-h-[40px] px-4 rounded-xl text-xs font-medium cursor-pointer ${secondaryBtn}`}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDeleteAccount(true)}
                className="min-h-[40px] px-4 rounded-xl border border-[#DC2626]/35 nova-text-destructive hover:bg-[#DC2626]/10 text-xs font-medium cursor-pointer transition-colors"
              >
                Delete account
              </button>
            )}
          </div>
        </div>
      );
    }

    if (activeSection === 'preferences') {
      return (
        <div className={divideYClass}>
          {/* General */}
          <div className="py-4 space-y-4">
            <h2 className="font-display text-base font-semibold">General</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={`block text-xs mb-1.5 ${mutedText}`}>Greeting name</label>
                <input
                  type="text"
                  value={settings.userName}
                  onChange={(e) => onUpdateSettings({ userName: e.target.value })}
                  placeholder="Optional display greeting"
                  className="nova-input w-full px-3.5 py-2.5 text-sm"
                />
              </div>

              <div>
                <label className={`block text-xs mb-1.5 ${mutedText}`}>Response language</label>
                <select
                  value={settings.language}
                  onChange={(e) => onUpdateSettings({ language: e.target.value })}
                  className="nova-input w-full px-3.5 py-2.5 text-sm"
                >
                  <option value="en">English</option>
                  <option value="es">Español</option>
                  <option value="fr">Français</option>
                  <option value="de">Deutsch</option>
                  <option value="ar">العربية</option>
                  <option value="pt">Português</option>
                  <option value="ja">日本語</option>
                </select>
              </div>
            </div>

            {!isInstalled && (isInstallable || isIOS) && (
              <div className={`pt-3 border-t ${dividerClass} flex items-center justify-between gap-4`}>
                <div>
                  <p className="text-sm font-medium">Install Nova</p>
                  <p className={`text-xs mt-0.5 ${mutedText}`}>
                    {isIOS
                      ? 'In Safari, tap Share and choose Add to Home Screen.'
                      : 'Install for quick launch and full-screen use.'}
                  </p>
                </div>
                {isInstallable && (
                  <button
                    type="button"
                    onClick={() => install()}
                    className="min-h-[38px] px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Install</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Appearance */}
          <div className="py-5 space-y-3">
            <div>
              <h3 className="text-sm font-medium">Appearance</h3>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Choose the surface palette that suits your environment.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  { id: 'dark', label: 'Atmospheric Blue' },
                  { id: 'midnight', label: 'Obsidian' },
                  { id: 'light', label: 'Daylight' },
                ] as const
              ).map((t) => {
                const selected = settings.theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onUpdateSettings({ theme: t.id })}
                    className={`min-h-[42px] px-3.5 rounded-xl text-xs font-medium border text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : isLight
                          ? 'bg-white/75 border-slate-200 text-slate-700 hover:bg-slate-100'
                          : 'bg-white/[0.03] border-white/[0.09] text-slate-300 hover:bg-white/[0.07]'
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Voice */}
          <div className="py-5 space-y-4">
            <h3 className="text-sm font-medium">Voice</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={`block text-xs mb-1.5 ${mutedText}`}>Assistant voice</label>
                <select
                  value={settings.voiceName}
                  onChange={(e) => onUpdateSettings({ voiceName: e.target.value })}
                  className="nova-input w-full px-3.5 py-2.5 text-sm"
                >
                  {VOICES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={`block text-xs mb-1.5 ${mutedText}`}>Speaking speed</label>
                <select
                  value={String(settings.speechSpeed || 1.0)}
                  onChange={(e) => onUpdateSettings({ speechSpeed: Number(e.target.value) })}
                  className="nova-input w-full px-3.5 py-2.5 text-sm tabular-nums"
                >
                  <option value="0.85">0.85x (Slower)</option>
                  <option value="1">1.0x (Normal)</option>
                  <option value="1.15">1.15x (Brisk)</option>
                  <option value="1.25">1.25x (Fast)</option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 pt-1">
              <div>
                <p className="text-sm">Microphone access</p>
                <p className={`text-xs capitalize mt-0.5 ${mutedText}`}>Status: {micPermission}</p>
              </div>
              <button
                type="button"
                onClick={handleRequestMic}
                className={`min-h-[38px] px-4 rounded-xl text-xs font-medium cursor-pointer transition-colors ${secondaryBtn}`}
              >
                Test mic
              </button>
            </div>
          </div>

          {/* Notifications */}
          <div className="py-5 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Notifications</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Notify when long tasks finish while Nova is in the background
                {notifPermission === 'denied' ? ' (blocked by browser)' : ''}.
              </p>
            </div>
            {renderToggle(
              Boolean(settings.enableNotifications),
              handleToggleNotifications,
              'Enable notifications'
            )}
          </div>
        </div>
      );
    }

    if (activeSection === 'ai') {
      return (
        <div className={divideYClass}>
          {/* AI Preferences */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Web search grounding</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Include current online sources when answering timely questions.
              </p>
            </div>
            {renderToggle(
              settings.enableWebSearch,
              () => onUpdateSettings({ enableWebSearch: !settings.enableWebSearch }),
              'Web search grounding'
            )}
          </div>

          <div className="py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Automatic model continuity</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Automatically keep responses flowing during temporary upstream limits.
              </p>
            </div>
            {renderToggle(
              settings.autoFallback,
              () => onUpdateSettings({ autoFallback: !settings.autoFallback }),
              'Automatic model continuity'
            )}
          </div>

          {/* Memory & Personalization */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Memory and personalization</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Remember preferences and project decisions across sessions.
              </p>
            </div>
            {renderToggle(
              settings.enableMemoryExtraction,
              () => onUpdateSettings({ enableMemoryExtraction: !settings.enableMemoryExtraction }),
              'Automatic selective memory'
            )}
          </div>

          <div className="py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Saved memories</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Review, edit, or delete what Nova remembers about you.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenMemory}
              className={`min-h-[38px] px-4 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${secondaryBtn}`}
            >
              <span>Manage memory</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Conversation Preferences */}
          <div className="py-5 space-y-3">
            <div>
              <p className="text-sm font-medium">Conversation preferences</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Default depth and pacing for Nova’s responses.
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'concise', label: 'Concise' },
                  { id: 'balanced', label: 'Balanced' },
                  { id: 'detailed', label: 'Detailed' },
                ] as const
              ).map((style) => {
                const selected = (settings.responseStyle || 'balanced') === style.id;
                return (
                  <button
                    key={style.id}
                    type="button"
                    onClick={() => onUpdateSettings({ responseStyle: style.id })}
                    className={`min-h-[40px] px-3 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                      selected
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : isLight
                          ? 'bg-white/75 border-slate-200 text-slate-700 hover:bg-slate-100'
                          : 'bg-white/[0.03] border-white/[0.09] text-slate-300 hover:bg-white/[0.07]'
                    }`}
                  >
                    {style.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      );
    }

    if (activeSection === 'data') {
      return (
        <div className={divideYClass}>
          {/* Chat History */}
          <div className="py-4 flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Chat history</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Delete all saved conversations from your account.
              </p>
            </div>
            {confirmClearChats ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await onClearAllConversations();
                    setConfirmClearChats(false);
                  }}
                  className="min-h-[38px] px-4 rounded-xl nova-btn-destructive text-xs font-medium cursor-pointer"
                >
                  Confirm delete all
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearChats(false)}
                  className={`min-h-[38px] px-3.5 rounded-xl text-xs cursor-pointer ${secondaryBtn}`}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearChats(true)}
                className="min-h-[38px] px-4 rounded-xl border border-[#DC2626]/35 nova-text-destructive hover:bg-[#DC2626]/10 text-xs font-medium cursor-pointer transition-colors"
              >
                Clear chat history
              </button>
            )}
          </div>

          {/* Data Management */}
          <div className="py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Data management</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Export your conversations, memories, and preferences as JSON.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportData}
              disabled={exportingData}
              className={`min-h-[38px] px-4 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${secondaryBtn}`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingData ? 'Exporting…' : 'Export data'}</span>
            </button>
          </div>

          {/* Privacy & Uploaded Files */}
          <div className="py-5 space-y-3">
            <div>
              <p className="text-sm font-medium">Privacy & uploaded files</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Files you upload remain private to your authenticated account ({files.length} stored).
              </p>
            </div>

            {files.length > 0 ? (
              <div className={`max-h-60 overflow-y-auto nova-scroll ${divideYClass}`}>
                {files.map((f) => (
                  <div key={f.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{f.originalName}</p>
                      <p className={`${mutedText} tabular-nums mt-0.5`}>
                        {f.category} · {formatBytes(f.sizeBytes)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteFile(f.id)}
                      className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-[#EF4444] transition-colors cursor-pointer shrink-0"
                      aria-label={`Delete ${f.originalName}`}
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className={`text-xs ${mutedText}`}>No uploaded files stored.</p>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className={divideYClass}>
        <div className="py-4 space-y-2">
          <h2 className="font-display text-base font-semibold">Help center</h2>
          <p className={`text-sm leading-relaxed ${mutedText}`}>
            Press <span className="font-mono text-xs">Enter</span> on desktop to send a message, or{' '}
            <span className="font-mono text-xs">Shift + Enter</span> for a new line. Tap the voice
            button to start a natural two-way spoken conversation—you can speak at any time to
            interrupt Nova mid-sentence.
          </p>
        </div>

        <div className="py-4 space-y-1.5">
          <h3 className="text-sm font-medium">About Nova</h3>
          <p className={`text-sm leading-relaxed ${mutedText}`}>
            Nova — Your Personal AI Assistant. Built for natural conversations, creative exploration,
            document analysis, and persistent personal memory.
          </p>
        </div>

        <div className="py-4 flex items-center justify-between gap-4">
          <span className="text-sm">Application version</span>
          <span className={`text-sm tabular-nums ${mutedText}`}>1.0.0</span>
        </div>
      </div>
    );
  };

  const activeMeta = SECTIONS.find((s) => s.id === activeSection) ?? SECTIONS[1];

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-3 sm:pt-6 pb-[max(76px,calc(env(safe-area-inset-bottom)+56px))]">
      {/* Page Header */}
      <div className="flex items-center justify-between gap-4 pb-5 border-b border-transparent">
        <div className="flex items-center gap-3">
          {mobileSubpageOpen && (
            <button
              type="button"
              onClick={() => setMobileSubpageOpen(false)}
              className={`md:hidden min-h-[40px] min-w-[40px] -ml-2 flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                isLight ? 'hover:bg-slate-200/70 text-slate-700' : 'hover:bg-white/[0.08] text-slate-200'
              }`}
              aria-label="Back to settings"
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
            </button>
          )}
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight">
              {mobileSubpageOpen ? activeMeta.label : 'Settings'}
            </h1>
            {!mobileSubpageOpen && (
              <p className={`text-sm mt-0.5 ${mutedText}`}>
                Manage your account, preferences, AI personalization, and privacy.
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onBackToChat}
          className={`min-h-[38px] px-3.5 rounded-xl text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${secondaryBtn}`}
        >
          Done
        </button>
      </div>

      {/* Mobile List Navigation vs Subpage View */}
      <div className="md:hidden">
        {!mobileSubpageOpen ? (
          <div className="space-y-6">
            <div className={`${divideYClass} border-t border-b ${dividerClass}`}>
              {SECTIONS.map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => {
                    setActiveSection(sec.id);
                    setMobileSubpageOpen(true);
                  }}
                  className={`w-full min-h-[58px] py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                    isLight ? 'active:bg-slate-100' : 'active:bg-white/[0.05]'
                  }`}
                >
                  <span className="flex items-center gap-3.5 min-w-0">
                    <span className={mutedText}>{sec.icon}</span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{sec.label}</span>
                      <span className={`block text-xs truncate mt-0.5 ${mutedText}`}>
                        {sec.subtitle}
                      </span>
                    </span>
                  </span>
                  <ChevronRight className={`w-4 h-4 shrink-0 ${mutedText}`} />
                </button>
              ))}
            </div>

            {/* Logout ALWAYS separated at the very bottom */}
            <div className={`pt-4 border-t ${dividerClass}`}>
              <button
                type="button"
                onClick={onSignOut}
                className="w-full min-h-[46px] px-4 rounded-xl nova-btn-destructive text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" strokeWidth={1.75} />
                <span>Log out</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {renderSectionContent()}

            {/* Logout ALWAYS separated at the very bottom */}
            <div className={`pt-6 border-t ${dividerClass}`}>
              <button
                type="button"
                onClick={onSignOut}
                className="w-full min-h-[46px] px-4 rounded-xl nova-btn-destructive text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" strokeWidth={1.75} />
                <span>Log out</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Desktop Two-Column Settings Experience */}
      <div className={`hidden md:grid md:grid-cols-[220px_1fr] md:gap-8 pt-6 border-t ${dividerClass}`}>
        <nav className="space-y-1" aria-label="Settings categories">
          {SECTIONS.map((sec) => {
            const selected = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => setActiveSection(sec.id)}
                className={`w-full min-h-[42px] px-3 rounded-xl flex items-center gap-3 text-sm transition-colors text-left cursor-pointer nova-focus-ring ${
                  selected
                    ? isLight
                      ? 'bg-blue-600/10 text-blue-700 font-medium'
                      : 'bg-white/[0.08] text-white font-medium'
                    : isLight
                      ? 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
                      : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-100'
                }`}
              >
                {sec.icon}
                <span>{sec.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="min-w-0 space-y-8">
          <div className={`border-b ${dividerClass} pb-2`}>{renderSectionContent()}</div>

          {/* Logout ALWAYS separated at the very bottom */}
          <div className="pt-2 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Session</p>
              <p className={`text-xs mt-0.5 ${mutedText}`}>
                Sign out of Nova on this device.
              </p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="min-h-[42px] px-5 rounded-xl nova-btn-destructive text-sm font-medium inline-flex items-center gap-2 cursor-pointer shrink-0"
            >
              <LogOut className="w-4 h-4" strokeWidth={1.75} />
              <span>Log out</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
