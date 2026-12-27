// The dispatcher board: one live connection (room shop:<id>) feeding every board screen.
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useLive } from '../lib/socket.js';
import { KEYS, api, errorText } from '../lib/api.js';
import { setServerNow, useConfig, useServerNow, useTitle } from '../lib/hooks.jsx';
import { useToast } from '../lib/toasts.jsx';
import { Icon } from '../components/icons.jsx';
import { ConnectionBanner, DemoBadge, LiveDot, Logo, Spinner, ThemeToggle } from '../components/ui.jsx';
import { fmtTime } from '../../../shared/format.js';
import { TERMINAL } from '../../../shared/status.js';
import Live from './Live.jsx';
import Analytics from './Analytics.jsx';
import Settings from './Settings.jsx';
import Replay from './Replay.jsx';
import ShiftPlan from './ShiftPlan.jsx';
import { openPalette } from '../components/Showcase.jsx';
import { useCommands } from '../lib/commands.js';

const BoardContext = createContext(null);
export const useBoard = () => useContext(BoardContext);

function reducer(state, action) {
  switch (action.type) {
    case 'snapshot': {
      const { shop, riders, orders } = action.board;
      return { shop, riders: Object.fromEntries(riders.map((r) => [r.id, r])), orders: Object.fromEntries(orders.map((o) => [o.id, o])) };
    }
    case 'order':
      return state && { ...state, orders: { ...state.orders, [action.order.id]: action.order } };
    case 'rider':
      return state && { ...state, riders: { ...state.riders, [action.rider.id]: action.rider } };
    case 'shop':
      return state && { ...state, shop: { ...state.shop, ...action.shop } };
    case 'reset':
      return null;
    default:
      return state;
  }
}

export default function BoardApp() {
  const [key, setKey] = useState(() => localStorage.getItem(KEYS.dispatcher));
  const signIn = (k) => {
    localStorage.setItem(KEYS.dispatcher, k);
    setKey(k);
  };
  const signOut = useCallback(() => {
    localStorage.removeItem(KEYS.dispatcher);
    setKey(null);
  }, []);
  if (!key) return <BoardLogin onKey={signIn} />;
  return <BoardSession key={key} dkey={key} signOut={signOut} />;
}

function BoardSession({ dkey, signOut }) {
  const [state, dispatch] = useReducer(reducer, null);
  const [denied, setDenied] = useState(null);
  const toast = useToast();
  const navigate = useNavigate();
  const listeners = useRef(new Set());
  const subscribe = useCallback((fn) => {
    listeners.current.add(fn);
    return () => listeners.current.delete(fn);
  }, []);
  const publish = (event, payload) => listeners.current.forEach((fn) => fn(event, payload));

  const { socket, status } = useLive({
    join: 'dispatch:join',
    payload: { key: dkey },
    onJoined: (res) => {
      if (res.error) return setDenied(res.error);
      setServerNow(res.board.now);
      dispatch({ type: 'snapshot', board: res.board });
    },
    on: {
      'board:order': (order) => dispatch({ type: 'order', order }),
      'board:rider': (rider) => dispatch({ type: 'rider', rider }),
      'board:shop': (shop) => dispatch({ type: 'shop', shop }),
      'chat:message': (payload) => publish('chat:message', payload),
      notify: (n) => {
        publish('notify', n);
        if (location.pathname.startsWith('/board/replay')) return; // live news over an old day would confuse
        if (n.kind === 'chat' && location.pathname.endsWith(n.orderId)) return;
        toast({ title: n.title, body: n.body, tone: n.tone ?? (n.kind === 'delivered' || n.kind === 'rating' ? 'good' : n.kind === 'chat' ? 'info' : 'info'), icon: n.kind === 'chat' ? 'chat' : n.kind === 'rating' ? 'star' : undefined, onClick: n.orderId ? () => navigate(`/board/orders/${n.orderId}`) : undefined });
      },
      'auth:revoked': () => {
        if (sessionStorage.getItem('droptrack:rotating')) return;
        toast({ title: 'Dispatcher key rotated', body: 'Sign in with the new key.', tone: 'warn' });
        signOut();
      },
    },
  });

  // Refresh the snapshot every minute as a safety net (and keep server time in sync).
  useEffect(() => {
    const t = setInterval(() => {
      api('/board', { key: dkey })
        .then((b) => {
          setServerNow(b.now);
          dispatch({ type: 'snapshot', board: b });
        })
        .catch(() => {});
    }, 60_000);
    return () => clearInterval(t);
  }, [dkey]);

  const value = useMemo(() => (state ? { ...state, key: dkey, socket, status, subscribe, signOut } : null), [state, dkey, socket, status, subscribe, signOut]);

  // Open orders can be found from the command palette.
  const openOrders = state ? Object.values(state.orders).filter((o) => !TERMINAL.has(o.status)) : [];
  const orderSig = openOrders.map((o) => o.id).join();
  useCommands(useMemo(() => openOrders.map((o) => ({ label: `#${o.number} ${o.customerName}`, group: 'Order', keywords: o.address, to: `/board/orders/${o.id}` })), [orderSig])); // eslint-disable-line react-hooks/exhaustive-deps

  if (denied) return <BoardLogin error={denied === 'invalid_dispatcher_key' ? 'That dispatcher key is no longer valid.' : errorText({ code: denied })} onKey={(k) => (localStorage.setItem(KEYS.dispatcher, k), location.reload())} />;
  if (!value)
    return (
      <div className="board">
        <TopBar />
        <Spinner label="Loading the board" />
      </div>
    );
  return (
    <BoardContext.Provider value={value}>
      <div className="board">
        <TopBar />
        <ConnectionBanner status={status} />
        <Routes>
          <Route path="analytics" element={<Analytics />} />
          <Route path="replay" element={<Replay />} />
          <Route path="plan" element={<ShiftPlan />} />
          <Route path="settings" element={<Settings />} />
          <Route path="orders/:orderId" element={<Live />} />
          <Route path="new" element={<Live creating />} />
          <Route index element={<Live />} />
          <Route path="*" element={<Navigate to="/board" replace />} />
        </Routes>
      </div>
    </BoardContext.Provider>
  );
}

