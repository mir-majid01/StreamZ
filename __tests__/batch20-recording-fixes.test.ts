/**
 * Batch 20 regressions from reviewing Screen_Recording_20261226_161335.mp4:
 *  1. RNV patch clears prior audio overrides on "default" instead of forcing system locale
 *  2. StreamflixService pre-warms catalog domains in the background during listSources
 *  3. PlayerCore skips redundant mount-time setSource when no sidecar track is attached
 *  4. Non-blocking switchingSourceLabel pill shows during source/dub handoff & clears on commit/abandon/refusal
 *  5. PlayerSettingsDrawer moves dub source name/status to detail line so labels do not clip on 45% width
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  resetCatalogDomainCache,
  warmCatalogDomains,
} from '@/src/services/catalog/domains';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Batch 20: screen-recording fixes', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetCatalogDomainCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    resetCatalogDomainCache();
  });

  it('clears prior audio overrides on default instead of forcing device locale in RNV patch', () => {
    const patch = read('patches/react-native-video+6.19.2.patch');
    expect(patch).toContain('-            groupIndex = getGroupIndexForDefaultLocale(groups);');
    expect(patch).toContain('.clearOverridesOfType(C.TRACK_TYPE_AUDIO);');
    expect(patch).toContain('setRendererDisabled(rendererIndex, false)');
  });

  it('pre-warms rotating catalog domains without throwing on failure', async () => {
    const calls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      const payload = JSON.stringify({ HDHUB4u: 'https://new19.hdhub4u.example' });
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => payload,
        json: async () => JSON.parse(payload),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await warmCatalogDomains();
    await warmCatalogDomains();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('domains.json');

    resetCatalogDomainCache();
    global.fetch = jest.fn(async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(warmCatalogDomains()).resolves.toBeUndefined();

    const sf = read('src/services/StreamflixService.ts');
    expect(sf).toContain('void warmCatalogDomains(signal);');
  });

  it('avoids redundant mount-time setSource reload when no sidecar track is attached', () => {
    const core = read('src/components/player/PlayerCore.tsx');
    expect(core).toContain("const lastSidecarKeyRef = useRef<string>('__none__');");
  });

  it('shows non-blocking switchingSourceLabel feedback during manual source/dub handoff', () => {
    const core = read('src/components/player/PlayerCore.tsx');
    const screen = read('src/screens/PlayerScreen.tsx');
    expect(core).toContain('switchingSourceLabel?: string | null;');
    expect(core).toContain('{!pipActive && switchingSourceLabel && !holding2x && (');
    expect(core).toContain('<ActivityIndicator size="small" color="#FFFFFF" />');

    expect(screen).toContain('switchingSourceLabel={switchingSourceLabel}');
    expect(screen).toContain('`Checking ${langLabel} dub…`');
    expect(screen).toContain('`Switching to ${targetName}…`');
    expect(screen).toContain('setSwitchingSourceLabel(null);');
    // Ordering invariant: resetTriedStreamflix clears the label before switchToSource sets it.
    const switchFn = screen.slice(
      screen.indexOf('const switchToSource = ('),
      screen.indexOf('const validateAndSwitch = ()'),
    );
    expect(switchFn.indexOf('resetTriedStreamflix();')).toBeLessThan(
      switchFn.indexOf('setSwitchingSourceLabel('),
    );
  });

  it('places dub row provider and status on the detail line to prevent mid-word clipping', () => {
    const drawer = read('src/components/player/PlayerSettingsDrawer.tsx');
    const dubBlock = drawer.slice(
      drawer.indexOf('{dubRows.map((row) => ('),
      drawer.indexOf('{dubsLoading ? ('),
    );
    expect(dubBlock).toContain("? 'Playing'");
    expect(dubBlock).toContain('detail={');
    expect(dubBlock).toContain('`${row.name} · language not confirmed`');
    expect(dubBlock).toContain('`${row.name} · Ready`');
  });
});
