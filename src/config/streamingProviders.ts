import type { ImageSourcePropType } from 'react-native';

export type StreamingProviderId =
  | 'netflix'
  | 'prime_video'
  | 'apple_tv_plus'
  | 'disney_plus'
  | 'jiohotstar'
  | 'zee5'
  | 'sony_liv'
  | 'aha'
  | 'sun_nxt'
  | 'hoichoi'
  | 'manorama_max'
  | 'etv_win'
  | 'spotify'
  | 'youtube_music'
  | 'apple_music';

export type ProviderCategory = 'ott' | 'regional' | 'music';
export type ProviderSubCategory = 'international' | 'indian' | 'regional' | 'music';
export type ProviderFilterCategory = 'all' | ProviderCategory;

export interface StreamingProvider {
  id: StreamingProviderId;
  name: string;
  shortName: string;
  category: ProviderCategory;
  subCategory: ProviderSubCategory;
  categoryLabel: string;
  description: string;
  /** Authentic bundled dark-UI logo PNG (trimmed, transparent, aspect-preserved). */
  logoAsset: ImageSourcePropType;
  /** True when the logo artwork is a square rounded app tile rather than a horizontal wordmark. */
  isSquareIcon?: boolean;
  /** Normalized alias strings used to match TMDB `/watch/providers` entries dynamically. */
  tmdbAliases: readonly string[];
  /** Known baseline TMDB provider IDs (verified dynamically against live `/watch/providers` when online). */
  fallbackTmdbIds: readonly number[];
  /** Default TMDB watch_region for Indian/regional services when the user's region does not carry them. */
  defaultRegion?: string;
  /** Verified official HTTPS homepage. */
  externalUrl: string;
  /** True for video OTT platforms; false for music services (which use a separate Music experience). */
  supportsVideoCatalog: boolean;
  active: boolean;
  /** Home-row provider display priority (lower appears first). */
  sortOrder: number;
}

export const PROVIDER_FILTER_OPTIONS: readonly {
  key: ProviderFilterCategory;
  label: string;
}[] = [
  { key: 'all', label: 'All' },
  { key: 'ott', label: 'OTT' },
  { key: 'regional', label: 'Regional' },
  { key: 'music', label: 'Music' },
];

/**
 * Master streaming provider registry.
 * Order matches the curated discovery priority:
 * International OTT -> Indian OTT -> Regional OTT -> Music.
 */
