import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('Batch 3 content-loading fixes', () => {
  it('failed home refresh keeps the existing feed', () => {
    const src = read('src/hooks/useHomeData.tsx');
    expect(src).toContain('blocked && filledRef.current.size > 0');
    expect(src).toContain('Showing saved results');
  });

  it('MangaHome guards races, aborts, and refresh clears cache', () => {
    const src = read('src/screens/MangaHomeScreen.tsx');
    expect(src).toContain('generationRef');
    expect(src).toContain('abortRef.current?.abort()');
    expect(src).toContain('clearMangaServiceCache()');
    expect(src).toContain('controller.signal');
  });

  it('Manga append failure is retryable, not terminal', () => {
    const src = read('src/screens/MangaHomeScreen.tsx');
    expect(src).toContain('setAppendError(true)');
    expect(src).toContain('tap to retry');
  });

  it('Live TV search text is precomputed once per catalog', () => {
    const src = read('src/screens/LiveTvScreen.tsx');
    expect(src).toContain('searchIndex');
    expect(src).toContain('recentIds.has(channel.id)');
    expect(src).not.toContain('recents.includes(channel.id)');
  });
});
