import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Code2,
  Compass,
  FileSpreadsheet,
  ImagePlus,
  Loader2,
  Mail,
  Menu,
  PanelLeft,
  RefreshCw,
  Settings as SettingsIcon,
  SquarePen,
} from 'lucide-react';
import { AuthView } from './components/AuthView';
import { ChatThread } from './components/ChatThread';
import { Composer } from './components/Composer';
import { CreateImageView } from './components/CreateImageView';
import { MemoryView } from './components/MemoryView';
import { ProjectsView } from './components/ProjectsView';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { VoiceModeOverlay } from './components/VoiceModeOverlay';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  apiFetch,
  ensureFreshAccessToken,
  refreshSessionSingleFlight,
  restoreSessionOnBoot,
  setActiveSession,
  signOutExplicitly,
  subscribeSessionInvalidated,
  subscribeSessionUpdated,
} from './lib/authClient';
import {
  probeServerHealth,
  ReconnectionManager,
  type ConnectionSnapshot,
} from './lib/connectionManager';
import { unlockVoiceOutputContext } from './lib/voiceAudio';
import type {
  ActiveView,
  AuthUser,
  ConversationItem,
  GroundingSource,
  MemoryItem,
  MessageItem,
  NovaSettings,
  ProjectItem,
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
};

const SUGGESTIONS = [
  {
    label: 'Draft an email',
    prompt: 'Help me write a clear, concise email about ',
    icon: <Mail className="w-4 h-4 text-blue-400 shrink-0" />,
  },
  {
    label: 'Review or debug code',
    prompt: 'Help me review and improve this code: ',
    icon: <Code2 className="w-4 h-4 text-sky-400 shrink-0" />,
  },
  {
    label: 'Analyze a file or dataset',
    prompt: 'Analyze the key insights and patterns in ',
    icon: <FileSpreadsheet className="w-4 h-4 text-indigo-400 shrink-0" />,
  },
  {
    label: 'Research a topic',
    prompt: 'Research and summarize the latest facts on ',
    icon: <Compass className="w-4 h-4 text-blue-300 shrink-0" />,
  },
  {
    label: 'Generate an image',
    action: 'create' as const,
    prompt: '',
    icon: <ImagePlus className="w-4 h-4 text-sky-300 shrink-0" />,
  },
];

