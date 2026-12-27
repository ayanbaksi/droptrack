// The front door: what DropTrack is, one click into each of its apps, and (with DEMO=1) the
// demo town running live, including one parcel as the shop, rider and customer see it.
import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useConfig, useServerNow, useTitle } from '../lib/hooks.jsx';
import { useLive } from '../lib/socket.js';
import { useToast } from '../lib/toasts.jsx';
import MapView from '../components/Map.jsx';
import { startTour } from '../components/Showcase.jsx';
import { Icon } from '../components/icons.jsx';
import { Logo, ThemeToggle } from '../components/ui.jsx';
import { fmtMoney, fmtTime } from '../../../shared/format.js';
import { ACTIVE, CUSTOMER_LABEL, ON_BOARD, TERMINAL } from '../../../shared/status.js';

const first = (name) => String(name ?? '').split(' ')[0];

/** The demo shop's board, live. */
function useDemoBoard(key) {
  const [board, setBoard] = useState(null);
  const upsert = (field) => (item) => setBoard((b) => b && { ...b, [field]: { ...b[field], [item.id]: item } });
  useLive({
    enabled: Boolean(key),
    join: 'dispatch:join',
    payload: { key },
    onJoined: (res) => res.board && setBoard({ shop: res.board.shop, riders: Object.fromEntries(res.board.riders.map((r) => [r.id, r])), orders: Object.fromEntries(res.board.orders.map((o) => [o.id, o])) }),
    on: { 'board:rider': upsert('riders'), 'board:order': upsert('orders') },
  });
  return board;
}

const riderMark = (r) => ({ id: r.id, lat: r.lat, lng: r.lng, heading: r.heading, vehicle: r.vehicle, label: first(r.name) });

function LiveTown({ board }) {
  const props = useMemo(() => {
    if (!board) return {};
    const riders = Object.values(board.riders);
    const orders = Object.values(board.orders).filter((o) => ACTIVE.has(o.status) || o.status === 'new');
    return {
      shop: board.shop,
      riders: riders.filter((r) => r.lat != null).map(riderMark),
      drops: orders.map((o) => ({ id: o.id, lat: o.lat, lng: o.lng, label: String(o.number), tone: o.late ? 'late' : ON_BOARD.has(o.status) ? 'onboard' : o.status === 'new' ? 'new' : 'assigned' })),
      paths: riders.filter((r) => r.route?.length > 1).map((r) => ({ id: r.id, points: r.route, tone: 'active' })),
    };
  }, [board]);
  return <MapView mode="demo" {...props} fitKey="town" label="The demo town, live" />;
}

const STAGES = ['assigned', 'picked_up', 'on_the_way', 'arrived', 'delivered'];
const STAGE_NAME = { assigned: 'Given to a rider', picked_up: 'Collected', on_the_way: 'On the way', arrived: 'At the door', delivered: 'Delivered' };

