import React, { useEffect, useRef } from 'react';
import { Brain, ChevronRight, LogOut, Settings, User } from 'lucide-react';
import type { AuthUser, SettingsSection } from '../types';

interface AccountMenuProps {
  open: boolean;
  onClose: () => void;
  user: AuthUser;
  onOpenSettings: (section?: SettingsSection) => void;
  onOpenMemory: () => void;
  onSignOut: () => void;
  variant: 'sidebar-popover' | 'mobile-dropdown';
  isLight?: boolean;
}

export const AccountMenu: React.FC<AccountMenuProps> = ({
  open,
  onClose,
  user,
  onOpenSettings,
  onOpenMemory,
  onSignOut,
  variant,
  isLight = false,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    // Delay listener binding slightly so opening tap doesn't immediately close
    const timer = window.setTimeout(() => {
      window.addEventListener('pointerdown', handlePointerDown);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const containerPosition =
    variant === 'sidebar-popover'
      ? 'absolute bottom-full left-3 right-3 mb-2 z-50'
      : 'fixed top-[max(60px,calc(env(safe-area-inset-top)+54px))] right-3 w-[min(280px,calc(100vw-24px))] z-50';

  const surfaceClass = isLight
    ? 'bg-white/95 border border-slate-200 text-slate-900 shadow-xl shadow-slate-900/10'
    : 'bg-[#0E1320]/96 border border-white/12 text-slate-100 shadow-2xl shadow-black/60';

  const rowHover = isLight ? 'hover:bg-slate-100' : 'hover:bg-white/[0.06]';
  const dividerClass = isLight ? 'border-slate-200/80' : 'border-white/[0.08]';

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="My account"
      className={`${containerPosition} rounded-2xl backdrop-blur-2xl overflow-hidden ${surfaceClass}`}
    >
      {/* Account Identity Header (Simple User icon, never a profile photo) */}
      <div className={`px-4 py-3.5 border-b ${dividerClass} flex items-center gap-3`}>
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
            isLight ? 'bg-slate-100 text-slate-700' : 'bg-white/[0.07] text-slate-200'
          }`}
        >
          <User className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium truncate">{user.name}</p>
          <p className="text-xs text-slate-500 truncate">{user.email}</p>
        </div>
      </div>

      {/* Navigation Items */}
      <div className="p-1.5 space-y-0.5">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenSettings('account');
          }}
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer ${rowHover}`}
        >
          <span className="flex items-center gap-3">
            <User className="w-4 h-4 text-slate-400 shrink-0" strokeWidth={1.75} />
            <span>Account information</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenSettings('preferences');
          }}
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer ${rowHover}`}
        >
          <span className="flex items-center gap-3">
            <Settings className="w-4 h-4 text-slate-400 shrink-0" strokeWidth={1.75} />
            <span>Settings</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenMemory();
          }}
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer ${rowHover}`}
        >
          <span className="flex items-center gap-3">
            <Brain className="w-4 h-4 text-slate-400 shrink-0" strokeWidth={1.75} />
            <span>Memory & personalization</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
        </button>
      </div>

      {/* Separated Logout Action */}
      <div className={`p-1.5 border-t ${dividerClass}`}>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onSignOut();
          }}
          className="w-full min-h-[42px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-[#EF4444] hover:bg-[#DC2626]/10 hover:text-[#DC2626] transition-colors cursor-pointer"
        >
          <LogOut className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span>Log out</span>
        </button>
      </div>
    </div>
  );
};