export default function App() {
  const isOnline = useOnlineStatus();

  // Persistent session restored via HttpOnly refresh cookie + short-lived in-memory access token
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [bootNetworkError, setBootNetworkError] = useState<boolean>(false);
  const [bootConn, setBootConn] = useState<ConnectionSnapshot>({
    status: 'connected',
    attempt: 0,
    lastError: null,
    nextRetryAt: null,
  });
  const [bgConn, setBgConn] = useState<ConnectionSnapshot>({
    status: 'connected',
    attempt: 0,
    lastError: null,
    nextRetryAt: null,
  });

  const [activeView, setActiveView] = useState<ActiveView>('chat');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState(false);

  const [settings, setSettings] = useState<NovaSettings>(DEFAULT_SETTINGS);
  const [imageCap, setImageCap] = useState<{ available: boolean }>({ available: true });

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeConversationId, setActiveConversationId] = useState<string | null>(() => {
    const hash = window.location.hash;
    const match = hash.match(/c=([a-zA-Z0-9-]+)/);
    if (match) return match[1];
    try {
      return sessionStorage.getItem('nova_active_conv_id') || null;
    } catch {
      return null;
    }
  });
  const [messages, setMessages] = useState<MessageItem[]>([]);

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [memories, setMemories] = useState<MemoryItem[]>([]);

  // Composer & Streaming State (draft restored across refreshes/network drops)
  const draftKey = `nova_draft_${activeConversationId || 'new'}`;
  const draftAttKey = `nova_draft_att_${activeConversationId || 'new'}`;
  const [composerText, setComposerText] = useState(() => {
    try {
      return sessionStorage.getItem(`nova_draft_${activeConversationId || 'new'}`) || '';
    } catch {
      return '';
    }
  });
  const [pendingAttachments, setPendingAttachments] = useState<UploadedAttachment[]>(() => {
    try {
      const raw = sessionStorage.getItem(`nova_draft_att_${activeConversationId || 'new'}`);
      return raw ? (JSON.parse(raw) as UploadedAttachment[]) : [];
    } catch {
      return [];
    }
  });
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const pendingSendIdsRef = useRef<Map<string, { clientConversationId: string; clientMessageId: string }>>(new Map());
  const bootReconnRef = useRef<ReconnectionManager | null>(null);
  const bgReconnRef = useRef<ReconnectionManager | null>(null);

  const [voiceOpen, setVoiceOpen] = useState(false);
  const [createInitialPrompt, setCreateInitialPrompt] = useState('');

  // Persist unsent composer text & attachments in sessionStorage
  useEffect(() => {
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
    try {
      if (pendingAttachments.length > 0) {
        sessionStorage.setItem(draftAttKey, JSON.stringify(pendingAttachments));
      } else {
        sessionStorage.removeItem(draftAttKey);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [draftAttKey, pendingAttachments]);

  const clearAuthState = useCallback(() => {
    abortControllerRef.current?.abort();
    bgReconnRef.current?.stop();
    setAuthUser(null);
    setConversations([]);
    setMessages([]);
    setMemories([]);
    setProjects([]);
    setActiveConversationId(null);
    setActiveProjectId(null);
    setPendingAttachments([]);
    setComposerText('');
    setSettings(DEFAULT_SETTINGS);
    setActiveView('chat');
    setVoiceOpen(false);
    try {
      sessionStorage.removeItem('nova_active_conv_id');
    } catch {
      // Ignore
    }
  }, []);

  const attemptBootRestore = useCallback(async (): Promise<boolean> => {
    try {
      const result = await restoreSessionOnBoot();
      if (result.status === 'authenticated') {
        setAuthUser(result.session.user);
        setBootNetworkError(false);
        return true;
      }
      if (result.status === 'unauthenticated') {
        setAuthUser(null);
        setBootNetworkError(false);
        return true;
      }
      setBootNetworkError(true);
      return false;
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    attemptBootRestore();
  }, [attemptBootRestore]);

  useEffect(() => {
    const manager = new ReconnectionManager({
      onAttempt: async () => {
        const healthy = await probeServerHealth(5000);
        if (!healthy) return false;
        return attemptBootRestore();
      },
      onStateChange: setBootConn,
      backoff: { baseMs: 900, maxMs: 18_000, factor: 2, jitterRatio: 0.25 },
      errorThresholdAttempts: 3,
    });
    bootReconnRef.current = manager;
    return () => {
      manager.destroy();
      bootReconnRef.current = null;
    };
  }, [attemptBootRestore]);

  useEffect(() => {
    if (bootNetworkError && !authUser) {
      bootReconnRef.current?.start('Waiting for connection to restore your session without signing you out.');
    } else {
      bootReconnRef.current?.stop();
    }
  }, [bootNetworkError, authUser]);

  useEffect(() => {
    const unsubUpdate = subscribeSessionUpdated((session) => {
      setAuthUser(session.user);
      setBootNetworkError(false);
    });
    const unsubInvalid = subscribeSessionInvalidated(() => {
      clearAuthState();
    });
    return () => {
      unsubUpdate();
      unsubInvalid();
    };
  }, [clearAuthState]);

  const handleSignOut = useCallback(async () => {
    clearAuthState();
    await signOutExplicitly();
  }, [clearAuthState]);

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

  // Sync active conversation ID in URL hash and sessionStorage
  useEffect(() => {
    if (!authUser) return;
    try {
      if (activeConversationId) {
        sessionStorage.setItem('nova_active_conv_id', activeConversationId);
      } else {
        sessionStorage.removeItem('nova_active_conv_id');
      }
    } catch {
      // Ignore
    }
    if (activeConversationId) {
      window.history.replaceState(null, '', `#c=${activeConversationId}`);
    } else if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [authUser, activeConversationId]);

  const loadSettingsAndCapabilities = useCallback(async () => {
    if (!authUser) return;
    try {
      const [sRes, pRes] = await Promise.all([
        apiFetch('/api/settings', { timeoutMs: 8000 }),
        apiFetch('/api/providers', { timeoutMs: 8000 }),
      ]);
      if (sRes.ok) {
        const s = (await sRes.json()) as NovaSettings;
        setSettings(s);
      }
      if (pRes.ok) {
        const pData = (await pRes.json()) as {
          imageGeneration: { available: boolean };
        };
        if (pData.imageGeneration) {
          setImageCap({ available: Boolean(pData.imageGeneration.available) });
        }
      }
    } catch {
      bgReconnRef.current?.start('Reconnecting to sync settings…');
    }
  }, [authUser]);

  const loadConversations = useCallback(
    async (q?: string) => {
      if (!authUser) return;
      try {
        const url = q ? `/api/conversations?q=${encodeURIComponent(q)}` : '/api/conversations';
        const res = await apiFetch(url, { timeoutMs: 8000 });
        if (res.ok) {
          setConversations((await res.json()) as ConversationItem[]);
        }
      } catch {
        bgReconnRef.current?.start('Connection interrupted. Syncing conversations…');
      }
    },
    [authUser]
  );

  const loadProjects = useCallback(async () => {
    if (!authUser) return;
    try {
      const res = await apiFetch('/api/projects', { timeoutMs: 8000 });
      if (res.ok) setProjects((await res.json()) as ProjectItem[]);
    } catch {
      // Ignore
    }
  }, [authUser]);

  const loadMemories = useCallback(async () => {
    if (!authUser) return;
    try {
      const res = await apiFetch('/api/memories', { timeoutMs: 8000 });
      if (res.ok) setMemories((await res.json()) as MemoryItem[]);
    } catch {
      // Ignore
    }
  }, [authUser]);

  const loadConversationMessages = useCallback(
    async (convId: string) => {
      if (!authUser) return;
      try {
        const res = await apiFetch(`/api/conversations/${convId}`, { timeoutMs: 8000 });
        if (res.status === 404) {
          setActiveConversationId(null);
          setMessages([]);
          return;
        }
        if (!res.ok) {
          bgReconnRef.current?.start('Unable to sync conversation. Retrying…');
          return;
        }
        const data = (await res.json()) as {
          conversation: ConversationItem;
          messages: MessageItem[];
        };
        setMessages((prev) => {
          // Preserve any optimistic unsent user message for this conversation if not yet persisted
          const optimistic = prev.filter(
            (m) =>
              m.id.startsWith('optimistic-') &&
              !data.messages.some((persisted) => persisted.content === m.content && persisted.role === 'user')
          );
          return optimistic.length > 0 ? [...data.messages, ...optimistic] : data.messages;
        });
        setActiveProjectId(data.conversation.projectId);
      } catch {
        // Keep existing cached messages and trigger background recovery
        bgReconnRef.current?.start('Connection interrupted. Waiting to resync…');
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

    const manager = new ReconnectionManager({
      onAttempt: async () => {
        const healthy = await probeServerHealth(5000);
        if (!healthy) return false;
        const token = await ensureFreshAccessToken();
        if (!token) return false;
        await Promise.all([
          loadSettingsAndCapabilities(),
          loadConversations(searchQuery),
          activeConversationId ? loadConversationMessages(activeConversationId) : Promise.resolve(),
        ]);
        return true;
      },
      onStateChange: setBgConn,
      backoff: { baseMs: 1000, maxMs: 25_000, factor: 2, jitterRatio: 0.25 },
      errorThresholdAttempts: 3,
    });
    bgReconnRef.current = manager;

    if (!isOnline) {
      manager.start('Offline — viewing cached history');
    }

    const onWake = () => {
      if (document.visibilityState === 'visible') {
        ensureFreshAccessToken().catch(() => {
          manager.start('Refreshing session…');
        });
      }
    };
    const onOnline = () => {
      manager.retryNow();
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
    searchQuery,
    activeConversationId,
    loadSettingsAndCapabilities,
    loadConversations,
    loadConversationMessages,
  ]);

  useEffect(() => {
    if (!authUser) return;
    loadSettingsAndCapabilities();
    loadConversations();
    loadProjects();
    loadMemories();
  }, [authUser, loadSettingsAndCapabilities, loadConversations, loadProjects, loadMemories]);

  useEffect(() => {
    if (!authUser) return;
    const timer = setTimeout(() => {
      loadConversations(searchQuery);
    }, 180);
    return () => clearTimeout(timer);
  }, [authUser, searchQuery, loadConversations]);

  useEffect(() => {
    if (!authUser) return;
    if (activeConversationId) {
      loadConversationMessages(activeConversationId);
    } else {
      setMessages([]);
    }
  }, [authUser, activeConversationId, loadConversationMessages]);

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    if (!authUser) return;
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setUploading(true);
    setUploadProgress(0);
    setErrorBanner(null);

    const uploadWithToken = (token: string | null) =>
      new Promise<{ status: number; files?: UploadedAttachment[]; error?: string }>((resolve, reject) => {
        const formData = new FormData();
        for (const f of files) {
          formData.append('files', f);
        }
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/files/upload');
        xhr.withCredentials = true;
        xhr.setRequestHeader('X-Requested-With', 'nova-client');
        if (token) {
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        }
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) {
            setUploadProgress(Math.round((e.loaded / e.total) * 100));
          }
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText || '{}') as {
              files?: UploadedAttachment[];
              error?: string;
            };
            resolve({ status: xhr.status, files: parsed.files, error: parsed.error });
          } catch {
            resolve({ status: xhr.status, error: 'Invalid upload server response.' });
          }
        };
        xhr.onerror = () => reject(new Error('Network error while uploading files.'));
        xhr.send(formData);
      });

    try {
      const freshToken = await ensureFreshAccessToken();
      let result = await uploadWithToken(freshToken);
      if (result.status === 401) {
        const refreshed = await refreshSessionSingleFlight();
        if (refreshed.ok) {
          result = await uploadWithToken(refreshed.session.token);
        } else if (refreshed.fatal) {
          clearAuthState();
          throw new Error('Session expired. Please sign in again.');
        }
      }

      if (result.status >= 200 && result.status < 300 && result.files) {
        setPendingAttachments((prev) => [...prev, ...result.files!]);
      } else {
        throw new Error(result.error || 'File upload failed.');
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const streamRequest = async (payload: {
    conversationId?: string | null;
    clientConversationId?: string;
    clientMessageId?: string;
    content?: string;
    attachmentIds?: string[];
    editMessageId?: string;
    regenerateFromMessageId?: string;
  }) => {
    if (isStreaming || !authUser) return;
    setErrorBanner(null);
    setIsStreaming(true);
    setStreamingText('');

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

    try {
      resetIdleWatchdog();
      const res = await apiFetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          ...payload,
          projectId: activeProjectId,
        }),
      });

      if (!res.ok || !res.body) {
        throw new Error(`Request failed (${res.status}).`);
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
              if (parsed.conversationId) {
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
            } else if (parsed.type === 'retry_reset') {
              accumulatedText = '';
              setStreamingText('');
            } else if (parsed.type === 'delta' && parsed.text) {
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
              bgReconnRef.current?.stop();
              loadConversations(searchQuery);
              loadMemories();
            } else if (parsed.type === 'error') {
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
      abortControllerRef.current = null;
      loadSettingsAndCapabilities();
    }
  };

  const handleSend = async () => {
    const text = composerText.trim();
    const attIds = pendingAttachments.map((a) => a.id);
    if (!text && attIds.length === 0) return;

    const optimisticId = `optimistic-${Date.now()}`;
    const clientConversationId = activeConversationId || crypto.randomUUID();
    const clientMessageId = crypto.randomUUID();
    pendingSendIdsRef.current.set(optimisticId, { clientConversationId, clientMessageId });

    const optimisticUser: MessageItem = {
      id: optimisticId,
      conversationId: clientConversationId,
      role: 'user',
      content: text || 'Analyze the attached file(s).',
      attachments: pendingAttachments,
      providerId: null,
      modelId: null,
      grounding: [],
      generatedImages: [],
      createdAt: Date.now(),
    };

    setMessages((prev) => [...prev, optimisticUser]);
    setComposerText('');
    setPendingAttachments([]);
    setActiveView('chat');

    await streamRequest({
      conversationId: activeConversationId,
      clientConversationId,
      clientMessageId,
      content: text,
      attachmentIds: attIds,
    });
  };

  const handleStop = () => {
    abortControllerRef.current?.abort();
  };

  const handleRegenerate = async (assistantMessageId: string) => {
    if (!activeConversationId || isStreaming) return;
    const idx = messages.findIndex((m) => m.id === assistantMessageId);
    if (idx !== -1) {
      setMessages((prev) => prev.slice(0, idx));
    }
    await streamRequest({
      conversationId: activeConversationId,
      regenerateFromMessageId: assistantMessageId,
    });
  };

  const handleEditUserMessage = async (messageId: string, newContent: string) => {
    if (!activeConversationId || isStreaming) return;
    const idx = messages.findIndex((m) => m.id === messageId);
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
    // Remove any trailing interrupted/partial assistant messages before retrying
    setMessages((prev) => prev.slice(0, actualIdx + 1));

    const tracked = pendingSendIdsRef.current.get(lastUser.id);
    await streamRequest({
      conversationId: activeConversationId,
      clientConversationId: tracked?.clientConversationId,
      clientMessageId: tracked?.clientMessageId,
      content: lastUser.content,
      attachmentIds: lastUser.attachments.map((a) => a.id),
      editMessageId: lastUser.id.startsWith('optimistic-') ? undefined : lastUser.id,
    });
  };

  const handleNewConversation = () => {
    if (isStreaming) handleStop();
    setActiveConversationId(null);
    setMessages([]);
    setErrorBanner(null);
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
      loadConversations(searchQuery);
      loadMemories();
    },
    [loadConversations, loadMemories, searchQuery]
  );

  if (authChecking) {
    return (
      <div className="fixed inset-0 h-dvh min-h-[-webkit-fill-available] w-full nova-atmosphere-dark text-white flex flex-col items-center justify-center p-6">
        <div
          aria-hidden="true"
          className="nova-diagonal-sheen pointer-events-none fixed -top-1/4 -left-1/4 w-[140vw] h-[75vh] bg-[linear-gradient(135deg,rgba(147,197,253,0.3)_0%,rgba(96,165,250,0.26)_28%,rgba(59,130,246,0.16)_54%,transparent_80%)] blur-3xl"
        />
        <div className="relative z-10 flex flex-col items-center gap-4">
          <div
            aria-hidden="true"
            className="w-10 h-10 rounded-full bg-[radial-gradient(circle_at_35%_35%,#93c5fd,#2563eb_65%,#0f172a)] border border-blue-400/50 animate-pulse"
          />
          <Loader2 className="w-5 h-5 text-blue-300 animate-spin" />
        </div>
      </div>
    );
  }

  if (bootNetworkError && !authUser) {
    const isOfflineState = !isOnline || bootConn.status === 'offline';
    const isRepeatedFailure = bootConn.status === 'error';
    const statusTitle = isOfflineState
      ? 'You’re offline'
      : bootConn.status === 'reconnecting'
        ? 'Reconnecting…'
        : 'Connection delayed';
    const statusDetail = isOfflineState
      ? 'Waiting for your internet connection to restore your session without signing you out.'
      : isRepeatedFailure
        ? bootConn.lastError ||
          'Still unable to reach NOVA servers. Retrying automatically with backoff while preserving your session.'
        : bootConn.attempt > 1
          ? `Restoring your session automatically (attempt ${bootConn.attempt})…`
          : 'Waiting for connection to restore your session without signing you out.';

    return (
      <div className="fixed inset-0 h-dvh min-h-[-webkit-fill-available] w-full nova-atmosphere-dark text-white flex flex-col items-center justify-center p-6">
        <div
          aria-hidden="true"
          className="nova-diagonal-sheen pointer-events-none fixed -top-1/4 -left-1/4 w-[140vw] h-[75vh] bg-[linear-gradient(135deg,rgba(147,197,253,0.3)_0%,rgba(96,165,250,0.26)_28%,rgba(59,130,246,0.16)_54%,transparent_80%)] blur-3xl"
        />
        <div className="relative z-10 rounded-[50px] liquid-glass px-8 py-7 max-w-sm w-full text-center space-y-4">
          <div className="flex items-center justify-center gap-2">
            {bootConn.status === 'reconnecting' && (
              <Loader2 className="w-4 h-4 text-blue-300 animate-spin shrink-0" />
            )}
            <p className="font-display text-lg font-semibold">{statusTitle}</p>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">{statusDetail}</p>
          <button
            type="button"
            onClick={() => {
              bootReconnRef.current?.retryNow();
            }}
            className="min-h-[44px] px-6 rounded-[50px] bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-2 cursor-pointer transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${bootConn.status === 'reconnecting' ? 'animate-spin' : ''}`} />
            <span>Retry connection</span>
          </button>
        </div>
      </div>
    );
  }

  if (!authUser) {
    return (
      <AuthView
        onAuthenticated={({ user, token, expiresAt }) => {
          setActiveSession({ user, token, expiresAt });
          setAuthUser(user);
          setBootNetworkError(false);
        }}
      />
    );
  }

  const isLight = settings.theme === 'light';
  const atmosphereClass =
    settings.theme === 'light'
      ? 'nova-atmosphere-light text-slate-900'
      : settings.theme === 'midnight'
        ? 'nova-atmosphere-midnight text-white'
        : 'nova-atmosphere-dark text-white';

  const displayName = settings.userName.trim() || authUser.name.trim();
  const greetingHeading = displayName ? `Hello, ${displayName}.` : 'Hello.';
  const showEmptyHome = activeView === 'chat' && messages.length === 0 && !isStreaming;

  return (
    <div
      className={`fixed inset-0 h-dvh min-h-[-webkit-fill-available] w-full flex overflow-hidden ${atmosphereClass}`}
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
      {/* Animated Diagonal Blue Glows (Lighter Sky/Azure Shades + Royal Blue + Grain) */}
      {settings.theme !== 'light' && (
        <>
          <div
            aria-hidden="true"
            className="nova-diagonal-sheen pointer-events-none fixed -top-1/4 -left-1/4 w-[140vw] h-[75vh] bg-[linear-gradient(135deg,rgba(147,197,253,0.3)_0%,rgba(96,165,250,0.28)_28%,rgba(59,130,246,0.18)_54%,transparent_80%)] blur-3xl"
          />
          <div
            aria-hidden="true"
            className="nova-ambient-glow pointer-events-none fixed inset-x-0 -top-24 h-[60vh] bg-[radial-gradient(65%_72%_at_28%_18%,rgba(125,211,252,0.26),rgba(59,130,246,0.18)_45%,transparent_75%)] blur-2xl"
          />
          <div aria-hidden="true" className="nova-grain fixed inset-0" />
        </>
      )}

      {/* Drag & Drop Upload Overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-50 bg-blue-950/75 backdrop-blur-sm border-2 border-dashed border-blue-400/60 flex items-center justify-center p-6 pointer-events-none">
          <div className="text-center space-y-2 rounded-[50px] liquid-glass px-8 py-6">
            <p className="font-display text-xl font-semibold text-white">Drop files to analyze</p>
            <p className="text-sm text-blue-200">
              Documents, code, spreadsheets, images, videos, audio, or archives
            </p>
          </div>
        </div>
      )}

      {/* Sidebar */}
      <Sidebar
        user={authUser}
        onSignOut={handleSignOut}
        openMobile={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        desktopCollapsed={desktopSidebarCollapsed}
        activeView={activeView}
        onSelectView={setActiveView}
        conversations={conversations}
        activeConversationId={activeConversationId}
        onSelectConversation={(id) => setActiveConversationId(id)}
        onNewConversation={handleNewConversation}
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
        isLight={isLight}
      />

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full relative z-10">
        {/* Minimal Navigation Row (status-bar / Dynamic Island safe) */}
        <header className="pt-[max(8px,env(safe-area-inset-top))] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] shrink-0">
          <div className="h-13 sm:h-14 px-3 sm:px-5 flex items-center justify-between gap-4">
            {/* Left: Menu / Sidebar Toggle */}
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className={`lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-[50px] transition-colors cursor-pointer ${
                  isLight ? 'hover:bg-black/5 text-slate-800' : 'hover:bg-white/8 text-white'
                }`}
                aria-label="Open menu"
              >
                <Menu className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={() => setDesktopSidebarCollapsed((c) => !c)}
                className={`hidden lg:flex min-h-[40px] min-w-[40px] items-center justify-center rounded-[50px] transition-colors cursor-pointer ${
                  isLight ? 'hover:bg-black/5 text-slate-700' : 'hover:bg-white/8 text-slate-300'
                }`}
                aria-label="Toggle sidebar"
              >
                <PanelLeft className="w-5 h-5" />
              </button>
            </div>

            {/* Right: New Chat / Settings */}
            <div className="flex items-center gap-1.5 shrink-0">

              {messages.length > 0 && activeView === 'chat' && (
                <button
                  type="button"
                  onClick={handleNewConversation}
                  className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-[50px] transition-colors cursor-pointer ${
                    isLight ? 'hover:bg-black/5 text-slate-700' : 'hover:bg-white/8 text-slate-200'
                  }`}
                  aria-label="New conversation"
                  title="New conversation"
                >
                  <SquarePen className="w-[18px] h-[18px]" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setActiveView(activeView === 'settings' ? 'chat' : 'settings')}
                className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-[50px] transition-colors cursor-pointer ${
                  isLight ? 'hover:bg-black/5 text-slate-700' : 'hover:bg-white/8 text-slate-200'
                }`}
                aria-label="Settings"
                title="Settings"
              >
                <SettingsIcon className="w-[18px] h-[18px]" />
              </button>
            </div>
          </div>
        </header>

        {/* Main Scrollable Area */}
        <main className="flex-1 overflow-y-auto nova-scroll flex flex-col pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
          {activeView === 'projects' && (
            <ProjectsView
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

          {activeView === 'create' && (
            <CreateImageView
              imageCapability={imageCap}
              initialPrompt={createInitialPrompt}
              isLight={isLight}
            />
          )}

          {activeView === 'memory' && (
            <MemoryView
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
              user={authUser}
              onSignOut={handleSignOut}
              settings={settings}
              onUpdateSettings={async (patch) => {
                const next = { ...settings, ...patch };
                setSettings(next);
                await apiFetch('/api/settings', {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(patch),
                });
              }}
              onClearAllConversations={async () => {
                await apiFetch('/api/conversations', { method: 'DELETE' });
                handleNewConversation();
                await loadConversations();
              }}
              onOpenMemory={() => setActiveView('memory')}
              isLight={isLight}
            />
          )}

          {activeView === 'chat' && showEmptyHome && (
            <div className="flex-1 flex flex-col justify-between max-w-3xl w-full mx-auto px-5 sm:px-6 pt-[clamp(1.25rem,5dvh,4rem)] pb-3">
              {/* Welcoming Greeting */}
              <div className="space-y-2 text-center sm:text-left max-w-xl mx-auto sm:mx-0">
                <h1 className="font-display text-[clamp(1.75rem,4.5vw,2.35rem)] font-semibold tracking-tight text-balance leading-[1.15]">
                  {greetingHeading}
                  <br />
                  <span className={isLight ? 'text-slate-600 font-medium' : 'text-white/75 font-medium'}>
                    How can I help you today?
                  </span>
                </h1>
              </div>

              {/* Generous Open Atmospheric Space */}
              <div className="flex-1 min-h-[48px]" />

              {/* Contextual Unobtrusive Suggestions (50px rounded) */}
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 pb-3">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => {
                      if (s.action === 'create') {
                        setActiveView('create');
                      } else {
                        setComposerText(s.prompt);
                      }
                    }}
                    className={`min-h-[44px] px-5 py-2 rounded-[50px] liquid-glass-subtle text-[13px] font-medium inline-flex items-center gap-2 transition-all hover:brightness-110 cursor-pointer whitespace-nowrap ${
                      isLight ? 'text-slate-700' : 'text-slate-200'
                    }`}
                  >
                    {s.icon}
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeView === 'chat' && !showEmptyHome && (
            <ChatThread
              messages={messages}
              streamingText={streamingText}
              isStreaming={isStreaming}
              errorBanner={errorBanner}
              onRetryLast={handleRetryLast}
              onRegenerate={handleRegenerate}
              onEditUserMessage={handleEditUserMessage}
              isLight={isLight}
            />
          )}
        </main>

        {/* Bottom Pill-Shaped Capsule Composer */}
        {activeView === 'chat' && (
          <Composer
            value={composerText}
            onChange={setComposerText}
            attachments={pendingAttachments}
            onUploadFiles={handleUploadFiles}
            onRemoveAttachment={(id) =>
              setPendingAttachments((prev) => prev.filter((a) => a.id !== id))
            }
            uploading={uploading}
            uploadProgress={uploadProgress}
            isStreaming={isStreaming}
            onSend={handleSend}
            onSendVoiceMessage={async (file, caption) => {
              const formData = new FormData();
              formData.append('files', file);
              try {
                const freshToken = await ensureFreshAccessToken();
                const res = await apiFetch('/api/files/upload', {
                  method: 'POST',
                  headers: freshToken ? { Authorization: `Bearer ${freshToken}` } : undefined,
                  body: formData,
                });
                const data = await res.json() as { files?: UploadedAttachment[]; error?: string };
                if (res.ok && data.files && data.files.length > 0) {
                  const attIds = data.files.map((a) => a.id);
                  const optimisticUser: MessageItem = {
                    id: `optimistic-${Date.now()}`,
                    conversationId: activeConversationId || 'pending',
                    role: 'user',
                    content: caption.trim() || 'Voice message',
                    attachments: data.files,
                    providerId: null,
                    modelId: null,
                    grounding: [],
                    generatedImages: [],
                    createdAt: Date.now(),
                  };
                  setMessages((prev) => [...prev, optimisticUser]);
                  setComposerText('');
                  setPendingAttachments([]);
                  setActiveView('chat');
                  await streamRequest({
                    conversationId: activeConversationId,
                    content: caption.trim(),
                    attachmentIds: attIds,
                  });
                } else {
                  setErrorBanner(data.error || 'Voice message upload failed.');
                }
              } catch (err) {
                setErrorBanner(err instanceof Error ? err.message : 'Voice message upload failed.');
              }
            }}
            onStop={handleStop}
            onOpenVoice={() => {
              unlockVoiceOutputContext();
              setVoiceOpen(true);
            }}
            onQuickImagePrompt={() => {
              setCreateInitialPrompt(composerText.trim());
              setActiveView('create');
            }}
            isLight={isLight}
            disabled={!isOnline}
          />
        )}
      </div>

      {/* Non-blocking Connection Recovery & Offline Banner */}
      {(!isOnline || bgConn.status !== 'connected') && (
        <div className="fixed top-[max(14px,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-[50px] liquid-glass text-xs font-medium inline-flex items-center gap-2.5 shadow-lg">
          {!isOnline || bgConn.status === 'offline' ? (
            <span className="text-amber-300">Offline — viewing cached history</span>
          ) : bgConn.status === 'reconnecting' ? (
            <>
              <Loader2 className="w-3.5 h-3.5 text-blue-300 animate-spin shrink-0" />
              <span className="text-blue-100">
                Reconnecting{bgConn.attempt > 1 ? ` (${bgConn.attempt})` : '…'}
              </span>
            </>
          ) : (
            <>
              <span className="text-rose-200">Connection interrupted</span>
              <button
                type="button"
                onClick={() => bgReconnRef.current?.retryNow()}
                className="px-2.5 py-0.5 rounded-[50px] bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium cursor-pointer"
              >
                Retry
              </button>
            </>
          )}
        </div>
      )}

      {/* Real-Time Voice Conversation Overlay */}
      <VoiceModeOverlay
        open={voiceOpen}
        conversationId={activeConversationId}
        voiceName={settings.voiceName}
        onClose={() => setVoiceOpen(false)}
        onTurnPersisted={handleVoiceTurnPersisted}
      />
    </div>
  );
}
