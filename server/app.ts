import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import {
  REFRESH_TOKEN_TTL_MS,
  authenticateUserAccount,
  clearRefreshCookie,
  ensureRequestSessionSynced,
  extractBearerToken,
  refreshSessionFromBearer,
  refreshSessionFromCookie,
  registerUserAccount,
  requireAuth,
  signAccessToken,
  signFileAccessToken,
  signOutSessionFromRequest,
  toPublicUser,
  verifyAccessTokenWithSession,
  verifyBearerToken,
  verifyCookieCsrf,
  verifyFileAccessToken,
  verifyRefreshCookieReadOnly,
  type AuthenticatedRequest,
} from './auth.ts';
import {
  UPLOAD_DIR,
  clearAllConversations,
  clearMemories,
  createConversation,
  createMemory,
  createMessage,
  createProject,
  deleteAttachment,
  deleteConversation,
  deleteMemory,
  deleteMessagesFrom,
  deleteProject,
  deleteUserAccount,
  ensureStoreReady,
  flushMongoPersistence,
  getAttachment,
  getConversation,
  getDatabaseHealth,
  getMessage,
  getProject,
  getSettings,
  isMongoConfigured,
  listAttachments,
  listConversations,
  listMemories,
  listMessages,
  listProjects,
  persistAuthBundleToMongo,
  syncUserByEmailFromMongo,
  touchSessionExpiry,
  updateConversation,
  updateMemory,
  updateProject,
  updateSettings,
  updateUserProfile,
  type MessageAttachmentRef,
} from './db.ts';
import {
  buildAttachmentPartsForPrompt,
  loadUserImageInlinePart,
  processUploadedFile,
} from './files.ts';
import { getGeminiClient, getGeminiTtsClient } from './gemini.ts';
import {
  generateFreeImage,
  getFreeImageGenCapabilities,
  type GenerateImageOptions,
} from './images.ts';
import {
  buildEnrichedChatTurns,
  buildNovaSystemInstruction,
  buildTurnsWithTokenBudget,
  embedText,
  maybeExtractMemories,
  retrieveRelevantMemories,
  summarizeOlderMessagesIfNeeded,
  type ContextMessageInput,
} from './memory.ts';
import {
  discoverAndProbeProviders,
  generateQuickText,
  getRegisteredProviders,
  streamChatWithOrchestration,
  type ChatTurnInput,
} from './providers.ts';

const TMP_UPLOAD_DIR = (() => {
  const localTmp = path.resolve(process.cwd(), 'tmp-uploads');
  try {
    fs.mkdirSync(localTmp, { recursive: true });
    return localTmp;
  } catch {
    const osTmp = path.join(os.tmpdir(), 'nova-tmp-uploads');
    fs.mkdirSync(osTmp, { recursive: true });
    return osTmp;
  }
})();

const upload = multer({
  dest: TMP_UPLOAD_DIR,
  limits: {
    fileSize: 100 * 1024 * 1024,
    files: 12,
  },
});

export const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '25mb' }));

// Health check
app.get('/api/health', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const dbHealth = await getDatabaseHealth();
  res.status(200).json({
    status: 'ok',
    service: 'nova-api',
    ok: true,
    database: dbHealth,
    timestamp: Date.now(),
  });
});

// Ensure store & MongoDB Atlas hydration is complete before serving any API route
app.use('/api', async (req, res, next) => {
  if (req.path === '/health') {
    next();
    return;
  }
  const readiness = await ensureStoreReady();
  if (!readiness.ready) {
    res.status(503).json({
      error: 'Database temporarily unavailable. Retrying shortly.',
      code: 'DATABASE_UNAVAILABLE',
    });
    return;
  }
  next();
});

