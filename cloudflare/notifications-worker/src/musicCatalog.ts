import { consumeRateLimit } from './aiService.js';
import type { Env } from './types.js';

export type MusicProviderId = 'apple_music' | 'youtube_music' | 'spotify';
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

export interface MusicCatalogResponse {
  ok: true;
  provider: MusicProviderId;
  region: string;
  query: string;
  configured: boolean;
  notice?: string;
  artists: MusicEntity[];
  albums: MusicEntity[];
  playlists: MusicEntity[];
  tracks: MusicEntity[];
}

export const SUPPORTED_MUSIC_PROVIDERS = new Set<MusicProviderId>([
  'apple_music',
  'youtube_music',
  'spotify',
]);

const MUSIC_CACHE_TTL_CHARTS_MS = 20 * 60 * 1000;
const MUSIC_CACHE_TTL_SEARCH_MS = 10 * 60 * 1000;
const MUSIC_CACHE_MAX = 120;
const UPSTREAM_TIMEOUT_MS = 6500;
const MAX_REQUESTS_PER_MIN_UID = 30;
const MAX_REQUESTS_PER_MIN_IP = 60;

const musicCache = new Map<string, { value: MusicCatalogResponse; expiresAt: number }>();
const musicUidBuckets = new Map<string, number[]>();
const musicIpBuckets = new Map<string, number[]>();
let spotifyAnonSession: { accessToken: string; expiresAtMs: number } | null = null;

export function resetMusicCachesForTest(): void {
  musicCache.clear();
  musicUidBuckets.clear();
  musicIpBuckets.clear();
  spotifyAnonSession = null;
}

export function checkMusicRateLimits(
  uid: string,
  ip: string,
  nowMs = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const uidCheck = consumeRateLimit(musicUidBuckets, uid, MAX_REQUESTS_PER_MIN_UID, nowMs);
  if (!uidCheck.allowed) return uidCheck;
  return consumeRateLimit(musicIpBuckets, ip || 'unknown', MAX_REQUESTS_PER_MIN_IP, nowMs);
}

