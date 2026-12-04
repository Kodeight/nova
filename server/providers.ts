import {
  getProviderHealth,
  recordProviderFailure,
  recordProviderProbe,
  recordProviderSuccess,
  type GroundingSource,
} from './db.ts';
import { getGeminiClient, hasGeminiKey } from './gemini.ts';

export type ProviderKind =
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

export type ProviderAccessTier = 'primary' | 'keyless' | 'optional_keyed';
export type TaskType = 'general' | 'coding' | 'reasoning' | 'vision' | 'lightweight' | 'long_context';

export interface ProviderCapabilities {
  text: boolean;
  streaming: boolean;
  vision: boolean;
  imageUnderstanding: boolean;
  video: boolean;
  audio: boolean;
  audioInput: boolean;
  audioOutput: boolean;
  realtimeAudio: boolean;
  toolCalling: boolean;
  structuredJson: boolean;
  longContext: boolean;
  fileProcessing: boolean;
  webSearch: boolean;
  coding: boolean;
  reasoning: boolean;
  openWeight: boolean;
}

export interface ProviderDefinition {
  id: string;
  provider: ProviderKind;
  accessTier: ProviderAccessTier;
  modelId: string;
  displayName: string;
  freeTierEligible: true;
  priority: number;
  qualityRank: number;
  contextWindow: number;
  rateLimitInfo: string;
  endpointUrl: string;
  useNonStreamingFallback?: boolean;
  capabilities: ProviderCapabilities;
}

export interface ProviderStatusView extends ProviderDefinition {
  configured: boolean;
  status: 'healthy' | 'cooldown' | 'unconfigured';
  lastSuccessAt: number | null;
  lastCheckedAt: number | null;
  lastError: string | null;
  cooldownUntil: number;
  failureCount: number;
  successCount: number;
  totalRequests: number;
  avgLatencyMs: number | null;
}

const DEFAULT_BASE_CAPABILITIES: Omit<ProviderCapabilities, 'vision' | 'imageUnderstanding' | 'video' | 'audio' | 'audioInput' | 'coding' | 'reasoning' | 'longContext' | 'openWeight'> = {
  text: true,
  streaming: true,
  audioOutput: false,
  realtimeAudio: false,
  toolCalling: true,
  structuredJson: true,
  fileProcessing: true,
  webSearch: false,
};

const OVH_ENDPOINT = 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions';
const OVH_MODELS_URL = 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/models';
const KILO_ENDPOINT = 'https://api.kilo.ai/api/gateway/chat/completions';
const KILO_MODELS_URL = 'https://api.kilo.ai/api/gateway/models';
const POLLINATIONS_ENDPOINT = 'https://text.pollinations.ai/openai';
const POLLINATIONS_MODELS_URL = 'https://text.pollinations.ai/models';

