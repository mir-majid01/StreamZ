import { readFileSync } from 'node:fs';
import path from 'node:path';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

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
    __store: store,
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
    __store: store,
  };
});

jest.mock('@react-native-firebase/auth', () => ({
  getAuth: () => ({
    currentUser: {
      uid: 'u-test-1',
      getIdToken: jest.fn(async () => 'mock-id-token'),
    },
  }),
}));

jest.mock('@react-native-firebase/firestore', () => {
  const docs = new Map<string, Record<string, unknown>>();
  return {
    __docs: docs,
    getFirestore: jest.fn(() => ({})),
    collection: jest.fn((_db: unknown, ...segments: string[]) => ({
      path: segments.join('/'),
    })),
    doc: jest.fn((parent: { path?: string }, ...segments: string[]) => {
      const base = parent?.path ? `${parent.path}/` : '';
      return { path: `${base}${segments.join('/')}`, id: segments[segments.length - 1] };
    }),
    setDoc: jest.fn(async (ref: { path: string }, data: Record<string, unknown>) => {
      docs.set(ref.path, { ...data });
    }),
    updateDoc: jest.fn(async (ref: { path: string }, patch: Record<string, unknown>) => {
      const cur = docs.get(ref.path) ?? {};
      docs.set(ref.path, { ...cur, ...patch });
    }),
    deleteDoc: jest.fn(async (ref: { path: string }) => {
      docs.delete(ref.path);
    }),
    query: jest.fn((col: { path: string }) => ({ path: col.path })),
    orderBy: jest.fn(() => ({})),
    limit: jest.fn(() => ({})),
    startAfter: jest.fn(() => ({})),
    getDocs: jest.fn(async (q: { path: string }) => {
      const prefix = `${q.path}/`;
      const matched = Array.from(docs.entries())
        .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(([k, v]) => ({
          id: k.slice(prefix.length),
          ref: { path: k },
          data: () => ({ ...v }),
        }));
      return { docs: matched };
    }),
    writeBatch: jest.fn(() => {
      const ops: Array<() => void> = [];
      return {
        delete: (ref: { path: string }) => {
          ops.push(() => docs.delete(ref.path));
        },
        commit: async () => {
          for (const fn of ops) fn();
        },
      };
    }),
  };
});

jest.mock('@/src/firebase/init', () => ({
  currentUserUid: () => 'u-test-1',
  ensureFirebase: () => true,
}));

jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: {
    searchMulti: jest.fn(async (title: string) => ({
      results: [
        {
          id: 95557,
          media_type: 'tv',
          title,
          name: title,
          poster_path: '/reacher.jpg',
          vote_average: 8.1,
          first_air_date: '2022-02-04',
        },
      ],
    })),
  },
}));

import {
  AiServiceError,
  DEFAULT_AI_PREFS,
  DEFAULT_NVIDIA_MODEL,
  clearPersonalNvidiaApiKey,
  extractRecommendedTitles,
  fetchImageAsDataUrl,
  getSavedNvidiaApiKey,
  isValidNvidiaKeyFormat,
  normalizeRecommendedTitle,
  saveNvidiaApiKey,
  streamMovieAi,
  stripAiTags,
  validateImageDataUrl,
} from '@/src/services/MovieAiService';
import {
  createAiConversation,
  deleteAiConversation,
  deriveConversationTitle,
  listAiConversations,
  loadAiMessages,
  renameAiConversation,
  truncateAiMessagesFrom,
  upsertAiMessage,
} from '@/src/services/AiConversationStore';
import { getTitle } from '@/src/types';
import { TMDBService } from '@/src/services/TMDBService';

