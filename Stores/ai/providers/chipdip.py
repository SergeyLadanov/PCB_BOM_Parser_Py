"""Chip i Dip adapter."""
import re

from bs4 import BeautifulSoup

from .base import Provider


class ChipdipProvider(Provider):
    store = 'chipdip'
    site = 'chipdip.ru'
    search_site = 'www.chipdip.ru'
    product = re.compile(r'https://(?:www\.)?chipdip\.ru/(product0?/[\w+-][\w+.-]*)/*')

    def parse_card(self, html):
        if isinstance(html, bytes):
            try:
                html = html.decode('utf-8')
            except UnicodeDecodeError:
                html = html.decode('cp1251', errors='replace')
        soup = BeautifulSoup(html, 'html.parser')
        if soup.select_one('form[action*="captcha"], #captcha') or (
            soup.title and re.search(r'доступ ограничен|access denied|проверка браузера',
                                     soup.title.get_text(), re.I)
        ):
            return {'status': 'unchecked'}
        heading = soup.select_one('#content_main h1, h1[itemprop="name"]')
        ordering = soup.select_one('#ordering')
        if not heading or not ordering:
            return None
        title = heading.get_text(' ', strip=True)[:250]
        text = ' '.join(ordering.stripped_strings)
        if not title or not text or re.search(
            r'не найден|страница удалена|ошибка 404', title, re.I
        ):
            return None
        field = ordering.select_one('input.ordering__value_quantity')

        def number(attr):
            value = field.get(attr, '') if field else ''
            return int(value) if re.fullmatch(r'[1-9]\d{0,8}', value) else None

        tag = ordering.select_one('[itemprop="availability"]')
        state = (tag.get('href') or tag.get('content') or '').split('/')[-1] if tag else ''
        if state in ('OutOfStock', 'Discontinued', 'SoldOut') or re.search(
            r'нет в наличии|нет на складе|отсутствует|снят[ао]? с (?:продажи|производства)'
            r'|распродан|закончился|недоступен|не поставляется|наличие\s*:\s*нет'
            r'|(?:в наличии|на складе|наличие)\s*[:–-]?\s*0\b',
            title + ' ' + text, re.I
        ):
            return None
        amount = re.search(
            r'(?:в наличии|на складе|наличие)\s*[:–-]?\s*(\d+(?:\s\d{3})*)\s*шт'
            r'|(\d+(?:\s\d{3})*)\s*шт\.?\s*(?:в наличии|на складе)', text, re.I
        )
        count = None
        if amount:
            digits = ''.join((amount[1] or amount[2]).split())
            if len(digits) <= 12:
                count = int(digits)
        if count == 0:
            return None
        status = 'unknown'
        stock = None
        if count:
            status, stock = 'in_stock', f'В наличии {count} шт.'
        elif state in ('BackOrder', 'PreOrder') or re.search(r'под заказ|предзаказ', text, re.I):
            status, stock = 'order', 'Под заказ'
        elif state == 'InStock' or re.search(r'\bв наличии\b(?!\s*:?\s*0\b)', text, re.I):
            status, stock = 'in_stock', 'В наличии'
        delivery = re.search(r'\b\d{1,3}(?:\s*[-–]\s*\d{1,3})?\s+(?:рабочих )?(?:день|дня|дней)\b', text, re.I)
        price = ordering.select_one('[itemprop="price"]')
        raw = price.get('content', '').replace(',', '.') if price else ''
        return {
            'title': title, 'status': status, 'stock': stock, 'available': count,
            'delivery': delivery[0] if delivery else None,
            'min_lot': number('data-min'), 'step': number('data-step'),
            'price': float(raw) if re.fullmatch(r'\d{1,12}(?:\.\d+)?', raw) else None,
        }


provider = ChipdipProvider()