export const STREAMING_PROVIDERS: readonly StreamingProvider[] = [
  {
    id: 'netflix',
    name: 'Netflix',
    shortName: 'Netflix',
    category: 'ott',
    subCategory: 'international',
    categoryLabel: 'International OTT',
    description: 'Global originals, acclaimed drama series, documentaries, and feature films.',
    logoAsset: require('../../assets/providers/netflix.png'),
    tmdbAliases: ['netflix', 'netflix standard with ads', 'netflix kids'],
    fallbackTmdbIds: [8, 1796],
    externalUrl: 'https://www.netflix.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 1,
  },
  {
    id: 'prime_video',
    name: 'Amazon Prime Video',
    shortName: 'Prime Video',
    category: 'ott',
    subCategory: 'international',
    categoryLabel: 'International OTT',
    description: 'Blockbuster movies, Amazon Originals, and regional Indian cinema.',
    logoAsset: require('../../assets/providers/prime_video.png'),
    tmdbAliases: ['amazon prime video', 'prime video', 'amazon prime video with ads'],
    fallbackTmdbIds: [9, 119, 2100],
    externalUrl: 'https://www.primevideo.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 2,
  },
  {
    id: 'apple_tv_plus',
    name: 'Apple TV+',
    shortName: 'Apple TV+',
    category: 'ott',
    subCategory: 'international',
    categoryLabel: 'International OTT',
    description: 'Prestige original series, sci-fi dramas, and award-winning feature films.',
    logoAsset: require('../../assets/providers/apple_tv_plus.png'),
    tmdbAliases: ['apple tv+', 'apple tv plus', 'apple tv'],
    fallbackTmdbIds: [350],
    externalUrl: 'https://tv.apple.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 3,
  },
  {
    id: 'disney_plus',
    name: 'Disney+',
    shortName: 'Disney+',
    category: 'ott',
    subCategory: 'international',
    categoryLabel: 'International OTT',
    description: 'Disney, Pixar, Marvel, Star Wars, and National Geographic releases.',
    logoAsset: require('../../assets/providers/disney_plus.png'),
    tmdbAliases: ['disney plus', 'disney+'],
    fallbackTmdbIds: [337],
    externalUrl: 'https://www.disneyplus.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 4,
  },
  {
    id: 'jiohotstar',
    name: 'JioHotstar',
    shortName: 'JioHotstar',
    category: 'ott',
    subCategory: 'indian',
    categoryLabel: 'Indian OTT',
    description: 'Indian originals, live entertainment, Star & HBO titles, and regional movies.',
    logoAsset: require('../../assets/providers/jiohotstar.png'),
    tmdbAliases: ['jiohotstar', 'jio hotstar', 'hotstar', 'disney plus hotstar', 'disney+ hotstar'],
    fallbackTmdbIds: [2336, 122],
    defaultRegion: 'IN',
    externalUrl: 'https://www.hotstar.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 5,
  },
  {
    id: 'zee5',
    name: 'ZEE5',
    shortName: 'ZEE5',
    category: 'ott',
    subCategory: 'indian',
    categoryLabel: 'Indian OTT',
    description: 'Hindi and multi-language Indian films, web series, and television dramas.',
    logoAsset: require('../../assets/providers/zee5.png'),
    tmdbAliases: ['zee5', 'zee 5'],
    fallbackTmdbIds: [232],
    defaultRegion: 'IN',
    externalUrl: 'https://www.zee5.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 6,
  },
  {
    id: 'sony_liv',
    name: 'Sony LIV',
    shortName: 'Sony LIV',
    category: 'ott',
    subCategory: 'indian',
    categoryLabel: 'Indian OTT',
    description: 'Acclaimed Indian originals, thrillers, reality shows, and Sony television.',
    logoAsset: require('../../assets/providers/sony_liv.png'),
    isSquareIcon: true,
    tmdbAliases: ['sony liv', 'sonyliv'],
    fallbackTmdbIds: [237],
    defaultRegion: 'IN',
    externalUrl: 'https://www.sonyliv.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 7,
  },
  {
    id: 'aha',
    name: 'aha',
    shortName: 'aha',
    category: 'ott',
    subCategory: 'indian',
    categoryLabel: 'Indian OTT',
    description: 'Telugu and Tamil original series, theatrical premieres, and entertainment.',
    logoAsset: require('../../assets/providers/aha.png'),
    tmdbAliases: ['aha', 'aha video'],
    fallbackTmdbIds: [532],
    defaultRegion: 'IN',
    externalUrl: 'https://www.aha.video/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 8,
  },
  {
    id: 'sun_nxt',
    name: 'Sun NXT',
    shortName: 'Sun NXT',
    category: 'ott',
    subCategory: 'indian',
    categoryLabel: 'Indian OTT',
    description: 'Tamil, Telugu, Malayalam, and Kannada movies, serials, and classics.',
    logoAsset: require('../../assets/providers/sun_nxt.png'),
    isSquareIcon: true,
    tmdbAliases: ['sun nxt', 'sunnxt'],
    fallbackTmdbIds: [309],
    defaultRegion: 'IN',
    externalUrl: 'https://www.sunnxt.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 9,
  },
  {
    id: 'hoichoi',
    name: 'Hoichoi',
    shortName: 'Hoichoi',
    category: 'regional',
    subCategory: 'regional',
    categoryLabel: 'Regional OTT',
    description: 'Bengali original series, thrillers, dramas, and cinema premieres.',
    logoAsset: require('../../assets/providers/hoichoi.png'),
    tmdbAliases: ['hoichoi'],
    fallbackTmdbIds: [315],
    defaultRegion: 'IN',
    externalUrl: 'https://www.hoichoi.tv/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 10,
  },
  {
    id: 'manorama_max',
    name: 'ManoramaMAX',
    shortName: 'ManoramaMAX',
    category: 'regional',
    subCategory: 'regional',
    categoryLabel: 'Regional OTT',
    description: 'Malayalam films, original web series, news, and Mazhavil Manorama shows.',
    logoAsset: require('../../assets/providers/manorama_max.png'),
    tmdbAliases: ['manoramamax', 'manorama max'],
    fallbackTmdbIds: [482, 613],
    defaultRegion: 'IN',
    externalUrl: 'https://www.manoramamax.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 11,
  },
  {
    id: 'etv_win',
    name: 'ETV Win',
    shortName: 'ETV Win',
    category: 'regional',
    subCategory: 'regional',
    categoryLabel: 'Regional OTT',
    description: 'Telugu originals, classic cinema, comedy series, and ETV shows.',
    logoAsset: require('../../assets/providers/etv_win.png'),
    isSquareIcon: true,
    tmdbAliases: ['etv win', 'etvwin'],
    fallbackTmdbIds: [],
    defaultRegion: 'IN',
    externalUrl: 'https://www.etvwin.com/',
    supportsVideoCatalog: true,
    active: true,
    sortOrder: 12,
  },
  {
    id: 'spotify',
    name: 'Spotify',
    shortName: 'Spotify',
    category: 'music',
    subCategory: 'music',
    categoryLabel: 'Music',
    description: 'Music streaming, artist discographies, curated playlists, and podcasts.',
    logoAsset: require('../../assets/providers/spotify.png'),
    tmdbAliases: ['spotify'],
    fallbackTmdbIds: [],
    externalUrl: 'https://open.spotify.com/',
    supportsVideoCatalog: false,
    active: true,
    sortOrder: 13,
  },
  {
    id: 'youtube_music',
    name: 'YouTube Music',
    shortName: 'YT Music',
    category: 'music',
    subCategory: 'music',
    categoryLabel: 'Music',
    description: 'Official albums, music videos, live performances, and personalized mixes.',
    logoAsset: require('../../assets/providers/youtube_music.png'),
    tmdbAliases: ['youtube music'],
    fallbackTmdbIds: [],
    externalUrl: 'https://music.youtube.com/',
    supportsVideoCatalog: false,
    active: true,
    sortOrder: 14,
  },
  {
    id: 'apple_music',
    name: 'Apple Music',
    shortName: 'Apple Music',
    category: 'music',
    subCategory: 'music',
    categoryLabel: 'Music',
    description: 'Spatial audio albums, curated editorial playlists, and live radio.',
    logoAsset: require('../../assets/providers/apple_music.png'),
    tmdbAliases: ['apple music'],
    fallbackTmdbIds: [],
    externalUrl: 'https://music.apple.com/',
    supportsVideoCatalog: false,
    active: true,
    sortOrder: 15,
  },
];

