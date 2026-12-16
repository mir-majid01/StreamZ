import { formatResolutionLabel, parseMasterPlaylist } from '@/src/utils/hlsVariants';
import {
  buildSiblingQualitySources,
  inferSourceResolution,
  mergeVideoVariants,
} from '@/src/utils/streamQuality';
import type { StreamflixSource } from '@/src/services/StreamflixService';

describe('HLS variant parsing and stream quality selection', () => {
  it('labels cinemascope encode widths accurately while keeping exact ExoPlayer height', () => {
    const manifest = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x804,CODECS="avc1.640028"',
      '1080/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x536,CODECS="avc1.4d401f"',
      '720/index.m3u8',
    ].join('\n');

    const variants = parseMasterPlaylist(manifest, 'https://cdn.example/master.m3u8');
    expect(variants).toHaveLength(2);
    expect(variants[0]).toMatchObject({ height: 804, label: '1080p' });
    expect(variants[1]).toMatchObject({ height: 536, label: '720p' });
    expect(formatResolutionLabel(854, 480, 0)).toBe('480p');
  });

  it('keeps distinct bitrate-only variants when height is omitted', () => {
    const manifest = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=3200000',
      'high.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=900000',
      'low.m3u8',
    ].join('\n');

    const variants = parseMasterPlaylist(manifest, 'https://cdn.example/master.m3u8');
    expect(variants).toHaveLength(2);
    expect(variants.map((v) => v.label)).toEqual(['3200kbps', '900kbps']);
  });

  it('falls back to ExoPlayer videoTracks when master HLS variants are empty', () => {
    const merged = mergeVideoVariants(
      [],
      [
        { trackId: '0', index: 0, width: 1280, height: 720, bitrate: 2_100_000, selected: true },
        { trackId: '1', index: 1, width: 854, height: 480, bitrate: 900_000, selected: false },
      ],
      'https://cdn.example/stream.m3u8',
    );
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ label: '720p', height: 720, trackIndex: 0 });
    expect(merged[1]).toMatchObject({ label: '480p', height: 480, trackIndex: 1 });
  });

  it('infers quality tiers and groups sibling quality stream sources matching language', () => {
    const mkSource = (overrides: Partial<StreamflixSource>): StreamflixSource => ({
      id: 'src-1',
      name: 'Lyra (Vidrock)',
      kind: 'hls',
      uri: 'https://img.example/720/index.m3u8',
      headers: {},
      subtitles: [],
      extractor: 'vidrock',
      ...overrides,
    });

    const sources: StreamflixSource[] = [
      mkSource({ id: 'atlas-1080p', name: 'Atlas 1080p (Vidrock)', quality: '1080p', resolution: 1080, language: 'English', uri: 'https://mp4.example/1080.mp4', kind: 'file' }),
      mkSource({ id: 'atlas-720p', name: 'Atlas 720p (Vidrock)', quality: '720p', resolution: 720, language: 'English', uri: 'https://mp4.example/720.mp4', kind: 'file' }),
      mkSource({ id: 'elara-hi', name: 'Elara (Vidrock)', language: 'Hindi', uri: 'https://img.example/480/index.m3u8' }),
    ];

    expect(inferSourceResolution(sources[2])).toBe(480);
    const options = buildSiblingQualitySources({
      sources,
      activeSourceId: 'atlas-1080p',
    });
    expect(options.map((o) => ({ label: o.label, active: o.active }))).toEqual([
      { label: '1080p', active: true },
      { label: '720p', active: false },
    ]);
  });
});
