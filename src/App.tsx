import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Code2,
  Compass,
  FileSpreadsheet,
  ImagePlus,
  Loader2,
  Mail,
  Menu,
  SquarePen,
  User,
  WifiOff,
} from 'lucide-react';
import { TemporaryChatIcon } from './components/TemporaryChatIcon';
import { AccountMenu } from './components/AccountMenu';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { AuthView } from './components/AuthView';
import { ChatThread } from './components/ChatThread';
import { Composer } from './components/Composer';
import { MemoryView } from './components/MemoryView';
import { ProjectsView } from './components/ProjectsView';
import { ReconnectionScreen } from './components/ReconnectionScreen';
import { SettingsView } from './components/SettingsView';
import { SearchView } from './components/SearchView';
import { Sidebar } from './components/Sidebar';
import { TemporaryChatView } from './components/TemporaryChatView';
import { VoiceModeOverlay } from './components/VoiceModeOverlay';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  apiFetch,
  checkSessionNeedsReauth,
  clearUserScopedStorage,
  ensureFreshAccessToken,
  getInMemoryAccessToken,
  getNovaRequestHeaders,
  getOfflineCachedUser,
  getOfflineWorkspaceCache,
  refreshSessionSingleFlight,
  restoreSessionOnBoot,
  setActiveSession,
  setOfflineCachedUser,
  setOfflineWorkspaceCache,
  signOutExplicitly,
  subscribeSessionInvalidated,
  subscribeSessionUpdated,
} from './lib/authClient';
import {
  probeServerHealth,
  probeServerHealthDetailed,
  ReconnectionManager,
  type ConnectionFailureReason,
  type ConnectionSnapshot,
} from './lib/connectionManager';
import { unlockVoiceContexts } from './lib/voiceAudio';
import { inferAttachmentCategory } from './lib/attachmentUtils';
import type {
  ActiveView,
  AuthUser,
  ComposerAttachmentItem,
  ConversationItem,
  GroundingSource,
  MemoryItem,
  MessageItem,
  NovaSettings,
  ProjectItem,
  SettingsSection,
  UploadedAttachment,
} from './types';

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
  enableNotifications: true,
  responseStyle: 'balanced',
};

const SUGGESTIONS = [
  {
    label: 'Draft an email',
    prompt: 'Help me write a clear, concise email about ',
    icon: <Mail className="w-4 h-4 text-white shrink-0" />,
  },
  {
    label: 'Review or debug code',
    prompt: 'Help me review and improve this code: ',
    icon: <Code2 className="w-4 h-4 text-white shrink-0" />,
  },
  {
    label: 'Analyze a file or dataset',
    prompt: 'Analyze the key insights and patterns in ',
    icon: <FileSpreadsheet className="w-4 h-4 text-white shrink-0" />,
  },
  {
    label: 'Research a topic',
    prompt: 'Research and summarize the latest facts on ',
    icon: <Compass className="w-4 h-4 text-white shrink-0" />,
  },
  {
    label: 'Generate an image',
    action: 'create' as const,
    prompt: '',
    icon: <ImagePlus className="w-4 h-4 text-white shrink-0" />,
  },
  {
    label: 'Start a temporary chat',
    action: 'temporary' as const,
    prompt: '',
    icon: <TemporaryChatIcon className="w-4 h-4 text-white shrink-0" />,
  },
];

