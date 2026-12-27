/**
 * Audio switch confirmation (audit finding A4).
 *
 * The audit's claim was that 3 s is too short for slow decoders. That may be
 * true on some hardware, but the figure was never measured here, and the brief
 * forbids replacing an unmeasured duration with a different unmeasured one — so
 * `AUDIO_SWITCH_CONFIRM_TIMEOUT_MS` stays at 3000 and these tests pin that it
 * does.
 *
 * What was actually wrong is the shape of the deadline: it measured only "time
 * since the tap". A player that was reporting the switch in progress and one
 * that had gone completely silent therefore expired identically, and both were
 * announced as "couldn't confirm". A fresh report showing the switch still
 * `pending` is evidence the player is working, so it restarts a bounded number
 * of times instead.
 */

import {
  AUDIO_SWITCH_CONFIRM_TIMEOUT_MS,
  AUDIO_SWITCH_MAX_PROGRESS_EXTENSIONS,
  evaluateAudioSwitch,
  shouldExtendAudioSwitchDeadline,
} from '@/src/utils/audioTracks';
import type { AudioTrack } from 'react-native-video';

const track = (over: Partial<AudioTrack> & { index: number }): AudioTrack => ({
  title: undefined,
  language: undefined,
  bitrate: undefined,
  type: undefined,
  selected: undefined,
  ...over,
});

/** English still selected, Hindi present: the switch has not landed yet. */
const STILL_SWITCHING = [
  track({ index: 0, language: 'eng', selected: true }),
  track({ index: 1, language: 'hin', selected: false }),
];

/** The player now reports Hindi selected. */
const SWITCHED = [
  track({ index: 0, language: 'eng', selected: false }),
  track({ index: 1, language: 'hin', selected: true }),
];

describe('the measured default is untouched', () => {
  it('keeps the 3s confirmation deadline', () => {
    // B3/E2 discipline: no unmeasured retune. If this ever needs to change it
    // must come with a device measurement, not an estimate.
    expect(AUDIO_SWITCH_CONFIRM_TIMEOUT_MS).toBe(3000);
  });

  it('allows a bounded number of extensions', () => {
    expect(AUDIO_SWITCH_MAX_PROGRESS_EXTENSIONS).toBeGreaterThan(0);
    // Worst case stays a few seconds, not open-ended.
    expect(
      AUDIO_SWITCH_CONFIRM_TIMEOUT_MS * (AUDIO_SWITCH_MAX_PROGRESS_EXTENSIONS + 1),
    ).toBeLessThanOrEqual(20_000);
  });
});

describe('shouldExtendAudioSwitchDeadline', () => {
  it('extends while progress is still being reported', () => {
    expect(shouldExtendAudioSwitchDeadline(0)).toBe(true);
    expect(shouldExtendAudioSwitchDeadline(1)).toBe(true);
  });

  it('stops extending once the budget is spent', () => {
    expect(shouldExtendAudioSwitchDeadline(AUDIO_SWITCH_MAX_PROGRESS_EXTENSIONS)).toBe(
      false,
    );
    expect(
      shouldExtendAudioSwitchDeadline(AUDIO_SWITCH_MAX_PROGRESS_EXTENSIONS + 1),
    ).toBe(false);
  });

  it('never extends on a nonsensical count', () => {
    expect(shouldExtendAudioSwitchDeadline(-1)).toBe(false);
    expect(shouldExtendAudioSwitchDeadline(Number.NaN)).toBe(false);
  });
});

describe('what a report means for a pending switch', () => {
  it('confirms only when the target is reported selected', () => {
    expect(evaluateAudioSwitch(SWITCHED, 1)).toBe('confirmed');
  });

  it('stays pending while the target exists but is not selected yet', () => {
    // This is the case the deadline now recognises as progress instead of as
    // a failure: the track is there, the player simply has not switched.
    expect(evaluateAudioSwitch(STILL_SWITCHING, 1)).toBe('pending');
  });

  it('fails when the target track is not in the list at all', () => {
    expect(evaluateAudioSwitch(STILL_SWITCHING, 7)).toBe('failed');
  });

  it('refuses to judge a report that carries no selection state', () => {
    const silent = [
      track({ index: 0, language: 'eng' }),
      track({ index: 1, language: 'hin' }),
    ];
    // No boolean `selected` anywhere: the player cannot confirm or refute.
    expect(evaluateAudioSwitch(silent, 1)).toBe('unconfirmed');
  });
});

describe('PlayerCore wiring', () => {
  const fs = require('fs');
  const path = require('path');
  const source: string = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'components', 'player', 'PlayerCore.tsx'),
    'utf8',
  );

  it('restarts the deadline on observed progress rather than only counting from the tap', () => {
    const onTracks = source.slice(
      source.indexOf('const onAudioTracks = useCallback('),
      source.indexOf('const handleSelectAudio = useCallback('),
    );
    expect(onTracks).toContain('shouldExtendAudioSwitchDeadline');
    expect(onTracks).toContain("verdict === 'pending'");
    expect(onTracks).toContain('progressReports');
  });

  it('tracks extensions per switch so a new pick starts with a full budget', () => {
    expect(source).toContain('progressReports: 0,');
  });

  it('still restores and explains when the deadline finally runs out', () => {
    expect(source).toContain('restoreAudioSelection(current.previousSelected)');
    expect(source).toContain('Restored the previous audio track.');
  });
});
