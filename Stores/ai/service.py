"""Orchestration: cache, daily limits, search, filtering and recommendation."""
import copy
from collections import OrderedDict
from datetime import date
import hashlib
import json
import threading
import time

from . import config, model, registry, search
from .errors import LookupError

MAX_CACHE_ENTRIES = 500

_cache = OrderedDict()
_cache_lock = threading.Lock()
_usage_lock = threading.Lock()
_usage_day = None
_usage_count = 0


def reset_cache():
    with _cache_lock:
        _cache.clear()


def reset_usage():
    global _usage_day, _usage_count
    with _usage_lock:
        _usage_day = None
        _usage_count = 0


def _cache_key(store, name, query, items, has_credentials):
    payload = (
        'search'
        if items is None
        else json.dumps(items, ensure_ascii=False, sort_keys=True)
    )
    raw = '\0'.join(
        (
            store,
            name,
            query,
            payload,
            'key' if has_credentials else 'nokey',
            config.model(),
        )
    )
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


def _cache_get(key):
    with _cache_lock:
        entry = _cache.get(key)
        if entry is None:
            return None
        expires, value = entry
        if expires <= time.monotonic():
            _cache.pop(key, None)
            return None
        _cache.move_to_end(key)
        return copy.deepcopy(value)


def _cache_set(key, value):
    ttl = config.cache_ttl()
    if ttl <= 0:
        return
    with _cache_lock:
        _cache[key] = (time.monotonic() + ttl, copy.deepcopy(value))
        _cache.move_to_end(key)
        while len(_cache) > MAX_CACHE_ENTRIES:
            _cache.popitem(last=False)


def _charge(cost=1):
    """Account a paid provider call against the local daily limit."""
    global _usage_day, _usage_count
    limit = config.daily_limit()
    today = date.today()
    with _usage_lock:
        if _usage_day != today:
            _usage_day = today
            _usage_count = 0
        if limit and _usage_count + cost > limit:
            raise LookupError(
                'Достигнут локальный дневной лимит запросов ИИ.', 429
            )
        _usage_count += cost


def usage():
    with _usage_lock:
        if _usage_day != date.today():
            return 0
        return _usage_count


def lookup(store, name, query, items=None, credentials=None):
    store = (store or config.DEFAULT_STORE).strip().lower()
    if not config.enabled():
        raise LookupError('ИИ-подбор отключён на сервере.', 503)
    provider = registry.get(store)
    if not registry.is_enabled(store):
        raise LookupError('Магазин отключён в настройках.', 400)

    key = _cache_key(store, name, query, items, credentials is not None)
    cached = _cache_get(key)
    if cached is not None:
        cached['cached'] = True
        return cached

    if items is None:
        if credentials is None:
            raise LookupError(
                'Укажите API-ключ и каталог AI Studio или установите расширение.',
                401,
            )
        _charge()
        items = search.search(
            query,
            provider.search_site or provider.site,
            credentials,
            config.timeout(),
        )

    result = {
        'store': store,
        'offers': provider.offers(name, items),
        'recommended': None,
        'match': 'unknown',
        'reason': '',
        'cached': False,
        'warning': None,
    }

    if result['offers'] and credentials is not None:
        try:
            _charge()
            choice = model.recommend(
                name, query, result['offers'], credentials, config.timeout()
            )
        except LookupError as exc:
            result['warning'] = str(exc)
        else:
            result['match'] = choice['match']
            result['reason'] = choice['reason']
            if choice['id']:
                result['recommended'] = result['offers'][choice['id'] - 1]['url']

    if result['warning'] is None:
        _cache_set(key, result)
    return copy.deepcopy(result)


def verify(credentials):
    return model.verify(credentials, config.timeout())
