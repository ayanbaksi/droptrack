import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearestNeighbour, orderStops, pathCost, twoOpt } from '../server/domain/batching.js';
import { mulberry32 } from '../shared/rng.js';

// Plain Euclidean points keep the expected answers obvious.
const P = (x, y, extra = {}) => ({ lat: y, lng: x, id: `${x},${y}`, ...extra });
const dist = (a, b) => Math.hypot(a.lat - b.lat, a.lng - b.lng);
const ids = (xs) => xs.map((s) => s.id);

function bruteForce(start, stops) {
  let best = null;
  const perm = (left, acc) => {
    if (!left.length) {
      const c = pathCost(start, acc, dist);
      if (!best || c < best.c - 1e-9) best = { c, order: acc };
      return;
    }
    left.forEach((s, i) => perm([...left.slice(0, i), ...left.slice(i + 1)], [...acc, s]));
  };
  perm(stops, []);
  return best;
}

test('trivial batches: nothing, one stop, and path cost', () => {
  const s = P(0, 0);
  assert.deepEqual(orderStops(s, [], dist), []);
  assert.deepEqual(ids(orderStops(s, [P(3, 4)], dist)), ['3,4']);
  assert.equal(pathCost(s, [P(3, 4), P(3, 0)], dist), 9);
});

test('nearest neighbour walks to the closest stop each time', () => {
  const s = P(0, 0);
  assert.deepEqual(ids(nearestNeighbour(s, [P(10, 0), P(1, 0), P(5, 0)], dist)), ['1,0', '5,0', '10,0']);
});

test('2-opt untangles a crossing that nearest neighbour leaves in', () => {
  // NN from the origin goes (1,0) → (1,1)… the classic trap; 2-opt must not be worse, and here is better.
  const s = P(0, 0);
  const stops = [P(2, 0), P(1, 0.1), P(4, 0.2), P(3, 3), P(0.5, 3)];
  const nn = nearestNeighbour(s, stops, dist);
  const opt = twoOpt(s, nn, dist);
  assert.ok(pathCost(s, opt, dist) <= pathCost(s, nn, dist));
  assert.equal(pathCost(s, opt, dist).toFixed(6), bruteForce(s, stops).c.toFixed(6));
});

test('NN + 2-opt is never worse than NN and finds the optimum on small random batches almost always', () => {
  const rng = mulberry32(42);
  let optimal = 0;
  const trials = 40;
  for (let t = 0; t < trials; t++) {
    const s = P(rng.range(0, 10), rng.range(0, 10));
    const stops = Array.from({ length: 6 }, () => P(rng.range(0, 10), rng.range(0, 10)));
    const nn = nearestNeighbour(s, stops, dist);
    const out = orderStops(s, stops, dist);
    assert.equal(out.length, 6);
    assert.deepEqual(new Set(ids(out)), new Set(ids(stops)));
    assert.ok(pathCost(s, out, dist) <= pathCost(s, nn, dist) + 1e-9);
    if (Math.abs(pathCost(s, out, dist) - bruteForce(s, stops).c) < 1e-6) optimal++;
  }
  assert.ok(optimal >= trials * 0.85, `optimal in ${optimal}/${trials}`);
});

test('urgent orders are delivered before normal ones, each group ordered on its own', () => {
  const s = P(0, 0);
  const stops = [P(1, 0), P(2, 0), P(9, 0, { priority: 'urgent' }), P(10, 0)];
  assert.deepEqual(ids(orderStops(s, stops, dist)), ['9,0', '10,0', '2,0', '1,0']);
});
