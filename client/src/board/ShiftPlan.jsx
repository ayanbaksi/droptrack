// The next seven days, hour by hour: orders to expect and riders needed, against the number
// of riders the shop can put on.
import { useEffect, useState } from 'react';
import { useBoard } from './BoardApp.jsx';
import { board as call, errorText } from '../lib/api.js';
import { useStored, useTitle } from '../lib/hooks.jsx';
import { Empty, ErrorState, Spinner } from '../components/ui.jsx';

const hourName = (h) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
const dayName = (key, opts) => new Date(`${key}T12:00:00Z`).toLocaleDateString('en-IN', { ...opts, timeZone: 'UTC' });

export default function ShiftPlan() {
  const b = useBoard();
  const team = Object.keys(b.riders).length;
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState(null);
  const [have, setHave] = useStored('droptrack:plan-riders', Math.max(1, team - 2));
  const [sel, setSel] = useState(null);
  useTitle('Shift plan');
  const load = () => {
    setError(null);
    call('/shift-plan').then(setPlan).catch(setError);
  };
  useEffect(load, []);
  if (error)
    return (
      <main className="page">
        <ErrorState onRetry={load}>{errorText(error)}</ErrorState>
      </main>
    );
  if (!plan) return <Spinner label="Working out the week" />;
  if (plan.basedOnDays < 3)
    return (
      <main className="page">
        <Empty icon="chart" title="Not enough history yet">
          The plan needs at least three finished days of orders. It fills in by itself.
        </Empty>
      </main>
    );
  const used = plan.days.flatMap((d) => d.hours.filter((h) => h.riders).map((h) => h.hour));
  const first = Math.min(...used);
  const last = Math.max(...used);
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const peak = Math.max(...plan.days.flatMap((d) => d.hours.map((h) => h.orders)));
  const short = plan.days.flatMap((d) => d.hours.filter((h) => h.riders > have).map((h) => ({ ...h, day: d.day })));
  const worst = [...short].sort((a, c) => c.riders - a.riders || c.orders - a.orders)[0];
  const cur = sel ?? (worst ? { day: worst.day, hour: worst.hour } : { day: plan.days[0].day, hour: hours[0] });
  const curH = plan.days.find((d) => d.day === cur.day).hours[cur.hour];
  const tomorrow = plan.days[0];
  const needTomorrow = Math.max(...tomorrow.hours.map((h) => h.riders));
  const extraHours = short.reduce((a, h) => a + h.riders - have, 0);

  return (
    <main className="page">
      <div className="page-inner plan">
        <div className="page-head">
          <div>
            <h1>
              Tomorrow: about {tomorrow.orders} orders, up to {needTomorrow} riders at once
            </h1>
            <p>Forecast from your last {plan.basedOnDays} days, with the same weekday counting most.</p>
          </div>
        </div>
        <div className="plan-controls">
          <label className="plan-have">
            <span>
              Riders on shift <b className="num">{have}</b>
            </span>
            <input type="range" min={1} max={Math.max(8, team)} value={have} onChange={(e) => setHave(Number(e.target.value))} />
          </label>
          <p className={short.length ? 'plan-verdict is-short' : 'plan-verdict'}>
            {short.length ? (
              <>
                With {have} {have === 1 ? 'rider' : 'riders'} you are short in <b>{short.length} hours</b> this week. Covering them takes {extraHours} more rider-hours.
              </>
            ) : (
              <>
                {have} {have === 1 ? 'rider covers' : 'riders cover'} every hour of the week.
              </>
            )}
          </p>
        </div>
        <div className="plan-scroll">
          <table className="plan-grid">
            <caption className="sr-only">Riders needed per hour for the next seven days</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                {hours.map((h) => (
                  <th key={h} scope="col">
                    {hourName(h)}
                  </th>
                ))}
                <th scope="col">Orders</th>
              </tr>
            </thead>
            <tbody>
              {plan.days.map((d) => (
                <tr key={d.day}>
                  <th scope="row">
                    {dayName(d.day, { weekday: 'short' })} <small>{dayName(d.day, { day: 'numeric', month: 'short' })}</small>
                  </th>
                  {hours.map((h) => {
                    const c = d.hours[h];
                    const on = cur.day === d.day && cur.hour === h;
                    return (
                      <td key={h}>
                        <button type="button" className={`${c.riders > have ? 'is-short' : ''} ${on ? 'is-on' : ''}`} style={{ '--k': `${Math.round((c.orders / peak) * 100)}%` }} onClick={() => setSel({ day: d.day, hour: h })} onMouseEnter={() => setSel({ day: d.day, hour: h })} aria-label={`${dayName(d.day, { weekday: 'long' })} ${hourName(h)}: ${c.orders} orders, ${c.riders} riders${c.riders > have ? ', short' : ''}`}>
                          {c.riders || ''}
                        </button>
                      </td>
                    );
                  })}
                  <td className="plan-total num">{d.orders}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="plan-detail" aria-live="polite">
          <p>
            <b>
              {dayName(cur.day, { weekday: 'long' })}, {hourName(cur.hour)}
            </b>{' '}
            brings about {curH.orders} {curH.orders === 1 ? 'order' : 'orders'} and needs {curH.riders} {curH.riders === 1 ? 'rider' : 'riders'}
            {curH.riders > have ? `, ${curH.riders - have} more than you have on.` : '.'}
          </p>
          <ul className="plan-key">
            <li>
              <i className="k-low" /> quiet
            </li>
            <li>
              <i className="k-high" /> busy
            </li>
            <li>
              <i className="k-short" /> not enough riders
            </li>
          </ul>
        </div>
        <p className="muted plan-how">The number in each box is riders needed. One order takes about {plan.minPerOrder} rider-minutes here, measured from your own deliveries and shared trips, and the plan leaves a quarter of each hour free.</p>
      </div>
    </main>
  );
}
