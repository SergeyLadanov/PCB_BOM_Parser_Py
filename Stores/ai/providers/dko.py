"""DKO Electronshik adapter."""
import re

from .base import Provider, is_challenge, number_of, parse_html, price_of, text_of


class ElectronshikProvider(Provider):
    store = 'dko_electronshik'
    site = 'electronshik.ru'
    product = re.compile(
        r'https://(?:www\.)?electronshik\.ru/(item/[^/?#\s]+/[^/?#\s]+)/?'
    )

    def parse_card(self, html):
        doc = parse_html(html)
        if is_challenge(doc):
            return {'status': 'unchecked'}
        heading = doc.select_one('h1.item-page_name') or doc.select_one('h1')
        title = text_of(heading)
        if not title:
            return None
        state = text_of(doc.select_one('.item-page-top-block h2'), 120)
        if re.search(r'не поставляется|нет в наличии|снят[ао]? с производства',
                     state, re.I):
            return None
        availability = doc.select_one('link[itemprop="availability"]')
        href = (availability.get('href') or '') if availability else ''
        if 'OutOfStock' in href or 'Discontinued' in href:
            return None
        # The first row may be a header or a hidden SEO duplicate; pick the
        # first row that actually carries availability or delivery fields.
        row = next(
            (
                item
                for item in doc.select('#offers tr')
                if item.select_one('.offer-header-avail, .offer-header-dt')
            ),
            None,
        )
        if not href and row is None:
            # No structured availability and no offer row: a dead card.
            return None
        available = number_of(row.select_one('.offer-header-avail')) if row else None
        delivery = None
        if row:
            term = text_of(row.select_one('.offer-header-dt'), 80)
            if term and term not in ('—', '-', '–'):
                delivery = term
        return {
            'title': title,
            'status': 'in_stock' if available else 'unknown',
            'stock': f'В наличии {available} шт.' if available else None,
            'available': available,
            'delivery': delivery,
            'min_lot': None,
            'step': None,
            'price': price_of(doc.select_one('meta[itemprop="price"]')),
        }


provider = ElectronshikProvider()
