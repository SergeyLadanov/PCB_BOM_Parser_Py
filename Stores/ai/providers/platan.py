"""Platan adapter."""
import re

from .base import Provider, is_challenge, number_of, parse_html, price_of, text_of


class PlatanProvider(Provider):
    store = 'platan'
    site = 'platan.ru'
    product = re.compile(
        r'https://(?:www\.)?platan\.ru/(cgi-bin/qwery\.pl/id=[1-9]\d*)/?'
    )

    def parse_card(self, html):
        doc = parse_html(html)
        if is_challenge(doc):
            return {'status': 'unchecked'}
        heading = doc.select_one('h1[itemprop="name"]') or doc.select_one('h1')
        title = text_of(heading)
        if not title:
            return None
        main = doc.select_one('[itemprop="offers"]') or doc
        text = ' '.join(main.get_text(' ', strip=True).split())
        if re.search(
            r'не найден|не поставляется|снят[ао]? с производства|нет в наличии',
            text, re.I
        ):
            return None
        availability = main.select_one('link[itemprop="availability"]')
        href = (availability.get('href') or '') if availability else ''
        if 'Discontinued' in href:
            return None
        if 'InStock' in href:
            status = 'in_stock'
        elif re.search(r'под заказ|предзаказ', text, re.I):
            status = 'order'
        else:
            return None
        amount = re.search(
            r'(?:Остаток|Наличие)\s*:\s*([\d\s]+)\s*шт', text, re.I
        )
        available = None
        if amount:
            digits = ''.join(amount[1].split())
            if digits and len(digits) <= 12:
                available = int(digits)
        term = re.search(r'(?:Поставка|Срок[а-я]*)\s*:\s*([^()]{1,60})', text, re.I)
        delivery = term[1].strip() if term else None
        minimum = main.select_one('input[name="min"]') or main.select_one(
            'input[name="minzakaz"]'
        )
        return {
            'title': title,
            'status': status,
            'stock': f'В наличии {available} шт.' if available else None,
            'available': available,
            'delivery': delivery,
            'min_lot': number_of(minimum),
            'step': None,
            'price': price_of(main.select_one('meta[itemprop="price"]')),
        }


provider = PlatanProvider()
