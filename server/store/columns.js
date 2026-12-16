// Column maps shared by both stores: camelCase field -> [column, type]. This is the single
// place where camelCase meets snake_case. Types: t text, i integer, r real, b boolean, j json.
const cols = (spec) => Object.fromEntries(Object.entries(spec).map(([k, t]) => [k, [k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase()), t]]));

export const TABLES = {
  shops: cols({ id: 't', code: 't', name: 't', address: 't', lat: 'r', lng: 'r', timezone: 't', dispatcherKeyHash: 't', handlingSec: 'i', batchSize: 'i', linkExpiryMin: 'i', autoAssign: 'b', mapMode: 't', isDemo: 'b', nextNumber: 'i', createdAt: 'i', keyRotatedAt: 'i', pinsRotatedAt: 'i' }),
  riders: cols({ id: 't', shopId: 't', name: 't', vehicle: 't', colorIndex: 'i', pinHash: 't', status: 't', active: 'b', lat: 'r', lng: 'r', accuracy: 'r', heading: 'r', lastFixAt: 'i', speedMps: 'r', shiftStartedAt: 'i', simulated: 'b', createdAt: 'i' }),
  orders: cols({
    id: 't', shopId: 't', number: 'i', customerName: 't', address: 't', lat: 'r', lng: 'r', items: 't', notes: 't', payment: 't', codAmount: 'i', priority: 't', promisedAt: 'i', status: 't', riderId: 't', stopSeq: 'i', trackToken: 't', handoffCode: 't', handoffAttempts: 'i', handoffLocked: 'b', etaAt: 'i', late: 'b', lateNotified: 'b', nearbyNotified: 'b', distanceM: 'r', createdAt: 'i', assignedAt: 'i', pickedUpAt: 'i', deliveredAt: 'i', closedAt: 'i', deliveredLate: 'b', failReason: 't', cancelReason: 't', rating: 'i', ratingComment: 't', ratedAt: 'i', hasPhoto: 'b', updatedAt: 'i',
  }),
  order_events: cols({ id: 'i', orderId: 't', type: 't', status: 't', actor: 't', note: 't', lat: 'r', lng: 'r', at: 'i' }),
  messages: cols({ id: 'i', orderId: 't', sender: 't', body: 't', at: 'i' }),
};

/** Throws on a field the table doesn't have, so typos fail loudly instead of being dropped. */
export function checkFields(table, obj) {
  for (const k of Object.keys(obj)) if (!TABLES[table][k]) throw new Error(`${table}: unknown field "${k}"`);
}
