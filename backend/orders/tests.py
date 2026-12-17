import uuid

from django.conf import settings
from django.db import IntegrityError, transaction
from django.test import SimpleTestCase, TestCase

from .models import IdempotencyKey, Order


class SettingsSmokeTests(SimpleTestCase):
    """Basic configuration checks. They do not touch the database."""

    def test_postgres_engine_is_configured(self):
        self.assertEqual(
            settings.DATABASES['default']['ENGINE'],
            'django.db.backends.postgresql',
        )

    def test_rest_framework_renders_json_only(self):
        renderers = settings.REST_FRAMEWORK['DEFAULT_RENDERER_CLASSES']
        self.assertEqual(renderers, ['rest_framework.renderers.JSONRenderer'])

    def test_orders_app_is_installed(self):
        self.assertIn('orders', settings.INSTALLED_APPS)


class IdempotencyKeyConstraintTests(TestCase):
    def make_key(self, customer='c1', key=None):
        return IdempotencyKey.objects.create(
            customer_id=customer,
            key=key or uuid.uuid4(),
            request_hash='0' * 64,
        )

    def test_same_customer_and_key_is_rejected_by_database(self):
        key = uuid.uuid4()
        self.make_key('c1', key)
        with self.assertRaises(IntegrityError), transaction.atomic():
            self.make_key('c1', key)

    def test_same_key_for_different_customers_is_allowed(self):
        key = uuid.uuid4()
        self.make_key('c1', key)
        self.make_key('c2', key)
        self.assertEqual(IdempotencyKey.objects.filter(key=key).count(), 2)

    def test_new_key_defaults_to_in_progress(self):
        obj = self.make_key()
        self.assertEqual(obj.status, IdempotencyKey.Status.IN_PROGRESS)
        self.assertIsNone(obj.response_body)


class OrderConstraintTests(TestCase):
    def make_idempotency(self):
        return IdempotencyKey.objects.create(
            customer_id='c1', key=uuid.uuid4(), request_hash='0' * 64
        )

    def test_one_order_per_idempotency_key(self):
        idem = self.make_idempotency()
        Order.objects.create(customer_id='c1', total_cents=1000, idempotency=idem)
        with self.assertRaises(IntegrityError), transaction.atomic():
            Order.objects.create(customer_id='c1', total_cents=1000, idempotency=idem)
        self.assertEqual(Order.objects.count(), 1)

    def test_order_id_is_uuid_and_money_is_integer(self):
        order = Order.objects.create(
            customer_id='c1', total_cents=2599, idempotency=self.make_idempotency()
        )
        self.assertIsInstance(order.id, uuid.UUID)
        self.assertEqual(order.total_cents, 2599)
        self.assertEqual(order.currency, 'USD')
