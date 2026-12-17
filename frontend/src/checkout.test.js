import { describe, it, expect, vi, afterEach } from 'vitest';
import { submitCheckout, payloadFingerprint, newIdempotencyKey } from './checkout.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const KEY = '5b1b8f1e-2d2a-4a5e-9a8e-1f2b3c4d5e6f';
const payload = {
  customer_id: 'c1',
  currency: 'USD',
  items: [{ sku: 'BOOK-001', quantity: 1, unit_price_cents: 1250 }],
};
const ORDER = { id: 'order-1', total_cents: 1250 };

const noSleep = () => Promise.resolve();
const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('submitCheckout', () => {
  it('returns the order on 201', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json(201, ORDER));
    const result = await submitCheckout(payload, KEY, { fetchImpl, sleep: noSleep });
    expect(result).toEqual({ outcome: 'success', order: ORDER });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('sends the idempotency key header and JSON body', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json(201, ORDER));
    await submitCheckout(payload, KEY, { fetchImpl, sleep: noSleep });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/checkout/');
    expect(init.method).toBe('POST');
    expect(init.headers['Idempotency-Key']).toBe(KEY);
    expect(JSON.parse(init.body)).toEqual(payload);
  });

  it('retries a network failure with the same key until it succeeds', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json(201, ORDER));
    const result = await submitCheckout(payload, KEY, { fetchImpl, sleep: noSleep });

    expect(result.outcome).toBe('success');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init.headers['Idempotency-Key']).toBe(KEY);
    }
  });

  it('retries 409 (still processing) and 503 (server down)', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(409, { error: { code: 'request_in_progress', message: 'busy' } }))
      .mockResolvedValueOnce(json(503, { error: { code: 'x', message: 'down' } }))
      .mockResolvedValueOnce(json(201, ORDER));
    const result = await submitCheckout(payload, KEY, { fetchImpl, sleep: noSleep });
    expect(result.outcome).toBe('success');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('does not retry a final client error and returns its message', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      json(422, { error: { code: 'idempotency_key_reused', message: 'Key reused.' } }),
    );
    const result = await submitCheckout(payload, KEY, { fetchImpl, sleep: noSleep });
    expect(result).toEqual({ outcome: 'error', message: 'Key reused.', code: 'idempotency_key_reused' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns unknown after all attempts fail, without changing the key', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('offline'));
    const sleep = vi.fn(noSleep);
    const result = await submitCheckout(payload, KEY, { fetchImpl, sleep });

    expect(result.outcome).toBe('unknown');
    expect(fetchImpl).toHaveBeenCalledTimes(4); // 1 try + 3 retries
    expect(sleep).toHaveBeenCalledTimes(3);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init.headers['Idempotency-Key']).toBe(KEY);
    }
  });
});

describe('payloadFingerprint', () => {
  it('is equal for equal payloads and different when the cart changes', () => {
    const same = JSON.parse(JSON.stringify(payload));
    const changed = { ...payload, items: [{ ...payload.items[0], quantity: 2 }] };
    expect(payloadFingerprint(payload)).toBe(payloadFingerprint(same));
    expect(payloadFingerprint(payload)).not.toBe(payloadFingerprint(changed));
  });
});

describe('newIdempotencyKey on insecure HTTP', () => {
  it('still returns a version 4 UUID when crypto.randomUUID is missing', () => {
    const realCrypto = globalThis.crypto;
    vi.stubGlobal('crypto', {
      getRandomValues: (array) => realCrypto.getRandomValues(array),
    });

    const key = newIdempotencyKey();
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
