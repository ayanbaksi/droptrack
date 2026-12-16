// "Demo town": a fictional city whose street network is generated deterministically from a
// seed. The server routes on it (A*), the simulator drives riders along it and the client
// draws it with its own SVG, so the demo needs no map tiles and no routing service.
//
// Everything is built in local metres (x east, y north) around an arbitrary origin and then
// converted to lat/lng, so the rest of the app treats demo points like any other point.
import { mulberry32 } from './rng.js';

export const DEMO_TOWN_NAME = 'Demo town';
const ORIGIN = { lat: 22.5, lng: 80.5 };
const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180);

const COLS = 15;
const ROWS = 12;
const STEP = 240;

export const toLatLng = (x, y) => ({ lat: +(ORIGIN.lat + y / M_PER_DEG_LAT).toFixed(6), lng: +(ORIGIN.lng + x / M_PER_DEG_LNG).toFixed(6) });
export const toLocal = (p) => ({ x: (p.lng - ORIGIN.lng) * M_PER_DEG_LNG, y: (p.lat - ORIGIN.lat) * M_PER_DEG_LAT });

// Rows run east–west (south to north), columns north–south (west to east).
const ROW_NAMES = ['Brick Kiln Road', 'Orchard Lane', 'Tamarind Road', "Weaver's Lane", 'Station Road', 'Jasmine Lane', 'Market Street', "Potter's Row", 'Canal Road', 'Lake View Road', 'Mill Road', 'Hill Road'];
const COL_NAMES = ['Ferry Road', 'Peepal Lane', 'Neem Street', 'Kite Lane', 'Gulmohar Road', 'Mango Street', 'Lotus Lane', 'Banyan Avenue', 'Temple Street', 'Saffron Street', 'Chai Street', 'Copper Street', 'Ink Lane', 'Pearl Street', 'Lantern Street'];
const ARTERIAL_ROWS = new Set([4, 10]);
const ARTERIAL_COLS = new Set([7, 0]);
const BRIDGE_COLS = [2, 7, 12];
const DIAGONAL = { name: 'Old Fort Road', from: [1, 0], steps: 6 };

