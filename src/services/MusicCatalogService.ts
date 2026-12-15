import { getAuth } from '@react-native-firebase/auth';
import { NOTIFICATIONS_CONFIG } from '@/src/config/env';
import { BoundedTtlCache } from '@/src/services/tmdbCache';
import { isSafeHttpsUrl } from '@/src/services/providerDiscovery';

export type MusicCatalogProvider = 'apple_music' | 'youtube_music' | 'spotify';
export type MusicEntityKind = 'artist' | 'album' | 'playlist' | 'track';

export interface MusicEntity {
  id: string;
  kind: MusicEntityKind;
  title: string;
  subtitle: string;
  artworkUrl?: string;
  externalUrl: string;
  previewUrl?: string;
  releaseDate?: string;
  metric?: string;
}

export interface MusicCatalogResult {
  ok: boolean;
  provider: MusicCatalogProvider;
  region: string;
  query: string;
  configured: boolean;
  notice?: string;
  artists: MusicEntity[];
  albums: MusicEntity[];
  playlists: MusicEntity[];
  tracks: MusicEntity[];
}

const REQUEST_TIMEOUT_MS = 12_000;
const musicClientCache = new BoundedTtlCache<MusicCatalogResult>(10 * 60 * 1000, 48);

export const clearMusicCatalogCache = (): void => {
  musicClientCache.clear();
};

const sanitizeEntityList = (list: unknown): MusicEntity[] => {
  if (!Array.isArray(list)) return [];
  const out: MusicEntity[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<MusicEntity>;
    if (!item.id || !item.title || !isSafeHttpsUrl(item.externalUrl)) continue;
    out.push({
      id: String(item.id),
      kind:
        item.kind === 'artist' ||
        item.kind === 'album' ||
        item.kind === 'playlist' ||
        item.kind === 'track'
          ? item.kind
          : 'track',
      title: String(item.title),
      subtitle: typeof item.subtitle === 'string' ? item.subtitle : '',
      artworkUrl: isSafeHttpsUrl(item.artworkUrl) ? item.artworkUrl : undefined,
      externalUrl: item.externalUrl,
      previewUrl: isSafeHttpsUrl(item.previewUrl) ? item.previewUrl : undefined,
      releaseDate: typeof item.releaseDate === 'string' ? item.releaseDate : undefined,
      metric: typeof item.metric === 'string' ? item.metric : undefined,
    });
  }
  return out;
};

/**
 * Fetches live music discovery metadata (`Artists`, `Albums`, `Playlists`,
 * `Popular Music`) from the authenticated StreamZ Cloudflare Worker so upstream
 * keys never touch the client bundle.
 */
export async function fetchMusicCatalog(
  provider: MusicCatalogProvider,
  options: { region?: string; query?: string; forceRefresh?: boolean } = {},
): Promise<MusicCatalogResult> {
  const region = (options.region ?? 'IN').toUpperCase();
  const query = (options.query ?? '').trim();
  const cacheKey = `${provider}:${region}:${query.toLowerCase()}`;

  if (!options.forceRefresh) {
    const cached = musicClientCache.get(cacheKey);
    if (cached) return cached;
  }

  const base = NOTIFICATIONS_CONFIG.workerUrl.replace(/\/+$/, '');
  if (!base) {
    throw new Error('Backend music discovery service is not configured.');
  }

  const idToken = await getAuth().currentUser?.getIdToken().catch(() => null);
  if (!idToken) {
    throw new Error('Sign in to browse live music catalogs.');
  }

  const url = `${base}/music/catalog?provider=${encodeURIComponent(
    provider,
  )}&region=${encodeURIComponent(region)}${
    query ? `&q=${encodeURIComponent(query)}` : ''
  }`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      signal: controller.signal,
    });

    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok || !parsed) {
      const msg =
        (parsed && typeof parsed.error === 'string' && parsed.error) ||
        `Music catalog request failed (${res.status}).`;
      throw new Error(msg);
    }

    const normalized: MusicCatalogResult = {
      ok: true,
      provider,
      region: typeof parsed.region === 'string' ? parsed.region : region,
      query: typeof parsed.query === 'string' ? parsed.query : query,
      configured: parsed.configured !== false,
      notice: typeof parsed.notice === 'string' ? parsed.notice : undefined,
      artists: sanitizeEntityList(parsed.artists),
      albums: sanitizeEntityList(parsed.albums),
      playlists: sanitizeEntityList(parsed.playlists),
      tracks: sanitizeEntityList(parsed.tracks),
    };

    if (normalized.configured) {
      musicClientCache.set(cacheKey, normalized);
    }
    return normalized;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Music catalog request timed out. Please try again.');
    }
    throw err instanceof Error
      ? err
      : new Error('Unable to load music catalog.');
  } finally {
    clearTimeout(timer);
  }
}
