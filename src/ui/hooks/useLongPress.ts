import { useCallback, useEffect, useRef } from 'react';

export interface LongPressOptions {
  /** Hold duration in ms before triggering. Default: 450ms */
  delayMs?: number;
  /** Cancel long-press if pointer drifts beyond this distance (px). Default: 8px */
  moveTolerancePx?: number;
  /** Haptic vibration duration in ms (0 to disable). Default: 15ms */
  vibrateMs?: number;
  /** Restrict long press to touch/pen pointers only. Default: false (works for touch/pen/mouse) */
  touchOnly?: boolean;
}

export interface LongPressCoords {
  clientX: number;
  clientY: number;
}

/**
 * Reusable long-press controller for a list of items (or single element).
 * Cancels automatically when the user scrolls/drags past `moveTolerancePx`,
 * triggers optional haptic feedback, and exposes `shouldSuppressClick()` so the
 * trailing synthetic click after a long press is ignored.
 */
export function useLongPressController(options: LongPressOptions = {}) {
  const {
    delayMs = 450,
    moveTolerancePx = 8,
    vibrateMs = 15,
    touchOnly = false,
  } = options;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickUntilRef = useRef<number>(0);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startPosRef.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const shouldSuppressClick = useCallback(() => {
    return performance.now() < suppressClickUntilRef.current;
  }, []);

  const bind = useCallback(
    (onLongPress: (coords: LongPressCoords) => void, enabled = true) => ({
      onPointerDown: (e: React.PointerEvent) => {
        if (!enabled) return;
        if (touchOnly && e.pointerType === 'mouse') return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;

        // Ignore presses starting on interactive child buttons/inputs
        const target = e.target as HTMLElement | null;
        if (target?.closest('button[data-no-longpress="true"], input, select, textarea')) {
          return;
        }

        cancel();
        const clientX = e.clientX;
        const clientY = e.clientY;
        startPosRef.current = { x: clientX, y: clientY };

        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          startPosRef.current = null;
          suppressClickUntilRef.current = performance.now() + 600;
          if (vibrateMs > 0) {
            try {
              if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                navigator.vibrate(vibrateMs);
              }
            } catch {
              // Ignore vibration permission errors
            }
          }
          onLongPress({ clientX, clientY });
        }, delayMs);
      },
      onPointerMove: (e: React.PointerEvent) => {
        if (!startPosRef.current || timerRef.current === null) return;
        const dx = e.clientX - startPosRef.current.x;
        const dy = e.clientY - startPosRef.current.y;
        if (Math.hypot(dx, dy) > moveTolerancePx) {
          cancel();
        }
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
    }),
    [cancel, delayMs, moveTolerancePx, touchOnly, vibrateMs],
  );

  return { bind, cancel, shouldSuppressClick };
}
