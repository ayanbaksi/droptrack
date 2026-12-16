// The customer's tracking page: no login, just the unguessable link. Live rider position (only
// while the parcel is with the rider), an ETA countdown, the handoff code, a status timeline,
// chat with the rider and shop, and a rating once delivered. The link expires after a while.
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, errorText } from '../lib/api.js';
import { useLive } from '../lib/socket.js';
import { setServerNow, useConfig, useServerNow, useTitle } from '../lib/hooks.jsx';
import { useToast } from '../lib/toasts.jsx';
import { pushSupported, subscribePush } from '../lib/push.js';
import MapView from '../components/Map.jsx';
import Chat from '../components/Chat.jsx';
import { Icon, vehicleIcon } from '../components/icons.jsx';
import { ConnectionBanner, DemoBadge, ErrorState, Logo, Spinner, Stars, ThemeToggle } from '../components/ui.jsx';
import { fmtMoney, fmtTime } from '../../../shared/format.js';
import { CUSTOMER_LABEL, CUSTOMER_STEPS } from '../../../shared/status.js';

const VEHICLE = { scooter: 'a scooter', bike: 'a motorbike', cycle: 'a cycle', walk: 'foot' };

export default function Track() {
  const { token } = useParams();
  const [view, setView] = useState(null);
  const [gone, setGone] = useState(null);
  const [error, setError] = useState(null);
  const toast = useToast();
  useTitle(view ? `Order ${view.number} from ${view.shop.name}` : 'Track your order');

  const load = () =>
    api(`/track/${encodeURIComponent(token)}`)
      .then((v) => {
        setServerNow(v.now);
        setView(v);
        setError(null);
      })
      .catch((err) => (err.status === 410 || err.status === 404 ? setGone(err) : setError(err)));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const { status } = useLive({
    join: 'track:join',
    payload: { token },
    enabled: Boolean(view) && !gone,
    onJoined: (res) => {
      if (res.error === 'link_expired' || res.error === 'link_not_found') return load();
      if (res.view) {
        setServerNow(res.view.now);
        setView(res.view);
      }
    },
    on: {
      'track:update': (v) => {
        setServerNow(v.now);
        setView(v);
      },
      'track:location': (loc) => setView((v) => v && { ...v, position: loc.position, etaAt: loc.etaAt, late: loc.late, stopsBefore: loc.stopsBefore, path: loc.path }),
      'chat:message': ({ message }) => setView((v) => v && { ...v, messages: [...v.messages.filter((m) => m.id !== message.id), message] }),
      notify: (n) => n.kind !== 'chat' && toast({ title: n.title, body: n.body, tone: n.kind === 'late' ? 'warn' : n.kind === 'failed' ? 'bad' : n.kind === 'delivered' ? 'good' : 'info' }),
    },
  });

  if (gone) return <Gone err={gone} />;
  if (error && !view)
    return (
      <div className="phone track">
        <ErrorState onRetry={load}>{errorText(error)}</ErrorState>
      </div>
    );
  if (!view)
    return (
      <div className="phone track">
        <Spinner label="Loading your order" />
      </div>
    );
  return <TrackView view={view} setView={setView} token={token} status={status} />;
}