// Auth endpoints (persistent HttpOnly refresh cookie + short-lived access token)
app.post('/api/auth/signup', async (req, res) => {
  const { name, email, password, rememberMe } = req.body ?? {};
  try {
    const syncStatus = await syncUserByEmailFromMongo(String(email ?? ''));
    if (syncStatus === 'db_unavailable') {
      res.status(503).json({
        error: 'Database temporarily unavailable. Please try again in a moment.',
        code: 'DATABASE_UNAVAILABLE',
      });
      return;
    }
    const result = await registerUserAccount(req, res, {
      name: String(name ?? ''),
      email: String(email ?? ''),
      password: String(password ?? ''),
      rememberMe: typeof rememberMe === 'boolean' ? rememberMe : true,
    });
    res.status(201).json({
      user: result.user,
      token: result.token,
      expiresAt: result.expiresAt,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Sign up failed.' });
  }
});

app.post('/api/auth/signin', async (req, res) => {
  const { email, password, rememberMe } = req.body ?? {};
  try {
    const syncStatus = await syncUserByEmailFromMongo(String(email ?? ''));
    if (syncStatus === 'db_unavailable') {
      res.status(503).json({
        error: 'Database temporarily unavailable. Please try again in a moment.',
        code: 'DATABASE_UNAVAILABLE',
      });
      return;
    }
    const result = await authenticateUserAccount(req, res, {
      email: String(email ?? ''),
      password: String(password ?? ''),
      rememberMe: typeof rememberMe === 'boolean' ? rememberMe : undefined,
    });
    res.json({
      user: result.user,
      token: result.token,
      expiresAt: result.expiresAt,
    });
  } catch (err) {
    res.status(401).json({ error: err instanceof Error ? err.message : 'Invalid credentials.' });
  }
});

app.get('/api/auth/session', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const syncStatus = await ensureRequestSessionSynced(req);
  if (syncStatus === 'db_unavailable') {
    res.status(503).json({
      error: 'Database temporarily unavailable. Retrying shortly.',
      code: 'DATABASE_UNAVAILABLE',
    });
    return;
  }

  let bearer = verifyAccessTokenWithSession(extractBearerToken(req));
  if (bearer) {
    const touched = touchSessionExpiry(bearer.session.id, REFRESH_TOKEN_TTL_MS);
    if (touched && touched !== bearer.session) {
      void persistAuthBundleToMongo({ sessionId: bearer.session.id });
    }
    const nextAccess = signAccessToken(bearer.user.id, bearer.session.id);
    res.json({
      authenticated: true,
      user: bearer.user,
      token: nextAccess.token,
      expiresAt: nextAccess.expiresAt,
    });
    return;
  }

  // Restore session cleanly from persistent HttpOnly refresh cookie without destructive rotation race on startup
  let restored = refreshSessionFromCookie(req, res, { rotate: false });
  if (
    !restored.ok &&
    restored.code !== 'SESSION_REVOKED' &&
    isMongoConfigured() &&
    (restored.code !== 'NO_COOKIE' || Boolean(extractBearerToken(req)))
  ) {
    const forcedSync = await ensureRequestSessionSynced(req, { forceSync: true });
    if (forcedSync === 'db_unavailable') {
      res.status(503).json({
        error: 'Database temporarily unavailable. Retrying shortly.',
        code: 'DATABASE_UNAVAILABLE',
      });
      return;
    }
    bearer = verifyAccessTokenWithSession(extractBearerToken(req));
    if (bearer) {
      const touched = touchSessionExpiry(bearer.session.id, REFRESH_TOKEN_TTL_MS);
      if (touched && touched !== bearer.session) {
        void persistAuthBundleToMongo({ sessionId: bearer.session.id });
      }
      const nextAccess = signAccessToken(bearer.user.id, bearer.session.id);
      res.json({
        authenticated: true,
        user: bearer.user,
        token: nextAccess.token,
        expiresAt: nextAccess.expiresAt,
      });
      return;
    }
    restored = refreshSessionFromCookie(req, res, { rotate: false });
  }

  if (restored.ok) {
    if (restored.mutated) {
      await persistAuthBundleToMongo({ sessionId: restored.sessionId });
    }
    res.json({
      authenticated: true,
      user: restored.user,
      token: restored.token,
      expiresAt: restored.expiresAt,
    });
    return;
  }

  if (restored.code !== 'SESSION_REVOKED' && extractBearerToken(req)) {
    const bearerRestored = refreshSessionFromBearer(req, res);
    if (bearerRestored?.ok) {
      if (bearerRestored.mutated) {
        await persistAuthBundleToMongo({ sessionId: bearerRestored.sessionId });
      }
      res.json({
        authenticated: true,
        user: bearerRestored.user,
        token: bearerRestored.token,
        expiresAt: bearerRestored.expiresAt,
      });
      return;
    }
    if (bearerRestored && !bearerRestored.ok && bearerRestored.code === 'SESSION_REVOKED') {
      res.json({ authenticated: false, code: 'SESSION_REVOKED' });
      return;
    }
  }

  res.json({ authenticated: false, code: restored.code });
});

app.post('/api/auth/refresh', async (req, res) => {
  if (!verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'Invalid request origin.', code: 'CSRF_REJECTED' });
    return;
  }

  const syncStatus = await ensureRequestSessionSynced(req, { forceSync: true });
  if (syncStatus === 'db_unavailable') {
    res.status(503).json({
      error: 'Database temporarily unavailable. Retrying shortly.',
      code: 'DATABASE_UNAVAILABLE',
    });
    return;
  }

  const refreshed = refreshSessionFromCookie(req, res, { rotate: true });
  if (refreshed.ok) {
    if (refreshed.mutated) {
      await persistAuthBundleToMongo({ sessionId: refreshed.sessionId });
    }
    res.json({
      user: refreshed.user,
      token: refreshed.token,
      expiresAt: refreshed.expiresAt,
    });
    return;
  }

  if (refreshed.code !== 'SESSION_REVOKED') {
    const bearerRefreshed = refreshSessionFromBearer(req, res);
    if (bearerRefreshed) {
      if (bearerRefreshed.ok) {
        if (bearerRefreshed.mutated) {
          await persistAuthBundleToMongo({ sessionId: bearerRefreshed.sessionId });
        }
        res.json({
          user: bearerRefreshed.user,
          token: bearerRefreshed.token,
          expiresAt: bearerRefreshed.expiresAt,
        });
        return;
      }
      res.status(401).json({
        error: 'Session has been logged out.',
        code: bearerRefreshed.code,
      });
      return;
    }
  }

  res.status(401).json({
    error: 'Session could not be refreshed. Please sign in.',
    code: refreshed.code,
  });
});

app.post('/api/auth/signout', async (req, res) => {
  if (!verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'Invalid request origin.', code: 'CSRF_REJECTED' });
    return;
  }
  await ensureRequestSessionSynced(req);
  const bearer = verifyAccessTokenWithSession(extractBearerToken(req));
  const cookieAuth = verifyRefreshCookieReadOnly(req);
  const sessionId = bearer?.session.id || cookieAuth?.session.id;
  await signOutSessionFromRequest(req, res, sessionId);
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

app.patch('/api/auth/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { name, rememberMe } = req.body ?? {};
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    res.status(400).json({ error: 'Name must be a non-empty string.' });
    return;
  }
  if (name === undefined && typeof rememberMe !== 'boolean') {
    res.status(400).json({ error: 'No valid account fields provided.' });
    return;
  }
  const updated = updateUserProfile(req.user!.id, {
    name: typeof name === 'string' ? name : undefined,
    rememberMe: typeof rememberMe === 'boolean' ? rememberMe : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  await persistAuthBundleToMongo({ userId: updated.id });
  res.json({ user: toPublicUser(updated) });
});

app.delete('/api/auth/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  if (!verifyCookieCsrf(req)) {
    res.status(403).json({ error: 'Invalid request origin.', code: 'CSRF_REJECTED' });
    return;
  }
  const ok = deleteUserAccount(req.user!.id);
  clearRefreshCookie(req, res);
  if (!ok) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  await flushMongoPersistence();
  res.json({ ok: true });
});

// Settings (authenticated per user)
app.get('/api/settings', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json(getSettings(req.user!.id));
});

app.patch('/api/settings', requireAuth, async (req: AuthenticatedRequest, res) => {
  const updated = updateSettings(req.user!.id, req.body ?? {});
  await flushMongoPersistence();
  res.json(updated);
});

// Internal Capability Summary (normal UX) + Developer Provider Diagnostics
app.get('/api/providers', requireAuth, async (req, res) => {
  const force = req.query.refresh === 'true';
  if (force) {
    await discoverAndProbeProviders(true);
  } else {
    // Keep non-forced discovery asynchronous so serverless cold starts respond immediately
    discoverAndProbeProviders(false).catch(() => undefined);
  }
  res.json({
    imageGeneration: getFreeImageGenCapabilities(),
    voiceLiveAvailable: Boolean(getGeminiClient()),
    voiceLiveWebSocket: !process.env.VERCEL && Boolean(getGeminiClient()),
  });
});