// Verified baseline providers:
// 1. Primary: Existing Gemini integration
// 2. Officially documented keyless public endpoints: OVHcloud AI Endpoints, Kilo Gateway (:free), Pollinations Text (anonymous tier)
// 3. Optional keyed providers: Strictly excluded from routing unless valid keys exist in process.env
const STATIC_PROVIDERS: ProviderDefinition[] = [
  {
    id: 'gemini:gemini-4-hydrogen',
    provider: 'gemini',
    accessTier: 'primary',
    modelId: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Flash (Hydrogen)',
    freeTierEligible: true,
    priority: 1,
    qualityRank: 100,
    contextWindow: 1_000_000,
    rateLimitInfo: 'Primary configured Gemini engine',
    endpointUrl: 'sdk:@google/genai',
    capabilities: {
      text: true,
      streaming: true,
      vision: true,
      imageUnderstanding: true,
      video: true,
      audio: true,
      audioInput: true,
      audioOutput: false,
      realtimeAudio: true,
      toolCalling: true,
      structuredJson: true,
      longContext: true,
      fileProcessing: true,
      webSearch: true,
      coding: true,
      reasoning: true,
      openWeight: false,
    },
  },
  {
    id: 'gemini:gemini-3.1-flash-lite',
    provider: 'gemini',
    accessTier: 'primary',
    modelId: 'gemini-3.1-flash-lite',
    displayName: 'Gemini 3.1 Flash Lite',
    freeTierEligible: true,
    priority: 2,
    qualityRank: 88,
    contextWindow: 1_000_000,
    rateLimitInfo: 'High-throughput Gemini fallback',
    endpointUrl: 'sdk:@google/genai',
    capabilities: {
      text: true,
      streaming: true,
      vision: true,
      imageUnderstanding: true,
      video: false,
      audio: false,
      audioInput: false,
      audioOutput: false,
      realtimeAudio: false,
      toolCalling: true,
      structuredJson: true,
      longContext: true,
      fileProcessing: true,
      webSearch: true,
      coding: true,
      reasoning: false,
      openWeight: false,
    },
  },
  // OVHcloud AI Endpoints — Officially documented keyless anonymous tier (~2 RPM per IP per model)
  {
    id: 'ovh:DeepSeek-V4.1-Flash-1017',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'DeepSeek-V4.1-Flash-1017',
    displayName: 'DeepSeek V4.1 Flash (OVH Keyless)',
    freeTierEligible: true,
    priority: 10,
    qualityRank: 92,
    contextWindow: 1_048_576,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'ovh:Qwen3.5-397B-A17B',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'Qwen3.5-397B-A17B',
    displayName: 'Qwen 3.5 397B (OVH Keyless)',
    freeTierEligible: true,
    priority: 11,
    qualityRank: 91,
    contextWindow: 262_144,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'ovh:Qwen3.8-27B',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'Qwen3.8-27B',
    displayName: 'Qwen 3.8 27B (OVH Keyless)',
    freeTierEligible: true,
    priority: 12,
    qualityRank: 89,
    contextWindow: 262_144,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'ovh:Meta-Llama-3_3-70B-Instruct',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'Meta-Llama-3_3-70B-Instruct',
    displayName: 'Llama 3.3 70B Instruct (OVH Keyless)',
    freeTierEligible: true,
    priority: 13,
    qualityRank: 87,
    contextWindow: 131_072,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: false,
      openWeight: true,
    },
  },
  {
    id: 'ovh:gemma-4-26b-a4b',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'gemma-4-26b-a4b',
    displayName: 'Gemma 4 26B (OVH Keyless)',
    freeTierEligible: true,
    priority: 14,
    qualityRank: 86,
    contextWindow: 262_144,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: false,
      openWeight: true,
    },
  },
  {
    id: 'ovh:Mistral-Small-3.2-24B-Instruct-2506',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'Mistral-Small-3.2-24B-Instruct-2506',
    displayName: 'Mistral Small 3.2 24B (OVH Keyless)',
    freeTierEligible: true,
    priority: 15,
    qualityRank: 85,
    contextWindow: 131_072,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: false,
      openWeight: true,
    },
  },
  {
    id: 'ovh:Qwen2.5-VL-72B-Instruct',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'Qwen2.5-VL-72B-Instruct',
    displayName: 'Qwen 2.5 VL 72B (OVH Vision Keyless)',
    freeTierEligible: true,
    priority: 16,
    qualityRank: 90,
    contextWindow: 32_768,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free vision tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: true,
      imageUnderstanding: true,
      video: false,
      audio: false,
      audioInput: false,
      longContext: false,
      coding: true,
      reasoning: false,
      openWeight: true,
    },
  },
  {
    id: 'ovh:qwen3-vl-30b-a3b',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'qwen3-vl-30b-a3b',
    displayName: 'Qwen 3 VL 30B (OVH Vision Keyless)',
    freeTierEligible: true,
    priority: 17,
    qualityRank: 88,
    contextWindow: 32_768,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free vision tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: true,
      imageUnderstanding: true,
      video: false,
      audio: false,
      audioInput: false,
      longContext: false,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'ovh:gpt-oss-120b',
    provider: 'ovh',
    accessTier: 'keyless',
    modelId: 'gpt-oss-120b',
    displayName: 'GPT-OSS 120B (OVH Keyless)',
    freeTierEligible: true,
    priority: 18,
    qualityRank: 88,
    contextWindow: 131_072,
    rateLimitInfo: 'OVHcloud AI Endpoints anonymous free tier (~2 RPM/IP/model)',
    endpointUrl: OVH_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  // Kilo AI Gateway — Officially documented anonymous free pool (200 req/hr/IP, OpenRouter explicitly excluded)
  {
    id: 'kilo:nvidia/nemotron-3.5-super-vl:free',
    provider: 'kilo',
    accessTier: 'keyless',
    modelId: 'nvidia/nemotron-3.5-super-vl:free',
    displayName: 'Nemotron 3.5 Super VL (Kilo Keyless)',
    freeTierEligible: true,
    priority: 20,
    qualityRank: 89,
    contextWindow: 1_000_000,
    rateLimitInfo: 'Kilo AI Gateway anonymous free pool (200 req/hr/IP)',
    endpointUrl: KILO_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: true,
      imageUnderstanding: true,
      video: true,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'kilo:nvidia/nemotron-3-ultra-550b-a55b:free',
    provider: 'kilo',
    accessTier: 'keyless',
    modelId: 'nvidia/nemotron-3-ultra-550b-a55b:free',
    displayName: 'Nemotron 3 Ultra 550B (Kilo Keyless)',
    freeTierEligible: true,
    priority: 21,
    qualityRank: 90,
    contextWindow: 1_000_000,
    rateLimitInfo: 'Kilo AI Gateway anonymous free pool (200 req/hr/IP)',
    endpointUrl: KILO_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'kilo:nvidia/nemotron-3.5-lightning:free',
    provider: 'kilo',
    accessTier: 'keyless',
    modelId: 'nvidia/nemotron-3.5-lightning:free',
    displayName: 'Nemotron 3.5 Lightning (Kilo Keyless)',
    freeTierEligible: true,
    priority: 22,
    qualityRank: 82,
    contextWindow: 1_000_000,
    rateLimitInfo: 'Kilo AI Gateway anonymous fast free pool',
    endpointUrl: KILO_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: false,
      openWeight: true,
    },
  },
  {
    id: 'kilo:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    provider: 'kilo',
    accessTier: 'keyless',
    modelId: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    displayName: 'Nemotron 3 Nano Omni (Kilo Keyless)',
    freeTierEligible: true,
    priority: 23,
    qualityRank: 84,
    contextWindow: 256_000,
    rateLimitInfo: 'Kilo AI Gateway anonymous multimodal free pool',
    endpointUrl: KILO_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: true,
      imageUnderstanding: true,
      video: true,
      audio: true,
      audioInput: true,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'kilo:kilo-auto/free',
    provider: 'kilo',
    accessTier: 'keyless',
    modelId: 'kilo-auto/free',
    displayName: 'Kilo Free Auto Pool',
    freeTierEligible: true,
    priority: 29,
    qualityRank: 80,
    contextWindow: 256_000,
    rateLimitInfo: 'Kilo AI Gateway anonymous auto-router (200 req/hr/IP)',
    endpointUrl: KILO_ENDPOINT,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  // Pollinations Text — Official anonymous text gateway (non-streaming reliable mode)
  {
    id: 'pollinations:openai-fast',
    provider: 'pollinations',
    accessTier: 'keyless',
    modelId: 'openai-fast',
    displayName: 'Pollinations Anonymous Text',
    freeTierEligible: true,
    priority: 40,
    qualityRank: 74,
    contextWindow: 128_000,
    rateLimitInfo: 'Pollinations documented anonymous text tier',
    endpointUrl: POLLINATIONS_ENDPOINT,
    useNonStreamingFallback: true,
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      streaming: false,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  // Optional Keyed Providers (strictly excluded from routing unless valid key exists in process.env)
  {
    id: 'groq:llama-3.3-70b-versatile',
    provider: 'groq',
    accessTier: 'optional_keyed',
    modelId: 'llama-3.3-70b-versatile',
    displayName: 'Llama 3.3 70B (Groq Free)',
    freeTierEligible: true,
    priority: 30,
    qualityRank: 88,
    contextWindow: 128_000,
    rateLimitInfo: 'Optional Groq free tier (requires GROQ_API_KEY)',
    endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'cerebras:llama-3.3-70b',
    provider: 'cerebras',
    accessTier: 'optional_keyed',
    modelId: 'llama-3.3-70b',
    displayName: 'Llama 3.3 70B (Cerebras Free)',
    freeTierEligible: true,
    priority: 31,
    qualityRank: 88,
    contextWindow: 128_000,
    rateLimitInfo: 'Optional Cerebras free tier (requires CEREBRAS_API_KEY)',
    endpointUrl: 'https://api.cerebras.ai/v1/chat/completions',
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'nvidia:meta/llama-3.3-70b-instruct',
    provider: 'nvidia',
    accessTier: 'optional_keyed',
    modelId: 'meta/llama-3.3-70b-instruct',
    displayName: 'Llama 3.3 70B (NVIDIA NIM Free)',
    freeTierEligible: true,
    priority: 32,
    qualityRank: 87,
    contextWindow: 128_000,
    rateLimitInfo: 'Optional NVIDIA NIM developer free tier (requires NVIDIA_API_KEY)',
    endpointUrl: 'https://integrate.api.nvidia.com/v1/chat/completions',
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    provider: 'cloudflare',
    accessTier: 'optional_keyed',
    modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    displayName: 'Llama 3.3 70B (Cloudflare Workers AI)',
    freeTierEligible: true,
    priority: 33,
    qualityRank: 85,
    contextWindow: 128_000,
    rateLimitInfo: 'Optional Cloudflare 10k Neurons/day free tier',
    endpointUrl: 'dynamic:cloudflare',
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: false,
      openWeight: true,
    },
  },
  {
    id: 'huggingface:Qwen/Qwen2.5-72B-Instruct',
    provider: 'huggingface',
    accessTier: 'optional_keyed',
    modelId: 'Qwen/Qwen2.5-72B-Instruct',
    displayName: 'Qwen 2.5 72B (HF Router)',
    freeTierEligible: true,
    priority: 34,
    qualityRank: 86,
    contextWindow: 128_000,
    rateLimitInfo: 'Optional Hugging Face Router (requires HF_TOKEN with credits)',
    endpointUrl: 'https://router.huggingface.co/v1/chat/completions',
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'together:meta-llama/Llama-3.3-70B-Instruct-Turbo',
    provider: 'together',
    accessTier: 'optional_keyed',
    modelId: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    displayName: 'Llama 3.3 70B Turbo (Together)',
    freeTierEligible: true,
    priority: 35,
    qualityRank: 86,
    contextWindow: 128_000,
    rateLimitInfo: 'Optional Together AI (requires TOGETHER_API_KEY)',
    endpointUrl: 'https://api.together.xyz/v1/chat/completions',
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: true,
      openWeight: true,
    },
  },
  {
    id: 'fireworks:accounts/fireworks/models/llama-v3p3-70b-instruct',
    provider: 'fireworks',
    accessTier: 'optional_keyed',
    modelId: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
    displayName: 'Llama 3.3 70B (Fireworks)',
    freeTierEligible: true,
    priority: 36,
    qualityRank: 85,
    contextWindow: 128_000,
    rateLimitInfo: 'Optional Fireworks AI (requires FIREWORKS_API_KEY)',
    endpointUrl: 'https://api.fireworks.ai/inference/v1/chat/completions',
    capabilities: {
      ...DEFAULT_BASE_CAPABILITIES,
      vision: false,
      imageUnderstanding: false,
      video: false,
      audio: false,
      audioInput: false,
      longContext: true,
      coding: true,
      reasoning: false,
      openWeight: true,
    },
  },
];

