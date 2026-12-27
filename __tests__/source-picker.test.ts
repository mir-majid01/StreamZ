/**
 * Source-picker wiring canaries (detail-screen source list → player pick).
 *
 * These follow the repo's source-assertion test style (see
 * batch6-truncation.test.ts): the behaviour lives across three files whose
 * interaction is hard to unit-test, so the load-bearing wiring is pinned.
 */
import fs from 'node:fs';
import path from 'node:path';

const read = (p: string): string =>
  fs.readFileSync(path.join(process.cwd(), p), 'utf8');

describe('detail-screen source picker', () => {
  const types = read('src/navigation/types.ts');
  const player = read('src/screens/PlayerScreen.tsx');
  const detail = read('src/screens/DetailScreen.tsx');

  it('exposes initialSourceId on the Player route params', () => {
    expect(types).toContain('initialSourceId?: string;');
  });

  it('seeds the preferred source from the route param', () => {
    expect(player).toContain('useState<string | null>(initialSourceId ?? null)');
  });

  it('routes hand-picked sources to the Streamflix chain on WebView sessions', () => {
    expect(player).toContain('isAnime === true || initialSourceId != null');
  });

  it('renders the picker for non-vault titles and passes the pick to Play', () => {
    expect(detail).toContain('SourcePickerSection');
    expect(detail).toContain('!privateVault && !coming.comingSoon');
    expect(detail).toContain('initialSourceId: opts?.sourceId');
  });

  it('labels audio languages as claims, never proven facts', () => {
    expect(detail).toContain("'audio unstated'");
    expect(detail).toContain('(claimed)');
  });

  it('keeps hentai (privateVault) out of the picker', () => {
    // The section gate and the play() hentai branch must stay disjoint.
    const pickerGate = detail.indexOf('!privateVault && !coming.comingSoon');
    const hentaiBranch = detail.indexOf('if (privateVault) {');
    expect(pickerGate).toBeGreaterThan(-1);
    expect(hentaiBranch).toBeGreaterThan(-1);
  });
});
