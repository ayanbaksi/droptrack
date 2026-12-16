// What auto-assign decided and why: for each waiting order, every rider's added time.
import { useBoard } from './BoardApp.jsx';
import { firstName } from './Live.jsx';
import { Sheet, Empty } from '../components/ui.jsx';
import { Icon } from '../components/icons.jsx';
import { fmtTime } from '../../../shared/format.js';

const SKIP = { offline: 'off shift', batch_full: 'batch full' };
const min = (s) => (s == null ? '–' : `${(s / 60).toFixed(1)} min`);

export default function AutoAssignReport({ results, onClose }) {
  const b = useBoard();
  const tz = b.shop.timezone;
  const assigned = results.filter((r) => r.riderId).length;
  return (
    <Sheet title={`Auto-assign: ${assigned} of ${results.length} placed`} onClose={onClose} wide footer={<button className="btn btn-primary" onClick={onClose}>Done</button>}>
      <div className="assign-report">
        <p className="explain">
          Each order goes to the rider whose plan grows the least: time to get back to the shop, the drops they already carry, then the new drop, with stops ordered by nearest neighbour and 2-opt. Making another order late costs 10 extra minutes. Riders off shift or at the batch limit ({b.shop.batchSize}) are skipped.
        </p>
        {results.length === 0 && <Empty icon="check" title="Nothing was waiting" />}
        {results.map((r) => (
          <div key={r.orderId} className="assign-row">
            <div className="assign-row-head">
              <span className="mono" style={{ fontWeight: 700 }}>
                #{r.number}
              </span>
              <span className="muted">{b.orders[r.orderId]?.customerName}</span>
              <span className="spacer" />
              {r.riderId ? (
                <span className="chip st-delivered">
                  <Icon name="check" size={13} strokeWidth={2.4} /> {firstName(b.riders[r.riderId]?.name)}
                </span>
              ) : (
                <span className="chip chip-warn">
                  <Icon name="clock" size={13} /> stays in queue
                </span>
              )}
            </div>
            <table className="rank">
              <thead>
                <tr>
                  <th>Rider</th>
                  <th>Batch</th>
                  <th>Adds</th>
                  <th>Late penalty</th>
                  <th>Drop ETA</th>
                </tr>
              </thead>
              <tbody>
                {r.ranking.map((x) => (
                  <tr key={x.riderId} className={x.riderId === r.riderId ? 'win' : x.skipped ? 'skip' : ''}>
                    <td>{x.name}</td>
                    {x.skipped ? (
                      <td colSpan={4} className="skip">
                        skipped: {SKIP[x.skipped] ?? x.skipped}
                      </td>
                    ) : (
                      <>
                        <td>{x.batch}</td>
                        <td>{min(x.addedSec)}</td>
                        <td>{x.penaltySec ? min(x.penaltySec) : '–'}</td>
                        <td>{fmtTime(x.etaAt, tz)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </Sheet>
  );
}
