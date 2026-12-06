import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  deleteMongoMany,
  deleteMongoRecord,
  deleteMongoUserCascade,
  ensureMongoCanonicalSigningSecret,
  fetchMongoSessionAndUser,
  fetchMongoUserByEmail,
  getMongoDb,
  loadStoreFromMongo,
  persistStoreToMongo,
  updateMongoMany,
  upsertMongoAuthBundle,
  upsertMongoRecord,
  waitForMongoPersistQueue,
} from './mongoAtlas.ts';

function resolveWritableDataDir(): string {
  const candidates = [
    process.env.NOVA_DATA_DIR?.trim(),
    path.resolve(process.cwd(), 'data'),
    path.join(os.tmpdir(), 'nova-data'),
  ].filter((v): v is string => Boolean(v));

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, `.write-probe-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return dir;
    } catch {
      // Try next writable directory (e.g. /tmp on read-only serverless environments)
    }
  }
  return path.join(os.tmpdir(), 'nova-data');
}

export const DATA_DIR = resolveWritableDataDir();
export const UPLOAD_DIR = path.resolve(DATA_DIR, 'uploads');
export const JSON_DB_PATH = path.resolve(DATA_DIR, 'nova-db.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  rememberMe: boolean;
  lastLoginAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface SessionRecord {
  id: string;
  tokenHash: string;
  previousTokenHash?: string | null;
  rotatedAt?: number;
  retiredHashes?: string[];
  userId: string;
  rememberMe: boolean;
  neverExpires: boolean;
  deviceLabel?: string;
  expiresAt: number;
  lastUsedAt?: number;
  revokedAt?: number | null;
  createdAt: number;
}

export interface ProjectRecord {
  id: string;
  userId: string;
  name: string;
  description: string;
  techStack: string;
  architectureNotes: string;
  constraints: string;
  createdAt: number;
  updatedAt: number;
}

export interface ConversationRecord {
  id: string;
  userId: string;
  title: string;
  projectId: string | null;
  modelPreference: string;
  summary: string;
  createdAt: number;
  updatedAt: number;
}

export interface MessageAttachmentRef {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  previewUrl: string | null;
  url: string;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface GeneratedImageRef {
  id: string;
  prompt: string;
  url: string;
  provider: string;
}

export interface MessageRecord {
  id: string;
  userId: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments: MessageAttachmentRef[];
  providerId: string | null;
  modelId: string | null;
  grounding: GroundingSource[];
  generatedImages: GeneratedImageRef[];
  createdAt: number;
}

export interface MemoryRecord {
  id: string;
  userId: string;
  category: 'preference' | 'personal' | 'project' | 'decision' | 'fact';
  projectId: string | null;
  content: string;
  embedding: number[] | null;
  sourceConversationId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface AttachmentRecord {
  id: string;
  userId: string;
  filename: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  extractedText: string;
  metadata: Record<string, unknown>;
  storagePath: string;
  previewPath: string | null;
  createdAt: number;
}

export interface NovaSettings {
  userName: string;
  theme: 'dark' | 'midnight' | 'light';
  language: string;
  primaryProvider: string;
  autoFallback: boolean;
  voiceName: string;
  speechSpeed: number;
  enableWebSearch: boolean;
  enableMemoryExtraction: boolean;
  enableNotifications: boolean;
  responseStyle: 'balanced' | 'concise' | 'detailed';
}

export interface ProviderHealthRecord {
  providerId: string;
  status: string;
  lastSuccessAt: number | null;
  lastCheckedAt?: number | null;
  lastError: string | null;
  cooldownUntil: number;
  failureCount: number;
  successCount?: number;
  totalRequests?: number;
  avgLatencyMs?: number | null;
}

interface NovaJsonSchema {
  signingSecret?: string;
  users: UserRecord[];
  sessions: SessionRecord[];
  projects: ProjectRecord[];
  conversations: ConversationRecord[];
  messages: MessageRecord[];
  memories: MemoryRecord[];
  attachments: AttachmentRecord[];
  settingsByUser: Record<string, NovaSettings>;
  providerHealth: Record<string, ProviderHealthRecord>;
}

const DEFAULT_SETTINGS: NovaSettings = {
  userName: '',
  theme: 'dark',
  language: 'en',
  primaryProvider: 'auto',
  autoFallback: true,
  voiceName: 'Zephyr',
  speechSpeed: 1.0,
  enableWebSearch: true,
  enableMemoryExtraction: true,
  enableNotifications: false,
  responseStyle: 'balanced',
};

function createEmptyDb(): NovaJsonSchema {
  return {
    users: [],
    sessions: [],
    projects: [],
    conversations: [],
    messages: [],
    memories: [],
    attachments: [],
    settingsByUser: {},
    providerHealth: {},
  };
}

function loadJsonDb(): NovaJsonSchema {
  if (!fs.existsSync(JSON_DB_PATH)) {
    const empty = createEmptyDb();
    persistJsonDb(empty);
    return empty;
  }
  const raw = fs.readFileSync(JSON_DB_PATH, 'utf8');
  if (!raw.trim()) {
    const empty = createEmptyDb();
    persistJsonDb(empty);
    return empty;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<NovaJsonSchema>;
    const normalizedUsers: UserRecord[] = Array.isArray(parsed.users)
      ? parsed.users
          .filter((u) => u && typeof u.id === 'string' && typeof u.email === 'string')
          .map((u) => {
            const created = typeof u.createdAt === 'number' ? u.createdAt : Date.now();
            return {
              ...u,
              email: u.email.trim().toLowerCase(),
              rememberMe: typeof u.rememberMe === 'boolean' ? u.rememberMe : true,
              lastLoginAt: typeof u.lastLoginAt === 'number' ? u.lastLoginAt : created,
              createdAt: created,
              updatedAt: typeof u.updatedAt === 'number' ? u.updatedAt : created,
            };
          })
      : [];

    const normalizedSessions: SessionRecord[] = Array.isArray(parsed.sessions)
      ? parsed.sessions
          .filter((s) => s && typeof s.userId === 'string' && s.userId.length > 0)
          .map((s) => ({
            ...s,
            id: s.id || crypto.randomUUID(),
            rememberMe: typeof s.rememberMe === 'boolean' ? s.rememberMe : true,
            neverExpires: s.revokedAt ? false : true,
            retiredHashes: Array.isArray(s.retiredHashes) ? s.retiredHashes : [],
            revokedAt: s.revokedAt ?? null,
          }))
      : [];

    return {
      signingSecret: typeof parsed.signingSecret === 'string' ? parsed.signingSecret : undefined,
      users: normalizedUsers,
      sessions: normalizedSessions,
      projects: Array.isArray(parsed.projects)
        ? parsed.projects.filter((p) => p && typeof p.userId === 'string' && p.userId.length > 0)
        : [],
      conversations: Array.isArray(parsed.conversations)
        ? parsed.conversations.filter((c) => c && typeof c.userId === 'string' && c.userId.length > 0)
        : [],
      messages: Array.isArray(parsed.messages)
        ? parsed.messages.filter((m) => m && typeof m.userId === 'string' && m.userId.length > 0)
        : [],
      memories: Array.isArray(parsed.memories)
        ? parsed.memories.filter((m) => m && typeof m.userId === 'string' && m.userId.length > 0)
        : [],
      attachments: Array.isArray(parsed.attachments)
        ? parsed.attachments.filter((a) => a && typeof a.userId === 'string' && a.userId.length > 0)
        : [],
      settingsByUser:
        parsed.settingsByUser && typeof parsed.settingsByUser === 'object'
          ? parsed.settingsByUser
          : {},
      providerHealth:
        parsed.providerHealth && typeof parsed.providerHealth === 'object'
          ? parsed.providerHealth
          : {},
    };
  } catch (err) {
    const backupPath = `${JSON_DB_PATH}.corrupt.${Date.now()}.bak`;
    try {
      fs.copyFileSync(JSON_DB_PATH, backupPath);
    } catch {
      // Ignore backup error
    }
    throw new Error(`Failed to parse ${JSON_DB_PATH}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function persistJsonDb(data: NovaJsonSchema): void {
  const tmpPath = `${JSON_DB_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, JSON_DB_PATH);
}

const store: NovaJsonSchema = loadJsonDb();

let mongoHydrated = !process.env.MONGODB_URI?.trim();
let mongoDirty = false;
let hydratePromise: Promise<{ ready: boolean; mongoConfigured: boolean }> | null = null;
let lastMongoSyncPromise: Promise<boolean> = Promise.resolve(true);

function normalizeUserRecord(u: UserRecord): UserRecord {
  const created = typeof u.createdAt === 'number' ? u.createdAt : Date.now();
  return {
    ...u,
    email: u.email.trim().toLowerCase(),
    rememberMe: typeof u.rememberMe === 'boolean' ? u.rememberMe : true,
    lastLoginAt: typeof u.lastLoginAt === 'number' ? u.lastLoginAt : created,
    createdAt: created,
    updatedAt: typeof u.updatedAt === 'number' ? u.updatedAt : created,
  };
}

function normalizeSessionRecord(s: SessionRecord): SessionRecord {
  return {
    ...s,
    id: s.id || crypto.randomUUID(),
    rememberMe: typeof s.rememberMe === 'boolean' ? s.rememberMe : true,
    neverExpires: s.revokedAt ? false : true,
    retiredHashes: Array.isArray(s.retiredHashes) ? s.retiredHashes : [],
    revokedAt: s.revokedAt ?? null,
  };
}

export function isMongoConfigured(): boolean {
  return Boolean(process.env.MONGODB_URI?.trim());
}

export function isStoreHydrated(): boolean {
  return mongoHydrated;
}

export async function ensureStoreReady(): Promise<{ ready: boolean; mongoConfigured: boolean }> {
  if (!isMongoConfigured()) {
    mongoHydrated = true;
    return { ready: true, mongoConfigured: false };
  }

  if (mongoHydrated) {
    if (mongoDirty) {
      void flushMongoPersistence();
    }
    return { ready: true, mongoConfigured: true };
  }

  if (hydratePromise) {
    return hydratePromise;
  }

  hydratePromise = (async () => {
    try {
      const mongoData = await loadStoreFromMongo();
      if (!mongoData) {
        return { ready: false, mongoConfigured: true };
      }

      const hasMongoContent =
        Boolean(mongoData.signingSecret) ||
        (mongoData.users?.length ?? 0) > 0 ||
        (mongoData.sessions?.length ?? 0) > 0 ||
        (mongoData.conversations?.length ?? 0) > 0;

      if (hasMongoContent) {
        if (mongoData.signingSecret) store.signingSecret = mongoData.signingSecret;
        if (Array.isArray(mongoData.users)) {
          store.users = mongoData.users.map(normalizeUserRecord);
        }
        if (Array.isArray(mongoData.sessions)) {
          store.sessions = mongoData.sessions.map(normalizeSessionRecord);
        }
        if (Array.isArray(mongoData.projects)) store.projects = mongoData.projects;
        if (Array.isArray(mongoData.conversations)) store.conversations = mongoData.conversations;
        if (Array.isArray(mongoData.messages)) store.messages = mongoData.messages;
        if (Array.isArray(mongoData.memories)) store.memories = mongoData.memories;
        if (Array.isArray(mongoData.attachments)) store.attachments = mongoData.attachments;
        if (Object.keys(mongoData.settingsByUser || {}).length) {
          store.settingsByUser = { ...store.settingsByUser, ...mongoData.settingsByUser };
        }
        if (!store.signingSecret || store.signingSecret.length < 32) {
          const generatedSecret = crypto.randomBytes(32).toString('hex');
          store.signingSecret = await ensureMongoCanonicalSigningSecret(generatedSecret);
        }
        rebuildIndexes();
        persistJsonDb(store);
      } else {
        if (!store.signingSecret || store.signingSecret.length < 32) {
          store.signingSecret = crypto.randomBytes(32).toString('hex');
        }
        store.signingSecret = await ensureMongoCanonicalSigningSecret(store.signingSecret);
        rebuildIndexes();
        persistJsonDb(store);
        await persistStoreToMongo(store);
      }

      mongoHydrated = true;
      mongoDirty = false;
      return { ready: true, mongoConfigured: true };
    } catch (err) {
      console.error('MongoDB cold-start hydration failed:', err);
      return { ready: false, mongoConfigured: true };
    } finally {
      hydratePromise = null;
    }
  })();

  return hydratePromise;
}

// Explicit per-userId and ID indexes for O(1) lookup and strict tenant isolation
const usersByIdIdx = new Map<string, UserRecord>();
const usersByEmailIdx = new Map<string, UserRecord>();
const sessionsByIdIdx = new Map<string, SessionRecord>();
const projectsByUserIdx = new Map<string, ProjectRecord[]>();
const conversationsByUserIdx = new Map<string, ConversationRecord[]>();
const memoriesByUserIdx = new Map<string, MemoryRecord[]>();
const attachmentsByUserIdx = new Map<string, AttachmentRecord[]>();

function pushToUserIndex<T>(map: Map<string, T[]>, userId: string, item: T): void {
  let list = map.get(userId);
  if (!list) {
    list = [];
    map.set(userId, list);
  }
  list.push(item);
}

function rebuildIndexes(): void {
  usersByIdIdx.clear();
  usersByEmailIdx.clear();
  sessionsByIdIdx.clear();
  projectsByUserIdx.clear();
  conversationsByUserIdx.clear();
  memoriesByUserIdx.clear();
  attachmentsByUserIdx.clear();

  for (const u of store.users) {
    usersByIdIdx.set(u.id, u);
    usersByEmailIdx.set(u.email, u);
  }
  for (const s of store.sessions) {
    sessionsByIdIdx.set(s.id, s);
  }
  for (const p of store.projects) {
    pushToUserIndex(projectsByUserIdx, p.userId, p);
  }
  for (const c of store.conversations) {
    pushToUserIndex(conversationsByUserIdx, c.userId, c);
  }
  for (const m of store.memories) {
    pushToUserIndex(memoriesByUserIdx, m.userId, m);
  }
  for (const a of store.attachments) {
    pushToUserIndex(attachmentsByUserIdx, a.userId, a);
  }
}

rebuildIndexes();

function upsertInMemoryUser(user: UserRecord): void {
  const normalized = normalizeUserRecord(user);
  const idx = store.users.findIndex((u) => u.id === normalized.id);
  if (idx === -1) {
    store.users.push(normalized);
  } else {
    store.users[idx] = normalized;
  }
}

function upsertInMemorySession(session: SessionRecord): void {
  const normalized = normalizeSessionRecord(session);
  const idx = store.sessions.findIndex((s) => s.id === normalized.id);
  if (idx === -1) {
    store.sessions.push(normalized);
  } else {
    store.sessions[idx] = normalized;
  }
}

function saveStoreLocalOnly(): void {
  rebuildIndexes();
  persistJsonDb(store);
}

function trackMongoWrite(promise: Promise<boolean>): void {
  lastMongoSyncPromise = promise
    .then((ok) => {
      if (!ok) mongoDirty = true;
      return ok;
    })
    .catch((err) => {
      mongoDirty = true;
      console.error('Background MongoDB persistence failed:', err);
      return false;
    });
}

function queueMongoOp(op: () => Promise<boolean>): void {
  if (!isMongoConfigured()) return;
  if (mongoHydrated) {
    trackMongoWrite(op());
  } else {
    mongoDirty = true;
  }
}

export async function flushMongoPersistence(): Promise<boolean> {
  if (!isMongoConfigured()) return true;
  try {
    await lastMongoSyncPromise;
    await waitForMongoPersistQueue();
    if (mongoDirty && mongoHydrated) {
      const ok = await persistStoreToMongo(store);
      mongoDirty = !ok;
      return ok;
    }
    return !mongoDirty;
  } catch {
    mongoDirty = true;
    return false;
  }
}

export async function syncSessionFromMongo(
  sessionId: string
): Promise<'ok' | 'db_unavailable'> {
  if (!isMongoConfigured()) return 'ok';
  const res = await fetchMongoSessionAndUser(sessionId);
  if (res === null) {
    return 'db_unavailable';
  }
  let changed = false;
  if (res.signingSecret && res.signingSecret !== store.signingSecret) {
    store.signingSecret = res.signingSecret;
    changed = true;
  }
  if (res.session) {
    upsertInMemorySession(res.session as SessionRecord);
    changed = true;
  }
  if (res.user) {
    upsertInMemoryUser(res.user as UserRecord);
    changed = true;
  }
  if (changed) {
    rebuildIndexes();
    persistJsonDb(store);
  }
  return 'ok';
}

export async function syncUserByEmailFromMongo(
  email: string
): Promise<'ok' | 'db_unavailable'> {
  if (!isMongoConfigured()) return 'ok';
  const res = await fetchMongoUserByEmail(email);
  if (res === null) {
    return 'db_unavailable';
  }
  if (res.found && res.user) {
    upsertInMemoryUser(res.user as UserRecord);
    rebuildIndexes();
    persistJsonDb(store);
  }
  return 'ok';
}

export async function persistAuthBundleToMongo(opts: {
  userId?: string;
  sessionId?: string;
  includeSettings?: boolean;
}): Promise<boolean> {
  if (!isMongoConfigured()) return true;
  const user = opts.userId ? usersByIdIdx.get(opts.userId) : undefined;
  const session = opts.sessionId ? sessionsByIdIdx.get(opts.sessionId) : undefined;
  const settings =
    opts.includeSettings && opts.userId && store.settingsByUser[opts.userId]
      ? { userId: opts.userId, value: store.settingsByUser[opts.userId] }
      : undefined;
  const ok = await upsertMongoAuthBundle({
    signingSecret: store.signingSecret,
    user,
    session,
    settings,
  });
  if (!ok) {
    mongoDirty = true;
  }
  return ok;
}

export function getOrCreateSigningSecret(): string {
  if (store.signingSecret && store.signingSecret.length >= 32) {
    return store.signingSecret;
  }
  store.signingSecret = crypto.randomBytes(32).toString('hex');
  saveStoreLocalOnly();
  queueMongoOp(async () => {
    store.signingSecret = await ensureMongoCanonicalSigningSecret(store.signingSecret!);
    persistJsonDb(store);
    return true;
  });
  return store.signingSecret;
}

export async function getDatabaseHealth(): Promise<{ status: string; connected: boolean; driver: string }> {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    return { status: 'local_json_active', connected: false, driver: 'file' };
  }
  const db = await getMongoDb();
  return {
    status: db ? 'mongodb_atlas_connected' : 'mongodb_uri_unreachable',
    connected: Boolean(db),
    driver: 'mongodb',
  };
}

// Clean up legacy SQLite files if present so JSON DB is single source of truth
for (const legacyFile of ['nova.db', 'nova.db-wal', 'nova.db-shm']) {
  const p = path.resolve(DATA_DIR, legacyFile);
  if (fs.existsSync(p)) {
    try {
      fs.unlinkSync(p);
    } catch {
      // Ignore cleanup errors
    }
  }
}

// Users & Sessions
export function findUserByEmail(email: string): UserRecord | null {
  const normalized = email.trim().toLowerCase();
  return usersByEmailIdx.get(normalized) ?? null;
}

export function findUserById(id: string): UserRecord | null {
  return usersByIdIdx.get(id) ?? null;
}

export function createUser(input: {
  name: string;
  email: string;
  passwordHash: string;
  rememberMe?: boolean;
}): UserRecord {
  const now = Date.now();
  const user: UserRecord = {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    email: input.email.trim().toLowerCase(),
    passwordHash: input.passwordHash,
    rememberMe: input.rememberMe !== false,
    lastLoginAt: now,
    createdAt: now,
    updatedAt: now,
  };
  store.users.push(user);
  store.settingsByUser[user.id] = {
    ...DEFAULT_SETTINGS,
    userName: user.name,
  };
  saveStoreLocalOnly();
  queueMongoOp(() =>
    upsertMongoAuthBundle({
      user,
      settings: { userId: user.id, value: store.settingsByUser[user.id] },
    })
  );
  return user;
}

export function recordUserLogin(userId: string, rememberMe?: boolean): UserRecord | null {
  const idx = store.users.findIndex((u) => u.id === userId);
  if (idx === -1) return null;
  const now = Date.now();
  const existing = store.users[idx];
  const updated: UserRecord = {
    ...existing,
    rememberMe: typeof rememberMe === 'boolean' ? rememberMe : existing.rememberMe,
    lastLoginAt: now,
    updatedAt: now,
  };
  store.users[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('users', { id: updated.id }, updated));
  return updated;
}

export function updateUserName(userId: string, name: string): UserRecord | null {
  const idx = store.users.findIndex((u) => u.id === userId);
  if (idx === -1) return null;
  const clean = name.trim().slice(0, 80);
  if (!clean) return null;
  const updated: UserRecord = { ...store.users[idx], name: clean, updatedAt: Date.now() };
  store.users[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('users', { id: updated.id }, updated));
  return updated;
}

export function updateUserProfile(
  userId: string,
  patch: { name?: string; rememberMe?: boolean }
): UserRecord | null {
  const idx = store.users.findIndex((u) => u.id === userId);
  if (idx === -1) return null;
  const existing = store.users[idx];
  const cleanName = patch.name !== undefined ? patch.name.trim().slice(0, 80) : existing.name;
  if (!cleanName) return null;
  const updated: UserRecord = {
    ...existing,
    name: cleanName,
    rememberMe: typeof patch.rememberMe === 'boolean' ? patch.rememberMe : existing.rememberMe,
    updatedAt: Date.now(),
  };
  store.users[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('users', { id: updated.id }, updated));
  return updated;
}

export function deleteUserAccount(userId: string): boolean {
  const before = store.users.length;
  store.users = store.users.filter((u) => u.id !== userId);
  if (store.users.length === before) return false;

  const userAttachments = store.attachments.filter((a) => a.userId === userId);
  for (const att of userAttachments) {
    try {
      const resolved = path.resolve(att.storagePath);
      if (resolved.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
      if (att.previewPath) {
        const resolvedPreview = path.resolve(att.previewPath);
        if (resolvedPreview.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolvedPreview)) {
          fs.unlinkSync(resolvedPreview);
        }
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  store.sessions = store.sessions.filter((s) => s.userId !== userId);
  store.projects = store.projects.filter((p) => p.userId !== userId);
  store.conversations = store.conversations.filter((c) => c.userId !== userId);
  store.messages = store.messages.filter((m) => m.userId !== userId);
  store.memories = store.memories.filter((m) => m.userId !== userId);
  store.attachments = store.attachments.filter((a) => a.userId !== userId);
  delete store.settingsByUser[userId];
  saveStoreLocalOnly();
  queueMongoOp(() => deleteMongoUserCascade(userId));
  return true;
}

export function createSession(
  userId: string,
  tokenHash: string,
  ttlMs: number,
  deviceLabel?: string,
  rememberMe = true
): SessionRecord {
  const now = Date.now();
  // Prune ONLY sessions that were explicitly revoked > 7 days ago.
  // Never prune active sessions.
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  store.sessions = store.sessions.filter((s) => {
    if (s.revokedAt && now - s.revokedAt > sevenDaysMs) return false;
    return true;
  });
  const rec: SessionRecord = {
    id: crypto.randomUUID(),
    tokenHash,
    previousTokenHash: null,
    rotatedAt: now,
    retiredHashes: [],
    userId,
    rememberMe,
    neverExpires: true,
    deviceLabel: deviceLabel?.slice(0, 120),
    expiresAt: now + ttlMs,
    lastUsedAt: now,
    revokedAt: null,
    createdAt: now,
  };
  store.sessions.push(rec);
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('sessions', { id: rec.id }, rec));
  return rec;
}

export function findSessionById(sessionId: string): SessionRecord | null {
  const session = sessionsByIdIdx.get(sessionId) ?? null;
  if (!session) return null;
  if (session.revokedAt) return null;
  return session;
}

export function findSessionByTokenHash(tokenHash: string): SessionRecord | null {
  const session = store.sessions.find((s) => s.tokenHash === tokenHash);
  if (!session) return null;
  if (session.revokedAt) return null;
  return session;
}

export function getRawSessionForRefresh(sessionId: string): SessionRecord | null {
  return sessionsByIdIdx.get(sessionId) ?? null;
}

export function rotateSessionRefreshToken(
  sessionId: string,
  newTokenHash: string,
  ttlMs: number
): SessionRecord | null {
  const idx = store.sessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) return null;
  const session = store.sessions[idx];
  const now = Date.now();
  const retired = [...(session.retiredHashes ?? [])];
  if (session.previousTokenHash && session.previousTokenHash !== newTokenHash) {
    retired.push(session.previousTokenHash);
  }
  const updated: SessionRecord = {
    ...session,
    previousTokenHash: session.tokenHash,
    tokenHash: newTokenHash,
    rotatedAt: now,
    neverExpires: true,
    retiredHashes: retired.slice(-24),
    lastUsedAt: now,
    expiresAt: now + ttlMs,
  };
  store.sessions[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('sessions', { id: updated.id }, updated));
  return updated;
}

export function touchSessionExpiry(sessionId: string, ttlMs: number): SessionRecord | null {
  const idx = store.sessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) return null;
  const now = Date.now();
  const existing = store.sessions[idx];
  // Avoid hammering disk & MongoDB on rapid reads if touched within the last 5 minutes
  if (existing.lastUsedAt && now - existing.lastUsedAt < 5 * 60 * 1000 && existing.neverExpires) {
    return existing;
  }
  const updated: SessionRecord = {
    ...existing,
    neverExpires: true,
    lastUsedAt: now,
    expiresAt: now + ttlMs,
  };
  store.sessions[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('sessions', { id: updated.id }, updated));
  return updated;
}

export function revokeSessionById(sessionId: string): void {
  const idx = store.sessions.findIndex((s) => s.id === sessionId);
  if (idx === -1) return;
  const updated: SessionRecord = {
    ...store.sessions[idx],
    revokedAt: Date.now(),
  };
  store.sessions[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('sessions', { id: updated.id }, updated));
}

export function deleteSessionByTokenHash(tokenHash: string): void {
  const idx = store.sessions.findIndex((s) => s.tokenHash === tokenHash);
  if (idx === -1) return;
  const updated: SessionRecord = {
    ...store.sessions[idx],
    revokedAt: Date.now(),
  };
  store.sessions[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('sessions', { id: updated.id }, updated));
}

// Settings (per-user)
export function getSettings(userId: string): NovaSettings {
  const existing = store.settingsByUser[userId];
  return { ...DEFAULT_SETTINGS, ...(existing ?? {}) };
}

export function updateSettings(userId: string, patch: Partial<NovaSettings>): NovaSettings {
  const current = getSettings(userId);
  const next: NovaSettings = { ...current };
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof NovaSettings>) {
    if (patch[key] !== undefined) {
      (next as unknown as Record<string, unknown>)[key] = patch[key];
    }
  }
  store.settingsByUser[userId] = next;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('settings', { userId }, { userId, ...next }));
  return next;
}

// Projects (per-user, indexed by userId)
export function listProjects(userId: string): ProjectRecord[] {
  return [...(projectsByUserIdx.get(userId) ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getProject(id: string, userId: string): ProjectRecord | null {
  return (projectsByUserIdx.get(userId) ?? []).find((p) => p.id === id) ?? null;
}

export function createProject(
  userId: string,
  input: {
    name: string;
    description?: string;
    techStack?: string;
    architectureNotes?: string;
    constraints?: string;
  }
): ProjectRecord {
  const now = Date.now();
  const rec: ProjectRecord = {
    id: crypto.randomUUID(),
    userId,
    name: input.name.trim(),
    description: (input.description ?? '').trim(),
    techStack: (input.techStack ?? '').trim(),
    architectureNotes: (input.architectureNotes ?? '').trim(),
    constraints: (input.constraints ?? '').trim(),
    createdAt: now,
    updatedAt: now,
  };
  store.projects.push(rec);
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('projects', { id: rec.id }, rec));
  return rec;
}

export function updateProject(
  id: string,
  userId: string,
  patch: Partial<{
    name: string;
    description: string;
    techStack: string;
    architectureNotes: string;
    constraints: string;
  }>
): ProjectRecord | null {
  const idx = store.projects.findIndex((p) => p.id === id && p.userId === userId);
  if (idx === -1) return null;
  const existing = store.projects[idx];
  const updated: ProjectRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    description: patch.description !== undefined ? patch.description.trim() : existing.description,
    techStack: patch.techStack !== undefined ? patch.techStack.trim() : existing.techStack,
    architectureNotes:
      patch.architectureNotes !== undefined
        ? patch.architectureNotes.trim()
        : existing.architectureNotes,
    constraints: patch.constraints !== undefined ? patch.constraints.trim() : existing.constraints,
    updatedAt: Date.now(),
  };
  store.projects[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('projects', { id: updated.id }, updated));
  return updated;
}

export function deleteProject(id: string, userId: string): boolean {
  const before = store.projects.length;
  store.projects = store.projects.filter((p) => !(p.id === id && p.userId === userId));
  if (store.projects.length === before) return false;
  for (const c of store.conversations) {
    if (c.userId === userId && c.projectId === id) c.projectId = null;
  }
  for (const m of store.memories) {
    if (m.userId === userId && m.projectId === id) m.projectId = null;
  }
  saveStoreLocalOnly();
  queueMongoOp(async () => {
    const ok1 = await deleteMongoRecord('projects', { id, userId });
    const ok2 = await updateMongoMany('conversations', { userId, projectId: id }, { projectId: null });
    const ok3 = await updateMongoMany('memories', { userId, projectId: id }, { projectId: null });
    return ok1 && ok2 && ok3;
  });
  return true;
}

// Conversations (per-user, indexed by userId)
export function listConversations(userId: string, search?: string): ConversationRecord[] {
  const userConvs = conversationsByUserIdx.get(userId) ?? [];
  const q = search?.trim().toLowerCase();
  const filtered = q
    ? userConvs.filter((c) => {
        if (c.title.toLowerCase().includes(q)) return true;
        return store.messages.some(
          (m) => m.conversationId === c.id && m.userId === userId && m.content.toLowerCase().includes(q)
        );
      })
    : userConvs;
  return [...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getConversation(id: string, userId: string): ConversationRecord | null {
  return (conversationsByUserIdx.get(userId) ?? []).find((c) => c.id === id) ?? null;
}

export function createConversation(
  userId: string,
  input?: {
    id?: string;
    title?: string;
    projectId?: string | null;
    modelPreference?: string;
  }
): ConversationRecord {
  let assignedId = input?.id;
  if (assignedId) {
    const existing = store.conversations.find((c) => c.id === assignedId && c.userId === userId);
    if (existing) return existing;
    const collisionWithOtherUser = store.conversations.some(
      (c) => c.id === assignedId && c.userId !== userId
    );
    if (collisionWithOtherUser) {
      assignedId = crypto.randomUUID();
    }
  }
  const safeProjectId =
    input?.projectId && getProject(input.projectId, userId) ? input.projectId : null;
  const now = Date.now();
  const rec: ConversationRecord = {
    id: assignedId || crypto.randomUUID(),
    userId,
    title: (input?.title ?? 'New conversation').trim(),
    projectId: safeProjectId,
    modelPreference: input?.modelPreference ?? 'auto',
    summary: '',
    createdAt: now,
    updatedAt: now,
  };
  store.conversations.push(rec);
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('conversations', { id: rec.id }, rec));
  return rec;
}

export function updateConversation(
  id: string,
  userId: string,
  patch: Partial<{
    title: string;
    projectId: string | null;
    modelPreference: string;
    summary: string;
  }>
): ConversationRecord | null {
  const idx = store.conversations.findIndex((c) => c.id === id && c.userId === userId);
  if (idx === -1) return null;
  const existing = store.conversations[idx];
  const nextProjectId =
    patch.projectId === undefined
      ? existing.projectId
      : patch.projectId && getProject(patch.projectId, userId)
        ? patch.projectId
        : null;
  const updated: ConversationRecord = {
    ...existing,
    title: patch.title !== undefined ? patch.title.trim() : existing.title,
    projectId: nextProjectId,
    modelPreference:
      patch.modelPreference !== undefined ? patch.modelPreference : existing.modelPreference,
    summary: patch.summary !== undefined ? patch.summary : existing.summary,
    updatedAt: Date.now(),
  };
  store.conversations[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('conversations', { id: updated.id }, updated));
  return updated;
}

export function deleteConversation(id: string, userId: string): boolean {
  const before = store.conversations.length;
  store.conversations = store.conversations.filter((c) => !(c.id === id && c.userId === userId));
  if (store.conversations.length === before) return false;
  store.messages = store.messages.filter(
    (m) => !(m.conversationId === id && m.userId === userId)
  );
  saveStoreLocalOnly();
  queueMongoOp(async () => {
    const ok1 = await deleteMongoRecord('conversations', { id, userId });
    const ok2 = await deleteMongoMany('messages', { conversationId: id, userId });
    return ok1 && ok2;
  });
  return true;
}

export function clearAllConversations(userId: string): void {
  store.conversations = store.conversations.filter((c) => c.userId !== userId);
  store.messages = store.messages.filter((m) => m.userId !== userId);
  saveStoreLocalOnly();
  queueMongoOp(async () => {
    const ok1 = await deleteMongoMany('conversations', { userId });
    const ok2 = await deleteMongoMany('messages', { userId });
    return ok1 && ok2;
  });
}

// Messages (per-user)
export function listMessages(conversationId: string, userId: string): MessageRecord[] {
  return store.messages
    .filter((m) => m.conversationId === conversationId && m.userId === userId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function createMessage(
  userId: string,
  input: {
    id?: string;
    conversationId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    attachments?: MessageAttachmentRef[];
    providerId?: string | null;
    modelId?: string | null;
    grounding?: GroundingSource[];
    generatedImages?: GeneratedImageRef[];
  }
): MessageRecord {
  let assignedId = input.id;
  if (assignedId) {
    const existing = store.messages.find(
      (m) => m.id === assignedId && m.conversationId === input.conversationId && m.userId === userId
    );
    if (existing) return existing;
    if (store.messages.some((m) => m.id === assignedId && m.userId !== userId)) {
      assignedId = crypto.randomUUID();
    }
  }
  const now = Date.now();
  const rec: MessageRecord = {
    id: assignedId || crypto.randomUUID(),
    userId,
    conversationId: input.conversationId,
    role: input.role,
    content: input.content,
    attachments: input.attachments ?? [],
    providerId: input.providerId ?? null,
    modelId: input.modelId ?? null,
    grounding: input.grounding ?? [],
    generatedImages: input.generatedImages ?? [],
    createdAt: now,
  };
  store.messages.push(rec);
  const conv = store.conversations.find(
    (c) => c.id === input.conversationId && c.userId === userId
  );
  if (conv) {
    conv.updatedAt = now;
  }
  saveStoreLocalOnly();
  queueMongoOp(async () => {
    const ok1 = await upsertMongoRecord('messages', { id: rec.id }, rec);
    const ok2 = conv ? await upsertMongoRecord('conversations', { id: conv.id }, conv) : true;
    return ok1 && ok2;
  });
  return rec;
}

export function deleteMessagesFrom(
  conversationId: string,
  userId: string,
  fromCreatedAt: number
): void {
  store.messages = store.messages.filter(
    (m) =>
      !(m.conversationId === conversationId && m.userId === userId && m.createdAt >= fromCreatedAt)
  );
  saveStoreLocalOnly();
  queueMongoOp(() =>
    deleteMongoMany('messages', { conversationId, userId, createdAt: { $gte: fromCreatedAt } })
  );
}

export function getMessage(id: string, userId: string): MessageRecord | null {
  return store.messages.find((m) => m.id === id && m.userId === userId) ?? null;
}

// Memories (per-user, indexed by userId)
export function listMemories(userId: string, projectId?: string | null): MemoryRecord[] {
  const userMemories = memoriesByUserIdx.get(userId) ?? [];
  const filtered = projectId
    ? userMemories.filter((m) => m.projectId === projectId || m.projectId === null)
    : userMemories;
  return [...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function createMemory(
  userId: string,
  input: {
    category: MemoryRecord['category'];
    projectId?: string | null;
    content: string;
    embedding?: number[] | null;
    sourceConversationId?: string | null;
  }
): MemoryRecord {
  const safeProjectId =
    input.projectId && getProject(input.projectId, userId) ? input.projectId : null;
  const now = Date.now();
  const rec: MemoryRecord = {
    id: crypto.randomUUID(),
    userId,
    category: input.category,
    projectId: safeProjectId,
    content: input.content.trim(),
    embedding: input.embedding ?? null,
    sourceConversationId: input.sourceConversationId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  store.memories.push(rec);
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('memories', { id: rec.id }, rec));
  return rec;
}

export function updateMemory(
  id: string,
  userId: string,
  patch: Partial<{ category: MemoryRecord['category']; content: string; projectId: string | null }>
): MemoryRecord | null {
  const idx = store.memories.findIndex((m) => m.id === id && m.userId === userId);
  if (idx === -1) return null;
  const existing = store.memories[idx];
  const nextProjectId =
    patch.projectId === undefined
      ? existing.projectId
      : patch.projectId && getProject(patch.projectId, userId)
        ? patch.projectId
        : null;
  const updated: MemoryRecord = {
    ...existing,
    category: patch.category ?? existing.category,
    content: patch.content !== undefined ? patch.content.trim() : existing.content,
    projectId: nextProjectId,
    updatedAt: Date.now(),
  };
  store.memories[idx] = updated;
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('memories', { id: updated.id }, updated));
  return updated;
}

export function deleteMemory(id: string, userId: string): boolean {
  const before = store.memories.length;
  store.memories = store.memories.filter((m) => !(m.id === id && m.userId === userId));
  if (store.memories.length === before) return false;
  saveStoreLocalOnly();
  queueMongoOp(() => deleteMongoRecord('memories', { id, userId }));
  return true;
}

export function clearMemories(userId: string, projectId?: string | null): void {
  if (projectId) {
    store.memories = store.memories.filter(
      (m) => !(m.userId === userId && m.projectId === projectId)
    );
  } else {
    store.memories = store.memories.filter((m) => m.userId !== userId);
  }
  saveStoreLocalOnly();
  queueMongoOp(() => deleteMongoMany('memories', projectId ? { userId, projectId } : { userId }));
}

// Attachments (per-user, indexed by userId)
export function createAttachmentRecord(
  userId: string,
  input: {
    id?: string;
    filename: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    category: string;
    extractedText: string;
    metadata: Record<string, unknown>;
    storagePath: string;
    previewPath: string | null;
  }
): AttachmentRecord {
  const rec: AttachmentRecord = {
    id: input.id || crypto.randomUUID(),
    userId,
    filename: input.filename,
    originalName: input.originalName,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    category: input.category,
    extractedText: input.extractedText,
    metadata: input.metadata,
    storagePath: input.storagePath,
    previewPath: input.previewPath,
    createdAt: Date.now(),
  };
  store.attachments.push(rec);
  saveStoreLocalOnly();
  queueMongoOp(() => upsertMongoRecord('attachments', { id: rec.id }, rec));
  return rec;
}

export function getAttachment(id: string, userId?: string): AttachmentRecord | null {
  if (userId) {
    return (attachmentsByUserIdx.get(userId) ?? []).find((a) => a.id === id) ?? null;
  }
  return store.attachments.find((a) => a.id === id) ?? null;
}

export function listAttachments(userId: string): AttachmentRecord[] {
  return [...(attachmentsByUserIdx.get(userId) ?? [])].sort((a, b) => b.createdAt - a.createdAt);
}

export function deleteAttachment(id: string, userId: string): boolean {
  const existing = getAttachment(id, userId);
  if (!existing) return false;
  const resolved = path.resolve(existing.storagePath);
  if (resolved.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
  }
  if (existing.previewPath) {
    const resolvedPreview = path.resolve(existing.previewPath);
    if (resolvedPreview.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(resolvedPreview)) {
      fs.unlinkSync(resolvedPreview);
    }
  }
  store.attachments = store.attachments.filter((a) => !(a.id === id && a.userId === userId));
  saveStoreLocalOnly();
  queueMongoOp(() => deleteMongoRecord('attachments', { id, userId }));
  return true;
}

// Provider Health
export function getProviderHealth(providerId: string): ProviderHealthRecord {
  const rec = store.providerHealth[providerId];
  return {
    providerId,
    status: rec?.status ?? 'healthy',
    lastSuccessAt: rec?.lastSuccessAt ?? null,
    lastCheckedAt: rec?.lastCheckedAt ?? null,
    lastError: rec?.lastError ?? null,
    cooldownUntil: rec?.cooldownUntil ?? 0,
    failureCount: rec?.failureCount ?? 0,
    successCount: rec?.successCount ?? 0,
    totalRequests: rec?.totalRequests ?? 0,
    avgLatencyMs: rec?.avgLatencyMs ?? null,
  };
}

export function recordProviderSuccess(providerId: string, latencyMs?: number): void {
  const prev = getProviderHealth(providerId);
  const now = Date.now();
  const prevAvg = prev.avgLatencyMs;
  const nextAvg =
    typeof latencyMs === 'number' && latencyMs > 0
      ? prevAvg
        ? Math.round(prevAvg * 0.7 + latencyMs * 0.3)
        : Math.round(latencyMs)
      : prevAvg ?? null;

  store.providerHealth[providerId] = {
    providerId,
    status: 'healthy',
    lastSuccessAt: now,
    lastCheckedAt: now,
    lastError: null,
    cooldownUntil: 0,
    failureCount: 0,
    successCount: (prev.successCount ?? 0) + 1,
    totalRequests: (prev.totalRequests ?? 0) + 1,
    avgLatencyMs: nextAvg,
  };
  saveStoreLocalOnly();
}

export function recordProviderFailure(
  providerId: string,
  errorMessage: string,
  isQuotaOrRateLimit: boolean,
  cooldownOverrideSec?: number
): void {
  const prev = getProviderHealth(providerId);
  const failures = prev.failureCount + 1;
  const cooldownSeconds =
    cooldownOverrideSec ??
    (isQuotaOrRateLimit
      ? Math.min(60 * Math.pow(2, Math.min(failures - 1, 4)), 900)
      : Math.min(20 * failures, 180));
  const now = Date.now();
  const cooldownUntil = now + cooldownSeconds * 1000;
  store.providerHealth[providerId] = {
    providerId,
    status: 'cooldown',
    lastSuccessAt: prev.lastSuccessAt,
    lastCheckedAt: now,
    lastError: errorMessage.slice(0, 400),
    cooldownUntil,
    failureCount: failures,
    successCount: prev.successCount ?? 0,
    totalRequests: (prev.totalRequests ?? 0) + 1,
    avgLatencyMs: prev.avgLatencyMs ?? null,
  };
  saveStoreLocalOnly();
}

export function recordProviderProbe(
  providerId: string,
  ok: boolean,
  latencyMs?: number,
  errorMessage?: string
): void {
  const prev = getProviderHealth(providerId);
  const now = Date.now();
  if (ok) {
    store.providerHealth[providerId] = {
      ...prev,
      status: prev.cooldownUntil > now ? 'cooldown' : 'healthy',
      lastCheckedAt: now,
      avgLatencyMs:
        typeof latencyMs === 'number' && latencyMs > 0
          ? prev.avgLatencyMs
            ? Math.round(prev.avgLatencyMs * 0.7 + latencyMs * 0.3)
            : Math.round(latencyMs)
          : prev.avgLatencyMs ?? null,
    };
  } else {
    store.providerHealth[providerId] = {
      ...prev,
      lastCheckedAt: now,
      lastError: errorMessage ? errorMessage.slice(0, 400) : prev.lastError,
    };
  }
  saveStoreLocalOnly();
}
