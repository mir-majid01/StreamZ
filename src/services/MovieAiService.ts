import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuth } from '@react-native-firebase/auth';
import { NOTIFICATIONS_CONFIG } from '@/src/config/env';
import { TMDBService } from '@/src/services/TMDBService';
import type { MediaItem } from '@/src/types';

const NVIDIA_KEY_STORAGE = 'streamz.nvidiaApiKey.v1';
const NVIDIA_MODEL_STORAGE = 'streamz.nvidiaModel.v1';
const NVIDIA_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';
const NVIDIA_MODELS_ENDPOINT = 'https://integrate.api.nvidia.com/v1/models';

export const DEFAULT_NVIDIA_MODEL = 'mistralai/mistral-large-4-1t-a52b';

export interface NvidiaModelOption {
  id: string;
  label: string;
  subtitle: string;
}

export const NVIDIA_MODELS: NvidiaModelOption[] = [
  {
    id: 'mistralai/mistral-large-4-1t-a52b',
    label: 'Mistral Large 4 (1T)',
    subtitle: 'Flagship · Smart & detailed cinema expert',
  },
  {
    id: 'moonshotai/kimi-k3.1-pro',
    label: 'Kimi K3.1 Pro (1M ctx)',
    subtitle: '1,048K token context · Deep cast & lore',
  },
  {
    id: 'nvidia/nemotron-3-ultra-550b-a55b',
    label: 'Nemotron 3 Ultra (550B)',
    subtitle: 'High reasoning & filmography analysis',
  },
  {
    id: 'z-ai/glm-5.3-flash',
    label: 'GLM 5.3 Flash',
    subtitle: 'Fast & sharp recommendations',
  },
  {
    id: 'minimaxai/minimax-m3.1-flash',
    label: 'MiniMax M3.1 Flash',
    subtitle: 'Ultra-fast chat replies',
  },
  {
    id: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    label: 'Nemotron 3.5 Lightning',
    subtitle: 'Lightweight & instant',
  },
  {
    id: 'google/gemma-3-12b-it',
    label: 'Gemma 3 12B',
    subtitle: 'Compact & reliable',
  },
];

const FALLBACK_MODEL_IDS = NVIDIA_MODELS.map((m) => m.id);

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
  matches?: MediaItem[];
}

export interface SharedAiStatus {
  configured: boolean;
  source: 'kv' | 'env' | 'none';
  defaultModel: string;
}

export async function getSavedNvidiaApiKey(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(NVIDIA_KEY_STORAGE))?.trim() ?? '';
  } catch {
    return '';
  }
}

export async function saveNvidiaApiKey(key: string): Promise<void> {
  const clean = key.trim();
  if (!clean) {
    await AsyncStorage.removeItem(NVIDIA_KEY_STORAGE).catch(() => undefined);
    return;
  }
  await AsyncStorage.setItem(NVIDIA_KEY_STORAGE, clean).catch(() => undefined);
}

export async function getSavedNvidiaModel(): Promise<string> {
  try {
    const saved = (await AsyncStorage.getItem(NVIDIA_MODEL_STORAGE))?.trim();
    return saved || DEFAULT_NVIDIA_MODEL;
  } catch {
    return DEFAULT_NVIDIA_MODEL;
  }
}

export async function saveNvidiaModel(modelId: string): Promise<void> {
  const clean = modelId.trim();
  if (!clean) {
    await AsyncStorage.removeItem(NVIDIA_MODEL_STORAGE).catch(() => undefined);
    return;
  }
  await AsyncStorage.setItem(NVIDIA_MODEL_STORAGE, clean).catch(() => undefined);
}

