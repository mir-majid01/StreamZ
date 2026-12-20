/**
 * Playback integrity regression tests (Phase 6).
 *
 * Covers three defects the mission must permanently resolve:
 *  1. Dub availability — verified dubs rank above unverified stubs.
 *  2. Quality switching stability — advertise only verified quality,
 *     distinguish adaptive vs source switching, recover to last working.
 *  3. Content identity — canonical identity across search → detail → playback,
 *     reject ambiguous/remake matches.
 *
 * All fixtures are mocked provider responses or public-domain style URLs;
 * nothing here hits a real network.
 */
import {
  buildSiblingQualitySources,
  inferSourceResolution,
} from '@/src/utils/streamQuality';
import {
  AUDIO_PRIMARY_PREFERENCE_BONUS,
  rankSources,
  type RankableSource,
  type RankingContext,
} from '@/src/utils/sourceRanking';
import { tooniboyTitleScore } from '@/src/services/StreamflixService';
import type { StreamflixSource } from '@/src/services/StreamflixService';

const mkSource = (over: Partial<StreamflixSource>): StreamflixSource => ({
  id: 's-1',
  name: 'Example',
  kind: 'hls',
  uri: '',
  headers: {},
  subtitles: [],
  extractor: 'vidrock',
  ...over,
});

const ranked = (
  id: string,
  language: string | undefined,
  over: Partial<RankableSource> = {},
): RankableSource => ({
  kind: 'hls',
  uri: '',
  subtitles: [],
  extractor: 'vidrock',
  id,
  language,
  ...over,
});

describe('playback integrity: verified dub ranking', () => {
  const verified = new Set(['vid-hi', 'vid-en']);
  const context: RankingContext = {
    preferredAudioLanguages: ['en', 'hi'],
    verifiedSourceIds: [...verified],
  };

  it('ranks a verified Hindi dub above an unverified Hindi stub', () => {
    const sources: RankableSource[] = [
      ranked('meow-hi', 'Hindi', { uri: '', extractor: 'meowtv' }), // unverified stub
      ranked('vid-hi', 'Hindi', { uri: 'https://v.example/hi.m3u8' }), // verified
    ];
    const out = rankSources(sources, context);
    const ids = new Set(out.map((o) => o.source.id));
    expect(ids).toEqual(new Set(['vid-hi', 'meow-hi']));
    // The verified dub must rank first.
    expect(out[0].source.id).toBe('vid-hi');
    expect(out[1].source.id).toBe('meow-hi');
    expect(out[0].score.total - out[1].score.total).toBeGreaterThan(0);
  });

  it('does not give AUDIO_PRIMARY_PREFERENCE_BONUS to unverified language claims', () => {
    const sources: RankableSource[] = [
      ranked('stub-ta', 'Tamil', { uri: '', extractor: 'meowtv' }),
      ranked('stub-bn', 'Bengali', { uri: '', extractor: 'meowtv' }),
    ];
    const out = rankSources(sources, {
      ...context,
      preferredAudioLanguages: ['en', 'hi'],
    });
    // Both unverified, non-preferred languages: neither gets the primary
    // preference bonus. They tie at the declared-other tier.
    const ids = new Set(out.map((o) => o.source.id));
    expect(ids).toEqual(new Set(['stub-ta', 'stub-bn']));
    expect(out[0].score.total).toBe(out[1].score.total);
  });

  it('keeps full priority for verified sources regardless of language tier', () => {
    const sources: RankableSource[] = [
      ranked('vid-hi', 'Hindi', { uri: 'https://v.example/hi.m3u8' }),
      ranked('other-fr', 'French', { uri: 'https://v.example/fr.m3u8', extractor: 'other' }),
    ];
    const out = rankSources(sources, {
      ...context,
      preferredAudioLanguages: ['en'],
      verifiedSourceIds: ['vid-hi'],
    });
    expect(out[0].source.id).toBe('vid-hi');
    expect(out[0].score.total - out[1].score.total).toBeGreaterThan(
      AUDIO_PRIMARY_PREFERENCE_BONUS / 2,
    );
  });
});

