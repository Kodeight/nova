import React from 'react';

interface AmbientBackdropProps {
  variant?: 'dark' | 'midnight' | 'light' | 'voice' | 'temporary' | 'temporary-light';
}

export const AmbientBackdrop: React.FC<AmbientBackdropProps> = ({ variant = 'dark' }) => {
  const isLight = variant === 'light' || variant === 'temporary-light';
  const isMidnight = variant === 'midnight';
  const isVoice = variant === 'voice';
  const isTempDark = variant === 'temporary';
  const isTempLight = variant === 'temporary-light';

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden z-0 select-none"
    >
      {/* Top-Anchored Gemini-Inspired Multi-Layered Atmospheric Glow */}
      <div
        className={`absolute inset-0 transition-opacity duration-700 ${
          isMidnight ? 'opacity-65' : isVoice ? 'opacity-100' : 'opacity-95'
        }`}
      >
        {/* Wide top diffusion dome */}
        <div
          className={`nova-glow-primary ${
            isTempLight
              ? 'nova-glow-primary-temporary-light'
              : isTempDark
                ? 'nova-glow-primary-temporary'
                : isLight
                  ? 'nova-glow-primary-light'
                  : isVoice
                    ? 'nova-glow-primary-voice'
                    : 'nova-glow-primary-dark'
          }`}
        />

        {/* Secondary highlight pool drifting slowly */}
        <div
          className={`nova-glow-ice ${
            isTempLight
              ? 'nova-glow-ice-temporary-light'
              : isTempDark
                ? 'nova-glow-ice-temporary'
                : isLight
                  ? 'nova-glow-ice-light'
                  : isVoice
                    ? 'nova-glow-ice-voice'
                    : 'nova-glow-ice-dark'
          }`}
        />

        {/* Subtle depth halo */}
        <div
          className={`nova-glow-indigo ${
            isTempLight
              ? 'nova-glow-indigo-temporary-light'
              : isTempDark
                ? 'nova-glow-indigo-temporary'
                : isLight
                  ? 'nova-glow-indigo-light'
                  : isVoice
                    ? 'nova-glow-indigo-voice'
                    : 'nova-glow-indigo-dark'
          }`}
        />
      </div>

      {/* Smooth vertical feathering into base canvas (zero hard edges or banding) */}
      <div
        className="absolute inset-0"
        style={{
          background: isLight
            ? 'linear-gradient(180deg, rgba(243,247,253,0.06) 0%, rgba(243,247,253,0.45) 48%, #f3f7fd 84%)'
            : isMidnight
              ? 'linear-gradient(180deg, rgba(6,7,11,0.12) 0%, rgba(6,7,11,0.62) 48%, #06070b 84%)'
              : 'linear-gradient(180deg, rgba(11,13,18,0.08) 0%, rgba(11,13,18,0.58) 50%, #0b0d12 84%)',
        }}
      />

      {/* Persistent bottom fade into active theme background color */}
      <div className="nova-bottom-fade absolute inset-x-0 bottom-0 h-[max(120px,calc(18vh+env(safe-area-inset-bottom)))]" />

      {/* Micro-grain texture to eliminate 8-bit color banding */}
      {!isLight && <div className="nova-grain absolute inset-0" />}
    </div>
  );
};
