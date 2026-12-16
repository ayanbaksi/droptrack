// Picks the map backend: the SVG demo town for demo shops, Leaflet with real tiles otherwise.
import { lazy, Suspense } from 'react';
import DemoMap from './DemoMap.jsx';

const LeafletMap = lazy(() => import('./LeafletMap.jsx'));

export default function MapView({ mode = 'real', ...props }) {
  if (mode === 'demo') return <DemoMap {...props} />;
  return (
    <Suspense fallback={<div className="map map-loading" />}>
      <LeafletMap {...props} />
    </Suspense>
  );
}
