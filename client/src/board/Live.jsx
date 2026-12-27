// The live board: orders on the left, the map in the middle, riders and their batches on the
// right. Drag an order onto a rider to assign it, or let auto-assign pick.
import { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useBoard } from './BoardApp.jsx';
import { board as call, errorText } from '../lib/api.js';
import { useConfig, useServerNow } from '../lib/hooks.jsx';
import { useToast } from '../lib/toasts.jsx';
import MapView from '../components/Map.jsx';
import { Icon, vehicleIcon } from '../components/icons.jsx';
import { Avatar, DemoBadge, Empty, Segmented, StatusChip } from '../components/ui.jsx';
import { fmtMoney, fmtTime } from '../../../shared/format.js';
import { ACTIVE, ON_BOARD, TERMINAL } from '../../../shared/status.js';
import OrderDrawer from './OrderDrawer.jsx';
import NewOrder from './NewOrder.jsx';
import Arrivals from './Arrivals.jsx';
import AutoAssignReport from './AutoAssignReport.jsx';

const HOUR = 3600_000;
const RIDER_ORDER = { on_delivery: 0, online: 1, offline: 2 };
export const firstName = (n) => String(n ?? '').split(' ')[0];

export default function Live({ creating = false }) {
  const b = useBoard();
  const { orderId } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const config = useConfig();
  const now = useServerNow(5000);
  const [params, setParams] = useSearchParams();
  const [selRider, setSelRider] = useState(null);
  const [dragging, setDragging] = useState(null);
  const [report, setReport] = useState(null);
  const [assigning, setAssigning] = useState(false);
  const tz = b.shop.timezone;

  const orders = Object.values(b.orders);
  const riders = Object.values(b.riders).sort((x, y) => RIDER_ORDER[x.status] - RIDER_ORDER[y.status] || x.name.localeCompare(y.name));
  const queue = orders.filter((o) => o.status === 'new').sort((x, y) => (x.priority === 'urgent' ? 0 : 1) - (y.priority === 'urgent' ? 0 : 1) || x.promisedAt - y.promisedAt);
  const active = orders.filter((o) => ACTIVE.has(o.status)).sort((x, y) => Number(y.late) - Number(x.late) || (x.etaAt ?? x.promisedAt) - (y.etaAt ?? y.promisedAt));
  const done = orders.filter((o) => TERMINAL.has(o.status) && (o.closedAt ?? 0) > now - 12 * HOUR).sort((x, y) => y.closedAt - x.closedAt);
  const tab = params.get('tab') ?? (queue.length ? 'queue' : 'active');
  const list = tab === 'queue' ? queue : tab === 'active' ? active : done;
  const selected = orderId ? b.orders[orderId] : null;
  const focusRider = selRider ?? selected?.riderId ?? null;

  const assign = async (oid, riderId) => {
    try {
      await call(`/orders/${oid}/assign`, { method: 'POST', body: { riderId } });
      toast({ title: `#${b.orders[oid]?.number} assigned to ${firstName(b.riders[riderId]?.name)}`, tone: 'good', ttl: 2500 });
    } catch (err) {
      toast({ title: "Couldn't assign", body: errorText(err), tone: 'bad' });
    }
  };
  const autoAssign = async () => {
    setAssigning(true);
    try {
      const { results } = await call('/orders/auto-assign', { method: 'POST', body: {} });
      setReport(results);
    } catch (err) {
      toast({ title: 'Auto-assign failed', body: errorText(err), tone: 'bad' });
    } finally {
      setAssigning(false);
    }
  };

  const map = useMemo(() => {
    const ridersOnMap = riders
      .filter((r) => r.lat != null)
      .map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, heading: r.heading, vehicle: r.vehicle, label: firstName(r.name), selected: r.id === focusRider, dim: focusRider != null && r.id !== focusRider }));
    const drops = [...queue, ...active].map((o) => ({
      id: o.id,
      lat: o.lat,
      lng: o.lng,
      label: String(o.number),
      tone: o.late ? 'late' : ON_BOARD.has(o.status) ? 'onboard' : o.status === 'new' ? 'new' : 'assigned',
      selected: o.id === orderId,
    }));
    if (selected && TERMINAL.has(selected.status)) drops.push({ id: selected.id, lat: selected.lat, lng: selected.lng, label: String(selected.number), tone: 'assigned', selected: true });
    const paths = riders
      .filter((r) => r.route?.length > 1)
      .map((r) => ({ id: r.id, points: r.route, tone: focusRider == null || r.id === focusRider ? 'active' : 'muted', dashed: false }));
    paths.sort((x, y) => (x.tone === 'active') - (y.tone === 'active'));
    return { ridersOnMap, drops, paths };
  }, [riders, queue, active, orderId, selected, focusRider]);

  const focus = selected ? [selected, b.riders[selected.riderId]?.lat != null ? b.riders[selected.riderId] : null] : null;

  return (
    <main className={`live ${orderId ? 'has-drawer' : ''}`} style={{ position: 'relative' }}>
      <section className="rail rail-left" aria-label="Orders">
        <div className="rail-head">
          <h2>Orders</h2>
          <span className="count">{queue.length + active.length} open</span>
          <span className="spacer" />
          <button className="btn btn-sm" onClick={autoAssign} disabled={assigning || !queue.length} title="Give each waiting order to the rider it adds the least time for">
            <Icon name="bolt" size={15} /> Auto-assign
          </button>
        </div>
        <div className="rail-tabs">
          <Segmented
            label="Order list"
            value={tab}
            onChange={(v) => setParams((p) => (p.set('tab', v), p), { replace: true })}
            options={[
              { value: 'queue', label: `Queue ${queue.length}` },
              { value: 'active', label: `Active ${active.length}` },
              { value: 'done', label: `Done ${done.length}` },
            ]}
          />
        </div>
        <div className="rail-scroll">
          {list.length === 0 &&
            (tab === 'queue' ? (
              <Empty icon="check" title="Queue is clear" action={<button className="btn btn-sm" onClick={() => navigate('/board/new')}>New order</button>}>
                {b.shop.autoAssign ? 'Auto-assign is on: new orders go straight to a rider.' : 'New orders wait here until you assign them.'}
              </Empty>
            ) : tab === 'active' ? (
              <Empty icon="scooter" title="Nobody is out right now">
                Assigned orders and parcels on the road show up here.
              </Empty>
            ) : (
              <Empty icon="box" title="Nothing finished yet">
                Delivered, failed and cancelled orders from the last 12 hours.
              </Empty>
            ))}
          {list.map((o) => (
            <OrderCard key={o.id} o={o} tz={tz} rider={b.riders[o.riderId]} selected={o.id === orderId} onOpen={() => navigate(`/board/orders/${o.id}?tab=${tab}`)} onDrag={setDragging} dragging={dragging === o.id} />
          ))}
        </div>
      </section>

      <section className="map-pane" aria-label="Live map">
        <div className="map-stage">
        <MapView
          mode={b.shop.mapMode}
          shop={b.shop}
          riders={map.ridersOnMap}
          drops={map.drops}
          paths={map.paths}
          focus={focus}
          fitKey={orderId ?? 'all'}
          onDropClick={(id) => navigate(`/board/orders/${id}?tab=${tab}`)}
          onRiderClick={(id) => setSelRider((s) => (s === id ? null : id))}
          label={`Live map of ${b.shop.name}'s riders and drops`}
        />
        <div className="map-overlay-top">{b.shop.isDemo && <DemoBadge>Demo town with simulated riders</DemoBadge>}</div>
        <div className="map-legend" aria-hidden="true">
          <span>
            <i className="ml-new" />
            Waiting
          </span>
          <span>
            <i className="ml-assigned" />
            Assigned
          </span>
          <span>
            <i className="ml-onboard" />
            With rider
          </span>
          <span>
            <i className="ml-late" />
            Late
          </span>
          <span>
            <i className="ml-route" />
            Route
          </span>
        </div>
        </div>
        <Arrivals tz={tz} orders={[...queue, ...active]} riders={b.riders} onOpen={(id) => navigate(`/board/orders/${id}?tab=${tab}`)} onMove={assign} />
      </section>

      <section className="rail rail-right" aria-label="Riders">
        <div className="rail-head">
          <h2>Riders</h2>
          <span className="count">
            {riders.filter((r) => r.status !== 'offline').length}/{riders.length} on shift
          </span>
          <span className="spacer" />
          <span className="faint" style={{ fontSize: 12 }}>
            batch ≤ {b.shop.batchSize}
          </span>
        </div>
        <div className="rail-scroll">
          {riders.length === 0 && (
            <Empty icon="users" title="No riders yet" action={<button className="btn btn-sm" onClick={() => navigate('/board/settings')}>Add a rider</button>}>
              Add riders in Settings. Each gets a PIN to log in to the rider app.
            </Empty>
          )}
          {riders.map((r) => (
            <RiderLane key={r.id} r={r} orders={b.orders} tz={tz} now={now} batchSize={b.shop.batchSize} demoSpeed={config?.demoSpeed} selected={focusRider === r.id} onSelect={() => setSelRider((s) => (s === r.id ? null : r.id))} dragging={dragging} onDropOrder={(oid) => assign(oid, r.id)} onOpen={(oid) => navigate(`/board/orders/${oid}?tab=${tab}`)} />
          ))}
        </div>
      </section>

      {orderId && <OrderDrawer orderId={orderId} onClose={() => navigate(`/board?tab=${tab}`)} />}
      {creating && <NewOrder onClose={() => navigate('/board')} />}
      {report && <AutoAssignReport results={report} onClose={() => setReport(null)} />}
    </main>
  );
}

