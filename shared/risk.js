// How likely an open order is to miss its promise. The ETA is an estimate, and the further
// away it is the less sure it is, so the spread grows with the time still to go.
const MIN = 60_000;

export const spreadMs = (etaAt, now) => 1.5 * MIN + 0.25 * Math.max(0, etaAt - now);

/** Chance (0..1) that the parcel arrives after `promisedAt`. */
export function lateChance({ etaAt, promisedAt, now }) {
  const z = (etaAt - promisedAt) / spreadMs(etaAt, now);
  // Logistic approximation of the normal distribution function.
  return 1 / (1 + Math.exp(-1.702 * z));
}

export const riskLevel = (p) => (p >= 0.6 ? 'high' : p >= 0.25 ? 'watch' : 'ok');
