import { Link } from 'react-router-dom';
import { useTitle } from '../lib/hooks.jsx';
import { Icon } from '../components/icons.jsx';

export default function NotFound() {
  useTitle('Not found');
  return (
    <main className="notfound">
      <div className="stack" style={{ justifyItems: 'center' }}>
        <h1>
          4<span>0</span>4
        </h1>
        <p className="muted" style={{ maxWidth: '36ch', fontSize: 16 }}>
          This address went off the map. If someone sent you a tracking link, check you copied all of it.
        </p>
        <Link className="btn btn-primary" to="/">
          <Icon name="chevronLeft" size={16} /> Back to DropTrack
        </Link>
      </div>
    </main>
  );
}