/** One real order from the demo board, as each of the three people involved sees it. */
function OneParcel({ board, onTrack }) {
  const now = useServerNow(1000);
  const [chosen, setChosen] = useState(null);
  const orders = Object.values(board.orders);
  // Stay with one parcel until a little after it is done, then pick up the next.
  let order = chosen && board.orders[chosen];
  if (!order || (TERMINAL.has(order.status) && now - (order.closedAt ?? 0) > 8000)) {
    order = orders.filter((o) => ON_BOARD.has(o.status) && o.riderId && o.etaAt).sort((a, b) => b.etaAt - a.etaAt)[0] ?? orders.find((o) => o.status === 'assigned') ?? order;
    if (order && order.id !== chosen) queueMicrotask(() => setChosen(order.id));
  }
  if (!order) return null;
  const rider = board.riders[order.riderId];
  const stage = STAGES.indexOf(order.status);
  const mins = order.etaAt ? Math.max(1, Math.round((order.etaAt - now) / 60_000)) : null;
  const tz = board.shop.timezone;
  const done = order.status === 'delivered';
  const position = rider?.lat != null && ON_BOARD.has(order.status) ? rider : null;
  return (
    <section className="parcel" aria-labelledby="parcel-title">
      <div className="parcel-head">
        <h2 id="parcel-title">Order {order.number}, on three screens at once</h2>
        <p>This parcel is moving through the demo town now. Watch all three change together.</p>
        <ol className="parcel-steps">
          {STAGES.map((s, i) => (
            <li key={s} className={i < stage || done ? 'is-done' : i === stage ? 'is-now' : ''} aria-current={i === stage ? 'step' : undefined}>
              {STAGE_NAME[s]}
            </li>
          ))}
        </ol>
      </div>
      <div className="parcel-screens">
        <figure>
          <figcaption>
            <b>The shop</b> sees every parcel and steps in early
          </figcaption>
          <div className="screen screen-shop">
            {orders
              .filter((o) => ACTIVE.has(o.status) || o.id === order.id)
              .sort((a, b) => (b.id === order.id) - (a.id === order.id) || (a.etaAt ?? 0) - (b.etaAt ?? 0))
              .slice(0, 5)
              .map((o) => (
                <div key={o.id} className={`shop-row ${o.id === order.id ? 'is-it' : ''}`}>
                  <b className="num">#{o.number}</b>
                  <span>
                    {o.customerName}
                    <small>{board.riders[o.riderId] ? `with ${first(board.riders[o.riderId].name)}` : 'waiting for a rider'}</small>
                  </span>
                  <em className={o.late ? 'is-late num' : 'num'}>{o.status === 'delivered' ? 'Delivered' : o.status === 'arrived' ? 'At the door' : o.etaAt ? fmtTime(o.etaAt, tz) : '–'}</em>
                </div>
              ))}
          </div>
          <Link to="/board" className="btn" onClick={() => localStorage.getItem('droptrack:dk') || localStorage.setItem('droptrack:dk', onTrack.key)}>
            Open the board
          </Link>
        </figure>
        <figure>
          <figcaption>
            <b>The rider</b> sees the next stop and nothing else
          </figcaption>
          <div className="screen screen-phone">
            <small>{rider ? `${first(rider.name)}'s next stop` : 'Next stop'}</small>
            <strong>{order.address.replace(', Demo town', '')}</strong>
            <span>
              {first(order.customerName)}, {order.items}
            </span>
            <dl>
              <div>
                <dt>Arrive by</dt>
                <dd className="num">{fmtTime(order.promisedAt, tz)}</dd>
              </div>
              <div>
                <dt>{order.payment === 'cod' ? 'Collect' : 'Payment'}</dt>
                <dd className="num">{order.payment === 'cod' ? fmtMoney(order.codAmount) : 'Paid'}</dd>
              </div>
            </dl>
            <span className="phone-action">{done ? 'Delivered' : order.status === 'arrived' ? 'Enter the customer’s code' : order.status === 'assigned' ? 'Collect at the shop' : 'Navigate'}</span>
          </div>
          <Link to="/rider" className="btn">
            Open the rider app
          </Link>
        </figure>
        <figure>
          <figcaption>
            <b>The customer</b> sees when it arrives, from a link
          </figcaption>
          <div className="screen screen-phone screen-customer">
            <strong aria-live="polite">{done ? 'Enjoy it' : order.status === 'arrived' ? 'At your door' : mins ? `Arriving in ${mins} min` : 'Getting ready'}</strong>
            <span>{CUSTOMER_LABEL[order.status]}</span>
            <div className="mini-map" aria-hidden="true">
              <MapView mode="demo" compact riders={position ? [{ ...riderMark(position), label: null }] : []} drops={[{ id: 'home', lat: order.lat, lng: order.lng, tone: 'home' }]} focus={position ? [order, position] : [order]} fitKey={order.id} />
            </div>
            <span className="code">
              Code for {rider ? first(rider.name) : 'the rider'} <b className="num">{order.handoffCode}</b>
            </span>
          </div>
          <button className="btn" onClick={onTrack.go}>
            Open a live tracking link
          </button>
        </figure>
      </div>
    </section>
  );
}