let discoveredProvidersCache: {
  fetchedAt: number;
  models: ProviderDefinition[];
} = {
  fetchedAt: 0,
  models: [],
};

let discoveryPromise: Promise<void> | null = null;

function readEnvKey(name: string): string | undefined {
  const val = process.env[name]?.trim();
  return val && !val.startsWith('MY_') ? val : undefined;
}

function getProviderAuthConfig(kind: ProviderKind): { configured: boolean; apiKey?: string; endpointOverride?: string } {
  switch (kind) {
    case 'gemini':
      return { configured: hasGeminiKey() };
    case 'ovh':
    case 'kilo':
    case 'pollinations':
      return { configured: true };
    case 'groq': {
      const k = readEnvKey('GROQ_API_KEY');
      return { configured: Boolean(k), apiKey: k };
    }
    case 'cerebras': {
      const k = readEnvKey('CEREBRAS_API_KEY');
      return { configured: Boolean(k), apiKey: k };
    }
    case 'nvidia': {
      const k = readEnvKey('NVIDIA_API_KEY');
      return { configured: Boolean(k), apiKey: k };
    }
    case 'cloudflare': {
      const token = readEnvKey('CLOUDFLARE_API_TOKEN');
      const accountId = readEnvKey('CLOUDFLARE_ACCOUNT_ID');
      return {
        configured: Boolean(token && accountId),
        apiKey: token,
        endpointOverride:
          token && accountId
            ? `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1/chat/completions`
            : undefined,
      };
    }
    case 'huggingface': {
      const k = readEnvKey('HF_TOKEN');
      return { configured: Boolean(k), apiKey: k };
    }
    case 'together': {
      const k = readEnvKey('TOGETHER_API_KEY');
      return { configured: Boolean(k), apiKey: k };
    }
    case 'fireworks': {
      const k = readEnvKey('FIREWORKS_API_KEY');
      return { configured: Boolean(k), apiKey: k };
    }
  }
}

