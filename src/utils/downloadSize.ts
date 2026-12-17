/**
 * Rough download size for a quality option, shown before the download starts.
 *
 * The downloader learns the *exact* total from the native `expectedBytes` (for
 * a direct MP4) or a HEAD-probe pass (for HLS), but that only exists once a job
 * is running. The quality picker can still give the user a ballpark from the
 * variant's advertised peak bandwidth and the title's runtime, so they can
 * judge "is this worth downloading on mobile data" before committing.
 *
 * This is deliberately an estimate, and the UI labels it as one: HLS `BANDWIDTH`
 * is a *peak* figure and real encodes are variable-bitrate, so the true size can
 * differ. It is a guide, never a promise — the exact figure takes over once the
 * job starts.
 */

/**
 * Estimated download size in bytes for a variant, or `null` when there is not
 * enough information to estimate (no bandwidth, or no known runtime).
 *
 * `bandwidthBps` is bits-per-second; size is `bandwidth * seconds / 8`.
 */
export const estimateDownloadSizeBytes = (
  bandwidthBps: number,
  durationMinutes: number | null | undefined,
): number | null => {
  if (!Number.isFinite(bandwidthBps) || bandwidthBps <= 0) return null;
  if (
    durationMinutes == null ||
    !Number.isFinite(durationMinutes) ||
    durationMinutes <= 0
  ) {
    return null;
  }
  const seconds = durationMinutes * 60;
  return Math.round((bandwidthBps * seconds) / 8);
};