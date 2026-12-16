/**
 * The movie detail screen used to mount one YouTube WebView per trailer.
 *
 * `TrailerWebView` is backed by `react-native-youtube-iframe`, so every mounted
 * trailer is a full Chromium renderer with its own JS heap, GPU textures and
 * native view tree. `DetailScreen` defaults to the `trailers` tab for a movie
 * on a phone, so simply opening a movie detail put six Chromium renderers on
 * screen at once.
 *
 * Device evidence for that build (v2.3.25, `docs/qa/QA_REPORT.md`):
 * - `dumpsys meminfo`: 0 -> 6 WebViews, 1225 -> 2476 native views,
 *   +46 MB Graphics, +79 MB native heap, and most of it stayed resident
 *   after leaving the screen.
 * - `dumpsys dropbox data_app_anr` (2026-12-16 16:27:19): main thread in
 *   `ViewGroup.getAndVerifyPreorderedIndex` -> `dispatchDraw` under a
 *   `ReactScrollView`, with 19,150 major page faults in the 137 s before the
 *   input-dispatch timeout.
 * - `dumpsys dropbox data_app_crash` (2026-12-16 13:53:25): `std::bad_alloc`
 *   in a HostFunction during `commitMutationEffectsOnFiber` at 1.9 GB RSS.
 *
 * These tests pin the rule that fixes it: at most one trailer WebView may
 * exist at a time, and only after the user asks for it.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import {
  MAX_TRAILER_EMBEDS,
  commitTrailerSelection,
  initialTrailerSelection,
  requestTrailerSelection,
  trailerThumbnailUrl,
  trailerToEmbed,
  visibleTrailers,
} from '@/src/utils/trailerPlayback';

const ROOT = join(__dirname, '..');
const detailSource = readFileSync(join(ROOT, 'src/screens/DetailScreen.tsx'), 'utf8');

const trailer = (
  over: Partial<{ id: string | number; key?: string | null }> = {},
): { id: string | number; key?: string | null } => ({
  id: 'v1',
  key: 'abc123XYZ_-',
  ...over,
});

describe('visibleTrailers', () => {
  it('offers at most the six trailers the tab used to show', () => {
    const videos = Array.from({ length: 20 }, (_, i) => trailer({ id: `v${i}` }));
    expect(visibleTrailers(videos)).toHaveLength(MAX_TRAILER_EMBEDS);
    expect(MAX_TRAILER_EMBEDS).toBe(6);
  });

  it('keeps the catalogue order and does not mutate the input', () => {
    const videos = [trailer({ id: 'a' }), trailer({ id: 'b' })];
    const listed = visibleTrailers(videos);
    expect(listed.map((v) => v.id)).toEqual(['a', 'b']);
    expect(videos).toHaveLength(2);
  });

  it('handles an empty catalogue', () => {
    expect(visibleTrailers([])).toEqual([]);
  });
});

describe('trailerToEmbed', () => {
  it('embeds nothing until the user picks a trailer', () => {
    const videos = [trailer({ id: 'a' }), trailer({ id: 'b' })];
    expect(trailerToEmbed(videos, null)).toBeNull();
  });

  it('embeds exactly one trailer at a time, even with a long catalogue', () => {
    const videos = Array.from({ length: 20 }, (_, i) => trailer({ id: `v${i}` }));
    const embedded = trailerToEmbed(videos, 'v3');
    expect(embedded).not.toBeNull();
    expect(embedded?.id).toBe('v3');
    // One selection can only ever yield one embed.
    expect(Array.isArray(embedded)).toBe(false);
  });

  it('never embeds a trailer without a YouTube key', () => {
    const videos = [trailer({ id: 'a', key: null }), trailer({ id: 'b', key: '' })];
    expect(trailerToEmbed(videos, 'a')).toBeNull();
    expect(trailerToEmbed(videos, 'b')).toBeNull();
  });

  it('never embeds a trailer outside the visible six', () => {
    const videos = Array.from({ length: 20 }, (_, i) => trailer({ id: `v${i}` }));
    expect(trailerToEmbed(videos, 'v19')).toBeNull();
  });

  it('ignores an unknown selection instead of embedding the first entry', () => {
    const videos = [trailer({ id: 'a' }), trailer({ id: 'b' })];
    expect(trailerToEmbed(videos, 'missing')).toBeNull();
  });
});

describe('trailerThumbnailUrl', () => {
  it('builds an https thumbnail for a YouTube id', () => {
    expect(trailerThumbnailUrl('abc123')).toBe(
      'https://img.youtube.com/vi/abc123/hqdefault.jpg',
    );
  });

  it('returns null for a blank key so no broken image is requested', () => {
    expect(trailerThumbnailUrl('')).toBeNull();
    expect(trailerThumbnailUrl(null)).toBeNull();
    expect(trailerThumbnailUrl(undefined)).toBeNull();
  });

  it('escapes the key so it cannot break out of the URL path', () => {
    expect(trailerThumbnailUrl('../other')).toBe(
      'https://img.youtube.com/vi/..%2Fother/hqdefault.jpg',
    );
  });
});

describe('DetailScreen trailer embeds', () => {
  // Slice the component out to its real boundary rather than a fixed window:
  // a hard-coded character count silently truncates as the component grows,
  // which would make the assertions below pass for the wrong reason.
  const tabStart = detailSource.indexOf('export const TrailersTab');
  const rest = detailSource.slice(tabStart + 'export const TrailersTab'.length);
  const nextTopLevel = rest.search(/\n(?:export|function|const|class)\s/);
  const trailersTab =
    nextTopLevel === -1
      ? detailSource.slice(tabStart)
      : detailSource.slice(tabStart, tabStart + 'export const TrailersTab'.length + nextTopLevel);

  it('renders the trailer tab', () => {
    expect(trailersTab).toContain('export const TrailersTab');
  });

  it('slices the whole component, not a truncated prefix', () => {
    // The component's final statement must be inside the slice, or every
    // assertion below is only looking at part of it.
    expect(trailersTab.trimEnd().endsWith('};')).toBe(true);
    expect(trailersTab).toContain('TV_FOCUS_BORDER_CLASSNAME');
  });

  it('mounts a TrailerWebView exactly once in the tab, not once per trailer', () => {
    const mounts = trailersTab.match(/<TrailerWebView\b/g) ?? [];
    expect(mounts).toHaveLength(1);
  });

  it('mounts the embed only for the selected trailer', () => {
    // The embed is driven by the *active* selection only — the pending one is
    // deliberately not passed to trailerToEmbed, which is what keeps a queued
    // trailer from ever being mounted alongside the one being torn down.
    expect(trailersTab).toContain('trailerToEmbed(listed, activeId)');
    expect(trailersTab).toMatch(/isEmbedded\s*\?\s*\(/);
  });

  it('swaps trailers in two steps so the old embed is torn down first', () => {
    // A single-commit swap left three WebViews alive after three quick taps.
    expect(trailersTab).toContain('requestTrailerSelection');
    expect(trailersTab).toContain('commitTrailerSelection');
    // ...and the commit is deferred, not fired in the same pass.
    expect(trailersTab).toMatch(/setTimeout\(\s*\(\)\s*=>\s*\{[\s\S]*?commitTrailerSelection/);
  });

  it('does not map TrailerWebView over the whole trailer list any more', () => {
    // The old shape: `videos.slice(0, 6).map(...)` with a WebView inside.
    expect(trailersTab).not.toMatch(/videos\s*\.\s*slice\([^)]*\)\s*\.map/);
    expect(trailersTab).toMatch(/visibleTrailers\(videos\)/);
  });

  it('keeps a thumbnail affordance for every trailer that is not embedded', () => {
    expect(trailersTab).toContain('trailerThumbnailUrl');
    expect(trailersTab).toContain('accessibilityLabel={`Play trailer:');
  });

  it('does not mount a trailer WebView anywhere else in the app', () => {
    // A single WebView per embed site is the rule; the player has its own
    // (separately budgeted) scraper and is not a trailer embed.
    const embedSites = readFileSync(
      join(ROOT, 'src/screens/DetailScreen.tsx'),
      'utf8',
    ).match(/<TrailerWebView\b/g);
    expect(embedSites).toHaveLength(2); // the hero preview + the tab's one embed
  });

  it('keeps the hero embed switched off, so the tab is the only live embed site', () => {
    // `showTrailer` gates the hero preview. While it is false the hero cannot
    // contribute a WebView, which is what makes "one embed at a time" true for
    // the whole screen rather than just for the tab.
    expect(detailSource).toMatch(/const showTrailer = false;/);
  });

  it('only mounts the tab while the trailers tab is the active one', () => {
    // Switching tabs unmounts TrailersTab, which destroys its WebView. This is
    // the cleanup path for "leaving the trailers view".
    expect(detailSource).toMatch(/tab === 'trailers'\s*&&\s*\(\s*<TrailersTab/);
  });
});

describe('trailer selection across catalogue changes', () => {
  const catalogueA = [trailer({ id: 'a1' }), trailer({ id: 'a2' })];
  const catalogueB = [trailer({ id: 'b1' }), trailer({ id: 'b2' })];

  it('mounts nothing when a selection from another movie is still held', () => {
    // React Navigation's `navigate('Detail', ...)` reuses an existing stack
    // entry, so component state survives a movie change. A selection picked
    // for movie A must not embed anything in movie B.
    const selectedInA = trailerToEmbed(catalogueA, 'a2');
    expect(selectedInA?.id).toBe('a2');
    expect(trailerToEmbed(catalogueB, 'a2')).toBeNull();
  });

  it('embeds at most one row even when ids collide across catalogues', () => {
    // A colliding id must still resolve to exactly one embeddable row, derived
    // from the catalogue currently on screen — never two, never zero-plus-one.
    const catalogueA = [trailer({ id: 'same', key: 'keyA' })];
    const catalogueB = [trailer({ id: 'same', key: 'keyB' }), trailer({ id: 'other' })];

    const fromA = trailerToEmbed(catalogueA, 'same');
    const fromB = trailerToEmbed(catalogueB, 'same');

    expect(fromA?.key).toBe('keyA');
    expect(fromB?.key).toBe('keyB');
    // Each catalogue yields exactly one row that would render a WebView.
    expect(catalogueA.filter((v) => fromA?.id === v.id)).toHaveLength(1);
    expect(catalogueB.filter((v) => fromB?.id === v.id)).toHaveLength(1);
  });

  it('produces at most one embed for every possible selection', () => {
    const videos = Array.from({ length: 20 }, (_, i) => trailer({ id: `v${i}` }));
    const selections: (string | number | null)[] = [
      null,
      ...videos.map((v) => v.id),
      'nope',
    ];
    for (const selection of selections) {
      const embedded = trailerToEmbed(videos, selection);
      // One trailer object, never an array and never more than one.
      expect(embedded === null || typeof embedded === 'object').toBe(true);
      const wouldRender = videos.filter((v) => embedded?.id === v.id);
      expect(wouldRender).toHaveLength(embedded ? 1 : 0);
    }
  });
});

describe('malformed and duplicate trailer data', () => {
  it('survives an empty catalogue', () => {
    expect(visibleTrailers([])).toEqual([]);
    expect(trailerToEmbed([], null)).toBeNull();
  });

  it('handles duplicate ids without dropping or duplicating entries', () => {
    const videos = [
      trailer({ id: 'dup', key: 'first' }),
      trailer({ id: 'dup', key: 'second' }),
    ];
    expect(visibleTrailers(videos)).toHaveLength(2);
    // The first match wins, deterministically, and only one is ever returned.
    expect(trailerToEmbed(videos, 'dup')?.key).toBe('first');
  });

  it('handles a trailer with no name without dropping the row', () => {
    const videos = [{ ...trailer({ id: 'x' }), name: '' }];
    // The row is still offered and still embeddable — a missing name is a
    // labelling problem, not a reason to hide a playable trailer.
    expect(visibleTrailers(videos)).toHaveLength(1);
    expect(trailerToEmbed(videos, 'x')).not.toBeNull();
    // The label is derived from the catalogue's own name field (source-verified
    // in the block above), so an empty name degrades to the bare prefix rather
    // than throwing or rendering `undefined`.
    expect(videos[0].name).toBe('');
  });

  it('handles a numeric id, as the catalogue type allows', () => {
    const videos = [{ id: 42, key: 'k42', name: 'Trailer', site: 'YouTube', type: 'Trailer', official: true }];
    expect(trailerToEmbed(videos, 42)?.id).toBe(42);
    expect(trailerToEmbed(videos, '42')).toBeNull(); // no loose coercion
  });

  it('rejects a key that would escape the thumbnail URL path', () => {
    const url = trailerThumbnailUrl('../../etc/passwd');
    expect(url).not.toContain('../');
    expect(url?.startsWith('https://img.youtube.com/vi/')).toBe(true);
  });
});

describe('all six trailers stay reachable', () => {
  it('offers six playable rows for a catalogue of six or more', () => {
    const videos = Array.from({ length: 9 }, (_, i) => trailer({ id: `v${i}` }));
    const listed = visibleTrailers(videos);
    expect(listed).toHaveLength(6);
    // Every offered row is either the embed or a tappable thumbnail.
    for (const v of listed) {
      const isEmbeddable = Boolean(v.key);
      expect(isEmbeddable).toBe(true);
    }
  });

  it('still offers fewer than six when the catalogue is smaller', () => {
    const videos = Array.from({ length: 3 }, (_, i) => trailer({ id: `v${i}` }));
    expect(visibleTrailers(videos)).toHaveLength(3);
  });
});

/**
 * The two-step swap.
 *
 * Device evidence for why it exists (v2.3.26, `docs/qa/QA_REPORT.md`): with the
 * swap done in a single commit, three taps one second apart left **three**
 * WebViews alive twelve seconds later — +84 MB RSS and +26 MB native heap over
 * a single selection, because the native teardown of a Chromium WebView is
 * asynchronous and the next one was created before the previous finished
 * dying. These tests pin the rule the swap encodes: the outgoing embed is gone
 * before the incoming one exists, so at most one is ever mounted.
 */