export function normalizeMusicRegion(raw: string | null | undefined): string {
  const upper = (raw ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? upper : 'IN';
}

export function sanitizeMusicQuery(raw: string | null | undefined): string {
  return (raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 80);
}

export function safeHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0 ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function upgradeAppleArtworkUrl(raw: unknown): string | undefined {
  const safe = safeHttpsUrl(raw);
  if (!safe) return undefined;
  return safe.replace(/\/\d+x\d+([a-zA-Z.]*\.(?:jpg|jpeg|png|webp))/, '/300x300$1');
}

function formatCompactCount(raw: unknown, suffix: string): string | undefined {
  const num = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isFinite(num) || num <= 0) return undefined;
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B ${suffix}`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M ${suffix}`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K ${suffix}`;
  return `${Math.round(num)} ${suffix}`;
}

async function fetchJsonSafe(
  fetchImpl: typeof fetch,
  url: string,
  secretToRedact?: string,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'StreamZMusicCatalog/1.0' },
      signal: controller.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const cleanMsg = secretToRedact ? rawMsg.replaceAll(secretToRedact, '[REDACTED]') : rawMsg;
    throw new Error(cleanMsg || 'Upstream network error');
  } finally {
    clearTimeout(timer);
  }
}

interface AppleRssItem {
  id?: string;
  name?: string;
  artistName?: string;
  artistId?: string;
  artistUrl?: string;
  releaseDate?: string;
  artworkUrl100?: string;
  url?: string;
  genres?: Array<{ name?: string }>;
}

interface ItunesSearchResult {
  wrapperType?: string;
  artistId?: number;
  artistName?: string;
  artistLinkUrl?: string;
  collectionId?: number;
  collectionName?: string;
  collectionViewUrl?: string;
  trackId?: number;
  trackName?: string;
  trackViewUrl?: string;
  previewUrl?: string;
  artworkUrl100?: string;
  releaseDate?: string;
  primaryGenreName?: string;
}

function mapAppleRssList(
  rawFeed: unknown,
  kind: 'album' | 'playlist' | 'track',
): { items: MusicEntity[]; rssItems: AppleRssItem[] } {
  const results = ((rawFeed as { feed?: { results?: AppleRssItem[] } } | null)?.feed?.results ?? []).filter(
    Boolean,
  );
  const items: MusicEntity[] = [];
  for (const r of results) {
    const url = safeHttpsUrl(r.url);
    const title = (r.name ?? '').trim();
    if (!url || !title) continue;
    const genreName = r.genres?.find((g) => g?.name && g.name !== 'Music')?.name;
    items.push({
      id: String(r.id || `${kind}-${items.length}`),
      kind,
      title,
      subtitle: (r.artistName ?? genreName ?? 'Apple Music Editorial').trim(),
      artworkUrl: upgradeAppleArtworkUrl(r.artworkUrl100),
      externalUrl: url,
      releaseDate: typeof r.releaseDate === 'string' ? r.releaseDate : undefined,
      metric: genreName,
    });
  }
  return { items, rssItems: results };
}

function extractAppleArtists(rssGroups: AppleRssItem[][]): MusicEntity[] {
  const seen = new Set<string>();
  const out: MusicEntity[] = [];
  for (const group of rssGroups) {
    for (const r of group) {
      const name = (r.artistName ?? '').trim();
      if (!name || !r.artistId) continue;
      const id = String(r.artistId);
      if (seen.has(id)) continue;
      seen.add(id);
      const url = safeHttpsUrl(r.artistUrl);
      if (!url) continue;
      out.push({
        id,
        kind: 'artist',
        title: name,
        subtitle: r.genres?.find((g) => g?.name && g.name !== 'Music')?.name ?? 'Featured Artist',
        artworkUrl: upgradeAppleArtworkUrl(r.artworkUrl100),
        externalUrl: url,
      });
      if (out.length >= 20) return out;
    }
  }
  return out;
}

async function fetchAppleMusicCatalog(
  region: string,
  query: string,
  fetchImpl: typeof fetch,
): Promise<MusicCatalogResponse> {
  const cc = region.toLowerCase();

  if (query) {
    const encoded = encodeURIComponent(query);
    const [songRes, albumRes, artistRes] = await Promise.all([
      fetchJsonSafe(
        fetchImpl,
        `https://itunes.apple.com/search?term=${encoded}&country=${cc}&media=music&entity=song&limit=18`,
      ),
      fetchJsonSafe(
        fetchImpl,
        `https://itunes.apple.com/search?term=${encoded}&country=${cc}&media=music&entity=album&limit=14`,
      ),
      fetchJsonSafe(
        fetchImpl,
        `https://itunes.apple.com/search?term=${encoded}&country=${cc}&media=music&entity=musicArtist&limit=14`,
      ),
    ]);

    if (!songRes.ok && !albumRes.ok && !artistRes.ok) {
      throw new Error(`Apple search returned HTTP ${songRes.status}`);
    }

    const songs = ((songRes.data as { results?: ItunesSearchResult[] } | null)?.results ?? [])
      .map((r): MusicEntity | null => {
        const url = safeHttpsUrl(r.trackViewUrl ?? r.collectionViewUrl);
        if (!url || !r.trackName) return null;
        return {
          id: String(r.trackId ?? r.trackName),
          kind: 'track',
          title: r.trackName,
          subtitle: r.artistName ?? r.collectionName ?? 'Apple Music',
          artworkUrl: upgradeAppleArtworkUrl(r.artworkUrl100),
          externalUrl: url,
          previewUrl: safeHttpsUrl(r.previewUrl),
          releaseDate: r.releaseDate?.slice(0, 10),
          metric: r.primaryGenreName,
        };
      })
      .filter((x): x is MusicEntity => x !== null);

    const albums = ((albumRes.data as { results?: ItunesSearchResult[] } | null)?.results ?? [])
      .map((r): MusicEntity | null => {
        const url = safeHttpsUrl(r.collectionViewUrl);
        if (!url || !r.collectionName) return null;
        return {
          id: String(r.collectionId ?? r.collectionName),
          kind: 'album',
          title: r.collectionName,
          subtitle: r.artistName ?? 'Album',
          artworkUrl: upgradeAppleArtworkUrl(r.artworkUrl100),
          externalUrl: url,
          releaseDate: r.releaseDate?.slice(0, 10),
          metric: r.primaryGenreName,
        };
      })
      .filter((x): x is MusicEntity => x !== null);

    const artistArtworkByName = new Map<string, string>();
    for (const item of [...albums, ...songs]) {
      const key = item.subtitle.toLowerCase();
      if (item.artworkUrl && !artistArtworkByName.has(key)) {
        artistArtworkByName.set(key, item.artworkUrl);
      }
    }

    const artists = ((artistRes.data as { results?: ItunesSearchResult[] } | null)?.results ?? [])
      .map((r): MusicEntity | null => {
        const url = safeHttpsUrl(r.artistLinkUrl);
        if (!url || !r.artistName) return null;
        return {
          id: String(r.artistId ?? r.artistName),
          kind: 'artist',
          title: r.artistName,
          subtitle: r.primaryGenreName ?? 'Artist',
          artworkUrl: artistArtworkByName.get(r.artistName.toLowerCase()),
          externalUrl: url,
        };
      })
      .filter((x): x is MusicEntity => x !== null);

    return {
      ok: true,
      provider: 'apple_music',
      region,
      query,
      configured: true,
      artists,
      albums,
      playlists: [],
      tracks: songs,
    };
  }

  const loadFeeds = async (feedCc: string) =>
    Promise.all([
      fetchJsonSafe(
        fetchImpl,
        `https://rss.marketingtools.apple.com/api/v2/${feedCc}/music/most-played/20/songs.json`,
      ).catch(() => null),
      fetchJsonSafe(
        fetchImpl,
        `https://rss.marketingtools.apple.com/api/v2/${feedCc}/music/most-played/20/albums.json`,
      ).catch(() => null),
      fetchJsonSafe(
        fetchImpl,
        `https://rss.marketingtools.apple.com/api/v2/${feedCc}/music/most-played/20/playlists.json`,
      ).catch(() => null),
    ]);

  let [songsRes, albumsRes, playlistsRes] = await loadFeeds(cc);
  if (!songsRes?.ok && !albumsRes?.ok && !playlistsRes?.ok && cc !== 'us') {
    [songsRes, albumsRes, playlistsRes] = await loadFeeds('us');
  }
  if (!songsRes?.ok && !albumsRes?.ok && !playlistsRes?.ok) {
    throw new Error('Could not reach Apple Music charts.');
  }

  const tracksParsed = songsRes?.ok ? mapAppleRssList(songsRes.data, 'track') : { items: [], rssItems: [] };
  const albumsParsed = albumsRes?.ok ? mapAppleRssList(albumsRes.data, 'album') : { items: [], rssItems: [] };
  const playlistsParsed = playlistsRes?.ok
    ? mapAppleRssList(playlistsRes.data, 'playlist')
    : { items: [], rssItems: [] };
  const artists = extractAppleArtists([tracksParsed.rssItems, albumsParsed.rssItems]);

  return {
    ok: true,
    provider: 'apple_music',
    region,
    query: '',
    configured: true,
    artists,
    albums: albumsParsed.items,
    playlists: playlistsParsed.items,
    tracks: tracksParsed.items,
  };
}

interface YouTubeSnippet {
  title?: string;
  channelId?: string;
  channelTitle?: string;
  publishedAt?: string;
  thumbnails?: {
    high?: { url?: string };
    medium?: { url?: string };
    default?: { url?: string };
  };
}

function bestYtThumb(snippet: YouTubeSnippet | undefined): string | undefined {
  return safeHttpsUrl(
    snippet?.thumbnails?.high?.url ?? snippet?.thumbnails?.medium?.url ?? snippet?.thumbnails?.default?.url,
  );
}

