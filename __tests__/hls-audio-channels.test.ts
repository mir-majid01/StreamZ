import {
  parseMasterAudioRenditions,
  parseMasterPlaylistFull,
} from '@/src/utils/hlsVariants';

describe('HLS audio renditions with CHANNELS', () => {
  const MASTER_WITH_CHANNELS = [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="eng",CHANNELS="2",DEFAULT=YES,AUTOSELECT=YES,URI="audio/eng.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Hindi Dub",LANGUAGE="hi",CHANNELS="6",DEFAULT=NO,AUTOSELECT=YES,URI="audio/hin.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=4200000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"',
    '1080p/index.m3u8',
  ].join('\n');

  it('parses CHANNELS from #EXT-X-MEDIA and includes it in the rendition', () => {
    const renditions = parseMasterAudioRenditions(
      MASTER_WITH_CHANNELS,
      'https://cdn.example.com/movie/master.m3u8',
    );
    expect(renditions).toHaveLength(2);
    expect(renditions[0]).toMatchObject({
      groupId: 'aud',
      name: 'English',
      language: 'eng',
      channels: '2',
      isDefault: true,
    });
    expect(renditions[1]).toMatchObject({
      groupId: 'aud',
      name: 'Hindi Dub',
      language: 'hi',
      channels: '6',
      isDefault: false,
    });
  });

  it('includes channels in the full master parse', () => {
    const parsed = parseMasterPlaylistFull(
      MASTER_WITH_CHANNELS,
      'https://cdn.example.com/movie/master.m3u8',
    );
    expect(parsed.audioRenditions[0].channels).toBe('2');
    expect(parsed.audioRenditions[1].channels).toBe('6');
  });
});
