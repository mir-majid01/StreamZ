/**
 * Phase 3 audio switching regressions.
 *
 * These cover the evidence-based rules added to the audio/subtitle switch path:
 * stale indices are rejected, explicit selections are confirmed (and restored
 * when the native report refuses or drops them), mismatch failover waits for
 * the HLS rendition list, and explicit dub picks are verified before playback
 * is torn down. Source-level assertions keep the wiring in PlayerCore /
 * PlayerScreen from drifting away from the tested helpers.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AudioTrack } from 'react-native-video';
import {
  AUDIO_SWITCH_CONFIRM_TIMEOUT_MS,
  evaluateAudioLanguageMismatch,
  evaluateAudioSwitch,
  hasAudioTrackIndex,
  resolveActiveAudioIndex,
  tracksExposeAudioLanguage,
} from '@/src/utils/audioTracks';
import { StreamflixService } from '@/src/services/StreamflixService';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const track = (over: Partial<AudioTrack> & { index: number }): AudioTrack => ({
  title: undefined,
  language: undefined,
  bitrate: undefined,
  type: undefined,
  selected: undefined,
  ...over,
});

const ENGLISH = [
  track({ index: 0, language: 'en', selected: true }),
  track({ index: 1, language: 'hi' }),
];
const HINDI = [
  track({ index: 0, language: 'en' }),
  track({ index: 1, language: 'hi', selected: true }),
];
const RENDITIONS = [
  {
    groupId: 'aud',
    name: 'English',
    language: 'en',
    uri: 'https://cdn.example/en.m3u8',
    isDefault: true,
    autoselect: true,
  },
  {
    groupId: 'aud',
    name: 'Hindi',
    language: 'hi',
    uri: 'https://cdn.example/hi.m3u8',
    isDefault: false,
    autoselect: true,
  },
];

describe('audio track indices never trust a stale selection', () => {
  it('recognises a native-reported index and rejects missing ones', () => {
    expect(hasAudioTrackIndex(ENGLISH, 1)).toBe(true);
    expect(hasAudioTrackIndex(ENGLISH, 7)).toBe(false);
    expect(hasAudioTrackIndex(ENGLISH, null)).toBe(false);
  });

  it('falls back to the native selected track, not a stale pick', () => {
    expect(resolveActiveAudioIndex(ENGLISH, 9)).toBe(0);
    expect(resolveActiveAudioIndex(HINDI, 9)).toBe(1);
  });

  it('reports nothing rather than a dead index when the report itself is silent', () => {
    const silent = [track({ index: 0 }), track({ index: 1 })];
    expect(resolveActiveAudioIndex(silent, 5)).toBeNull();
  });

  it('uses native indices, not list positions, when they differ', () => {
    // Some Android reports number tracks by their remote id.
    const sparse = [
      track({ index: 4, language: 'en' }),
      track({ index: 5, language: 'hi' }),
    ];
    expect(hasAudioTrackIndex(sparse, 5)).toBe(true);
    expect(hasAudioTrackIndex(sparse, 1)).toBe(false);
    expect(resolveActiveAudioIndex(sparse, 5)).toBe(5);
    expect(resolveActiveAudioIndex(sparse, 1)).toBeNull();
  });
});

describe('EN ↔ HI selection confirmation', () => {
  it('waits while the player has not yet selected the requested track', () => {
    expect(evaluateAudioSwitch(ENGLISH, 1)).toBe('pending');
    expect(evaluateAudioSwitch(HINDI, 1)).toBe('confirmed');
  });

  it('changes verdict when the user goes back from Hindi to English', () => {
    expect(evaluateAudioSwitch(HINDI, 0)).toBe('pending');
    expect(evaluateAudioSwitch(ENGLISH, 0)).toBe('confirmed');
  });

  it('fails a switch whose target disappears from the native report', () => {
    expect(evaluateAudioSwitch(ENGLISH, 9)).toBe('failed');
  });

  it('does not treat a player report without selected flags as confirmed', () => {
    const silent = [track({ index: 0, language: 'en' }), track({ index: 1, language: 'hi' })];
    expect(evaluateAudioSwitch(silent, 1)).toBe('unconfirmed');
  });

  it('keeps a bounded confirmation timeout', () => {
    expect(AUDIO_SWITCH_CONFIRM_TIMEOUT_MS).toBeGreaterThan(0);
    expect(AUDIO_SWITCH_CONFIRM_TIMEOUT_MS).toBeLessThanOrEqual(5000);
  });
});

describe('audio mismatch failover decision', () => {
  const base = {
    claimedLanguage: 'Hindi',
    tracks: ENGLISH,
    hlsRenditions: [],
    hlsSettled: true,
  };

  it('does not fire before the HLS master rendition list has settled', () => {
    // Delayed discovery: the first native report can arrive before the master
    // manifest fetch resolves. Firing here is the old false-failover bug.
    expect(evaluateAudioLanguageMismatch({ ...base, hlsSettled: false })).toBeNull();
  });

  it('does not fire when the claimed language is present in native tracks', () => {
    expect(evaluateAudioLanguageMismatch(base)).toBeNull();
  });

  it('does not fire when the claimed language exists only as an HLS rendition', () => {
    expect(
      evaluateAudioLanguageMismatch({ ...base, hlsRenditions: RENDITIONS }),
    ).toBeNull();
  });

  it('fires for an English-only stream claiming Hindi once both lists settled', () => {
    const englishOnlyTracks = [track({ index: 0, language: 'en', selected: true })];
    expect(
      evaluateAudioLanguageMismatch({
        ...base,
        tracks: englishOnlyTracks,
        hlsSettled: true,
      }),
    ).toBe('Hindi');
  });

  it('fires when settled HLS renditions contain only English and tracks are untagged', () => {
    const untagged = [track({ index: 0, title: 'Track 1', language: 'und' })];
    expect(tracksExposeAudioLanguage(untagged)).toBe(false);
    expect(
      evaluateAudioLanguageMismatch({
        ...base,
        tracks: untagged,
        hlsRenditions: [RENDITIONS[0]],
      }),
    ).toBe('Hindi');
  });

  it('does not call untagged tracks on a non-HLS stream evidence of absence', () => {
    const untagged = [track({ index: 0, title: 'Track 1', language: 'und' })];
    expect(
      evaluateAudioLanguageMismatch({
        ...base,
        tracks: untagged,
        hlsRenditions: [],
      }),
    ).toBeNull();
  });

  it('stays silent when no tracks were reported or the claim has no language code', () => {
    expect(evaluateAudioLanguageMismatch({ ...base, tracks: [] })).toBeNull();
    expect(
      evaluateAudioLanguageMismatch({ ...base, claimedLanguage: 'und' }),
    ).toBeNull();
  });
});

describe('dub probing separates unverified from verified', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    StreamflixService.resetTransientCaches();
  });

  const hindiDub = {
    id: 'dub-hi',
    name: 'Hindi Dub',
    kind: 'hls' as const,
    uri: 'https://cdn.example/hi.m3u8',
    headers: {},
    subtitles: [],
    extractor: 'vidrock' as const,
    language: 'Hindi',
  };

  it('treats a failed probe as unverified', async () => {
    // 404: definitive evidence the stream is gone — the claim is dropped.
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 404,
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    const verified = await StreamflixService.probeLanguageDubs([hindiDub]);
    expect(verified).toEqual([]);
  });

  it('keeps a claimed dub alive (unverified) when the probe only sees a gateway blip', async () => {
    // Batch14: a 502 flake is not evidence the dub is gone; the claim
    // survives as languageProven:false ("(claimed)") instead of being
    // pruned from the dub drawer.
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 502,
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    const verified = await StreamflixService.probeLanguageDubs([hindiDub]);
    expect(verified.map((s) => s.id)).toEqual(['dub-hi']);
    expect(verified[0].languageProven).toBe(false);
  });

  it('treats an HTML interception page as unverified even with HTTP 200', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    const verified = await StreamflixService.probeLanguageDubs([hindiDub]);
    expect(verified).toEqual([]);
  });

  it('keeps a dub that probes as a real HLS stream with a live child', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input) === hindiDub.uri) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/vnd.apple.mpegurl' },
          text: async () => '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n',
        };
      }
      return { ok: true, status: 206, body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;
    const verified = await StreamflixService.probeLanguageDubs([hindiDub]);
    expect(verified.map((s) => s.id)).toEqual(['dub-hi']);
  });

  it('treats a dead MeowTV Hindi stub (HTTP 410) as unverified', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/streams/ticket')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ticket: 'ticket-1' }),
        };
      }
      if ((init?.method ?? 'GET') === 'GET') {
        return { ok: false, status: 410 };
      }
      return { ok: false, status: 500 };
    }) as unknown as typeof fetch;
    const verified = await StreamflixService.probeLanguageDubs([
      {
        id: 'meowtv-hindi',
        name: 'Hindi (MeowTV)',
        language: 'Hindi',
        kind: 'hls',
        uri: '',
        headers: {},
        subtitles: [],
        extractor: 'meowtv',
        extractUrl: 'https://api.meowtv.ru/streams/tv/65733/1/1?s=hindi',
      },
    ]);
    expect(verified).toEqual([]);
  });

  it('hides dead declared-language stubs from player and download pickers', () => {
    const drawer = read('src/components/player/PlayerSettingsDrawer.tsx');
    const screen = read('src/screens/PlayerScreen.tsx');
    const detail = read('src/screens/DetailScreen.tsx');
    // Dub rows require alive evidence; the active source gets no bypass
    // (an active claim-only source goes to its own Now-playing line).
    expect(drawer).toContain('buildDubRows(');
    expect(drawer).not.toContain('s.id === activeStreamflixSourceId),');
    expect(drawer).toContain('No verified language dubs found for this title.');
    // Background probing prunes every unverified empty-URI language stub,
    // not just Vidzee.
    expect(screen).not.toContain(
      "s.extractor === 'vidzee' && !s.uri && !verifiedIds.has(s.id)",
    );
    expect(screen).toContain('!s.language?.trim() ||');
    expect(detail).toContain('!s.language?.trim() ||');
  });
});

describe('PlayerCore wiring for confirmed switching and stale guards', () => {
  const core = read('src/components/player/PlayerCore.tsx');
  const screen = read('src/screens/PlayerScreen.tsx');

  it('only marks a dub verified from probe/playback evidence, never from having a uri', () => {
    expect(core).toContain('verified: Boolean(verifiedDubIds?.has(s.id) || s.alive),');
    expect(core).not.toContain('verified: Boolean(s.uri)');
    expect(screen).not.toContain('for (const u of unpacked) {\n            if (u.uri) next.add(u.id);');
  });

  it('validates the selected index, confirms the switch and restores on failure', () => {
    expect(core).toContain('!hasAudioTrackIndex(tracks, selected)');
    expect(core).toContain('evaluateAudioSwitch(tracks, pending.targetIndex)');
    expect(core).toContain('restoreAudioSelection(pending.previousSelected)');
    expect(core).toContain('AUDIO_SWITCH_CONFIRM_TIMEOUT_MS');
    expect(core).toContain("'That audio track is not available on this stream.'");
    expect(core).toContain('The selected audio track is no longer available.');
  });

  it('re-validates and auto-selects on every fresh native report, not only at mount', () => {
    // onAudioTracks is the callback that receives delayed reports.
    const callback = core.slice(
      core.indexOf('const onAudioTracks = useCallback('),
      core.indexOf('// If the native player omitted ISO language tags'),
    );
    expect(callback).toContain('hasAudioTrackIndex(tracks, defaultAudioIndexRef.current)');
    expect(callback).toContain('findPreferredAudioTrackIndex(tracks, targetLang)');
    expect(callback).toContain('setSelectedAudioIndex(preferred)');
  });

  it('gates mismatch failover on the shared decision helper', () => {
    expect(core).toContain('evaluateAudioLanguageMismatch({');
    expect(core).toContain('hlsSettled: hlsRenditionsSettledRef.current');
    expect(core).toContain('hlsRenditionsSettledRef.current = true;');
    expect(core).toContain('evaluateAudioMismatch();');
  });

  it('does not drop a manual/default pick on the next automatic report', () => {
    expect(core).toContain('const handleSelectAudio = useCallback(');
    expect(core).toContain('manualAudioPickRef.current = true;');
    expect(core).toContain('if (!manualAudioPickRef.current && targetLang)');
  });
});

describe('PlayerScreen wiring for explicit dubs, failover and position', () => {
  const screen = read('src/screens/PlayerScreen.tsx');
  const core = read('src/components/player/PlayerCore.tsx');

  it('verifies an explicit, unverified dub before unmounting the current playback', () => {
    const callback = screen.slice(
      screen.indexOf('const handleSelectStreamflixSource = useCallback('),
      screen.indexOf('// Discover and verify available audio dubs'),
    );
    expect(callback).toContain('if (isExplicitDub && candidate && !verifiedDubIds.has(id))');
    const probeIndex = callback.indexOf('await StreamflixService.probeLanguageDubs(');
    const teardownIndex = callback.indexOf('switchToSource();\n    },');
    expect(probeIndex).toBeGreaterThan(0);
    expect(probeIndex).toBeLessThan(teardownIndex);
    expect(callback).toContain("notifySelectedDubUnavailableRef.current('Kept the current audio.')");
  });

  it('keeps the position across the switch and only clears explicit intent on failover', () => {
    expect(core).toContain('const resumeAt = currentTimeRef.current;');
    expect(core).toContain('onSelectStreamflixSource?.(id, resumeAt, { languageCode });');
    expect(screen).toContain('setEffectiveResumeFrom(resumeFromSeconds);');
    expect(screen).toContain('explicitDubAttemptRef.current = null;');
    expect(screen).toContain('explicitDubAttemptRef.current = id;');
    expect(screen).toContain('if (!opts?.failover) {');
    expect(screen).toContain('{ failover: true }');
    expect(screen).toContain('handleSelectStreamflixSource(next.id, resumeFromSeconds, {');
  });

  it('reports meaningful failure instead of silently falling through', () => {
    expect(screen).toContain('const notifySelectedDubUnavailable = useCallback(');
    expect(screen).toContain("title = 'Selected audio dub unavailable'");
    expect(screen).toContain('<ToastTitle>{`${title}`}</ToastTitle>');
    expect(screen).toContain('The selected stream could not be verified. Trying a fallback stream.');
    expect(screen).toContain("'That dub is no longer listed. Using the best available stream.'");
    expect(screen).toContain('The current source does not provide ${claimedLanguage} audio.');
  });

  it('keeps Smart Play off to the single candidate while still marking the chosen dub', () => {
    expect(screen).toContain('const attempted = !smartPlayEnabled');
    expect(screen).toContain('explicitDubAttemptRef.current = id;');
  });
});
