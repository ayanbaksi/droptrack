// Ids, tokens, PINs and handoff codes.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'abcdefghijkmnopqrstuvwxyz23456789'; // no l, 0, 1 – easy to read aloud
// Map random bytes to `alphabet` with rejection sampling. Plain `byte % len` is biased
// unless len divides 256: with a 33- or 31-character alphabet the earliest characters come
// up ~14% more often than the last few. These are security tokens, so draw uniformly by
// discarding the few bytes at or above the largest whole multiple of len. `bytesFn` is
// injectable for tests and defaults to a CSPRNG.
export function randomString(n = 20, alphabet = ALPHABET, bytesFn = randomBytes) {
  const len = alphabet.length;
  const limit = 256 - (256 % len); // bytes at or above this would skew the distribution
  let s = '';
  while (s.length < n) {
    for (const b of bytesFn(n - s.length)) {
      if (b < limit && s.length < n) s += alphabet[b % len];
    }
  }
  return s;
}
export const newId = (prefix) => `${prefix}_${randomString(14)}`;
export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

/** Shop codes riders type: 6 characters, unambiguous. */
export const newShopCode = () => randomString(6, 'ABCDEFGHJKMNPQRSTUVWXYZ23456789');
export const newDispatcherKey = () => `dk_${randomString(28)}`;
export const newRiderToken = () => `rt_${randomString(32)}`;
export const newTrackToken = () => randomString(22);
export const newPin = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

/**
 * PINs are short, so they're stored as an HMAC under a server-side pepper (kept in the store)
 * rather than a bare hash; with the shop id mixed in, equal PINs at two shops differ too.
 */
export const pinHash = (pepper, shopId, pin) => createHmac('sha256', pepper).update(`${shopId}:${pin}`).digest('hex');

const WEAK_CODES = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '1212', '2580']);
export function newHandoffCode(rand = randomInt) {
  for (;;) {
    const c = String(rand(0, 10_000)).padStart(4, '0');
    if (!WEAK_CODES.has(c)) return c;
  }
}

export const MAX_HANDOFF_ATTEMPTS = 5;

/**
 * Checks a handoff code against an order. Returns { ok: true } or
 * { ok: false, error: 'wrong_code', attemptsLeft } / { ok: false, error: 'locked' }.
 * The caller persists `attempts`/`locked` from the result.
 */
export function checkHandoff(order, input, max = MAX_HANDOFF_ATTEMPTS) {
  if (order.handoffLocked || order.handoffAttempts >= max) return { ok: false, error: 'locked', attempts: order.handoffAttempts, locked: true };
  const given = Buffer.from(String(input ?? '').trim().padEnd(4).slice(0, 8));
  const want = Buffer.from(String(order.handoffCode).padEnd(4).slice(0, 8));
  const ok = given.length === want.length && timingSafeEqual(given, want);
  if (ok) return { ok: true, attempts: order.handoffAttempts, locked: false };
  const attempts = order.handoffAttempts + 1;
  const locked = attempts >= max;
  return locked ? { ok: false, error: 'locked', attempts, locked } : { ok: false, error: 'wrong_code', attempts, attemptsLeft: max - attempts, locked };
}
