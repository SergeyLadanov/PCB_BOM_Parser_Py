"""Orchestration: cache, daily limits, search, filtering and recommendation."""
import copy
from collections import OrderedDict
import hashlib
import json
import threading
import time

from . import cards, config, model, parameters, quota, registry, search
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


def lookup(store, name, query, items=None, credentials=None, quantity=1, refresh=False):
    with quota.count_attempts() as calls:
        result = _lookup(store, name, query, items, credentials, quantity, refresh)
        result['api_calls'] = calls()
        return result


def _find_offers(provider, name, query, credentials, quantity):
    expected = parameters.parameters(query)
    deadline = None
    seen = set()
    offers = []
    for term in dict.fromkeys((query, name)):
        items = search.search(
            term, provider.search_site or provider.site, credentials, config.timeout()
        )
        if deadline is None:
            deadline = time.monotonic() + min(config.timeout(), 10)
        batch = [o for o in provider.offers(name, items) if o['url'] not in seen]
        seen.update(o['url'] for o in batch)
        checked = cards.check(provider, batch, quantity, deadline)
        offers.extend(o for o in checked if parameters.compatible(expected, o['title']))
        if any(o['status'] not in ('order', 'short') for o in offers):
            break
    return cards.shortlist(offers)


def _lookup(store, name, query, items, credentials, quantity, refresh):
    store = (store or config.DEFAULT_STORE).strip().lower()
    if not config.enabled():
        raise LookupError('ИИ-подбор отключён на сервере.', 503)
    provider = registry.get(store)
    if not registry.is_enabled(store):
        raise LookupError('Магазин отключён в настройках.', 400)

    key = (_cache_key(store, name, query, items, credentials), quantity)
    cached = None if refresh else _cache_get(key)
    if cached is not None:
        cached['cached'] = True
        return cached

    from_search = items is None
    if from_search:
        if credentials is None:
            raise LookupError('Укажите API-ключ и каталог AI Studio.', 401)
        offers = _find_offers(provider, name, query, credentials, quantity)
    else:
        # Legacy callers may submit their own offers. Never fetch client URLs.
        offers = provider.offers(name, items)

    result = {
        'store': store,
        'offers': offers,
        'recommended': None,
        'match': 'unknown',
        'reason': '',
        'cached': False,
        'warning': None,
    }

    candidates = offers
    if from_search:
        in_stock = [o for o in offers if o['status'] == 'in_stock']
        candidates = [o for o in in_stock if o['available'] is not None] or in_stock
        if not candidates:
            candidates = [o for o in offers if o['status'] in ('unchecked', 'unknown')]
    if candidates and credentials is not None:
        try:
            choice = model.recommend(
                name, query, candidates, credentials, config.timeout()
            )
        except LookupError as exc:
            result['warning'] = str(exc)
        else:
            result['match'] = choice['match']
            result['reason'] = choice['reason']
            if choice['id'] and choice['match'] == 'exact':
                chosen = candidates[choice['id'] - 1]
                if not from_search or chosen['status'] == 'in_stock':
                    result['recommended'] = chosen['url']
                else:
                    result['suggested'] = chosen['url']

    if result['warning'] is None:
        _cache_set(key, result)
    return copy.deepcopy(result)


def verify(credentials):
    with quota.count_attempts():
        return model.verify(credentials, config.timeout())
