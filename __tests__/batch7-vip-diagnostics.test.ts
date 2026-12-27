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
  classifyTelegramPreview,
  createVipSectionLoadGuard,
  formatVipDiagnosticsForShare,
  loadTelegramFeed,
  loadTeraboxFeed,
  loadVipExtraSources,
  maskTeraboxSurl,
  parseTelegramChannelHtmlWithStats,
  redactVipDiagnosticText,
  resolveTeraboxShareWithDiagnostic,
  teraboxRowStats,
} from '@/src/services/VipExtraSourcesService';

const mockedConfig = fetchVipCatalogConfig as jest.MockedFunction<
  typeof fetchVipCatalogConfig
>;

const htmlResponse = (html: string, status = 200, url = '') =>
  ({
    ok: status >= 200 && status < 300,
    status,
    url,
    text: async () => html,
  }) as unknown as Response;

const JOIN_PAGE = `<div class="tgme_page"><div class="tgme_page_title">Some Channel</div>
<a class="tgme_action_button_new" href="tg://join?invite=abc">Join Channel</a>
<a href="https://t.me/somechannel">View in Telegram</a></div>`;

const SENSITIVE_PAGE = `<div class="tgme_page"><p>This channel can't be displayed because it violated local laws. Sensitive content.</p></div>`;

const DOC_VIDEO_PAGE = `
<div class="tgme_widget_message" data-post="chan/7">
  <a class="tgme_widget_message_document_wrap">
    <div class="tgme_widget_message_document"><div class="tgme_widget_message_document_title">movie.mp4</div>
    <div class="tgme_widget_message_document_extra">video/mp4 · 700 MB</div></div>
  </a>
</div>`;

const DATA_SRC_PAGE = `
<div class="tgme_widget_message" data-post="chan/9">
  <video data-src='https://cdn1.telesco.pe/file/lazy.mp4' class="tgme_widget_message_video"></video>
  <div class="tgme_widget_message_text">Lazy clip</div>
</div>
<div class="tgme_widget_message" data-post="chan/10">
  <video class="tgme_widget_message_video"><source data-src="https://cdn1.telesco.pe/file/nested.mp4"></video>
</div>`;

const sharePage = (rows: Array<Record<string, unknown>>) =>
  `<script>window.__INITIAL_STATE__=${JSON.stringify({
    share: {
      fileList: rows,
      shareInfo: { shareid: 111, uk: 222, sign: 's', timestamp: 1 },
    },
  })};</script>`;