async function hydrateYtArtists(
  channelIds: string[],
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<MusicEntity[]> {
  const uniqueIds = Array.from(new Set(channelIds.filter(Boolean))).slice(0, 15);
  if (uniqueIds.length === 0) return [];
  const url = `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&id=${encodeURIComponent(
    uniqueIds.join(','),
  )}&key=${encodeURIComponent(apiKey)}`;
  const res = await fetchJsonSafe(fetchImpl, url, apiKey);
  if (!res.ok) return [];
  const items =
    (res.data as {
      items?: Array<{
        id?: string;
        snippet?: YouTubeSnippet;
        statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean };
      }>;
    } | null)?.items ?? [];

  return items
    .map((ch): MusicEntity | null => {
      if (!ch.id || !ch.snippet?.title) return null;
      const metric = !ch.statistics?.hiddenSubscriberCount
        ? formatCompactCount(ch.statistics?.subscriberCount, 'subscribers')
        : undefined;
      return {
        id: ch.id,
        kind: 'artist',
        title: decodeHtmlEntities(ch.snippet.title),
        subtitle: metric ?? 'Official Artist Channel',
        artworkUrl: bestYtThumb(ch.snippet),
        externalUrl: `https://music.youtube.com/channel/${encodeURIComponent(ch.id)}`,
        metric,
      };
    })
    .filter((x): x is MusicEntity => x !== null);
}

async function fetchYouTubeMusicCatalog(
  region: string,
  query: string,
  env: Env,
  fetchImpl: typeof fetch,
): Promise<MusicCatalogResponse> {
  const apiKey = env.YOUTUBE_API_KEY?.trim() ?? '';
  if (!apiKey) {
    return {
      ok: true,
      provider: 'youtube_music',
      region,
      query,
      configured: false,
      notice: 'YouTube Music catalog integration is pending server API key configuration.',
      artists: [],
      albums: [],
      playlists: [],
      tracks: [],
    };
  }

  const encodedKey = encodeURIComponent(apiKey);
  const cc = encodeURIComponent(region);

  if (query) {
    const qEnc = encodeURIComponent(query);
    const [trackRes, playlistRes, channelRes] = await Promise.all([
      fetchJsonSafe(
        fetchImpl,
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&q=${qEnc}&regionCode=${cc}&maxResults=15&key=${encodedKey}`,
        apiKey,
      ),
      fetchJsonSafe(
        fetchImpl,
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=playlist&q=${encodeURIComponent(
          `${query} music`,
        )}&regionCode=${cc}&maxResults=12&key=${encodedKey}`,
        apiKey,
      ),
      fetchJsonSafe(
        fetchImpl,
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=channel&q=${encodeURIComponent(
          `${query} music`,
        )}&regionCode=${cc}&maxResults=10&key=${encodedKey}`,
        apiKey,
      ),
    ]);

    if (!trackRes.ok && !playlistRes.ok && !channelRes.ok) {
      throw new Error(`YouTube Data API error (${trackRes.status})`);
    }

    type SearchRow = { id?: { videoId?: string; playlistId?: string; channelId?: string }; snippet?: YouTubeSnippet };
    const trackRows = ((trackRes.data as { items?: SearchRow[] } | null)?.items ?? []);
    const playlistRows = ((playlistRes.data as { items?: SearchRow[] } | null)?.items ?? []);
    const channelRows = ((channelRes.data as { items?: SearchRow[] } | null)?.items ?? []);

    const tracks = trackRows
      .map((r): MusicEntity | null => {
        const vid = r.id?.videoId;
        if (!vid || !r.snippet?.title) return null;
        return {
          id: vid,
          kind: 'track',
          title: decodeHtmlEntities(r.snippet.title),
          subtitle: decodeHtmlEntities(r.snippet.channelTitle ?? 'YouTube Music'),
          artworkUrl: bestYtThumb(r.snippet),
          externalUrl: `https://music.youtube.com/watch?v=${encodeURIComponent(vid)}`,
          releaseDate: r.snippet.publishedAt?.slice(0, 10),
        };
      })
      .filter((x): x is MusicEntity => x !== null);

    const playlists = playlistRows
      .map((r): MusicEntity | null => {
        const pid = r.id?.playlistId;
        if (!pid || !r.snippet?.title) return null;
        return {
          id: pid,
          kind: 'playlist',
          title: decodeHtmlEntities(r.snippet.title),
          subtitle: decodeHtmlEntities(r.snippet.channelTitle ?? 'YouTube Music'),
          artworkUrl: bestYtThumb(r.snippet),
          externalUrl: `https://music.youtube.com/playlist?list=${encodeURIComponent(pid)}`,
        };
      })
      .filter((x): x is MusicEntity => x !== null);

    const channelIds = channelRows.map((r) => r.id?.channelId ?? '').filter(Boolean);
    const hydratedArtists = await hydrateYtArtists(channelIds, apiKey, fetchImpl).catch(() => []);
    const artists =
      hydratedArtists.length > 0
        ? hydratedArtists
        : channelRows
            .map((r): MusicEntity | null => {
              const cid = r.id?.channelId;
              if (!cid || !r.snippet?.title) return null;
              return {
                id: cid,
                kind: 'artist',
                title: decodeHtmlEntities(r.snippet.title),
                subtitle: 'Music Channel',
                artworkUrl: bestYtThumb(r.snippet),
                externalUrl: `https://music.youtube.com/channel/${encodeURIComponent(cid)}`,
              };
            })
            .filter((x): x is MusicEntity => x !== null);

    return {
      ok: true,
      provider: 'youtube_music',
      region,
      query,
      configured: true,
      artists,
      albums: [],
      playlists,
      tracks,
    };
  }

  // Chart mode: 1 unit for popular music + 1 unit for channel details + cached playlist searches
  const [chartRes, playlistRes, albumPlaylistRes] = await Promise.all([
    fetchJsonSafe(
      fetchImpl,
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&chart=mostPopular&videoCategoryId=10&regionCode=${cc}&maxResults=20&key=${encodedKey}`,
      apiKey,
    ),
    fetchJsonSafe(
      fetchImpl,
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=playlist&q=top+music+hits+playlist&regionCode=${cc}&maxResults=12&key=${encodedKey}`,
      apiKey,
    ).catch(() => null),
    fetchJsonSafe(
      fetchImpl,
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=playlist&q=official+full+album+music&regionCode=${cc}&maxResults=10&key=${encodedKey}`,
      apiKey,
    ).catch(() => null),
  ]);

  if (!chartRes.ok) {
    throw new Error(`YouTube Music charts responded HTTP ${chartRes.status}`);
  }

  type ChartRow = {
    id?: string;
    snippet?: YouTubeSnippet;
    statistics?: { viewCount?: string };
  };
  const chartRows = (chartRes.data as { items?: ChartRow[] } | null)?.items ?? [];
  const channelIds: string[] = [];

  const tracks = chartRows
    .map((r): MusicEntity | null => {
      if (!r.id || !r.snippet?.title) return null;
      if (r.snippet.channelId) channelIds.push(r.snippet.channelId);
      const metric = formatCompactCount(r.statistics?.viewCount, 'views');
      return {
        id: r.id,
        kind: 'track',
        title: decodeHtmlEntities(r.snippet.title),
        subtitle: decodeHtmlEntities(r.snippet.channelTitle ?? 'YouTube Music'),
        artworkUrl: bestYtThumb(r.snippet),
        externalUrl: `https://music.youtube.com/watch?v=${encodeURIComponent(r.id)}`,
        releaseDate: r.snippet.publishedAt?.slice(0, 10),
        metric,
      };
    })
    .filter((x): x is MusicEntity => x !== null);

  type SearchPlaylistRow = { id?: { playlistId?: string }; snippet?: YouTubeSnippet };
  const mapPlaylistList = (res: typeof playlistRes, kind: 'playlist' | 'album'): MusicEntity[] => {
    if (!res?.ok) return [];
    const rows = (res.data as { items?: SearchPlaylistRow[] } | null)?.items ?? [];
    return rows
      .map((r): MusicEntity | null => {
        const pid = r.id?.playlistId;
        if (!pid || !r.snippet?.title) return null;
        return {
          id: pid,
          kind,
          title: decodeHtmlEntities(r.snippet.title),
          subtitle: decodeHtmlEntities(r.snippet.channelTitle ?? 'YouTube Music'),
          artworkUrl: bestYtThumb(r.snippet),
          externalUrl: `https://music.youtube.com/playlist?list=${encodeURIComponent(pid)}`,
        };
      })
      .filter((x): x is MusicEntity => x !== null);
  };

  const playlists = mapPlaylistList(playlistRes, 'playlist');
  const seenPlaylistIds = new Set(playlists.map((p) => p.id));
  const albums = mapPlaylistList(albumPlaylistRes, 'album').filter(
    (a) => !seenPlaylistIds.has(a.id),
  );
  const artists = await hydrateYtArtists(channelIds, apiKey, fetchImpl).catch(() => []);

  return {
    ok: true,
    provider: 'youtube_music',
    region,
    query: '',
    configured: true,
    artists,
    albums,
    playlists,
    tracks,
  };
}

