import React from 'react';
import { ArrowLeft } from 'lucide-react';

interface TemporaryChatViewProps {
  isLight?: boolean;
  onExitTemporaryChat: () => void;
}

export const TemporaryChatView: React.FC<TemporaryChatViewProps> = ({
  isLight = false,
  onExitTemporaryChat,
}) => {
  const mutedText = isLight ? 'text-slate-600' : 'text-slate-400';

  return (
    <div className="flex-1 flex flex-col justify-start max-w-3xl w-full mx-auto px-5 sm:px-6 pt-[clamp(1rem,4.5dvh,3.75rem)] nova-home-empty-shell">
      <div className="space-y-4 text-left max-w-xl">
        <div className="flex items-center justify-start">
          <button
            type="button"
            onClick={onExitTemporaryChat}
            className={`min-h-[40px] -ml-2 px-2.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer nova-focus-ring ${
              isLight
                ? 'text-slate-600 hover:text-slate-950 [@media(hover:hover)]:hover:bg-slate-900/5'
                : 'text-slate-300 hover:text-white [@media(hover:hover)]:hover:bg-white/[0.06]'
            }`}
          >
            <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.8} />
            <span className="whitespace-nowrap">Back to regular chat</span>
          </button>
        </div>

        <div className="space-y-2">
          <h1
            className={`font-display text-[clamp(1.75rem,4.5vw,2.35rem)] font-semibold tracking-tight text-balance leading-[1.15] ${
              isLight ? 'text-slate-950' : 'text-white'
            }`}
          >
            Temporary Chat
          </h1>
          <p className={`text-[15px] leading-relaxed ${mutedText}`}>
            A clean, ephemeral space for quick or private conversations that leave no trace in your
            saved history.
          </p>
        </div>
      </div>
    </div>
  );
};
