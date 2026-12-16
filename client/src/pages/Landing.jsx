// The front door: what DropTrack is, and one click into each of its three apps. With DEMO=1
// the hero map is the demo town, live.
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useConfig, useTitle } from '../lib/hooks.jsx';
import { useLive } from '../lib/socket.js';
import { useToast } from '../lib/toasts.jsx';
import MapView from '../components/Map.jsx';
import { Icon } from '../components/icons.jsx';
import { DemoBadge, Logo, ThemeToggle } from '../components/ui.jsx';
import { ACTIVE, ON_BOARD } from '../../../shared/status.js';

function LiveTown({ dkey }) {
  const [board, setBoard] = useState(null);
  const upsert = (field) => (item) => setBoard((b) => b && { ...b, [field]: { ...b[field], [item.id]: item } });
  useLive({
    join: 'dispatch:join',
    payload: { key: dkey },
    onJoined: (res) => res.board && setBoard({ shop: res.board.shop, riders: Object.fromEntries(res.board.riders.map((r) => [r.id, r])), orders: Object.fromEntries(res.board.orders.map((o) => [o.id, o])) }),
    on: { 'board:rider': upsert('riders'), 'board:order': upsert('orders') },
  });
  const props = useMemo(() => {
    if (!board) return {};
    const riders = Object.values(board.riders);
    const orders = Object.values(board.orders).filter((o) => ACTIVE.has(o.status) || o.status === 'new');
    return {
      shop: board.shop,
      riders: riders.filter((r) => r.lat != null).map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, heading: r.heading, vehicle: r.vehicle, label: r.name.split(' ')[0] })),
      drops: orders.map((o) => ({ id: o.id, lat: o.lat, lng: o.lng, label: String(o.number), tone: o.late ? 'late' : ON_BOARD.has(o.status) ? 'onboard' : o.status === 'new' ? 'new' : 'assigned' })),
      paths: riders.filter((r) => r.route?.length > 1).map((r) => ({ id: r.id, points: r.route, tone: 'active' })),
    };
  }, [board]);
  return <MapView mode="demo" {...props} fitKey="town" label="Demo town, live" />;
}

export default function Landing() {
  const config = useConfig();
  const navigate = useNavigate();
  const toast = useToast();
  const demo = config?.demoCredentials;
  useTitle('Live delivery tracking for shops with their own riders');

  const openBoard = () => {
    if (demo) localStorage.setItem('droptrack:dk', demo.dispatcherKey);
    navigate('/board');
  };
  const openTracking = async () => {
    try {
      const { token } = await api('/demo/live-order');
      navigate(`/t/${token}`);
    } catch {
      toast({ title: 'No parcel is out right now', body: 'Give the demo a few seconds and try again.', tone: 'warn' });
    }
  };

  return (
    <div className="landing">
      <nav className="landing-nav">
        <Logo />
        {config?.demo && <DemoBadge>Demo town is running</DemoBadge>}
        <span className="spacer" />
        <a className="btn btn-quiet btn-sm" href="https://github.com/ayanbaksi/droptrack" target="_blank" rel="noreferrer">
          Source
        </a>
        <ThemeToggle />
      </nav>
      <section className="hero">
        <div>
          <h1>
            Every rider, <mark>live</mark>.<br />
            Every customer, calm.
          </h1>
          <p className="lede">DropTrack is delivery tracking for shops that run their own riders: a pharmacy, a bakery, a kirana store, a cloud kitchen. Dispatch from one board, ride with a phone, and send customers a link that shows their parcel coming.</p>
          <div className="row" style={{ marginTop: 26, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-lg" onClick={openBoard}>
              <Icon name="map" size={18} /> Open the board
            </button>
            {demo ? (
              <button className="btn btn-lg" onClick={openTracking}>
                <Icon name="pin" size={18} /> Track a live order
              </button>
            ) : (
              <Link className="btn btn-lg" to="/start">
                <Icon name="store" size={18} /> Set up a shop
              </Link>
            )}
          </div>
        </div>
        <div className="hero-map">{demo ? <LiveTown dkey={demo.dispatcherKey} /> : <MapView mode="demo" fitKey="town" label="Demo town" />}</div>
      </section>
      <section className="roles" aria-label="The three apps">
        <article className="role">
          <span className="role-icon">
            <Icon name="map" size={22} />
          </span>
          <h2>Dispatcher board</h2>
          <p>Create orders, drag them onto riders or let auto-assign batch them. Every rider on one map, ETAs that update with each GPS fix, and an alert the moment an order will be late.</p>
          {demo && (
            <div className="creds">
              <span>
                Dispatcher key <b>{demo.dispatcherKey}</b>
              </span>
            </div>
          )}
          <button className="btn" onClick={openBoard}>
            Open board <Icon name="chevronRight" size={16} />
          </button>
        </article>
        <article className="role">
          <span className="role-icon">
            <Icon name="scooter" size={22} />
          </span>
          <h2>Rider app</h2>
          <p>A phone web app: start a shift, see stops in route order, share location only while carrying an order, and close each drop with the customer's 4-digit code. Works through dead zones.</p>
          {demo && (
            <div className="creds">
              <span>
                Shop code <b>{demo.shopCode}</b>
              </span>
              <span>PINs {demo.riders.map((r) => `${r.name.split(' ')[0]} ${r.pin}`).join(' · ')}</span>
            </div>
          )}
          <Link className="btn" to="/rider">
            Open rider app <Icon name="chevronRight" size={16} />
          </Link>
        </article>
        <article className="role">
          <span className="role-icon">
            <Icon name="pin" size={22} />
          </span>
          <h2>Customer link</h2>
          <p>No app, no login. The rider coming on a map, a live countdown, the handoff code, chat with the rider and shop, and a rating at the end. The link stops showing location once delivered, then expires.</p>
          {demo ? (
            <button className="btn" onClick={openTracking}>
              Track a live order <Icon name="chevronRight" size={16} />
            </button>
          ) : (
            <span className="faint" style={{ fontSize: 13 }}>
              Each order's link is on the board.
            </span>
          )}
        </article>
      </section>
      <footer className="landing-foot">
        <span>Demo town, Sunrise Bakery, its riders and customers are fictional and generated.</span>
        <span className="spacer" />
        <span>Real-map mode uses OpenStreetMap tiles © OpenStreetMap contributors.</span>
        <span>MIT licensed</span>
      </footer>
    </div>
  );
}
