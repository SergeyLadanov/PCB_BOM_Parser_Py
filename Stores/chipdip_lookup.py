"""Backwards compatible facade over :mod:`Stores.ai` for Chip i Dip lookup."""
from .ai import credentials as _credentials, search as _search_api
from .ai.errors import LookupError
from .ai.model import recommend as _recommend_offer
from .ai.providers.chipdip import provider as _provider
from .ai.service import lookup as _lookup
from .ai.transport import MODEL_URL, SEARCH_URL

PRODUCT = _provider.product


def configured():
    return _credentials.resolve(None) is not None


def _offers(name, items):
    return [
        {'url': offer['url'], 'title': offer['title'], 'info': offer['info']}
        for offer in _provider.offers(name, items)
    ]


def _search(query):
    credentials = _credentials.resolve(None)
    if credentials is None:
        raise LookupError('Настройте Яндекс или установите расширение «Чип и Дип».', 401)
    return _search_api.search(
        query, _provider.search_site or _provider.site, credentials
    )


def _recommend(name, query, offers):
    credentials = _credentials.resolve(None)
    if credentials is None:
        raise LookupError('Настройте Яндекс.', 401)
    choice = _recommend_offer(name, query, offers, credentials)
    return offers[choice['id'] - 1]['url'] if choice['id'] else None


def lookup(name, query, items=None, credentials=None):
    if credentials is None:
        credentials = _credentials.resolve(None)
    if items is None and credentials is None:
        raise LookupError(
            'Настройте Яндекс или установите расширение «Чип и Дип».', 401
        )
    return _lookup(_provider.store, name, query, items, credentials)
