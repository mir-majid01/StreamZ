import {
  parseContentRangeTotal,
  planRangedChunks,
  probeRangeSupport,
  RANGED_MIN_FILE_BYTES,
} from '@/src/utils/rangedDownload';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('planRangedChunks', () => {
  it('covers the whole size with fixed ranges and a remainder tail', () => {
    const chunks = planRangedChunks(10 * 1024 * 1024 + 1, 4 * 1024 * 1024);
    expect(chunks.map((c) => c.end - c.start + 1)).toEqual([
      4 * 1024 * 1024,
      4 * 1024 * 1024,
      2 * 1024 * 1024 + 1,
    ]);
    expect(chunks[0]).toEqual({ index: 0, start: 0, end: 4 * 1024 * 1024 - 1 });
    expect(chunks[2].end).toBe(10 * 1024 * 1024);
  });

  it('produces no chunks for an empty object', () => {
    expect(planRangedChunks(0, 1024)).toEqual([]);
  });

  it('skips indices already completed by an earlier attempt', () => {
    const chunks = planRangedChunks(3 * 1024 * 1024, 1024 * 1024, new Set([0, 2]));
    expect(chunks.map((c) => c.index)).toEqual([1]);
  });

  it('handles sizes smaller than one chunk', () => {
    const chunks = planRangedChunks(999, 4 * 1024 * 1024);
    expect(chunks).toEqual([{ index: 0, start: 0, end: 998 }]);
  });
});

describe('parseContentRangeTotal', () => {
  it('reads the total from a bytes range header', () => {
    expect(parseContentRangeTotal('bytes 0-0/123456')).toBe(123456);
    expect(parseContentRangeTotal('bytes 0-0/ 42 ')).toBe(42);
  });

  it('reads the total from an unsatisfied range', () => {
    expect(parseContentRangeTotal('bytes */987')).toBe(987);
  });

  it('returns null for missing or malformed headers', () => {
    expect(parseContentRangeTotal('')).toBeNull();
    expect(parseContentRangeTotal('bytes 0-0/*')).toBeNull();
    expect(parseContentRangeTotal('bytes 0-0/0')).toBeNull();
  });
});

describe('probeRangeSupport', () => {
  it('reports support and size on a 206 answer', async () => {
    global.fetch = jest.fn(async () => new Response(null, {
      status: 206,
      headers: { 'content-range': 'bytes 0-0/104857600' },
    }));
    const probe = await probeRangeSupport('https://host.example/file.mkv');
    expect(probe).toEqual({ supported: true, totalSize: 104857600 });
  });

  it('reports no support when the server ignores Range (200)', async () => {
    global.fetch = jest.fn(async () => new Response(null, { status: 200 }));
    const probe = await probeRangeSupport('https://host.example/file.mkv');
    expect(probe.supported).toBe(false);
  });

  it('resolves as unsupported instead of throwing on network failure', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('network dead');
    });
    const probe = await probeRangeSupport('https://host.example/file.mkv');
    expect(probe).toEqual({ supported: false, totalSize: 0 });
  });

  it('reports no support when Content-Range is missing from a 206', async () => {
    global.fetch = jest.fn(async () => new Response(null, { status: 206 }));
    const probe = await probeRangeSupport('https://host.example/file.mkv');
    expect(probe.supported).toBe(false);
  });
});

describe('RANGED_MIN_FILE_BYTES', () => {
  it('only enables parallelism for files large enough to benefit', () => {
    expect(RANGED_MIN_FILE_BYTES).toBeGreaterThanOrEqual(8 * 1024 * 1024);
  });
});