function TrackView({ view: v, setView, token, status }) {
  const now = useServerNow(1000);
  const config = useConfig();
  const toast = useToast();
  const tz = v.shop.timezone;
  const terminal = ['delivered', 'failed', 'cancelled'].includes(v.status);
  const demo = v.shop.mapMode === 'demo';
  const stepIdx = CUSTOMER_STEPS.indexOf(v.status);

  const focus = useMemo(() => [v.position, v.drop, v.position ? null : v.shop].filter(Boolean), [v.position, v.drop, v.shop]);
  const mapProps = {
    mode: v.shop.mapMode,
    shop: { ...v.shop, name: v.shop.name },
    drops: [{ id: 'home', lat: v.drop.lat, lng: v.drop.lng, tone: 'home' }],
    riders: v.position ? [{ id: 'rider', ...v.position, label: v.rider?.name, vehicle: v.rider?.vehicle }] : [],
    paths: v.path?.length > 1 ? [{ id: 'path', points: v.path, tone: 'active' }] : [],
    focus,
    fitKey: v.position ? 'live' : v.status,
    compact: true,
    label: 'Map showing your rider and your address',
  };

  return (
    <div className="phone track">
      <ConnectionBanner status={terminal ? 'live' : status} />
      <header className="phone-head">
        <Logo small />
        <div className="title" style={{ marginLeft: 4 }}>
          <strong>{v.shop.name}</strong>
          <span className="mono">Order #{v.number}</span>
        </div>
        <span className="spacer" />
        <ThemeToggle />
      </header>

      {!terminal && (
        <div className="track-map">
          <MapView {...mapProps} />
          {demo && (
            <div className="map-overlay-top">
              <DemoBadge>Demo town</DemoBadge>
            </div>
          )}
        </div>
      )}

      <main className="phone-body" style={{ paddingTop: terminal ? 14 : 0 }}>
        {terminal ? <Closed v={v} tz={tz} token={token} setView={setView} /> : <EtaCard v={v} now={now} tz={tz} stepIdx={stepIdx} />}

        {v.late && !terminal && (
          <div className="late-banner" role="status">
            <Icon name="clock" size={18} />
            <span>
              Running a little late, sorry. New estimate <b>{fmtTime(v.etaAt, tz)}</b> (promised {fmtTime(v.promisedAt, tz)}).
            </span>
          </div>
        )}

        {v.handoffCode && (
          <div className="handoff-card">
            <div className="txt">
              <strong>
                <Icon name="lock" size={15} /> Your handoff code
              </strong>
              <span>Tell it to the rider at the door. Don't share it before.</span>
            </div>
            <span className="code-digits" aria-label={`Handoff code ${v.handoffCode.split('').join(' ')}`}>
              {v.handoffCode.split('').map((d, i) => (
                <span key={i}>{d}</span>
              ))}
            </span>
          </div>
        )}

        {v.rider && !terminal && (
          <div className="rider-card">
            <span className="vehicle-badge">
              <Icon name={vehicleIcon(v.rider.vehicle)} size={20} />
            </span>
            <div className="txt">
              <strong>
                {v.rider.name} is {['picked_up', 'on_the_way', 'arrived'].includes(v.status) ? 'bringing your order' : 'collecting your order'}
              </strong>
              <span>
                On {VEHICLE[v.rider.vehicle] ?? 'the way'}
                {v.stopsBefore > 0 ? ` · ${v.stopsBefore} stop${v.stopsBefore > 1 ? 's' : ''} before yours` : v.stopsBefore === 0 ? ' · you are the next stop' : ''}
              </span>
            </div>
            <a className="icon-btn" href="#chat" aria-label="Message the rider">
              <Icon name="chat" size={18} />
            </a>
          </div>
        )}

        {!terminal && (
          <section className="track-card">
            <div className="section-title">Progress</div>
            <Steps v={v} tz={tz} />
          </section>
        )}

        <section className="track-card">
          <div className="section-title">Your order</div>
          <dl className="kv" style={{ gridTemplateColumns: '84px 1fr' }}>
            <dt>Deliver to</dt>
            <dd>
              {v.customerName}, {v.address}
            </dd>
            {v.items && (
              <>
                <dt>Items</dt>
                <dd>{v.items}</dd>
              </>
            )}
            <dt>Payment</dt>
            <dd>{v.payment === 'cod' ? `Cash on delivery: keep ${fmtMoney(v.codAmount)} ready` : 'Paid'}</dd>
            <dt>Promised</dt>
            <dd className="num">by {fmtTime(v.promisedAt, tz)}</dd>
          </dl>
        </section>

        <section className="track-card" id="chat">
          <div className="section-title">Messages</div>
          <Chat messages={v.messages} me="customer" tz={tz} names={{ rider: v.rider?.name ?? 'Rider', shop: v.shop.name }} disabled={!v.canChat} quick={!terminal ? ['Please call when you arrive', 'Leave it with the guard'] : []} placeholder="Message the rider and shop" onSend={(body) => api(`/track/${encodeURIComponent(token)}/messages`, { method: 'POST', body: { body } }).then(({ message }) => setView((x) => ({ ...x, messages: [...x.messages.filter((m) => m.id !== message.id), message] })))} />
        </section>

        {!terminal && pushSupported() && config?.vapidPublicKey && (
          <button
            className="btn btn-block"
            onClick={async () => {
              try {
                const subscription = await subscribePush(config.vapidPublicKey);
                await api(`/track/${encodeURIComponent(token)}/push`, { method: 'POST', body: { subscription } });
                toast({ title: "We'll notify you", body: 'When your rider is nearby and when it is delivered.', tone: 'good' });
              } catch (err) {
                toast({ title: "Couldn't turn on notifications", body: err.message ?? errorText(err), tone: 'warn' });
              }
            }}
          >
            <Icon name="bell" size={16} /> Notify me when the rider is nearby
          </button>
        )}

        <p className="faint" style={{ fontSize: 12, textAlign: 'center', padding: '4px 10px' }}>
          The rider's location is shown only while your order is with them. {v.expiresAt ? `This link stops working at ${fmtTime(v.expiresAt, tz)}.` : 'This link stops working a while after delivery.'} Powered by DropTrack.
        </p>
      </main>
    </div>
  );
}

