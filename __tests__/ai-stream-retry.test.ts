/**
 * Bounded retry for the shared AI endpoint's *connection*.
 *
 * The personal-key path in `MovieAiService` has always retried 429/502/503/504
 * with a 400ms doubling backoff. The shared-worker `/ai-chat` path did not: a
 * single `fetch`, so a transient upstream blip surfaced immediately as an error
 * with no auto-recovery (QA report item R-4).
 *
 * The rule these tests pin is narrower than "retry everything", because a
 * streaming request is not idempotent once it has started emitting:
 *
 * - retry only *before* the first response byte, so a partial NDJSON stream is
 *   never re-requested and tokens are never duplicated;
 * - retry only the transient gateway statuses (502/503/504);
 * - never retry a 429: on the shared path that is the Worker's own rate
 *   limiter, so retrying spends the same limited quota and delays surfacing
 *   the limiter's error (the personal-key path still retries its own 429s);
 * - never retry a request the caller cancelled.
 */

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    getItem: jest.fn(async (k: string) => store.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    removeItem: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    getItemAsync: jest.fn(async (k: string) => store.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
  };
});

// Shared-key path: a Firebase ID token is what authorises `/ai-chat`.
jest.mock('@react-native-firebase/auth', () => ({
  getAuth: () => ({
    currentUser: {
      uid: 'u-retry-1',
      getIdToken: jest.fn(async () => 'mock-id-token'),
    },
  }),
}));

jest.mock('@react-native-firebase/firestore', () => ({
  getFirestore: jest.fn(() => ({})),
  collection: jest.fn(() => ({ path: 'col' })),
  doc: jest.fn(() => ({ path: 'col/doc', id: 'doc' })),
  setDoc: jest.fn(async () => {}),
  updateDoc: jest.fn(async () => {}),
  deleteDoc: jest.fn(async () => {}),
  getDoc: jest.fn(async () => ({ exists: () => false, data: () => undefined })),
  getDocs: jest.fn(async () => ({ docs: [] })),
  query: jest.fn((col: { path: string }) => ({ path: col.path })),
  orderBy: jest.fn(() => ({})),
  limit: jest.fn(() => ({})),
  startAfter: jest.fn(() => ({})),
  writeBatch: jest.fn(() => ({ delete: () => {}, commit: async () => {} })),
}));

jest.mock('@/src/firebase/init', () => ({
  currentUserUid: () => 'u-retry-1',
  ensureFirebase: () => true,
}));

import {
  AiServiceError,
  DEFAULT_AI_PREFS,
  streamMovieAi,
} from '@/src/services/MovieAiService';

/** A minimal but complete NDJSON answer, so a successful retry is observable. */
const NDJSON_OK = [
  JSON.stringify({
    type: 'delta',
    delta: 'Hello there.',
    requestId: 'r-retry',
  }),
  JSON.stringify({
    type: 'done',
    usedModel: 'minimaxai/minimax-m3.1-flash',
    finishReason: 'stop',
    requestId: 'r-retry',
  }),
].join('\n');

const okResponse = () =>
  new Response(NDJSON_OK, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });

