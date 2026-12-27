// Plays one day back on the map. Collections and handovers happen at their recorded times;
// the ride between them is drawn along the road at a steady pace.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useBoard } from './BoardApp.jsx';
import { board as call, errorText } from '../lib/api.js';
import { useTitle } from '../lib/hooks.jsx';
import MapView from '../components/Map.jsx';
import { Icon } from '../components/icons.jsx';
import { Empty, ErrorState, Segmented, Spinner } from '../components/ui.jsx';
import { along, haversine } from '../../../shared/geo.js';
import { fmtTime } from '../../../shared/format.js';

const MIN = 60_000;
const dayName = (key, opts = { weekday: 'long', day: 'numeric', month: 'long' }) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-IN', { ...opts, timeZone: 'UTC' });

/** Where a rider is at `t`: on a leg, or standing where the last one ended. */
function positionAt(legs, t) {
  let last = null;
  for (const l of legs) {
    if (l.from > t) break;
    last = l;
  }
  if (!last) return null;
  const k = Math.min(1, (t - last.from) / (last.to - last.from));
  const p = along(last.points, k * last.length);
  return { lat: p.lat, lng: p.lng, heading: k < 1 ? p.heading : null, leg: k < 1 ? last : null, idle: k >= 1 };
}

/** The moment with the most orders open: the interesting part of the day, so start near it. */
function busiest(data) {
  let best = [0, data.from + 15 * MIN];
  for (const { createdAt: x } of data.orders) {
    const n = data.orders.filter((o) => o.createdAt <= x && x < (o.closedAt ?? Infinity)).length;
    if (n > best[0]) best = [n, x];
  }
  return Math.max(data.from + 15 * MIN, best[1]);
}

export default function Replay() {
  const b = useBoard();
  const [day, setDay] = useState('');
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useTitle('Replay');
  useEffect(() => {
    let stop = false;
    setError(null);
    call(`/replay${day ? `?day=${day}` : ''}`)
      .then((d) => !stop && setData(d))
      .catch((e) => !stop && setError(e));
    return () => {
      stop = true;
    };
  }, [day, attempt]);
  if (error)
    return (
      <main className="page">
        <ErrorState onRetry={() => setAttempt((n) => n + 1)}>{errorText(error)}</ErrorState>
      </main>
    );
  if (!data) return <Spinner label="Rebuilding the day" />;
  if (!data.day)
    return (
      <main className="page">
        <Empty icon="clock" title="No finished deliveries yet">
          Once a day has deliveries, you can play it back here.
        </Empty>
      </main>
    );
  return <Player key={data.day} data={data} shop={b.shop} onDay={setDay} />;
}

