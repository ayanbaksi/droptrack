// The default real-world router: straight-line distance times a road factor. No network
// calls, no geometry, honest about being an estimate (~1.3 is typical for city grids).
import { haversine } from '../../shared/geo.js';

export function createStraightRouter({ roadFactor = 1.3 } = {}) {
  const estimate = (a, b) => haversine(a, b) * roadFactor;
  return {
    name: 'straight-line',
    roadFactor,
    estimate,
    async route(waypoints) {
      const legs = [];
      for (let i = 1; i < waypoints.length; i++) legs.push({ distanceM: estimate(waypoints[i - 1], waypoints[i]), points: [waypoints[i - 1], waypoints[i]] });
      return { source: 'straight-line', distanceM: legs.reduce((a, l) => a + l.distanceM, 0), legs, points: waypoints };
    },
  };
}
