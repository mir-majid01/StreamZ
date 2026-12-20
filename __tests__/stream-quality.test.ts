import {
  classifyPlaylistType,
  clearPlaylistCache,
  fetchHlsMasterInfo,
  fetchHlsPlaylistType,
  formatResolutionLabel,
  parseMasterPlaylist,
  parseMediaPlaylist,
} from '@/src/utils/hlsVariants';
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

  it('only advertises verified quality options, holding back unverified stubs', () => {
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
      // Resolved (has URI): always advertised.
      mkSource({ id: 'v-1080p', name: 'Atlas 1080p (Vidrock)', quality: '1080p', resolution: 1080, uri: 'https://mp4.example/1080.mp4' }),
      mkSource({ id: 'v-720p', name: 'Atlas 720p (Vidrock)', quality: '720p', resolution: 720, uri: 'https://mp4.example/720.mp4' }),
      // Extractable stub (no URI, not verified): held back.
      mkSource({ id: 'v-480p-stub', name: 'Atlas 480p (Vidrock)', quality: '480p', resolution: 480, uri: '' }),
    ];

    // Without verification: only the two sources with URIs are advertised.
    const unverified = buildSiblingQualitySources({
      sources,
      activeSourceId: 'v-1080p',
    });
    expect(unverified.map((o) => o.label)).toEqual(['1080p', '720p']);

    // With the 480p stub verified: it joins the advertised options.
    const verified = buildSiblingQualitySources({
      sources,
      activeSourceId: 'v-1080p',
      verifiedSourceIds: ['v-480p-stub'],
    });
    expect(verified.map((o) => o.label)).toEqual(['1080p', '720p', '480p']);

    // The active source is advertised even without a URI; sources with URIs
    // are always advertised too.
    const activeNoUri = buildSiblingQualitySources({
      sources,
      activeSourceId: 'v-480p-stub',
    });
    expect(activeNoUri.map((o) => o.label).sort()).toEqual(['1080p', '480p', '720p']);
    expect(activeNoUri.find((o) => o.label === '480p')?.active).toBe(true);
  });

  describe('classifyPlaylistType', () => {
    it('classifies a VOD playlist with EXT-X-ENDLIST as VOD', () => {
      const vodPlaylist = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(classifyPlaylistType(vodPlaylist)).toBe('VOD');
    });

    it('classifies a VOD playlist with EXT-X-PLAYLIST-TYPE:VOD as VOD', () => {
      const vodPlaylist = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(classifyPlaylistType(vodPlaylist)).toBe('VOD');
    });

    it('classifies a live playlist with EXT-X-PLAYLIST-TYPE:EVENT as LIVE', () => {
      const livePlaylist = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
      ].join('\n');
      expect(classifyPlaylistType(livePlaylist)).toBe('LIVE');
    });

    it('treats an EVENT playlist that carries EXT-X-ENDLIST as completed (VOD)', () => {
      // An end list means the playlist is finished, whatever the declared
      // type. Only a *growing* playlist lacks one.
      const completedEvent = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      expect(classifyPlaylistType(completedEvent)).toBe('VOD');
    });

    it('classifies an ambiguous playlist without end-list or type as UNKNOWN', () => {
      const ambiguousPlaylist = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
        '#EXTINF:6.000,',
        'segment2.ts',
      ].join('\n');
      expect(classifyPlaylistType(ambiguousPlaylist)).toBe('UNKNOWN');
    });

    it('classifies a missing/non-HLS input as UNKNOWN', () => {
      expect(classifyPlaylistType('')).toBe('UNKNOWN');
      expect(classifyPlaylistType('not an hls playlist')).toBe('UNKNOWN');
      expect(classifyPlaylistType('#EXTM3U\n#EXT-X-TARGETDURATION:6')).toBe(
        'UNKNOWN',
      );
    });

    it('gives precedence to EXT-X-PLAYLIST-TYPE over EXT-X-ENDLIST absence', () => {
      // EXT-X-PLAYLIST-TYPE:VOD should classify as VOD even without ENDLIST
      const vodNoEndlist = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
      ].join('\n');
      expect(classifyPlaylistType(vodNoEndlist)).toBe('VOD');
    });
  });

  describe('parseMediaPlaylist playlistType classification', () => {
    it('classifies a VOD media playlist with EXT-X-ENDLIST as VOD', () => {
      const vodMedia = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
        '#EXTINF:6.000,',
        'segment2.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      const result = parseMediaPlaylist(vodMedia, 'https://cdn.example/media.m3u8');
      expect(result.playlistType).toBe('VOD');
    });

    it('classifies a live media playlist with EXT-X-PLAYLIST-TYPE:EVENT as LIVE', () => {
      const liveMedia = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
      ].join('\n');
      const result = parseMediaPlaylist(liveMedia, 'https://cdn.example/media.m3u8');
      expect(result.playlistType).toBe('LIVE');
    });

    it('classifies an EVENT media playlist with EXT-X-ENDLIST as VOD', () => {
      const completedEvent = [
        '#EXTM3U',
        '#EXT-X-PLAYLIST-TYPE:EVENT',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      const result = parseMediaPlaylist(completedEvent, 'https://cdn.example/media.m3u8');
      expect(result.playlistType).toBe('VOD');
    });

    it('classifies an ambiguous media playlist as UNKNOWN', () => {
      const ambiguousMedia = [
        '#EXTM3U',
        '#EXT-X-TARGETDURATION:6',
        '#EXTINF:6.000,',
        'segment1.ts',
        '#EXTINF:6.000,',
        'segment2.ts',
      ].join('\n');
      const result = parseMediaPlaylist(ambiguousMedia, 'https://cdn.example/media.m3u8');
      expect(result.playlistType).toBe('UNKNOWN');
    });

    it('classifies a non-HLS input as UNKNOWN', () => {
      const result = parseMediaPlaylist('not an hls playlist', 'https://cdn.example/media.m3u8');
      expect(result.playlistType).toBe('UNKNOWN');
    });
  });

  describe('fetchHlsMasterInfo integration (master → child classification)', () => {
    const originalFetch = global.fetch;

    const MASTER_URI = 'https://cdn.example/master.m3u8';
    const CHILD_1080 = 'https://cdn.example/1080/index.m3u8';
    const CHILD_720 = 'https://cdn.example/720/index.m3u8';

    const twoVariantMaster = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080',
      CHILD_1080,
      '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
      CHILD_720,
    ].join('\n');

    const vodChild = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.000,',
      'segment1.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const eventChild = [
      '#EXTM3U',
      '#EXT-X-PLAYLIST-TYPE:EVENT',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.000,',
      'segment1.ts',
    ].join('\n');

    const eventWithEndListChild = [
      '#EXTM3U',
      '#EXT-X-PLAYLIST-TYPE:EVENT',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.000,',
      'segment1.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const ambiguousChild = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6.000,',
      'segment1.ts',
    ].join('\n');

    type ChildBehavior = 'ok' | 'http-error' | 'network-error' | 'hang';

    interface ChildRoute {
      body?: string;
      behavior?: ChildBehavior;
    }

    /**
     * Install a fetch mock that serves a master manifest plus one route per
     * child playlist. Returns the list of requested URLs so the tests can
     * assert exactly how many requests each child received.
     */
    const installFetchMock = (
      master: string,
      children: Record<string, ChildRoute>,
      masterPattern: string = 'master.m3u8',
    ): string[] => {
      const calls: string[] = [];
      global.fetch = jest.fn(
        (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          calls.push(url);
          if (url.includes(masterPattern)) {
            return Promise.resolve({
              ok: true,
              text: () => Promise.resolve(master),
            });
          }
          const match = Object.keys(children).find((path) => url.includes(path));
          if (!match) {
            return Promise.resolve({ ok: false, text: () => Promise.resolve('') });
          }
          const route = children[match];
          const behavior = route.behavior ?? 'ok';
          if (behavior === 'http-error') {
            return Promise.resolve({ ok: false, text: () => Promise.resolve('') });
          }
          if (behavior === 'network-error') {
            return Promise.reject(new Error('network unreachable'));
          }
          if (behavior === 'hang') {
            // Resolves only when the AbortController fires (timeout).
            return new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(new Error('Aborted')),
              );
            });
          }
          return Promise.resolve({
            ok: true,
            text: () => Promise.resolve(route.body ?? ''),
          });
        },
      ) as unknown as typeof fetch;
      return calls;
    };

    const countCalls = (calls: string[], fragment: string): number =>
      calls.filter((url) => url.includes(fragment)).length;

    beforeEach(() => {
      clearPlaylistCache();
    });

    afterEach(() => {
      global.fetch = originalFetch;
      clearPlaylistCache();
    });

    it('classifies VOD from a child media playlist that carries EXT-X-ENDLIST', async () => {
      installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: vodChild },
        '720/index.m3u8': { body: vodChild },
      });

      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
      });

      expect(info.ok).toBe(true);
      expect(info.isMaster).toBe(true);
      expect(info.variants).toHaveLength(2);
      expect(info.playlistType).toBe('VOD');
    });

    it('classifies LIVE from a child media playlist with EVENT and no end list', async () => {
      installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: eventChild },
        '720/index.m3u8': { body: eventChild },
      });

      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
      });

      expect(info.playlistType).toBe('LIVE');
    });

    it('classifies a child media playlist with EVENT *and* an end list as VOD', async () => {
      installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: eventWithEndListChild },
        '720/index.m3u8': { body: eventWithEndListChild },
      });

      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
      });

      expect(info.playlistType).toBe('VOD');
    });

    it('returns UNKNOWN for a child media playlist with ambiguous metadata', async () => {
      installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: ambiguousChild },
        '720/index.m3u8': { body: ambiguousChild },
      });

      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
      });

      expect(info.playlistType).toBe('UNKNOWN');
    });

    it('returns UNKNOWN when a child fetch fails, never falling back to master metadata', async () => {
      // The master itself claims to be a finished VOD. A failed child fetch
      // must not silently promote the stream to VOD.
      const masterWithEndList = `${twoVariantMaster}\n#EXT-X-ENDLIST`;
      installFetchMock(masterWithEndList, {
        '1080/index.m3u8': { behavior: 'http-error' },
        '720/index.m3u8': { behavior: 'http-error' },
      });

      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
      });

      expect(info.ok).toBe(true);
      expect(info.playlistType).toBe('UNKNOWN');
    });

    it('returns UNKNOWN when a child fetch fails with a network error', async () => {
      installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { behavior: 'network-error' },
        '720/index.m3u8': { behavior: 'network-error' },
      });

      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
      });

      expect(info.playlistType).toBe('UNKNOWN');
    });

    it('returns UNKNOWN when a child fetch times out', async () => {
      installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { behavior: 'hang' },
        '720/index.m3u8': { behavior: 'hang' },
      });

      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 100, {
        classifyFromChildren: true,
      });

      expect(info.playlistType).toBe('UNKNOWN');
    });

    it('returns UNKNOWN when variants disagree — it never picks the first child', async () => {
      installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: eventChild },
        '720/index.m3u8': { body: vodChild },
      });

      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
      });

      // The first variant is a growing EVENT playlist; the second is finished.
      // Silently trusting either one would be an unverified assumption.
      expect(info.playlistType).toBe('UNKNOWN');
    });

    it('uses the selected playback variant when one is available', async () => {
      installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: eventChild },
        '720/index.m3u8': { body: vodChild },
      });

      const onSelectedVariant = await fetchHlsMasterInfo(
        MASTER_URI,
        undefined,
        5_000,
        { classifyFromChildren: true, preferredVariantUri: CHILD_720 },
      );
      expect(onSelectedVariant.playlistType).toBe('VOD');

      const onLiveVariant = await fetchHlsMasterInfo(
        MASTER_URI,
        undefined,
        5_000,
        { classifyFromChildren: true, preferredVariantUri: CHILD_1080 },
      );
      expect(onLiveVariant.playlistType).toBe('LIVE');
    });

    it('reuses the already-fetched child playlist instead of requesting it twice', async () => {
      const calls = installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: vodChild },
        '720/index.m3u8': { body: vodChild },
      });

      await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
        reuseCached: true,
      });
      const afterFirst = [...calls];
      expect(countCalls(afterFirst, '1080/index.m3u8')).toBe(1);
      expect(countCalls(afterFirst, '720/index.m3u8')).toBe(1);

      // A second probe (e.g. the player re-checking the manifest) must not
      // download the same child playlists again.
      await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
        reuseCached: true,
      });

      expect(countCalls(calls, '1080/index.m3u8')).toBe(1);
      expect(countCalls(calls, '720/index.m3u8')).toBe(1);
      expect(countCalls(calls, 'master.m3u8')).toBe(1);
    });

    it('shares one in-flight request between concurrent probes of the same child', async () => {
      const calls = installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: vodChild },
        '720/index.m3u8': { body: vodChild },
      });

      await Promise.all([
        fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
          classifyFromChildren: true,
          reuseCached: true,
        }),
        fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
          classifyFromChildren: true,
          reuseCached: true,
        }),
      ]);

      expect(countCalls(calls, '1080/index.m3u8')).toBe(1);
      expect(countCalls(calls, '720/index.m3u8')).toBe(1);
    });

    it('serves the pinned variant classification from cache without a new request', async () => {
      const calls = installFetchMock(twoVariantMaster, {
        '1080/index.m3u8': { body: vodChild },
        '720/index.m3u8': { body: vodChild },
      });

      await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000, {
        classifyFromChildren: true,
        reuseCached: true,
      });
      const before = calls.length;

      const type = await fetchHlsPlaylistType(CHILD_720, undefined, 5_000, {
        reuseCached: true,
      });

      expect(type).toBe('VOD');
      expect(calls.length).toBe(before);
    });

    it('classifies a media playlist served directly from its own markers', async () => {
      installFetchMock(vodChild, {}, 'media.m3u8');

      const info = await fetchHlsMasterInfo(
        'https://cdn.example/single/media.m3u8',
        undefined,
        5_000,
        { classifyFromChildren: true },
      );

      expect(info.ok).toBe(true);
      expect(info.isMaster).toBe(false);
      expect(info.playlistType).toBe('VOD');
    });

    it('never classifies a master playlist from its own text', async () => {
      const masterWithEndList = `${twoVariantMaster}\n#EXT-X-ENDLIST`;
      const calls = installFetchMock(masterWithEndList, {
        '1080/index.m3u8': { body: vodChild },
        '720/index.m3u8': { body: vodChild },
      });

      // Without child-driven classification a master stays UNKNOWN and no
      // child playlist is downloaded at all.
      const info = await fetchHlsMasterInfo(MASTER_URI, undefined, 5_000);

      expect(info.playlistType).toBe('UNKNOWN');
      expect(countCalls(calls, 'index.m3u8')).toBe(0);
    });
  });
});
