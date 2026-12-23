"""Process-wide daily budget and context-local HTTP attempt count."""
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date
import threading

from . import config
from .errors import LookupError

_attempts = ContextVar('ai_attempts', default=None)
_usage_lock = threading.Lock()
_usage_day = None
_usage_count = 0


def reset_usage():
    global _usage_day, _usage_count
    with _usage_lock:
        _usage_day = None
        _usage_count = 0


@contextmanager
def count_attempts():
    token = _attempts.set(0)
    try:
        yield _attempts.get
    except LookupError as exc:
        exc.api_calls = _attempts.get()
        raise
    finally:
        _attempts.reset(token)


def reserve_attempt():
    """Account a paid provider call against the local daily limit."""
    global _usage_day, _usage_count
    if not config.enabled():
        raise LookupError('ИИ-подбор отключён на сервере.', 503)
    limit = config.daily_limit()
    today = date.today()
    with _usage_lock:
        if _usage_day != today:
            _usage_day = today
            _usage_count = 0
        if limit and _usage_count + 1 > limit:
            raise LookupError(
                'Достигнут локальный дневной лимит запросов ИИ.', 429
            )
        _usage_count += 1
    count = _attempts.get()
    if count is not None:
        _attempts.set(count + 1)


def usage():
    with _usage_lock:
        if _usage_day != date.today():
            return 0
        return _usage_count
