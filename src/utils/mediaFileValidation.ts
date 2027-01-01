/**
 * Bounded on-disk media validation and non-destructive `.part` promotion.
 *
 * Shared by `DownloadService` and `VipDownloadService` so both paths:
 *   - read only bounded head/tail/header windows (never whole-file `.bytes()`)
 *   - walk ISO-BMFF top-level box headers via seekable `FileHandle` reads
 *   - validate MPEG-TS `0x47` sync bytes at 188-byte packet intervals
 *   - close every `FileHandle` in `finally` on success, failure, and cancel
 *   - never delete or overwrite an existing valid download unless the staged
 *     `.part` file passes validation and promotes cleanly
 */

import { File, FileMode } from 'expo-file-system';
import {
  hasTopLevelIsoBmffBox,
  looksLikeErrorBody,
  MPEG_TS_PACKET_SIZE,
  needsMoovTrailerCheck,
  validateTsTransfer,
  type RangeReader,
} from '@/src/utils/downloadIntegrity';
import { sniffContainerExt } from '@/src/utils/downloadSource';

export const BOUNDED_HEAD_BYTES = 8192;
const TS_TAIL_CHECK_BYTES = MPEG_TS_PACKET_SIZE * 16;
const IOS_UNSUPPORTED_EXTS = new Set(['webm', 'mkv', 'avi']);

const safeClose = (handle: { close: () => void } | null): void => {
  if (!handle) return;
  try {
    handle.close();
  } catch {
    /* closing twice or after native teardown must not mask the primary error */
  }
};

const abortIfCancelled = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw new Error('Download cancelled');
  }
};

/**
 * Execute `fn` with a bounded range reader over `file`. Uses a seekable
 * read-only `FileHandle` whenever exposed, always closing it in `finally`
 * on success, error, or abort. Falls back to `file.slice(...)` only when
 * `file.open` is absent (never calls `file.bytes()`).
 */
export const withBoundedFileReader = async <T>(
  file: File,
  signal: AbortSignal | undefined,
  fn: (fileSize: number, readRange: RangeReader) => Promise<T>,
): Promise<T> => {
  abortIfCancelled(signal);
  const canOpen = typeof file.open === 'function';
  if (canOpen) {
    const handle = file.open(FileMode.ReadOnly);
    try {
      const fileSize =
        typeof handle.size === 'number' && Number.isFinite(handle.size)
          ? handle.size
          : (file.size ?? 0);
      const readRange: RangeReader = (offset, length) => {
        abortIfCancelled(signal);
        if (offset < 0 || length <= 0 || offset >= fileSize) {
          return new Uint8Array(0);
        }
        const clamped = Math.min(length, fileSize - offset);
        handle.offset = offset;
        return handle.readBytes(clamped);
      };
      return await fn(fileSize, readRange);
    } finally {
      safeClose(handle);
    }
  }

  const fileSize = file.size ?? 0;
  const readRange: RangeReader = async (offset, length) => {
    abortIfCancelled(signal);
    if (offset < 0 || length <= 0 || offset >= fileSize) {
      return new Uint8Array(0);
    }
    const end = Math.min(fileSize, offset + length);
    return new Uint8Array(await file.slice(offset, end).arrayBuffer());
  };
  return fn(fileSize, readRange);
};

/**
 * Read at most `maxBytes` from the head of `file` alongside its total byte
 * size, without loading multi-GB bodies into JavaScript memory.
 */
export const readBoundedFileHead = async (
  file: File,
  maxBytes = BOUNDED_HEAD_BYTES,
  signal?: AbortSignal,
): Promise<{ head: Uint8Array; fileSize: number }> =>
  withBoundedFileReader(file, signal, async (fileSize, readRange) => {
    if (fileSize <= 0) return { head: new Uint8Array(0), fileSize: 0 };
    const head = await readRange(0, Math.min(maxBytes, fileSize));
    return { head, fileSize };
  });

export interface MediaFileValidationOptions {
  minBytes?: number;
  reportedTotal?: number;
  signal?: AbortSignal;
  rejectIosUnsupported?: boolean;
}

export interface MediaFileValidationResult {
  fileSize: number;
  container: string;
}