// The river (local metres), west to east through the northern third of town.
const RIVER = [
  [-2000, 420],
  [-1400, 650],
  [-900, 520],
  [-350, 760],
  [200, 980],
  [750, 850],
  [1250, 1060],
  [2000, 960],
];
const RIVER_CLEARANCE = 85;

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
const distToPolyline = (x, y, line) => {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) best = Math.min(best, segDist(x, y, ...line[i - 1], ...line[i]));
  return best;
};
function segmentsCross([ax, ay], [bx, by], [cx, cy], [dx, dy]) {
  const o = (px, py, qx, qy, rx, ry) => Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  return o(ax, ay, bx, by, cx, cy) !== o(ax, ay, bx, by, dx, dy) && o(cx, cy, dx, dy, ax, ay) !== o(cx, cy, dx, dy, bx, by);
}
const crossesLine = (a, b, line) => line.some((p, i) => i > 0 && segmentsCross(a, b, line[i - 1], p));
function inPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function buildDemoTown(seed = 7) {
  const rng = mulberry32(seed);
  // Lotus Park: a lumpy ellipse south-east of the centre.
  const park = [];
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2;
    const r = 1 + rng.range(-0.08, 0.08);
    park.push([720 + Math.cos(a) * 430 * r, -700 + Math.sin(a) * 300 * r]);
  }

  // Grid nodes, gently warped so streets aren't ruler-straight.
  const grid = [];
  for (let j = 0; j < ROWS; j++) {
    grid[j] = [];
    for (let i = 0; i < COLS; i++) {
      const bx = (i - (COLS - 1) / 2) * STEP;
      const by = (j - (ROWS - 1) / 2) * STEP;
      const x = bx + rng.range(-28, 28) + 40 * Math.sin(by / 650);
      const y = by + rng.range(-28, 28) + 55 * Math.sin(bx / 720);
      const keep = distToPolyline(x, y, RIVER) > RIVER_CLEARANCE && !inPolygon(x, y, park);
      grid[j][i] = keep ? { x, y, i, j } : null;
    }
  }
  const nodes = [];
  for (const row of grid) for (const n of row) if (n) n.id = nodes.push(n) - 1;

  const edges = [];
  const edgeKey = new Set();
  const addEdge = (a, b, cls, name, extra = {}) => {
    const k = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
    if (edgeKey.has(k)) return;
    edgeKey.add(k);
    edges.push({ a: a.id, b: b.id, cls, name, ...extra });
  };
  const blocked = (a, b) => crossesLine([a.x, a.y], [b.x, b.y], RIVER) || crossesLine([a.x, a.y], [b.x, b.y], park);
  for (let j = 0; j < ROWS; j++) {
    for (let i = 0; i < COLS; i++) {
      const n = grid[j][i];
      if (!n) continue;
      const east = grid[j][i + 1];
      if (east && !blocked(n, east)) addEdge(n, east, ARTERIAL_ROWS.has(j) ? 'arterial' : j % 2 ? 'lane' : 'street', ROW_NAMES[j]);
      const north = grid[j + 1]?.[i];
      if (north && !blocked(n, north)) addEdge(n, north, ARTERIAL_COLS.has(i) ? 'arterial' : i % 2 ? 'lane' : 'street', COL_NAMES[i]);
    }
  }
  // Bridges: on each bridge column, join the last node south of the river to the first north of it.
  const bridges = [];
  for (const i of BRIDGE_COLS) {
    const column = grid.map((row) => row[i]).filter(Boolean);
    for (let k = 1; k < column.length; k++) {
      const a = column[k - 1];
      const b = column[k];
      if (crossesLine([a.x, a.y], [b.x, b.y], RIVER)) {
        addEdge(a, b, ARTERIAL_COLS.has(i) ? 'arterial' : 'street', COL_NAMES[i], { bridge: true });
        bridges.push({ a: a.id, b: b.id, name: `${COL_NAMES[i]} bridge` });
        break;
      }
    }
  }
  // Old Fort Road cuts diagonally across the southern grid.
  for (let s = 0; s < DIAGONAL.steps; s++) {
    const a = grid[DIAGONAL.from[1] + s]?.[DIAGONAL.from[0] + s];
    const b = grid[DIAGONAL.from[1] + s + 1]?.[DIAGONAL.from[0] + s + 1];
    if (a && b && !blocked(a, b)) addEdge(a, b, 'arterial', DIAGONAL.name);
  }
  // Knock out a few lanes so it reads like a town, then keep the largest connected piece.
  let kept = edges.filter((e) => !(e.cls === 'lane' && rng.chance(0.14)));
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const e of kept) {
    adj.get(e.a).push(e.b);
    adj.get(e.b).push(e.a);
  }
  const seen = new Map();
  let best = null;
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const comp = [n.id];
    seen.set(n.id, comp);
    for (let q = 0; q < comp.length; q++) for (const m of adj.get(comp[q])) if (!seen.has(m)) seen.set(m, comp) && comp.push(m);
    if (!best || comp.length > best.length) best = comp;
  }
  const inBest = new Set(best);
  kept = kept.filter((e) => inBest.has(e.a));

  // Re-number the surviving nodes compactly and convert to lat/lng.
  const remap = new Map();
  const outNodes = [];
  for (const n of nodes) {
    if (!inBest.has(n.id)) continue;
    remap.set(n.id, outNodes.length);
    outNodes.push({ id: outNodes.length, ...toLatLng(n.x, n.y), x: Math.round(n.x), y: Math.round(n.y) });
  }
  const outEdges = kept.map((e) => {
    const a = outNodes[remap.get(e.a)];
    const b = outNodes[remap.get(e.b)];
    return { a: a.id, b: b.id, cls: e.cls, name: e.name, bridge: Boolean(e.bridge), length: Math.round(Math.hypot(a.x - b.x, a.y - b.y)) };
  });

  // Named roads as polylines (for drawing labels): chain edges with the same name.
  const roads = [];
  for (const name of new Set(outEdges.map((e) => e.name))) {
    const es = outEdges.filter((e) => e.name === name);
    const cls = es.some((e) => e.cls === 'arterial') ? 'arterial' : es[0].cls;
    const nb = new Map();
    for (const e of es) {
      (nb.get(e.a) ?? nb.set(e.a, []).get(e.a)).push(e.b);
      (nb.get(e.b) ?? nb.set(e.b, []).get(e.b)).push(e.a);
    }
    const used = new Set();
    const ends = [...nb.keys()].sort((p, q) => nb.get(p).length - nb.get(q).length || p - q);
    for (const start of ends) {
      if (nb.get(start).every((m) => used.has(`${Math.min(start, m)}-${Math.max(start, m)}`))) continue;
      const chain = [start];
      let cur = start;
      for (;;) {
        const nxt = nb.get(cur).find((m) => !used.has(`${Math.min(cur, m)}-${Math.max(cur, m)}`));
        if (nxt === undefined) break;
        used.add(`${Math.min(cur, nxt)}-${Math.max(cur, nxt)}`);
        chain.push(nxt);
        cur = nxt;
      }
      if (chain.length > 1) roads.push({ name, cls, nodes: chain });
    }
  }

  const node = (i, j) => outNodes[remap.get(grid[j]?.[i]?.id)];
  const near = (i, j, dx = 0, dy = 0) => {
    const n = node(i, j);
    return n ? toLatLng(n.x + dx, n.y + dy) : null;
  };
  return {
    name: DEMO_TOWN_NAME,
    seed,
    origin: ORIGIN,
    nodes: outNodes,
    edges: outEdges,
    roads,
    bridges: bridges.filter((b) => inBest.has(b.a)).map((b) => ({ a: remap.get(b.a), b: remap.get(b.b), name: b.name })),
    river: { name: 'Neela river', width: 95, points: RIVER.map(([x, y]) => toLatLng(x, y)) },
    park: { name: 'Lotus Park', points: park.map(([x, y]) => toLatLng(x, y)) },
    landmarks: [
      { name: 'Clock Tower', ...near(7, 4, 18, 22) },
      { name: 'Railway Station', ...near(0, 4, 40, -60) },
      { name: 'Old Fort', ...near(7, 6, 55, 50) },
      { name: 'Ferry Ghat', ...near(1, 6, 10, 70) },
      { name: 'Vegetable Market', ...near(10, 6, 0, 30) },
    ].filter((l) => Number.isFinite(l.lat)),
    shop: { name: 'Sunrise Bakery', address: '22 Station Road, Demo town', ...near(5, 4, 30, 24) },
    bbox: (() => {
      const sw = toLatLng(-1900, -1500);
      const ne = toLatLng(1900, 1500);
      return { minLat: sw.lat, minLng: sw.lng, maxLat: ne.lat, maxLng: ne.lng };
    })(),
  };
}

