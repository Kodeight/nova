import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import {
  createSession,
  createUser,
  findSessionById,
  findUserByEmail,
  findUserById,
  getOrCreateSigningSecret,
  getRawSessionForRefresh,
  isMongoConfigured,
  persistAuthBundleToMongo,
  recordUserLogin,
  revokeSessionById,
  rotateSessionRefreshToken,
  syncSessionFromMongo,
  touchSessionExpiry,
  type SessionRecord,
  type UserRecord,
} from './db.ts';

export const REFRESH_COOKIE_NAME = 'nova_rt';
export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 60 minutes (silently auto-refreshed)
export const REFRESH_TOKEN_TTL_MS = 400 * 24 * 60 * 60 * 1000; // 400 days (browser max, sliding-renewed indefinitely)
const ROTATION_INTERVAL_MS = 12 * 60 * 60 * 1000; // Rotate refresh secret at most every 12h to avoid mobile/PWA cookie races
const ROTATION_GRACE_MS = 60 * 60 * 1000; // 1h grace window for concurrent tabs / offline PWA retries

// Holds the active post-rotation raw secret so concurrent/sleeping tabs recover cleanly
const graceRotatedSecrets = new Map<string, { secret: string; expiresAt: number }>();

// Track last MongoDB freshness check per session ID so cross-instance revocations propagate without excessive queries
const lastSessionMongoSyncAt = new Map<string, number>();
const SESSION_SYNC_INTERVAL_MS = 60_000;

function getSigningSecret(): string {
  return (
    process.env.SESSION_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    getOrCreateSigningSecret()
  );
}

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  rememberMe: boolean;
  lastLoginAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  sessionId?: string;
}

interface AccessTokenPayload {
  sub: string;
  sid: string;
  iat: number;
  exp: number;
  jti: string;
}