export function isProviderConfigured(kind: ProviderKind): boolean {
  return getProviderAuthConfig(kind).configured;
}

const EXCLUDED_OVH_PATTERNS = [
  'embedding',
  'bge-',
  'guard',
  'tts',
  'whisper',
  'stable-diffusion',
  'solaria',
  'clef',
  'translate',
  'summarise',
];

function inferOpenWeightCapabilities(
  modelId: string,
  inputModalities: string[] = ['text'],
  contextLength = 128_000
): ProviderCapabilities {
  const lower = modelId.toLowerCase();
  const hasVision = inputModalities.includes('image') || lower.includes('-vl') || lower.includes('omni');
  const hasVideo = inputModalities.includes('video') || lower.includes('omni');
  const hasAudio = inputModalities.includes('audio') || lower.includes('omni');
  return {
    ...DEFAULT_BASE_CAPABILITIES,
    vision: hasVision,
    imageUnderstanding: hasVision,
    video: hasVideo,
    audio: hasAudio,
    audioInput: hasAudio,
    longContext: contextLength >= 100_000,
    coding:
      lower.includes('code') ||
      lower.includes('deepseek') ||
      lower.includes('qwen') ||
      lower.includes('llama') ||
      lower.includes('mistral') ||
      lower.includes('nemotron') ||
      lower.includes('gpt-oss'),
    reasoning:
      lower.includes('reason') ||
      lower.includes('deepseek') ||
      lower.includes('r1') ||
      lower.includes('oss') ||
      lower.includes('qwen3.8') ||
      lower.includes('qwen3.5') ||
      lower.includes('nemotron'),
    openWeight: true,
  };
}

async function probeOvhModels(staticIds: Set<string>): Promise<ProviderDefinition[]> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(OVH_MODELS_URL, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        id: string;
        context_length?: number;
        max_completion_tokens?: number;
      }>;
    };
    const latency = Date.now() - started;
    const discovered: ProviderDefinition[] = [];
    let pOrder = 50;
    for (const m of json.data ?? []) {
      const lower = m.id.toLowerCase();
      if (EXCLUDED_OVH_PATTERNS.some((pat) => lower.includes(pat))) continue;
      if ((m.max_completion_tokens ?? 1) === 0 && (m.context_length ?? 0) === 0) continue;

      const id = `ovh:${m.id}`;
      recordProviderProbe(id, true, latency);
      if (staticIds.has(id)) continue;

      const ctx = m.context_length || 32_768;
      discovered.push({
        id,
        provider: 'ovh',
        accessTier: 'keyless',
        modelId: m.id,
        displayName: `${m.id} (OVH Keyless)`,
        freeTierEligible: true,
        priority: pOrder++,
        qualityRank: ctx >= 131_072 ? 84 : 78,
        contextWindow: ctx,
        rateLimitInfo: 'OVHcloud AI Endpoints anonymous free tier (~2 RPM/IP/model)',
        endpointUrl: OVH_ENDPOINT,
        capabilities: inferOpenWeightCapabilities(m.id, ['text'], ctx),
      });
    }
    return discovered;
  } catch (err) {
    clearTimeout(timer);
    for (const p of STATIC_PROVIDERS.filter((s) => s.provider === 'ovh')) {
      recordProviderProbe(p.id, false, undefined, err instanceof Error ? err.message : String(err));
    }
    return [];
  }
}

async function probeKiloModels(staticIds: Set<string>): Promise<ProviderDefinition[]> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(KILO_MODELS_URL, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        id: string;
        name?: string;
        isFree?: boolean;
        context_length?: number;
        architecture?: { input_modalities?: string[]; output_modalities?: string[] };
      }>;
    };
    const latency = Date.now() - started;
    const discovered: ProviderDefinition[] = [];
    let pOrder = 80;
    for (const m of json.data ?? []) {
      const lower = m.id.toLowerCase();
      // Strictly exclude OpenRouter routes
      if (lower.includes('openrouter')) continue;
      const isFree = m.isFree === true || m.id.endsWith(':free') || m.id === 'kilo-auto/free';
      if (!isFree) continue;
      const outputs = m.architecture?.output_modalities ?? ['text'];
      if (!outputs.includes('text')) continue;

      const id = `kilo:${m.id}`;
      recordProviderProbe(id, true, latency);
      if (staticIds.has(id)) continue;

      const ctx = m.context_length || 128_000;
      const inputs = m.architecture?.input_modalities ?? ['text'];
      discovered.push({
        id,
        provider: 'kilo',
        accessTier: 'keyless',
        modelId: m.id,
        displayName: `${m.name || m.id} (Kilo Keyless)`,
        freeTierEligible: true,
        priority: pOrder++,
        qualityRank: 81,
        contextWindow: ctx,
        rateLimitInfo: 'Kilo AI Gateway anonymous free pool (200 req/hr/IP)',
        endpointUrl: KILO_ENDPOINT,
        capabilities: inferOpenWeightCapabilities(m.id, inputs, ctx),
      });
    }
    return discovered;
  } catch (err) {
    clearTimeout(timer);
    for (const p of STATIC_PROVIDERS.filter((s) => s.provider === 'kilo')) {
      recordProviderProbe(p.id, false, undefined, err instanceof Error ? err.message : String(err));
    }
    return [];
  }
}

