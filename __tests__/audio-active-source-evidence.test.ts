/**
 * Regression tests for active-source audio evidence propagation:
 *
 * Root causes fixed:
 * 1. `selectDubDiscoveryCandidates` pushed undeclared active HLS sources behind
 *    dead declared stubs and dropped them past the 8-source / 2-per-extractor cap.
 * 2. `probeLanguageDubs` dropped the currently playing `activeSourceId` if a
 *    HEAD/range probe returned 403/timeout before ever reading its HLS master.
 * 3. `PlayerCore` parsed `#EXT-X-MEDIA:TYPE=AUDIO` renditions from the live
 *    playing HLS master but never fed multi-audio proof (>= 2 languages) into
 *    `activeProvenCodes` / `drawerStreamflixSources` / `PlayerSettingsDrawer`.
 *
 * Honesty invariant preserved (QA115):
 * - Single muxed track / single HLS rendition without background proof stays
 *   "(claimed)" + "language not confirmed" — never upgraded by `PlayerCore`.
 * - Active source whose manifest declares no audio renditions stays unproven.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  dubOptionsFromRenditions,
  selectDubDiscoveryCandidates,
} from '@/src/utils/dubEvidence';
import { StreamflixService } from '@/src/services/StreamflixService';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const masterWith = (mediaLines: string[]) =>
  [
    '#EXTM3U',
    ...mediaLines,
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="aud"',
    'child.m3u8',
    '',
  ].join('\n');

const media = (name: string, lang: string, def = 'NO') =>
  `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="${name}",LANGUAGE="${lang}",DEFAULT=${def},URI="${lang}.m3u8"`;

describe('active-source audio evidence propagation', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    StreamflixService.resetTransientCaches();
  });

  it('prioritizes active prioritySourceId ahead of declared stubs and beyond the undeclared cap', () => {
    const sources = [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `declared-${i}`,
        language: 'Hindi',
        uri: '',
        kind: 'hls',
        extractor: 'ext-a',
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `undeclared-${i}`,
        uri: `https://cdn.example/u${i}.m3u8`,
        kind: 'hls',
        extractor: 'ext-b',
      })),
    ];

    const picked = selectDubDiscoveryCandidates(sources, {
      prioritySourceId: 'undeclared-9',
    });
    expect(picked[0].id).toBe('undeclared-9');
  });

  it('inspects the active playing source HLS master even when Range probe fails (404)', async () => {
    const masterUrl = 'https://cdn.example/active-master.m3u8';
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'HEAD' || (init?.headers && 'Range' in (init.headers as Record<string, string>))) {
        return { ok: false, status: 404, headers: { get: () => null }, text: async (): Promise<string> => '' };
      }
      if (url === masterUrl) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/vnd.apple.mpegurl' },
          text: async (): Promise<string> => masterWith([media('English', 'en', 'YES'), media('Hindi', 'hi')]),
        };
      }
      return { ok: false, status: 404, headers: { get: () => null }, text: async (): Promise<string> => '' };
    }) as unknown as typeof fetch;

    const results = await StreamflixService.probeLanguageDubs(
      [
        {
          id: 'active-hls',
          name: 'Active',
          kind: 'hls',
          uri: masterUrl,
          headers: {},
          subtitles: [],
          extractor: 'vidrock',
          language: 'English',
        },
      ],
      { activeSourceId: 'active-hls' },
    );

    expect(results).toHaveLength(1);
    expect(results[0].languageProven).toBe(true);
    expect(results[0].provenLanguageCodes?.sort()).toEqual(['en', 'hi']);
  });

  it('leaves an active source unproven when its manifest has no #EXT-X-MEDIA audio tags', async () => {
    const masterUrl = 'https://cdn.example/muxed-master.m3u8';
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input) === masterUrl) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/vnd.apple.mpegurl' },
          text: async (): Promise<string> => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nchild.m3u8\n',
        };
      }
      return { ok: false, status: 403, headers: { get: () => null }, text: async (): Promise<string> => '' };
    }) as unknown as typeof fetch;

    const [hit] = await StreamflixService.probeLanguageDubs(
      [
        {
          id: 'active-muxed',
          name: 'Active',
          kind: 'hls',
          uri: masterUrl,
          headers: {},
          subtitles: [],
          extractor: 'vidrock',
          language: 'English',
        },
      ],
      { activeSourceId: 'active-muxed' },
    );

    expect(hit.languageProven).toBe(false);
    expect(hit.provenLanguageCodes).toEqual([]);
  });

  it('PlayerCore feeds multi-audio live HLS renditions (>=2 languages) into proven evidence and drawer', () => {
    const core = read('src/components/player/PlayerCore.tsx');
    const drawer = read('src/components/player/PlayerSettingsDrawer.tsx');
    const screen = read('src/screens/PlayerScreen.tsx');

    expect(core).toContain('dubOptionsFromRenditions(hlsAudioRenditions)');
    expect(core).toContain('liveMultiAudioOptions.length >= 2');
    expect(core).toContain('liveAudioProvenCodes={liveAudioProvenCodes}');
    expect(drawer).toContain('liveAudioProvenCodes');
    expect(screen).toContain('activeSourceId: activeStreamflixSourceId');
    expect(screen).toContain('prioritySourceId: activeStreamflixSourceId');
    // Confirm single-rendition lists are never upgraded
    expect(
      dubOptionsFromRenditions([
        {
          groupId: 'aud',
          name: 'English',
          language: 'en',
          uri: 'https://cdn.example/en.m3u8',
          isDefault: true,
          autoselect: true,
        },
      ]).length >= 2,
    ).toBe(false);
  });
});