export function toPublicUser(u: UserRecord): PublicUser {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    rememberMe: u.rememberMe,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (expectedBuf.length !== 64) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function timingSafeEqualStr(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr, 'utf8');
  const b = Buffer.from(bStr, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function signFileAccessToken(fileId: string, userId: string): string {
  const payload = `${fileId}:${userId}`;
  return crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('hex');
}

export function verifyFileAccessToken(fileId: string, userId: string, sig: string): boolean {
  if (!sig) return false;
  const expected = signFileAccessToken(fileId, userId);
  return timingSafeEqualStr(sig, expected);
}

export function signAccessToken(userId: string, sessionId: string): {
  token: string;
  expiresAt: number;
} {
  const now = Date.now();
  const expiresAt = now + ACCESS_TOKEN_TTL_MS;
  const payload: AccessTokenPayload = {
    sub: userId,
    sid: sessionId,
    iat: now,
    exp: expiresAt,
    jti: crypto.randomUUID(),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `v1.${encodedPayload}.${sig}`,
    expiresAt,
  };
}

function verifyAccessTokenPayload(
  rawToken: string | null | undefined,
  options: { allowExpired?: boolean } = {}
): AccessTokenPayload | null {
  if (!rawToken) return null;
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const [, encodedPayload, sig] = parts;
  if (!encodedPayload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return null;

  let payload: AccessTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as AccessTokenPayload;
  } catch {
    return null;
  }
  if (!payload.sub || !payload.sid || typeof payload.exp !== 'number') return null;
  if (!options.allowExpired && payload.exp <= Date.now()) return null;
  return payload;
}

export function verifyAccessTokenWithSession(
  rawToken: string | null | undefined
): { user: PublicUser; session: SessionRecord } | null {
  const payload = verifyAccessTokenPayload(rawToken, { allowExpired: false });
  if (!payload) return null;

  const session = findSessionById(payload.sid);
  if (!session || session.userId !== payload.sub) return null;

  const user = findUserById(session.userId);
  if (!user) return null;

  return { user: toPublicUser(user), session };
}

export function verifyBearerToken(rawToken: string | null | undefined): PublicUser | null {
  return verifyAccessTokenWithSession(rawToken)?.user ?? null;
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  const referer = String(req.headers.referer || '').toLowerCase();
  return (
    req.secure ||
    proto.includes('https') ||
    origin.startsWith('https://') ||
    referer.startsWith('https://')
  );
}

function isCrossSiteIframeRequest(req: Request): boolean {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const fetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const embedHeader = String(req.headers['x-nova-embed'] || '').trim();
  return fetchSite === 'cross-site' || fetchDest === 'iframe' || embedHeader === '1';
}

export function setRefreshCookie(req: Request, res: Response, cookieValue: string): void {
  const secure = isHttpsRequest(req);
  const crossSite = isCrossSiteIframeRequest(req);
  const maxAgeSec = Math.floor(REFRESH_TOKEN_TTL_MS / 1000);
  const expires = new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toUTCString();
  const attrs = [
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(cookieValue)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    `Expires=${expires}`,
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
    if (crossSite) {
      attrs.push('Partitioned');
    }
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function clearRefreshCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const crossSite = isCrossSiteIframeRequest(req);
  const attrs = [
    `${REFRESH_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
    if (crossSite) {
      attrs.push('Partitioned');
    }
  }
  res.append('Set-Cookie', attrs.join('; '));
}

function getCandidateHosts(req: Request): string[] {
  const candidates = [
    ...String(req.headers['x-forwarded-host'] || '').split(','),
    ...String(req.headers.host || '').split(','),
  ]
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return candidates;
}

export function verifyCookieCsrf(req: Request): boolean {
  if (String(req.headers['x-requested-with'] || '').toLowerCase() === 'nova-client') {
    return true;
  }
  const hosts = getCandidateHosts(req);
  if (hosts.length === 0) return true;
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (origin) {
    try {
      return hosts.includes(new URL(origin).host.toLowerCase());
    } catch {
      return false;
    }
  }
  if (referer) {
    try {
      return hosts.includes(new URL(referer).host.toLowerCase());
    } catch {
      return false;
    }
  }
  return true;
}

function parseRefreshCookieValue(raw: string | undefined): { sessionId: string; secret: string } | null {
  if (!raw) return null;
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0) return null;
  const sessionId = raw.slice(0, dotIdx).trim();
  const secret = raw.slice(dotIdx + 1).trim();
  if (!sessionId || !secret) return null;
  return { sessionId, secret };
}

export function extractRefreshCookieSessionId(req: Request): string | null {
  const cookies = parseCookies(req);
  return parseRefreshCookieValue(cookies[REFRESH_COOKIE_NAME])?.sessionId ?? null;
}

function decodeUnverifiedBearerSessionId(rawToken: string | null | undefined): string | null {
  if (!rawToken) return null;
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1]) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      sid?: unknown;
    };
    return typeof parsed.sid === 'string' && parsed.sid.length > 0 ? parsed.sid : null;
  } catch {
    return null;
  }
}

export function extractBearerSessionId(req: Request): string | null {
  const payload = verifyAccessTokenPayload(extractBearerToken(req), { allowExpired: true });
  return payload?.sid ?? null;
}

export async function ensureRequestSessionSynced(
  req: Request,
  options: { forceSync?: boolean } = {}
): Promise<'ok' | 'db_unavailable'> {
  if (!isMongoConfigured()) return 'ok';
  const sessionId =
    extractRefreshCookieSessionId(req) ||
    extractBearerSessionId(req) ||
    decodeUnverifiedBearerSessionId(extractBearerToken(req));
  if (!sessionId) return 'ok';

  const localSession = getRawSessionForRefresh(sessionId);
  const localUser = localSession ? findUserById(localSession.userId) : null;
  const lastSync = lastSessionMongoSyncAt.get(sessionId) ?? 0;
  const needsSync =
    options.forceSync ||
    !localSession ||
    !localUser ||
    Date.now() - lastSync > SESSION_SYNC_INTERVAL_MS;

  if (!needsSync) return 'ok';

  const syncStatus = await syncSessionFromMongo(sessionId);
  if (syncStatus === 'ok') {
    lastSessionMongoSyncAt.set(sessionId, Date.now());
    return 'ok';
  }
  // If we already have the session and user cached in memory, survive transient MongoDB outage
  if (localSession && localUser) {
    return 'ok';
  }
  return 'db_unavailable';
}

export function verifyRefreshCookieReadOnly(req: Request): { user: PublicUser; session: SessionRecord } | null {
  const cookies = parseCookies(req);
  const parsed = parseRefreshCookieValue(cookies[REFRESH_COOKIE_NAME]);
  if (!parsed) return null;

  const session = findSessionById(parsed.sessionId);
  if (!session) return null;

  const presentedHash = hashToken(parsed.secret);
  const matchesCurrent = timingSafeEqualStr(presentedHash, session.tokenHash);
  const matchesRecentPrev =
    Boolean(session.previousTokenHash) &&
    timingSafeEqualStr(presentedHash, session.previousTokenHash!);
  const matchesRetired = (session.retiredHashes ?? []).some((h) => timingSafeEqualStr(presentedHash, h));

  if (!matchesCurrent && !matchesRecentPrev && !matchesRetired) return null;

  const user = findUserById(session.userId);
  if (!user) return null;

  return { user: toPublicUser(user), session };
}

export function issueNewSessionCredentials(
  req: Request,
  res: Response,
  user: UserRecord,
  rememberMe = true
): { user: PublicUser; token: string; expiresAt: number; sessionId: string } {
  const rawSecret = crypto.randomBytes(32).toString('hex');
  const deviceLabel = String(req.headers['user-agent'] || 'browser').slice(0, 120);
  const session = createSession(user.id, hashToken(rawSecret), REFRESH_TOKEN_TTL_MS, deviceLabel, rememberMe);
  setRefreshCookie(req, res, `${session.id}.${rawSecret}`);
  lastSessionMongoSyncAt.set(session.id, Date.now());
  const access = signAccessToken(user.id, session.id);
  return {
    user: toPublicUser(user),
    token: access.token,
    expiresAt: access.expiresAt,
    sessionId: session.id,
  };
}

export type RefreshResult =
  | {
      ok: true;
      user: PublicUser;
      token: string;
      expiresAt: number;
      sessionId: string;
      mutated: boolean;
    }
  | { ok: false; code: 'NO_COOKIE' | 'SESSION_REVOKED' | 'SESSION_NOT_FOUND' | 'INVALID_TOKEN' };

export function refreshSessionFromCookie(
  req: Request,
  res: Response,
  options: { rotate?: boolean } = {}
): RefreshResult {
  const rotate = options.rotate !== false;
  const cookies = parseCookies(req);
  const parsed = parseRefreshCookieValue(cookies[REFRESH_COOKIE_NAME]);
  if (!parsed) {
    return { ok: false, code: 'NO_COOKIE' };
  }

  const session = getRawSessionForRefresh(parsed.sessionId);
  if (!session) {
    // Do NOT clear the cookie when session isn't in local store (could be transient gap or cold start)
    return { ok: false, code: 'SESSION_NOT_FOUND' };
  }
  if (session.revokedAt) {
    clearRefreshCookie(req, res);
    return { ok: false, code: 'SESSION_REVOKED' };
  }

  const presentedHash = hashToken(parsed.secret);
  const matchesCurrent = timingSafeEqualStr(presentedHash, session.tokenHash);
  const matchesPrevious =
    Boolean(session.previousTokenHash) &&
    timingSafeEqualStr(presentedHash, session.previousTokenHash!);
  const matchesRetired = (session.retiredHashes ?? []).some((h) => timingSafeEqualStr(presentedHash, h));

  const user = findUserById(session.userId);
  if (!user) {
    graceRotatedSecrets.delete(session.id);
    revokeSessionById(session.id);
    clearRefreshCookie(req, res);
    return { ok: false, code: 'SESSION_REVOKED' };
  }

  if (!matchesCurrent) {
    if (matchesPrevious || matchesRetired) {
      // Recover gracefully when a PWA/mobile tab wakes up with a prior rotated cookie.
      const cached = graceRotatedSecrets.get(session.id);
      let mutated = false;
      if (cached && cached.expiresAt > Date.now()) {
        setRefreshCookie(req, res, `${session.id}.${cached.secret}`);
      } else {
        const nextSecret = crypto.randomBytes(32).toString('hex');
        rotateSessionRefreshToken(session.id, hashToken(nextSecret), REFRESH_TOKEN_TTL_MS);
        graceRotatedSecrets.set(session.id, {
          secret: nextSecret,
          expiresAt: Date.now() + ROTATION_GRACE_MS,
        });
        setRefreshCookie(req, res, `${session.id}.${nextSecret}`);
        lastSessionMongoSyncAt.set(session.id, Date.now());
        mutated = true;
      }
      const touched = touchSessionExpiry(session.id, REFRESH_TOKEN_TTL_MS);
      const access = signAccessToken(user.id, session.id);
      return {
        ok: true,
        user: toPublicUser(user),
        token: access.token,
        expiresAt: access.expiresAt,
        sessionId: session.id,
        mutated: mutated || Boolean(touched),
      };
    }

    // Do NOT wipe cookie on mismatch unless session was explicitly revoked
    return { ok: false, code: 'INVALID_TOKEN' };
  }

  let mutated = false;
  const shouldRotate = rotate && Date.now() - (session.rotatedAt ?? 0) >= ROTATION_INTERVAL_MS;
  if (shouldRotate) {
    const nextSecret = crypto.randomBytes(32).toString('hex');
    rotateSessionRefreshToken(session.id, hashToken(nextSecret), REFRESH_TOKEN_TTL_MS);
    graceRotatedSecrets.set(session.id, {
      secret: nextSecret,
      expiresAt: Date.now() + ROTATION_GRACE_MS,
    });
    setRefreshCookie(req, res, `${session.id}.${nextSecret}`);
    lastSessionMongoSyncAt.set(session.id, Date.now());
    mutated = true;
  } else {
    const prevTouch = session.lastUsedAt ?? 0;
    touchSessionExpiry(session.id, REFRESH_TOKEN_TTL_MS);
    setRefreshCookie(req, res, `${session.id}.${parsed.secret}`);
    mutated = Date.now() - prevTouch >= 5 * 60 * 1000;
  }

  const access = signAccessToken(user.id, session.id);
  return {
    ok: true,
    user: toPublicUser(user),
    token: access.token,
    expiresAt: access.expiresAt,
    sessionId: session.id,
    mutated,
  };
}

export function refreshSessionFromBearer(req: Request, res: Response): RefreshResult | null {
  // Verify cryptographic signature of the Bearer token even if access exp elapsed while offline/sleeping,
  // as long as the backing session exists and has NOT been explicitly revoked.
  const payload = verifyAccessTokenPayload(extractBearerToken(req), { allowExpired: true });
  if (!payload) return null;

  const rawSession = getRawSessionForRefresh(payload.sid);
  if (!rawSession || rawSession.userId !== payload.sub) return null;
  if (rawSession.revokedAt) {
    clearRefreshCookie(req, res);
    return { ok: false, code: 'SESSION_REVOKED' };
  }

  const user = findUserById(rawSession.userId);
  if (!user) return null;

  // Re-issue a fresh refresh cookie + rotated hash while keeping previous hashes valid for any other tabs
  const nextSecret = crypto.randomBytes(32).toString('hex');
  rotateSessionRefreshToken(rawSession.id, hashToken(nextSecret), REFRESH_TOKEN_TTL_MS);
  graceRotatedSecrets.set(rawSession.id, {
    secret: nextSecret,
    expiresAt: Date.now() + ROTATION_GRACE_MS,
  });
  setRefreshCookie(req, res, `${rawSession.id}.${nextSecret}`);
  lastSessionMongoSyncAt.set(rawSession.id, Date.now());

  const access = signAccessToken(user.id, rawSession.id);
  return {
    ok: true,
    user: toPublicUser(user),
    token: access.token,
    expiresAt: access.expiresAt,
    sessionId: rawSession.id,
    mutated: true,
  };
}

function tryAuthenticateRequest(req: Request): { user: PublicUser; session: SessionRecord } | null {
  const token = extractBearerToken(req);
  const verified = verifyAccessTokenWithSession(token);
  if (verified) {
    return verified;
  }

  // Fallback to valid HttpOnly refresh cookie if bearer token is absent, expired, or stale
  const isSafeMethod = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  if (isSafeMethod || verifyCookieCsrf(req)) {
    const cookieAuth = verifyRefreshCookieReadOnly(req);
    if (cookieAuth) {
      return cookieAuth;
    }
  }

  return null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const syncStatus = await ensureRequestSessionSynced(req);
  if (syncStatus === 'db_unavailable') {
    res.status(503).json({
      error: 'Database temporarily unavailable. Retrying shortly.',
      code: 'DATABASE_UNAVAILABLE',
    });
    return;
  }

  let authMatch = tryAuthenticateRequest(req);

  if (!authMatch && isMongoConfigured()) {
    const candidateId =
      extractRefreshCookieSessionId(req) ||
      decodeUnverifiedBearerSessionId(extractBearerToken(req));
    if (candidateId) {
      const forcedSync = await ensureRequestSessionSynced(req, { forceSync: true });
      if (forcedSync === 'db_unavailable') {
        res.status(503).json({
          error: 'Database temporarily unavailable. Retrying shortly.',
          code: 'DATABASE_UNAVAILABLE',
        });
        return;
      }
      authMatch = tryAuthenticateRequest(req);
    }
  }

  if (authMatch) {
    req.user = authMatch.user;
    req.sessionId = authMatch.session.id;
    next();
    return;
  }

  // Distinguish genuinely revoked sessions from expired/missing access tokens
  const candidateSessionId =
    extractRefreshCookieSessionId(req) ||
    extractBearerSessionId(req) ||
    decodeUnverifiedBearerSessionId(extractBearerToken(req));
  if (candidateSessionId) {
    const rawSession = getRawSessionForRefresh(candidateSessionId);
    if (rawSession?.revokedAt) {
      clearRefreshCookie(req, res);
      res.status(401).json({
        error: 'Session has been logged out.',
        code: 'SESSION_REVOKED',
      });
      return;
    }
  }

  res.status(401).json({
    error: 'Access token expired or missing.',
    code: 'ACCESS_TOKEN_EXPIRED',
  });
}

export async function registerUserAccount(
  req: Request,
  res: Response,
  input: {
    name: string;
    email: string;
    password: string;
    rememberMe?: boolean;
  }
): Promise<{ user: PublicUser; token: string; expiresAt: number; sessionId: string }> {
  const cleanName = input.name.trim();
  const cleanEmail = input.email.trim().toLowerCase();
  const cleanPassword = input.password;
  const rememberMe = input.rememberMe !== false;

  if (cleanName.length < 1 || cleanName.length > 80) {
    throw new Error('Please enter your name.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  if (cleanPassword.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  if (findUserByEmail(cleanEmail)) {
    throw new Error('An account with this email already exists. Please sign in.');
  }

  const user = createUser({
    name: cleanName,
    email: cleanEmail,
    passwordHash: hashPassword(cleanPassword),
    rememberMe,
  });
  const issued = issueNewSessionCredentials(req, res, user, rememberMe);
  await persistAuthBundleToMongo({
    userId: user.id,
    sessionId: issued.sessionId,
    includeSettings: true,
  });
  return issued;
}

export async function authenticateUserAccount(
  req: Request,
  res: Response,
  input: {
    email: string;
    password: string;
    rememberMe?: boolean;
  }
): Promise<{ user: PublicUser; token: string; expiresAt: number; sessionId: string }> {
  const cleanEmail = input.email.trim().toLowerCase();
  const user = findUserByEmail(cleanEmail);
  if (!user || !verifyPassword(input.password, user.passwordHash)) {
    throw new Error('Invalid email or password.');
  }
  const rememberMe = typeof input.rememberMe === 'boolean' ? input.rememberMe : user.rememberMe;
  const updatedUser = recordUserLogin(user.id, rememberMe) ?? user;
  const issued = issueNewSessionCredentials(req, res, updatedUser, rememberMe);
  await persistAuthBundleToMongo({
    userId: updatedUser.id,
    sessionId: issued.sessionId,
  });
  return issued;
}

export async function signOutSessionFromRequest(
  req: Request,
  res: Response,
  authenticatedSessionId?: string
): Promise<void> {
  let targetSessionId = authenticatedSessionId;
  if (!targetSessionId) {
    const cookies = parseCookies(req);
    targetSessionId = parseRefreshCookieValue(cookies[REFRESH_COOKIE_NAME])?.sessionId;
  }
  if (targetSessionId) {
    graceRotatedSecrets.delete(targetSessionId);
    lastSessionMongoSyncAt.delete(targetSessionId);
    revokeSessionById(targetSessionId);
    await persistAuthBundleToMongo({ sessionId: targetSessionId });
  }
  clearRefreshCookie(req, res);
}
