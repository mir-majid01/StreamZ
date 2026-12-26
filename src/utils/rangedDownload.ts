/**
 * Parallel ranged download for direct media files.
 *
 * `File.downloadFileAsync` is a single connection: on a large catalog MKV or a
 * VIP MP4 the throughput is whatever one TCP stream to that host manages, and a
 * failure at 90% restarts from zero. Hosts in this app's chains (signed R2
 * buckets, workers.dev mirrors, cdn fronts) overwhelmingly support HTTP range
 * requests, so the transfer can be planned as fixed-size chunks, fetched by a
 * small worker pool in parallel, and written into one file at explicit offsets
 * through a `FileHandle` — the same multi-connection trick download managers
 * use, often a 3-5x speedup on a single-origin host.
 *
 * The write side is deliberately boring: one handle, one in-process mutex, and
 * a full zero-fill preallocation before any data lands. The handle docs say a
 * write at an offset past EOF appends at EOF instead, so the file must already
 * be as large as the highest offset any chunk will write at — preallocating up
 * front makes every chunk land exactly where its Range asked it to, whatever
 * order the workers finish in. Zero-fill costs one extra sequential pass, which
 * is far cheaper than the multi-connection time it unlocks.
 */
import { File, FileMode } from 'expo-file-system';

export interface RangedChunk {
  /** Chunk ordinal, for stable ordering and tests. */
  index: number;
  /** First byte offset, inclusive. */
  start: number;
  /** Last byte offset, inclusive (HTTP Range semantics). */
  end: number;
}

export interface RangeProbe {
  supported: boolean;
  totalSize: number;
}

/** Files smaller than this gain nothing from parallel connections. */
export const RANGED_MIN_FILE_BYTES = 10 * 1024 * 1024;

export const DEFAULT_RANGED_CONCURRENCY = 4;
export const DEFAULT_RANGED_CHUNK_BYTES = 4 * 1024 * 1024;

/** Parse the total out of a Content-Range header value (`bytes 0-0/N` or the unsatisfied `bytes asterisk/N` form). */
export const parseContentRangeTotal = (value: string): number | null => {
  const match = /\/\s*(\d+)\s*$/i.exec(String(value ?? '').trim());
  if (!match) return null;
  const total = Number.parseInt(match[1], 10);
  return Number.isFinite(total) && total > 0 ? total : null;
};

/**
 * Pure chunk planner: cover [0, totalSize) with fixed-size ranges, the last one
 * taking the remainder. `done` (indices already durably written by an earlier
 * attempt) is skipped so a retry only re-fetches what is actually missing.
 */
export const planRangedChunks = (
  totalSize: number,
  chunkBytes: number,
  done: ReadonlySet<number> = new Set(),
): RangedChunk[] => {
  const size = Math.max(0, Math.floor(totalSize));
  const step = Math.max(1, Math.floor(chunkBytes));
  const chunks: RangedChunk[] = [];
  for (let start = 0; start < size; start += step) {
    const index = Math.floor(start / step);
    if (done.has(index)) continue;
    chunks.push({
      index,
      start,
      end: Math.min(start + step, size) - 1,
    });
  }
  return chunks;
};

/**
 * One small ranged request to learn whether the host honours `Range` at all and
 * how large the object is. A 200 answer means "no range support" — the caller
 * falls back to the single-stream path. Network errors resolve to
 * `supported: false` rather than throwing: a probe must never fail a download
 * that the plain path could still complete.
 */
export const probeRangeSupport = async (
  url: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<RangeProbe> => {
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { ...headers, Range: 'bytes=0-0' },
      signal,
    });
    // The body is one byte; drain it so the connection can be reused.
    try {
      await res.arrayBuffer();
    } catch {
      /* the probe only needs the status line */
    }
    if (res.status !== 206) return { supported: false, totalSize: 0 };
    const total = parseContentRangeTotal(res.headers.get('content-range') ?? '');
    if (total == null) return { supported: false, totalSize: 0 };
    return { supported: true, totalSize: total };
  } catch {
    return { supported: false, totalSize: 0 };
  }
};

