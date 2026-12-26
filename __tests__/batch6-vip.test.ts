jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(),
}));

import * as fs from 'fs';
import * as path from 'path';
import { fetchVipCatalogConfig } from '@/src/firebase/vip/api';
import {
  flattenTeraboxRows,
  loadTelegramFeed,
  loadVipExtraSources,
  vipEmptyStateText,
} from '@/src/services/VipExtraSourcesService';

const mockedConfig = fetchVipCatalogConfig as jest.MockedFunction<
  typeof fetchVipCatalogConfig
>;

describe('batch6 VIP extras', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('telegram zero-parse (200, no inline video) surfaces a per-channel diagnostic', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        '<div data-post="chan/1"><div class="tgme_widget_message_text">text only</div></div>',
    })) as unknown as typeof fetch;
    const feed = await loadTelegramFeed(['@Some_Channel']);
    expect(feed.items).toEqual([]);
    expect(feed.errors).toHaveLength(1);
    expect(feed.errors[0]).toContain('@Some_Channel');
    expect(feed.errors[0]).toContain('no playable video posts');
  });

  it('Firestore config failure is surfaced, not swallowed', async () => {
    mockedConfig.mockRejectedValue(new Error('permission-denied'));
    const sources = await loadVipExtraSources();
    expect(sources.configError).toContain('Admin VIP config could not be loaded');
    mockedConfig.mockResolvedValue({
      enabled: true,
      playlistUrl: '',
      title: 'VIP',
      telegramChannels: [],
      teraboxLinks: [],
    } as never);
    const ok = await loadVipExtraSources();
    expect(ok.configError).toBeNull();
  });

  it('empty states mention the active search', () => {
    expect(vipEmptyStateText('telegram', 'naruto', 'fallback')).toContain(
      'matched your search "naruto"',
    );
    expect(vipEmptyStateText('terabox', '  ', 'fallback')).toBe('fallback');
    expect(vipEmptyStateText('favorites', 'x', 'fallback')).toContain(
      'No favorites matched',
    );
  });

  it('flattenTeraboxRows recurses nested folder children', () => {
    const rows = flattenTeraboxRows([
      {
        fs_id: '1',
        isdir: '1',
        server_filename: 'folder',
        list: [
          { fs_id: '2', server_filename: 'a.mp4' },
          {
            fs_id: '3',
            isdir: '1',
            server_filename: 'sub',
            children: [{ fs_id: '4', server_filename: 'b.mkv' }],
          },
        ],
      },
    ]);
    expect(rows.map((r) => r.fs_id)).toEqual(['1', '2', '3', '4']);
  });

  it('Telegram and Terabox items live in dedicated tabs and route to openExtraDetail', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src/screens/AdultVaultScreen.tsx'),
      'utf8',
    );
    expect(src).toContain('onPress={() => openExtraDetail(item)}');
    expect(src).not.toContain('extraItemToVideoItem');
    expect(src).toContain('vipEmptyStateText(');
    expect(src).toContain('sources.configError');
  });
});
