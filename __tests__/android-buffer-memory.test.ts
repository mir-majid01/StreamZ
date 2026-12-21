/**
 * Android buffer sizing (audit finding B1).
 *
 * `minBufferMs`/`maxBufferMs` in ExoPlayer's `bufferConfig` are *resident*
 * buffers: everything read ahead stays in RAM until it is played. The old
 * mapping turned the user's forward-buffer setting (seconds) straight into
 * milliseconds with no ceiling, so a 300 s setting became `maxBufferMs:
 * 600000` — roughly 300 MB of media for an 8 Mbps title — on every device,
 * including 2 GB handsets where the OS then kills the app mid-film.
 *
 * These tests pin that the bounds are always finite, always ordered, and
 * always scaled to the RAM `expo-device` reports.
 */

import {
  FORWARD_BUFFER_STEP_SECONDS,
  MAX_FORWARD_BUFFER_SECONDS,
  MIN_FORWARD_BUFFER_SECONDS,
  getAndroidBufferConfigValues,
} from '@/src/utils/deviceRecommendations';

const GB = 1024 ** 3;

describe('getAndroidBufferConfigValues', () => {
  it('never asks a small device for more read-ahead than it can hold', () => {
    const twoGb = getAndroidBufferConfigValues(MAX_FORWARD_BUFFER_SECONDS, 2 * GB);
    // 300 s of setting must not become 300 s (let alone 600 s) of resident buffer.
    expect(twoGb.minBufferMs).toBeLessThanOrEqual(120_000);
    expect(twoGb.maxBufferMs).toBeLessThanOrEqual(120_000);
  });

  it('scales the ceiling with RAM', () => {
    const low = getAndroidBufferConfigValues(MAX_FORWARD_BUFFER_SECONDS, 1.5 * GB);
    const mid = getAndroidBufferConfigValues(MAX_FORWARD_BUFFER_SECONDS, 4 * GB);
    const high = getAndroidBufferConfigValues(MAX_FORWARD_BUFFER_SECONDS, 12 * GB);
    expect(low.maxBufferMs).toBeLessThan(mid.maxBufferMs);
    expect(mid.maxBufferMs).toBeLessThan(high.maxBufferMs);
    // Even the most generous ceiling still bounds the buffer.
    expect(high.maxBufferMs).toBeLessThanOrEqual(MAX_FORWARD_BUFFER_SECONDS * 1000);
  });

  it('honours a modest setting exactly on a capable device', () => {
    const values = getAndroidBufferConfigValues(30, 8 * GB);
    expect(values.minBufferMs).toBe(30_000);
    expect(values.maxBufferMs).toBe(60_000);
  });

  it('keeps maxBufferMs >= minBufferMs for every setting and device', () => {
    const memories = [null, 0, 1 * GB, 2 * GB, 3.5 * GB, 6 * GB, 16 * GB];
    const settings = [MIN_FORWARD_BUFFER_SECONDS, 45, 120, MAX_FORWARD_BUFFER_SECONDS];
    for (const memory of memories) {
      for (const seconds of settings) {
        const values = getAndroidBufferConfigValues(seconds, memory);
        expect(values.maxBufferMs).toBeGreaterThanOrEqual(values.minBufferMs);
        expect(values.minBufferMs).toBeGreaterThan(0);
        for (const key of Object.keys(values) as (keyof typeof values)[]) {
          expect(Number.isFinite(values[key])).toBe(true);
          expect(values[key]).toBeGreaterThan(0);
        }
      }
    }
  });

  it('leaves the measured start and rebuffer thresholds alone', () => {
    // B3: these were tuned from observed rebuffer behaviour and must not be
    // changed as a side effect of the memory fix.
    const values = getAndroidBufferConfigValues(60, 4 * GB);
    expect(values.bufferForPlaybackMs).toBe(1200);
    expect(values.bufferForPlaybackAfterRebufferMs).toBe(2500);
  });

  it('sizes the on-disk cache down for small devices', () => {
    const low = getAndroidBufferConfigValues(30, 1.5 * GB);
    const high = getAndroidBufferConfigValues(30, 8 * GB);
    expect(low.cacheSizeMB).toBeLessThan(high.cacheSizeMB);
    expect(high.cacheSizeMB).toBe(200);
  });

  it('uses conservative defaults when RAM is unknown', () => {
    const values = getAndroidBufferConfigValues(MAX_FORWARD_BUFFER_SECONDS, null);
    // Hysteresis preserved under the cap: min stays at half of max so the
    // loader bursts then coasts instead of loading near-continuously.
    expect(values.minBufferMs).toBe(60_000);
    expect(values.maxBufferMs).toBe(120_000);
  });

  it('stays a step-aligned, user-meaningful setting', () => {
    // Guards the Settings contract the buffer option is built on.
    expect(FORWARD_BUFFER_STEP_SECONDS).toBe(10);
    expect(MIN_FORWARD_BUFFER_SECONDS).toBeLessThan(MAX_FORWARD_BUFFER_SECONDS);
  });
});
