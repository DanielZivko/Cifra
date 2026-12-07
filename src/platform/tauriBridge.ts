import { invoke } from '@tauri-apps/api/core';

export function isTauriDesktop(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>)
  );
}

export function isNativeMacApp(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as Record<string, unknown>).__CIFRA_NATIVE_MAC__)
  );
}

export interface NativeCacheDownloadResult {
  ok: boolean;
  cached: boolean;
  filename: string;
  sizeBytes: number;
  audioUrl: string;
}

export async function invokeDownloadYouTubeMp3(
  videoId: string,
): Promise<NativeCacheDownloadResult> {
  return invoke<NativeCacheDownloadResult>('download_youtube_mp3', { videoId });
}

export async function invokeFetchOembedJson(url: string): Promise<string> {
  return invoke<string>('fetch_oembed_json', { url });
}

export async function invokeSaveExportFile(
  filename: string,
  bytes: Uint8Array,
): Promise<{ path: string; filename: string }> {
  return invoke<{ path: string; filename: string }>('save_export_file', {
    filename,
    bytes: Array.from(bytes),
  });
}

export async function invokeInstallAppUpdate(
  downloadUrl: string,
  filename: string,
): Promise<string> {
  return invoke<string>('install_app_update', { downloadUrl, filename });
}

export interface NativeOAuthLoopbackResult {
  code?: string;
  state?: string;
  redirectUri?: string;
  error?: string;
}

export async function invokeStartGoogleOAuthLoopback(
  authUrlTemplate: string,
  state: string,
): Promise<NativeOAuthLoopbackResult> {
  return invoke<NativeOAuthLoopbackResult>('start_google_oauth_loopback', {
    authUrlTemplate,
    state,
  });
}