async function probePollinationsModels(): Promise<void> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(POLLINATIONS_MODELS_URL, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return;
    const list = (await res.json()) as Array<{ name?: string; tier?: string }>;
    const hasAnon = Array.isArray(list) && list.some((m) => m.tier === 'anonymous');
    recordProviderProbe('pollinations:openai-fast', hasAnon, Date.now() - started);
  } catch (err) {
    clearTimeout(timer);
    recordProviderProbe(
      'pollinations:openai-fast',
      false,
      undefined,
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function discoverAndProbeProviders(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - discoveredProvidersCache.fetchedAt < 15 * 60 * 1000) return;
  if (discoveryPromise) return discoveryPromise;

  discoveryPromise = (async () => {
    const staticIds = new Set(STATIC_PROVIDERS.map((p) => p.id));
    const [ovhRes, kiloRes] = await Promise.allSettled([
      probeOvhModels(staticIds),
      probeKiloModels(staticIds),
      probePollinationsModels(),
    ]);
    const combined: ProviderDefinition[] = [];
    if (ovhRes.status === 'fulfilled') combined.push(...ovhRes.value);
    if (kiloRes.status === 'fulfilled') combined.push(...kiloRes.value);
    discoveredProvidersCache = {
      fetchedAt: Date.now(),
      models: combined,
    };
  })().finally(() => {
    discoveryPromise = null;
  });

  return discoveryPromise;
}

export function getRegisteredProviders(): ProviderStatusView[] {
  const now = Date.now();
  const all = [...STATIC_PROVIDERS, ...discoveredProvidersCache.models];
  return all
    .map((p) => {
      const configured = isProviderConfigured(p.provider);
      const health = getProviderHealth(p.id);
      const inCooldown = health.cooldownUntil > now;
      return {
        ...p,
        configured,
        status: !configured
          ? ('unconfigured' as const)
          : inCooldown
            ? ('cooldown' as const)
            : ('healthy' as const),
        lastSuccessAt: health.lastSuccessAt,
        lastCheckedAt: health.lastCheckedAt ?? null,
        lastError: health.lastError,
        cooldownUntil: health.cooldownUntil,
        failureCount: health.failureCount,
        successCount: health.successCount ?? 0,
        totalRequests: health.totalRequests ?? 0,
        avgLatencyMs: health.avgLatencyMs ?? null,
      };
    })
    .sort((a, b) => a.priority - b.priority);
}

export interface ChatTurnInput {
  role: 'user' | 'assistant' | 'system';
  text: string;
  inlineParts?: Array<{
    mimeType: string;
    base64Data: string;
    filename?: string;
  }>;
}

export interface OrchestrationRequest {
  systemInstruction: string;
  turns: ChatTurnInput[];
  preferredProviderId?: string;
  autoFallback: boolean;
  needsVision?: boolean;
  needsVideo?: boolean;
  needsAudio?: boolean;
  hasExtractedFallbackText?: boolean;
  enableWebSearch?: boolean;
  signal?: AbortSignal;
  onRetryReset?: () => void;
  onMeta?: (meta: {
    providerId: string;
    modelId: string;
    displayName: string;
    switchedFrom?: string;
  }) => void;
  onDelta: (chunkText: string) => void;
  onGrounding?: (sources: GroundingSource[]) => void;
}

export interface OrchestrationResult {
  fullText: string;
  providerId: string;
  modelId: string;
  displayName: string;
  grounding: GroundingSource[];
  switchedFrom?: string;
}

function classifyProviderError(err: unknown): {
  message: string;
  isQuotaOrRateLimit: boolean;
  isAuthOrBilling: boolean;
  isTimeoutOrNetwork: boolean;
} {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const isQuotaOrRateLimit =
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('quota') ||
    lower.includes('too many requests');
  const isAuthOrBilling =
    lower.includes('401') ||
    lower.includes('402') ||
    lower.includes('403') ||
    lower.includes('api_key_invalid') ||
    lower.includes('payment required') ||
    lower.includes('unauthorized');
  const isTimeoutOrNetwork =
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('fetch failed') ||
    lower.includes('network');
  return { message: msg, isQuotaOrRateLimit, isAuthOrBilling, isTimeoutOrNetwork };
}

function inferTaskType(req: OrchestrationRequest): TaskType {
  if (req.needsVision) return 'vision';
  const totalChars =
    req.systemInstruction.length + req.turns.reduce((acc, t) => acc + t.text.length, 0);
  if (totalChars > 90_000) return 'long_context';

  const latestUserText =
    [...req.turns].reverse().find((t) => t.role === 'user')?.text.toLowerCase() ?? '';

  if (
    /```|function\s+|const\s+|import\s+|class\s+|select\s+.*from|typescript|python|react|sql|bug|stack trace|debug|refactor|compile/.test(
      latestUserText
    )
  ) {
    return 'coding';
  }
  if (
    /prove|proof|theorem|architecture|trade-?off|step by step|analyze deeply|mathematical|root cause|compare.*algorithm/.test(
      latestUserText
    )
  ) {
    return 'reasoning';
  }
  if (latestUserText.length > 0 && latestUserText.length < 90 && req.turns.length <= 4) {
    return 'lightweight';
  }
  return 'general';
}

function scoreProvider(
  p: ProviderStatusView,
  taskType: TaskType,
  estimatedChars: number,
  needsAudioRaw: boolean
): number {
  let score = p.qualityRank;

  // Primary engine preference when configured & healthy
  if (p.provider === 'gemini') {
    score += p.modelId === 'gemini-4-hydrogen' ? 80 : 50;
  } else if (p.accessTier === 'keyless') {
    score += 20;
  }

  // Task-specific capability intelligence
  if (taskType === 'vision' && p.capabilities.vision) score += 25;
  if (taskType === 'coding' && p.capabilities.coding) score += 18;
  if (taskType === 'reasoning' && p.capabilities.reasoning) score += 18;
  if (taskType === 'lightweight') {
    if (p.modelId.includes('lite') || p.modelId.includes('Flash') || p.modelId.includes('lightning')) {
      score += 16;
    }
  }
  if (taskType === 'long_context') {
    if (p.contextWindow >= 500_000) score += 25;
    else if (p.contextWindow < 64_000) score -= 25;
  }

  // Context window safety fit (approx 3.2 chars per token)
  const approxTokens = Math.ceil(estimatedChars / 3.2);
  if (approxTokens > p.contextWindow * 0.85) {
    score -= 30;
  }

  if (needsAudioRaw && p.capabilities.audioInput) {
    score += 30;
  }

  // Prefer open-weight fallback models cleanly
  if (p.capabilities.openWeight) {
    score += 6;
  }

  // Streaming capability preference
  if (!p.capabilities.streaming) {
    score -= 18;
  }

  // Latency & reliability telemetry adjustment
  if (p.avgLatencyMs && p.avgLatencyMs > 0) {
    if (p.avgLatencyMs < 1200) score += 8;
    else if (p.avgLatencyMs > 5000) score -= 8;
  }
  if (p.totalRequests >= 3) {
    const successRate = p.successCount / p.totalRequests;
    score += Math.round((successRate - 0.5) * 18);
  }

  return score;
}

export function selectCandidateProviders(req: OrchestrationRequest): {
  candidates: ProviderStatusView[];
  incompatibleModality?: 'vision' | 'audio';
} {
  const configured = getRegisteredProviders().filter((p) => p.configured);
  if (configured.length === 0) return { candidates: [] };

  let compatible = configured.filter((p) => {
    if (req.needsVision && !p.capabilities.vision) return false;
    if (req.needsAudio && !p.capabilities.audioInput && !req.hasExtractedFallbackText) return false;
    return true;
  });

  if (compatible.length === 0 && req.needsVision) {
    return { candidates: [], incompatibleModality: 'vision' };
  }
  if (compatible.length === 0 && req.needsAudio && !req.hasExtractedFallbackText) {
    return { candidates: [], incompatibleModality: 'audio' };
  }
  if (compatible.length === 0) {
    compatible = configured;
  }

  const taskType = inferTaskType(req);
  const estimatedChars =
    req.systemInstruction.length + req.turns.reduce((acc, t) => acc + t.text.length, 0);

  const rankSort = (list: ProviderStatusView[]) =>
    [...list].sort(
      (a, b) =>
        scoreProvider(b, taskType, estimatedChars, Boolean(req.needsAudio)) -
        scoreProvider(a, taskType, estimatedChars, Boolean(req.needsAudio))
    );

  const healthy = rankSort(compatible.filter((p) => p.status === 'healthy'));
  const cooling = rankSort(compatible.filter((p) => p.status === 'cooldown')).sort(
    (a, b) => a.cooldownUntil - b.cooldownUntil
  );

  // Exclude optional_keyed providers that recently failed with 401/402/403 from fallback loops
  const filteredCooling = cooling.filter(
    (p) => !(p.accessTier === 'optional_keyed' && p.failureCount >= 2 && (p.lastError || '').includes('40'))
  );

  const ordered = req.autoFallback
    ? [...healthy, ...filteredCooling]
    : healthy.length > 0
      ? [healthy[0]]
      : filteredCooling.slice(0, 1);

  return { candidates: ordered };
}

function fitTurnsToContextWindow(
  turns: ChatTurnInput[],
  systemInstruction: string,
  contextWindowTokens: number,
  allowMedia: boolean
): ChatTurnInput[] {
  // Keep comfortable margin for response tokens (~25% of context window, max 120k chars budget)
  const maxChars = Math.max(12_000, Math.floor(contextWindowTokens * 2.5) - systemInstruction.length);
  const sanitized = turns.map((t) => ({
    ...t,
    inlineParts: allowMedia ? t.inlineParts : undefined,
  }));

  const totalChars = sanitized.reduce((acc, t) => acc + t.text.length, 0);
  if (totalChars <= maxChars) return sanitized;

  // Always preserve at least the latest 2 turns; compact older turns into a dense digest turn
  const keepRecentCount = Math.min(sanitized.length, 4);
  const recent = sanitized.slice(-keepRecentCount);
  const older = sanitized.slice(0, sanitized.length - keepRecentCount);
  const recentChars = recent.reduce((acc, t) => acc + t.text.length, 0);
  const olderBudget = Math.max(2000, maxChars - recentChars);

  const digestLines: string[] = [];
  let used = 0;
  for (const t of older) {
    const snippet = `${t.role === 'assistant' ? 'Assistant' : 'User'}: ${t.text.replace(/\s+/g, ' ').slice(0, 320)}`;
    if (used + snippet.length > olderBudget) break;
    digestLines.push(snippet);
    used += snippet.length + 1;
  }

  if (digestLines.length === 0) return recent;
  return [
    {
      role: 'user',
      text: `[Earlier conversation summary preserved for continuity]\n${digestLines.join('\n')}`,
    },
    ...recent,
  ];
}

function linkTimeoutSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timeout after ${timeoutMs}ms`));
  }, timeoutMs);

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

