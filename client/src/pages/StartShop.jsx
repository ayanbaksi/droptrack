// Create a new shop: name, location (pick on the map or type it) and time zone. Shows the
// shop code and the dispatcher key once.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KEYS, api, errorText } from '../lib/api.js';
import { useTitle } from '../lib/hooks.jsx';
import { useToast } from '../lib/toasts.jsx';
import MapView from '../components/Map.jsx';
import { Icon } from '../components/icons.jsx';
import { CopyButton, Logo, ThemeToggle } from '../components/ui.jsx';

export default function StartShop() {
  const navigate = useNavigate();
  const toast = useToast();
  const [f, setF] = useState({ name: '', address: '', lat: '', lng: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata' });
  const [done, setDone] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useTitle('Set up a shop');
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const pick = f.lat && f.lng && Number.isFinite(+f.lat) && Number.isFinite(+f.lng) ? { lat: +f.lat, lng: +f.lng } : null;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api('/shops', { method: 'POST', body: { ...f, lat: Number(f.lat), lng: Number(f.lng) } });
      setDone(res);
    } catch (err) {
      setError(err.code === 'invalid_field' && err.extra?.field === 'location' ? 'Set the shop location: click the map or type its coordinates.' : errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="board" style={{ overflow: 'auto' }}>
      <header className="topbar">
        <Logo small />
        <div className="topbar-right">
          <ThemeToggle />
        </div>
      </header>
      <div className="page-inner" style={{ maxWidth: 1080 }}>
        <div className="page-head">
          <div>
            <h1>Set up your shop</h1>
            <p>Takes a minute. You'll get a shop code for your riders and a dispatcher key for the board.</p>
          </div>
        </div>
        {done ? (
          <section className="card stack" style={{ maxWidth: 560 }}>
            <h2>{done.shop.name} is ready</h2>
            <p className="muted">Save the dispatcher key now: it is shown once. You can rotate it later in Settings.</p>
            <span className="label">Shop code (for riders)</span>
            <div className="secret">
              <span style={{ flex: 1 }}>{done.shop.code}</span>
              <CopyButton text={done.shop.code} toast={toast} />
            </div>
            <span className="label">Dispatcher key</span>
            <div className="secret">
              <span style={{ flex: 1 }}>{done.dispatcherKey}</span>
              <CopyButton text={done.dispatcherKey} toast={toast} />
            </div>
            <button
              className="btn btn-primary btn-lg"
              onClick={() => {
                localStorage.setItem(KEYS.dispatcher, done.dispatcherKey);
                navigate('/board/settings');
              }}
            >
              Open the board and add riders
            </button>
          </section>
        ) : (
          <form className="new-order" onSubmit={submit}>
            <div className="card stack">
              <label className="field">
                <span>Shop name</span>
                <input className="input" value={f.name} onChange={set('name')} maxLength={60} required placeholder="e.g. Corner Pharmacy" />
              </label>
              <label className="field">
                <span>Address</span>
                <input className="input" value={f.address} onChange={set('address')} maxLength={200} placeholder="Street, area, city" />
              </label>
              <div className="grid2">
                <label className="field">
                  <span>Latitude</span>
                  <input className="input mono" value={f.lat} onChange={set('lat')} inputMode="decimal" placeholder="12.9716" required />
                </label>
                <label className="field">
                  <span>Longitude</span>
                  <input className="input mono" value={f.lng} onChange={set('lng')} inputMode="decimal" placeholder="77.5946" required />
                </label>
              </div>
              <label className="field">
                <span>Time zone</span>
                <input className="input" value={f.timezone} onChange={set('timezone')} />
              </label>
              {error && (
                <p className="form-error">
                  <Icon name="alert" size={16} /> {error}
                </p>
              )}
              <button className="btn btn-primary btn-lg" disabled={busy || !f.name}>
                Create shop
              </button>
            </div>
            <div className="pick-map">
              <MapView mode="real" shop={null} pick={pick} onPick={(p) => setF((x) => ({ ...x, lat: String(p.lat), lng: String(p.lng) }))} focus={pick ? [pick] : null} fitKey={pick ? 'pick' : 'none'} label="Click to set the shop location" />
              <div className="pick-hint">Click the map to place your shop</div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