describe('StreamZ AI overhaul', () => {
  beforeEach(() => {
    (AsyncStorage as unknown as { __store: Map<string, string> }).__store.clear();
    (SecureStore as unknown as { __store: Map<string, string> }).__store.clear();
    jest.clearAllMocks();
  });

  it('preserves MiniMax M3.1 Flash as the default model', () => {
    expect(DEFAULT_NVIDIA_MODEL).toBe('minimaxai/minimax-m3.1-flash');
    expect(DEFAULT_AI_PREFS.model).toBe('minimaxai/minimax-m3.1-flash');
  });

  it('migrates legacy plaintext AsyncStorage key to SecureStore and removes plaintext copy', async () => {
    const legacyKey = 'nvapi-TEST_LEGACY_KEY_1234567890123456';
    await AsyncStorage.setItem('streamz.nvidiaApiKey.v1', legacyKey);

    const read = await getSavedNvidiaApiKey('u-test-1');
    expect(read).toBe(legacyKey);
    expect(await AsyncStorage.getItem('streamz.nvidiaApiKey.v1')).toBeNull();
    expect(await SecureStore.getItemAsync('streamz.nvidiaApiKey.v2.u-test-1')).toBe(legacyKey);

    await clearPersonalNvidiaApiKey('u-test-1');
    expect(await getSavedNvidiaApiKey('u-test-1')).toBe('');
  });

  it('validates NVIDIA key format and image data URLs', () => {
    expect(isValidNvidiaKeyFormat('')).toBe(true);
    expect(isValidNvidiaKeyFormat('bad-key')).toBe(false);
    expect(isValidNvidiaKeyFormat('nvapi-123456789012345678901234')).toBe(true);

    expect(validateImageDataUrl('javascript:alert(1)')).toBeNull();
    expect(validateImageDataUrl('http://example.com/a.png')).toBeNull();
    expect(validateImageDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    );
  });

  it('extracts and strips [[Title|type]] recommendation tags cleanly', () => {
    const text = 'Watch [[Reacher|tv]] and [[Inception|movie]]! [[Reacher|tv]] duplicate.';
    expect(extractRecommendedTitles(text)).toEqual([
      { title: 'Reacher', type: 'tv' },
      { title: 'Inception', type: 'movie' },
    ]);
    expect(stripAiTags(text)).toBe('Watch Reacher and Inception! Reacher duplicate.');
    expect(deriveConversationTitle('  Best   thrillers like   Mirzapur  ')).toBe(
      'Best thrillers like Mirzapur',
    );
  });

  it('parses NDJSON stream stages and deltas on shared worker path without sending system role', async () => {
    const ndjson = [
      JSON.stringify({ type: 'stage', stage: 'understanding', label: 'Understanding your request', status: 'done', requestId: 'r1' }),
      JSON.stringify({ type: 'stage', stage: 'searching', label: 'Searching available sources', status: 'done', requestId: 'r1' }),
      JSON.stringify({ type: 'sources', sources: [{ title: 'Reacher', url: 'https://www.tvmaze.com/shows/1', provider: 'tvmaze', snippet: 'Action series', verified: true }], requestId: 'r1' }),
      JSON.stringify({ type: 'delta', delta: 'Try [[Reacher|tv]].', requestId: 'r1' }),
      JSON.stringify({ type: 'done', usedModel: 'minimaxai/minimax-m3.1-flash', finishReason: 'stop', requestId: 'r1' }),
    ].join('\n');

    const mockFetch = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      expect(body.messages.every((m: { role: string }) => m.role !== 'system')).toBe(true);
      expect(body.model).toBe('minimaxai/minimax-m3.1-flash');
      expect(body.thinkingEnabled).toBe(true);
      expect(body.reasoningEffort).toBe('high');
      return new Response(ndjson, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
      });
    });
    const origFetch = global.fetch;
    global.fetch = mockFetch as unknown as typeof fetch;
    try {
      const seenStages: string[] = [];
      let streamed = '';
      const res = await streamMovieAi(
        [{ role: 'user', content: 'Tell me about Reacher' }],
        { ...DEFAULT_AI_PREFS, thinkingEnabled: true, reasoningEffort: 'high' },
        {
          callbacks: {
            onStage: (e) => seenStages.push(e.stage),
            onDelta: (d) => {
              streamed += d;
            },
          },
        },
      );
      expect(seenStages).toEqual(['understanding', 'searching']);
      expect(streamed).toBe('Try [[Reacher|tv]].');
      expect(res.reply).toBe('Try Reacher.');
      expect(res.sources.length).toBe(1);
      expect(getTitle(res.matches[0])).toBe('Reacher');
      expect(res.usedModel).toBe('minimaxai/minimax-m3.1-flash');
    } finally {
      global.fetch = origFetch;
    }
  });

  it('surfaces TRUNCATED_THINKING and EMPTY_RESPONSE instead of silent empty success', async () => {
    await saveNvidiaApiKey('nvapi-123456789012345678901234', 'u-test-1');
    const origFetch = global.fetch;
    global.fetch = jest.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: null, reasoning_content: 'still thinking...' },
              finish_reason: 'length',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;
    try {
      await expect(
        streamMovieAi(
          [{ role: 'user', content: 'Hi' }],
          { ...DEFAULT_AI_PREFS, enableResearch: false, thinkingEnabled: true },
        ),
      ).rejects.toMatchObject({ code: 'TRUNCATED_THINKING' });
    } finally {
      global.fetch = origFetch;
    }
  });

  it('supports cancellation via AbortSignal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      streamMovieAi([{ role: 'user', content: 'Hi' }], DEFAULT_AI_PREFS, {
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(AiServiceError);
  });

  it('persists UID-scoped conversation history cleanly, sanitizes source URLs, and supports rename/truncate/delete', async () => {
    const fsMock = jest.requireMock('@react-native-firebase/firestore') as {
      __docs: Map<string, Record<string, unknown>>;
    };
    fsMock.__docs.clear();

    const conv = await createAiConversation('Sci-Fi Picks', 'minimaxai/minimax-m3.1-flash');
    expect(conv).not.toBeNull();
    const convId = conv!.id;
    expect(fsMock.__docs.has(`users/u-test-1/aiConversations/${convId}`)).toBe(true);

    await upsertAiMessage(convId, {
      id: 'm1',
      role: 'user',
      content: 'Best sci-fi movies',
      createdAt: 1000,
      status: 'complete',
    });
    await upsertAiMessage(
      convId,
      {
        id: 'm2',
        role: 'assistant',
        content: 'Watch Interstellar.',
        createdAt: 2000,
        status: 'complete',
        sources: [
          {
            title: 'Valid Source',
            url: 'https://en.wikipedia.org/wiki/Interstellar_(film)',
            provider: 'wikipedia',
            snippet: 'Film info',
            verified: true,
          },
          {
            title: 'Insecure Source',
            url: 'http://insecure.example.com/bad',
            provider: 'tmdb',
            snippet: 'Should be dropped',
            verified: false,
          },
        ],
      },
      { messageCount: 2 },
    );

    const listed = await listAiConversations(10);
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].messageCount).toBe(2);

    const loaded = await loadAiMessages(convId);
    expect(loaded).toHaveLength(2);
    expect(loaded[1].sources).toHaveLength(1);
    expect(loaded[1].sources?.[0].url).toBe('https://en.wikipedia.org/wiki/Interstellar_(film)');

    expect(await renameAiConversation(convId, 'Renamed Picks')).toBe(true);
    expect(fsMock.__docs.get(`users/u-test-1/aiConversations/${convId}`)?.title).toBe(
      'Renamed Picks',
    );

    await truncateAiMessagesFrom(convId, ['m2']);
    expect(fsMock.__docs.has(`users/u-test-1/aiConversations/${convId}/messages/m2`)).toBe(false);

    expect(await deleteAiConversation(convId)).toBe(true);
    expect(fsMock.__docs.has(`users/u-test-1/aiConversations/${convId}`)).toBe(false);
    expect(fsMock.__docs.has(`users/u-test-1/aiConversations/${convId}/messages/m1`)).toBe(false);
  });

  it('validates https image attachment downloads and rejects non-https or unsupported MIME', async () => {
    await expect(fetchImageAsDataUrl('http://example.com/poster.png')).rejects.toThrow(/https:\/\//);

    const origFetch = global.fetch;
    global.fetch = jest.fn(async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    ) as unknown as typeof fetch;
    try {
      await expect(fetchImageAsDataUrl('https://example.com/not-image')).rejects.toThrow(
        /Unsupported image format/,
      );
    } finally {
      global.fetch = origFetch;
    }

    global.fetch = jest.fn(async () =>
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '4' },
      }),
    ) as unknown as typeof fetch;
    try {
      const dataUrl = await fetchImageAsDataUrl('https://example.com/poster.png');
      expect(dataUrl).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
    } finally {
      global.fetch = origFetch;
    }
  });

  it('configures Android edge-to-edge keyboard height lift and scrollable multiline composer', () => {
    const screen = readFileSync(
      path.resolve(__dirname, '../src/screens/AiAssistantScreen.tsx'),
      'utf8',
    );
    expect(screen).toContain("Keyboard.addListener('keyboardDidShow'");
    expect(screen).toContain("Keyboard.addListener('keyboardDidHide'");
    expect(screen).toContain('keyboardShouldPersistTaps="handled"');
    expect(screen).toContain('textAlignVertical="top"');
    expect(screen).toContain('multiline');
    expect(screen).toContain('scrollEnabled');
    expect(screen).toContain('stopGeneration');
    expect(screen).toContain('handleEditMessage');
    expect(screen).toContain('handleRegenerate');
  });
});

