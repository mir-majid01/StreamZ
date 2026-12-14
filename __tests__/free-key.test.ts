jest.mock('@react-native-firebase/auth', () => ({
  getAuth: jest.fn(() => ({ currentUser: null })),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(() => '11111111-2222-3333-4444-555555555555'),
}));

import {
  consumePendingFreeKey,
  formatCooldownWait,
  parseActivationDeepLink,
  peekPendingFreeKey,
  requestFreeKeyLaunchUrl,
  resetPendingFreeKeyForTest,
  setPendingFreeKey,
  subscribePendingFreeKey,
} from '@/src/firebase/subscriptions/freeKey';

describe('freeKey deep-link parsing & queue', () => {
  beforeEach(() => resetPendingFreeKeyForTest());

  it('parses valid streamz:// and stream.z:// activation links into canonical key format', () => {
    expect(parseActivationDeepLink('streamz://activate?key=ABCD2-EFGH3-JKMN4-PQRS5')).toBe(
      'ABCD2-EFGH3-JKMN4-PQRS5',
    );
    expect(parseActivationDeepLink('stream.z://activate/?key=szabcd2efgh3jkmn4pqrs5')).toBe(
      'ABCD2-EFGH3-JKMN4-PQRS5',
    );
  });

  it('rejects non-activate routes, wrong schemes, and malformed keys', () => {
    expect(parseActivationDeepLink('https://evil.test/activate?key=ABCD2-EFGH3-JKMN4-PQRS5')).toBeNull();
    expect(parseActivationDeepLink('streamz://party/ABCD23')).toBeNull();
    expect(parseActivationDeepLink('streamz://activate?key=00000-11111-OOOOO-IIIII')).toBeNull();
    expect(parseActivationDeepLink('streamz://activate')).toBeNull();
    expect(parseActivationDeepLink(null)).toBeNull();
  });

  it('queues, notifies, peeks, and consumes pending keys exactly once', () => {
    const seen: Array<string | null> = [];
    const unsub = subscribePendingFreeKey((k) => seen.push(k));
    setPendingFreeKey('ABCD2EFGH3JKMN4PQRS5');
    expect(peekPendingFreeKey()).toBe('ABCD2-EFGH3-JKMN4-PQRS5');
    expect(consumePendingFreeKey()).toBe('ABCD2-EFGH3-JKMN4-PQRS5');
    expect(consumePendingFreeKey()).toBeNull();
    expect(seen).toEqual(['ABCD2-EFGH3-JKMN4-PQRS5', null]);
    unsub();
  });

  it('formats cooldown waits cleanly', () => {
    expect(formatCooldownWait(14 * 3_600_000 + 20 * 60_000)).toBe('14h 20m');
    expect(formatCooldownWait(2 * 3_600_000)).toBe('2h');
    expect(formatCooldownWait(45_000)).toBe('1m');
  });
});

