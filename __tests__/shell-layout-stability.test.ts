/**
 * Regression cover for the footer/poster glitch measured on an Infinix X6876
 * (density 3, 1224x2720) while leaving a movie.
 *
 * The frame that users describe as "the tab bar jumps and the posters look
 * wrong" was caught with the shell laid out for the player's landscape window:
 * one poster card drawn 979px wide instead of the settled 441px, and the hero
 * collapsed to `408 * 0.6`. Those numbers are arithmetic away from
 * `getCardWidth(kind, screenWidth)` being handed the long edge, so the fix is
 * asserted as arithmetic too — the same measured window, run through the
 * helper, must produce the settled 441px.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  POSTER_ASPECT_RATIO,
  getCardWidth,
  getDeviceKind,
  getLayoutSize,
} from '@/src/utils/responsive';
import { holdVerticalInsets } from '@/src/utils/shellInsets';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

/** Measured on the device: 1224px / 3 and 2720px / 3. */
const PORTRAIT = { width: 1224 / 3, height: 2720 / 3 };
/** The same window while the player still owns it. */
const LANDSCAPE = { width: 2720 / 3, height: 1224 / 3 };

const cardPx = (width: number, height: number): number => {
  const kind = getDeviceKind({ width, height }, false);
  return getCardWidth(kind, getLayoutSize(width, height).width) * 3;
};

describe('getLayoutSize', () => {
  it('keeps a portrait-locked phone on the portrait box while the window lies', () => {
    expect(getLayoutSize(LANDSCAPE.width, LANDSCAPE.height)).toEqual({
      width: PORTRAIT.width,
      height: PORTRAIT.height,
    });
  });

  it('is a no-op for the settled portrait window', () => {
    expect(getLayoutSize(PORTRAIT.width, PORTRAIT.height)).toEqual(PORTRAIT);
  });

  it('leaves a tablet alone, because it really does rotate', () => {
    // 700dp short edge is a sw600dp tablet: its long edge is its landscape width.
    expect(getLayoutSize(1000, 700)).toEqual({ width: 1000, height: 700 });
  });

  it('produces the measured poster width from the measured transient window', () => {
    // Settled on device: 441px wide, 546px visible inside a 1224px screen.
    expect(cardPx(PORTRAIT.width, PORTRAIT.height)).toBeCloseTo(441, 0);
    // Before the fix the transient produced 0.36 * 906.67 * 3 = 979px.
    expect(cardPx(LANDSCAPE.width, LANDSCAPE.height)).toBeCloseTo(441, 0);
    expect(0.36 * LANDSCAPE.width * 3).toBeGreaterThan(900);
  });

  it('gives the transient window the same poster box as the settled one', () => {
    // The card reserves its height from the width, so a stable width is what
    // stops a row from collapsing to a sliver for a frame.
    const box = (width: number, height: number) => {
      const kind = getDeviceKind({ width, height }, false);
      const card = getCardWidth(kind, getLayoutSize(width, height).width);
      return { w: card, h: card * POSTER_ASPECT_RATIO };
    };
    expect(box(LANDSCAPE.width, LANDSCAPE.height)).toEqual(
      box(PORTRAIT.width, PORTRAIT.height),
    );
  });
});

describe('the shell asks for that box', () => {
  it('Home sizes the hero and every row from the stable layout, not the live window', () => {
    const home = read('src/screens/HomeScreen.tsx');
    expect(home).toContain("import { getLayoutSize } from '@/src/utils/responsive';");
    expect(home).toContain('const layout = getLayoutSize(width, height);');
    expect(home).toContain('const heroHeight = layout.height * 0.6;');
    expect(home).toContain('width={layout.width}');
    // Every row: three ContentRow/CatalogRow + one MangaRow call site in this screen.
    expect(home.match(/screenWidth=\{layout\.width\}/g)).toHaveLength(4);
    // No row or hero is left reading the raw window width.
    expect(home).not.toMatch(/screenWidth=\{width\}/);
    expect(home).not.toMatch(/^\s+width=\{width\}/m);
  });

  it('the Live tab sizes its chip rail from the same stable width', () => {
    const live = read('src/screens/LiveTvScreen.tsx');
    expect(live).toContain('const screenWidth = getLayoutSize(width, height).width;');
    expect(live).not.toMatch(/const \{ width: screenWidth \} = useWindowDimensions/);
  });
});

describe('holdVerticalInsets', () => {
  const settled = { top: 39, bottom: 15.7, left: 0, right: 0 };

  it('keeps the settled insets when the player reports both bars hidden', () => {
    expect(holdVerticalInsets({ top: 0, bottom: 0, left: 0, right: 0 }, settled)).toEqual({
      ...settled,
    });
  });

  it('follows the live value as soon as one arrives', () => {
    const restored = { top: 39, bottom: 15.7, left: 0, right: 0 };
    expect(holdVerticalInsets(restored, { top: 0, bottom: 0, left: 0, right: 0 })).toEqual(
      restored,
    );
    // A different live value (e.g. a taller status bar) wins over the held one.
    expect(
      holdVerticalInsets({ top: 44, bottom: 15.7, left: 0, right: 0 }, settled).top,
    ).toBe(44);
  });

  it('never invents padding on an edge that was already zero', () => {
    const none = { top: 0, bottom: 0, left: 0, right: 0 };
    expect(holdVerticalInsets(none, none)).toEqual(none);
  });

  it('passes the horizontal edges through, because they only move on rotation', () => {
    expect(
      holdVerticalInsets({ top: 0, bottom: 0, left: 24, right: 0 }, settled),
    ).toEqual({ top: 39, bottom: 15.7, left: 24, right: 0 });
  });

  it('is wired into the tab shell, scoped so tablets still follow the live insets', () => {
    const nav = read('src/navigation/TabNavigator.tsx');
    expect(nav).toContain("import { holdVerticalInsets } from '@/src/utils/shellInsets';");
    expect(nav).toContain('const stable = isTablet(width, height)');
    expect(nav).toContain('holdVerticalInsets(insets, held.current)');
    expect(nav).toContain('<SafeAreaInsetsContext.Provider value={stable}>');
    expect(nav).toContain('<ShellInsetBoundary>');
    expect(nav).toContain("tabBarLabelPosition: phone ? 'below-icon' : undefined");
    expect(nav).toContain('insets={phone ? { ...props.insets, left: 0, right: 0 } : props.insets}');
  });
});
