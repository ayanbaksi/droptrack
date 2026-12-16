import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterFixes, validateFix } from '../server/domain/location.js';
import { createLocationThrottle } from '../shared/throttle.js';
import { offset } from '../shared/geo.js';

const home = { lat: 12.9, lng: 77.6 };
const now = 1_000_000_000;

test('a fix needs a real position, a sane accuracy and a time that is neither future nor stale', () => {
  assert.deepEqual(validateFix({ ...home, at: now }, { now }), { ok: true });
  assert.equal(validateFix({ lat: 91, lng: 0, at: now }, { now }).reason, 'invalid');
  assert.equal(validateFix({ lat: 'x', lng: 0, at: now }, { now }).reason, 'invalid');
  assert.equal(validateFix({ ...home, at: now, accuracy: 2000 }, { now }).reason, 'inaccurate');
  assert.equal(validateFix({ ...home, at: now + 60_000 }, { now }).reason, 'future');
  assert.equal(validateFix({ ...home, at: now + 20_000 }, { now }).ok, true, 'a little clock drift is fine');
  assert.equal(validateFix({ ...home, at: now - 7 * 3600_000 }, { now }).reason, 'too_old');
});

test('against the previous fix: duplicates, out-of-order and impossible speeds are rejected', () => {
  const prev = { ...home, at: now - 10_000, accuracy: 5 };
  assert.equal(validateFix({ ...home, at: prev.at }, { prev, now }).reason, 'duplicate');
  assert.equal(validateFix({ ...home, at: prev.at - 1 }, { prev, now }).reason, 'out_of_order');
  assert.equal(validateFix({ ...offset(home, 120, 90), at: now, accuracy: 5 }, { prev, now }).ok, true, '12 m/s is a scooter');
  assert.equal(validateFix({ ...offset(home, 2000, 90), at: now, accuracy: 5 }, { prev, now }).reason, 'impossible_speed');
  assert.equal(validateFix({ ...offset(home, 520, 90), at: now, accuracy: 100 }, { prev, now }).ok, true, 'accuracy circles give the benefit of the doubt');
});

test('a replayed batch is sorted by time and each fix checked against the last accepted one', () => {
  const pts = [
    { ...offset(home, 100, 0), at: now - 20_000 },
    { ...home, at: now - 30_000 },
    { ...offset(home, 5000, 0), at: now - 15_000 },
    { ...offset(home, 160, 0), at: now - 10_000 },
    null,
  ];
  const { accepted, rejected } = filterFixes(pts, { now });
  assert.deepEqual(accepted.map((p) => p.at), [now - 30_000, now - 20_000, now - 10_000]);
  assert.deepEqual(rejected.map((r) => r.reason).sort(), ['impossible_speed', 'invalid']);
});

test('client throttle: one fix per 5 s, or sooner after 25 m, never faster than 1 s, never a vague fix', () => {
  const t = createLocationThrottle();
  assert.equal(t.accept({ ...home, at: 0, accuracy: 10 }), true);
  assert.equal(t.accept({ ...offset(home, 5, 0), at: 2000, accuracy: 10 }), false, 'too soon, too close');
  assert.equal(t.accept({ ...offset(home, 30, 0), at: 2500, accuracy: 10 }), true, 'moved 30 m');
  assert.equal(t.accept({ ...offset(home, 90, 0), at: 3000, accuracy: 10 }), false, 'under the 1 s floor');
  assert.equal(t.accept({ ...offset(home, 30, 0), at: 7600, accuracy: 10 }), true, '5 s passed');
  assert.equal(t.accept({ ...offset(home, 300, 0), at: 20_000, accuracy: 400 }), false, 'too inaccurate');
});
