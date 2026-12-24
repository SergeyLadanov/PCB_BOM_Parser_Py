"""Orchestration: cache, daily limits, search, filtering and recommendation."""
import copy
from collections import OrderedDict
import hashlib
import threading
import time

from . import cards, config, model, parameters, quota, registry
from .errors import LookupError
from .quota import reset_usage, usage

MAX_CACHE_ENTRIES = 500

_cache = OrderedDict()
_cache_lock = threading.Lock()


def reset_cache():
    with _cache_lock:
        _cache.clear()


def _cache_key(store, name, query, quantity, credentials):
    raw = '\0'.join(
        (
            store,
            name,
            query,
            str(quantity),
            credentials.folder_id,
            credentials.api_key,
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


def lookup(store, name, query, credentials, quantity=1, refresh=False):
    with quota.count_attempts() as calls:
        result = _lookup(store, name, query, credentials, quantity, refresh)
        result['api_calls'] = calls()
        return result


def _lookup(store, name, query, credentials, quantity, refresh):
    store = (store or config.DEFAULT_STORE).strip().lower()
    if not config.enabled():
        raise LookupError('ИИ-подбор отключён на сервере.', 503)
    provider = registry.get(store)
    if not registry.is_enabled(store):
        raise LookupError('Магазин отключён в настройках.', 400)
    if credentials is None:
        raise LookupError('Укажите API-ключ и каталог AI Studio.', 401)

    key = _cache_key(store, name, query, quantity, credentials)
    cached = None if refresh else _cache_get(key)
    if cached is not None:
        cached['cached'] = True
        return cached

    search_name = parameters.search_name(name, query)
    items, citations = model.search(provider, search_name, query, quantity, credentials)
    expected = parameters.parameters(query)
    candidates = provider.offers(name, items)
    deadline = time.monotonic() + min(config.timeout(), 10)
    offers = []
    manual = []
    for offer in cards.check(provider, candidates, quantity, deadline):
        if not parameters.compatible(expected, offer['title']):
            continue
        # If neither the search metadata nor a live page backs the URL,
        # show only the part name for a manual search.
        if not offer['verified'] and offer['url'] not in citations:
            manual.append(offer['title'])
            continue
        offers.append(offer)

    offers = cards.shortlist(offers)
    best = next((o for o in offers if o['match'] == 'exact'
                 and o['status'] not in ('order', 'short')), None)
    result = {
        'store': store,
        'offers': offers,
        'manual_titles': manual,
        'recommended': None,
        'match': best['match'] if best else 'unknown',
        'reason': best['info'] if best else '',
        'cached': False,
    }
    if best:
        field = 'recommended' if best['status'] == 'in_stock' else 'suggested'
        result[field] = best['url']
    _cache_set(key, result)
    return result


def verify(credentials):
    with quota.count_attempts():
        return model.verify(credentials)
