import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import { getExistingDownloadTasks } from '@kesha-antonov/react-native-background-downloader';
import type { ReactVideoSource } from 'react-native-video';
import { getTitle, type MediaItem } from '@/src/types';
import { originOf } from '@/src/utils/streamUrl';
import { downloadRetryDelayMs } from '@/src/utils/downloadRetry';
import {
  downloadFileRanged,
  probeRangeSupport,
  RANGED_MIN_FILE_BYTES,
} from '@/src/utils/rangedDownload';
import type { PlaybackServer } from '@/src/hooks/useServers';
import {
  WEBVIEW_USER_AGENT,
  type ServerResolver,
} from '@/src/services/playbackHeaders';
import { STREAMFLIX_PLAYBACK_HEADERS } from '@/src/services/StreamflixService';
import {
  buildLocalMasterPlaylist,
  fetchHlsMasterInfo,
  fetchMediaPlaylist,
  isPreferredVariant,
  rewriteMediaPlaylist,
  toAbsoluteFilePlaylist,
  type FetchedMediaPlaylist,
  type HlsAudioRendition,
  type Variant,
} from '@/src/utils/hlsVariants';
import { normalizeAudioLanguageCode } from '@/src/utils/audioTracks';
import {
  clearJobNotificationDedupe,
  computeDownloadPct,
  dismissJobNotification,
  ensureChannel as ensureNotifChannel,
  publishJobNotification,
} from './DownloadNotifier';
import {
  startNativeDownloadKeepAlive,
  stopNativeDownloadKeepAlive,
} from '@/src/utils/apkIntegrity';
import { serveLocalHls, stopLocalHlsServer } from './LocalDownloadServer';
import {
  isCompleteMediaSegment,
  isPlausibleDownload,
  looksLikeErrorBody,
  needsMoovTrailerCheck,
  validateIsoBmffTransfer,
  type DownloadedKind,
} from '@/src/utils/downloadIntegrity';
import { WyzieService } from './WyzieService';
import {
  downloadSourceFingerprint,
  extForUrl,
  sniffContainerExt,
} from '@/src/utils/downloadSource';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DownloadStatus =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed';

/** Local subtitle sidecar bundled with a completed download. */
export interface LocalDownloadedSubtitle {
  id: string;
  language: string;
  display: string;
  localUri: string;
  isHearingImpaired?: boolean;
}

export interface DownloadJob {
  id: string;
  item: MediaItem;
  season?: number;
  episode?: number;
  title: string;
  qualityHeight: number;
  qualityLabel: string;
  status: DownloadStatus;
  /** Kind of media on disk (drives which player source we return). */
  kind: 'hls' | 'file';
  /** Original resolved stream URL from the scraper. */
  streamUri?: string;
  /** HLS variant playlist we picked (if HLS). */
  variantUri?: string;
  /** Total segments to download (HLS). 1 for direct-file. */
  totalSegments: number;
  completedSegments: number;
  /**
   * Segment indices that have been successfully written to disk. Persisted
   * as an array (Sets don't round-trip through `JSON.stringify`). Used to
   * make segment completion idempotent — see `markSegmentComplete`.
   */
  completedSegmentIndices?: number[];
  bytesWritten: number;
  totalBytes: number;
  /** Absolute directory URI holding the download. */
  localDir: string;
  /** Local playable URI once the job completes. */
  localUri?: string;
  /**
   * ISO 639-1 language requested for offline captions at enqueue time.
   * Empty/undefined means no subtitle download was requested.
   */
  /** ISO 639-1 / label of the selected dubbed audio stream or rendition. */
  audioLanguage?: string;
  /** External HLS `#EXT-X-MEDIA:TYPE=AUDIO` URI selected for this job. */
  audioRenditionUri?: string;
  /** Human-readable name for the selected HLS audio rendition. */
  audioRenditionName?: string;
  /** Fingerprint of the encode/dub the on-disk segments belong to. */
  segmentSourceFingerprint?: string;
  subtitleLanguage?: string;
  /** Local subtitle files written next to the video (default language). */
  subtitles?: LocalDownloadedSubtitle[];
  headers: Record<string, string>;
  /** Server used to resolve this job — resume uses this, not the playback server. */
  serverId?: string;
  serverName?: string;
  /** Snapshot of the download server so resume can re-scrape without the global picker. */
  server?: PlaybackServer;
  /** IMDb id used for servers whose embed pattern needs `{imdbId}`. */
  imdbId?: string | null;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ResolveRequest {
  server: PlaybackServer;
  tmdbId: number;
  type: 'movie' | 'tv';
  season?: number;
  episode?: number;
  /** Raw show/movie title. */
  title?: string;
  imdbId?: string | null;
  /** True only for anime catalogue items; lets the Hindi provider resolve. */
  isAnime?: boolean;
}

export interface ResolvedStream {
  videoUrl: string;
  isWebM: boolean;
  headers?: Record<string, string>;
}

export type Resolver = (req: ResolveRequest) => Promise<ResolvedStream>;

export interface EnqueueOptions {
  /** Full server used for this download (not the global playback picker). */
  server: PlaybackServer;
  qualityHeight: number;
  qualityLabel: string;
  season?: number;
  episode?: number;
  /** Human-readable label for the job (e.g. "Movie" or "S1 E3 — Pilot"). */
  title: string;
  /**
   * Pre-resolved stream URL. When the caller already ran the WebViewScraper
   * (e.g. to fetch HLS variants for the quality sheet) it can pass the
   * resulting URL here so we skip the redundant second resolve.
   */
  streamUri?: string;
  /**
   * Stream container. Streamflix already knows this (`resolved.kind`); do
   * not infer `'file'` from an extensionless HLS URL. When omitted, we
   * fall back to `inferKind(streamUri)`.
   */
  kind?: 'hls' | 'file';
  /** Selected dub language label / ISO code for this download. */
  audioLanguage?: string;
  /** External HLS `#EXT-X-MEDIA:TYPE=AUDIO` playlist URI to bundle offline. */
  audioRenditionUri?: string;
  /** Human-readable rendition label for the bundled local master playlist. */
  audioRenditionName?: string;
  /**
   * ISO 639-1 code for the offline subtitle language to bundle (typically
   * the user's Settings default). Empty/undefined skips subtitle download.
   */
  subtitleLanguage?: string;
  imdbId?: string | null;
  /** Override request headers (e.g. Streamflix source Referer/Origin). */
  headers?: Record<string, string>;
  /** Display name for the Downloads list (may include Streamflix source). */
  serverName?: string;
}

// ---------------------------------------------------------------------------
// Constants / helpers
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'flick.downloads';
const SEGMENT_CONCURRENCY = 6;
const SEGMENT_RETRIES = 3;
const KEEPALIVE_SYNC_INTERVAL_MS = 450;
/**
 * Progress chunks arrive from six segment workers at once. The job map still
 * records every byte immediately (so totals never drift), but listeners, the
 * debounced persist, the keep-alive sync and the native notification are
 * coalesced to this cadence. Four UI ticks a second is smooth for a percentage
 * readout and stops a background download from re-rendering the app hundreds of
 * times a second.
 */
const PROGRESS_UPDATE_INTERVAL_MS = 250;

const TAG = '[DownloadService]';
// eslint-disable-next-line no-console
const log = (...args: unknown[]) => console.log(TAG, ...args);

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const pad = (n: number, width = 5) => n.toString().padStart(width, '0');

const inferKind = (url: string): 'hls' | 'file' => {
  if (/\.m3u8/i.test(url) || /[?&]type=m3u8\b/i.test(url)) return 'hls';
  return 'file';
};

const assertPlausibleDownload = async (
  destFile: File,
  kind: DownloadedKind,
): Promise<void> => {
  const bytes = await destFile.bytes();
  if (isPlausibleDownload(bytes, kind)) return;
  throw new Error(
    `Downloaded ${kind} looks like an error page (${bytes.length} bytes)`,
  );
};

/**
 * Strict check applied to a downloaded media segment before it is promoted
 * from `*.part` onto its final path.
 */
const assertPlausibleSegment = async (
  partFile: File,
  idx: number,
): Promise<void> => {
  const bytes = await partFile.bytes();
  if (looksLikeErrorBody(bytes)) {
    throw new Error(`Segment ${idx} looks like an error page (${bytes.length} bytes)`);
  }
  if (!isCompleteMediaSegment(bytes)) {
    throw new Error(
      `Segment ${idx} is not a complete media segment (${bytes.length} bytes)`,
    );
  }
};

const IOS_UNSUPPORTED_EXTS = new Set(['webm', 'mkv', 'avi']);

/**
 * Audio language as it appears in a job id: `hi`/`hin`/`Hindi` all become
 * `hi`, so the same dub requested under different labels de-dupes to one
 * job. Languages `normalizeAudioLanguageCode` does not know keep a
 * sanitized form of their label instead of collapsing to '' — otherwise a
 * Bengali and a Punjabi download would share an id. Empty/und/default/
 * original means "no language chosen" and yields '', which keeps the id
 * byte-identical to the pre-language format.
 */
const audioLanguageForJobId = (raw?: string | null): string => {
  const normalized = normalizeAudioLanguageCode(raw);
  if (normalized) return normalized;
  const cleaned = (raw ?? '').trim().toLowerCase();
  if (
    !cleaned ||
    cleaned === 'und' ||
    cleaned === 'unknown' ||
    cleaned === 'default' ||
    cleaned === 'original'
  ) {
    return '';
  }
  return cleaned
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/, '');
};

