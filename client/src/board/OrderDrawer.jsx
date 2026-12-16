// One order, in full: details, handoff code, timeline, chat and the actions a dispatcher can
// take at its current step.
import { useEffect, useState } from 'react';
import { useBoard } from './BoardApp.jsx';
import { firstName } from './Live.jsx';
import { board as call, errorText, getKey } from '../lib/api.js';
import { useToast } from '../lib/toasts.jsx';
import { Icon } from '../components/icons.jsx';
import { CopyButton, ErrorState, LateChip, Sheet, Spinner, Stars, StatusChip } from '../components/ui.jsx';
import Chat from '../components/Chat.jsx';
import { fmtDayTime, fmtKm, fmtMoney, fmtTime } from '../../../shared/format.js';
import { ACTIVE, ON_BOARD, STATUS_LABEL, TERMINAL } from '../../../shared/status.js';

const EVENT_ICON = { status: 'check', late: 'clock', handoff_failed: 'lock', handoff_locked: 'lock', note: 'list', rating: 'star' };
const STATUS_ICON = { new: 'plus', assigned: 'user', picked_up: 'box', on_the_way: 'navigation', arrived: 'door', delivered: 'check', failed: 'alert', cancelled: 'x' };

export default function OrderDrawer({ orderId, onClose }) {
  const b = useBoard();
  const toast = useToast();
  const live = b.orders[orderId];
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const [messages, setMessages] = useState([]);
  const [sheet, setSheet] = useState(null);
  const [photo, setPhoto] = useState(null);
  const tz = b.shop.timezone;

  const load = () =>
    call(`/orders/${orderId}`)
      .then((d) => {
        setDetail(d);
        setMessages(d.messages);
        setError(null);
      })
      .catch(setError);
  useEffect(() => {
    setDetail(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);
  // Re-read the timeline whenever the order changes.
  useEffect(() => {
    if (detail && live && live.updatedAt !== detail.order.updatedAt) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live?.updatedAt]);
  useEffect(
    () =>
      b.subscribe((event, payload) => {
        if (event === 'chat:message' && payload.orderId === orderId) setMessages((m) => (m.some((x) => x.id === payload.message.id) ? m : [...m, payload.message]));
      }),
    [b, orderId],
  );
  useEffect(() => {
    if (!live?.hasPhoto) return;
    let url;
    fetch(`/api/orders/${orderId}/photo`, { headers: { 'x-dispatcher-key': getKey() } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => blob && setPhoto((url = URL.createObjectURL(blob))));
    return () => url && URL.revokeObjectURL(url);
  }, [orderId, live?.hasPhoto]);

  if (error && !detail)
    return (
      <aside className="drawer">
        <DrawerClose onClose={onClose} />
        <ErrorState title={error.code === 'order_not_found' ? 'Order not found' : "Couldn't load this order"} onRetry={load}>
          {errorText(error)}
        </ErrorState>
      </aside>
    );
  if (!detail || !live)
    return (
      <aside className="drawer">
        <DrawerClose onClose={onClose} />
        <Spinner />
      </aside>
    );

  const o = live;
  const rider = o.riderId ? b.riders[o.riderId] : null;
  const act = async (path, body, okMsg) => {
    try {
      await call(`/orders/${o.id}${path}`, { method: 'POST', body });
      if (okMsg) toast({ title: okMsg, tone: 'good', ttl: 2500 });
      setSheet(null);
      return true;
    } catch (err) {
      toast({ title: "That didn't work", body: errorText(err), tone: 'bad' });
      return false;
    }
  };
  const trackUrl = `${location.origin}/t/${o.trackToken}`;
  const terminal = TERMINAL.has(o.status);

  return (
    <aside className="drawer" aria-label={`Order ${o.number}`}>
      <header className="drawer-head">
        <div style={{ flex: 1, minWidth: 0, display: 'grid', gap: 6 }}>
          <span className="mono">
            #{o.number} · {fmtDayTime(o.createdAt, tz)}
          </span>
          <h2>{o.customerName}</h2>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <StatusChip status={o.status} />
            {o.late && !terminal && <LateChip />}
            {o.priority === 'urgent' && <span className="chip chip-urgent">Urgent</span>}
            {o.handoffLocked && !terminal && <span className="chip chip-bad">Handoff locked</span>}
          </div>
        </div>
        <button className="icon-btn ghost" onClick={onClose} aria-label="Close order">
          <Icon name="x" size={18} />
        </button>
      </header>
      <div className="drawer-body">
        <div className="drawer-actions">
          {o.status === 'new' && (
            <>
              <button className="btn btn-primary btn-sm" onClick={() => setSheet('assign')}>
                <Icon name="user" size={15} /> Assign rider
              </button>
              <button className="btn btn-sm" onClick={() => call('/orders/auto-assign', { method: 'POST', body: { orderIds: [o.id] } }).then(([r] = []) => toast(r?.riderId ? { title: `Auto-assigned to ${firstName(b.riders[r.riderId]?.name)}`, tone: 'good' } : { title: 'No rider available', body: 'Everyone is offline or carrying a full batch.', tone: 'warn' })).catch((e) => toast({ title: errorText(e), tone: 'bad' }))}>
                <Icon name="bolt" size={15} /> Auto-assign
              </button>
            </>
          )}
          {o.status === 'assigned' && (
            <>
              <button className="btn btn-sm" onClick={() => setSheet('assign')}>
                <Icon name="refresh" size={15} /> Reassign
              </button>
              <button className="btn btn-sm" onClick={() => act('/assign', { riderId: null }, 'Back in the queue')}>
                <Icon name="undo" size={15} /> Unassign
              </button>
            </>
          )}
          {ON_BOARD.has(o.status) && (
            <>
              <button className="btn btn-sm" onClick={() => setSheet('override')}>
                <Icon name="check" size={15} /> Confirm delivered
              </button>
              <button className="btn btn-sm btn-danger" onClick={() => setSheet('fail')}>
                <Icon name="alert" size={15} /> Mark failed
              </button>
            </>
          )}
          {!terminal && (
            <button className="btn btn-sm btn-quiet" onClick={() => setSheet('cancel')}>
              <Icon name="x" size={15} /> Cancel order
            </button>
          )}
          {o.status === 'failed' && (
            <button className="btn btn-sm btn-primary" onClick={() => act('/duplicate', {}, 'Retry order created')}>
              <Icon name="refresh" size={15} /> Retry as new order
            </button>
          )}
        </div>

        <dl className="kv">
          <dt>Drop</dt>
          <dd>{o.address}</dd>
          {o.items && (
            <>
              <dt>Items</dt>
              <dd>{o.items}</dd>
            </>
          )}
          {o.notes && (
            <>
              <dt>Notes</dt>
              <dd>{o.notes}</dd>
            </>
          )}
          <dt>Payment</dt>
          <dd>{o.payment === 'cod' ? `Cash on delivery, ${fmtMoney(o.codAmount)}` : 'Prepaid'}</dd>
          <dt>Promised</dt>
          <dd className="num">{fmtTime(o.promisedAt, tz)}</dd>
          {o.etaAt && !terminal && (
            <>
              <dt>ETA</dt>
              <dd className="num" style={{ color: o.late ? 'var(--warn-text)' : undefined, fontWeight: 800 }}>
                {fmtTime(o.etaAt, tz)}
                {o.late ? `, ${Math.round((o.etaAt - o.promisedAt) / 60_000)} min late` : ''}
              </dd>
            </>
          )}
          {o.deliveredAt && (
            <>
              <dt>Delivered</dt>
              <dd className="num">
                {fmtTime(o.deliveredAt, tz)}, {o.deliveredLate ? 'late' : 'on time'} ({Math.round((o.deliveredAt - o.createdAt) / 60_000)} min)
              </dd>
            </>
          )}
          {(o.failReason || o.cancelReason) && (
            <>
              <dt>Reason</dt>
              <dd>{o.failReason ?? o.cancelReason}</dd>
            </>
          )}
          <dt>Rider</dt>
          <dd>{rider ? `${rider.name}${o.stopSeq && ACTIVE.has(o.status) ? `, stop ${o.stopSeq}` : ''}` : <span className="faint">Not assigned</span>}</dd>
          {o.distanceM && (
            <>
              <dt>Distance</dt>
              <dd>{fmtKm(o.distanceM)} from the shop</dd>
            </>
          )}
        </dl>

        {!terminal && (
          <div>
            <div className="section-title">Handoff code</div>
            <div className="code-box">
              <span className="code-digits" aria-label={`Code ${o.handoffCode.split('').join(' ')}`}>
                {o.handoffCode.split('').map((d, i) => (
                  <span key={i}>{d}</span>
                ))}
              </span>
              <span className="muted" style={{ fontSize: 12.5 }}>
                The customer sees this on their tracking page and reads it to the rider. {o.handoffAttempts > 0 && `${o.handoffAttempts}/5 wrong tries.`}
              </span>
            </div>
          </div>
        )}

        <div>
          <div className="section-title">Customer tracking link</div>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <CopyButton text={trackUrl} label="Copy link" toast={toast} />
            <a className="btn btn-sm" href={`/t/${o.trackToken}`} target="_blank" rel="noreferrer">
              <Icon name="external" size={15} /> Open
            </a>
            <span className="faint" style={{ fontSize: 12 }}>
              {terminal ? `Expires ${b.shop.linkExpiryMin} min after closing.` : 'No login needed. Location shows only while the parcel is with the rider.'}
            </span>
          </div>
        </div>

        {photo && (
          <div>
            <div className="section-title">Proof of delivery</div>
            <img className="photo-proof" src={photo} alt={`Photo taken by the rider at delivery of order ${o.number}`} />
          </div>
        )}
        {o.rating != null && (
          <div>
            <div className="section-title">Customer rating</div>
            <div className="row">
              <Stars value={o.rating} />
              {o.ratingComment && <span className="muted">"{o.ratingComment}"</span>}
            </div>
          </div>
        )}

        <div>
          <div className="section-title">Timeline</div>
          <ol className="timeline">
            {detail.events.map((e) => (
              <li key={e.id} className={`tl ${e.type === 'status' ? 'tl-status' : ''} ${e.type === 'late' ? 'tl-late' : ''} ${e.status === 'failed' || e.type === 'handoff_locked' ? 'tl-bad' : ''} ${e.status === 'delivered' ? 'tl-good' : ''}`}>
                <span className="tl-dot">
                  <Icon name={e.type === 'status' ? STATUS_ICON[e.status] : EVENT_ICON[e.type] ?? 'dot'} size={12} strokeWidth={2.4} />
                </span>
                <span className="tl-main">
                  <strong>{e.type === 'status' ? STATUS_LABEL[e.status] : e.type === 'late' ? 'Running late' : e.type === 'handoff_failed' ? 'Wrong handoff code' : e.type === 'handoff_locked' ? 'Handoff locked' : e.type === 'rating' ? 'Rated' : 'Note'}</strong>
                  <span>
                    {e.note}
                    {e.actor && e.actor !== 'system' && !e.note ? `by ${e.actor}` : ''}
                  </span>
                </span>
                <time className="tl-time">{fmtTime(e.at, tz)}</time>
              </li>
            ))}
          </ol>
        </div>

        <div>
          <div className="section-title">Chat with customer and rider</div>
          <Chat messages={messages} me="shop" tz={tz} names={{ rider: rider ? firstName(rider.name) : 'Rider', customer: firstName(o.customerName) }} disabled={terminal && Date.now() - (o.closedAt ?? 0) > b.shop.linkExpiryMin * 60_000} onSend={(body) => call(`/orders/${o.id}/messages`, { method: 'POST', body: { body } }).then(({ message }) => setMessages((m) => (m.some((x) => x.id === message.id) ? m : [...m, message])))} quick={!terminal ? ['Your order is on its way', 'Sorry for the delay, a few more minutes'] : []} />
        </div>
      </div>

      {sheet === 'assign' && <AssignSheet order={o} onClose={() => setSheet(null)} onAssign={(riderId) => act('/assign', { riderId }, `Assigned to ${firstName(b.riders[riderId]?.name)}`)} />}
      {(sheet === 'fail' || sheet === 'cancel') && <ReasonSheet kind={sheet} order={o} onClose={() => setSheet(null)} onSubmit={(reason) => act('/status', { status: sheet === 'fail' ? 'failed' : 'cancelled', reason }, sheet === 'fail' ? 'Marked failed' : 'Order cancelled')} />}
      {sheet === 'override' && <ReasonSheet kind="override" order={o} onClose={() => setSheet(null)} onSubmit={(reason) => act('/override-delivery', { reason }, 'Marked delivered')} />}
    </aside>
  );
}

function DrawerClose({ onClose }) {
  return (
    <header className="drawer-head">
      <span className="spacer" />
      <button className="icon-btn ghost" onClick={onClose} aria-label="Close order">
        <Icon name="x" size={18} />
      </button>
    </header>
  );
}

function AssignSheet({ order, onClose, onAssign }) {
  const b = useBoard();
  const riders = Object.values(b.riders);
  const load = (id) => Object.values(b.orders).filter((o) => o.riderId === id && ACTIVE.has(o.status)).length;
  return (
    <Sheet title={`Assign #${order.number}`} onClose={onClose}>
      <div className="reason-list">
        {riders.map((r) => {
          const n = load(r.id);
          const off = r.status === 'offline';
          const full = n >= b.shop.batchSize && order.riderId !== r.id;
          return (
            <button key={r.id} disabled={off || full || order.riderId === r.id} onClick={() => onAssign(r.id)} style={{ opacity: off || full ? 0.5 : 1, display: 'flex', alignItems: 'center', gap: 10 }}>
              <strong style={{ flex: 1 }}>{r.name}</strong>
              <span className="faint" style={{ fontSize: 12.5 }}>
                {off ? 'off shift' : full ? 'batch full' : order.riderId === r.id ? 'current rider' : `${n}/${b.shop.batchSize} in batch`}
              </span>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

const PRESETS = {
  fail: ['Customer not reachable', 'Wrong address', 'Customer refused the order', 'Damaged in transit'],
  cancel: ['Customer cancelled', 'Out of stock', 'Duplicate order', 'Payment issue'],
  override: ['Customer confirmed by phone', 'Code entered wrongly, verified in person'],
};

function ReasonSheet({ kind, order, onClose, onSubmit }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const title = kind === 'fail' ? `Mark #${order.number} as failed` : kind === 'cancel' ? `Cancel #${order.number}` : `Confirm #${order.number} delivered`;
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Back
          </button>
          <button
            className={`btn ${kind === 'override' ? 'btn-primary' : 'btn-danger'}`}
            disabled={busy || reason.trim().length < 3}
            onClick={async () => {
              setBusy(true);
              const ok = await onSubmit(reason.trim());
              if (!ok) setBusy(false);
            }}
          >
            {kind === 'fail' ? 'Mark failed' : kind === 'cancel' ? 'Cancel order' : 'Mark delivered'}
          </button>
        </>
      }
    >
      <div className="stack">
        <p className="muted" style={{ fontSize: 13 }}>
          {kind === 'override' ? 'Use this when the rider can’t complete the handoff code (for example after too many wrong tries) and you have confirmed delivery with the customer.' : 'The reason goes on the timeline and the customer sees it on their tracking page.'}
        </p>
        <div className="chips-row">
          {PRESETS[kind].map((p) => (
            <button key={p} type="button" className={reason === p ? 'on' : ''} onClick={() => setReason(p)}>
              {p}
            </button>
          ))}
        </div>
        <label className="field">
          <span>Reason</span>
          <input className="input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="What happened?" />
        </label>
      </div>
    </Sheet>
  );
}
