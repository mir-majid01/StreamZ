export type OfflinePlaybackMode =
  | 'prefer-downloads'
  | 'downloads-only'
  | 'always-stream';

export const OFFLINE_PLAYBACK_STORAGE_KEY = 'flick.offlinePlaybackMode';
export const DEFAULT_OFFLINE_PLAYBACK_MODE: OfflinePlaybackMode =
  'prefer-downloads';

export interface OfflinePlaybackOption {
  value: OfflinePlaybackMode;
  label: string;
  shortLabel: string;
  shortDescription: string;
  description: string;
}

export const OFFLINE_PLAYBACK_OPTIONS: readonly OfflinePlaybackOption[] = [
  {
    value: 'prefer-downloads',
    label: 'Prefer downloads',
    shortLabel: 'Prefer',
    shortDescription: 'Saved copies first',
    description: 'Plays saved copies first, and streams when not downloaded.',
  },
  {
    value: 'downloads-only',
    label: 'Downloads only',
    shortLabel: 'Offline only',
    shortDescription: 'Block streaming',
    description: 'Only plays downloaded titles and blocks streaming requests.',
  },
  {
    value: 'always-stream',
    label: 'Always stream',
    shortLabel: 'Stream',
    shortDescription: 'Ignore downloads',
    description:
      'Streams even when a copy is downloaded. Tapping Play in Downloads still plays locally.',
  },
] as const;

export const isOfflinePlaybackMode = (
  value: unknown,
): value is OfflinePlaybackMode =>
  value === 'prefer-downloads' ||
  value === 'downloads-only' ||
  value === 'always-stream';

export const parseOfflinePlaybackMode = (
  raw: string | null | undefined,
): OfflinePlaybackMode =>
  isOfflinePlaybackMode(raw) ? raw : DEFAULT_OFFLINE_PLAYBACK_MODE;

export const cycleOfflinePlaybackMode = (
  mode: OfflinePlaybackMode,
): OfflinePlaybackMode => {
  switch (mode) {
    case 'prefer-downloads':
      return 'downloads-only';
    case 'downloads-only':
      return 'always-stream';
    case 'always-stream':
      return 'prefer-downloads';
  }
};

export const getOfflinePlaybackOption = (
  mode: OfflinePlaybackMode,
): OfflinePlaybackOption =>
  OFFLINE_PLAYBACK_OPTIONS.find((option) => option.value === mode) ??
  OFFLINE_PLAYBACK_OPTIONS[0];

export const getOfflinePlaybackLabel = (mode: OfflinePlaybackMode): string =>
  getOfflinePlaybackOption(mode).label;

export interface OfflinePlaybackDecisionInput {
  mode: OfflinePlaybackMode;
  hasExplicitLocalSource: boolean;
  hasCompletedLocalJob: boolean;
  hasDirectPlayback: boolean;
  streamAnywayOnce: boolean;
}

export interface OfflinePlaybackDecision {
  useLocalDownload: boolean;
  blockStreaming: boolean;
  showDownloadedToast: boolean;
}

/**
 * Resolve whether PlayerScreen should mount a completed local download,
 * block streaming behind the Downloads-only gate, or proceed to streaming.
 *
 * Explicit local launches (from Downloads or Detail's "Downloaded — Play offline")
 * always honor a completed copy even in `always-stream` mode.
 */
export const resolveOfflinePlaybackDecision = ({
  mode,
  hasExplicitLocalSource,
  hasCompletedLocalJob,
  hasDirectPlayback,
  streamAnywayOnce,
}: OfflinePlaybackDecisionInput): OfflinePlaybackDecision => {
  if (hasExplicitLocalSource && hasCompletedLocalJob) {
    return {
      useLocalDownload: true,
      blockStreaming: false,
      showDownloadedToast: false,
    };
  }

  if (hasDirectPlayback) {
    if (mode === 'downloads-only' && !streamAnywayOnce) {
      if (hasCompletedLocalJob) {
        return {
          useLocalDownload: true,
          blockStreaming: false,
          showDownloadedToast: true,
        };
      }
      return {
        useLocalDownload: false,
        blockStreaming: true,
        showDownloadedToast: false,
      };
    }
    return {
      useLocalDownload: false,
      blockStreaming: false,
      showDownloadedToast: false,
    };
  }

  if (mode === 'always-stream') {
    return {
      useLocalDownload: false,
      blockStreaming: false,
      showDownloadedToast: false,
    };
  }

  if (hasCompletedLocalJob) {
    return {
      useLocalDownload: true,
      blockStreaming: false,
      showDownloadedToast: true,
    };
  }

  if (mode === 'downloads-only' && !streamAnywayOnce) {
    return {
      useLocalDownload: false,
      blockStreaming: true,
      showDownloadedToast: false,
    };
  }

  return {
    useLocalDownload: false,
    blockStreaming: false,
    showDownloadedToast: false,
  };
};
