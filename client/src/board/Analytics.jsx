// Shop analytics: deliveries per day by rider, on-time rate against a 90% target, average
// delivery time, distance, ratings, a per-rider table and a CSV export.
import { useEffect, useState } from 'react';
import { useBoard } from './BoardApp.jsx';
import { board as call, errorText, getKey } from '../lib/api.js';
import { useTitle } from '../lib/hooks.jsx';
import { useTheme } from '../lib/theme.jsx';
import { seriesColor } from '../lib/palette.js';
import { useToast } from '../lib/toasts.jsx';
import { Icon } from '../components/icons.jsx';
import { DemoBadge, ErrorState, Segmented, Spinner, Stars } from '../components/ui.jsx';
import { ChartCard, Legend, LineChart, Meter, StackedColumns } from '../components/charts.jsx';

const TARGET = 90;
const dayLabel = (key) => {
  const [, m, d] = key.split('-').map(Number);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]}`;
};
const fmt1 = (v) => (v == null ? '–' : v.toLocaleString('en-IN', { maximumFractionDigits: 1 }));

export default function Analytics() {
  const b = useBoard();
  const { theme } = useTheme();
  const toast = useToast();
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  useTitle('Analytics');

  const load = () => {
    setLoading(true);
    call(`/analytics?days=${days}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch(setError)
      .finally(() => setLoading(false));
  };
  useEffect(load, [days]); // eslint-disable-line react-hooks/exhaustive-deps

  const exportCsv = async () => {
    try {
      const res = await fetch(`/api/analytics/orders.csv?days=${days}`, { headers: { 'x-dispatcher-key': getKey() } });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: `droptrack-${b.shop.code.toLowerCase()}-${days}d.csv` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast({ title: "Couldn't export the CSV", tone: 'bad' });
    }
  };

  return (
    <main className="page">
      <div className="page-inner">
        <div className="page-head">
          <div>
            <h1>Analytics</h1>
            <p>
              {b.shop.name}, last {days} days{data ? ` (${dayLabel(data.from)} to ${dayLabel(data.to)})` : ''}. Times in {b.shop.timezone}.
            </p>
          </div>
          <span className="spacer" />
          {b.shop.isDemo && <DemoBadge>Seeded demo history</DemoBadge>}
          <Segmented
            label="Date range"
            value={days}
            onChange={setDays}
            options={[
              { value: 7, label: '7 days' },
              { value: 14, label: '14 days' },
              { value: 30, label: '30 days' },
              { value: 90, label: '90 days' },
            ]}
          />
          <button className="btn" onClick={exportCsv}>
            <Icon name="download" size={16} /> Export CSV
          </button>
        </div>
        {error && !data && <ErrorState onRetry={load}>{errorText(error)}</ErrorState>}
        {!data && !error && <Spinner />}
        {data && <Report data={data} theme={theme} loading={loading} />}
      </div>
    </main>
  );
}

