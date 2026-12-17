import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import App, { PRODUCTS } from './App.jsx';

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const placeOrderButton = () => screen.getByRole('button', { name: /place order/i });
const quantityInput = (name) => screen.getByLabelText(`Quantity for ${name}`);

function chooseFirstProduct() {
  fireEvent.change(quantityInput(PRODUCTS[0].name), { target: { value: '1' } });
}

describe('App checkout', () => {
  it('keeps the button disabled until an item is chosen', () => {
    render(<App submit={vi.fn()} />);
    expect(placeOrderButton().disabled).toBe(true);
    chooseFirstProduct();
    expect(placeOrderButton().disabled).toBe(false);
  });

  it('submits only once when the form is triggered twice in the same tick', () => {
    const submit = vi.fn(() => new Promise(() => {})); // never resolves
    render(<App submit={submit} />);
    chooseFirstProduct();

    const form = placeOrderButton().closest('form');
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('shows the order after success', async () => {
    const submit = vi.fn().mockResolvedValue({
      outcome: 'success',
      order: { id: 'order-123', total_cents: 1250 },
    });
    render(<App submit={submit} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());

    expect(await screen.findByText('order-123')).toBeTruthy();
    expect(screen.getByText('Order placed')).toBeTruthy();
  });

  it('shows the server message on a final error and keeps the form', async () => {
    const submit = vi.fn().mockResolvedValue({
      outcome: 'error',
      message: 'This key was already used with a different request.',
    });
    render(<App submit={submit} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('already used');
    expect(placeOrderButton().disabled).toBe(false);
  });

  it('reuses the same key when retrying the same cart after an unknown outcome', async () => {
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ outcome: 'unknown', message: 'Could not confirm.' })
      .mockResolvedValueOnce({ outcome: 'success', order: { id: 'order-9', total_cents: 1250 } });
    render(<App submit={submit} />);
    chooseFirstProduct();

    fireEvent.click(placeOrderButton());
    await screen.findByRole('alert');
    fireEvent.click(placeOrderButton());
    await screen.findByText('order-9');

    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][1]).toBe(submit.mock.calls[0][1]);
  });

  it('uses a new key when the cart changes after an unknown outcome', async () => {
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ outcome: 'unknown', message: 'Could not confirm.' })
      .mockResolvedValueOnce({ outcome: 'success', order: { id: 'order-10', total_cents: 2500 } });
    render(<App submit={submit} />);
    chooseFirstProduct();

    fireEvent.click(placeOrderButton());
    await screen.findByRole('alert');
    fireEvent.change(quantityInput(PRODUCTS[0].name), { target: { value: '2' } });
    fireEvent.click(placeOrderButton());
    await screen.findByText('order-10');

    expect(submit.mock.calls[1][1]).not.toBe(submit.mock.calls[0][1]);
  });

  it('sends the same Idempotency-Key header on a network retry (real transport)', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'order-7', total_cents: 1250 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());

    expect(await screen.findByText('order-7', {}, { timeout: 3000 })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const keys = fetchMock.mock.calls.map(([, init]) => init.headers['Idempotency-Key']);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });
});

describe('App reload recovery', () => {
  it('restores the cart and reuses the same key after a reload during a request', async () => {
    // First page load: the request is in flight and never answers before the reload.
    const first = vi.fn(() => new Promise(() => {}));
    const firstRender = render(<App submit={first} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());
    expect(first).toHaveBeenCalledTimes(1);
    const keyBeforeReload = first.mock.calls[0][1];
    firstRender.unmount(); // simulates the page being reloaded

    // Second page load: cart and key come back from sessionStorage.
    const second = vi.fn().mockResolvedValue({
      outcome: 'success',
      order: { id: 'order-after-reload', total_cents: 1250 },
    });
    render(<App submit={second} />);
    expect(quantityInput(PRODUCTS[0].name).value).toBe('1');
    expect(screen.getByText(/confirming your order after a reload/i)).toBeTruthy();

    // Resent automatically with the same key, without a click.
    await screen.findByText('order-after-reload');
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0][1]).toBe(keyBeforeReload);
    expect(second.mock.calls[0][0].customer_id).toBe(first.mock.calls[0][0].customer_id);
  });

  it('keeps the same customer ID after a reload even if localStorage is blocked', async () => {
    const first = vi.fn(() => new Promise(() => {}));
    const firstRender = render(<App submit={first} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());
    const customerBefore = first.mock.calls[0][0].customer_id;
    firstRender.unmount();

    // Storage is now blocked: a fresh customer ID would be generated on reload.
    // Block only localStorage; sessionStorage must keep working for the attempt.
    const realGetItem = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (key) {
      if (this === localStorage) throw new Error('blocked');
      return realGetItem.call(this, key);
    });
    const second = vi.fn().mockResolvedValue({
      outcome: 'success',
      order: { id: 'order-blocked', total_cents: 1250 },
    });
    render(<App submit={second} />);
    await screen.findByText('order-blocked');

    expect(second.mock.calls[0][0].customer_id).toBe(customerBefore);
  });

  it('clears the saved attempt after a confirmed order', async () => {
    const submit = vi.fn().mockResolvedValue({
      outcome: 'success',
      order: { id: 'order-done', total_cents: 1250 },
    });
    render(<App submit={submit} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());
    await screen.findByText('order-done');

    expect(sessionStorage.getItem('oneorder.checkoutAttempt')).toBeNull();
  });

  it('still works when sessionStorage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const submit = vi.fn(() => new Promise(() => {}));
    render(<App submit={submit} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe('App rejected attempts', () => {
  it('does not resend a rejected attempt after a reload', async () => {
    const first = vi.fn().mockResolvedValue({ outcome: 'error', message: 'Invalid order.' });
    const firstRender = render(<App submit={first} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());
    await screen.findByRole('alert');
    firstRender.unmount();

    const second = vi.fn().mockResolvedValue({ outcome: 'error', message: 'Invalid order.' });
    render(<App submit={second} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(second).not.toHaveBeenCalled();
  });
});

describe('App multiple tabs', () => {
  it('two tabs placing the same cart share one idempotency key', async () => {
    const tabA = vi.fn(() => new Promise(() => {})); // never answers
    const renderA = render(<App submit={tabA} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());
    renderA.unmount();

    // A second tab has its own sessionStorage, but shares localStorage.
    sessionStorage.clear();
    const tabB = vi.fn().mockResolvedValue({
      outcome: 'success',
      order: { id: 'order-tab-b', total_cents: 1250 },
    });
    render(<App submit={tabB} />);
    chooseFirstProduct();
    fireEvent.click(placeOrderButton());
    await screen.findByText('order-tab-b');

    expect(tabB.mock.calls[0][1]).toBe(tabA.mock.calls[0][1]);
  });
});
