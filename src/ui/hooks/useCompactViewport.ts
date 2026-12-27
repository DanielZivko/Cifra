import { useEffect, useState } from 'react';

export interface CompactViewportState {
  /** True on portrait phones (< 768px wide) AND short landscape phones (<= 520px tall) */
  isCompact: boolean;
  /** True specifically on landscape smartphones (wide >= 540px, short <= 520px tall) */
  isLandscapePhone: boolean;
}

export function isCompactViewportSize(width: number, height: number): boolean {
  if (width > 0 && width < 768) return true;
  if (height > 0 && height <= 520) return true;
  return false;
}

export function isLandscapePhoneSize(width: number, height: number): boolean {
  return width >= 540 && height > 0 && height <= 520;
}

function readViewportState(): CompactViewportState {
  if (typeof window === 'undefined') {
    return { isCompact: false, isLandscapePhone: false };
  }
  const w = window.innerWidth || 0;
  const h = window.innerHeight || 0;
  return {
    isCompact: isCompactViewportSize(w, h),
    isLandscapePhone: isLandscapePhoneSize(w, h),
  };
}

/**
 * Tracks whether the viewport should use the compact mobile drawer/collapsible-bar layout.
 * Covers BOTH portrait smartphones (< 768px wide) and landscape smartphones (<= 520px tall),
 * while preserving full tablet (>= 768x768) and desktop layouts untouched.
 */
export function useCompactViewport(): CompactViewportState {
  const [state, setState] = useState<CompactViewportState>(readViewportState);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => {
      const next = readViewportState();
      setState((prev) =>
        prev.isCompact === next.isCompact && prev.isLandscapePhone === next.isLandscapePhone
          ? prev
          : next,
      );
    };
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return state;
}
