import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { CategoryQuery } from '@/src/services/categories';
import type {
  LiveChannel,
  LiveStream,
} from '@/src/services/DaddyLiveService';
import type { StreamingProviderId } from '@/src/config/streamingProviders';
import type { MangaChapter, MangaItem } from '@/src/services/MangaService';
import type { AdultVideoItem, VipStreamEntry } from '@/src/services/AdultCatalogService';
import type { VipDownloadEntry } from '@/src/services/VipDownloadService';
import type { VipExtraItem } from '@/src/services/VipExtraSourcesService';
import type { MediaItem } from '@/src/types';

export type VipDetailParams =
  | { source: 'catalog'; video: AdultVideoItem }
  | { source: 'stream'; stream: VipStreamEntry; sectionTitle?: string }
  | { source: 'download'; download: VipDownloadEntry }
  | { source: 'extra'; item: VipExtraItem };

export type DirectPlaybackIdentity = {
  itemId: number;
  mediaType: 'movie' | 'tv';
  season?: number | null;
  episode?: number | null;
};

export type DirectPlaybackFallback = {
  url: string;
  label: string;
  /** Container hint preserved from the resolver (`hls` or `mp4`). */
  kind?: 'hls' | 'mp4';
  /** Canonical item/episode identity pinned when the candidate was resolved. */
  itemId?: number;
  mediaType?: 'movie' | 'tv';
  season?: number | null;
  episode?: number | null;
};

export type RootStackParamList = {
  Splash: undefined;
  Login: undefined;
  /**
   * `reason: 'expired'` marks the renewal path: the screen is reached from the Blocked
   * verdict rather than from first-run activation, so its copy and its back affordance
   * describe renewing an account that already exists instead of unlocking a new one.
   */
  Subscription: { reason?: 'expired' } | undefined;
  Blocked: undefined;
  Maintenance: undefined;
  Main: undefined;
  Search: undefined;
  AiAssistant: undefined;
  Downloads: undefined;
  ExplorePlatforms: undefined;
  ProviderDetail: { providerId: StreamingProviderId };
  MangaHome: undefined;
  MangaDetail: { mangaId: string; initialManga?: MangaItem };
  MangaReader: {
    mangaId: string;
    mangaTitle: string;
    coverUrl?: string;
    chapterId: string;
    chapterLabel: string;
    chapters: MangaChapter[];
    chapterIndex: number;
  };
  Detail: { item: MediaItem; privateVault?: boolean; isAnime?: boolean };
  AdultVault: undefined;
  VipDetail: VipDetailParams;
  ViewMore: { title: string; query: CategoryQuery };
  AudioSettings: undefined;
  SubtitleSettings: undefined;
  ServerSettings: undefined;
  VideoQualitySettings: undefined;
  VideoAspectSettings: undefined;
  RegionSettings: undefined;
  PlaybackPerformance: undefined;
  Disclaimer: undefined;
  Credits: undefined;
  FinishedMovies: undefined;
  WatchHistory: undefined;
  MyList: undefined;
  JoinParty: { code?: string };
  LivePlayer: {
    channel: LiveChannel;
    stream?: LiveStream;
    privateVault?: boolean;
  };
  Player: {
    item: MediaItem;
    title: string;
    /** Optional fallback source used if server scraping fails. */
    videoUrl?: string;
    customHeaders?: Record<string, string>;
    directPlayback?: boolean;
    /** Ordered failover URLs for direct playback (e.g. VIP HLS -> MP4
     * renditions of the same video), tried when the primary errors or
     * stalls past the startup watchdog. Same headers as `customHeaders`. */
    directFallbacks?: DirectPlaybackFallback[];
    /** Container hint for the primary `videoUrl` in direct playback. */
    directPrimaryKind?: 'hls' | 'mp4';
    /** Canonical item/episode identity pinned when `videoUrl` was resolved. */
    directPrimaryIdentity?: DirectPlaybackIdentity;
    subtitle?: string;
    season?: number;
    episode?: number;
    resumeFrom?: number;
    /** When set, PlayerScreen plays a downloaded local source and skips the
     * WebViewScraper entirely (see DownloadService.getLocalSource). */
    localSourceId?: string;
    /** Explicit local-file flag for offline downloads launched outside
     * `DownloadService` (e.g. VIP offline vault files). */
    isLocalDownload?: boolean;
    /** When true, playback stays isolated from Watch History, Continue Watching, and resume. */
    privateVault?: boolean;
    /** When true, this item came from the anime or VIP hentai catalog and
     * audio-language mismatch should not trigger automatic source switching. */
    isAnime?: boolean;
    /** Continuous episode number across seasons (anime numbering fallback). */
    absoluteEpisode?: number;
    /** Per-season episode counts so Player can recompute absolute on switch. */
    seasonEpisodeCounts?: Array<{ season_number: number; episode_count?: number }>;
    /** Source the user hand-picked from the detail-screen source list; it
     * leads the resolution (explicit pick beats ranking) and auto-failover
     * still applies when it fails. */
    initialSourceId?: string;
  };
};

export type RootStackScreenProps<T extends keyof RootStackParamList> =
  NativeStackScreenProps<RootStackParamList, T>;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace ReactNavigation {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface RootParamList extends RootStackParamList {}
  }
}