function OrderCard({ o, tz, rider, selected, onOpen, onDrag, dragging }) {
  const draggable = o.status === 'new' || o.status === 'assigned';
  const terminal = TERMINAL.has(o.status);
  const etaLate = o.etaAt && o.etaAt > o.promisedAt;
  return (
    <button
      type="button"
      className={`ocard ${selected ? 'is-selected' : ''} ${o.late ? 'is-late' : ''} ${dragging ? 'is-dragging' : ''}`}
      onClick={onOpen}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', o.id);
        e.dataTransfer.effectAllowed = 'move';
        onDrag(o.id);
      }}
      onDragEnd={() => onDrag(null)}
      aria-label={`Order ${o.number}, ${o.customerName}`}
    >
      <div className="ocard-top">
        <span className="ocard-num">#{o.number}</span>
        <StatusChip status={o.status} late={o.late && !terminal} />
        {o.priority === 'urgent' && <span className="chip chip-urgent">Urgent</span>}
        {draggable && (
          <span className="ocard-grip" title="Drag onto a rider">
            <Icon name="grip" size={16} />
          </span>
        )}
      </div>
      <div className="ocard-name">{o.customerName}</div>
      <div className="ocard-addr">{o.address}</div>
      <div className="ocard-meta">
        {terminal ? (
          <span>
            {o.status === 'delivered' ? (o.deliveredLate ? 'Late, ' : 'On time, ') : ''}
            {fmtTime(o.closedAt, tz)}
          </span>
        ) : (
          <>
            <span>
              due <b>{fmtTime(o.promisedAt, tz)}</b>
            </span>
            {o.etaAt && ACTIVE.has(o.status) && (
              <span className={etaLate ? 'due-late' : ''}>
                ETA <b className={etaLate ? 'due-late' : ''}>{fmtTime(o.etaAt, tz)}</b>
              </span>
            )}
          </>
        )}
        <span>{o.payment === 'cod' ? `COD ${fmtMoney(o.codAmount)}` : 'Prepaid'}</span>
        {rider && <em className="ocard-rider">{firstName(rider.name)}</em>}
      </div>
    </button>
  );
}

