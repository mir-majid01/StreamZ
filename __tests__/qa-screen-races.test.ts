/**
 * Regression pins for four screen race/identity bugs:
 *
 * 1. SearchScreen: clearing the query cancelled the in-flight search, whose
 *    guarded `finally` then never cleared `loading` — spinner stuck over the
 *    trending grid. The empty-term branch must clear it itself.
 * 2. MangaReaderScreen: loadPages had no sequence guard, so a slow earlier
 *    chapter (or data-saver toggle / Retry) could overwrite the current
 *    chapter's pages/error and clear its spinner early.
 * 3. ProviderDetailScreen: onEndReached appended whatever page resolved,
 *    even after the user switched tab/provider — stale items (and seen-set
 *    pollution / premature end-of-list) landed in the new tab.
 * 4. AppNavigator: Detail had no getId, so navigate() reused the previous
 *    title's Detail screen state. Identity must be media_type:id (TMDB ids
 *    collide across movie/TV).
 *
 * Rendering these screens needs the full native/gluestack tree, so 1–3 pin
 * the guard wiring and ordering in source; 4 extracts and executes the real
 * getId function from AppNavigator.
 */
import { readFileSync } from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8');

/** Source between two markers (first occurrence of each, in order). */
const sliceBetween = (source: string, start: string, end: string): string => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThanOrEqual(0);
  const to = source.indexOf(end, from + start.length);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
};

describe('SearchScreen empty-term branch', () => {
  const source = read('src/screens/SearchScreen.tsx');

  it('clears loading when the term is cleared, before returning', () => {
    const effect = sliceBetween(
      source,
      'const term = debouncedQuery.trim();',
      'TMDBService.searchMulti(term)',
    );
    expect(effect).toMatch(
      /if \(!term\) \{[\s\S]*?setResults\(\[\]\);[\s\S]*?setError\(null\);[\s\S]*?setLoading\(false\);[\s\S]*?return;\s*\}/,
    );
  });
});

describe('MangaReaderScreen loadPages sequence guard', () => {
  const source = read('src/screens/MangaReaderScreen.tsx');
  const loadPages = sliceBetween(
    source,
    'const loadPages = useCallback',
    'void loadPages();',
  );

  it('takes a fresh sequence token before fetching', () => {
    expect(source).toMatch(/const loadSeqRef = useRef\(0\);/);
    expect(loadPages.indexOf('++loadSeqRef.current')).toBeGreaterThanOrEqual(0);
    expect(loadPages.indexOf('++loadSeqRef.current')).toBeLessThan(
      loadPages.indexOf('await fetchChapterPages'),
    );
  });

  it('guards setPages/setError after the await', () => {
    const guard = loadPages.indexOf('if (!isCurrent()) return;');
    expect(guard).toBeGreaterThan(loadPages.indexOf('await fetchChapterPages'));
    expect(guard).toBeLessThan(loadPages.indexOf('setPages(res.pages)'));
  });

  it('guards the catch writes and the finally spinner clear', () => {
    const catchBlock = sliceBetween(loadPages, '} catch (err) {', '} finally {');
    expect(catchBlock).toMatch(/if \(!isCurrent\(\)\) return;/);
    expect(catchBlock.indexOf('if (!isCurrent()) return;')).toBeLessThan(
      catchBlock.indexOf('setError('),
    );
    expect(loadPages).toMatch(
      /\} finally \{\s*if \(isCurrent\(\)\) setLoading\(false\);\s*\}/,
    );
    // No unguarded spinner clear left in loadPages.
    expect(loadPages).not.toMatch(/finally \{\s*setLoading\(false\);/);
  });

  it('invalidates in-flight loads on unmount', () => {
    expect(source).toMatch(
      /useEffect\(\s*\(\) => \(\) => \{\s*loadSeqRef\.current \+= 1;\s*\},\s*\[\],\s*\);/,
    );
  });
});