export default function Landing() {
  const config = useConfig();
  const navigate = useNavigate();
  const toast = useToast();
  const demo = config?.demoCredentials;
  const board = useDemoBoard(demo?.dispatcherKey);
  const tools = useRef(null);
  useTitle('Live delivery tracking for shops with their own riders');

  const open = (path) => () => {
    if (demo && !localStorage.getItem('droptrack:dk')) localStorage.setItem('droptrack:dk', demo.dispatcherKey);
    navigate(path);
  };
  const openTracking = async () => {
    try {
      const { token } = await api('/demo/live-order');
      navigate(`/t/${token}`);
    } catch {
      toast({ title: 'No parcel is out right now', body: 'Give the demo a few seconds and try again.', tone: 'warn' });
    }
  };
  const out = board ? Object.values(board.orders).filter((o) => ON_BOARD.has(o.status)).length : 0;
  const riding = board ? Object.values(board.riders).filter((r) => r.status === 'on_delivery').length : 0;

  return (
    <div className="landing">
      <section className="hero">
        <div className="hero-map">{demo ? <LiveTown board={board} /> : <MapView mode="demo" fitKey="town" label="The demo town" />}</div>
        <nav className="landing-nav">
          <Logo />
          <span className="spacer" />
          <a className="btn btn-quiet btn-sm" href="https://github.com/ayanbaksi/droptrack" target="_blank" rel="noreferrer">
            Source
          </a>
          <ThemeToggle />
        </nav>
        <div className="hero-copy">
          <h1>Know where every order is before the customer calls</h1>
          <p className="lede">DropTrack runs deliveries for shops with their own riders. One board for the shop, a phone app for the rider, and a live link for the customer.</p>
          <div className="hero-actions">
            <button className="btn btn-primary btn-lg" onClick={demo ? startTour : () => navigate('/start')}>
              {demo ? 'Show me around' : 'Set up a shop'}
            </button>
            <button className="btn btn-lg" onClick={open('/board')}>
              Open the board
            </button>
          </div>
          {board && (
            <p className="hero-now" aria-live="off">
              <i /> Live in the demo town: {riding} {riding === 1 ? 'rider' : 'riders'} out with {out} {out === 1 ? 'parcel' : 'parcels'}
            </p>
          )}
        </div>
      </section>
      {demo && board && <OneParcel board={board} onTrack={{ go: openTracking, key: demo.dispatcherKey }} />}
      <section className="tools" ref={tools} aria-labelledby="tools-title">
        <h2 id="tools-title">For the person running the shop</h2>
        <ul>
          <li>
            <button type="button" onClick={open('/board')}>
              <Icon name="alert" size={22} />
              <b>Catch late orders early</b>
              <span>Every parcel gets a chance of being late, recalculated as riders move, with the fix one tap away.</span>
            </button>
          </li>
          <li>
            <button type="button" onClick={open('/board/replay')}>
              <Icon name="replay" size={22} />
              <b>Replay any day</b>
              <span>See when orders piled up and what went wrong, played back on the map.</span>
            </button>
          </li>
          <li>
            <button type="button" onClick={open('/board/plan')}>
              <Icon name="calendar" size={22} />
              <b>Roster the right number of riders</b>
              <span>Your own order history becomes an hourly forecast for next week.</span>
            </button>
          </li>
        </ul>
      </section>
      <footer className="landing-foot">
        <span>The demo town, Sunrise Bakery, its riders and its customers are made up.</span>
        {demo && (
          <span>
            Try the rider app with shop code <b>{demo.shopCode}</b> and PIN <b className="num">{demo.riders[0].pin}</b>.
          </span>
        )}
        <span>Real shops use OpenStreetMap maps © OpenStreetMap contributors.</span>
        <Link to="/start">Set up your own shop</Link>
      </footer>
    </div>
  );
}
