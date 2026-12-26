import * as fs from 'fs';
import * as path from 'path';

const src = fs.readFileSync(
  path.join(__dirname, '..', 'src/screens/ViewMoreScreen.tsx'),
  'utf8',
);

describe('ViewMore pagination / stale search guards', () => {
  it('a failed page load does not mark end-of-list or skip the page', () => {
    expect(src).not.toMatch(/catch \{\s*setReachedEnd\(true\)/);
    expect(src).toContain('setLoadError(true)');
    // Page advances only after a successful load.
    expect(src).toMatch(/loadPage\(next\)\s*\.then\(\(ok\) => \{\s*if \(ok\) setPage\(next\)/);
  });

  it('remote matches are tagged with their query and stale ones ignored', () => {
    expect(src).toContain('setRemoteMatches({ q, items: res.results })');
    expect(src).toContain('remoteMatches.q.toLowerCase() !== q');
  });

  it('category change resets items/dedupe and stale loads are dropped', () => {
    expect(src).toContain('generationRef.current += 1');
    expect(src).toContain('generation !== generationRef.current');
  });
});

describe('MangaDetail chapter guards', () => {
  const manga = fs.readFileSync(
    path.join(__dirname, '..', 'src/screens/MangaDetailScreen.tsx'),
    'utf8',
  );
  it('stale chapter responses are dropped and errors are not empty', () => {
    expect(manga).toContain('generation !== chaptersGenRef.current');
    expect(manga).toContain('setChaptersError(true)');
    expect(manga).not.toMatch(/catch \{\s*setChapters\(\[\]\)/);
  });
});

describe('account deletion processing status', () => {
  it('app recognises worker processing state', () => {
    const api = fs.readFileSync(
      path.join(__dirname, '..', 'src/firebase/auth/accountDeletion.ts'),
      'utf8',
    );
    const modal = fs.readFileSync(
      path.join(__dirname, '..', 'src/components/DeleteAccountModal.tsx'),
      'utf8',
    );
    expect(api).toContain("data.status === 'processing'");
    expect(modal).toContain("res.status === 'processing'");
  });
});

describe('GenreGrid load failure', () => {
  it('partial failure keeps the other list and offers retry', () => {
    const grid = fs.readFileSync(
      path.join(__dirname, '..', 'src/components/GenreGrid.tsx'),
      'utf8',
    );
    expect(grid).toContain('Promise.allSettled');
    expect(grid).toContain('setLoadFailed');
  });
});
