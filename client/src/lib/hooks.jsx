import { useCallback, useEffect, useRef, useState, createContext, useContext } from 'react';
import { api } from './api.js';

/** Re-renders every `ms` and returns the current time (for countdowns and "2 min ago"). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Server time offset, so countdowns agree with the server's clock (the demo runs on it). */
let skew = 0;
export const setServerNow = (serverNow) => {
  if (Number.isFinite(serverNow)) skew = serverNow - Date.now();
};
export const serverNow = () => Date.now() + skew;
export function useServerNow(ms = 1000) {
  useNow(ms);
  return serverNow();
}

export function useStored(key, initial) {
  const [value, setValue] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? initial : JSON.parse(raw);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v) =>
      setValue((prev) => {
        const next = typeof v === 'function' ? v(prev) : v;
        localStorage.setItem(key, JSON.stringify(next));
        return next;
      }),
    [key],
  );
  return [value, set];
}

const ConfigContext = createContext(null);
export function ConfigProvider({ children }) {
  const [config, setConfig] = useState(null);
  useEffect(() => {
    let stop = false;
    const load = () =>
      api('/config')
        .then((c) => !stop && setConfig(c))
        .catch(() => !stop && setTimeout(load, 3000));
    load();
    return () => {
      stop = true;
    };
  }, []);
  return <ConfigContext.Provider value={config}>{children}</ConfigContext.Provider>;
}
export const useConfig = () => useContext(ConfigContext);

export function useMedia(query) {
  const [match, setMatch] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** Calls fn on an interval while mounted, with the latest fn. */
export function useInterval(fn, ms) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (ms == null) return;
    const t = setInterval(() => ref.current(), ms);
    return () => clearInterval(t);
  }, [ms]);
}

export function useTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} · DropTrack` : 'DropTrack';
  }, [title]);
}
