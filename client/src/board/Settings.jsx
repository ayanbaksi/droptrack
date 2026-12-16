// Shop settings: details, operations (handling time, batch size, link expiry, auto-assign),
// riders and their PINs, the dispatcher key, and browser alerts.
import { useState } from 'react';
import { useBoard } from './BoardApp.jsx';
import { board as call, errorText } from '../lib/api.js';
import { useConfig, useTitle } from '../lib/hooks.jsx';
import { useToast } from '../lib/toasts.jsx';
import { pushSupported, subscribePush } from '../lib/push.js';
import { Icon, vehicleIcon } from '../components/icons.jsx';
import { Avatar, CopyButton, DemoBadge, Segmented, Sheet } from '../components/ui.jsx';
import { fmtDayTime } from '../../../shared/format.js';

const TIMEZONES = ['Asia/Kolkata', 'Asia/Dhaka', 'Asia/Karachi', 'Asia/Kathmandu', 'Asia/Colombo', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC'];
const VEHICLES = [
  { value: 'scooter', label: 'Scooter', icon: 'scooter' },
  { value: 'bike', label: 'Motorbike', icon: 'bike' },
  { value: 'cycle', label: 'Cycle', icon: 'bike' },
  { value: 'walk', label: 'On foot', icon: 'walk' },
];

export default function Settings() {
  const b = useBoard();
  const toast = useToast();
  const config = useConfig();
  const shop = b.shop;
  const [secret, setSecret] = useState(null);
  useTitle('Settings');

  const save = async (patch, msg = 'Saved') => {
    try {
      await call('/shop', { method: 'PATCH', body: patch });
      toast({ title: msg, tone: 'good', ttl: 2000 });
      return true;
    } catch (err) {
      toast({ title: "Couldn't save", body: errorText(err), tone: 'bad' });
      return false;
    }
  };
  const run = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      toast({ title: "That didn't work", body: errorText(err), tone: 'bad' });
      return null;
    }
  };

  return (
    <main className="page">
      <div className="page-inner">
        <div className="page-head">
          <div>
            <h1>Settings</h1>
            <p>
              Shop code <b className="mono">{shop.code}</b> · riders log in with this code and their own PIN.
            </p>
          </div>
          <span className="spacer" />
          {shop.isDemo && <DemoBadge>Demo shop: key and PINs are fixed</DemoBadge>}
        </div>
        <div className="settings-grid">
          <div className="stack">
            <ShopCard shop={shop} save={save} />
            <OpsCard shop={shop} save={save} />
          </div>
          <div className="stack">
            <RidersCard shop={shop} run={run} setSecret={setSecret} />
            <section className="card">
              <h2>Access and alerts</h2>
              <p className="muted">The dispatcher key opens this board. Rotating it signs out every open board, including this one.</p>
              <div className="setting-row">
                <div className="txt">
                  <strong>Dispatcher key</strong>
                  <span>{shop.keyRotatedAt ? `Last rotated ${fmtDayTime(shop.keyRotatedAt, shop.timezone)}` : 'Never rotated'}</span>
                </div>
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    run(async () => {
                      sessionStorage.setItem('droptrack:rotating', '1');
                      const { dispatcherKey } = await call('/shop/rotate-key', { method: 'POST' }).finally(() => setTimeout(() => sessionStorage.removeItem('droptrack:rotating'), 3000));
                      localStorage.setItem('droptrack:dk', dispatcherKey);
                      setSecret({ title: 'New dispatcher key', body: 'Save it somewhere safe: it is shown once. Other open boards are now signed out.', values: [{ label: 'Key', value: dispatcherKey }], reload: true });
                    })
                  }
                >
                  <Icon name="key" size={15} /> Rotate key
                </button>
              </div>
              <div className="setting-row">
                <div className="txt">
                  <strong>Browser alerts</strong>
                  <span>Get a notification when an order runs late, a delivery fails or a handoff is locked, even with this tab in the background.</span>
                </div>
                <button
                  className="btn btn-sm"
                  disabled={!pushSupported()}
                  onClick={() =>
                    run(async () => {
                      const subscription = await subscribePush(config?.vapidPublicKey).catch((e) => {
                        throw Object.assign(new Error(e.message), { code: e.message });
                      });
                      await call('/push/shop', { method: 'POST', body: { subscription } });
                      toast({ title: 'Alerts on for this browser', tone: 'good' });
                    })
                  }
                >
                  <Icon name="bell" size={15} /> {pushSupported() ? 'Turn on' : 'Not supported'}
                </button>
              </div>
              <div className="setting-row">
                <div className="txt">
                  <strong>Sign out of this board</strong>
                  <span>Removes the key from this browser.</span>
                </div>
                <button className="btn btn-sm btn-quiet" onClick={b.signOut}>
                  <Icon name="logout" size={15} /> Sign out
                </button>
              </div>
            </section>
          </div>
        </div>
      </div>
      {secret && <SecretSheet secret={secret} onClose={() => (secret.reload ? location.reload() : setSecret(null))} />}
    </main>
  );
}

