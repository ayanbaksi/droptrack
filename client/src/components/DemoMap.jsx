// The demo-town map: the fictional street network drawn as SVG by our own code (no tiles).
// Pan with a drag, zoom with the wheel, pinch or the buttons. Markers keep a constant size
// on screen; rider markers glide between location updates.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { demoTown, toLocal, toLatLng } from '../../../shared/demotown.js';
import { Icon } from './icons.jsx';

const ROAD_W = { arterial: 26, street: 16, lane: 10 };
const CASING = 7;
const xy = (p) => {
  const l = toLocal(p);
  return [l.x, -l.y];
};
const pathOf = (pts) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
const smooth = (pts) => {
  // Light corner rounding so roads don't look like a CAD drawing.
  if (pts.length < 3) return pathOf(pts);
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1];
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    const a = [x + (px - x) * 0.18, y + (py - y) * 0.18];
    const b = [x + (nx - x) * 0.18, y + (ny - y) * 0.18];
    d += `L${a[0].toFixed(1)} ${a[1].toFixed(1)}Q${x.toFixed(1)} ${y.toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
  }
  const last = pts.at(-1);
  return `${d}L${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
};
const lengthOf = (pts) => pts.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);

function useTown() {
  return useMemo(() => {
    const town = demoTown();
    const node = new Map(town.nodes.map((n) => [n.id, [n.x, -n.y]]));
    const roads = town.roads.map((r, i) => {
      let pts = r.nodes.map((id) => node.get(id));
      // Labels read left to right (or bottom to top).
      const flip = pts.at(-1)[0] < pts[0][0] - 1 || (Math.abs(pts.at(-1)[0] - pts[0][0]) < 1 && pts.at(-1)[1] > pts[0][1]);
      if (flip) pts = [...pts].reverse();
      return { id: `r${i}`, name: r.name, cls: r.cls, d: smooth(pts), len: lengthOf(pts) };
    });
    // Label each road name once, on its longest piece.
    const best = new Map();
    for (const r of roads) if (!best.has(r.name) || best.get(r.name).len < r.len) best.set(r.name, r);
    const labelled = new Set([...best.values()].filter((r) => r.len > 480).map((r) => r.id));
    const bridges = town.bridges.map((b) => ({ ...b, d: pathOf([node.get(b.a), node.get(b.b)]) }));
    const river = town.river.points.map(xy);
    const park = town.park.points.map(xy);
    const xs = town.nodes.map((n) => n.x);
    const ys = town.nodes.map((n) => -n.y);
    const box = { minX: Math.min(...xs) - 160, maxX: Math.max(...xs) + 160, minY: Math.min(...ys) - 160, maxY: Math.max(...ys) + 160 };
    return { town, roads, labelled, bridges, river: { d: smooth(river), width: town.river.width, name: town.river.name }, park: { d: `${smooth([...park, park[0]])}Z`, name: town.park.name, at: park.reduce((a, p) => [a[0] + p[0] / park.length, a[1] + p[1] / park.length], [0, 0]) }, landmarks: town.landmarks.map((l) => ({ ...l, at: xy(l) })), box };
  }, []);
}