export const ACTIVE_STREAMING_PROVIDERS: readonly StreamingProvider[] =
  STREAMING_PROVIDERS.filter((p) => p.active).sort((a, b) => a.sortOrder - b.sortOrder);

const PROVIDER_BY_ID = new Map<string, StreamingProvider>(
  STREAMING_PROVIDERS.map((p) => [p.id, p]),
);

export type ProviderDestinationKind = 'video_catalog' | 'music_discovery';

export const getProviderById = (
  id: string | null | undefined,
): StreamingProvider | undefined => (id ? PROVIDER_BY_ID.get(id) : undefined);

/**
 * Single source of truth for routing a provider tile to the appropriate
 * discovery experience (`video_catalog` for OTT/Regional vs `music_discovery`
 * for Spotify, YouTube Music, and Apple Music).
 */
export const getProviderDestinationKind = (
  provider: Pick<StreamingProvider, 'category' | 'supportsVideoCatalog'>,
): ProviderDestinationKind =>
  provider.category === 'music' || !provider.supportsVideoCatalog
    ? 'music_discovery'
    : 'video_catalog';

export const getVideoProviders = (): StreamingProvider[] =>
  ACTIVE_STREAMING_PROVIDERS.filter((p) => p.supportsVideoCatalog);

export const getProvidersByCategory = (
  category: ProviderFilterCategory,
): StreamingProvider[] => {
  if (category === 'all') return [...ACTIVE_STREAMING_PROVIDERS];
  return ACTIVE_STREAMING_PROVIDERS.filter((p) => p.category === category);
};