function ShopCard({ shop, save }) {
  const [f, setF] = useState({ name: shop.name, address: shop.address ?? '', lat: String(shop.lat), lng: String(shop.lng), timezone: shop.timezone });
  const dirty = f.name !== shop.name || f.address !== (shop.address ?? '') || +f.lat !== shop.lat || +f.lng !== shop.lng || f.timezone !== shop.timezone;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <form
      className="card stack"
      onSubmit={(e) => {
        e.preventDefault();
        save({ name: f.name, address: f.address, lat: Number(f.lat), lng: Number(f.lng), timezone: f.timezone }, 'Shop details saved');
      }}
    >
      <div>
        <h2>Shop</h2>
        <p className="muted" style={{ fontSize: 13 }}>
          The shop's location is where every batch starts. Customers see the shop's name on their tracking page.
        </p>
      </div>
      <label className="field">
        <span>Name</span>
        <input className="input" value={f.name} onChange={set('name')} maxLength={60} required />
      </label>
      <label className="field">
        <span>Address</span>
        <input className="input" value={f.address} onChange={set('address')} maxLength={200} />
      </label>
      <div className="grid2">
        <label className="field">
          <span>Latitude</span>
          <input className="input mono" value={f.lat} onChange={set('lat')} inputMode="decimal" disabled={shop.mapMode === 'demo'} />
        </label>
        <label className="field">
          <span>Longitude</span>
          <input className="input mono" value={f.lng} onChange={set('lng')} inputMode="decimal" disabled={shop.mapMode === 'demo'} />
        </label>
      </div>
      <label className="field">
        <span>Time zone</span>
        <select className="input" value={f.timezone} onChange={set('timezone')}>
          {[...new Set([shop.timezone, ...TIMEZONES])].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <div className="row">
        <button className="btn btn-primary" disabled={!dirty}>
          Save shop
        </button>
        {shop.mapMode === 'demo' && <span className="faint" style={{ fontSize: 12.5 }}>The demo shop sits on Station Road in Demo town.</span>}
      </div>
    </form>
  );
}

function OpsCard({ shop, save }) {
  const [f, setF] = useState({ handlingSec: shop.handlingSec, batchSize: shop.batchSize, linkExpiryMin: shop.linkExpiryMin });
  const row = (key, title, help, unit, min, max) => (
    <div className="setting-row">
      <div className="txt">
        <strong>{title}</strong>
        <span>{help}</span>
      </div>
      <input className="input num" type="number" min={min} max={max} value={f[key]} onChange={(e) => setF((x) => ({ ...x, [key]: e.target.value }))} onBlur={() => Number(f[key]) !== shop[key] && save({ [key]: Number(f[key]) })} aria-label={title} />
      <span className="faint" style={{ width: 28, fontSize: 12.5 }}>
        {unit}
      </span>
    </div>
  );
  return (
    <section className="card">
      <h2>Operations</h2>
      <p className="muted">These feed the ETA and auto-assign maths. Changes apply from the next location update.</p>
      {row('handlingSec', 'Handling time per stop', 'Parking, stairs and the handoff. Added to every stop’s ETA.', 'sec', 30, 900)}
      {row('batchSize', 'Batch size', 'Most parcels one rider carries per trip.', 'max', 1, 8)}
      {row('linkExpiryMin', 'Tracking link expiry', 'How long a customer’s link keeps working after the order closes.', 'min', 15, 1440)}
      <div className="setting-row">
        <div className="txt">
          <strong>Auto-assign new orders</strong>
          <span>Give each new order to the rider it adds the least time for, the moment it’s created.</span>
        </div>
        <button className="switch" role="switch" aria-checked={shop.autoAssign} aria-label="Auto-assign new orders" onClick={() => save({ autoAssign: !shop.autoAssign }, shop.autoAssign ? 'Auto-assign off' : 'Auto-assign on')} />
      </div>
    </section>
  );
}

