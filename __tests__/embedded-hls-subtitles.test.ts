/**
 * Embedded HLS subtitles must be listed in the subtitle menu.
 *
 * Root cause of the long-standing "embedded subtitles never listed" bug:
 * react-native-video defaults textTracksAllowChunklessPreparation to true.
 * With chunkless preparation ExoPlayer prepares from playlist metadata alone,
 * so a TYPE=SUBTITLES rendition whose codec is not declared in the master
 * variant CODECS attribute (e.g. the Apple multi-audio test asset) never
 * becomes a mapped text track group, onTextTracks reports [], and the menu
 * has nothing to show. Wyzie sidecars are a separate path and were fine.
 *
 * The streaming source built in PlayerCore must therefore force chunkless
 * preparation off, overriding any incoming source value.
 */
const fs = require('fs');
const path = require('path');

const source: string = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'components', 'player', 'PlayerCore.tsx'),
  'utf8',
);

describe('embedded HLS subtitle listing', () => {
  it('buildSource forces textTracksAllowChunklessPreparation off', () => {
    const buildSource = source.match(
      /const buildSource = useCallback\(([\s\S]*?)\[sourceObj\],\s*\);/,
    );
    expect(buildSource).not.toBeNull();
    const body = buildSource![1];
    expect(body).toContain('textTracksAllowChunklessPreparation: false');
    // Must come after the sourceObj spread so an incoming `true` cannot win.
    expect(body.indexOf('...(sourceObj ?? {})')).toBeLessThan(
      body.indexOf('textTracksAllowChunklessPreparation: false'),
    );
  });

  it('private playback cannot escape into watch-next recommendations', () => {
    expect(source).toMatch(
      /const watchNextEnabled =\s*\n?\s*!privateVault && !isTV && !partyRoom && !!onPlayRecommendation;/,
    );
  });
});
