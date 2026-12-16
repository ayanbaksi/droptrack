// Analytics charts, drawn as plain SVG: stacked columns (deliveries per day by rider) and a
// line with a dashed target (on-time %). Each chart has a table-view twin, a legend for 2+
// series, and a tooltip that works on hover and with the keyboard (focus the plot, then use
// the arrow keys). Specs follow the dataviz method: columns <= 24px with 4px rounded tops and
// a 2px surface gap, 2px lines, hairline grid, text never in a series colour.
import { useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';

function useWidth(initial = 640) {
  const ref = useRef(null);
  const [w, setW] = useState(initial);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

function niceMax(v, steps = 4) {
  if (!(v > 0)) return steps;
  const raw = v / steps;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  return step * steps;
}

export function ChartCard({ title, subtitle, legend, table, children, className = '' }) {
  const [view, setView] = useState('chart');
  return (
    <figure className={`chart-card ${className}`}>
      <header className="chart-head">
        <div>
          <figcaption className="chart-title">{title}</figcaption>
          {subtitle && <p className="chart-sub">{subtitle}</p>}
        </div>
        {table && (
          <button type="button" className="btn btn-sm btn-quiet" onClick={() => setView(view === 'chart' ? 'table' : 'chart')} aria-pressed={view === 'table'}>
            <Icon name={view === 'chart' ? 'table' : 'chart'} size={15} />
            {view === 'chart' ? 'Table' : 'Chart'}
          </button>
        )}
      </header>
      {view === 'chart' && legend}
      {view === 'chart' ? children : <div className="chart-table-wrap">{table}</div>}
    </figure>
  );
}

export function Legend({ items, kind = 'rect' }) {
  return (
    <ul className="legend">
      {items.map((it) => (
        <li key={it.id}>
          <span className={`legend-key legend-${kind}`} style={{ '--c': it.color }} />
          {it.name}
        </li>
      ))}
    </ul>
  );
}

function Tooltip({ x, y, width, title, rows }) {
  const left = Math.min(Math.max(8, x + 14), width - 190);
  return (
    <div className="chart-tip" style={{ left, top: Math.max(0, y) }} role="presentation">
      <div className="chart-tip-title">{title}</div>
      {rows.map((r) => (
        <div key={r.name} className="chart-tip-row">
          {r.color && <span className={`tip-key ${r.kind === 'line' ? 'tip-line' : ''}`} style={{ '--c': r.color }} />}
          <strong>{r.value}</strong>
          <span>{r.name}</span>
        </div>
      ))}
    </div>
  );
}

const M = { top: 12, right: 12, bottom: 26, left: 34 };

/** Stacked columns. data: [{ key, label, values: { [seriesId]: n } }] */
export function StackedColumns({ data, series, height = 240, ariaLabel }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState(null);
  const plotW = width - M.left - M.right;
  const plotH = height - M.top - M.bottom;
  const totals = data.map((d) => series.reduce((a, s) => a + (d.values[s.id] ?? 0), 0));
  const max = niceMax(Math.max(1, ...totals));
  const band = plotW / data.length;
  const colW = Math.min(24, Math.max(4, band * 0.62));
  const y = (v) => plotH - (v / max) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  const every = Math.ceil(data.length / Math.max(2, Math.floor(plotW / 64)));
  const GAP = 2;

  const onKey = (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      setActive((a) => Math.min(data.length - 1, Math.max(0, (a ?? data.length - 1) + (e.key === 'ArrowRight' ? 1 : -1))));
    }
    if (e.key === 'Escape') setActive(null);
  };
  const a = active != null ? data[active] : null;
  return (
    <div className="chart" ref={ref} style={{ height }}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        <g transform={`translate(${M.left} ${M.top})`}>
          {ticks.map((t) => (
            <g key={t} transform={`translate(0 ${y(t)})`}>
              <line x2={plotW} className={t === 0 ? 'axis-base' : 'grid'} />
              <text x={-8} dy="0.32em" textAnchor="end" className="tick">
                {t}
              </text>
            </g>
          ))}
          <g tabIndex={0} className="plot-focus" onKeyDown={onKey} onFocus={() => setActive((x) => x ?? data.length - 1)} onBlur={() => setActive(null)} onPointerLeave={() => setActive(null)} aria-label={`${ariaLabel}. Use left and right arrow keys to read each day.`}>
            <rect width={plotW} height={plotH} fill="transparent" />
            {data.map((d, i) => {
              const cx = i * band + band / 2;
              let acc = 0;
              const segs = series
                .map((s) => ({ s, v: d.values[s.id] ?? 0 }))
                .filter((x) => x.v > 0)
                .map((x, j, arr) => {
                  const y0 = y(acc);
                  acc += x.v;
                  const y1 = y(acc);
                  const top = j === arr.length - 1;
                  const h = Math.max(0, y0 - y1 - (top ? 0 : GAP));
                  return { ...x, y: top ? y1 : y1 + GAP, h, top };
                });
              return (
                <g key={d.key} className={`col ${active === i ? 'is-active' : ''} ${active != null && active !== i ? 'is-dim' : ''}`} onPointerEnter={() => setActive(i)}>
                  <rect x={i * band} width={band} height={plotH} fill="transparent" />
                  {segs.map((sg) => (
                    <path key={sg.s.id} d={roundTop(cx - colW / 2, sg.y, colW, sg.h, sg.top ? Math.min(4, sg.h) : 0)} fill={sg.s.color} />
                  ))}
                </g>
              );
            })}
          </g>
          {data.map((d, i) =>
            i % every === (data.length - 1) % every ? (
              <text key={d.key} x={i * band + band / 2} y={plotH + 18} textAnchor="middle" className="tick">
                {d.label}
              </text>
            ) : null,
          )}
        </g>
      </svg>
      {a && (
        <Tooltip
          x={M.left + active * band + band / 2}
          y={M.top + 4}
          width={width}
          title={`${a.label}: ${totals[active]} delivered`}
          rows={series.map((s) => ({ name: s.name, value: a.values[s.id] ?? 0, color: s.color }))}
        />
      )}
    </div>
  );
}

function roundTop(x, y, w, h, r) {
  if (h <= 0) return '';
  if (!r) return `M${x} ${y}h${w}v${h}h${-w}Z`;
  return `M${x} ${y + h}V${y + r}a${r} ${r} 0 0 1 ${r} ${-r}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}V${y + h}Z`;
}

/** Single-series line with an optional dashed reference line. data: [{ key, label, value }] */
export function LineChart({ data, height = 220, color, target, min = 0, max = 100, format = (v) => v, name, ariaLabel }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState(null);
  const right = target ? 86 : 16;
  const plotW = width - M.left - right;
  const plotH = height - M.top - M.bottom;
  const x = (i) => (data.length < 2 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const y = (v) => plotH - ((v - min) / (max - min)) * plotH;
  const pts = data.map((d, i) => (d.value == null ? null : [x(i), y(d.value)]));
  let dPath = '';
  let pen = false;
  for (const p of pts) {
    if (!p) {
      pen = false;
      continue;
    }
    dPath += `${pen ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
    pen = true;
  }
  const span = max - min;
  const steps = span % 10 === 0 && span / 10 <= 6 ? span / 10 : 4;
  const ticks = Array.from({ length: steps + 1 }, (_, i) => min + (span * i) / steps);
  const every = Math.ceil(data.length / Math.max(2, Math.floor(plotW / 64)));
  const lastIdx = pts.findLastIndex((p) => p);
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (data.length - 1));
    setActive(Math.min(data.length - 1, Math.max(0, i)));
  };
  const onKey = (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      setActive((a) => Math.min(data.length - 1, Math.max(0, (a ?? data.length - 1) + (e.key === 'ArrowRight' ? 1 : -1))));
    }
  };
  const a = active != null ? data[active] : null;
  return (
    <div className="chart" ref={ref} style={{ height }}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        <g transform={`translate(${M.left} ${M.top})`}>
          {ticks.map((t) => (
            <g key={t} transform={`translate(0 ${y(t)})`}>
              <line x2={plotW} className={t === min ? 'axis-base' : 'grid'} />
              <text x={-8} dy="0.32em" textAnchor="end" className="tick">
                {format(t)}
              </text>
            </g>
          ))}
          {target && (
            <g transform={`translate(0 ${y(target.value)})`}>
              <line x2={plotW} className="ref-line" />
              <text x={plotW + 6} dy="0.32em" className="ref-label">
                {target.name} {format(target.value)}
              </text>
            </g>
          )}
          {data.map((d, i) =>
            i % every === (data.length - 1) % every ? (
              <text key={d.key} x={x(i)} y={plotH + 18} textAnchor="middle" className="tick">
                {d.label}
              </text>
            ) : null,
          )}
          <path d={dPath} className="line" stroke={color} />
          {active != null && <line x1={x(active)} x2={x(active)} y2={plotH} className="crosshair" />}
          {[active ?? lastIdx].filter((i) => i != null && i >= 0 && pts[i]).map((i) => (
            <circle key={i} cx={pts[i][0]} cy={pts[i][1]} r={4} fill={color} className="dot" />
          ))}
          <rect width={plotW} height={plotH} fill="transparent" tabIndex={0} className="plot-focus" onPointerMove={onMove} onPointerLeave={() => setActive(null)} onKeyDown={onKey} onFocus={() => setActive((v) => v ?? data.length - 1)} onBlur={() => setActive(null)} aria-label={`${ariaLabel}. Use left and right arrow keys to read each day.`} />
        </g>
      </svg>
      {a && (
        <Tooltip
          x={M.left + x(active)}
          y={M.top + 4}
          width={width}
          title={a.label}
          rows={[{ name, value: a.value == null ? 'no deliveries' : format(a.value), color, kind: 'line' }, ...(target ? [{ name: target.name, value: format(target.value) }] : [])]}
        />
      )}
    </div>
  );
}

/** A thin meter whose fill carries severity. */
export function Meter({ value, max = 100, good = 90, warn = 75, label }) {
  const tone = value == null ? 'none' : value >= good ? 'good' : value >= warn ? 'warn' : 'bad';
  return (
    <span className={`meter meter-${tone}`} role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value ?? 0} aria-label={label}>
      <i style={{ width: `${Math.max(0, Math.min(100, ((value ?? 0) / max) * 100))}%` }} />
    </span>
  );
}
