// Stop order for a rider's batch: nearest neighbour to get a decent tour, then 2-opt to
// untangle it. The path is open (it starts at the rider or the shop and ends at the last
// drop; riders don't have to come back). Urgent orders are always delivered before normal
// ones, so each priority group is ordered on its own, the second starting where the first ends.
//
// `dist(a, b)` is any metric in metres between two { lat, lng } points (road distance on the
// demo graph, straight line × road factor in the real world).

/** Length of the open path start → stops[0] → stops[1] → ... */
export function pathCost(start, stops, dist) {
  let total = 0;
  let prev = start;
  for (const s of stops) {
    total += dist(prev, s);
    prev = s;
  }
  return total;
}

export function nearestNeighbour(start, stops, dist) {
  const left = [...stops];
  const out = [];
  let cur = start;
  while (left.length) {
    let bi = 0;
    let bd = Infinity;
    for (let i = 0; i < left.length; i++) {
      const d = dist(cur, left[i]);
      // Ties go to the earlier stop, so the result is deterministic.
      if (d < bd - 1e-9) {
        bd = d;
        bi = i;
      }
    }
    cur = left.splice(bi, 1)[0];
    out.push(cur);
  }
  return out;
}

/** 2-opt on an open path with a fixed start: reverse any segment that shortens the path. */
export function twoOpt(start, stops, dist, maxRounds = 50) {
  let best = [...stops];
  let bestCost = pathCost(start, best, dist);
  for (let round = 0; round < maxRounds; round++) {
    let improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const cand = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
        const c = pathCost(start, cand, dist);
        if (c < bestCost - 1e-6) {
          best = cand;
          bestCost = c;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return best;
}

/** Order stops (each { lat, lng, priority? }) starting from `start`. Returns a new array. */
export function orderStops(start, stops, dist) {
  if (stops.length <= 1) return [...stops];
  const urgent = stops.filter((s) => s.priority === 'urgent');
  const normal = stops.filter((s) => s.priority !== 'urgent');
  const out = [];
  let from = start;
  for (const group of [urgent, normal]) {
    if (!group.length) continue;
    const ordered = twoOpt(from, nearestNeighbour(from, group, dist), dist);
    out.push(...ordered);
    from = ordered.at(-1);
  }
  return out;
}