async function runGeminiStream(
  provider: ProviderStatusView,
  req: OrchestrationRequest,
  fittedTurns: ChatTurnInput[]
): Promise<{ fullText: string; grounding: GroundingSource[] }> {
  const ai = getGeminiClient();
  if (!ai) throw new Error('Primary credentials unconfigured.');

  const contents = fittedTurns
    .filter((t) => t.role !== 'system')
    .map((t) => {
      const parts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [];
      for (const inline of t.inlineParts ?? []) {
        parts.push({
          inlineData: {
            mimeType: inline.mimeType,
            data: inline.base64Data,
          },
        });
      }
      if (t.text) {
        parts.push({ text: t.text });
      }
      return {
        role: t.role === 'assistant' ? 'model' : 'user',
        parts: parts.length > 0 ? parts : [{ text: '' }],
      };
    });

  const config: Record<string, unknown> = {
    systemInstruction: req.systemInstruction,
  };

  if (req.enableWebSearch && provider.capabilities.webSearch) {
    config.tools = [{ googleSearch: {} }];
  }

  // First-response timeout guard (16s) so hung requests fail over rapidly
  const timeoutGuard = linkTimeoutSignal(req.signal, 16_000);
  let stream: AsyncIterable<{
    text?: string;
    candidates?: Array<{
      groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> };
    }>;
  }>;

  try {
    stream = (await Promise.race([
      ai.models.generateContentStream({
        model: provider.modelId,
        contents,
        config,
      }),
      new Promise<never>((_, reject) => {
        timeoutGuard.signal.addEventListener(
          'abort',
          () =>
            reject(
              req.signal?.aborted
                ? new DOMException('Aborted', 'AbortError')
                : new Error('Request timeout connecting to engine')
            ),
          { once: true }
        );
      }),
    ])) as typeof stream;
  } finally {
    timeoutGuard.cleanup();
  }

  let fullText = '';
  const groundingMap = new Map<string, GroundingSource>();

  for await (const chunk of stream) {
    if (req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const textPart = chunk.text;
    if (textPart) {
      fullText += textPart;
      req.onDelta(textPart);
    }

    const chunks = chunk.candidates?.[0]?.groundingMetadata?.groundingChunks;
    if (Array.isArray(chunks)) {
      for (const c of chunks) {
        const uri = c.web?.uri;
        const title = c.web?.title;
        if (uri && !groundingMap.has(uri)) {
          groundingMap.set(uri, { uri, title: title || uri });
        }
      }
    }
  }

  const grounding = Array.from(groundingMap.values());
  if (grounding.length > 0 && req.onGrounding) {
    req.onGrounding(grounding);
  }
  return { fullText, grounding };
}

