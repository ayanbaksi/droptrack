// Routing on a street graph ({ nodes: [{ id, lat, lng }], edges: [{ a, b, cls, length }] }),
// used for the demo town. A* over travel time (arterials are faster than lanes) with a
// straight-line heuristic, from a point snapped onto the nearest street segment.
import { haversine } from '../../shared/geo.js';

const CLASS_FACTOR = { arterial: 1, street: 0.85, lane: 0.7 };

class MinHeap {
  constructor() {
    this.a = [];
  }
  get size() {
    return this.a.length;
  }
  push(item, key) {
    const a = this.a;
    a.push([key, item]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top[1];
  }
}

export function createGraph({ nodes, edges }) {
  const adj = nodes.map(() => []);
  edges.forEach((e, idx) => {
    const len = e.length ?? haversine(nodes[e.a], nodes[e.b]);
    const cost = len / (CLASS_FACTOR[e.cls] ?? 0.8);
    adj[e.a].push({ to: e.b, len, cost, edge: idx });
    adj[e.b].push({ to: e.a, len, cost, edge: idx });
  });
  // Local metric projection for snapping (accurate enough over a town).
  const lat0 = nodes[0]?.lat ?? 0;
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 111_320;
  const xy = (p) => [p.lng * kx, p.lat * ky];
  const nxy = nodes.map(xy);

  /** Nearest point on any edge: { edge, t (0 at a, 1 at b), point, offset (m from the street) }. */
  function snap(p) {
    const [px, py] = xy(p);
    let best = null;
    edges.forEach((e, idx) => {
      const [ax, ay] = nxy[e.a];
      const [bx, by] = nxy[e.b];
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (!best || d < best.offset) best = { edge: idx, t, offset: d };
    });
    const e = edges[best.edge];
    const a = nodes[e.a];
    const b = nodes[e.b];
    best.point = { lat: a.lat + (b.lat - a.lat) * best.t, lng: a.lng + (b.lng - a.lng) * best.t };
    return best;
  }

  /** A* between two arbitrary points. Returns { distanceM, points } along the streets. */
  function route(from, to) {
    const s = snap(from);
    const g = snap(to);
    const es = edges[s.edge];
    const eg = edges[g.edge];
    const lenS = adj[es.a].find((x) => x.edge === s.edge).len;
    const lenG = adj[eg.a].find((x) => x.edge === g.edge).len;
    const fS = CLASS_FACTOR[es.cls] ?? 0.8;
    const fG = CLASS_FACTOR[eg.cls] ?? 0.8;
    const access = s.offset + g.offset;
    if (s.edge === g.edge) {
      const along = Math.abs(s.t - g.t) * lenS;
      return { distanceM: along + access, points: [from, s.point, g.point, to] };
    }
    // Virtual start/end: from the snapped point to either end of its edge.
    const START = -1;
    const GOAL = -2;
    const dist = new Map([[START, 0]]);
    const metres = new Map([[START, 0]]);
    const prev = new Map();
    const heap = new MinHeap();
    heap.push(START, 0);
    const startNbrs = [
      { to: es.a, len: s.t * lenS, cost: (s.t * lenS) / fS },
      { to: es.b, len: (1 - s.t) * lenS, cost: ((1 - s.t) * lenS) / fS },
    ];
    const goalFrom = new Map([
      [eg.a, { len: g.t * lenG, cost: (g.t * lenG) / fG }],
      [eg.b, { len: (1 - g.t) * lenG, cost: ((1 - g.t) * lenG) / fG }],
    ]);
    const h = (id) => (id === GOAL ? 0 : haversine(id === START ? s.point : nodes[id], g.point));
    const done = new Set();
    while (heap.size) {
      const u = heap.pop();
      if (done.has(u)) continue;
      done.add(u);
      if (u === GOAL) break;
      const nbrs = u === START ? startNbrs : adj[u];
      const relax = (v, len, cost) => {
        const nd = dist.get(u) + cost;
        if (nd < (dist.get(v) ?? Infinity)) {
          dist.set(v, nd);
          metres.set(v, metres.get(u) + len);
          prev.set(v, u);
          heap.push(v, nd + h(v));
        }
      };
      for (const n of nbrs) relax(n.to, n.len, n.cost);
      if (goalFrom.has(u)) relax(GOAL, goalFrom.get(u).len, goalFrom.get(u).cost);
    }
    if (!prev.has(GOAL)) return null;
    const chain = [];
    for (let v = prev.get(GOAL); v !== START; v = prev.get(v)) chain.push(v);
    chain.reverse();
    const points = [from, s.point, ...chain.map((id) => ({ lat: nodes[id].lat, lng: nodes[id].lng })), g.point, to];
    return { distanceM: metres.get(GOAL) + access, points, nodes: chain };
  }

  return { nodes, edges, adj, snap, route };
}

/**
 * A router (see ./index.js for the interface) over a street graph. `estimate` is cached by
 * rounded coordinates because assignment and batching call it a lot.
 */
export function createGraphRouter(graphData) {
  const graph = createGraph(graphData);
  const cache = new Map();
  const key = (p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
  function estimate(a, b) {
    const k = `${key(a)}|${key(b)}`;
    let d = cache.get(k);
    if (d === undefined) {
      d = graph.route(a, b)?.distanceM ?? haversine(a, b) * 1.4;
      if (cache.size > 50_000) cache.clear();
      cache.set(k, d);
    }
    return d;
  }
  return {
    name: 'demo-graph',
    graph,
    estimate,
    async route(waypoints) {
      const legs = [];
      const points = [];
      for (let i = 1; i < waypoints.length; i++) {
        const r = graph.route(waypoints[i - 1], waypoints[i]);
        const leg = r ?? { distanceM: haversine(waypoints[i - 1], waypoints[i]) * 1.4, points: [waypoints[i - 1], waypoints[i]] };
        legs.push({ distanceM: leg.distanceM, points: leg.points });
        points.push(...(i === 1 ? leg.points : leg.points.slice(1)));
      }
      return { source: 'demo-graph', distanceM: legs.reduce((a, l) => a + l.distanceM, 0), legs, points };
    },
  };
}
