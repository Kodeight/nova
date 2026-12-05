import type { AuthUser } from '../types';
import { computeBackoffDelay, fetchWithTimeout } from './connectionManager';

export interface SessionCredentials {
  user: AuthUser;
  token: string;
  expiresAt: number;
}

export type BootRestoreResult =
  | { status: 'authenticated'; session: SessionCredentials }
  | { status: 'unauthenticated' }
  | { status: 'network_error'; reason?: 'offline' | 'backend_unavailable' | 'network_error' };

type AuthSyncMessage =
  | { type: 'refreshed'; session: SessionCredentials }
  | { type: 'signout' };

let currentToken: string | null = null;
let currentExpiresAt = 0;
let currentUser: AuthUser | null = null;
let refreshInFlight: Promise<{ ok: true; session: SessionCredentials } | { ok: false; fatal: boolean }> | null = null;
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
  const msUntilRefresh = Math.max(30_000, currentExpiresAt - Date.now() - 90_000);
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
  if (proactiveTimer) {
    window.clearTimeout(proactiveTimer);
    proactiveTimer = null;
  }
  currentToken = null;
  currentExpiresAt = 0;
  currentUser = null;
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

async function performRefreshNetworkCall(): Promise<
  { ok: true; session: SessionCredentials } | { ok: false; fatal: boolean }
> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(
        '/api/auth/refresh',
        {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers: {
            'X-Requested-With': 'nova-client',
          },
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
        return { ok: false, fatal: true };
      }

      // Transient 403/429/5xx -> retry briefly before returning non-fatal error
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, computeBackoffDelay(0, { baseMs: 450, maxMs: 1200 })));
        continue;
      }
      return { ok: false, fatal: false };
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, computeBackoffDelay(0, { baseMs: 450, maxMs: 1200 })));
        continue;
      }
      return { ok: false, fatal: false };
    }
  }
  return { ok: false, fatal: false };
}

export function refreshSessionSingleFlight(): Promise<
  { ok: true; session: SessionCredentials } | { ok: false; fatal: boolean }
> {
  if (refreshInFlight) return refreshInFlight;

  const runner = (async () => {
    const navLocks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (navLocks?.request) {
      return navLocks.request('nova_auth_refresh_lock', async () => {
        // If another tab just updated our token via BroadcastChannel within last 10s, reuse it!
        if (currentToken && currentUser && currentExpiresAt - Date.now() > 120_000) {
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
    refreshInFlight = null;
  });

  refreshInFlight = runner;
  return runner;
}

export async function ensureFreshAccessToken(): Promise<string | null> {
  if (currentToken && currentExpiresAt - Date.now() > 60_000) {
    return currentToken;
  }
  const refreshed = await refreshSessionSingleFlight();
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

export async function restoreSessionOnBoot(): Promise<BootRestoreResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers: Record<string, string> = {
        'X-Requested-With': 'nova-client',
      };
      if (currentToken) {
        headers.Authorization = `Bearer ${currentToken}`;
      }
      const res = await fetchWithTimeout(
        '/api/auth/session',
        {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          headers: {
            ...headers,
            Accept: 'application/json',
          },
        },
        6000
      );

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          return { status: 'unauthenticated' };
        }
        if (attempt === 0 && res.status >= 500) {
          await new Promise((r) => setTimeout(r, computeBackoffDelay(0, { baseMs: 500, maxMs: 1200 })));
          continue;
        }
        return { status: 'network_error', reason: 'backend_unavailable' };
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('application/json')) {
        return { status: 'network_error', reason: 'backend_unavailable' };
      }

      const data = (await res.json()) as {
        authenticated?: boolean;
        user?: AuthUser;
        token?: string;
        expiresAt?: number;
      };

      if (data.authenticated && data.user && data.token && data.expiresAt) {
        const session: SessionCredentials = {
          user: data.user,
          token: data.token,
          expiresAt: data.expiresAt,
        };
        applyLocalSession(session, false);
        return { status: 'authenticated', session };
      }

      return { status: 'unauthenticated' };
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, computeBackoffDelay(0, { baseMs: 500, maxMs: 1200 })));
        continue;
      }
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      return { status: 'network_error', reason: isOffline ? 'offline' : 'network_error' };
    }
  }
  return { status: 'network_error', reason: 'network_error' };
}

export async function apiFetch(
  input: string,
  init: RequestInit & { timeoutMs?: number } = {}
): Promise<Response> {
  const { timeoutMs = 0, ...fetchInit } = init;
  const token = await ensureFreshAccessToken();
  const buildHeaders = (t: string | null) => {
    const h = new Headers(fetchInit.headers);
    h.set('X-Requested-With', 'nova-client');
    if (t) {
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
    const refreshed = await refreshSessionSingleFlight();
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

export async function signOutExplicitly(): Promise<void> {
  const token = currentToken;
  clearLocalSession(true);
  try {
    const headers: Record<string, string> = {
      'X-Requested-With': 'nova-client',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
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
