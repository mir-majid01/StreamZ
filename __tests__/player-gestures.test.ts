import {
  computeHorizontalDragTarget,
  DOUBLE_TAP_ACCUMULATE_WINDOW_MS,
  DOUBLE_TAP_SEEK_SECONDS,
  formatSignedSeekOffset,
  HOLD_TO_2X_RATE,
  HORIZONTAL_DRAG_SPAN_SECONDS,
  nextSeekFeedbackState,
  resolveDoubleTapZone,
  resolveEffectivePlaybackRate,
  resolveHorizontalDragSpanSeconds,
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

  it('computes precise horizontal drag seek offsets clamped to video duration', () => {
    expect(resolveHorizontalDragSpanSeconds(7200)).toBe(HORIZONTAL_DRAG_SPAN_SECONDS);
    expect(resolveHorizontalDragSpanSeconds(60)).toBe(60);

    // Dragging right 50% across screen on a 2-hour movie scrubs +75s cleanly.
    expect(
      computeHorizontalDragTarget({
        startSeconds: 300,
        deltaX: 400,
        containerWidth: 800,
        durationSeconds: 7200,
      }),
    ).toEqual({
      startSeconds: 300,
      targetSeconds: 375,
      deltaSeconds: 75,
    });

    // Dragging left clamps cleanly at 0 without going negative.
    expect(
      computeHorizontalDragTarget({
        startSeconds: 20,
        deltaX: -400,
        containerWidth: 800,
        durationSeconds: 7200,
      }),
    ).toEqual({
      startSeconds: 20,
      targetSeconds: 0,
      deltaSeconds: -20,
    });

    expect(formatSignedSeekOffset(42)).toBe('+42s');
    expect(formatSignedSeekOffset(-75)).toBe('-1m 15s');
    expect(formatSignedSeekOffset(0)).toBe('0s');
  });
});
