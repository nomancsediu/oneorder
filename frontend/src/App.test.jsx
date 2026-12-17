import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import App from './App.jsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const placeOrderButton = () => screen.getByRole('button', { name: /place order/i });
const quantityInput = (name) => screen.getByLabelText(`Quantity for ${name}`);

function chooseOneNotebook() {
  fireEvent.change(quantityInput('Paperback notebook'), { target: { value: '1' } });
}

describe('App checkout', () => {
  it('keeps the button disabled until an item is chosen', () => {
    render(<App submit={vi.fn()} />);
    expect(placeOrderButton().disabled).toBe(true);
    chooseOneNotebook();
    expect(placeOrderButton().disabled).toBe(false);
  });

  it('submits only once when the form is triggered twice in the same tick', () => {
    const submit = vi.fn(() => new Promise(() => {})); // never resolves
    render(<App submit={submit} />);
    chooseOneNotebook();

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
    chooseOneNotebook();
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
    chooseOneNotebook();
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
    chooseOneNotebook();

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
    chooseOneNotebook();

    fireEvent.click(placeOrderButton());
    await screen.findByRole('alert');
    fireEvent.change(quantityInput('Paperback notebook'), { target: { value: '2' } });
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
    chooseOneNotebook();
    fireEvent.click(placeOrderButton());

    expect(await screen.findByText('order-7', {}, { timeout: 3000 })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const keys = fetchMock.mock.calls.map(([, init]) => init.headers['Idempotency-Key']);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });
});
