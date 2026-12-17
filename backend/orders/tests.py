from django.conf import settings
from django.test import SimpleTestCase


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