const statusResponse = (status: number) =>
  new Response(JSON.stringify({ error: `HTTP ${status}` }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const abortError = () => {
  const err = new Error('The user operation is interrupted.');
  err.name = 'AbortError';
  return err;
};

/**
 * Runs `streamMovieAi` on the shared-worker path with a scripted fetch.
 * Returns the number of requests actually issued and the deltas observed.
 */
const runWithScript = async (
  script: Array<() => Response | Promise<Response>>,
  signal?: AbortSignal,
): Promise<{ calls: number; deltas: string[]; result?: { reply: string } }> => {
  const deltas: string[] = [];
  let call = 0;
  const mockFetch = jest.fn(async () => {
    const next = script[Math.min(call, script.length - 1)];
    call += 1;
    return next();
  });
  const origFetch = global.fetch;
  global.fetch = mockFetch as unknown as typeof fetch;
  try {
    const result = await streamMovieAi(
      [{ role: 'user', content: 'Hello' }],
      { ...DEFAULT_AI_PREFS, enableResearch: false, thinkingEnabled: false },
      {
        signal,
        callbacks: { onDelta: (d) => deltas.push(d) },
      },
    );
    return { calls: call, deltas, result };
  } finally {
    global.fetch = origFetch;
  }
};

import AsyncStorage from '@react-native-async-storage/async-storage';
import { resetAiQuotaForTest } from '@/src/utils/aiQuota';

describe('shared AI endpoint connection retry', () => {
  beforeEach(async () => {
    resetAiQuotaForTest();
    await AsyncStorage.removeItem('streamz.aiQuota.v1.u-retry-1');
  });

  it('does not retry a 429 — the Worker rate limiter error is surfaced as-is', async () => {
    let calls = 0;
    const mockFetch = jest.fn(async () => {
      calls += 1;
      // A second request would succeed; it must never be issued.
      if (calls > 1) return okResponse();
      return new Response(
        JSON.stringify({ error: 'Too many requests. Try again later.', code: 'RATE_LIMITED' }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      );
    });
    const origFetch = global.fetch;
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      await expect(
        streamMovieAi(
          [{ role: 'user', content: 'Hello' }],
          { ...DEFAULT_AI_PREFS, enableResearch: false },
        ),
      ).rejects.toMatchObject({
        code: 'RATE_LIMITED',
        status: 429,
        message: 'Too many requests. Try again later.',
      });
    } finally {
      global.fetch = origFetch;
    }
    expect(calls).toBe(1);
  });

  it('retries a 503 and a 502 in turn', async () => {
    const { calls, result } = await runWithScript([
      () => statusResponse(503),
      () => statusResponse(502),
      okResponse,
    ]);
    expect(calls).toBe(3);
    expect(result?.reply).toBe('Hello there.');
  });

  it('gives up after the bounded budget and surfaces the upstream error', async () => {
    await expect(
      runWithScript([() => statusResponse(503)]),
    ).rejects.toBeInstanceOf(AiServiceError);
  }, 15000);

  it('issues exactly one request plus the two allowed retries, then stops', async () => {
    let calls = 0;
    const mockFetch = jest.fn(async () => {
      calls += 1;
      return statusResponse(503);
    });
    const origFetch = global.fetch;
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      await expect(
        streamMovieAi(
          [{ role: 'user', content: 'Hello' }],
          { ...DEFAULT_AI_PREFS, enableResearch: false },
        ),
      ).rejects.toBeInstanceOf(AiServiceError);
    } finally {
      global.fetch = origFetch;
    }
    // 1 attempt + 2 retries = 3, and no further. The budget is bounded.
    expect(calls).toBe(3);
  }, 15000);

  it('does not retry a 401 — that is a credential problem, not a blip', async () => {
    let calls = 0;
    const mockFetch = jest.fn(async () => {
      calls += 1;
      return statusResponse(401);
    });
    const origFetch = global.fetch;
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      await expect(
        streamMovieAi(
          [{ role: 'user', content: 'Hello' }],
          { ...DEFAULT_AI_PREFS, enableResearch: false },
        ),
      ).rejects.toBeInstanceOf(AiServiceError);
    } finally {
      global.fetch = origFetch;
    }
    expect(calls).toBe(1);
  });

  it('does not retry a 400', async () => {
    let calls = 0;
    const mockFetch = jest.fn(async () => {
      calls += 1;
      return statusResponse(400);
    });
    const origFetch = global.fetch;
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      await expect(
        streamMovieAi(
          [{ role: 'user', content: 'Hello' }],
          { ...DEFAULT_AI_PREFS, enableResearch: false },
        ),
      ).rejects.toBeInstanceOf(AiServiceError);
    } finally {
      global.fetch = origFetch;
    }
    expect(calls).toBe(1);
  });

  it('never re-requests a request that already succeeded', async () => {
    const { calls } = await runWithScript([okResponse]);
    expect(calls).toBe(1);
  });

  it('does not retry a cancelled request', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const mockFetch = jest.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      if (init?.signal?.aborted) throw abortError();
      return okResponse();
    });
    const origFetch = global.fetch;
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      await expect(
        streamMovieAi(
          [{ role: 'user', content: 'Hello' }],
          { ...DEFAULT_AI_PREFS, enableResearch: false },
          { signal: controller.signal },
        ),
      ).rejects.toMatchObject({ code: 'CANCELLED' });
    } finally {
      global.fetch = origFetch;
    }
    // Exactly one attempt: cancellation is a decision, not a failure to retry.
    expect(calls).toBe(1);
  });

  it('stops retrying when the request is cancelled mid-backoff', async () => {
    const controller = new AbortController();
    let calls = 0;
    const mockFetch = jest.fn(async (_url: string, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        // Cancel while the backoff sleep is running, so the retry must not fire.
        setTimeout(() => controller.abort(), 10);
        return statusResponse(503);
      }
      if (init?.signal?.aborted) throw abortError();
      return okResponse();
    });
    const origFetch = global.fetch;
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      // Asserting only "it threw" here would pass even if the cancel were
      // reported as an upstream failure, which is the bug this pins.
      await expect(
        streamMovieAi(
          [{ role: 'user', content: 'Hello' }],
          { ...DEFAULT_AI_PREFS, enableResearch: false },
          { signal: controller.signal },
        ),
      ).rejects.toMatchObject({ code: 'CANCELLED' });
    } finally {
      global.fetch = origFetch;
    }
    expect(calls).toBe(1);
  });

  it('reports a retryable status as an upstream error, not a cancellation', async () => {
    // The counterpart: no cancel involved, so the failure must not claim one.
    await expect(
      runWithScript([() => statusResponse(504)]),
    ).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
  }, 15000);
});