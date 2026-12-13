import {
  buildLocalMasterPlaylist,
  parseMasterAudioRenditions,
  parseMasterPlaylistFull,
  toAbsoluteFilePlaylist,
} from '@/src/utils/hlsVariants';

const SAMPLE_MASTER = [
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="eng",DEFAULT=YES,AUTOSELECT=YES,URI="audio/eng.m3u8"',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi Dub",LANGUAGE="hi",DEFAULT=NO,AUTOSELECT=YES,URI="audio/hin.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=4200000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"',
  '1080p/index.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=2100000,RESOLUTION=1280x720,AUDIO="aud"',
  '720p/index.m3u8',
].join('\n');

describe('HLS audio renditions and offline master playlist', () => {
  it('parses demuxed #EXT-X-MEDIA:TYPE=AUDIO tracks and links AUDIO groupId', () => {
    const renditions = parseMasterAudioRenditions(
      SAMPLE_MASTER,
      'https://cdn.example.com/movie/master.m3u8',
    );
    expect(renditions).toHaveLength(2);
    expect(renditions[0]).toMatchObject({
      groupId: 'aud',
      name: 'English',
      language: 'eng',
      isDefault: true,
      uri: 'https://cdn.example.com/movie/audio/eng.m3u8',
    });
    expect(renditions[1]).toMatchObject({
      groupId: 'aud',
      name: 'Hindi Dub',
      language: 'hi',
      isDefault: false,
      uri: 'https://cdn.example.com/movie/audio/hin.m3u8',
    });

    const parsed = parseMasterPlaylistFull(
      SAMPLE_MASTER,
      'https://cdn.example.com/movie/master.m3u8',
    );
    expect(parsed.isMaster).toBe(true);
    expect(parsed.variants[0].audioGroupId).toBe('aud');
    expect(parsed.audioRenditions).toHaveLength(2);
  });

  it('builds a local master playlist and rewrites child URIs for Android FileDataSource', () => {
    const master = buildLocalMasterPlaylist({
      videoRelUri: 'video.file.m3u8',
      width: 1920,
      height: 1080,
      bandwidth: 4200000,
      codecs: 'avc1.640028,mp4a.40.2',
      audioTracks: [
        {
          relUri: 'audio.file.m3u8',
          name: 'Hindi Dub',
          language: 'hi',
          isDefault: true,
        },
      ],
    });
    expect(master).toContain('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi Dub",LANGUAGE="hi"');
    expect(master).toContain('URI="audio.file.m3u8"');
    expect(master).toContain('AUDIO="aud"');

    const abs = toAbsoluteFilePlaylist(
      master,
      'file:///data/user/0/com.streamz/files/downloads/m1/local.file.m3u8',
    );
    expect(abs).toContain(
      'URI="file:///data/user/0/com.streamz/files/downloads/m1/audio.file.m3u8"',
    );
    expect(abs).toContain(
      'file:///data/user/0/com.streamz/files/downloads/m1/video.file.m3u8',
    );
  });
});
