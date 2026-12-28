"""Promelec adapter."""
import re

from .base import (
    DELIVERY_RE, UNAVAILABLE, Provider, best_warehouse, is_challenge, is_visible,
    number_of, parse_html, price_of, stock_count, text_of,
)


_ORDER = re.compile(r'под заказ|предзаказ|\bбудет в наличии\b|\bв наличии через\b', re.I)


def _unit_price(row, quantity):
    # Thresholds and prices occupy separate columns and share an index.
    tiers = row.select('[data-min-qty][data-index]')
    if not tiers:
        return price_of(row.select_one('.table-list__total-price'))
    prices = {tag['data-index-price']: tag for tag in row.select('[data-index-price]')}
    best = 0
    price = None
    for tier in tiers:
        threshold = tier['data-min-qty']
        if re.fullmatch(r'\d{1,12}', threshold) and best < int(threshold) <= quantity:
            best = int(threshold)
            price = price_of(prices.get(tier['data-index']))
    return price


def _warehouse(row, quantity):
    if ('table-list__item_title' in row.get('class', [])
            or row.select_one('.table-list__item_title')):
        return None
    term = text_of(row.select_one('.col-table_3 .table-list__counter'), 80)
    stock = row.select_one('.col-table_4 .table-list__counter')
    # Checking the stock cell also excludes hidden rows and warehouse lists.
    if not is_visible(stock) or re.search(r'\bнет\b', term, re.I):
        return None
    if UNAVAILABLE.search(term + ' ' + text_of(stock)):
        return None
    available = stock_count(stock)
    if available == 0:
        return None
    if _ORDER.search(term):
        status = 'order'
    elif available is not None and re.search(r'\bв наличии\b', term, re.I):
        status = 'in_stock'
    elif DELIVERY_RE.search(term):
        status = 'order'
    else:
        status = 'unknown'
    minimum = number_of(row.select_one('.jsMinAmount') or row.select_one('.col-table_6'))
    return {
        'status': status,
        'stock': f'В наличии {available} шт.' if available and status == 'in_stock' else None,
        'available': available,
        'delivery': term if status == 'order' else None,
        'min_lot': minimum,
        'step': None,
        'price': _unit_price(row, max(quantity, minimum or 1)),
    }


class PromelecProvider(Provider):
    store = 'promelec'
    site = 'promelec.ru'
    product = re.compile(r'https://(?:www\.)?promelec\.ru/(product/[1-9]\d*)/?')

    def normalize_url(self, raw):
        if not isinstance(raw, str):
            return None
        match = self.product.fullmatch(raw.split('?')[0].split('#')[0])
        if not match:
            return None
        return 'https://www.promelec.ru/{}/'.format(match[1])

    def parse_card(self, html, quantity=1):
        doc = parse_html(html)
        if is_challenge(doc):
            return {'status': 'unchecked'}
        heading = doc.select_one('h1')
        title = text_of(heading)
        if not title or re.search(r'не найден|не поставляется|снят[ао]? с производства',
                                  title, re.I):
            return None
        rows = doc.select('ul.table-popup-list li.table-popup-list__item')
        offers = (_warehouse(row, quantity) for row in rows)
        best = best_warehouse(offers, quantity)
        return {'title': title, **best} if best else None


provider = PromelecProvider()
