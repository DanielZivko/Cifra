import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import {
  GOOGLE_AUTH_ENDPOINT,
  GOOGLE_OAUTH_SCOPES,
  GOOGLE_REVOKE_ENDPOINT,
  GOOGLE_TOKEN_ENDPOINT,
  GOOGLE_USERINFO_ENDPOINT,
  buildMobileRedirectUri,
  detectSyncPlatform,
  getGoogleOAuthCredentials,
  type SyncPlatform,
} from './googleConfig';
import { invokeStartGoogleOAuthLoopback } from '../platform/tauriBridge';

export interface GoogleUserProfile {
  email: string;
  name: string;
  picture?: string;
  sub?: string;
}

export interface GoogleAuthSession {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms when accessToken expires */
  expiresAt: number;
  scope: string;
  platform: SyncPlatform;
  clientId: string;
  user: GoogleUserProfile;
}

const SESSION_STORAGE_KEY = 'cifra_google_auth_session_v1';

let inFlightRefresh: Promise<GoogleAuthSession> | null = null;

const DEFAULT_AUTH_FETCH_TIMEOUT_MS = 15_000;

async function callFetch(
  fetchImpl: typeof fetch | undefined,
  input: RequestInfo | URL,
  init?: RequestInit,
  timeoutMs = DEFAULT_AUTH_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller =
    typeof AbortController !== 'undefined' && !init?.signal && timeoutMs > 0
      ? new AbortController()
      : null;
  let timedOut = false;
  const timer =
    controller !== null
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const finalInit: RequestInit | undefined = controller
    ? { ...init, signal: controller.signal }
    : init;

  try {
    if (!fetchImpl || fetchImpl === globalThis.fetch) {
      return await globalThis.fetch(input, finalInit);
    }
    return await fetchImpl(input, finalInit);
  } catch (err) {
    if (timedOut) {
      throw new Error('Tempo esgotado ao autenticar com o Google. Verifique sua conexão.');
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateRandomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return base64UrlEncode(bytes);
}

export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
}> {
  const codeVerifier = generateRandomToken(48);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(codeVerifier);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return {
      codeVerifier,
      codeChallenge: base64UrlEncode(new Uint8Array(digest)),
    };
  }
  // Fallback (non-crypto test environments)
  return {
    codeVerifier,
    codeChallenge: codeVerifier,
  };
}

export function loadStoredGoogleSession(): GoogleAuthSession | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GoogleAuthSession>;
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.user?.email) {
      return null;
    }
    return parsed as GoogleAuthSession;
  } catch {
    return null;
  }
}

export function saveStoredGoogleSession(session: GoogleAuthSession | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!session) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // Ignore storage errors
  }

  // Also mirror session securely in macOS native Application Support if available
  if (detectSyncPlatform() === 'macos' && typeof fetch === 'function') {
    if (session) {
      void fetch('/api/oauth/google/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(session),
      }).catch(() => {});
    } else {
      void fetch('/api/oauth/google/tokens', { method: 'DELETE' }).catch(() => {});
    }
  }
}

/**
 * On macOS native app, restores persisted session from ~/Library/Application Support/Cifra/google-auth.json
 * if localStorage was cleared or launched on an alternate localhost port.
 */
export async function hydrateStoredGoogleSession(): Promise<GoogleAuthSession | null> {
  const local = loadStoredGoogleSession();
  if (local) return local;
  if (detectSyncPlatform() === 'macos' && typeof fetch === 'function') {
    try {
      const res = await callFetch(undefined, '/api/oauth/google/tokens', { cache: 'no-store' }, 5_000);
      if (res.status === 200) {
        const parsed = (await res.json()) as Partial<GoogleAuthSession>;
        if (parsed && typeof parsed.accessToken === 'string' && parsed.user?.email) {
          const restored = parsed as GoogleAuthSession;
          saveStoredGoogleSession(restored);
          return restored;
        }
      }
    } catch {
      // Ignore offline/missing file errors
    }
  }
  return null;
}

export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  codeChallenge?: string;
  state: string;
  responseType?: 'code' | 'token';
}): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', params.responseType ?? 'code');
  url.searchParams.set('scope', GOOGLE_OAUTH_SCOPES);
  url.searchParams.set('state', params.state);
  if ((params.responseType ?? 'code') === 'code') {
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent select_account');
    if (params.codeChallenge) {
      url.searchParams.set('code_challenge', params.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
    }
  } else {
    url.searchParams.set('prompt', 'select_account');
  }
  return url.toString();
}

