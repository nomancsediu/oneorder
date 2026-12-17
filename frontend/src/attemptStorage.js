// Persists the in-progress checkout (cart, customer, idempotency key) so a page
// reload resumes the same attempt. Without this, a refresh during a request
// creates a new key and the server treats the retry as a second order.
//
// sessionStorage is per tab, so a new tab starts a fresh checkout.
// Every access is wrapped: storage can be blocked (private mode, quota), and
// the checkout must still work without it.

const STORAGE_KEY = 'oneorder.checkoutAttempt';

function getStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function loadAttempt() {
  try {
    const raw = getStorage()?.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveAttempt(attempt) {
  try {
    getStorage()?.setItem(STORAGE_KEY, JSON.stringify(attempt));
  } catch {
    // Storage unavailable: the checkout still works, just without reload recovery.
  }
}

export function clearAttempt() {
  try {
    getStorage()?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}