const SPOTIFY_WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36';
const SPOTIFY_EMBED_BOOTSTRAP_URL = 'https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC';
const SPOTIFY_PATHFINDER_URL = 'https://api-partner.spotify.com/pathfinder/v1/query';
const SPOTIFY_TOKEN_EXPIRY_SKEW_MS = 60_000;

const SPOTIFY_OP_FETCH_PLAYLIST = {
  name: 'fetchPlaylist',
  sha256: 'a65e12194ed5fc443a1cdebed5fabe33ca5b07b987185d63c72483867ad13cb4',
} as const;

const SPOTIFY_OP_SEARCH_DESKTOP = {
  name: 'searchDesktop',
  sha256: 'eff59fa0a3d026b88b56fddbcf4bdfa16a186b8175a5c1a358c072e053c2e5b0',
} as const;

const SPOTIFY_DEFAULT_BROWSE_PLAYLISTS = [
  '37i9dQZEVXbMDoHDwVN2tF', // Top 50 - Global
  '37i9dQZF1DXcBWIGoYBM5M', // Today's Top Hits
  '37i9dQZEVXbNG2KDcFcKOF', // Top Songs - Global
  '37i9dQZF1DX4JAvHpjipBk', // New Music Friday
  '37i9dQZF1DX0XUsuxWHRQd', // RapCaviar
  '37i9dQZF1DX4dyzvuaRJ0n', // mint
] as const;

const SPOTIFY_REGIONAL_PLAYLISTS: Record<string, readonly string[]> = {
  IN: [
    '37i9dQZEVXbLZ52XmnySJg', // Top 50 - India
    '37i9dQZF1DX0XUfTFmNBRM', // Hot Hits Hindi
    '37i9dQZF1DWXtlo6ENS92N', // Bollywood Central
    '37i9dQZF1DXcBWIGoYBM5M', // Today's Top Hits
    '37i9dQZEVXbMDoHDwVN2tF', // Top 50 - Global
    '37i9dQZF1DX4JAvHpjipBk', // New Music Friday
  ],
  US: [
    '37i9dQZEVXbLRQDuF5jeBp', // Top 50 - USA
    '37i9dQZF1DXcBWIGoYBM5M', // Today's Top Hits
    '37i9dQZF1DX0XUsuxWHRQd', // RapCaviar
    '37i9dQZEVXbMDoHDwVN2tF', // Top 50 - Global
    '37i9dQZF1DX4JAvHpjipBk', // New Music Friday
    '37i9dQZF1DX4dyzvuaRJ0n', // mint
  ],
  GB: [
    '37i9dQZEVXbLnolsZ8PSNw', // Top 50 - UK
    '37i9dQZF1DXcBWIGoYBM5M',
    '37i9dQZEVXbMDoHDwVN2tF',
    '37i9dQZF1DX4JAvHpjipBk',
    '37i9dQZF1DX0XUsuxWHRQd',
  ],
  BR: [
    '37i9dQZEVXbMXbN3EUUhlg', // Top 50 - Brazil
    '37i9dQZF1DXcBWIGoYBM5M',
    '37i9dQZEVXbMDoHDwVN2tF',
    '37i9dQZF1DX4JAvHpjipBk',
  ],
  DE: [
    '37i9dQZEVXbJiZcmkrIHGU', // Top 50 - Germany
    '37i9dQZF1DXcBWIGoYBM5M',
    '37i9dQZEVXbMDoHDwVN2tF',
    '37i9dQZF1DX4JAvHpjipBk',
  ],
  JP: [
    '37i9dQZEVXbKXQ4mDTEBXq', // Top 50 - Japan
    '37i9dQZF1DXcBWIGoYBM5M',
    '37i9dQZEVXbMDoHDwVN2tF',
    '37i9dQZF1DX4JAvHpjipBk',
  ],
};