interface TokenEndpointResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

export async function exchangeAuthCodeForTokens(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  clientSecret?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scope: string;
}> {
  const body = new URLSearchParams();
  body.set('grant_type', 'authorization_code');
  body.set('code', params.code);
  body.set('code_verifier', params.codeVerifier);
  body.set('redirect_uri', params.redirectUri);
  body.set('client_id', params.clientId);
  if (params.clientSecret) {
    body.set('client_secret', params.clientSecret);
  }

  const res = await callFetch(params.fetchImpl, GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data = (await res.json().catch(() => ({}))) as TokenEndpointResponse;
  if (!res.ok || !data.access_token) {
    throw new Error(
      data.error_description ||
        data.error ||
        `Falha ao trocar código OAuth do Google (HTTP ${res.status}).`,
    );
  }

  const expiresInSec = typeof data.expires_in === 'number' ? data.expires_in : 3600;
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + Math.max(60, expiresInSec - 60) * 1000,
    scope: data.scope ?? GOOGLE_OAUTH_SCOPES,
  };
}

export async function fetchGoogleUserProfile(
  accessToken: string,
  fetchImpl?: typeof fetch,
): Promise<GoogleUserProfile> {
  const res = await callFetch(fetchImpl, GOOGLE_USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Falha ao ler perfil da conta Google (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as {
    email?: string;
    name?: string;
    picture?: string;
    sub?: string;
  };
  if (!data.email) {
    throw new Error('Conta Google sem e-mail retornado.');
  }
  return {
    email: data.email,
    name: data.name || data.email.split('@')[0] || 'Usuário Google',
    picture: data.picture,
    sub: data.sub,
  };
}

export async function refreshGoogleAccessToken(
  session: GoogleAuthSession,
  fetchImpl?: typeof fetch,
): Promise<GoogleAuthSession> {
  if (!session.refreshToken) {
    throw new Error(
      'Sessão Google expirada sem refresh_token. Faça login novamente para continuar sincronizando.',
    );
  }
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    try {
      const creds = getGoogleOAuthCredentials(session.platform);
      const clientId = session.clientId || creds.clientId;
      const body = new URLSearchParams();
      body.set('grant_type', 'refresh_token');
      body.set('refresh_token', session.refreshToken!);
      body.set('client_id', clientId);
      if (creds.clientSecret) {
        body.set('client_secret', creds.clientSecret);
      }

      const res = await callFetch(fetchImpl, GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const data = (await res.json().catch(() => ({}))) as TokenEndpointResponse;
      if (!res.ok || !data.access_token) {
        if (data.error === 'invalid_grant') {
          throw new Error(
            'Acesso à conta Google revogado ou expirado. Clique em "Entrar com Google" novamente.',
          );
        }
        throw new Error(
          data.error_description ||
            data.error ||
            `Erro ao renovar sessão Google (HTTP ${res.status}).`,
        );
      }

      const expiresInSec = typeof data.expires_in === 'number' ? data.expires_in : 3600;
      const updated: GoogleAuthSession = {
        ...session,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || session.refreshToken,
        expiresAt: Date.now() + Math.max(60, expiresInSec - 60) * 1000,
        scope: data.scope ?? session.scope,
      };
      saveStoredGoogleSession(updated);
      return updated;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

export async function getValidGoogleAccessToken(
  session: GoogleAuthSession,
  fetchImpl: typeof fetch = fetch,
): Promise<{ accessToken: string; session: GoogleAuthSession }> {
  // Refresh proactively if within 2 minutes of expiry
  if (Date.now() < session.expiresAt - 120_000) {
    return { accessToken: session.accessToken, session };
  }
  const refreshed = await refreshGoogleAccessToken(session, fetchImpl);
  return { accessToken: refreshed.accessToken, session: refreshed };
}

async function runMacOsLoopbackOAuth(params: {
  clientId: string;
  codeChallenge: string;
  state: string;
}): Promise<{ code: string; redirectUri: string }> {
  const redirectUri = `${window.location.origin}/oauth/google/callback`;
  const authUrl = buildGoogleAuthUrl({
    clientId: params.clientId,
    redirectUri,
    codeChallenge: params.codeChallenge,
    state: params.state,
  });

  const startRes = await fetch('/api/oauth/google/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ authUrl, state: params.state }),
  });
  if (!startRes.ok) {
    throw new Error('Não foi possível abrir o navegador do sistema para o login Google.');
  }

  // Poll the local Swift loopback receiver until callback arrives (up to 3 minutes)
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 450));
    const pollRes = await fetch(
      `/api/oauth/google/result?state=${encodeURIComponent(params.state)}`,
      { cache: 'no-store' },
    );
    if (pollRes.status === 204) continue;
    if (!pollRes.ok) {
      throw new Error(`Erro ao aguardar retorno do login Google (HTTP ${pollRes.status}).`);
    }
    const data = (await pollRes.json()) as {
      code?: string;
      state?: string;
      error?: string;
      errorDescription?: string;
    };
    if (data.error) {
      throw new Error(
        data.error === 'access_denied'
          ? 'Login Google cancelado pelo usuário.'
          : data.errorDescription || `Erro Google OAuth: ${data.error}`,
      );
    }
    if (data.code) {
      if (data.state && data.state !== params.state) {
        throw new Error('Falha de segurança (state OAuth divergente). Tente novamente.');
      }
      return { code: data.code, redirectUri };
    }
  }
  throw new Error('Tempo esgotado aguardando o login Google no navegador.');
}

async function runTauriLoopbackOAuth(params: {
  clientId: string;
  codeChallenge: string;
  state: string;
}): Promise<{ code: string; redirectUri: string }> {
  const placeholder = 'http://127.0.0.1/__PORT__/oauth/google/callback';
  const authUrlTemplate = buildGoogleAuthUrl({
    clientId: params.clientId,
    redirectUri: placeholder,
    codeChallenge: params.codeChallenge,
    state: params.state,
  });

  const res = await invokeStartGoogleOAuthLoopback(authUrlTemplate, params.state);
  if (res.error) {
    throw new Error(
      res.error === 'access_denied'
        ? 'Login Google cancelado pelo usuário.'
        : res.error,
    );
  }
  if (!res.code || !res.redirectUri) {
    throw new Error('Retorno inválido do login Google no desktop.');
  }
  if (res.state && res.state !== params.state) {
    throw new Error('Falha de segurança (state OAuth divergente). Tente novamente.');
  }
  return { code: res.code, redirectUri: res.redirectUri };
}

async function runCapacitorMobileOAuth(params: {
  clientId: string;
  codeChallenge: string;
  state: string;
}): Promise<{ code: string; redirectUri: string }> {
  const redirectUri = buildMobileRedirectUri(params.clientId);
  const authUrl = buildGoogleAuthUrl({
    clientId: params.clientId,
    redirectUri,
    codeChallenge: params.codeChallenge,
    state: params.state,
  });

  return new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
    let settled = false;
    let handle: { remove: () => Promise<void> } | null = null;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      void handle?.remove();
      reject(new Error('Tempo esgotado aguardando o login Google.'));
    }, 180_000);

    void CapApp.addListener('appUrlOpen', (event) => {
      if (settled || !event.url) return;
      if (!event.url.toLowerCase().startsWith(redirectUri.split(':')[0].toLowerCase())) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      void handle?.remove();
      void Browser.close?.().catch(() => {});

      try {
        const parsed = new URL(event.url);
        const error = parsed.searchParams.get('error');
        const code = parsed.searchParams.get('code');
        const retState = parsed.searchParams.get('state');
        if (error) {
          reject(
            new Error(
              error === 'access_denied'
                ? 'Login Google cancelado pelo usuário.'
                : `Erro Google OAuth: ${error}`,
            ),
          );
          return;
        }
        if (retState && retState !== params.state) {
          reject(new Error('Falha de segurança (state OAuth divergente).'));
          return;
        }
        if (!code) {
          reject(new Error('Código OAuth não recebido no retorno do navegador.'));
          return;
        }
        resolve({ code, redirectUri });
      } catch {
        reject(new Error('URL de retorno OAuth inválida.'));
      }
    })
      .then((listenerHandle) => {
        handle = listenerHandle;
        return Browser.open({ url: authUrl, presentationStyle: 'popover' });
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        void handle?.remove();
        reject(err instanceof Error ? err : new Error(String(err)));
      });
  });
}

