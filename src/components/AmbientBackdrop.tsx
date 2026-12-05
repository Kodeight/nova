import React from 'react';

interface AmbientBackdropProps {
  variant?: 'dark' | 'midnight' | 'light' | 'voice';
}

export const AmbientBackdrop: React.FC<AmbientBackdropProps> = ({ variant = 'dark' }) => {
  const isLight = variant === 'light';
  const isMidnight = variant === 'midnight';
  const isVoice = variant === 'voice';

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden z-0 select-none"
    >
      {/* Multi-layered GPU-composited ambient light pools */}
      <div
        className={`absolute inset-0 transition-opacity duration-700 ${
          isMidnight ? 'opacity-65' : isVoice ? 'opacity-100' : 'opacity-95'
        }`}
      >
        {/* Primary Electric Cobalt Pool (upper left-to-center diffusion) */}
        <div
          className={`nova-glow-cobalt ${
            isLight
              ? 'nova-glow-cobalt-light'
              : isVoice
                ? 'nova-glow-cobalt-voice'
                : 'nova-glow-cobalt-dark'
          }`}
        />

        {/* Luminous Sky & Ice-Blue Highlight Pool (top center-right diffusion) */}
        <div
          className={`nova-glow-cyan ${
            isLight
              ? 'nova-glow-cyan-light'
              : isVoice
                ? 'nova-glow-cyan-voice'
                : 'nova-glow-cyan-dark'
          }`}
        />

        {/* Deep Indigo Atmospheric Undertone (upper edge depth) */}
        <div
          className={`nova-glow-indigo ${
            isLight ? 'nova-glow-indigo-light' : 'nova-glow-indigo-dark'
          }`}
        />
      </div>

      {/* Seamless feathering scrim into canvas base (zero banding or hard cutoffs) */}
      <div
        className={`absolute inset-0 ${
          isLight
            ? 'bg-[linear-gradient(180deg,transparent_0%,rgba(243,247,253,0.22)_46%,rgba(243,247,253,0.78)_78%,#f3f7fd_96%)]'
            : isMidnight
              ? 'bg-[linear-gradient(180deg,transparent_0%,rgba(3,4,8,0.28)_45%,rgba(3,4,8,0.76)_76%,#030408_96%)]'
              : 'bg-[linear-gradient(180deg,transparent_0%,rgba(6,8,14,0.18)_46%,rgba(6,8,14,0.70)_76%,#06080e_95%)]'
        }`}
      />

      {/* Micro-grain texture to eliminate 8-bit color banding */}
      {!isLight && <div className="nova-grain absolute inset-0" />}
    </div>
  );
};
