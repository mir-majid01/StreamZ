import * as fs from 'fs';
import * as path from 'path';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
  },
}));

import {
  isPlaybackSpeed,
  parseStoredSpeed,
  PLAYBACK_SPEED_OPTIONS,
  PLAYBACK_SPEED_STORAGE_KEY,
  serializePlaybackSpeed,
} from '@/src/utils/playbackSpeed';
import {
  shouldShowSkipIntro,
  SKIP_INTRO_SECONDS,
} from '@/src/utils/playerGestures';
import {
  decideStallAction,
  nextLowerTierHeight,
  STALL_CAP_DOWN_MS,
  STALL_FAILOVER_MS,
  type StallPolicyInput,
} from '@/src/utils/stallPolicy';
import {
  mountQualityCapHeight,
  shouldApplyInitialQuality,
} from '@/src/hooks/useVideoQuality';
import { LONG_BUFFERING_REBUFFER_MS } from '@/src/utils/issueReport';

const read = (rel: string) =>
  fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

describe('playback speed persistence', () => {
  it('uses the flick.playbackSpeed key', () => {
    expect(PLAYBACK_SPEED_STORAGE_KEY).toBe('flick.playbackSpeed');
  });

  it('round-trips every menu speed', () => {
    for (const speed of PLAYBACK_SPEED_OPTIONS) {
      expect(serializePlaybackSpeed(speed)).toBe(String(speed));
      expect(parseStoredSpeed(serializePlaybackSpeed(speed))).toBe(speed);
      expect(isPlaybackSpeed(speed)).toBe(true);
    }
  });

  it('rejects missing, garbage and off-menu stored values', () => {
    expect(parseStoredSpeed(null)).toBeNull();
    expect(parseStoredSpeed(undefined)).toBeNull();
    expect(parseStoredSpeed('')).toBeNull();
    expect(parseStoredSpeed('fast')).toBeNull();
    expect(parseStoredSpeed('3')).toBeNull();
    expect(parseStoredSpeed('1.3')).toBeNull();
    expect(parseStoredSpeed('0')).toBeNull();
    expect(parseStoredSpeed('-1')).toBeNull();
    expect(parseStoredSpeed('NaN')).toBeNull();
    expect(parseStoredSpeed(' 1.5 ')).toBe(1.5);
    expect(parseStoredSpeed(0.75)).toBe(0.75);
    expect(serializePlaybackSpeed(3)).toBeNull();
    expect(serializePlaybackSpeed('1.5')).toBeNull();
    expect(isPlaybackSpeed(Number.NaN)).toBe(false);
  });

  it('stays in sync with the settings drawer speed menu', () => {
    const drawer = read('src/components/player/PlayerSettingsDrawer.tsx');
    const match = /PLAYBACK_SPEED_OPTIONS = \[([^\]]+)\]/.exec(drawer);
    expect(match).not.toBeNull();
    const drawerOptions = (match?.[1] ?? '')
      .split(',')
      .map((part) => Number(part.trim()))
      .filter((value) => Number.isFinite(value) && value > 0);
    expect(drawerOptions).toEqual([...PLAYBACK_SPEED_OPTIONS]);
  });
});

describe('skip intro visibility', () => {
  const base = { currentTime: 60, duration: 2700, isTVShow: true };

  it('shows for TV episodes inside the intro window', () => {
    expect(SKIP_INTRO_SECONDS).toBe(85);
    expect(shouldShowSkipIntro(base)).toBe(true);
    expect(shouldShowSkipIntro({ ...base, currentTime: 5.1 })).toBe(true);
    expect(shouldShowSkipIntro({ ...base, currentTime: 179.9 })).toBe(true);
    expect(shouldShowSkipIntro({ ...base, duration: 301 })).toBe(true);
  });

  it('hides at and beyond the boundaries', () => {
    expect(shouldShowSkipIntro({ ...base, currentTime: 0 })).toBe(false);
    expect(shouldShowSkipIntro({ ...base, currentTime: 5 })).toBe(false);
    expect(shouldShowSkipIntro({ ...base, currentTime: 180 })).toBe(false);
    expect(shouldShowSkipIntro({ ...base, currentTime: 600 })).toBe(false);
    expect(shouldShowSkipIntro({ ...base, duration: 300 })).toBe(false);
    expect(shouldShowSkipIntro({ ...base, duration: 0 })).toBe(false);
  });

  it('never shows for movies or non-finite times', () => {
    expect(shouldShowSkipIntro({ ...base, isTVShow: false })).toBe(false);
    expect(shouldShowSkipIntro({ ...base, currentTime: Number.NaN })).toBe(false);
    expect(shouldShowSkipIntro({ ...base, duration: Number.NaN })).toBe(false);
    expect(
      shouldShowSkipIntro({ ...base, duration: Number.POSITIVE_INFINITY }),
    ).toBe(false);
  });
});