async function runWebPopupOAuth(params: {
  clientId: string;
  state: string;
}): Promise<{ accessToken: string; expiresAt: number }> {
  const redirectUri = `${window.location.origin}/oauth-callback.html`;
  const authUrl = buildGoogleAuthUrl({
    clientId: params.clientId,
    redirectUri,
    state: params.state,
    responseType: 'token',
  });

  const popup = window.open(
    authUrl,
    'cifra_google_oauth',
    'width=520,height=660,menubar=no,toolbar=no,status=no',
  );
  if (!popup) {
    throw new Error('Popup de login bloqueado pelo navegador. Libere popups para continuar.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      clearInterval(closedCheck);
      clearTimeout(timeout);
    };

    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const d = e.data as {
        type?: string;
        access_token?: string;
        expires_in?: string;
        state?: string;
        error?: string;
        error_description?: string;
      };
      if (!d || d.type !== 'cifra-google-oauth-callback') return;
      if (settled) return;
      settled = true;
      cleanup();

      if (d.error) {
        reject(
          new Error(
            d.error === 'access_denied'
              ? 'Login Google cancelado pelo usuário.'
              : d.error_description || `Erro Google OAuth: ${d.error}`,
          ),
        );
        return;
      }
      if (d.state && d.state !== params.state) {
        reject(new Error('Falha de segurança (state OAuth divergente).'));
        return;
      }
      if (!d.access_token) {
        reject(new Error('Token Google não retornado pelo navegador.'));
        return;
      }
      const expSec = Number(d.expires_in) || 3600;
      resolve({
        accessToken: d.access_token,
        expiresAt: Date.now() + Math.max(60, expSec - 60) * 1000,
      });
    };

    const closedCheck = setInterval(() => {
      if (popup.closed && !settled) {
        settled = true;
        cleanup();
        reject(new Error('Janela de login Google fechada antes de concluir.'));
      }
    }, 500);

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        popup.close();
      } catch {
        // ignore
      }
      reject(new Error('Tempo esgotado aguardando o login Google.'));
    }, 180_000);

    window.addEventListener('message', onMsg);
  });
}

