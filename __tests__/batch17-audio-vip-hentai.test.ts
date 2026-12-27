/**
 * Batch 17 regressions:
 *  1. Source switching (e.g. HDHub4u) vs explicit language dub picks
 *  2. Same-source multi-audio dub switching + synchronous session language override
 *  3. VIP/privateVault subtitle search + popup suppression
 *  4. Hentai resolveAdultVideoByTitle (baseTitle tokenization, most-popular/latest,
 *     short-query retry, RedTube fallback)
 *  5. VIP ADULT_PROVIDERS studio filter list + AdultVaultScreen wiring
 */
jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(),
}));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ADULT_PROVIDERS,
  resolveAdultVideoByTitle,
} from '@/src/services/AdultCatalogService';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Batch 17: source switching & multi-audio dubs', () => {
  const screen = read('src/screens/PlayerScreen.tsx');
  const core = read('src/components/player/PlayerCore.tsx');

  it('only validates dubs when opts.languageCode was explicitly chosen, giving catalog extractors 12s', () => {
    expect(screen).toContain(
      'const isExplicitDub = !opts?.failover && Boolean(opts?.languageCode);',
    );
    expect(screen).toContain(
      'isCatalogExtractor(candidate.extractor)\n                  ? 12_000\n                  : 6500',
    );
    expect(screen).toContain('(hit.languageContradicted && !hasRequestedProven)');
    expect(screen).toContain('provenMissesRequested');
  });

  it('syncs sessionAudioLanguage immediately before relaunching on a cross-source dub pick', () => {
    expect(screen).toContain('wantedAudioLanguageRef.current = requestedLang;');
    expect(screen).toContain('setSessionAudioLanguage(requestedLang);');
    expect(screen).toContain('preferredAudioLanguageOverride={sessionAudioLanguage}');
    expect(core).toContain('preferredAudioLanguageOverride = null');
    expect(core).toContain(
      'preferredAudioLanguageOverride ??\n    getTitleLanguage(item.media_type, item.id)',
    );
  });

  it('switches native audio track in-place when picking a language on the active source', () => {
    const fnStart = core.indexOf('const handleSelectStreamflixSource = useCallback(');
    const fnEnd = core.indexOf('const activeAudioIndex = useMemo(');
    expect(fnStart).toBeGreaterThan(0);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const block = core.slice(fnStart, fnEnd);
    expect(block).toContain(
      'if (activeStreamflixSourceId && id === activeStreamflixSourceId && targetCode)',
    );
    expect(block).toContain('handleSelectAudio(match.index);');
  });
});

describe('Batch 17: VIP subtitle suppression', () => {
  const core = read('src/components/player/PlayerCore.tsx');

  it('disables remote subtitle searches and suppresses the Subtitles unavailable toast for privateVault', () => {
    expect(core).toContain('enabled: !privateVault,');
    const toastEffectStart = core.indexOf(
      'const message = nativeSubtitleError ?? wyzieCueError ?? wyzieError;',
    );
    expect(toastEffectStart).toBeGreaterThan(0);
    const before = core.slice(toastEffectStart - 80, toastEffectStart);
    expect(before).toContain('if (privateVault) return;');
  });
});

