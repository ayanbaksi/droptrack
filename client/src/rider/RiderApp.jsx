// The rider app (phone-first PWA): shift on/off, stops in route order, live location while
// delivering, and the handoff with the customer's code. Location points and status changes
// go through an offline outbox, so a dead zone doesn't lose anything.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KEYS, api, errorText, rider as call } from '../lib/api.js';
import { ask, useLive } from '../lib/socket.js';
import { setServerNow, useConfig, useServerNow, useTitle } from '../lib/hooks.jsx';
import { useToast } from '../lib/toasts.jsx';
import { createOfflineQueue } from '../../../shared/offlineQueue.js';
import { createLocationThrottle } from '../../../shared/throttle.js';
import { fmtMoney, fmtTime } from '../../../shared/format.js';
import MapView from '../components/Map.jsx';
import Chat from '../components/Chat.jsx';
import { Icon, vehicleIcon } from '../components/icons.jsx';
import { ConnectionBanner, DemoBadge, Empty, LiveDot, Logo, Sheet, Spinner, ThemeToggle } from '../components/ui.jsx';
import Handoff from './Handoff.jsx';

const first = (n) => String(n ?? '').split(' ')[0];

export default function RiderApp() {
  const [token, setToken] = useState(() => localStorage.getItem(KEYS.rider));
  const signOut = useCallback(() => {
    localStorage.removeItem(KEYS.rider);
    setToken(null);
  }, []);
  if (!token)
    return (
      <RiderLogin
        onToken={(t) => {
          localStorage.setItem(KEYS.rider, t);
          setToken(t);
        }}
      />
    );
  return <RiderSession key={token} token={token} signOut={signOut} />;
}