const Base = memo(function Base({ t, upp }) {
  const fs = 11 * upp;
  const showStreets = upp < 3.2;
  const showLandmarks = upp < 4.5;
  return (
    <g className="dm-base">
      <rect className="dm-land" x={t.box.minX - 4000} y={t.box.minY - 4000} width={t.box.maxX - t.box.minX + 8000} height={t.box.maxY - t.box.minY + 8000} />
      <rect className="dm-town" x={t.box.minX} y={t.box.minY} width={t.box.maxX - t.box.minX} height={t.box.maxY - t.box.minY} rx={120} />
      <path className="dm-park" d={t.park.d} />
      <path className="dm-bank" d={t.river.d} strokeWidth={t.river.width + 22} />
      <path className="dm-water" d={t.river.d} strokeWidth={t.river.width} id="dm-river" />
      {['lane', 'street', 'arterial'].map((cls) => (
        <g key={cls}>
          {t.roads
            .filter((r) => r.cls === cls)
            .map((r) => (
              <path key={r.id} className={`dm-casing dm-${cls}`} d={r.d} strokeWidth={ROAD_W[cls] + CASING} />
            ))}
          {t.roads
            .filter((r) => r.cls === cls)
            .map((r) => (
              <path key={r.id} id={`dm-${r.id}`} className={`dm-road dm-${cls}`} d={r.d} strokeWidth={ROAD_W[cls]} />
            ))}
        </g>
      ))}
      {t.bridges.map((b) => (
        <g key={b.name}>
          <path className="dm-bridge-casing" d={b.d} strokeWidth={30} />
          <path className="dm-bridge" d={b.d} strokeWidth={20} />
        </g>
      ))}
      <g className="dm-labels" style={{ fontSize: fs }}>
        <text className="dm-water-label" dy={fs * 0.35}>
          <textPath href="#dm-river" startOffset="22%">
            {t.river.name}
          </textPath>
        </text>
        <text className="dm-park-label" x={t.park.at[0]} y={t.park.at[1]} textAnchor="middle">
          {t.park.name}
        </text>
        {t.roads
          .filter((r) => t.labelled.has(r.id) && (r.cls === 'arterial' || showStreets))
          .map((r) => (
            <text key={r.id} className={`dm-road-label dm-label-${r.cls}`} dy={fs * 0.35}>
              <textPath href={`#dm-${r.id}`} startOffset="50%" textAnchor="middle">
                {r.name}
              </textPath>
            </text>
          ))}
        {showLandmarks &&
          t.landmarks.map((l) => (
            <g key={l.name} transform={`translate(${l.at[0]} ${l.at[1]})`}>
              <circle className="dm-landmark" r={5 * upp} />
              <text className="dm-landmark-label" x={8 * upp} dy={fs * 0.35}>
                {l.name}
              </text>
            </g>
          ))}
      </g>
    </g>
  );
});

function fitView(points, aspect, box, pad = 0.18, minW = 700) {
  const ps = points.length ? points : [[box.minX, box.minY], [box.maxX, box.maxY]];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ps) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const w0 = Math.max(maxX - minX, minW);
  const h0 = Math.max(maxY - minY, minW * aspect);
  const w = Math.max(w0, h0 / aspect) * (1 + pad * 2);
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, w };
}

