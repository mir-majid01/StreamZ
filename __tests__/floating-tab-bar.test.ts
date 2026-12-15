import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('FloatingTabBar shared island navigation invariants', () => {
  const floating = read('src/components/navigation/FloatingTabBar.tsx');
  const tabNav = read('src/navigation/TabNavigator.tsx');
  const tvNav = read('src/navigation/TVNavigator.tsx');

  it('uses a centered pill island surface, smooth sliding indicator, and keyboard/safe-area protection', () => {
    expect(floating).toContain('borderRadius: RADIUS.pill');
    expect(floating).toContain('FLOATING_TAB_BAR_CLEARANCE');
    expect(floating).toContain('usePrefersReducedMotion');
    expect(floating).toContain('withTiming');
    expect(floating).toContain('Keyboard.addListener');
    expect(floating).toContain('Math.max(insets.bottom, 8)');
    // Deterministic easing without spring overshoot or timers
    expect(floating).not.toMatch(/\bwithSpring\(/);
    expect(floating).not.toMatch(/\bsetTimeout\(/);
    expect(floating).not.toMatch(/\brequestAnimationFrame\(/);
  });

  it('wires the exact shared FloatingTabBar across mobile/tablet tabs without replacing Android TV side nav', () => {
    expect(tabNav).toContain('<FloatingTabBar');
    expect(tabNav).not.toContain('<BottomTabBar');
    expect(tvNav).toContain('<TVSideNav');
    expect(tvNav).not.toContain('FloatingTabBar');
  });

  it('reserves floating bar clearance on every tab screen and reopen toast', () => {
    for (const rel of [
      'src/screens/HomeScreen.tsx',
      'src/screens/LiveTvScreen.tsx',
      'src/screens/SettingsScreen.tsx',
      'src/navigation/TabNavigator.tsx',
    ]) {
      const src = read(rel);
      expect(src).toContain('FLOATING_TAB_BAR_CLEARANCE');
    }
  });
});