describe('playback integrity: verified quality advertising (Phase 3)', () => {
  const base: StreamflixSource[] = [
    mkSource({ id: 'v-1080p', name: 'Atlas 1080p', resolution: 1080, uri: 'https://mp4.example/1080.mp4' }),
    mkSource({ id: 'v-720p', name: 'Atlas 720p', resolution: 720, uri: 'https://mp4.example/720.mp4' }),
    mkSource({ id: 'v-480p-stub', name: 'Atlas 480p', resolution: 480, uri: '' }),
  ];

  it('advertises only sources with URIs when nothing is verified', () => {
    const options = buildSiblingQualitySources({
      sources: base,
      activeSourceId: 'v-1080p',
    });
    expect(options.map((o) => o.label)).toEqual(['1080p', '720p']);
  });

  it('holds back an unverified 1080p stub (advertised-but-failing switch)', () => {
    const options = buildSiblingQualitySources({
      sources: base,
      activeSourceId: 'v-1080p',
      verifiedSourceIds: [],
    });
    expect(options.map((o) => o.label)).not.toContain('480p');
    expect(options.map((o) => o.label)).toEqual(['1080p', '720p']);
  });

  it('advertises a verified stub when it is probe-verified playable', () => {
    const options = buildSiblingQualitySources({
      sources: base,
      activeSourceId: 'v-1080p',
      verifiedSourceIds: ['v-480p-stub'],
    });
    expect(options.map((o) => o.label).sort()).toEqual(['1080p', '480p', '720p']);
  });

  it('infers resolution from names for HLS streams without explicit resolution', () => {
    expect(inferSourceResolution(mkSource({ name: 'Movie (1080p)', uri: '' }))).toBe(1080);
    expect(inferSourceResolution(mkSource({ name: 'Movie (720p)', uri: '' }))).toBe(720);
    expect(inferSourceResolution(mkSource({ name: 'Movie', uri: '' }))).toBe(0);
  });
});

describe('playback integrity: content identity (Phase 4)', () => {
  it('rejects remakes with different years (score 0)', () => {
    expect(tooniboyTitleScore('The Lion King (1994)', 'The Lion King (2019)')).toBe(0);
    expect(tooniboyTitleScore('Ocean\'s Eleven (1960)', 'Ocean\'s Eleven (2001)')).toBe(0);
  });

  it('scores exact title match 100 regardless of year presence', () => {
    expect(tooniboyTitleScore('Naruto', 'Naruto')).toBe(100);
    expect(tooniboyTitleScore('Naruto (2002)', 'Naruto (2002)')).toBe(100);
  });

  it('treats year mismatch on only one side as ambiguous (low score)', () => {
    // The scored title has no year but the candidate does — cannot confirm
    // it is the same title.
    expect(tooniboyTitleScore('Naruto', 'Naruto (2002)')).toBe(60);
    expect(tooniboyTitleScore('Naruto (2002)', 'Naruto')).toBe(60);
  });

  it('matches stripped titles at 85 when neither side has a year', () => {
    expect(tooniboyTitleScore('The Lion King', 'The Lion King (Hindi Dub)')).toBe(85);
    expect(tooniboyTitleScore('Spirited Away', 'Spirited Away (Fan Dub)')).toBe(85);
  });
});

describe('playback integrity: coordinator invariants (Phase 5)', () => {
  const signals = (over: Partial<{ failed: boolean; hasSource: boolean; confirmed: boolean; resolving: boolean; candidatesPending: boolean }> = {}) => ({
    failed: false,
    hasSource: false,
    confirmed: false,
    resolving: false,
    candidatesPending: false,
    ...over,
  });

  // These exercise deriveStage-style invariants that the coordinator relies on:
  // a returned URL is not "playing" until confirmed, failure beats confirmed.
  it('never reports playing from a returned URL alone', () => {
    const { deriveStage } = require('@/src/utils/sourceResolution');
    expect(deriveStage(signals({ hasSource: true, confirmed: false }))).toBe('starting');
    expect(deriveStage(signals({ hasSource: true }))).toBe('starting');
  });

  it('reports playing only after player confirmation', () => {
    const { deriveStage } = require('@/src/utils/sourceResolution');
    expect(deriveStage(signals({ hasSource: true, confirmed: true }))).toBe('playing');
  });

  it('reports failure over a stale confirmed source', () => {
    const { deriveStage } = require('@/src/utils/sourceResolution');
    expect(
      deriveStage(signals({ failed: true, hasSource: true, confirmed: true })),
    ).toBe('failed');
  });

  it('distinguishes checking from available from resolving', () => {
    const { deriveStage } = require('@/src/utils/sourceResolution');
    expect(deriveStage(signals())).toBe('checking');
    expect(deriveStage(signals({ candidatesPending: true }))).toBe('available');
    expect(deriveStage(signals({ resolving: true }))).toBe('resolving');
  });
});
