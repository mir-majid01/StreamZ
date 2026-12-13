/**
 * Executable version of the security checklist: every refusal is an assertion.
 * These rules are the whole backend — there is no Cloud Functions tier on the Spark plan —
 * so this file is what stands between a sideloaded APK and the subscription ledger.
 * Runs against the Firestore emulator only:
 *   npx firebase-tools emulators:exec --only firestore "npx jest __tests__/rules --ci"
 */
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  collection,
  runTransaction,
  setDoc,
  updateDoc,
  type Transaction,
} from 'firebase/firestore';
import * as fs from 'fs';
import * as path from 'path';

const PROJECT_ID = 'streamz-rules-test';
const ALICE = 'uid-alice';
const BOB = 'uid-bob';
const ALICE_EMAIL = 'alice@example.com';

const DAY = 86_400_000;

// Key documents are addressed by the SHA-256 of their plaintext, so the ids here are
// 64-character hex strings and nothing else.
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const SESSION = `${ALICE}__1700000000000`;

let env: RulesTestEnvironment;

const keyDoc = (over: Record<string, unknown> = {}) => ({
  keyHash: HASH_A,
  status: 'UNUSED',
  durationDays: 30,
  durationMs: 30 * DAY,
  createdAt: Date.now() - DAY,
  createdBy: 'owner@example.com',
  ...over,
});

const activationFields = (
  uid: string,
  keyId: string,
  installationId: string,
  now = Date.now(),
  // The term the key actually grants, in milliseconds. This used to be a day count, which
  // made the helper write `activatedAt + durationDays` while activate() writes
  // `activatedAt + durationMs` — so a 90-minute key produced a one-day user document here
  // and nothing noticed. The helper has to match the client or it tests a transaction no
  // phone performs.
  grantMs = 30 * DAY,
) => ({
  uid,
  email: uid === ALICE ? ALICE_EMAIL : 'bob@example.com',
  displayName: null,
  photoURL: null,
  status: 'active',
  subscriptionId: keyId,
  installationId,
  activatedAt: now,
  expiresAt: now + grantMs,
  lastLoginAt: now,
  lastActiveAt: now,
  appVersion: '0.1.0',
  installationRotations: 0,
  createdAt: now,
});

const sessionDoc = (over: Record<string, unknown> = {}) => ({
  sessionId: SESSION,
  uid: ALICE,
  state: 'open',
  startedAt: 1_700_000_000_000,
  contentId: 'tmdb:603',
  contentTitle: 'Sintel',
  contentType: 'movie',
  positionMs: 0,
  durationMs: 60_000,
  watchDurationMs: 0,
  completionPercentage: 0,
  completed: false,
  installationId: 'inst-alice1',
  appVersion: '0.1.0',
  updatedAt: 1_700_000_000_000,
  endedAt: null,
  ...over,
});

beforeAll(async () => {
  // `firebase emulators:exec` exports the address it actually bound. Honouring it means the
  // suite runs unchanged under CI's default and against an emulator moved off a busy port;
  // hardcoding 8080 made an unrelated process holding that port look like a rules failure.
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port: Number(port),
      rules: fs.readFileSync(path.resolve(__dirname, '../../firestore.rules'), 'utf8'),
    },
  });
});

afterEach(async () => {
  await env.clearFirestore();
});

const alice = () =>
  env.authenticatedContext(ALICE, { email: ALICE_EMAIL }).firestore();
