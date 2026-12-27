jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('@/src/firebase/vip/api', () => ({
  fetchVipCatalogConfig: jest.fn(),
}));

import crypto from 'node:crypto';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fetchVipCatalogConfig } from '@/src/firebase/vip/api';
import {
  addStoredTeraboxLink,
  addStoredTelegramChannel,
  buildTeraboxStreamingUrl,
  fetchTelegramChannelVideos,
  listStoredTeraboxLinks,
  listStoredTelegramChannels,
  loadTelegramFeed,
  loadTeraboxFeed,
  loadVipExtraSources,
  normalizeTelegramChannel,
  parseTeraboxLink,
  parseTeraboxSharePageHtml,
  parseTelegramChannelHtml,
  removeStoredTeraboxLink,
  removeStoredTelegramChannel,
  resolveTeraboxFile,
  resolveTeraboxShare,
  resolveVipExtraItem,
  type VipExtraItem,
} from '@/src/services/VipExtraSourcesService';

const mockedFetchVipCatalogConfig = fetchVipCatalogConfig as jest.MockedFunction<
  typeof fetchVipCatalogConfig
>;

const jsonHtmlResponse = (html: string, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => html,
  }) as unknown as Response;

const jsonResponse = (value: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(value),
    json: async () => value,
  }) as unknown as Response;

const TG_HTML = `
<div class="tgme_widget_message_wrap">
  <div class="tgme_widget_message" data-post="demo/100">
    <div class="tgme_widget_message_text js-message_text">Only text, no clip</div>
  </div>
</div>
<div class="tgme_widget_message_wrap">
  <div class="tgme_widget_message" data-post="demo/101">
    <a class="tgme_widget_message_video_player js-message_video_player">
      <i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn1.telesco.pe/file/thumb101.jpg')"></i>
      <video src="https://cdn1.telesco.pe/file/v101.mp4?token=abc&amp;x=1" class="tgme_widget_message_video js-message_video" width="100%" height="100%"></video>
    </a>
    <div class="tgme_widget_message_text js-message_text" dir="auto"><b>Late</b> Night<br/>Second line &amp; more</div>
    <span class="tgme_widget_message_views">1.86M</span>
    <time class="message_video_duration js-message_video_duration">1:23</time>
    <a class="tgme_widget_message_date" href="https://t.me/demo/101"><time datetime="2026-05-14T16:08:31+00:00" class="time">16:08</time></a>
  </div>
</div>
<div class="tgme_widget_message_wrap">
  <div class="tgme_widget_message" data-post="demo/102">
    <video src="https://cdn1.telesco.pe/file/v102.mp4" class="tgme_widget_message_video js-message_video"></video>
    <div class="tgme_widget_message_text js-message_text">Fresh clip</div>
    <time class="message_video_duration">0:10</time>
    <time datetime="2026-05-15T10:00:00+00:00" class="time">10:00</time>
  </div>
</div>
<div class="tgme_widget_message_wrap">
  <div class="tgme_widget_message" data-post="demo/103">
    <video src="http://insecure.example.com/file.mp4" class="tgme_widget_message_video"></video>
    <div class="tgme_widget_message_text">Insecure clip</div>
  </div>
</div>
`;

const buildSharePageHtml = (over: {
  shareid?: number;
  uk?: number;
  fsId?: string;
  path?: string;
  filename?: string;
  size?: string;
  dlink?: string;
} = {}) => {
  const shareid = over.shareid ?? 15018139540;
  const uk = over.uk ?? 4400004072514;
  const fsId = over.fsId ?? '427229025274675';
  const path = over.path ?? '/s/clip.mp4';
  const filename = over.filename ?? 'clip.mp4';
  const size = over.size ?? '61530777';
  const row: Record<string, unknown> = {
    category: '1',
    fs_id: fsId,
    isdir: '0',
    path,
    server_filename: filename,
    size,
    dlink: over.dlink ?? '',
    thumbs: {
      url1: 'https://dm-data.terabox.com/thumbnail/a.jpg',
      url3: 'https://dm-data.terabox.com/thumbnail/c.jpg',
    },
  };
  const state = {
    lang: 'en',
    share: {
      fileList: [row],
      shareInfo: {
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
        shareid,
        uk,
        sign: 'page-sign',
        timestamp: 1797692830,
        shorturl: 'https://1024terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
        fileInfo: row,
      },
    },
  };
  return `<html><body><script>window.__INITIAL_STATE__=${JSON.stringify(state)};(function(){var s=document.currentScript;})();</script></body></html>`;
};

