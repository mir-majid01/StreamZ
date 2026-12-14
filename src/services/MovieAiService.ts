import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuth } from '@react-native-firebase/auth';
import { NOTIFICATIONS_CONFIG } from '@/src/config/env';
import { TMDBService } from '@/src/services/TMDBService';
import type { MediaItem } from '@/src/types';

const NVIDIA_KEY_STORAGE = 'streamz.nvidiaApiKey.v1';
const NVIDIA_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_MODEL = 'meta/llama-3.3-70b-instruct';

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
  matches?: MediaItem[];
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

export async function askMovieAi(history: AiChatMessage[]): Promise<{
  reply: string;
  matches: MediaItem[];
}> {
  const localKey = await getSavedNvidiaApiKey();
  const payloadMessages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...history.slice(-10).map((m) => ({ role: m.role, content: m.content })),
  ];

  let rawReply = '';
  if (localKey) {
    const res = await fetch(NVIDIA_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${localKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: DEFAULT_MODEL,
        messages: payloadMessages,
        temperature: 0.6,
        max_tokens: 900,
      }),
    });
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
      throw new Error('Add your NVIDIA API key (key icon above) to chat with StreamZ AI.');
    }
    const baseUrl = NOTIFICATIONS_CONFIG.workerUrl.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/ai-chat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ messages: payloadMessages, model: DEFAULT_MODEL }),
    });
    if (res.status === 503) {
      throw new Error('Tap the key icon above to paste your NVIDIA API key (nvapi-...) and start chatting.');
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
  };
}
