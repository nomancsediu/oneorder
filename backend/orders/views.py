import uuid

from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .errors import error_response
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
            return error_response(
                'invalid_idempotency_key',
                'Idempotency-Key header must be a UUID.',
                status.HTTP_400_BAD_REQUEST,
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
            return error_response(
                'idempotency_key_reused',
                'This key was already used with a different request.',
                status.HTTP_422_UNPROCESSABLE_ENTITY,
            )
        except RequestInProgress:
            return error_response(
                'request_in_progress',
                'A request with this key is still being processed.',
                status.HTTP_409_CONFLICT,
                headers={'Retry-After': '1'},
            )

        return Response(result.body, status=result.status)