describe('ProviderDetailScreen onEndReached generation guard', () => {
  const source = read('src/screens/ProviderDetailScreen.tsx');

  it('bumps a tab+provider+counter generation in the tab effect, before the overview early-return', () => {
    const effect = sliceBetween(
      source,
      'tabGenerationSeqRef.current += 1;',
      'void fetchTabPage(tab, 1)',
    );
    expect(effect).toMatch(
      /tabGenerationRef\.current = `\$\{tab\}:\$\{providerId\}:\$\{tabGenerationSeqRef\.current\}`;/,
    );
    // Bumped (and loading-more reset) even for tabs that load nothing, so a
    // page left in flight by the previous tab is still invalidated and the
    // flag cannot stick on.
    expect(effect.indexOf('setTabLoadingMore(false);')).toBeLessThan(
      effect.indexOf("if (tab === 'overview'"),
    );
    expect(source).toMatch(
      /\}, \[tab, providerId, provider\?\.supportsVideoCatalog, tmdbProviderId, fetchTabPage\]\);/,
    );
  });

  it('captures the generation and drops stale appends before touching seen/items', () => {
    const onEndReached = sliceBetween(
      source,
      'const onEndReached = useCallback',
      'const overview = useMemo',
    );
    expect(onEndReached).toMatch(
      /const generation = tabGenerationRef\.current;/,
    );
    expect(onEndReached.indexOf('const generation')).toBeLessThan(
      onEndReached.indexOf('fetchTabPage(tab, next)'),
    );
    const guard = onEndReached.indexOf('if (!isCurrent()) return;');
    expect(guard).toBeGreaterThanOrEqual(0);
    // The guard runs before the seen-set is polluted and before appending.
    expect(guard).toBeLessThan(onEndReached.indexOf('tabSeenRef.current.add'));
    expect(guard).toBeLessThan(onEndReached.indexOf('setTabItems('));
    expect(guard).toBeLessThan(onEndReached.indexOf('setTabReachedEnd(true)'));
  });

  it('guards the catch end-of-list and finally spinner clear', () => {
    const onEndReached = sliceBetween(
      source,
      'const onEndReached = useCallback',
      'const overview = useMemo',
    );
    expect(onEndReached).toMatch(
      /\.catch\(\(\) => \{\s*if \(isCurrent\(\)\) setTabReachedEnd\(true\);\s*\}\)/,
    );
    expect(onEndReached).toMatch(
      /\.finally\(\(\) => \{[\s\S]*?if \(isCurrent\(\)\) setTabLoadingMore\(false\);\s*\}\);/,
    );
  });
});

describe('AppNavigator Detail getId', () => {
  const source = read('src/navigation/AppNavigator.tsx');

  // Extract the real getId arrow function from the Detail screen declaration
  // and execute it, so this tests behaviour rather than spelling.
  const extractGetId = (): ((arg: { params?: unknown }) => string | undefined) => {
    const detail = sliceBetween(source, 'name="Detail"', 'name="ViewMore"');
    const match = detail.match(
      /getId=\{(\(\{ params \}\) =>[\s\S]*?)\n\s*\}\n\s*\/>/,
    );
    expect(match).not.toBeNull();
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    return new Function(`return (${match![1]});`)() as (
      arg: { params?: unknown },
    ) => string | undefined;
  };

  it('identifies a title by media_type:id', () => {
    const getId = extractGetId();
    expect(getId({ params: { item: { id: 42, media_type: 'movie' } } })).toBe(
      'movie:42',
    );
    expect(getId({ params: { item: { id: 42, media_type: 'tv' } } })).toBe(
      'tv:42',
    );
    // Same TMDB id, different media type: distinct Detail screens.
    expect(
      getId({ params: { item: { id: 42, media_type: 'movie' } } }),
    ).not.toBe(getId({ params: { item: { id: 42, media_type: 'tv' } } }));
    // Same title re-opened: same id, screen is reused.
    expect(getId({ params: { item: { id: 7, media_type: 'movie' } } })).toBe(
      getId({ params: { item: { id: 7, media_type: 'movie' } } }),
    );
  });

  it('falls back to the title/name discriminant when media_type is missing', () => {
    const getId = extractGetId();
    expect(getId({ params: { item: { id: 42, title: 'A Film' } } })).toBe(
      'movie:42',
    );
    expect(getId({ params: { item: { id: 42, name: 'A Show' } } })).toBe(
      'tv:42',
    );
  });

  it('returns undefined without an item (acts as no getId)', () => {
    const getId = extractGetId();
    expect(getId({ params: undefined })).toBeUndefined();
    expect(getId({ params: {} })).toBeUndefined();
  });
});
