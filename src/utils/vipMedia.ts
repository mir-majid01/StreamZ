import type { MediaItem } from '@/src/types';

/**
 * The Player stack expects a TMDB-shaped MediaItem even when the source comes from
 * the VIP Vault. A deterministic numeric id keeps the player key stable per item
 * without sending anything to TMDB or recording it in watch history.
 */
export const syntheticVipMediaItem = (
  id: string,
  title: string,
  overview: string,
): MediaItem => ({
  id: Math.abs(id.split('').reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) | 0, 991)),
  title,
  overview,
  poster_path: null,
  backdrop_path: null,
  media_type: 'movie',
});

export const formatVipViews = (views: number | undefined): string => {
  if (!views || !Number.isFinite(views) || views <= 0) return '—';
  if (views >= 1_000_000_000) return `${(views / 1_000_000_000).toFixed(1)}B`;
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(1)}K`;
  return String(Math.round(views));
};

export const formatVipBytes = (bytes: number | undefined): string => {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
};

const VIDEO_EXTENSION_RE = /\.(mp4|mkv|mov|webm|m4v|avi|flv|ts|3gp)(\?|$)/i;

export const isDirectVideoUrl = (url: string | undefined): boolean =>
  Boolean(url && VIDEO_EXTENSION_RE.test(url));

export const vipEmptyStateText = (
  kind: 'favorites' | 'downloads',
  query: string,
  fallback: string,
): string => {
  const q = query.trim();
  if (!q) return fallback;
  const label = kind === 'favorites' ? 'favorites' : 'downloads';
  return `No ${label} matched your search "${q}". Clear the search to see everything.`;
};
