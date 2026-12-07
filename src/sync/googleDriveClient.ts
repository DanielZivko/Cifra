import {
  GOOGLE_DRIVE_API_BASE,
  GOOGLE_DRIVE_UPLOAD_BASE,
} from './googleConfig';

export const DRIVE_ROOT_FOLDER_NAME = 'Cifra';
export const DRIVE_SONGS_FOLDER_NAME = 'songs';
export const DRIVE_SETLISTS_FOLDER_NAME = 'setlists';
export const DRIVE_MANIFEST_FILENAME = 'sync-manifest.json';

export interface DriveManifestEntry {
  driveFileId: string;
  fileName: string;
  updatedAt: number;
  contentHash: string;
  deletedAt: number | null;
}

export interface DriveSyncManifest {
  schemaVersion: 1;
  updatedAt: number;
  songsFolderId: string;
  setlistsFolderId: string;
  songs: Record<string, DriveManifestEntry>;
  setlists: Record<string, DriveManifestEntry>;
}

export interface DriveFolderLayout {
  rootFolderId: string;
  songsFolderId: string;
  setlistsFolderId: string;
}

export interface DriveSyncStorage {
  ensureFolderLayout(known?: Partial<DriveFolderLayout>): Promise<DriveFolderLayout>;
  readManifest(
    rootFolderId: string,
    knownManifestFileId?: string,
  ): Promise<{ fileId: string; manifest: DriveSyncManifest } | null>;
  writeManifest(
    rootFolderId: string,
    existingFileId: string | undefined,
    manifest: DriveSyncManifest,
  ): Promise<string>;
  upsertJsonFile(
    parentFolderId: string,
    existingFileId: string | undefined,
    fileName: string,
    jsonContent: string,
  ): Promise<{ fileId: string; fileName: string }>;
  downloadJsonFile(fileId: string): Promise<string>;
  trashFile(fileId: string): Promise<void>;
}

export class DriveApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

export function sanitizeDriveFileStem(raw: string, fallback: string): string {
  const cleaned = (raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9 _-]+/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 48);
  return cleaned || fallback;
}

export function buildSongDriveFileName(title: string, id: string): string {
  return `${sanitizeDriveFileStem(title, 'Musica')}__${id}.cifra`;
}