/**
 * Identity of a download job. The audio language is part of it: a Hindi and
 * an English download of the same title at the same quality are different
 * files, and without the language in the id the second enqueue de-duped
 * onto the first job and silently returned the wrong dub. Jobs persisted
 * by older builds have no `-a<lang>` suffix; `enqueue` still recognises
 * those (see there), and a job with no language chosen keeps the old id.
 */
export const jobIdFor = (
  item: Pick<MediaItem, 'id' | 'media_type'>,
  season: number | undefined,
  episode: number | undefined,
  qualityHeight: number,
  audioLanguage?: string,
): string => {
  const media = item.media_type ?? 'movie';
  const suffix =
    season != null && episode != null ? `-s${season}e${episode}` : '';
  const language = audioLanguageForJobId(audioLanguage);
  const languageSuffix = language ? `-a${language}` : '';
  return `${media}-${item.id}${suffix}-q${qualityHeight}${languageSuffix}`;
};

const buildHeaders = (
  serverUrl: string,
  resolver?: ServerResolver,
): Record<string, string> =>
  resolver === 'streamflix'
    ? { ...STREAMFLIX_PLAYBACK_HEADERS }
    : resolver === 'flixquest'
      ? {}
      : {
          Referer: `${serverUrl}/`,
          Origin: originOf(serverUrl),
          // Webview-resolver media hosts reject a UA-less download request even
          // though the WebView (same UA) played them — see playbackHeaders.
          'User-Agent': WEBVIEW_USER_AGENT,
        };

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

type Listener = (jobs: DownloadJob[]) => void;

class DownloadServiceImpl {
  private jobs: Map<string, DownloadJob> = new Map();
  private listeners = new Set<Listener>();
  private resolver: Resolver | null = null;
  private hydrated = false;
  /** In-flight `expo-file-system` fetch controllers per job. `pause()` /
   *  `cancel()` abort every entry so file and segment downloads stop. */
  private abortControllers = new Map<string, Set<AbortController>>();
  /** Cancellation flags per job. */
  private cancelled = new Set<string>();
  private keepAliveActive = false;
  private lastKeepAliveSyncAt = 0;
  /** Pending trailing flush for a coalesced progress burst, keyed by job id. */
  private progressFlushTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private lastProgressFlushAt = new Map<string, number>();

  // -------------------------------------------------------------------------
  // Bootstrap / persistence
  // -------------------------------------------------------------------------