describe('stall policy', () => {
  const base: StallPolicyInput = {
    stallMs: STALL_CAP_DOWN_MS,
    paused: false,
    inParty: false,
    isLocalDownload: false,
    ready: true,
    pinnedByUserAtStallStart: false,
    capDownApplied: false,
    failoverFired: false,
    currentHeight: 1080,
    availableHeights: [1080, 720, 480, 360],
  };

  it('cap-down threshold matches the existing long-rebuffer timer', () => {
    expect(STALL_CAP_DOWN_MS).toBe(LONG_BUFFERING_REBUFFER_MS);
    expect(STALL_FAILOVER_MS).toBe(30_000);
  });

  it('does nothing before 10s, caps one tier at 10s, failovers at 30s', () => {
    expect(decideStallAction({ ...base, stallMs: 9_999 })).toEqual({
      type: 'none',
    });
    expect(decideStallAction(base)).toEqual({
      type: 'cap-down',
      targetHeight: 720,
    });
    expect(decideStallAction({ ...base, stallMs: 29_999 }).type).toBe(
      'cap-down',
    );
    expect(decideStallAction({ ...base, stallMs: STALL_FAILOVER_MS })).toEqual(
      { type: 'failover' },
    );
  });

  it('caps only once and failovers only once', () => {
    expect(
      decideStallAction({ ...base, capDownApplied: true }),
    ).toEqual({ type: 'none' });
    // Cap already applied does not block the later failover.
    expect(
      decideStallAction({
        ...base,
        stallMs: STALL_FAILOVER_MS,
        capDownApplied: true,
      }),
    ).toEqual({ type: 'failover' });
    expect(
      decideStallAction({
        ...base,
        stallMs: STALL_FAILOVER_MS,
        failoverFired: true,
      }),
    ).toEqual({ type: 'none' });
  });

  it('skips paused, party, local, startup and user-pinned stalls', () => {
    expect(decideStallAction({ ...base, paused: true }).type).toBe('none');
    expect(decideStallAction({ ...base, inParty: true }).type).toBe('none');
    expect(decideStallAction({ ...base, isLocalDownload: true }).type).toBe(
      'none',
    );
    expect(decideStallAction({ ...base, ready: false }).type).toBe('none');
    expect(
      decideStallAction({ ...base, pinnedByUserAtStallStart: true }).type,
    ).toBe('none');
    expect(
      decideStallAction({
        ...base,
        stallMs: STALL_FAILOVER_MS,
        inParty: true,
      }).type,
    ).toBe('none');
    expect(decideStallAction({ ...base, stallMs: Number.NaN }).type).toBe(
      'none',
    );
  });

  it('picks the next lower tier, assuming near-top ABR when unknown', () => {
    expect(nextLowerTierHeight(720, [360, 1080, 720, 480, 720])).toBe(480);
    expect(nextLowerTierHeight(null, [1080, 720, 480])).toBe(720);
    expect(nextLowerTierHeight(360, [1080, 720, 360])).toBeNull();
    expect(nextLowerTierHeight(1080, [1080])).toBeNull();
    expect(nextLowerTierHeight(1080, [])).toBeNull();
    expect(nextLowerTierHeight(1080, [0, -5, Number.NaN])).toBeNull();
    // Already at the lowest tier: no cap, but failover still applies.
    expect(
      decideStallAction({ ...base, currentHeight: 360 }),
    ).toEqual({ type: 'none' });
    expect(
      decideStallAction({
        ...base,
        currentHeight: 360,
        stallMs: STALL_FAILOVER_MS,
      }),
    ).toEqual({ type: 'failover' });
  });
});

