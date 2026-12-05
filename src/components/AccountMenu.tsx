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
      ? 'absolute bottom-full left-3 right-3 lg:right-auto lg:left-2 lg:w-[256px] max-w-[calc(100vw-24px)] mb-2 z-[60]'
      : 'fixed top-[max(86px,calc(env(safe-area-inset-top)+74px))] right-[max(12px,env(safe-area-inset-right))] w-[min(280px,calc(100vw-24px-env(safe-area-inset-left)-env(safe-area-inset-right)))] max-h-[calc(100dvh-116px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] overflow-y-auto z-[60]';

  const surfaceClass = isLight
    ? 'bg-[rgba(255,255,255,0.62)] backdrop-blur-[28px] backdrop-saturate-150 [-webkit-backdrop-filter:blur(28px)_saturate(1.5)] border border-white/80 shadow-[0_22px_48px_-12px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.92),inset_0_-1px_0_rgba(15,23,42,0.05)] text-slate-900'
    : 'bg-[rgba(24,26,32,0.52)] backdrop-blur-[28px] backdrop-saturate-150 [-webkit-backdrop-filter:blur(28px)_saturate(1.5)] border border-white/[0.18] shadow-[0_24px_56px_-12px_rgba(0,0,0,0.68),inset_0_1px_0_rgba(255,255,255,0.32),inset_0_-1px_0_rgba(255,255,255,0.06)] text-white';
  const rowHover = isLight ? 'hover:bg-slate-900/[0.06]' : 'hover:bg-white/[0.10]';
  const dividerClass = isLight ? 'border-slate-900/10' : 'border-white/[0.12]';
  const primaryText = isLight ? 'text-slate-900' : 'text-white';
  const secondaryText = isLight ? 'text-slate-600' : 'text-white/70';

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
            isLight ? 'bg-slate-900/[0.06] text-slate-800' : 'bg-white/[0.11] text-white'
          }`}
        >
          <User className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </div>
        <div className="min-w-0 flex-1 text-left">
          <p className={`text-sm font-medium truncate text-left ${primaryText}`}>{user.name}</p>
          <p className={`text-xs truncate text-left ${secondaryText}`}>{user.email}</p>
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
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer text-left ${primaryText} ${rowHover}`}
        >
          <span className="flex items-center gap-3 text-left">
            <User className={`w-4 h-4 shrink-0 ${primaryText}`} strokeWidth={1.75} />
            <span className={`text-left ${primaryText}`}>Account information</span>
          </span>
          <ChevronRight className={`w-4 h-4 shrink-0 ${secondaryText}`} />
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenSettings('preferences');
          }}
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer text-left ${primaryText} ${rowHover}`}
        >
          <span className="flex items-center gap-3 text-left">
            <Settings className={`w-4 h-4 shrink-0 ${primaryText}`} strokeWidth={1.75} />
            <span className={`text-left ${primaryText}`}>Settings</span>
          </span>
          <ChevronRight className={`w-4 h-4 shrink-0 ${secondaryText}`} />
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenMemory();
          }}
          className={`w-full min-h-[42px] px-3 rounded-xl flex items-center justify-between gap-2.5 text-sm transition-colors cursor-pointer text-left ${primaryText} ${rowHover}`}
        >
          <span className="flex items-center gap-3 text-left">
            <Brain className={`w-4 h-4 shrink-0 ${primaryText}`} strokeWidth={1.75} />
            <span className={`text-left ${primaryText}`}>Memory & personalization</span>
          </span>
          <ChevronRight className={`w-4 h-4 shrink-0 ${secondaryText}`} />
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
