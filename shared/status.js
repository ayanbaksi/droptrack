// The order lifecycle, shared by the server (which enforces it) and the client (which labels it).
//
//   new → assigned → picked_up → on_the_way → arrived → delivered
//    │       │           │            │           │
//    └───────┴─ cancelled┴── failed ──┴───────────┘
//
// Every change is written to the order's timeline as an event.
export const STATUSES = ['new', 'assigned', 'picked_up', 'on_the_way', 'arrived', 'delivered', 'failed', 'cancelled'];
export const TERMINAL = new Set(['delivered', 'failed', 'cancelled']);
export const ACTIVE = new Set(['assigned', 'picked_up', 'on_the_way', 'arrived']);
/** Statuses in which the parcel is with the rider. */
export const ON_BOARD = new Set(['picked_up', 'on_the_way', 'arrived']);

/** Allowed transitions, and who may make each one. */
const RULES = {
  new: { assigned: ['dispatcher', 'system'], cancelled: ['dispatcher'] },
  assigned: { new: ['dispatcher', 'system'], assigned: ['dispatcher', 'system'], picked_up: ['rider', 'dispatcher', 'system'], cancelled: ['dispatcher'] },
  picked_up: { on_the_way: ['rider', 'system', 'dispatcher'], failed: ['rider', 'dispatcher'], cancelled: ['dispatcher'] },
  on_the_way: { arrived: ['rider', 'system', 'dispatcher'], picked_up: ['system'], failed: ['rider', 'dispatcher'], cancelled: ['dispatcher'] },
  arrived: { delivered: ['rider', 'dispatcher'], on_the_way: ['system'], failed: ['rider', 'dispatcher'], cancelled: ['dispatcher'] },
  delivered: {},
  failed: {},
  cancelled: {},
};

export const NEEDS_REASON = new Set(['failed', 'cancelled']);

/** Returns null if `actor` may move an order from `from` to `to`, otherwise an error code. */
export function checkTransition(from, to, actor) {
  if (!STATUSES.includes(to)) return 'unknown_status';
  if (TERMINAL.has(from)) return 'order_closed';
  const allowed = RULES[from]?.[to];
  if (!allowed) return 'invalid_transition';
  if (!allowed.includes(actor)) return 'not_allowed';
  return null;
}

export const canTransition = (from, to, actor) => checkTransition(from, to, actor) === null;

export const STATUS_LABEL = {
  new: 'New',
  assigned: 'Assigned',
  picked_up: 'Picked up',
  on_the_way: 'On the way',
  arrived: 'Arrived',
  delivered: 'Delivered',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** The customer-facing steps of the timeline, in order. */
export const CUSTOMER_STEPS = ['new', 'assigned', 'picked_up', 'on_the_way', 'arrived', 'delivered'];
export const CUSTOMER_LABEL = {
  new: 'Order received',
  assigned: 'Rider assigned',
  picked_up: 'Picked up from the shop',
  on_the_way: 'On the way to you',
  arrived: 'Rider is at your door',
  delivered: 'Delivered',
  failed: 'Delivery failed',
  cancelled: 'Order cancelled',
};
