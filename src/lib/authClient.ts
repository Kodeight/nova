import type {
  AuthUser,
  ConversationItem,
  MemoryItem,
  NovaSettings,
  ProjectItem,
} from '../types';
import { computeBackoffDelay, fetchWithTimeout, probeServerHealthDetailed } from './connectionManager';

export interface SessionCredentials {
  user: AuthUser;
  token: string;
  expiresAt: number;
}

export type RefreshAttemptResult =
  | { ok: true; session: SessionCredentials }
  | { ok: false; fatal: boolean; code?: string; transient?: boolean };

export type BootRestoreResult =
  | {
      status: 'authenticated';
      session: SessionCredentials;
      degraded?: boolean;
      degradedReason?: 'transient' | 'missing_session';
    }
  | { status: 'needs_reauth'; user: AuthUser; reason?: string }
  | { status: 'unauthenticated' }
  | { status: 'network_error'; reason?: 'offline' | 'backend_unavailable' | 'network_error' };

type AuthSyncMessage =
  | { type: 'refreshed'; session: SessionCredentials }
  | { type: 'signout' };

export interface OfflineWorkspaceCache {
  settings?: NovaSettings;
  conversations?: ConversationItem[];
  projects?: ProjectItem[];
  memories?: MemoryItem[];
  updatedAt: number;
}

const SAVED_EMAIL_KEY = 'nova_saved_email';
const SAVED_NAME_KEY = 'nova_saved_name';
const REMEMBER_ME_KEY = 'nova_remember_me';
const OFFLINE_USER_KEY = 'nova_offline_user';
const OFFLINE_WORKSPACE_PREFIX = 'nova_offline_workspace_';

export function isEmbeddedContext(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function getNovaRequestHeaders(extra?: HeadersInit): Headers {
  const h = new Headers(extra);
  h.set('X-Requested-With', 'nova-client');
  if (isEmbeddedContext()) {
    h.set('X-Nova-Embed', '1');
  }
  return h;
}

let currentToken: string | null = null;
let currentExpiresAt = 0;
let currentUser: AuthUser | null = null;
let refreshInFlight: Promise<RefreshAttemptResult> | null = null;
let refreshInFlightForced = false;
let proactiveTimer: number | null = null;

const invalidatedListeners = new Set<() => void>();
const sessionUpdatedListeners = new Set<(session: SessionCredentials) => void>();

let syncChannel: BroadcastChannel | null = null;
if (typeof BroadcastChannel !== 'undefined') {
  try {
    syncChannel = new BroadcastChannel('nova_auth_sync');
    syncChannel.onmessage = (event: MessageEvent<AuthSyncMessage>) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'refreshed' && msg.session?.token) {
        applyLocalSession(msg.session, false);
      } else if (msg.type === 'signout') {
        clearLocalSession(false);
        for (const fn of invalidatedListeners) fn();
      }
    };
  } catch {
    syncChannel = null;
  }
}

export function getRememberedLogin(): { email: string; name: string; rememberMe: boolean } {
  try {
    const flag = localStorage.getItem(REMEMBER_ME_KEY);
    const rememberMe = flag === null ? true : flag === 'true';
    const email = rememberMe ? localStorage.getItem(SAVED_EMAIL_KEY) || '' : '';
    const name = rememberMe ? localStorage.getItem(SAVED_NAME_KEY) || '' : '';
    return { email, name, rememberMe };
  } catch {
    return { email: '', name: '', rememberMe: true };
  }
}

