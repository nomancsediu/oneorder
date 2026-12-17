import { randomUuid } from './checkout.js';

// Browser storage for the checkout.
//
// - sessionStorage (per tab): the in-progress attempt (cart, customer ID, key).
//   A reload resumes it. Without this, a refresh during a request creates a new
//   key, and the server treats the retry as a second order.
// - localStorage: one customer ID per browser, and idempotency keys shared
//   across tabs, so two tabs with the same cart do not create two orders.
//
// Storage can be blocked (private mode, quota, policy). Every access is wrapped,
// so checkout still works without it, just without recovery.

const ATTEMPT_KEY = 'oneorder.checkoutAttempt';
const CUSTOMER_KEY = 'oneorder.customerId';
const KEYS_BY_CART = 'oneorder.keysByCart';
const KEY_TTL_MS = 30 * 60 * 1000;

function storage(name) {
  try {
    return globalThis[name] ?? null;
  } catch {
    return null;
  }
}

function newCustomerId() {
  return `cust_${randomUuid()}`;
}

// --- In-progress attempt (sessionStorage) ---

export function loadAttempt() {
  try {
    const raw = storage('sessionStorage')?.getItem(ATTEMPT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveAttempt(attempt) {
  try {
    storage('sessionStorage')?.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
  } catch {
    // Storage unavailable: checkout still works, without reload recovery.
  }
}

export function clearAttempt() {
  try {
    storage('sessionStorage')?.removeItem(ATTEMPT_KEY);
  } catch {
    // Nothing to clear.
  }
}

// --- Customer ID (localStorage) ---

// Identifies the browser, not a logged-in person (there is no login yet).
export function getCustomerId() {
  try {
    const local = storage('localStorage');
    const existing = local?.getItem(CUSTOMER_KEY);
    if (existing) return existing;
    const id = newCustomerId();
    local?.setItem(CUSTOMER_KEY, id);
    return id;
  } catch {
    // Storage blocked: an ID for this page load only.
    return newCustomerId();
  }
}

// --- Idempotency keys shared across tabs (localStorage) ---

function readKeysByCart() {
  try {
    return JSON.parse(storage('localStorage')?.getItem(KEYS_BY_CART) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

function writeKeysByCart(keysByCart) {
  try {
    storage('localStorage')?.setItem(KEYS_BY_CART, JSON.stringify(keysByCart));
  } catch {
    // Storage blocked: each tab falls back to its own key.
  }
}

// Returns a key another tab recorded for the same cart, if it is not expired.
export function findKeyForCart(fingerprint) {
  const entry = readKeysByCart()[fingerprint];
  if (!entry || Date.now() - entry.at > KEY_TTL_MS) return null;
  return entry.key;
}

export function rememberKeyForCart(fingerprint, key) {
  const keysByCart = readKeysByCart();
  keysByCart[fingerprint] = { key, at: Date.now() };
  writeKeysByCart(keysByCart);
}

export function forgetKeyForCart(fingerprint) {
  const keysByCart = readKeysByCart();
  delete keysByCart[fingerprint];
  writeKeysByCart(keysByCart);
}