async function runOpenAICompatibleStream(
  provider: ProviderStatusView,
  req: OrchestrationRequest,
  fittedTurns: ChatTurnInput[]
): Promise<{ fullText: string; grounding: GroundingSource[] }> {
  const authCfg = getProviderAuthConfig(provider.provider);
  if (!authCfg.configured) {
    throw new Error('Optional provider is unconfigured.');
  }

  const endpoint = authCfg.endpointOverride || provider.endpointUrl;
  const messages: Array<{
    role: 'system' | 'user' | 'assistant';
    content:
      | string
      | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
  }> = [{ role: 'system', content: req.systemInstruction }];

  for (const t of fittedTurns) {
    if (t.role === 'system') continue;
    const imageParts = (t.inlineParts ?? []).filter((p) => p.mimeType.startsWith('image/'));
    if (imageParts.length > 0 && provider.capabilities.vision && t.role === 'user') {
      const contentArr: Array<
        { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
      > = [];
      for (const img of imageParts) {
        contentArr.push({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.base64Data}` },
        });
      }
      contentArr.push({ type: 'text', text: t.text || 'Analyze the attached image(s).' });
      messages.push({ role: 'user', content: contentArr });
    } else {
      messages.push({ role: t.role === 'assistant' ? 'assistant' : 'user', content: t.text });
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (authCfg.apiKey) {
    headers.Authorization = `Bearer ${authCfg.apiKey}`;
  }

  const useStream = !provider.useNonStreamingFallback;
  const connectTimeoutMs = useStream ? 12_000 : 18_000;
  const timeoutGuard = linkTimeoutSignal(req.signal, connectTimeoutMs);

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: timeoutGuard.signal,
      body: JSON.stringify({
        model: provider.modelId,
        messages,
        stream: useStream,
      }),
    });
  } catch (err) {
    timeoutGuard.cleanup();
    if (req.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    throw err;
  }

  if (!res.ok) {
    timeoutGuard.cleanup();
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 240)}`);
  }

  if (!useStream) {
    try {
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };
      timeoutGuard.cleanup();
      if (json.error?.message) {
        throw new Error(json.error.message);
      }
      const fullText = (json.choices?.[0]?.message?.content ?? '').trim();
      if (fullText) {
        req.onDelta(fullText);
      }
      return { fullText, grounding: [] };
    } catch (err) {
      timeoutGuard.cleanup();
      throw err;
    }
  }

  timeoutGuard.cleanup();
  if (!res.body) {
    throw new Error('Empty stream response body');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';

  // First-token guard: if stream hangs without emitting any content within 18s, fail over cleanly
  let receivedAnyDelta = false;
  let firstChunkTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    if (!receivedAnyDelta) {
      reader.cancel().catch(() => undefined);
    }
  }, 18_000);

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (req.signal?.aborted) {
        reader.cancel().catch(() => undefined);
        throw new DOMException('Aborted', 'AbortError');
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') continue;
        try {
          const parsed = JSON.parse(dataStr) as {
            choices?: Array<{ delta?: { content?: string } }>;
            error?: { message?: string };
          };
          if (parsed.error?.message) {
            throw new Error(parsed.error.message);
          }
          const delta = parsed.choices?.[0]?.delta?.content;
          if (delta) {
            if (!receivedAnyDelta) {
              receivedAnyDelta = true;
              if (firstChunkTimer) {
                clearTimeout(firstChunkTimer);
                firstChunkTimer = null;
              }
            }
            fullText += delta;
            req.onDelta(delta);
          }
        } catch (e) {
          if (e instanceof Error && e.message !== 'Unexpected end of JSON input') {
            if (!dataStr.startsWith('{')) continue;
            throw e;
          }
        }
      }
    }
  } finally {
    if (firstChunkTimer) clearTimeout(firstChunkTimer);
  }

  return { fullText, grounding: [] };
}