app.get('/api/providers/diagnostics', requireAuth, async (req, res) => {
  const force = req.query.refresh === 'true';
  await discoverAndProbeProviders(force);
  res.json({
    providers: getRegisteredProviders(),
    imageGeneration: getFreeImageGenCapabilities(),
    voiceLiveAvailable: Boolean(getGeminiClient()),
    voiceLiveWebSocket: !process.env.VERCEL && Boolean(getGeminiClient()),
  });
});

// Projects
app.get('/api/projects', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json(listProjects(req.user!.id));
});

app.post('/api/projects', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { name, description, techStack, architectureNotes, constraints } = req.body ?? {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Project name is required.' });
    return;
  }
  const created = createProject(req.user!.id, {
    name,
    description,
    techStack,
    architectureNotes,
    constraints,
  });
  await flushMongoPersistence();
  res.status(201).json(created);
});

app.patch('/api/projects/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { name, description, techStack, architectureNotes, constraints } = req.body ?? {};
  const updated = updateProject(req.params.id, req.user!.id, {
    name: typeof name === 'string' ? name : undefined,
    description: typeof description === 'string' ? description : undefined,
    techStack: typeof techStack === 'string' ? techStack : undefined,
    architectureNotes: typeof architectureNotes === 'string' ? architectureNotes : undefined,
    constraints: typeof constraints === 'string' ? constraints : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  await flushMongoPersistence();
  res.json(updated);
});

app.delete('/api/projects/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const ok = deleteProject(req.params.id, req.user!.id);
  if (!ok) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  await flushMongoPersistence();
  res.json({ ok: true });
});

// Conversations & Messages
app.get('/api/conversations', requireAuth, (req: AuthenticatedRequest, res) => {
  const search = typeof req.query.q === 'string' ? req.query.q : undefined;
  res.json(listConversations(req.user!.id, search));
});

app.post('/api/conversations', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const { title, projectId, modelPreference } = req.body ?? {};
  const safeProjectId =
    typeof projectId === 'string' && projectId && getProject(projectId, userId)
      ? projectId
      : null;
  const conv = createConversation(userId, {
    title: typeof title === 'string' ? title : undefined,
    projectId: safeProjectId,
    modelPreference: typeof modelPreference === 'string' ? modelPreference : undefined,
  });
  await flushMongoPersistence();
  res.status(201).json(conv);
});

// Attachments Upload & Serving
function buildSignedFileUrls(fileId: string, userId: string, hasPreview: boolean) {
  const ft = signFileAccessToken(fileId, userId);
  return {
    url: `/api/files/${fileId}?ft=${ft}`,
    previewUrl: hasPreview ? `/api/files/${fileId}?preview=1&ft=${ft}` : null,
  };
}

app.get('/api/conversations/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const conv = getConversation(req.params.id, userId);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  const messages = listMessages(conv.id, userId).map((m) => ({
    ...m,
    // Keep underlying provider/model identities strictly internal
    providerId: null,
    modelId: null,
    attachments: m.attachments.map((a) => {
      const urls = buildSignedFileUrls(a.id, userId, Boolean(a.previewUrl));
      return {
        ...a,
        url: urls.url,
        previewUrl: urls.previewUrl,
      };
    }),
    generatedImages: m.generatedImages.map((img) => {
      const ft = signFileAccessToken(img.id, userId);
      return {
        ...img,
        provider: 'NOVA',
        url: `/api/files/${img.id}?ft=${ft}`,
      };
    }),
  }));
  res.json({ conversation: conv, messages });
});

app.patch('/api/conversations/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const { title, projectId, modelPreference } = req.body ?? {};
  const safeProjectId =
    projectId === null
      ? null
      : typeof projectId === 'string' && projectId
        ? getProject(projectId, userId)
          ? projectId
          : null
        : undefined;
  const updated = updateConversation(req.params.id, userId, {
    title: typeof title === 'string' ? title : undefined,
    projectId: safeProjectId,
    modelPreference: typeof modelPreference === 'string' ? modelPreference : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  await flushMongoPersistence();
  res.json(updated);
});

app.delete('/api/conversations/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const ok = deleteConversation(req.params.id, req.user!.id);
  if (!ok) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  await flushMongoPersistence();
  res.json({ ok: true });
});

app.delete('/api/conversations', requireAuth, async (req: AuthenticatedRequest, res) => {
  clearAllConversations(req.user!.id);
  await flushMongoPersistence();
  res.json({ ok: true });
});

// Memory Management (Chat Memory in JSON DB)
app.get('/api/memories', requireAuth, (req: AuthenticatedRequest, res) => {
  const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
  res.json(
    listMemories(req.user!.id, projectId).map((m) => ({
      id: m.id,
      category: m.category,
      projectId: m.projectId,
      content: m.content,
      sourceConversationId: m.sourceConversationId,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    }))
  );
});

app.post('/api/memories', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const { category, projectId, content } = req.body ?? {};
  if (!content || typeof content !== 'string' || !content.trim()) {
    res.status(400).json({ error: 'Memory content is required.' });
    return;
  }
  const validCat = ['preference', 'personal', 'project', 'decision', 'fact'].includes(category)
    ? category
    : 'fact';
  const safeProjectId =
    typeof projectId === 'string' && projectId && getProject(projectId, userId)
      ? projectId
      : null;
  const embedding = await embedText(content.trim());
  const created = createMemory(userId, {
    category: validCat,
    projectId: safeProjectId,
    content,
    embedding,
  });
  await flushMongoPersistence();
  res.status(201).json(created);
});

app.patch('/api/memories/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const { category, content, projectId } = req.body ?? {};
  const validCat = ['preference', 'personal', 'project', 'decision', 'fact'].includes(category)
    ? category
    : undefined;
  const safeProjectId =
    projectId === null
      ? null
      : typeof projectId === 'string' && projectId
        ? getProject(projectId, userId)
          ? projectId
          : null
        : undefined;
  const updated = updateMemory(req.params.id, userId, {
    category: validCat,
    content: typeof content === 'string' && content.trim() ? content : undefined,
    projectId: safeProjectId,
  });
  if (!updated) {
    res.status(404).json({ error: 'Memory not found.' });
    return;
  }
  await flushMongoPersistence();
  res.json(updated);
});

app.delete('/api/memories/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const ok = deleteMemory(req.params.id, req.user!.id);
  if (!ok) {
    res.status(404).json({ error: 'Memory not found.' });
    return;
  }
  await flushMongoPersistence();
  res.json({ ok: true });
});

app.delete('/api/memories', requireAuth, async (req: AuthenticatedRequest, res) => {
  const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
  clearMemories(req.user!.id, projectId);
  await flushMongoPersistence();
  res.json({ ok: true });
});

