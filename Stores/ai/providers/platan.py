"""Platan adapter."""
import re

from .base import (
    DELIVERY_PERIOD, UNAVAILABLE, Provider, availability_schema, is_challenge,
    number_of, parse_html, price_of, text_of,
)


_TIER = re.compile(
    r'\bот\s+(\d{1,12}(?: \d{3})*)\s*[-–—]\s*'
    r'(\d+(?: \d{3})*(?:[.,]\d+)?)\s*(?:руб|₽)', re.I
)
_DELIVERY = re.compile(
    r'\b(?:Поставка|Сроки?(?: поставки)?)\s*:\s*'
    r'(?P<term>(?:(?:от|до|через) )?'
    rf'(?:{DELIVERY_PERIOD}|'
    r'\d{1,2} (?:января|февраля|марта|апреля|мая|июня|июля|августа|'
    r'сентября|октября|ноября|декабря)(?: \d{4})?\b|'
    r'\d{1,2}\.\d{1,2}(?:\.\d{2,4})?\b|сегодня|завтра|под заказ))',
    re.I,
)


def _unit_price(text, quantity):
    # Platan lists tiers in descending order. The meta price is the lowest
    # advertised price, which may require a much larger order.
    tiers = {}
    for threshold, price in _TIER.findall(text):
        digits = threshold.replace(' ', '')
        if len(digits) <= 12 and int(digits) <= quantity:
            tiers[int(digits)] = float(price.replace(' ', '').replace(',', '.'))
    return tiers[max(tiers)] if tiers else None


class PlatanProvider(Provider):
    store = 'platan'
    site = 'platan.ru'
    product = re.compile(
        r'https://(?:www\.)?platan\.ru/(cgi-bin/qwery\.pl/id=(?:ps)?[1-9][0-9]*)/?'
    )

    def parse_card(self, html, quantity=1):
        doc = parse_html(html)
        if is_challenge(doc):
            return {'status': 'unchecked'}
        heading = doc.select_one('h1[itemprop="name"]') or doc.select_one('h1')
        title = text_of(heading)
        if not title or UNAVAILABLE.search(title):
            return None
        main = doc.select_one('[itemprop="offers"]') or doc
        text = ' '.join(main.get_text(' ', strip=True).split())
        if UNAVAILABLE.search(text) or re.search(r'не найден', text, re.I):
            return None
        schema = availability_schema(main)
        if schema in ('OutOfStock', 'Discontinued', 'SoldOut'):
            return None
        available = None
        preorder = schema == 'PreOrder' or re.search(r'предзаказ', text, re.I)
        if preorder or schema == 'BackOrder' or re.search(r'под заказ', text, re.I):
            status = 'order'
            stock = 'Предзаказ' if preorder else 'Под заказ'
        elif schema == 'InStock':
            status = 'in_stock'
            amount = re.search(r'(?:Остаток|Наличие)\s*:\s*(\d+(?: \d{3})*)\s*шт', text, re.I)
            if amount:
                digits = amount[1].replace(' ', '')
                if len(digits) <= 12:
                    available = int(digits)
            if available == 0:
                return None
            stock = f'В наличии {available} шт.' if available else None
        else:
            return None
        term = _DELIVERY.search(text)
        delivery = term['term'] if term else None
        if status == 'order' and delivery and delivery.lower() == 'под заказ':
            delivery = None
        minimum = number_of(main.select_one('input[name="min"]') or main.select_one(
            'input[name="minzakaz"]'
        ))
        price = _unit_price(text, max(quantity, minimum or 1))
        price_from = price is None
        if price_from:
            price = price_of(main.select_one('meta[itemprop="price"]'))
        return {
            'title': title,
            'status': status,
            'stock': stock,
            'available': available,
            'delivery': delivery,
            'min_lot': minimum,
            'step': None,
            'price': price,
            'price_from': price_from and price is not None,
        }


provider = PlatanProvider()
