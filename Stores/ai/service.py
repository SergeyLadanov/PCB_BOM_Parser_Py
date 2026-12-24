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


def _cache_key(store, name, query, quantity, credentials, catalog_term=''):
    raw = '\0'.join(
        (
            store,
            name,
            query,
            catalog_term,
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


def lookup(store, name, query, credentials, quantity=1, refresh=False, catalog_term=''):
    with quota.count_attempts() as calls:
        result = _lookup(store, name, query, credentials, quantity, refresh, catalog_term)
        result['api_calls'] = calls()
        return result


def _lookup(store, name, query, credentials, quantity, refresh, catalog_term):
    store = (store or config.DEFAULT_STORE).strip().lower()
    if not config.enabled():
        raise LookupError('ИИ-подбор отключён на сервере.', 503)
    provider = registry.get(store)
    if not registry.is_enabled(store):
        raise LookupError('Магазин отключён в настройках.', 400)
    if credentials is None:
        raise LookupError('Укажите API-ключ и каталог AI Studio.', 401)

    key = _cache_key(store, name, query, quantity, credentials, catalog_term)
    cached = None if refresh else _cache_get(key)
    if cached is not None:
        cached['cached'] = True
        return cached

    search_name = parameters.search_name(name, query)
    direct = provider.direct_term(name, catalog_term) if provider.query_prompt else None
    if direct:
        items, citations = [{'title': direct}], set()
    else:
        items, citations = model.search(provider, search_name, query, quantity, credentials)
    expected = parameters.parameters(query)
    candidates = provider.offers(name, items)
    deadline = time.monotonic() + min(config.timeout(), 25 if provider.query_prompt else 10)
    offers = []
    manual = []
    if provider.query_prompt:
        candidates = [c for c in candidates if parameters.compatible(expected, c['title'])]
        checked = provider.resolve(name, candidates, deadline)
    else:
        checked = cards.check(provider, candidates, quantity, deadline)
    for offer in checked:
        if not parameters.compatible(expected, offer['title']):
            continue
        # If neither the search metadata nor a live page backs the URL,
        # show only the part name for a manual search.
        if not provider.query_prompt and not offer['verified'] and offer['url'] not in citations:
            manual.append(offer['title'])
            continue
        offers.append(offer)

    offers = cards.shortlist(offers)
    assessment_failed = False
    assessment_reason = ''
    if provider.query_prompt and offers:
        try:
            assessment_reason = model.assess_catalog(provider, search_name, query, offers, credentials)
        except LookupError as error:
            if error.status != 502:
                raise
            assessment_failed = True
    best = next((o for o in offers if o['match'] == 'exact'
                 and o['status'] not in ('order', 'short')), None)
    result = {
        'store': store,
        'offers': offers,
        'manual_titles': manual,
        'recommended': None,
        'match': best['match'] if best else 'unknown',
        'reason': best['info'] if best else assessment_reason,
        'cached': False,
    }
    if direct and not offers:
        result['reason'] = f'Нет точного совпадения в прайсе для «{direct}».'
    if best:
        field = 'recommended' if best['status'] == 'in_stock' else 'suggested'
        result[field] = best['url']
    if assessment_failed:
        result['assessment_failed'] = True
        result['reason'] = 'Не удалось получить оценку ИИ. Можно повторить поиск.'
    else:
        _cache_set(key, result)
    return result


def verify(credentials):
    with quota.count_attempts():
        return model.verify(credentials)