function TopBar() {
  const board = useBoard();
  const now = useServerNow(1000);
  const shop = board?.shop;
  const late = board ? Object.values(board.orders).filter((o) => o.late && !TERMINAL.has(o.status)).length : 0;
  const navigate = useNavigate();
  useTitle(shop ? `${shop.name} board` : 'Board');
  return (
    <header className="topbar">
      <Logo to="/" small />
      {shop && (
        <div className="topbar-shop">
          <strong>{shop.name}</strong>
          {shop.isDemo && <DemoBadge />}
        </div>
      )}
      {shop && (
        <nav className="tabs" aria-label="Board">
          <NavLink to="/board" end className={({ isActive }) => (isActive || location.pathname.startsWith('/board/orders') || location.pathname === '/board/new' ? 'active' : '')}>
            <Icon name="map" size={17} />
            <span>Live</span>
          </NavLink>
          <NavLink to="/board/replay">
            <Icon name="replay" size={17} />
            <span>Replay</span>
          </NavLink>
          <NavLink to="/board/plan">
            <Icon name="calendar" size={17} />
            <span>Shift plan</span>
          </NavLink>
          <NavLink to="/board/analytics">
            <Icon name="chart" size={17} />
            <span>Analytics</span>
          </NavLink>
          <NavLink to="/board/settings">
            <Icon name="settings" size={17} />
            <span>Settings</span>
          </NavLink>
        </nav>
      )}
      <div className="topbar-right">
        {late > 0 && (
          <button className="alert-pill" onClick={() => navigate('/board?tab=active')} title="Orders whose ETA is past the promised time">
            <Icon name="clock" size={15} strokeWidth={2.2} />
            {late} running late
          </button>
        )}
        {board && <LiveDot status={board.status} />}
        {shop && <span className="clock num">{fmtTime(now, shop.timezone)}</span>}
        <button className="icon-btn" onClick={openPalette} aria-label="Search orders, pages and actions" title="Search (Ctrl or ⌘ K)">
          <Icon name="search" size={18} />
        </button>
        <ThemeToggle />
        {shop && (
          <button className="btn btn-primary" onClick={() => navigate('/board/new')}>
            <Icon name="plus" size={17} strokeWidth={2.2} /> New order
          </button>
        )}
      </div>
    </header>
  );
}

function BoardLogin({ onKey, error: initialError }) {
  const config = useConfig();
  const [key, setKey] = useState('');
  const [error, setError] = useState(initialError ?? '');
  const [busy, setBusy] = useState(false);
  useTitle('Dispatcher sign-in');
  const submit = async (k) => {
    setBusy(true);
    setError('');
    try {
      await api('/shop', { key: k.trim() });
      onKey(k.trim());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="board">
      <header className="topbar">
        <Logo to="/" small />
        <div className="topbar-right">
          <ThemeToggle />
        </div>
      </header>
      <div className="auth-wrap">
        <form
          className="auth-card"
          onSubmit={(e) => {
            e.preventDefault();
            submit(key);
          }}
        >
          <div>
            <h1>Dispatcher board</h1>
            <p className="muted" style={{ marginTop: 8 }}>
              Paste your shop's dispatcher key. It was shown once when the shop was created; you can rotate it in Settings.
            </p>
          </div>
          <label className="field">
            <span>Dispatcher key</span>
            <input className="input mono" value={key} onChange={(e) => setKey(e.target.value)} placeholder="dk_…" autoComplete="off" spellCheck={false} />
          </label>
          {error && (
            <p className="form-error">
              <Icon name="alert" size={16} /> {error}
            </p>
          )}
          <button className="btn btn-primary btn-lg" disabled={busy || key.trim().length < 8}>
            Open the board
          </button>
          {config?.demoCredentials && (
            <button type="button" className="btn" onClick={() => submit(config.demoCredentials.dispatcherKey)} disabled={busy}>
              <Icon name="map" size={16} /> Use the demo town's key
            </button>
          )}
          <p className="faint" style={{ fontSize: 13 }}>
            No shop yet? <a href="/start">Set one up</a> in a minute.
          </p>
        </form>
      </div>
    </div>
  );
}