export default function DemoMap({ riders = [], drops = [], shop, paths = [], pick, onPick, focus, fitKey, onDropClick, onRiderClick, compact = false, still = false, label = 'Map of Demo town' }) {
  const t = useTown();
  const wrap = useRef(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState(null);
  const [userMoved, setUserMoved] = useState(false);
  const pointers = useRef(new Map());
  const gesture = useRef(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(50, e.contentRect.width), h: Math.max(50, e.contentRect.height) }));
    ro.observe(el);
    setSize({ w: el.clientWidth || 800, h: el.clientHeight || 600 });
    return () => ro.disconnect();
  }, []);

  const aspect = size.h / size.w;
  const focusPts = useMemo(() => (focus ?? []).filter(Boolean).map(xy), [focus]);
  const refit = useCallback(() => {
    setView(fitView(focusPts, aspect, t.box, focusPts.length ? 0.22 : 0.02, focusPts.length ? 1000 : 0));
    setUserMoved(false);
  }, [focusPts, aspect, t.box]);
  // Fit on mount and whenever fitKey changes. While the user hasn't panned, follow the focus
  // points: refit only when one leaves the inner part of the view, so the map doesn't jump.
  const lastKey = useRef(undefined);
  const focusSig = JSON.stringify(focusPts.map((p) => p.map(Math.round)));
  useEffect(() => {
    if (lastKey.current !== fitKey || !view) {
      lastKey.current = fitKey;
      refit();
      return;
    }
    if (userMoved || !focusPts.length) return;
    const hh = view.w * aspect;
    const inside = focusPts.every(([x, y]) => Math.abs(x - view.cx) < view.w * 0.4 && Math.abs(y - view.cy) < hh * 0.4);
    const next = fitView(focusPts, aspect, t.box, 0.22, 1000);
    if (!inside || view.w > next.w * 2.2) setView(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, focusSig]);
  useEffect(() => {
    if (!userMoved) refit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aspect]);

  const v = view ?? fitView([], aspect, t.box, 0.02, 0);
  const h = v.w * aspect;
  const upp = v.w / size.w; // map units (metres) per screen pixel
  const vb = `${v.cx - v.w / 2} ${v.cy - h / 2} ${v.w} ${h}`;

  const toMap = (clientX, clientY) => {
    const r = wrap.current.getBoundingClientRect();
    return [v.cx - v.w / 2 + ((clientX - r.left) / r.width) * v.w, v.cy - h / 2 + ((clientY - r.top) / r.height) * h];
  };
  const zoomAt = (factor, clientX, clientY) => {
    setUserMoved(true);
    setView((cur) => {
      const c = cur ?? v;
      const w = Math.min(Math.max(c.w * factor, 250), 9000);
      if (clientX == null) return { ...c, w };
      const [mx, my] = toMap(clientX, clientY);
      const k = w / c.w;
      return { cx: mx + (c.cx - mx) * k, cy: my + (c.cy - my) * k, w };
    });
  };

  const onWheel = (e) => {
    e.preventDefault();
    zoomAt(Math.exp(e.deltaY * 0.0015), e.clientX, e.clientY);
  };
  useEffect(() => {
    const el = wrap.current;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const onPointerDown = (e) => {
    if (e.target.closest('.dm-hit, .map-controls')) return;
    wrap.current.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    gesture.current = { start: [e.clientX, e.clientY], view: v, moved: false, dist: null };
  };
  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, [e.clientX, e.clientY]);
    const g = gesture.current;
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      const d = Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]);
      if (g.dist == null) g.dist = d;
      else {
        const mid = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
        zoomAt(g.dist / d, mid[0], mid[1]);
        g.dist = d;
      }
      g.moved = true;
      return;
    }
    const dx = e.clientX - g.start[0];
    const dy = e.clientY - g.start[1];
    if (!g.moved && Math.hypot(dx, dy) < 5) return;
    g.moved = true;
    setUserMoved(true);
    const k = g.view.w / size.w;
    setView({ ...g.view, cx: g.view.cx - dx * k, cy: g.view.cy - dy * k });
  };
  const onPointerUp = (e) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) gesture.current = null;
    if (g && !g.moved && onPick) {
      const [x, y] = toMap(e.clientX, e.clientY);
      onPick(toLatLng(x, -y));
    }
  };

  const s = upp; // marker scale
  return (
    <div className={`map demo-map ${onPick ? 'map-picking' : ''} ${compact ? 'map-compact' : ''} ${still ? 'map-still' : ''}`} ref={wrap} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <svg viewBox={vb} preserveAspectRatio="xMidYMid meet" role="img" aria-label={label}>
        <Base t={t} upp={Math.round(upp * 4) / 4 || 0.25} />
        <g className="dm-paths">
          {paths.map((p) => (
            <path key={p.id} className={`dm-path dm-path-${p.tone ?? 'active'}`} d={pathOf(p.points.map((q) => xy(Array.isArray(q) ? { lat: q[0], lng: q[1] } : q)))} strokeWidth={(p.tone === 'active' ? 5 : p.tone === 'trail' ? 3 : 3) * s} strokeDasharray={p.dashed ? `${7 * s} ${6 * s}` : undefined} />
          ))}
        </g>
        {shop && <ShopMark at={xy(shop)} s={s} name={compact ? null : shop.name} />}
        {drops.map((d) => (
          <DropMark key={d.id} d={d} at={xy(d)} s={s} onClick={onDropClick} />
        ))}
        {riders
          .filter((r) => r.lat != null)
          .map((r) => (
            <RiderMark key={r.id} r={r} at={xy(r)} s={s} onClick={onRiderClick} />
          ))}
        {pick && <PickMark at={xy(pick)} s={s} />}
      </svg>
      <div className="map-controls">
        <button type="button" className="icon-btn" aria-label="Zoom in" onClick={() => zoomAt(1 / 1.5)}>
          <Icon name="plus" size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label="Zoom out" onClick={() => zoomAt(1.5)}>
          <Icon name="minus" size={16} />
        </button>
        {userMoved && (
          <button type="button" className="icon-btn" aria-label="Recenter" title="Recenter" onClick={refit}>
            <Icon name="navigation" size={15} />
          </button>
        )}
      </div>
      <div className="map-attrib">
        {(() => {
          const m = [100, 200, 500, 1000].find((x) => x / upp >= 60) ?? 1000;
          return (
            <span className="map-scale">
              <i style={{ width: Math.round(m / upp) }} />
              {m >= 1000 ? `${m / 1000} km` : `${m} m`}
            </span>
          );
        })()}
        Demo town, a fictional map
      </div>
    </div>
  );
}

