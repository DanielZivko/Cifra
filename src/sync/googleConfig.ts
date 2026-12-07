import { Capacitor } from '@capacitor/core';
import { isNativeMacApp, isTauriDesktop } from '../platform/tauriBridge';

export type SyncPlatform = 'macos' | 'windows' | 'ios' | 'android' | 'web';

export const GOOGLE_OAUTH_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/drive.file',
].join(' ');

export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
export const GOOGLE_USERINFO_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/userinfo';
export const GOOGLE_DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
export const GOOGLE_DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

export interface GoogleOAuthConfigOverride {
  desktopClientId?: string;
  desktopClientSecret?: string;
  iosClientId?: string;
  androidClientId?: string;
  webClientId?: string;
}

const OVERRIDE_STORAGE_KEY = 'cifra_google_oauth_config_override_v1';

export function detectSyncPlatform(): SyncPlatform {
  if (isNativeMacApp()) return 'macos';
  if (isTauriDesktop()) return 'windows';
  try {
    const cap = Capacitor.getPlatform();
    if (cap === 'ios') return 'ios';
    if (cap === 'android') return 'android';
  } catch {
    // Ignore in test / non-capacitor environments
  }
  return 'web';
}

export function loadGoogleOAuthOverride(): GoogleOAuthConfigOverride {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(OVERRIDE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as GoogleOAuthConfigOverride;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveGoogleOAuthOverride(override: GoogleOAuthConfigOverride): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const cleaned: GoogleOAuthConfigOverride = {
      desktopClientId: override.desktopClientId?.trim() || undefined,
      desktopClientSecret: override.desktopClientSecret?.trim() || undefined,
      iosClientId: override.iosClientId?.trim() || undefined,
      androidClientId: override.androidClientId?.trim() || undefined,
      webClientId: override.webClientId?.trim() || undefined,
    };
    const hasAny = Object.values(cleaned).some(Boolean);
    if (hasAny) {
      localStorage.setItem(OVERRIDE_STORAGE_KEY, JSON.stringify(cleaned));
    } else {
      localStorage.removeItem(OVERRIDE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export interface PlatformOAuthCredentials {
  platform: SyncPlatform;
  clientId: string;
  /** Desktop OAuth clients require passing client_secret on token exchange (public by RFC 8252) */
  clientSecret?: string;
  configured: boolean;
}

function envStr(key: string): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  return (env?.[key] ?? '').trim();
}

export function getGoogleOAuthCredentials(
  platform: SyncPlatform = detectSyncPlatform(),
): PlatformOAuthCredentials {
  const ov = loadGoogleOAuthOverride();

  if (platform === 'macos' || platform === 'windows') {
    const clientId = ov.desktopClientId || envStr('VITE_GOOGLE_DESKTOP_CLIENT_ID');
    const clientSecret = ov.desktopClientSecret || envStr('VITE_GOOGLE_DESKTOP_CLIENT_SECRET');
    return {
      platform,
      clientId,
      clientSecret: clientSecret || undefined,
      configured: Boolean(clientId),
    };
  }

  if (platform === 'ios') {
    const clientId = ov.iosClientId || envStr('VITE_GOOGLE_IOS_CLIENT_ID');
    return {
      platform,
      clientId,
      configured: Boolean(clientId),
    };
  }

  if (platform === 'android') {
    const clientId = ov.androidClientId || envStr('VITE_GOOGLE_ANDROID_CLIENT_ID');
    return {
      platform,
      clientId,
      configured: Boolean(clientId),
    };
  }

  const clientId =
    ov.webClientId ||
    envStr('VITE_GOOGLE_WEB_CLIENT_ID') ||
    ov.desktopClientId ||
    envStr('VITE_GOOGLE_DESKTOP_CLIENT_ID');
  return {
    platform: 'web',
    clientId,
    configured: Boolean(clientId),
  };
}

/**
 * Derives the Google reversed-client-ID custom URL scheme used on iOS and Android:
 * e.g. "12345-abc.apps.googleusercontent.com" -> "com.googleusercontent.apps.12345-abc:/oauth2redirect"
 */
export function buildMobileRedirectUri(clientId: string): string {
  const trimmed = clientId.trim();
  const suffix = '.apps.googleusercontent.com';
  const prefix = trimmed.endsWith(suffix) ? trimmed.slice(0, -suffix.length) : trimmed;
  return `com.googleusercontent.apps.${prefix}:/oauth2redirect`;
}