function RiderLogin({ onToken }) {
  const config = useConfig();
  const demo = config?.demoCredentials;
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useTitle('Rider');
  const login = async (shopCode, p) => {
    setBusy(true);
    setError('');
    try {
      const res = await api('/rider/login', { method: 'POST', body: { shopCode, pin: p } });
      onToken(res.token);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <div className="phone">
      <header className="phone-head">
        <Logo small />
        <span className="spacer" />
        <ThemeToggle />
      </header>
      <div className="phone-body">
        <form
          className="login-card"
          onSubmit={(e) => {
            e.preventDefault();
            login(code, pin);
          }}
        >
          <div>
            <h1>Ready to ride?</h1>
            <p className="muted" style={{ marginTop: 8 }}>
              Log in with your shop's code and your PIN. Your location is shared only while you're carrying an order.
            </p>
          </div>
          <label className="field">
            <span>Shop code</span>
            <input className="input mono" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoCapitalize="characters" autoComplete="off" placeholder="e.g. BAKERY" required />
          </label>
          <label className="field">
            <span>PIN</span>
            <input className="input mono" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))} inputMode="numeric" type="password" autoComplete="current-password" placeholder="••••" required />
          </label>
          {error && (
            <p className="form-error">
              <Icon name="alert" size={16} /> {error}
            </p>
          )}
          <button className="btn btn-primary btn-lg" disabled={busy || !code || pin.length < 4}>
            Log in
          </button>
          {demo && (
            <div className="stack" style={{ gap: 8 }}>
              <span className="label">
                Demo town riders (shop code <span className="mono">{demo.shopCode}</span>)
              </span>
              <div className="demo-riders">
                {demo.riders.map((r) => (
                  <button key={r.pin} type="button" onClick={() => login(demo.shopCode, r.pin)} disabled={busy}>
                    <Icon name="scooter" size={18} />
                    <strong>{r.name}</strong>
                    <span>PIN {r.pin}</span>
                  </button>
                ))}
              </div>
              <p className="faint" style={{ fontSize: 12.5 }}>
                Demo riders move on their own (simulated GPS). Your taps still work: you can pick up, hand over and chat.
              </p>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}

function RiderSession({ token, signOut }) {
  const toast = useToast();
  const [plan, setPlan] = useState(null);
  const [denied, setDenied] = useState(false);
  const [sheet, setSheet] = useState(null); // { kind: 'chat' | 'fail', orderId }
  const [handoff, setHandoff] = useState(null);
  const [counts, setCounts] = useState({ locations: 0, statuses: 0 });
  const [geo, setGeo] = useState({ state: 'idle', error: null });
  const [online, setOnline] = useState(navigator.onLine);
  const queue = useMemo(() => createOfflineQueue({ storage: localStorage, key: 'droptrack:outbox' }), []);
  useServerNow(5000);
  useTitle(plan ? `${first(plan.rider.name)} · rider` : 'Rider');

  const { socket, status } = useLive({
    join: 'rider:join',
    payload: { token },
    onJoined: (res) => {
      if (res.error) return setDenied(true);
      setServerNow(res.plan.now);
      setPlan(res.plan);
    },
    on: {
      'rider:plan': (p) => {
        setServerNow(p.now);
        setPlan(p);
      },
      'rider:eta': ({ stops }) => setPlan((p) => p && { ...p, stops }),
      'chat:message': ({ orderId, message }) => setPlan((p) => (p ? { ...p, messages: { ...p.messages, [orderId]: [...(p.messages[orderId] ?? []).filter((m) => m.id !== message.id), message] } } : p)),
      notify: (n) => {
        navigator.vibrate?.(n.kind === 'assigned' ? [120, 60, 120] : 80);
        toast({ title: n.title, body: n.body, icon: n.kind === 'chat' ? 'chat' : 'box', onClick: n.kind === 'chat' && n.orderId ? () => setSheet({ kind: 'chat', orderId: n.orderId }) : undefined });
      },
      'auth:revoked': () => {
        toast({ title: 'You were signed out', body: 'Your PIN was changed by the shop.', tone: 'warn' });
        signOut();
      },
    },
  });

  // ---------------------------------------------------------------- outbox
  const flush = useCallback(async () => {
    if (!queue.size()) return;
    const res = await queue.flush(async (batch) => {
      if (batch.kind === 'location') {
        if (!socket?.connected) throw new Error('offline');
        const r = await ask(socket, 'rider:location', { points: batch.points });
        if (r?.error === 'network') return { ok: false };
        return r?.error ? { ok: false, permanent: true, error: r.error } : { ok: true };
      }
      const { orderId, status: to, code, photo, reason, all } = batch.item;
      try {
        const p = to === 'delivered' ? await call(`/rider/orders/${orderId}/deliver`, { method: 'POST', body: { code, photo } }) : await call(`/rider/orders/${orderId}/status`, { method: 'POST', body: { status: to, reason, all } });
        setPlan(p);
        return { ok: true };
      } catch (err) {
        if (err.status === 0 || err.status >= 500) return { ok: false };
        return { ok: false, permanent: true, error: err };
      }
    });
    for (const d of res.dropped) if (d.kind === 'status') toast({ title: `Couldn't save ${d.item.status.replace('_', ' ')}`, body: errorText(d.error), tone: 'bad' });
  }, [queue, socket, toast]);

  useEffect(() => queue.subscribe(setCounts), [queue]);
  useEffect(() => {
    setCounts(queue.counts());
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, [queue]);
  useEffect(() => {
    if (status === 'live') flush();
    const t = setInterval(() => status === 'live' && flush(), 10_000);
    return () => clearInterval(t);
  }, [status, flush]);

  // ---------------------------------------------------------------- location
  const sharing = Boolean(plan && plan.rider.status !== 'offline' && plan.orders.length > 0);
  const simulated = Boolean(plan?.rider.simulated);
  useEffect(() => {
    if (!sharing || simulated) {
      setGeo({ state: 'idle', error: null });
      return;
    }
    if (!('geolocation' in navigator)) {
      setGeo({ state: 'error', error: 'This browser has no GPS access.' });
      return;
    }
    const throttle = createLocationThrottle({ intervalMs: 5000, distanceM: 25 });
    setGeo({ state: 'waiting', error: null });
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const fix = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy, heading: Number.isFinite(pos.coords.heading) ? pos.coords.heading : null, speed: Number.isFinite(pos.coords.speed) ? pos.coords.speed : null, at: pos.timestamp || Date.now() };
        setGeo({ state: 'ok', error: null, accuracy: Math.round(pos.coords.accuracy) });
        if (throttle.accept(fix)) {
          queue.push('location', fix);
          flush();
        }
      },
      (err) => setGeo({ state: 'error', error: err.code === 1 ? 'Location permission is off. Allow it so the shop and customer can see you.' : 'Waiting for a GPS signal…' }),
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [sharing, simulated, queue, flush]);

  // ---------------------------------------------------------------- actions
  const doStatus = async (item, okText) => {
    queue.push('status', item);
    if (!online || status !== 'live') {
      toast({ title: 'Saved offline', body: 'It will be sent as soon as you are back online.', tone: 'warn' });
      return true;
    }
    await flush();
    if (queue.pendingStatus(item.orderId).length === 0 && okText) toast({ title: okText, tone: 'good', ttl: 2000 });
    return true;
  };
  const setShift = async (on) => {
    try {
      setPlan(await call('/rider/shift', { method: 'POST', body: { online: on } }));
    } catch (err) {
      toast({ title: on ? "Couldn't start the shift" : "Can't end the shift yet", body: err.code === 'rider_has_orders' ? 'Finish or hand back your orders first.' : errorText(err), tone: 'bad' });
    }
  };

  if (denied) return <DeniedEffect signOut={signOut} />;
  if (!plan)
    return (
      <div className="phone">
        <header className="phone-head">
          <Logo small />
        </header>
        <Spinner label="Loading your stops" />
      </div>
    );

  const tz = plan.shop.timezone;
  const byId = new Map(plan.orders.map((o) => [o.id, o]));
  const stops = plan.stops.length ? plan.stops : plan.orders.map((o) => ({ kind: 'drop', orderId: o.id, number: o.number, etaAt: o.etaAt, status: o.status, lat: o.lat, lng: o.lng }));
  const current = stops[0];
  const rest = stops.slice(1);
  const off = plan.rider.status === 'offline';
  const pendingFor = (id) => queue.pendingStatus(id);

  return (
    <div className="phone">
      <ConnectionBanner status={online ? status : 'offline'} queued={counts.locations + counts.statuses} />
      <header className="phone-head">
        <Logo small to="/rider" />
        <div className="title" style={{ marginLeft: 4 }}>
          <strong>{plan.rider.name}</strong>
          <span>{plan.shop.name}</span>
        </div>
        <span className="spacer" />
        <LiveDot status={online ? status : 'offline'} />
        <ThemeToggle />
        <button
          className="icon-btn"
          aria-label="Log out"
          onClick={async () => {
            await call('/rider/logout', { method: 'POST' }).catch(() => {});
            queue.clear();
            signOut();
          }}
        >
          <Icon name="logout" size={17} />
        </button>
      </header>
      <main className="phone-body">
        {plan.shop.isDemo && (
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <DemoBadge>Demo town</DemoBadge>
            <span className="faint" style={{ fontSize: 12 }}>
              GPS is simulated for demo riders
            </span>
          </div>
        )}
        <div className="shift-card">
          <span className="vehicle-badge">
            <Icon name={vehicleIcon(plan.rider.vehicle)} size={20} />
          </span>
          <div className="txt">
            <strong>{off ? 'Off shift' : plan.rider.status === 'on_delivery' ? 'On delivery' : 'On shift, waiting for orders'}</strong>
            <span>{off ? 'Start your shift to receive orders.' : `Since ${fmtTime(plan.rider.shiftStartedAt, tz)}`}</span>
          </div>
          <button className="switch" role="switch" aria-checked={!off} aria-label="On shift" onClick={() => setShift(off)} />
        </div>

        {!off && (
          <div className={`sharing ${sharing ? 'on' : ''}`}>
            <Icon name={sharing ? 'navigation' : 'eye'} size={16} />
            <span>
              {!sharing
                ? 'Location off: you have no active order.'
                : simulated
                  ? 'Sharing simulated location with the shop and your customers.'
                  : geo.state === 'error'
                    ? geo.error
                    : geo.state === 'ok'
                      ? `Sharing location (±${geo.accuracy} m) while you deliver.`
                      : 'Finding your location…'}
            </span>
            {sharing && <LiveDot status={geo.state === 'error' ? 'offline' : 'live'} />}
          </div>
        )}
        {(counts.locations > 0 || counts.statuses > 0) && (
          <div className="offline-bar">
            <Icon name="wifiOff" size={16} />
            {counts.statuses > 0 && `${counts.statuses} status change${counts.statuses > 1 ? 's' : ''}`}
            {counts.statuses > 0 && counts.locations > 0 && ' and '}
            {counts.locations > 0 && `${counts.locations} location point${counts.locations > 1 ? 's' : ''}`} waiting to send
          </div>
        )}

        <div className="stats-row">
          <div className="stat">
            <span>Delivered today</span>
            <strong>{plan.today.delivered}</strong>
          </div>
          <div className="stat">
            <span>Cash collected</span>
            <strong>{fmtMoney(plan.today.cashCollected)}</strong>
          </div>
          <div className="stat">
            <span>Cash to collect</span>
            <strong>{fmtMoney(plan.cashToCollect)}</strong>
          </div>
        </div>

        {off ? (
          <Empty icon="power" title="You're off shift" action={<button className="btn btn-primary btn-lg" onClick={() => setShift(true)}>Start shift</button>}>
            Nobody can see your location. Start your shift when you're at the shop.
          </Empty>
        ) : !current ? (
          <Empty icon="box" title="No orders right now">
            You'll get a buzz when the shop assigns one. Wait at the shop so you're first in line.
          </Empty>
        ) : (
          <CurrentStop stop={current} order={current.orderId ? byId.get(current.orderId) : null} plan={plan} tz={tz} pending={current.orderId ? pendingFor(current.orderId) : []} onStatus={doStatus} onHandoff={setHandoff} onChat={(id) => setSheet({ kind: 'chat', orderId: id })} onFail={(id) => setSheet({ kind: 'fail', orderId: id })} total={stops.filter((s) => s.kind === 'drop').length} />
        )}

        {rest.length > 0 && (
          <section className="next-list" aria-label="Next stops">
            <div className="rail-section-label">Then</div>
            {rest.map((s, i) => {
              const o = s.orderId ? byId.get(s.orderId) : null;
              return (
                <div key={`${s.kind}-${s.orderId ?? i}`} className="next-item">
                  <span className={`stop-dot ${s.kind === 'pickup' ? '' : ''}`}>{s.kind === 'pickup' ? <Icon name="store" size={14} /> : i + 2 - (stops[0]?.kind === 'pickup' ? 1 : 0)}</span>
                  <div style={{ minWidth: 0 }}>
                    <strong>{s.kind === 'pickup' ? `Pick up ${s.orderIds.length} at the shop` : `${o ? first(o.customerName) : ''} · #${s.number}`}</strong>
                    <span>{s.kind === 'pickup' ? plan.shop.name : o?.address}</span>
                  </div>
                  <span className="stop-eta">{fmtTime(s.etaAt, tz)}</span>
                </div>
              );
            })}
          </section>
        )}
      </main>

      {sheet?.kind === 'chat' && byId.get(sheet.orderId) && (
        <Sheet title={`Chat · #${byId.get(sheet.orderId).number}`} onClose={() => setSheet(null)}>
          <Chat messages={plan.messages[sheet.orderId] ?? []} me="rider" tz={tz} names={{ customer: first(byId.get(sheet.orderId).customerName) }} quick={['On my way!', "I'm outside", "Can't find the gate, can you come down?"]} onSend={(body) => call(`/rider/orders/${sheet.orderId}/messages`, { method: 'POST', body: { body } }).then(({ message }) => setPlan((p) => ({ ...p, messages: { ...p.messages, [sheet.orderId]: [...(p.messages[sheet.orderId] ?? []).filter((m) => m.id !== message.id), message] } })))} />
        </Sheet>
      )}
      {sheet?.kind === 'fail' && byId.get(sheet.orderId) && <FailSheet order={byId.get(sheet.orderId)} onClose={() => setSheet(null)} onFail={async (reason) => (await doStatus({ orderId: sheet.orderId, status: 'failed', reason }, 'Marked as failed'), setSheet(null))} />}
      {handoff && byId.get(handoff) && (
        <Handoff
          order={byId.get(handoff)}
          online={online && status === 'live'}
          onClose={() => setHandoff(null)}
          onDeliver={async ({ code, photo }) => {
            if (!online || status !== 'live') {
              queue.push('status', { orderId: handoff, status: 'delivered', code, photo });
              toast({ title: 'Saved offline', body: 'The code is checked when you are back online.', tone: 'warn' });
              setHandoff(null);
              return { ok: true };
            }
            try {
              setPlan(await call(`/rider/orders/${handoff}/deliver`, { method: 'POST', body: { code, photo } }));
              toast({ title: 'Delivered. Nice one!', tone: 'good' });
              setHandoff(null);
              return { ok: true };
            } catch (err) {
              return { ok: false, error: err };
            }
          }}
        />
      )}
    </div>
  );
}

function CurrentStop({ stop, order, plan, tz, pending, onStatus, onHandoff, onChat, onFail, total }) {
  const isPickup = stop.kind === 'pickup';
  const status = pending.at(-1)?.status ?? order?.status;
  const late = order && stop.etaAt > order.promisedAt;
  const unread = order ? (plan.messages[order.id] ?? []).filter((m) => m.sender !== 'rider').length : 0;
  const pickupOrders = isPickup ? plan.orders.filter((o) => stop.orderIds.includes(o.id)) : [];
  const pos = plan.rider.lat != null ? { id: plan.rider.id, lat: plan.rider.lat, lng: plan.rider.lng, heading: plan.rider.heading, vehicle: plan.rider.vehicle } : null;
  const target = isPickup ? plan.shop : order;
  const dropNo = isPickup ? null : plan.stops.filter((s) => s.kind === 'drop').findIndex((s) => s.orderId === order?.id) + 1;
  return (
    <section className="now-card" aria-label="Current stop">
      <div className="mini-map">
        <MapView
          mode={plan.shop.mapMode}
          shop={plan.shop}
          riders={pos ? [pos] : []}
          drops={plan.orders.map((o) => ({ id: o.id, lat: o.lat, lng: o.lng, label: String(o.number), tone: o.id === order?.id ? 'onboard' : 'assigned' }))}
          paths={plan.route?.length > 1 ? [{ id: 'r', points: plan.route, tone: 'active' }] : []}
          focus={[pos, target].filter(Boolean)}
          fitKey={stop.orderId ?? 'pickup'}
          compact
          label="Map to your next stop"
        />
      </div>
      <div className="now-card-body">
        <div className="now-kicker">
          {isPickup ? 'Pickup' : `Drop ${dropNo || 1} of ${total}`}
          {order?.priority === 'urgent' && <span className="chip chip-urgent">Urgent</span>}
          <span className={`eta ${late ? 'due-late' : ''}`}>{status === 'arrived' ? 'You are here' : `ETA ${fmtTime(stop.etaAt, tz)}`}</span>
        </div>
        {isPickup ? (
          <>
            <div className="now-title">Pick up {stop.orderIds.length} parcel{stop.orderIds.length > 1 ? 's' : ''}</div>
            <div className="now-addr">{plan.shop.name}</div>
            <div className="now-items">
              {pickupOrders.map((o) => (
                <div key={o.id}>
                  <b className="mono">#{o.number}</b> {first(o.customerName)}: {o.items || 'parcel'}
                </div>
              ))}
            </div>
            <button className="btn btn-primary btn-lg btn-block" onClick={() => onStatus({ orderId: pickupOrders[0]?.id, status: 'picked_up', all: true }, 'Picked up. Ride safe!')}>
              <Icon name="box" size={19} /> Picked up all {stop.orderIds.length}
            </button>
          </>
        ) : (
          order && (
            <>
              <div className="now-title">{order.customerName}</div>
              <div className="now-addr">{order.address}</div>
              {(order.items || order.notes) && (
                <div className="now-items">
                  {order.items}
                  {order.notes && <span className="note">Note: {order.notes}</span>}
                </div>
              )}
              {order.payment === 'cod' ? (
                <div className="cod">
                  <Icon name="cash" size={18} /> Collect cash
                  <strong>{fmtMoney(order.codAmount)}</strong>
                </div>
              ) : (
                <div className="paid">
                  <Icon name="check" size={16} /> Prepaid, nothing to collect
                </div>
              )}
              {late && <p className="due-late" style={{ fontSize: 13, fontWeight: 700 }}>Promised by {fmtTime(order.promisedAt, tz)}: the customer has been told it's running late.</p>}
              <div className="now-actions">
                {status === 'picked_up' && (
                  <button className="btn btn-primary btn-lg" onClick={() => onStatus({ orderId: order.id, status: 'on_the_way' }, 'Trip started')}>
                    <Icon name="navigation" size={18} /> Start trip
                  </button>
                )}
                {(status === 'on_the_way' || status === 'arrived') && (
                  <button className="btn btn-primary btn-lg" onClick={() => onHandoff(order.id)} disabled={order.handoffLocked}>
                    <Icon name="lock" size={18} /> {status === 'arrived' ? 'Hand over' : 'Hand over (enter code)'}
                  </button>
                )}
                <button className="icon-btn icon-btn-lg" onClick={() => onChat(order.id)} aria-label="Chat with customer">
                  <Icon name="chat" size={20} />
                  {unread > 0 && <span className="badge-count">{unread}</span>}
                </button>
                <button className="icon-btn icon-btn-lg" onClick={() => onFail(order.id)} aria-label="Can't deliver">
                  <Icon name="alert" size={20} />
                </button>
              </div>
              {order.handoffLocked && <p className="form-error">Handoff locked after too many wrong codes. Call the shop to confirm.</p>}
            </>
          )
        )}
      </div>
    </section>
  );
}

function DeniedEffect({ signOut }) {
  useEffect(() => {
    signOut();
  }, [signOut]);
  return null;
}

const FAIL_REASONS = ['Customer not reachable', 'Wrong address', 'Customer refused the order', 'Gate locked, no answer', 'Damaged in transit'];
function FailSheet({ order, onClose, onFail }) {
  const [reason, setReason] = useState('');
  return (
    <Sheet
      title={`Can't deliver #${order.number}?`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Back
          </button>
          <button className="btn btn-danger" disabled={reason.trim().length < 3} onClick={() => onFail(reason.trim())}>
            Mark failed
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="muted" style={{ fontSize: 13 }}>
          Try the chat first. If you mark it failed, the shop is alerted and the customer is told. Bring the parcel back to the shop.
        </p>
        <div className="reason-list">
          {FAIL_REASONS.map((r) => (
            <button key={r} type="button" className={reason === r ? 'on' : ''} onClick={() => setReason(r)}>
              {r}
            </button>
          ))}
        </div>
        <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Or type what happened" maxLength={200} />
      </div>
    </Sheet>
  );
}
