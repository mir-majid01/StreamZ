import { resolveAnimeIdentity } from '@/src/utils/animeIdentity';

describe('resolveAnimeIdentity', () => {
  it('animation + ja/ko is anime regardless of route', () => {
    expect(resolveAnimeIdentity({ genre_ids: [16], original_language: 'ja' })).toBe(true);
    expect(resolveAnimeIdentity({ genre_ids: [16, 35], original_language: 'ko' }, false)).toBe(true);
  });

  it('genre 16 alone (Pixar) and ja alone (live action) are not anime', () => {
    expect(resolveAnimeIdentity({ genre_ids: [16], original_language: 'en' }, true)).toBe(false);
    expect(resolveAnimeIdentity({ genre_ids: [18], original_language: 'ja' }, true)).toBe(false);
  });

  it('missing metadata falls back to route hint / undefined', () => {
    expect(resolveAnimeIdentity({}, true)).toBe(true);
    expect(resolveAnimeIdentity({}, false)).toBe(false);
    expect(resolveAnimeIdentity({})).toBeUndefined();
    expect(resolveAnimeIdentity(null)).toBeUndefined();
    // Partial metadata cannot decide.
    expect(resolveAnimeIdentity({ genre_ids: [16] }, true)).toBe(true);
    expect(resolveAnimeIdentity({ original_language: 'ja' })).toBeUndefined();
  });

  it('details genres[] shape and details language are used', () => {
    expect(
      resolveAnimeIdentity({ genre_ids: undefined }, undefined, {
        genres: [{ id: 16 }],
        original_language: 'ja',
      }),
    ).toBe(true);
  });
});
