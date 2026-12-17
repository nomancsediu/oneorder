import threading
import uuid
from unittest import mock

from django.db import connection
from django.test import TestCase, TransactionTestCase
from rest_framework.test import APIClient

from .models import IdempotencyKey, Order, OrderItem

URL = '/api/checkout/'


def payload(customer='c1', qty=2, price=1000):
    return {
        'customer_id': customer,
        'currency': 'USD',
        'items': [{'sku': 'SKU-1', 'quantity': qty, 'unit_price_cents': price}],
    }


class CheckoutApiTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.key = str(uuid.uuid4())

    def post(self, data=None, key=None):
        headers = {}
        if key is not None:
            headers['HTTP_IDEMPOTENCY_KEY'] = key
        return self.client.post(URL, data or payload(), format='json', **headers)

    def test_creates_one_order_and_returns_201(self):
        r = self.post(key=self.key)
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json()['total_cents'], 2000)
        self.assertEqual(Order.objects.count(), 1)
        self.assertEqual(OrderItem.objects.count(), 1)

    def test_retry_with_same_key_returns_same_response_without_new_order(self):
        # Simulates a lost response: the client sends the same request again.
        first = self.post(key=self.key)
        second = self.post(key=self.key)
        self.assertEqual(second.status_code, 201)
        self.assertEqual(second.json(), first.json())
        self.assertEqual(Order.objects.count(), 1)

    def test_same_key_different_payload_is_rejected(self):
        self.post(key=self.key)
        r = self.post(data=payload(qty=5), key=self.key)
        self.assertEqual(r.status_code, 422)
        self.assertEqual(r.json()['error']['code'], 'idempotency_key_reused')
        self.assertEqual(Order.objects.count(), 1)

    def test_same_key_for_different_customer_creates_separate_order(self):
        self.post(data=payload('c1'), key=self.key)
        r = self.post(data=payload('c2'), key=self.key)
        self.assertEqual(r.status_code, 201)
        self.assertEqual(Order.objects.count(), 2)

    def test_different_keys_create_different_orders(self):
        self.post(key=str(uuid.uuid4()))
        self.post(key=str(uuid.uuid4()))
        self.assertEqual(Order.objects.count(), 2)

    def test_missing_key_is_rejected(self):
        r = self.post(key=None)
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.json()['error']['code'], 'invalid_idempotency_key')

    def test_validation_error_has_field_details(self):
        r = self.post(data=payload(qty=0), key=self.key)
        body = r.json()
        self.assertEqual(body['error']['code'], 'validation_error')
        self.assertIn('items', body['error']['details'])

    def test_unexpected_failure_returns_json_without_internals(self):
        client = APIClient(raise_request_exception=False)
        with mock.patch(
            'orders.services.OrderItem.objects.bulk_create',
            side_effect=RuntimeError('secret internals'),
        ):
            r = client.post(URL, payload(), format='json', HTTP_IDEMPOTENCY_KEY=self.key)
        self.assertEqual(r.status_code, 500)
        self.assertEqual(r.json()['error']['code'], 'internal_error')
        self.assertNotIn('secret internals', r.content.decode())

    def test_non_uuid_key_is_rejected(self):
        r = self.post(key='not-a-uuid')
        self.assertEqual(r.status_code, 400)
        self.assertEqual(Order.objects.count(), 0)

    def test_invalid_quantity_is_rejected(self):
        r = self.post(data=payload(qty=0), key=self.key)
        self.assertEqual(r.status_code, 400)
        self.assertEqual(Order.objects.count(), 0)

    def test_empty_items_is_rejected(self):
        data = payload()
        data['items'] = []
        self.assertEqual(self.post(data=data, key=self.key).status_code, 400)

    def test_unsupported_currency_is_rejected(self):
        data = payload()
        data['currency'] = 'EUR'
        self.assertEqual(self.post(data=data, key=self.key).status_code, 400)

    def test_server_failure_rolls_back_key_so_retry_can_succeed(self):
        # The order write fails halfway. Nothing must be committed, so the
        # same key can be retried and create the order exactly once.
        client = APIClient(raise_request_exception=False)
        with mock.patch(
            'orders.services.OrderItem.objects.bulk_create',
            side_effect=RuntimeError('db went away'),
        ):
            r = client.post(URL, payload(), format='json', HTTP_IDEMPOTENCY_KEY=self.key)
        self.assertEqual(r.status_code, 500)
        self.assertEqual(IdempotencyKey.objects.count(), 0)
        self.assertEqual(Order.objects.count(), 0)

        r = client.post(URL, payload(), format='json', HTTP_IDEMPOTENCY_KEY=self.key)
        self.assertEqual(r.status_code, 201)
        self.assertEqual(Order.objects.count(), 1)


class ConcurrentCheckoutTests(TransactionTestCase):
    """
    Real threads, real PostgreSQL connections. TransactionTestCase is used so
    that commits are visible across threads (TestCase wraps everything in one
    transaction, which would hide the race).
    """

    def run_concurrently(self, count, make_request):
        barrier = threading.Barrier(count)
        results, errors = [], []
        lock = threading.Lock()

        def worker(i):
            try:
                client = APIClient(raise_request_exception=False)
                barrier.wait()
                response = make_request(client, i)
                with lock:
                    results.append((response.status_code, response.json()))
            except Exception as exc:  # collected and asserted below
                with lock:
                    errors.append(exc)
            finally:
                connection.close()

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(count)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=60)
        return results, errors

    def test_20_simultaneous_requests_same_key_create_exactly_one_order(self):
        key = str(uuid.uuid4())
        results, errors = self.run_concurrently(
            20,
            lambda client, _i: client.post(
                URL, payload(), format='json', HTTP_IDEMPOTENCY_KEY=key
            ),
        )

        self.assertEqual(errors, [])
        self.assertEqual(len(results), 20)
        # Every request gets the same successful response.
        self.assertEqual({code for code, _ in results}, {201})
        self.assertEqual(len({body['id'] for _, body in results}), 1)

        self.assertEqual(Order.objects.count(), 1)
        self.assertEqual(IdempotencyKey.objects.count(), 1)
        self.assertEqual(OrderItem.objects.count(), 1)

    def test_20_simultaneous_requests_same_key_mixed_payloads(self):
        key = str(uuid.uuid4())
        results, errors = self.run_concurrently(
            20,
            lambda client, i: client.post(
                URL,
                payload(qty=1 if i % 2 == 0 else 3),
                format='json',
                HTTP_IDEMPOTENCY_KEY=key,
            ),
        )

        self.assertEqual(errors, [])
        codes = [code for code, _ in results]
        # The winning payload gets 201 (and its replays). The other payload gets 422.
        self.assertTrue(set(codes) <= {201, 422})
        self.assertIn(201, codes)
        self.assertEqual(Order.objects.count(), 1)

    def test_20_simultaneous_requests_different_keys_create_20_orders(self):
        results, errors = self.run_concurrently(
            20,
            lambda client, _i: client.post(
                URL, payload(), format='json', HTTP_IDEMPOTENCY_KEY=str(uuid.uuid4())
            ),
        )

        self.assertEqual(errors, [])
        self.assertEqual({code for code, _ in results}, {201})
        self.assertEqual(Order.objects.count(), 20)


class CurrencyTests(TestCase):
    def test_bdt_is_accepted_and_stored(self):
        data = payload()
        data['currency'] = 'BDT'
        r = APIClient().post(URL, data, format='json', HTTP_IDEMPOTENCY_KEY=str(uuid.uuid4()))
        self.assertEqual(r.status_code, 201)
        self.assertEqual(r.json()['currency'], 'BDT')
