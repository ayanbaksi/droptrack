// The parcels most likely to miss their promise, on one shared time axis: a band for when
// each will probably arrive, a tick for what was promised, and a button when another rider
// can bring it sooner.
import { useCallback, useEffect, useState } from 'react';
import { board as call } from '../lib/api.js';
import { useServerNow, useStored } from '../lib/hooks.jsx';
import { Icon } from '../components/icons.jsx';
import { fmtTime } from '../../../shared/format.js';
import { spreadMs } from '../../../shared/risk.js';

const MIN = 60_000;
const ROWS = 5;
const WORD = { high: 'Likely late', watch: 'Tight', ok: 'On track' };

export default function Arrivals({ tz, orders, riders, onOpen, onMove }) {
  const [items, setItems] = useState(null);
  const [open, setOpen] = useStored('droptrack:arrivals', true);
  const now = useServerNow(1000);
  const load = useCallback(() => {
    if (document.hidden) return;
    call('/radar')
      .then((r) => setItems(r.items))
      .catch(() => {});
  }, []);
  // Reload when an order changes hands, and every few seconds as arrival times move.
  const sig = orders.map((o) => `${o.id}${o.status}${o.riderId}`).join();
  useEffect(load, [load, sig]);
  useEffect(() => {
    if (!open) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load, open]);

  const live = (items ?? []).filter((i) => orders.some((o) => o.id === i.id));
  const risky = live.filter((i) => i.level !== 'ok').length;
  const rows = live.slice(0, ROWS);
  const span = Math.min(60, Math.max(8, ...rows.map((i) => (Math.max(i.etaAt + spreadMs(i.etaAt, now), i.promisedAt) - now) / MIN))) * MIN;
  const x = (t) => `${Math.min(100, Math.max(0, ((t - now) / span) * 100))}%`;
  const step = span > 40 * MIN ? 15 : span > 16 * MIN ? 5 : 2;
  const ticks = [];
  for (let m = step; m * MIN < span * 0.97; m += step) ticks.push(m);

  return (
    <section className={`arrivals ${open ? '' : 'is-closed'}`} aria-label="Parcels to watch">
      <button type="button" className="arrivals-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <h2>Parcels to watch</h2>
        <span className={risky ? 'arrivals-risk' : 'muted'}>{items === null ? '' : risky ? `${risky} of ${live.length} may be late` : live.length ? `All ${live.length} on track` : 'Nothing on the way'}</span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <div className="arrivals-body">
          {rows.length > 0 && (
            <div className="arr-axis" aria-hidden="true">
              <span className="arr-track">
                <i style={{ left: 0 }}>now</i>
                {ticks.map((m) => (
                  <i key={m} style={{ left: `${((m * MIN) / span) * 100}%` }}>
                    {m} min
                  </i>
                ))}
              </span>
            </div>
          )}
          {rows.map((i) => {
            const s = spreadMs(i.etaAt, now);
            return (
              <div key={i.id} className={`arr arr-${i.level}`}>
                <button type="button" className="arr-who" onClick={() => onOpen(i.id)}>
                  <b className="num">#{i.number}</b> {i.customerName.split(' ')[0]}
                  <small>{i.guess ? 'waiting' : riders[i.riderId]?.name.split(' ')[0]}</small>
                </button>
                <span className="arr-track" role="img" aria-label={`Expected ${fmtTime(i.etaAt, tz)}, promised ${fmtTime(i.promisedAt, tz)}`}>
                  <i className="arr-band" style={{ left: x(i.etaAt - s), right: `calc(100% - ${x(i.etaAt + s)})` }} />
                  <i className="arr-eta" style={{ left: x(i.etaAt) }} />
                  <i className="arr-due" style={{ left: x(i.promisedAt) }} title={`Promised ${fmtTime(i.promisedAt, tz)}`} />
                </span>
                {i.rescue ? (
                  <button type="button" className="btn btn-sm arr-move" onClick={() => onMove(i.id, i.rescue.riderId)} title={`${i.rescue.name} would arrive ${i.rescue.savesMin} min sooner`}>
                    Give to {i.rescue.name.split(' ')[0]}, {i.rescue.savesMin} min sooner
                  </button>
                ) : (
                  <span className="arr-word">
                    {WORD[i.level]} <b className="num">{Math.round(i.chance * 100)}%</b>
                  </span>
                )}
              </div>
            );
          })}
          {items && !rows.length && <p className="muted arr-none">Parcels appear here once a rider has them.</p>}
          {rows.length > 0 && <p className="arr-key">The band is the likely arrival, the tick is the promise, and the percentage is the chance of being late.</p>}
        </div>
      )}
    </section>
  );
}