export async function getSharedAiStatus(): Promise<SharedAiStatus> {
  try {
    const baseUrl = NOTIFICATIONS_CONFIG.workerUrl.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/ai/config`);
    if (!res.ok) {
      return { configured: false, source: 'none', defaultModel: DEFAULT_NVIDIA_MODEL };
    }
    const json = (await res.json()) as Partial<SharedAiStatus>;
    return {
      configured: Boolean(json.configured),
      source: json.source ?? 'none',
      defaultModel: json.defaultModel?.trim() || DEFAULT_NVIDIA_MODEL,
    };
  } catch {
    return { configured: false, source: 'none', defaultModel: DEFAULT_NVIDIA_MODEL };
  }
}

const EXCLUDED_MODEL_PATTERNS = /embed|guard|safety|pii|clip|detector|translate|cosmos|ising|starcoder|rerank/i;

export async function fetchLiveNvidiaModels(): Promise<NvidiaModelOption[]> {
  try {
    const res = await fetch(NVIDIA_MODELS_ENDPOINT);
    if (!res.ok) return NVIDIA_MODELS;
    const json = (await res.json()) as {
      data?: Array<{ id?: string; context_window?: number }>;
    };
    const byId = new Map(NVIDIA_MODELS.map((m) => [m.id, m]));
    for (const item of json.data ?? []) {
      const id = item.id?.trim();
      if (!id || EXCLUDED_MODEL_PATTERNS.test(id) || byId.has(id)) continue;
      const ctx = item.context_window
        ? `${Math.round(item.context_window / 1024)}K ctx · `
        : '';
      const shortName = id.split('/').pop() ?? id;
      byId.set(id, {
        id,
        label: shortName,
        subtitle: `${ctx}NVIDIA NIM`,
      });
    }
    return Array.from(byId.values());
  } catch {
    return NVIDIA_MODELS;
  }
}

const SYSTEM_PROMPT = [
  'You are StreamZ AI — a friendly, knowledgeable cinema & TV series expert ("the movie guy").',
  'Help users discover movies, web series, Indian OTT/TV shows, actors, characters, directors, watch order, and plot trivia.',
  'Whenever you mention or recommend a specific movie or series that the user can watch on StreamZ, append a tag on its own or inline in the exact format [[Title|movie]] or [[Title|tv]] (for example: [[Reacher|tv]], [[Bigg Boss|tv]], [[Inception|movie]]).',
  'Keep answers concise, engaging, and accurate. Include at most 5 [[Title|type]] tags per reply.',
].join(' ');

export function extractRecommendedTitles(text: string): Array<{ title: string; type: 'movie' | 'tv' }> {
  const found: Array<{ title: string; type: 'movie' | 'tv' }> = [];
  const seen = new Set<string>();
  const rx = /\[\[([^|\]]+)\|(movie|tv)\]\]/gi;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(text)) !== null) {
    const title = match[1].trim();
    const type = match[2].toLowerCase() === 'tv' ? 'tv' : 'movie';
    const key = `${type}:${title.toLowerCase()}`;
    if (title && !seen.has(key)) {
      seen.add(key);
      found.push({ title, type });
    }
    if (found.length >= 5) break;
  }
  return found;
}

export function stripAiTags(text: string): string {
  return text.replace(/\[\[([^|\]]+)\|(?:movie|tv)\]\]/gi, '$1').trim();
}

async function resolveRecommendedMedia(
  items: Array<{ title: string; type: 'movie' | 'tv' }>,
): Promise<MediaItem[]> {
  if (items.length === 0) return [];
  const settled = await Promise.allSettled(
    items.map(async ({ title, type }) => {
      const res = await TMDBService.searchMulti(title, 1);
      const exactType = res.results.find((r) => r.media_type === type);
      return exactType ?? res.results[0] ?? null;
    }),
  );
  const resolved: MediaItem[] = [];
  const seen = new Set<string>();
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value) {
      const k = `${r.value.media_type ?? 'movie'}-${r.value.id}`;
      if (!seen.has(k)) {
        seen.add(k);
        resolved.push(r.value);
      }
    }
  }
  return resolved;
}

async function postDirectNvidia(
  apiKey: string,
  model: string,
  messages: Array<{ role: string; content: string }>,
): Promise<Response> {
  return fetch(NVIDIA_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.6,
      max_tokens: 2048,
    }),
  });
}

export async function askMovieAi(
  history: AiChatMessage[],
  modelOverride?: string,
): Promise<{
  reply: string;
  matches: MediaItem[];
  usedModel: string;
}> {
  const [localKey, savedModel] = await Promise.all([
    getSavedNvidiaApiKey(),
    getSavedNvidiaModel(),
  ]);
  const chosenModel = modelOverride?.trim() || savedModel || DEFAULT_NVIDIA_MODEL;
  const payloadMessages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history.slice(-10).map((m) => ({ role: m.role, content: m.content })),
  ];

  let rawReply = '';
  let usedModel = chosenModel;

  if (localKey) {
    const candidates = [chosenModel, ...FALLBACK_MODEL_IDS.filter((m) => m !== chosenModel)];
    let res = await postDirectNvidia(localKey, candidates[0], payloadMessages);
    if (res.status === 410 || res.status === 404) {
      for (const fallback of candidates.slice(1)) {
        res = await postDirectNvidia(localKey, fallback, payloadMessages);
        if (res.status !== 410 && res.status !== 404) {
          usedModel = fallback;
          break;
        }
      }
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        res.status === 401
          ? 'Invalid NVIDIA API key. Tap the key icon to update it.'
          : `NVIDIA AI responded HTTP ${res.status}${errText ? `: ${errText.slice(0, 80)}` : ''}`,
      );
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    rawReply = json.choices?.[0]?.message?.content?.trim() ?? '';
  } else {
    const idToken = await getAuth().currentUser?.getIdToken().catch(() => null);
    if (!idToken) {
      throw new Error('Sign in or tap the key icon above to paste your NVIDIA API key.');
    }
    const baseUrl = NOTIFICATIONS_CONFIG.workerUrl.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/ai-chat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ messages: payloadMessages, model: chosenModel }),
    });
    if (res.status === 503) {
      throw new Error(
        'Shared AI key is not set yet. Ask the admin to add it, or tap Key above to paste your own NVIDIA API key (nvapi-...).',
      );
    }
    if (!res.ok) {
      throw new Error(`AI service responded HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    rawReply = json.choices?.[0]?.message?.content?.trim() ?? '';
  }

  if (!rawReply) {
    throw new Error('Empty response from AI.');
  }

  const tags = extractRecommendedTitles(rawReply);
  const matches = await resolveRecommendedMedia(tags);
  return {
    reply: stripAiTags(rawReply),
    matches,
    usedModel,
  };
}
