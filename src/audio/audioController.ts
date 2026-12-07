import { WsolaPitchShifter } from './wsolaPitchShifter';

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          width?: number;
          height?: number;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (e: { target: YTPlayerInstance }) => void;
            onStateChange?: (e: { data: number; target: YTPlayerInstance }) => void;
            onError?: (e: { data: number }) => void;
          };
        },
      ) => YTPlayerInstance;
      PlayerState: {
        UNSTARTED: -1;
        ENDED: 0;
        PLAYING: 1;
        PAUSED: 2;
        BUFFERING: 3;
        CUED: 5;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface YTPlayerInstance {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  setPlaybackRate(rate: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  loadVideoById(videoId: string): void;
  cueVideoById(videoId: string): void;
  destroy(): void;
}

export interface AudioCallbacks {
  onTimeUpdate: (timeMs: number, durationMs: number) => void;
  onPlayStateChange: (isPlaying: boolean) => void;
  onReady: (durationMs: number) => void;
  onError: (message: string) => void;
}

let ytApiPromise: Promise<void> | null = null;

function ensureYouTubeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => reject(new Error('Não foi possível carregar YouTube IFrame API.'));
    document.head.appendChild(script);
  });

  return ytApiPromise;
}

/**
 * Encodes a decoded Web Audio API AudioBuffer into an uncompressed 16-bit PCM WAV Blob.
 * Why? MP3 files (both VBR and CBR with ID3/LAME headers) suffer from frame-boundary seek &
 * pause/resume drift in macOS WKWebView / AVFoundation, forcing users to seek back to 0:00
 * to re-align. Uncompressed PCM WAV has exact fixed byte offsets per sample (zero drift!)
 * while preserving native HTMLAudioElement preservesPitch=true at 0.25x..2x!
 */