function RiderLane({ r, orders, tz, now, batchSize, demoSpeed, selected, onSelect, dragging, onDropOrder, onOpen }) {
  const [over, setOver] = useState(false);
  const plan = r.plan ?? [];
  const carrying = Object.values(orders).filter((o) => o.riderId === r.id && ACTIVE.has(o.status)).length;
  const dragOk = dragging && r.status !== 'offline' && (carrying < batchSize || orders[dragging]?.riderId === r.id);
  const nextIdx = plan.findIndex((s) => s.kind === 'pickup' || ['on_the_way', 'arrived'].includes(s.status));
  let n = 0;
  const dropNo = plan.map((s) => (s.kind === 'drop' ? ++n : null));
  return (
    <article
      className={`lane ${selected ? 'is-selected' : ''} ${over ? (dragOk ? 'drop-target' : 'drop-bad') : ''}`}
      onDragOver={(e) => {
        if (!dragging) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = dragOk ? 'move' : 'none';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const oid = e.dataTransfer.getData('text/plain');
        if (oid && dragOk) onDropOrder(oid);
      }}
      aria-label={`${r.name}, ${r.status.replace('_', ' ')}`}
    >
      <div className="lane-head" onClick={onSelect} role="button" tabIndex={0} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect())} aria-pressed={selected}>
        <Avatar name={r.name} colorIndex={r.colorIndex} size={34} />
        <div className="who">
          <strong>{r.name}</strong>
          <span className="lane-sub">
            <span className={`rstatus rstatus-${r.status}`}>
              <i />
              {r.status === 'on_delivery' ? 'On delivery' : r.status === 'online' ? 'Ready at shop' : 'Off shift'}
            </span>
            <span className="faint">·</span>
            <Icon name={vehicleIcon(r.vehicle)} size={14} />
          </span>
        </div>
        <span className="lane-batch" title="Parcels in the current batch">
          {carrying}/{batchSize}
        </span>
      </div>
      {plan.length > 0 ? (
        <ol className="stops">
          {plan.map((s, i) => {
            const o = s.orderId ? orders[s.orderId] : null;
            const late = o && s.etaAt > o.promisedAt;
            return (
              <li key={`${s.kind}-${s.orderId ?? i}`} className={`stop ${s.kind === 'pickup' ? 'stop-pickup' : ''} ${i === nextIdx ? 'stop-next' : ''}`}>
                <span className="stop-dot">{s.kind === 'pickup' ? <Icon name="store" size={12} strokeWidth={2.2} /> : dropNo[i]}</span>
                <span className="stop-label">
                  {s.kind === 'pickup' ? (
                    <span>
                      Pick up {s.orderIds.length} at shop
                    </span>
                  ) : (
                    <button type="button" onClick={() => onOpen(s.orderId)}>
                      <span className="mono">#{s.number}</span> {o ? firstName(o.customerName) : ''}
                      {s.status === 'arrived' && <span className="faint"> · at door</span>}
                    </button>
                  )}
                </span>
                <span className={`stop-eta ${late ? 'late' : ''}`}>{s.status === 'arrived' ? 'now' : fmtTime(s.etaAt, tz)}</span>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="lane-idle">{r.status === 'offline' ? 'Not on shift.' : dragging ? 'Drop an order here.' : 'Free for the next order.'}</p>
      )}
      {r.status === 'on_delivery' && (
        <div className="lane-foot">
          {!r.simulated && (
            <span>
              <b>{r.speedMps ? Math.round(r.speedMps * 3.6) : '–'}</b> km/h avg
            </span>
          )}
          <span>
            fix <b>{r.lastFixAt ? `${Math.max(0, Math.round((now - r.lastFixAt) / 1000))}s` : '–'}</b> ago
          </span>
          {r.simulated && <span>simulated GPS{demoSpeed > 1 ? `, sped up ${demoSpeed}×` : ''}</span>}
        </div>
      )}
    </article>
  );
}
