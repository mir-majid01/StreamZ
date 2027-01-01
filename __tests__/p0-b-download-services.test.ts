/**
 * Batch P0-B MOCK behavioral suite for:
 *   - `mediaFileValidation.ts`: bounded reads (no `.bytes()`), `FileHandle`
 *     closure on success / validation failure / abort, non-destructive
 *     `promoteValidatedPartFile` rollback when move fails
 *   - `VipDownloadService.ts`: `.part` staging, MP4/container/error-body
 *     validation, preserving existing valid download file + completed entry
 *     when re-download fails or is cancelled
 *   - `DownloadService.ts`: single-file path never calls `destFile.bytes()`,
 *     never deletes existing valid `destFile` before `.part` passes validation,
 *     accepts 512 KB tail-moov MP4, rejects truncated MP4 without destroying
 *     prior valid file
 */

const fsStore = new Map<string, Uint8Array>();
const handleStats = { opened: 0, closed: 0, bytesCalls: 0 };
const moveFailures = new Set<string>();
const mockStorage = new Map<string, string>();
let nextDownloadPayload: Uint8Array = new Uint8Array(0);
let nextDownloadAbort = false;

class MockFile {
  uri: string;
  constructor(...parts: Array<string | { uri: string }>) {
    this.uri = parts
      .map((p) => (typeof p === 'string' ? p : p.uri))
      .join('/')
      .replace(/^(file:\/\/\/|[a-z]+:\/\/)?(.*)$/, (_m, scheme = '', rest: string) =>
        `${scheme}${rest.replace(/\/+/g, '/')}`,
      );
  }
  get exists(): boolean {
    return fsStore.has(this.uri);
  }
  get size(): number | null {
    const data = fsStore.get(this.uri);
    return data ? data.length : null;
  }
  bytes(): Promise<Uint8Array> {
    handleStats.bytesCalls += 1;
    throw new Error('Unexpected whole-file .bytes() call in P0-B test');
  }
  delete(): void {
    fsStore.delete(this.uri);
  }
  move(dest: MockFile): Promise<void> {
    if (moveFailures.has(`${this.uri}->${dest.uri}`)) {
      return Promise.reject(new Error('Simulated move failure'));
    }
    const data = fsStore.get(this.uri);
    if (!data) return Promise.reject(new Error(`Source missing: ${this.uri}`));
    fsStore.set(dest.uri, data);
    fsStore.delete(this.uri);
    return Promise.resolve();
  }
  slice(start: number, end: number): Blob {
    const data = fsStore.get(this.uri) ?? new Uint8Array(0);
    const view = data.subarray(start, end);
    return {
      arrayBuffer: async () => view.slice().buffer,
    } as unknown as Blob;
  }
  open() {
    const uri = this.uri;
    const data = fsStore.get(uri) ?? new Uint8Array(0);
    handleStats.opened += 1;
    let offset = 0;
    let closed = false;
    return {
      get size() {
        return data.length;
      },
      get offset() {
        return offset;
      },
      set offset(v: number) {
        offset = v;
      },
      readBytes(length: number) {
        if (closed) throw new Error('Read on closed handle');
        return data.subarray(offset, Math.min(data.length, offset + length)).slice();
      },
      close() {
        if (!closed) {
          closed = true;
          handleStats.closed += 1;
        }
      },
    };
  }
  static async downloadFileAsync(
    _url: string,
    dest: MockFile,
    opts?: { onProgress?: (p: { bytesWritten: number; totalBytes: number }) => void; signal?: AbortSignal },
  ) {
    if (nextDownloadAbort || opts?.signal?.aborted) {
      fsStore.set(dest.uri, new Uint8Array(5000).fill(0x55));
      throw new Error('Download cancelled');
    }
    fsStore.set(dest.uri, nextDownloadPayload.slice());
    opts?.onProgress?.({
      bytesWritten: nextDownloadPayload.length,
      totalBytes: nextDownloadPayload.length,
    });
    return dest;
  }
}

class MockDirectory {
  uri: string;
  constructor(...parts: Array<string | { uri: string }>) {
    this.uri = parts
      .map((p) => (typeof p === 'string' ? p : p.uri))
      .join('/')
      .replace(/\/+/g, '/');
  }
  get exists(): boolean {
    return true;
  }
  create(): void {}
}