function Report({ data, theme, loading }) {
  const t = data.totals;
  const riders = data.riders;
  const series = riders.map((r) => ({ id: r.id, name: r.name, color: seriesColor(theme, r.colorIndex) }));
  const daily = data.daily.map((d) => ({ key: d.day, label: dayLabel(d.day), values: d.byRider, ...d }));
  const accent = seriesColor(theme, 0);
  if (t.delivered === 0 && t.failed === 0)
    return (
      <div className="card">
        <div className="empty">
          <span className="empty-icon">
            <Icon name="chart" size={22} />
          </span>
          <strong>No deliveries in this range yet</strong>
          <p>Charts fill in as orders are delivered.</p>
        </div>
      </div>
    );
  return (
    <div className="stack" style={{ opacity: loading ? 0.55 : 1, transition: 'opacity .2s' }}>
      <section className="kpis" aria-label="Totals">
        <div className="kpi kpi-hero">
          <span className="kpi-label">Deliveries</span>
          <span className="kpi-value">{t.delivered.toLocaleString('en-IN')}</span>
          <span className="kpi-note">
            {t.failed} failed · {t.cancelled} cancelled
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">On time</span>
          <span className="kpi-value">
            {fmt1(t.onTimePct)}
            <small>%</small>
          </span>
          <span className="kpi-note">
            {t.late} late · target {TARGET}%
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Average order to door</span>
          <span className="kpi-value">
            {fmt1(t.avgDeliveryMin)}
            <small>min</small>
          </span>
          <span className="kpi-note">from order placed to handoff</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Distance ridden</span>
          <span className="kpi-value">
            {fmt1(t.distanceKm)}
            <small>km</small>
          </span>
          <span className="kpi-note">all riders, tracked trips</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Customer rating</span>
          <span className="kpi-value">
            {t.avgRating ? t.avgRating.toFixed(2) : '–'}
            <small>/ 5</small>
          </span>
          <span className="kpi-note">{t.ratings} ratings</span>
        </div>
      </section>

      <section className="charts">
        <ChartCard
          title="Deliveries per day, by rider"
          subtitle="Delivered orders, stacked by the rider who handed them over"
          legend={<Legend items={series} />}
          table={
            <table className="table">
              <thead>
                <tr>
                  <th>Day</th>
                  {series.map((s) => (
                    <th key={s.id} className="r">
                      {s.name.split(' ')[0]}
                    </th>
                  ))}
                  <th className="r">Total</th>
                </tr>
              </thead>
              <tbody>
                {daily.map((d) => (
                  <tr key={d.key}>
                    <td>{d.label}</td>
                    {series.map((s) => (
                      <td key={s.id} className="r">
                        {d.values[s.id] ?? 0}
                      </td>
                    ))}
                    <td className="r">
                      <b>{d.delivered}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <StackedColumns data={daily} series={series} height={260} ariaLabel="Deliveries per day by rider" />
        </ChartCard>
        <ChartCard
          title="On-time rate"
          subtitle={`Share of each day's deliveries made by the promised time, against a ${TARGET}% target`}
          legend={
            <ul className="legend">
              <li>
                <span className="legend-key legend-line" style={{ '--c': accent }} />
                On time
              </li>
              <li>
                <span className="legend-key legend-ref" />
                Target
              </li>
            </ul>
          }
          table={
            <table className="table">
              <thead>
                <tr>
                  <th>Day</th>
                  <th className="r">On time</th>
                  <th className="r">Late</th>
                  <th className="r">On-time %</th>
                  <th className="r">Avg min</th>
                </tr>
              </thead>
              <tbody>
                {daily.map((d) => (
                  <tr key={d.key}>
                    <td>{d.label}</td>
                    <td className="r">{d.onTime}</td>
                    <td className="r">{d.late}</td>
                    <td className="r">{fmt1(d.onTimePct)}</td>
                    <td className="r">{fmt1(d.avgDeliveryMin)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <LineChart data={daily.map((d) => ({ key: d.key, label: d.label, value: d.onTimePct }))} color={accent} min={50} max={100} target={{ value: TARGET, name: 'Target' }} format={(v) => `${Math.round(v)}%`} name="On time" height={260} ariaLabel="On-time rate per day" />
        </ChartCard>
      </section>

      <section className="card" aria-label="Riders">
        <h2>Riders</h2>
        <p className="muted">Over the same {data.days} days. Distance is what the rider app tracked while delivering.</p>
        <div style={{ overflowX: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>Rider</th>
                <th className="r">Delivered</th>
                <th>On time</th>
                <th className="r">Avg order to door</th>
                <th className="r">Failed</th>
                <th className="r">Distance</th>
                <th>Rating</th>
              </tr>
            </thead>
            <tbody>
              {riders.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="swatch" style={{ '--c': seriesColor(theme, r.colorIndex) }} />
                    <b>{r.name}</b>
                  </td>
                  <td className="r">{r.delivered}</td>
                  <td>
                    <span className="num" style={{ display: 'inline-block', minWidth: 44 }}>
                      {r.onTimePct == null ? '–' : `${fmt1(r.onTimePct)}%`}
                    </span>
                    <Meter value={r.onTimePct} label={`${r.name} on-time rate`} />
                  </td>
                  <td className="r">{r.avgDeliveryMin == null ? '–' : `${fmt1(r.avgDeliveryMin)} min`}</td>
                  <td className="r">{r.failed}</td>
                  <td className="r">{fmt1(r.distanceKm)} km</td>
                  <td>
                    {r.avgRating ? (
                      <span className="row" style={{ gap: 6 }}>
                        <Stars value={Math.round(r.avgRating)} size={13} label={`${r.avgRating} out of 5`} />
                        <span className="num muted">{r.avgRating.toFixed(2)}</span>
                      </span>
                    ) : (
                      '–'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