export function buildSetlistDriveFileName(name: string, id: string): string {
  return `${sanitizeDriveFileStem(name, 'Setlist')}__${id}.json`;
}

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));

  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export class GoogleDriveClient implements DriveSyncStorage {
  private getToken: (forceRefresh?: boolean) => Promise<string>;
  private fetchImpl?: typeof fetch;

  constructor(
    getToken: (forceRefresh?: boolean) => Promise<string>,
    fetchImpl?: typeof fetch,
  ) {
    this.getToken = getToken;
    this.fetchImpl = fetchImpl;
  }

  private execFetch(url: string, init: RequestInit): Promise<Response> {
    if (!this.fetchImpl || this.fetchImpl === globalThis.fetch) {
      return globalThis.fetch(url, init);
    }
    return this.fetchImpl(url, init);
  }

  private async request(
    url: string,
    init: RequestInit = {},
    attempt = 0,
    refreshedAuth = false,
  ): Promise<Response> {
    const token = await this.getToken(refreshedAuth);
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const method = (init.method ?? 'GET').toUpperCase();
    if (method === 'GET' && !headers.has('Cache-Control')) {
      headers.set('Cache-Control', 'no-cache, no-store');
    }

    const res = await this.execFetch(url, {
      ...init,
      headers,
      cache: 'no-store',
    });

    if (res.status === 401 && !refreshedAuth) {
      return this.request(url, init, attempt, true);
    }

    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const delayMs = 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 180);
      await new Promise((r) => setTimeout(r, delayMs));
      return this.request(url, init, attempt + 1, refreshedAuth);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new DriveApiError(
        res.status,
        `Erro Google Drive (${res.status})${text ? `: ${text.slice(0, 180)}` : ''}`,
      );
    }

    return res;
  }

  private async fileExistsNotTrashed(fileId: string): Promise<boolean> {
    try {
      const url = `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,trashed`;
      const res = await this.request(url);
      const data = (await res.json()) as { id?: string; trashed?: boolean };
      return Boolean(data.id && !data.trashed);
    } catch (err) {
      if (err instanceof DriveApiError && (err.status === 404 || err.status === 403)) {
        return false;
      }
      throw err;
    }
  }

  private async findFolder(name: string, parentId?: string): Promise<string | null> {
    const qParts = [
      `name = '${escapeDriveQueryValue(name)}'`,
      `mimeType = 'application/vnd.google-apps.folder'`,
      `trashed = false`,
      parentId ? `'${escapeDriveQueryValue(parentId)}' in parents` : `'root' in parents`,
    ];
    const params = new URLSearchParams({
      q: qParts.join(' and '),
      spaces: 'drive',
      fields: 'files(id,name,createdTime)',
      orderBy: 'createdTime asc',
      pageSize: '5',
    });
    const res = await this.request(`${GOOGLE_DRIVE_API_BASE}/files?${params.toString()}`);
    const data = (await res.json()) as { files?: Array<{ id: string }> };
    return data.files?.[0]?.id ?? null;
  }

  private async createFolder(name: string, parentId?: string): Promise<string> {
    const metadata: Record<string, unknown> = {
      name,
      mimeType: 'application/vnd.google-apps.folder',
    };
    if (parentId) {
      metadata.parents = [parentId];
    }
    const res = await this.request(`${GOOGLE_DRIVE_API_BASE}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(metadata),
    });
    const data = (await res.json()) as { id?: string };
    if (!data.id) {
      throw new DriveApiError(500, `Google Drive não retornou ID ao criar pasta "${name}".`);
    }
    return data.id;
  }

  private async ensureFolder(
    name: string,
    parentId?: string,
    knownId?: string,
  ): Promise<string> {
    if (knownId && (await this.fileExistsNotTrashed(knownId))) {
      return knownId;
    }
    const found = await this.findFolder(name, parentId);
    if (found) return found;
    return this.createFolder(name, parentId);
  }

  async ensureFolderLayout(known?: Partial<DriveFolderLayout>): Promise<DriveFolderLayout> {
    const rootFolderId = await this.ensureFolder(
      DRIVE_ROOT_FOLDER_NAME,
      undefined,
      known?.rootFolderId,
    );
    const [songsFolderId, setlistsFolderId] = await Promise.all([
      this.ensureFolder(DRIVE_SONGS_FOLDER_NAME, rootFolderId, known?.songsFolderId),
      this.ensureFolder(DRIVE_SETLISTS_FOLDER_NAME, rootFolderId, known?.setlistsFolderId),
    ]);
    return { rootFolderId, songsFolderId, setlistsFolderId };
  }

  private async findFileInFolder(name: string, parentId: string): Promise<string | null> {
    const q = [
      `name = '${escapeDriveQueryValue(name)}'`,
      `'${escapeDriveQueryValue(parentId)}' in parents`,
      `trashed = false`,
    ].join(' and ');
    const params = new URLSearchParams({
      q,
      spaces: 'drive',
      fields: 'files(id,name,modifiedTime)',
      orderBy: 'modifiedTime desc',
      pageSize: '5',
    });
    const res = await this.request(`${GOOGLE_DRIVE_API_BASE}/files?${params.toString()}`);
    const data = (await res.json()) as { files?: Array<{ id: string }> };
    return data.files?.[0]?.id ?? null;
  }

  async readManifest(
    rootFolderId: string,
    knownManifestFileId?: string,
  ): Promise<{ fileId: string; manifest: DriveSyncManifest } | null> {
    let fileId: string | null = knownManifestFileId ?? null;
    if (fileId && !(await this.fileExistsNotTrashed(fileId))) {
      fileId = null;
    }
    if (!fileId) {
      fileId = await this.findFileInFolder(DRIVE_MANIFEST_FILENAME, rootFolderId);
    }
    if (!fileId) return null;

    const raw = await this.downloadJsonFile(fileId);
    const parsed = JSON.parse(raw) as Partial<DriveSyncManifest>;
    if (!parsed || typeof parsed !== 'object') return null;

    return {
      fileId,
      manifest: {
        schemaVersion: 1,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        songsFolderId: parsed.songsFolderId ?? '',
        setlistsFolderId: parsed.setlistsFolderId ?? '',
        songs: parsed.songs ?? {},
        setlists: parsed.setlists ?? {},
      },
    };
  }

  async writeManifest(
    rootFolderId: string,
    existingFileId: string | undefined,
    manifest: DriveSyncManifest,
  ): Promise<string> {
    const res = await this.upsertJsonFile(
      rootFolderId,
      existingFileId,
      DRIVE_MANIFEST_FILENAME,
      JSON.stringify(manifest, null, 2),
    );
    return res.fileId;
  }

  async upsertJsonFile(
    parentFolderId: string,
    existingFileId: string | undefined,
    fileName: string,
    jsonContent: string,
  ): Promise<{ fileId: string; fileName: string }> {
    const boundary = `cifra_sync_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    const sendMultipart = async (
      method: 'POST' | 'PATCH',
      url: string,
      metadata: Record<string, unknown>,
    ): Promise<{ fileId: string; fileName: string }> => {
      const body = [
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        JSON.stringify(metadata),
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        jsonContent,
        `--${boundary}--`,
      ].join('\r\n');

      const res = await this.request(url, {
        method,
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      });
      const data = (await res.json()) as { id?: string; name?: string };
      if (!data.id) {
        throw new DriveApiError(500, `Google Drive não retornou ID ao salvar "${fileName}".`);
      }
      return { fileId: data.id, fileName: data.name ?? fileName };
    };

    if (existingFileId) {
      try {
        return await sendMultipart(
          'PATCH',
          `${GOOGLE_DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name`,
          { name: fileName, trashed: false },
        );
      } catch (err) {
        // If remote file was deleted permanently, fall back cleanly to creating a new file
        if (!(err instanceof DriveApiError && err.status === 404)) {
          throw err;
        }
      }
    }

    return sendMultipart(
      'POST',
      `${GOOGLE_DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name`,
      {
        name: fileName,
        parents: [parentFolderId],
        mimeType: 'application/json',
      },
    );
  }

  async downloadJsonFile(fileId: string): Promise<string> {
    const res = await this.request(
      `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
    );
    return res.text();
  }

  async trashFile(fileId: string): Promise<void> {
    try {
      await this.request(
        `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,trashed`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json; charset=UTF-8' },
          body: JSON.stringify({ trashed: true }),
        },
      );
    } catch (err) {
      if (err instanceof DriveApiError && err.status === 404) {
        return; // Already gone
      }
      throw err;
    }
  }
}
