import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';

/**
 * Keeps a positioned popover strictly within the visible viewport
 * (horizontal margin + clamped max-height when near bottom), regardless of
 * viewport width, flex wrapping, or user-resized sidebars.
 */
export function useViewportClamp(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  margin = 8,
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el || typeof window === 'undefined') return;

    const clamp = () => {
      el.style.transform = '';
      el.style.maxHeight = '';
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const vw = window.innerWidth;
      const vh = window.innerHeight;

      let dx = 0;
      if (rect.right > vw - margin) {
        dx = vw - margin - rect.right;
      }
      if (rect.left + dx < margin) {
        dx = margin - rect.left;
      }
      if (Math.abs(dx) > 0.5) {
        el.style.transform = `translateX(${Math.round(dx)}px)`;
      }

      // If a downward-opening popover overflows the bottom edge, clamp maxHeight safely
      if (rect.bottom > vh - margin && rect.top >= margin) {
        const avail = Math.max(120, Math.floor(vh - rect.top - margin));
        el.style.maxHeight = `${avail}px`;
      } else if (rect.top < margin && rect.bottom <= vh - margin) {
        // Upward-opening popover overflowing top edge
        const avail = Math.max(120, Math.floor(rect.bottom - margin));
        el.style.maxHeight = `${avail}px`;
      }
    };

    clamp();
    window.addEventListener('resize', clamp);
    return () => {
      window.removeEventListener('resize', clamp);
      el.style.transform = '';
      el.style.maxHeight = '';
    };
  }, [ref, open, margin]);
}