app.get('/api/files', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const list = listAttachments(userId).map((a) => {
    const urls = buildSignedFileUrls(a.id, userId, Boolean(a.previewPath));
    return {
      id: a.id,
      originalName: a.originalName,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      category: a.category,
      metadata: a.metadata,
      url: urls.url,
      previewUrl: urls.previewUrl,
      createdAt: a.createdAt,
    };
  });
  res.json(list);
});

app.post('/api/files/upload', requireAuth, upload.array('files', 12), async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const uploadedFiles = req.files as Express.Multer.File[] | undefined;
  if (!uploadedFiles || uploadedFiles.length === 0) {
    res.status(400).json({ error: 'No files uploaded.' });
    return;
  }

  try {
    const processed = [];
    for (const file of uploadedFiles) {
      const rec = await processUploadedFile(userId, file);
      const urls = buildSignedFileUrls(rec.id, userId, Boolean(rec.previewPath));
      processed.push({
        id: rec.id,
        originalName: rec.originalName,
        mimeType: rec.mimeType,
        sizeBytes: rec.sizeBytes,
        category: rec.category,
        metadata: rec.metadata,
        extractedPreview: rec.extractedText.slice(0, 400),
        url: urls.url,
        previewUrl: urls.previewUrl,
        createdAt: rec.createdAt,
      });
    }
    await flushMongoPersistence();
    res.status(201).json({ files: processed });
  } catch (err) {
    for (const file of uploadedFiles) {
      if (fs.existsSync(file.path)) {
        fs.unlinkSync(file.path);
      }
    }
    const msg = err instanceof Error ? err.message : 'File processing failed.';
    res.status(500).json({ error: msg });
  }
});

app.get('/api/files/:id', async (req, res) => {
  await ensureRequestSessionSynced(req);
  // Verify caller presents authentication credentials before checking record existence
  const bearerUser = verifyBearerToken(extractBearerToken(req));
  const cookieAuth = verifyRefreshCookieReadOnly(req);
  const ft = typeof req.query.ft === 'string' ? req.query.ft : '';
  if (!bearerUser && !cookieAuth && !ft) {
    res.status(401).json({ error: 'Unauthorized file access.' });
    return;
  }

  const rec = getAttachment(req.params.id);
  if (!rec) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }

  const authorizedByBearer = bearerUser?.id === rec.userId;
  const authorizedByCookie = cookieAuth?.user.id === rec.userId;
  const authorizedBySignedToken = verifyFileAccessToken(rec.id, rec.userId, ft);

  if (!authorizedByBearer && !authorizedByCookie && !authorizedBySignedToken) {
    res.status(401).json({ error: 'Unauthorized file access.' });
    return;
  }

  const wantPreview = req.query.preview === '1';
  const target = wantPreview && rec.previewPath ? rec.previewPath : rec.storagePath;
  const resolved = path.resolve(target);

  if (!resolved.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'File payload missing.' });
    return;
  }

  if (wantPreview && rec.previewPath && rec.previewPath !== rec.storagePath) {
    res.type('image/jpeg');
  } else if (rec.mimeType) {
    res.type(rec.mimeType.split(';')[0].trim());
  }
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${encodeURIComponent(rec.originalName)}"`
  );
  res.sendFile(resolved);
});

app.delete('/api/files/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const ok = deleteAttachment(req.params.id, req.user!.id);
  if (!ok) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  await flushMongoPersistence();
  res.json({ ok: true });
});

// Modular Free Image Generation
app.post('/api/images/generate', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const { prompt, conversationId, temporary, aspectRatio, referenceAttachmentIds } = req.body ?? {};
  if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
    res.status(400).json({ error: 'Image prompt is required.' });
    return;
  }
  const isTemp = Boolean(temporary);
  try {
    const referenceImages = Array.isArray(referenceAttachmentIds)
      ? referenceAttachmentIds
          .map((id) => loadUserImageInlinePart(userId, String(id)))
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
      : undefined;
    const generated = await generateFreeImage(userId, prompt, {
      temporary: isTemp,
      aspectRatio: typeof aspectRatio === 'string' ? (aspectRatio as GenerateImageOptions['aspectRatio']) : undefined,
      referenceImages,
    });
    if (!isTemp && conversationId && typeof conversationId === 'string') {
      const conv = getConversation(conversationId, userId);
      if (conv) {
        createMessage(userId, {
          conversationId,
          role: 'user',
          content: `Generate image: ${prompt.trim()}`,
        });
        createMessage(userId, {
          conversationId,
          role: 'assistant',
          content: `Generated image for: "${prompt.trim()}"`,
          providerId: generated.provider,
          modelId: generated.provider,
          generatedImages: [
            {
              id: generated.id,
              prompt: prompt.trim(),
              url: generated.url,
              provider: generated.provider,
            },
          ],
        });
        await flushMongoPersistence();
      }
    }
    res.json(generated);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Image generation failed.';
    res.status(503).json({ error: msg });
  }
});

