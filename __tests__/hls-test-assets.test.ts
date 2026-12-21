/**
 * Controlled HLS verification assets (Phase 1).
 *
 * These tests read the *captured* master playlists in
 * `__tests__/fixtures/hls/` (downloaded from the public origin once) through the
 * shipping parser, so the assertions describe what StreamZ reads out of a real
 * manifest rather than what a hand-written fixture says it should.
 *
 * Re-capture with:
 *   curl -s https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8 \
 *     -o __tests__/fixtures/hls/apple-multi-audio.m3u8
 *   curl -s https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 \
 *     -o __tests__/fixtures/hls/mux-multi-resolution.m3u8
 *   curl -s https://test-streams.mux.dev/tos_ismc/main.m3u8 \
 *     -o __tests__/fixtures/hls/tos-fmp4-subtitles.m3u8
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import {
  HLS_TEST_ASSETS,
  hlsFactsRows,
  summariseHlsMaster,
} from '@/src/utils/hlsTestAssets';

const fixture = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures', 'hls', name), 'utf8');

const APPLE = HLS_TEST_ASSETS.find((a) => a.id === 'hls-apple-multi-audio')!;
const MUX = HLS_TEST_ASSETS.find((a) => a.id === 'hls-mux-multi-resolution')!;
const TOS = HLS_TEST_ASSETS.find((a) => a.id === 'hls-tos-fmp4-subs')!;

describe('the test assets are the ones the docs claim', () => {
  it('names three distinct public assets, all HTTPS', () => {
    expect(HLS_TEST_ASSETS).toHaveLength(3);
    for (const asset of HLS_TEST_ASSETS) {
      expect(asset.url.startsWith('https://')).toBe(true);
      expect(asset.proves.length).toBeGreaterThan(0);
    }
    expect(new Set(HLS_TEST_ASSETS.map((a) => a.url)).size).toBe(3);
  });
});

describe('Apple multi-audio master', () => {
  const facts = summariseHlsMaster(fixture('apple-multi-audio.m3u8'), APPLE.url);

  it('is classified as a master playlist', () => {
    expect(facts.isMaster).toBe(true);
  });

  it('reports the real video tiers, smallest first', () => {
    expect(facts.resolutions).toEqual([
      '270p',
      '360p',
      '432p',
      '540p',
      '720p',
      '1080p',
    ]);
  });

  it('reports the declared audio renditions with their channel counts', () => {
    // Three separate #EXT-X-MEDIA audio groups: one stereo, two 5.1.
    expect(facts.audioTracks).toEqual([
      'en · English · 2ch',
      'en · English · 6ch',
      'en · English · 6ch',
    ]);
  });

  it('reports the subtitle group', () => {
    expect(facts.subtitleTracks).toEqual(['en · English']);
  });

  it('renders rows that state the facts, not a promise', () => {
    const rows = hlsFactsRows(facts);
    expect(rows.find((r) => r.label === 'Video tiers')?.value).toContain('1080p');
    expect(rows.find((r) => r.label === 'Audio')?.value).toContain('6ch');
    expect(rows.find((r) => r.label === 'Subtitles')?.value).toContain('English');
  });
});

describe('Mux muxed multi-resolution master', () => {
  const facts = summariseHlsMaster(
    fixture('mux-multi-resolution.m3u8'),
    MUX.url,
  );

  it('reports five video tiers', () => {
    expect(facts.resolutions).toEqual(['184p', '288p', '480p', '720p', '1080p']);
  });

  it('declares no audio rendition rather than inventing one', () => {
    // This is the shape most anime hosts return. The app must not derive an
    // audio language for it — that is the honest-generic-label case.
    expect(facts.audioTracks).toEqual([]);
    expect(hlsFactsRows(facts).find((r) => r.label === 'Audio')?.value).toBe(
      'no separate audio rendition (muxed)',
    );
  });

  it('declares no subtitles', () => {
    expect(facts.subtitleTracks).toEqual([]);
  });
});

describe('Tears of Steel fMP4 master', () => {
  const facts = summariseHlsMaster(fixture('tos-fmp4-subtitles.m3u8'), TOS.url);

  it('reports the single video tier', () => {
    expect(facts.resolutions).toEqual(['800p']);
  });

  it('reports the audio group with its declared channel count', () => {
    expect(facts.audioTracks).toEqual(['en · ENGLISH · 2ch']);
  });

  it('marks a subtitle rendition that declares no language as unlabelled', () => {
    expect(facts.subtitleTracks).toEqual([
      'from webvtt (no language)',
      'ttml (no language)',
    ]);
  });
});

describe('robustness', () => {
  it('does not throw on a body that is not a playlist', () => {
    const facts = summariseHlsMaster('<html>403 Forbidden</html>', APPLE.url);
    expect(facts.isMaster).toBe(false);
    expect(facts.resolutions).toEqual([]);
    expect(facts.audioTracks).toEqual([]);
    expect(facts.subtitleTracks).toEqual([]);
  });

  it('does not throw on an empty body', () => {
    expect(() => summariseHlsMaster('', APPLE.url)).not.toThrow();
  });

  it('reports a media playlist as "none declared" rather than a master', () => {
    const media = '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg1.ts\n';
    const facts = summariseHlsMaster(media, MUX.url);
    expect(facts.isMaster).toBe(false);
    expect(hlsFactsRows(facts)[0].value).toBe('none declared');
  });
});
