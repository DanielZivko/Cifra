import type { StaffPitch } from '../core/model/types';
import { pitchToMidi } from '../core/staff/staffEngine';

let sharedCtx: AudioContext | null = null;

function getAudioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedCtx || sharedCtx.state === 'closed') {
    try {
      sharedCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Plays a gentle, warm electric-piano preview tone for one or more StaffPitches using Web Audio API.
 * Safe no-op in headless/test environments without AudioContext.
 */
export function playStaffPitchesPreview(pitches: StaffPitch[], durationSec = 0.55): void {
  if (!pitches || pitches.length === 0) return;
  const ctx = getAudioCtx();
  if (!ctx) return;

  const now = ctx.currentTime;
  const voiceGain = Math.min(0.18, 0.28 / Math.sqrt(pitches.length));

  for (const p of pitches) {
    const freq = midiToFreq(pitchToMidi(p));

    // Fundamental (triangle) + soft 2nd harmonic (sine) for a warm Rhodes/piano chime
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    const gain2 = ctx.createGain();

    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, now);

    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2, now);

    gain1.gain.setValueAtTime(0.0001, now);
    gain1.gain.linearRampToValueAtTime(voiceGain, now + 0.012);
    gain1.gain.exponentialRampToValueAtTime(voiceGain * 0.35, now + 0.14);
    gain1.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    gain2.gain.setValueAtTime(0.0001, now);
    gain2.gain.linearRampToValueAtTime(voiceGain * 0.25, now + 0.01);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + durationSec * 0.45);

    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + durationSec + 0.03);
    osc2.stop(now + durationSec + 0.03);
  }
}