function sanitizeTextForSpeech(input: string): string {
  return input
    .replace(/```[\s\S]*?```/g, ' ') // omit code blocks
    .replace(/`([^`]+)`/g, '$1') // unwrap inline code
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1') // markdown images
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // markdown links -> label
    .replace(/https?:\/\/\S+/g, '') // raw URLs
    .replace(/^\s{0,3}#{1,6}\s+/gm, '') // headings
    .replace(/^\s*[-*+•]\s+/gm, '') // bullet prefixes
    .replace(/^\s*\d+\.\s+/gm, '') // numbered prefixes
    .replace(/\|/g, ' ') // table pipes
    .replace(/[*_~>#]/g, '') // remaining markdown symbols
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2500);
}

const ALLOWED_TTS_VOICES = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Aoede', 'Leda', 'Orus']);

function sanitizeTtsVoiceName(raw: unknown, fallback = 'Zephyr'): string {
  if (typeof raw === 'string' && ALLOWED_TTS_VOICES.has(raw)) return raw;
  return ALLOWED_TTS_VOICES.has(fallback) ? fallback : 'Zephyr';
}

function isGeminiConfigAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('api_key_invalid') ||
    msg.includes('api key not valid') ||
    msg.includes('permission_denied') ||
    msg.includes('403') ||
    msg.includes('401')
  );
}

function cleanTranscriptOutput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    /^(?:EMPTY|""|''|\[(?:silence|noise|inaudible|no speech|music|blank_audio|empty)\]|\((?:silence|noise|inaudible|no speech|empty)\))$/i.test(
      trimmed
    )
  ) {
    return '';
  }
  return trimmed;
}

async function transcribeWithFallbackProviders(
  audioBuf: Buffer,
  cleanMime: string,
  originalName = 'voice.wav'
): Promise<{ text: string } | null> {
  // Fallback 1: OVHcloud AI Endpoints Whisper (keyless public tier)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    const fd = new FormData();
    const ext = cleanMime.includes('wav')
      ? 'wav'
      : cleanMime.includes('mp4') || cleanMime.includes('m4a')
        ? 'm4a'
        : cleanMime.includes('ogg')
          ? 'ogg'
          : cleanMime.includes('mpeg') || cleanMime.includes('mp3')
            ? 'mp3'
            : 'webm';
    fd.append('file', new Blob([new Uint8Array(audioBuf)], { type: cleanMime }), originalName || `voice.${ext}`);
    fd.append('model', 'whisper-large-v3-turbo');

    const res = await fetch('https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/audio/transcriptions', {
      method: 'POST',
      signal: controller.signal,
      body: fd,
    });
    clearTimeout(timer);
    if (res.ok) {
      const json = (await res.json()) as { text?: string };
      return { text: cleanTranscriptOutput(json.text ?? '') };
    }
  } catch {
    // Continue to next keyless fallback
  }

  // Fallback 2: Kilo AI Gateway Nemotron Omni (keyless free pool, supports wav & mp3 input_audio)
  const audioFormat = cleanMime.includes('wav')
    ? 'wav'
    : cleanMime.includes('mp3') || cleanMime.includes('mpeg')
      ? 'mp3'
      : null;
  if (audioFormat) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      const res = await fetch('https://api.kilo.ai/api/gateway/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'input_audio',
                  input_audio: {
                    data: audioBuf.toString('base64'),
                    format: audioFormat,
                  },
                },
                {
                  type: 'text',
                  text: 'Transcribe the spoken speech accurately in its original language. Return only the spoken words with natural punctuation. If there is only silence or background noise with no clear speech, return an empty string.',
                },
              ],
            },
          ],
        }),
      });
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        const content = json.choices?.[0]?.message?.content ?? '';
        return { text: cleanTranscriptOutput(content) };
      }
    } catch {
      // Fall through to unavailable response
    }
  }

  return null;
}

// Audio Transcription & TTS endpoints
app.post('/api/audio/transcribe', requireAuth, upload.single('audio'), async (req, res) => {
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: 'Audio file is required.' });
    return;
  }
  const ai = getGeminiClient();
  try {
    const audioBuf = fs.readFileSync(file.path);
    if (!audioBuf || audioBuf.length < 100) {
      res.json({ text: '' });
      return;
    }
    const cleanMime = (file.mimetype || 'audio/wav').split(';')[0].trim() || 'audio/wav';

    if (ai) {
      const parts = [
        {
          inlineData: {
            mimeType: cleanMime,
            data: audioBuf.toString('base64'),
          },
        },
        {
          text: 'Transcribe the spoken speech accurately in its original language. Return only the spoken words with natural punctuation. If there is only silence or background noise with no clear speech, return an empty string.',
        },
      ];

      try {
        let result;
        try {
          result = await ai.models.generateContent({
            model: 'gemini-3.5-transcribe',
            contents: { parts },
          });
        } catch (primaryErr) {
          if (isGeminiConfigAuthError(primaryErr)) {
            throw primaryErr;
          }
          result = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: { parts },
          });
        }

        res.json({ text: cleanTranscriptOutput(result.text ?? '') });
        return;
      } catch {
        // Fall through to keyless audio transcription fallback
      }
    }

    const fallback = await transcribeWithFallbackProviders(audioBuf, cleanMime, file.originalname);
    if (fallback !== null) {
      res.json(fallback);
      return;
    }

    res.status(503).json({ error: 'Voice transcription is temporarily unavailable.' });
  } catch (err) {
    if (isGeminiConfigAuthError(err)) {
      res.status(503).json({ error: 'Voice transcription is temporarily unavailable.' });
      return;
    }
    res.status(502).json({ error: 'Audio transcription is temporarily unavailable. Please try again shortly.' });
  } finally {
    if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
  }
});

app.post('/api/audio/tts', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { text, voiceName } = req.body ?? {};
  if (!text || typeof text !== 'string' || !text.trim()) {
    res.status(400).json({ error: 'Text is required.' });
    return;
  }
  const ttsAi = getGeminiTtsClient();
  if (!ttsAi) {
    res.status(503).json({ error: 'Voice playback is temporarily unavailable.' });
    return;
  }
  try {
    const cleanText = sanitizeTextForSpeech(text);
    if (!cleanText) {
      res.status(400).json({ error: 'No speakable text provided.' });
      return;
    }
    const resolvedVoice = sanitizeTtsVoiceName(voiceName, getSettings(req.user!.id).voiceName);
    const response = await ttsAi.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: cleanText,
              speechMetadata: {
                style: 'Warm, natural, conversational personal assistant with clear pronunciation and natural pauses',
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: resolvedVoice,
            },
          },
        },
      },
    });
    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) {
      res.status(502).json({ error: 'Voice playback returned empty audio.' });
      return;
    }
    res.json({ audioBase64: base64Audio, mimeType: 'audio/wav' });
  } catch (err) {
    if (isGeminiConfigAuthError(err)) {
      res.status(503).json({ error: 'Voice playback is temporarily unavailable.' });
      return;
    }
    res.status(502).json({ error: 'Voice playback is temporarily unavailable. Please try again shortly.' });
  }
});

app.post('/api/audio/tts/stream', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { text, voiceName } = req.body ?? {};
  if (!text || typeof text !== 'string' || !text.trim()) {
    res.status(400).json({ error: 'Text is required.' });
    return;
  }
  const ttsAi = getGeminiTtsClient();
  if (!ttsAi) {
    res.status(503).json({ error: 'Voice playback is temporarily unavailable.' });
    return;
  }

  const cleanText = sanitizeTextForSpeech(text);
  if (!cleanText) {
    res.status(400).json({ error: 'No speakable text provided.' });
    return;
  }

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (data: Record<string, unknown>) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    }
  };

  try {
    const resolvedVoice = sanitizeTtsVoiceName(voiceName, getSettings(req.user!.id).voiceName);
    const responseStream = await ttsAi.models.generateContentStream({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: cleanText,
              speechMetadata: {
                style: 'Warm, natural, conversational personal assistant with clear pronunciation and natural pauses',
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: resolvedVoice,
            },
          },
        },
        abortSignal: abortController.signal,
      },
    });

    let emittedChunks = 0;
    for await (const chunk of responseStream) {
      if (abortController.signal.aborted || res.writableEnded) break;
      for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
        const data = part.inlineData?.data;
        if (data) {
          emittedChunks++;
          sendEvent({ type: 'audio', data, sampleRate: 24000 });
        }
      }
    }

    if (emittedChunks === 0 && !abortController.signal.aborted) {
      sendEvent({ type: 'error', message: 'Voice playback returned empty audio.' });
    } else {
      sendEvent({ type: 'done' });
    }
    res.end();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      res.end();
      return;
    }
    sendEvent({ type: 'error', message: 'Voice playback is temporarily unavailable.' });
    res.end();
  }
});

function detectAspectRatioHint(text: string): GenerateImageOptions['aspectRatio'] | undefined {
  if (/\b16\s*[:x×]\s*9\b|\bwidescreen\b|\blandscape\b/i.test(text)) return '16:9';
  if (/\b9\s*[:x×]\s*16\b|\bvertical\b|\bportrait\b|\bwallpaper\b/i.test(text)) return '9:16';
  if (/\b4\s*[:x×]\s*3\b/i.test(text)) return '4:3';
  if (/\b3\s*[:x×]\s*4\b/i.test(text)) return '3:4';
  if (/\b1\s*[:x×]\s*1\b|\bsquare\b/i.test(text)) return '1:1';
  return undefined;
}

function isTechnicalCodeRequest(text: string): boolean {
  return /\b(how\s+(?:do|to|can)|code|python|javascript|typescript|react|html|css|svg|canvas|api|library|sdk|function|script|prompt\s+(?:for|idea)|explain|tutorial|debug|error)\b/i.test(
    text
  );
}

function isImageEditIntent(text: string): boolean {
  if (!text.trim() || isTechnicalCodeRequest(text)) return false;
  return /\b(edit|modify|change|update|adjust|restyle|colorize|replace|remove|add|put|turn\s+(?:it|this|that|the)|make\s+(?:it|this|that|the)|give\s+(?:it|him|her|them)|same\s+(?:image|picture|photo)|this\s+(?:image|picture|photo)|that\s+(?:image|picture|photo)|previous\s+(?:image|picture|photo)|last\s+(?:image|picture|photo))\b/i.test(
    text
  );
}

function detectInlineImageRequest(
  userText: string,
  opts: {
    explicitImageMode: boolean;
    hasCurrentImageAttachment: boolean;
    hasRecentImages: boolean;
  }
): {
  isImageRequest: boolean;
  isEdit: boolean;
  cleanPrompt: string;
  aspectRatio: GenerateImageOptions['aspectRatio'];
} {
  const trimmed = userText.trim();
  const aspectRatio = detectAspectRatioHint(trimmed);

  if (opts.explicitImageMode) {
    const cleanPrompt =
      trimmed.replace(/^\/imagine\s+/i, '').trim() ||
      (opts.hasCurrentImageAttachment ? 'Enhance and refine this image' : '');
    return {
      isImageRequest: Boolean(cleanPrompt),
      isEdit: opts.hasCurrentImageAttachment || (opts.hasRecentImages && isImageEditIntent(trimmed)),
      cleanPrompt,
      aspectRatio,
    };
  }

  if (/^\/imagine\s+/i.test(trimmed)) {
    const cleanPrompt = trimmed.replace(/^\/imagine\s+/i, '').trim();
    return {
      isImageRequest: Boolean(cleanPrompt),
      isEdit: opts.hasCurrentImageAttachment || (opts.hasRecentImages && isImageEditIntent(cleanPrompt)),
      cleanPrompt,
      aspectRatio,
    };
  }

  if (isTechnicalCodeRequest(trimmed)) {
    return { isImageRequest: false, isEdit: false, cleanPrompt: trimmed, aspectRatio };
  }

  const createMatch = trimmed.match(
    /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|would\s+you\s+)?(?:generate|create|make|draw|paint|render|illustrate|design|sketch)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|photo|photograph|illustration|artwork|drawing|painting|portrait|wallpaper|poster|logo|icon)(?:\s+of|\s+for|\s+showing|\s*:)?\s*(.+)$/i
  );
  if (createMatch?.[1]?.trim()) {
    const promptBody = createMatch[1].trim();
    return {
      isImageRequest: true,
      isEdit: opts.hasCurrentImageAttachment || (opts.hasRecentImages && isImageEditIntent(trimmed)),
      cleanPrompt: promptBody,
      aspectRatio,
    };
  }

  if (opts.hasRecentImages || opts.hasCurrentImageAttachment) {
    const directEditMatch = trimmed.match(
      /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:edit|modify|restyle|colorize|regenerate|update|adjust|change|replace|remove|add\s+(?:a|an|the|some)|make\s+(?:it|this|that|the)|turn\s+(?:it|this|that|the))\s+(.+)$/i
    );
    if (directEditMatch?.[1]?.trim()) {
      return {
        isImageRequest: true,
        isEdit: true,
        cleanPrompt: trimmed,
        aspectRatio,
      };
    }
  }

  return { isImageRequest: false, isEdit: false, cleanPrompt: trimmed, aspectRatio };
}

function referencesVisualContext(userText: string): boolean {
  return /\b(image|picture|photo|screenshot|drawing|illustration|artwork|logo|icon|color|colour|background|text\s+in|what\s+is\s+(?:this|that|in)|it|this|that|earlier|previous|above|generated)\b/i.test(
    userText
  );
}

// Streaming Chat Endpoint (SSE) scoped per authenticated user
app.post('/api/chat/stream', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
    const {
      conversationId: reqConvId,
      clientConversationId,
      clientMessageId,
      content,
      attachmentIds = [],
      preferredProviderId,
      editMessageId,
      regenerateFromMessageId,
      projectId,
      voiceMode,
      imageMode,
      isTemporaryChat: reqIsTemp,
      temporaryChat,
      priorMessages,
    } = req.body ?? {};

    const isTemp = Boolean(reqIsTemp || temporaryChat);
    const explicitImageMode = Boolean(imageMode);

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (data: Record<string, unknown>) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      const settings = getSettings(userId);
      let conversation: { id: string; title: string; projectId: string | null; summary?: string };
      if (isTemp) {
        conversation = {
          id: 'temporary',
          title: 'Temporary Chat',
          projectId: null,
          summary: '',
        };
      } else {
        const lookupConvId = reqConvId ? String(reqConvId) : clientConversationId ? String(clientConversationId) : '';
        let found = lookupConvId ? getConversation(lookupConvId, userId) : null;
        if (!found) {
          const safeClientConvId =
            typeof clientConversationId === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(clientConversationId)
              ? clientConversationId
              : undefined;
          const safeProjectId =
            typeof projectId === 'string' && projectId && getProject(projectId, userId)
              ? projectId
              : null;
          found = createConversation(userId, {
            id: safeClientConvId,
            title: 'New conversation',
            projectId: safeProjectId,
            modelPreference: preferredProviderId || settings.primaryProvider || 'auto',
          });
        }
        conversation = found;
      }

      let userText = typeof content === 'string' ? content.trim() : '';
      let activeAttachmentIds: string[] = Array.isArray(attachmentIds) ? attachmentIds : [];

    if (!isTemp && editMessageId && typeof editMessageId === 'string') {
      const targetMsg = getMessage(editMessageId, userId);
      if (targetMsg && targetMsg.conversationId === conversation.id) {
        if (activeAttachmentIds.length === 0 && targetMsg.attachments.length > 0) {
          activeAttachmentIds = targetMsg.attachments.map((a) => a.id);
        }
        deleteMessagesFrom(conversation.id, userId, targetMsg.createdAt);
      }
    } else if (!isTemp && regenerateFromMessageId && typeof regenerateFromMessageId === 'string') {
      const targetAssistantMsg = getMessage(regenerateFromMessageId, userId);
      if (targetAssistantMsg && targetAssistantMsg.conversationId === conversation.id) {
        deleteMessagesFrom(conversation.id, userId, targetAssistantMsg.createdAt);
        const remaining = listMessages(conversation.id, userId);
        const lastUser = [...remaining].reverse().find((m) => m.role === 'user');
        if (lastUser) {
          userText = lastUser.content;
          activeAttachmentIds = lastUser.attachments.map((a) => a.id);
        }
      }
    }

    if (!userText && activeAttachmentIds.length === 0) {
      sendEvent({ type: 'error', message: 'Please enter a message or attach a file.' });
      res.end();
      return;
    }

    const attachmentRefs: MessageAttachmentRef[] = [];
    for (const id of activeAttachmentIds) {
      const rec = getAttachment(String(id), userId);
      if (rec) {
        const urls = buildSignedFileUrls(rec.id, userId, Boolean(rec.previewPath));
        attachmentRefs.push({
          id: rec.id,
          originalName: rec.originalName,
          mimeType: rec.mimeType,
          sizeBytes: rec.sizeBytes,
          category: rec.category,
          previewUrl: urls.previewUrl,
          url: urls.url,
        });
      }
    }

    const isAudioOnly =
      !userText && attachmentRefs.length > 0 && attachmentRefs.every((a) => a.category === 'audio');

    let savedUserMsg = null;
    if (!regenerateFromMessageId) {
      const safeClientMsgId =
        typeof clientMessageId === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(clientMessageId)
          ? clientMessageId
          : undefined;
      if (isTemp) {
        savedUserMsg = {
          id: safeClientMsgId || `temp-msg-${crypto.randomUUID()}`,
          userId,
          conversationId: 'temporary',
          role: 'user' as const,
          content: userText || (isAudioOnly ? 'Voice message' : 'Analyze the attached file(s).'),
          attachments: attachmentRefs,
          providerId: null,
          modelId: null,
          grounding: [],
          generatedImages: [],
          createdAt: Date.now(),
        };
      } else {
        const existingMsg = safeClientMsgId ? getMessage(safeClientMsgId, userId) : null;
        if (existingMsg && existingMsg.conversationId === conversation.id) {
          // Re-using previously persisted message on retry: clean up any partial turns after it so retry never duplicates
          deleteMessagesFrom(conversation.id, userId, existingMsg.createdAt + 1);
          savedUserMsg = existingMsg;
        } else {
          savedUserMsg = createMessage(userId, {
            id: safeClientMsgId,
            conversationId: conversation.id,
            role: 'user',
            content: userText || (isAudioOnly ? 'Voice message' : 'Analyze the attached file(s).'),
            attachments: attachmentRefs,
          });
        }
      }
    }

    if (!isTemp && conversation.title === 'New conversation' && (userText || attachmentRefs[0])) {
      const seedText = userText || attachmentRefs[0].originalName;
      const quickTitle = seedText.replace(/\s+/g, ' ').slice(0, 48);
      updateConversation(conversation.id, userId, { title: quickTitle });
      conversation.title = quickTitle;
      if (seedText.length > 48) {
        generateQuickText(
          'Create a crisp 3-5 word conversation title without quotes or punctuation.',
          seedText.slice(0, 300)
        )
          .then((t) => {
            if (t && t.trim()) {
              updateConversation(conversation!.id, userId, { title: t.trim().slice(0, 60) });
            }
          })
          .catch(() => undefined);
      }
    }

    sendEvent({
      type: 'init',
      conversationId: conversation.id,
      title: conversation.title,
      userMessage: savedUserMsg,
    });

    let contextMessages: ContextMessageInput[] = [];
    let conversationSummary = '';

    if (isTemp) {
      if (Array.isArray(priorMessages)) {
        for (const pm of priorMessages.slice(-24)) {
          if (pm && (pm.role === 'user' || pm.role === 'assistant')) {
            contextMessages.push({
              role: pm.role,
              content: String(pm.content || '').slice(0, 12_000),
              attachmentIds: Array.isArray(pm.attachmentIds)
                ? pm.attachmentIds.map((id: unknown) => String(id))
                : [],
              generatedImages: Array.isArray(pm.generatedImages)
                ? pm.generatedImages.slice(0, 4).map((g: { id?: unknown; prompt?: unknown; dataUrl?: unknown }) => ({
                    id: typeof g?.id === 'string' ? g.id : undefined,
                    prompt: typeof g?.prompt === 'string' ? g.prompt.slice(0, 1000) : undefined,
                    dataUrl: typeof g?.dataUrl === 'string' ? g.dataUrl : undefined,
                  }))
                : [],
            });
          }
        }
      }
      if (!regenerateFromMessageId) {
        contextMessages.push({
          role: 'user',
          content: userText || (isAudioOnly ? 'Voice message' : 'Analyze the attached file(s).'),
          attachmentIds: activeAttachmentIds,
        });
      }
    } else {
      const allMsgs = listMessages(conversation.id, userId);
      const { summary, recentMessages } = await summarizeOlderMessagesIfNeeded(
        userId,
        conversation as any,
        allMsgs
      );
      conversationSummary = summary;
      contextMessages = recentMessages.map((m) => ({
        role: m.role,
        content: m.content,
        attachmentIds: m.attachments.map((a) => a.id),
        generatedImages: m.generatedImages.map((g) => ({
          id: g.id,
          prompt: g.prompt,
        })),
      }));
    }

    const enrichedContext = buildEnrichedChatTurns(userId, contextMessages);
    const hasCurrentImageAttachment = attachmentRefs.some((a) => a.category === 'image');
    const inlineImageIntent = detectInlineImageRequest(userText, {
      explicitImageMode,
      hasCurrentImageAttachment,
      hasRecentImages: enrichedContext.recentImagesForEdit.length > 0,
    });

    if (inlineImageIntent.isImageRequest) {
      sendEvent({
        type: 'status',
        text: inlineImageIntent.isEdit ? 'Editing image...' : 'Creating image...',
      });

      const currentRefImages = attachmentRefs
        .filter((a) => a.category === 'image')
        .map((a) => loadUserImageInlinePart(userId, a.id))
        .filter((part): part is NonNullable<typeof part> => Boolean(part))
        .map((part) => ({
          mimeType: part.mimeType,
          base64Data: part.base64Data,
        }));

      const referenceImages = inlineImageIntent.isEdit
        ? currentRefImages.length > 0
          ? currentRefImages
          : enrichedContext.recentImagesForEdit.slice(0, 2)
        : undefined;

      const generated = await generateFreeImage(userId, inlineImageIntent.cleanPrompt, {
        referenceImages,
        temporary: isTemp,
        aspectRatio: inlineImageIntent.aspectRatio,
        isEdit: inlineImageIntent.isEdit,
        onProgress: (statusText) => sendEvent({ type: 'status', text: statusText }),
      });

      const responseCaption = inlineImageIntent.isEdit
        ? `Updated image: "${inlineImageIntent.cleanPrompt}"`
        : `Generated image for: "${inlineImageIntent.cleanPrompt}"`;

      const generatedImgRef = {
        id: generated.id,
        prompt: inlineImageIntent.cleanPrompt,
        url: generated.url,
        provider: generated.provider,
      };

      const savedAssistantMsg = isTemp
        ? {
            id: `temp-ast-${crypto.randomUUID()}`,
            userId,
            conversationId: 'temporary',
            role: 'assistant' as const,
            content: responseCaption,
            providerId: generated.provider,
            modelId: generated.provider,
            grounding: [],
            generatedImages: [generatedImgRef],
            createdAt: Date.now(),
          }
        : createMessage(userId, {
            conversationId: conversation.id,
            role: 'assistant',
            content: responseCaption,
            providerId: generated.provider,
            modelId: generated.provider,
            generatedImages: [generatedImgRef],
          });

      if (!isTemp) {
        await flushMongoPersistence();
      }

      sendEvent({
        type: 'done',
        assistantMessage: {
          ...savedAssistantMsg,
          providerId: null,
          modelId: null,
        },
        conversationTitle: isTemp
          ? 'Temporary Chat'
          : (getConversation(conversation.id, userId)?.title ?? conversation.title),
      });
      res.end();
      return;
    }

    const activeProject = !isTemp && conversation.projectId
      ? getProject(conversation.projectId, userId)
      : null;
    const memories = isTemp
      ? []
      : await retrieveRelevantMemories(
          userId,
          userText,
          conversation.projectId,
          8
        );
    const systemInstruction = buildNovaSystemInstruction({
      userName: settings.userName || req.user!.name,
      language: settings.language,
      responseStyle: settings.responseStyle,
      memories,
      project: activeProject,
      conversationSummary,
      voiceMode: Boolean(voiceMode),
    });

    const needsVisionForTurn =
      enrichedContext.hasCurrentVision ||
      (enrichedContext.hasRecentVision && referencesVisualContext(userText));

    const result = await streamChatWithOrchestration({
      systemInstruction,
      turns: enrichedContext.turns.length > 0 ? enrichedContext.turns : buildTurnsWithTokenBudget([]),
      preferredProviderId: 'auto',
      autoFallback: true,
      needsVision: needsVisionForTurn,
      needsVideo: enrichedContext.hasVideo,
      needsAudio: enrichedContext.hasAudio,
      hasExtractedFallbackText: enrichedContext.hasExtractedFallbackText,
      enableWebSearch: settings.enableWebSearch,
      signal: abortController.signal,
      onRetryReset: () => {
        sendEvent({ type: 'retry_reset' });
      },
      onDelta: (delta) => {
        sendEvent({ type: 'delta', text: delta });
      },
      onGrounding: (sources) => {
        sendEvent({ type: 'grounding', sources });
      },
    });

    const savedAssistantMsg = isTemp
      ? {
          id: `temp-ast-${crypto.randomUUID()}`,
          userId,
          conversationId: 'temporary',
          role: 'assistant' as const,
          content: result.fullText,
          providerId: result.providerId,
          modelId: result.modelId,
          grounding: result.grounding,
          generatedImages: [],
          createdAt: Date.now(),
        }
      : createMessage(userId, {
          conversationId: conversation.id,
          role: 'assistant',
          content: result.fullText,
          providerId: result.providerId,
          modelId: result.modelId,
          grounding: result.grounding,
        });

    if (!isTemp && settings.enableMemoryExtraction && userText) {
      maybeExtractMemories(
        userId,
        userText,
        result.fullText,
        conversation.id,
        conversation.projectId
      ).catch(() => undefined);
    }

    if (!isTemp) {
      await flushMongoPersistence();
    }

    sendEvent({
      type: 'done',
      assistantMessage: {
        ...savedAssistantMsg,
        providerId: null,
        modelId: null,
      },
      conversationTitle: isTemp ? 'Temporary Chat' : (getConversation(conversation.id, userId)?.title ?? conversation.title),
    });
    res.end();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      res.end();
      return;
    }
    const rawMsg = err instanceof Error ? err.message : '';
    const safeMsg =
      rawMsg.startsWith('Image understanding is') ||
      rawMsg.startsWith('Audio analysis is') ||
      rawMsg.startsWith('Image generation is')
        ? rawMsg
        : 'I’m temporarily unable to process this request. Please try again shortly.';
    sendEvent({ type: 'error', message: safeMsg });
    res.end();
  }
});

// Ensure unmatched /api/* routes return JSON 404 rather than falling through to SPA HTML
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

export default app;
