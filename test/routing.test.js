import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoTown, demoTown, addressPoint } from '../shared/demotown.js';
import { createGraph, createGraphRouter } from '../server/routing/graph.js';
import { createStraightRouter } from '../server/routing/straight.js';
import { createOsrmRouter } from '../server/routing/osrm.js';
import { createRouters } from '../server/routing/index.js';
import { haversine } from '../shared/geo.js';
import { mulberry32 } from '../shared/rng.js';

const town = demoTown();
const quiet = { warn() {} };

/** Plain Dijkstra over nodes, as a reference for A*. */
function dijkstra(g, from, to) {
  const d = new Map([[from, 0]]);
  const done = new Set();
  while (true) {
    let u = null;
    for (const [k, v] of d) if (!done.has(k) && (u === null || v < d.get(u))) u = k;
    if (u === null) return Infinity;
    if (u === to) return d.get(u);
    done.add(u);
    for (const e of g.adj[u]) if ((d.get(e.to) ?? Infinity) > d.get(u) + e.cost) d.set(e.to, d.get(u) + e.cost);
  }
}

test('the demo town is generated deterministically and is one connected street network', () => {
  const again = buildDemoTown(7);
  assert.deepEqual(again.nodes.map((n) => [n.lat, n.lng]), town.nodes.map((n) => [n.lat, n.lng]));
  assert.equal(again.edges.length, town.edges.length);
  assert.notDeepEqual(buildDemoTown(8).nodes.slice(0, 5), town.nodes.slice(0, 5), 'another seed, another town');
  assert.ok(town.nodes.length > 120 && town.edges.length > 200);
  assert.equal(town.bridges.length, 3);
  const g = createGraph(town);
  const seen = new Set([0]);
  const q = [0];
  while (q.length) for (const e of g.adj[q.shift()]) if (!seen.has(e.to)) seen.add(e.to) && q.push(e.to);
  assert.equal(seen.size, town.nodes.length);
  assert.ok(town.roads.some((r) => r.name === 'Station Road' && r.cls === 'arterial'));
});

test('A* finds the same shortest travel time as Dijkstra, between street corners', () => {
  const g = createGraph(town);
  const rng = mulberry32(5);
  for (let i = 0; i < 25; i++) {
    const a = rng.int(0, town.nodes.length - 1);
    const b = rng.int(0, town.nodes.length - 1);
    if (a === b) continue;
    const r = g.route(town.nodes[a], town.nodes[b]);
    // Recompute the cost of A*'s node chain and compare with Dijkstra's optimum.
    const chain = [a, ...r.nodes.filter((n, k) => !(k === 0 && n === a)), b].filter((n, k, arr) => k === 0 || n !== arr[k - 1]);
    let cost = 0;
    for (let k = 1; k < chain.length; k++) cost += g.adj[chain[k - 1]].find((e) => e.to === chain[k]).cost;
    assert.ok(Math.abs(cost - dijkstra(g, a, b)) < 1e-6, `pair ${a}->${b}`);
  }
});

test('routes follow the streets: never shorter than the straight line, and the river is crossed on a bridge', () => {
  const g = createGraph(town);
  const rng = mulberry32(9);
  for (let i = 0; i < 20; i++) {
    const a = addressPoint(town, rng);
    const b = addressPoint(town, rng);
    const r = g.route(a, b);
    assert.ok(r.distanceM >= haversine(a, b) - 1);
  }
  // South of the river to north of it: the path must use one of the bridge edges.
  const south = town.nodes.reduce((m, n) => (n.y < m.y ? n : m));
  const north = town.nodes.reduce((m, n) => (n.y > m.y ? n : m));
  const r = g.route(south, north);
  const bridgeNodes = new Set(town.bridges.flatMap((b) => [b.a, b.b]));
  assert.ok(r.nodes.some((n) => bridgeNodes.has(n)));
});