describe('VipExtraSourcesService', () => {
  const originalFetch = global.fetch;

  beforeEach(async () => {
    await AsyncStorage.clear();
    mockedFetchVipCatalogConfig.mockReset();
    mockedFetchVipCatalogConfig.mockResolvedValue({
      enabled: false,
      playlistUrl: '',
      title: 'VIP Streams',
      telegramChannels: [],
      teraboxLinks: [],
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('Telegram channels', () => {
    it('normalizes channel inputs from handles, links and t.me/s URLs', () => {
      expect(normalizeTelegramChannel('@Demo_Channel')).toBe('Demo_Channel');
      expect(normalizeTelegramChannel('https://t.me/Demo_Channel')).toBe('Demo_Channel');
      expect(normalizeTelegramChannel('t.me/s/Demo_Channel?foo=1')).toBe('Demo_Channel');
      expect(normalizeTelegramChannel('https://telegram.me/Demo_Channel/')).toBe('Demo_Channel');
      expect(normalizeTelegramChannel('bad channel!')).toBeNull();
      expect(normalizeTelegramChannel('@ab')).toBeNull();
    });

    it('parses newest-first video posts with thumbnails, captions and metadata', () => {
      const items = parseTelegramChannelHtml(TG_HTML, '@Demo_Channel');
      expect(items).toHaveLength(2);
      expect(items.map((item) => item.postId)).toEqual(['102', '101']);
      expect(items[0]).toMatchObject({
        id: 'tg:demo/102',
        source: 'telegram',
        title: 'Fresh clip',
        durationLabel: '0:10',
        category: 'Telegram',
        streamUrl: 'https://cdn1.telesco.pe/file/v102.mp4',
        pageUrl: 'https://t.me/demo/102',
        channel: 'Demo_Channel',
        postId: '102',
        publishedAt: '2026-05-15T10:00:00+00:00',
      });
      expect(items[1]).toMatchObject({
        id: 'tg:demo/101',
        title: 'Late Night',
        description: 'Late Night\nSecond line & more',
        thumbUrl: 'https://cdn1.telesco.pe/file/thumb101.jpg',
        durationLabel: '1:23',
        views: 1_860_000,
        streamUrl: 'https://cdn1.telesco.pe/file/v101.mp4?token=abc&x=1',
        headers: { Referer: 'https://t.me/', 'User-Agent': expect.any(String) },
      });
    });

    it('fetches and merges channel feeds, reporting per-channel failures newest first', async () => {
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/s/Demo_Channel')) return jsonHtmlResponse(TG_HTML);
        return jsonHtmlResponse('missing', 404);
      }) as unknown as typeof fetch;

      const feed = await loadTelegramFeed(['@Demo_Channel', 'Missing_One', '@demo_channel']);
      expect(feed.items.map((item) => item.postId)).toEqual(['102', '101']);
      expect(feed.errors).toEqual(['@Missing_One: Telegram responded HTTP 404.']);
    });

    it('rejects invalid channels before fetching', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;
      await expect(fetchTelegramChannelVideos('not a channel!')).rejects.toThrow(/Enter a public channel/);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('Terabox links and share pages', () => {
    it('parses share URLs, short codes and query surls then normalizes output', () => {
      expect(parseTeraboxLink('https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ')).toEqual({
        url: 'https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
      });
      expect(parseTeraboxLink('1024terabox.com/s/LNr3tyl5pI5KUM8BecGtyQ')).toEqual({
        url: 'https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
      });
      expect(parseTeraboxLink('https://www.terabox.app/wap/share/filelist?surl=LNr3tyl5pI5KUM8BecGtyQ')).toEqual({
        url: 'https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
      });
      expect(parseTeraboxLink('LNr3tyl5pI5KUM8BecGtyQ')).toEqual({
        url: 'https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
      });
      expect(parseTeraboxLink('https://example.com/s/1LNr3tyl5pI5KUM8BecGtyQ')).toBeNull();
      expect(parseTeraboxLink('https://www.terabox.com/s/')).toBeNull();
    });

    it('extracts shareId, uk and file list from the embedded initial state', () => {
      const parsed = parseTeraboxSharePageHtml(buildSharePageHtml());
      expect(parsed).not.toBeNull();
      expect(parsed?.shareId).toBe('15018139540');
      expect(parsed?.uk).toBe('4400004072514');
      expect(parsed?.list).toHaveLength(1);
      expect(parsed?.list[0]).toMatchObject({
        fs_id: '427229025274675',
        server_filename: 'clip.mp4',
        path: '/s/clip.mp4',
        size: '61530777',
      });
      expect(parsed?.raw).toMatchObject({
        shareid: 15018139540,
        uk: 4400004072514,
        sign: 'page-sign',
      });
    });

    it('falls back to the single fileInfo entry when fileList is absent', () => {
      const state = {
        share: {
          shareInfo: {
            shareid: 99,
            uk: 123,
            fileInfo: { fs_id: '5', path: '/s/one.mp4', size: '1000' },
          },
        },
      };
      const html = `<script>window.__INITIAL_STATE__ = ${JSON.stringify(state)};</script>`;
      const parsed = parseTeraboxSharePageHtml(html);
      expect(parsed?.shareId).toBe('99');
      expect(parsed?.uk).toBe('123');
      expect(parsed?.list).toHaveLength(1);
      expect(parseTeraboxSharePageHtml('<html>blocked</html>')).toBeNull();
    });

    it('rejects pages without share metadata or file entries', () => {
      expect(
        parseTeraboxSharePageHtml(
          `<script>window.__INITIAL_STATE__=${JSON.stringify({
            share: { shareInfo: { shareid: 0, uk: 0 }, fileList: [] },
          })};</script>`,
        ),
      ).toBeNull();
    });

    it('signs the streaming.m3u8 URL with the web player HMAC-SHA1 scheme', () => {
      const url = buildTeraboxStreamingUrl({
        shareId: '15018139540',
        uk: '4400004072514',
        fsId: '427229025274675',
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
        timestamp: 1797692830,
        browserId: 'TestBrowserId1234567890',
      });
      const parsed = new URL(url);
      expect(`${parsed.origin}${parsed.pathname}`).toBe(
        'https://www.terabox.com/share/streaming.m3u8',
      );
      const q = parsed.searchParams;
      expect(q.get('uk')).toBe('4400004072514');
      expect(q.get('shareid')).toBe('15018139540');
      expect(q.get('fid')).toBe('427229025274675');
      expect(q.get('type')).toBe('M3U8_FLV_264_480');
      expect(q.get('timestamp')).toBe('1797692830');
      expect(q.get('clienttype')).toBe('5');
      expect(q.get('channel')).toBe('dubox');
      expect(q.get('short_link')).toBe('LNr3tyl5pI5KUM8BecGtyQ');
      expect(q.get('app_id')).toBe('250528');
      const expectedSign = crypto
        .createHmac('sha1', 'iuuPc64E4Fhn0rTXEzrnbLph0o5qyEEa')
        .update(`5duboxTestBrowserId1234567890${1797692830}`)
        .digest('hex');
      expect(q.get('sign')).toBe(expectedSign);
    });

    it('loads the public share page and builds a signed HLS stream without API downloads', async () => {
      const fetchMock = jest.fn(async (_input: RequestInfo | URL) =>
        jsonHtmlResponse(buildSharePageHtml()),
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const result = await resolveTeraboxFile({
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
        fsId: '427229025274675',
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toBe(
        'https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
      );
      expect(result.hlsUrl).toBeTruthy();
      expect(result.bestPlaybackUrl).toBe(result.hlsUrl);
      expect(result.mp4Qualities).toEqual([]);
      expect(result.headers).toMatchObject({
        'User-Agent': 'LogStatistic',
        Referer: 'https://www.terabox.com/',
      });
      const q = new URL(result.bestPlaybackUrl).searchParams;
      expect(q.get('uk')).toBe('4400004072514');
      expect(q.get('shareid')).toBe('15018139540');
      expect(q.get('fid')).toBe('427229025274675');
      expect(q.get('sign')).toMatch(/^[0-9a-f]{40}$/);
    });

    it('prefers a direct dlink when the share response already carries one', async () => {
      global.fetch = jest.fn(async () =>
        jsonHtmlResponse(
          buildSharePageHtml({ dlink: 'https://d.terabox.com/file/clip.mp4?token=1' }),
        ),
      ) as unknown as typeof fetch;

      const result = await resolveTeraboxFile({ surl: 'LNr3tyl5pI5KUM8BecGtyQ' });
      expect(result.hlsUrl).toBeNull();
      expect(result.bestPlaybackUrl).toBe('https://d.terabox.com/file/clip.mp4?token=1');
      expect(result.mp4Qualities).toEqual([
        { label: 'Original', url: 'https://d.terabox.com/file/clip.mp4?token=1', height: 0 },
      ]);
    });

    it('uses the API fallback when the share page is unavailable', async () => {
      const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/s/')) return jsonHtmlResponse('blocked', 403);
        return jsonResponse({
          errno: 0,
          shareid: 15018139540,
          uk: 4400004072514,
          list: [
            {
              fs_id: '427229025274675',
              server_filename: 'clip.mp4',
              path: '/s/clip.mp4',
              size: '61530777',
              category: '1',
              isdir: '0',
              dlink: '',
            },
          ],
        });
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const result = await resolveTeraboxFile({ surl: 'LNr3tyl5pI5KUM8BecGtyQ' });
      expect(result.hlsUrl).toBeTruthy();
      expect(
        fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/shorturlinfo')),
      ).toBe(true);
    });

    it('lists video files from a share and ignores folders and images', async () => {
      global.fetch = jest.fn(async () =>
        jsonHtmlResponse(buildSharePageHtml()),
      ) as unknown as typeof fetch;

      const items = await resolveTeraboxShare('https://terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ');
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        id: 'tb:LNr3tyl5pI5KUM8BecGtyQ:427229025274675',
        source: 'terabox',
        title: 'clip',
        thumbUrl: 'https://dm-data.terabox.com/thumbnail/c.jpg',
        category: 'Terabox',
        pageUrl: 'https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
        fsId: '427229025274675',
        filePath: '/s/clip.mp4',
        sizeBytes: 61530777,
      });
      expect(items[0].streamUrl).toBeUndefined();
      expect(items[0].description).toContain('58.7 MB');
    });

    it('loads multiple Terabox links and reports per-link errors', async () => {
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('LNr3tyl5pI5KUM8BecGtyQ')) return jsonHtmlResponse(buildSharePageHtml());
        return jsonHtmlResponse('missing', 404);
      }) as unknown as typeof fetch;

      const feed = await loadTeraboxFeed([
        'https://terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
        'https://terabox.com/s/1MissingShareCode',
      ]);
      expect(feed.items).toHaveLength(1);
      expect(feed.items[0].id).toBe('tb:LNr3tyl5pI5KUM8BecGtyQ:427229025274675');
      expect(feed.errors).toHaveLength(1);
      // Masked share code only — full code/URL must not reach UI text.
      expect(feed.errors[0]).toContain('Mi…de');
      expect(feed.errors[0]).not.toContain('MissingShareCode');
    });
  });

  describe('local source storage and resolution', () => {
    it('stores channels and links locally, deduping and validating them', async () => {
      await expect(addStoredTelegramChannel('bad handle')).rejects.toThrow(/Enter a public channel/);
      expect(await addStoredTelegramChannel('@Demo_One')).toEqual(['Demo_One']);
      expect(await addStoredTelegramChannel('https://t.me/demo_one')).toEqual(['Demo_One']);
      expect(await listStoredTelegramChannels()).toEqual(['Demo_One']);

      await expect(addStoredTeraboxLink('https://example.com/s/abc')).rejects.toThrow(/valid Terabox/);
      expect(await addStoredTeraboxLink('https://1024terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ')).toEqual([
        'https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
      ]);
      expect(await addStoredTeraboxLink('https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ')).toHaveLength(1);
      expect(await listStoredTeraboxLinks()).toEqual([
        'https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ',
      ]);

      expect(await removeStoredTelegramChannel('@DEMO_ONE')).toEqual([]);
      expect(await removeStoredTeraboxLink('https://www.terabox.com/s/1LNr3tyl5pI5KUM8BecGtyQ')).toEqual([]);
    });

    it('merges local lists with admin-configured channels and links', async () => {
      await addStoredTelegramChannel('@Local_Channel');
      await addStoredTeraboxLink('https://terabox.com/s/1LocalShareCode');
      mockedFetchVipCatalogConfig.mockResolvedValue({
        enabled: true,
        playlistUrl: 'https://cdn.example.com/vip.m3u8',
        title: 'VIP',
        telegramChannels: ['Admin_Channel', 'Local_Channel'],
        teraboxLinks: ['https://terabox.com/s/1AdminShareCode', 'https://terabox.com/s/1LocalShareCode'],
      });

      const sources = await loadVipExtraSources();
      expect(sources.telegramChannels).toEqual(['Local_Channel', 'Admin_Channel']);
      expect(sources.telegramStored).toEqual(['Local_Channel']);
      expect(sources.teraboxLinks).toEqual([
        'https://www.terabox.com/s/1LocalShareCode',
        'https://www.terabox.com/s/1AdminShareCode',
      ]);
      expect(sources.teraboxStored).toEqual(['https://www.terabox.com/s/1LocalShareCode']);
    });

    it('still returns local sources when admin config cannot be fetched', async () => {
      await addStoredTelegramChannel('@Local_Channel');
      mockedFetchVipCatalogConfig.mockRejectedValue(new Error('offline'));
      const sources = await loadVipExtraSources();
      expect(sources.telegramChannels).toEqual(['Local_Channel']);
      expect(sources.teraboxLinks).toEqual([]);
    });

    it('resolves a Telegram item to its direct MP4 stream', async () => {
      const item: VipExtraItem = {
        id: 'tg:demo/1',
        source: 'telegram',
        title: 'Clip',
        streamUrl: 'https://cdn1.telesco.pe/file/v.mp4',
        headers: { Referer: 'https://t.me/' },
      };
      const resolved = await resolveVipExtraItem(item);
      expect(resolved.bestPlaybackUrl).toBe('https://cdn1.telesco.pe/file/v.mp4');
      expect(resolved.mp4Qualities).toEqual([
        { label: 'Original', url: 'https://cdn1.telesco.pe/file/v.mp4', height: 0 },
      ]);
      expect(resolved.hlsUrl).toBeNull();
      expect(resolved.headers).toEqual({ Referer: 'https://t.me/' });
    });

    it('resolves a Terabox item by share code and fsId', async () => {
      global.fetch = jest.fn(async () =>
        jsonHtmlResponse(buildSharePageHtml()),
      ) as unknown as typeof fetch;
      const resolved = await resolveVipExtraItem({
        id: 'tb:LNr3tyl5pI5KUM8BecGtyQ:427229025274675',
        source: 'terabox',
        title: 'clip',
        surl: 'LNr3tyl5pI5KUM8BecGtyQ',
        fsId: '427229025274675',
      });
      expect(resolved.hlsUrl).toContain('/share/streaming.m3u8?');
    });
  });
});