function Player({ data, shop, onDay }) {
  const tz = shop.timezone;
  const [t, setT] = useState(() => busiest(data) - 15 * MIN);
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [speed, setSpeed] = useState(5);

  // One second on screen is `speed` minutes of the day, at about 30 frames a second.
  const at = useRef(t);
  at.current = t;
  useEffect(() => {
    if (!playing) return;
    let prev = performance.now();
    let raf = requestAnimationFrame(function frame(ts) {
      if (ts - prev >= 32) {
        const next = at.current + Math.min(200, ts - prev) * 60 * speed;
        prev = ts;
        setT(Math.min(next, data.to));
        if (next >= data.to) return setPlaying(false);
      }
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, data.to]);

  const byRider = useMemo(() => {
    const m = new Map(data.riders.map((r) => [r.id, []]));
    for (const l of data.legs) {
      const points = l.points.map(([lat, lng]) => ({ lat, lng }));
      m.get(l.riderId)?.push({ ...l, points, length: points.reduce((a, p, i) => (i ? a + haversine(points[i - 1], p) : 0), 0) });
    }
    return m;
  }, [data]);

  // Open orders through the day, for the shape behind the slider.
  const load = useMemo(() => {
    const n = 120;
    const out = Array.from({ length: n }, (_, i) => {
      const x = data.from + ((i + 0.5) / n) * (data.to - data.from);
      return data.orders.filter((o) => o.createdAt <= x && x < (o.closedAt ?? Infinity)).length;
    });
    return { n, out, max: Math.max(1, ...out) };
  }, [data]);

  const open = data.orders.filter((o) => o.createdAt <= t && t < (o.closedAt ?? Infinity));
  const closed = data.orders.filter((o) => o.closedAt && o.closedAt <= t);
  const delivered = closed.filter((o) => o.status === 'delivered');
  const late = delivered.filter((o) => o.late).length;
  const name = (id) => data.riders.find((r) => r.id === id)?.name.split(' ')[0];

  const riders = [];
  const paths = [];
  for (const r of data.riders) {
    const p = positionAt(byRider.get(r.id), t);
    if (!p) continue;
    const home = p.idle && haversine(p, shop) < 40;
    if (!home) riders.push({ id: r.id, lat: p.lat, lng: p.lng, heading: p.heading, vehicle: r.vehicle, label: r.name.split(' ')[0] });
    if (p.leg?.loaded) paths.push({ id: r.id, points: p.leg.points, tone: 'active' });
  }
  const drops = [
    ...closed.filter((o) => o.status !== 'cancelled').map((o) => ({ id: o.id, lat: o.lat, lng: o.lng, tone: 'done' })),
    ...open.map((o) => ({ id: o.id, lat: o.lat, lng: o.lng, label: String(o.number), tone: t > o.promisedAt ? 'late' : o.pickedUpAt && o.pickedUpAt <= t ? 'onboard' : 'new' })),
  ];

  const feed = useMemo(() => {
    const e = [];
    for (const o of data.orders) {
      e.push({ at: o.createdAt, id: `${o.id}n`, o, text: `ordered by ${o.customerName.split(' ')[0]}`, tone: '' });
      if (o.status === 'delivered') e.push({ at: o.closedAt, id: `${o.id}d`, o, text: `delivered by ${name(o.riderId)}${o.late ? `, ${Math.max(1, Math.round((o.closedAt - o.promisedAt) / MIN))} min late` : ''}`, tone: o.late ? 'late' : 'good' });
      else if (o.closedAt) e.push({ at: o.closedAt, id: `${o.id}f`, o, text: `${o.status}${o.reason ? `: ${o.reason}` : ''}`, tone: 'bad' });
    }
    return e.sort((x, y) => x.at - y.at);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = feed.filter((e) => e.at <= t).slice(-9).reverse();
  const nextLate = data.orders.filter((o) => o.late && o.promisedAt - 5 * MIN > t).sort((x, y) => x.promisedAt - y.promisedAt)[0];

  return (
    <main className="replay">
      <div className="replay-stage">
        <MapView mode={shop.mapMode} shop={shop} riders={riders} drops={drops} paths={paths} fitKey="replay" label={`Replay of ${dayName(data.day)}`} still />
        <div className="replay-clock">
          <strong className="num">{fmtTime(t, tz)}</strong>
          <label>
            <span className="sr-only">Day to replay</span>
            <select value={data.day} onChange={(e) => onDay(e.target.value)}>
              {data.days.map((d) => (
                <option key={d.day} value={d.day}>
                  {dayName(d.day)}, {d.count} orders
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <aside className="replay-side" aria-label="The day so far">
        <dl className="replay-facts">
          <div>
            <dt>Open now</dt>
            <dd className="num">{open.length}</dd>
          </div>
          <div>
            <dt>Delivered</dt>
            <dd className="num">{delivered.length}</dd>
          </div>
          <div>
            <dt>Of them late</dt>
            <dd className={`num ${late ? 'is-late' : ''}`}>{late}</dd>
          </div>
        </dl>
        <ol className="replay-feed">
          {shown.map((e) => (
            <li key={e.id} className={e.tone && `is-${e.tone}`}>
              <time className="num">{fmtTime(e.at, tz)}</time>
              <span>
                <b className="num">#{e.o.number}</b> {e.text}
              </span>
            </li>
          ))}
          {!shown.length && <li className="muted">The first order has not come in yet.</li>}
        </ol>
      </aside>
      <div className="replay-bar">
        <button type="button" className="btn btn-primary replay-play" data-play={playing ? 'playing' : 'paused'} onClick={() => (t >= data.to && setT(data.from), setPlaying(!playing))}>
          <Icon name={playing ? 'pause' : 'play'} size={18} /> {playing ? 'Pause' : 'Play'}
        </button>
        <div className="replay-scrub">
          <svg viewBox={`0 0 ${load.n} 40`} preserveAspectRatio="none" aria-hidden="true">
            {load.out.map((v, i) => (
              <rect key={i} x={i + 0.1} width={0.8} y={40 - (v / load.max) * 38} height={(v / load.max) * 38} className={data.from + (i / load.n) * (data.to - data.from) <= t ? 'past' : ''} />
            ))}
          </svg>
          <input type="range" min={data.from} max={data.to} step={MIN} value={t} onChange={(e) => setT(Number(e.target.value))} aria-label="Time of day" aria-valuetext={fmtTime(t, tz)} />
        </div>
        <Segmented
          label="Playback speed"
          value={speed}
          onChange={setSpeed}
          options={[
            { value: 1, label: 'Slow' },
            { value: 5, label: 'Normal' },
            { value: 20, label: 'Fast' },
          ]}
        />
        <button type="button" className="btn" disabled={!nextLate} onClick={() => (setT(nextLate.promisedAt - 4 * MIN), setSpeed(1), setPlaying(true))}>
          Next late order
        </button>
        <p className="replay-note">Bars show how many orders were open. Pick-ups and handovers are as recorded; the ride between them is estimated.</p>
      </div>
    </main>
  );
}
