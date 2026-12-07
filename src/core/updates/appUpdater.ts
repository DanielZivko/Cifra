import { invokeInstallAppUpdate, isNativeMacApp, isTauriDesktop } from '../../platform/tauriBridge';

declare const __APP_VERSION__: string | undefined;

export const GITHUB_REPO = 'DanielZivko/Cifra';
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`;
export const GITHUB_LATEST_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

export const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '1.0.0';

export type AppPlatform = 'macos' | 'windows' | 'android' | 'ios' | 'web';

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubLatestRelease {
  tag_name: string;
  name?: string;
  body?: string;
  html_url?: string;
  assets?: GitHubReleaseAsset[];
}

export interface UpdateCheckResult {
  platform: AppPlatform;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes?: string;
  assetName?: string;
  downloadUrl?: string;
  assetSizeBytes?: number;
}

export function detectAppPlatform(): AppPlatform {
  if (typeof window === 'undefined') return 'web';
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  const capPlatform = cap?.getPlatform?.();
  if (capPlatform === 'android') return 'android';
  if (capPlatform === 'ios') return 'ios';
  if (isNativeMacApp()) return 'macos';

  const ua = navigator.userAgent || '';
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  if (/windows|win32|win64/i.test(ua)) return 'windows';
  if (/macintosh|mac os x/i.test(ua)) return 'macos';
  return 'web';
}

export function platformDisplayName(platform: AppPlatform): string {
  switch (platform) {
    case 'macos':
      return 'macOS';
    case 'windows':
      return 'Windows';
    case 'android':
      return 'Android';
    case 'ios':
      return 'iOS';
    default:
      return 'Web';
  }
}

export function normalizeVersion(v: string): string {
  return v.trim().replace(/^v/i, '');
}

/**
 * Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = normalizeVersion(a)
    .split('-')[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = normalizeVersion(b)
    .split('-')[0]
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da - db;
  }
  return 0;
}

export function matchAssetForPlatform(
  assets: GitHubReleaseAsset[],
  platform: AppPlatform,
): GitHubReleaseAsset | undefined {
  if (!assets || assets.length === 0) return undefined;
  const byPattern = (re: RegExp) => assets.find((a) => re.test(a.name));

  switch (platform) {
    case 'macos':
      return (
        byPattern(/macos.*\.zip$/i) ??
        byPattern(/\.dmg$/i) ??
        byPattern(/mac.*\.zip$/i) ??
        byPattern(/darwin.*\.zip$/i)
      );
    case 'windows':
      return (
        byPattern(/windows.*setup.*\.exe$/i) ??
        byPattern(/\.exe$/i) ??
        byPattern(/\.msi$/i) ??
        byPattern(/windows.*\.zip$/i)
      );
    case 'android':
      return byPattern(/\.apk$/i) ?? byPattern(/\.aab$/i);
    case 'ios':
      return byPattern(/\.ipa$/i) ?? byPattern(/ios.*\.zip$/i);
    default:
      return undefined;
  }
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  const platform = detectAppPlatform();
  const url = isNativeMacApp() ? '/api/app-update/check' : GITHUB_LATEST_API;
  const headers: Record<string, string> = isNativeMacApp()
    ? {}
    : { Accept: 'application/vnd.github+json' };

  const res = await fetch(url, { headers });
  if (res.status === 404) {
    return {
      platform,
      currentVersion: APP_VERSION,
      latestVersion: APP_VERSION,
      hasUpdate: false,
      releaseUrl: GITHUB_RELEASES_PAGE,
    };
  }
  if (!res.ok) {
    throw new Error(`Não foi possível consultar o GitHub (HTTP ${res.status}).`);
  }

  const release = (await res.json()) as GitHubLatestRelease;
  const latestVersion = normalizeVersion(release.tag_name || APP_VERSION);
  const hasUpdate = compareSemver(latestVersion, APP_VERSION) > 0;
  const asset = matchAssetForPlatform(release.assets ?? [], platform);

  return {
    platform,
    currentVersion: APP_VERSION,
    latestVersion,
    hasUpdate,
    releaseUrl: release.html_url || GITHUB_RELEASES_PAGE,
    releaseNotes: release.body?.trim() || undefined,
    assetName: asset?.name,
    downloadUrl: asset?.browser_download_url,
    assetSizeBytes: asset?.size,
  };
}

export async function installAppUpdate(
  info: UpdateCheckResult,
): Promise<{ installed: boolean; message: string }> {
  const targetUrl = info.downloadUrl || info.releaseUrl;

  if (isNativeMacApp() && info.downloadUrl) {
    const res = await fetch('/api/app-update/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        downloadUrl: info.downloadUrl,
        filename: info.assetName ?? 'Cifra-macOS.zip',
      }),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
    if (!res.ok || !data.ok) {
      throw new Error(data.error ?? `Falha ao instalar atualização (HTTP ${res.status}).`);
    }
    return {
      installed: true,
      message: data.message ?? 'Atualização instalada! Reiniciando o Cifra...',
    };
  }

  if (isTauriDesktop() && info.downloadUrl) {
    const msg = await invokeInstallAppUpdate(
      info.downloadUrl,
      info.assetName ?? 'Cifra-Update.exe',
    );
    return { installed: true, message: msg || 'Instalador iniciado!' };
  }

  // Android (.apk), iOS (.ipa / release), or Web: trigger direct download / open release asset
  const a = document.createElement('a');
  a.href = targetUrl;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  if (info.downloadUrl && info.assetName) {
    a.download = info.assetName;
  }
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  return {
    installed: false,
    message:
      info.platform === 'android'
        ? 'Download do APK iniciado — toque no arquivo baixado para instalar.'
        : 'Download iniciado pelo GitHub Releases.',
  };
}
