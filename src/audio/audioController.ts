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
  setVolume?(volume: number): void;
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

async function decodeBytesToAudioBuffer(
  rawBytes: ArrayBuffer,
  ctx: AudioContext | null,
): Promise<AudioBuffer | null> {
  if (!ctx) return null;
  try {
    // Copy buffer so decodeAudioData can safely detach it
    const decoded = await ctx.decodeAudioData(rawBytes.slice(0));
    // Skip in-memory buffer playback for ultra-long (>25 min) recordings to keep RAM modest
    if (decoded.duration > 1500) return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Unified Audio Controller bridging Pure Web Audio API playback (AudioBufferSourceNode at 1.0x/0st
 * + WsolaPitchShifter for variable speed / pitch transposition), Local HTML5 fallback (>25min),
 * and YouTube IFrame API.
 *
 * Why Pure Web Audio instead of blob: WAV in HTMLAudioElement?
 * On macOS WKWebView, AVFoundation's WAVEAudioFile::ReadBytes reads blob: URLs over IPC back to
 * WebContent's main thread while holding a MediaToolbox mutex, which deadlocks against
 * RemoteAudioSession::tryToSetActiveInternal sync IPC on play/pause! Pure Web Audio bypasses
 * AVFoundation/MediaToolbox completely while delivering 0.00ms pause/seek/loop precision and
 * cutting RAM in half (no redundant 50MB WAV Blob copy).
 */
export class CifraAudioController {
  private mode: 'none' | 'youtube' | 'local' = 'none';
  private ytPlayer: YTPlayerInstance | null = null;
  private ytContainer: HTMLElement | null = null;
  private localAudio: HTMLAudioElement | null = null;
  private standbyAudio: HTMLAudioElement | null = null;
  private localObjectUrl: string | null = null;
  private decodedBuffer: AudioBuffer | null = null;
  private bufferPosMs = 0;

  // Sample-accurate Web Audio buffer engine (used at 1.0x speed & 0st pitch — native CoreAudio!)
  private waCtx: AudioContext | null = null;
  private waGain: GainNode | null = null;
  private waSource: AudioBufferSourceNode | null = null;
  private waStartCtxTime = 0;
  private waStartOffsetSec = 0;
  private waIsLooping = false;
  private waLoopStartSec = 0;
  private waLoopEndSec = 0;

  // Real-time WSOLA engine (active for pitch transposition AND/OR variable playback speed 0.25x..2x)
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
  private volume = 1.0;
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
  private onMediaNeededForPlay: (() => void) | null = null;

  private loopA: number | null = null;
  private loopB: number | null = null;
  private autoRewindMs = 0;

  constructor(callbacks: AudioCallbacks) {
    this.callbacks = callbacks;
  }

  public attachYouTubeContainer(el: HTMLElement | null): void {
    this.ytContainer = el;
  }

  public setMediaNeededHandler(handler: (() => void) | null): void {
    this.onMediaNeededForPlay = handler;
  }

  public hasMediaLoaded(): boolean {
    return Boolean(this.decodedBuffer || this.localAudio || this.ytPlayer || this.decodingInProgress);
  }

  public setLoop(loopA: number | null, loopB: number | null): void {
    this.loopA = loopA;
    this.loopB = loopB;
    const nextActive = this.hasActiveLoop();

    // Keep active WSOLA loop bounds updated seamlessly
    if (this.pitchActive && this.pitchShifter && this.decodedBuffer) {
      if (nextActive && this.loopA !== null && this.loopB !== null) {
        const sr = this.decodedBuffer.sampleRate;
        this.pitchShifter.setLoopSamples((this.loopA / 1000) * sr, (this.loopB / 1000) * sr);
      } else {
        this.pitchShifter.setLoopSamples(null, null);
      }
      return;
    }

    // Pure Web Audio buffer playback: restart source seamlessly with updated loop bounds
    if (this.mode === 'local' && this.decodedBuffer && this.waSource) {
      this.startWebAudioBufferPlayback(this.getCurrentTimeMs());
      return;
    }

    // Fallback HTMLAudioElement path (ultra-long >25min tracks)
    if (nextActive && this.mode === 'local' && this.localAudio && this.localObjectUrl && !this.standbyAudio) {
      this.standbyAudio = this.createDeckElement(this.localObjectUrl);
    }
    if (nextActive && this.standbyAudio && this.loopA !== null) {
      this.standbyAudio.playbackRate = this.playbackRate;
      try {
        this.standbyAudio.currentTime = this.loopA / 1000;
      } catch {
        // ignore if not loaded yet
      }
    }
    if (this.mode === 'local' && this.isCurrentlyPlaying()) {
      this.syncLoopTimer();
    } else if (!nextActive) {
      this.stopLoopTimer();
    }
  }

  private hasActiveLoop(): boolean {
    return this.loopA !== null && this.loopB !== null && this.loopB > this.loopA + 200;
  }

  private shouldUseWsolaEngine(): boolean {
    return (
      this.mode === 'local' &&
      this.decodedBuffer !== null &&
      (Math.abs(this.pitchSemitones) > 0.001 || Math.abs(this.playbackRate - 1.0) > 0.001)
    );
  }

  private shouldUseWebAudioBuffer(): boolean {
    return (
      this.mode === 'local' &&
      this.decodedBuffer !== null &&
      !this.shouldUseWsolaEngine()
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
      if (!this.shouldUseWsolaEngine()) {
        // Pitch back to 0 and speed is 1.0x -> hand off to native AudioBufferSourceNode
        this.stopPitchShiftedPlayback(wasPlaying, curMs);
      } else {
        const rateScale = this.waCtx ? this.decodedBuffer.sampleRate / this.waCtx.sampleRate : 1;
        const eff = clamped + (Math.abs(rateScale - 1) > 0.001 ? 12 * Math.log2(rateScale) : 0);
        this.pitchShifter.setPitchSemitones(eff);
      }
      return;
    }

    if (wasPlaying && this.shouldUseWsolaEngine()) {
      this.startPitchShiftedPlayback(curMs);
    }
  }

  private isCurrentlyPlaying(): boolean {
    if (this.pitchActive) return true;
    if (this.waSource !== null) return true;
    if (this.mode === 'local' && this.decodedBuffer !== null) return false;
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
    let startMs = Math.max(0, this.durationMs > 0 ? Math.min(this.durationMs, fromMs) : fromMs);
    if (!this.hasActiveLoop() && this.durationMs > 0 && startMs >= this.durationMs - 25) {
      startMs = 0;
    }
    this.bufferPosMs = startMs;
    shifter.seekSample((startMs / 1000) * buf.sampleRate);

    const node = ctx.createScriptProcessor(2048, 0, 2);
    node.onaudioprocess = (ev) => {
      if (!this.pitchActive || this.pitchShifter !== shifter) return;
      const outL = ev.outputBuffer.getChannelData(0);
      const outR =
        ev.outputBuffer.numberOfChannels > 1 ? ev.outputBuffer.getChannelData(1) : outL;
      const res = shifter.renderBlock(outL, outR);
      if (res.finished) {
        this.stopPitchNodeOnly();
        this.stopClockLoop();
        this.isPlaying = false;
        this.bufferPosMs = this.durationMs;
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
    node.connect(this.ensureWebAudioGain(ctx));

    this.pitchShifter = shifter;
    this.pitchNode = node;
    this.pitchActive = true;
    this.isPlaying = true;
    this.callbacks.onPlayStateChange(true);
    this.startClockLoop();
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
    this.bufferPosMs = posMs;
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
      if (this.shouldUseWebAudioBuffer()) {
        this.startWebAudioBufferPlayback(posMs);
      } else if (this.localAudio) {
        this.safePlayAudioElement(this.localAudio);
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
    this.waGain = null;
    return this.waCtx;
  }

  private ensureWebAudioGain(ctx: AudioContext): AudioNode {
    if (this.waGain && this.waCtx === ctx) return this.waGain;
    if (typeof ctx.createGain === 'function') {
      const gain = ctx.createGain();
      gain.gain.value = this.volume;
      gain.connect(ctx.destination);
      this.waGain = gain;
      return gain;
    }
    return ctx.destination;
  }

  public getVolume(): number {
    return this.volume;
  }

  public setVolume(nextVolume: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(nextVolume) ? nextVolume : 1));
    this.volume = clamped;

    if (this.waGain && this.waCtx) {
      try {
        if (typeof this.waGain.gain.setTargetAtTime === 'function') {
          this.waGain.gain.setTargetAtTime(clamped, this.waCtx.currentTime, 0.015);
        } else {
          this.waGain.gain.value = clamped;
        }
      } catch {
        this.waGain.gain.value = clamped;
      }
    }

    if (this.localAudio) {
      this.localAudio.volume = clamped;
    }
    if (this.standbyAudio) {
      this.standbyAudio.volume = clamped;
    }
    if (this.ytPlayer) {
      try {
        this.ytPlayer.setVolume?.(Math.round(clamped * 100));
      } catch {
        // ignore
      }
    }
  }

  /**
   * Native sample-accurate Web Audio playback via AudioBufferSourceNode (1.0x speed, 0st pitch).
   * Handles both normal linear playback and 0.00ms gapless A-B loops directly on CoreAudio
   * without touching HTMLAudioElement / AVFoundation / MediaToolbox!
   */
  private startWebAudioBufferPlayback(fromMs: number): void {
    if (!this.decodedBuffer) return;
    const ctx = this.ensureWebAudioContext();
    if (!ctx) return;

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
    const looping = this.hasActiveLoop() && this.loopA !== null && this.loopB !== null;
    let loopStartSec = 0;
    let loopEndSec = buf.duration;
    let startSec = Math.max(0, Math.min(buf.duration, fromMs / 1000));

    if (looping && this.loopA !== null && this.loopB !== null) {
      loopStartSec = Math.max(0, this.loopA / 1000);
      loopEndSec = Math.min(buf.duration, this.loopB / 1000);
      if (loopEndSec > loopStartSec + 0.05) {
        if (startSec < loopStartSec || startSec >= loopEndSec) {
          startSec = loopStartSec;
        }
      }
    } else if (startSec >= buf.duration - 0.025) {
      startSec = 0;
    }

    const useLoop = looping && loopEndSec > loopStartSec + 0.05;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    if (useLoop) {
      src.loop = true;
      src.loopStart = loopStartSec;
      src.loopEnd = loopEndSec;
    } else {
      src.loop = false;
      src.onended = () => {
        if (this.waSource !== src) return;
        this.waSource = null;
        this.waIsLooping = false;
        this.isPlaying = false;
        this.bufferPosMs = this.durationMs;
        this.lastEmittedMs = this.durationMs;
        this.stopClockLoop();
        this.callbacks.onTimeUpdate(this.durationMs, this.durationMs);
        this.callbacks.onPlayStateChange(false);
      };
    }
    src.connect(this.ensureWebAudioGain(ctx));
    src.start(0, startSec);

    this.waSource = src;
    this.waStartCtxTime = ctx.currentTime;
    this.waStartOffsetSec = startSec;
    this.waIsLooping = useLoop;
    this.waLoopStartSec = loopStartSec;
    this.waLoopEndSec = loopEndSec;
    this.bufferPosMs = startSec * 1000;
    this.isPlaying = true;
    this.callbacks.onPlayStateChange(true);
    this.startClockLoop();
  }

  private stopWebAudioNodeOnly(): void {
    if (this.waSource) {
      const src = this.waSource;
      this.waSource = null;
      this.waIsLooping = false;
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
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
          e.target.setVolume?.(Math.round(this.volume * 100));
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

  private attachDecodedAudioBuffer(buffer: AudioBuffer): void {
    this.destroyYouTube();
    this.stopLocal();
    this.decodedBuffer = buffer;
    this.mode = 'local';
    this.durationMs = (buffer.duration || 0) * 1000;
    this.bufferPosMs = 0;
    this.lastEmittedMs = 0;
    this.pendingSeekTargetMs = null;
    this.callbacks.onReady(this.durationMs);
  }

  public loadLocalFile(file: File, autoPlay = false): void {
    const gen = ++this.loadGeneration;
    this.destroyYouTube();
    this.stopLocal();
    this.mode = 'local';
    this.decodingInProgress = true;
    this.pendingPlayOnLoad = autoPlay;

    void (async () => {
      let decoded: AudioBuffer | null = null;
      try {
        const bytes = await file.arrayBuffer();
        if (gen !== this.loadGeneration) return;
        decoded = await decodeBytesToAudioBuffer(bytes, this.ensureWebAudioContext());
      } catch {
        decoded = null;
      }
      if (gen !== this.loadGeneration) return;
      this.decodingInProgress = false;
      if (decoded) {
        this.attachDecodedAudioBuffer(decoded);
      } else {
        // Fallback only for >25 min files or environments without Web Audio (e.g. jsdom tests)
        this.attachHtmlAudioElement(URL.createObjectURL(file), true);
      }
      if (this.pendingPlayOnLoad) {
        this.pendingPlayOnLoad = false;
        this.play();
      }
    })();
  }

  /**
   * Loads an MP3/audio stream URL (e.g. `/api/yt-cache/file/<id>.mp3`) and decodes it
   * directly into a Web Audio AudioBuffer for 100% sample-accurate, zero-drift playback
   * without touching AVFoundation/MediaToolbox or creating a 50MB WAV Blob!
   */
  public loadAudioUrl(url: string, autoPlay = false): void {
    const gen = ++this.loadGeneration;
    this.destroyYouTube();
    this.stopLocal();
    this.mode = 'local';
    this.decodingInProgress = true;
    this.pendingPlayOnLoad = autoPlay;

    void (async () => {
      let decoded: AudioBuffer | null = null;
      try {
        const res = await fetch(url);
        if (res.ok) {
          const bytes = await res.arrayBuffer();
          if (gen !== this.loadGeneration) return;
          decoded = await decodeBytesToAudioBuffer(bytes, this.ensureWebAudioContext());
        }
      } catch {
        decoded = null;
      }
      if (gen !== this.loadGeneration) return;
      this.decodingInProgress = false;
      if (decoded) {
        this.attachDecodedAudioBuffer(decoded);
      } else {
        // Fallback directly to HTTP URL (never a synthesized blob: WAV!)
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
    audio.volume = this.volume;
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
      this.startClockLoop();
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
      this.startClockLoop();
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
      this.stopClockLoop();
      const nowMs = this.getCurrentTimeMs();
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      this.callbacks.onPlayStateChange(false);
    });
    audio.addEventListener('ended', () => {
      if (audio !== this.localAudio || this.waSource || this.pitchActive) return;
      this.isPlaying = false;
      this.pendingSeekTargetMs = null;
      this.stopClockLoop();
      this.callbacks.onPlayStateChange(false);
    });
    audio.addEventListener('error', () => {
      if (audio !== this.localAudio) return;
      this.isPlaying = false;
      this.stopClockLoop();
      this.callbacks.onError('Não foi possível decodificar o áudio.');
    });

    return audio;
  }

  private safePlayAudioElement(audio: HTMLAudioElement): void {
    try {
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err: unknown) => {
          // Ignore AbortError when pause() is triggered rapidly after play()
          const name = err instanceof Error ? err.name : '';
          if (name === 'AbortError') return;
          if (audio === this.localAudio && !this.waSource && !this.pitchActive) {
            this.isPlaying = false;
            this.stopClockLoop();
            this.callbacks.onPlayStateChange(false);
          }
        });
      }
    } catch {
      if (audio === this.localAudio) {
        this.isPlaying = false;
        this.stopClockLoop();
        this.callbacks.onPlayStateChange(false);
      }
    }
  }

  private teardownDeckElement(audio: HTMLAudioElement): void {
    try {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    } catch {
      // ignore in non-browser test environments
    }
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
    // Lazily allocate standby deck only if an A-B loop is already active (cuts WKWebView RAM/pipeline load in half!)
    this.standbyAudio = isObjectUrl && this.hasActiveLoop() ? this.createDeckElement(url) : null;
  }

  public play(): void {
    if (this.decodingInProgress) {
      this.pendingPlayOnLoad = true;
      return;
    }
    if (!this.hasMediaLoaded() && this.onMediaNeededForPlay) {
      this.onMediaNeededForPlay();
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
      this.ytPlayer.setVolume?.(Math.round(this.volume * 100));
      this.ytPlayer.playVideo();
      this.startClockLoop();
    } else if (this.shouldUseWsolaEngine()) {
      this.startPitchShiftedPlayback(this.getCurrentTimeMs());
    } else if (this.shouldUseWebAudioBuffer()) {
      this.startWebAudioBufferPlayback(this.getCurrentTimeMs());
    } else if (this.mode === 'local' && this.localAudio) {
      this.localAudio.playbackRate = this.playbackRate;
      (this.localAudio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      if (this.hasActiveLoop() && this.localObjectUrl && !this.standbyAudio) {
        this.standbyAudio = this.createDeckElement(this.localObjectUrl);
      }
      if (this.standbyAudio && this.loopA !== null) {
        this.standbyAudio.playbackRate = this.playbackRate;
        try {
          this.standbyAudio.currentTime = this.loopA / 1000;
        } catch {
          // ignore
        }
      }
      this.isPlaying = true;
      this.startClockLoop();
      this.safePlayAudioElement(this.localAudio);
    }
    const nowMs = this.getCurrentTimeMs();
    this.lastEmittedMs = nowMs;
    this.callbacks.onTimeUpdate(nowMs, this.durationMs);
  }

  public pause(): void {
    this.pendingPlayOnLoad = false;
    this.lastPollPerfMs = performance.now();
    this.stopClockLoop();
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
      this.bufferPosMs = posMs;
      this.stopWebAudioNodeOnly();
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
    this.isPlaying = false;
    const nowMs = this.getCurrentTimeMs();
    this.lastEmittedMs = nowMs;
    this.callbacks.onTimeUpdate(nowMs, this.durationMs);
    this.callbacks.onPlayStateChange(false);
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
    this.bufferPosMs = clamped;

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
      this.startWebAudioBufferPlayback(clamped);
      this.callbacks.onTimeUpdate(clamped, this.durationMs);
      return;
    }

    if (this.mode === 'local' && this.decodedBuffer !== null) {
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
    const nextRate = Math.max(0.25, Math.min(2.0, rate));
    if (Math.abs(nextRate - this.playbackRate) < 0.0001) return;
    const wasPlaying = this.isCurrentlyPlaying();
    const curMs = this.getCurrentTimeMs();
    this.playbackRate = nextRate;

    if (this.mode === 'youtube' && this.ytPlayer) {
      try {
        this.ytPlayer.setPlaybackRate(this.playbackRate);
      } catch {
        // ignore unsupported rate
      }
    } else if (this.mode === 'local' && this.decodedBuffer) {
      if (!wasPlaying) return;
      if (this.shouldUseWsolaEngine()) {
        if (this.pitchActive && this.pitchShifter && this.waCtx) {
          const rateScale = this.decodedBuffer.sampleRate / this.waCtx.sampleRate;
          this.pitchShifter.setPlaybackRate(this.playbackRate * rateScale);
        } else {
          // Transition smoothly from 1.0x AudioBufferSourceNode -> WSOLA time-stretching
          this.startPitchShiftedPlayback(curMs);
        }
      } else {
        // Back to 1.0x speed & 0st pitch -> transition smoothly to native AudioBufferSourceNode
        this.startWebAudioBufferPlayback(curMs);
      }
    } else if (this.mode === 'local') {
      if (this.localAudio) {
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
      if (this.waIsLooping) {
        const loopLen = this.waLoopEndSec - this.waLoopStartSec;
        if (loopLen > 0.05 && posSec >= this.waLoopEndSec) {
          const wrapped =
            this.waLoopStartSec + ((posSec - this.waLoopStartSec) % loopLen);
          return wrapped * 1000;
        }
      }
      return Math.min(this.durationMs || posSec * 1000, posSec * 1000);
    }
    if (this.mode === 'local' && this.decodedBuffer !== null) {
      return this.bufferPosMs;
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
      this.safePlayAudioElement(incoming);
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

  private stopLoopTimer(): void {
    if (this.loopTimerId !== null) {
      clearInterval(this.loopTimerId);
      this.loopTimerId = null;
    }
  }

  private syncLoopTimer(): void {
    this.stopLoopTimer();
    if (this.waSource || this.pitchActive || !this.hasActiveLoop() || this.loopB === null) {
      return;
    }
    // High-frequency 8ms boundary watcher ONLY while a variable-speed A-B loop is actively playing
    this.loopTimerId = setInterval(() => {
      if (this.waSource || this.pitchActive || !this.hasActiveLoop() || this.loopB === null) {
        this.stopLoopTimer();
        return;
      }
      const activePlaying =
        this.mode === 'local' && this.localAudio ? !this.localAudio.paused : this.isPlaying;
      if (!activePlaying) {
        this.stopLoopTimer();
        return;
      }
      const t = this.getCurrentTimeMs();
      const leadMs = this.mode === 'local' && this.standbyAudio ? 18 : 0;
      if (t >= this.loopB - leadMs) {
        this.triggerSeamlessLoopWrap();
      }
    }, 8);
  }

  private stopClockLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.stopLoopTimer();
  }

  private startClockLoop(): void {
    this.stopClockLoop();
    this.syncLoopTimer();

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
      } else if (Math.abs(t - this.lastEmittedMs) >= 16) {
        this.lastEmittedMs = t;
        this.callbacks.onTimeUpdate(t, this.durationMs);
      }

      if (!activePlaying) {
        this.rafId = null;
        this.stopLoopTimer();
        return;
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopLocal(): void {
    this.stopPitchNodeOnly();
    this.stopWebAudioNodeOnly();
    this.decodedBuffer = null;
    this.bufferPosMs = 0;
    if (this.localAudio) {
      const el = this.localAudio;
      this.localAudio = null;
      this.teardownDeckElement(el);
    }
    if (this.standbyAudio) {
      const el = this.standbyAudio;
      this.standbyAudio = null;
      this.teardownDeckElement(el);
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
    this.stopClockLoop();
    this.stopLocal();
    this.destroyYouTube();
  }

  public dispose(): void {
    this.unload();
    if (this.waGain) {
      try {
        this.waGain.disconnect();
      } catch {
        // ignore
      }
      this.waGain = null;
    }
    if (this.waCtx && this.waCtx.state !== 'closed') {
      void this.waCtx.close().catch(() => {});
    }
    this.waCtx = null;
  }
}