describe('Batch 17: hentai by-title lookup', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('strips episode suffix before querying and searches most-popular/latest instead of top-weekly', async () => {
    const seenUrls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('/api/v2/video/search/')) {
        return {
          ok: true,
          json: async () => ({
            total_pages: 1,
            videos: [
              {
                id: 'hentai1',
                title: 'Kuroinu Kedakaki Seijo',
                length_sec: 1500,
                length_min: '25:00',
                views: 5000,
                embed: 'https://www.eporner.com/embed/hentai1/',
                default_thumb: { src: 'https://cdn.example.com/t.jpg' },
              },
            ],
          }),
        };
      }
      if (url.includes('/embed/hentai1/')) {
        return {
          ok: true,
          text: async () =>
            `EP.video.player.vid = 'hentai1'; EP.video.player.hash = 'ce914a2f38a085e39220ed1001698243';`,
        };
      }
      if (url.includes('/xhr/video/')) {
        return {
          ok: true,
          json: async () => ({
            available: true,
            vid: 'hentai1',
            duration: 1500,
            sources: { mp4: { auto: { src: 'https://cdn.example.com/h.mp4' } } },
          }),
        };
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;

    const match = await resolveAdultVideoByTitle({
      title: 'Kuroinu Kedakaki Seijo — The Beginning Episode 1',
      expectedRuntimeMinutes: 25,
    });
    expect(match.streams.videoId).toBe('hentai1');
    const searchUrls = seenUrls.filter((u) => u.includes('/api/v2/video/search/'));
    expect(searchUrls.length).toBeGreaterThanOrEqual(2);
    expect(searchUrls.every((u) => !u.includes('order=top-weekly'))).toBe(true);
    expect(searchUrls.some((u) => u.includes('order=most-popular'))).toBe(true);
    expect(searchUrls.every((u) => !u.toLowerCase().includes('beginning'))).toBe(true);
  });

  it('retries long titles with 3 core tokens and falls back to RedTube', async () => {
    const seenUrls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('/api/v2/video/search/')) {
        return { ok: true, json: async () => ({ total_pages: 1, videos: [] }) };
      }
      if (url.includes('api.redtube.com')) {
        return {
          ok: true,
          json: async () => ({
            count: 1,
            videos: [
              {
                video: {
                  video_id: '9988',
                  title: 'Alpha Beta Gamma Delta Complete',
                  duration: '24:00',
                  views: 1200,
                  rating: '90',
                  default_thumb: 'https://cdn.example.com/rt.jpg',
                  embed_url: 'https://embed.redtube.com/?id=9988',
                },
              },
            ],
          }),
        };
      }
      if (url.includes('redtube.com/9988')) {
        return {
          ok: true,
          text: async () =>
            `mediaDefinition: [{"format":"mp4","videoUrl":"/media/mp4?id=9988"}],\n`,
        };
      }
      if (url.includes('redtube.com/media/mp4?id=9988')) {
        return {
          ok: true,
          json: async () => [
            { quality: '720', videoUrl: 'https://cdn.example.com/rt.mp4' },
          ],
        };
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;

    const match = await resolveAdultVideoByTitle({
      title: 'Alpha Beta Gamma Delta',
      expectedRuntimeMinutes: 24,
    });
    expect(match.streams.videoId).toBe('rt:9988');
    expect(
      seenUrls.some(
        (u) =>
          u.includes('/api/v2/video/search/') &&
          u.includes('query=alpha+beta+gamma&'),
      ),
    ).toBe(true);
    expect(seenUrls.some((u) => u.includes('api.redtube.com'))).toBe(true);
  });
});

describe('Batch 17: VIP provider filter list', () => {
  it('exposes unique studio/brand providers including requested names', () => {
    const ids = new Set(ADULT_PROVIDERS.map((p) => p.id));
    expect(ids.size).toBe(ADULT_PROVIDERS.length);
    const labels = ADULT_PROVIDERS.map((p) => p.label.toLowerCase());
    expect(labels).toContain('brazzers');
    expect(labels).toContain('blacked');
    expect(labels).toContain('adult time');
    expect(labels).toContain('breedme');
    expect(ADULT_PROVIDERS.every((p) => p.query.trim().length > 0)).toBe(true);
  });

  it('wires PROVIDERS row and effectiveVideoQuery in AdultVaultScreen', () => {
    const screen = read('src/screens/AdultVaultScreen.tsx');
    expect(screen).toContain('ADULT_PROVIDERS');
    expect(screen).toContain('PROVIDERS');
    expect(screen).toContain('effectiveVideoQuery');
    expect(screen).toContain('setSelectedProvider(null)');
  });
});