const bob = () => env.authenticatedContext(BOB, { email: 'bob@example.com' }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
// Roles are custom claims. Only the Firebase console (or the Admin SDK) can set them,
// which is precisely why a phone carrying one may be trusted to mint keys.
const staff = (role: string) =>
  env.authenticatedContext(`staff-${role}`, { role, email: `${role}@example.com` }).firestore();

/** Seeds with rules disabled, i.e. as an administrator with the console would. */
const seed = (collectionName: string, id: string, data: Record<string, unknown>) =>
  env.withSecurityRulesDisabled((admin) =>
    setDoc(doc(admin.firestore(), collectionName, id), data),
  );

// withSecurityRulesDisabled deliberately swallows the callback's return value, so a
// privileged read has to escape through a holder instead.
const readAsAdmin = async ( fullPath: string): Promise<Record<string, unknown>> => {
  let out: Record<string, unknown> = {};
  await env.withSecurityRulesDisabled(async (admin) => {
    const snap = await getDoc(doc(admin.firestore(), fullPath));
    out = (snap.data() ?? {}) as Record<string, unknown>;
  });
  return out;
};

describe('minting keys', () => {
  it('refuses every non-staff caller', async () => {
    for (const db of [alice(), bob(), staff('support'), anon()]) {
      await assertFails(setDoc(doc(db, 'subscriptionKeys', HASH_B), keyDoc({ keyHash: HASH_B })));
    }
  });

  it('lets a manager mint an unused key whose id is its own hash', async () => {
    await assertSucceeds(
      setDoc(doc(staff('manager'), 'subscriptionKeys', HASH_B), keyDoc({ keyHash: HASH_B })),
    );
  });

  // The client stamps createdAt with its own clock. A warm write stream can commit the
  // mutation before the server clock reaches that stamp, so a zero-tolerance comparison
  // refuses a mint that is merely a few hundred milliseconds "in the future" — which is
  // exactly how Generate started working once per session and then failing every time.
  it('accepts a mint stamped slightly ahead of the server clock', async () => {
    await assertSucceeds(
      setDoc(
        doc(staff('admin'), 'subscriptionKeys', HASH_B),
        keyDoc({ keyHash: HASH_B, createdAt: Date.now() + 60_000 }),
      ),
    );
  });

  // The tolerance is bounded, so the guard still means something: nobody gets to mint a
  // key that claims to have been created an hour from now.
  it('still refuses a key stamped far in the future', async () => {
    await assertFails(
      setDoc(
        doc(staff('admin'), 'subscriptionKeys', HASH_B),
        keyDoc({ keyHash: HASH_B, createdAt: Date.now() + 3_600_000 }),
      ),
    );
  });

  it('refuses a document id that is not the stored hash', async () => {
    // The whole addressing scheme rests on this, so it is enforced rather than assumed.
    await assertFails(setDoc(doc(staff('admin'), 'subscriptionKeys', HASH_B), keyDoc()));
    await assertFails(
      setDoc(doc(staff('admin'), 'subscriptionKeys', 'key_not_a_hash'), keyDoc({ keyHash: 'key_not_a_hash' })),
    );
  });

  it('refuses a key minted already bound or already active', async () => {
    await assertFails(
      setDoc(doc(staff('admin'), 'subscriptionKeys', HASH_B), keyDoc({ keyHash: HASH_B, status: 'ACTIVE', uid: ALICE })),
    );
    await assertFails(
      setDoc(doc(staff('admin'), 'subscriptionKeys', HASH_B), keyDoc({ keyHash: HASH_B, durationDays: 0 })),
    );
  });

  // Sub-day terms are stored as durationMs with durationDays as its whole-day ceiling, so a
  // 90-minute key is legal at 1 day but a 90-minute key claiming 30 days is not.
  it('accepts a mint whose day count is the ceiling of its milliseconds', async () => {
    await assertSucceeds(
      setDoc(
        doc(staff('admin'), 'subscriptionKeys', HASH_B),
        keyDoc({ keyHash: HASH_B, durationDays: 1, durationMs: 90 * 60 * 1000 }),
      ),
    );
  });

  it('refuses durationMs and durationDays that disagree', async () => {
    // Same key described as a month: the ceiling is a statement about the term, not a label.
    await assertFails(
      setDoc(
        doc(staff('admin'), 'subscriptionKeys', HASH_B),
        keyDoc({ keyHash: HASH_B, durationDays: 30, durationMs: 90 * 60 * 1000 }),
      ),
    );
    // Under the one-minute floor the generator enforces.
    await assertFails(
      setDoc(
        doc(staff('admin'), 'subscriptionKeys', HASH_B),
        keyDoc({ keyHash: HASH_B, durationDays: 1, durationMs: 30 * 1000 }),
      ),
    );
  });

  // A term short enough to test a subscription with has to pass both sides of the contract,
  // or the only key anyone can check end to end is a month-long one.
  it('mints the one-minute floor and a four-minute key', async () => {
    const shortTerms: [number, string][] = [
      [60_000, 'c'.repeat(64)],
      [4 * 60 * 1000, 'd'.repeat(64)],
    ];
    for (const [durationMs, hash] of shortTerms) {
      await assertSucceeds(
        setDoc(
          doc(staff('admin'), 'subscriptionKeys', hash),
          keyDoc({ keyHash: hash, durationDays: 1, durationMs }),
        ),
      );
    }
  });

  it('refuses a mint that omits durationMs', async () => {
    await assertFails(
      setDoc(doc(staff('admin'), 'subscriptionKeys', HASH_B), {
        keyHash: HASH_B,
        status: 'UNUSED',
        durationDays: 30,
        createdAt: Date.now() - DAY,
        createdBy: 'owner@example.com',
      }),
    );
  });
});

describe('reading keys', () => {
  beforeEach(async () => {
    await seed('subscriptionKeys', HASH_A, keyDoc());
  });

  it('lets any signed-in device read an unbound key, which is what makes activation possible', async () => {
    await assertSucceeds(getDoc(doc(alice(), 'subscriptionKeys', HASH_A)));
    await assertSucceeds(getDoc(doc(bob(), 'subscriptionKeys', HASH_A)));
  });

  it('hides somebody else’s bound key', async () => {
    await seed('subscriptionKeys', HASH_A, keyDoc({ status: 'ACTIVE', uid: ALICE }));
    await assertFails(getDoc(doc(bob(), 'subscriptionKeys', HASH_A)));
    await assertSucceeds(getDoc(doc(alice(), 'subscriptionKeys', HASH_A)));
  });

  // Owner's item 8 asks the app to tell "already used by another account" apart from "no such
  // key". These two assertions are why it cannot, and why it must not try: the read that the
  // activation transaction starts with answers the same way for a key bound to someone else as
  // for a hash that was never minted. Making them distinguishable — for example by letting a
  // signed-in caller succeed on a missing document — would hand every Google account a probe
  // for walking the keyspace and learning which hashes StreamZ has issued.
  it('refuses a never-minted key the same way it refuses a hidden one', async () => {
    const neverMinted = 'f'.repeat(64);
    await assertFails(getDoc(doc(bob(), 'subscriptionKeys', neverMinted)));
    await seed('subscriptionKeys', HASH_A, keyDoc({ status: 'ACTIVE', uid: ALICE }));
    await assertFails(getDoc(doc(bob(), 'subscriptionKeys', HASH_A)));
    // Only a caller who may already read the whole ledger can tell the two apart, and that
    // caller is staff, not a phone.
    await assertSucceeds(getDoc(doc(staff('manager'), 'subscriptionKeys', neverMinted)));
  });

  // A key the admin revoked or expired is still readable by the account it was bound to, which
  // is what lets the app report `REVOKED` and `EXPIRED` as themselves instead of as a failure to
  // find the key — and the timestamp it carries is the only one a screen may show as "ago".
  it('lets the bound account read its own revoked or expired key', async () => {
    await seed('subscriptionKeys', HASH_A, keyDoc({ status: 'REVOKED', uid: ALICE, expiresAt: Date.now() - DAY }));
    const revoked = await getDoc(doc(alice(), 'subscriptionKeys', HASH_A));
    expect(revoked.data()!.status).toBe('REVOKED');
    expect(revoked.data()!.expiresAt).toBeLessThan(Date.now());
    await seed('subscriptionKeys', HASH_A, keyDoc({ status: 'EXPIRED', uid: ALICE, expiresAt: Date.now() - DAY }));
    await assertSucceeds(getDoc(doc(alice(), 'subscriptionKeys', HASH_A)));
  });

  it('never lets a subscriber list the collection', async () => {
    // Rules cannot see query filters, so `list` here would hand every device the keyspace.
    await assertFails(getDocs(collection(alice(), 'subscriptionKeys')));
    await assertSucceeds(getDocs(collection(staff('manager'), 'subscriptionKeys')));
  });

  it('refuses an unauthenticated read', async () => {
    await assertFails(getDoc(doc(anon(), 'subscriptionKeys', HASH_A)));
  });
});

describe('activating a key', () => {
  beforeEach(async () => {
    await seed('config', 'app', {
      offlineGraceMinutes: 1440,
      keyDurationDays: 30,
      maxInstallationRotations: 2,
      staleSessionMinutes: 10,
      minAppVersion: '0.0.0',
    });
    await seed('subscriptionKeys', HASH_A, keyDoc());
  });

  /** The exact shape of the client transaction, so a rules change breaks here, not on a phone. */
  const activateIn = async (
    db: ReturnType<typeof alice>,
    uid: string,
    keyId: string,
    installationId: string,
    now = Date.now(),
  ) =>
    runTransaction(db, async (tx: Transaction) => {
      const key = await tx.get(doc(db, 'subscriptionKeys', keyId));
      const user = await tx.get(doc(db, 'users', uid));
      const durationDays = key.data()!.durationDays as number;
      // Mirrors src/firebase/subscriptions/api.ts: durationMs is authoritative and
      // durationDays is only what legacy key documents carry.
      const durationMs = (key.data()!.durationMs as number | undefined) ?? durationDays * DAY;
      tx.set(
        doc(db, 'subscriptionKeys', keyId),
        { status: 'ACTIVE', uid, installationId, activatedAt: now, expiresAt: now + durationMs },
        { merge: true },
      );
      const fields = activationFields(uid, keyId, installationId, now, durationMs);
      if (user.exists()) {
        tx.update(doc(db, 'users', uid), {
          uid: fields.uid,
          status: fields.status,
          subscriptionId: fields.subscriptionId,
          installationId: fields.installationId,
          activatedAt: fields.activatedAt,
          expiresAt: fields.expiresAt,
          lastLoginAt: fields.lastLoginAt,
          lastActiveAt: fields.lastActiveAt,
          appVersion: fields.appVersion,
          installationRotations: 0,
        });
      } else {
        tx.set(doc(db, 'users', uid), fields);
      }
      tx.set(
        doc(db, 'devices', `${uid}__${installationId}`),
        {
          uid,
          installationId,
          deviceModel: 'Pixel 7',
          appVersion: '0.1.0',
          activatedAt: now,
          rotatedAt: null,
        },
        { merge: true },
      );
    });

  it('binds an unused key and creates the subscriber’s own document', async () => {
    await activateIn(alice(), ALICE, HASH_A, 'inst-alice1');
    const key = await readAsAdmin(`subscriptionKeys/${HASH_A}`);
    expect(key.status).toBe('ACTIVE');
    expect(key.uid).toBe(ALICE);
    // The admin-owned fields survived a merge write.
    expect(key.createdBy).toBe('owner@example.com');
    const user = await readAsAdmin(`users/${ALICE}`);
    expect(user.subscriptionId).toBe(HASH_A);
  });

  // Same race as the mint: activatedAt is the phone's clock, request.time is the server's,
  // and a fast stream can commit the transaction before the server reaches that instant.
  it('activates when the device clock runs slightly ahead of the server', async () => {
    await activateIn(alice(), ALICE, HASH_A, 'inst-alice1', Date.now() + 60_000);
    const key = await readAsAdmin(`subscriptionKeys/${HASH_A}`);
    expect(key.status).toBe('ACTIVE');
  });

  it('activates onto a staff record that was made by hand in the console', async () => {
    // Staff accounts are seeded as a four-field record (createdAt/status/role/email) and
    // carry none of the subscriber fields. If the activation branch only accepts a document
    // that already looks like a subscriber, an admin's own phone cannot subscribe with a key
    // and the refusal arrives as an opaque "activation failed".
    await seed('users', ALICE, {
      createdAt: Date.now() - DAY,
      status: 'active',
      role: 'admin',
      email: ALICE_EMAIL,
    });

    await activateIn(alice(), ALICE, HASH_A, 'inst-alice1');

    const user = await readAsAdmin(`users/${ALICE}`);
    expect(user.subscriptionId).toBe(HASH_A);
    expect(user.installationId).toBe('inst-alice1');
    // Hand-made fields are not the caller's to overwrite, and the role stays where it was.
    expect(user.role).toBe('admin');
  });

  it('refuses a second activation of the same key by another account', async () => {
    await seed('subscriptionKeys', HASH_A, keyDoc({ status: 'ACTIVE', uid: ALICE }));
    await expect(activateIn(bob(), BOB, HASH_A, 'inst-bob02')).rejects.toThrow();
  });

  it('refuses more time than the key grants', async () => {
    await expect(
      runTransaction(alice(), async (tx: Transaction) => {
        const key = await tx.get(doc(alice(), 'subscriptionKeys', HASH_A));
        const now = Date.now();
        tx.set(
          doc(alice(), 'subscriptionKeys', HASH_A),
          {
            status: 'ACTIVE',
            uid: ALICE,
            installationId: 'inst-alice1',
            activatedAt: now,
            // One day beyond durationDays — the arithmetic the old callable performed.
            expiresAt: now + (key.data()!.durationDays as number + 1) * DAY,
          },
          { merge: true },
        );
      }),
    ).rejects.toThrow();
  });

  // The expiry has to be built from durationMs now that a term can be shorter than a day.
  it('binds a 90-minute key to exactly 90 minutes', async () => {
    const minutes = 90 * 60 * 1000;
    await seed('subscriptionKeys', HASH_A, keyDoc({ durationDays: 1, durationMs: minutes }));
    const now = Date.now();
    await activateIn(alice(), ALICE, HASH_A, 'inst-alice1', now);
    const key = await readAsAdmin(`subscriptionKeys/${HASH_A}`);
    expect(key.status).toBe('ACTIVE');
    expect(key.expiresAt).toBe(now + minutes);
    // Boundary for the create cap: the honest client writes the identical expiry to both
    // documents, so equality has to be accepted, not just refused-from-above.
    const user = await readAsAdmin(`users/${ALICE}`);
    expect(user.expiresAt).toBe(now + minutes);
  });

  // The four-minute case is the one that used to be refused at the door, so the expiry it
  // produces is checked here as well: minutes, not days, and no rounding up to a day.
  it('binds a four-minute key to exactly four minutes', async () => {
    const ms = 4 * 60 * 1000;
    await seed('subscriptionKeys', HASH_A, keyDoc({ durationDays: 1, durationMs: ms }));
    const now = Date.now();
    await activateIn(alice(), ALICE, HASH_A, 'inst-alice1', now);
    const key = await readAsAdmin(`subscriptionKeys/${HASH_A}`);
    expect(key.expiresAt).toBe(now + ms);
  });

  it('refuses a sub-day key activated as if it were a full day', async () => {    await seed('subscriptionKeys', HASH_A, keyDoc({ durationDays: 1, durationMs: 90 * 60 * 1000 }));
    await expect(
      runTransaction(alice(), async (tx: Transaction) => {
        const now = Date.now();
        tx.set(
          doc(alice(), 'subscriptionKeys', HASH_A),
          { status: 'ACTIVE', uid: ALICE, installationId: 'inst-alice1', activatedAt: now, expiresAt: now + DAY },
          { merge: true },
        );
      }),
    ).rejects.toThrow();
  });

  // Keys minted before durationMs existed carry only the day count; the rule falls back to it
  // rather than refusing, so existing stock stays activatable across the deploy.
  it('still activates a legacy key that carries only durationDays', async () => {
    await seed('subscriptionKeys', HASH_A, { keyHash: HASH_A, status: 'UNUSED', durationDays: 30, createdAt: Date.now() - DAY, createdBy: 'owner@example.com' });
    const now = Date.now();
    await activateIn(alice(), ALICE, HASH_A, 'inst-alice1', now);
    const key = await readAsAdmin(`subscriptionKeys/${HASH_A}`);
    expect(key.status).toBe('ACTIVE');
    expect(key.expiresAt).toBe(now + 30 * DAY);
  });

  it('refuses an activation timestamp that is not this write', async () => {
    // request.time is the only clock a rules file can trust; without this bound a device
    // could back-date an activation and stretch a 30-day key across a decade.
    await expect(activateIn(alice(), ALICE, HASH_A, 'inst-alice1', Date.now() - 60 * DAY)).rejects.toThrow();
  });

  // The update branch has capped the user document's expiry against the key from the start.
  // The create branch only asked that it fall after activatedAt, so the very first
  // activation on a fresh account was the one write a modified client could use to state any
  // term it liked — and the ceiling would then apply only to later updates, never undoing it.
  it('refuses a first activation that grants itself more than the key', async () => {
    const db = alice();
    await expect(
      runTransaction(db, async (tx: Transaction) => {
        const now = Date.now();
        // Both documents have to be read before they are written, or the client rejects the
        // transaction on its own rules and the test passes without the rules ever speaking.
        await tx.get(doc(db, 'subscriptionKeys', HASH_A));
        await tx.get(doc(db, 'users', ALICE));
        // The key is written honestly, so this is not the crude forgery the test above
        // refuses — only the user document is a lie.
        tx.set(
          doc(db, 'subscriptionKeys', HASH_A),
          {
            status: 'ACTIVE',
            uid: ALICE,
            installationId: 'inst-alice1',
            activatedAt: now,
            expiresAt: now + 30 * DAY,
          },
          { merge: true },
        );
        tx.set(
          doc(db, 'users', ALICE),
          activationFields(ALICE, HASH_A, 'inst-alice1', now, 3650 * DAY),
        );
      }),
    ).rejects.toThrow();
  });

  // Rounding a sub-day term up to its whole-day ceiling is what the client did before
  // durationMs existed, and it is still the shape a stale build produces. The cap has to
  // refuse it on the user document too, not merely on the key.
  it('refuses a 90-minute key whose user document rounds up to a full day', async () => {
    const minutes = 90 * 60 * 1000;
    await seed('subscriptionKeys', HASH_A, keyDoc({ durationDays: 1, durationMs: minutes }));
    const db = alice();
    await expect(
      runTransaction(db, async (tx: Transaction) => {
        const now = Date.now();
        await tx.get(doc(db, 'subscriptionKeys', HASH_A));
        await tx.get(doc(db, 'users', ALICE));
        tx.set(
          doc(db, 'subscriptionKeys', HASH_A),
          {
            status: 'ACTIVE',
            uid: ALICE,
            installationId: 'inst-alice1',
            activatedAt: now,
            expiresAt: now + minutes,
          },
          { merge: true },
        );
        tx.set(doc(db, 'users', ALICE), activationFields(ALICE, HASH_A, 'inst-alice1', now, DAY));
      }),
    ).rejects.toThrow();
  });

  it('refuses a user document created under somebody else’s email', async () => {
    await expect(
      setDoc(doc(alice(), 'users', ALICE), {
        ...activationFields(ALICE, HASH_A, 'inst-alice1'),
        email: 'nobody@example.com',
      }),
    ).rejects.toThrow();
  });

  it('refuses a subscriptionId that points at a key not bound to the caller', async () => {
    await seed('users', ALICE, { uid: ALICE, email: ALICE_EMAIL, status: 'active', installationRotations: 0 });
    await assertFails(
      updateDoc(doc(alice(), 'users', ALICE), { subscriptionId: HASH_B, status: 'active' }),
    );
    await assertFails(updateDoc(doc(alice(), 'users', ALICE), { expiresAt: Date.now() + 999 * DAY }));
  });

  it('refuses a client that tries to grant itself a staff role', async () => {
    await seed('users', ALICE, { uid: ALICE, email: ALICE_EMAIL, status: 'active', installationRotations: 0 });
    await assertFails(updateDoc(doc(alice(), 'users', ALICE), { role: 'admin' }));
    await assertFails(updateDoc(doc(alice(), 'users', ALICE), { admin: true }));
    await assertFails(updateDoc(doc(alice(), 'users', ALICE), { uid: BOB }));
  });

  it('still allows the presence heartbeat and benign telemetry fields without touching entitlements', async () => {
    await seed('users', ALICE, { uid: ALICE, email: ALICE_EMAIL, status: 'active', installationRotations: 0 });
    await assertSucceeds(updateDoc(doc(alice(), 'users', ALICE), { lastActiveAt: Date.now() }));
    await assertSucceeds(
      updateDoc(doc(alice(), 'users', ALICE), {
        lastActiveAt: Date.now() + 1000,
        appVersion: '2.3.13',
      }),
    );
    await assertFails(
      updateDoc(doc(alice(), 'users', ALICE), {
        lastActiveAt: Date.now(),
        expiresAt: Date.now() + 999 * DAY,
      }),
    );
  });
});

describe('installation rotation ceiling', () => {
  const bound = () => ({
    uid: ALICE,
    email: ALICE_EMAIL,
    status: 'active',
    subscriptionId: HASH_A,
    installationId: 'inst-alice1',
    activatedAt: Date.now(),
    expiresAt: Date.now() + 30 * DAY,
    lastActiveAt: Date.now(),
    appVersion: '0.1.0',
    installationRotations: 1,
  });

  beforeEach(async () => {
    await seed('config', 'app', {
      maxInstallationRotations: 2,
      keyDurationDays: 30,
      offlineGraceMinutes: 1440,
    });
    await seed('subscriptionKeys', HASH_A, keyDoc({ status: 'ACTIVE', uid: ALICE }));
    await seed('users', ALICE, bound());
  });

  it('allows a heartbeat that spends nothing', async () => {
    await assertSucceeds(updateDoc(doc(alice(), 'users', ALICE), { lastActiveAt: Date.now() + 1000 }));
  });

  it('refuses a counter that goes backwards or skips ahead', async () => {
    await assertFails(updateDoc(doc(alice(), 'users', ALICE), { installationRotations: 0 }));
    await assertFails(updateDoc(doc(alice(), 'users', ALICE), { installationRotations: 9 }));
  });

  it('refuses a new installation without spending a rotation', async () => {
    await assertFails(updateDoc(doc(alice(), 'users', ALICE), { installationId: 'brand-new-device' }));
  });

  it('refuses the rotation once the configured ceiling is spent', async () => {
    await assertFails(
      updateDoc(doc(alice(), 'users', ALICE), {
        installationId: 'brand-new-device',
        installationRotations: 2,
      }),
    );
  });

  it('allows one more rotation while the budget lasts', async () => {
    await seed('users', ALICE, { ...bound(), installationRotations: 0 });
    await seed('subscriptionKeys', HASH_B, keyDoc({
      keyHash: HASH_B,
      status: 'ACTIVE',
      uid: ALICE,
      expiresAt: Date.now() + 30 * DAY,
    }));
    await assertSucceeds(
      updateDoc(doc(alice(), 'users', ALICE), {
        installationId: 'brand-new-device',
        subscriptionId: HASH_B,
        installationRotations: 1,
      }),
    );
  });

  it('lets staff reset the binding, which is the support path around the ceiling', async () => {
    await assertSucceeds(updateDoc(doc(staff('manager'), 'users', ALICE), { installationId: 'reset' }));
    await assertSucceeds(updateDoc(doc(staff('admin'), 'users', ALICE), { status: 'suspended' }));
  });

  it('refuses a support-role write of anything at all', async () => {
    await assertFails(updateDoc(doc(staff('support'), 'users', ALICE), { status: 'disabled' }));
    await assertFails(updateDoc(doc(staff('support'), 'users', ALICE), { installationId: 'reset' }));
  });
});

describe('devices', () => {
  beforeEach(async () => {
    await seed('devices', `${ALICE}__inst-alice1`, {
      uid: ALICE,
      installationId: 'inst-alice1',
      deviceModel: 'Pixel 7',
      appVersion: '0.1.0',
      activatedAt: Date.now() - DAY,
      rotatedAt: null,
    });
  });

  it('lets the owner read their own history and nobody else’s', async () => {
    await assertSucceeds(getDoc(doc(alice(), 'devices', `${ALICE}__inst-alice1`)));
    await assertFails(getDoc(doc(bob(), 'devices', `${ALICE}__inst-alice1`)));
    await assertSucceeds(getDoc(doc(staff('support'), 'devices', `${ALICE}__inst-alice1`)));
  });

  it('lets an owner mark a previous installation rotated and nothing more', async () => {
    await assertSucceeds(updateDoc(doc(alice(), 'devices', `${ALICE}__inst-alice1`), { rotatedAt: Date.now() }));
    await assertFails(updateDoc(doc(alice(), 'devices', `${ALICE}__inst-alice1`), { deviceModel: 'Fake Pro' }));
    await assertFails(deleteDoc(doc(alice(), 'devices', `${ALICE}__inst-alice1`)));
  });

  it('refuses a device record written under another uid', async () => {
    await assertFails(
      setDoc(doc(alice(), 'devices', `${BOB}__inst-9`), {
        uid: BOB,
        installationId: 'inst-other9',
        deviceModel: 'Pixel 7',
        appVersion: '0.1.0',
        activatedAt: Date.now(),
        rotatedAt: null,
      }),
    );
  });
});

describe('daily rollups', () => {
  it('lets a subscriber record their own day, bounded', async () => {
    await assertSucceeds(
      setDoc(doc(alice(), 'userDailyStats', `${ALICE}__19800`), {
        uid: ALICE,
        dateEpochDay: 19800,
        watchMs: 45 * 60_000,
        sessions: 1,
      }),
    );
    await assertSucceeds(
      updateDoc(doc(alice(), 'userDailyStats', `${ALICE}__19800`), { watchMs: 90 * 60_000, sessions: 2 }),
    );
  });

  it('refuses a day that watched more than it has been awake', async () => {
    await seed('userDailyStats', `${ALICE}__19800`, {
      uid: ALICE,
      dateEpochDay: 19800,
      watchMs: 1000,
      sessions: 1,
    });
    await assertFails(updateDoc(doc(alice(), 'userDailyStats', `${ALICE}__19800`), { watchMs: 9 * DAY }));
    await assertFails(updateDoc(doc(alice(), 'userDailyStats', `${ALICE}__19800`), { watchMs: 500 }));
  });

  it('refuses to write somebody else’s totals', async () => {
    await assertFails(
      setDoc(doc(bob(), 'userDailyStats', `${ALICE}__19800`), {
        uid: ALICE,
        dateEpochDay: 19800,
        watchMs: 1000,
        sessions: 1,
      }),
    );
  });

  it('keeps content rollups out of every client’s hands', async () => {
    await seed('contentStats', 'tmdb:603', { totalWatchMs: 10 });
    await assertSucceeds(getDoc(doc(staff('manager'), 'contentStats', 'tmdb:603')));
    await assertFails(getDoc(doc(alice(), 'contentStats', 'tmdb:603')));
    await assertFails(setDoc(doc(alice(), 'contentStats', 'tmdb:603'), { totalWatchMs: 9e15 }));
    await assertFails(setDoc(doc(staff('admin'), 'contentStats', 'tmdb:603'), { totalWatchMs: 9e15 }));
  });
});

describe('staff operations, config and audit', () => {
  beforeEach(async () => {
    await seed('config', 'app', {
      offlineGraceMinutes: 1440,
      keyDurationDays: 30,
      maxInstallationRotations: 2,
      staleSessionMinutes: 10,
      minAppVersion: '0.1.0',
    });
    await seed('subscriptionKeys', HASH_A, keyDoc({ status: 'ACTIVE', uid: ALICE, expiresAt: Date.now() + 30 * DAY }));
  });

  it('lets staff revoke and expire, but not rewrite the terms of a key', async () => {
    await assertSucceeds(updateDoc(doc(staff('manager'), 'subscriptionKeys', HASH_A), { status: 'REVOKED' }));
    await assertSucceeds(updateDoc(doc(staff('admin'), 'subscriptionKeys', HASH_A), { status: 'EXPIRED' }));
    await assertFails(updateDoc(doc(staff('admin'), 'subscriptionKeys', HASH_A), { durationDays: 3650 }));
    await assertFails(updateDoc(doc(staff('admin'), 'subscriptionKeys', HASH_A), { keyHash: HASH_B }));
    await assertFails(updateDoc(doc(staff('admin'), 'subscriptionKeys', HASH_A), { status: 'NOT_A_STATUS' }));
    await assertFails(deleteDoc(doc(staff('admin'), 'subscriptionKeys', HASH_A)));
  });

  it('refuses a subscriber touching a key they are not activating', async () => {
    await assertFails(updateDoc(doc(alice(), 'subscriptionKeys', HASH_A), { status: 'UNUSED' }));
    await assertFails(updateDoc(doc(alice(), 'subscriptionKeys', HASH_A), { expiresAt: Date.now() + 999 * DAY }));
  });

  it('reserves config for admins and keeps it readable for subscribers', async () => {
    await assertSucceeds(getDoc(doc(alice(), 'config', 'app')));
    await assertSucceeds(
      updateDoc(doc(staff('admin'), 'config', 'app'), { offlineGraceMinutes: 60, keyDurationDays: 30, maxInstallationRotations: 2 }),
    );
    await assertFails(updateDoc(doc(staff('manager'), 'config', 'app'), { offlineGraceMinutes: 1 }));
    await assertFails(updateDoc(doc(alice(), 'config', 'app'), { offlineGraceMinutes: 99999 }));
    await assertFails(
      updateDoc(doc(staff('admin'), 'config', 'app'), { offlineGraceMinutes: 999999, keyDurationDays: 30, maxInstallationRotations: 2 }),
    );
  });

  it('accepts staff audit entries and refuses forged or edited ones', async () => {
    await assertSucceeds(
      setDoc(doc(staff('admin'), 'adminAudit', 'audit-1'), {
        actor: 'admin@example.com',
        action: 'key.revoke',
        targetType: 'key',
        targetId: HASH_A,
        timestamp: Date.now(),
      }),
    );
    await assertFails(
      setDoc(doc(staff('manager'), 'adminAudit', 'audit-2'), {
        actor: 'somebody-else@example.com',
        action: 'key.revoke',
        targetType: 'key',
        targetId: HASH_A,
        timestamp: Date.now(),
      }),
    );
    await assertFails(setDoc(doc(alice(), 'adminAudit', 'audit-3'), { action: 'forged' }));
  });

  it('refuses an unauthenticated staff read', async () => {
    await assertFails(getDocs(collection(anon(), 'users')));
    await assertFails(getDocs(collection(anon(), 'adminAudit')));
  });
});

describe('release policy', () => {
  const GOOD = {
    minimumSupportedVersion: '2.0.0',
    latestVersion: '2.3.0',
    apkUrl: 'https://github.com/mir-majid01/StreamZ/releases/download/v2.3.0/app-release.apk',
    apkSha256: HASH_A,
    signingCertSha256: HASH_B,
    releaseNotes: 'Playback fixes',
    apkSizeBytes: 43_565_205,
  };

  it('lets an unsigned-in device read the one policy document', async () => {
    // A mandatory update has to be enforceable before sign-in, and nothing else
    // in this collection is public.
    await seed('releasePolicy', 'latest', GOOD);
    await assertSucceeds(getDoc(doc(anon(), 'releasePolicy', 'latest')));
  });

  it('keeps every other document in that collection unreachable', async () => {
    await seed('releasePolicy', 'latest', GOOD);
    await seed('releasePolicy', 'draft', GOOD);
    await assertFails(getDoc(doc(anon(), 'releasePolicy', 'draft')));
    await assertFails(getDoc(doc(alice(), 'releasePolicy', 'draft')));
    await assertFails(getDocs(collection(anon(), 'releasePolicy')));
  });

  it('does not make the rest of the database public as a side effect', async () => {
    await seed('config', 'app', {
      offlineGraceMinutes: 1440,
      keyDurationDays: 30,
      maxInstallationRotations: 2,
    });
    await assertFails(getDoc(doc(anon(), 'config', 'app')));
    await assertFails(getDoc(doc(anon(), 'users', ALICE)));
  });

  it('accepts a well-formed policy from an admin', async () => {
    await assertSucceeds(setDoc(doc(staff('admin'), 'releasePolicy', 'latest'), GOOD));
  });

  it('refuses a policy that could not survive a verified install', async () => {
    const bad = [
      { apkUrl: 'http://github.com/example/app-release.apk' },
      { apkSha256: '' },
      { apkSha256: 'not-hex-at-all' },
      { apkSha256: 'a'.repeat(63) },
      // Upper case would be normalised by the client, so the write demands the
      // canonical form instead of letting two spellings of one digest coexist.
      { apkSha256: 'A'.repeat(64) },
      { signingCertSha256: 'zz' },
      { minimumSupportedVersion: 'v2.0.0' },
      { latestVersion: '2.3' },
      { apkSizeBytes: '43565205' },
      { apkSizeBytes: 0 },
      { releaseNotes: 42 },
    ];
    for (const over of bad) {
      await assertFails(setDoc(doc(staff('admin'), 'releasePolicy', 'latest'), { ...GOOD, ...over }));
    }
  });

  it('refuses a write missing any required field', async () => {
    for (const field of Object.keys(GOOD)) {
      const partial = { ...GOOD } as Record<string, unknown>;
      delete partial[field];
      await assertFails(setDoc(doc(staff('admin'), 'releasePolicy', 'latest'), partial));
    }
  });

  it('refuses everyone who is not an admin, including other staff', async () => {
    await assertFails(setDoc(doc(staff('manager'), 'releasePolicy', 'latest'), GOOD));
    await assertFails(setDoc(doc(staff('support'), 'releasePolicy', 'latest'), GOOD));
    await assertFails(setDoc(doc(alice(), 'releasePolicy', 'latest'), GOOD));
    await assertFails(setDoc(doc(anon(), 'releasePolicy', 'latest'), GOOD));
    await assertFails(updateDoc(doc(alice(), 'releasePolicy', 'latest'), { latestVersion: '9.9.9' }));
  });

  it('lets only an admin withdraw a release', async () => {
    await seed('releasePolicy', 'latest', GOOD);
    await assertFails(deleteDoc(doc(alice(), 'releasePolicy', 'latest')));
    await assertFails(deleteDoc(doc(staff('manager'), 'releasePolicy', 'latest')));
    await assertSucceeds(deleteDoc(doc(staff('admin'), 'releasePolicy', 'latest')));
  });
});

describe('watch sessions', () => {
  it('accepts an open session owned by the caller', async () => {
    await assertSucceeds(setDoc(doc(alice(), 'watchSessions', SESSION), sessionDoc()));
  });

  it('refuses a session attributed to someone else', async () => {
    await assertFails(
      setDoc(doc(alice(), 'watchSessions', `${BOB}__1`), sessionDoc({ uid: BOB, sessionId: `${BOB}__1` })),
    );
    await assertFails(setDoc(doc(bob(), 'watchSessions', SESSION), sessionDoc({ uid: BOB })));
  });

  it('refuses a document created already finalized, or with a mismatched id', async () => {
    await assertFails(setDoc(doc(alice(), 'watchSessions', SESSION), sessionDoc({ state: 'finalized' })));
    await assertFails(setDoc(doc(alice(), 'watchSessions', 'other-id'), sessionDoc({ sessionId: 'mismatch' })));
  });

  it('refuses an impossible watch duration', async () => {
    await assertFails(setDoc(doc(alice(), 'watchSessions', SESSION), sessionDoc({ watchDurationMs: 9_999_999 })));
  });

  it('allows progress and the one-way finalize transition', async () => {
    await seed('watchSessions', SESSION, sessionDoc());
    await assertSucceeds(
      updateDoc(doc(alice(), 'watchSessions', SESSION), { watchDurationMs: 5_000, positionMs: 5_000, updatedAt: 2 }),
    );
    await assertSucceeds(
      updateDoc(doc(alice(), 'watchSessions', SESSION), { state: 'finalized', endedAt: 3, completed: true }),
    );
  });

  it('makes a finalized session immutable, including against re-opening', async () => {
    await seed('watchSessions', SESSION, sessionDoc({ state: 'finalized', watchDurationMs: 30_000 }));
    await assertFails(updateDoc(doc(alice(), 'watchSessions', SESSION), { watchDurationMs: 1 }));
    await assertFails(updateDoc(doc(alice(), 'watchSessions', SESSION), { state: 'open' }));
    await assertFails(updateDoc(doc(alice(), 'watchSessions', SESSION), { completed: false }));
    await assertFails(deleteDoc(doc(alice(), 'watchSessions', SESSION)));
  });

  it('isolates sessions between users and opens them to staff', async () => {
    await seed('watchSessions', SESSION, sessionDoc());
    await assertFails(getDoc(doc(bob(), 'watchSessions', SESSION)));
    await assertFails(updateDoc(doc(bob(), 'watchSessions', SESSION), { watchDurationMs: 10 }));
    await assertSucceeds(getDoc(doc(staff('support'), 'watchSessions', SESSION)));
  });
});

describe('VIP 18+ keys, user binding and catalog config', () => {
  const VIP_HASH = 'e'.repeat(64);
  const VIP_HASH_2 = 'c'.repeat(64);

  const vipKeyDoc = (over: Record<string, unknown> = {}) => ({
    keyHash: VIP_HASH,
    status: 'UNUSED',
    durationDays: 30,
    durationMs: 30 * DAY,
    createdAt: Date.now() - DAY,
    createdBy: 'admin@example.com',
    batchLabel: 'vip-batch-1',
    ...over,
  });

  const activeUser = (over: Record<string, unknown> = {}) => ({
    uid: ALICE,
    email: ALICE_EMAIL,
    status: 'active',
    subscriptionId: HASH_A,
    installationId: 'inst-alice1',
    activatedAt: Date.now() - DAY,
    expiresAt: Date.now() + 29 * DAY,
    lastLoginAt: Date.now(),
    lastActiveAt: Date.now(),
    appVersion: '2.1.5',
    installationRotations: 0,
    createdAt: Date.now() - DAY,
    ...over,
  });

  const catalogDoc = (over: Record<string, unknown> = {}) => ({
    enabled: true,
    playlistUrl: 'https://example.com/vip/catalog.m3u8',
    title: 'VIP 18+ Catalog',
    updatedAt: Date.now(),
    updatedBy: 'admin@example.com',
    ...over,
  });

  describe('vipKeys minting, reading and admin lifecycle', () => {
    it('lets only admins create and delete vipKeys with valid hash and UNUSED state', async () => {
      await assertSucceeds(setDoc(doc(staff('admin'), 'vipKeys', VIP_HASH), vipKeyDoc()));
      await assertSucceeds(
        setDoc(doc(staff('admin'), 'vipKeys', VIP_HASH_2), {
          keyHash: VIP_HASH_2,
          status: 'UNUSED',
          durationDays: 7,
          createdAt: Date.now() + 60_000,
          createdBy: 'admin@example.com',
          uid: null,
          installationId: null,
          activatedAt: null,
          expiresAt: null,
        }),
      );

      for (const db of [alice(), bob(), staff('manager'), staff('support'), anon()]) {
        await assertFails(
          setDoc(doc(db, 'vipKeys', HASH_B), vipKeyDoc({ keyHash: HASH_B })),
        );
      }

      await assertFails(deleteDoc(doc(staff('manager'), 'vipKeys', VIP_HASH)));
      await assertFails(deleteDoc(doc(staff('support'), 'vipKeys', VIP_HASH)));
      await assertFails(deleteDoc(doc(alice(), 'vipKeys', VIP_HASH)));
      await assertSucceeds(deleteDoc(doc(staff('admin'), 'vipKeys', VIP_HASH)));
    });

    it('refuses malformed or pre-bound vipKeys created even by an admin', async () => {
      await assertFails(
        setDoc(doc(staff('admin'), 'vipKeys', 'not-a-hash'), vipKeyDoc({ keyHash: 'not-a-hash' })),
      );
      await assertFails(
        setDoc(doc(staff('admin'), 'vipKeys', VIP_HASH_2), vipKeyDoc({ keyHash: VIP_HASH })),
      );
      await assertFails(
        setDoc(
          doc(staff('admin'), 'vipKeys', VIP_HASH),
          vipKeyDoc({ status: 'ACTIVE', uid: ALICE }),
        ),
      );
      await assertFails(
        setDoc(doc(staff('admin'), 'vipKeys', VIP_HASH), vipKeyDoc({ durationDays: 0 })),
      );
      await assertFails(
        setDoc(
          doc(staff('admin'), 'vipKeys', VIP_HASH),
          vipKeyDoc({ durationDays: 30, durationMs: 90 * 60_000 }),
        ),
      );
      await assertFails(
        setDoc(
          doc(staff('admin'), 'vipKeys', VIP_HASH),
          vipKeyDoc({ createdAt: Date.now() + 3_600_000 }),
        ),
      );
      await assertFails(
        setDoc(
          doc(staff('admin'), 'vipKeys', VIP_HASH),
          vipKeyDoc({ batchLabel: 'x'.repeat(129) }),
        ),
      );
      await assertFails(
        setDoc(
          doc(staff('admin'), 'vipKeys', VIP_HASH),
          vipKeyDoc({ extraField: 'malicious' }),
        ),
      );
    });

    it('lets signed-in users get by hash while restricting list to staff', async () => {
      await seed('vipKeys', VIP_HASH, vipKeyDoc());
      await assertSucceeds(getDoc(doc(alice(), 'vipKeys', VIP_HASH)));
      await assertSucceeds(getDoc(doc(bob(), 'vipKeys', 'f'.repeat(64))));
      await assertFails(getDoc(doc(anon(), 'vipKeys', VIP_HASH)));

      await assertFails(getDocs(collection(alice(), 'vipKeys')));
      await assertFails(getDocs(collection(anon(), 'vipKeys')));
      await assertSucceeds(getDocs(collection(staff('support'), 'vipKeys')));
      await assertSucceeds(getDocs(collection(staff('manager'), 'vipKeys')));
      await assertSucceeds(getDocs(collection(staff('admin'), 'vipKeys')));
    });

    it('lets admins revoke, expire, extend or set lifetime on vipKeys while blocking non-admins', async () => {
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: Date.now() - DAY,
          expiresAt: Date.now() + 29 * DAY,
        }),
      );

      await assertFails(updateDoc(doc(staff('manager'), 'vipKeys', VIP_HASH), { status: 'REVOKED' }));
      await assertFails(updateDoc(doc(staff('support'), 'vipKeys', VIP_HASH), { status: 'REVOKED' }));
      await assertFails(updateDoc(doc(staff('admin'), 'vipKeys', VIP_HASH), { durationDays: 365 }));
      await assertFails(updateDoc(doc(staff('admin'), 'vipKeys', VIP_HASH), { keyHash: HASH_B }));
      await assertFails(updateDoc(doc(staff('admin'), 'vipKeys', VIP_HASH), { status: 'BOGUS' }));

      await assertSucceeds(updateDoc(doc(staff('admin'), 'vipKeys', VIP_HASH), { expiresAt: null }));
      await assertSucceeds(updateDoc(doc(staff('admin'), 'vipKeys', VIP_HASH), { status: 'EXPIRED' }));
      await assertSucceeds(updateDoc(doc(staff('admin'), 'vipKeys', VIP_HASH), { status: 'REVOKED' }));
    });
  });

  describe('vipKeys activation and validation refresh', () => {
    const activateVip = async (
      db: ReturnType<typeof alice>,
      uid: string,
      keyId: string,
      installationId: string,
      now = Date.now(),
    ) =>
      runTransaction(db, async (tx: Transaction) => {
        const keySnap = await tx.get(doc(db, 'vipKeys', keyId));
        const keyData = keySnap.data()!;
        const durationMs =
          typeof keyData.durationMs === 'number'
            ? keyData.durationMs
            : (keyData.durationDays as number) * DAY;
        tx.set(
          doc(db, 'vipKeys', keyId),
          {
            status: 'ACTIVE',
            uid,
            installationId,
            activatedAt: now,
            expiresAt: now + durationMs,
            lastValidatedAt: now,
          },
          { merge: true },
        );
      });

    it('lets a non-suspended signed-in user activate an UNUSED VIP key and keeps admin fields intact', async () => {
      await seed('users', ALICE, activeUser());
      await seed('vipKeys', VIP_HASH, vipKeyDoc());

      const now = Date.now();
      await activateVip(alice(), ALICE, VIP_HASH, 'inst-alice1', now);

      const saved = await readAsAdmin(`vipKeys/${VIP_HASH}`);
      expect(saved.status).toBe('ACTIVE');
      expect(saved.uid).toBe(ALICE);
      expect(saved.installationId).toBe('inst-alice1');
      expect(saved.expiresAt).toBe(now + 30 * DAY);
      expect(saved.batchLabel).toBe('vip-batch-1');
      expect(saved.createdBy).toBe('admin@example.com');
    });

    it('falls back to durationDays * 86400000 when durationMs is absent or null, and honours sub-day durationMs', async () => {
      await seed('users', ALICE, activeUser());
      await seed('vipKeys', VIP_HASH, {
        keyHash: VIP_HASH,
        status: 'UNUSED',
        durationDays: 10,
        createdAt: Date.now() - DAY,
        createdBy: 'admin@example.com',
      });
      const now = Date.now();
      await activateVip(alice(), ALICE, VIP_HASH, 'inst-alice1', now);
      const legacy = await readAsAdmin(`vipKeys/${VIP_HASH}`);
      expect(legacy.expiresAt).toBe(now + 10 * DAY);

      const fourMin = 4 * 60_000;
      await seed('vipKeys', VIP_HASH_2, vipKeyDoc({
        keyHash: VIP_HASH_2,
        durationDays: 1,
        durationMs: fourMin,
      }));
      await activateVip(alice(), ALICE, VIP_HASH_2, 'inst-alice1', now);
      const subDay = await readAsAdmin(`vipKeys/${VIP_HASH_2}`);
      expect(subDay.expiresAt).toBe(now + fourMin);

      const nullMsHash = 'd'.repeat(64);
      await seed('vipKeys', nullMsHash, vipKeyDoc({
        keyHash: nullMsHash,
        durationDays: 5,
        durationMs: null,
      }));
      await activateVip(alice(), ALICE, nullMsHash, 'inst-alice1', now);
      const nullMs = await readAsAdmin(`vipKeys/${nullMsHash}`);
      expect(nullMs.expiresAt).toBe(now + 5 * DAY);
    });

    it('refuses suspended or disabled users from activating or refreshing a VIP key', async () => {
      await seed('vipKeys', VIP_HASH, vipKeyDoc());
      await seed('users', ALICE, activeUser({ status: 'suspended' }));
      await expect(activateVip(alice(), ALICE, VIP_HASH, 'inst-alice1')).rejects.toThrow();

      await seed('users', ALICE, activeUser({ status: 'disabled' }));
      await expect(activateVip(alice(), ALICE, VIP_HASH, 'inst-alice1')).rejects.toThrow();

      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: Date.now() - DAY,
          expiresAt: Date.now() + 29 * DAY,
        }),
      );
      await assertFails(
        updateDoc(doc(alice(), 'vipKeys', VIP_HASH), { lastValidatedAt: Date.now() }),
      );
    });

    it('blocks self-revoking, extending, clock spoofing, tampering with admin fields, or binding to another uid', async () => {
      await seed('users', ALICE, activeUser());
      await seed('vipKeys', VIP_HASH, vipKeyDoc());
      const now = Date.now();

      // Wrong uid
      await assertFails(
        setDoc(
          doc(alice(), 'vipKeys', VIP_HASH),
          {
            status: 'ACTIVE',
            uid: BOB,
            installationId: 'inst-alice1',
            activatedAt: now,
            expiresAt: now + 30 * DAY,
          },
          { merge: true },
        ),
      );

      // Extended expiresAt beyond durationMs
      await assertFails(
        setDoc(
          doc(alice(), 'vipKeys', VIP_HASH),
          {
            status: 'ACTIVE',
            uid: ALICE,
            installationId: 'inst-alice1',
            activatedAt: now,
            expiresAt: now + 31 * DAY,
          },
          { merge: true },
        ),
      );

      // Back-dated activatedAt
      await assertFails(
        setDoc(
          doc(alice(), 'vipKeys', VIP_HASH),
          {
            status: 'ACTIVE',
            uid: ALICE,
            installationId: 'inst-alice1',
            activatedAt: now - 10 * DAY,
            expiresAt: now - 10 * DAY + 30 * DAY,
          },
          { merge: true },
        ),
      );

      // Mutating admin-owned batchLabel during activation
      await assertFails(
        setDoc(
          doc(alice(), 'vipKeys', VIP_HASH),
          {
            status: 'ACTIVE',
            uid: ALICE,
            installationId: 'inst-alice1',
            activatedAt: now,
            expiresAt: now + 30 * DAY,
            batchLabel: 'tampered',
          },
          { merge: true },
        ),
      );

      // Short or oversized installationId
      await assertFails(
        setDoc(
          doc(alice(), 'vipKeys', VIP_HASH),
          {
            status: 'ACTIVE',
            uid: ALICE,
            installationId: 'short',
            activatedAt: now,
            expiresAt: now + 30 * DAY,
          },
          { merge: true },
        ),
      );
      await assertFails(
        setDoc(
          doc(alice(), 'vipKeys', VIP_HASH),
          {
            status: 'ACTIVE',
            uid: ALICE,
            installationId: 'i'.repeat(129),
            activatedAt: now,
            expiresAt: now + 30 * DAY,
          },
          { merge: true },
        ),
      );
    });

    it('allows idempotent lastValidatedAt refresh for owning (uid, installationId) and blocks abuse', async () => {
      await seed('users', ALICE, activeUser());
      const now = Date.now();
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: now + 29 * DAY,
          lastValidatedAt: now - 60_000,
        }),
      );

      await assertSucceeds(
        updateDoc(doc(alice(), 'vipKeys', VIP_HASH), { lastValidatedAt: now }),
      );
      // Idempotent merge write with identical uid + installationId + same timestamp
      await assertSucceeds(
        setDoc(
          doc(alice(), 'vipKeys', VIP_HASH),
          { uid: ALICE, installationId: 'inst-alice1', lastValidatedAt: now },
          { merge: true },
        ),
      );

      // Bob cannot refresh Alice's key
      await assertFails(
        updateDoc(doc(bob(), 'vipKeys', VIP_HASH), { lastValidatedAt: now }),
      );
      // Owning uid cannot rebind installationId or uid
      await assertFails(
        setDoc(
          doc(alice(), 'vipKeys', VIP_HASH),
          { uid: ALICE, installationId: 'inst-alice2', lastValidatedAt: now },
          { merge: true },
        ),
      );
      await assertFails(
        updateDoc(doc(alice(), 'vipKeys', VIP_HASH), { uid: BOB, lastValidatedAt: now }),
      );
      // Cannot self-revoke, reset, or extend
      await assertFails(
        updateDoc(doc(alice(), 'vipKeys', VIP_HASH), { status: 'REVOKED', lastValidatedAt: now }),
      );
      await assertFails(
        updateDoc(doc(alice(), 'vipKeys', VIP_HASH), { status: 'UNUSED', lastValidatedAt: now }),
      );
      await assertFails(
        updateDoc(doc(alice(), 'vipKeys', VIP_HASH), {
          expiresAt: now + 365 * DAY,
          lastValidatedAt: now,
        }),
      );
      // Out-of-window lastValidatedAt refused
      await assertFails(
        updateDoc(doc(alice(), 'vipKeys', VIP_HASH), { lastValidatedAt: now + 3_600_000 }),
      );

      // Revoked key cannot be refreshed
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'REVOKED',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: now + 29 * DAY,
        }),
      );
      await assertFails(
        updateDoc(doc(alice(), 'vipKeys', VIP_HASH), { lastValidatedAt: now }),
      );
    });
  });

  describe('users/{uid} VIP binding update branch', () => {
    it('commits atomic VIP key activation + user VIP binding transaction while preserving subscription state', async () => {
      await seed('users', ALICE, activeUser());
      await seed('vipKeys', VIP_HASH, vipKeyDoc());
      await seed('vipConfig', 'catalog', catalogDoc());

      const now = Date.now();
      const expectedExpiry = now + 30 * DAY;
      const db = alice();

      await assertSucceeds(
        runTransaction(db, async (tx: Transaction) => {
          const keySnap = await tx.get(doc(db, 'vipKeys', VIP_HASH));
          const userSnap = await tx.get(doc(db, 'users', ALICE));
          expect(userSnap.exists()).toBe(true);
          const durationMs = keySnap.data()!.durationMs as number;
          tx.set(
            doc(db, 'vipKeys', VIP_HASH),
            {
              status: 'ACTIVE',
              uid: ALICE,
              installationId: 'inst-alice1',
              activatedAt: now,
              expiresAt: now + durationMs,
              lastValidatedAt: now,
            },
            { merge: true },
          );
          tx.update(doc(db, 'users', ALICE), {
            vipKeyId: VIP_HASH,
            vipExpiresAt: now + durationMs,
          });
        }),
      );

      const userAfter = await readAsAdmin(`users/${ALICE}`);
      expect(userAfter.vipKeyId).toBe(VIP_HASH);
      expect(userAfter.vipExpiresAt).toBe(expectedExpiry);
      expect(userAfter.subscriptionId).toBe(HASH_A);
      // Telemetry heartbeat continues to work alongside VIP fields
      await assertSucceeds(updateDoc(doc(db, 'users', ALICE), { lastActiveAt: now + 5000 }));
      // Newly bound VIP holder can immediately read vipConfig/catalog while Bob cannot
      await assertSucceeds(getDoc(doc(db, 'vipConfig', 'catalog')));
      await assertFails(getDoc(doc(bob(), 'vipConfig', 'catalog')));
    });

    it('enforces active status, valid hash, key ownership/ACTIVE status, matching vipExpiresAt, and field isolation', async () => {
      const now = Date.now();
      await seed('users', ALICE, activeUser());
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: now + 29 * DAY,
        }),
      );
      await seed(
        'vipKeys',
        VIP_HASH_2,
        vipKeyDoc({
          keyHash: VIP_HASH_2,
          status: 'ACTIVE',
          uid: BOB,
          installationId: 'inst-bob001',
          activatedAt: now - DAY,
          expiresAt: now + 29 * DAY,
        }),
      );

      // Cannot bind Bob's key
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH_2,
          vipExpiresAt: now + 29 * DAY,
        }),
      );
      // Cannot bind non-existent key or non-hash string
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: 'f'.repeat(64),
          vipExpiresAt: now + 29 * DAY,
        }),
      );
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: 'not-a-hash',
          vipExpiresAt: now + 29 * DAY,
        }),
      );
      // Cannot inflate vipExpiresAt
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: now + 999 * DAY,
        }),
      );
      // Cannot omit vipExpiresAt
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), { vipKeyId: VIP_HASH }),
      );
      // Cannot piggyback role, status, or regular subscription fields
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: now + 29 * DAY,
          role: 'admin',
        }),
      );
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: now + 29 * DAY,
          expiresAt: now + 999 * DAY,
        }),
      );
      // Bob cannot update Alice's doc
      await assertFails(
        updateDoc(doc(bob(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: now + 29 * DAY,
        }),
      );
      // Suspended user cannot bind VIP key
      await seed('users', ALICE, activeUser({ status: 'suspended' }));
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: now + 29 * DAY,
        }),
      );

      // Restore active user and verify valid standalone bind succeeds (including null lifetime)
      await seed('users', ALICE, activeUser());
      await assertSucceeds(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: now + 29 * DAY,
        }),
      );
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: null,
        }),
      );
      await assertSucceeds(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: null,
        }),
      );
    });

    it('refuses binding an UNUSED or REVOKED VIP key onto users/{uid}', async () => {
      await seed('users', ALICE, activeUser());
      await seed('vipKeys', VIP_HASH, vipKeyDoc({ status: 'UNUSED' }));
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: Date.now() + 30 * DAY,
        }),
      );

      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'REVOKED',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: Date.now() - DAY,
          expiresAt: Date.now() + 29 * DAY,
        }),
      );
      await assertFails(
        updateDoc(doc(alice(), 'users', ALICE), {
          vipKeyId: VIP_HASH,
          vipExpiresAt: Date.now() + 29 * DAY,
        }),
      );
    });
  });

  describe('vipConfig/{docId}', () => {
    beforeEach(async () => {
      await seed('vipConfig', 'catalog', catalogDoc());
    });

    it('lets staff read and lets only active, non-expired VIP holders read', async () => {
      const now = Date.now();
      for (const role of ['admin', 'manager', 'support']) {
        await assertSucceeds(getDoc(doc(staff(role), 'vipConfig', 'catalog')));
      }

      // Unauthenticated and non-VIP active subscribers cannot read
      await assertFails(getDoc(doc(anon(), 'vipConfig', 'catalog')));
      await assertFails(getDoc(doc(bob(), 'vipConfig', 'catalog')));
      await seed('users', ALICE, activeUser());
      await assertFails(getDoc(doc(alice(), 'vipConfig', 'catalog')));

      // Active VIP holder with future expiry can read
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: now + 29 * DAY,
        }),
      );
      await seed('users', ALICE, activeUser({ vipKeyId: VIP_HASH, vipExpiresAt: now + 29 * DAY }));
      await assertSucceeds(getDoc(doc(alice(), 'vipConfig', 'catalog')));

      // Lifetime VIP key (expiresAt: null) can also read
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: null,
        }),
      );
      await assertSucceeds(getDoc(doc(alice(), 'vipConfig', 'catalog')));
    });

    it('denies vipConfig read when key is revoked, expired, owned by another user, or user is suspended', async () => {
      const now = Date.now();
      await seed('users', ALICE, activeUser({ vipKeyId: VIP_HASH, vipExpiresAt: now + DAY }));

      // Expired by timestamp while status still ACTIVE
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - 2 * DAY,
          expiresAt: now - 1000,
        }),
      );
      await assertFails(getDoc(doc(alice(), 'vipConfig', 'catalog')));

      // Revoked
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'REVOKED',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: now + DAY,
        }),
      );
      await assertFails(getDoc(doc(alice(), 'vipConfig', 'catalog')));

      // Owned by Bob
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: BOB,
          installationId: 'inst-bob001',
          activatedAt: now - DAY,
          expiresAt: now + DAY,
        }),
      );
      await assertFails(getDoc(doc(alice(), 'vipConfig', 'catalog')));

      // Suspended user with otherwise valid VIP key
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: now + DAY,
        }),
      );
      await seed(
        'users',
        ALICE,
        activeUser({ status: 'suspended', vipKeyId: VIP_HASH, vipExpiresAt: now + DAY }),
      );
      await assertFails(getDoc(doc(alice(), 'vipConfig', 'catalog')));
    });

    it('reserves vipConfig writes strictly to admins and enforces schema validation', async () => {
      const now = Date.now();
      await seed(
        'vipKeys',
        VIP_HASH,
        vipKeyDoc({
          status: 'ACTIVE',
          uid: ALICE,
          installationId: 'inst-alice1',
          activatedAt: now - DAY,
          expiresAt: now + DAY,
        }),
      );
      await seed('users', ALICE, activeUser({ vipKeyId: VIP_HASH, vipExpiresAt: now + DAY }));

      // Active VIP holder, manager, support, anon cannot write
      for (const db of [alice(), staff('manager'), staff('support'), anon()]) {
        await assertFails(setDoc(doc(db, 'vipConfig', 'catalog'), catalogDoc()));
        await assertFails(updateDoc(doc(db, 'vipConfig', 'catalog'), { enabled: false }));
        await assertFails(deleteDoc(doc(db, 'vipConfig', 'catalog')));
      }

      // Admin writes valid configs (enabled + disabled empty URL) and deletes
      await assertSucceeds(setDoc(doc(staff('admin'), 'vipConfig', 'catalog'), catalogDoc()));
      await assertSucceeds(
        updateDoc(doc(staff('admin'), 'vipConfig', 'catalog'), {
          enabled: false,
          playlistUrl: '',
          updatedAt: now + 1000,
        }),
      );

      // Invalid shapes refused even for admin
      await assertFails(
        setDoc(doc(staff('admin'), 'vipConfig', 'catalog'), catalogDoc({ enabled: 'yes' })),
      );
      await assertFails(
        setDoc(
          doc(staff('admin'), 'vipConfig', 'catalog'),
          catalogDoc({ playlistUrl: 'javascript:alert(1)' }),
        ),
      );
      await assertFails(
        setDoc(
          doc(staff('admin'), 'vipConfig', 'catalog'),
          catalogDoc({ title: 'x'.repeat(201) }),
        ),
      );
      await assertFails(
        setDoc(doc(staff('admin'), 'vipConfig', 'catalog'), catalogDoc({ extra: true })),
      );

      await assertSucceeds(deleteDoc(doc(staff('admin'), 'vipConfig', 'catalog')));
    });
  });
});

describe('collections outside the schema', () => {
  it('are unreachable from every client', async () => {
    await seed('serviceAccounts', 'sa-1', { note: 'should be unreachable' });
    await assertFails(getDoc(doc(alice(), 'serviceAccounts', 'sa-1')));
    await assertFails(setDoc(doc(alice(), 'serviceAccounts', 'sa-2'), { note: 'nope' }));
    await assertFails(setDoc(doc(anon(), 'users', BOB), { uid: BOB }));
  });
});
