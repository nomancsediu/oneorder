"""
One error shape for every API response:

    {"error": {"code": "<machine_code>", "message": "<human text>", "details": ...}}

`details` is only present when there is extra structure (e.g. field errors).
"""

import logging

from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import exception_handler

logger = logging.getLogger(__name__)


def error_body(code, message, details=None):
    body = {'error': {'code': code, 'message': message}}
    if details is not None:
        body['error']['details'] = details
    return body


def error_response(code, message, http_status, details=None, headers=None):
    return Response(error_body(code, message, details), status=http_status, headers=headers)


def api_exception_handler(exc, context):
    response = exception_handler(exc, context)

    if response is None:
        # Unexpected failure. Log the traceback server-side, return no internals.
        logger.exception('Unhandled error in %s', context.get('view'))
        return error_response(
            'internal_error',
            'An unexpected error occurred.',
            status.HTTP_500_INTERNAL_SERVER_ERROR,
        )

    if isinstance(exc, ValidationError):
        response.data = error_body(
            'validation_error', 'Request validation failed.', response.data
        )
    else:
        code = getattr(exc, 'default_code', 'error')
        response.data = error_body(code, str(getattr(exc, 'detail', exc)))
    return response
