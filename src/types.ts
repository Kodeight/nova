export interface AuthUser {
  id: string;
  name: string;
  email: string;
  rememberMe: boolean;
  lastLoginAt: number;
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

export interface MessageItem {
  id: string;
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

export interface ConversationItem {
  id: string;
  title: string;
  projectId: string | null;
  modelPreference: string;
  summary: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectItem {
  id: string;
  name: string;
  description: string;
  techStack: string;
  architectureNotes: string;
  constraints: string;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryItem {
  id: string;
  category: 'preference' | 'personal' | 'project' | 'decision' | 'fact';
  projectId: string | null;
  content: string;
  sourceConversationId: string | null;
  createdAt: number;
  updatedAt: number;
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
  enableNotifications?: boolean;
  responseStyle?: 'balanced' | 'concise' | 'detailed';
}

export interface ProviderStatus {
  id: string;
  provider:
    | 'gemini'
    | 'ovh'
    | 'kilo'
    | 'pollinations'
    | 'groq'
    | 'cerebras'
    | 'cloudflare'
    | 'nvidia'
    | 'huggingface'
    | 'together'
    | 'fireworks';
  modelId: string;
  displayName: string;
  freeTierEligible: boolean;
  priority: number;
  contextWindow: number;
  rateLimitInfo: string;
  capabilities: {
    text: boolean;
    streaming: boolean;
    vision: boolean;
    imageUnderstanding?: boolean;
    video: boolean;
    audio: boolean;
    audioInput?: boolean;
    webSearch: boolean;
    coding: boolean;
    reasoning: boolean;
  };
  configured: boolean;
  status: 'healthy' | 'cooldown' | 'unconfigured';
  lastSuccessAt: number | null;
  lastError: string | null;
  cooldownUntil: number;
  failureCount: number;
}

export interface UploadedAttachment extends MessageAttachmentRef {
  extractedPreview?: string;
  metadata?: Record<string, unknown>;
}

export interface ComposerAttachmentItem {
  localId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  localPreviewUrl: string | null;
  status: 'uploading' | 'ready' | 'error';
  progress: number;
  error?: string;
  uploaded?: UploadedAttachment;
}

export type ActiveView = 'chat' | 'projects' | 'create' | 'memory' | 'settings' | 'search';
export type SettingsSection = 'account' | 'preferences' | 'ai' | 'data' | 'about';
