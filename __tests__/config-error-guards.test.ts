/**
 * A missing environment variable must say so, not masquerade as a network or
 * parsing failure.
 *
 * `src/config/env.ts` `required()` returns `''` for an unset variable rather
 * than throwing, deliberately: a throw during module evaluation would take the
 * whole app down at import time, before any UI could explain itself. The
 * consequence is that an unconfigured build carries empty strings, so every
 * consumer has to recognise them.
 *
 * Two consumers were checked in Phase 3 (QA report item R-6):
 *
 * - `TMDBService` already did. `missingKeyError()` runs at the top of
 *   `attemptOnce()` — the single chokepoint every TMDB request passes through —
 *   and an unparseable base URL is reported by name. Covered by
 *   `home-resilience.test.ts`.
 * - `WyzieService` guarded the API key but **not** the base URL: with a key
 *   present and `EXPO_PUBLIC_WYZIE_BASE_URL` unset, `new URL('/search')` threw a
 *   bare `TypeError: Invalid URL`, which reads like a bug in the subtitle code
 *   rather than a missing environment variable. Now fixed.
 *
 * These tests pin the Wyzie behaviour. They mock the config module because both
 * values are read once at module load.
 */

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => {}),
  removeItem: jest.fn(async () => {}),
}));

const WYZIE_ENV = {
  TMDB_CONFIG: {
    BASE_URL: 'https://api.themoviedb.org/3',
    IMAGE_BASE_URL: 'https://image.tmdb.org/t/p/w500',
    API_KEY: 'test-tmdb-key',
  },
  WYZIE_SUBS_CONFIG: {
    BASE_URL: '',
    API_KEY: 'test-wyzie-key',
    TIMEOUT: 10000,
  },
};

jest.mock('@/src/config/env', () => WYZIE_ENV);

import { WyzieError, WyzieService } from '@/src/services/WyzieService';

describe('Wyzie configuration errors', () => {
  it('generic message for missing base URL, no env leak', async () => {
    let thrown: unknown;
    try {
      await WyzieService.searchSubtitles({ tmdbId: 550 });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(WyzieError);
    const message = String((thrown as Error)?.message ?? '');
    expect(message).toContain("Subtitles aren't available");
    expect(message).not.toContain('EXPO_PUBLIC');
    // The point of the guard: it must not be the cryptic parsing error.
    expect(message).not.toMatch(/Invalid URL/);
    expect(thrown).not.toBeInstanceOf(TypeError);
  });

  it('generic message when the key is missing', async () => {
    // Re-import with a key-less config to prove the key guard still fires and
    // is not masked by the new base-URL guard.
    jest.resetModules();
    jest.doMock('@/src/config/env', () => ({
      TMDB_CONFIG: {
        BASE_URL: 'https://api.themoviedb.org/3',
        IMAGE_BASE_URL: 'https://image.tmdb.org/t/p/w500',
        API_KEY: 'test-tmdb-key',
      },
      WYZIE_SUBS_CONFIG: {
        BASE_URL: 'https://wyzie.example.com',
        API_KEY: '',
        TIMEOUT: 10000,
      },
    }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { WyzieService: keylessService } = require('@/src/services/WyzieService') as {
      WyzieService: { searchSubtitles: (p: { tmdbId: number }) => Promise<unknown> };
    };

    let thrown: unknown;
    try {
      await keylessService.searchSubtitles({ tmdbId: 550 });
    } catch (err) {
      thrown = err;
    }
    expect(String((thrown as Error)?.message ?? '')).toContain(
      "Subtitles aren't available",
    );
  });
});