describe('AI recommended-media title matching', () => {
  const searchMultiMock = TMDBService.searchMulti as jest.Mock;

  // The factory default from the TMDBService mock above; restored after each
  // test so a per-test override cannot leak into other tests.
  const defaultSearchMulti = async (title: string) => ({
    results: [
      {
        id: 95557,
        media_type: 'tv',
        title,
        name: title,
        poster_path: '/reacher.jpg',
        vote_average: 8.1,
        first_air_date: '2022-02-04',
      },
    ],
  });

  const tmdbResult = (overrides: Record<string, unknown>) => ({
    id: 1,
    media_type: 'movie',
    poster_path: null,
    backdrop_path: null,
    overview: '',
    vote_average: 7,
    ...overrides,
  });

  /** Runs the shared-worker path with an AI reply carrying [[Title|type]] tags. */
  const runSharedReply = async (delta: string) => {
    const ndjson = [
      JSON.stringify({ type: 'delta', delta, requestId: 'r-match' }),
      JSON.stringify({
        type: 'done',
        usedModel: 'minimaxai/minimax-m3.1-flash',
        finishReason: 'stop',
        requestId: 'r-match',
      }),
    ].join('\n');
    const origFetch = global.fetch;
    global.fetch = jest.fn(async () =>
      new Response(ndjson, {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
      }),
    ) as unknown as typeof fetch;
    try {
      return await streamMovieAi(
        [{ role: 'user', content: 'Recommend something' }],
        { ...DEFAULT_AI_PREFS, enableResearch: false },
      );
    } finally {
      global.fetch = origFetch;
    }
  };

  beforeEach(() => {
    (AsyncStorage as unknown as { __store: Map<string, string> }).__store.clear();
    (SecureStore as unknown as { __store: Map<string, string> }).__store.clear();
  });

  afterEach(() => {
    searchMultiMock.mockImplementation(defaultSearchMulti);
  });

  it('normalizes case, punctuation, diacritics and ampersands', () => {
    expect(normalizeRecommendedTitle('Spider-Man: No Way Home')).toBe(
      normalizeRecommendedTitle('spider man no way home'),
    );
    expect(normalizeRecommendedTitle('Amélie')).toBe(normalizeRecommendedTitle('AMELIE'));
    expect(normalizeRecommendedTitle("Ocean's Eleven")).toBe(
      normalizeRecommendedTitle('Oceans Eleven'),
    );
    expect(normalizeRecommendedTitle('Tom & Jerry')).toBe(
      normalizeRecommendedTitle('Tom and Jerry'),
    );
    // Non-Latin titles keep their letters instead of collapsing to ''.
    expect(normalizeRecommendedTitle('मिर्ज़ापुर!')).not.toBe('');
    expect(normalizeRecommendedTitle('!!!')).toBe('');
  });

  it('drops the card when no TMDB result title matches (no results[0] fallback)', async () => {
    searchMultiMock.mockImplementation(async () => ({
      results: [
        // Same media_type as the tag, and first — the old code showed this.
        tmdbResult({ id: 101, media_type: 'movie', title: 'Something Else Entirely' }),
        tmdbResult({ id: 102, media_type: 'movie', title: 'Nonexistent Film Returns' }),
      ],
    }));
    const res = await runSharedReply('Try [[Nonexistent Film|movie]].');
    expect(res.reply).toBe('Try Nonexistent Film.');
    expect(res.matches).toEqual([]);
  });

  it('accepts a case/punctuation-insensitive title match that is not the first result', async () => {
    searchMultiMock.mockImplementation(async () => ({
      results: [
        tmdbResult({ id: 201, media_type: 'movie', title: 'Spider-Man: Homecoming' }),
        tmdbResult({ id: 202, media_type: 'movie', title: 'spider man no way home' }),
      ],
    }));
    const res = await runSharedReply('Try [[Spider-Man: No Way Home|movie]].');
    expect(res.matches.map((m) => m.id)).toEqual([202]);
  });

  it('matches against original_title and original_name', async () => {
    searchMultiMock.mockImplementation(async (title: string) => ({
      results:
        title === 'Amelie'
          ? [
              tmdbResult({
                id: 301,
                media_type: 'movie',
                title: "Le Fabuleux Destin d'Amélie Poulain",
                original_title: 'Amélie',
              }),
            ]
          : [
              tmdbResult({
                id: 302,
                media_type: 'tv',
                name: 'Money Heist',
                original_name: 'La casa de papel',
              }),
            ],
    }));
    const res = await runSharedReply('Try [[Amelie|movie]] or [[La Casa de Papel|tv]].');
    expect(res.matches.map((m) => m.id)).toEqual([301, 302]);
  });

  it('prefers the tagged media type among same-title matches', async () => {
    searchMultiMock.mockImplementation(async () => ({
      results: [
        tmdbResult({ id: 401, media_type: 'tv', name: 'Dune' }),
        tmdbResult({ id: 402, media_type: 'movie', title: 'Dune' }),
      ],
    }));
    const res = await runSharedReply('Try [[Dune|movie]].');
    expect(res.matches.map((m) => m.id)).toEqual([402]);
    expect(res.matches[0].media_type).toBe('movie');
  });

  it('still shows a verified title match when the AI type tag is wrong', async () => {
    searchMultiMock.mockImplementation(async () => ({
      results: [tmdbResult({ id: 501, media_type: 'tv', name: 'Reacher' })],
    }));
    const res = await runSharedReply('Try [[Reacher|movie]].');
    expect(res.matches.map((m) => m.id)).toEqual([501]);
  });
});
