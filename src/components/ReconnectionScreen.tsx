import React from 'react';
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

  const title = isOffline
    ? 'You’re offline'
    : connection.status === 'error'
      ? isBackendUnavailable
        ? 'Service unavailable'
        : 'Connection delayed'
      : 'Reconnecting…';

  const message = isOffline
    ? 'Check your internet connection. Nova will restore your session automatically when you’re back online.'
    : connection.status === 'error'
      ? isBackendUnavailable
        ? 'Unable to reach Nova servers right now. Your session is preserved.'
        : 'Unable to reach Nova right now. Try reconnecting when your network stabilizes.'
      : 'Restoring your session while keeping everything ready.';

  return (
    <div
      className={`fixed inset-0 h-dvh min-h-[-webkit-fill-available] w-full overflow-hidden flex flex-col items-center justify-center pt-[max(24px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))] pl-[max(24px,env(safe-area-inset-left))] pr-[max(24px,env(safe-area-inset-right))] ${
        isLight ? 'nova-atmosphere-light text-slate-900' : 'nova-atmosphere-dark text-white'
      }`}
    >
      <AmbientBackdrop variant={isLight ? 'light' : 'dark'} />

      <div className="relative z-10 w-full max-w-sm text-center flex flex-col items-center">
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
          className="mt-7 min-h-[44px] px-6 rounded-xl text-sm font-medium transition-all cursor-pointer active:scale-[0.98] disabled:opacity-65 disabled:pointer-events-none nova-focus-ring bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white shadow-lg shadow-blue-600/30"
        >
          {isRetrying ? 'Retrying…' : 'Retry connection'}
        </button>
      </div>
    </div>
  );
};