const SPOTIFY_REGIONAL_BROWSE_SEED: Record<string, string> = {
  IN: 'Bollywood Hindi Punjabi Top Hits',
  US: 'Pop Hip Hop Top Hits',
  GB: 'UK Top Hits Pop',
  BR: 'Brasil Top Hits',
  DE: 'Deutschrap Pop Top Hits',
  JP: 'J-Pop Top Hits',
};

interface SpotifyImageSource {
  url?: string;
  width?: number | null;
  height?: number | null;
}

function extractSpotifyId(uri: unknown, fallbackId?: unknown): string | undefined {
  if (typeof fallbackId === 'string' && /^[0-9A-Za-z]+$/.test(fallbackId)) {
    return fallbackId;
  }
  if (typeof uri !== 'string') return undefined;
  const tail = uri.split(':').pop()?.trim() ?? '';
  return /^[0-9A-Za-z]+$/.test(tail) ? tail : undefined;
}

function pickSpotifyImage(sources: unknown): string | undefined {
  if (!Array.isArray(sources)) return undefined;
  const valid = (sources as SpotifyImageSource[])
    .map((s) => ({
      url: safeHttpsUrl(s?.url),
      width: typeof s?.width === 'number' ? s.width : 0,
    }))
    .filter((s): s is { url: string; width: number } => Boolean(s.url));
  if (valid.length === 0) return undefined;
  // Prefer crisp medium-to-high cover art (~300-640px) over 64px thumbnails.
  const sorted = [...valid].sort((a, b) => Math.abs(320 - a.width) - Math.abs(320 - b.width));
  return sorted[0]?.url;
}

function spotifyEntityUrl(kind: 'track' | 'album' | 'playlist' | 'artist', id: string): string {
  return `https://open.spotify.com/${kind}/${encodeURIComponent(id)}`;
}

function extractSpotifyNextData(html: string): Record<string, unknown> | null {
  const match = html.match(
    /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/,
  );
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function fetchTextSafe(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
): Promise<{ ok: boolean; status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers, signal: controller.signal });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } finally {
    clearTimeout(timer);
  }
}

async function getSpotifyAnonymousToken(
  fetchImpl: typeof fetch,
  nowMs: number,
  forceRefresh = false,
): Promise<string> {
  if (
    !forceRefresh &&
    spotifyAnonSession &&
    nowMs < spotifyAnonSession.expiresAtMs - SPOTIFY_TOKEN_EXPIRY_SKEW_MS
  ) {
    return spotifyAnonSession.accessToken;
  }

  const res = await fetchTextSafe(fetchImpl, SPOTIFY_EMBED_BOOTSTRAP_URL, {
    'User-Agent': SPOTIFY_WEB_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en',
  });
  if (!res.ok) {
    throw new Error(`Spotify embed bootstrap returned HTTP ${res.status}`);
  }
  const nextData = extractSpotifyNextData(res.text);
  const props = nextData?.props as Record<string, unknown> | undefined;
  const pageProps = props?.pageProps as Record<string, unknown> | undefined;
  const state = pageProps?.state as Record<string, unknown> | undefined;
  const settings = state?.settings as Record<string, unknown> | undefined;
  const session = settings?.session as Record<string, unknown> | undefined;

  const accessToken = typeof session?.accessToken === 'string' ? session.accessToken.trim() : '';
  const rawExp = session?.accessTokenExpirationTimestampMs;
  if (!accessToken) {
    throw new Error('Spotify embed session did not expose an anonymous access token');
  }
  const expiresAtMs =
    typeof rawExp === 'number' && Number.isFinite(rawExp) && rawExp > nowMs
      ? rawExp
      : nowMs + 5 * 60 * 1000;

  spotifyAnonSession = { accessToken, expiresAtMs };
  return accessToken;
}

class SpotifyTokenRejectedError extends Error {}