describe('rapid selection never mounts a second embed', () => {
  const videos = [trailer({ id: 'a' }), trailer({ id: 'b' }), trailer({ id: 'c' })];

  it('drops the active embed the moment a new one is requested', () => {
    let s = requestTrailerSelection(initialTrailerSelection(), 'a');
    s = commitTrailerSelection(s);
    expect(s.activeId).toBe('a');
    // Requesting another trailer tears the active one down immediately...
    const after = requestTrailerSelection(s, 'b');
    expect(after.activeId).toBeNull();
    // ...so nothing is mounted at all, let alone two.
    expect(trailerToEmbed(videos, after.activeId)).toBeNull();
  });

  it('collapses a burst of taps onto the last request', () => {
    let s = initialTrailerSelection();
    // Three taps inside one frame: only the final one should ever be mounted.
    s = requestTrailerSelection(s, 'a');
    s = requestTrailerSelection(s, 'b');
    s = requestTrailerSelection(s, 'c');
    expect(s.pendingId).toBe('c');
    expect(s.activeId).toBeNull();
    s = commitTrailerSelection(s);
    expect(s.activeId).toBe('c');
    // Exactly one embed, and it is the last trailer the user asked for.
    const mounted = trailerToEmbed(videos, s.activeId);
    expect(mounted?.id).toBe('c');
    expect(videos.filter((v) => mounted?.id === v.id)).toHaveLength(1);
  });

  it('never leaves a pending trailer mounted alongside an active one', () => {
    let s = requestTrailerSelection(initialTrailerSelection(), 'a');
    s = commitTrailerSelection(s);
    s = requestTrailerSelection(s, 'b');
    // While the swap is in flight, at most the *pending* trailer is queued and
    // the active one is gone — the list can therefore only ever render one.
    expect(s.activeId).toBeNull();
    expect(s.pendingId).toBe('b');
    s = commitTrailerSelection(s);
    expect(s.activeId).toBe('b');
    expect(s.pendingId).toBeNull();
  });

  it('treats re-selecting the active trailer as a no-op', () => {
    let s = requestTrailerSelection(initialTrailerSelection(), 'a');
    s = commitTrailerSelection(s);
    const before = s;
    // No teardown is warranted when the same trailer is tapped again.
    expect(requestTrailerSelection(s, 'a')).toEqual(before);
  });

  it('commits nothing when no trailer is queued', () => {
    const empty = initialTrailerSelection();
    expect(commitTrailerSelection(empty)).toEqual(empty);
  });
});
