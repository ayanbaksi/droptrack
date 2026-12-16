import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from './icons.jsx';
import { STATUS_LABEL } from '../../../shared/status.js';
import { useTheme } from '../lib/theme.jsx';
import { seriesColor } from '../lib/palette.js';

export function Logo({ to = '/', small = false }) {
  return (
    <Link to={to} className={`logo ${small ? 'logo-sm' : ''}`} aria-label="DropTrack home">
      <svg viewBox="0 0 64 64" width={small ? 26 : 30} height={small ? 26 : 30} aria-hidden="true">
        <rect width="64" height="64" rx="15" className="logo-tile" />
        <path d="M32 10c-9.4 0-17 7.4-17 16.6C15 39 32 54 32 54s17-15 17-27.4C49 17.4 41.4 10 32 10z" className="logo-pin" />
        <circle cx="32" cy="26.5" r="6.5" className="logo-tile" />
      </svg>
      <span>
        Drop<b>Track</b>
      </span>
    </Link>
  );
}

const STATUS_ICON = { new: 'plus', assigned: 'user', picked_up: 'box', on_the_way: 'navigation', arrived: 'door', delivered: 'check', failed: 'alert', cancelled: 'x' };
export function StatusChip({ status, late = false, compact = false }) {
  return (
    <span className={`chip st-${status}`}>
      <Icon name={STATUS_ICON[status]} size={13} strokeWidth={2.2} />
      {!compact && STATUS_LABEL[status]}
      {late && <span className="chip-late">late</span>}
    </span>
  );
}

export function LateChip({ children = 'Running late' }) {
  return (
    <span className="chip chip-warn">
      <Icon name="clock" size={13} strokeWidth={2.2} />
      {children}
    </span>
  );
}

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <button className="icon-btn" onClick={toggle} aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title="Light / dark">
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />
    </button>
  );
}

export function ConnectionBanner({ status, queued = 0 }) {
  if (status === 'live' || status === 'connecting' || status === 'denied') return null;
  return (
    <div className="conn-banner" role="status">
      <Icon name="wifiOff" size={16} />
      <span>{status === 'offline' ? "Can't reach DropTrack." : 'Connection lost. Reconnecting…'}</span>
      {queued > 0 && <span className="conn-queued">{queued} update{queued === 1 ? '' : 's'} waiting to send</span>}
    </div>
  );
}

export function LiveDot({ status }) {
  const label = { live: 'Live', connecting: 'Connecting', reconnecting: 'Reconnecting', offline: 'Offline', denied: 'Signed out' }[status] ?? status;
  return (
    <span className={`live-dot live-${status}`} title={label}>
      <i />
      {label}
    </span>
  );
}

export function Spinner({ label = 'Loading' }) {
  return (
    <div className="spinner-wrap" role="status">
      <span className="spinner" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function Empty({ icon = 'box', title, children, action }) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon name={icon} size={22} />
      </span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ title = 'Something went wrong', children, onRetry }) {
  return (
    <div className="empty empty-error">
      <span className="empty-icon">
        <Icon name="alert" size={22} />
      </span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {onRetry && (
        <button className="btn" onClick={onRetry}>
          <Icon name="refresh" size={16} /> Try again
        </button>
      )}
    </div>
  );
}

/** Modal dialog / bottom sheet on phones. Closes on Escape and backdrop click. */
export function Sheet({ title, onClose, children, wide = false, footer }) {
  const ref = useRef(null);
  useEffect(() => {
    const prev = document.activeElement;
    ref.current?.querySelector('input, textarea, select, button:not(.sheet-close)')?.focus();
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`sheet ${wide ? 'sheet-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <header className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn ghost sheet-close" onClick={onClose} aria-label="Close">
            <Icon name="x" size={18} />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer && <footer className="sheet-foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function Segmented({ value, options, onChange, label }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size={15} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Avatar({ name, colorIndex, size = 32, ring = false }) {
  const { theme } = useTheme();
  const initials = String(name ?? '?')
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <span className={`avatar ${ring ? 'avatar-ring' : ''}`} style={{ '--av': seriesColor(theme, colorIndex), width: size, height: size, fontSize: size * 0.38 }} aria-hidden="true">
      {initials}
    </span>
  );
}

export function Stars({ value = 0, size = 16, onPick, label }) {
  return (
    <span className={`stars ${onPick ? 'stars-input' : ''}`} role={onPick ? 'radiogroup' : 'img'} aria-label={label ?? `${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) =>
        onPick ? (
          <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} star${n > 1 ? 's' : ''}`} className={n <= value ? 'on' : ''} onClick={() => onPick(n)}>
            <Icon name="star" size={size} />
          </button>
        ) : (
          <span key={n} className={n <= value ? 'on' : ''}>
            <Icon name="star" size={size} />
          </span>
        ),
      )}
    </span>
  );
}

export function CopyButton({ text, label = 'Copy', toast }) {
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast?.({ title: 'Copied', tone: 'good', ttl: 2000 });
        } catch {
          toast?.({ title: "Couldn't copy", body: text, tone: 'warn' });
        }
      }}
    >
      <Icon name="copy" size={15} /> {label}
    </button>
  );
}

export function DemoBadge({ children = 'Demo town' }) {
  return (
    <span className="demo-badge" title="Everything here is simulated: a fictional town, shop, riders and customers.">
      <Icon name="map" size={13} /> {children}
    </span>
  );
}
