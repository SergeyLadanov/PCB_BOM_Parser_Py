"""Orchestration: cache, daily limits, search, filtering and recommendation."""
import copy
from collections import OrderedDict
import hashlib
import threading
import time

from . import cards, config, model, parameters, quota, registry
from .errors import AnswerError, LookupError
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
    expected = parameters.parameters(query)
    direct = provider.direct_term(name, catalog_term) if provider.query_prompt else None
    terms = provider.passive_terms(name, expected) if search_name == query else []
    checked = []
    if provider.query_prompt:
        if direct:
            items = [{'title': direct}]
        else:
            items, _ = model.search(provider, search_name, query, quantity, credentials)
        candidates = [c for c in provider.offers(name, items)
                      if parameters.compatible(expected, c['title'])]
        deadline = time.monotonic() + min(config.timeout(), 25)
        checked = provider.resolve(name, candidates, deadline, quantity)
    elif terms:
        deadline = time.monotonic() + min(config.timeout(), 10)
        checked = provider.find_passives(terms, expected, quantity, deadline)

    offers = cards.shortlist(o for o in checked if parameters.compatible(expected, o['title']))
    assessment_failed = False
    assessment_reason = ''
    if offers:
        try:
            assessment_reason = model.assess_catalog(provider, search_name, query, offers, credentials)
        except LookupError as error:
            if error.status != 502:
                raise
            assessment_failed = True

    manual = []
    web_search_failed = False
    if not provider.query_prompt and not assessment_failed and not any(o['match'] == 'exact' for o in offers):
        try:
            # Preserve catalog cards and allow a retry if the follow-up answer is malformed.
            items, citations = model.search(provider, search_name, query, quantity, credentials,
                                           allow_manual_links=not offers)
        except AnswerError:
            if not offers:
                raise
            web_search_failed = True
            items, citations = [], set()
        # Keep rejected catalog cards available for manual review only.
        rejected = {o['url'] for o in offers}
        candidates = [c for c in provider.offers(name, items) if c['url'] not in rejected]
        deadline = time.monotonic() + min(config.timeout(), 10)
        web = []
        for offer in cards.check(provider, candidates, quantity, deadline):
            if (not parameters.compatible(expected, offer['title'])
                    or not parameters.compatible(expected, offer.get('description', ''))):
                continue
            if not offer['verified'] and offer['url'] not in citations:
                manual.append(offer['title'])
                continue
            web.append(offer)
        if web:
            offers = cards.shortlist(web + offers)[:3]
            assessment_reason = ''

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
    if terms and not offers:
        result['catalog_search'] = ' '.join(terms[0].split()[:2])
    if best:
        enough = (best['verified'] and best['status'] == 'in_stock'
                  and best.get('available') is not None and not best.get('aggregate'))
        field = 'recommended' if enough else 'suggested'
        result[field] = best['url']
    if assessment_failed:
        result['assessment_failed'] = True
        result['reason'] = 'Не удалось получить оценку ИИ. Можно повторить поиск.'
    elif web_search_failed:
        result['web_search_failed'] = True
    else:
        _cache_set(key, result)
    return result


def verify(credentials):
    with quota.count_attempts():
        return model.verify(credentials)
