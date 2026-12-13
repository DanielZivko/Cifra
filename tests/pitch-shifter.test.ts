import { describe, expect, it, vi } from 'vitest';
import { WsolaPitchShifter } from '../src/audio/wsolaPitchShifter';
import { CifraAudioController } from '../src/audio/audioController';

function estimateSineFrequencyHz(samples: Float32Array, sampleRate: number): number {
  // Skip first 4096 samples (fade-in) and measure positive-going zero crossings
  const start = 4096;
  const end = samples.length - 2048;
  let crossings = 0;
  let firstCross = -1;
  let lastCross = -1;
  for (let i = start + 1; i < end; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) {
      const frac = -samples[i - 1] / (samples[i] - samples[i - 1]);
      const exactPos = i - 1 + frac;
      if (firstCross < 0) firstCross = exactPos;
      lastCross = exactPos;
      crossings += 1;
    }
  }
  const cycles = crossings - 1;
  if (cycles <= 0 || lastCross <= firstCross) return 0;
  return (cycles * sampleRate) / (lastCross - firstCross);
}

describe('WsolaPitchShifter & CifraAudioController pitch transposition', () => {
  it('shifts a 440Hz sine wave by +2 semitones (~493.88Hz) and -2 semitones (~392Hz) while preserving exact 1.0x tempo', () => {
    const sampleRate = 44100;
    const totalSamples = Math.round(sampleRate * 1.5); // 1.5 seconds
    const srcL = new Float32Array(totalSamples);
    const srcR = new Float32Array(totalSamples);
    const baseFreq = 440;
    for (let i = 0; i < totalSamples; i++) {
      const v = Math.sin((2 * Math.PI * baseFreq * i) / sampleRate);
      srcL[i] = v;
      srcR[i] = v;
    }

    const renderShifted = (semitones: number) => {
      const shifter = new WsolaPitchShifter(srcL, srcR, sampleRate, semitones);
      const rendered = new Float32Array(sampleRate); // render exactly 1.000 second
      const blockL = new Float32Array(2048);
      const blockR = new Float32Array(2048);
      let pos = 0;
      while (pos < rendered.length) {
        shifter.renderBlock(blockL, blockR);
        const n = Math.min(blockL.length, rendered.length - pos);
        rendered.set(blockL.subarray(0, n), pos);
        pos += n;
      }
      return {
        freq: estimateSineFrequencyHz(rendered, sampleRate),
        timelineMs: shifter.getCurrentTimeMs(),
      };
    };

    const up2 = renderShifted(2);
    const expectedUp2 = baseFreq * Math.pow(2, 2 / 12); // ~493.88 Hz (D -> E)
    expect(Math.abs(up2.freq - expectedUp2)).toBeLessThan(expectedUp2 * 0.015);
    // Exact 1.00x tempo preservation (~1000ms after rendering 44100 samples)
    expect(Math.abs(up2.timelineMs - 1000)).toBeLessThan(60);

    const down2 = renderShifted(-2);
    const expectedDown2 = baseFreq * Math.pow(2, -2 / 12); // ~392.00 Hz (D -> C)
    expect(Math.abs(down2.freq - expectedDown2)).toBeLessThan(expectedDown2 * 0.015);
    expect(Math.abs(down2.timelineMs - 1000)).toBeLessThan(60);
  });

  it('tracks and clamps pitch semitones on CifraAudioController', () => {
    const controller = new CifraAudioController({
      onTimeUpdate: () => {},
      onPlayStateChange: () => {},
      onReady: () => {},
      onError: () => {},
    });

    expect(controller.getPitchSemitones()).toBe(0);
    controller.setPitchSemitones(2);
    expect(controller.getPitchSemitones()).toBe(2);
    controller.setPitchSemitones(-3);
    expect(controller.getPitchSemitones()).toBe(-3);
    controller.setPitchSemitones(20);
    expect(controller.getPitchSemitones()).toBe(12);
    controller.setPitchSemitones(-20);
    expect(controller.getPitchSemitones()).toBe(-12);
    controller.setPitchSemitones(0);
    expect(controller.getPitchSemitones()).toBe(0);

    controller.dispose();
  });

  it('plays decoded audio purely via Web Audio API (zero HTMLAudioElement / blob: WAV) and survives rapid play/pause cycles with exact timing', async () => {
    const sampleRate = 44100;
    const durationSec = 10;
    const pcm = new Float32Array(sampleRate * 2);
    const mockBuffer = {
      duration: durationSec,
      length: sampleRate * durationSec,
      numberOfChannels: 2,
      sampleRate,
      getChannelData: () => pcm,
    } as unknown as AudioBuffer;

    let fakeCtxTime = 0;
    let startedSources = 0;
    let stoppedSources = 0;
    let scriptProcessorsCreated = 0;

    class MockAudioContext {
      state: AudioContextState = 'running';
      sampleRate = sampleRate;
      destination = {};
      get currentTime() {
        return fakeCtxTime;
      }
      async decodeAudioData() {
        return mockBuffer;
      }
      async resume() {
        this.state = 'running';
      }
      async close() {
        this.state = 'closed';
      }
      createBufferSource() {
        return {
          buffer: null,
          loop: false,
          loopStart: 0,
          loopEnd: 0,
          onended: null as (() => void) | null,
          connect: () => {},
          disconnect: () => {},
          start: () => {
            startedSources += 1;
          },
          stop: () => {
            stoppedSources += 1;
          },
        };
      }
      createScriptProcessor() {
        scriptProcessorsCreated += 1;
        return {
          onaudioprocess: null,
          connect: () => {},
          disconnect: () => {},
        };
      }
    }

    const origAudioCtx = (globalThis as Record<string, unknown>).AudioContext;
    const origAudioCtor = (globalThis as Record<string, unknown>).Audio;
    const audioCtorSpy = vi.fn();
    (globalThis as Record<string, unknown>).AudioContext = MockAudioContext;
    (globalThis as Record<string, unknown>).Audio = audioCtorSpy;
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).AudioContext = MockAudioContext;
      (window as unknown as Record<string, unknown>).Audio = audioCtorSpy;
    }

    try {
      const playStates: boolean[] = [];
      let readyDuration = 0;
      const controller = new CifraAudioController({
        onTimeUpdate: () => {},
        onPlayStateChange: (p) => playStates.push(p),
        onReady: (d) => {
          readyDuration = d;
        },
        onError: () => {},
      });

      const fakeFile = {
        name: 'samba.mp3',
        type: 'audio/mpeg',
        arrayBuffer: async () => new ArrayBuffer(64),
      } as unknown as File;

      controller.loadLocalFile(fakeFile);
      await new Promise((r) => setTimeout(r, 10));

      expect(readyDuration).toBe(10_000);
      // Must NEVER construct an HTMLAudioElement / blob: WAV when Web Audio decoding succeeds!
      expect(audioCtorSpy).not.toHaveBeenCalled();

      // 30 rapid play/pause cycles with advancing clock: zero drift, zero throws
      for (let i = 0; i < 30; i++) {
        controller.play();
        fakeCtxTime += 0.1;
        controller.pause();
      }
      expect(startedSources).toBe(30);
      expect(stoppedSources).toBe(30);
      expect(controller.getCurrentTimeMs()).toBeCloseTo(3000, 0);
      expect(playStates[playStates.length - 1]).toBe(false);

      // Switching speed to 0.75x while playing hands off seamlessly to WSOLA without HTMLAudioElement
      controller.play();
      controller.setPlaybackRate(0.75);
      expect(scriptProcessorsCreated).toBe(1);
      controller.pause();
      expect(audioCtorSpy).not.toHaveBeenCalled();

      controller.dispose();
    } finally {
      (globalThis as Record<string, unknown>).AudioContext = origAudioCtx;
      (globalThis as Record<string, unknown>).Audio = origAudioCtor;
      if (typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).AudioContext = origAudioCtx;
        (window as unknown as Record<string, unknown>).Audio = origAudioCtor;
      }
    }
  });
});
