"""Bounded public product checks. Only store adapters interpret store HTML."""
from http.client import HTTPException
import re
import time
from urllib.error import HTTPError
from urllib.request import build_opener, HTTPRedirectHandler, Request

from .providers.base import NO_STOCK


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


_opener = build_opener(NoRedirect)
_MAX_SIZE = 2_000_000
_blocked_until = {}

# Some stores answer 404 to urllib's default user agent (e.g. DKO Electronshik).
HEADERS = {
    'Accept': 'text/html',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
                  'AppleWebKit/537.36 (KHTML, like Gecko) '
                  'Chrome/126.0 Safari/537.36',
}


def fetch(provider, url, timeout):
    """None means not verified, empty bytes means a dead product link."""
    if not provider.validate_url(url):
        return None
    return fetch_html(provider.site, url, timeout)


def fetch_html(site, url, timeout):
    """Fetch a validated product URL or a provider-built catalog search."""
    if _blocked_until.get(site, 0) > time.monotonic():
        return None
    try:
        request = Request(url, headers=HEADERS)
        with _opener.open(request, timeout=timeout) as response:
            if response.status != 200 or response.headers.get_content_type() != 'text/html':
                return None
            html = response.read(_MAX_SIZE + 1)
            return html if len(html) <= _MAX_SIZE else None
    except HTTPError as exc:
        exc.close()
        if exc.code in (403, 429):
            _blocked_until[site] = time.monotonic() + 60
        if exc.code in (404, 410) or 300 <= exc.code < 400:
            return b''
    except (HTTPException, OSError, ValueError):
        pass
    return None


_UNAVAILABLE = re.compile(
    NO_STOCK + r'|снят[ао]? с (?:продажи|производства)|распродан'
    r'|товар закончился|товар не найден|страница не найдена|не поставляется'
    r'|(?:в наличии|на складе|наличие)\s*[:–-]?\s*(?:0\b|нет\b)|\b0\s*шт\.?\s*в наличии',
    re.I,
)
_PRIORITY = {'in_stock': 0, 'unknown': 1, 'unchecked': 2, 'order': 3, 'short': 4}


def check_quantity(offer, quantity):
    minimum, step = offer.get('min_lot') or 1, offer.get('step') or 1
    required = minimum + max(0, (quantity - minimum + step - 1) // step) * step
    offer['required'] = required
    if offer['available'] is not None and offer['available'] < required:
        offer['status'] = 'short'


def check(provider, offers, quantity, deadline):
    result = []
    for offer in offers:
        remaining = deadline - time.monotonic()
        html = fetch(provider, offer['url'], min(3, remaining)) if remaining > 0 else None
        fields = provider.parse_card(html, quantity) if html and html.strip() else None
        if html is None or (fields and fields.get('status') == 'unchecked'):
            # A bare source URL needs a real product title from the store.
            if not offer['title']:
                continue
            snippet = offer['title'] + ' ' + offer['info']
            if _UNAVAILABLE.search(snippet):
                continue
            offer['verified'] = False
            offer['status'] = 'unchecked'
            if fields or _blocked_until.get(provider.site, 0) > time.monotonic():
                offer['access_limited'] = True
            if re.search(r'под заказ|предзаказ', snippet, re.I):
                offer['status'] = 'order'
                offer['stock'] = 'Под заказ (поиск)'
            else:
                offer['stock'] = provider.search_stock(snippet)
        else:
            if not fields:
                continue
            token = offer['mpn']
            if token and not provider.matches_title(token, fields['title']):
                continue
            offer.update(fields)
            offer['verified'] = True
            check_quantity(offer, quantity)
        result.append(offer)
    return result


def shortlist(offers):
    def rank(item):
        stock = item['stock'] or ''
        return (
            item['match'] != 'exact',
            _PRIORITY[item['status']],
            bool(item.get('aggregate')),
            item.get('available') is None,
            'В наличии' not in stock,
        )
    return [dict(item, id=i) for i, item in enumerate(sorted(offers, key=rank), 1)]
