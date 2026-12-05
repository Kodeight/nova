import React from 'react';
import { AlertCircle, Loader2, WifiOff } from 'lucide-react';
import type { ConnectionSnapshot } from '../lib/connectionManager';
import { AmbientBackdrop } from './AmbientBackdrop';

interface ReconnectionScreenProps {
  connection: ConnectionSnapshot;
  isOnline: boolean;
  isLight?: boolean;
  onRetry: () => void;
}

export const ReconnectionScreen: React.FC<ReconnectionScreenProps> = ({
  connection,
  isOnline,
  isLight = false,
  onRetry,
}) => {
  const isOffline = !isOnline || connection.status === 'offline' || connection.reason === 'offline';
  const isBackendUnavailable = connection.reason === 'backend_unavailable';
  const isRetrying = connection.isRetrying;
  const isErrorState = !isOffline && connection.status === 'error';

  const title = isOffline
    ? 'You’re offline'
    : isErrorState
      ? isBackendUnavailable
        ? 'Service unavailable'
        : 'Connection delayed'
      : 'Reconnecting…';

  const message = isOffline
    ? 'Check your internet connection. Nova will restore your session automatically when you’re back online.'
    : isErrorState
      ? isBackendUnavailable
        ? 'Unable to reach Nova servers right now. Your session is preserved.'
        : 'Unable to reach Nova right now. Try reconnecting when your network stabilizes.'
      : 'Restoring your session while keeping everything ready.';

  const badgeToneClass = isOffline
    ? isLight
      ? 'bg-[#FF9500]/14 text-[#C97300]'
      : 'bg-[#FF9F0A]/16 text-[#FFB340]'
    : isErrorState
      ? isLight
        ? 'bg-[#FF3B30]/12 text-[#D70015]'
        : 'bg-[#FF453A]/16 text-[#FF6961]'
      : isLight
        ? 'bg-[#007AFF]/12 text-[#007AFF]'
        : 'bg-[#0A84FF]/16 text-[#60A5FA]';

  return (
    <div
      className={`fixed inset-0 w-full overflow-hidden flex flex-col items-center justify-center pt-[max(34px,calc(env(safe-area-inset-top)+24px))] pb-[max(28px,calc(env(safe-area-inset-bottom)+12px))] pl-[max(20px,env(safe-area-inset-left))] pr-[max(20px,env(safe-area-inset-right))] ${
        isLight ? 'nova-atmosphere-light text-slate-900' : 'nova-atmosphere-dark text-white'
      }`}
    >
      <AmbientBackdrop variant={isLight ? 'light' : 'dark'} />

      <div className="relative z-10 w-full max-w-sm text-center flex flex-col items-center nova-error-enter">
        <div
          className={`w-12 h-12 rounded-full flex items-center justify-center mb-4 ${badgeToneClass}`}
          aria-hidden="true"
        >
          {isOffline ? (
            <WifiOff className="w-5 h-5" strokeWidth={1.9} />
          ) : isErrorState ? (
            <AlertCircle className="w-5 h-5" strokeWidth={1.9} />
          ) : (
            <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} />
          )}
        </div>

        <h1 className="font-display text-2xl sm:text-[1.75rem] font-semibold tracking-tight text-balance">
          {title}
        </h1>
        <p
          className={`mt-2.5 text-sm leading-relaxed max-w-xs ${
            isLight ? 'text-slate-600' : 'text-slate-300/90'
          }`}
        >
          {message}
        </p>
        <button
          type="button"
          onClick={onRetry}
          disabled={isRetrying}
          className="mt-7 min-h-[44px] px-6 rounded-full text-sm font-medium transition-all cursor-pointer active:scale-[0.98] disabled:opacity-65 disabled:pointer-events-none nova-focus-ring bg-[#007AFF] hover:bg-[#0071E3] active:bg-[#0062CC] text-white shadow-[0_6px_20px_-4px_rgba(0,122,255,0.48),inset_0_1px_0_rgba(255,255,255,0.22)]"
        >
          {isRetrying ? 'Retrying…' : 'Try again'}
        </button>
      </div>
    </div>
  );
};
