"""Configuration flags for the AI lookup routes."""
import os

API_KEY_ENV = 'YANDEX_API_KEY'
FOLDER_ID_ENV = 'YANDEX_FOLDER_ID'
DEFAULT_MODEL = 'aliceai-llm'
DEFAULT_STORE = 'chipdip'
DEFAULT_STORES = (
    DEFAULT_STORE,
    'elitan',
    'platan',
    'promelec',
    'dko_electronshik',
)


def _flag(name, default):
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() not in ('0', 'false', 'no', 'off', '')


def _positive_int(name, default):
    try:
        value = int(os.getenv(name, '').strip())
    except (TypeError, ValueError):
        return default
    return value if value >= 0 else default


def enabled():
    return _flag('AI_ENABLED', True)


def stores():
    raw = os.getenv('AI_STORES', '')
    items = [item.strip().lower() for item in raw.split(',') if item.strip()]
    return items or list(DEFAULT_STORES)


def model():
    return os.getenv('AI_MODEL', DEFAULT_MODEL).strip() or DEFAULT_MODEL


def model_uri(folder_id):
    name = model()
    if name.startswith('gpt://'):
        return name
    return 'gpt://{}/{}'.format(folder_id, name)


def daily_limit():
    return _positive_int('AI_DAILY_LIMIT', 0)


def cache_ttl():
    return _positive_int('AI_CACHE_TTL', 900)


def timeout():
    return _positive_int('AI_TIMEOUT', 90) or 90
