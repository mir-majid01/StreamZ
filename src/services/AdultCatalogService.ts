import { fetchVipCatalogConfig } from '@/src/firebase/vip/api';
import {
  looksLikePlaylist,
  parsePlaylist,
  type PlaylistSource,
} from '@/src/services/liveTv/playlistParser';

export interface VipStreamEntry {
  id: string;
  title: string;
  streamUrl: string;
  posterUrl?: string;
  category?: string;
  headers?: Record<string, string>;
  isLive: boolean;
}

export interface VipPlaylistFeed {
  configured: boolean;
  title: string;
  items: VipStreamEntry[];
}

const VIP_SOURCE: PlaylistSource = {
  id: 'vip-custom',
  label: 'VIP Streams',
  url: 'https://vip.local/playlist.m3u',
  homepage: '',
  license: 'private',
};

const safeHttpsUrl = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
};

/**
 * Parses either an M3U playlist (via the shared Live TV parser) or a JSON feed
 * (`[{ id?, title, streamUrl|url, posterUrl|poster?, category?, headers?, isLive? }]`)
 * returned from the admin-configured `vipConfig/catalog.playlistUrl`.
 */
export function parseVipPlaylistPayload(rawText: string): VipStreamEntry[] {
  const text = rawText.trim();
  if (!text) return [];

  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { items?: unknown }).items)
          ? (parsed as { items: unknown[] }).items
          : [];

      const entries: VipStreamEntry[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const row = list[i];
        if (!row || typeof row !== 'object') continue;
        const r = row as Record<string, unknown>;
        const streamUrl = safeHttpsUrl(r.streamUrl ?? r.url);
        const title = typeof r.title === 'string' ? r.title.trim() : '';
        if (!streamUrl || !title) continue;
        const posterUrl = safeHttpsUrl(r.posterUrl ?? r.poster ?? r.logo) ?? undefined;
        const category = typeof r.category === 'string' && r.category.trim() ? r.category.trim() : undefined;
        const headers =
          r.headers && typeof r.headers === 'object' && !Array.isArray(r.headers)
            ? Object.fromEntries(
                Object.entries(r.headers as Record<string, unknown>)
                  .filter(([, v]) => typeof v === 'string')
                  .map(([k, v]) => [k, String(v)]),
              )
            : undefined;
        entries.push({
          id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `vip-${i}`,
          title,
          streamUrl,
          posterUrl,
          category,
          headers,
          isLive: Boolean(r.isLive),
        });
      }
      return entries;
    } catch {
      /* fall through to M3U check */
    }
  }

  if (looksLikePlaylist(text)) {
    return parsePlaylist(text, VIP_SOURCE).map((entry) => ({
      id: entry.id,
      title: entry.name,
      streamUrl: entry.streamUrl,
      posterUrl: entry.logoUrl,
      category: entry.categories[0] ?? undefined,
      headers: entry.headers,
      isLive: !/\.(mp4|mkv|webm|mov)(\?|$)/i.test(entry.streamUrl),
    }));
  }

  return [];
}

export async function loadVipCustomFeed(): Promise<VipPlaylistFeed> {
  const cfg = await fetchVipCatalogConfig();
  if (!cfg.enabled || !cfg.playlistUrl) {
    return { configured: false, title: cfg.title, items: [] };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(cfg.playlistUrl, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Playlist responded HTTP ${res.status}`);
    }
    const text = await res.text();
    return {
      configured: true,
      title: cfg.title,
      items: parseVipPlaylistPayload(text),
    };
  } finally {
    clearTimeout(timer);
  }
}
