import {
  DOUBLE_TAP_ACCUMULATE_WINDOW_MS,
  DOUBLE_TAP_SEEK_SECONDS,
  HOLD_TO_2X_RATE,
  nextSeekFeedbackState,
  resolveDoubleTapZone,
  resolveEffectivePlaybackRate,
} from '@/src/utils/playerGestures';

describe('playerGestures', () => {
  it('resolves horizontal double-tap zones and ignores invalid container dimensions', () => {
    expect(resolveDoubleTapZone(100, 0)).toBeNull();
    expect(resolveDoubleTapZone(100, -10)).toBeNull();
    expect(resolveDoubleTapZone(Number.NaN, 800)).toBeNull();

    expect(resolveDoubleTapZone(100, 1000)).toBe('backward');
    expect(resolveDoubleTapZone(420, 1000)).toBe('backward');
    expect(resolveDoubleTapZone(500, 1000)).toBe('toggle');
    expect(resolveDoubleTapZone(580, 1000)).toBe('forward');
    expect(resolveDoubleTapZone(990, 1000)).toBe('forward');
  });

  it('engages 2x on hold and restores the previous playbackRate on release', () => {
    expect(HOLD_TO_2X_RATE).toBe(2);
    expect(resolveEffectivePlaybackRate(1, true)).toBe(2);
    expect(resolveEffectivePlaybackRate(1, false)).toBe(1);
    expect(resolveEffectivePlaybackRate(1.5, true)).toBe(2);
    expect(resolveEffectivePlaybackRate(1.5, false)).toBe(1.5);
  });

  it('accumulates consecutive same-direction double-tap seeks within window and resets on direction flip or expiry', () => {
    const t0 = 10_000;
    const first = nextSeekFeedbackState(null, 'forward', t0);
    expect(first).toMatchObject({ direction: 'forward', totalSeconds: DOUBLE_TAP_SEEK_SECONDS });

    const second = nextSeekFeedbackState(first, 'forward', t0 + 250);
    expect(second).toMatchObject({ direction: 'forward', totalSeconds: DOUBLE_TAP_SEEK_SECONDS * 2 });

    const flipped = nextSeekFeedbackState(second, 'backward', t0 + 400);
    expect(flipped).toMatchObject({ direction: 'backward', totalSeconds: DOUBLE_TAP_SEEK_SECONDS });

    const expired = nextSeekFeedbackState(flipped, 'backward', t0 + 400 + DOUBLE_TAP_ACCUMULATE_WINDOW_MS + 10);
    expect(expired).toMatchObject({ direction: 'backward', totalSeconds: DOUBLE_TAP_SEEK_SECONDS });
  });
});
