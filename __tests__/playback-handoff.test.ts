/**
 * Playback handoff (audit finding A3).
 *
 * The defect: switching server or source cleared the mounted source
 * (`setSource(null)`) *before* the replacement was known to exist. `PlayerCore`
 * unmounted, and when the new attempt produced nothing the user was left on the
 * black "no video" screen — having lost the stream they were watching.
 *
 * These tests pin the transition table that fixes it:
 *   begin  → the old source keeps playing, the attempt is only pending
 *   commit → the replacement is mounted and becomes the playing server
 *   abandon→ the previous playback is retained and the failure is suppressed
 */

import {
  abandonHandoff,
  beginHandoff,
  commitHandoff,
  configuredServerId,
  describePlaybackStatus,
  initialHandoff,
  shouldShowNoSource,
  type HandoffState,
} from '@/src/utils/playbackHandoff';

const playingOn = (serverId: string): HandoffState<string> =>
  commitHandoff(initialHandoff<string>(null), serverId);

describe('playback handoff', () => {
  it('starts idle with nothing playing', () => {
    const state = initialHandoff<string>(null);
    expect(state.status).toBe('idle');
    expect(state.playingServerId).toBeNull();
    expect(shouldShowNoSource(state)).toBe(true);
  });

  it('keeps the playing server on screen while a switch is only pending', () => {
    const next = beginHandoff(playingOn('streamflix'), {
      serverId: 'screenscape',
      reason: 'user_server_switch',
    });
    expect(next.status).toBe('pending');
    expect(next.playingServerId).toBe('streamflix');
    expect(next.attemptingServerId).toBe('screenscape');
    // The whole point: nothing is shown as failed while the old stream plays.
    expect(shouldShowNoSource(next)).toBe(false);
  });

  it('drops the old content when the caller says it is no longer meaningful', () => {
    const next = beginHandoff(playingOn('streamflix'), {
      serverId: 'screenscape',
      reason: 'episode_change',
      retainPlaying: false,
    });
    expect(next.playingServerId).toBeNull();
    expect(next.attemptingServerId).toBe('screenscape');
  });

  it('commits the replacement as the playing server', () => {
    const pending = beginHandoff(playingOn('streamflix'), {
      serverId: 'screenscape',
      reason: 'automatic_failover',
    });
    const committed = commitHandoff(pending, 'screenscape');
    expect(committed.status).toBe('committed');
    expect(committed.playingServerId).toBe('screenscape');
    expect(committed.attemptingServerId).toBe('screenscape');
    expect(shouldShowNoSource(committed)).toBe(false);
  });

  it('reports a failed switch as recoverable and keeps the old playback', () => {
    const pending = beginHandoff(playingOn('streamflix'), {
      serverId: 'screenscape',
      reason: 'user_server_switch',
    });
    const abandoned = abandonHandoff(pending);
    expect(abandoned.recoverable).toBe(true);
    expect(abandoned.playingServerId).toBe('streamflix');
    // Rolled back to what is playing, not left claiming the failed target.
    expect(abandoned.attemptingServerId).toBe('streamflix');
    expect(shouldShowNoSource(abandoned)).toBe(false);
  });

  it('reports a failed first-ever attempt as unrecoverable', () => {
    const pending = beginHandoff(initialHandoff<string>(null), {
      serverId: 'screenscape',
      reason: 'user_server_switch',
    });
    const abandoned = abandonHandoff(pending);
    expect(abandoned.recoverable).toBe(false);
    expect(abandoned.playingServerId).toBeNull();
    expect(shouldShowNoSource(abandoned)).toBe(true);
  });

  it('never lets automatic failover silently rewrite the configured server', () => {
    // Failover happens inside a pending attempt: the configured server is the
    // target being attempted, and only a commit moves "playing".
    const start = playingOn('streamflix');
    const pending = beginHandoff(start, {
      serverId: 'screenscape',
      reason: 'automatic_failover',
    });
    expect(configuredServerId(pending)).toBe('screenscape');
    // If the attempt dies, the configured server returns to the one that plays.
    expect(configuredServerId(abandonHandoff(pending))).toBe('streamflix');
  });

  it('does not treat a retained playthrough as playable proof of the attempt', () => {
    const pending = beginHandoff(playingOn('streamflix'), {
      serverId: 'screenscape',
      reason: 'automatic_failover',
    });
    // Still pending: nothing about the replacement has been confirmed.
    expect(pending.status).toBe('pending');
    expect(pending.attemptingServerId).not.toBe(pending.playingServerId);
  });
});