function RidersCard({ shop, run, setSecret }) {
  const b = useBoard();
  const riders = Object.values(b.riders);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [vehicle, setVehicle] = useState('scooter');
  return (
    <section className="card">
      <div className="row">
        <h2 style={{ flex: 1 }}>Riders</h2>
        {!shop.isDemo && (
          <button className="btn btn-sm btn-quiet" onClick={() => run(async () => {
            const { pins } = await call('/riders/rotate-pins', { method: 'POST' });
            setSecret({ title: 'New PINs for every rider', body: 'Each rider was signed out and needs their new PIN. They are shown once.', values: pins.map((p) => ({ label: p.name, value: p.pin })) });
          })}>
            <Icon name="refresh" size={14} /> Rotate all PINs
          </button>
        )}
        <button className="btn btn-sm" onClick={() => setAdding((x) => !x)}>
          <Icon name="plus" size={15} /> Add rider
        </button>
      </div>
      <p className="muted">PINs are stored hashed. A PIN is shown once, when it’s created or rotated.</p>
      {adding && (
        <form
          className="stack"
          style={{ padding: '4px 0 14px' }}
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              const { rider, pin } = await call('/riders', { method: 'POST', body: { name, vehicle } });
              setName('');
              setAdding(false);
              setSecret({ title: `${rider.name} can log in`, body: `Shop code and PIN for the rider app. The PIN is shown once.`, values: [{ label: 'Shop code', value: shop.code }, { label: 'PIN', value: pin }] });
            });
          }}
        >
          <label className="field">
            <span>Name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required placeholder="Rider's name" />
          </label>
          <Segmented label="Vehicle" value={vehicle} onChange={setVehicle} options={VEHICLES} />
          <div className="row">
            <button className="btn btn-primary" disabled={!name.trim()}>
              Add and show PIN
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {riders.map((r) => (
        <div key={r.id} className="rider-row">
          <Avatar name={r.name} colorIndex={r.colorIndex} size={34} />
          <div className="who">
            <strong>{r.name}</strong>
            <span>
              <Icon name={vehicleIcon(r.vehicle)} size={13} /> {VEHICLES.find((v) => v.value === r.vehicle)?.label} · {r.status === 'offline' ? 'off shift' : r.status === 'online' ? 'on shift' : 'on delivery'}
              {r.simulated ? ' · simulated' : ''}
            </span>
          </div>
          {!shop.isDemo && (
            <>
              <button className="btn btn-sm" onClick={() => run(async () => {
                const { pin } = await call(`/riders/${r.id}/rotate-pin`, { method: 'POST' });
                setSecret({ title: `New PIN for ${r.name}`, body: 'They were signed out of the rider app. Shown once.', values: [{ label: 'PIN', value: pin }] });
              })}>
                <Icon name="key" size={14} /> New PIN
              </button>
              <button className="icon-btn ghost" title="Remove rider" aria-label={`Remove ${r.name}`} onClick={() => confirm(`Remove ${r.name}? They will be signed out.`) && run(() => call(`/riders/${r.id}`, { method: 'PATCH', body: { active: false } }))}>
                <Icon name="x" size={16} />
              </button>
            </>
          )}
        </div>
      ))}
    </section>
  );
}

function SecretSheet({ secret, onClose }) {
  const toast = useToast();
  return (
    <Sheet title={secret.title} onClose={onClose} footer={<button className="btn btn-primary" onClick={onClose}>I saved it</button>}>
      <div className="stack">
        <p className="muted" style={{ fontSize: 13 }}>
          {secret.body}
        </p>
        {secret.values.map((v) => (
          <div key={v.label} className="stack" style={{ gap: 6 }}>
            <span className="label">{v.label}</span>
            <div className="secret">
              <span style={{ flex: 1 }}>{v.value}</span>
              <CopyButton text={v.value} toast={toast} />
            </div>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
