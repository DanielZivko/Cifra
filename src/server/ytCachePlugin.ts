import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import ffmpegStatic from 'ffmpeg-static';

const CACHE_DIR = path.join(os.tmpdir(), 'cifra-audio-cache');
const MAX_CACHE_AGE_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const MAX_CACHE_FILES = 40;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const inFlight = new Map<string, Promise<{ filename: string; sizeBytes: number }>>();

function findExecutable(candidates: Array<string | null | undefined>): string | null {
  for (const c of candidates) {
    if (!c) continue;
    try {
      if (fs.existsSync(c)) {
        fs.accessSync(c, fs.constants.X_OK);
        return c;
      }
    } catch {
      // keep checking
    }
  }
  return null;
}

function resolveYtDlp(): string | null {
  const home = os.homedir();
  const pathDirs = (process.env.PATH || '').split(path.delimiter);
  const fromPath = pathDirs.map((d) => path.join(d, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'));
  return findExecutable([
    path.join(home, '.local/share/youtube-mp3/yt-dlp'),
    '/opt/homebrew/bin/yt-dlp',
    '/usr/local/bin/yt-dlp',
    path.join(home, '.local/bin/yt-dlp'),
    ...fromPath,
  ]);
}

function resolveFfmpeg(): string | null {
  const home = os.homedir();
  const pathDirs = (process.env.PATH || '').split(path.delimiter);
  const fromPath = pathDirs.map((d) => path.join(d, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));
  return findExecutable([
    typeof ffmpegStatic === 'string' ? ffmpegStatic : null,
    path.join(home, '.local/share/youtube-mp3/ffmpeg'),
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    ...fromPath,
  ]);
}

function ensureCacheDir(): void {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function cleanupOldCache(): void {
  try {
    ensureCacheDir();
    const files = fs
      .readdirSync(CACHE_DIR)
      .filter((f) => /\.(mp3|m4a|webm|opus)$/i.test(f))
      .map((name) => {
        const full = path.join(CACHE_DIR, name);
        const st = fs.statSync(full);
        return { name, full, mtimeMs: st.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const now = Date.now();
    files.forEach((file, idx) => {
      if (idx >= MAX_CACHE_FILES || now - file.mtimeMs > MAX_CACHE_AGE_MS) {
        try {
          fs.unlinkSync(file.full);
        } catch {
          // ignore
        }
      }
    });
  } catch {
    // ignore
  }
}

function findCachedAudioFile(
  videoId: string,
  dir: string = CACHE_DIR,
): { filename: string; sizeBytes: number } | null {
  fs.mkdirSync(dir, { recursive: true });
  for (const ext of ['mp3', 'm4a', 'webm', 'opus']) {
    const filename = `${videoId}.${ext}`;
    const full = path.join(dir, filename);
    if (fs.existsSync(full)) {
      const st = fs.statSync(full);
      if (st.size > 4096) {
        // Touch mtime for LRU freshness when reading from main cache
        if (dir === CACHE_DIR) {
          try {
            const now = new Date();
            fs.utimesSync(full, now, now);
          } catch {
            // ignore
          }
        }
        return { filename, sizeBytes: st.size };
      }
    }
  }
  return null;
}

async function downloadYouTubeToCache(
  videoId: string,
): Promise<{ filename: string; sizeBytes: number; cached: boolean }> {
  const existing = findCachedAudioFile(videoId);
  if (existing) {
    return { ...existing, cached: true };
  }

  const pending = inFlight.get(videoId);
  if (pending) {
    const res = await pending;
    return { ...res, cached: true };
  }

  const job = (async () => {
    ensureCacheDir();
    cleanupOldCache();

    const ytDlp = resolveYtDlp();
    if (!ytDlp) {
      throw new Error('yt-dlp não encontrado no sistema.');
    }

    const ffmpeg = resolveFfmpeg();
    const jsRuntimeArg = (() => {
      const home = os.homedir();
      const deno = findExecutable([
        path.join(home, '.deno/bin/deno'),
        '/opt/homebrew/bin/deno',
        '/usr/local/bin/deno',
      ]);
      if (deno) return `deno:${deno}`;
      const nodeBin = findExecutable([
        process.execPath,
        '/opt/homebrew/bin/node',
        '/usr/local/bin/node',
      ]);
      return nodeBin ? `node:${nodeBin}` : null;
    })();
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
    // Stage download & ffmpeg transcode in an isolated folder and rename atomically into CACHE_DIR
    // ONLY after yt-dlp finishes completely (prevents serving/uploading partial MP3s).
    const stagingDir = path.join(
      CACHE_DIR,
      '.staging',
      `${videoId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
    fs.mkdirSync(stagingDir, { recursive: true });
    const outputTemplate = path.join(stagingDir, `${videoId}.%(ext)s`);

    const hasLocalhostProxy = ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY']
      .some((k) => /127\.0\.0\.1|localhost/i.test(process.env[k] ?? ''));

    const buildEnv = (stripProxy: boolean): NodeJS.ProcessEnv => {
      const env = { ...process.env };
      if (stripProxy) {
        for (const k of [
          'http_proxy',
          'https_proxy',
          'all_proxy',
          'HTTP_PROXY',
          'HTTPS_PROXY',
          'ALL_PROXY',
          'CURL_CA_BUNDLE',
          'SSL_CERT_FILE',
          'REQUESTS_CA_BUNDLE',
        ]) {
          delete env[k];
        }
      }
      return env;
    };

    const runYtDlp = (extraArgs: string[], bypassProxy: boolean) => {
      const baseArgs = [
        '--no-playlist',
        '--no-part',
        '--no-warnings',
        ...(bypassProxy ? ['--proxy', ''] : []),
        ...(jsRuntimeArg ? ['--js-runtimes', jsRuntimeArg] : []),
        ...extraArgs,
      ];
      const args = ffmpeg
        ? [
            ...baseArgs,
            '--ffmpeg-location',
            ffmpeg,
            '-x',
            '--audio-format',
            'mp3',
            '--audio-quality',
            '96K',
            '-o',
            outputTemplate,
            watchUrl,
          ]
        : [
            ...baseArgs,
            '-f',
            'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio',
            '-o',
            outputTemplate,
            watchUrl,
          ];

      return new Promise<void>((resolve, reject) => {
        const child = spawn(ytDlp, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: buildEnv(bypassProxy),
        });
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        const timer = setTimeout(() => {
          child.kill('SIGTERM');
          reject(new Error('Tempo limite excedido ao baixar áudio do YouTube.'));
        }, 120_000);

        child.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else
            reject(
              new Error(
                stderr.trim().split('\n').slice(-2).join(' ') || `yt-dlp falhou (code ${code})`,
              ),
            );
        });
      });
    };

    try {
      // Prefer curl_cffi (--impersonate chrome) so system/proxy CA bundles work reliably;
      // gracefully retry without proxy or without --impersonate when needed.
      try {
        await runYtDlp(['--impersonate', 'chrome'], hasLocalhostProxy);
      } catch (firstErr) {
        const msg = firstErr instanceof Error ? firstErr.message : '';
        if (!hasLocalhostProxy && /proxy|certificate|ssl/i.test(msg)) {
          await runYtDlp(['--impersonate', 'chrome'], true);
        } else if (/impersonate|curl_cffi/i.test(msg)) {
          await runYtDlp([], true);
        } else {
          throw firstErr;
        }
      }

      const staged = findCachedAudioFile(videoId, stagingDir);
      if (!staged) {
        throw new Error('Áudio baixado não encontrado no cache.');
      }
      for (const ext of ['mp3', 'm4a', 'webm', 'opus']) {
        const oldFull = path.join(CACHE_DIR, `${videoId}.${ext}`);
        try {
          if (fs.existsSync(oldFull)) fs.unlinkSync(oldFull);
        } catch {
          // ignore
        }
      }
      fs.renameSync(path.join(stagingDir, staged.filename), path.join(CACHE_DIR, staged.filename));
      return staged;
    } finally {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  })();

  inFlight.set(videoId, job);
  try {
    const out = await job;
    return { ...out, cached: false };
  } finally {
    inFlight.delete(videoId);
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk: Buffer) => {
      data += chunk.toString();
      if (data.length > 32_768) reject(new Error('Payload too large'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function mimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.mp3':
      return 'audio/mpeg';
    case '.m4a':
      return 'audio/mp4';
    case '.webm':
      return 'audio/webm';
    case '.opus':
      return 'audio/ogg';
    default:
      return 'application/octet-stream';
  }
}

function handleAudioRequest(
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
): void {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const pathname = urlObj.pathname;

  if (pathname === '/api/yt-cache/download' && req.method === 'POST') {
    void (async () => {
      try {
        const raw = await readBody(req);
        const body = JSON.parse(raw || '{}') as { videoId?: string };
        const videoId = body.videoId?.trim() ?? '';
        if (!VIDEO_ID_RE.test(videoId)) {
          sendJson(res, 400, { ok: false, error: 'ID de vídeo YouTube inválido.' });
          return;
        }
        const result = await downloadYouTubeToCache(videoId);
        sendJson(res, 200, {
          ok: true,
          cached: result.cached,
          filename: result.filename,
          sizeBytes: result.sizeBytes,
          audioUrl: `/api/yt-cache/file/${encodeURIComponent(result.filename)}`,
        });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Erro ao baixar áudio para cache.',
        });
      }
    })();
    return;
  }

  if (pathname.startsWith('/api/yt-cache/file/') && req.method === 'GET') {
    const filename = path.basename(decodeURIComponent(pathname.slice('/api/yt-cache/file/'.length)));
    if (!/^[a-zA-Z0-9_-]{11}\.(mp3|m4a|webm|opus)$/i.test(filename)) {
      res.writeHead(400);
      res.end('Invalid filename');
      return;
    }
    const videoId = filename.slice(0, 11);
    if (inFlight.has(videoId)) {
      res.writeHead(409);
      res.end('Audio download in progress');
      return;
    }
    const full = path.join(CACHE_DIR, filename);
    if (!fs.existsSync(full)) {
      res.writeHead(404);
      res.end('Not found in cache');
      return;
    }

    const stat = fs.statSync(full);
    const fileSize = stat.size;
    const contentType = mimeForExt(path.extname(filename));
    const rangeHeader = req.headers.range;

    if (rangeHeader) {
      const m = rangeHeader.match(/bytes=(\d*)-(\d*)/);
      const start = m && m[1] ? parseInt(m[1], 10) : 0;
      const end = m && m[2] ? Math.min(fileSize - 1, parseInt(m[2], 10)) : fileSize - 1;
      if (start >= fileSize || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400',
      });
      fs.createReadStream(full, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Accept-Ranges': 'bytes',
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400',
      });
      fs.createReadStream(full).pipe(res);
    }
    return;
  }

  next();
}

export function youtubeAudioCachePlugin(): Plugin {
  return {
    name: 'cifra-youtube-audio-cache',
    configureServer(server) {
      server.middlewares.use(handleAudioRequest);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handleAudioRequest);
    },
  };
}
