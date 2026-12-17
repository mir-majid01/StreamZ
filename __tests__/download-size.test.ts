/**
 * The approximate download size shown per quality in the picker.
 *
 * The exact total only exists once a job is running (native `expectedBytes` or
 * an HLS HEAD probe); the picker shows a ballpark from the variant's peak
 * bandwidth and the title's runtime so the user can judge it before committing.
 * These tests pin the estimate and its "not enough information" cases.
 */

import { estimateDownloadSizeBytes } from '@/src/utils/downloadSize';

describe('estimateDownloadSizeBytes', () => {
  it('computes size from peak bandwidth and runtime', () => {
    // 8 Mbps for 100 minutes = 8_000_000 * 6000 / 8 = 6_000_000_000 bytes.
    expect(estimateDownloadSizeBytes(8_000_000, 100)).toBe(6_000_000_000);
  });

  it('scales with quality — a higher bitrate means a larger file', () => {
    const low = estimateDownloadSizeBytes(2_000_000, 90);
    const high = estimateDownloadSizeBytes(8_000_000, 90);
    expect(high!).toBeGreaterThan(low!);
    expect(high! / low!).toBeCloseTo(4, 1);
  });

  it('returns null when the bandwidth is unknown', () => {
    expect(estimateDownloadSizeBytes(0, 100)).toBeNull();
    expect(estimateDownloadSizeBytes(-1, 100)).toBeNull();
    expect(estimateDownloadSizeBytes(NaN, 100)).toBeNull();
  });

  it('returns null when the runtime is unknown', () => {
    expect(estimateDownloadSizeBytes(8_000_000, null)).toBeNull();
    expect(estimateDownloadSizeBytes(8_000_000, undefined)).toBeNull();
    expect(estimateDownloadSizeBytes(8_000_000, 0)).toBeNull();
    expect(estimateDownloadSizeBytes(8_000_000, -5)).toBeNull();
    expect(estimateDownloadSizeBytes(8_000_000, NaN)).toBeNull();
  });

  it('never returns a negative or non-finite size', () => {
    const result = estimateDownloadSizeBytes(5_000_000, 45);
    expect(result).toBeGreaterThan(0);
    expect(Number.isFinite(result)).toBe(true);
  });
});

describe('the picker shows the estimate per quality', () => {
  // Source invariants, consistent with this repo's no-RNTL convention: the
  // sheet must actually render the estimate and the screen must feed it a
  // runtime, or the feature is dead code.
  const fs = require('fs');
  const path = require('path');
  const ROOT = path.join(__dirname, '..');
  const sheet = fs.readFileSync(
    path.join(ROOT, 'src/components/DownloadQualitySheet.tsx'),
    'utf8',
  );
  const detail = fs.readFileSync(
    path.join(ROOT, 'src/screens/DetailScreen.tsx'),
    'utf8',
  );

  it('renders an approximate size beside the bitrate', () => {
    expect(sheet).toContain('estimateDownloadSizeBytes');
    expect(sheet).toContain('formatBytes');
    // Labelled as an estimate, never presented as exact.
    expect(sheet).toMatch(/≈/);
  });

  it('is fed the title runtime from the detail screen', () => {
    expect(detail).toContain('downloadDurationMinutes');
    expect(detail).toMatch(/durationMinutes=\{downloadDurationMinutes\}/);
  });
});