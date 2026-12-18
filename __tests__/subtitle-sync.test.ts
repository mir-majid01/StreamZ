/**
 * PHASE 16 — subtitle sync persistence.
 *
 * The sync control must remember the offset the user dialed in for one
 * subtitle file. That offset is a property of the file, not of the app: a
 * provider whose .srt runs 3 s late does not become in-sync just because
 * the app was restarted, and the correction must never be applied to a
 * different track that was never measured.
 */
import {
  SUBTITLE_SYNC_MIN,
  SUBTITLE_SYNC_MAX,
  SUBTITLE_SYNC_STEP,
  SUBTITLE_SYNC_COARSE_STEP,
  SUBTITLE_SYNC_JUMP_STEP,
  subtitleSyncKey,
  clampSubtitleSync,
  bumpSubtitleSync,
  formatSubtitleSync,
  describeSubtitleSync,
  parseSubtitleSyncStore,
  serializeSubtitleSyncStore,
} from '@/src/utils/subtitleSync';

describe('subtitleSyncKey', () => {
  it('combines media identity and track id', () => {
    expect(subtitleSyncKey('movie:123:1:1', 'wyzie-en')).toBe('movie:123:1:1|wyzie-en');
    expect(subtitleSyncKey('tv:456:2:5', 'embedded:0')).toBe('tv:456:2:5|embedded:0');
  });
});

describe('clampSubtitleSync', () => {
  it('returns 0 for NaN and infinities', () => {
    expect(clampSubtitleSync(NaN)).toBe(0);
    expect(clampSubtitleSync(Infinity)).toBe(0);
    expect(clampSubtitleSync(-Infinity)).toBe(0);
  });

  it('clamps to the supported range', () => {
    expect(clampSubtitleSync(-600)).toBe(-600);
    expect(clampSubtitleSync(600)).toBe(600);
    expect(clampSubtitleSync(-2000)).toBe(SUBTITLE_SYNC_MIN);
    expect(clampSubtitleSync(2000)).toBe(SUBTITLE_SYNC_MAX);
  });

  it('rounds to hundredths', () => {
    expect(clampSubtitleSync(1.234)).toBe(1.23);
    expect(clampSubtitleSync(1.236)).toBe(1.24);
    expect(clampSubtitleSync(-1.236)).toBe(-1.24);
  });
});

describe('bumpSubtitleSync', () => {
  it('moves by the given step, rounded and clamped', () => {
    expect(bumpSubtitleSync(0, 1)).toBe(0.25);
    expect(bumpSubtitleSync(0, -1)).toBe(-0.25);
    expect(bumpSubtitleSync(0.5, 1, 1)).toBe(1.5);
    expect(bumpSubtitleSync(-0.5, -1, 1)).toBe(-1.5);
    expect(bumpSubtitleSync(0, 1, 5)).toBe(5);
    expect(bumpSubtitleSync(0, -1, 5)).toBe(-5);
  });

  it('never exceeds the hard limits', () => {
    expect(bumpSubtitleSync(999, 1, 5)).toBe(SUBTITLE_SYNC_MAX);
    expect(bumpSubtitleSync(-999, -1, 5)).toBe(SUBTITLE_SYNC_MIN);
  });
});

describe('formatSubtitleSync', () => {
  it('shows In sync at zero', () => {
    expect(formatSubtitleSync(0)).toBe('In sync');
  });

  it('shows sign and value for non-zero', () => {
    expect(formatSubtitleSync(1)).toBe('+1s');
    expect(formatSubtitleSync(-1)).toBe('-1s');
    expect(formatSubtitleSync(1.25)).toBe('+1.25s');
    expect(formatSubtitleSync(-1.25)).toBe('-1.25s');
  });

  it('clamps before formatting', () => {
    expect(formatSubtitleSync(2000)).toBe(`+${SUBTITLE_SYNC_MAX}s`);
    expect(formatSubtitleSync(-2000)).toBe(`-${SUBTITLE_SYNC_MAX}s`);
  });
});

describe('describeSubtitleSync', () => {
  it('shows In sync at zero', () => {
    expect(describeSubtitleSync(0)).toBe('In sync');
  });

  it('shows late/early for non-zero', () => {
    expect(describeSubtitleSync(1)).toBe('1s late');
    expect(describeSubtitleSync(-1)).toBe('1s early');
    expect(describeSubtitleSync(2.5)).toBe('2.5s late');
  });
});

describe('parseSubtitleSyncStore', () => {
  it('returns empty for null/undefined/empty', () => {
    expect(parseSubtitleSyncStore(null)).toEqual({});
    expect(parseSubtitleSyncStore(undefined)).toEqual({});
    expect(parseSubtitleSyncStore('')).toEqual({});
  });

  it('returns empty for unparseable JSON', () => {
    expect(parseSubtitleSyncStore('not json')).toEqual({});
    expect(parseSubtitleSyncStore('{')).toEqual({});
  });

  it('ignores non-number values', () => {
    expect(parseSubtitleSyncStore('{"a": "x"}')).toEqual({});
    expect(parseSubtitleSyncStore('{"a": null}')).toEqual({});
    expect(parseSubtitleSyncStore('{"a": [1]}')).toEqual({});
  });

  it('clamps stored values', () => {
    expect(parseSubtitleSyncStore('{"k": 2000}')).toEqual({ k: SUBTITLE_SYNC_MAX });
    expect(parseSubtitleSyncStore('{"k": -2000}')).toEqual({ k: SUBTITLE_SYNC_MIN });
  });

  it('rounds stored values to hundredths', () => {
    expect(parseSubtitleSyncStore('{"k": 1.234}')).toEqual({ k: 1.23 });
    expect(parseSubtitleSyncStore('{"k": 1.236}')).toEqual({ k: 1.24 });
  });
});

describe('serializeSubtitleSyncStore', () => {
  it('produces valid JSON', () => {
    expect(() => JSON.parse(serializeSubtitleSyncStore({ a: 1, b: -0.5 }))).not.toThrow();
  });

  it('round-trip preserves values', () => {
    const original = { 'm|t': 1.25, 'n|u': -0.75 };
    const parsed = parseSubtitleSyncStore(serializeSubtitleSyncStore(original));
    expect(parsed).toEqual(original);
  });
});
