import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ImageOff,
  MicOff,
  RotateCw,
  WifiOff,
  X,
} from 'lucide-react';

export type ErrorNoticeVariant = 'compact' | 'banner' | 'centered';
export type ErrorNoticeTone = 'error' | 'warning';
export type ErrorNoticeIcon = 'alert' | 'mic' | 'wifi' | 'image';

interface ErrorNoticeProps {
  title?: string;
  message: string;
  variant?: ErrorNoticeVariant;
  tone?: ErrorNoticeTone;
  icon?: ErrorNoticeIcon;
  isLight?: boolean;
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
  className?: string;
}

export const ErrorNotice: React.FC<ErrorNoticeProps> = ({
  title,
  message,
  variant = 'compact',
  tone = 'error',
  icon = 'alert',
  isLight = false,
  actionLabel,
  onAction,
  actionDisabled = false,
  onDismiss,
  dismissLabel = 'Dismiss error',
  className = '',
}) => {
  const IconComponent =
    icon === 'mic'
      ? MicOff
      : icon === 'wifi'
        ? WifiOff
        : icon === 'image'
          ? ImageOff
          : tone === 'warning'
            ? AlertTriangle
            : AlertCircle;

  const surfaceClass = isLight
    ? 'bg-white/88 border border-slate-900/[0.08] text-slate-900 shadow-[0_8px_24px_-6px_rgba(15,23,42,0.10),0_1px_2px_rgba(15,23,42,0.04),inset_0_1px_0_rgba(255,255,255,0.92)]'
    : 'bg-[#1B1D26]/84 border border-white/[0.11] text-white shadow-[0_14px_34px_-10px_rgba(0,0,0,0.58),inset_0_1px_0_rgba(255,255,255,0.08)]';

  const badgeClass =
    tone === 'warning'
      ? isLight
        ? 'bg-[#FF9500]/14 text-[#C97300]'
        : 'bg-[#FF9F0A]/16 text-[#FFB340]'
      : isLight
        ? 'bg-[#FF3B30]/12 text-[#D70015]'
        : 'bg-[#FF453A]/16 text-[#FF6961]';

  const titleClass = isLight ? 'text-slate-900' : 'text-white';
  const bodyClass = isLight ? 'text-slate-600' : 'text-slate-300';
  const dismissClass = isLight
    ? 'text-slate-400 hover:text-slate-700 hover:bg-slate-900/[0.06]'
    : 'text-slate-400 hover:text-white hover:bg-white/[0.09]';

  const actionBtnClass =
    'bg-[#007AFF] hover:bg-[#0071E3] active:bg-[#0062CC] text-white shadow-[0_4px_14px_-2px_rgba(0,122,255,0.42),inset_0_1px_0_rgba(255,255,255,0.22)]';

  if (variant === 'centered') {
    return (
      <div
        role="alert"
        className={`nova-error-enter rounded-[22px] backdrop-blur-2xl px-6 py-5 flex flex-col items-center text-center max-w-sm w-full mx-auto ${surfaceClass} ${className}`}
      >
        <div
          className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${badgeClass}`}
          aria-hidden="true"
        >
          <IconComponent className="w-5 h-5" strokeWidth={1.9} />
        </div>

        {title && (
          <h3
            className={`mt-3 font-display text-[15px] font-semibold tracking-[-0.01em] leading-snug ${titleClass}`}
          >
            {title}
          </h3>
        )}

        <p
          className={`${title ? 'mt-1' : 'mt-2.5'} text-[13px] leading-[1.48] max-w-[28ch] ${bodyClass}`}
        >
          {message}
        </p>

        {(actionLabel || onDismiss) && (
          <div className="mt-4 flex items-center justify-center gap-2.5 flex-wrap">
            {actionLabel && onAction && (
              <button
                type="button"
                onClick={onAction}
                disabled={actionDisabled}
                className={`min-h-[40px] px-5 rounded-full text-[13px] font-medium inline-flex items-center justify-center gap-1.5 transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 nova-focus-ring ${actionBtnClass}`}
              >
                <RotateCw className="w-3.5 h-3.5" strokeWidth={2} />
                <span>{actionLabel}</span>
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                className={`min-h-[40px] px-4 rounded-full text-[13px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isLight
                    ? 'bg-slate-900/[0.06] hover:bg-slate-900/[0.1] text-slate-700'
                    : 'bg-white/[0.08] hover:bg-white/[0.14] text-slate-200'
                }`}
              >
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  if (variant === 'banner') {
    return (
      <div
        role="alert"
        className={`nova-error-enter rounded-[20px] backdrop-blur-2xl px-4 py-3.5 flex items-center justify-between gap-3.5 ${surfaceClass} ${className}`}
      >
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${badgeClass}`}
            aria-hidden="true"
          >
            <IconComponent className="w-4 h-4" strokeWidth={2} />
          </div>
          <div className="min-w-0">
            {title && (
              <p className={`font-display text-[13px] font-semibold tracking-[-0.01em] leading-snug ${titleClass}`}>
                {title}
              </p>
            )}
            <p className={`text-[13px] leading-[1.45] ${title ? 'mt-0.5' : ''} ${bodyClass}`}>
              {message}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {actionLabel && onAction && (
            <button
              type="button"
              onClick={onAction}
              disabled={actionDisabled}
              className={`min-h-[38px] px-4 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 nova-focus-ring ${actionBtnClass}`}
            >
              <RotateCw className="w-3.5 h-3.5" strokeWidth={2} />
              <span>{actionLabel}</span>
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className={`min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full transition-colors cursor-pointer shrink-0 ${dismissClass}`}
              aria-label={dismissLabel}
            >
              <X className="w-4 h-4" strokeWidth={2} />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className={`nova-error-enter rounded-[16px] backdrop-blur-2xl px-3.5 py-2.5 flex items-center justify-between gap-3 ${surfaceClass} ${className}`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <div
          className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${badgeClass}`}
          aria-hidden="true"
        >
          <IconComponent className="w-3.5 h-3.5" strokeWidth={2.1} />
        </div>
        <div className="min-w-0 text-left">
          {title && (
            <p className={`font-display text-xs font-semibold tracking-[-0.01em] leading-snug ${titleClass}`}>
              {title}
            </p>
          )}
          <p className={`text-xs leading-[1.4] ${bodyClass}`}>{message}</p>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            disabled={actionDisabled}
            className={`min-h-[36px] px-3.5 rounded-full text-xs font-medium inline-flex items-center gap-1 transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 nova-focus-ring ${actionBtnClass}`}
          >
            <span>{actionLabel}</span>
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className={`min-h-[40px] min-w-[40px] -my-1.5 -mr-1.5 flex items-center justify-center rounded-full transition-colors cursor-pointer shrink-0 ${dismissClass}`}
            aria-label={dismissLabel}
          >
            <X className="w-3.5 h-3.5" strokeWidth={2.1} />
          </button>
        )}
      </div>
    </div>
  );
};
