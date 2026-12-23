"""Orchestration: cache, daily limits, search, filtering and recommendation."""
import copy
from collections import OrderedDict
import hashlib
import json
import threading
import time

from . import config, model, quota, registry, search
from .errors import LookupError
from .quota import reset_usage, usage

MAX_CACHE_ENTRIES = 500

_cache = OrderedDict()
_cache_lock = threading.Lock()


def reset_cache():
    with _cache_lock:
        _cache.clear()


def _cache_key(store, name, query, items, credentials):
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
            credentials.folder_id if credentials else '',
            credentials.api_key if credentials else '',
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


def lookup(store, name, query, items=None, credentials=None):
    with quota.count_attempts() as calls:
        result = _lookup(store, name, query, items, credentials)
        result['api_calls'] = calls()
        return result


def _lookup(store, name, query, items, credentials):
    store = (store or config.DEFAULT_STORE).strip().lower()
    if not config.enabled():
        raise LookupError('ИИ-подбор отключён на сервере.', 503)
    provider = registry.get(store)
    if not registry.is_enabled(store):
        raise LookupError('Магазин отключён в настройках.', 400)

    key = _cache_key(store, name, query, items, credentials)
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
    with quota.count_attempts():
        return model.verify(credentials, config.timeout())