/**
 * Tiny async mutex: network workers finish out of order, and two `writeBytes`
 * calls racing on one FileHandle could interleave an `offset` assignment with
 * the previous write, landing bytes at the wrong position. Serializing only
 * the disk writes keeps the network fully parallel — writes are fast next to
 * the fetches they follow.
 */
class WriteMutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export interface RangedDownloadOptions {
  headers?: Record<string, string>;
  /** Known object size from a previous probe; re-probed when omitted. */
  totalSize?: number;
  concurrency?: number;
  chunkBytes?: number;
  signal?: AbortSignal;
  onProgress?: (bytesWritten: number, totalBytes: number) => void;
}

/**
 * Download `url` into `destFile` (which must be a staging path — the caller
 * moves it into place only after its own integrity checks pass) using parallel
 * range requests. Throws when the host turns out not to support ranges so the
 * caller can fall back; the destination file is removed on failure.
 */
export const downloadFileRanged = async (
  url: string,
  destFile: File,
  options: RangedDownloadOptions = {},
): Promise<number> => {
  const signal = options.signal;
  const probe = options.totalSize
    ? { supported: true, totalSize: options.totalSize }
    : await probeRangeSupport(url, options.headers, signal);
  if (!probe.supported) {
    throw new Error('Range requests unsupported');
  }
  const totalSize = probe.totalSize;

  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? DEFAULT_RANGED_CONCURRENCY, 8),
  );
  const chunkBytes = Math.max(
    256 * 1024,
    options.chunkBytes ?? DEFAULT_RANGED_CHUNK_BYTES,
  );

  try {
    if (destFile.exists) destFile.delete();
  } catch {
    /* a stale part file must not block a fresh transfer */
  }
  destFile.create();

  const zeroChunk = new Uint8Array(Math.min(chunkBytes, 1024 * 1024));
  const mutex = new WriteMutex();
  const handle = destFile.open(FileMode.ReadWrite);

  let bytesWritten = 0;
  let cancelled = false;
  const onAbort = () => {
    cancelled = true;
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    // Preallocate: from here on every chunk write targets an offset inside the
    // file, so the handle's append-at-EOF rule cannot displace data.
    for (let filled = 0; filled < totalSize; filled += zeroChunk.length) {
      if (cancelled) throw new Error('Download cancelled');
      const len = Math.min(zeroChunk.length, totalSize - filled);
      await mutex.run(async () => {
        handle.offset = filled;
        await handle.writeBytes(
          len === zeroChunk.length ? zeroChunk : zeroChunk.subarray(0, len),
        );
      });
    }

    const tasks = planRangedChunks(totalSize, chunkBytes);
    let next = 0;
    let failed: Error | null = null;

    const worker = async (): Promise<void> => {
      while (!cancelled && !failed) {
        const my = next;
        next += 1;
        if (my >= tasks.length) return;
        const chunk = tasks[my];
        try {
          const res = await fetch(url, {
            method: 'GET',
            headers: {
              ...(options.headers ?? {}),
              Range: `bytes=${chunk.start}-${chunk.end}`,
            },
            signal,
          });
          if (!res.ok && res.status !== 206) {
            throw new Error(`Chunk HTTP ${res.status}`);
          }
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.length === 0) {
            throw new Error(`Chunk ${chunk.index} came back empty`);
          }
          if (cancelled) return;
          await mutex.run(async () => {
            handle.offset = chunk.start;
            await handle.writeBytes(bytes);
          });
          bytesWritten += bytes.length;
          options.onProgress?.(bytesWritten, totalSize);
        } catch (e) {
          if (!failed) {
            failed = e instanceof Error ? e : new Error(String(e));
          }
          return;
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()),
    );
    if (failed) throw failed;
    if (cancelled) throw new Error('Download cancelled');
  } catch (e) {
    try {
      if (destFile.exists) destFile.delete();
    } catch {
      /* best effort */
    }
    throw e;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      handle.close();
    } catch {
      /* closing twice must not mask the real error */
    }
  }

  return bytesWritten;
};