export default function App() {
  const isOnline = useOnlineStatus();

  // Persistent session restored via HttpOnly refresh cookie + short-lived in-memory access token
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [bootSessionResolved, setBootSessionResolved] = useState<boolean>(false);
  const [sessionDegraded, setSessionDegraded] = useState<boolean>(false);
  const [sessionDegradedReason, setSessionDegradedReason] = useState<'transient' | 'missing_session' | null>(null);
  const [reauthEmail, setReauthEmail] = useState<string>('');
  const [reauthNotice, setReauthNotice] = useState<string | null>(null);
  const [bootNetworkError, setBootNetworkError] = useState<boolean>(false);
  const [bootConn, setBootConn] = useState<ConnectionSnapshot>({
    status: 'connected',
    attempt: 0,
    lastError: null,
    nextRetryAt: null,
    isRetrying: false,
    reason: null,
  });
  const [bgConn, setBgConn] = useState<ConnectionSnapshot>({
    status: 'connected',
    attempt: 0,
    lastError: null,
    nextRetryAt: null,
    isRetrying: false,
    reason: null,
  });
  const [bootFailureReason, setBootFailureReason] = useState<ConnectionFailureReason | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>('chat');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('preferences');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);
  const [isTemporaryChat, setIsTemporaryChat] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState(false);

  const [settings, setSettings] = useState<NovaSettings>(DEFAULT_SETTINGS);
  const [voiceLiveWebSocket, setVoiceLiveWebSocket] = useState<boolean>(true);
  const [voiceServerAvailable, setVoiceServerAvailable] = useState<boolean>(true);

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [memories, setMemories] = useState<MemoryItem[]>([]);

  // Composer & Streaming State (draft scoped strictly per userId & conversationId)
  const draftKey = authUser
    ? `nova_draft_${authUser.id}_${activeConversationId || 'new'}`
    : null;
  const draftAttKey = authUser
    ? `nova_draft_att_${authUser.id}_${activeConversationId || 'new'}`
    : null;
  const [composerText, setComposerText] = useState('');
  const composerTextRef = useRef('');
  composerTextRef.current = composerText;
  const [pendingAttachments, setPendingAttachments] = useState<ComposerAttachmentItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingStatus, setStreamingStatus] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeUserIdRef = useRef<string | null>(null);
  const bootSessionResolvedRef = useRef<boolean>(false);
  const sessionDegradedRef = useRef<boolean>(false);
  const sessionDegradedReasonRef = useRef<'transient' | 'missing_session' | null>(null);
  const searchQueryRef = useRef<string>('');
  const activeConversationIdRef = useRef<string | null>(null);
  const pendingSendIdsRef = useRef<Map<string, { clientConversationId: string; clientMessageId: string }>>(new Map());
  const activeUploadsRef = useRef<Map<string, XMLHttpRequest>>(new Map());
  const retryFilesRef = useRef<Map<string, File>>(new Map());
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const bootReconnRef = useRef<ReconnectionManager | null>(null);
  const bgReconnRef = useRef<ReconnectionManager | null>(null);

  useEffect(() => {
    bootSessionResolvedRef.current = bootSessionResolved;
  }, [bootSessionResolved]);

  useEffect(() => {
    sessionDegradedRef.current = sessionDegraded;
  }, [sessionDegraded]);

  useEffect(() => {
    sessionDegradedReasonRef.current = sessionDegradedReason;
  }, [sessionDegradedReason]);

  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  const [voiceOpen, setVoiceOpen] = useState(false);
  const [composerImageMode, setComposerImageMode] = useState(false);
  const [composerFocusTick, setComposerFocusTick] = useState(0);

  const revokeLocalPreviewUrl = useCallback((url?: string | null) => {
    if (!url) return;
    if (objectUrlsRef.current.has(url)) {
      URL.revokeObjectURL(url);
      objectUrlsRef.current.delete(url);
    }
  }, []);

  const clearPendingUploadResources = useCallback(() => {
    activeUploadsRef.current.forEach((xhr) => {
      try {
        xhr.abort();
      } catch {
        // Ignore abort errors
      }
    });
    activeUploadsRef.current.clear();
    retryFilesRef.current.clear();
    objectUrlsRef.current.forEach((url) => {
      URL.revokeObjectURL(url);
    });
    objectUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      clearPendingUploadResources();
    };
  }, [clearPendingUploadResources]);

  // Restore user-scoped draft when switching user or conversation
  useEffect(() => {
    if (!draftKey || !draftAttKey) return;
    try {
      const savedText = sessionStorage.getItem(draftKey);
      if (savedText !== null) {
        setComposerText(savedText);
      }
      const savedAtts = sessionStorage.getItem(draftAttKey);
      if (savedAtts !== null) {
        const parsed = JSON.parse(savedAtts) as UploadedAttachment[];
        if (Array.isArray(parsed)) {
          setPendingAttachments(
            parsed.map((att) => ({
              localId: att.id,
              name: att.originalName,
              mimeType: att.mimeType,
              sizeBytes: att.sizeBytes,
              category: att.category,
              localPreviewUrl: null,
              status: 'ready',
              progress: 100,
              uploaded: att,
            }))
          );
        }
      }
    } catch {
      // Ignore storage errors
    }
  }, [draftKey, draftAttKey]);

  // Persist unsent composer text & attachments scoped to current userId
  useEffect(() => {
    if (!draftKey) return;
    try {
      if (composerText) {
        sessionStorage.setItem(draftKey, composerText);
      } else {
        sessionStorage.removeItem(draftKey);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [draftKey, composerText]);

  useEffect(() => {
    if (!draftAttKey) return;
    try {
      const readyUploaded = pendingAttachments
        .filter((a) => a.status === 'ready' && a.uploaded)
        .map((a) => a.uploaded!);
      if (readyUploaded.length > 0) {
        sessionStorage.setItem(draftAttKey, JSON.stringify(readyUploaded));
      } else {
        sessionStorage.removeItem(draftAttKey);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [draftAttKey, pendingAttachments]);

  const resetWorkspaceState = useCallback(
    (previousUserId?: string | null, preserveCache = false) => {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      bgReconnRef.current?.stop();
      pendingSendIdsRef.current.clear();
      clearPendingUploadResources();
      setConversations([]);
      setMessages([]);
      setMemories([]);
      setProjects([]);
      setActiveConversationId(null);
      setActiveProjectId(null);
      setPendingAttachments([]);
      setComposerText('');
      setSearchQuery('');
      setComposerImageMode(false);
      setStreamingStatus(null);
      setErrorBanner(null);
      setStreamingText('');
      setIsStreaming(false);
      setSettings(DEFAULT_SETTINGS);
      setActiveView('chat');
      setVoiceOpen(false);
      setMobileMenuOpen(false);
      setMobileAccountOpen(false);
      if (!preserveCache) {
        clearUserScopedStorage(previousUserId);
        if (typeof window !== 'undefined' && window.location.hash) {
          window.history.replaceState(null, '', window.location.pathname);
        }
      }
    },
    [clearPendingUploadResources]
  );

  const applyAuthenticatedUser = useCallback(
    (nextUser: AuthUser) => {
      const prevUserId = activeUserIdRef.current;
      if (prevUserId && prevUserId !== nextUser.id) {
        // Switching accounts: immediately wipe previous user's in-memory & cached state
        resetWorkspaceState(prevUserId);
      }
      activeUserIdRef.current = nextUser.id;
      setOfflineCachedUser(nextUser);

      // Restore per-user active conversation pointer or hash only if no prior user was active
      if (!prevUserId || prevUserId !== nextUser.id) {
        const cachedWorkspace = getOfflineWorkspaceCache(nextUser.id);
        if (cachedWorkspace) {
          if (cachedWorkspace.settings) setSettings(cachedWorkspace.settings);
          if (cachedWorkspace.conversations) setConversations(cachedWorkspace.conversations);
          if (cachedWorkspace.projects) setProjects(cachedWorkspace.projects);
          if (cachedWorkspace.memories) setMemories(cachedWorkspace.memories);
        }
        try {
          const hashMatch = window.location.hash.match(/c=([a-zA-Z0-9-]+)/);
          const savedConv = sessionStorage.getItem(`nova_active_conv_${nextUser.id}`);
          const initialConv = hashMatch?.[1] || savedConv || null;
          if (initialConv) {
            setActiveConversationId(initialConv);
          }
        } catch {
          // Ignore storage errors
        }
      }

      setAuthUser(nextUser);
      setBootNetworkError(false);
      setBootFailureReason(null);
    },
    [resetWorkspaceState]
  );

  const clearAuthState = useCallback(
    (options?: { preserveCache?: boolean }) => {
      const prevUserId = activeUserIdRef.current;
      activeUserIdRef.current = null;
      bootSessionResolvedRef.current = true;
      sessionDegradedRef.current = false;
      sessionDegradedReasonRef.current = null;
      setBootSessionResolved(true);
      setSessionDegraded(false);
      setSessionDegradedReason(null);
      resetWorkspaceState(prevUserId, Boolean(options?.preserveCache));
      setAuthUser(null);
    },
    [resetWorkspaceState]
  );

  const attemptBootRestore = useCallback(async (): Promise<{
    ok: boolean;
    reason?: ConnectionFailureReason;
  }> => {
    const cachedUser = getOfflineCachedUser();
    if (cachedUser && !activeUserIdRef.current) {
      applyAuthenticatedUser(cachedUser);
      setAuthChecking(false);
    }

    try {
      const result = await restoreSessionOnBoot();
      if (result.status === 'authenticated') {
        applyAuthenticatedUser(result.session.user);
        const isDegraded = Boolean(result.degraded);
        const reason = isDegraded ? (result.degradedReason ?? 'transient') : null;
        sessionDegradedRef.current = isDegraded;
        sessionDegradedReasonRef.current = reason;
        setSessionDegraded(isDegraded);
        setSessionDegradedReason(reason);
        if (!isDegraded) {
          setReauthNotice(null);
        }
        return { ok: true };
      }
      if (result.status === 'needs_reauth') {
        setReauthEmail(result.user.email);
        setReauthNotice('Your session needs to be verified on this device. Please sign in to continue.');
        clearAuthState({ preserveCache: true });
        return { ok: true };
      }
      if (result.status === 'unauthenticated') {
        clearAuthState();
        return { ok: true };
      }
      if (cachedUser) {
        applyAuthenticatedUser(cachedUser);
        sessionDegradedRef.current = true;
        sessionDegradedReasonRef.current = 'transient';
        setSessionDegraded(true);
        setSessionDegradedReason('transient');
        return { ok: true };
      }
      setBootFailureReason(result.reason ?? 'network_error');
      setBootNetworkError(true);
      return { ok: false, reason: result.reason ?? 'network_error' };
    } finally {
      bootSessionResolvedRef.current = true;
      setBootSessionResolved(true);
      setAuthChecking(false);
    }
  }, [applyAuthenticatedUser, clearAuthState]);

  useEffect(() => {
    void attemptBootRestore();
  }, [attemptBootRestore]);

  useEffect(() => {
    const manager = new ReconnectionManager({
      onAttempt: async () => {
        const probe = await probeServerHealthDetailed(5000);
        if (!probe.ok) {
          return {
            ok: false,
            reason: probe.reason ?? 'network_error',
          };
        }
        return attemptBootRestore();
      },
      onStateChange: setBootConn,
      backoff: { baseMs: 900, maxMs: 18_000, factor: 2, jitterRatio: 0.25 },
      errorThresholdAttempts: 3,
      maxAutoRetries: 6,
    });
    bootReconnRef.current = manager;
    return () => {
      manager.destroy();
      bootReconnRef.current = null;
    };
  }, [attemptBootRestore]);

  useEffect(() => {
    if (bootNetworkError && !authUser) {
      bootReconnRef.current?.start(undefined, bootFailureReason ?? undefined);
    } else {
      bootReconnRef.current?.stop();
    }
  }, [bootNetworkError, authUser, bootFailureReason]);

  useEffect(() => {
    const unsubUpdate = subscribeSessionUpdated((session) => {
      applyAuthenticatedUser(session.user);
    });
    const unsubInvalid = subscribeSessionInvalidated(() => {
      clearAuthState();
    });
    return () => {
      unsubUpdate();
      unsubInvalid();
    };
  }, [applyAuthenticatedUser, clearAuthState]);

  const handleSignOut = useCallback(async () => {
    const signingOutUserId = activeUserIdRef.current;
    setMobileAccountOpen(false);
    clearAuthState();
    await signOutExplicitly(signingOutUserId);
  }, [clearAuthState]);

  const handleAccountDeleted = useCallback(() => {
    setMobileAccountOpen(false);
    clearAuthState();
  }, [clearAuthState]);

  const openSettings = useCallback((section: SettingsSection = 'preferences') => {
    setSettingsSection(section);
    setActiveView('settings');
    setMobileAccountOpen(false);
    setMobileMenuOpen(false);
  }, []);

  // Keep consistent brand page title across all routes/views
  useEffect(() => {
    document.title = 'Nova — Your Personal AI Assistant';
  }, [activeView, activeConversationId]);

  // Close mobile account dropdown on view switch or Escape
  useEffect(() => {
    if (!mobileAccountOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileAccountOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileAccountOpen]);

  // Sync theme class and browser/PWA status-bar theme-color
  useEffect(() => {
    const root = document.documentElement;
    const isLightTheme = Boolean(authUser && settings.theme === 'light');
    if (isLightTheme) {
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute(
        'content',
        isLightTheme ? '#dbeafe' : settings.theme === 'midnight' ? '#040814' : '#071534'
      );
    }
  }, [authUser, settings.theme]);

  // Sync active conversation ID in URL hash and per-user sessionStorage
  useEffect(() => {
    if (!authUser) return;
    if (isTemporaryChat) {
      if (window.location.hash) {
        window.history.replaceState(null, '', window.location.pathname);
      }
      return;
    }
    const convStorageKey = `nova_active_conv_${authUser.id}`;
    try {
      if (activeConversationId) {
        sessionStorage.setItem(convStorageKey, activeConversationId);
      } else {
        sessionStorage.removeItem(convStorageKey);
      }
    } catch {
      // Ignore
    }
    if (activeConversationId) {
      const targetHash = `#c=${activeConversationId}`;
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', targetHash);
      }
    } else if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [authUser, activeConversationId, isTemporaryChat]);

  const loadSettingsAndCapabilities = useCallback(async (): Promise<boolean> => {
    const targetUserId = authUser?.id;
    if (!targetUserId) return true;
    try {
      const [sRes, pRes] = await Promise.all([
        apiFetch('/api/settings', { timeoutMs: 8000 }),
        apiFetch('/api/providers', { timeoutMs: 8000 }),
      ]);
      if (activeUserIdRef.current !== targetUserId) return true;
      if (sRes.ok) {
        const s = (await sRes.json()) as NovaSettings;
        if (activeUserIdRef.current !== targetUserId) return true;
        setSettings(s);
        setOfflineWorkspaceCache(targetUserId, { settings: s });
      }
      if (pRes.ok) {
        const pData = (await pRes.json()) as {
          voiceLiveAvailable?: boolean;
          voiceLiveWebSocket?: boolean;
        };
        if (activeUserIdRef.current !== targetUserId) return true;
        if (typeof pData.voiceLiveAvailable === 'boolean') {
          setVoiceServerAvailable(pData.voiceLiveAvailable);
        }
        if (typeof pData.voiceLiveWebSocket === 'boolean') {
          setVoiceLiveWebSocket(pData.voiceLiveWebSocket);
        }
      }
      if (sRes.status >= 500 || pRes.status >= 500) {
        bgReconnRef.current?.start('Reconnecting to sync settings…');
        return false;
      }
      return true;
    } catch {
      bgReconnRef.current?.start('Reconnecting to sync settings…');
      return false;
    }
  }, [authUser]);

  const loadConversations = useCallback(
    async (q?: string): Promise<boolean> => {
      const targetUserId = authUser?.id;
      if (!targetUserId) return true;
      try {
        const url = q ? `/api/conversations?q=${encodeURIComponent(q)}` : '/api/conversations';
        const res = await apiFetch(url, { timeoutMs: 8000 });
        if (activeUserIdRef.current !== targetUserId) return true;
        if (res.ok) {
          const list = (await res.json()) as ConversationItem[];
          if (activeUserIdRef.current !== targetUserId) return true;
          setConversations(list);
          if (!q) {
            setOfflineWorkspaceCache(targetUserId, { conversations: list });
          }
          return true;
        }
        if (res.status >= 500) {
          bgReconnRef.current?.start('Connection interrupted. Syncing conversations…');
          return false;
        }
        return true;
      } catch {
        bgReconnRef.current?.start('Connection interrupted. Syncing conversations…');
        return false;
      }
    },
    [authUser]
  );

  const loadProjects = useCallback(async (): Promise<boolean> => {
    const targetUserId = authUser?.id;
    if (!targetUserId) return true;
    try {
      const res = await apiFetch('/api/projects', { timeoutMs: 8000 });
      if (activeUserIdRef.current !== targetUserId) return true;
      if (res.ok) {
        const list = (await res.json()) as ProjectItem[];
        if (activeUserIdRef.current !== targetUserId) return true;
        setProjects(list);
        setOfflineWorkspaceCache(targetUserId, { projects: list });
        return true;
      }
      if (res.status >= 500) {
        bgReconnRef.current?.start('Connection interrupted. Syncing projects…');
        return false;
      }
      return true;
    } catch {
      bgReconnRef.current?.start('Connection interrupted. Syncing projects…');
      return false;
    }
  }, [authUser]);

  const loadMemories = useCallback(async (): Promise<boolean> => {
    const targetUserId = authUser?.id;
    if (!targetUserId) return true;
    try {
      const res = await apiFetch('/api/memories', { timeoutMs: 8000 });
      if (activeUserIdRef.current !== targetUserId) return true;
      if (res.ok) {
        const list = (await res.json()) as MemoryItem[];
        if (activeUserIdRef.current !== targetUserId) return true;
        setMemories(list);
        setOfflineWorkspaceCache(targetUserId, { memories: list });
        return true;
      }
      if (res.status >= 500) {
        bgReconnRef.current?.start('Connection interrupted. Syncing memory…');
        return false;
      }
      return true;
    } catch {
      bgReconnRef.current?.start('Connection interrupted. Syncing memory…');
      return false;
    }
  }, [authUser]);

  const loadConversationMessages = useCallback(
    async (convId: string): Promise<boolean> => {
      const targetUserId = authUser?.id;
      if (!targetUserId) return true;
      try {
        const res = await apiFetch(`/api/conversations/${convId}`, { timeoutMs: 8000 });
        if (activeUserIdRef.current !== targetUserId) return true;
        if (res.status === 404) {
          setActiveConversationId(null);
          setMessages([]);
          return true;
        }
        if (res.status >= 500) {
          bgReconnRef.current?.start('Unable to sync conversation. Retrying…');
          return false;
        }
        if (!res.ok) {
          return true;
        }
        const data = (await res.json()) as {
          conversation: ConversationItem;
          messages: MessageItem[];
        };
        if (activeUserIdRef.current !== targetUserId) return true;
        setMessages((prev) => {
          const optimistic = prev.filter(
            (m) =>
              m.id.startsWith('optimistic-') &&
              !data.messages.some((persisted) => persisted.content === m.content && persisted.role === 'user')
          );
          return optimistic.length > 0 ? [...data.messages, ...optimistic] : data.messages;
        });
        setActiveProjectId(data.conversation.projectId);
        return true;
      } catch {
        bgReconnRef.current?.start('Connection interrupted. Waiting to resync…');
        return false;
      }
    },
    [authUser]
  );

  // Non-blocking background reconnection manager for authenticated sessions
  useEffect(() => {
    if (!authUser) {
      bgReconnRef.current?.destroy();
      bgReconnRef.current = null;
      return;
    }

    let lastWakeCheckAt = 0;

    const manager = new ReconnectionManager({
      onAttempt: async () => {
        const healthy = await probeServerHealth(5000);
        if (!healthy) return false;

        if (!getInMemoryAccessToken() || sessionDegradedRef.current) {
          const restored = await restoreSessionOnBoot();
          if (restored.status === 'needs_reauth') {
            setReauthEmail(restored.user.email);
            setReauthNotice('Your session needs to be verified on this device. Please sign in to continue.');
            clearAuthState({ preserveCache: true });
            return true;
          }
          if (restored.status === 'unauthenticated') {
            clearAuthState();
            return true;
          }
          if (restored.status !== 'authenticated') {
            return false;
          }
          if (restored.degraded) {
            const reason = restored.degradedReason ?? 'transient';
            sessionDegradedRef.current = true;
            sessionDegradedReasonRef.current = reason;
            setSessionDegraded(true);
            setSessionDegradedReason(reason);
            if (reason === 'missing_session') {
              return true;
            }
            return false;
          }
          applyAuthenticatedUser(restored.session.user);
          sessionDegradedRef.current = false;
          sessionDegradedReasonRef.current = null;
          setSessionDegraded(false);
          setSessionDegradedReason(null);
        }

        const token = await ensureFreshAccessToken();
        if (!activeUserIdRef.current) return true;
        if (!token) {
          return sessionDegradedReasonRef.current !== 'transient';
        }

        const currentConvId = activeConversationIdRef.current;
        const results = await Promise.all([
          loadSettingsAndCapabilities(),
          loadConversations(searchQueryRef.current),
          loadProjects(),
          loadMemories(),
          currentConvId ? loadConversationMessages(currentConvId) : Promise.resolve(true),
        ]);
        return results.every(Boolean);
      },
      onStateChange: setBgConn,
      backoff: { baseMs: 1200, maxMs: 25_000, factor: 2, jitterRatio: 0.25 },
      errorThresholdAttempts: 3,
    });
    bgReconnRef.current = manager;

    if (!isOnline) {
      manager.start('Offline — viewing cached history');
    } else if (
      bootSessionResolvedRef.current &&
      sessionDegradedRef.current &&
      sessionDegradedReasonRef.current === 'transient'
    ) {
      manager.start('Restoring session…');
    }

    const onWake = () => {
      if (document.visibilityState !== 'visible') return;
      if (!bootSessionResolvedRef.current) return;
      const now = Date.now();
      if (now - lastWakeCheckAt < 15_000) return;
      lastWakeCheckAt = now;

      if (sessionDegradedRef.current && sessionDegradedReasonRef.current === 'transient') {
        manager.start('Restoring session…');
        return;
      }
      if (getInMemoryAccessToken()) {
        ensureFreshAccessToken().catch(() => undefined);
      }
    };
    const onOnline = () => {
      if (sessionDegradedRef.current && sessionDegradedReasonRef.current === 'transient') {
        manager.retryNow();
      }
    };
    const onOffline = () => {
      manager.start('Offline — viewing cached history');
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      manager.destroy();
      bgReconnRef.current = null;
    };
  }, [
    authUser,
    isOnline,
    clearAuthState,
    applyAuthenticatedUser,
    loadSettingsAndCapabilities,
    loadConversations,
    loadProjects,
    loadMemories,
    loadConversationMessages,
  ]);

  useEffect(() => {
    if (
      authUser &&
      bootSessionResolved &&
      sessionDegraded &&
      sessionDegradedReason === 'transient'
    ) {
      bgReconnRef.current?.start('Restoring session…');
    }
  }, [authUser, bootSessionResolved, sessionDegraded, sessionDegradedReason]);

  useEffect(() => {
    if (!authUser || !bootSessionResolved) return;
    if (sessionDegraded && sessionDegradedReason === 'missing_session' && !getInMemoryAccessToken()) {
      return;
    }
    loadSettingsAndCapabilities();
    loadConversations();
    loadProjects();
    loadMemories();
  }, [
    authUser,
    bootSessionResolved,
    sessionDegraded,
    sessionDegradedReason,
    loadSettingsAndCapabilities,
    loadConversations,
    loadProjects,
    loadMemories,
  ]);

  useEffect(() => {
    if (!authUser || !bootSessionResolved) return;
    if (sessionDegraded && sessionDegradedReason === 'missing_session' && !getInMemoryAccessToken()) {
      return;
    }
    const timer = setTimeout(() => {
      loadConversations(searchQuery);
    }, 180);
    return () => clearTimeout(timer);
  }, [
    authUser,
    bootSessionResolved,
    sessionDegraded,
    sessionDegradedReason,
    searchQuery,
    loadConversations,
  ]);

  useEffect(() => {
    if (!authUser || !bootSessionResolved) return;
    if (sessionDegraded && sessionDegradedReason === 'missing_session' && !getInMemoryAccessToken()) {
      return;
    }
    if (activeConversationId) {
      loadConversationMessages(activeConversationId);
    } else {
      setMessages([]);
    }
  }, [
    authUser,
    bootSessionResolved,
    sessionDegraded,
    sessionDegradedReason,
    activeConversationId,
    loadConversationMessages,
  ]);

  const uploadSingleAttachment = useCallback(
    async (localId: string, file: File) => {
      const targetUserId = activeUserIdRef.current;
      if (!targetUserId) return;

      const uploadWithToken = (token: string | null) =>
        new Promise<{
          status: number;
          aborted?: boolean;
          files?: UploadedAttachment[];
          error?: string;
        }>((resolve, reject) => {
          const formData = new FormData();
          formData.append('files', file);

          const xhr = new XMLHttpRequest();
          activeUploadsRef.current.set(localId, xhr);
          xhr.open('POST', '/api/files/upload');
          xhr.withCredentials = true;
          const headers = getNovaRequestHeaders();
          headers.forEach((val, key) => xhr.setRequestHeader(key, val));
          if (token) {
            xhr.setRequestHeader('Authorization', `Bearer ${token}`);
          }

          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) {
              const pct = Math.min(99, Math.max(1, Math.round((e.loaded / e.total) * 100)));
              setPendingAttachments((prev) =>
                prev.map((item) => (item.localId === localId ? { ...item, progress: pct } : item))
              );
            }
          };

          xhr.onabort = () => {
            if (activeUploadsRef.current.get(localId) === xhr) {
              activeUploadsRef.current.delete(localId);
            }
            resolve({ status: 0, aborted: true });
          };

          xhr.onload = () => {
            if (activeUploadsRef.current.get(localId) === xhr) {
              activeUploadsRef.current.delete(localId);
            }
            try {
              const parsed = JSON.parse(xhr.responseText || '{}') as {
                files?: UploadedAttachment[];
                error?: string;
              };
              resolve({ status: xhr.status, files: parsed.files, error: parsed.error });
            } catch {
              resolve({ status: xhr.status, error: 'Invalid upload response.' });
            }
          };

          xhr.onerror = () => {
            if (activeUploadsRef.current.get(localId) === xhr) {
              activeUploadsRef.current.delete(localId);
            }
            reject(new Error('Network error during upload.'));
          };

          xhr.send(formData);
        });

      try {
        const freshToken = await ensureFreshAccessToken();
        if (activeUserIdRef.current !== targetUserId) return;
        let result = await uploadWithToken(freshToken);
        if (result.aborted) return;

        if (result.status === 401) {
          const refreshed = await refreshSessionSingleFlight({ force: true });
          if (refreshed.ok) {
            result = await uploadWithToken(refreshed.session.token);
            if (result.aborted) return;
          } else if (refreshed.fatal) {
            clearAuthState();
            throw new Error('Session has been logged out. Please sign in again.');
          } else if (!refreshed.transient && (await checkSessionNeedsReauth())) {
            if (authUser?.email) {
              setReauthEmail(authUser.email);
            }
            setReauthNotice('Your session needs to be verified on this device. Please sign in to continue.');
            setOfflineCachedUser(null);
            clearAuthState({ preserveCache: true });
            return;
          } else {
            throw new Error('Connection temporarily unavailable. Please retry upload.');
          }
        }

        if (activeUserIdRef.current !== targetUserId) return;

        const uploadedRecord = result.files?.[0];
        if (result.status >= 200 && result.status < 300 && uploadedRecord) {
          retryFilesRef.current.delete(localId);
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.localId === localId
                ? {
                    ...item,
                    name: uploadedRecord.originalName,
                    mimeType: uploadedRecord.mimeType,
                    sizeBytes: uploadedRecord.sizeBytes,
                    category: uploadedRecord.category,
                    status: 'ready',
                    progress: 100,
                    error: undefined,
                    uploaded: uploadedRecord,
                  }
                : item
            )
          );
        } else {
          throw new Error(result.error || 'Upload failed.');
        }
      } catch (err) {
        if (activeUserIdRef.current !== targetUserId) return;
        const message = err instanceof Error ? err.message : 'Upload failed.';
        setPendingAttachments((prev) =>
          prev.map((item) =>
            item.localId === localId
              ? {
                  ...item,
                  status: 'error',
                  progress: 0,
                  error: message,
                }
              : item
          )
        );
      }
    },
    [clearAuthState]
  );

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    if (!authUser) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setErrorBanner(null);

    const newEntries = files.map((file) => {
      const localId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `att-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const category = inferAttachmentCategory(file.name, file.type);
      let localPreviewUrl: string | null = null;
      if (category === 'image') {
        localPreviewUrl = URL.createObjectURL(file);
        objectUrlsRef.current.add(localPreviewUrl);
      }
      retryFilesRef.current.set(localId, file);

      const item: ComposerAttachmentItem = {
        localId,
        name: file.name || 'Untitled file',
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        category,
        localPreviewUrl,
        status: 'uploading',
        progress: 0,
      };
      return { item, file };
    });

    setPendingAttachments((prev) => [...prev, ...newEntries.map((entry) => entry.item)]);
    await Promise.all(
      newEntries.map(({ item, file }) => uploadSingleAttachment(item.localId, file))
    );
  };

  const handleRemoveAttachment = useCallback(
    (localId: string) => {
      const activeXhr = activeUploadsRef.current.get(localId);
      if (activeXhr) {
        activeUploadsRef.current.delete(localId);
        try {
          activeXhr.abort();
        } catch {
          // Ignore abort errors
        }
      }
      retryFilesRef.current.delete(localId);
      setPendingAttachments((prev) => {
        const target = prev.find((a) => a.localId === localId);
        if (target?.localPreviewUrl) {
          revokeLocalPreviewUrl(target.localPreviewUrl);
        }
        return prev.filter((a) => a.localId !== localId);
      });
    },
    [revokeLocalPreviewUrl]
  );

  const handleRetryAttachment = useCallback(
    (localId: string) => {
      const file = retryFilesRef.current.get(localId);
      if (!file) return;
      setPendingAttachments((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: 'uploading', progress: 0, error: undefined }
            : item
        )
      );
      void uploadSingleAttachment(localId, file);
    },
    [uploadSingleAttachment]
  );

  const streamRequest = async (payload: {
    conversationId?: string | null;
    clientConversationId?: string;
    clientMessageId?: string;
    content?: string;
    attachmentIds?: string[];
    editMessageId?: string;
    regenerateFromMessageId?: string;
    imageMode?: boolean;
    priorMessagesOverride?: MessageItem[];
  }) => {
    if (isStreaming || !authUser) return;
    setErrorBanner(null);
    setIsStreaming(true);
    setStreamingText('');
    setStreamingStatus(payload.imageMode ? 'Creating image...' : null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let resolvedConvId = payload.conversationId ?? payload.clientConversationId ?? activeConversationId;
    let accumulatedText = '';
    let latestGrounding: GroundingSource[] = [];
    let receivedDone = false;
    let streamIdleTimer: number | null = null;
    let timedOut = false;

    const resetIdleWatchdog = () => {
      if (streamIdleTimer !== null) {
        window.clearTimeout(streamIdleTimer);
      }
      streamIdleTimer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 45_000);
    };

    const serializeTempPriorMessages = (sourceMessages: MessageItem[]) => {
      const sliced = sourceMessages.slice(-24);
      const dataUrlFlags = new Array(sliced.length).fill(false);
      let remainingDataUrls = 2;
      for (let i = sliced.length - 1; i >= 0 && remainingDataUrls > 0; i--) {
        if (sliced[i]?.generatedImages?.length) {
          dataUrlFlags[i] = true;
          remainingDataUrls--;
        }
      }
      return sliced.map((m, idx) => ({
        role: m.role,
        content: m.content,
        attachmentIds: (m.attachments || []).map((a) => a.id),
        generatedImages: (m.generatedImages || []).map((g) => ({
          id: g.id,
          prompt: g.prompt,
          dataUrl:
            dataUrlFlags[idx] && typeof g.url === 'string' && g.url.startsWith('data:image/')
              ? g.url
              : undefined,
        })),
      }));
    };

    try {
      resetIdleWatchdog();
      const { priorMessagesOverride, ...requestBody } = payload;
      const res = await apiFetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          ...requestBody,
          projectId: activeProjectId,
          isTemporaryChat,
          priorMessages: isTemporaryChat
            ? serializeTempPriorMessages(priorMessagesOverride ?? messages)
            : undefined,
        }),
      });

      if (!res.ok || !res.body) {
        let serverError = '';
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson?.error) serverError = errJson.error;
        } catch {
          // Ignore non-JSON error body
        }
        if (res.status === 401) {
          const needsReauth = await checkSessionNeedsReauth();
          if (needsReauth) {
            const targetUserId = activeUserIdRef.current;
            const targetConvKey = payload.conversationId || activeConversationId || 'new';
            if (targetUserId && payload.content?.trim()) {
              try {
                sessionStorage.setItem(`nova_draft_${targetUserId}_${targetConvKey}`, payload.content);
              } catch {
                // Ignore storage errors
              }
            }
            if (authUser?.email) {
              setReauthEmail(authUser.email);
            }
            setReauthNotice('Your session needs to be verified on this device. Please sign in to continue.');
            setOfflineCachedUser(null);
            clearAuthState({ preserveCache: true });
            return;
          }
          throw new Error('Could not verify your session right now. Please tap Retry.');
        }
        throw new Error(serverError || `Request failed (${res.status}).`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        resetIdleWatchdog();
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const evt of events) {
          const line = evt.trim();
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;

          try {
            const parsed = JSON.parse(jsonStr) as {
              type: string;
              conversationId?: string;
              userMessage?: MessageItem | null;
              assistantMessage?: MessageItem | null;
              text?: string;
              sources?: GroundingSource[];
              message?: string;
            };

            if (parsed.type === 'init') {
              if (parsed.conversationId && !isTemporaryChat) {
                resolvedConvId = parsed.conversationId;
                setActiveConversationId(parsed.conversationId);
              }
              if (parsed.userMessage) {
                setMessages((prev) => {
                  const filtered = prev.filter((m) => !m.id.startsWith('optimistic-'));
                  if (filtered.some((m) => m.id === parsed.userMessage!.id)) {
                    return filtered;
                  }
                  return [...filtered, parsed.userMessage!];
                });
              }
            } else if (parsed.type === 'status' && parsed.text) {
              setStreamingStatus(parsed.text);
            } else if (parsed.type === 'retry_reset') {
              accumulatedText = '';
              setStreamingText('');
            } else if (parsed.type === 'delta' && parsed.text) {
              setStreamingStatus(null);
              accumulatedText += parsed.text;
              setStreamingText(accumulatedText);
            } else if (parsed.type === 'grounding' && parsed.sources) {
              latestGrounding = parsed.sources;
            } else if (parsed.type === 'done' && parsed.assistantMessage) {
              receivedDone = true;
              setMessages((prev) => {
                if (prev.some((m) => m.id === parsed.assistantMessage!.id)) {
                  return prev;
                }
                return [...prev, parsed.assistantMessage!];
              });
              setStreamingText('');
              setStreamingStatus(null);
              bgReconnRef.current?.stop();
              if (!isTemporaryChat) {
                loadConversations(searchQuery);
                loadMemories();
              }
            } else if (parsed.type === 'error') {
              setStreamingStatus(null);
              setErrorBanner(parsed.message || 'Unable to generate a response right now.');
            }
          } catch {
            // Ignore partial chunk JSON
          }
        }
      }

      if (!receivedDone && accumulatedText.trim() && resolvedConvId) {
        setMessages((prev) => [
          ...prev,
          {
            id: `partial-${Date.now()}`,
            conversationId: resolvedConvId!,
            role: 'assistant',
            content: accumulatedText,
            attachments: [],
            providerId: null,
            modelId: null,
            grounding: latestGrounding,
            generatedImages: [],
            createdAt: Date.now(),
          },
        ]);
        setErrorBanner('Response stream ended early. You can tap Retry to continue.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError' && !timedOut) {
        if (accumulatedText.trim() && resolvedConvId) {
          setMessages((prev) => [
            ...prev,
            {
              id: `stopped-${Date.now()}`,
              conversationId: resolvedConvId!,
              role: 'assistant',
              content: accumulatedText,
              attachments: [],
              providerId: null,
              modelId: null,
              grounding: latestGrounding,
              generatedImages: [],
              createdAt: Date.now(),
            },
          ]);
        }
      } else {
        if (accumulatedText.trim() && resolvedConvId) {
          setMessages((prev) => [
            ...prev,
            {
              id: `interrupted-${Date.now()}`,
              conversationId: resolvedConvId!,
              role: 'assistant',
              content: accumulatedText,
              attachments: [],
              providerId: null,
              modelId: null,
              grounding: latestGrounding,
              generatedImages: [],
              createdAt: Date.now(),
            },
          ]);
        }
        setErrorBanner(
          timedOut
            ? 'Response timed out due to a stalled connection. Tap Retry to resume.'
            : err instanceof Error
              ? err.message
              : 'Connection interrupted while streaming response.'
        );
        bgReconnRef.current?.start('Connection interrupted during response.');
      }
    } finally {
      if (streamIdleTimer !== null) {
        window.clearTimeout(streamIdleTimer);
      }
      setIsStreaming(false);
      setStreamingText('');
      setStreamingStatus(null);
      abortControllerRef.current = null;
      loadSettingsAndCapabilities();
    }
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? composerTextRef.current).trim();
    const hasUploading = pendingAttachments.some((a) => a.status === 'uploading');
    const readyItems = pendingAttachments.filter((a) => a.status === 'ready' && a.uploaded);
    const readyAttachments = readyItems.map((a) => a.uploaded!);
    const attIds = readyAttachments.map((a) => a.id);
    if (hasUploading || (!text && attIds.length === 0)) return;

    const useImageMode = composerImageMode;
    const optimisticId = `optimistic-${Date.now()}`;
    const clientConversationId = activeConversationId || crypto.randomUUID();
    const clientMessageId = crypto.randomUUID();
    pendingSendIdsRef.current.set(optimisticId, { clientConversationId, clientMessageId });

    const optimisticUser: MessageItem = {
      id: optimisticId,
      conversationId: clientConversationId,
      role: 'user',
      content: text || (useImageMode ? 'Edit or refine this image.' : 'Analyze the attached file(s).'),
      attachments: readyAttachments,
      providerId: null,
      modelId: null,
      grounding: [],
      generatedImages: [],
      createdAt: Date.now(),
    };

    const sentIds = new Set(readyItems.map((item) => item.localId));
    readyItems.forEach((item) => {
      retryFilesRef.current.delete(item.localId);
      if (item.localPreviewUrl) {
        revokeLocalPreviewUrl(item.localPreviewUrl);
      }
    });

    setMessages((prev) => [...prev, optimisticUser]);
    setComposerText('');
    setComposerImageMode(false);
    setPendingAttachments((prev) => prev.filter((item) => !sentIds.has(item.localId)));
    setActiveView('chat');

    await streamRequest({
      conversationId: activeConversationId,
      clientConversationId,
      clientMessageId,
      content: text,
      attachmentIds: attIds,
      imageMode: useImageMode,
    });
  };

  const handleStop = () => {
    abortControllerRef.current?.abort();
  };

  const handleRegenerate = async (assistantMessageId: string) => {
    if ((!activeConversationId && !isTemporaryChat) || isStreaming) return;
    const idx = messages.findIndex((m) => m.id === assistantMessageId);
    if (isTemporaryChat) {
      const priorSlice = idx !== -1 ? messages.slice(0, idx) : messages;
      const lastUserIdx = [...priorSlice].reverse().findIndex((m) => m.role === 'user');
      if (lastUserIdx === -1) return;
      const actualUserIdx = priorSlice.length - 1 - lastUserIdx;
      const targetUser = priorSlice[actualUserIdx];
      setMessages(priorSlice.slice(0, actualUserIdx));
      await streamRequest({
        content: targetUser.content,
        attachmentIds: targetUser.attachments.map((a) => a.id),
        priorMessagesOverride: priorSlice.slice(0, actualUserIdx),
      });
      return;
    }
    if (idx !== -1) {
      setMessages((prev) => prev.slice(0, idx));
    }
    await streamRequest({
      conversationId: activeConversationId,
      regenerateFromMessageId: assistantMessageId,
    });
  };

  const handleEditUserMessage = async (messageId: string, newContent: string) => {
    if ((!activeConversationId && !isTemporaryChat) || isStreaming) return;
    const idx = messages.findIndex((m) => m.id === messageId);
    if (isTemporaryChat) {
      const originalMsg = idx !== -1 ? messages[idx] : null;
      const priorSlice = idx !== -1 ? messages.slice(0, idx) : [];
      setMessages(priorSlice);
      await streamRequest({
        content: newContent,
        attachmentIds: originalMsg?.attachments.map((a) => a.id) ?? [],
        priorMessagesOverride: priorSlice,
      });
      return;
    }
    if (idx !== -1) {
      setMessages((prev) => prev.slice(0, idx));
    }
    await streamRequest({
      conversationId: activeConversationId,
      content: newContent,
      editMessageId: messageId,
    });
  };

  const handleRetryLast = async () => {
    const lastUserIdx = [...messages].reverse().findIndex((m) => m.role === 'user');
    if (lastUserIdx === -1) return;
    const actualIdx = messages.length - 1 - lastUserIdx;
    const lastUser = messages[actualIdx];
    setErrorBanner(null);
    setMessages((prev) => prev.slice(0, actualIdx + 1));

    const tracked = pendingSendIdsRef.current.get(lastUser.id);
    await streamRequest({
      conversationId: activeConversationId,
      clientConversationId: tracked?.clientConversationId,
      clientMessageId: tracked?.clientMessageId,
      content: lastUser.content,
      attachmentIds: lastUser.attachments.map((a) => a.id),
      editMessageId: lastUser.id.startsWith('optimistic-') ? undefined : lastUser.id,
      priorMessagesOverride: isTemporaryChat ? messages.slice(0, actualIdx) : undefined,
    });
  };

  const handleNewConversation = (keepTemporaryMode = false) => {
    if (isStreaming) handleStop();
    setActiveConversationId(null);
    setMessages([]);
    setErrorBanner(null);
    setActiveView('chat');
    if (!keepTemporaryMode) {
      setIsTemporaryChat(false);
    }
  };

  const startTemporaryChat = () => {
    if (isStreaming) handleStop();
    setActiveConversationId(null);
    setMessages([]);
    setErrorBanner(null);
    setIsTemporaryChat(true);
    setActiveView('chat');
  };

  const exitTemporaryChat = () => {
    if (isStreaming) handleStop();
    setActiveConversationId(null);
    setMessages([]);
    setErrorBanner(null);
    setIsTemporaryChat(false);
    setActiveView('chat');
  };

  const handleVoiceTurnPersisted = useCallback(
    (payload: {
      conversationId: string;
      userMessage: MessageItem | null;
      assistantMessage: MessageItem | null;
    }) => {
      setActiveConversationId((prev) => prev || payload.conversationId);
      setMessages((prev) => {
        const next = [...prev];
        if (payload.userMessage && !next.some((m) => m.id === payload.userMessage!.id)) {
          next.push(payload.userMessage);
        }
        if (payload.assistantMessage && !next.some((m) => m.id === payload.assistantMessage!.id)) {
          next.push(payload.assistantMessage);
        }
        return next;
      });
      loadConversations(searchQueryRef.current);
      loadMemories();
    },
    [loadConversations, loadMemories]
  );

  if (authChecking) {
    return (
      <div className="fixed inset-0 w-full bg-[#0B0D12] text-white flex flex-col items-center justify-center p-6">
        <div className="relative z-10 flex flex-col items-center gap-3">
          <Loader2 className="w-6 h-6 text-white/70 animate-spin" />
        </div>
      </div>
    );
  }

  if (bootNetworkError && !authUser) {
    return (
      <ReconnectionScreen
        connection={bootConn}
        isOnline={isOnline}
        isLight={settings.theme === 'light'}
        onRetry={() => {
          bootReconnRef.current?.retryNow();
        }}
      />
    );
  }

  if (!authUser) {
    return (
      <AuthView
        initialEmail={reauthEmail}
        sessionNotice={reauthNotice}
        onClearNotice={() => setReauthNotice(null)}
        onAuthenticated={({ user, token, expiresAt }) => {
          bootSessionResolvedRef.current = true;
          sessionDegradedRef.current = false;
          sessionDegradedReasonRef.current = null;
          setReauthNotice(null);
          setReauthEmail('');
          setBootSessionResolved(true);
          setSessionDegraded(false);
          setSessionDegradedReason(null);
          setActiveSession({ user, token, expiresAt });
          applyAuthenticatedUser(user);
        }}
      />
    );
  }

  const isLight = settings.theme === 'light';
  const hasStartedConversation = activeView === 'chat' && (messages.length > 0 || isStreaming);

  const atmosphereClass =
    settings.theme === 'light'
      ? 'nova-atmosphere-light text-slate-900'
      : hasStartedConversation
        ? 'nova-atmosphere-black text-white'
        : settings.theme === 'midnight'
          ? 'nova-atmosphere-midnight text-white'
          : 'nova-atmosphere-dark text-white';

  const displayName = settings.userName.trim() || authUser.name.trim();
  const greetingHeading = displayName ? `Hello, ${displayName}.` : 'Hello.';
  const showEmptyHome = activeView === 'chat' && messages.length === 0 && !isStreaming;

  return (
    <div
      className={`fixed inset-0 w-full flex overflow-hidden ${atmosphereClass}`}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
          setActiveView('chat');
          handleUploadFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Gemini-Inspired Ambient Atmospheric Glow */}
      {!hasStartedConversation && (
        <AmbientBackdrop
          variant={
            isTemporaryChat && activeView === 'chat'
              ? isLight
                ? 'temporary-light'
                : 'temporary'
              : isLight
                ? 'light'
                : settings.theme === 'midnight'
                  ? 'midnight'
                  : 'dark'
          }
        />
      )}
      {!isLight && hasStartedConversation && (
        <div aria-hidden="true" className="nova-grain fixed inset-0 opacity-40 pointer-events-none" />
      )}

      {/* Drag & Drop Upload Overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-50 bg-blue-950/75 backdrop-blur-sm border-2 border-dashed border-blue-400/60 flex items-center justify-center p-6 pointer-events-none">
          <div className="text-center space-y-2 rounded-2xl nova-panel px-8 py-6 shadow-xl">
            <p className="font-display text-xl font-semibold text-white">Drop files to analyze</p>
            <p className="text-sm text-blue-200">
              Documents, code, spreadsheets, images, videos, audio, or archives
            </p>
          </div>
        </div>
      )}

      {/* Sidebar */}
      <Sidebar
        key={`sidebar-${authUser.id}`}
        user={authUser}
        displayName={displayName}
        onSignOut={handleSignOut}
        openMobile={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        desktopCollapsed={desktopSidebarCollapsed}
        onToggleDesktopCollapsed={() => setDesktopSidebarCollapsed((c) => !c)}
        activeView={activeView}
        imageModeActive={composerImageMode}
        onSelectView={(view) => {
          setVoiceOpen(false);
          if (view === 'create') {
            setActiveView('chat');
            setComposerImageMode(true);
            setComposerFocusTick((n) => n + 1);
            return;
          }
          if (view === 'chat') {
            setComposerImageMode(false);
          }
          setActiveView(view);
        }}
        onStartImageCreate={() => {
          setVoiceOpen(false);
          setActiveView('chat');
          setComposerImageMode(true);
          setComposerFocusTick((n) => n + 1);
        }}
        onOpenSettings={(section) => {
          setVoiceOpen(false);
          openSettings(section);
        }}
        conversations={conversations}
        activeConversationId={activeConversationId}
        onSelectConversation={(id) => {
          setVoiceOpen(false);
          setActiveConversationId(id);
        }}
        onNewConversation={() => {
          setVoiceOpen(false);
          handleNewConversation();
        }}
        onRenameConversation={async (id, title) => {
          await apiFetch(`/api/conversations/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title }),
          });
          loadConversations(searchQuery);
        }}
        onDeleteConversation={async (id) => {
          await apiFetch(`/api/conversations/${id}`, { method: 'DELETE' });
          if (activeConversationId === id) {
            handleNewConversation();
          }
          loadConversations(searchQuery);
        }}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        projects={projects}
        activeProjectId={activeProjectId}
        onSelectProject={setActiveProjectId}
        isTemporaryChat={isTemporaryChat}
        onStartTemporaryChat={() => {
          setVoiceOpen(false);
          startTemporaryChat();
        }}
        isLight={isLight}
      />

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full relative z-10">
        {/* Minimal Navigation Header (No separate Settings icon; Account access on mobile) */}
        <header className="pt-[max(34px,calc(env(safe-area-inset-top)+24px))] lg:pt-2.5 pb-1.5 pl-[max(6px,env(safe-area-inset-left))] pr-[max(6px,env(safe-area-inset-right))] shrink-0 relative z-30">
          <div className="min-h-[48px] sm:min-h-[52px] px-3 sm:px-6 flex items-center justify-between gap-3">
            {/* Left: Mobile drawer trigger / Desktop collapsed expand & quick new chat */}
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className={`lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                  isLight ? 'hover:bg-slate-900/5 text-slate-800' : 'hover:bg-white/8 text-white'
                }`}
                aria-label="Open menu"
              >
                <Menu className="w-5 h-5" />
              </button>


              {activeProjectId && activeView === 'chat' && (
                <span
                  className={`hidden sm:inline-block truncate text-xs font-medium pl-1 ${
                    isLight ? 'text-slate-500' : 'text-slate-400'
                  }`}
                >
                  {projects.find((p) => p.id === activeProjectId)?.name}
                </span>
              )}
            </div>

            {/* Right: Dynamic Top-Right Action Button (New Chat <-> Temporary Chat) */}
            <div className="flex items-center gap-1.5 shrink-0 relative">
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  if (isTemporaryChat) {
                    exitTemporaryChat();
                  } else if (!showEmptyHome) {
                    handleNewConversation(false);
                  } else {
                    startTemporaryChat();
                  }
                }}
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer active:opacity-70 nova-focus-ring ${
                  isLight
                    ? 'text-slate-700 [@media(hover:hover)]:hover:bg-slate-900/5 [@media(hover:hover)]:hover:text-slate-950'
                    : 'text-white/85 [@media(hover:hover)]:hover:bg-white/[0.08] [@media(hover:hover)]:hover:text-white'
                }`}
                aria-label={
                  isTemporaryChat
                    ? 'Close temporary chat'
                    : !showEmptyHome
                      ? 'New chat'
                      : 'Start temporary chat'
                }
                title={
                  isTemporaryChat
                    ? 'Close temporary chat'
                    : !showEmptyHome
                      ? 'New chat'
                      : 'Start temporary chat'
                }
              >
                {isTemporaryChat ? (
                  <TemporaryChatIcon className="w-[22px] h-[22px]" strokeWidth={1.85} />
                ) : !showEmptyHome ? (
                  <SquarePen className="w-[18px] h-[18px]" strokeWidth={1.75} />
                ) : (
                  <TemporaryChatIcon className="w-[22px] h-[22px]" strokeWidth={1.85} />
                )}
              </button>
            </div>
          </div>
        </header>

        {/* Main Scrollable Area */}
        <main className="flex-1 overflow-y-auto nova-scroll flex flex-col pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
          {activeView === 'projects' && (
            <ProjectsView
              key={`projects-${authUser.id}`}
              projects={projects}
              activeProjectId={activeProjectId}
              onCreateProject={async (input) => {
                await apiFetch('/api/projects', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(input),
                });
                await loadProjects();
              }}
              onUpdateProject={async (id, patch) => {
                await apiFetch(`/api/projects/${id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(patch),
                });
                await loadProjects();
              }}
              onDeleteProject={async (id) => {
                await apiFetch(`/api/projects/${id}`, { method: 'DELETE' });
                if (activeProjectId === id) setActiveProjectId(null);
                await loadProjects();
              }}
              onStartProjectChat={(projId) => {
                setActiveProjectId(projId);
                handleNewConversation();
              }}
              isLight={isLight}
            />
          )}

          {activeView === 'search' && (
            <SearchView
              key={`search-${authUser.id}`}
              conversations={conversations}
              activeConversationId={activeConversationId}
              onSelectConversation={(id) => {
                setActiveConversationId(id);
                setActiveView('chat');
              }}
              onDeleteConversation={async (id) => {
                await apiFetch(`/api/conversations/${id}`, { method: 'DELETE' });
                if (activeConversationId === id) {
                  handleNewConversation();
                }
                loadConversations();
              }}
              onClose={() => setActiveView('chat')}
              isLight={isLight}
            />
          )}

          {activeView === 'memory' && (
            <MemoryView
              key={`memory-${authUser.id}`}
              memories={memories}
              projects={projects}
              onCreateMemory={async (input) => {
                await apiFetch('/api/memories', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(input),
                });
                await loadMemories();
              }}
              onUpdateMemory={async (id, patch) => {
                await apiFetch(`/api/memories/${id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(patch),
                });
                await loadMemories();
              }}
              onDeleteMemory={async (id) => {
                await apiFetch(`/api/memories/${id}`, { method: 'DELETE' });
                await loadMemories();
              }}
              onClearMemories={async () => {
                await apiFetch('/api/memories', { method: 'DELETE' });
                await loadMemories();
              }}
              isLight={isLight}
            />
          )}

          {activeView === 'settings' && (
            <SettingsView
              key={`settings-${authUser.id}`}
              user={authUser}
              initialSection={settingsSection}
              onUserUpdated={(updatedUser) => applyAuthenticatedUser(updatedUser)}
              onAccountDeleted={handleAccountDeleted}
              onSignOut={handleSignOut}
              settings={settings}
              onUpdateSettings={async (patch) => {
                const next = { ...settings, ...patch };
                setSettings(next);
                setOfflineWorkspaceCache(authUser.id, { settings: next });
                try {
                  const res = await apiFetch('/api/settings', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(patch),
                  });
                  if (res.status >= 500) {
                    bgReconnRef.current?.start('Reconnecting to sync settings…');
                  }
                } catch {
                  bgReconnRef.current?.start('Reconnecting to sync settings…');
                }
              }}
              onClearAllConversations={async () => {
                await apiFetch('/api/conversations', { method: 'DELETE' });
                handleNewConversation();
                await loadConversations();
              }}
              onOpenMemory={() => setActiveView('memory')}
              onBackToChat={() => setActiveView('chat')}
              isLight={isLight}
            />
          )}

          {activeView === 'chat' && isTemporaryChat && !showEmptyHome && (
            <div className="mx-auto max-w-3xl w-full px-5 sm:px-6 pt-2">
              <div
                className={`flex items-center justify-between gap-3 pb-2.5 border-b text-xs ${
                  isLight
                    ? 'border-slate-200/80 text-slate-600'
                    : 'border-white/[0.08] text-slate-400'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <TemporaryChatIcon className="w-4 h-4 shrink-0" strokeWidth={1.8} />
                  <span className={isLight ? 'text-slate-800 font-medium' : 'text-slate-200 font-medium'}>
                    Temporary chat
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">Not saved to history</span>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => startTemporaryChat()}
                    className={`cursor-pointer transition-colors whitespace-nowrap ${
                      isLight ? 'hover:text-slate-950' : 'hover:text-white'
                    }`}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    onClick={() => exitTemporaryChat()}
                    className={`cursor-pointer font-medium transition-colors whitespace-nowrap ${
                      isLight ? 'text-slate-900 hover:text-slate-700' : 'text-white hover:text-slate-300'
                    }`}
                  >
                    Exit
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeView === 'chat' && showEmptyHome && isTemporaryChat && (
            <TemporaryChatView
              isLight={isLight}
              onExitTemporaryChat={exitTemporaryChat}
            />
          )}

          {activeView === 'chat' && showEmptyHome && !isTemporaryChat && (
            <div className="flex-1 flex flex-col justify-between max-w-3xl w-full mx-auto px-5 sm:px-6 pt-[clamp(1rem,4.5dvh,3.75rem)] nova-home-empty-shell">
              {/* Welcoming Greeting */}
              <div className="space-y-2 text-left max-w-xl">
                <h1 className="font-display text-[clamp(1.75rem,4.5vw,2.35rem)] font-semibold tracking-tight text-balance leading-[1.15]">
                  {greetingHeading}
                  <br />
                  <span className={isLight ? 'text-slate-600 font-medium' : 'text-white/75 font-medium'}>
                    How can I help you today?
                  </span>
                </h1>
              </div>

              {/* Generous Open Atmospheric Space */}
              <div className="flex-1 min-h-[32px]" />

              {/* Gemini-Inspired Minimalist Text-Only Suggestions (Disappear when typing) */}
              {composerText.length === 0 && pendingAttachments.length === 0 && (
                <div className="flex flex-col items-start gap-0.5 pb-2 max-w-md w-full">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => {
                        if (s.action === 'create') {
                          setActiveView('chat');
                          setComposerImageMode(true);
                          setComposerFocusTick((n) => n + 1);
                        } else if (s.action === 'temporary') {
                          startTemporaryChat();
                        } else {
                          setComposerText(s.prompt);
                        }
                      }}
                      className={`group flex items-center gap-3 px-2 py-2.5 text-left text-sm font-medium transition-all cursor-pointer active:opacity-70 ${
                        isLight
                          ? 'text-slate-700 hover:text-slate-950'
                          : 'text-white hover:text-white'
                      }`}
                    >
                      <span className={`shrink-0 transition-opacity ${isLight ? 'text-blue-600' : 'text-sky-300/90 group-hover:text-white'}`}>
                        {s.icon}
                      </span>
                      <span className={isLight ? 'text-slate-700 group-hover:text-slate-950' : 'text-white/95 group-hover:text-white'}>{s.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeView === 'chat' && !showEmptyHome && (
            <ChatThread
              key={`chat-${authUser.id}`}
              messages={messages}
              streamingText={streamingText}
              streamingStatus={streamingStatus}
              isStreaming={isStreaming}
              errorBanner={errorBanner}
              onRetryLast={handleRetryLast}
              onRegenerate={handleRegenerate}
              onEditUserMessage={handleEditUserMessage}
              isLight={isLight}
            />
          )}
        </main>

        {/* Persistent Bottom Theme Fade */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 nova-bottom-fade-shell z-[15] nova-bottom-fade"
        />

        {/* Bottom Pill-Shaped Capsule Composer */}
        {activeView === 'chat' && (
          <Composer
            key={`composer-${authUser.id}`}
            value={composerText}
            onChange={(val) => {
              composerTextRef.current = val;
              setComposerText(val);
            }}
            attachments={pendingAttachments}
            onUploadFiles={handleUploadFiles}
            onRemoveAttachment={handleRemoveAttachment}
            onRetryAttachment={handleRetryAttachment}
            isStreaming={isStreaming}
            onSend={handleSend}
            onStop={handleStop}
            onOpenVoice={() => {
              unlockVoiceContexts();
              setVoiceOpen(true);
            }}
            imageMode={composerImageMode}
            onToggleImageMode={(next) => {
              setComposerImageMode(next);
              if (next) {
                setComposerFocusTick((n) => n + 1);
              }
            }}
            focusSignal={composerFocusTick}
            isLight={isLight}
            disabled={!isOnline}
          />
        )}
      </div>

      {/* Non-blocking Connection Recovery & Offline Banner */}
      {(!isOnline ||
        bgConn.status === 'offline' ||
        bgConn.status === 'error' ||
        (bgConn.status === 'reconnecting' && bgConn.attempt >= 3)) && (
        <div
          role="status"
          className={`nova-error-enter fixed top-[max(36px,calc(env(safe-area-inset-top)+26px))] lg:top-3.5 left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-full backdrop-blur-2xl text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap ${
            isLight
              ? 'bg-white/90 border border-slate-900/[0.08] text-slate-900 shadow-[0_8px_24px_-6px_rgba(15,23,42,0.14),inset_0_1px_0_rgba(255,255,255,0.92)]'
              : 'bg-[#1B1D26]/88 border border-white/[0.12] text-white shadow-[0_12px_30px_-8px_rgba(0,0,0,0.58),inset_0_1px_0_rgba(255,255,255,0.08)]'
          }`}
        >
          {!isOnline || bgConn.status === 'offline' ? (
            <>
              <WifiOff
                className={`w-3.5 h-3.5 shrink-0 ${isLight ? 'text-[#C97300]' : 'text-[#FFB340]'}`}
                strokeWidth={2}
              />
              <span>Offline · Viewing saved chats</span>
            </>
          ) : bgConn.status === 'reconnecting' ? (
            <>
              <Loader2 className="w-3.5 h-3.5 text-[#007AFF] animate-spin shrink-0" />
              <span>Reconnecting{bgConn.attempt > 1 ? ` (${bgConn.attempt})` : '…'}</span>
            </>
          ) : (
            <>
              <AlertCircle
                className={`w-3.5 h-3.5 shrink-0 ${isLight ? 'text-[#D70015]' : 'text-[#FF453A]'}`}
                strokeWidth={2}
              />
              <span>Connection interrupted</span>
              <button
                type="button"
                onClick={() => bgReconnRef.current?.retryNow()}
                className="ml-0.5 min-h-[28px] px-3 rounded-full bg-[#007AFF] hover:bg-[#0071E3] active:bg-[#0062CC] text-white text-[11px] font-medium cursor-pointer transition-colors"
              >
                Retry
              </button>
            </>
          )}
        </div>
      )}

      {/* Real-Time Voice Conversation Overlay */}
      <VoiceModeOverlay
        key={`voice-${authUser.id}`}
        open={voiceOpen}
        user={authUser}
        conversationId={activeConversationId}
        voiceName={settings.voiceName}
        speechSpeed={settings.speechSpeed}
        voiceLiveWebSocket={voiceLiveWebSocket}
        voiceServerAvailable={voiceServerAvailable}
        onOpenMenu={() => setMobileMenuOpen(true)}
        onNewConversation={() => {
          setVoiceOpen(false);
          handleNewConversation();
        }}
        onOpenSettings={(section) => {
          setVoiceOpen(false);
          openSettings(section || 'preferences');
        }}
        onOpenMemory={() => {
          setVoiceOpen(false);
          setActiveView('memory');
        }}
        onSignOut={() => {
          setVoiceOpen(false);
          void handleSignOut();
        }}
        onClose={() => setVoiceOpen(false)}
        onTurnPersisted={handleVoiceTurnPersisted}
      />
    </div>
  );
}
