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
      ? 'absolute bottom-full left-2 w-[256px] mb-2 z-50 shadow-2xl'
      : 'fixed top-[max(60px,calc(env(safe-area-inset-top)+54px))] right-3 w-[min(280px,calc(100vw-24px))] z-50 shadow-2xl';

  const surfaceClass = isLight
    ? 'liquid-glass-subtle text-slate-950'
    : 'bg-white/[0.08] backdrop-blur-2xl border border-white/20 shadow-[0_20px_45px_-10px_rgba(0,0,0,0.65),inset_0_1px_1px_rgba(255,255,255,0.45)] text-white';
  const rowHover = isLight ? 'hover:bg-slate-200/60' : 'hover:bg-white/[0.10]';
  const dividerClass = isLight ? 'border-slate-300/60' : 'border-white/[0.12]';

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="My account"
      className={`${containerPosition} rounded-2xl overflow-hidden ${surfaceClass}`}
    >
      {/* Account Identity Header (Simple User icon, never a profile photo) */}
      <div className={`px-4 py-3.5 border-b ${dividerClass} flex items-center gap-3 text-left`}>
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
            isLight ? 'bg-slate-100 text-slate-700' : 'bg-white/[0.07] text-slate-200'
          }`}
        >
          <User className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </div>
        <div className="min-w-0 flex-1 text-left">
          <p className="text-sm font-medium truncate text-white text-left">{user.name}</p>
          <p className="text-xs text-white truncate text-left">{user.email}</p>
        </div>
      </div>

      {/* Navigation Items */}
      <div className="p-1.5 space-y-0.5 text-left">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenSettings('account');
          }}
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer text-left text-white ${rowHover}`}
        >
          <span className="flex items-center gap-3 text-left">
            <User className="w-4 h-4 text-white shrink-0" strokeWidth={1.75} />
            <span className="text-white text-left">Account information</span>
          </span>
          <ChevronRight className="w-4 h-4 text-white shrink-0" />
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenSettings('preferences');
          }}
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer text-left text-white ${rowHover}`}
        >
          <span className="flex items-center gap-3 text-left">
            <Settings className="w-4 h-4 text-white shrink-0" strokeWidth={1.75} />
            <span className="text-white text-left">Settings</span>
          </span>
          <ChevronRight className="w-4 h-4 text-white shrink-0" />
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenMemory();
          }}
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer text-left text-white ${rowHover}`}
        >
          <span className="flex items-center gap-3 text-left">
            <Brain className="w-4 h-4 text-white shrink-0" strokeWidth={1.75} />
            <span className="text-white text-left">Memory & personalization</span>
          </span>
          <ChevronRight className="w-4 h-4 text-white shrink-0" />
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
