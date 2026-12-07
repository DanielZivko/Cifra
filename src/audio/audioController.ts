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

async function decodeBytesToSampleAccurateWavUrl(rawBytes: ArrayBuffer): Promise<string | null> {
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
    return URL.createObjectURL(wavBlob);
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
  private localObjectUrl: string | null = null;
  private rafId: number | null = null;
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
    this.loopA = loopA;
    this.loopB = loopB;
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
      const url = URL.createObjectURL(file);
      this.attachHtmlAudioElement(url, true);
      return;
    }

    const gen = ++this.loadGeneration;
    this.destroyYouTube();
    this.stopLocal();
    this.mode = 'local';
    this.decodingInProgress = true;
    this.pendingPlayOnLoad = false;

    void (async () => {
      let wavUrl: string | null = null;
      try {
        const bytes = await file.arrayBuffer();
        if (gen !== this.loadGeneration) return;
        wavUrl = await decodeBytesToSampleAccurateWavUrl(bytes);
      } catch {
        wavUrl = null;
      }
      if (gen !== this.loadGeneration) {
        if (wavUrl) URL.revokeObjectURL(wavUrl);
        return;
      }
      this.decodingInProgress = false;
      const finalUrl = wavUrl ?? URL.createObjectURL(file);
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
      let wavUrl: string | null = null;
      try {
        const res = await fetch(url);
        if (res.ok) {
          const bytes = await res.arrayBuffer();
          if (gen !== this.loadGeneration) return;
          wavUrl = await decodeBytesToSampleAccurateWavUrl(bytes);
        }
      } catch {
        wavUrl = null;
      }
      if (gen !== this.loadGeneration) {
        if (wavUrl) URL.revokeObjectURL(wavUrl);
        return;
      }
      this.decodingInProgress = false;
      if (wavUrl) {
        this.attachHtmlAudioElement(wavUrl, true);
      } else {
        this.attachHtmlAudioElement(url, false);
      }
      if (this.pendingPlayOnLoad) {
        this.pendingPlayOnLoad = false;
        this.play();
      }
    })();
  }

  private attachHtmlAudioElement(url: string, isObjectUrl: boolean): void {
    this.destroyYouTube();
    this.stopLocal();
    this.mode = 'local';
    this.lastEmittedMs = 0;
    this.pendingSeekTargetMs = null;

    if (isObjectUrl) {
      this.localObjectUrl = url;
    }
    const audio = new Audio(url);
    audio.preload = 'auto';
    audio.playbackRate = this.playbackRate;
    // Preserve pitch when slowing down for transcription
    (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;

    audio.addEventListener('loadedmetadata', () => {
      this.durationMs = (audio.duration || 0) * 1000;
      this.callbacks.onReady(this.durationMs);
    });
    audio.addEventListener('play', () => {
      this.isPlaying = true;
      audio.playbackRate = this.playbackRate;
      const nowMs = this.getCurrentTimeMs();
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      this.callbacks.onPlayStateChange(true);
    });
    audio.addEventListener('playing', () => {
      this.isPlaying = true;
      this.pendingSeekTargetMs = null;
      audio.playbackRate = this.playbackRate;
      const nowMs = (audio.currentTime || 0) * 1000;
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      this.callbacks.onPlayStateChange(true);
    });
    audio.addEventListener('seeked', () => {
      this.pendingSeekTargetMs = null;
      const nowMs = (audio.currentTime || 0) * 1000;
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
    });
    audio.addEventListener('timeupdate', () => {
      if (this.pendingSeekTargetMs !== null && audio.seeking) return;
      const nowMs = (audio.currentTime || 0) * 1000;
      if (Math.abs(nowMs - this.lastEmittedMs) >= 12) {
        this.lastEmittedMs = nowMs;
        this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      }
    });
    audio.addEventListener('pause', () => {
      this.isPlaying = false;
      const nowMs = this.getCurrentTimeMs();
      this.lastEmittedMs = nowMs;
      this.callbacks.onTimeUpdate(nowMs, this.durationMs);
      this.callbacks.onPlayStateChange(false);
    });
    audio.addEventListener('ended', () => {
      this.isPlaying = false;
      this.pendingSeekTargetMs = null;
      this.callbacks.onPlayStateChange(false);
    });
    audio.addEventListener('error', () => {
      this.callbacks.onError('Não foi possível decodificar o áudio.');
    });

    this.localAudio = audio;
    this.startClockLoop();
  }

  public play(): void {
    if (this.decodingInProgress) {
      this.pendingPlayOnLoad = true;
      return;
    }
    const currentlyPlaying =
      this.mode === 'local' && this.localAudio ? !this.localAudio.paused : this.isPlaying;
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
    } else if (this.mode === 'local' && this.localAudio) {
      this.localAudio.playbackRate = this.playbackRate;
      (this.localAudio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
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
    const currentlyPlaying =
      this.mode === 'local' && this.localAudio ? !this.localAudio.paused : this.isPlaying;
    if (currentlyPlaying) this.pause();
    else this.play();
  }

  public seekToMs(ms: number): void {
    const clamped = Math.max(0, this.durationMs > 0 ? Math.min(this.durationMs, ms) : ms);
    this.lastPolledYtMs = clamped;
    this.lastPollPerfMs = performance.now();
    this.lastEmittedMs = clamped;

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
    } else if (this.mode === 'local' && this.localAudio) {
      this.localAudio.playbackRate = this.playbackRate;
    }
  }

  public getCurrentTimeMs(): number {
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

  private startClockLoop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);

    const tick = () => {
      const t = this.getCurrentTimeMs();
      const activePlaying =
        this.mode === 'local' && this.localAudio ? !this.localAudio.paused : this.isPlaying;
      if (this.mode === 'youtube' && this.ytPlayer) {
        try {
          const d = (this.ytPlayer.getDuration() || 0) * 1000;
          if (d > 0) this.durationMs = d;
        } catch {
          // ignore
        }
      }

      // Enforce A-B Loop seamlessly
      if (
        activePlaying &&
        this.loopA !== null &&
        this.loopB !== null &&
        this.loopB > this.loopA + 200 &&
        t >= this.loopB
      ) {
        this.seekToMs(this.loopA);
      } else if (Math.abs(t - this.lastEmittedMs) >= 16 || activePlaying) {
        this.lastEmittedMs = t;
        this.callbacks.onTimeUpdate(t, this.durationMs);
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopLocal(): void {
    if (this.localAudio) {
      this.localAudio.pause();
      this.localAudio.src = '';
      this.localAudio = null;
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
    this.stopLocal();
    this.destroyYouTube();
  }

  public dispose(): void {
    this.unload();
  }
}
