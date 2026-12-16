// The real-world map: Leaflet with a configurable raster tile URL (VITE_TILE_URL at build
// time, or TILE_URL on the server, default OpenStreetMap's standard tiles with attribution).
// Same props as DemoMap, so screens don't care which one they get.
import { useEffect, useRef, useState } from 'react';
import { useConfig } from '../lib/hooks.jsx';

const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export default function LeafletMap({ riders = [], drops = [], shop, paths = [], pick, onPick, focus, fitKey, onDropClick, onRiderClick, compact = false, label = 'Map' }) {
  const el = useRef(null);
  const state = useRef({ L: null, map: null, layer: null });
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const config = useConfig();
  const cb = useRef({});
  cb.current = { onPick, onDropClick, onRiderClick };

  useEffect(() => {
    let cancelled = false;
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
      .then(([mod]) => {
        if (cancelled || !el.current) return;
        const L = mod.default ?? mod;
        const map = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([shop?.lat ?? 20.59, shop?.lng ?? 78.96], shop ? 14 : 5);
        const url = import.meta.env.VITE_TILE_URL || config?.tileUrl || OSM;
        const attribution = import.meta.env.VITE_TILE_ATTRIBUTION || config?.tileAttribution || OSM_ATTR;
        const tiles = L.tileLayer(url, { maxZoom: 19, attribution });
        tiles.on('tileerror', () => setFailed(true));
        tiles.on('tileload', () => setFailed(false));
        tiles.addTo(map);
        map.on('click', (e) => cb.current.onPick?.({ lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) }));
        state.current = { L, map, layer: L.layerGroup().addTo(map), fitted: null };
        setReady(true);
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
      state.current.map?.remove();
      state.current = { L: null, map: null, layer: null };
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config?.tileUrl]);

  // Redraw overlays.
  useEffect(() => {
    const { L, layer } = state.current;
    if (!ready || !L) return;
    layer.clearLayers();
    const icon = (html, cls, size, anchor) => L.divIcon({ html, className: `lm ${cls}`, iconSize: size, iconAnchor: anchor });
    for (const p of paths) L.polyline(p.points.map((q) => (Array.isArray(q) ? q : [q.lat, q.lng])), { className: `lm-path lm-path-${p.tone ?? 'active'}`, weight: p.tone === 'active' ? 5 : 3, dashArray: p.dashed ? '7 6' : null }).addTo(layer);
    if (shop) L.marker([shop.lat, shop.lng], { icon: icon(`<span class="lm-shop-tile"></span>${compact ? '' : `<span class="lm-label">${esc(shop.name)}</span>`}`, 'lm-shop', [28, 28], [14, 14]), keyboard: false }).addTo(layer);
    for (const d of drops) {
      const m = L.marker([d.lat, d.lng], { icon: icon(d.tone === 'home' ? '<span class="lm-home-body"></span>' : `<span class="lm-drop-body">${esc(d.label)}</span>`, `lm-drop lm-drop-${d.tone ?? 'assigned'} ${d.selected ? 'is-selected' : ''}`, [48, 36], [24, 36]) }).addTo(layer);
      if (cb.current.onDropClick) m.on('click', () => cb.current.onDropClick(d.id));
    }
    for (const r of riders.filter((x) => x.lat != null)) {
      const m = L.marker([r.lat, r.lng], { icon: icon(`<span class="lm-rider-body" style="--hd:${r.heading ?? 0}deg"></span>${r.label ? `<span class="lm-label">${esc(r.label)}</span>` : ''}`, `lm-rider ${r.selected ? 'is-selected' : ''} ${r.dim ? 'is-dim' : ''}`, [30, 30], [15, 15]), zIndexOffset: 1000 }).addTo(layer);
      if (cb.current.onRiderClick) m.on('click', () => cb.current.onRiderClick(r.id));
    }
    if (pick) L.marker([pick.lat, pick.lng], { icon: icon('<span class="lm-pick-body"></span>', 'lm-pick', [24, 34], [12, 34]) }).addTo(layer);
  }, [ready, riders, drops, shop, paths, pick, compact]);

  // Fit to the focus points when fitKey changes (or on first draw).
  useEffect(() => {
    const { map, L } = state.current;
    if (!ready || !map) return;
    if (state.current.fitted === fitKey && state.current.fitted !== undefined) return;
    state.current.fitted = fitKey;
    const pts = (focus ?? []).filter(Boolean).map((p) => [p.lat, p.lng]);
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 16 });
    else if (pts.length === 1) map.setView(pts[0], 15);
  }, [ready, fitKey, focus]);

  return (
    <div className={`map leaflet-host ${onPick ? 'map-picking' : ''}`} role="region" aria-label={label}>
      <div ref={el} className="leaflet-el" />
      {failed && <div className="map-tiles-failed">Map tiles couldn't load here. Markers and routes still work; set TILE_URL to a tile server you can reach.</div>}
    </div>
  );
}