let cached = null;
/** The demo town for the default seed, built once per process. */
export function demoTown() {
  return (cached ??= buildDemoTown(7));
}

/** A plausible house address near a street edge: a point set back from the road, with a number. */
export function addressPoint(town, rng) {
  const candidates = town.edges.filter((e) => e.cls !== 'arterial' || rng.chance(0.3));
  for (let tries = 0; tries < 50; tries++) {
    const e = rng.pick(candidates);
    const a = town.nodes[e.a];
    const b = town.nodes[e.b];
    const t = rng.range(0.15, 0.85);
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const side = rng.chance(0.5) ? 1 : -1;
    const set = rng.range(14, 26);
    const px = x + (-(b.y - a.y) / len) * set * side;
    const py = y + ((b.x - a.x) / len) * set * side;
    const parkPoly = town.park.points.map(toLocal).map((p) => [p.x, p.y]);
    const riverLine = town.river.points.map(toLocal).map((p) => [p.x, p.y]);
    if (inPolygon(px, py, parkPoly) || distToPolyline(px, py, riverLine) < 70) continue;
    const number = 2 + Math.round(t * 60) * 2 + (side > 0 ? 1 : 0);
    return { ...toLatLng(px, py), address: `${number} ${e.name}`, street: e.name };
  }
  const n = town.nodes[0];
  return { lat: n.lat, lng: n.lng, address: `1 ${town.edges[0].name}`, street: town.edges[0].name };
}
