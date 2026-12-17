import { useEffect, useRef, useState } from 'react';
import {
  newIdempotencyKey,
  payloadFingerprint,
  submitCheckout,
} from './checkout.js';
import { clearAttempt, loadAttempt, saveAttempt } from './attemptStorage.js';

// Sample catalog for the demo. Prices are placeholders, not real products.
export const PRODUCTS = [
  { sku: 'BOOK-001', name: 'Paperback notebook', priceCents: 1250 },
  { sku: 'PEN-002', name: 'Fine liner pen (pack of 3)', priceCents: 480 },
  { sku: 'BAG-003', name: 'Canvas tote bag', priceCents: 1900 },
];

export function formatMoney(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

const inputClass =
  'h-11 w-full rounded-lg border border-slate-400 bg-white px-3 text-base text-slate-900 ' +
  'transition-colors duration-150 hover:border-slate-500 ' +
  'focus-visible:border-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 ' +
  'disabled:cursor-not-allowed disabled:bg-slate-50 disabled:opacity-60';

const buttonClass =
  'h-11 rounded-lg bg-blue-600 px-5 text-base font-medium text-white ' +
  'transition-colors duration-150 hover:bg-blue-700 ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 ' +
  'disabled:cursor-not-allowed disabled:bg-slate-300';

export default function App({ submit = submitCheckout }) {
  // Restore the in-progress attempt after a reload, if there is one.
  const [initial] = useState(() => loadAttempt() ?? {});
  const [quantities, setQuantities] = useState(initial.quantities ?? {});
  const [customerId, setCustomerId] = useState(initial.customerId ?? 'customer-1');
  const [restored, setRestored] = useState(Boolean(initial.key));
  const [state, setState] = useState({ phase: 'idle' });

  // Refs, not state: a second click in the same tick must see the first one.
  const inFlight = useRef(false);
  const attempt = useRef({ key: initial.key ?? null, fingerprint: initial.fingerprint ?? null });

  // Persist the cart and the key on every change, so a reload resumes the same attempt.
  useEffect(() => {
    if (state.phase === 'success') return;
    saveAttempt({
      quantities,
      customerId,
      key: attempt.current.key,
      fingerprint: attempt.current.fingerprint,
    });
  }, [quantities, customerId, state.phase]);

  const items = PRODUCTS
    .filter((p) => quantities[p.sku] > 0)
    .map((p) => ({ sku: p.sku, quantity: quantities[p.sku], unit_price_cents: p.priceCents }));
  const totalCents = items.reduce((sum, i) => sum + i.quantity * i.unit_price_cents, 0);

  function setQty(sku, value) {
    const n = Math.max(0, Math.min(100, Number.parseInt(value, 10) || 0));
    setQuantities((q) => ({ ...q, [sku]: n }));
  }

  async function placeOrder() {
    if (inFlight.current || items.length === 0) return;
    inFlight.current = true;
    setRestored(false);

    const payload = { customer_id: customerId.trim(), currency: 'USD', items };
    const fingerprint = payloadFingerprint(payload);
    // Same cart = same key (retries reuse it). Changed cart = new attempt.
    if (attempt.current.fingerprint !== fingerprint) {
      attempt.current = { key: newIdempotencyKey(), fingerprint };
    }

    setState({ phase: 'submitting' });
    try {
      const result = await submit(payload, attempt.current.key);
      if (result.outcome === 'success') {
        attempt.current = { key: null, fingerprint: null };
        clearAttempt();
        setState({ phase: 'success', order: result.order });
      } else if (result.outcome === 'error') {
        setState({ phase: 'error', message: result.message });
      } else {
        setState({ phase: 'unknown', message: result.message });
      }
    } finally {
      inFlight.current = false;
    }
  }

  const submitting = state.phase === 'submitting';
  const canSubmit = !submitting && items.length > 0 && customerId.trim() !== '';

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 py-10 text-slate-900 sm:px-6">
      <header className="mb-10 border-b border-slate-200 pb-4">
        <h1 className="text-lg font-semibold tracking-tight">ONEORDER</h1>
      </header>

      {state.phase === 'success' ? (
        <section aria-live="polite" className="space-y-4">
          <h2 className="text-2xl font-semibold tracking-tight">Order placed</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex gap-2">
              <dt className="text-slate-600">Order ID</dt>
              <dd className="break-all font-mono">{state.order.id}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-slate-600">Total</dt>
              <dd>{formatMoney(state.order.total_cents)}</dd>
            </div>
          </dl>
          <button
            type="button"
            className="h-11 rounded-lg border border-slate-300 px-5 text-base font-medium text-slate-900 transition-colors duration-150 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            onClick={() => {
              setQuantities({});
              setState({ phase: 'idle' });
            }}
          >
            New order
          </button>
        </section>
      ) : (
        <form
          className="space-y-8"
          onSubmit={(e) => {
            e.preventDefault();
            placeOrder();
          }}
        >
          <section className="space-y-3">
            <h2 className="text-sm font-medium text-slate-600">Items</h2>
            <ul className="divide-y divide-slate-200 border-y border-slate-200">
              {PRODUCTS.map((p) => (
                <li key={p.sku} className="flex items-center justify-between gap-4 py-4">
                  <div>
                    <p className="text-sm font-medium">{p.name}</p>
                    <p className="text-sm text-slate-600">{formatMoney(p.priceCents)}</p>
                  </div>
                  <label className="flex items-center gap-2 text-sm text-slate-600">
                    <span className="sr-only">Quantity for {p.name}</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min="0"
                      max="100"
                      value={quantities[p.sku] ?? 0}
                      onChange={(e) => setQty(p.sku, e.target.value)}
                      disabled={submitting}
                      className={`${inputClass} w-24 text-right`}
                    />
                  </label>
                </li>
              ))}
            </ul>
            {items.length === 0 && (
              <p className="text-sm text-slate-600">Choose a quantity to continue.</p>
            )}
          </section>

          <div className="space-y-2">
            <label htmlFor="customer-id" className="block text-sm font-medium">
              Customer ID
            </label>
            <input
              id="customer-id"
              type="text"
              autoComplete="off"
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
              disabled={submitting}
              maxLength={64}
              className={inputClass}
            />
          </div>

          <div className="flex flex-col gap-4 border-t border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-base">
              <span className="text-slate-600">Total </span>
              <span className="font-semibold tabular-nums">{formatMoney(totalCents)}</span>
            </p>
            <button type="submit" disabled={!canSubmit} className={buttonClass}>
              {submitting ? 'Placing order...' : 'Place order'}
            </button>
          </div>

          {restored && state.phase === 'idle' && (
            <p className="text-sm text-slate-600">
              Your previous checkout was restored after a reload. Placing the order again will not create a duplicate.
            </p>
          )}
          {state.phase === 'error' && (
            <p role="alert" className="text-sm text-red-700">{state.message}</p>
          )}
          {state.phase === 'unknown' && (
            <p role="alert" className="text-sm text-amber-800">{state.message}</p>
          )}
        </form>
      )}
    </main>
  );
}