describe('quality hydration and mount cap', () => {
  it('never latches the initial pin before hydration', () => {
    expect(
      shouldApplyInitialQuality({
        hydrated: false,
        variantCount: 4,
        alreadyApplied: false,
      }),
    ).toBe(false);
    expect(
      shouldApplyInitialQuality({
        hydrated: true,
        variantCount: 0,
        alreadyApplied: false,
      }),
    ).toBe(false);
    expect(
      shouldApplyInitialQuality({
        hydrated: true,
        variantCount: 4,
        alreadyApplied: true,
      }),
    ).toBe(false);
    expect(
      shouldApplyInitialQuality({
        hydrated: true,
        variantCount: 4,
        alreadyApplied: false,
      }),
    ).toBe(true);
  });

  it('caps at mount only while hydrated, unpinned and not retired', () => {
    const base = {
      hydrated: true,
      effectiveTargetHeight: 480,
      skipInitialQualityPin: false,
      hasSelectedVariant: false,
      mountCapRetired: false,
    };
    expect(mountQualityCapHeight(base)).toBe(480);
    expect(mountQualityCapHeight({ ...base, hydrated: false })).toBeNull();
    expect(
      mountQualityCapHeight({ ...base, effectiveTargetHeight: null }),
    ).toBeNull();
    expect(
      mountQualityCapHeight({ ...base, skipInitialQualityPin: true }),
    ).toBeNull();
    expect(
      mountQualityCapHeight({ ...base, hasSelectedVariant: true }),
    ).toBeNull();
    expect(
      mountQualityCapHeight({ ...base, mountCapRetired: true }),
    ).toBeNull();
    expect(
      mountQualityCapHeight({ ...base, effectiveTargetHeight: 0 }),
    ).toBeNull();
  });
});

describe('PlayerCore wiring', () => {
  const core = read('src/components/player/PlayerCore.tsx');

  it('hydrates and persists playback speed, skipping watch parties', () => {
    expect(core).toContain('PLAYBACK_SPEED_STORAGE_KEY');
    expect(core).toContain('parseStoredSpeed(raw)');
    expect(core).toContain('serializePlaybackSpeed(speed)');
    expect(core).toContain('onSelectSpeed={handleSelectSpeed}');
    expect(core).toContain('partyRoleRef.current');
  });

  it('renders Skip Intro gated on pip/lock/party-guest and seeks 85s', () => {
    expect(core).toContain('shouldShowSkipIntro({ currentTime, duration, isTVShow })');
    expect(core).toContain('!pipActive && !locked && showSkipIntro');
    expect(core).toContain('seekBy(SKIP_INTRO_SECONDS)');
    expect(core).toContain("partyRole !== 'guest'");
  });

  it('applies the mount cap and waits for hydration before latching', () => {
    expect(core).toContain('mountQualityCapHeight({');
    expect(core).toContain('SelectedVideoTrackType.RESOLUTION');
    expect(core).toContain('shouldApplyInitialQuality({');
    expect(core).toContain('hydrated: qualityHydrated');
  });

  it('tracks live renditions via onVideoTracks with payload guards', () => {
    expect(core).toContain('onVideoTracks={onVideoTracks}');
    expect(core).toContain('Array.isArray(rawTracks)');
    expect(core).toContain('setDetectedResolutionLabel(formatResolutionLabel(width, height, bitrate))');
  });

  it('wires stall cap-down and one-shot failover timers', () => {
    expect(core).toContain('decideStallAction(stallInput(STALL_CAP_DOWN_MS))');
    expect(core).toContain('decideStallAction(stallInput(STALL_FAILOVER_MS))');
    expect(core).toContain('onPlaybackFailedRef.current?.(currentTimeRef.current)');
  });
});
