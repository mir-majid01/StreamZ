import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { File } from 'expo-file-system';
import { VdrkSubtitleService } from '@/src/services/VdrkSubtitleService';
import { WyzieService, type WyzieSubtitle } from '@/src/services/WyzieService';
import type { LocalDownloadedSubtitle } from '@/src/services/DownloadService';
import {
  findCueAt,
  parseSubtitleText,
  type SubtitleCue,
} from '@/src/utils/subtitles';
import {
  findDefaultSubtitleTrack,
  findSubtitleTrackByLanguages,
  loadFirstReadableSubtitle,
  mergeSubtitleSearchResults,
  resolveSubtitleSelection,
  sortSubtitleTracks,
  sortSubtitleTracksByLanguages,
  subtitleCandidateUrls,
  subtitleMediaKey,
} from '@/src/utils/subtitleSearch';

export type SubtitleTrack = WyzieSubtitle | LocalDownloadedSubtitle;

export type SubtitleSearchStatus =
  | 'idle'
  | 'searching'
  | 'ready'
  | 'empty'
  | 'error';

interface UseSubtitlesArgs {
  tmdbId: number;
  mediaType?: 'movie' | 'tv';
  season?: number;
  episode?: number;
  enabled?: boolean;
  /**
   * Whether to download + parse the selected track's `.srt`/`.vtt` text into
   * `cues` for `SubtitleOverlay` to render. Defaults to `true`. Callers that
   * hand the track's `url` straight to a native sidecar text track instead
   * (react-native-video's `source.textTracks`) can set this to `false` to
   * skip the extra network fetch — the track *search* above still needs to
   * run either way, since it's also how the sidecar list gets built.
   */
  loadCues?: boolean;
  /** ISO 639-1 code; auto-selects a matching track when tracks load. */
  defaultLanguage?: string;
  /**
   * When set (offline playback of a completed download), skip Wyzie entirely
   * and use these local tracks instead. Cue text is read from `localUri`.
   */
  localTracks?: LocalDownloadedSubtitle[];
  /**
   * Wyzie `format` query (default `srt`). Pass `vtt` for native sidecar mode
   * — iOS only supports WebVTT sidecars, and VTT is the most reliable MIME
   * on Android with react-native-video.
   */
  format?: 'srt' | 'vtt';
  /** Extractor sidecar tracks (Streamflix Videasy/Vidzee), shown above Wyzie. */
  extraTracks?: WyzieSubtitle[];
  /**
   * Hindi subtitle fallback order (['hi', 'en']) when wanted audio is Hindi
   * but no Hindi dub is language-proven. Sorts by this order and
   * auto-selects the first match — but never overrides an explicit user
   * pick or explicit Off.
   */
  fallbackLanguages?: readonly string[] | null;
}

const MAX_TRACKS = 80;

/**
 * Default for `extraTracks`. A fresh `[]` literal in the parameter list is a new identity
 * every render, which is exactly what the memoized `tracks` below is trying to avoid.
 */
const NO_EXTRA_TRACKS: WyzieSubtitle[] = [];
const NO_TRACKS: WyzieSubtitle[] = [];

const isLocalTrack = (
  track: SubtitleTrack,
): track is LocalDownloadedSubtitle => 'localUri' in track;

interface RemoteListState {
  key: string;
  tracks: WyzieSubtitle[];
  loading: boolean;
  error: string | null;
  warning: string | null;
}

interface SelectionState {
  key: string;
  id: string | null;
}

interface CueState {
  key: string | null;
  cues: SubtitleCue[];
  loading: boolean;
  error: string | null;
}

const errorMessage = (reason: unknown, fallback: string): string =>
  reason instanceof Error && reason.message ? reason.message : fallback;