function EtaCard({ v, now, tz, stepIdx }) {
  const mins = v.etaAt ? Math.max(0, Math.ceil((v.etaAt - now) / 60_000)) : null;
  let label;
  let big;
  let sub;
  if (v.status === 'arrived') {
    label = 'Your rider is here';
    big = <strong>At your door</strong>;
    sub = 'Have your code ready.';
  } else if (v.status === 'new' || v.status === 'assigned' || mins == null) {
    label = v.status === 'new' ? 'Order received' : 'Rider assigned';
    big = (
      <strong>
        {fmtTime(v.etaAt ?? v.promisedAt, tz)}
      </strong>
    );
    sub = v.etaAt ? 'estimated arrival' : 'promised by';
  } else {
    label = v.status === 'picked_up' ? 'Picked up, leaving the shop' : 'Arriving in';
    big = (
      <strong>
        {mins <= 1 ? '1' : mins}
        <small>min</small>
      </strong>
    );
    sub = `around ${fmtTime(v.etaAt, tz)}`;
  }
  return (
    <section className="eta-card" aria-live="polite">
      <div className="eta-label">
        {label}
        {v.status === 'on_the_way' && <span className="live-dot live-live" style={{ marginLeft: 'auto' }}><i />Live</span>}
      </div>
      <div className="eta-big">
        {big}
        <span>{sub}</span>
      </div>
      <div className="eta-progress" aria-hidden="true">
        {CUSTOMER_STEPS.slice(1).map((s, i) => (
          <i key={s} className={i < stepIdx ? 'on' : ''} />
        ))}
      </div>
    </section>
  );
}

function Steps({ v, tz }) {
  const at = Object.fromEntries(v.timeline.filter((t) => t.type === 'status').map((t) => [t.status, t.at]));
  const lateAt = v.timeline.find((t) => t.type === 'late')?.at;
  const idx = CUSTOMER_STEPS.indexOf(v.status);
  return (
    <ol className="steps">
      {CUSTOMER_STEPS.map((s, i) => (
        <li key={s} className={`step ${i < idx ? 'done' : ''} ${i === idx ? 'current' : ''}`}>
          <i>{i < idx && <Icon name="check" size={12} strokeWidth={3} />}</i>
          <span>{CUSTOMER_LABEL[s]}</span>
          <time>{at[s] ? fmtTime(at[s], tz) : ''}</time>
        </li>
      ))}
      {lateAt && (
        <li className="step late done">
          <i>
            <Icon name="clock" size={12} strokeWidth={3} />
          </i>
          <span>Running late, the shop was alerted</span>
          <time>{fmtTime(lateAt, tz)}</time>
        </li>
      )}
    </ol>
  );
}

