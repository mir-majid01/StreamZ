import {
  maintenanceBlocks,
  maintenanceStateAt,
  maintenanceStateLabel,
  parseMaintenancePolicy,
  type MaintenancePolicy,
} from '@/src/utils/maintenancePolicy';

const doc = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  message: 'StreamZ is being updated and will be back shortly.',
  startsAt: null,
  endsAt: null,
  updatedAt: Date.now(),
  ...over,
});

const now = 1_700_000_000_000;

describe('parseMaintenancePolicy', () => {
  it('parses a well-formed notice', () => {
    const p = parseMaintenancePolicy(doc());
    expect(p).not.toBeNull();
    expect(p?.enabled).toBe(true);
    expect(p?.message).toBe('StreamZ is being updated and will be back shortly.');
    expect(p?.startsAt).toBeNull();
    expect(p?.endsAt).toBeNull();
  });

  it('refuses a missing enabled field', () => {
    expect(parseMaintenancePolicy(doc({ enabled: undefined }))).toBeNull();
    expect(parseMaintenancePolicy(doc({ enabled: 'yes' }))).toBeNull();
    expect(parseMaintenancePolicy(doc({ enabled: 1 }))).toBeNull();
  });

  it('refuses a missing message field', () => {
    expect(parseMaintenancePolicy(doc({ message: undefined }))).toBeNull();
    expect(parseMaintenancePolicy(doc({ message: '' }))).not.toBeNull(); // empty string → default
  });

  it('clamps over-long messages', () => {
    const long = 'x'.repeat(1000);
    const p = parseMaintenancePolicy(doc({ message: long })) as MaintenancePolicy;
    expect(p.message.length).toBeLessThanOrEqual(500);
  });

  it('refuses startsAt before epoch', () => {
    expect(parseMaintenancePolicy(doc({ startsAt: -1 }))).toBeNull();
  });

  it('refuses an end before the start', () => {
    expect(
      parseMaintenancePolicy(doc({ startsAt: now + 10_000, endsAt: now })),
    ).toBeNull();
  });

  it('accepts an open-ended window (no endsAt)', () => {
    const p = parseMaintenancePolicy(
      doc({ startsAt: now - 10_000, endsAt: null }),
    ) as MaintenancePolicy;
    expect(p.startsAt).toBe(now - 10_000);
    expect(p.endsAt).toBeNull();
  });

  it('returns null for non-object input', () => {
    expect(parseMaintenancePolicy(null)).toBeNull();
    expect(parseMaintenancePolicy('not an object')).toBeNull();
    expect(parseMaintenancePolicy([1, 2, 3])).toBeNull();
  });
});

describe('maintenanceStateAt', () => {
  const active = (over: Record<string, unknown> = {}) =>
    parseMaintenancePolicy(doc({ enabled: true, ...over }));

  it('returns active when enabled and inside the window', () => {
    const p = active({ startsAt: now - 10_000, endsAt: now + 10_000 });
    expect(maintenanceStateAt(p, now)).toBe('active');
  });

  it('returns scheduled when enabled but not yet started', () => {
    const p = active({ startsAt: now + 10_000 });
    expect(maintenanceStateAt(p, now)).toBe('scheduled');
  });

  it('returns clear when enabled but the window has ended', () => {
    const p = active({ endsAt: now - 10_000 });
    expect(maintenanceStateAt(p, now)).toBe('clear');
  });

  it('returns clear when disabled', () => {
    const p = parseMaintenancePolicy(doc({ enabled: false })) as MaintenancePolicy;
    expect(maintenanceStateAt(p, now)).toBe('clear');
  });

  it('returns unknown for null input', () => {
    expect(maintenanceStateAt(null, now)).toBe('unknown');
  });

  it('treats end exactly at start as malformed (refused by parse)', () => {
    const p = parseMaintenancePolicy(doc({ startsAt: now, endsAt: now }));
    expect(p).toBeNull();
  });
});

describe('maintenanceBlocks', () => {
  const read = (outcome: 'ok' | 'missing' | 'forbidden' | 'unreachable' | 'malformed', p: MaintenancePolicy | null) =>
    ({ outcome, policy: p }) as Parameters<typeof maintenanceBlocks>[0];

  it('blocks only on an active parsed notice', () => {
    const p = parseMaintenancePolicy(doc({ startsAt: now - 10_000, endsAt: now + 10_000 })) as MaintenancePolicy;
    expect(maintenanceBlocks(read('ok', p), now)).toBe(true);
    expect(maintenanceBlocks(read('ok', p), now - 20_000)).toBe(false); // scheduled
    expect(maintenanceBlocks(read('ok', p), now + 20_000)).toBe(false); // clear
  });

  it('never blocks on any non-ok outcome', () => {
    const p = parseMaintenancePolicy(doc()) as MaintenancePolicy;
    expect(maintenanceBlocks(read('missing', null), now)).toBe(false);
    expect(maintenanceBlocks(read('forbidden', null), now)).toBe(false);
    expect(maintenanceBlocks(read('unreachable', null), now)).toBe(false);
    expect(maintenanceBlocks(read('malformed', null), now)).toBe(false);
  });

  it('does not block on a disabled notice', () => {
    const p = parseMaintenancePolicy(doc({ enabled: false })) as MaintenancePolicy;
    expect(maintenanceBlocks(read('ok', p), now)).toBe(false);
  });
});

describe('maintenanceStateLabel', () => {
  it('labels every state', () => {
    expect(maintenanceStateLabel('active')).toContain('In force');
    expect(maintenanceStateLabel('scheduled')).toContain('Scheduled');
    expect(maintenanceStateLabel('clear')).toContain('Off');
    expect(maintenanceStateLabel('unknown')).toContain('Not known');
  });
});