export function saveRememberedLogin(email: string, rememberMe: boolean, name?: string): void {
  try {
    localStorage.setItem(REMEMBER_ME_KEY, rememberMe ? 'true' : 'false');
    if (rememberMe && email.trim()) {
      localStorage.setItem(SAVED_EMAIL_KEY, email.trim().toLowerCase());
      if (name && name.trim()) {
        localStorage.setItem(SAVED_NAME_KEY, name.trim());
      }
    } else {
      localStorage.removeItem(SAVED_EMAIL_KEY);
      localStorage.removeItem(SAVED_NAME_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getOfflineCachedUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(OFFLINE_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthUser;
    if (parsed && typeof parsed.id === 'string' && typeof parsed.email === 'string') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function setOfflineCachedUser(user: AuthUser | null): void {
  try {
    if (user) {
      // Cache non-secret public profile metadata only (never passwords or tokens)
      localStorage.setItem(OFFLINE_USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(OFFLINE_USER_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getOfflineWorkspaceCache(userId: string): OfflineWorkspaceCache | null {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(`${OFFLINE_WORKSPACE_PREFIX}${userId}`);
    if (!raw) return null;
    return JSON.parse(raw) as OfflineWorkspaceCache;
  } catch {
    return null;
  }
}

export function setOfflineWorkspaceCache(
  userId: string,
  patch: Partial<OfflineWorkspaceCache>
): void {
  if (!userId) return;
  try {
    const existing = getOfflineWorkspaceCache(userId) ?? { updatedAt: Date.now() };
    const next: OfflineWorkspaceCache = {
      ...existing,
      ...patch,
      updatedAt: Date.now(),
    };
    localStorage.setItem(`${OFFLINE_WORKSPACE_PREFIX}${userId}`, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearUserScopedStorage(userId?: string | null): void {
  try {
    sessionStorage.removeItem('nova_active_conv_id');
    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (
        k &&
        (k.startsWith('nova_draft_') ||
          k.startsWith('nova_active_conv_'))
      ) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      sessionStorage.removeItem(k);
    }
  } catch {
    // Ignore
  }

  try {
    if (userId) {
      localStorage.removeItem(`${OFFLINE_WORKSPACE_PREFIX}${userId}`);
    }
  } catch {
    // Ignore
  }
}

export function subscribeSessionInvalidated(cb: () => void): () => void {
  invalidatedListeners.add(cb);
  return () => invalidatedListeners.delete(cb);
}

export function subscribeSessionUpdated(cb: (session: SessionCredentials) => void): () => void {
  sessionUpdatedListeners.add(cb);
  return () => sessionUpdatedListeners.delete(cb);
}

function scheduleProactiveRefresh(): void {
  if (proactiveTimer) {
    window.clearTimeout(proactiveTimer);
    proactiveTimer = null;
  }
  if (!currentToken || !currentExpiresAt) return;
  const msUntilRefresh = Math.max(30_000, currentExpiresAt - Date.now() - 5 * 60_000);
  proactiveTimer = window.setTimeout(() => {
    if (currentToken) {
      refreshSessionSingleFlight().catch(() => undefined);
    }
  }, msUntilRefresh);
}

function applyLocalSession(session: SessionCredentials, broadcast = true): void {
  currentToken = session.token;
  currentExpiresAt = session.expiresAt;
  currentUser = session.user;
  setOfflineCachedUser(session.user);
  scheduleProactiveRefresh();
  for (const fn of sessionUpdatedListeners) {
    fn(session);
  }
  if (broadcast && syncChannel) {
    try {
      syncChannel.postMessage({ type: 'refreshed', session } satisfies AuthSyncMessage);
    } catch {
      // Ignore broadcast channel closed error
    }
  }
}

export function setActiveSession(session: SessionCredentials): void {
  applyLocalSession(session, true);
}

export function clearLocalSession(broadcast = true): void {
  const prevUserId = currentUser?.id;
  if (proactiveTimer) {
    window.clearTimeout(proactiveTimer);
    proactiveTimer = null;
  }
  currentToken = null;
  currentExpiresAt = 0;
  currentUser = null;
  setOfflineCachedUser(null);
  clearUserScopedStorage(prevUserId);
  if (broadcast && syncChannel) {
    try {
      syncChannel.postMessage({ type: 'signout' } satisfies AuthSyncMessage);
    } catch {
      // Ignore
    }
  }
}

export function getInMemoryAccessToken(): string | null {
  return currentToken;
}

async function performRefreshNetworkCall(): Promise<RefreshAttemptResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers = getNovaRequestHeaders();
      if (currentToken) {
        headers.set('Authorization', `Bearer ${currentToken}`);
      }
      const res = await fetchWithTimeout(
        '/api/auth/refresh',
        {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers,
        },
        8000
      );

      if (res.ok) {
        const data = (await res.json()) as {
          user?: AuthUser;
          token?: string;
          expiresAt?: number;
        };
        if (data.user && data.token && data.expiresAt) {
          const session: SessionCredentials = {
            user: data.user,
            token: data.token,
            expiresAt: data.expiresAt,
          };
          applyLocalSession(session, true);
          return { ok: true, session };
        }
      }

      if (res.status === 401) {
        let code: string | undefined;
        try {
          const errData = (await res.json()) as { code?: string };
          code = errData?.code;
        } catch {
          // Ignore malformed error body
        }
        // Only treat an explicit server revocation as fatal; never log out on transient gaps
        if (code === 'SESSION_REVOKED') {
          return { ok: false, fatal: true, code, transient: false };
        }
        return { ok: false, fatal: false, code: code || 'UNAUTHORIZED', transient: false };
      }

      // Transient 403/429/5xx -> retry briefly before returning transient error
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, computeBackoffDelay(0, { baseMs: 450, maxMs: 1200 })));
        continue;
      }
      return { ok: false, fatal: false, transient: true };
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, computeBackoffDelay(0, { baseMs: 450, maxMs: 1200 })));
        continue;
      }
      return { ok: false, fatal: false, transient: true };
    }
  }
  return { ok: false, fatal: false, transient: true };
}

export async function refreshSessionSingleFlight(
  options: { force?: boolean } = {}
): Promise<RefreshAttemptResult> {
  const force = Boolean(options.force);
  if (refreshInFlight) {
    if (!force || refreshInFlightForced) {
      return refreshInFlight;
    }
    await refreshInFlight.catch(() => undefined);
  }

  refreshInFlightForced = force;
  const runner = (async () => {
    const navLocks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (navLocks?.request) {
      return navLocks.request('nova_auth_refresh_lock', async () => {
        if (!force && currentToken && currentUser && currentExpiresAt - Date.now() > 120_000) {
          return {
            ok: true as const,
            session: { user: currentUser, token: currentToken, expiresAt: currentExpiresAt },
          };
        }
        return performRefreshNetworkCall();
      });
    }
    return performRefreshNetworkCall();
  })().finally(() => {
    if (refreshInFlight === runner) {
      refreshInFlight = null;
      refreshInFlightForced = false;
    }
  });

  refreshInFlight = runner;
  return runner;
}

export async function ensureFreshAccessToken(
  options: { force?: boolean } = {}
): Promise<string | null> {
  if (!options.force && currentToken && currentExpiresAt - Date.now() > 60_000) {
    return currentToken;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    // Offline: never log out; return existing token if present
    return currentToken;
  }
  const refreshed = await refreshSessionSingleFlight({ force: options.force });
  if (refreshed.ok) {
    return refreshed.session.token;
  }
  if (refreshed.fatal) {
    clearLocalSession(true);
    for (const fn of invalidatedListeners) fn();
    return null;
  }
  // Transient network failure: return existing token if present without logging user out
  return currentToken;
}

function buildDegradedSession(cachedUser: AuthUser): SessionCredentials {
  return {
    user: cachedUser,
    token: currentToken || '',
    expiresAt: currentToken ? currentExpiresAt : 0,
  };
}

export async function restoreSessionOnBoot(): Promise<BootRestoreResult> {
  const cachedUser = getOfflineCachedUser();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (cachedUser) {
      return {
        status: 'authenticated',
        session: buildDegradedSession(cachedUser),
        degraded: true,
        degradedReason: 'transient',
      };
    }
    return { status: 'network_error', reason: 'offline' };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers = getNovaRequestHeaders({ Accept: 'application/json' });
      if (currentToken) {
        headers.set('Authorization', `Bearer ${currentToken}`);
      }
      const res = await fetchWithTimeout(
        '/api/auth/session',
        {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          headers,
        },
        6000
      );

      if (!res.ok) {
        if (res.status === 401) {
          let code: string | undefined;
          try {
            const errData = (await res.json()) as { code?: string };
            code = errData?.code;
          } catch {
            // Ignore malformed error body
          }
          if (code === 'SESSION_REVOKED' || !cachedUser) {
            clearLocalSession(false);
            return { status: 'unauthenticated' };
          }
          const refreshed = await refreshSessionSingleFlight({ force: true });
          if (refreshed.ok) {
            return { status: 'authenticated', session: refreshed.session, degraded: false };
          }
          if (refreshed.fatal) {
            clearLocalSession(false);
            return { status: 'unauthenticated' };
          }
          if (refreshed.transient) {
            return {
              status: 'authenticated',
              session: buildDegradedSession(cachedUser),
              degraded: true,
              degradedReason: 'transient',
            };
          }
          const health = await probeServerHealthDetailed(4500);
          if (!health.ok) {
            return {
              status: 'authenticated',
              session: buildDegradedSession(cachedUser),
              degraded: true,
              degradedReason: 'transient',
            };
          }
          saveRememberedLogin(cachedUser.email, true, cachedUser.name);
          setOfflineCachedUser(null);
          return { status: 'needs_reauth', user: cachedUser, reason: refreshed.code || code };
        }

        if (attempt === 0 && res.status >= 500) {
          await new Promise((r) => setTimeout(r, computeBackoffDelay(0, { baseMs: 500, maxMs: 1200 })));
          continue;
        }
        if (cachedUser) {
          return {
            status: 'authenticated',
            session: buildDegradedSession(cachedUser),
            degraded: true,
            degradedReason: 'transient',
          };
        }
        return { status: 'network_error', reason: 'backend_unavailable' };
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('application/json')) {
        if (cachedUser) {
          return {
            status: 'authenticated',
            session: buildDegradedSession(cachedUser),
            degraded: true,
            degradedReason: 'transient',
          };
        }
        return { status: 'network_error', reason: 'backend_unavailable' };
      }

      const data = (await res.json()) as {
        authenticated?: boolean;
        user?: AuthUser;
        token?: string;
        expiresAt?: number;
        code?: string;
      };

      if (data.authenticated && data.user && data.token && data.expiresAt) {
        const session: SessionCredentials = {
          user: data.user,
          token: data.token,
          expiresAt: data.expiresAt,
        };
        applyLocalSession(session, false);
        return { status: 'authenticated', session, degraded: false };
      }

      // Only log out when the server confirms the session was revoked or no local user exists
      if (data.code === 'SESSION_REVOKED' || !cachedUser) {
        clearLocalSession(false);
        return { status: 'unauthenticated' };
      }

      const refreshed = await refreshSessionSingleFlight({ force: true });
      if (refreshed.ok) {
        return { status: 'authenticated', session: refreshed.session, degraded: false };
      }
      if (refreshed.fatal) {
        clearLocalSession(false);
        return { status: 'unauthenticated' };
      }
      if (refreshed.transient) {
        return {
          status: 'authenticated',
          session: buildDegradedSession(cachedUser),
          degraded: true,
          degradedReason: 'transient',
        };
      }

      const health = await probeServerHealthDetailed(4500);
      if (!health.ok) {
        return {
          status: 'authenticated',
          session: buildDegradedSession(cachedUser),
          degraded: true,
          degradedReason: 'transient',
        };
      }
      saveRememberedLogin(cachedUser.email, true, cachedUser.name);
      setOfflineCachedUser(null);
      return { status: 'needs_reauth', user: cachedUser, reason: refreshed.code || data.code };
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, computeBackoffDelay(0, { baseMs: 500, maxMs: 1200 })));
        continue;
      }
      if (cachedUser) {
        return {
          status: 'authenticated',
          session: buildDegradedSession(cachedUser),
          degraded: true,
          degradedReason: 'transient',
        };
      }
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      return { status: 'network_error', reason: isOffline ? 'offline' : 'network_error' };
    }
  }
  if (cachedUser) {
    return {
      status: 'authenticated',
      session: buildDegradedSession(cachedUser),
      degraded: true,
      degradedReason: 'transient',
    };
  }
  return { status: 'network_error', reason: 'network_error' };
}