export async function streamChatWithOrchestration(
  req: OrchestrationRequest
): Promise<OrchestrationResult> {
  await discoverAndProbeProviders(false);
  const selection = selectCandidateProviders(req);

  if (selection.incompatibleModality === 'vision') {
    throw new Error(
      'Image understanding is temporarily unavailable right now. Please try again shortly or describe the image in text.'
    );
  }
  if (selection.incompatibleModality === 'audio') {
    throw new Error(
      'Audio analysis is temporarily unavailable right now. Please try again shortly.'
    );
  }

  const candidates = selection.candidates;
  if (candidates.length === 0) {
    throw new Error('I’m temporarily unable to process this request. Please try again shortly.');
  }

  let firstFailedDisplay: string | undefined;

  for (const candidate of candidates) {
    let emittedChars = 0;
    const startedAt = Date.now();
    try {
      req.onMeta?.({
        providerId: candidate.id,
        modelId: candidate.modelId,
        displayName: candidate.displayName,
        switchedFrom: firstFailedDisplay,
      });

      const fittedTurns = fitTurnsToContextWindow(
        req.turns,
        req.systemInstruction,
        candidate.contextWindow,
        candidate.capabilities.vision || candidate.capabilities.audioInput
      );

      const wrappedReq: OrchestrationRequest = {
        ...req,
        onDelta: (chunkText) => {
          emittedChars += chunkText.length;
          req.onDelta(chunkText);
        },
      };

      const result =
        candidate.provider === 'gemini'
          ? await runGeminiStream(candidate, wrappedReq, fittedTurns)
          : await runOpenAICompatibleStream(candidate, wrappedReq, fittedTurns);

      if (!result.fullText.trim()) {
        throw new Error('Empty response received.');
      }

      recordProviderSuccess(candidate.id, Date.now() - startedAt);
      return {
        fullText: result.fullText,
        providerId: candidate.id,
        modelId: candidate.modelId,
        displayName: candidate.displayName,
        grounding: result.grounding,
        switchedFrom: firstFailedDisplay,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      if (req.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const { message, isQuotaOrRateLimit, isAuthOrBilling } = classifyProviderError(err);
      const cooldownOverride = isAuthOrBilling ? 3600 : undefined;
      recordProviderFailure(candidate.id, message, isQuotaOrRateLimit, cooldownOverride);
      if (!firstFailedDisplay) {
        firstFailedDisplay = candidate.displayName;
      }

      // Careful partial-output handling: never silently append a second complete answer onto a substantial first one.
      // If fewer than 180 characters were streamed before failing early, reset the partial stream cleanly and retry on next provider.
      if (emittedChars > 0 && emittedChars < 180 && req.autoFallback) {
        req.onRetryReset?.();
        continue;
      }

      if (emittedChars >= 180) {
        throw new Error('I’m temporarily unable to finish this response. Please try again shortly.');
      }

      if (!req.autoFallback) {
        throw new Error('I’m temporarily unable to process this request. Please try again shortly.');
      }
    }
  }

  throw new Error('I’m temporarily unable to process this request. Please try again shortly.');
}

export async function generateQuickText(systemInstruction: string, prompt: string): Promise<string | null> {
  // 1. Primary: Gemini 3.1 Flash Lite
  const ai = getGeminiClient();
  if (ai && getProviderHealth('gemini:gemini-3.1-flash-lite').cooldownUntil <= Date.now()) {
    const started = Date.now();
    try {
      const res = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: prompt,
        config: { systemInstruction },
      });
      if (res.text) {
        recordProviderSuccess('gemini:gemini-3.1-flash-lite', Date.now() - started);
        return res.text;
      }
    } catch (err) {
      const { message, isQuotaOrRateLimit } = classifyProviderError(err);
      recordProviderFailure('gemini:gemini-3.1-flash-lite', message, isQuotaOrRateLimit);
    }
  }

  // 2. Keyless Open-Weight Fallbacks (OVHcloud -> Kilo Free -> Pollinations Anonymous)
  const quickFallbacks: Array<{
    id: string;
    endpoint: string;
    model: string;
  }> = [
    { id: 'ovh:Qwen3.8-27B', endpoint: OVH_ENDPOINT, model: 'Qwen3.8-27B' },
    { id: 'ovh:gemma-4-26b-a4b', endpoint: OVH_ENDPOINT, model: 'gemma-4-26b-a4b' },
    { id: 'kilo:nvidia/nemotron-3.5-lightning:free', endpoint: KILO_ENDPOINT, model: 'nvidia/nemotron-3.5-lightning:free' },
    { id: 'pollinations:openai-fast', endpoint: POLLINATIONS_ENDPOINT, model: 'openai-fast' },
  ];

  for (const fb of quickFallbacks) {
    if (getProviderHealth(fb.id).cooldownUntil > Date.now()) continue;
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(fb.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: fb.model,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: prompt },
          ],
          stream: false,
        }),
      });
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const out = json.choices?.[0]?.message?.content?.trim();
        if (out) {
          recordProviderSuccess(fb.id, Date.now() - started);
          return out;
        }
      }
      recordProviderFailure(fb.id, `HTTP ${res.status}`, res.status === 429);
    } catch (err) {
      clearTimeout(timer);
      const { message, isQuotaOrRateLimit } = classifyProviderError(err);
      recordProviderFailure(fb.id, message, isQuotaOrRateLimit);
    }
  }

  return null;
}