  async hydrate(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;

    // Notifee channel (Android). Idempotent — safe to call every hydrate.
    try {
      await ensureNotifChannel();
    } catch (e) {
      log('ensureNotifChannel failed', e);
    }

    // Load persisted jobs.
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as DownloadJob[];
        for (const job of parsed) {
          // Any job that was mid-flight when the app died gets marked paused
          // so the user can decide whether to resume it.
          if (
            job.status === 'downloading' ||
            job.status === 'resolving' ||
            job.status === 'queued'
          ) {
            job.status = 'paused';
          }
          // Backfill for jobs persisted before we tracked segment indices.
          if (!job.completedSegmentIndices) {
            job.completedSegmentIndices = [];
          }
          this.jobs.set(job.id, job);
        }
      }
    } catch (e) {
      log('hydrate: failed to load jobs', e);
    }

    // Cancel leftover UIDT tasks from older builds that still used the
    // background-downloader library. New jobs use `File.downloadFileAsync`.
    try {
      const existing = await getExistingDownloadTasks();
      for (const task of existing) {
        try {
          await task.stop();
        } catch {
          /* noop */
        }
      }
    } catch (e) {
      log('getExistingDownloadTasks failed', e);
    }

    this.emit();
  }

  setResolver(resolver: Resolver | null): void {
    this.resolver = resolver;
  }

  /**
   * Run the currently-registered resolver directly. Used by the DetailScreen
   * to peek at the stream URL so we can fetch HLS variants for the quality
   * sheet before we actually enqueue a job.
   */
  async resolveStream(req: ResolveRequest): Promise<ResolvedStream> {
    if (!this.resolver) throw new Error('Resolver not ready');
    return this.resolver(req);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    // Emit current snapshot immediately.
    listener(this.snapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): DownloadJob[] {
    // Order by `createdAt` (set once at enqueue, never mutated) so the
    // Downloads list stays stable while jobs progress. `updatedAt` was
    // bumped on every progress delta, which made rows jump around as
    // bytes landed.
    return Array.from(this.jobs.values()).sort(
      (a, b) => b.createdAt - a.createdAt,
    );
  }

  getJob(id: string): DownloadJob | undefined {
    return this.jobs.get(id);
  }

  getJobFor(
    item: Pick<MediaItem, 'id' | 'media_type'>,
    season?: number,
    episode?: number,
    audioLanguage?: string,
  ): DownloadJob | undefined {
    const media = item.media_type ?? 'movie';
    // When a language is named, only a job for that dub matches — a job
    // with no recorded language is not evidence of Hindi. Callers that do
    // not pass a language keep the old any-language behaviour.
    const wantedLanguage = audioLanguageForJobId(audioLanguage);
    for (const j of this.jobs.values()) {
      if (
        (j.item.media_type ?? 'movie') === media &&
        j.item.id === item.id &&
        j.season === season &&
        j.episode === episode &&
        (!wantedLanguage ||
          audioLanguageForJobId(j.audioLanguage) === wantedLanguage)
      ) {
        return j;
      }
    }
    return undefined;
  }

  getLocalSource(id: string): ReactVideoSource | null {
    const job = this.jobs.get(id);
    if (!job || job.status !== 'completed' || !job.localUri) return null;
    return {
      uri: job.localUri,
      isNetwork: false,
      type: job.kind === 'hls' ? 'm3u8' : undefined,
      textTracksAllowChunklessPreparation: false,
    };
  }

  /**
   * Ready a completed job for `<Video>`. On iOS, HLS is served over a
   * loopback HTTP server because AVPlayer will not play `file://` playlists.
   * Android rewrites relative segment/key paths to absolute `file://` URIs
   * so ExoPlayer's FileDataSource can decrypt AES-128.
   */
  async prepareLocalPlayback(id: string): Promise<ReactVideoSource | null> {
    const base = this.getLocalSource(id);
    if (!base) return null;
    const job = this.jobs.get(id);
    if (!job) return null;
    if (Platform.OS === 'ios' && job.kind === 'hls') {
      try {
        const origin = await serveLocalHls(job.localDir);
        return {
          uri: `${origin.replace(/\/$/, '')}/local.m3u8`,
          isNetwork: true,
          type: 'm3u8',
          textTracksAllowChunklessPreparation: false,
        };
      } catch (e) {
        log('prepareLocalPlayback: loopback server failed', e);
        return null;
      }
    }
    if (Platform.OS === 'android' && job.kind === 'hls' && job.localUri) {
      try {
        const playlist = new File(job.localUri);
        let text = await playlist.text();
        if (text.includes('#EXT-X-STREAM-INF:')) {
          const childNames = new Set<string>();
          const matches = text.match(/\b[a-z0-9_-]+\.m3u8\b/gi) ?? [];
          for (const m of matches) {
            if (m !== 'local.m3u8') childNames.add(m);
          }
          for (const childName of childNames) {
            const childFile = new File(job.localDir, childName);
            if (!childFile.exists) continue;
            const childText = await childFile.text();
            const childAbs = toAbsoluteFilePlaylist(childText, childFile.uri);
            const playableChildName = childName.replace(/\.m3u8$/i, '.file.m3u8');
            const playableChild = new File(job.localDir, playableChildName);
            if (playableChild.exists) playableChild.delete();
            playableChild.create();
            playableChild.write(childAbs);
            text = text.split(childName).join(playableChildName);
          }
        }
        const absolute = toAbsoluteFilePlaylist(text, job.localUri);
        const playable = new File(job.localDir, 'local.file.m3u8');
        if (playable.exists) playable.delete();
        playable.create();
        playable.write(absolute);
        return {
          uri: playable.uri,
          isNetwork: false,
          type: 'm3u8',
          textTracksAllowChunklessPreparation: false,
        };
      } catch (e) {
        log('prepareLocalPlayback: absolute playlist rewrite failed', e);
        return {
          ...base,
          textTracksAllowChunklessPreparation: false,
        };
      }
    }
    return {
      ...base,
      textTracksAllowChunklessPreparation: false,
    };
  }

  async stopLocalPlayback(): Promise<void> {
    await stopLocalHlsServer();
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  async enqueue(item: MediaItem, opts: EnqueueOptions): Promise<DownloadJob> {
    await this.hydrate();
    if (!this.resolver) {
      throw new Error(
        'DownloadService has no resolver. Mount <DownloadResolverHost /> at the app root.',
      );
    }

    const id = jobIdFor(
      item,
      opts.season,
      opts.episode,
      opts.qualityHeight,
      opts.audioLanguage,
    );
    const kind =
      opts.kind ?? (opts.streamUri ? inferKind(opts.streamUri) : 'hls');

    // Backward compat: jobs persisted before the language entered the id
    // sit under the language-less id. If that job is for the same dub being
    // requested now, it *is* this download — adopt it (keeping its id and
    // on-disk directory) instead of starting a duplicate. A legacy job for
    // a different (or unrecorded) language is not adopted.
    const legacyId = jobIdFor(
      item,
      opts.season,
      opts.episode,
      opts.qualityHeight,
    );
    const legacyJob = legacyId !== id ? this.jobs.get(legacyId) : undefined;
    const existing =
      this.jobs.get(id) ??
      (legacyJob &&
      audioLanguageForJobId(legacyJob.audioLanguage) ===
        audioLanguageForJobId(opts.audioLanguage)
        ? legacyJob
        : undefined);

    // Restart a hung queued / paused / failed job instead of returning it
    // forever. In-flight and completed jobs still de-dupe.
    if (existing) {
      const existingId = existing.id;
      if (
        existing.status === 'queued' ||
        existing.status === 'paused' ||
        existing.status === 'failed'
      ) {
        this.cancelled.delete(existingId);
        this.updateJob(existingId, {
          streamUri: opts.streamUri ?? existing.streamUri,
          kind,
          headers: opts.headers ?? existing.headers,
          serverName: opts.serverName ?? existing.serverName,
          server: opts.server,
          serverId: opts.server.id,
          audioLanguage: opts.audioLanguage?.trim() || existing.audioLanguage,
          audioRenditionUri: opts.audioRenditionUri ?? existing.audioRenditionUri,
          audioRenditionName:
            opts.audioRenditionName ?? existing.audioRenditionName,
          subtitleLanguage:
            opts.subtitleLanguage?.trim() || existing.subtitleLanguage,
          error: undefined,
          status: 'queued',
        });
        void this.process(existingId, opts).catch((e) => {
          log('unhandled process error for', existingId, e);
        });
        return this.jobs.get(existingId)!;
      }
      return existing;
    }

    const localDir = `${Paths.document.uri}downloads/${id}`;
    try {
      new Directory(localDir).create({ intermediates: true });
    } catch {
      /* directory already exists */
    }

    const now = Date.now();
    const job: DownloadJob = {
      id,
      item,
      season: opts.season,
      episode: opts.episode,
      title: opts.title,
      qualityHeight: opts.qualityHeight,
      qualityLabel: opts.qualityLabel,
      status: 'queued',
      kind,
      streamUri: opts.streamUri,
      totalSegments: 0,
      completedSegments: 0,
      completedSegmentIndices: [],
      bytesWritten: 0,
      totalBytes: 0,
      localDir,
      audioLanguage: opts.audioLanguage?.trim() || undefined,
      audioRenditionUri: opts.audioRenditionUri,
      audioRenditionName: opts.audioRenditionName,
      subtitleLanguage: opts.subtitleLanguage?.trim() || undefined,
      headers: opts.headers ?? buildHeaders(opts.server.url, opts.server.resolver),
      serverId: opts.server.id,
      serverName: opts.serverName ?? opts.server.name,
      server: opts.server,
      imdbId: opts.imdbId,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(id, job);
    clearJobNotificationDedupe(id);
    this.persist();
    this.emit();
    void this.syncBackgroundKeepAlive(true);

    // Kick off pipeline async — do not block the caller. A rejection here means
    // downloadHls/downloadSingleFile threw before setting their own terminal
    // status; without this the job would sit at "downloading" forever with no
    // explanation. Fail it loudly so the UI shows why.
    void this.process(id, opts).catch((e) => {
      log('unhandled process error for', id, e);
      const message = e instanceof Error ? e.message : String(e);
      this.updateJob(id, { status: 'failed', error: message });
    });

    return job;
  }

  async pause(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;
    if (job.status !== 'downloading' && job.status !== 'resolving') return;
    this.cancelled.add(id);
    const aborts = this.abortControllers.get(id);
    if (aborts) {
      for (const ctrl of aborts) {
        try {
          ctrl.abort();
        } catch {
          /* already aborted */
        }
      }
      aborts.clear();
    }
    this.updateJob(id, { status: 'paused' });
  }

  async resume(id: string, server?: PlaybackServer): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;
    if (
      job.status !== 'paused' &&
      job.status !== 'failed' &&
      job.status !== 'queued'
    ) {
      return;
    }
    this.cancelled.delete(id);
    clearJobNotificationDedupe(id);
    this.updateJob(id, { status: 'queued', error: undefined });
    void this.syncBackgroundKeepAlive(true);
    const resolvedServer =
      server ??
      job.server ??
      ({
        id: job.serverId ?? '',
        name: job.serverName ?? '',
        url: this.serverUrlFromHeaders(job.headers),
      } satisfies PlaybackServer);
    if (server) {
      this.updateJob(id, {
        server,
        serverId: server.id,
        serverName: server.name,
        headers: buildHeaders(server.url, server.resolver),
      });
    }
    const latest = this.jobs.get(id) ?? job;
    void this.process(id, {
      server: resolvedServer,
      qualityHeight: latest.qualityHeight,
      qualityLabel: latest.qualityLabel,
      season: latest.season,
      episode: latest.episode,
      title: latest.title,
      streamUri: latest.streamUri,
      kind: latest.kind,
      subtitleLanguage: latest.subtitleLanguage,
      imdbId: latest.imdbId,
      headers: latest.headers,
    }).catch((e) => log('resume: process failed', e));
  }

  async cancel(id: string): Promise<void> {
    this.cancelled.add(id);
    const job = this.jobs.get(id);
    if (!job) return;
    await this.remove(id);
  }

  async remove(id: string): Promise<void> {
    this.cancelled.add(id);
    const job = this.jobs.get(id);
    if (!job) return;
    const aborts = this.abortControllers.get(id);
    if (aborts) {
      for (const ctrl of aborts) {
        try {
          ctrl.abort();
        } catch {
          /* noop */
        }
      }
      this.abortControllers.delete(id);
    }
    try {
      const dir = new Directory(job.localDir);
      if (dir.exists) dir.delete();
    } catch (e) {
      log('remove: failed to delete dir', e);
    }
    this.clearProgressFlush(id);
    this.lastProgressFlushAt.delete(id);
    this.jobs.delete(id);
    this.persist();
    void this.syncBackgroundKeepAlive(true);
    void dismissJobNotification(id);
    this.emit();
  }

  // -------------------------------------------------------------------------
  // Pipeline
  // -------------------------------------------------------------------------

  private async process(
    id: string,
    opts: EnqueueOptions,
  ): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;

    // 1) Resolve stream URL if we haven't yet.
    let streamUri = job.streamUri;
    if (!streamUri) {
      this.updateJob(id, { status: 'resolving' });
      try {
        const resolved = await this.resolver!({
          server: opts.server,
          tmdbId: job.item.id,
          type: job.item.media_type === 'tv' ? 'tv' : 'movie',
          season: job.season,
          episode: job.episode,
          title: getTitle(job.item),
          imdbId: opts.imdbId ?? job.imdbId,
        });
        streamUri = resolved.videoUrl;
        this.updateJob(id, {
          streamUri,
          kind: opts.kind ?? inferKind(streamUri),
          headers: resolved.headers
            ? { ...job.headers, ...resolved.headers }
            : job.headers,
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        this.updateJob(id, { status: 'failed', error: message });
        return;
      }
    }

    if (this.cancelled.has(id)) return;

    // Leave Queued as soon as we have a URL — playlist fetch used to keep
    // the UI on "Preparing download…" until the first segment started.
    this.updateJob(id, { status: 'downloading' });

    // 2) Branch: HLS multi-segment, or single-file.
    const kind = opts.kind ?? this.jobs.get(id)?.kind ?? inferKind(streamUri);
    if (kind === 'file') {
      await this.downloadSingleFile(id, streamUri, opts.qualityLabel);
    } else {
      await this.downloadHls(id, streamUri, opts.qualityHeight);
    }

    // 3) Soft-fail subtitle sidecar — video is already playable offline even
    // if Wyzie is unreachable or has no track for the requested language.
    const after = this.jobs.get(id);
    if (after?.status === 'completed') {
      const lang = opts.subtitleLanguage?.trim() || after.subtitleLanguage;
      if (lang) {
        await this.downloadDefaultSubtitle(id, lang);
      }
    }
  }

  /**
   * Fetch the user's preferred Wyzie language and write it next to the video
   * as `subs/{lang}.srt`. Never fails the job — offline video still works
   * without captions.
   */
  private async downloadDefaultSubtitle(
    id: string,
    language: string,
  ): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;

    try {
      // Prefer WebVTT so offline native sidecars work on iOS (VTT-only) and
      // Android; our cue parser also accepts VTT for App captions mode.
      const results = await WyzieService.searchSubtitles({
        tmdbId: job.item.id,
        season: job.season,
        episode: job.episode,
        language,
        format: 'vtt',
      });
      if (!results.length) {
        log('no Wyzie tracks for', id, language);
        return;
      }
      const track =
        results.find((r) => !r.isHearingImpaired) ?? results[0];

      const text = await WyzieService.fetchSubtitleText(track.url);
      const subsDirUri = `${job.localDir}/subs`;
      try {
        new Directory(subsDirUri).create({ intermediates: true });
      } catch {
        /* exists */
      }

      const fileName = `${language}.vtt`;
      const dest = new File(subsDirUri, fileName);
      if (dest.exists) dest.delete();
      dest.create();
      dest.write(text);

      const entry: LocalDownloadedSubtitle = {
        id: track.id,
        language: track.language || language,
        display: track.display,
        localUri: dest.uri,
        isHearingImpaired: track.isHearingImpaired,
      };
      this.updateJob(id, { subtitles: [entry] });
      log('wrote offline subtitle', id, dest.uri);
    } catch (e) {
      log('subtitle download soft-failed for', id, e);
    }
  }

  private async downloadSingleFile(
    id: string,
    url: string,
    _label: string,
  ): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;

    this.updateJob(id, {
      status: 'downloading',
      totalSegments: 1,
      completedSegments: 0,
      bytesWritten: 0,
      totalBytes: 0,
    });

    const ext = extForUrl(url, 'file');
    if (Platform.OS === 'ios' && IOS_UNSUPPORTED_EXTS.has(ext)) {
      this.updateJob(id, {
        status: 'failed',
        error: `${ext.toUpperCase()} cannot be played offline on iOS`,
      });
      return;
    }
    const destUri = `${job.localDir}/video.${ext}`;
    const destFile = new File(destUri);
    // Same staging rule as segments: a failed transfer must never leave a
    // partial body at the final path, where a resume would trust it.
    const partFile = new File(`${destUri}.part`);
    for (const f of [destFile, partFile]) {
      try {
        if (f.exists) f.delete();
      } catch {
        /* noop */
      }
    }

    let lastError = '';
    // The byte total the server advertised (via onProgress). Used after the
    // transfer to catch a truncated body that `assertPlausibleDownload`'s size
    // floor alone would wave through as "complete".
    let reportedTotal = 0;
    for (let attempt = 1; attempt <= SEGMENT_RETRIES; attempt++) {
      reportedTotal = 0;
      if (this.cancelled.has(id)) return;
      const controller = new AbortController();
      this.trackAbort(id, controller);
      try {
        // Big direct files go through parallel range requests when the host
        // honours them (signed R2, workers.dev and cdn fronts overwhelmingly
        // do): one connection's throughput is the old ceiling, and a failure
        // at 90% restarted from zero. Small files, or hosts that answer a
        // range probe with 200, keep the plain single-stream path.
        const probe = await probeRangeSupport(url, job.headers, controller.signal);
        if (probe.supported && probe.totalSize >= RANGED_MIN_FILE_BYTES) {
          reportedTotal = probe.totalSize;
          this.updateJob(id, { totalBytes: probe.totalSize });
          await downloadFileRanged(url, partFile, {
            headers: job.headers,
            totalSize: probe.totalSize,
            signal: controller.signal,
            onProgress: (bytes, total) => {
              if (this.cancelled.has(id)) return;
              this.updateJob(id, { bytesWritten: bytes, totalBytes: total });
            },
          });
        } else {
          await File.downloadFileAsync(url, partFile, {
            headers: job.headers,
            idempotent: true,
            signal: controller.signal,
            onProgress: ({ bytesWritten, totalBytes }) => {
              if (this.cancelled.has(id)) return;
              if (totalBytes > 0) reportedTotal = totalBytes;
              this.updateJob(id, {
                bytesWritten,
                totalBytes: totalBytes > 0 ? totalBytes : undefined,
              });
            },
          });
        }
        await assertPlausibleDownload(partFile, 'file');
        // Container sniff on a bounded head read: an error page or wrong
        // content must not complete as a movie. (assertPlausibleDownload
        // reads the whole file; head slice keeps this cheap.)
        let sniffed: string | null = null;
        try {
          const head = new Uint8Array(
            await partFile.slice(0, 8192).arrayBuffer(),
          );
          sniffed = sniffContainerExt(head);
          if (!sniffed) {
            throw new Error('Downloaded file is not a recognised media container');
          }
          if (Platform.OS === 'ios' && IOS_UNSUPPORTED_EXTS.has(sniffed)) {
            throw new Error(
              `${sniffed.toUpperCase()} cannot be played offline on iOS`,
            );
          }
        } catch (e) {
          if (e instanceof Error && /container|iOS/.test(e.message)) throw e;
          // Slice unsupported on this platform build: size checks below
          // still apply; do not fail a good download for a probe error.
        }
        // Batch15: trailer integrity on bounded head+tail windows — a body cut
        // before the moov atom passes the head sniff and the size floor, then
        // fails (or plays corruption) in the offline player. Never read the
        // whole file here: a 2 GB movie cannot go through JS memory.
        try {
          if (sniffed && needsMoovTrailerCheck(sniffed)) {
            const size = partFile.size ?? 0;
            const head = new Uint8Array(
              await partFile.slice(0, Math.min(8192, size)).arrayBuffer(),
            );
            const tail = new Uint8Array(
              await partFile.slice(Math.max(0, size - 16384), size).arrayBuffer(),
            );
            if (!validateIsoBmffTransfer(head, tail)) {
              throw new Error(
                `Incomplete download (missing video header/trailer)`,
              );
            }
          }
        } catch (e) {
          if (
            e instanceof Error &&
            /Incomplete download \(missing/.test(e.message)
          ) {
            throw e;
          }
          // slice unsupported on this platform: the reportedTotal check below
          // still catches the common truncation case.
        }
        // Server told us how big the file is; anything smaller is a
        // truncated transfer (the old 95% rule waved through a missing
        // trailing moov). Larger stays allowed (gzip-encoded bodies).
        if (
          reportedTotal > 0 &&
          partFile.size != null &&
          partFile.size < reportedTotal
        ) {
          throw new Error(
            `Incomplete download (${partFile.size} of ${reportedTotal} bytes)`,
          );
        }
        try {
          if (destFile.exists) destFile.delete();
        } catch {
          /* noop */
        }
        partFile.move(destFile);
        this.updateJob(id, {
          status: 'completed',
          completedSegments: 1,
          localUri: destUri,
        });
        return;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        try {
          if (partFile.exists) partFile.delete();
        } catch {
          /* noop */
        }
        log(
          'single-file download failed',
          `attempt ${attempt}/${SEGMENT_RETRIES}`,
          e,
        );
        if (this.cancelled.has(id)) return;
        if (attempt < SEGMENT_RETRIES) await sleep(downloadRetryDelayMs(attempt));
      } finally {
        this.untrackAbort(id, controller);
      }
    }

    if (this.cancelled.has(id)) return;
    this.updateJob(id, {
      status: 'failed',
      error: lastError || 'Download failed',
    });
  }

  private async downloadHls(
    id: string,
    masterUri: string,
    qualityHeight: number,
  ): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;

    // 1) Fetch master playlist and pick variant + optional demuxed audio track.
    let variantUri = masterUri;
    let chosenVariant: Variant | null = null;
    let chosenAudio: HlsAudioRendition | null = null;
    try {
      const masterInfo = await fetchHlsMasterInfo(masterUri, job.headers);
      if (masterInfo.variants.length) {
        chosenVariant = pickClosest(masterInfo.variants, qualityHeight);
        if (chosenVariant) variantUri = chosenVariant.uri;
      }
      if (job.audioRenditionUri) {
        chosenAudio =
          masterInfo.audioRenditions.find(
            (r) => r.uri === job.audioRenditionUri,
          ) ?? {
            groupId: chosenVariant?.audioGroupId ?? 'aud',
            name: job.audioRenditionName ?? job.audioLanguage ?? 'Audio',
            language: job.audioLanguage,
            uri: job.audioRenditionUri,
            isDefault: true,
            autoselect: true,
          };
      } else if (
        masterInfo.audioRenditions.length > 0 &&
        (chosenVariant?.audioGroupId ||
          masterInfo.audioRenditions.some((r) => Boolean(r.uri)))
      ) {
        const pool = masterInfo.audioRenditions.filter(
          (r) =>
            Boolean(r.uri) &&
            (!chosenVariant?.audioGroupId ||
              r.groupId === chosenVariant.audioGroupId),
        );
        const prefNorm = normalizeAudioLanguageCode(job.audioLanguage);
        chosenAudio =
          (prefNorm
            ? pool.find(
                (r) =>
                  normalizeAudioLanguageCode(r.language) === prefNorm ||
                  normalizeAudioLanguageCode(r.name) === prefNorm,
              )
            : undefined) ??
          pool.find((r) => r.isDefault) ??
          pool[0] ??
          null;
      }
    } catch (e) {
      log('fetchHlsMasterInfo failed', e);
    }
    if (this.cancelled.has(id)) return;
    this.updateJob(id, { variantUri });

    // 2) Fetch video media playlist (and demuxed audio media playlist if any).
    const media = await fetchMediaPlaylist(variantUri, job.headers);
    if (!media.segments.length) {
      this.updateJob(id, {
        status: 'failed',
        error: 'No segments in playlist',
      });
      return;
    }

    let audioMedia: FetchedMediaPlaylist | null = null;
    if (chosenAudio?.uri && chosenAudio.uri !== variantUri) {
      const fetchedAudio = await fetchMediaPlaylist(
        chosenAudio.uri,
        job.headers,
      );
      if (fetchedAudio.segments.length > 0) {
        audioMedia = fetchedAudio;
      }
    }

    const allKeys = [...media.keys, ...(audioMedia?.keys ?? [])];
    const unsupported = allKeys.find((k) => {
      const method = k.method.toUpperCase();
      return method !== 'AES-128' && method !== 'NONE';
    });
    if (unsupported) {
      this.updateJob(id, {
        status: 'failed',
        error: `HLS encryption ${unsupported.method} cannot be played offline`,
      });
      return;
    }

    // 3) Source-identity gate: on-disk segments are positional files.
    // If this pass resolved a different encode/dub than the partial on
    // disk, reusing them splices two streams into one corrupt file.
    // Mismatch (or legacy partial with no provenance) purges segments.
    const segmentsDirUri = `${job.localDir}/segments`;
    const fingerprint = downloadSourceFingerprint({
      qualityHeight,
      audioLanguage: job.audioLanguage,
      variant: chosenVariant,
      audio: chosenAudio,
      video: media,
      audioPlaylist: audioMedia,
    });
    const markerFile = new File(`${segmentsDirUri}/.source-fingerprint`);
    let storedFingerprint: string | null = null;
    try {
      if (markerFile.exists) storedFingerprint = (await markerFile.text()).trim();
    } catch {
      storedFingerprint = null;
    }
    storedFingerprint = storedFingerprint || job.segmentSourceFingerprint || null;
    let existingSegmentFiles = 0;
    try {
      const dir = new Directory(segmentsDirUri);
      if (dir.exists) {
        existingSegmentFiles = dir
          .list()
          .filter((entry) => !entry.uri.endsWith('.source-fingerprint')).length;
      }
    } catch {
      existingSegmentFiles = 0;
    }
    if (
      existingSegmentFiles > 0 &&
      storedFingerprint !== fingerprint
    ) {
      log('download source changed; purging partial segments', id);
      try {
        const dir = new Directory(segmentsDirUri);
        if (dir.exists) dir.delete();
      } catch {
        /* recreated below */
      }
      for (const stale of ['video.m3u8', 'audio.m3u8', 'local.m3u8']) {
        try {
          const f = new File(job.localDir, stale);
          if (f.exists) f.delete();
        } catch {
          /* noop */
        }
      }
    }
    try {
      new Directory(segmentsDirUri).create({ intermediates: true });
    } catch {
      /* exists */
    }
    try {
      if (markerFile.exists) markerFile.delete();
      markerFile.create();
      markerFile.write(fingerprint);
    } catch {
      /* job record below is the fallback */
    }
    this.updateJob(id, { segmentSourceFingerprint: fingerprint });

    // 4) Build URL maps.

    const absLocal = (rel: string): string => {
      const dir = job.localDir.endsWith('/')
        ? job.localDir.slice(0, -1)
        : job.localDir;
      return `${dir}/${rel}`;
    };

    const urlMap = new Map<string, string>();
    const sidecars: { uri: string; destRel: string; kind: 'init' | 'key' }[] = [];
    const segmentTasks: { uri: string; destRel: string }[] = [];

    media.mapInits.forEach((uri, i) => {
      const rel = `segments/init-${i}.${extForUrl(uri, 'init')}`;
      urlMap.set(uri, rel);
      sidecars.push({ uri, destRel: rel, kind: 'init' });
    });
    media.keys.forEach((k, i) => {
      const rel = `segments/key-${i}.bin`;
      urlMap.set(k.uri, rel);
      sidecars.push({ uri: k.uri, destRel: rel, kind: 'key' });
    });
    media.segments.forEach((seg, idx) => {
      const rel = `segments/${pad(idx)}.${extForUrl(seg.uri, 'segment')}`;
      urlMap.set(seg.uri, rel);
      segmentTasks.push({ uri: seg.uri, destRel: rel });
    });

    let audioUrlMap: Map<string, string> | null = null;
    if (audioMedia) {
      const map = new Map<string, string>();
      audioMedia.mapInits.forEach((uri, i) => {
        const rel = `segments/aud-init-${i}.${extForUrl(uri, 'init')}`;
        map.set(uri, rel);
        sidecars.push({ uri, destRel: rel, kind: 'init' });
      });
      audioMedia.keys.forEach((k, i) => {
        const rel = `segments/aud-key-${i}.bin`;
        map.set(k.uri, rel);
        sidecars.push({ uri: k.uri, destRel: rel, kind: 'key' });
      });
      audioMedia.segments.forEach((seg, idx) => {
        const rel = `segments/aud-${pad(idx)}.${extForUrl(seg.uri, 'segment')}`;
        map.set(seg.uri, rel);
        segmentTasks.push({ uri: seg.uri, destRel: rel });
      });
      audioUrlMap = map;
    }

    // Reset progress counters — `markSegmentComplete` is idempotent.
    this.updateJob(id, {
      status: 'downloading',
      totalSegments: segmentTasks.length,
      completedSegments: 0,
      completedSegmentIndices: [],
      bytesWritten: 0,
      totalBytes: 0,
    });

    // 5) Download every sidecar (init + key) first.
    for (const sc of sidecars) {
      const ok = await this.downloadSidecar(id, sc.uri, absLocal(sc.destRel));
      if (!ok) {
        this.updateJob(id, {
          status: 'failed',
          error:
            sc.kind === 'key'
              ? 'Failed to download HLS encryption key'
              : 'Failed to download HLS init segment',
        });
        return;
      }
      if (this.cancelled.has(id)) return;
    }

    // 6) Segments — concurrent with a small pool.
    let cursor = 0;

    const runner = async () => {
      while (cursor < segmentTasks.length) {
        if (this.cancelled.has(id)) return;
        const my = cursor++;
        const entry = segmentTasks[my];
        await this.downloadOneSegment(id, my, entry.uri, absLocal(entry.destRel));
      }
    };

    const workers = Array.from(
      { length: Math.min(SEGMENT_CONCURRENCY, segmentTasks.length) },
      () => runner(),
    );
    await Promise.all(workers);

    if (this.cancelled.has(id)) return;

    const jobAfter = this.jobs.get(id);
    if (!jobAfter) return;
    if (jobAfter.completedSegments < segmentTasks.length) {
      this.updateJob(id, {
        status: 'failed',
        error: 'Some segments failed',
      });
      return;
    }

    // Batch15: final sweep before the playlist is rewritten — every segment
    // file must exist and be non-empty. A resume edge (job crashed between
    // markSegmentComplete and the write reaching disk) previously produced a
    // "completed" playlist with holes; the player then failed far from the
    // cause. A stat per file is cheap next to the transfer itself.
    {
      let emptyHits = 0;
      let firstMissing = '';
      for (const entry of segmentTasks) {
        const f = new File(absLocal(entry.destRel));
        if (!f.exists || (f.size != null && f.size <= 0)) {
          emptyHits += 1;
          if (!firstMissing) firstMissing = entry.destRel;
        }
      }
      if (emptyHits > 0) {
        this.updateJob(id, {
          status: 'failed',
          error:
            emptyHits === 1
              ? `Segment file missing/empty: ${firstMissing}`
              : `${emptyHits} segment files missing or empty (first: ${firstMissing})`,
        });
        return;
      }
    }

    // 7) Rewrite playlist(s) to relative local paths and save local.m3u8.
    try {
      const { playlist: rewrittenVideo, leftoverRemoteUris } =
        rewriteMediaPlaylist(media.rawText, variantUri, urlMap);
      if (leftoverRemoteUris.length) {
        const sample = leftoverRemoteUris[0];
        this.updateJob(id, {
          status: 'failed',
          error:
            leftoverRemoteUris.length === 1
              ? `Playlist still references remote: ${sample}`
              : `Playlist still references ${leftoverRemoteUris.length} remote URLs (${sample})`,
        });
        return;
      }

      if (audioMedia && audioUrlMap && chosenAudio?.uri) {
        const {
          playlist: rewrittenAudio,
          leftoverRemoteUris: audioLeftover,
        } = rewriteMediaPlaylist(
          audioMedia.rawText,
          chosenAudio.uri,
          audioUrlMap,
        );
        if (audioLeftover.length) {
          this.updateJob(id, {
            status: 'failed',
            error: `Audio playlist still references remote: ${audioLeftover[0]}`,
          });
          return;
        }
        const videoPlaylist = new File(job.localDir, 'video.m3u8');
        if (videoPlaylist.exists) videoPlaylist.delete();
        videoPlaylist.create();
        videoPlaylist.write(rewrittenVideo);

        const audioPlaylist = new File(job.localDir, 'audio.m3u8');
        if (audioPlaylist.exists) audioPlaylist.delete();
        audioPlaylist.create();
        audioPlaylist.write(rewrittenAudio);

        const masterText = buildLocalMasterPlaylist({
          videoRelUri: 'video.m3u8',
          width: chosenVariant?.width,
          height: chosenVariant?.height,
          bandwidth: chosenVariant?.bandwidth,
          codecs: chosenVariant?.codecs,
          audioTracks: [
            {
              relUri: 'audio.m3u8',
              name: chosenAudio.name || 'Audio',
              language: chosenAudio.language || job.audioLanguage,
              isDefault: true,
            },
          ],
        });
        const localMaster = new File(job.localDir, 'local.m3u8');
        if (localMaster.exists) localMaster.delete();
        localMaster.create();
        localMaster.write(masterText);
        this.updateJob(id, {
          status: 'completed',
          localUri: localMaster.uri,
        });
      } else {
        const localPlaylist = new File(job.localDir, 'local.m3u8');
        if (localPlaylist.exists) localPlaylist.delete();
        localPlaylist.create();
        localPlaylist.write(rewrittenVideo);
        this.updateJob(id, {
          status: 'completed',
          localUri: localPlaylist.uri,
        });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.updateJob(id, {
        status: 'failed',
        error: `Playlist write: ${message}`,
      });
    }
  }

  /**
   * Download a small HLS sidecar (init.mp4 or key.bin) via `expo-file-system`.
   *
   * Deliberately avoids `createDownloadTask` from the background-downloader
   * library: on Android 14+ every UIDT job posts a mandatory notification,
   * and even at IMPORTANCE_MIN the churn from 4 concurrent segment jobs
   * looks like spam in the notification shade.  A direct `File.downloadFileAsync`
   * uses OkHttp underneath with zero notifications.
   *
   * Never rejects — returns false on failure so the pipeline can fail the job
   * instead of marking an unplayable playlist complete.
   */
  private async downloadSidecar(
    id: string,
    url: string,
    destUri: string,
  ): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;
    const destFile = new File(destUri);
    // Same staging rule as `downloadOneSegment`: an interrupted Android
    // download leaves a partial file, and a truncated init segment or key is
    // indistinguishable from a good one by size alone.
    const partFile = new File(`${destUri}.part`);
    try {
      if (destFile.exists) {
        await assertPlausibleDownload(destFile, 'sidecar');
        return true;
      }
    } catch {
      try {
        if (destFile.exists) destFile.delete();
      } catch {
        /* noop */
      }
    }
    try {
      if (partFile.exists) partFile.delete();
    } catch {
      /* noop */
    }

    for (let attempt = 1; attempt <= SEGMENT_RETRIES; attempt++) {
      if (this.cancelled.has(id)) return false;
      const controller = new AbortController();
      this.trackAbort(id, controller);
      try {
        await File.downloadFileAsync(url, partFile, {
          headers: job.headers,
          idempotent: true,
          signal: controller.signal,
        });
        await assertPlausibleDownload(partFile, 'sidecar');
        try {
          if (destFile.exists) destFile.delete();
        } catch {
          /* noop */
        }
        partFile.move(destFile);
        return true;
      } catch (e) {
        try {
          if (partFile.exists) partFile.delete();
        } catch {
          /* noop */
        }
        log('sidecar download failed', `attempt ${attempt}/${SEGMENT_RETRIES}`, url, e);
        if (this.cancelled.has(id)) return false;
        if (attempt < SEGMENT_RETRIES) await sleep(downloadRetryDelayMs(attempt));
      } finally {
        this.untrackAbort(id, controller);
      }
    }
    return false;
  }

  /**
   * Download one HLS segment via `expo-file-system`.
   *
   * See `downloadSidecar` for why we don't use the background-downloader
   * library here.  In short: HLS jobs have hundreds of segments and every
   * UIDT task on Android 14+ posts its own notification; the "silent"
   * channel is not grouped when `showNotificationsEnabled: false`, so the
   * shade fills with per-segment IMPORTANCE_MIN entries as segments cycle.
   */
  private async downloadOneSegment(
    id: string,
    idx: number,
    url: string,
    destUri: string,
  ): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;

    const destFile = new File(destUri);
    // Segments are downloaded to `destUri.part` and only moved onto `destUri`
    // after the body validated. `expo-file-system` streams straight to the
    // destination on Android and leaves a partially written file behind when
    // a download is aborted or interrupted, so an existing destination file
    // is the only evidence that a segment truly finished. Without this, a
    // pause mid-segment left a truncated file that the resume path below
    // accepted as complete (">= 32 bytes and not an error page").
    const partFile = new File(`${destUri}.part`);
    // Skip segments that already exist on disk (e.g. from a previous pass
    // that was paused mid-way). This keeps resume-after-pause O(remaining)
    // instead of re-downloading the whole thing.
    try {
      if (destFile.exists) {
        // Strict container check, not the 32-byte floor: files left by an
        // interrupted download from an older build can be truncated yet
        // large, and must be re-fetched instead of counted as complete.
        await assertPlausibleSegment(destFile, idx);
        this.markSegmentComplete(id, idx);
        return;
      }
    } catch {
      try {
        if (destFile.exists) destFile.delete();
      } catch {
        /* fall through and download */
      }
    }
    // A partial from an interrupted run must never be reused.
    try {
      if (partFile.exists) partFile.delete();
    } catch {
      /* noop */
    }

    for (let attempt = 1; attempt <= SEGMENT_RETRIES; attempt++) {
      if (this.cancelled.has(id)) return;
      const controller = new AbortController();
      this.trackAbort(id, controller);
      let last = 0;
      let segmentTotal = 0;
      try {
        await File.downloadFileAsync(url, partFile, {
          headers: job.headers,
          idempotent: true,
          signal: controller.signal,
          onProgress: ({ bytesWritten, totalBytes }) => {
            if (totalBytes > 0) segmentTotal = totalBytes;
            const delta = bytesWritten - last;
            last = bytesWritten;
            if (delta <= 0) return;
            const current = this.jobs.get(id);
            if (!current || this.cancelled.has(id)) return;
            this.updateJob(id, {
              bytesWritten: current.bytesWritten + delta,
            });
          },
        });
        // Validate the staged part, not the destination: a truncated body can
        // still exceed the size floor, so only a body that parses as a media
        // segment is promoted.
        await assertPlausibleSegment(partFile, idx);
        if (
          segmentTotal > 0 &&
          partFile.size != null &&
          partFile.size < segmentTotal
        ) {
          throw new Error(
            `Segment ${idx} truncated (${partFile.size} of ${segmentTotal} bytes)`,
          );
        }
        try {
          if (destFile.exists) destFile.delete();
        } catch {
          /* noop */
        }
        partFile.move(destFile);
        this.markSegmentComplete(id, idx);
        return;
      } catch (e) {
        try {
          if (partFile.exists) partFile.delete();
        } catch {
          /* noop */
        }
        if (last > 0) {
          const current = this.jobs.get(id);
          if (current) {
            this.updateJob(id, {
              bytesWritten: Math.max(0, current.bytesWritten - last),
            });
          }
        }
        log(
          'segment',
          idx,
          `attempt ${attempt}/${SEGMENT_RETRIES}`,
          'error',
          e,
        );
        if (this.cancelled.has(id)) return;
        if (attempt < SEGMENT_RETRIES) await sleep(downloadRetryDelayMs(attempt));
      } finally {
        this.untrackAbort(id, controller);
      }
    }
  }

  /**
   * Idempotently record segment `idx` as complete for `jobId`.  Prevents the
   * "stuck at 99% then 101%" bug that used to happen when pause raced with
   * the segment runner picking up the same index twice — every path that
   * finalizes a segment (found-on-disk or task.done) funnels through here.
   */
  private markSegmentComplete(jobId: string, idx: number): void {
    const current = this.jobs.get(jobId);
    if (!current) return;
    const already = current.completedSegmentIndices ?? [];
    if (already.includes(idx)) return;
    const nextIndices = [...already, idx];
    this.updateJob(jobId, {
      completedSegmentIndices: nextIndices,
      completedSegments: nextIndices.length,
    });
  }

  // -------------------------------------------------------------------------
  // Task tracking
  // -------------------------------------------------------------------------

  private trackAbort(jobId: string, ctrl: AbortController): void {
    let set = this.abortControllers.get(jobId);
    if (!set) {
      set = new Set();
      this.abortControllers.set(jobId, set);
    }
    set.add(ctrl);
  }

  private untrackAbort(jobId: string, ctrl: AbortController): void {
    const set = this.abortControllers.get(jobId);
    if (!set) return;
    set.delete(ctrl);
    if (set.size === 0) this.abortControllers.delete(jobId);
  }

  private serverUrlFromHeaders(
    headers: Record<string, string>,
  ): string {
    const referer = headers.Referer ?? '';
    return referer.endsWith('/') ? referer.slice(0, -1) : referer;
  }

  // -------------------------------------------------------------------------
  // Reactivity helpers
  // -------------------------------------------------------------------------

  private async syncBackgroundKeepAlive(force = false): Promise<void> {
    if (Platform.OS !== 'android') return;
    const active = Array.from(this.jobs.values()).filter(
      (j) =>
        j.status === 'queued' ||
        j.status === 'resolving' ||
        j.status === 'downloading',
    );
    if (active.length === 0) {
      if (this.keepAliveActive) {
        this.keepAliveActive = false;
        this.lastKeepAliveSyncAt = 0;
        await stopNativeDownloadKeepAlive();
      }
      return;
    }

    const now = Date.now();
    if (!force && this.keepAliveActive && now - this.lastKeepAliveSyncAt < KEEPALIVE_SYNC_INTERVAL_MS) {
      return;
    }
    this.lastKeepAliveSyncAt = now;

    const lead = active[0];
    const totalPct = active.reduce((sum, j) => sum + computeDownloadPct(j), 0);
    const avgPct = Math.round(totalPct / active.length);
    const title =
      active.length === 1
        ? `Downloading ${lead.title}`
        : `Downloading ${active.length} items`;
    const body =
      lead.status === 'resolving' && avgPct === 0
        ? `Preparing ${lead.title}…`
        : `${avgPct}% · Downloading in background`;
    const started = await startNativeDownloadKeepAlive(
      title,
      body,
      avgPct,
      avgPct === 0,
    );
    this.keepAliveActive = started;
  }

  private clearProgressFlush(id: string): void {
    const timer = this.progressFlushTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.progressFlushTimers.delete(id);
    }
  }

  private isProgressOnlyPatch(patch: Partial<DownloadJob>): boolean {
    const keys = Object.keys(patch);
    return (
      keys.length > 0 &&
      keys.every(
        (key) =>
          key === 'bytesWritten' ||
          key === 'totalBytes' ||
          key === 'completedSegments' ||
          key === 'completedSegmentIndices',
      )
    );
  }

  private applyJobSideEffects(job: DownloadJob): void {
    this.persist();
    this.emit();
    const isTerminal =
      job.status === 'completed' ||
      job.status === 'failed' ||
      job.status === 'paused';
    void this.syncBackgroundKeepAlive(isTerminal);
    void publishJobNotification(job, {
      nativeKeepAliveActive: this.keepAliveActive,
    });
  }

  private updateJob(id: string, patch: Partial<DownloadJob>): void {
    const current = this.jobs.get(id);
    if (!current) return;
    const next: DownloadJob = { ...current, ...patch, updatedAt: Date.now() };
    this.jobs.set(id, next);

    if (!this.isProgressOnlyPatch(patch)) {
      this.clearProgressFlush(id);
      this.lastProgressFlushAt.set(id, Date.now());
      this.applyJobSideEffects(next);
      return;
    }

    const now = Date.now();
    const last = this.lastProgressFlushAt.get(id) ?? 0;
    if (now - last >= PROGRESS_UPDATE_INTERVAL_MS) {
      this.clearProgressFlush(id);
      this.lastProgressFlushAt.set(id, now);
      this.applyJobSideEffects(next);
      return;
    }

    // Coalesce the burst: keep the map current (above) and schedule one trailing
    // flush per interval so the last bytes of a job are always reported.
    if (!this.progressFlushTimers.has(id)) {
      const delay = Math.max(1, PROGRESS_UPDATE_INTERVAL_MS - (now - last));
      const timer = setTimeout(() => {
        this.progressFlushTimers.delete(id);
        const latest = this.jobs.get(id);
        if (!latest) return;
        this.lastProgressFlushAt.set(id, Date.now());
        this.applyJobSideEffects(latest);
      }, delay);
      this.progressFlushTimers.set(id, timer);
    }
  }

  private emit(): void {
    const snap = this.snapshot();
    for (const l of this.listeners) l(snap);
  }

  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private persist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      try {
        AsyncStorage.setItem(
          STORAGE_KEY,
          JSON.stringify(Array.from(this.jobs.values())),
        );
      } catch (e) {
        log('persist failed', e);
      }
    }, 150);
  }
}

// Pick the variant whose height is <= target, preferring AVC over HEVC/DV.
const pickClosest = (
  variants: Variant[],
  targetHeight: number,
): Variant | null => {
  if (!variants.length) return null;
  const eligible = variants.filter((v) => v.height <= targetHeight);
  const pool = eligible.length ? eligible : variants;
  const maxHeight = Math.max(...pool.map((v) => v.height));
  const atHeight = pool.filter((v) => v.height === maxHeight);
  return atHeight.reduce((best, v) =>
    isPreferredVariant(v, best) ? v : best,
  );
};

export const formatBytes = (bytes: number): string => {
  if (!bytes || !Number.isFinite(bytes)) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
};

export const DownloadService = new DownloadServiceImpl();
