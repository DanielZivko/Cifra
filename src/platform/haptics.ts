/**
 * Safe subtle haptic feedback helper for touch devices (Android/Web).
 * Silently no-ops on unsupported platforms (desktop, iOS Safari) or restricted contexts.
 */
export function triggerHaptic(durationMs = 12): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(durationMs);
    }
  } catch {
    // Ignore vibration permission or unsupported errors
  }
}