function Closed({ v, tz, token, setView }) {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const delivered = v.status === 'delivered';
  const rate = async () => {
    setBusy(true);
    try {
      setView(await api(`/track/${encodeURIComponent(token)}/rating`, { method: 'POST', body: { stars, comment: comment || undefined } }));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <>
      <section className={`delivered-hero ${delivered ? '' : 'failed'}`}>
        <span className="big-check">
          <Icon name={delivered ? 'check' : v.status === 'failed' ? 'alert' : 'x'} size={36} strokeWidth={2.6} />
        </span>
        <h1>{delivered ? 'Delivered' : v.status === 'failed' ? "We couldn't deliver" : 'Order cancelled'}</h1>
        <p className="muted">
          {delivered
            ? `Handed over at ${fmtTime(v.deliveredAt, tz)}${v.rider ? ` by ${v.rider.name}` : ''}${v.deliveredLate ? '. Sorry it was late.' : ', on time.'}`
            : v.failReason || v.cancelReason
              ? `${v.failReason ?? v.cancelReason}. ${v.shop.name} will be in touch.`
              : `${v.shop.name} will be in touch.`}
        </p>
        {v.hasPhoto && <img className="photo-proof" src={`/api/track/${encodeURIComponent(token)}/photo`} alt="Photo the rider took at delivery" style={{ maxHeight: 260, objectFit: 'cover' }} />}
      </section>
      {delivered && (
        <section className="track-card rate-box">
          {v.rating != null ? (
            <>
              <strong>Thanks for rating {v.shop.name}</strong>
              <Stars value={v.rating} size={26} />
              {v.ratingComment && <p className="muted">"{v.ratingComment}"</p>}
            </>
          ) : (
            <>
              <strong style={{ fontSize: 17 }}>How was the delivery?</strong>
              <Stars value={stars} onPick={setStars} label="Rate the delivery" />
              {stars > 0 && <textarea className="input" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={300} placeholder={stars >= 4 ? 'What went well? (optional)' : 'What could be better? (optional)'} rows={2} />}
              {error && <p className="form-error">{error}</p>}
              <button className="btn btn-primary btn-block" disabled={!stars || busy} onClick={rate}>
                Send rating
              </button>
            </>
          )}
        </section>
      )}
      <section className="track-card">
        <div className="section-title">Timeline</div>
        <ol className="steps">
          {v.timeline.map((t, i) => (
            <li key={i} className={`step done ${t.type === 'late' ? 'late' : ''}`}>
              <i>
                <Icon name={t.type === 'late' ? 'clock' : 'check'} size={12} strokeWidth={3} />
              </i>
              <span>{t.label}</span>
              <time>{fmtTime(t.at, tz)}</time>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

function Gone({ err }) {
  const expired = err.status === 410;
  useTitle(expired ? 'Link expired' : 'Link not found');
  return (
    <div className="phone track">
      <header className="phone-head">
        <Logo small />
        <span className="spacer" />
        <ThemeToggle />
      </header>
      <div className="expired">
        <div className="empty">
          <span className="empty-icon">
            <Icon name={expired ? 'clock' : 'link'} size={26} />
          </span>
          <strong style={{ fontSize: 20, fontFamily: 'var(--font-display)' }}>{expired ? 'This tracking link has expired' : "This link doesn't lead anywhere"}</strong>
          <p>
            {expired
              ? `Order #${err.extra.number} from ${err.extra.shopName} is ${err.extra.status === 'delivered' ? 'delivered' : 'closed'}. Links stop working a while after the order closes, to keep your address private.`
              : 'Check that you copied the whole link from your message. If it still fails, ask the shop for a fresh one.'}
          </p>
        </div>
      </div>
    </div>
  );
}
