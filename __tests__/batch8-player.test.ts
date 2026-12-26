/**
 * Batch 8-B regressions (QA111):
 *  - startup watchdog: 12s flat (no buffering-progress signal reaches
 *    PlayerScreen), timer armed per source+nonce only — failover-callback
 *    identity churn must not reset it; timeout detail distinguishes
 *    startup / seek-recovery / mid-playback, recovery window unchanged.
 *  - WebView race batch: servers that already raced are never re-raced;
 *    listed / extracted-mount (host only) / scrape-error are recorded.
 *  - total 45s cap on one automatic failover chain -> noSource with
 *    diagnostics detail `total_deadline`; manual retry resets the chain.
 *  - anime server order: flixquest-anime, streamflix, flixquest-other,
 *    webview generic last; non-anime stable.
 *  - extract-miss carries reason/httpStatus/durationMs from
 *    resolveSourceWithReason; unavailable/timed-out extractor skips are
 *    recorded as skipped_unavailable instead of vanishing silently.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  classifyWatchdogKind,
  excludeAlreadyRaced,
  PLAYBACK_RECOVERY_BUDGET_MS,
  PLAYBACK_STARTUP_BUDGET_MS,
  remainingTotalBudgetMs,
  TOTAL_RESOLUTION_DEADLINE_MS,
  totalDeadlineExceeded,
  watchdogBudgetMs,
  watchdogTimeoutDetail,
} from '@/src/utils/sourceResolution';
import { orderServersForAnime } from '@/src/services/FlixQuestService';
import {
  createPlaybackAttemptLog,
  formatPlaybackDiagnostics,
} from '@/src/utils/playbackDiagnostics';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');
const player = read('src/screens/PlayerScreen.tsx');

describe('batch8 watchdog policy', () => {
  it('startup patience is 12s flat; recovery window unchanged at 6s', () => {
    expect(PLAYBACK_STARTUP_BUDGET_MS).toBe(12_000);
    expect(PLAYBACK_RECOVERY_BUDGET_MS).toBe(6_000);
    expect(watchdogBudgetMs('startup')).toBe(12_000);
    // Batch 11B: seek-recovery window matches PlayerCore's 12s rebuild
    // watchdog (QA115 526s seek was declared timed out at 6s).
    expect(watchdogBudgetMs('seek_recovery')).toBe(12_000);
    expect(watchdogBudgetMs('mid_playback')).toBe(6_000);
  });

  it('timeout detail names the kind', () => {
    expect(watchdogTimeoutDetail('startup')).toBe('startup_timeout');
    expect(watchdogTimeoutDetail('seek_recovery')).toBe(
      'seek_recovery_timeout',
    );
    expect(watchdogTimeoutDetail('mid_playback')).toBe('mid_playback_timeout');
  });

  it('classifies startup vs seek-recovery vs mid-playback', () => {
    expect(classifyWatchdogKind({ hadConfirmedPlayback: false })).toBe(
      'startup',
    );
    expect(
      classifyWatchdogKind({
        retryDetail: 'seek-recovery-watchdog kind=network',
        hadConfirmedPlayback: true,
      }),
    ).toBe('seek_recovery');
    expect(
      classifyWatchdogKind({
        retryDetail: 'alternate-type-retry',
        hadConfirmedPlayback: true,
      }),
    ).toBe('mid_playback');
    // A retry before anything ever played is still a startup failure.
    expect(
      classifyWatchdogKind({
        retryDetail: 'alternate-type-retry',
        hadConfirmedPlayback: false,
      }),
    ).toBe('startup');
  });
});

describe('batch8 total resolution deadline', () => {
  it('caps one automatic chain at 45s from its first attempt', () => {
    expect(TOTAL_RESOLUTION_DEADLINE_MS).toBe(45_000);
    expect(totalDeadlineExceeded(null, 1_000_000)).toBe(false);
    expect(totalDeadlineExceeded(0, 44_999)).toBe(false);
    expect(totalDeadlineExceeded(0, 45_000)).toBe(true);
    expect(totalDeadlineExceeded(0, 48_200)).toBe(true); // QA111 +48.2s
    expect(remainingTotalBudgetMs(null, 123)).toBe(45_000);
    expect(remainingTotalBudgetMs(0, 20_000)).toBe(25_000);
    expect(remainingTotalBudgetMs(0, 99_000)).toBe(0);
  });

  it('diagnostics carry total_deadline / startup_timeout details', () => {
    const log = createPlaybackAttemptLog(0);
    log.record(
      { server: 'Nova', outcome: 'player-error', detail: 'startup_timeout' },
      20_200,
    );
    log.record(
      {
        server: 'VidFast',
        outcome: 'total-deadline',
        detail: 'total_deadline',
        durationMs: 45_000,
      },
      45_000,
    );
    const text = formatPlaybackDiagnostics({}, log.entries());
    expect(text).toContain('(startup_timeout)');
    expect(text).toContain('outcome=total-deadline');
    expect(text).toContain('(total_deadline)');
  });
});

describe('batch8 anime server order', () => {
  const servers = [
    { id: 'vidlink', resolver: undefined },
    { id: 'fq-movies', resolver: 'flixquest', scraperContent: 'movies' },
    { id: 'streamflix', resolver: 'streamflix' },
    { id: 'vidfast', resolver: undefined },
    { id: 'fq-anime', resolver: 'flixquest', scraperContent: 'Anime' },
    { id: 'fq-anime2', resolver: 'flixquest', scraperContent: 'anime dub' },
  ];

  it('anime: flixquest-anime, streamflix, flixquest-other, webview last', () => {
    expect(orderServersForAnime(servers, true).map((s) => s.id)).toEqual([
      'fq-anime',
      'fq-anime2',
      'streamflix',
      'fq-movies',
      'vidlink',
      'vidfast',
    ]);
  });

  it('non-anime order is untouched and input is not mutated', () => {
    expect(orderServersForAnime(servers, false).map((s) => s.id)).toEqual(
      servers.map((s) => s.id),
    );
    expect(orderServersForAnime(servers, undefined).map((s) => s.id)).toEqual(
      servers.map((s) => s.id),
    );
    expect(servers[0].id).toBe('vidlink');
  });
});

describe('batch8 webview no re-race', () => {
  it('excludeAlreadyRaced drops every server from an earlier batch', () => {
    const batch = [{ id: 'vidlink' }, { id: 'vidfast' }, { id: 'nova' }];
    expect(
      excludeAlreadyRaced(batch, new Set(['vidlink', 'vidfast'])).map(
        (s) => s.id,
      ),
    ).toEqual(['nova']);
    expect(excludeAlreadyRaced(batch, new Set())).toEqual(batch);
  });
});

describe('batch8 PlayerScreen wiring', () => {
  it('uses resolveSourceWithReason in tryCandidate and the batch path', () => {
    expect(player.match(/resolveSourceWithReason\(/g)).toHaveLength(2);
    expect(player).not.toContain('StreamflixService.resolveSource(');
    // extract-miss records reason + httpStatus + durationMs in both paths
    expect(player.match(/outcome: 'extract-miss'/g)).toHaveLength(2);
    expect(player).toContain('detail: extractReason ?? undefined');
    expect(player).toContain('httpStatus: extractHttpStatus');
    expect(player).toContain('detail: outcome.reason ?? undefined');
    expect(player).toContain('httpStatus: outcome.httpStatus');
    expect(
      player.match(/durationMs: Date\.now\(\) - extractStartedAt/g),
    ).toHaveLength(2);
  });

  it('records skipped_unavailable instead of silently skipping', () => {
    expect(player).toContain("outcome: 'skipped_unavailable'");
    expect(player).toContain("'extractor_timed_out'");
    expect(player).toContain("'extractor_unavailable'");
  });

  it('watchdog timer depends on source+nonce+armed only, via refs', () => {
    expect(player).toContain('handlePlaybackFailedRef');
    expect(player).toContain('watchdogTimeoutDetail(kind)');
    expect(player).toContain('watchdogBudgetMs(kind)');
    const timerEffect = player.slice(
      player.indexOf('const kind = watchdogKindRef.current;'),
      player.indexOf('const kind = watchdogKindRef.current;') + 700,
    );
    expect(timerEffect).toContain(
      '[watchdogArmed, source, playbackRetryNonce]',
    );
    expect(timerEffect).not.toContain('handlePlaybackFailed,');
    expect(timerEffect).not.toContain('effectiveResumeFrom,');
    // No local 6s startup budget remains.
    expect(player).not.toContain('PLAYBACK_STARTUP_BUDGET_MS = 6_000');
  });

  it('webview attempts are recorded and raced servers excluded', () => {
    expect(player).toContain("outcome: 'webview-listed'");
    expect(player).toContain("outcome: 'webview-extracted-mount'");
    // Batch 11B: extracted mounts are probed, never unprobed.
    expect(player).not.toContain("detail: 'unprobed'");
    expect(player).toContain("'probe-ok'");
    expect(player).toContain("'probe-uncertain'");
    expect(player).toContain("outcome: 'webview-scrape-error'");
    expect(player).toContain('racedWebviewIdsRef');
    expect(player).toContain('excludeAlreadyRaced(');
    // Extracted mount records host only: uri is passed to the attempt log,
    // which derives/validates the host and never stores the URI.
    const extracted = player.slice(
      player.indexOf("outcome: 'webview-extracted-mount'") - 500,
      player.indexOf("outcome: 'webview-extracted-mount'"),
    );
    expect(extracted).toContain('uri: candidate.url');
  });

  it('total deadline stops failover into noSource; manual retry resets', () => {
    expect(player).toContain("detail: 'total_deadline'");
    expect(player).toContain('stopForTotalDeadline');
    expect(player).toContain('totalDeadlineExceededNow()');
    const retry = player.slice(
      player.indexOf('const handleRetry'),
      player.indexOf('const handleRetry') + 300,
    );
    expect(retry).toContain('resetResolutionChain()');
    // Confirmed playback ends the chain.
    const confirmed = player.slice(
      player.indexOf('const handlePlaybackConfirmed'),
      player.indexOf('const handlePlaybackConfirmed') + 900,
    );
    expect(confirmed).toContain('resetResolutionChain()');
    expect(confirmed).toContain('setWatchdogArmed(false)');
  });
});
