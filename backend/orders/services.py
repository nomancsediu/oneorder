"""
Checkout with idempotency.

Guarantees, relying on PostgreSQL rather than application locks:
- One (customer, key) pair produces at most one order (unique constraint).
- The idempotency row and the order are written in ONE transaction. Either
  both commit or neither does, so a crash never leaves a key without an order
  or an order without a key.
- A retry with the same key and same payload returns the stored response.
- A retry with the same key and a different payload is rejected (422).
- A request that races an in-flight request waits on the row lock and then
  gets the committed result, instead of creating a second order.
"""

import hashlib
import json

from django.db import IntegrityError, transaction

from .models import IdempotencyKey, Order, OrderItem

# Bounded retries for the rare case where the racing transaction rolls back
# and the row disappears between our failed insert and our lock attempt.
MAX_CLAIM_ATTEMPTS = 3


class IdempotencyKeyReused(Exception):
    """Same key was sent again with a different request body."""


class RequestInProgress(Exception):
    """Same key exists but its order is not committed yet."""


class CheckoutResult:
    def __init__(self, status, body):
        self.status = status
        self.body = body


def request_fingerprint(data):
    """Hash of the validated payload. Key order and whitespace do not matter."""
    canonical = json.dumps(data, sort_keys=True, separators=(',', ':'), default=str)
    return hashlib.sha256(canonical.encode('utf-8')).hexdigest()


def checkout(customer_id, key, data):
    digest = request_fingerprint(data)

    for _ in range(MAX_CLAIM_ATTEMPTS):
        with transaction.atomic():
            try:
                # Savepoint: a unique violation here must not poison the outer
                # transaction, so we can still lock the existing row below.
                with transaction.atomic():
                    record = IdempotencyKey.objects.create(
                        customer_id=customer_id,
                        key=key,
                        request_hash=digest,
                    )
            except IntegrityError:
                record = None

            if record is None:
                # Another request owns this key. This blocks until that
                # transaction commits or rolls back, then reads the result.
                existing = (
                    IdempotencyKey.objects.select_for_update()
                    .filter(customer_id=customer_id, key=key)
                    .first()
                )
                if existing is None:
                    # The owner rolled back. Loop and try to claim the key.
                    continue
                return _replay(existing, digest)

            body = _create_order(record, customer_id, data)
            return CheckoutResult(201, body)

    raise RequestInProgress()


def _replay(existing, digest):
    if existing.request_hash != digest:
        raise IdempotencyKeyReused()
    if existing.status != IdempotencyKey.Status.COMPLETED:
        raise RequestInProgress()
    return CheckoutResult(existing.response_status, existing.response_body)


def _create_order(record, customer_id, data):
    items = data['items']
    total_cents = sum(item['quantity'] * item['unit_price_cents'] for item in items)

    order = Order.objects.create(
        customer_id=customer_id,
        total_cents=total_cents,
        currency=data['currency'],
        idempotency=record,
    )
    OrderItem.objects.bulk_create(
        [
            OrderItem(
                order=order,
                sku=item['sku'],
                quantity=item['quantity'],
                unit_price_cents=item['unit_price_cents'],
            )
            for item in items
        ]
    )

    body = {
        'id': str(order.id),
        'customer_id': order.customer_id,
        'currency': order.currency,
        'total_cents': order.total_cents,
        'items': [
            {
                'sku': item['sku'],
                'quantity': item['quantity'],
                'unit_price_cents': item['unit_price_cents'],
            }
            for item in items
        ],
        'created_at': order.created_at.isoformat(),
    }

    # Stored in the same transaction as the order, so a replay always sees
    # exactly what the first request returned.
    record.status = IdempotencyKey.Status.COMPLETED
    record.response_status = 201
    record.response_body = body
    record.save(update_fields=['status', 'response_status', 'response_body', 'updated_at'])
    return body
