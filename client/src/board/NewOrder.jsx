// Create an order: customer, drop location (click the map or type coordinates), items,
// payment, priority and the promised time.
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useBoard } from './BoardApp.jsx';
import { board as call, errorText } from '../lib/api.js';
import { serverNow } from '../lib/hooks.jsx';
import { useToast } from '../lib/toasts.jsx';
import MapView from '../components/Map.jsx';
import { Icon } from '../components/icons.jsx';
import { Segmented, Sheet } from '../components/ui.jsx';
import { addressPoint, demoTown, toLocal } from '../../../shared/demotown.js';
import { mulberry32 } from '../../../shared/rng.js';
import { fmtTime } from '../../../shared/format.js';

const PROMISES = [20, 30, 45, 60, 90];

function nearestStreet(p) {
  const town = demoTown();
  const q = toLocal(p);
  let best = null;
  for (const e of town.edges) {
    const a = town.nodes[e.a];
    const b = town.nodes[e.b];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y);
    if (!best || d < best.d) best = { d, name: e.name };
  }
  return best?.name;
}

export default function NewOrder({ onClose }) {
  const b = useBoard();
  const toast = useToast();
  const navigate = useNavigate();
  const demo = b.shop.mapMode === 'demo';
  const [f, setF] = useState({ customerName: '', address: '', lat: '', lng: '', items: '', notes: '', payment: 'prepaid', cod: '', priority: 'normal', promise: 45 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const pick = f.lat !== '' && f.lng !== '' && Number.isFinite(+f.lat) && Number.isFinite(+f.lng) ? { lat: +f.lat, lng: +f.lng } : null;
  const promisedAt = serverNow() + f.promise * 60_000;
  const rng = useMemo(() => mulberry32(Date.now() % 1e9), []);

  const onPick = (p) => {
    setF((x) => ({ ...x, lat: String(p.lat), lng: String(p.lng), address: x.address || (demo ? `${nearestStreet(p)}, Demo town` : x.address) }));
  };
  const randomDemo = () => {
    const a = addressPoint(demoTown(), rng);
    setF((x) => ({ ...x, lat: String(a.lat), lng: String(a.lng), address: `${a.address}, Demo town` }));
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { order } = await call('/orders', {
        method: 'POST',
        body: {
          customerName: f.customerName,
          address: f.address,
          lat: Number(f.lat),
          lng: Number(f.lng),
          items: f.items || undefined,
          notes: f.notes || undefined,
          payment: f.payment,
          codAmount: f.payment === 'cod' ? Math.round(Number(f.cod) * 100) : 0,
          priority: f.priority,
          promisedInMin: f.promise,
        },
      });
      toast({ title: `Order #${order.number} created`, body: order.status === 'assigned' ? 'Auto-assigned to a rider.' : 'Waiting in the queue.', tone: 'good' });
      navigate(`/board/orders/${order.id}`);
    } catch (err) {
      setError(err.code === 'invalid_field' && err.extra?.field === 'location' ? 'Pick the drop location on the map (or type its coordinates).' : errorText(err));
      setBusy(false);
    }
  };

  return (
    <Sheet title="New order" onClose={onClose} wide>
      <form className="new-order" onSubmit={submit}>
        <div className="stack">
          <div className="grid2">
            <label className="field">
              <span>Customer name</span>
              <input className="input" value={f.customerName} onChange={set('customerName')} maxLength={80} required placeholder="Full name" />
            </label>
            <label className="field">
              <span>Priority</span>
              <Segmented
                label="Priority"
                value={f.priority}
                onChange={set('priority')}
                options={[
                  { value: 'normal', label: 'Normal' },
                  { value: 'urgent', label: 'Urgent', icon: 'bolt' },
                ]}
              />
            </label>
          </div>
          <label className="field">
            <span>Address</span>
            <input className="input" value={f.address} onChange={set('address')} maxLength={200} required placeholder="House, street, landmark" />
          </label>
          <div className="grid2">
            <label className="field">
              <span>Latitude</span>
              <input className="input mono" value={f.lat} onChange={set('lat')} inputMode="decimal" placeholder="Click the map" />
            </label>
            <label className="field">
              <span>Longitude</span>
              <input className="input mono" value={f.lng} onChange={set('lng')} inputMode="decimal" placeholder="or type it" />
            </label>
          </div>
          <label className="field">
            <span>Items</span>
            <textarea className="input" value={f.items} onChange={set('items')} maxLength={500} placeholder="2 × sourdough, 1 × chocolate cake (500 g)" rows={2} />
          </label>
          <label className="field">
            <span>Notes for the rider</span>
            <input className="input" value={f.notes} onChange={set('notes')} maxLength={300} placeholder="Gate code, floor, landmark…" />
          </label>
          <div className="grid2">
            <div className="field">
              <span>Payment</span>
              <Segmented
                label="Payment"
                value={f.payment}
                onChange={set('payment')}
                options={[
                  { value: 'prepaid', label: 'Prepaid', icon: 'card' },
                  { value: 'cod', label: 'Cash', icon: 'cash' },
                ]}
              />
            </div>
            {f.payment === 'cod' && (
              <label className="field">
                <span>Collect (₹)</span>
                <input className="input num" value={f.cod} onChange={set('cod')} inputMode="numeric" required placeholder="450" pattern="[0-9]+(\.[0-9]{1,2})?" />
              </label>
            )}
          </div>
          <div className="field">
            <span>Promise delivery in</span>
            <div className="chips-row">
              {PROMISES.map((m) => (
                <button key={m} type="button" className={f.promise === m ? 'on' : ''} onClick={() => set('promise')(m)}>
                  {m} min
                </button>
              ))}
            </div>
            <small>
              By <b className="num">{fmtTime(promisedAt, b.shop.timezone)}</b>. If the live ETA passes this, the order is flagged late and the customer is told.
            </small>
          </div>
          {error && (
            <p className="form-error">
              <Icon name="alert" size={16} /> {error}
            </p>
          )}
          <div className="row">
            <button className="btn btn-primary btn-lg" disabled={busy}>
              <Icon name="plus" size={18} /> Create order
            </button>
            <span className="faint" style={{ fontSize: 12.5 }}>
              {b.shop.autoAssign ? 'Auto-assign is on.' : 'It will wait in the queue.'}
            </span>
          </div>
        </div>
        <div className="pick-map">
          <MapView mode={b.shop.mapMode} shop={b.shop} pick={pick} onPick={onPick} focus={pick ? [b.shop, pick] : [b.shop]} fitKey={pick ? 'picked' : 'shop'} compact label="Click to set the drop location" />
          <div className="pick-hint">
            {pick ? 'Drop set. Click again to move it.' : 'Click the map to set the drop.'}
            {demo && (
              <button type="button" className="btn btn-sm btn-quiet" style={{ marginLeft: 6 }} onClick={randomDemo}>
                Random address
              </button>
            )}
          </div>
        </div>
      </form>
    </Sheet>
  );
}
