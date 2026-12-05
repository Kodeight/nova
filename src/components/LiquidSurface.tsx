import React, { useEffect, useMemo, useState } from 'react';
import { LiquidGlass, LiquidGlassButton, useLiquidInteractive } from 'quick-liquid/react';
import { MATERIAL_PRESETS, type GlassQuality, type LiquidGlassConfig } from 'quick-liquid/core';

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

export function useIsCompactViewport(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setCompact(window.innerWidth < 768);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return compact;
}

export interface ElasticInteractiveOptions {
  enabled?: boolean;
  pressScale?: number;
  pressSquish?: number;
  hoverScale?: number;
  ripple?: boolean;
  sheen?: boolean;
}

/**
 * Anchored elastic press + spring return + subtle sheen.
 * Strictly disables dragging and pointer-pull magnetism (`magnetic: 0`, `hoverLift: 0`).
 */
export function useElasticInteractive<T extends HTMLElement = HTMLButtonElement>(
  options: ElasticInteractiveOptions = {}
) {
  const reducedMotion = usePrefersReducedMotion();
  const enabled = options.enabled !== false && !reducedMotion;

  const config = useMemo(
    () =>
      enabled
        ? {
            pressScale: options.pressScale ?? 0.92,
            pressSquish: options.pressSquish ?? 0.06,
            hoverLift: 0,
            hoverScale: options.hoverScale ?? 1.018,
            magnetic: 0,
            ripple: options.ripple ?? true,
            sheen: options.sheen ?? true,
            spring: 'bouncy' as const,
            hoverSpring: 'snappy' as const,
          }
        : false,
    [
      enabled,
      options.pressScale,
      options.pressSquish,
      options.hoverScale,
      options.ripple,
      options.sheen,
    ]
  );

  return useLiquidInteractive<T>(config);
}

export function getNovaGlassConfig({
  isLight = false,
  variant = 'chip',
  quality,
  borderRadius = 999,
}: {
  isLight?: boolean;
  variant?: 'composer' | 'chip' | 'control';
  quality?: GlassQuality;
  borderRadius?: number;
}): Partial<LiquidGlassConfig> {
  return {
    ...MATERIAL_PRESETS.clear,
    appearance: isLight ? 'light' : 'dark',
    borderRadius,
    refractionMode: 'auto',
    respectPreferences: true,
    cursorTracking: false,
    hoverLighting: false,
    parallax: false,
    // Non-255 neutral gray avoids quick-liquid's autoDark navy substitution ("20, 24, 34")
    tint: isLight ? '250, 250, 250' : '245, 245, 247',
    tintOpacity: isLight
      ? variant === 'composer'
        ? 0.14
        : 0.1
      : variant === 'composer'
        ? 0.038
        : 0.028,
    blur: variant === 'composer' ? 6 : 3,
    saturation: 1.25,
    refractionStrength: variant === 'composer' ? 20 : variant === 'chip' ? 16 : 12,
    bezelWidth: variant === 'composer' ? 22 : 16,
    thickness: variant === 'composer' ? 16 : 12,
    chromaticAberration: 0.14,
    edgeHighlight: isLight ? 0.72 : 0.48,
    specularStrength: isLight ? 0.22 : 0.18,
    elevation: 0,
    quality: quality ?? (variant === 'composer' ? 'high' : variant === 'chip' ? 'medium' : 'low'),
  };
}

interface NovaGlassBarProps {
  isLight?: boolean;
  borderRadius?: number;
  className?: string;
  children: React.ReactNode;
}

export const NovaGlassBar: React.FC<NovaGlassBarProps> = ({
  isLight = false,
  borderRadius = 50,
  className = '',
  children,
}) => {
  const reducedMotion = usePrefersReducedMotion();
  const compact = useIsCompactViewport();

  const config = useMemo(
    () =>
      getNovaGlassConfig({
        isLight,
        variant: 'composer',
        quality: compact ? 'medium' : 'high',
        borderRadius,
      }),
    [isLight, compact, borderRadius]
  );

  if (reducedMotion) {
    return (
      <div
        className={`rounded-[50px] ${
          isLight ? 'liquid-glass' : 'bg-[#1C202E]/92 border border-white/[0.12] backdrop-blur-xl'
        } ${className}`}
        style={{ touchAction: 'pan-y' }}
      >
        {children}
      </div>
    );
  }

  return (
    <LiquidGlass
      config={config}
      className={`nova-ql-surface ${isLight ? '' : 'bg-[#1C202E]/78'} ${className}`}
      style={{ borderRadius, touchAction: 'pan-y' }}
    >
      {children}
    </LiquidGlass>
  );
};

interface NovaElasticGlassButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  isLight?: boolean;
  variant?: 'chip' | 'control';
  borderRadius?: number;
  pressScale?: number;
  pressSquish?: number;
  glassEnabled?: boolean;
  children: React.ReactNode;
}

/**
 * Anchored elastic Liquid Glass pill/button.
 * Deforms organically on press with spring return and optical glass refraction;
 * never draggable and never cursor-magnetic.
 */
export const NovaElasticGlassButton: React.FC<NovaElasticGlassButtonProps> = ({
  isLight = false,
  variant = 'chip',
  borderRadius = 999,
  pressScale = 0.94,
  pressSquish = 0.055,
  glassEnabled = true,
  className = '',
  children,
  style,
  ...rest
}) => {
  const reducedMotion = usePrefersReducedMotion();
  const compact = useIsCompactViewport();

  const glassConfig = useMemo(() => {
    if (!glassEnabled || reducedMotion) return false as const;
    return getNovaGlassConfig({
      isLight,
      variant,
      quality: variant === 'control' || compact ? 'low' : 'medium',
      borderRadius,
    });
  }, [glassEnabled, reducedMotion, isLight, variant, compact, borderRadius]);

  const interactiveConfig = useMemo(() => {
    if (reducedMotion) return false as const;
    return {
      pressScale,
      pressSquish,
      hoverLift: 0,
      hoverScale: 1.018,
      magnetic: 0,
      ripple: true,
      sheen: true,
      spring: 'bouncy' as const,
      hoverSpring: 'snappy' as const,
    };
  }, [reducedMotion, pressScale, pressSquish]);

  return (
    <LiquidGlassButton
      glass={glassConfig}
      interactive={interactiveConfig}
      className={`relative bg-transparent border-0 select-none ${
        reducedMotion ? 'liquid-glass-subtle' : 'nova-ql-btn'
      } ${className}`}
      style={{
        borderRadius,
        touchAction: 'manipulation',
        ...style,
      }}
      {...rest}
    >
      {children}
    </LiquidGlassButton>
  );
};
