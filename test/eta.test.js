import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SPEED_MPS, MAX_SPEED_MPS, MIN_SPEED_MPS, effectiveSpeed, isLate, stopArrivals, updateSpeed } from '../server/domain/eta.js';
import { inside, outside } from '../server/domain/geofence.js';
import { offset } from '../shared/geo.js';

test('stop arrivals: distance ÷ speed plus handling for each earlier stop', () => {
  const stops = [{ kind: 'pickup' }, { kind: 'drop' }, { kind: 'drop' }];
  const arr = stopArrivals({ now: 0, stops, legs: [0, 1100, 550], speedMps: 5.5, handlingSec: 60 });
  assert.deepEqual(arr, [0, 60_000 + 200_000, 60_000 + 200_000 + 60_000 + 100_000]);
});

test('standing at the first stop: no travel to it, handling still counted for the next', () => {
  const arr = stopArrivals({ now: 1000, stops: [{}, {}], legs: [300, 550], speedMps: 5.5, handlingSec: 120, atFirstStop: true });
  assert.deepEqual(arr, [1000, 1000 + 120_000 + 100_000]);
});

test('rolling speed is an EWMA of moving samples; dwelling, standing and long gaps are ignored', () => {
  let s = updateSpeed(null, { meters: 100, seconds: 10 });
  assert.ok(Math.abs(s - (DEFAULT_SPEED_MPS + 0.25 * (10 - DEFAULT_SPEED_MPS))) < 1e-9);
  const before = s;
  assert.equal(updateSpeed(before, { meters: 0, seconds: 30 }), before, 'stopped at a light');
  assert.equal(updateSpeed(before, { meters: 400, seconds: 30, dwelling: true }), before, 'at the shop or a door');
  assert.equal(updateSpeed(before, { meters: 2000, seconds: 600 }), before, 'a long gap tells us nothing');
  for (let i = 0; i < 40; i++) s = updateSpeed(s, { meters: 40, seconds: 5 });
  assert.ok(Math.abs(s - 8) < 0.01, 'converges to the observed speed');
  assert.equal(effectiveSpeed(0.5), MIN_SPEED_MPS);
  assert.equal(effectiveSpeed(50), MAX_SPEED_MPS);
  assert.equal(effectiveSpeed(null), DEFAULT_SPEED_MPS);
});

test('lateness: an ETA after the promised time is late, at or before is not', () => {
  assert.equal(isLate(1001, 1000), true);
  assert.equal(isLate(1000, 1000), false);
  assert.equal(isLate(null, 1000), false);
});

test('geofence: within 50 m counts, accuracy helps but only up to 25 m, and leaving needs a wider ring', () => {
  const door = { lat: 12.9, lng: 77.6 };
  assert.equal(inside({ ...offset(door, 45, 0), accuracy: 5 }, door), true);
  assert.equal(inside({ ...offset(door, 70, 0), accuracy: 5 }, door), false);
  assert.equal(inside({ ...offset(door, 70, 0), accuracy: 30 }, door), true, '70 m with a 30 m circle reaches 50 m');
  assert.equal(inside({ ...offset(door, 300, 0), accuracy: 500 }, door), false, 'a vague fix cannot arrive from far away');
  assert.equal(outside(offset(door, 70, 0), door), false, 'between 50 and 80 m: not arrived, not left either');
  assert.equal(outside(offset(door, 90, 0), door), true);
});
