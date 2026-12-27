// DropTrack's guided demo and command palette (see Showcase.jsx for how they work).
import { useCallback, useMemo } from 'react';
import Showcase from './Showcase.jsx';
import { KEYS, api } from '../lib/api.js';
import { useExtraCommands } from '../lib/commands.js';
import { useTheme } from '../lib/theme.jsx';

const STEPS = [
  { to: '/', target: '.hero-copy', title: 'Delivery tracking for shops with their own riders', body: 'The town on the right is running now: riders are moving, orders are coming in, and every page you are about to see shows the same live shop.' },
  { to: '/board', target: '.map-stage', title: 'The dispatcher sees everything on one map', body: 'Pink labels are parcels on the road, dashed ones are waiting, amber ones will be late. Drag an order onto a rider, or let auto-assign build the batches.' },
  { to: '/board', target: '.arrivals', title: 'Late orders show up before they are late', body: 'Each line is one parcel. The band is when it will probably arrive and the tick is what you promised. If another rider can bring it sooner, one button moves it.' },
  { to: '/board', target: '.rail-right', title: 'Every rider has a route, not a list', body: 'Stops are put in the best order, and arrival times are recalculated with each location update from the phone.' },
  { to: '/board/replay', target: '.replay', title: 'Play back any day', body: 'Watch how a day went, minute by minute: when orders piled up, who was out, and where the late ones happened.', act: () => document.querySelector('.replay [data-play="paused"]')?.click() },
  { to: '/board/plan', target: '.plan', title: 'Know how many riders to roster', body: 'Past orders become a forecast for each hour of the next week. Set how many riders you have, and the short hours are marked.' },
  { to: '/board/analytics', target: '.kpis', title: 'Numbers the owner asks for', body: 'On-time rate, time to the door, ratings and distance per rider, with a CSV export.' },
  { to: '/', target: '.parcel', title: 'One parcel, three screens', body: 'The shop, the rider and the customer each see only what they need. The customer needs no app and no login: just a link.' },
];

const PAGES = [
  { label: 'Home', group: 'Page', to: '/' },
  { label: 'Live board', group: 'Page', to: '/board', keywords: 'dispatch map orders' },
  { label: 'Replay a day', group: 'Page', to: '/board/replay', keywords: 'history playback yesterday' },
  { label: 'Shift plan', group: 'Page', to: '/board/plan', keywords: 'forecast riders roster staffing demand' },
  { label: 'Analytics', group: 'Page', to: '/board/analytics', keywords: 'reports on-time csv' },
  { label: 'Settings', group: 'Page', to: '/board/settings', keywords: 'riders pins key' },
  { label: 'New order', group: 'Action', to: '/board/new', keywords: 'create add' },
  { label: 'Rider app', group: 'Page', to: '/rider', keywords: 'phone driver' },
];

export default function Guide() {
  const { toggle } = useTheme();
  const extra = useExtraCommands();
  const commands = useMemo(() => [...PAGES, { label: 'Switch between light and dark', group: 'Action', keywords: 'theme', run: toggle }, ...extra], [toggle, extra]);
  // The board steps need a key; on the demo server that is the public one.
  const prepare = useCallback(async () => {
    if (localStorage.getItem(KEYS.dispatcher)) return;
    const { demoCredentials } = await api('/config').catch(() => ({}));
    if (demoCredentials) localStorage.setItem(KEYS.dispatcher, demoCredentials.dispatcherKey);
  }, []);
  return <Showcase steps={STEPS} commands={commands} onTourStart={prepare} />;
}