/**
 * Full multi-platform Sign-In with Google (PKCE Authorization Code on macOS/Windows/iOS/Android,
 * popup token flow on Web dev). Returns and persists a ready-to-use GoogleAuthSession.
 */
export async function signInWithGoogle(): Promise<GoogleAuthSession> {
  const platform = detectSyncPlatform();
  const creds = getGoogleOAuthCredentials(platform);

  if (!creds.configured || !creds.clientId) {
    throw new Error(
      'Client ID do Google OAuth ainda não configurado. Clique em "Configurar Google OAuth" para inserir suas credenciais gratuitas do Google Cloud.',
    );
  }

  const state = generateRandomToken(24);

  if (platform === 'web') {
    const tokenRes = await runWebPopupOAuth({ clientId: creds.clientId, state });
    const user = await fetchGoogleUserProfile(tokenRes.accessToken);
    const session: GoogleAuthSession = {
      accessToken: tokenRes.accessToken,
      expiresAt: tokenRes.expiresAt,
      scope: GOOGLE_OAUTH_SCOPES,
      platform,
      clientId: creds.clientId,
      user,
    };
    saveStoredGoogleSession(session);
    return session;
  }

  const { codeVerifier, codeChallenge } = await generatePkcePair();

  let authResult: { code: string; redirectUri: string };
  if (platform === 'macos') {
    authResult = await runMacOsLoopbackOAuth({
      clientId: creds.clientId,
      codeChallenge,
      state,
    });
  } else if (platform === 'windows') {
    authResult = await runTauriLoopbackOAuth({
      clientId: creds.clientId,
      codeChallenge,
      state,
    });
  } else {
    authResult = await runCapacitorMobileOAuth({
      clientId: creds.clientId,
      codeChallenge,
      state,
    });
  }

  const tokens = await exchangeAuthCodeForTokens({
    code: authResult.code,
    codeVerifier,
    redirectUri: authResult.redirectUri,
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
  });
  const user = await fetchGoogleUserProfile(tokens.accessToken);

  const session: GoogleAuthSession = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    scope: tokens.scope,
    platform,
    clientId: creds.clientId,
    user,
  };
  saveStoredGoogleSession(session);
  return session;
}

export async function signOutFromGoogle(
  session: GoogleAuthSession | null,
  fetchImpl?: typeof fetch,
): Promise<void> {
  saveStoredGoogleSession(null);
  const tokenToRevoke = session?.refreshToken || session?.accessToken;
  if (!tokenToRevoke) return;
  try {
    await callFetch(
      fetchImpl,
      `${GOOGLE_REVOKE_ENDPOINT}?token=${encodeURIComponent(tokenToRevoke)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      },
    );
  } catch {
    // Best-effort revoke; offline logout always succeeds
  }
}