export const useSubtitles = ({
  tmdbId,
  mediaType,
  season,
  episode,
  enabled = true,
  loadCues = true,
  defaultLanguage,
  localTracks,
  format = 'srt',
  extraTracks = NO_EXTRA_TRACKS,
  fallbackLanguages = null,
}: UseSubtitlesArgs) => {
  /**
   * Media identity is TMDB id + media type + season + episode. Every state
   * slice below is tagged with this key so results from a previous title or
   * episode can never render against the current one, even for the render
   * between a prop change and the next effect run.
   */
  const mediaKey = subtitleMediaKey(tmdbId, mediaType, season, episode);
  const useLocal = (localTracks?.length ?? 0) > 0;

  const [remoteState, setRemoteState] = useState<RemoteListState>({
    key: mediaKey,
    tracks: [],
    loading: false,
    error: null,
    warning: null,
  });
  const [selectionState, setSelectionState] = useState<SelectionState>({
    key: mediaKey,
    id: null,
  });
  const [cueState, setCueState] = useState<CueState>({
    key: null,
    cues: [],
    loading: false,
    error: null,
  });
  // Once the user has interacted (including choosing "Off") or auto-selection
  // has happened for this media identity, stop auto-selecting. Keyed so a new
  // episode/title gets a fresh auto-select chance.
  const didAutoSelectRef = useRef<{ key: string; done: boolean }>({
    key: mediaKey,
    done: false,
  });
  // Explicit user choice (a track, or Off). The Hindi fallback may replace
  // an AUTO selection when dub evidence settles, never this.
  const explicitPickRef = useRef<{ key: string; done: boolean }>({
    key: mediaKey,
    done: false,
  });

  const searchActive = Boolean(enabled && tmdbId && !useLocal);
  const remoteMatches = remoteState.key === mediaKey;
  const remoteTracks = remoteMatches ? remoteState.tracks : NO_TRACKS;
  const loading = remoteMatches ? remoteState.loading : searchActive;
  const error = remoteMatches ? remoteState.error : null;
  const warning = remoteMatches ? remoteState.warning : null;

  const extraKey = useMemo(
    () => extraTracks.map((t) => t.id).join('|'),
    [extraTracks],
  );

  const fallbackKey = fallbackLanguages?.join(',') ?? '';
  const sortedRemoteTracks = useMemo(
    () =>
      fallbackLanguages?.length
        ? sortSubtitleTracksByLanguages(remoteTracks, fallbackLanguages)
        : sortSubtitleTracks(remoteTracks, defaultLanguage),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [remoteTracks, defaultLanguage, fallbackKey],
  );

  const orderedTracks = useMemo<SubtitleTrack[]>(() => {
    if (useLocal) return localTracks as LocalDownloadedSubtitle[];
    const extras = fallbackLanguages?.length
      ? sortSubtitleTracksByLanguages(extraTracks, fallbackLanguages)
      : extraTracks;
    return [...extras, ...sortedRemoteTracks];
    // `extraKey` captures the ids; extraTracks metadata changes on source
    // change are rare and the list identity is stable per resolution.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useLocal, localTracks, extraKey, sortedRemoteTracks, fallbackKey]);

  // Auto-selection prefers provider tracks (which carry alternate URLs from
  // both VDRK and Wyzie) and falls back to stream sidecars only when no
  // provider row matches the default language.
  const defaultTrack = useMemo(
    () =>
      useLocal
        ? orderedTracks[0] ?? null
        : fallbackLanguages?.length
          ? findSubtitleTrackByLanguages(
              sortedRemoteTracks,
              extraTracks,
              fallbackLanguages,
            )
          : findDefaultSubtitleTrack(
              sortedRemoteTracks,
              extraTracks,
              defaultLanguage,
            ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [useLocal, orderedTracks, sortedRemoteTracks, extraTracks, defaultLanguage, fallbackKey],
  );

  const rawSelectedId =
    selectionState.key === mediaKey ? selectionState.id : null;
  // A selection from a superseded list must not stay highlighted or keep a
  // stale sidecar/cue subscription alive.
  const selectedId = resolveSubtitleSelection(
    orderedTracks as Array<{ id: string }>,
    rawSelectedId,
  );

  // Search for subtitles for the current media identity. `cancelled` drops
  // results from a superseded identity; state is also keyed so a late result
  // that slips through a render boundary cannot attach to the new media.
  useEffect(() => {
    if (!enabled || !tmdbId || useLocal) {
      setRemoteState({
        key: mediaKey,
        tracks: [],
        loading: false,
        error: null,
        warning: null,
      });
      return;
    }
    let cancelled = false;
    setRemoteState({
      key: mediaKey,
      tracks: [],
      loading: true,
      error: null,
      warning: null,
    });

    // Progressive merge: publish each provider's result as it settles
    // instead of waiting for both. VDRK currently hangs until its timeout
    // (Batch12/13: 16/16 titles, TLS completes, no response), and the old
    // Promise.allSettled gate delayed working Wyzie tracks — and
    // auto-selection — by that full timeout on every title. `loading`
    // stays true until both settle so "searching" remains honest.
    const outcome = {
      wyzieTracks: [] as WyzieSubtitle[],
      wyzieError: null as string | null,
      wyzieSettled: false,
      vdrkTracks: [] as WyzieSubtitle[],
      vdrkError: null as string | null,
      vdrkSettled: false,
    };
    const publish = () => {
      if (cancelled) return;
      const merged = mergeSubtitleSearchResults(
        {
          wyzieTracks: outcome.wyzieTracks,
          wyzieError: outcome.wyzieSettled ? outcome.wyzieError : null,
          vdrkTracks: outcome.vdrkTracks,
          vdrkError: outcome.vdrkSettled ? outcome.vdrkError : null,
        },
        MAX_TRACKS,
      );
      setRemoteState({
        key: mediaKey,
        tracks: merged.tracks,
        loading: !(outcome.wyzieSettled && outcome.vdrkSettled),
        // No error verdict until both providers settled: the pending one
        // may still deliver tracks.
        error:
          outcome.wyzieSettled && outcome.vdrkSettled ? merged.error : null,
        warning: merged.warning,
      });
    };
    void WyzieService.searchSubtitles({ tmdbId, season, episode, format }).then(
      (tracks) => {
        outcome.wyzieTracks = tracks;
        outcome.wyzieSettled = true;
        publish();
      },
      (reason: unknown) => {
        outcome.wyzieError = errorMessage(reason, 'search failed');
        outcome.wyzieSettled = true;
        publish();
      },
    );
    void VdrkSubtitleService.searchSubtitlesDetailed({
      tmdbId,
      season,
      episode,
      mediaType,
    }).then(
      (vdrk) => {
        outcome.vdrkTracks = vdrk.tracks;
        outcome.vdrkError = vdrk.error;
        outcome.vdrkSettled = true;
        publish();
      },
      (reason: unknown) => {
        outcome.vdrkError = errorMessage(reason, 'search failed');
        outcome.vdrkSettled = true;
        publish();
      },
    );

    return () => {
      cancelled = true;
    };
  }, [mediaKey, tmdbId, mediaType, season, episode, enabled, useLocal, format]);

  // Auto-select the first track that matches the default language (once per
  // media identity). For offline local tracks, auto-select the first track.
  useEffect(() => {
    if (didAutoSelectRef.current.key !== mediaKey) {
      didAutoSelectRef.current = { key: mediaKey, done: false };
    }
    if (!orderedTracks.length) return;
    if (rawSelectedId != null && selectedId == null) {
      // The selected id vanished from a refreshed list; clear it rather than
      // leave a ghost selection active.
      setSelectionState({ key: mediaKey, id: null });
    }
    if (explicitPickRef.current.key !== mediaKey) {
      explicitPickRef.current = { key: mediaKey, done: false };
    }
    if (explicitPickRef.current.done) return;
    if (!defaultTrack) return;
    if (selectedId != null) {
      // Already auto-selected. Only the Hindi fallback may upgrade that
      // auto pick (e.g. English auto-picked before dub discovery settled
      // with no proven Hindi dub, Hindi subs now lead). Explicit picks
      // and explicit Off returned above and are never overridden.
      if (!fallbackLanguages?.length) return;
      if (selectedId === defaultTrack.id) return;
      setSelectionState({ key: mediaKey, id: defaultTrack.id });
      return;
    }
    if (didAutoSelectRef.current.done && !fallbackLanguages?.length) return;
    didAutoSelectRef.current = { key: mediaKey, done: true };
    setSelectionState({ key: mediaKey, id: defaultTrack.id });
  }, [
    mediaKey,
    orderedTracks,
    defaultTrack,
    selectedId,
    rawSelectedId,
    useLocal,
    fallbackKey,
  ]);

  const selectTrack = useCallback(
    (id: string | null) => {
      // Any manual selection (including explicit "Off") disables auto-select
      // for this media identity only, including the Hindi fallback.
      didAutoSelectRef.current = { key: mediaKey, done: true };
      explicitPickRef.current = { key: mediaKey, done: true };
      setSelectionState({ key: mediaKey, id });
    },
    [mediaKey],
  );

  const selectedTrack = useMemo(
    () => orderedTracks.find((t) => t.id === selectedId) ?? null,
    [orderedTracks, selectedId],
  );

  // Source key includes the media identity and the selected URI so a track
  // switch, a list refresh that drops the selection, or an episode change all
  // invalidate the previous cue file immediately.
  const selectedSource = useMemo(() => {
    if (!selectedTrack) return null;
    if (isLocalTrack(selectedTrack)) {
      return {
        key: `${mediaKey}|local:${selectedTrack.localUri}`,
        isLocal: true,
        uri: selectedTrack.localUri,
      };
    }
    return {
      key: `${mediaKey}|remote:${selectedTrack.url}`,
      isLocal: false,
      uri: selectedTrack.url,
    };
  }, [mediaKey, selectedTrack]);

  const selectedSourceKey = selectedSource?.key ?? null;
  const selectedSourceIsLocal = selectedSource?.isLocal ?? false;
  const selectedSourceUri = selectedSource?.uri ?? null;
  const selectedRemoteUrls = useMemo(
    () =>
      selectedTrack && !isLocalTrack(selectedTrack)
        ? subtitleCandidateUrls(selectedTrack)
        : [],
    [selectedTrack],
  );

  useEffect(() => {
    if (!loadCues || !selectedSourceKey || selectedSourceUri == null) {
      setCueState({
        key: null,
        cues: [],
        loading: false,
        error: null,
      });
      return;
    }
    let cancelled = false;
    setCueState({
      key: selectedSourceKey,
      cues: [],
      loading: true,
      error: null,
    });
    void (async () => {
      try {
        const candidateUrls = selectedSourceIsLocal
          ? [selectedSourceUri]
          : selectedRemoteUrls.length > 0
            ? selectedRemoteUrls
            : [selectedSourceUri];
        // A visible row may stand for several provider copies of the same
        // language/label. Keep trying alternates when one URL fails or parses
        // to zero cues, instead of reporting the whole row as unavailable.
        const loaded = await loadFirstReadableSubtitle<SubtitleCue>(
          candidateUrls,
          (url) =>
            selectedSourceIsLocal
              ? new File(url).text()
              : WyzieService.fetchSubtitleText(url),
          parseSubtitleText,
          () => cancelled,
        );
        if (cancelled || !loaded) return;
        setCueState({
          key: selectedSourceKey,
          cues: loaded.cues,
          loading: false,
          error: null,
        });
      } catch (err) {
        if (cancelled) return;
        setCueState({
          key: selectedSourceKey,
          cues: [],
          loading: false,
          error: errorMessage(err, 'Subtitle download failed.'),
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    loadCues,
    selectedSourceKey,
    selectedSourceIsLocal,
    selectedSourceUri,
    selectedRemoteUrls,
  ]);

  const cueKeyMatches =
    selectedSourceKey != null && cueState.key === selectedSourceKey;
  const cues = cueKeyMatches ? cueState.cues : [];
  const loadingCues = cueKeyMatches ? cueState.loading : false;
  const cueError = cueKeyMatches ? cueState.error : null;

  const status: SubtitleSearchStatus = useLocal
    ? orderedTracks.length > 0
      ? 'ready'
      : 'empty'
    : !enabled || !tmdbId
      ? 'idle'
      : loading
        ? 'searching'
        : error
          ? 'error'
          : orderedTracks.length > 0
            ? 'ready'
            : 'empty';

  const cueAt = useCallback(
    (time: number) => findCueAt(cues, time),
    [cues],
  );

  return {
    tracks: orderedTracks,
    selectedId,
    selectedTrack,
    selectTrack,
    cueAt,
    loading,
    loadingCues,
    error,
    warning,
    cueError,
    status,
  };
};