describe('batch7 VIP diagnostics', () => {
  const originalFetch = global.fetch;
  beforeEach(() => {
    mockedConfig.mockReset();
    mockedConfig.mockResolvedValue({
      enabled: false,
      playlistUrl: '',
      title: 'VIP',
      telegramChannels: [],
      teraboxLinks: [],
      docState: 'ok',
      telegramRawCount: 0,
      teraboxRawCount: 0,
    } as never);
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  describe('telegram parser stats + classification', () => {
    it('join page -> restricted-or-join-page, zero posts', () => {
      const { items, stats } = parseTelegramChannelHtmlWithStats(JOIN_PAGE, 'somechannel');
      expect(items).toEqual([]);
      expect(stats).toMatchObject({ postCount: 0, videoCount: 0, restrictedOrJoin: true });
      expect(classifyTelegramPreview(stats)).toBe('restricted-or-join-page');
    });

    it('sensitive placeholder -> restricted-or-join-page', () => {
      const { stats } = parseTelegramChannelHtmlWithStats(SENSITIVE_PAGE, 'somechannel');
      expect(classifyTelegramPreview(stats)).toBe('restricted-or-join-page');
    });

    it('empty page without markers -> no-posts', () => {
      const { stats } = parseTelegramChannelHtmlWithStats('<html><body></body></html>', 'chan');
      expect(classifyTelegramPreview(stats)).toBe('no-posts');
    });

    it('document video without inline player -> posts-no-inline-video + doc count', () => {
      const { items, stats } = parseTelegramChannelHtmlWithStats(DOC_VIDEO_PAGE, 'chan');
      expect(items).toEqual([]);
      expect(stats).toMatchObject({ postCount: 1, videoCount: 0, documentVideoCount: 1 });
      expect(classifyTelegramPreview(stats)).toBe('posts-no-inline-video');
    });

    it('accepts data-src lazy video shapes (https only)', () => {
      const { items, stats } = parseTelegramChannelHtmlWithStats(DATA_SRC_PAGE, 'chan');
      expect(items.map((i) => i.streamUrl)).toEqual([
        'https://cdn1.telesco.pe/file/nested.mp4',
        'https://cdn1.telesco.pe/file/lazy.mp4',
      ]);
      expect(stats.parsedCount).toBe(2);
      expect(classifyTelegramPreview(stats)).toBe('ok');
    });

    it('feed diagnostics carry origin/http/final-host/counts/ms per channel', async () => {
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/s/Join_Chan'))
          return htmlResponse(JOIN_PAGE, 200, 'https://t.me/Join_Chan');
        return htmlResponse('nope', 404, 'https://t.me/Gone_Chan');
      }) as unknown as typeof fetch;
      const feed = await loadTelegramFeed(['Join_Chan', 'Gone_Chan'], {
        origins: { Join_Chan: 'builtin' },
        config: {
          state: 'ok',
          telegram: { raw: 2, valid: 1, invalid: 1 },
          terabox: { raw: 0, valid: 0, invalid: 0 },
          storedTelegram: 0,
          storedTerabox: 0,
        },
      });
      expect(feed.items).toEqual([]);
      expect(feed.diagnostics.sources).toHaveLength(2);
      expect(feed.diagnostics.sources[0]).toMatchObject({
        channel: 'Join_Chan',
        origin: 'builtin',
        httpStatus: 200,
        finalHost: 't.me',
        postCount: 0,
        errorClass: 'restricted-or-join-page',
      });
      expect(feed.diagnostics.sources[1]).toMatchObject({
        httpStatus: 404,
        errorClass: 'http',
      });
      expect(feed.diagnostics.summary).toContain('Telegram: 0 videos · 2 channels');
      expect(feed.diagnostics.summary).toContain('1 restricted-or-join-page');
      expect(feed.diagnostics.summary).toContain('config ok (raw 2, valid 1, invalid 1)');
      expect(feed.errors[0]).toContain('restricted/join page');
    });

    it('timeout fetch classifies as timeout, other failures as network', async () => {
      const timeoutErr = new Error('Telegram channel request timed out.') as Error & {
        vipTimeout?: boolean;
      };
      timeoutErr.vipTimeout = true;
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/s/Slow_Chan')) throw timeoutErr;
        throw new Error('socket closed');
      }) as unknown as typeof fetch;
      const feed = await loadTelegramFeed(['Slow_Chan', 'Dead_Chan']);
      expect(feed.diagnostics.sources.map((s) => s.errorClass)).toEqual([
        'timeout',
        'network',
      ]);
    });
  });

  describe('config diagnostics', () => {
    it('ok state with raw/valid/invalid counts and origins', async () => {
      mockedConfig.mockResolvedValue({
        enabled: true,
        playlistUrl: '',
        title: 'VIP',
        telegramChannels: ['Admin_Chan', 'bad channel!'],
        teraboxLinks: ['https://terabox.com/s/1AdminShareCode', 'https://example.com/s/x'],
        docState: 'ok',
        telegramRawCount: 3,
        teraboxRawCount: 2,
      } as never);
      const sources = await loadVipExtraSources();
      expect(sources.configDiagnostics.state).toBe('ok');
      expect(sources.configDiagnostics.telegram).toEqual({ raw: 3, valid: 1, invalid: 2 });
      expect(sources.configDiagnostics.terabox).toEqual({ raw: 2, valid: 1, invalid: 1 });
      expect(sources.telegramOrigins.Admin_Chan).toBe('admin');
      expect(sources.teraboxOrigins.AdminShareCode).toBe('admin');
      expect(sources.configError).toBeNull();
    });

    it.each([
      ['doc-missing', 'vipConfig/catalog'],
      ['firebase-off', 'Firebase is unavailable'],
    ])('%s state is distinguishable and surfaced', async (docState, text) => {
      mockedConfig.mockResolvedValue({
        enabled: false,
        playlistUrl: '',
        title: 'VIP',
        telegramChannels: [],
        teraboxLinks: [],
        docState,
        telegramRawCount: 0,
        teraboxRawCount: 0,
      } as never);
      const sources = await loadVipExtraSources();
      expect(sources.configDiagnostics.state).toBe(docState);
      expect(sources.configError).toContain(text);
    });

    it('permission-denied and timeout errors classify distinctly', async () => {
      const denied = new Error('Missing or insufficient permissions.') as Error & {
        code?: string;
      };
      denied.code = 'firestore/permission-denied';
      mockedConfig.mockRejectedValueOnce(denied);
      const a = await loadVipExtraSources();
      expect(a.configDiagnostics.state).toBe('permission-denied');
      expect(a.configError).toContain('permission denied');

      mockedConfig.mockRejectedValueOnce(new Error('VIP catalog config timed out'));
      const b = await loadVipExtraSources();
      expect(b.configDiagnostics.state).toBe('timeout');
    });

    it('concurrent loads share one config read; force re-reads', async () => {
      let release!: () => void;
      mockedConfig.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = () =>
              resolve({
                enabled: false,
                playlistUrl: '',
                title: 'VIP',
                telegramChannels: [],
                teraboxLinks: [],
                docState: 'ok',
              } as never);
          }),
      );
      const p1 = loadVipExtraSources();
      const p2 = loadVipExtraSources();
      expect(p1).toBe(p2);
      // Stored lists are read before the config fetch starts.
      for (let i = 0; i < 20 && typeof release !== 'function'; i += 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
      release();
      await p1;
      expect(mockedConfig).toHaveBeenCalledTimes(1);
      const p3 = loadVipExtraSources({ force: true });
      for (let i = 0; i < 20 && mockedConfig.mock.calls.length < 2; i += 1) {
        await new Promise((r) => setTimeout(r, 0));
      }
      release();
      await p3;
      expect(mockedConfig).toHaveBeenCalledTimes(2);
    });
  });

  describe('terabox diagnostics', () => {
    it('folder-only share -> folder-only class with row/folder counts', async () => {
      global.fetch = jest.fn(async () =>
        htmlResponse(
          sharePage([
            { fs_id: '1', isdir: '1', server_filename: 'Movies', path: '/Movies' },
            { fs_id: '2', isdir: '1', server_filename: 'Shows', path: '/Shows' },
          ]),
        ),
      ) as unknown as typeof fetch;
      const { items, diagnostic, error } = await resolveTeraboxShareWithDiagnostic(
        'https://terabox.com/s/1FolderShareCode',
        { origin: 'builtin' },
      );
      expect(items).toEqual([]);
      expect(diagnostic).toMatchObject({
        maskedSurl: 'Fo…de',
        origin: 'builtin',
        rowCount: 2,
        folderCount: 2,
        videoCount: 0,
        droppedCount: 2,
        errorClass: 'folder-only',
      });
      expect(error?.message).toContain('folder(s) and no directly playable videos');
      expect(error?.message).not.toContain('FolderShareCode');
    });

    it('nested folder rows are expanded and dropped rows counted', async () => {
      const rows = [
        {
          fs_id: '1',
          isdir: '1',
          server_filename: 'Movies',
          path: '/Movies',
          list: [
            { fs_id: '2', isdir: '0', server_filename: 'a.mp4', path: '/Movies/a.mp4', size: '10' },
            { fs_id: '3', isdir: '0', server_filename: 'poster.jpg', path: '/Movies/poster.jpg' },
          ],
        },
      ];
      global.fetch = jest.fn(async () => htmlResponse(sharePage(rows))) as unknown as typeof fetch;
      const { items, diagnostic } = await resolveTeraboxShareWithDiagnostic(
        'https://terabox.com/s/1NestedShareCode',
      );
      expect(items).toHaveLength(1);
      expect(diagnostic).toMatchObject({
        rowCount: 3,
        folderCount: 1,
        videoCount: 1,
        droppedCount: 2,
        parsedCount: 1,
        errorClass: 'ok',
      });
      expect(teraboxRowStats(rows, 1).rowCount).toBe(3);
    });

    it('errno attempts are preserved per host, not overwritten', async () => {
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/s/')) return htmlResponse('<html>captcha verify</html>', 403);
        return htmlResponse(JSON.stringify({ errno: -9, errmsg: 'share not exist' }), 200);
      }) as unknown as typeof fetch;
      const { diagnostic, error } = await resolveTeraboxShareWithDiagnostic(
        'https://terabox.com/s/1DeadShareCode99',
      );
      // 2 share-page attempts + parallel shorturlinfo across 4 hosts.
      expect(diagnostic.attempts.length).toBeGreaterThanOrEqual(6);
      const apiAttempts = diagnostic.attempts.filter((a) => a.via === 'shorturlinfo');
      expect(apiAttempts).toHaveLength(8); // both surl candidates, 4 hosts each
      expect(apiAttempts.every((a) => a.errno === -9)).toBe(true);
      expect(new Set(apiAttempts.map((a) => a.host)).size).toBe(4);
      expect(diagnostic.errorClass).toBe('captcha');
      expect(error).toBeTruthy();
    });

    it('errno without captcha/private wording -> errno-N class', async () => {
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/s/')) return htmlResponse('blocked', 403);
        return htmlResponse(JSON.stringify({ errno: 31034, errmsg: 'too many requests' }), 200);
      }) as unknown as typeof fetch;
      const feed = await loadTeraboxFeed(['https://terabox.com/s/1BusyShareCode99']);
      expect(feed.diagnostics.sources[0].errorClass).toBe('errno-31034');
      expect(feed.errors[0]).toContain('Bu…99');
      expect(feed.errors[0]).not.toContain('BusyShareCode99');
    });

    it('total budget bounds a hanging host', async () => {
      global.fetch = jest.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ) as unknown as typeof fetch;
      const started = Date.now();
      const { diagnostic } = await resolveTeraboxShareWithDiagnostic(
        'https://terabox.com/s/1HangShareCode99',
        { budgetMs: 1_000 },
      );
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(diagnostic.budgetExhausted).toBe(true);
      expect(diagnostic.attempts[0].errorClass).toBe('timeout');
    });

    it('maskTeraboxSurl never returns the full code', () => {
      expect(maskTeraboxSurl('LNr3tyl5pI5KUM8BecGtyQ')).toBe('LN…yQ');
      expect(maskTeraboxSurl('abc')).toBe('••••');
    });
  });

  describe('load guard', () => {
    it('dedupes in-flight and stale forced-out load cannot win', async () => {
      const guard = createVipSectionLoadGuard();
      let releaseSlow!: (v: string) => void;
      const slow = guard.run(
        (isCurrent) =>
          new Promise<string>((resolve) => {
            releaseSlow = (v) => resolve(isCurrent() ? v : 'stale-write');
          }),
      );
      const deduped = guard.run(async () => 'other');
      expect(deduped).toBe(slow);

      const fresh = guard.run(async () => 'fresh', { force: true });
      await expect(fresh).resolves.toBe('fresh');
      releaseSlow('slow');
      // Stale run resolves undefined so the caller skips state writes.
      await expect(slow).resolves.toBeUndefined();
      expect(guard.generation()).toBe(2);
    });
  });

  describe('share diagnostics redaction', () => {
    it('share text has masked code/hosts/classes but no URL, token or full code', async () => {
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/s/')) return htmlResponse('blocked', 403);
        return htmlResponse(JSON.stringify({ errno: -9, errmsg: 'gone' }), 200);
      }) as unknown as typeof fetch;
      const feed = await loadTeraboxFeed(['https://terabox.com/s/1SecretShareCode42'], {
        origins: { SecretShareCode42: 'admin' },
      });
      const text = formatVipDiagnosticsForShare(feed.diagnostics);
      expect(text).toContain('Se…42');
      expect(text).toContain('[admin]');
      expect(text).not.toContain('SecretShareCode42');
      expect(text).not.toContain('https://');
      expect(text).not.toContain('terabox.com/s/');
    });

    it('redact strips URLs and sign/token params, keeps classes and channels', () => {
      const out = redactVipDiagnosticText(
        '@somechannel restricted-or-join-page https://t.me/s/x?sign=abcdef123456 token=zzz',
      );
      expect(out).toContain('@somechannel');
      expect(out).toContain('restricted-or-join-page');
      expect(out).not.toContain('https://');
      expect(out).not.toContain('abcdef123456');
      expect(out).not.toContain('zzz');
    });
  });

  it('UI: no slice(0,3), summary + expandable list + Retry/Share wired', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src/screens/AdultVaultScreen.tsx'),
      'utf8',
    );
    expect(src).not.toContain('slice(0, 3)');
    expect(src).toContain('renderDiagnosticsPanel(');
    expect(src).toContain('Share diagnostics');
    expect(src).toContain('formatVipDiagnosticsForShare');
    expect(src).toContain('createVipSectionLoadGuard');
    expect(src).toContain('loadTelegramSection(true)');
    expect(src).toContain('loadTeraboxSection(true)');
    expect(src).toContain('diagnostics.summary');
    expect(src).toContain('formatVipSourceDiagnosticLine(source)');
  });
});
