import uuid

from django.db import models


class IdempotencyKey(models.Model):
    """
    One row per (customer, client-generated key). The row is created before
    the order is written, so concurrent requests with the same key collide on
    the unique constraint instead of creating two orders.
    """

    class Status(models.TextChoices):
        IN_PROGRESS = 'in_progress', 'In progress'
        COMPLETED = 'completed', 'Completed'

    id = models.BigAutoField(primary_key=True)
    customer_id = models.CharField(max_length=64)
    key = models.UUIDField()
    # SHA-256 of the canonical request body. Same key + different hash = misuse.
    request_hash = models.CharField(max_length=64)
    status = models.CharField(
        max_length=16, choices=Status.choices, default=Status.IN_PROGRESS
    )
    # Stored response so a retry gets the same answer as the original request.
    response_status = models.PositiveSmallIntegerField(null=True, blank=True)
    response_body = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['customer_id', 'key'],
                name='uniq_idempotency_customer_key',
            ),
        ]

    def __str__(self):
        return f'{self.customer_id}/{self.key} ({self.status})'


class Order(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    customer_id = models.CharField(max_length=64)
    # Money is stored as integer minor units (cents) to avoid float rounding.
    total_cents = models.PositiveIntegerField()
    currency = models.CharField(max_length=3, default='BDT')
    # One order per idempotency key, enforced by the database.
    idempotency = models.OneToOneField(
        IdempotencyKey,
        on_delete=models.PROTECT,
        related_name='order',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f'Order {self.id} ({self.customer_id})'


class OrderItem(models.Model):
    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name='items')
    sku = models.CharField(max_length=64)
    quantity = models.PositiveIntegerField()
    unit_price_cents = models.PositiveIntegerField()

    def __str__(self):
        return f'{self.sku} x{self.quantity}'
