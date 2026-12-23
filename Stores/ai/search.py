"""Yandex Search API v2 client."""
import base64
from xml.etree import ElementTree

from . import transport
from .errors import LookupError


def search(query, site, credentials, timeout=20):
    """Search ``site`` for ``query`` and return raw result documents."""
    data = transport.post(transport.SEARCH_URL, {
        'folderId': credentials.folder_id,
        'query': {
            'searchType': 'SEARCH_TYPE_RU',
            'queryText': '{} site:{}'.format(query, site),
            'fixTypoMode': 'FIX_TYPO_MODE_OFF',
        },
        'groupSpec': {'groupMode': 'GROUP_MODE_FLAT', 'groupsOnPage': '30'},
        'responseFormat': 'FORMAT_XML',
    }, credentials, timeout=timeout)

    try:
        root = ElementTree.fromstring(base64.b64decode(data['rawData'], validate=True))
    except (ValueError, KeyError, TypeError, ElementTree.ParseError) as exc:
        raise LookupError('Некорректный ответ Yandex Search API.') from exc

    error = root.find('.//error')
    if error is not None and error.get('code') != '15':
        raise LookupError('Yandex Search API не смог выполнить запрос.')

    return [
        {
            'url': doc.findtext('url', ''),
            'title': ''.join(doc.find('title').itertext()),
            'info': ' '.join(''.join(p.itertext()) for p in doc.iter('passage')),
        }
        for doc in root.iter('doc') if doc.find('title') is not None
    ]
