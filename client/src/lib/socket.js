// One Socket.IO connection per screen. On every (re)connect it re-joins its room and gets a
// full snapshot back, so nothing is missed while the network was down. `status` drives the
// reconnect banner: a blip shorter than 1.5 s isn't shown.
import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';

export function useLive({ join, payload, onJoined, on = {}, enabled = true }) {
  const [status, setStatus] = useState('connecting');
  const [socket, setSocket] = useState(null);
  const handlers = useRef(on);
  handlers.current = on;
  const joined = useRef(onJoined);
  joined.current = onJoined;
  const key = JSON.stringify(payload ?? null);

  useEffect(() => {
    if (!enabled) return undefined;
    const s = io({ transports: ['websocket', 'polling'], tryAllTransports: true, reconnectionDelayMax: 5000 });
    let timer = null;
    let wasLive = false;
    s.on('connect', () => {
      clearTimeout(timer);
      s.emit(join, JSON.parse(key), (res) => {
        if (res?.error) {
          setStatus('denied');
          joined.current?.(res);
          return;
        }
        wasLive = true;
        setStatus('live');
        joined.current?.(res);
      });
    });
    s.on('disconnect', () => {
      clearTimeout(timer);
      timer = setTimeout(() => setStatus(wasLive ? 'reconnecting' : 'connecting'), 1500);
    });
    s.on('connect_error', () => {
      clearTimeout(timer);
      timer = setTimeout(() => setStatus(wasLive ? 'reconnecting' : 'offline'), 1500);
    });
    s.onAny((event, ...args) => handlers.current[event]?.(...args));
    setSocket(s);
    return () => {
      clearTimeout(timer);
      s.close();
      setSocket(null);
    };
  }, [join, key, enabled]);

  return { socket, status };
}

/** emit with an ack, as a promise. */
export const ask = (socket, event, payload, timeoutMs = 8000) =>
  new Promise((resolve) => {
    if (!socket?.connected) return resolve({ error: 'network' });
    socket.timeout(timeoutMs).emit(event, payload, (err, res) => resolve(err ? { error: 'network' } : res));
  });
