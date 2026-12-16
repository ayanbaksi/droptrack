// Small fetch wrapper for the REST API. Throws ApiError with the server's error code, so
// screens can show a human message (see errorText).
export class ApiError extends Error {
  constructor(status, code, extra = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const KEYS = { dispatcher: 'droptrack:dk', rider: 'droptrack:rt' };
export const getKey = () => localStorage.getItem(KEYS.dispatcher);
export const getRiderToken = () => localStorage.getItem(KEYS.rider);

export async function api(path, { method = 'GET', body, key, token, raw = false, signal } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['x-dispatcher-key'] = key;
  if (token) headers['x-rider-token'] = token;
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'network');
  }
  if (raw && res.ok) return res;
  const data = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) {
    const { error, ...extra } = data;
    throw new ApiError(res.status, error ?? 'server_error', extra);
  }
  return data;
}

export const board = (path, opts = {}) => api(path, { ...opts, key: getKey() });
export const rider = (path, opts = {}) => api(path, { ...opts, token: getRiderToken() });

const MESSAGES = {
  network: "Can't reach DropTrack. Check your connection.",
  invalid_dispatcher_key: 'That dispatcher key is not valid (it may have been rotated).',
  invalid_rider_token: 'You were signed out. Log in again.',
  invalid_login: 'Shop code or PIN is wrong.',
  rate_limited: 'Slow down a little and try again in a moment.',
  rider_offline: 'That rider is offline.',
  batch_full: 'That rider already carries a full batch.',
  already_picked_up: 'The rider already has this parcel. Cancel or fail it instead.',
  wrong_code: "That code doesn't match.",
  demo_locked: 'The demo shop’s key and PINs are fixed so everyone can try it. Create your own shop to rotate them.',
  too_many_attempts: 'Too many tries. Wait a few minutes and try again.',
  locked: 'Too many wrong codes. The shop has to confirm this delivery.',
  invalid_transition: "That step isn't possible right now.",
  order_closed: 'This order is already closed.',
  not_allowed: "You can't make that change.",
  reason_required: 'Add a reason.',
  too_far: 'That drop is more than 40 km from the shop.',
  link_expired: 'This tracking link has expired.',
  link_not_found: 'This tracking link does not exist.',
  empty_message: 'Type a message first.',
  message_too_long: 'That message is too long (500 characters max).',
  photo_too_large: 'That photo is too large.',
  pin_taken: 'That PIN is already used by another rider.',
  rider_has_orders: 'This rider still has active orders.',
  not_your_order: 'This order is not assigned to you.',
  order_not_found: 'Order not found.',
  not_delivered: 'Only delivered orders can be rated.',
  invalid_subscription: "This browser didn't give a valid push subscription.",
  chat_closed: 'Chat is closed for this order.',
  too_large: 'That photo is too large.',
  invalid_photo: "That photo couldn't be read.",
  order_locked: 'Only new or assigned orders can be edited.',
  already_rated: 'Already rated. Thank you!',
  no_active_order: 'Location is only shared while you have an order.',
  off_shift: 'Start your shift first.',
};

export function errorText(err) {
  if (!err) return '';
  if (err.code === 'invalid_field') return `Check the ${String(err.extra?.field ?? 'form').replace(/([A-Z])/g, ' $1').toLowerCase()} field.`;
  if (err.code === 'wrong_code' && err.extra?.attemptsLeft != null) return `Wrong code. ${err.extra.attemptsLeft} ${err.extra.attemptsLeft === 1 ? 'try' : 'tries'} left.`;
  return MESSAGES[err.code] ?? (err.status >= 500 ? 'Something went wrong on our side. Try again.' : String(err.code ?? err.message).replace(/_/g, ' '));
}
