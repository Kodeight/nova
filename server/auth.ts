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
  recordUserLogin,
  revokeSessionById,
  rotateSessionRefreshToken,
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

const TOKEN_SIGNING_SECRET =
  process.env.SESSION_SECRET?.trim() ||
  process.env.JWT_SECRET?.trim() ||
  getOrCreateSigningSecret();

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
  return crypto.createHmac('sha256', TOKEN_SIGNING_SECRET).update(payload).digest('hex');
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
    .createHmac('sha256', TOKEN_SIGNING_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `v1.${encodedPayload}.${sig}`,
    expiresAt,
  };
}

export function verifyAccessTokenWithSession(
  rawToken: string | null | undefined
): { user: PublicUser; session: SessionRecord } | null {
  if (!rawToken) return null;
  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const [, encodedPayload, sig] = parts;
  if (!encodedPayload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', TOKEN_SIGNING_SECRET)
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
  if (payload.exp <= Date.now()) return null;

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
    secure && crossSite ? 'SameSite=None' : 'SameSite=Lax',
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
    secure && crossSite ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    attrs.push('Secure');
    if (crossSite) {
      attrs.push('Partitioned');
    }
  }
  res.append('Set-Cookie', attrs.join('; '));
}

export function verifyCookieCsrf(req: Request): boolean {
  if (String(req.headers['x-requested-with'] || '').toLowerCase() === 'nova-client') {
    return true;
  }
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (origin) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  if (referer) {
    try {
      return new URL(referer).host === host;
    } catch {
      return false;
    }
  }
  // Allow same-origin non-browser clients (e.g. curl test scripts without Origin header)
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

  if (!matchesCurrent && !matchesRecentPrev) return null;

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
  const access = signAccessToken(user.id, session.id);
  return {
    user: toPublicUser(user),
    token: access.token,
    expiresAt: access.expiresAt,
    sessionId: session.id,
  };
}

export type RefreshResult =
  | { ok: true; user: PublicUser; token: string; expiresAt: number; sessionId: string }
  | { ok: false; code: 'NO_COOKIE' | 'SESSION_REVOKED' | 'INVALID_TOKEN' };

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
  if (!session || session.revokedAt) {
    clearRefreshCookie(req, res);
    return { ok: false, code: 'SESSION_REVOKED' };
  }
  if (!session.neverExpires && session.expiresAt <= Date.now()) {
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
      // Never auto-revoke an active session unless the user explicitly logs out.
      const cached = graceRotatedSecrets.get(session.id);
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
      }
      touchSessionExpiry(session.id, REFRESH_TOKEN_TTL_MS);
      const access = signAccessToken(user.id, session.id);
      return {
        ok: true,
        user: toPublicUser(user),
        token: access.token,
        expiresAt: access.expiresAt,
        sessionId: session.id,
      };
    }

    return { ok: false, code: 'INVALID_TOKEN' };
  }

  // Rolling renewal: rotate at most once per ROTATION_INTERVAL_MS, otherwise keep secret stable & extend cookie TTL
  const shouldRotate = rotate && Date.now() - (session.rotatedAt ?? 0) >= ROTATION_INTERVAL_MS;
  if (shouldRotate) {
    const nextSecret = crypto.randomBytes(32).toString('hex');
    rotateSessionRefreshToken(session.id, hashToken(nextSecret), REFRESH_TOKEN_TTL_MS);
    graceRotatedSecrets.set(session.id, {
      secret: nextSecret,
      expiresAt: Date.now() + ROTATION_GRACE_MS,
    });
    setRefreshCookie(req, res, `${session.id}.${nextSecret}`);
  } else {
    touchSessionExpiry(session.id, REFRESH_TOKEN_TTL_MS);
    setRefreshCookie(req, res, `${session.id}.${parsed.secret}`);
  }

  const access = signAccessToken(user.id, session.id);
  return {
    ok: true,
    user: toPublicUser(user),
    token: access.token,
    expiresAt: access.expiresAt,
    sessionId: session.id,
  };
}

export function refreshSessionFromBearer(req: Request): RefreshResult | null {
  const verified = verifyAccessTokenWithSession(extractBearerToken(req));
  if (!verified) return null;
  touchSessionExpiry(verified.session.id, REFRESH_TOKEN_TTL_MS);
  const access = signAccessToken(verified.user.id, verified.session.id);
  return {
    ok: true,
    user: verified.user,
    token: access.token,
    expiresAt: access.expiresAt,
    sessionId: verified.session.id,
  };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const verified = verifyAccessTokenWithSession(token);
  if (verified) {
    req.user = verified.user;
    req.sessionId = verified.session.id;
    next();
    return;
  }

  // Fallback to valid HttpOnly refresh cookie if bearer token is absent or just expired
  const isSafeMethod = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  if (isSafeMethod || verifyCookieCsrf(req)) {
    const cookieAuth = verifyRefreshCookieReadOnly(req);
    if (cookieAuth) {
      req.user = cookieAuth.user;
      req.sessionId = cookieAuth.session.id;
      next();
      return;
    }
  }

  res.status(401).json({
    error: 'Access token expired or missing.',
    code: 'ACCESS_TOKEN_EXPIRED',
  });
}

export function registerUserAccount(
  req: Request,
  res: Response,
  input: {
    name: string;
    email: string;
    password: string;
    rememberMe?: boolean;
  }
): { user: PublicUser; token: string; expiresAt: number } {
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
  return { user: issued.user, token: issued.token, expiresAt: issued.expiresAt };
}

export function authenticateUserAccount(
  req: Request,
  res: Response,
  input: {
    email: string;
    password: string;
    rememberMe?: boolean;
  }
): { user: PublicUser; token: string; expiresAt: number } {
  const cleanEmail = input.email.trim().toLowerCase();
  const user = findUserByEmail(cleanEmail);
  if (!user || !verifyPassword(input.password, user.passwordHash)) {
    throw new Error('Invalid email or password.');
  }
  const rememberMe = typeof input.rememberMe === 'boolean' ? input.rememberMe : user.rememberMe;
  const updatedUser = recordUserLogin(user.id, rememberMe) ?? user;
  const issued = issueNewSessionCredentials(req, res, updatedUser, rememberMe);
  return { user: issued.user, token: issued.token, expiresAt: issued.expiresAt };
}

export function signOutSessionFromRequest(req: Request, res: Response, authenticatedSessionId?: string): void {
  if (authenticatedSessionId) {
    graceRotatedSecrets.delete(authenticatedSessionId);
    revokeSessionById(authenticatedSessionId);
  } else {
    const cookies = parseCookies(req);
    const parsed = parseRefreshCookieValue(cookies[REFRESH_COOKIE_NAME]);
    if (parsed) {
      graceRotatedSecrets.delete(parsed.sessionId);
      revokeSessionById(parsed.sessionId);
    }
  }
  clearRefreshCookie(req, res);
}
