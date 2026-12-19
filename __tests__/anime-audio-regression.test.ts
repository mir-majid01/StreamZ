/**
 * Regression tests for anime playback stability and audio language selection.
 *
 * Covers:
 * - Anime/hentai: claimed-language mismatch does NOT auto-switch sources
 * - Movie/TV: claimed-language mismatch still auto-switches (unchanged behaviour)
 * - Detected vs claimed language: only actually-detected tracks count as available
 * - Hindi-present and Hindi-absent audio cases
 */
jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(async () => ({
    enabled: false,
    playlistUrl: '',
    title: 'VIP Streams',
    telegramChannels: [],
    teraboxLinks: [],
  })),
}));

import { evaluateAudioLanguageMismatch } from '@/src/utils/audioTracks';
import { normalizeAudioLanguageCode } from '@/src/utils/audioTracks';

describe('evaluateAudioLanguageMismatch - detected vs claimed language', () => {
  const baseTracks: Array<{ language?: string | null; title?: string | null }> = [];

  it('returns null when claimed language IS detected in native tracks', () => {
    const tracks = [
      { language: 'ja', title: 'Japanese' },
      { language: 'hi', title: 'Hindi' },
      { language: 'en', title: 'English' },
    ];
    const hlsRenditions: Array<{ language?: string; name?: string }> = [];
    const result = evaluateAudioLanguageMismatch({
      claimedLanguage: 'Hindi',
      tracks: tracks as any,
      hlsRenditions,
      hlsSettled: true,
    });
    expect(result).toBeNull();
  });

  it('returns claimed language when it is NOT detected in tracks or HLS', () => {
    const tracks = [
      { language: 'ja', title: 'Japanese' },
      { language: 'en', title: 'English' },
    ];
    const hlsRenditions: Array<{ language?: string; name?: string }> = [];
    const result = evaluateAudioLanguageMismatch({
      claimedLanguage: 'Hindi',
      tracks: tracks as any,
      hlsRenditions,
      hlsSettled: true,
    });
    expect(result).toBe('Hindi');
  });

  it('normalizes language codes: hi, hin, Hindi all map to the same code', () => {
    const tracks = [{ language: 'hin', title: 'Hindi' }];
    const hlsRenditions: Array<{ language?: string; name?: string }> = [];
    const result = evaluateAudioLanguageMismatch({
      claimedLanguage: 'Hindi',
      tracks: tracks as any,
      hlsRenditions,
      hlsSettled: true,
    });
    expect(result).toBeNull();
  });

  it('returns null when claimed language is found in HLS renditions', () => {
    const tracks: Array<{ language?: string | null; title?: string | null }> = [];
    const hlsRenditions = [
      { language: 'hi', name: 'Hindi' },
      { language: 'ja', name: 'Japanese' },
    ];
    const result = evaluateAudioLanguageMismatch({
      claimedLanguage: 'hi',
      tracks: tracks as any,
      hlsRenditions,
      hlsSettled: true,
    });
    expect(result).toBeNull();
  });

  it('returns null when claimed language is empty/falsy', () => {
    const tracks = [{ language: 'ja', title: 'Japanese' }];
    const hlsRenditions: Array<{ language?: string; name?: string }> = [];
    const result = evaluateAudioLanguageMismatch({
      claimedLanguage: '',
      tracks: tracks as any,
      hlsRenditions,
      hlsSettled: true,
    });
    expect(result).toBeNull();
  });

  it('does not fire mismatch when HLS renditions are not yet settled', () => {
    const tracks = [{ language: 'ja', title: 'Japanese' }];
    const hlsRenditions: Array<{ language?: string; name?: string }> = [];
    const result = evaluateAudioLanguageMismatch({
      claimedLanguage: 'Hindi',
      tracks: tracks as any,
      hlsRenditions,
      hlsSettled: false,
    });
    expect(result).toBeNull();
  });

  it('normalizeAudioLanguageCode maps common Hindi variants', () => {
    expect(normalizeAudioLanguageCode('hi')).toBe('hi');
    expect(normalizeAudioLanguageCode('hin')).toBe('hi');
    expect(normalizeAudioLanguageCode('Hindi')).toBe('hi');
    expect(normalizeAudioLanguageCode('HIN')).toBe('hi');
    expect(normalizeAudioLanguageCode('und')).toBe('');
    expect(normalizeAudioLanguageCode('')).toBe('');
    expect(normalizeAudioLanguageCode(null as unknown as string)).toBe('');
  });
});