export async function checkSessionNeedsReauth(): Promise<boolean> {
  if (currentToken) return false;
  const refreshed = await refreshSessionSingleFlight({ force: true });
  if (refreshed.ok) return false;
  if (refreshed.fatal) return true;
  if (refreshed.transient) return false;
  const health = await probeServerHealthDetailed(4500);
  return health.ok;
}

export async function apiFetch(
  input: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const { timeoutMs = 0, ...fetchInit } = init;
  const token = await ensureFreshAccessToken();
  const buildHeaders = (t: string | null) => {
    const h = getNovaRequestHeaders(fetchInit.headers);
    if (t && t.length > 0) {
      h.set('Authorization', `Bearer ${t}`);
    }
    return h;
  };

  let res = await fetchWithTimeout(
    input,
    {
      ...fetchInit,
      credentials: 'include',
      headers: buildHeaders(token),
    },
    timeoutMs
  );

  if (res.status === 401) {
    let responseCode: string | undefined;
    try {
      const cloned = res.clone();
      const errBody = (await cloned.json()) as { code?: string };
      responseCode = errBody?.code;
    } catch {
      // Ignore non-JSON error body
    }

    if (responseCode === 'SESSION_REVOKED') {
      clearLocalSession(true);
      for (const fn of invalidatedListeners) fn();
      return res;
    }

    const refreshed = await refreshSessionSingleFlight({ force: true });
    if (refreshed.ok) {
      res = await fetchWithTimeout(
        input,
        {
          ...fetchInit,
          credentials: 'include',
          headers: buildHeaders(refreshed.session.token),
        },
        timeoutMs
      );
    } else if (refreshed.fatal) {
      clearLocalSession(true);
      for (const fn of invalidatedListeners) fn();
    }
  }

  return res;
}

export async function signOutExplicitly(userId?: string | null): Promise<void> {
  const token = currentToken;
  const targetUserId = userId || currentUser?.id;
  clearLocalSession(true);
  clearUserScopedStorage(targetUserId);
  try {
    const headers = getNovaRequestHeaders();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    await fetch('/api/auth/signout', {
      method: 'POST',
      credentials: 'include',
      headers,
    });
  } catch {
    // Best-effort server revocation
  }
}
