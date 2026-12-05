import React from 'react';
import type { ConnectionSnapshot } from '../lib/connectionManager';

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
      {!isLight && (
        <>
          <div
            aria-hidden="true"
            className="nova-diagonal-sheen pointer-events-none fixed -top-1/4 -left-1/4 w-[140vw] h-[75vh] bg-[linear-gradient(135deg,rgba(147,197,253,0.32)_0%,rgba(96,165,250,0.28)_28%,rgba(59,130,246,0.18)_54%,transparent_80%)] blur-3xl"
          />
          <div
            aria-hidden="true"
            className="nova-ambient-glow pointer-events-none fixed inset-x-0 -top-24 h-[60vh] bg-[radial-gradient(65%_72%_at_28%_18%,rgba(125,211,252,0.28),rgba(59,130,246,0.18)_45%,transparent_75%)] blur-2xl"
          />
          <div aria-hidden="true" className="nova-grain fixed inset-0" />
        </>
      )}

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
          className={`mt-7 min-h-[44px] px-6 rounded-xl text-sm font-medium transition-all cursor-pointer active:scale-[0.98] disabled:opacity-65 disabled:pointer-events-none nova-focus-ring ${
            isLight
              ? 'bg-slate-950 text-white hover:bg-slate-800'
              : 'bg-white text-slate-950 hover:bg-slate-100'
          }`}
        >
          {isRetrying ? 'Retrying…' : 'Retry connection'}
        </button>
      </div>
    </div>
  );
};