export function encodeAudioBufferToWavBlob(buffer: AudioBuffer): Blob {
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const pcm = new Int16Array(arrayBuffer, 44);
  if (numChannels === 1) {
    const ch0 = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      const s = ch0[i];
      pcm[i] = s <= -1 ? -32768 : s >= 1 ? 32767 : (s * 32767) | 0;
    }
  } else {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.getChannelData(1);
    for (let i = 0, out = 0; i < length; i++) {
      const s0 = ch0[i];
      const s1 = ch1[i];
      pcm[out++] = s0 <= -1 ? -32768 : s0 >= 1 ? 32767 : (s0 * 32767) | 0;
      pcm[out++] = s1 <= -1 ? -32768 : s1 >= 1 ? 32767 : (s1 * 32767) | 0;
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

async function decodeBytesToSampleAccurateWav(
  rawBytes: ArrayBuffer,
): Promise<{ wavUrl: string; buffer: AudioBuffer } | null> {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtx();
    // Copy buffer so decodeAudioData can safely detach it
    const decoded = await ctx.decodeAudioData(rawBytes.slice(0));
    // Skip in-memory WAV expansion for ultra-long (>25 min) recordings to keep RAM modest
    if (decoded.duration > 1500) return null;
    const wavBlob = encodeAudioBufferToWavBlob(decoded);
    return { wavUrl: URL.createObjectURL(wavBlob), buffer: decoded };
  } catch {
    return null;
  } finally {
    if (ctx) {
      void ctx.close().catch(() => {});
    }
  }
}

/**
 * Unified Audio Controller bridging YouTube IFrame API & Local HTML5 Audio
 * with sample-accurate PCM WAV decoding (zero pause/seek drift!) and smooth 60fps playhead sync.
 */
export class CifraAudioController {
  private mode: 'none' | 'youtube' | 'local' = 'none';
  private ytPlayer: YTPlayerInstance | null = null;
  private ytContainer: HTMLElement | null = null;
  private localAudio: HTMLAudioElement | null = null;
  private standbyAudio: HTMLAudioElement | null = null;
  private localObjectUrl: string | null = null;
  private decodedBuffer: AudioBuffer | null = null;

  // Sample-accurate Web Audio gapless A-B loop engine (used at 1.0x speed for 0.00ms gap!)
  private waCtx: AudioContext | null = null;
  private waSource: AudioBufferSourceNode | null = null;
  private waStartCtxTime = 0;
  private waStartOffsetSec = 0;
  private waLoopStartSec = 0;
  private waLoopEndSec = 0;

  // Real-time WSOLA pitch-shifted playback engine (active when pitchSemitones !== 0 in Stage Mode)
  private pitchSemitones = 0;
  private pitchNode: ScriptProcessorNode | null = null;
  private pitchShifter: WsolaPitchShifter | null = null;
  private pitchActive = false;

  private rafId: number | null = null;
  private loopTimerId: ReturnType<typeof setInterval> | null = null;
  private lastLoopTriggerPerfMs = 0;
  private callbacks: AudioCallbacks;

  private isPlaying = false;
  private playbackRate = 1.0;
  private durationMs = 0;

  // Smooth clock interpolation for YouTube (which updates getCurrentTime ~every 200ms)
  private lastPolledYtMs = 0;
  private lastPollPerfMs = 0;
  private lastEmittedMs = 0;

  // Guard against stale HTMLAudioElement.currentTime while an async seek is in flight
  private pendingSeekTargetMs: number | null = null;
  private pendingSeekDeadlineMs = 0;

  // Generation guard for async PCM WAV decoding
  private loadGeneration = 0;
  private decodingInProgress = false;
  private pendingPlayOnLoad = false;
  private loadedSourceKey: string | null = null;

  private loopA: number | null = null;
  private loopB: number | null = null;
  private autoRewindMs = 0;

  constructor(callbacks: AudioCallbacks) {
    this.callbacks = callbacks;
  }

  public attachYouTubeContainer(el: HTMLElement | null): void {
    this.ytContainer = el;
  }

  public setLoop(loopA: number | null, loopB: number | null): void {
    const prevActive = this.hasActiveLoop();
    this.loopA = loopA;
    this.loopB = loopB;
    const nextActive = this.hasActiveLoop();

    // Keep standby deck pre-cued at loopA for zero-stutter variable-speed handoff
    if (nextActive && this.standbyAudio && this.loopA !== null) {
      this.standbyAudio.playbackRate = this.playbackRate;
      try {
        this.standbyAudio.currentTime = this.loopA / 1000;
      } catch {
        // ignore if not loaded yet
      }
    }

    // Keep active pitch-shifted loop bounds updated seamlessly
    if (this.pitchActive && this.pitchShifter && this.decodedBuffer) {
      if (nextActive && this.loopA !== null && this.loopB !== null) {
        const sr = this.decodedBuffer.sampleRate;
        this.pitchShifter.setLoopSamples((this.loopA / 1000) * sr, (this.loopB / 1000) * sr);
      } else {
        this.pitchShifter.setLoopSamples(null, null);
      }
      return;
    }

    // Seamlessly transition into or out of sample-accurate Web Audio gapless loop while playing
    if (this.mode === 'local' && this.isPlaying) {
      const curMs = this.getCurrentTimeMs();
      if (nextActive && this.shouldUseWebAudioGaplessLoop()) {
        this.startWebAudioGaplessLoop(curMs);
      } else if (prevActive && this.waSource) {
        this.stopWebAudioLoop(true, curMs);
      }
    }
  }

  private hasActiveLoop(): boolean {
    return this.loopA !== null && this.loopB !== null && this.loopB > this.loopA + 200;
  }

  private shouldUsePitchEngine(): boolean {
    return (
      this.mode === 'local' &&
      this.decodedBuffer !== null &&
      Math.abs(this.pitchSemitones) > 0.001
    );
  }

  private shouldUseWebAudioGaplessLoop(): boolean {
    return (
      this.mode === 'local' &&
      this.hasActiveLoop() &&
      this.decodedBuffer !== null &&
      Math.abs(this.playbackRate - 1.0) < 0.001 &&
      Math.abs(this.pitchSemitones) <= 0.001
    );
  }

  public getPitchSemitones(): number {
    return this.pitchSemitones;
  }

  public setPitchSemitones(semitones: number): void {
    const clamped = Math.max(-12, Math.min(12, Math.round(semitones)));
    if (clamped === this.pitchSemitones) return;
    const prevActivePitch = this.pitchActive;
    const wasPlaying = this.isCurrentlyPlaying();
    const curMs = this.getCurrentTimeMs();
    this.pitchSemitones = clamped;

    if (this.mode !== 'local' || !this.decodedBuffer) return;

    if (prevActivePitch && this.pitchShifter) {
      if (clamped === 0) {
        this.stopPitchShiftedPlayback(wasPlaying, curMs);
      } else {
        const rateScale = this.waCtx ? this.decodedBuffer.sampleRate / this.waCtx.sampleRate : 1;
        const eff = clamped + (Math.abs(rateScale - 1) > 0.001 ? 12 * Math.log2(rateScale) : 0);
        this.pitchShifter.setPitchSemitones(eff);
      }
      return;
    }

    if (wasPlaying && clamped !== 0) {
      this.startPitchShiftedPlayback(curMs);
    }
  }

  private isCurrentlyPlaying(): boolean {
    if (this.pitchActive) return true;
    if (this.waSource !== null) return true;
    if (this.mode === 'local' && this.localAudio) return !this.localAudio.paused;
    return this.isPlaying;
  }

  private startPitchShiftedPlayback(fromMs: number): void {
    if (!this.decodedBuffer) return;
    const ctx = this.ensureWebAudioContext();
    if (!ctx || typeof ctx.createScriptProcessor !== 'function') return;

    this.stopWebAudioNodeOnly();
    this.stopPitchNodeOnly();
    if (this.localAudio && !this.localAudio.paused) {
      this.localAudio.pause();
    }
    if (this.standbyAudio && !this.standbyAudio.paused) {
      this.standbyAudio.pause();
    }

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const buf = this.decodedBuffer;
    const chL = buf.getChannelData(0);
    const chR = buf.numberOfChannels > 1 ? buf.getChannelData(1) : chL;
    const rateScale = buf.sampleRate / ctx.sampleRate;
    const effectiveSemitones =
      this.pitchSemitones + (Math.abs(rateScale - 1) > 0.001 ? 12 * Math.log2(rateScale) : 0);

    const shifter = new WsolaPitchShifter(chL, chR, buf.sampleRate, effectiveSemitones);
    shifter.setPlaybackRate(this.playbackRate * rateScale);
    if (this.hasActiveLoop() && this.loopA !== null && this.loopB !== null) {
      shifter.setLoopSamples(
        (this.loopA / 1000) * buf.sampleRate,
        (this.loopB / 1000) * buf.sampleRate,
      );
    }
    const clampedMs = Math.max(0, this.durationMs > 0 ? Math.min(this.durationMs, fromMs) : fromMs);
    shifter.seekSample((clampedMs / 1000) * buf.sampleRate);

    const node = ctx.createScriptProcessor(2048, 0, 2);
    node.onaudioprocess = (ev) => {
      if (!this.pitchActive || this.pitchShifter !== shifter) return;
      const outL = ev.outputBuffer.getChannelData(0);
      const outR =
        ev.outputBuffer.numberOfChannels > 1 ? ev.outputBuffer.getChannelData(1) : outL;
      const res = shifter.renderBlock(outL, outR);
      if (res.finished) {
        this.stopPitchNodeOnly();
        this.isPlaying = false;
        this.lastEmittedMs = this.durationMs;
        if (this.localAudio) {
          try {
            this.localAudio.currentTime = this.durationMs / 1000;
          } catch {
            // ignore
          }
        }
        this.callbacks.onTimeUpdate(this.durationMs, this.durationMs);
        this.callbacks.onPlayStateChange(false);
      }
    };
    node.connect(ctx.destination);

    this.pitchShifter = shifter;
    this.pitchNode = node;
    this.pitchActive = true;
    this.isPlaying = true;
    this.callbacks.onPlayStateChange(true);
    if (this.rafId === null) this.startClockLoop();
  }

  private stopPitchNodeOnly(): void {
    this.pitchActive = false;
    if (this.pitchNode) {
      try {
        this.pitchNode.onaudioprocess = null;
        this.pitchNode.disconnect();
      } catch {
        // ignore
      }
      this.pitchNode = null;
    }
    this.pitchShifter = null;
  }

  private stopPitchShiftedPlayback(resumeNormal: boolean, handoffMs?: number): void {
    const posMs = handoffMs ?? this.getCurrentTimeMs();
    this.stopPitchNodeOnly();
    if (this.localAudio) {
      this.localAudio.playbackRate = this.playbackRate;
      (this.localAudio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      try {
        this.localAudio.currentTime = Math.max(0, posMs / 1000);
      } catch {
        // ignore
      }
    }
    if (resumeNormal) {
      if (this.shouldUseWebAudioGaplessLoop()) {
        this.startWebAudioGaplessLoop(posMs);
      } else if (this.localAudio) {
        void this.localAudio.play();
      }
    }
  }

  private ensureWebAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.waCtx && this.waCtx.state !== 'closed') return this.waCtx;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    this.waCtx = new AudioCtx();
    return this.waCtx;
  }

  private startWebAudioGaplessLoop(fromMs: number): void {
    if (!this.decodedBuffer || this.loopA === null || this.loopB === null) return;
    const ctx = this.ensureWebAudioContext();
    if (!ctx) return;

    this.stopWebAudioNodeOnly();
    if (this.localAudio && !this.localAudio.paused) {
      this.localAudio.pause();
    }
    if (this.standbyAudio && !this.standbyAudio.paused) {
      this.standbyAudio.pause();
    }

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const loopStartSec = Math.max(0, this.loopA / 1000);
    const loopEndSec = Math.min(this.decodedBuffer.duration, this.loopB / 1000);
    if (loopEndSec <= loopStartSec + 0.05) return;

    let startSec = Math.max(0, fromMs / 1000);
    if (startSec < loopStartSec || startSec >= loopEndSec) {
      startSec = loopStartSec;
    }

    const src = ctx.createBufferSource();
    src.buffer = this.decodedBuffer;
    src.loop = true;
    src.loopStart = loopStartSec;
    src.loopEnd = loopEndSec;
    src.connect(ctx.destination);
    src.start(0, startSec);

    this.waSource = src;
    this.waStartCtxTime = ctx.currentTime;
    this.waStartOffsetSec = startSec;
    this.waLoopStartSec = loopStartSec;
    this.waLoopEndSec = loopEndSec;
    this.isPlaying = true;
    this.callbacks.onPlayStateChange(true);
    if (this.rafId === null) this.startClockLoop();
  }

  private stopWebAudioNodeOnly(): void {
    if (this.waSource) {
      try {
        this.waSource.stop();
        this.waSource.disconnect();
      } catch {
        // already stopped
      }
      this.waSource = null;
    }
  }

  private stopWebAudioLoop(resumeHtmlAudio: boolean, handoffMs?: number): void {
    const posMs = handoffMs ?? this.getCurrentTimeMs();
    this.stopWebAudioNodeOnly();
    if (this.localAudio) {
      this.localAudio.playbackRate = this.playbackRate;
      (this.localAudio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      try {
        this.localAudio.currentTime = Math.max(0, posMs / 1000);
      } catch {
        // ignore
      }
      if (resumeHtmlAudio) {
        void this.localAudio.play();
      }
    }
  }

  public setAutoRewindMs(ms: number): void {
    this.autoRewindMs = ms;
  }

  public async loadYouTube(videoId: string): Promise<void> {
    this.loadGeneration += 1;
    this.decodingInProgress = false;
    this.pendingPlayOnLoad = false;
    this.stopLocal();
    this.mode = 'youtube';
    this.lastEmittedMs = 0;
    this.lastPolledYtMs = 0;

    try {
      await ensureYouTubeApi();
    } catch (err) {
      this.callbacks.onError(err instanceof Error ? err.message : 'Erro ao carregar YouTube.');
      return;
    }

    if (!window.YT || !this.ytContainer) {
      this.callbacks.onError('Container do player YouTube não encontrado.');
      return;
    }

    if (this.ytPlayer) {
      try {
        this.ytPlayer.cueVideoById(videoId);
        this.ytPlayer.setPlaybackRate(this.playbackRate);
        this.startClockLoop();
        return;
      } catch {
        this.destroyYouTube();
      }
    }

    this.ytContainer.innerHTML = '';
    const hostDiv = document.createElement('div');
    this.ytContainer.appendChild(hostDiv);

    this.ytPlayer = new window.YT.Player(hostDiv, {
      videoId,
      width: 240,
      height: 135,
      playerVars: {
        autoplay: 0,
        controls: 1,
        modestbranding: 1,
        rel: 0,
        playsinline: 1,
        origin: window.location.origin,
      },
      events: {
        onReady: (e) => {
          const dur = (e.target.getDuration() || 0) * 1000;
          this.durationMs = dur;
          e.target.setPlaybackRate(this.playbackRate);
          this.callbacks.onReady(dur);
          this.startClockLoop();
        },
        onStateChange: (e) => {
          const playing = e.data === 1;
          this.isPlaying = playing;
          const polled = (e.target.getCurrentTime() || 0) * 1000;
          this.lastPolledYtMs = polled;
          this.lastPollPerfMs = performance.now();
          if (playing) {
            const dur = (e.target.getDuration() || 0) * 1000;
            if (dur > 0) this.durationMs = dur;
          }
          this.lastEmittedMs = polled;
          this.callbacks.onTimeUpdate(polled, this.durationMs);
          this.callbacks.onPlayStateChange(playing);
        },
        onError: (e) => {
          const codeMap: Record<number, string> = {
            2: 'ID de vídeo YouTube inválido.',
            5: 'Erro no player HTML5 do YouTube.',
            100: 'Vídeo não encontrado ou privado.',
            101: 'O autor desabilitou reprodução incorporada deste vídeo.',
            150: 'O autor desabilitou reprodução incorporada deste vídeo.',
          };
          this.callbacks.onError(codeMap[e.data] ?? `Erro YouTube (${e.data}).`);
        },
      },
    });
  }

  public loadLocalFile(file: File): void {
    const isAlreadyWav =
      file.type === 'audio/wav' ||
      file.type === 'audio/x-wav' ||
      file.name.toLowerCase().endsWith('.wav');
    if (isAlreadyWav) {
      const gen = ++this.loadGeneration;
      const url = URL.createObjectURL(file);
      this.attachHtmlAudioElement(url, true);
      // Also decode WAV in background so real-time pitch shifting & gapless loops work on WAV files!
      void (async () => {
        try {
          const bytes = await file.arrayBuffer();
          if (gen !== this.loadGeneration) return;
          const ctx = this.ensureWebAudioContext();
          if (!ctx) return;
          const decoded = await ctx.decodeAudioData(bytes.slice(0));
          if (gen !== this.loadGeneration) return;
          this.decodedBuffer = decoded;
          if (this.isCurrentlyPlaying() && this.shouldUsePitchEngine() && !this.pitchActive) {
            this.startPitchShiftedPlayback(this.getCurrentTimeMs());
          }
        } catch {
          // ignore if decode fails
        }
      })();
      return;
    }

    const gen = ++this.loadGeneration;
    this.destroyYouTube();
    this.stopLocal();
    this.mode = 'local';
    this.decodingInProgress = true;
    this.pendingPlayOnLoad = false;

    void (async () => {
      let decodedRes: { wavUrl: string; buffer: AudioBuffer } | null = null;
      try {
        const bytes = await file.arrayBuffer();
        if (gen !== this.loadGeneration) return;
        decodedRes = await decodeBytesToSampleAccurateWav(bytes);
      } catch {
        decodedRes = null;
      }
      if (gen !== this.loadGeneration) {
        if (decodedRes) URL.revokeObjectURL(decodedRes.wavUrl);
        return;
      }
      this.decodingInProgress = false;
      this.decodedBuffer = decodedRes?.buffer ?? null;
      const finalUrl = decodedRes?.wavUrl ?? URL.createObjectURL(file);
      this.attachHtmlAudioElement(finalUrl, true);
      if (this.pendingPlayOnLoad) {
        this.pendingPlayOnLoad = false;
        this.play();
      }
    })();
  }

  /**
   * Loads an MP3/audio stream URL (e.g. our temporary YouTube MP3 cache `/api/yt-cache/file/<id>.mp3`)
   * and decodes it in-memory to an uncompressed PCM WAV Blob for 100% sample-accurate,
   * zero-drift pause/resume/seek in WKWebView while keeping preservesPitch=true at 0.25x..2x!
   */
  public loadAudioUrl(url: string): void {
    const gen = ++this.loadGeneration;
    this.destroyYouTube();
    this.stopLocal();
    this.mode = 'local';
    this.decodingInProgress = true;
    this.pendingPlayOnLoad = false;

    void (async () => {
      let decodedRes: { wavUrl: string; buffer: AudioBuffer } | null = null;
      try {
        const res = await fetch(url);
        if (res.ok) {
          const bytes = await res.arrayBuffer();
          if (gen !== this.loadGeneration) return;
          decodedRes = await decodeBytesToSampleAccurateWav(bytes);
        }
      } catch {
        decodedRes = null;
      }
      if (gen !== this.loadGeneration) {
        if (decodedRes) URL.revokeObjectURL(decodedRes.wavUrl);
        return;
      }
      this.decodingInProgress = false;
      this.decodedBuffer = decodedRes?.buffer ?? null;
      if (decodedRes) {
        this.attachHtmlAudioElement(decodedRes.wavUrl, true);
      } else {
        this.attachHtmlAudioElement(url, false);
      }
      if (this.pendingPlayOnLoad) {
        this.pendingPlayOnLoad = false;
        this.play();
      }
    })();
  }

  private createDeckElement(url: string): HTMLAudioElement {
    const audio = new Audio(url);
    audio.preload = 'auto';
    audio.playbackRate = this.playbackRate;
    // Preserve pitch when slowing down for transcription
    (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;

    audio.addEventListener('loadedmetadata', () => {
      if (audio !== this.localAudio) {
        // Pre-cue standby deck to loopA as soon as metadata is ready
        if (this.loopA !== null) {
          try {
            audio.currentTime = this.loopA / 1000;
          } catch {
            // ignore
          }
        }
        return;
      }
      this.durationMs = (audio.duration || 0) * 1000;
      this.callbacks.onReady(this.durationMs);
    });
    audio.addEventListener('play', () => {
      if (audio !== this.localAudio) return;
      this.isPlaying = true;
      audio.playbackRate = this.playbackRate;
      const nowMs = this.getCurrentTimeMs();
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      this.callbacks.onPlayStateChange(true);
    });
    audio.addEventListener('playing', () => {
      if (audio !== this.localAudio) return;
      this.isPlaying = true;
      this.pendingSeekTargetMs = null;
      audio.playbackRate = this.playbackRate;
      const nowMs = (audio.currentTime || 0) * 1000;
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      this.callbacks.onPlayStateChange(true);
    });
    audio.addEventListener('seeked', () => {
      if (audio !== this.localAudio) return;
      this.pendingSeekTargetMs = null;
      const nowMs = (audio.currentTime || 0) * 1000;
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
    });
    audio.addEventListener('timeupdate', () => {
      if (audio !== this.localAudio) return;
      if (this.pendingSeekTargetMs !== null && audio.seeking) return;
      const nowMs = (audio.currentTime || 0) * 1000;
      if (Math.abs(nowMs - this.lastEmittedMs) >= 12) {
        this.lastEmittedMs = nowMs;
        this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      }
    });
    audio.addEventListener('pause', () => {
      if (audio !== this.localAudio || this.waSource || this.pitchActive) return;
      this.isPlaying = false;
      const nowMs = this.getCurrentTimeMs();
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      this.callbacks.onPlayStateChange(false);
    });
    audio.addEventListener('ended', () => {
      if (audio !== this.localAudio || this.waSource || this.pitchActive) return;
      this.isPlaying = false;
      this.pendingSeekTargetMs = null;
      this.callbacks.onPlayStateChange(false);
    });
    audio.addEventListener('error', () => {
      if (audio !== this.localAudio) return;
      this.callbacks.onError('Não foi possível decodificar o áudio.');
    });

    return audio;
  }

  private attachHtmlAudioElement(url: string, isObjectUrl: boolean): void {
    const keepDecoded = this.decodedBuffer;
    this.destroyYouTube();
    this.stopLocal();
    this.decodedBuffer = keepDecoded;
    this.mode = 'local';
    this.lastEmittedMs = 0;
    this.pendingSeekTargetMs = null;

    if (isObjectUrl) {
      this.localObjectUrl = url;
    }

    this.localAudio = this.createDeckElement(url);
    // Second pre-cued deck pointing to the exact same in-RAM WAV Blob for smooth variable-speed loops
    this.standbyAudio = isObjectUrl ? this.createDeckElement(url) : null;
    this.startClockLoop();
  }

  public play(): void {
    if (this.decodingInProgress) {
      this.pendingPlayOnLoad = true;
      return;
    }
    const currentlyPlaying = this.isCurrentlyPlaying();
    if (this.autoRewindMs > 0 && !currentlyPlaying) {
      const target = Math.max(0, this.getCurrentTimeMs() - this.autoRewindMs);
      this.seekToMs(target);
    }
    this.lastPollPerfMs = performance.now();
    if (this.mode === 'youtube' && this.ytPlayer) {
      try {
        this.lastPolledYtMs = (this.ytPlayer.getCurrentTime() || 0) * 1000;
      } catch {
        // ignore
      }
      this.ytPlayer.setPlaybackRate(this.playbackRate);
      this.ytPlayer.playVideo();
    } else if (this.mode === 'local' && this.shouldUsePitchEngine()) {
      this.startPitchShiftedPlayback(this.getCurrentTimeMs());
    } else if (this.mode === 'local' && this.shouldUseWebAudioGaplessLoop()) {
      this.startWebAudioGaplessLoop(this.getCurrentTimeMs());
    } else if (this.mode === 'local' && this.localAudio) {
      this.localAudio.playbackRate = this.playbackRate;
      (this.localAudio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      if (this.standbyAudio && this.loopA !== null) {
        this.standbyAudio.playbackRate = this.playbackRate;
        try {
          this.standbyAudio.currentTime = this.loopA / 1000;
        } catch {
          // ignore
        }
      }
      if (this.rafId === null) this.startClockLoop();
      void this.localAudio.play();
    }
    const nowMs = this.getCurrentTimeMs();
    this.lastEmittedMs = nowMs;
    this.callbacks.onTimeUpdate(nowMs, this.durationMs);
  }

  public pause(): void {
    this.pendingPlayOnLoad = false;
    this.lastPollPerfMs = performance.now();
    if (this.pitchActive) {
      const posMs = this.getCurrentTimeMs();
      this.stopPitchShiftedPlayback(false, posMs);
      this.isPlaying = false;
      this.lastEmittedMs = posMs;
      this.callbacks.onTimeUpdate(posMs, this.durationMs);
      this.callbacks.onPlayStateChange(false);
      return;
    }
    if (this.waSource) {
      const posMs = this.getCurrentTimeMs();
      this.stopWebAudioLoop(false, posMs);
      this.isPlaying = false;
      this.lastEmittedMs = posMs;
      this.callbacks.onTimeUpdate(posMs, this.durationMs);
      this.callbacks.onPlayStateChange(false);
      return;
    }
    if (this.mode === 'youtube' && this.ytPlayer) {
      this.ytPlayer.pauseVideo();
      try {
        this.lastPolledYtMs = (this.ytPlayer.getCurrentTime() || 0) * 1000;
      } catch {
        // ignore
      }
    } else if (this.mode === 'local' && this.localAudio) {
      this.localAudio.pause();
    }
    const nowMs = this.getCurrentTimeMs();
    this.lastEmittedMs = nowMs;
    this.callbacks.onTimeUpdate(nowMs, this.durationMs);
  }

  public togglePlayPause(): void {
    if (this.isCurrentlyPlaying()) this.pause();
    else this.play();
  }

  public seekToMs(ms: number): void {
    const clamped = Math.max(0, this.durationMs > 0 ? Math.min(this.durationMs, ms) : ms);
    this.lastPolledYtMs = clamped;
    this.lastPollPerfMs = performance.now();
    this.lastEmittedMs = clamped;

    if (this.pitchActive && this.pitchShifter && this.decodedBuffer) {
      this.pitchShifter.seekSample((clamped / 1000) * this.decodedBuffer.sampleRate);
      if (this.localAudio) {
        try {
          this.localAudio.currentTime = clamped / 1000;
        } catch {
          // ignore
        }
      }
      this.callbacks.onTimeUpdate(clamped, this.durationMs);
      return;
    }

    if (this.waSource) {
      this.startWebAudioGaplessLoop(clamped);
      this.callbacks.onTimeUpdate(clamped, this.durationMs);
      return;
    }

    if (this.mode === 'youtube' && this.ytPlayer) {
      this.ytPlayer.seekTo(clamped / 1000, true);
    } else if (this.mode === 'local' && this.localAudio) {
      this.pendingSeekTargetMs = clamped;
      this.pendingSeekDeadlineMs = performance.now() + 450;
      this.localAudio.currentTime = clamped / 1000;
    }
    this.callbacks.onTimeUpdate(clamped, this.durationMs);
  }

  public rewindMs(deltaMs: number): void {
    this.seekToMs(Math.max(0, this.getCurrentTimeMs() - deltaMs));
  }

  public setPlaybackRate(rate: number): void {
    this.playbackRate = Math.max(0.25, Math.min(2.0, rate));
    if (this.mode === 'youtube' && this.ytPlayer) {
      try {
        this.ytPlayer.setPlaybackRate(this.playbackRate);
      } catch {
        // ignore unsupported rate
      }
    } else if (this.mode === 'local') {
      if (this.pitchActive && this.pitchShifter && this.decodedBuffer && this.waCtx) {
        const rateScale = this.decodedBuffer.sampleRate / this.waCtx.sampleRate;
        this.pitchShifter.setPlaybackRate(this.playbackRate * rateScale);
      } else if (this.waSource && !this.shouldUseWebAudioGaplessLoop()) {
        // Switching from 1.0x gapless Web Audio to pitch-preserved variable speed
        this.stopWebAudioLoop(true);
      } else if (!this.waSource && this.isPlaying && this.shouldUseWebAudioGaplessLoop()) {
        this.startWebAudioGaplessLoop(this.getCurrentTimeMs());
      } else if (this.localAudio) {
        this.localAudio.playbackRate = this.playbackRate;
      }
      if (this.standbyAudio) {
        this.standbyAudio.playbackRate = this.playbackRate;
      }
    }
  }

  public getCurrentTimeMs(): number {
    if (this.pitchActive && this.pitchShifter) {
      return this.pitchShifter.getCurrentTimeMs();
    }
    if (this.waSource && this.waCtx) {
      const elapsed = Math.max(0, this.waCtx.currentTime - this.waStartCtxTime);
      const posSec = this.waStartOffsetSec + elapsed;
      const loopLen = this.waLoopEndSec - this.waLoopStartSec;
      if (loopLen > 0.05 && posSec >= this.waLoopEndSec) {
        const wrapped =
          this.waLoopStartSec + ((posSec - this.waLoopStartSec) % loopLen);
        return wrapped * 1000;
      }
      return posSec * 1000;
    }
    if (this.mode === 'local' && this.localAudio) {
      if (
        this.pendingSeekTargetMs !== null &&
        this.localAudio.seeking &&
        performance.now() < this.pendingSeekDeadlineMs
      ) {
        return this.pendingSeekTargetMs;
      }
      return (this.localAudio.currentTime || 0) * 1000;
    }
    if (this.mode === 'youtube' && this.ytPlayer) {
      try {
        const polled = (this.ytPlayer.getCurrentTime() || 0) * 1000;
        const now = performance.now();
        if (!this.isPlaying) {
          this.lastPolledYtMs = polled;
          this.lastPollPerfMs = now;
          return polled;
        }
        if (Math.abs(polled - this.lastPolledYtMs) > 5) {
          this.lastPolledYtMs = polled;
          this.lastPollPerfMs = now;
          return polled;
        }
        // Cap interpolation delta to 350ms so resuming from pause can NEVER teleport ahead
        const dt = Math.min(350, Math.max(0, now - this.lastPollPerfMs));
        const interp = this.lastPolledYtMs + dt * this.playbackRate;
        return Math.min(this.durationMs || interp, interp);
      } catch {
        return this.lastEmittedMs;
      }
    }
    return 0;
  }

  private triggerSeamlessLoopWrap(): void {
    if (this.loopA === null || this.loopB === null) return;
    const nowPerf = performance.now();
    if (nowPerf - this.lastLoopTriggerPerfMs < 140) return;
    this.lastLoopTriggerPerfMs = nowPerf;

    // Dual-deck pre-cued swap for variable-speed local audio (zero seek stutter!)
    if (this.mode === 'local' && this.localAudio && this.standbyAudio) {
      const outgoing = this.localAudio;
      const incoming = this.standbyAudio;
      this.localAudio = incoming;
      this.standbyAudio = outgoing;

      incoming.playbackRate = this.playbackRate;
      (incoming as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      if (Math.abs((incoming.currentTime || 0) * 1000 - this.loopA) > 45) {
        incoming.currentTime = this.loopA / 1000;
      }
      void incoming.play();
      outgoing.pause();
      try {
        outgoing.currentTime = this.loopA / 1000;
      } catch {
        // ignore
      }
      this.lastEmittedMs = this.loopA;
      this.callbacks.onTimeUpdate(this.loopA, this.durationMs);
      return;
    }

    this.seekToMs(this.loopA);
  }

  private startClockLoop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.loopTimerId !== null) clearInterval(this.loopTimerId);

    // High-frequency 8ms boundary watcher for variable-speed dual-deck loop handoff
    this.loopTimerId = setInterval(() => {
      if (this.waSource || this.pitchActive || !this.hasActiveLoop() || this.loopB === null) return;
      const activePlaying =
        this.mode === 'local' && this.localAudio ? !this.localAudio.paused : this.isPlaying;
      if (!activePlaying) return;
      const t = this.getCurrentTimeMs();
      const leadMs = this.mode === 'local' && this.standbyAudio ? 18 : 0;
      if (t >= this.loopB - leadMs) {
        this.triggerSeamlessLoopWrap();
      }
    }, 8);

    const tick = () => {
      const t = this.getCurrentTimeMs();
      const activePlaying = this.isCurrentlyPlaying();
      if (this.mode === 'youtube' && this.ytPlayer) {
        try {
          const d = (this.ytPlayer.getDuration() || 0) * 1000;
          if (d > 0) this.durationMs = d;
        } catch {
          // ignore
        }
      }

      // Enforce A-B Loop seamlessly (Web Audio & WSOLA loop natively at sample accuracy!)
      if (
        !this.waSource &&
        !this.pitchActive &&
        activePlaying &&
        this.hasActiveLoop() &&
        this.loopB !== null &&
        t >= this.loopB - (this.mode === 'local' && this.standbyAudio ? 18 : 0)
      ) {
        this.triggerSeamlessLoopWrap();
      } else if (Math.abs(t - this.lastEmittedMs) >= 16 || activePlaying) {
        this.lastEmittedMs = t;
        this.callbacks.onTimeUpdate(t, this.durationMs);
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopLocal(): void {
    this.stopPitchNodeOnly();
    this.stopWebAudioNodeOnly();
    this.decodedBuffer = null;
    if (this.localAudio) {
      this.localAudio.pause();
      this.localAudio.src = '';
      this.localAudio = null;
    }
    if (this.standbyAudio) {
      this.standbyAudio.pause();
      this.standbyAudio.src = '';
      this.standbyAudio = null;
    }
    if (this.localObjectUrl) {
      URL.revokeObjectURL(this.localObjectUrl);
      this.localObjectUrl = null;
    }
  }

  private destroyYouTube(): void {
    if (this.ytPlayer) {
      try {
        this.ytPlayer.destroy();
      } catch {
        // ignore
      }
      this.ytPlayer = null;
    }
  }

  public getLoadedSourceKey(): string | null {
    return this.loadedSourceKey;
  }

  public setLoadedSourceKey(key: string | null): void {
    this.loadedSourceKey = key;
  }

  public unload(): void {
    this.loadGeneration += 1;
    this.decodingInProgress = false;
    this.pendingPlayOnLoad = false;
    this.loadedSourceKey = null;
    this.isPlaying = false;
    this.durationMs = 0;
    this.lastEmittedMs = 0;
    this.lastPolledYtMs = 0;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.loopTimerId !== null) {
      clearInterval(this.loopTimerId);
      this.loopTimerId = null;
    }
    this.stopLocal();
    this.destroyYouTube();
  }

  public dispose(): void {
    this.unload();
  }
}
