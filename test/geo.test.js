import test from 'node:test';
import assert from 'node:assert/strict';
import { haversine, bearing, offset, along, pathLength, bounds, isPoint } from '../shared/geo.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);
const SHOP = { lat: 12.9, lng: 77.6 };

test('isPoint accepts valid coordinates and rejects the rest', () => {
  assert.equal(isPoint(SHOP), true);
  assert.equal(isPoint({ lat: 91, lng: 0 }), false); // out of range
  assert.equal(isPoint({ lat: 0, lng: 181 }), false);
  assert.equal(isPoint({ lat: 0 }), false); // missing lng
  assert.equal(isPoint({ lat: NaN, lng: 0 }), false);
  assert.equal(isPoint(null), false);
});

test('haversine matches a known great-circle distance', () => {
  near(haversine({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }), 111195, 1, 'one degree of latitude');
  assert.equal(haversine(SHOP, SHOP), 0);
});

test('bearing points to the right cardinal direction', () => {
  near(bearing({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }), 0, 1e-6, 'north');
  near(bearing({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }), 90, 1e-6, 'east');
  assert.ok(bearing({ lat: 0, lng: 0 }, { lat: 0, lng: -1 }) >= 0); // always normalised to 0–360
});

test('offset is the inverse of haversine + bearing (local flat approximation)', () => {
  const p = offset(SHOP, 1000, 90);
  near(haversine(SHOP, p), 1000, 1, 'distance');
  near(bearing(SHOP, p), 90, 0.5, 'bearing');
});

test('pathLength sums its segments; empty and single-point paths are zero', () => {
  near(pathLength([{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }]), 111195, 2, 'one segment');
  assert.equal(pathLength([]), 0);
  assert.equal(pathLength([SHOP]), 0);
});

test('along walks a polyline, with the bearing there, and clamps to the ends', () => {
  const line = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }];
  const total = pathLength(line);

  const start = along(line, 0);
  near(start.lng, 0, 1e-9, 'start');
  assert.equal(start.done, false);

  const mid = along(line, total / 2);
  near(mid.lng, 0.5, 1e-6, 'midpoint longitude');
  near(mid.heading, 90, 1e-6, 'heading is east');
  assert.equal(mid.done, false);

  const past = along(line, total * 10); // beyond the end: clamped, flagged done
  near(past.lng, 1, 1e-9, 'clamped to the last point');
  assert.equal(past.done, true);

  assert.equal(along([], 5), null);
  assert.equal(along([SHOP], 5).done, true); // a single point is already the end
});

test('bounds is the tight box around the points', () => {
  assert.deepEqual(bounds([{ lat: 1, lng: 2 }, { lat: -3, lng: 4 }, { lat: 5, lng: -6 }]), {
    minLat: -3,
    maxLat: 5,
    minLng: -6,
    maxLng: 4,
  });
});
