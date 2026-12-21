/**
 * React hook ordering in PlayerScreen (regression guard).
 *
 * This exists because the Phase 1.3 change shipped a crash: `playbackStatus`
 * (a `useMemo`) was inserted after `if (source) return <PlayerCore …/>`. Direct
 * playback has a resolved source on the FIRST render, so the hook was skipped and
 * React aborted the screen with
 *
 *   Error: Rendered fewer hooks than expected.
 *
 * which is what a user saw instead of a video. Every render path of this screen
 * must call the same hooks in the same order, so no hook may sit below the first
 * early return.
 */

const fs = require('fs');
const path = require('path');

const SOURCE_PATH = path.join(
  __dirname,
  '..',
  'src',
  'screens',
  'PlayerScreen.tsx',
);
const source: string = fs.readFileSync(SOURCE_PATH, 'utf8');
const lines = source.split('\n');

/** Index (0-based) of the first top-level `if (…) {` whose body returns JSX. */
const findFirstEarlyReturn = (): number => {
  for (let i = 0; i < lines.length; i += 1) {
    // Top-level statements in this component are indented exactly two spaces;
    // anything deeper belongs to a callback or a nested block.
    if (!/^ {2}if \(/.test(lines[i])) continue;
    // Allow the opening brace on this line or the next.
    const next = (lines[i + 1] ?? '').trim();
    if (next === 'return (' || next === 'return <') return i;
  }
  return -1;
};

const HOOK_DECLARATION =
  /^ {2}(?:const|let)\s+[A-Za-z0-9_$]+\s*=\s*use[A-Z][A-Za-z0-9_$]*\(/;
const HOOK_STATEMENT = /^ {2}use[A-Z][A-Za-z0-9_$]*\(/;

const hookLines = (): number[] =>
  lines.reduce<number[]>((acc, line, i) => {
    if (HOOK_DECLARATION.test(line) || HOOK_STATEMENT.test(line)) acc.push(i);
    return acc;
  }, []);

describe('PlayerScreen hook order', () => {
  it('finds the early return it is guarding', () => {
    // If this fails the parser below is stale and the real assertion is blind.
    const first = findFirstEarlyReturn();
    expect(first).toBeGreaterThan(-1);
    expect(lines[first]).toContain('if (!gateAuthorized)');
  });

  it('declares no hook below the first early return', () => {
    const first = findFirstEarlyReturn();
    const offenders = hookLines()
      .filter((i) => i > first)
      .map((i) => `${i + 1}: ${lines[i].trim()}`);
    expect(offenders).toEqual([]);
  });

  it('keeps the Phase 1.3 status memo above every return', () => {
    // The exact hook that crashed direct playback: it depends on state that
    // exists on the first render and must therefore run on the first render.
    const memoLine = lines.findIndex((line) =>
      line.includes('const playbackStatus = useMemo('),
    );
    expect(memoLine).toBeGreaterThan(-1);
    expect(memoLine).toBeLessThan(findFirstEarlyReturn());
  });
});