/**
 * Validate a staged `.part` media file strictly on disk via bounded reads:
 *   1. minimum size floor and non-error body head
 *   2. recognised media container signature
 *   3. ISO-BMFF top-level `moov` box walk (32-bit, 64-bit, size === 0)
 *   4. MPEG-TS 188-byte packet-interval `0x47` sync trailer verification
 *   5. exact `reportedTotal` check when known
 */
export const validateMediaFileWithHandle = async (
  partFile: File,
  options: MediaFileValidationOptions = {},
): Promise<MediaFileValidationResult> => {
  const minBytes = options.minBytes ?? 1024;
  const reportedTotal = options.reportedTotal ?? 0;

  return withBoundedFileReader(partFile, options.signal, async (fileSize, readRange) => {
    if (fileSize < minBytes) {
      throw new Error(`Downloaded file is too small (${fileSize} bytes)`);
    }

    const head = await readRange(0, Math.min(BOUNDED_HEAD_BYTES, fileSize));
    if (looksLikeErrorBody(head)) {
      throw new Error(
        `Downloaded file looks like an error page (${fileSize} bytes)`,
      );
    }

    const sniffed = sniffContainerExt(head);
    if (!sniffed) {
      throw new Error('Downloaded file is not a recognised media container');
    }
    if (options.rejectIosUnsupported && IOS_UNSUPPORTED_EXTS.has(sniffed)) {
      throw new Error(
        `${sniffed.toUpperCase()} cannot be played offline on iOS`,
      );
    }

    if (needsMoovTrailerCheck(sniffed)) {
      const walk = await hasTopLevelIsoBmffBox(fileSize, readRange, 'moov', {
        signal: options.signal,
      });
      if (!walk.found) {
        if (walk.reason === 'aborted') {
          throw new Error('Download cancelled');
        }
        throw new Error(
          `Incomplete download (missing video header/trailer: ${walk.reason})`,
        );
      }
    } else if (sniffed === 'ts') {
      const tailLen = Math.min(fileSize, TS_TAIL_CHECK_BYTES);
      const tail = await readRange(fileSize - tailLen, tailLen);
      if (!validateTsTransfer(tail, fileSize)) {
        throw new Error(
          'Incomplete download (invalid MPEG-TS packet trailer)',
        );
      }
    }

    if (reportedTotal > 0 && fileSize < reportedTotal) {
      throw new Error(
        `Incomplete download (${fileSize} of ${reportedTotal} bytes)`,
      );
    }

    return { fileSize, container: sniffed };
  });
};

/**
 * Recover from a process kill/crash during `promoteValidatedPartFile`:
 *   - if `destFile` is missing and `<dest>.bak` exists (crash occurred between
 *     backing up the original file and moving `.part` into place), restore the
 *     original valid download back to `destFile`.
 *   - if both `destFile` and `<dest>.bak` exist (crash occurred after moving
 *     `.part` into place and before deleting `.bak`), keep `destFile` and
 *     remove the stale backup.
 */
export const recoverPendingPromotion = async (
  destFile: File,
): Promise<'restored' | 'cleaned_backup' | 'none'> => {
  const backupFile = new File(`${destFile.uri}.bak`);
  if (!backupFile.exists) return 'none';

  if (!destFile.exists) {
    await backupFile.move(destFile);
    return 'restored';
  }

  try {
    backupFile.delete();
  } catch {
    /* best-effort cleanup of stale backup */
  }
  return 'cleaned_backup';
};

/**
 * Promote a validated `.part` file onto `destFile` without risking an existing
 * valid download: when `destFile` already exists, park it at `<dest>.bak`
 * first and restore it if moving `partFile` fails. Also recovers any prior
 * interrupted promotion before starting a new swap.
 */
export const promoteValidatedPartFile = async (
  partFile: File,
  destFile: File,
): Promise<void> => {
  await recoverPendingPromotion(destFile);
  if (!destFile.exists) {
    await partFile.move(destFile);
    return;
  }

  const backupFile = new File(`${destFile.uri}.bak`);
  await destFile.move(backupFile);
  try {
    await partFile.move(destFile);
  } catch (err) {
    try {
      if (backupFile.exists) {
        await backupFile.move(destFile);
      }
    } catch {
      /* best-effort restore */
    }
    throw err;
  }

  try {
    if (backupFile.exists) backupFile.delete();
  } catch {
    /* best-effort backup cleanup after successful promotion */
  }
};
