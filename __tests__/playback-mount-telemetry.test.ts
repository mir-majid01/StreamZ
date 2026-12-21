/**
 * Player mount instrumentation (audit finding F1).
 *
 * The startup timeline could say when the player first mounted but nothing
 * about how often it mounted. A target that remounted the player repeatedly
 * therefore looked identical to a healthy single mount, and the gap between
 * "a source was committed" (`resolution_done`) and "the player is up"
 * (`player_mount`) was not reported at all — so a slow handoff could not be
 * distinguished from a fast one.
 */

import { PlaybackTelemetry, formatPlaybackSummary } from '@/src/utils/playbackTelemetry';

const makeTelemetry = () => {
  let now = 1_000;
  const lines: string[] = [];
  const telemetry = new PlaybackTelemetry({
    now: () => now,
    log: (line) => lines.push(line),
    idFactory: () => 'pb_test',
  });
  return {
    telemetry,
    lines,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

describe('player mount counting', () => {
  it('counts one mount and keeps player_mount as a first-occurrence mark', () => {
    const { telemetry, advance } = makeTelemetry();
    telemetry.start({ mode: 'stream' });
    advance(200);
    telemetry.recordPlayerMount();
    advance(500);
    telemetry.recordPlayerMount();

    const snapshot = telemetry.snapshot();
    expect(snapshot.playerMounts).toBe(2);
    // The mark did not move on the second mount.
    expect(snapshot.marks.player_mount).toBe(1_200);
  });

  it('reports the resolution_done → player_mount handoff span', () => {
    const { telemetry, advance } = makeTelemetry();
    telemetry.start({ mode: 'stream' });
    telemetry.mark('resolution_done');
    advance(1_500);
    telemetry.recordPlayerMount();
    const summary = formatPlaybackSummary(telemetry.snapshot());
    expect(summary).toContain('mounts=1');
    expect(summary).toContain('resolution_to_mount=1500');
  });

  it('shows the mount count even when the handoff span is not measurable', () => {
    const { telemetry } = makeTelemetry();
    telemetry.start({ mode: 'stream' });
    telemetry.recordPlayerMount();
    const summary = formatPlaybackSummary(telemetry.snapshot());
    expect(summary).toContain('mounts=1');
    // No resolution_done mark: reported as unobserved, never as zero.
    expect(summary).toContain('resolution_to_mount=-');
  });

  it('exposes a remount storm instead of hiding it behind a single mark', () => {
    const { telemetry } = makeTelemetry();
    telemetry.start({ mode: 'stream' });
    for (let i = 0; i < 5; i += 1) telemetry.recordPlayerMount();
    expect(formatPlaybackSummary(telemetry.snapshot())).toContain('mounts=5');
  });

  it('does nothing outside a session', () => {
    const { telemetry } = makeTelemetry();
    expect(() => telemetry.recordPlayerMount()).not.toThrow();
    expect(telemetry.peek()).toBeNull();
  });
});
