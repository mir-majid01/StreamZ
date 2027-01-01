import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDirectVideoUrl, vipEmptyStateText } from '@/src/utils/vipMedia';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

describe('VIP Telegram/Terabox scraper removal', () => {
  it('removes VipExtraSourcesService and signing key/default share links from app source', () => {
    expect(existsSync(resolve(__dirname, '..', 'src/services/VipExtraSourcesService.ts'))).toBe(false);

    const vault = read('src/screens/AdultVaultScreen.tsx');
    expect(vault).not.toContain('VipExtraSourcesService');
    expect(vault).not.toContain('DEFAULT_TELEGRAM_CHANNELS');
    expect(vault).not.toContain('DEFAULT_TERABOX_LINKS');
    expect(vault).not.toContain('1LNr3tyl5pI5KUM8BecGtyQ');
    expect(vault).not.toContain('iuuPc64E4Fhn0rTXEzrnbLph0o5qyEEa');
    expect(vault).not.toContain("'telegram'");
    expect(vault).not.toContain("'terabox'");
    expect(vault).not.toContain('Show Source Diagnostics');

    const detail = read('src/screens/VipDetailScreen.tsx');
    expect(detail).not.toContain('VipExtraSourcesService');
    expect(detail).not.toContain('resolveVipExtraItem');
    expect(detail).not.toContain("source === 'extra'");

    const navTypes = read('src/navigation/types.ts');
    expect(navTypes).not.toContain('VipExtraSourcesService');
    expect(navTypes).not.toContain("source: 'extra'");
  });

  it('preserves @StreamZorg community/support Telegram integration untouched', () => {
    const home = read('src/screens/HomeScreen.tsx');
    expect(home).toContain('TelegramJoinPrompt');
    expect(home).toContain('useTelegramPrompt');
  });

  it('keeps direct-video check and search-aware empty states in vipMedia', () => {
    expect(isDirectVideoUrl('https://cdn.example.com/video.mp4')).toBe(true);
    expect(isDirectVideoUrl('https://cdn.example.com/stream.m3u8')).toBe(false);
    expect(isDirectVideoUrl(undefined)).toBe(false);

    expect(vipEmptyStateText('favorites', 'foo', 'fallback')).toBe(
      'No favorites matched your search "foo". Clear the search to see everything.',
    );
    expect(vipEmptyStateText('downloads', '   ', 'fallback')).toBe('fallback');
  });
});
