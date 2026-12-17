import uuid

from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .serializers import CheckoutSerializer
from .services import IdempotencyKeyReused, RequestInProgress, checkout


class CheckoutView(APIView):
    """
    POST /api/checkout/
    Header: Idempotency-Key: <UUID>  (required, generated once per checkout attempt)
    """

    def post(self, request):
        try:
            key = uuid.UUID(request.headers.get('Idempotency-Key', ''))
        except (TypeError, ValueError):
            return Response(
                {'error': 'invalid_idempotency_key',
                 'detail': 'Idempotency-Key header must be a UUID.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = CheckoutSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            result = checkout(
                customer_id=serializer.validated_data['customer_id'],
                key=key,
                data=serializer.validated_data,
            )
        except IdempotencyKeyReused:
            return Response(
                {'error': 'idempotency_key_reused',
                 'detail': 'This key was already used with a different request.'},
                status=status.HTTP_422_UNPROCESSABLE_ENTITY,
            )
        except RequestInProgress:
            return Response(
                {'error': 'request_in_progress',
                 'detail': 'A request with this key is still being processed.'},
                status=status.HTTP_409_CONFLICT,
                headers={'Retry-After': '1'},
            )

        return Response(result.body, status=result.status)