describe('playback status surface', () => {
  it('names the preferred, attempted and playing servers separately', () => {
    const pending = beginHandoff(playingOn('streamflix'), {
      serverId: 'screenscape',
      reason: 'automatic_failover',
    });
    const rows = describePlaybackStatus({
      preferredServerId: 'streamflix',
      handoff: pending,
      playing: true,
    });
    expect(rows.preferred).toBe('streamflix');
    expect(rows.attempting).toBe('screenscape');
    expect(rows.playing).toBe('streamflix');
    expect(rows.reason).toBe('automatic_failover');
  });

  it('never reports a resolved attempt as playing before a first frame', () => {
    const committed = commitHandoff(
      beginHandoff(playingOn('streamflix'), {
        serverId: 'screenscape',
        reason: 'automatic_failover',
      }),
      'screenscape',
    );
    const rows = describePlaybackStatus({
      preferredServerId: 'streamflix',
      handoff: committed,
      // No observed playback: the source resolved, which is not a picture.
      playing: false,
    });
    expect(rows.playing).toBe('not playing');
  });

  it('shows a fallback as a named reason rather than a silent difference', () => {
    const committed = commitHandoff(
      beginHandoff(playingOn('streamflix'), {
        serverId: 'screenscape',
        reason: 'automatic_failover',
      }),
      'screenscape',
    );
    const rows = describePlaybackStatus({
      preferredServerId: 'streamflix',
      handoff: committed,
      playing: true,
    });
    // Playing something other than the preference is not hidden.
    expect(rows.playing).toBe('screenscape');
    expect(rows.preferred).toBe('streamflix');
    expect(rows.reason).toBe('automatic_failover');
  });

  it('falls back to the preferred server before any attempt exists', () => {
    const rows = describePlaybackStatus({
      preferredServerId: 'streamflix',
      handoff: null,
      playing: false,
    });
    expect(rows.preferred).toBe('streamflix');
    expect(rows.attempting).toBe('streamflix');
    expect(rows.playing).toBe('not playing');
    expect(rows.reason).toBe('resolving');
  });

  it('prints a placeholder instead of inventing a server when none is known', () => {
    const rows = describePlaybackStatus({
      preferredServerId: null,
      handoff: null,
      playing: false,
    });
    expect(rows.preferred).toBe('—');
    expect(rows.attempting).toBe('—');
  });
});

describe('PlayerScreen wiring', () => {
  const fs = require('fs');
  const path = require('path');
  const source: string = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'screens', 'PlayerScreen.tsx'),
    'utf8',
  );

  it('does not clear the mounted source when a server switch starts', () => {
    const switchToServer = source.slice(
      source.indexOf('const switchToServer = useCallback('),
      source.indexOf('const handleSelectServer = useCallback('),
    );
    // Any clearing must be gated on an explicit retainPlaying === false.
    expect(switchToServer).toContain('if (opts?.retainPlaying === false) {');
    expect(switchToServer).toContain('beginHandoff(prev');
    const ungated = switchToServer
      .split('if (opts?.retainPlaying === false) {')[0]
      .includes('setSource(null)');
    expect(ungated).toBe(false);
  });

  it('abandons to the retained playback instead of failing when nothing replaces it', () => {
    const abandon = source.slice(
      source.indexOf('const abandonReplacement = useCallback('),
      source.indexOf('const tryNextServer = useCallback('),
    );
    expect(abandon).toContain('retainedSourceRef.current');
    expect(abandon).toContain('setSessionServerId(retainedServerId)');
    expect(abandon).toContain('Kept the stream that was playing');
  });

  it('holds no resolution mutex that would block the commit it guards', () => {
    // Regression: the REST resolver set resolutionInFlightRef=true at attempt
    // start and finish() rejected while it was set, so Streamflix/FlixQuest
    // sources never committed. Epoch + resolvedRef are the only gates.
    expect(source).not.toContain('resolutionInFlightRef');
    expect(source).toContain('const committed = finish(');
    expect(source).toContain('if (!committed) return;');
  });

  it('keys the player on committed sources, not on the in-flight switch', () => {
    expect(source).toMatch(/key=\{`\$\{type === 'tv'/);
    expect(source).not.toContain('-${activeServer.id}-${activeStreamflixSourceId ?? \'\'}-');
  });
});