jest.mock('expo-file-system', () => ({
  Directory: MockDirectory,
  File: MockFile,
  FileMode: { ReadOnly: 'r', ReadWrite: 'rw' },
  Paths: { document: 'file:///mock-docs' },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStorage.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      mockStorage.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      mockStorage.delete(k);
    }),
  },
}));

jest.mock('@/src/utils/rangedDownload', () => ({
  RANGED_MIN_FILE_BYTES: 1024 * 1024 * 50,
  probeRangeSupport: jest.fn(async () => ({ supported: false, totalSize: 0 })),
  downloadFileRanged: jest.fn(),
}));

jest.mock('@kesha-antonov/react-native-background-downloader', () => ({
  getExistingDownloadTasks: jest.fn(async () => []),
}));
jest.mock('@/src/services/DownloadNotifier', () => ({
  clearJobNotificationDedupe: jest.fn(),
  computeDownloadPct: () => 0,
  dismissJobNotification: jest.fn(),
  ensureChannel: jest.fn(async () => {}),
  publishJobNotification: jest.fn(),
}));
jest.mock('@/src/utils/apkIntegrity', () => ({
  startNativeDownloadKeepAlive: jest.fn(),
  stopNativeDownloadKeepAlive: jest.fn(),
}));
jest.mock('@/src/services/LocalDownloadServer', () => ({
  serveLocalHls: jest.fn(),
  stopLocalHlsServer: jest.fn(),
}));
jest.mock('@/src/services/WyzieService', () => ({
  WyzieService: { search: jest.fn(async () => []) },
}));
jest.mock('@/src/utils/downloadRetry', () => ({
  downloadRetryDelayMs: () => 0,
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const {
  promoteValidatedPartFile,
  readBoundedFileHead,
  recoverPendingPromotion,
  validateMediaFileWithHandle,
} = require('@/src/utils/mediaFileValidation') as typeof import('@/src/utils/mediaFileValidation');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const {
  downloadVipVideo,
  listVipDownloads,
} = require('@/src/services/VipDownloadService') as typeof import('@/src/services/VipDownloadService');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DownloadService } = require('@/src/services/DownloadService') as typeof import('@/src/services/DownloadService');

const ascii4 = (type: string): Uint8Array => Uint8Array.from(type, (c) => c.charCodeAt(0));
const makeBox = (type: string, payloadSize: number, fillByte = 0x11): Uint8Array => {
  const out = new Uint8Array(8 + payloadSize);
  out.fill(fillByte, 8);
  new DataView(out.buffer).setUint32(0, out.length, false);
  out.set(ascii4(type), 4);
  return out;
};
const makeFtyp = (): Uint8Array => {
  const out = new Uint8Array(20);
  new DataView(out.buffer).setUint32(0, 20, false);
  out.set(ascii4('ftyp'), 4);
  out.set(ascii4('isom'), 8);
  new DataView(out.buffer).setUint32(12, 0x200, false);
  out.set(ascii4('isom'), 16);
  return out;
};
const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
};

const expectBytesEqual = (actual: Uint8Array | undefined, expected: Uint8Array): void => {
  expect(actual).toBeDefined();
  expect(actual!.length).toBe(expected.length);
  expect(Buffer.compare(actual!, expected)).toBe(0);
};

const VALID_LARGE_MOOV_MP4 = concat(
  makeFtyp(),
  makeBox('mdat', 20_000),
  makeBox('moov', 512 * 1024),
);
const VALID_SMALL_MP4 = concat(makeFtyp(), makeBox('moov', 4096), makeBox('mdat', 20_000));
const TRUNCATED_MP4 = concat(makeFtyp(), makeBox('mdat', 32_000));

beforeEach(() => {
  fsStore.clear();
  moveFailures.clear();
  mockStorage.clear();
  handleStats.opened = 0;
  handleStats.closed = 0;
  handleStats.bytesCalls = 0;
  nextDownloadPayload = VALID_LARGE_MOOV_MP4;
  nextDownloadAbort = false;
});

describe('P0-B MOCK — mediaFileValidation handle lifecycle & atomic promotion', () => {
  it('closes FileHandle on success, validation failure, and abort without calling .bytes()', async () => {
    const validFile = new MockFile('file:///tmp/valid.mp4');
    fsStore.set(validFile.uri, VALID_LARGE_MOOV_MP4);
    const head = await readBoundedFileHead(validFile as any, 8192);
    expect(head.head.length).toBe(8192);
    expect(head.fileSize).toBe(VALID_LARGE_MOOV_MP4.length);
    const validRes = await validateMediaFileWithHandle(validFile as any);
    expect(validRes.container).toBe('mp4');

    const badFile = new MockFile('file:///tmp/bad.mp4');
    fsStore.set(badFile.uri, TRUNCATED_MP4);
    await expect(validateMediaFileWithHandle(badFile as any)).rejects.toThrow(/missing video header/i);

    const makeTs = (packets: number): Uint8Array => {
      const out = new Uint8Array(188 * packets).fill(0xbb);
      for (let i = 0; i < packets; i += 1) out[i * 188] = 0x47;
      return out;
    };
    const validTs = new MockFile('file:///tmp/valid.ts');
    fsStore.set(validTs.uri, makeTs(16));
    expect((await validateMediaFileWithHandle(validTs as any)).container).toBe('ts');

    const corruptTs = new MockFile('file:///tmp/corrupt.ts');
    const badTsBytes = makeTs(16);
    badTsBytes[badTsBytes.length - 188] = 0x00;
    fsStore.set(corruptTs.uri, badTsBytes);
    await expect(validateMediaFileWithHandle(corruptTs as any)).rejects.toThrow(/MPEG-TS/i);

    const ac = new AbortController();
    ac.abort();
    await expect(
      validateMediaFileWithHandle(validFile as any, { signal: ac.signal }),
    ).rejects.toThrow(/cancelled/i);

    expect(handleStats.bytesCalls).toBe(0);
    expect(handleStats.opened).toBeGreaterThanOrEqual(3);
    expect(handleStats.closed).toBe(handleStats.opened);
  });

  it('restores existing valid destFile when promoteValidatedPartFile move fails', async () => {
    const dest = new MockFile('file:///mock-docs/existing.mp4');
    const part = new MockFile('file:///mock-docs/existing.mp4.part');
    fsStore.set(dest.uri, VALID_SMALL_MP4);
    fsStore.set(part.uri, VALID_LARGE_MOOV_MP4);
    moveFailures.add(`${part.uri}->${dest.uri}`);

    await expect(promoteValidatedPartFile(part as any, dest as any)).rejects.toThrow(/Simulated move failure/);
    expectBytesEqual(fsStore.get(dest.uri), VALID_SMALL_MP4);
    expect(fsStore.has(`${dest.uri}.bak`)).toBe(false);
    expect(fsStore.has(part.uri)).toBe(true);
  });

  it('recovers original valid download when process crashes between dest->.bak and .part->dest', async () => {
    const dest = new MockFile('file:///mock-docs/crash-mid-swap.mp4');
    const backup = new MockFile(`${dest.uri}.bak`);
    const part = new MockFile(`${dest.uri}.part`);
    // Simulate process kill right after original moved to .bak and before .part promoted.
    fsStore.set(backup.uri, VALID_SMALL_MP4);
    fsStore.set(part.uri, VALID_LARGE_MOOV_MP4);

    const status = await recoverPendingPromotion(dest as any);
    expect(status).toBe('restored');
    expectBytesEqual(fsStore.get(dest.uri), VALID_SMALL_MP4);
    expect(fsStore.has(backup.uri)).toBe(false);
    expect(fsStore.has(part.uri)).toBe(true);
  });

  it('cleans stale .bak and keeps promoted file when crash happens after .part->dest', async () => {
    const dest = new MockFile('file:///mock-docs/crash-post-swap.mp4');
    const backup = new MockFile(`${dest.uri}.bak`);
    fsStore.set(dest.uri, VALID_LARGE_MOOV_MP4);
    fsStore.set(backup.uri, VALID_SMALL_MP4);

    const status = await recoverPendingPromotion(dest as any);
    expect(status).toBe('cleaned_backup');
    expectBytesEqual(fsStore.get(dest.uri), VALID_LARGE_MOOV_MP4);
    expect(fsStore.has(backup.uri)).toBe(false);
  });

  it('DownloadService.hydrate and prepareLocalPlayback recover interrupted .bak promotions after restart', async () => {
    const svc = DownloadService as any;
    const jobId = 'p0b-restart-job';
    const localDir = 'file:///mock-docs/downloads/restart';
    const destUri = `${localDir}/video.mp4`;
    const backupUri = `${destUri}.bak`;

    // Crash state persisted: job marked completed, dest moved to .bak, .part left behind.
    fsStore.set(backupUri, VALID_SMALL_MP4);
    fsStore.set(`${destUri}.part`, VALID_LARGE_MOOV_MP4);
    mockStorage.set(
      'flick.downloads',
      JSON.stringify([
        {
          id: jobId,
          item: { id: 42, media_type: 'movie', title: 'Restart Movie' },
          title: 'Restart Movie',
          qualityLabel: '720p',
          kind: 'file',
          sourceUrl: 'https://cdn.example.invalid/restart.mp4',
          headers: {},
          localDir,
          localUri: destUri,
          status: 'completed',
          completedSegments: 1,
          totalSegments: 1,
          bytesWritten: VALID_SMALL_MP4.length,
          totalBytes: VALID_SMALL_MP4.length,
          createdAt: Date.now(),
        },
      ]),
    );
    svc.hydrated = false;
    svc.jobs.clear();

    await svc.hydrate();
    expectBytesEqual(fsStore.get(destUri), VALID_SMALL_MP4);
    expect(fsStore.has(backupUri)).toBe(false);

    // Also test prepareLocalPlayback recovery directly if crash happens before playback.
    fsStore.delete(destUri);
    fsStore.set(backupUri, VALID_SMALL_MP4);
    const src = await svc.prepareLocalPlayback(jobId);
    expect(src?.uri).toBe(destUri);
    expectBytesEqual(fsStore.get(destUri), VALID_SMALL_MP4);
    expect(fsStore.has(backupUri)).toBe(false);
  });

  it('VipDownloadService.listVipDownloads recovers interrupted .bak promotion after restart', async () => {
    const entryUri = 'file:///mock-docs/vip-vault/vip-crash-720p.mp4';
    const backupUri = `${entryUri}.bak`;
    fsStore.set(backupUri, VALID_SMALL_MP4);
    fsStore.set(`${entryUri}.part`, VALID_LARGE_MOOV_MP4);
    mockStorage.set(
      'streamz.vipDownloads.v1',
      JSON.stringify([
        {
          id: 'vip-crash',
          title: 'VIP Crash Test',
          thumbUrl: '',
          qualityLabel: '720p',
          durationLabel: '01:00',
          localUri: entryUri,
          sizeBytes: VALID_SMALL_MP4.length,
          status: 'completed',
          createdAt: Date.now(),
        },
      ]),
    );

    let items: any[] = [];
    jest.isolateModules(() => {
      // Re-require VipDownloadService with empty module cache to simulate restart.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const freshVip = require('@/src/services/VipDownloadService') as typeof import('@/src/services/VipDownloadService');
      items = freshVip.listVipDownloads() as any;
    });
    const resolved = await items;
    expect(resolved).toHaveLength(1);
    expect(resolved[0].status).toBe('completed');
    expectBytesEqual(fsStore.get(entryUri), VALID_SMALL_MP4);
    expect(fsStore.has(backupUri)).toBe(false);
  });
});

describe('P0-B MOCK — VipDownloadService staging, validation & preservation (DEF-37)', () => {
  it('promotes valid large-moov MP4 via .part and closes all handles', async () => {
    nextDownloadPayload = VALID_LARGE_MOOV_MP4;
    const entry = await downloadVipVideo({
      id: 'vip-1',
      title: 'Valid Test',
      thumbUrl: '',
      mp4Url: 'https://cdn.example.invalid/valid.mp4',
      qualityLabel: '720p',
      durationLabel: '01:00',
    });
    expect(entry.status).toBe('completed');
    expect(entry.sizeBytes).toBe(VALID_LARGE_MOOV_MP4.length);
    expectBytesEqual(fsStore.get(entry.localUri), VALID_LARGE_MOOV_MP4);
    expect(fsStore.has(`${entry.localUri}.part`)).toBe(false);
    expect(handleStats.bytesCalls).toBe(0);
    expect(handleStats.closed).toBe(handleStats.opened);
  });

  it('rejects truncated MP4 (>= 16 KB) and preserves prior valid VIP download and completed entry', async () => {
    nextDownloadPayload = VALID_SMALL_MP4;
    const first = await downloadVipVideo({
      id: 'vip-2',
      title: 'Preserve Test',
      thumbUrl: '',
      mp4Url: 'https://cdn.example.invalid/v1.mp4',
      qualityLabel: '720p',
      durationLabel: '01:00',
    });
    expect(first.status).toBe('completed');

    // Re-download fails validation (truncated MP4 > 16 KB): old file & entry must survive.
    nextDownloadPayload = TRUNCATED_MP4;
    await expect(
      downloadVipVideo({
        id: 'vip-2',
        title: 'Preserve Test',
        thumbUrl: '',
        mp4Url: 'https://cdn.example.invalid/v2.mp4',
        qualityLabel: '720p',
        durationLabel: '01:00',
      }),
    ).rejects.toThrow(/missing video header/i);

    expectBytesEqual(fsStore.get(first.localUri), VALID_SMALL_MP4);
    expect(fsStore.has(`${first.localUri}.part`)).toBe(false);
    const saved = (await listVipDownloads()).find((item) => item.id === 'vip-2');
    expect(saved?.status).toBe('completed');
    expect(saved?.sizeBytes).toBe(VALID_SMALL_MP4.length);
    expect(handleStats.bytesCalls).toBe(0);
    expect(handleStats.closed).toBe(handleStats.opened);
  });

  it('cleans .part and preserves prior valid VIP download on cancellation', async () => {
    nextDownloadPayload = VALID_SMALL_MP4;
    const first = await downloadVipVideo({
      id: 'vip-3',
      title: 'Cancel Test',
      thumbUrl: '',
      mp4Url: 'https://cdn.example.invalid/v1.mp4',
      qualityLabel: '720p',
      durationLabel: '01:00',
    });

    const ac = new AbortController();
    ac.abort();
    nextDownloadAbort = true;
    await expect(
      downloadVipVideo({
        id: 'vip-3',
        title: 'Cancel Test',
        thumbUrl: '',
        mp4Url: 'https://cdn.example.invalid/v2.mp4',
        qualityLabel: '720p',
        durationLabel: '01:00',
        signal: ac.signal,
      }),
    ).rejects.toThrow(/cancelled/i);

    expectBytesEqual(fsStore.get(first.localUri), VALID_SMALL_MP4);
    expect(fsStore.has(`${first.localUri}.part`)).toBe(false);
    expect(handleStats.closed).toBe(handleStats.opened);
  });
});

describe('P0-B MOCK — DownloadService single-file validation & non-destructive failure', () => {
  it('accepts 512 KB tail-moov MP4 without calling .bytes(), and preserves existing dest on truncated retry', async () => {
    const svc = DownloadService as any;
    const jobId = 'p0b-single-job';
    const localDir = 'file:///mock-docs/downloads/p0b';
    const destUri = `${localDir}/video.mp4`;
    svc.jobs.set(jobId, {
      id: jobId,
      item: { id: 1, media_type: 'movie', title: 'Test Movie' },
      title: 'Test Movie',
      qualityLabel: '720p',
      sourceUrl: 'https://cdn.example.invalid/movie.mp4',
      headers: {},
      localDir,
      status: 'queued',
      completedSegments: 0,
      totalSegments: 1,
      bytesWritten: 0,
      totalBytes: 0,
      createdAt: Date.now(),
    });

    // First transfer: valid 512 KB tail-moov MP4 succeeds with zero .bytes() calls.
    nextDownloadPayload = VALID_LARGE_MOOV_MP4;
    await svc.downloadSingleFile(jobId, 'https://cdn.example.invalid/movie.mp4', '720p');
    expect(svc.jobs.get(jobId)?.status).toBe('completed');
    expectBytesEqual(fsStore.get(destUri), VALID_LARGE_MOOV_MP4);
    expect(fsStore.has(`${destUri}.part`)).toBe(false);
    expect(handleStats.bytesCalls).toBe(0);
    expect(handleStats.closed).toBe(handleStats.opened);

    // Second transfer onto same destination fails validation (truncated MP4):
    // existing valid file at destUri MUST NOT be deleted!
    nextDownloadPayload = TRUNCATED_MP4;
    await svc.downloadSingleFile(jobId, 'https://cdn.example.invalid/movie.mp4', '720p');
    expectBytesEqual(fsStore.get(destUri), VALID_LARGE_MOOV_MP4);
    expect(fsStore.has(`${destUri}.part`)).toBe(false);
    expect(handleStats.bytesCalls).toBe(0);
    expect(handleStats.closed).toBe(handleStats.opened);
  });
});
