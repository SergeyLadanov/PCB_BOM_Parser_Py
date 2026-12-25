"""Promelec adapter."""
import re

from .base import Provider, is_challenge, number_of, parse_html, price_of, text_of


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

    def parse_card(self, html):
        doc = parse_html(html)
        if is_challenge(doc):
            return {'status': 'unchecked'}
        heading = doc.select_one('h1')
        title = text_of(heading)
        if not title or re.search(r'не найден|не поставляется|снят[ао]? с производства',
                                  title, re.I):
            return None
        row = None
        for item in doc.select('ul.table-popup-list li.table-popup-list__item'):
            if item.select_one('.table-list__item_title'):
                continue
            if item.select_one('.col-table_4 .table-list__counter'):
                row = item
                break
        if row is None:
            return None
        term = text_of(row.select_one('.col-table_3 .table-list__counter'), 80)
        stock = row.select_one('.col-table_4 .table-list__counter')
        available = number_of(stock)
        if re.search(r'\bв наличии\b', term, re.I) and not re.search(
            r'\bнет\b', term, re.I
        ):
            status = 'in_stock'
        elif re.search(r'\d+\s*(?:дн|недел)|под заказ|предзаказ', term, re.I):
            status = 'order'
        else:
            status = 'unknown'
        minimum = row.select_one('.jsMinAmount') or row.select_one('.col-table_6')
        return {
            'title': title,
            'status': status,
            'stock': f'В наличии {available} шт.' if available and status == 'in_stock' else None,
            'available': available,
            'delivery': term if status == 'order' else None,
            'min_lot': number_of(minimum),
            'step': None,
            'price': price_of(row.select_one('.table-list__total-price')),
        }


provider = PromelecProvider()
