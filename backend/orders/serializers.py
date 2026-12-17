from rest_framework import serializers

MAX_ORDER_TOTAL_CENTS = 2_147_483_647  # fits PositiveIntegerField


class LineItemSerializer(serializers.Serializer):
    sku = serializers.CharField(max_length=64)
    quantity = serializers.IntegerField(min_value=1, max_value=100)
    unit_price_cents = serializers.IntegerField(min_value=0, max_value=10_000_000)


class CheckoutSerializer(serializers.Serializer):
    customer_id = serializers.CharField(max_length=64)
    currency = serializers.ChoiceField(choices=['BDT', 'USD'], default='BDT')
    items = LineItemSerializer(many=True, allow_empty=False, max_length=50)

    def validate(self, attrs):
        total = sum(i['quantity'] * i['unit_price_cents'] for i in attrs['items'])
        if total > MAX_ORDER_TOTAL_CENTS:
            raise serializers.ValidationError('Order total is too large.')
        return attrs
