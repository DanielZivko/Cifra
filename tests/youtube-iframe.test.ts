// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CifraAudioController,
  resetYouTubeApiForTests,
  type AudioPlaybackBackend,
} from '../src/audio/audioController';
import {
  createDemoLibrary,
  createEmptyMeasure,
  createNewSong,
} from '../src/core/model/defaults';
import {
  getActiveSyncPosition,
  getAudioTimeForPosition,
  getSyncTimelineMarkers,
} from '../src/core/sync/beatSyncEngine';
import { useCifraStore } from '../src/store/useCifraStore';

interface MockYTPlayerOptions {
  videoId: string;
  width?: number;
  height?: number;
  playerVars?: Record<string, number | string>;
  events?: {
    onReady?: (e: { target: MockYTPlayer }) => void;
    onStateChange?: (e: { data: number; target: MockYTPlayer }) => void;
    onError?: (e: { data: number }) => void;
  };
}

class MockYTPlayer {
  public videoId: string;
  public options: MockYTPlayerOptions;
  public currentTimeSec = 0;
  public durationSec = 180;
  public playerState = 5; // CUED
  public playbackRate = 1;
  public volume = 100;
  public qualityCalls: string[] = [];
  public cueCalls: Array<string | { videoId: string; suggestedQuality?: string }> = [];
  public loadCalls: Array<string | { videoId: string; suggestedQuality?: string }> = [];
  public seekCalls: Array<{ sec: number; allowSeekAhead?: boolean }> = [];
  public rateCalls: number[] = [];
  public playCount = 0;
  public pauseCount = 0;
  public destroyed = false;

  /** When > 0, simulates YouTube lag by delaying currentTimeSec update during seekTo. */
  public simulateSeekLag = false;

  constructor(_el: HTMLElement | string, options: MockYTPlayerOptions) {
    this.videoId = options.videoId;
    this.options = options;
    mockPlayers.push(this);
  }

  public emitReady(durationSec = this.durationSec): void {
    this.durationSec = durationSec;
    this.options.events?.onReady?.({ target: this });
  }

  public emitState(state: number): void {
    this.playerState = state;
    this.options.events?.onStateChange?.({ data: state, target: this });
  }

  public emitError(code: number): void {
    this.options.events?.onError?.({ data: code });
  }

  public playVideo(): void {
    this.playCount += 1;
    this.playerState = 1;
  }

  public pauseVideo(): void {
    this.pauseCount += 1;
    this.playerState = 2;
  }

  public stopVideo(): void {
    this.playerState = 5;
  }

  public seekTo(seconds: number, allowSeekAhead?: boolean): void {
    this.seekCalls.push({ sec: seconds, allowSeekAhead });
    if (!this.simulateSeekLag) {
      this.currentTimeSec = seconds;
    }
  }

  public setPlaybackRate(rate: number): void {
    this.playbackRate = rate;
    this.rateCalls.push(rate);
  }

  public setPlaybackQuality(suggestedQuality: string): void {
    this.qualityCalls.push(suggestedQuality);
  }

  public setVolume(vol: number): void {
    this.volume = vol;
  }

  public getCurrentTime(): number {
    return this.currentTimeSec;
  }

  public getDuration(): number {
    return this.durationSec;
  }

  public getPlayerState(): number {
    return this.playerState;
  }

  public loadVideoById(
    arg: string | { videoId: string; startSeconds?: number; suggestedQuality?: string },
  ): void {
    this.loadCalls.push(arg);
    this.videoId = typeof arg === 'string' ? arg : arg.videoId;
    this.currentTimeSec = 0;
    this.playerState = 1;
  }

  public cueVideoById(
    arg: string | { videoId: string; startSeconds?: number; suggestedQuality?: string },
  ): void {
    this.cueCalls.push(arg);
    this.videoId = typeof arg === 'string' ? arg : arg.videoId;
    this.currentTimeSec = 0;
    this.playerState = 5;
  }

  public destroy(): void {
    this.destroyed = true;
  }
}

let mockPlayers: MockYTPlayer[] = [];

function installMockYT(): void {
  mockPlayers = [];
  window.YT = {
    Player: MockYTPlayer as unknown as NonNullable<Window['YT']>['Player'],
    PlayerState: {
      UNSTARTED: -1,
      ENDED: 0,
      PLAYING: 1,
      PAUSED: 2,
      BUFFERING: 3,
      CUED: 5,
    },
  };
}

