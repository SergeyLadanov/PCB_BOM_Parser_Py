"""DKO Electronshik adapter."""
import re

from .base import (
    UNAVAILABLE, Provider, availability_schema, best_warehouse, is_challenge,
    is_hidden, is_visible, parse_html, price_of, stock_count, text_of,
)


# Browsers resolve both literal and percent-encoded dot segments before navigation.
_SEGMENT = r'(?!(?:\.|%2[eE]){1,2}(?:/|$))[^/?#\\\s]+'
_ORDER = re.compile(r'под заказ|предзаказ', re.I)


def _visible_rows(offers):
    if not is_visible(offers):
        return []
    # Remove hidden cells and nested text before reading quantities.
    for tag in offers.find_all(is_hidden):
        tag.extract()
    return offers.select(
        'tr:not(.table-header, thead tr):has(td):has(.offer-header-avail, .offer-header-dt)'
    )


def _warehouse(row, schema, state):
    text = text_of(row, None)
    if UNAVAILABLE.search(text):
        return None
    available = stock_count(row.select_one('.offer-header-avail')) if row else None
    if available == 0:
        return None
    term = text_of(row.select_one('.offer-header-dt'), 80) if row else ''
    delivery = term if term and term not in ('—', '-', '–') else None
    if schema in ('PreOrder', 'BackOrder') or _ORDER.search(state + ' ' + text):
        status = 'order'
        stock = 'Предзаказ' if schema == 'PreOrder' else 'Под заказ'
        if _ORDER.fullmatch(term):
            stock, delivery = term, None
    elif available:
        status, stock = 'in_stock', f'В наличии {available} шт.'
    else:
        status, stock = 'unknown', None
    return {'status': status, 'stock': stock, 'available': available, 'delivery': delivery}


class ElectronshikProvider(Provider):
    store = 'dko_electronshik'
    site = 'electronshik.ru'
    product = re.compile(
        rf'https://(?:www\.)?electronshik\.ru/(item/{_SEGMENT}/{_SEGMENT})/?'
    )

    def parse_card(self, html, quantity=1):
        doc = parse_html(html)
        if is_challenge(doc):
            return {'status': 'unchecked'}
        heading = doc.select_one('h1.item-page_name') or doc.select_one('h1')
        title = text_of(heading)
        if not title:
            return None
        state = text_of(doc.select_one('.item-page-top-block h2'), 120)
        if UNAVAILABLE.search(state):
            return None
        schema = availability_schema(doc)
        if schema in ('OutOfStock', 'Discontinued', 'SoldOut'):
            return None
        # The store may send only a hidden SEO row while warehouses load.
        # Keep the product for manual review, but never use that row's stock.
        offers = doc.select_one('#offers')
        evidence = offers and offers.select_one(
            '.offer-header-avail, .offer-header-dt, .storage_search'
        )
        if not schema and not evidence:
            return None
        rows = _visible_rows(offers) or [None]
        best = best_warehouse((_warehouse(row, schema, state) for row in rows), quantity)
        if not best:
            return None
        return {
            'title': title,
            **best,
            'min_lot': None,
            'step': None,
            'price': price_of(doc.select_one('meta[itemprop="price"]')),
        }


provider = ElectronshikProvider()
