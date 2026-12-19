jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(async () => ({
    enabled: false,
    playlistUrl: '',
    title: 'VIP Streams',
    telegramChannels: [],
    teraboxLinks: [],
  })),
}));

import crypto from 'node:crypto';
import {
  canonicalVipPlaintext,
  formatVipKeyInput,
  normalizeVipKeyBody,
  vipKeyDocId,
} from '@/src/firebase/vip/vipKeyFormat';
import { parseVipPlaylistPayload } from '@/src/services/AdultCatalogService';

const nodeSha256 = async (s: string) =>
  crypto.createHash('sha256').update(s).digest('hex');

describe('VIP Vault Key & Catalog helpers', () => {
  it('formats, strips VIP- prefix, rejects confusable chars, and hashes deterministically', async () => {
    const raw = 'vip-ab2cd-ef3gh-jk4mn-pq5rs';
    expect(normalizeVipKeyBody(raw)).toBe('AB2CDEF3GHJK4MNPQ5RS');
    expect(canonicalVipPlaintext(raw)).toBe('AB2CD-EF3GH-JK4MN-PQ5RS');
    expect(formatVipKeyInput('vipab2cdef3ghjk4mnpq5rs')).toBe('VIP-AB2CD-EF3GH-JK4MN-PQ5RS');

    // Confusable chars 0/O/1/I/L are excluded from valid bodies
    expect(normalizeVipKeyBody('VIP-00000-AAAAA-BBBBB-CCCCC')).toBeNull();
    expect(normalizeVipKeyBody('VIP-11111-AAAAA-BBBBB-CCCCC')).toBeNull();

    const docId = await vipKeyDocId(raw, nodeSha256);
    expect(docId).toMatch(/^[0-9a-f]{64}$/);
    expect(docId).toBe(await nodeSha256('AB2CD-EF3GH-JK4MN-PQ5RS'));
  });

  it('parses both custom JSON feeds and M3U playlists cleanly and drops insecure/empty rows', () => {
    const jsonFeed = JSON.stringify([
      {
        id: 'ch1',
        title: 'VIP Stream One',
        streamUrl: 'https://cdn.example.com/hls/one.m3u8',
        posterUrl: 'https://cdn.example.com/img/one.jpg',
        category: 'Feature',
        headers: { Referer: 'https://cdn.example.com/' },
        isLive: true,
      },
      {
        title: 'Missing URL',
        streamUrl: 'javascript:alert(1)',
      },
    ]);
    const parsedJson = parseVipPlaylistPayload(jsonFeed);
    expect(parsedJson).toHaveLength(1);
    expect(parsedJson[0]).toMatchObject({
      id: 'ch1',
      title: 'VIP Stream One',
      streamUrl: 'https://cdn.example.com/hls/one.m3u8',
      headers: { Referer: 'https://cdn.example.com/' },
      isLive: true,
    });

    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 group-title="VIP VOD" tvg-logo="https://cdn.example.com/p.png",Late Night Feature',
      'https://cdn.example.com/movies/feature.mp4',
      '#EXTINF:-1 group-title="VIP Live",Private Channel 24/7',
      'https://cdn.example.com/live/ch.m3u8',
    ].join('\n');
    const parsedM3u = parseVipPlaylistPayload(m3u);
    expect(parsedM3u).toHaveLength(2);
    expect(parsedM3u[0]).toMatchObject({
      title: 'Late Night Feature',
      category: 'VIP VOD',
      isLive: false,
    });
    expect(parsedM3u[1]).toMatchObject({
      title: 'Private Channel 24/7',
      category: 'VIP Live',
      isLive: true,
    });
  });
});
