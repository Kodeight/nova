import React, { useCallback, useEffect, useState } from 'react';
import { Download, LogOut, Trash2 } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { apiFetch } from '../lib/authClient';
import type { AuthUser, NovaSettings } from '../types';

interface StoredFileSummary {
  id: string;
  originalName: string;
  sizeBytes: number;
  category: string;
  createdAt: number;
}

interface SettingsViewProps {
  user: AuthUser;
  onSignOut: () => void;
  settings: NovaSettings;
  onUpdateSettings: (patch: Partial<NovaSettings>) => Promise<void>;
  onClearAllConversations: () => Promise<void>;
  onOpenMemory: () => void;
  isLight?: boolean;
}

const VOICES = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede', 'Leda', 'Orus'];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  onSignOut,
  settings,
  onUpdateSettings,
  onClearAllConversations,
  onOpenMemory,
  isLight = false,
}) => {
  const [files, setFiles] = useState<StoredFileSummary[]>([]);
  const [micPermission, setMicPermission] = useState<string>('unknown');
  const [confirmClearChats, setConfirmClearChats] = useState(false);
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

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

  const handleDeleteFile = async (id: string) => {
    await apiFetch(`/api/files/${id}`, {
      method: 'DELETE',
    });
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

  const cardClass = isLight
    ? 'liquid-glass text-slate-900'
    : 'liquid-glass text-slate-100';

  const inputClass = isLight
    ? 'rounded-[50px] liquid-glass-subtle px-5 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-500'
    : 'rounded-[50px] liquid-glass-subtle px-5 py-2.5 text-sm text-white outline-none focus:border-blue-500';

  return (
    <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-6 space-y-6 pb-[max(40px,calc(env(safe-area-inset-bottom)+24px))]">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-slate-400 mt-1">
          Configure appearance, web search, voice, memory, and storage.
        </p>
      </div>

      {/* Account */}
      <section className={`rounded-[50px] border p-6 sm:p-7 flex flex-wrap items-center justify-between gap-4 ${cardClass}`}>
        <div className="min-w-0">
          <p className="text-base font-display font-semibold truncate">{user.name}</p>
          <p className="text-xs text-slate-400 truncate">{user.email}</p>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="min-h-[42px] px-5 rounded-[50px] border border-rose-500/30 text-rose-300 hover:bg-rose-500/15 text-xs font-medium inline-flex items-center gap-2 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>Sign out</span>
        </button>
      </section>

      {/* General */}
      <section className={`rounded-[50px] border p-6 sm:p-7 space-y-4 ${cardClass}`}>
        <h2 className="font-display text-base font-semibold">General</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1.5 px-2">Your name (optional greeting)</label>
            <input
              type="text"
              value={settings.userName}
              onChange={(e) => onUpdateSettings({ userName: e.target.value })}
              placeholder="e.g., Alex"
              className={`w-full ${inputClass}`}
            />
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1.5 px-2">Response language</label>
            <select
              value={settings.language}
              onChange={(e) => onUpdateSettings({ language: e.target.value })}
              className={`w-full ${inputClass}`}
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

        <div>
          <label className="block text-xs text-slate-400 mb-2 px-2">Theme</label>
          <div className="flex flex-wrap gap-2">
            {(
              [
                { id: 'dark', label: 'Atmospheric Blue' },
                { id: 'midnight', label: 'Obsidian' },
                { id: 'light', label: 'Daylight' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onUpdateSettings({ theme: t.id })}
                className={`px-4 py-2 rounded-[50px] text-xs font-medium transition-colors cursor-pointer ${
                  settings.theme === t.id
                    ? 'bg-blue-600 text-white'
                    : isLight
                      ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      : 'bg-white/6 text-slate-300 hover:bg-white/10'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/8">
          <div>
            <p className="text-sm font-medium">Web search grounding</p>
            <p className="text-xs text-slate-400">Retrieve current online sources when supported</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enableWebSearch}
            onClick={() => onUpdateSettings({ enableWebSearch: !settings.enableWebSearch })}
            className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
              settings.enableWebSearch ? 'bg-blue-600' : 'bg-slate-600'
            }`}
          >
            <span
              className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                settings.enableWebSearch ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {!isInstalled && (isInstallable || isIOS) && (
          <div className="pt-2 border-t border-white/8 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Install as an app</p>
              <p className="text-xs text-slate-400">
                {isIOS
                  ? 'Use Safari Share → Add to Home Screen for full-screen mobile use.'
                  : 'Install for instant launch and offline shell access.'}
              </p>
            </div>
            {isInstallable && (
              <button
                type="button"
                onClick={() => install()}
                className="min-h-[40px] px-5 rounded-[50px] bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Install</span>
              </button>
            )}
          </div>
        )}
      </section>

      {/* Voice */}
      <section className={`rounded-[50px] border p-6 sm:p-7 space-y-4 ${cardClass}`}>
        <h2 className="font-display text-base font-semibold">Voice</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
          <div>
            <label className="block text-xs text-slate-400 mb-1.5 px-2">Assistant Voice</label>
            <select
              value={settings.voiceName}
              onChange={(e) => onUpdateSettings({ voiceName: e.target.value })}
              className={`w-full ${inputClass}`}
            >
              {VOICES.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between gap-3 pt-2 sm:pt-5">
            <div>
              <p className="text-sm font-medium">Microphone access</p>
              <p className="text-xs text-slate-400 capitalize">Status: {micPermission}</p>
            </div>
            <button
              type="button"
              onClick={handleRequestMic}
              className="min-h-[38px] px-4 rounded-[50px] border border-white/10 text-xs hover:bg-white/8 cursor-pointer"
            >
              Test mic
            </button>
          </div>
        </div>
      </section>

      {/* Memory & Storage */}
      <section className={`rounded-[50px] border p-6 sm:p-7 space-y-4 ${cardClass}`}>
        <h2 className="font-display text-base font-semibold">Memory & Storage</h2>

        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium">Automatic selective memory</p>
            <p className="text-xs text-slate-400">
              Remember useful preferences and project decisions across sessions
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enableMemoryExtraction}
            onClick={() =>
              onUpdateSettings({ enableMemoryExtraction: !settings.enableMemoryExtraction })
            }
            className={`w-11 h-6 rounded-full transition-colors p-0.5 cursor-pointer shrink-0 ${
              settings.enableMemoryExtraction ? 'bg-blue-600' : 'bg-slate-600'
            }`}
          >
            <span
              className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                settings.enableMemoryExtraction ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/8">
          <span className="text-sm">Inspect or edit stored memories</span>
          <button
            type="button"
            onClick={onOpenMemory}
            className="min-h-[38px] px-4 rounded-[50px] bg-white/8 hover:bg-white/14 text-xs font-medium cursor-pointer"
          >
            Manage memory
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/8">
          <span className="text-sm">Conversation history</span>
          {confirmClearChats ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  await onClearAllConversations();
                  setConfirmClearChats(false);
                }}
                className="min-h-[38px] px-4 rounded-[50px] bg-rose-600 text-white text-xs font-medium cursor-pointer"
              >
                Confirm delete all
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearChats(false)}
                className="text-xs text-slate-400 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClearChats(true)}
              className="min-h-[38px] px-4 rounded-[50px] border border-rose-500/30 text-rose-300 hover:bg-rose-500/15 text-xs font-medium cursor-pointer"
            >
              Clear conversations
            </button>
          )}
        </div>

        {files.length > 0 && (
          <div className="pt-2 border-t border-white/8 space-y-2">
            <p className="text-xs font-medium text-slate-400">
              Uploaded files ({files.length})
            </p>
            <div className="max-h-52 overflow-y-auto nova-scroll divide-y divide-white/6">
              {files.map((f) => (
                <div key={f.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="truncate">{f.originalName}</p>
                    <p className="text-slate-500 tabular-nums">
                      {f.category} · {formatBytes(f.sizeBytes)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteFile(f.id)}
                    className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer shrink-0"
                    aria-label={`Delete ${f.originalName}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
