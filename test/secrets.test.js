import test from 'node:test';
import assert from 'node:assert/strict';
import { randomString } from '../server/domain/secrets.js';

const ALPHABET = 'abcdefghijkmnopqrstuvwxyz23456789'; // 33 chars, same as the module default

test('randomString returns the requested length using only the alphabet', () => {
  const s = randomString(40);
  assert.equal(s.length, 40);
  assert.match(s, /^[abcdefghijkmnopqrstuvwxyz23456789]+$/);
});

test('randomString maps bytes uniformly (no modulo bias)', () => {
  const len = ALPHABET.length; // 33
  const limit = 256 - (256 % len); // 231: the largest whole multiple of 33 that fits in a byte
  // Feed every acceptable byte value exactly once; a uniform mapping lands on each symbol
  // the same number of times. Plain `byte % len` would favour the first 25 symbols.
  const queue = [Buffer.from(Array.from({ length: limit }, (_, i) => i))];
  const out = randomString(limit, ALPHABET, () => queue.shift());
  const counts = {};
  for (const ch of out) counts[ch] = (counts[ch] ?? 0) + 1;
  assert.equal(Object.keys(counts).length, len, 'every symbol is used');
  assert.ok(Object.values(counts).every((c) => c === limit / len), 'every symbol equally often');
});

test('randomString discards out-of-range bytes instead of folding them in', () => {
  const len = ALPHABET.length;
  const limit = 256 - (256 % len); // 231; bytes >= 231 are what biased the old `% len`
  // First draw is only rejectable bytes; the second supplies one good byte.
  const queue = [Buffer.from([limit, 255]), Buffer.from([0])];
  const out = randomString(1, ALPHABET, () => queue.shift() ?? Buffer.alloc(0));
  assert.equal(out, ALPHABET[0], 'byte 0 maps to the first symbol; 231 and 255 were discarded');
});
