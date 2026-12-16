// Routers. Every router has the same two methods:
//
//   estimate(a, b) -> metres       synchronous and cheap; used by assignment and batching
//   route(waypoints) -> Promise<{ source, distanceM, legs: [{ distanceM, points? }], points }>
//                                  road distance (and geometry) through the waypoints in
//                                  order; used for ETAs and for drawing routes
//
// A demo-town shop routes on the demo street graph. A real shop uses OSRM when OSRM_URL is
// set and otherwise straight-line distance × ROAD_FACTOR.
import { demoTown } from '../../shared/demotown.js';
import { createGraphRouter } from './graph.js';
import { createOsrmRouter } from './osrm.js';
import { createStraightRouter } from './straight.js';

export function createRouters({ osrmUrl, roadFactor = 1.3, fetch = globalThis.fetch, logger = console } = {}) {
  const straight = createStraightRouter({ roadFactor });
  const real = osrmUrl ? createOsrmRouter({ url: osrmUrl, fetch, fallback: straight, logger }) : straight;
  let demo = null;
  return {
    real,
    get demo() {
      return (demo ??= createGraphRouter(demoTown()));
    },
    forShop(shop) {
      return shop?.mapMode === 'demo' ? this.demo : real;
    },
  };
}
