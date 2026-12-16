// Per-order chat between the customer, the rider and the shop. Rate-limited on the server.
import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';
import { errorText } from '../lib/api.js';
import { fmtTime } from '../../../shared/format.js';

const WHO = { customer: 'Customer', rider: 'Rider', shop: 'Shop', system: '' };

export default function Chat({ messages, me, onSend, tz, names = {}, quick = [], disabled = false, placeholder = 'Write a message' }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const log = useRef(null);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' });
  }, [messages.length]);
  const send = async (body) => {
    if (!body.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSend(body.trim());
      setText('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="chat">
      <div className="chat-log" ref={log} aria-live="polite">
        {messages.length === 0 && <p className="faint" style={{ fontSize: 12.5 }}>No messages yet.</p>}
        {messages.map((m) => (
          <div key={m.id} className={`bubble ${m.sender === me ? 'mine' : ''} ${m.sender === 'system' ? 'system' : ''}`}>
            {m.sender !== 'system' && (
              <small>
                {m.sender === me ? 'You' : names[m.sender] ?? WHO[m.sender]} · {fmtTime(m.at, tz)}
              </small>
            )}
            {m.body}
          </div>
        ))}
      </div>
      {!disabled && (
        <>
          {quick.length > 0 && (
            <div className="quick-replies">
              {quick.map((q) => (
                <button key={q} type="button" onClick={() => send(q)} disabled={busy}>
                  {q}
                </button>
              ))}
            </div>
          )}
          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              send(text);
            }}
          >
            <input className="input" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label="Message" />
            <button className="icon-btn" style={{ width: 40, height: 40 }} aria-label="Send" disabled={busy || !text.trim()}>
              <Icon name="send" size={18} />
            </button>
          </form>
          {error && (
            <p className="form-error">
              <Icon name="alert" size={15} /> {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
