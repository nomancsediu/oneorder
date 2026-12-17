// Checkout transport with idempotency-key retries.
//
// Rules:
// - One key per checkout attempt. Every retry of the same attempt reuses it,
//   so the server returns the original order instead of creating a second one.
// - A new key is generated only when the payload changes (the server rejects a
//   reused key with a different body, so reusing it would fail).
// - 201 = success. 4xx other than 409 = final error, do not retry.
// - Network errors, timeouts, 409 (still processing) and 5xx are retried.
// - If every attempt fails the outcome is unknown: the order may or may not
//   exist. The caller keeps the same key so a later click is still safe.

const RETRY_DELAYS_MS = [500, 1000, 2000];
const REQUEST_TIMEOUT_MS = 10000;

const RETRYABLE_STATUS = new Set([409, 500, 502, 503, 504]);

// crypto.randomUUID() only works in secure contexts (HTTPS or localhost).
// On plain HTTP it is missing, so fall back to building a UUID manually.
export function randomUuid() {
  if (crypto.randomUUID) return crypto.randomUUID();

  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 1
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function newIdempotencyKey() {
  return randomUuid();
}

// Stable text for a payload. Same cart contents give the same string.
export function payloadFingerprint(payload) {
  return JSON.stringify(payload);
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function postCheckout(payload, key, { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl('/api/checkout/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function submitCheckout(payload, key, options = {}) {
  const {
    fetchImpl,
    sleep = defaultSleep,
    delays = RETRY_DELAYS_MS,
  } = options;

  const totalTries = delays.length + 1;

  for (let tryNumber = 0; tryNumber < totalTries; tryNumber++) {
    try {
      const { status, data } = await postCheckout(payload, key, { fetchImpl });
      if (status === 201) {
        return { outcome: 'success', order: data };
      }
      if (!RETRYABLE_STATUS.has(status)) {
        return {
          outcome: 'error',
          message: data?.error?.message ?? 'The order could not be placed.',
          code: data?.error?.code,
        };
      }
    } catch {
      // Network failure or timeout. Retry with the same key.
    }

    const isLastTry = tryNumber === delays.length;
    if (!isLastTry) {
      await sleep(delays[tryNumber]);
    }
  }

  return {
    outcome: 'unknown',
    message: 'We could not confirm your order. Press "Place order" again. It will not be charged twice.',
  };
}
