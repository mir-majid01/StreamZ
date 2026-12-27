/**
 * With a configured key, a Wyzie search failure must still not surface raw
 * server detail, hosts, or exception text. Config is mocked because the
 * service reads it once at module load.
 */
jest.mock('@/src/config/env', () => ({
  WYZIE_SUBS_CONFIG: {
    BASE_URL: 'https://wyzie.example.test',
    API_KEY: 'test-key',
    TIMEOUT: 10000,
  },
}));

import { WyzieService } from '@/src/services/WyzieService';

afterEach(() => {
  delete (globalThis as { fetch?: unknown }).fetch;
});

describe('Wyzie search error sanitization', () => {
  it('drops server-supplied error detail from unexpected responses', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        error: 'upstream cache.internal.example (203.0.113.7) rejected key test-key',
      }),
    })) as unknown as typeof fetch;
    const err = await WyzieService.searchSubtitles({ tmdbId: 550 }).catch(
      (e: Error) => e,
    );
    expect((err as Error).message).toBe('Wyzie returned an unexpected response.');
    expect((err as Error).message).not.toMatch(/internal\.example|203\.0\.113|test-key/);
  });

  it('maps raw network rejections to the fixed friendly sentence', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('java.net.ConnectException: wyzie.example.test/203.0.113.7:443');
    }) as typeof fetch;
    const err = await WyzieService.searchSubtitles({ tmdbId: 550 }).catch(
      (e: Error) => e,
    );
    expect((err as Error).message).toBe(
      "Couldn't reach the subtitle service. Check your connection and try again.",
    );
  });
});
