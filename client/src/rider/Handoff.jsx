// The handoff: the customer reads out the 4-digit code from their tracking page and the rider
// types it in. Five wrong tries lock the handoff until the shop confirms. A proof photo is
// optional (downscaled on the phone before upload).
import { useEffect, useState } from 'react';
import { errorText } from '../lib/api.js';
import { Icon } from '../components/icons.jsx';
import { fmtMoney } from '../../../shared/format.js';

async function shrink(file, max = 1024) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = url;
    });
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function Handoff({ order, online, onClose, onDeliver }) {
  const [code, setCode] = useState('');
  const [photo, setPhoto] = useState(null);
  const [error, setError] = useState('');
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(order.handoffAttemptsLeft);
  const locked = order.handoffLocked || left <= 0;

  const press = (d) => {
    setError('');
    setCode((c) => (d === 'back' ? c.slice(0, -1) : c.length < 4 ? c + d : c));
  };
  useEffect(() => {
    const onKey = (e) => {
      if (/^\d$/.test(e.key)) press(e.key);
      if (e.key === 'Backspace') press('back');
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async () => {
    setBusy(true);
    const res = await onDeliver({ code, photo: photo ?? undefined });
    if (!res.ok) {
      setError(errorText(res.error));
      if (res.error?.extra?.attemptsLeft != null) setLeft(res.error.extra.attemptsLeft);
      if (res.error?.code === 'locked') setLeft(0);
      setShake(true);
      setTimeout(() => setShake(false), 450);
      setCode('');
      setBusy(false);
    }
  };

  return (
    <div className="sheet-backdrop" style={{ placeItems: 'stretch', padding: 0 }}>
      <div className="phone" style={{ width: '100%', minHeight: '100%', overflow: 'auto' }} role="dialog" aria-modal="true" aria-label={`Hand over order ${order.number}`}>
        <header className="phone-head">
          <button className="icon-btn" onClick={onClose} aria-label="Back">
            <Icon name="chevronLeft" size={18} />
          </button>
          <div className="title">
            <strong>Hand over #{order.number}</strong>
            <span>{order.customerName}</span>
          </div>
        </header>
        <main className="phone-body">
          <div className="handoff">
            <div>
              <h1>Ask for the 4-digit code</h1>
              <p className="muted" style={{ marginTop: 6 }}>
                It's on the customer's tracking page. No code, no handoff.
              </p>
            </div>
            <div className={`code-input ${shake ? 'shake' : ''} ${error && !busy ? 'bad' : ''}`} aria-live="polite" aria-label={`${code.length} of 4 digits entered`}>
              {[0, 1, 2, 3].map((i) => (
                <span key={i} className={i < code.length ? 'filled' : i === code.length && !locked ? 'cursor' : ''}>
                  {code[i] ?? ''}
                </span>
              ))}
            </div>
            {locked ? (
              <p className="form-error">
                <Icon name="lock" size={16} /> Locked after 5 wrong codes. Call the shop: they can confirm the delivery from the board.
              </p>
            ) : (
              <p className={`attempts ${left <= 2 ? 'low' : ''}`}>{error ? error : `${left} ${left === 1 ? 'try' : 'tries'} left`}</p>
            )}
            {order.demoCode && !locked && (
              <p className="demo-hint">
                Demo town: this customer's code is <b>{order.demoCode}</b>
              </p>
            )}
            <div className="keypad" aria-label="Keypad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                <button key={d} type="button" onClick={() => press(d)} disabled={locked}>
                  {d}
                </button>
              ))}
              <button type="button" className="k-ghost" onClick={() => setCode('')} disabled={locked}>
                Clear
              </button>
              <button type="button" onClick={() => press('0')} disabled={locked}>
                0
              </button>
              <button type="button" className="k-ghost" onClick={() => press('back')} aria-label="Delete" disabled={locked}>
                <Icon name="chevronLeft" size={22} />
              </button>
            </div>
            <div className="photo-row">
              {photo && <img className="photo-thumb" src={photo} alt="Proof of delivery preview" />}
              <label className="photo-btn">
                <Icon name="camera" size={20} />
                {photo ? 'Retake photo' : 'Add a proof photo (optional)'}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setPhoto(await shrink(f).catch(() => null));
                  }}
                />
              </label>
            </div>
            {order.payment === 'cod' && (
              <div className="cod" style={{ width: '100%' }}>
                <Icon name="cash" size={18} /> Collect before handing over
                <strong>{fmtMoney(order.codAmount)}</strong>
              </div>
            )}
            <button className="btn btn-primary btn-lg btn-block" disabled={code.length !== 4 || busy || locked} onClick={submit}>
              <Icon name="check" size={20} /> {online ? 'Confirm delivery' : 'Confirm (sends when online)'}
            </button>
          </div>
        </main>
      </div>
    </div>
  );
}