describe('requestFreeKeyLaunchUrl', () => {
  it('sends Bearer ID token + installationId and returns valid HTTPS launch URL', async () => {
    const seen: { url?: string; auth?: string; body?: string } = {};
    const mockFetch: typeof fetch = jest.fn(async (input, init) => {
      seen.url = String(input);
      seen.auth = new Headers(init?.headers).get('authorization') ?? undefined;
      seen.body = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          ok: true,
          launchUrl: 'https://worker.example.workers.dev/free-key/go?s=abc.def',
          mode: 'static',
          durationHours: 24,
          cooldownHours: 20,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const res = await requestFreeKeyLaunchUrl({
      workerUrl: 'https://worker.example.workers.dev/',
      getIdToken: async () => 'fb-id-token-123',
      getInstallId: async () => 'inst-abc-12345',
      fetchFn: mockFetch,
    });

    expect(seen.url).toBe('https://worker.example.workers.dev/free-key/start-session');
    expect(seen.auth).toBe('Bearer fb-id-token-123');
    expect(JSON.parse(seen.body!)).toEqual({ installationId: 'inst-abc-12345' });
    expect(res).toEqual({
      ok: true,
      launchUrl: 'https://worker.example.workers.dev/free-key/go?s=abc.def',
      mode: 'static',
      durationHours: 24,
      cooldownHours: 20,
    });
  });

  it('surfaces cooldown errors before opening Link$terr', async () => {
    const mockFetch: typeof fetch = jest.fn(async () =>
      new Response(
        JSON.stringify({
          error: 'Free key cooldown active. Next 24h key available in 12h 5m.',
          code: 'COOLDOWN_ACTIVE',
          retryAfterMs: 12 * 3_600_000 + 5 * 60_000,
        }),
        { status: 429 },
      ),
    );
    const res = await requestFreeKeyLaunchUrl({
      workerUrl: 'https://worker.example.workers.dev',
      getIdToken: async () => 'tok',
      getInstallId: async () => 'inst-abc-12345',
      fetchFn: mockFetch,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('COOLDOWN_ACTIVE');
      expect(res.message).toContain('12h 5m');
    }
  });

  it('rejects missing auth, insecure worker URL, and insecure launchUrl', async () => {
    expect(
      (
        await requestFreeKeyLaunchUrl({
          workerUrl: 'http://insecure.example.com',
          getIdToken: async () => 'tok',
          getInstallId: async () => 'inst-abc-12345',
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await requestFreeKeyLaunchUrl({
          workerUrl: 'https://worker.example.workers.dev',
          getIdToken: async () => null,
          getInstallId: async () => 'inst-abc-12345',
        })
      ).ok,
    ).toBe(false);

    const insecureResp: typeof fetch = jest.fn(async () =>
      new Response(JSON.stringify({ ok: true, launchUrl: 'http://evil.test/go' }), { status: 200 }),
    );
    const res = await requestFreeKeyLaunchUrl({
      workerUrl: 'https://worker.example.workers.dev',
      getIdToken: async () => 'tok',
      getInstallId: async () => 'inst-abc-12345',
      fetchFn: insecureResp,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('INVALID_LAUNCH_URL');
  });

  it('attaches Play Integrity nonce and token when server mode is monitor or enforce', async () => {
    let sentBody: Record<string, unknown> | null = null;
    const mockFetch: typeof fetch = jest.fn(async (input, init) => {
      const u = String(input);
      if (u.endsWith('/integrity/nonce')) {
        return new Response(
          JSON.stringify({ ok: true, mode: 'monitor', nonce: 'a'.repeat(32), cloudProjectNumber: '283831382421' }),
          { status: 200 },
        );
      }
      sentBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({ ok: true, launchUrl: 'https://worker.example.workers.dev/free-key/go?s=x.y', mode: 'static' }),
        { status: 200 },
      );
    });

    const res = await requestFreeKeyLaunchUrl({
      workerUrl: 'https://worker.example.workers.dev',
      getIdToken: async () => 'tok-123',
      getInstallId: async () => 'inst-abc-12345',
      cloudProjectNumber: '283831382421',
      requestIntegrity: async (nonce, project) => {
        expect(nonce).toBe('a'.repeat(32));
        expect(project).toBe('283831382421');
        return { ok: true, token: 'pi-token-xyz' };
      },
      fetchFn: mockFetch,
    });

    expect(res.ok).toBe(true);
    expect(sentBody).toEqual({
      installationId: 'inst-abc-12345',
      integrityNonce: 'a'.repeat(32),
      integrityToken: 'pi-token-xyz',
    });
  });

  it('skips Play Integrity token request when server mode is off', async () => {
    let calledNative = false;
    const mockFetch: typeof fetch = jest.fn(async (input) => {
      if (String(input).endsWith('/integrity/nonce')) {
        return new Response(JSON.stringify({ ok: true, mode: 'off' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ ok: true, launchUrl: 'https://worker.example.workers.dev/free-key/go?s=x.y', mode: 'static' }),
        { status: 200 },
      );
    });
    const res = await requestFreeKeyLaunchUrl({
      workerUrl: 'https://worker.example.workers.dev',
      getIdToken: async () => 'tok-123',
      getInstallId: async () => 'inst-abc-12345',
      cloudProjectNumber: '283831382421',
      requestIntegrity: async () => {
        calledNative = true;
        return { ok: true, token: 'should-not-run' };
      },
      fetchFn: mockFetch,
    });
    expect(res.ok).toBe(true);
    expect(calledNative).toBe(false);
  });
});
