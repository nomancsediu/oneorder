import { useEffect, useRef, useState } from 'react';
import {
  newIdempotencyKey,
  payloadFingerprint,
  submitCheckout,
} from './checkout.js';
import {
  clearAttempt,
  findKeyForCart,
  forgetKeyForCart,
  getCustomerId,
  loadAttempt,
  rememberKeyForCart,
  saveAttempt,
} from './attemptStorage.js';

// Demo catalog. Names are Bangladeshi e-commerce style. Prices are in taka.
// Money is stored as integer minor units (poisha): 3000 taka = 300000.
// Images live in frontend/public/products/.
const CURRENCY = 'BDT';

export const PRODUCTS = [
  {
    sku: 'JKT-001',
    name: "Men's Bomber Jacket",
    priceCents: 300000,
    image: '/products/jacket.png',
    alt: 'Beige bomber jacket',
  },
  {
    sku: 'GLV-002',
    name: 'Touch Screen Winter Gloves',
    priceCents: 20000,
    image: '/products/gloves.png',
    alt: 'Black knit touch screen gloves',
  },
  {
    sku: 'HOD-003',
    name: 'Black Hoodie',
    priceCents: 150000,
    image: '/products/hoodie.png',
    alt: 'Black hoodie',
  },
];

function formatMoney(cents) {
  return `৳${(cents / 100).toLocaleString('en-US')}`;
}

const MAX_QUANTITY = 100;

export default function App({ submit = submitCheckout }) {
  // Saved attempt from a previous page load, if there is one.
  const [saved] = useState(() => loadAttempt() ?? {});

  const [quantities, setQuantities] = useState(saved.quantities ?? {});
  // Reuse the saved customer ID, so a reload keeps the same (customer, key) pair
  // even if localStorage is unavailable.
  const [customerId] = useState(() => saved.customerId ?? getCustomerId());
  // True only while a reloaded attempt is being confirmed.
  const [isResumed, setIsResumed] = useState(Boolean(saved.key));
  const [phase, setPhase] = useState({ name: 'idle' });

  // Refs, not state: a second click in the same tick must see the first one.
  const requestInFlight = useRef(false);
  const attempt = useRef({ key: saved.key ?? null, fingerprint: saved.fingerprint ?? null });

  const items = PRODUCTS
    .filter((product) => quantities[product.sku] > 0)
    .map((product) => ({
      sku: product.sku,
      quantity: quantities[product.sku],
      unit_price_cents: product.priceCents,
    }));
  const totalCents = items.reduce((sum, item) => sum + item.quantity * item.unit_price_cents, 0);
  const submitting = phase.name === 'submitting';
  const canSubmit = !submitting && items.length > 0;

  function changeQuantity(sku, value) {
    const quantity = Math.max(0, Math.min(MAX_QUANTITY, Number.parseInt(value, 10) || 0));
    setQuantities((current) => ({ ...current, [sku]: quantity }));
  }

  function resetAttempt() {
    attempt.current = { key: null, fingerprint: null };
  }

  async function placeOrder() {
    if (requestInFlight.current || items.length === 0) return;
    requestInFlight.current = true;

    const payload = { customer_id: customerId, currency: CURRENCY, items };
    const fingerprint = payloadFingerprint(payload);

    // Same cart = same key, so retries reuse it. A changed cart starts a new attempt.
    // If another tab is already placing this cart, reuse its key.
    if (attempt.current.fingerprint !== fingerprint) {
      const key = findKeyForCart(fingerprint) ?? newIdempotencyKey();
      attempt.current = { key, fingerprint };
      rememberKeyForCart(fingerprint, key);
    }

    setPhase({ name: 'submitting' });
    try {
      const result = await submit(payload, attempt.current.key);

      if (result.outcome === 'success') {
        forgetKeyForCart(fingerprint);
        resetAttempt();
        clearAttempt();
        setPhase({ name: 'success', order: result.order });
      } else if (result.outcome === 'error') {
        // Final rejection: forget the attempt so a reload does not resend it.
        forgetKeyForCart(fingerprint);
        resetAttempt();
        setPhase({ name: 'error', message: result.message });
      } else {
        // Unknown outcome: keep the key, so pressing the button again is safe.
        setPhase({ name: 'unknown', message: result.message });
      }
    } finally {
      requestInFlight.current = false;
      setIsResumed(false);
    }
  }

  // Keep the cart and key saved on every change, so a reload resumes the same attempt.
  useEffect(() => {
    if (phase.name === 'success') return;
    saveAttempt({
      quantities,
      customerId,
      key: attempt.current.key,
      fingerprint: attempt.current.fingerprint,
    });
  }, [quantities, customerId, phase.name]);

  // A reload with a saved key means an order was sent but its response was lost.
  // Resend with the same key: the server returns the original order, not a new one.
  // Runs once, on the first render only.
  useEffect(() => {
    if (saved.key && items.length > 0) placeOrder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="page">
      <header className="header">
        <p className="brand">ONEORDER</p>
      </header>

      {phase.name === 'success' ? (
        <section className="receipt" aria-live="polite">
          <h2>Order placed</h2>
          <dl>
            <dt>Order ID</dt>
            <dd className="order-id">{phase.order.id}</dd>
            <dt>Total</dt>
            <dd>{formatMoney(phase.order.total_cents)}</dd>
          </dl>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setQuantities({});
              setPhase({ name: 'idle' });
            }}
          >
            New order
          </button>
        </section>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            placeOrder();
          }}
        >
          <h2>Products</h2>
          <ul className="products">
            {PRODUCTS.map((product) => (
              <li key={product.sku} className="product">
                <img className="product-image" src={product.image} alt={product.alt} loading="lazy" />
                <p className="product-name">{product.name}</p>
                <p className="product-price">{formatMoney(product.priceCents)}</p>
                <label className="field">
                  Quantity
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    max={MAX_QUANTITY}
                    aria-label={`Quantity for ${product.name}`}
                    value={quantities[product.sku] ?? 0}
                    onChange={(event) => changeQuantity(product.sku, event.target.value)}
                    disabled={submitting}
                  />
                </label>
              </li>
            ))}
          </ul>

          <div className="summary">
            <div>
              <p className="total">Total {formatMoney(totalCents)}</p>
              <button type="submit" className="primary" disabled={!canSubmit}>
                {submitting ? 'Placing order...' : 'Place order'}
              </button>
            </div>
          </div>

          {items.length === 0 && <p className="notice muted">Choose a quantity to continue.</p>}
          {isResumed && submitting && (
            <p className="notice muted">
              Confirming your order after a reload. It will not be placed twice.
            </p>
          )}
          {phase.name === 'error' && <p role="alert" className="notice error">{phase.message}</p>}
          {phase.name === 'unknown' && <p role="alert" className="notice warn">{phase.message}</p>}
        </form>
      )}
    </main>
  );
}
