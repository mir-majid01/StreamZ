import {
  downloadSourceFingerprint,
  extForUrl,
  sniffContainerExt,
} from '@/src/utils/downloadSource';

describe('extForUrl', () => {
  it('parses only the last path segment', () => {
    expect(extForUrl('https://cdn.example.io/v', 'segment')).toBe('ts');
    expect(extForUrl('https://host/a.b/c', 'file')).toBe('mp4');
    expect(extForUrl('https://host/seg.ts#frag', 'segment')).toBe('ts');
    expect(extForUrl('https://host/file.', 'file')).toBe('mp4');
    expect(extForUrl('https://host/movie.MKV?token=1', 'file')).toBe('mkv');
    expect(extForUrl('https://host/movie.html', 'file')).toBe('mp4');
    expect(extForUrl('https://host/init.mp4', 'init')).toBe('mp4');
    expect(extForUrl('https://host/seg.jpg', 'segment')).toBe('ts');
    expect(extForUrl('https://host/dl?file=video.mkv', 'file')).toBe('mp4');
  });
});

const playlist = (over: Partial<any> = {}) => ({
  segments: [
    { uri: 'https://cdn.example.com/v/seg0.ts?token=AAA', duration: 6 },
    { uri: 'https://cdn.example.com/v/seg1.ts?token=AAA', duration: 6 },
  ],
  keys: [],
  mapInits: [],
  targetDuration: 6,
  totalDuration: 12,
  ...over,
});

const input = (over: Partial<any> = {}) => ({
  qualityHeight: 720,
  audioLanguage: 'hi',
  variant: { width: 1280, height: 720, bandwidth: 2000000, codecs: 'avc1', audioGroupId: 'aud' },
  audio: { groupId: 'aud', name: 'Hindi', language: 'hi', channels: '2' },
  video: playlist(),
  audioPlaylist: null,
  ...over,
});

describe('downloadSourceFingerprint', () => {
  it('token rotation keeps the fingerprint', () => {
    const rotated = input({
      video: playlist({
        segments: [
          { uri: 'https://cdn.example.com/v/seg0.ts?token=BBB', duration: 6 },
          { uri: 'https://cdn.example.com/v/seg1.ts?token=BBB', duration: 6 },
        ],
      }),
    });
    expect(downloadSourceFingerprint(rotated)).toBe(downloadSourceFingerprint(input()));
  });

  it('dub, encode, duration and count changes change it', () => {
    const base = downloadSourceFingerprint(input());
    expect(downloadSourceFingerprint(input({ audioLanguage: 'en' }))).not.toBe(base);
    expect(
      downloadSourceFingerprint(
        input({ variant: { width: 1280, height: 720, bandwidth: 4000000, codecs: 'hev1', audioGroupId: 'aud' } }),
      ),
    ).not.toBe(base);
    expect(
      downloadSourceFingerprint(
        input({ video: playlist({ segments: [{ uri: 'https://cdn.example.com/v/seg0.ts', duration: 4 }] }) }),
      ),
    ).not.toBe(base);
    expect(
      downloadSourceFingerprint(
        input({ audio: { groupId: 'aud', name: 'English', language: 'en', channels: '2' } }),
      ),
    ).not.toBe(base);
  });
});

describe('sniffContainerExt', () => {
  it('detects mp4/mkv/avi/ts and rejects junk', () => {
    const mp4 = new Uint8Array(32);
    mp4.set([0, 0, 0, 24], 0);
    mp4.set([...'ftyp'].map((c) => c.charCodeAt(0)), 4);
    expect(sniffContainerExt(mp4)).toBe('mp4');

    const mkv = new Uint8Array(32);
    mkv.set([0x1a, 0x45, 0xdf, 0xa3], 0);
    expect(sniffContainerExt(mkv)).toBe('mkv');

    const avi = new Uint8Array(32);
    avi.set([...'RIFF'].map((c) => c.charCodeAt(0)), 0);
    avi.set([...'AVI '].map((c) => c.charCodeAt(0)), 8);
    expect(sniffContainerExt(avi)).toBe('avi');

    const ts = new Uint8Array(188 * 4);
    ts[0] = ts[188] = ts[376] = ts[564] = 0x47;
    expect(sniffContainerExt(ts)).toBe('ts');

    expect(sniffContainerExt(new TextEncoder().encode('<html>403</html> padding padding'))).toBeNull();
  });
});

describe('DownloadService fingerprint gate wiring', () => {
  it('gate runs before sidecars and purges on mismatch', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src/services/DownloadService.ts'),
      'utf8',
    );
    const gate = src.indexOf('downloadSourceFingerprint({');
    const sidecars = src.indexOf('Download every sidecar');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(sidecars);
    expect(src).toContain('storedFingerprint !== fingerprint');
    expect(src).toContain('.source-fingerprint');
    expect(src).not.toContain('reportedTotal * 0.95');
  });
});
