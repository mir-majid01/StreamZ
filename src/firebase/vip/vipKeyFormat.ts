// Shares the unambiguous 31-character key alphabet (`ABCDEFGHJKMNPQRSTUVWXYZ23456789`,
// omitting `0/O` and `1/I/L`) with standard StreamZ subscription keys while keeping
// a separate `VIP-` display prefix.

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const GROUPS = 4;
const GROUP_LENGTH = 5;
const BODY_LENGTH = GROUPS * GROUP_LENGTH;
const VIP_PREFIX = 'VIP';

function inAlphabet(body: string): boolean {
  for (const ch of body) if (!ALPHABET.includes(ch)) return false;
  return true;
}

function stripVipPrefix(cleaned: string): string {
  if (cleaned.length === BODY_LENGTH) return cleaned;
  // `'I'` is absent from `ALPHABET`, so `'VIP'` can be stripped safely during typing.
  if (cleaned.startsWith(VIP_PREFIX) && cleaned.length - VIP_PREFIX.length <= BODY_LENGTH) {
    return cleaned.slice(VIP_PREFIX.length);
  }
  return cleaned;
}

export function normalizeVipKeyBody(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const body = stripVipPrefix(raw.toUpperCase().replace(/[^A-Z0-9]/g, ''));
  if (body.length !== BODY_LENGTH) return null;
  return inAlphabet(body) ? body : null;
}

export function canonicalVipPlaintext(raw: unknown): string | null {
  const body = normalizeVipKeyBody(raw);
  if (!body) return null;
  return groupVipBody(body);
}

export function formatVipKeyInput(raw: string): string {
  const cleaned = (raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = stripVipPrefix(cleaned).slice(0, BODY_LENGTH);
  if (!body) return '';
  return `VIP-${groupVipBody(body)}`;
}

export async function vipKeyDocId(
  rawKey: unknown,
  digest: (input: string) => Promise<string>,
): Promise<string | null> {
  const plaintext = canonicalVipPlaintext(rawKey);
  if (!plaintext) return null;
  const hex = (await digest(plaintext)).toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

function groupVipBody(body: string): string {
  return body.replace(/(.{5})/g, '$1-').replace(/-$/, '');
}
