import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { Icon } from '../components/icons.jsx';

const ToastContext = createContext(() => {});

/** In-app notifications: the fallback (and companion) to Web Push. */
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const seq = useRef(0);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (t) => {
      const id = ++seq.current;
      const item = typeof t === 'string' ? { title: t } : t;
      setToasts((all) => [...all.slice(-3), { id, tone: 'info', ...item }]);
      setTimeout(() => dismiss(id), item.ttl ?? (item.tone === 'bad' || item.tone === 'warn' ? 9000 : 5000));
      return id;
    },
    [dismiss],
  );
  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            <span className="toast-icon">
              <Icon name={t.tone === 'bad' ? 'alert' : t.tone === 'warn' ? 'clock' : t.tone === 'good' ? 'check' : t.icon ?? 'bell'} />
            </span>
            <div className="toast-body" onClick={t.onClick} role={t.onClick ? 'button' : undefined}>
              <strong>{t.title}</strong>
              {t.body && <span>{t.body}</span>}
            </div>
            <button className="icon-btn ghost" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              <Icon name="x" size={16} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);