test('two points on the same street segment route along it directly', () => {
  const g = createGraph(town);
  const e = town.edges[10];
  const A = town.nodes[e.a];
  const B = town.nodes[e.b];
  const p = { lat: A.lat + (B.lat - A.lat) * 0.2, lng: A.lng + (B.lng - A.lng) * 0.2 };
  const q = { lat: A.lat + (B.lat - A.lat) * 0.7, lng: A.lng + (B.lng - A.lng) * 0.7 };
  const r = g.route(p, q);
  assert.ok(Math.abs(r.distanceM - haversine(p, q)) < 2);
});

test('the graph router returns legs through every waypoint and a cached estimate', async () => {
  const router = createGraphRouter(town);
  const rng = mulberry32(3);
  const pts = [town.shop, addressPoint(town, rng), addressPoint(town, rng)];
  const r = await router.route(pts);
  assert.equal(r.source, 'demo-graph');
  assert.equal(r.legs.length, 2);
  assert.ok(Math.abs(r.distanceM - r.legs[0].distanceM - r.legs[1].distanceM) < 1e-6);
  assert.ok(Math.abs(router.estimate(pts[0], pts[1]) - r.legs[0].distanceM) < 1e-6);
});

test('straight-line router: haversine × road factor; routers pick the demo graph only for demo shops', async () => {
  const s = createStraightRouter({ roadFactor: 1.3 });
  const a = { lat: 12.9, lng: 77.6 };
  const b = { lat: 12.91, lng: 77.6 };
  assert.ok(Math.abs(s.estimate(a, b) - haversine(a, b) * 1.3) < 1e-9);
  assert.equal((await s.route([a, b, a])).legs.length, 2);
  const routers = createRouters({ logger: quiet });
  assert.equal(routers.forShop({ mapMode: 'real' }).name, 'straight-line');
  assert.equal(routers.forShop({ mapMode: 'demo' }).name, 'demo-graph');
  assert.equal(createRouters({ osrmUrl: 'http://osrm.local', logger: quiet }).forShop({ mapMode: 'real' }).name, 'osrm');
});

test('OSRM router: builds the request, parses legs and geometry, and caches', async () => {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ code: 'Ok', routes: [{ distance: 2500, duration: 400, legs: [{ distance: 1000, duration: 150 }, { distance: 1500, duration: 250 }], geometry: { coordinates: [[77.6, 12.9], [77.61, 12.91], [77.62, 12.9]] } }] }), { status: 200 });
  };
  const r = createOsrmRouter({ url: 'http://osrm.local/', fetch, logger: quiet });
  const pts = [{ lat: 12.9, lng: 77.6 }, { lat: 12.91, lng: 77.61 }, { lat: 12.9, lng: 77.62 }];
  const out = await r.route(pts);
  assert.equal(calls[0], 'http://osrm.local/route/v1/driving/77.6000,12.9000;77.6100,12.9100;77.6200,12.9000?overview=full&geometries=geojson&steps=false');
  assert.equal(out.source, 'osrm');
  assert.deepEqual(out.legs.map((l) => l.distanceM), [1000, 1500]);
  assert.deepEqual(out.points[1], { lat: 12.91, lng: 77.61 });
  await r.route(pts);
  assert.equal(calls.length, 1, 'second call served from cache');
});

test('OSRM router falls back to the straight-line estimate when OSRM fails or answers nonsense', async () => {
  for (const fetch of [async () => new Response('busy', { status: 503 }), async () => new Response(JSON.stringify({ code: 'NoRoute', routes: [] })), async () => { throw new Error('ECONNREFUSED'); }]) {
    const r = createOsrmRouter({ url: 'http://osrm.local', fetch, logger: quiet });
    const pts = [{ lat: 12.9, lng: 77.6 }, { lat: 12.91, lng: 77.6 }];
    const out = await r.route(pts);
    assert.equal(out.fallback, true);
    assert.equal(out.source, 'straight-line');
    assert.ok(Math.abs(out.distanceM - haversine(pts[0], pts[1]) * 1.3) < 1e-6);
  }
});
