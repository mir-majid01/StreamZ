/**
 * Batch 12A regressions (QA116): six WebView hedge scrapers all died
 * `scrape-error` in the same instant (+23.2s = hedge + flat 16s cap),
 * Rive alone next wave (+39s). Root causes fixed here:
 *  1. Concurrency 6 full-screen WebViews -> 3 live, staggered mounts,
 *     queued promotion as slots free (no wave barrier).
 *  2. Flat 16s cap ignoring declared 20–45s budgets -> per-site
 *     budget honoring the declaration, clamped 18–22s.
 *  3. CineSrc TV embed pattern 404'd for every show (season/episode
 *     belong in the query string) — local pattern override.
 *  4. Opaque failure: structured reason per site
 *     (timeout/no-match/http-error/js-error), HTTP fast-fail except
 *     Cloudflare-challenge 403/429, no-progress early cut, redacted
 *     __DEV__-gated scrape logging (site/timing/reason, no URLs).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  canPromoteWebview,
  classifyScrapeTimeout,
  formatScrapeFailureDetail,
  isTerminalHttpStatus,
  nextQueuedWebviewId,
  scrapeBudgetSeconds,
  scrapeNoProgressMs,
  WEBVIEW_PROMOTION_DEADLINE_MS,
  WEBVIEW_RACE_CONCURRENCY,
  WEBVIEW_RACE_QUEUE_MAX,
  WEBVIEW_STAGGER_MS,
} from '@/src/utils/webviewRace';
import { buildEmbedUrl } from '@/src/utils/streamUrl';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
const player = read('src/screens/PlayerScreen.tsx');
const scraper = read('src/components/player/WebViewScraper.tsx');
const servers = read('src/hooks/useServers.tsx');

describe('race shape: limited concurrency, stagger, queue', () => {
  it('at most 3 live scrapers, staggered, queue covers all 7 built-ins', () => {
    expect(WEBVIEW_RACE_CONCURRENCY).toBe(3);
    expect(WEBVIEW_STAGGER_MS).toBeGreaterThanOrEqual(1_000);
    expect(WEBVIEW_RACE_QUEUE_MAX).toBeGreaterThanOrEqual(7);
    expect(player).not.toContain('WEBVIEW_RACE_CONCURRENCY = 6');
    expect(player).toContain('ordered.slice(0, WEBVIEW_RACE_QUEUE_MAX)');
    expect(player).toContain(
      'raceBatch.filter((srv) => activeWebviewIds.has(srv.id))',
    );
  });

  it('promotion fills free slots in queue order, skipping terminal/active', () => {
    const queue = ['vidlink', 'vidfast', 'cinesrc', 'screenscape', 'vixsrc'];
    expect(nextQueuedWebviewId(queue, new Set(), new Set())).toBe('vidlink');
    expect(
      nextQueuedWebviewId(
        queue,
        new Set(['vidfast', 'cinesrc']),
        new Set(['vidlink']),
      ),
    ).toBe('screenscape');
    // Window full: nothing promotes until a slot frees.
    expect(
      nextQueuedWebviewId(
        queue,
        new Set(['vidlink', 'vidfast', 'cinesrc']),
        new Set(),
      ),
    ).toBeNull();
    // Queue drained.
    expect(
      nextQueuedWebviewId(queue, new Set(), new Set(queue)),
    ).toBeNull();
  });

  it('promotion deadline stops starting scrapers that cannot finish', () => {
    expect(canPromoteWebview(null)).toBe(true);
    expect(canPromoteWebview(WEBVIEW_PROMOTION_DEADLINE_MS - 1)).toBe(true);
    expect(canPromoteWebview(WEBVIEW_PROMOTION_DEADLINE_MS)).toBe(false);
    expect(player).toContain("detail: 'reason=deadline'");
  });
});

describe('per-site budget', () => {
  it('honors declared timeouts clamped 18–22s, 0 stays indefinite', () => {
    expect(scrapeBudgetSeconds(45)).toBe(22); // VidLink/ScreenScape/Rive
    expect(scrapeBudgetSeconds(30)).toBe(22); // VidFast/CineSrc
    expect(scrapeBudgetSeconds(20)).toBe(20); // VixSrc/VidSrcCC
    expect(scrapeBudgetSeconds(undefined)).toBe(22);
    expect(scrapeBudgetSeconds(5)).toBe(18);
    expect(scrapeBudgetSeconds(0)).toBe(0);
    // The old flat 16s cap is gone from the player.
    expect(player).not.toContain('SMART_PLAY_WEBVIEW_TIMEOUT_SECONDS');
    expect(player).toContain('scrapeBudgetSeconds(srv.scraperTimeoutSeconds)');
  });

  it('no-progress cut frees black-holed slots well before budget end', () => {
    expect(scrapeNoProgressMs(22)).toBe(9_900);
    expect(scrapeNoProgressMs(20)).toBe(9_000);
    expect(scrapeNoProgressMs(0)).toBe(0);
    expect(scraper).toContain('scrapeNoProgressMs');
    expect(scraper).toContain('!hookSeenRef.current');
  });
});

describe('failure classification + diagnostics', () => {
  it('loaded-but-nothing = no-match, never-loaded = timeout, js crash = js-error', () => {
    expect(
      classifyScrapeTimeout({ loadEnded: true, hookSeen: true, jsErrorCount: 0 }),
    ).toBe('no-match');
    expect(
      classifyScrapeTimeout({ loadEnded: false, hookSeen: true, jsErrorCount: 0 }),
    ).toBe('timeout');
    expect(
      classifyScrapeTimeout({ loadEnded: false, hookSeen: false, jsErrorCount: 3 }),
    ).toBe('js-error');
  });

  it('HTTP fast-fail excludes Cloudflare challenge 403/429', () => {
    expect(isTerminalHttpStatus(404)).toBe(true); // CineSrc TV (pre-fix)
    expect(isTerminalHttpStatus(410)).toBe(true);
    expect(isTerminalHttpStatus(522)).toBe(true); // VidSrcCC origin down
    expect(isTerminalHttpStatus(403)).toBe(false); // CF challenge document
    expect(isTerminalHttpStatus(429)).toBe(false);
    expect(isTerminalHttpStatus(200)).toBe(false);
    expect(scraper).toContain('onHttpError={handleHttpError}');
  });

  it('detail line is codes/counts only — no URLs', () => {
    const detail = formatScrapeFailureDetail({
      reason: 'http-error',
      httpStatus: 404,
      loadEnded: true,
      hookSeen: true,
      jsErrorCount: 2,
      elapsedMs: 1_234,
    });
    expect(detail).toBe('reason=http-error http=404 loadEnd=1 hook=1 jsErr=2');
    expect(detail).not.toMatch(/https?:/);
    expect(player).toContain('formatScrapeFailureDetail(failure)');
    expect(player).toContain('durationMs: failure?.elapsedMs');
  });

  it('scrape logging is __DEV__-gated and URL-redacted', () => {
    expect(scraper).toContain('if (!__DEV__) return;');
    expect(scraper).toContain('redactUrls');
    expect(scraper).not.toContain("log('loading embed:', embedUrl)");
    expect(scraper).not.toContain("log('resolved stream:', url");
    expect(scraper).toContain('scrape failed site=');
    expect(scraper).toContain('elapsedMs=');
  });

  it('page JS errors are counted, never recorded with messages', () => {
    expect(scraper).toContain("post({ type: 'js-error' })");
    expect(scraper).toContain('jsErrorCountRef.current += 1');
  });
});

describe('CineSrc TV pattern (QA116 upstream 404)', () => {
  it('local override puts season/episode in the query string', () => {
    expect(servers).toContain('LOCAL_PATTERN_OVERRIDES');
    expect(servers).toContain(
      "'{url}/tv/{tmdbId}?season={season}&episode={episode}&autoplay=true'",
    );
    const url = buildEmbedUrl(
      {
        url: 'https://cinesrc.st/embed',
        tvUrlPattern:
          '{url}/tv/{tmdbId}?season={season}&episode={episode}&autoplay=true',
      },
      { type: 'tv', tmdbId: 34860, season: 1, episode: 1 },
    );
    expect(url).toBe(
      'https://cinesrc.st/embed/tv/34860?season=1&episode=1&autoplay=true',
    );
  });
});