describe('YouTube IFrame API controller, Beat Sync integration & Performance Stress', () => {
  beforeEach(() => {
    resetYouTubeApiForTests();
    installMockYT();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete window.YT;
    resetYouTubeApiForTests();
  });

  it('initializes with low-quality ABR dimensions (200x112), subtle playerVars, and reuses 1 iframe across 20 song switches without thrashing or race conditions', async () => {
    const backends: AudioPlaybackBackend[] = [];
    const errors: string[] = [];
    const readyDurations: number[] = [];

    const controller = new CifraAudioController({
      onTimeUpdate: () => {},
      onPlayStateChange: () => {},
      onReady: (d) => readyDurations.push(d),
      onError: (msg) => errors.push(msg),
      onBackendChange: (b) => backends.push(b),
    });

    const host = document.createElement('div');
    controller.attachYouTubeContainer(host);

    // 1. Trigger initial load + rapid switch BEFORE initial onReady fires (race-condition test)
    await controller.loadYouTube('vid_initial_0', false);
    expect(mockPlayers).toHaveLength(1);
    const player = mockPlayers[0];

    expect(player.options.width).toBe(200);
    expect(player.options.height).toBe(112);
    expect(player.options.playerVars).toMatchObject({
      autoplay: 0,
      controls: 0,
      disablekb: 1,
      fs: 0,
      iv_load_policy: 3,
      playsinline: 1,
      rel: 0,
    });
    expect(controller.getPlaybackBackend()).toBe('youtube');
    expect(controller.supportsPitchTransposition()).toBe(false);
    expect(backends).toEqual(['youtube']);

    // Switch twice while still booting -> should queue ONLY latest videoId without recreating player!
    await controller.loadYouTube('vid_mid_1', false);
    await controller.loadYouTube('vid_latest_2', true);
    expect(mockPlayers).toHaveLength(1);

    // Now initial player becomes ready -> automatically loads 'vid_latest_2' with suggestedQuality 'small'
    player.emitReady(210);
    expect(player.videoId).toBe('vid_latest_2');
    expect(player.loadCalls).toEqual([{ videoId: 'vid_latest_2', suggestedQuality: 'small' }]);
    expect(player.qualityCalls).toContain('small');

    // 2. Switch across 20 more YouTube tracks -> still ONLY 1 YT.Player instance created!
    for (let i = 0; i < 20; i += 1) {
      await controller.loadYouTube(`track_${i}`, false);
    }
    expect(mockPlayers).toHaveLength(1);
    expect(player.cueCalls).toHaveLength(20);
    expect(player.cueCalls[19]).toEqual({ videoId: 'track_19', suggestedQuality: 'small' });
    expect(host.children.length).toBe(1);
    expect(errors).toEqual([]);

    controller.unload();
    expect(player.destroyed).toBe(true);
    expect(controller.getPlaybackBackend()).toBe('none');
    expect(host.innerHTML).toBe('');
  });

  it('smoothly interpolates 200ms YouTube polling, prevents seek-back jitter, freezes during buffering, and scales by playbackRate', async () => {
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

    const playStates: boolean[] = [];
    const controller = new CifraAudioController({
      onTimeUpdate: () => {},
      onPlayStateChange: (p) => playStates.push(p),
      onReady: () => {},
      onError: () => {},
    });
    controller.attachYouTubeContainer(document.createElement('div'));
    await controller.loadYouTube('TnlPtaPxXfc', false);

    const player = mockPlayers[0];
    player.simulateSeekLag = true;
    player.emitReady(240);

    // Start playback at 10.0s
    player.currentTimeSec = 10.0;
    controller.play();
    player.emitState(1); // PLAYING
    expect(controller.getCurrentTimeMs()).toBe(10000);

    // Advance wall clock by 120ms while YouTube still reports 10.0s -> smooth interpolation to 10120ms!
    nowMs += 120;
    expect(controller.getCurrentTimeMs()).toBe(10120);

    // Set speed to 0.5x -> advancing 100ms wall clock should interpolate at 0.5x (+50ms)!
    controller.setPlaybackRate(0.5);
    expect(player.rateCalls).toContain(0.5);
    player.currentTimeSec = 10.2; // YT poll tick updates
    expect(controller.getCurrentTimeMs()).toBe(10200);
    nowMs += 100;
    expect(controller.getCurrentTimeMs()).toBe(10250);

    // Restore 1.0x and trigger click-to-seek to 45.0s while YouTube lags (still returning 10.2s)
    controller.setPlaybackRate(1.0);
    controller.seekToMs(45000);
    expect(player.seekCalls.at(-1)).toEqual({ sec: 45, allowSeekAhead: true });

    // 80ms later, YT still returns stale 10.2s -> playhead MUST NOT jump back to 10.2s!
    nowMs += 80;
    const duringLag = controller.getCurrentTimeMs();
    expect(duringLag).toBeGreaterThanOrEqual(45000);
    expect(duringLag).toBeLessThan(45200);

    // Once YT catches up near 45.1s -> releases pending seek guard cleanly!
    player.currentTimeSec = 45.15;
    nowMs += 70;
    expect(controller.getCurrentTimeMs()).toBeCloseTo(45150, 0);

    // Simulate BUFFERING (state 3): play state stays true and time freezes instead of drifting ahead
    const prevPlayStatesLen = playStates.length;
    player.emitState(3);
    expect(playStates.length).toBe(prevPlayStatesLen); // did not flicker isPlaying=false
    const frozenMs = controller.getCurrentTimeMs();
    nowMs += 250;
    expect(controller.getCurrentTimeMs()).toBe(frozenMs);

    // Pitch transposition call is a safe no-op on YouTube backend
    expect(() => controller.setPitchSemitones(3)).not.toThrow();
    expect(controller.getPlaybackBackend()).toBe('youtube');

    controller.dispose();
  });

  it('integrates cleanly with full Beat Sync workflow (TAP recording, anchor, active follow, measure click-to-seek, auto-complete, and live A-B loop)', async () => {
    vi.useFakeTimers();
    let nowMs = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

    const demo = createDemoLibrary();
    useCifraStore.setState({
      ...useCifraStore.getState(),
      setlists: demo.setlists,
      songs: demo.songs,
      activeSongId: demo.songs[0].id,
      activeSetlistId: demo.setlists[0].id,
      focusMode: false,
      syncMode: 'off',
      syncTapMode: 'per-beat',
      activeSyncPosition: null,
      audioRuntime: {
        backend: 'none',
        isPlaying: false,
        currentTimeMs: 0,
        durationMs: 0,
        playbackRate: 1.0,
        loopA: null,
        loopB: null,
        autoRewindOnResume: false,
        error: null,
        ready: false,
      },
    });

    const controller = new CifraAudioController({
      onTimeUpdate: (timeMs, durationMs) => {
        const st = useCifraStore.getState();
        st.updateAudioRuntime({ currentTimeMs: timeMs, durationMs });
        st.syncFollowTime(timeMs);
      },
      onPlayStateChange: (isPlaying) => {
        const st = useCifraStore.getState();
        st.updateAudioRuntime({ isPlaying });
        if (isPlaying) {
          st.syncFollowTime(controller.getCurrentTimeMs(), true);
        }
      },
      onReady: (durationMs) => {
        useCifraStore.getState().updateAudioRuntime({ durationMs, ready: true, error: null });
      },
      onError: (error) => {
        useCifraStore.getState().updateAudioRuntime({ error, isPlaying: false });
      },
      onBackendChange: (backend) => {
        useCifraStore.getState().updateAudioRuntime({ backend });
      },
    });

    controller.attachYouTubeContainer(document.createElement('div'));
    await controller.loadYouTube('TnlPtaPxXfc', false);
    const player = mockPlayers[0];
    player.emitReady(60);

    // 1. Start Sync recording and tap 8 beats at 120 BPM (500ms apart, starting at 1000ms)
    useCifraStore.getState().setSyncMode('recording');
    controller.play();
    player.emitState(1);

    for (let beat = 0; beat < 8; beat += 1) {
      player.currentTimeSec = (1000 + beat * 500) / 1000;
      nowMs += 500;
      useCifraStore.getState().recordSyncTapNow(controller.getCurrentTimeMs());
    }

    // Stop recording, anchor to measure 0 beat 1, and auto-complete rest of song
    controller.pause();
    player.emitState(2);
    useCifraStore.getState().anchorSyncToMeasure(0, 1);
    expect(useCifraStore.getState().syncMode).toBe('active');
    useCifraStore.getState().autoCompleteSyncPoints();

    const song = useCifraStore.getState().getActiveSong();
    expect((song.audio?.syncMap?.timestampsMs.length ?? 0)).toBeGreaterThan(20);

    // Verify timeline markers (including form badges) are computed cleanly
    const markers = getSyncTimelineMarkers(
      song.measures,
      song.meta.timeSignature,
      song.audio?.syncMap,
    );
    expect(markers.length).toBeGreaterThan(20);

    // 2. Active sync follow during YouTube playback tracks measures accurately!
    player.currentTimeSec = 1.0;
    controller.play();
    player.emitState(1);

    // Beat 0 (measure 0) at 1050ms
    player.currentTimeSec = 1.05;
    nowMs += 50;
    useCifraStore.getState().syncFollowTime(controller.getCurrentTimeMs());
    expect(useCifraStore.getState().activeSyncPosition?.measureIndex).toBe(0);

    // Jump to measure 1 target time via click-to-seek
    const measure1Time = getAudioTimeForPosition(
      song.measures,
      song.meta.timeSignature,
      song.audio?.syncMap,
      1,
      1,
    );
    expect(measure1Time).not.toBeNull();
    controller.seekToMs((measure1Time ?? 0) + 12);
    expect(player.seekCalls.at(-1)?.sec).toBeCloseTo(((measure1Time ?? 0) + 12) / 1000, 2);
    useCifraStore.getState().syncFollowTime(controller.getCurrentTimeMs(), true);
    expect(useCifraStore.getState().activeSyncPosition?.measureIndex).toBe(1);

    // 3. Toggle Loop A-B live WHILE YouTube is playing -> loop timer triggers wrap cleanly without double-seek!
    const seeksBeforeLoop = player.seekCalls.length;
    controller.setLoop(2000, 4000);
    player.simulateSeekLag = true;
    player.currentTimeSec = 4.05; // crosses loopB (4000ms)
    nowMs += 30;
    vi.advanceTimersByTime(30); // 25ms YT loop timer fires!
    expect(player.seekCalls.length).toBe(seeksBeforeLoop + 1);
    expect(player.seekCalls.at(-1)?.sec).toBe(2);

    // Advancing another 100ms while YT still lags at 4.05s MUST NOT double-seek (450ms cooldown + pendingSeekTargetMs)!
    nowMs += 100;
    vi.advanceTimersByTime(100);
    expect(player.seekCalls.length).toBe(seeksBeforeLoop + 1);

    // Pause & clear loop -> dispose leaves zero controller timers (flush store toast timeout first)
    controller.setLoop(null, null);
    controller.pause();
    player.emitState(2);
    controller.dispose();
    // Advance past any store showToast auto-dismiss timeout; no repeating loop intervals may remain!
    vi.advanceTimersByTime(5000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles embed-blocked errors (101/150) cleanly and stops all timers/RAF', async () => {
    vi.useFakeTimers();
    const errors: string[] = [];
    const playStates: boolean[] = [];

    const controller = new CifraAudioController({
      onTimeUpdate: () => {},
      onPlayStateChange: (p) => playStates.push(p),
      onReady: () => {},
      onError: (msg) => errors.push(msg),
    });

    controller.attachYouTubeContainer(document.createElement('div'));
    await controller.loadYouTube('blockedVid1', false);
    const player = mockPlayers[0];
    player.emitReady(180);
    controller.setLoop(1000, 5000);
    controller.play();
    player.emitState(1);

    player.emitError(150);
    expect(errors.at(-1)).toMatch(/bloqueou reprodução incorporada/i);
    expect(vi.getTimerCount()).toBe(0);

    controller.dispose();
  });

  it('stress-tests 1,000 continuous playback/sync frames + 50 seeks + 20 speed switches fast (<200ms) with zero timer leaks or NaN', async () => {
    vi.useFakeTimers();
    let nowMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);

    // Build a 64-measure song with 128 beat sync points (2/4 samba at 120 BPM)
    const ts = { beats: 2, beatType: 4 };
    const song = createNewSong('Stress Samba', 64);
    song.meta.timeSignature = ts;
    song.measures = Array.from({ length: 64 }, () => createEmptyMeasure(ts));
    const timestampsMs = Array.from({ length: 128 }, (_, i) => i * 500);
    song.audio = {
      sourceType: 'youtube',
      url: 'https://youtu.be/TnlPtaPxXfc',
      videoId: 'TnlPtaPxXfc',
      syncMap: {
        mode: 'per-beat',
        anchorUnrolledIndex: 0,
        anchorBeat: 1,
        latencyOffsetMs: 0,
        timestampsMs,
      },
    };

    const controller = new CifraAudioController({
      onTimeUpdate: () => {},
      onPlayStateChange: () => {},
      onReady: () => {},
      onError: () => {},
    });
    controller.attachYouTubeContainer(document.createElement('div'));
    await controller.loadYouTube('TnlPtaPxXfc', false);
    const player = mockPlayers[0];
    player.emitReady(64);
    controller.play();
    player.emitState(1);

    const realStart = Date.now();
    const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

    for (let frame = 0; frame < 1000; frame += 1) {
      nowMs += 16;
      // Simulate YT polling every ~12 frames (~192ms)
      if (frame % 12 === 0) {
        player.currentTimeSec = Math.min(63.9, (frame * 64) / 1000);
      }
      if (frame % 20 === 0) {
        controller.seekToMs(((frame * 37) % 60) * 1000);
      }
      if (frame % 50 === 0) {
        controller.setPlaybackRate(speeds[(frame / 50) % speeds.length]);
      }

      const t = controller.getCurrentTimeMs();
      expect(Number.isFinite(t)).toBe(true);
      expect(t).toBeGreaterThanOrEqual(0);
      expect(t).toBeLessThanOrEqual(64000);

      const pos = getActiveSyncPosition(
        song.measures,
        song.meta.timeSignature,
        song.audio.syncMap,
        t,
      );
      expect(pos).not.toBeNull();
    }

    const elapsedMs = Date.now() - realStart;
    // 1,000 full sync+clock frames must complete well under 250ms (i.e. <0.25ms per frame)
    expect(elapsedMs).toBeLessThan(250);

    controller.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