function ShopMark({ at, s, name }) {
  return (
    <g className="dm-shop" transform={`translate(${at[0]} ${at[1]}) scale(${s})`}>
      <rect x={-14} y={-14} width={28} height={28} rx={8} className="dm-shop-tile" />
      <g transform="translate(-9 -9) scale(0.75)" className="dm-shop-glyph">
        <path d="M4 10v10h16V10M3 10l2-6h14l2 6H3Zm0 0a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M10 20v-5h4v5" />
      </g>
      {name && (
        <text className="dm-shop-label" y={-22} textAnchor="middle">
          {name}
        </text>
      )}
    </g>
  );
}

function DropMark({ d, at, s, onClick }) {
  const w = d.label ? Math.max(30, 8 + d.label.length * 7.4) : 22;
  if (d.tone === 'home') {
    return (
      <g className="dm-home" transform={`translate(${at[0]} ${at[1]}) scale(${s})`}>
        <circle r={24} className="dm-home-halo" />
        <path d="M0 0 -9 -14h18Z" className="dm-home-tail" />
        <circle cy={-24} r={14} className="dm-home-body" />
        <g transform="translate(-8 -32) scale(0.68)" className="dm-home-glyph">
          <path d="M4 11 12 4l8 7v9H4v-9Zm6 9v-5h4v5" />
        </g>
      </g>
    );
  }
  if (d.tone === 'done') {
    return <circle className="dm-done" cx={at[0]} cy={at[1]} r={4 * s} />;
  }
  return (
    <g className={`dm-drop dm-drop-${d.tone ?? 'assigned'} ${d.selected ? 'is-selected' : ''} ${onClick ? 'dm-hit' : ''}`} transform={`translate(${at[0]} ${at[1]}) scale(${s})`} onClick={onClick ? () => onClick(d.id) : undefined} role={onClick ? 'button' : undefined} aria-label={onClick ? `Order ${d.label}` : undefined}>
      <path d={`M0 0 -6 -10H${-w / 2}a5 5 0 0 1 -5 -5V-29a5 5 0 0 1 5 -5H${w / 2}a5 5 0 0 1 5 5V-15a5 5 0 0 1 -5 5H6Z`} className="dm-drop-body" />
      <text y={-17.5} textAnchor="middle" className="dm-drop-label">
        {d.label}
      </text>
      <circle r={2.5} className="dm-drop-dot" />
    </g>
  );
}

function RiderMark({ r, at, s, onClick }) {
  const rot = r.heading ?? 0;
  return (
    <g className={`dm-rider ${r.selected ? 'is-selected' : ''} ${r.dim ? 'is-dim' : ''} ${onClick ? 'dm-hit' : ''}`} style={{ transform: `translate(${at[0]}px, ${at[1]}px)` }} onClick={onClick ? () => onClick(r.id) : undefined} role={onClick ? 'button' : undefined} aria-label={onClick ? `Rider ${r.label}` : undefined}>
      <g transform={`scale(${s})`}>
        {r.selected && <circle r={24} className="dm-rider-ring" />}
        {r.heading != null && (
          <g transform={`rotate(${rot})`}>
            <path d="M0 -25 6 -16H-6Z" className="dm-rider-heading" />
          </g>
        )}
        <circle r={15} className="dm-rider-body" />
        <g transform="translate(-9.6 -9.6) scale(0.8)" className="dm-rider-glyph">
          <path d={r.vehicle === 'bike' || r.vehicle === 'cycle' ? 'M3 17a3 3 0 1 0 6 0 3 3 0 0 0-6 0Zm12 0a3 3 0 1 0 6 0 3 3 0 0 0-6 0ZM6 17l4-7h5l3 7M10 10 8 6H6m9 4-1-4h2' : 'M5 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0Zm10 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM9 17h6M14 6h2l3 11M7 17l1.5-6H13l1 3'} />
        </g>
        {r.label && (
          <g transform="translate(0 30)">
            <rect x={-(r.label.length * 3.6 + 8)} y={-10} width={r.label.length * 7.2 + 16} height={20} rx={10} className="dm-rider-chip" />
            <text textAnchor="middle" dy={4} className="dm-rider-label">
              {r.label}
            </text>
          </g>
        )}
      </g>
    </g>
  );
}

function PickMark({ at, s }) {
  return (
    <g className="dm-pick" transform={`translate(${at[0]} ${at[1]}) scale(${s})`}>
      <circle r={18} className="dm-pick-halo" />
      <path d="M0 0C-3-8-11-13-11-21a11 11 0 0 1 22 0c0 8-8 13-11 21Z" className="dm-pick-body" />
      <circle cy={-21} r={4} className="dm-pick-dot" />
    </g>
  );
}