async function executeSpotifyPathfinderOnce(
  fetchImpl: typeof fetch,
  op: { name: string; sha256: string },
  variables: Record<string, unknown>,
  token: string,
): Promise<Record<string, unknown>> {
  const params = new URLSearchParams({
    operationName: op.name,
    variables: JSON.stringify(variables),
    extensions: JSON.stringify({ persistedQuery: { version: 1, sha256Hash: op.sha256 } }),
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${SPOTIFY_PATHFINDER_URL}?${params.toString()}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'app-platform': 'WebPlayer',
        'User-Agent': SPOTIFY_WEB_UA,
        Accept: 'application/json',
        'Accept-Language': 'en',
      },
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      throw new SpotifyTokenRejectedError('Spotify anonymous token expired or rejected');
    }
    const text = await res.text();
    let parsed: { data?: unknown; errors?: Array<{ message?: string }> } | null = null;
    try {
      parsed = text ? (JSON.parse(text) as { data?: unknown; errors?: Array<{ message?: string }> }) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      throw new Error(`Spotify Pathfinder responded HTTP ${res.status}`);
    }
    if (Array.isArray(parsed?.errors) && parsed.errors.some((e) => e?.message === 'PersistedQueryNotFound')) {
      throw new Error('Spotify Pathfinder persisted query hash needs refresh');
    }
    if (!parsed?.data || typeof parsed.data !== 'object') {
      throw new Error('Spotify Pathfinder returned an invalid payload');
    }
    return parsed.data as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSpotifyPathfinder(
  fetchImpl: typeof fetch,
  op: { name: string; sha256: string },
  variables: Record<string, unknown>,
  nowMs: number,
): Promise<Record<string, unknown>> {
  const token = await getSpotifyAnonymousToken(fetchImpl, nowMs, false);
  try {
    return await executeSpotifyPathfinderOnce(fetchImpl, op, variables, token);
  } catch (err) {
    if (err instanceof SpotifyTokenRejectedError) {
      spotifyAnonSession = null;
      const freshToken = await getSpotifyAnonymousToken(fetchImpl, nowMs, true);
      return executeSpotifyPathfinderOnce(fetchImpl, op, variables, freshToken);
    }
    throw err;
  }
}

function dedupeMusicEntities(items: MusicEntity[], maxItems = 24): MusicEntity[] {
  const seen = new Set<string>();
  const out: MusicEntity[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (out.length >= maxItems) break;
  }
  return out;
}

function joinSpotifyArtistNames(artistsNode: unknown): string {
  const items = (artistsNode as { items?: Array<{ profile?: { name?: string } }> } | undefined)?.items;
  if (!Array.isArray(items)) return '';
  return items
    .map((a) => (a?.profile?.name ?? '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(', ');
}

function mapSpotifyTrackNode(node: Record<string, unknown>): {
  track: MusicEntity | null;
  album: MusicEntity | null;
} {
  const id = extractSpotifyId(node.uri, node.id);
  const title = typeof node.name === 'string' ? node.name.trim() : '';
  if (!id || !title) return { track: null, album: null };

  const albumNode = node.albumOfTrack as Record<string, unknown> | undefined;
  const albumArt = pickSpotifyImage(
    (albumNode?.coverArt as { sources?: unknown } | undefined)?.sources,
  );
  const artistsText = joinSpotifyArtistNames(node.artists);
  const albumName = typeof albumNode?.name === 'string' ? albumNode.name.trim() : '';
  const playMetric = formatCompactCount(node.playcount, 'plays');

  const track: MusicEntity = {
    id,
    kind: 'track',
    title,
    subtitle: artistsText || albumName || 'Spotify',
    artworkUrl: albumArt,
    externalUrl: spotifyEntityUrl('track', id),
    metric: playMetric,
  };

  let album: MusicEntity | null = null;
  const albumId = extractSpotifyId(albumNode?.uri, albumNode?.id);
  if (albumId && albumName) {
    album = {
      id: albumId,
      kind: 'album',
      title: albumName,
      subtitle: artistsText || 'Album',
      artworkUrl: albumArt,
      externalUrl: spotifyEntityUrl('album', albumId),
    };
  }

  return { track, album };
}

function mapSpotifyArtistNode(node: Record<string, unknown>): MusicEntity | null {
  const id = extractSpotifyId(node.uri, node.id);
  const name = ((node.profile as { name?: string } | undefined)?.name ?? '').trim();
  if (!id || !name) return null;
  const verified = Boolean(
    (
      node.onPlatformReputationTrait as
        | { verification?: { isVerified?: boolean } }
        | undefined
    )?.verification?.isVerified,
  );
  const avatarUrl = pickSpotifyImage(
    (
      (node.visuals as { avatarImage?: { sources?: unknown } } | undefined)?.avatarImage
    )?.sources,
  );
  return {
    id,
    kind: 'artist',
    title: name,
    subtitle: verified ? 'Verified Artist' : 'Artist',
    artworkUrl: avatarUrl,
    externalUrl: spotifyEntityUrl('artist', id),
    metric: verified ? 'Verified' : undefined,
  };
}

function mapSpotifyAlbumNode(node: Record<string, unknown>): MusicEntity | null {
  const id = extractSpotifyId(node.uri, node.id);
  const title = typeof node.name === 'string' ? node.name.trim() : '';
  if (!id || !title) return null;
  const artistsText = joinSpotifyArtistNames(node.artists);
  const coverUrl = pickSpotifyImage(
    (node.coverArt as { sources?: unknown } | undefined)?.sources,
  );
  const dateObj = node.date as { isoString?: string; year?: number } | undefined;
  const releaseDate =
    typeof dateObj?.isoString === 'string' && dateObj.isoString
      ? dateObj.isoString.slice(0, 10)
      : typeof dateObj?.year === 'number'
        ? String(dateObj.year)
        : undefined;
  const rawType = typeof node.type === 'string' ? node.type.toUpperCase() : '';
  const metric =
    rawType === 'SINGLE' ? 'Single' : rawType === 'COMPILATION' ? 'Compilation' : 'Album';

  return {
    id,
    kind: 'album',
    title,
    subtitle: artistsText || 'Album',
    artworkUrl: coverUrl,
    externalUrl: spotifyEntityUrl('album', id),
    releaseDate,
    metric,
  };
}

function mapSpotifyPlaylistNode(node: Record<string, unknown>): MusicEntity | null {
  const id = extractSpotifyId(node.uri, node.id);
  const title = typeof node.name === 'string' ? node.name.trim() : '';
  if (!id || !title) return null;
  const ownerName = (
    (node.ownerV2 as { data?: { name?: string } } | undefined)?.data?.name ?? ''
  ).trim();
  const description = typeof node.description === 'string' ? node.description.trim() : '';
  const imageItems = (node.images as { items?: Array<{ sources?: unknown }> } | undefined)?.items;
  const coverUrl = pickSpotifyImage(imageItems?.[0]?.sources);
  const savesMetric = formatCompactCount(node.followers, 'saves');

  return {
    id,
    kind: 'playlist',
    title,
    subtitle: ownerName || description || 'Spotify',
    artworkUrl: coverUrl,
    externalUrl: spotifyEntityUrl('playlist', id),
    metric: savesMetric,
  };
}

function mapSpotifySearchSection(
  section: unknown,
  expectedTypeName: string,
  mapper: (node: Record<string, unknown>) => MusicEntity | null,
): MusicEntity[] {
  const items = (section as { items?: unknown[] } | undefined)?.items;
  if (!Array.isArray(items)) return [];
  const out: MusicEntity[] = [];
  for (const row of items as Array<{ data?: Record<string, unknown> }>) {
    const data = row?.data;
    if (!data || typeof data !== 'object') continue;
    if (typeof data.__typename === 'string' && data.__typename !== expectedTypeName) continue;
    const mapped = mapper(data);
    if (mapped) out.push(mapped);
  }
  return out;
}

function parseSpotifySearchUnion(searchV2: Record<string, unknown> | undefined): {
  artists: MusicEntity[];
  albums: MusicEntity[];
  playlists: MusicEntity[];
  tracks: MusicEntity[];
} {
  if (!searchV2 || typeof searchV2 !== 'object') {
    return { artists: [], albums: [], playlists: [], tracks: [] };
  }

  const rawTracks = ((searchV2.tracksV2 as { items?: unknown[] } | undefined)?.items ?? []) as Array<{
    item?: { data?: Record<string, unknown> };
  }>;
  const tracks: MusicEntity[] = [];
  for (const row of rawTracks) {
    const data = row?.item?.data;
    if (!data || typeof data !== 'object') continue;
    if (typeof data.__typename === 'string' && data.__typename !== 'Track') continue;
    const mapped = mapSpotifyTrackNode(data);
    if (mapped.track) tracks.push(mapped.track);
  }

  const albums = mapSpotifySearchSection(searchV2.albumsV2, 'Album', mapSpotifyAlbumNode);
  const playlists = mapSpotifySearchSection(searchV2.playlists, 'Playlist', mapSpotifyPlaylistNode);
  const artists = mapSpotifySearchSection(searchV2.artists, 'Artist', mapSpotifyArtistNode);

  return {
    artists: dedupeMusicEntities(artists, 20),
    albums: dedupeMusicEntities(albums, 20),
    playlists: dedupeMusicEntities(playlists, 20),
    tracks: dedupeMusicEntities(tracks, 20),
  };
}

function parseSpotifyPlaylistUnion(
  playlistV2: Record<string, unknown> | undefined,
  includeTracks: boolean,
): {
  playlist: MusicEntity | null;
  tracks: MusicEntity[];
  albums: MusicEntity[];
} {
  if (!playlistV2 || typeof playlistV2 !== 'object') {
    return { playlist: null, tracks: [], albums: [] };
  }
  const playlist = mapSpotifyPlaylistNode(playlistV2);
  if (!includeTracks) {
    return { playlist, tracks: [], albums: [] };
  }
  const contentItems = (
    (playlistV2.content as { items?: unknown[] } | undefined)?.items ?? []
  ) as Array<{ itemV2?: { data?: Record<string, unknown> } }>;
  const tracks: MusicEntity[] = [];
  const albums: MusicEntity[] = [];
  for (const item of contentItems) {
    const data = item?.itemV2?.data;
    if (!data || typeof data !== 'object' || data.__typename !== 'Track') continue;
    const mapped = mapSpotifyTrackNode(data);
    if (mapped.track) tracks.push(mapped.track);
    if (mapped.album) albums.push(mapped.album);
  }
  return { playlist, tracks, albums };
}

async function fetchSpotifyEmbedPlaylistFallback(
  fetchImpl: typeof fetch,
  playlistId: string,
): Promise<{ playlist: MusicEntity | null; tracks: MusicEntity[] }> {
  const res = await fetchTextSafe(
    fetchImpl,
    `https://open.spotify.com/embed/playlist/${encodeURIComponent(playlistId)}`,
    {
      'User-Agent': SPOTIFY_WEB_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en',
    },
  );
  if (!res.ok) return { playlist: null, tracks: [] };
  const nextData = extractSpotifyNextData(res.text);
  const props = nextData?.props as Record<string, unknown> | undefined;
  const pageProps = props?.pageProps as Record<string, unknown> | undefined;
  const state = pageProps?.state as Record<string, unknown> | undefined;
  const data = state?.data as Record<string, unknown> | undefined;
  const entity = data?.entity as Record<string, unknown> | undefined;
  if (!entity || typeof entity !== 'object') return { playlist: null, tracks: [] };

  const id = extractSpotifyId(entity.uri, entity.id) ?? playlistId;
  const title =
    (typeof entity.title === 'string' && entity.title.trim()) ||
    (typeof entity.name === 'string' && entity.name.trim()) ||
    'Spotify Playlist';
  const subtitle = typeof entity.subtitle === 'string' ? entity.subtitle.trim() : 'Spotify';
  const coverUrl = pickSpotifyImage(
    (entity.visualIdentity as { image?: unknown[] } | undefined)?.image,
  );
  const playlist: MusicEntity = {
    id,
    kind: 'playlist',
    title,
    subtitle: subtitle || 'Spotify',
    artworkUrl: coverUrl,
    externalUrl: spotifyEntityUrl('playlist', id),
  };

  const trackList = Array.isArray(entity.trackList)
    ? (entity.trackList as Array<Record<string, unknown>>)
    : [];
  const tracks: MusicEntity[] = [];
  for (const row of trackList) {
    const tid = extractSpotifyId(row.uri);
    const tName =
      (typeof row.title === 'string' && row.title.trim()) ||
      (typeof row.name === 'string' && row.name.trim()) ||
      '';
    if (!tid || !tName) continue;
    const tSub = typeof row.subtitle === 'string' && row.subtitle.trim() ? row.subtitle.trim() : title;
    const previewUrl = safeHttpsUrl(
      (row.audioPreview as { url?: string } | undefined)?.url,
    );
    tracks.push({
      id: tid,
      kind: 'track',
      title: tName,
      subtitle: tSub,
      artworkUrl: coverUrl,
      externalUrl: spotifyEntityUrl('track', tid),
      previewUrl,
    });
  }

  return { playlist, tracks };
}

async function fetchSpotifyCatalog(
  region: string,
  query: string,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<MusicCatalogResponse> {
  if (query) {
    const data = await fetchSpotifyPathfinder(
      fetchImpl,
      SPOTIFY_OP_SEARCH_DESKTOP,
      {
        searchTerm: query,
        offset: 0,
        limit: 20,
        numberOfTopResults: 5,
        includeAudiobooks: false,
        includePreReleases: false,
        includeAlbumPreReleases: false,
        includeAuthors: false,
        includeEpisodeContentRatingsV2: false,
      },
      nowMs,
    );
    const parsed = parseSpotifySearchUnion(data.searchV2 as Record<string, unknown> | undefined);
    return {
      ok: true,
      provider: 'spotify',
      region,
      query,
      configured: true,
      artists: parsed.artists,
      albums: parsed.albums,
      playlists: parsed.playlists,
      tracks: parsed.tracks,
    };
  }

  // Prefetch once before running parallel Pathfinder requests so all share the same anonymous token.
  await getSpotifyAnonymousToken(fetchImpl, nowMs, false);

  const playlistIds = SPOTIFY_REGIONAL_PLAYLISTS[region] ?? SPOTIFY_DEFAULT_BROWSE_PLAYLISTS;
  const primaryId = playlistIds[0];
  const secondaryIds = playlistIds.slice(1, 6);
  const browseSeed = SPOTIFY_REGIONAL_BROWSE_SEED[region] ?? 'Top Hits Popular Artists';

  const [primaryRes, searchRes, ...secondaryRes] = await Promise.allSettled([
    fetchSpotifyPathfinder(
      fetchImpl,
      SPOTIFY_OP_FETCH_PLAYLIST,
      {
        uri: `spotify:playlist:${primaryId}`,
        offset: 0,
        limit: 25,
        enableWatchFeedEntrypoint: false,
      },
      nowMs,
    ),
    fetchSpotifyPathfinder(
      fetchImpl,
      SPOTIFY_OP_SEARCH_DESKTOP,
      {
        searchTerm: browseSeed,
        offset: 0,
        limit: 15,
        numberOfTopResults: 5,
        includeAudiobooks: false,
        includePreReleases: false,
        includeAlbumPreReleases: false,
        includeAuthors: false,
        includeEpisodeContentRatingsV2: false,
      },
      nowMs,
    ),
    ...secondaryIds.map((pid) =>
      fetchSpotifyPathfinder(
        fetchImpl,
        SPOTIFY_OP_FETCH_PLAYLIST,
        {
          uri: `spotify:playlist:${pid}`,
          offset: 0,
          limit: 1,
          enableWatchFeedEntrypoint: false,
        },
        nowMs,
      ),
    ),
  ]);

  let primaryParsed =
    primaryRes.status === 'fulfilled'
      ? parseSpotifyPlaylistUnion(
          primaryRes.value.playlistV2 as Record<string, unknown> | undefined,
          true,
        )
      : { playlist: null, tracks: [], albums: [] };

  const searchParsed =
    searchRes.status === 'fulfilled'
      ? parseSpotifySearchUnion(searchRes.value.searchV2 as Record<string, unknown> | undefined)
      : { artists: [], albums: [], playlists: [], tracks: [] };

  const secondaryPlaylists = secondaryRes
    .map((res) =>
      res.status === 'fulfilled'
        ? parseSpotifyPlaylistUnion(
            res.value.playlistV2 as Record<string, unknown> | undefined,
            false,
          ).playlist
        : null,
    )
    .filter((p): p is MusicEntity => p !== null);

  // Tier-2 embed fallback when Pathfinder playlist fetch fails (e.g. rotated persisted hash).
  if (primaryParsed.tracks.length === 0) {
    const embedFallback = await fetchSpotifyEmbedPlaylistFallback(fetchImpl, primaryId).catch(() => ({
      playlist: null,
      tracks: [],
    }));
    if (embedFallback.tracks.length > 0 || embedFallback.playlist) {
      primaryParsed = {
        playlist: primaryParsed.playlist ?? embedFallback.playlist,
        tracks: embedFallback.tracks,
        albums: primaryParsed.albums,
      };
    }
  }

  const playlists = dedupeMusicEntities(
    [
      ...(primaryParsed.playlist ? [primaryParsed.playlist] : []),
      ...secondaryPlaylists,
      ...searchParsed.playlists,
    ],
    20,
  );
  const tracks = dedupeMusicEntities([...primaryParsed.tracks, ...searchParsed.tracks], 25);
  const albums = dedupeMusicEntities([...searchParsed.albums, ...primaryParsed.albums], 20);
  const artists = dedupeMusicEntities(searchParsed.artists, 20);

  if (tracks.length === 0 && playlists.length === 0 && albums.length === 0 && artists.length === 0) {
    throw new Error('Could not reach Spotify public catalog.');
  }

  return {
    ok: true,
    provider: 'spotify',
    region,
    query: '',
    configured: true,
    artists,
    albums,
    playlists,
    tracks,
  };
}

export async function getMusicCatalog(
  env: Env,
  options: {
    provider: MusicProviderId;
    region?: string;
    query?: string;
    nowMs?: number;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<MusicCatalogResponse> {
  const provider = options.provider;
  const region = normalizeMusicRegion(options.region);
  const query = sanitizeMusicQuery(options.query);
  const nowMs = options.nowMs ?? Date.now();

  const cacheKey = `${provider}:${region}:${query.toLowerCase()}`;
  const hit = musicCache.get(cacheKey);
  if (hit && hit.expiresAt > nowMs) {
    return hit.value;
  }

  const result =
    provider === 'apple_music'
      ? await fetchAppleMusicCatalog(region, query, fetchImpl)
      : provider === 'spotify'
        ? await fetchSpotifyCatalog(region, query, nowMs, fetchImpl)
        : await fetchYouTubeMusicCatalog(region, query, env, fetchImpl);

  if (result.configured) {
    musicCache.delete(cacheKey);
    const ttl = query ? MUSIC_CACHE_TTL_SEARCH_MS : MUSIC_CACHE_TTL_CHARTS_MS;
    musicCache.set(cacheKey, { value: result, expiresAt: nowMs + ttl });
    while (musicCache.size > MUSIC_CACHE_MAX) {
      const oldest = musicCache.keys().next();
      if (oldest.done) break;
      musicCache.delete(oldest.value);
    }
  }

  return result;
}
