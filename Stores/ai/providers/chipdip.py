"""Chip i Dip adapter."""
from itertools import chain, groupby
import re

from .base import (
    UNAVAILABLE, Provider, availability_schema, is_challenge, is_hidden, is_visible,
    parse_html, price_of, text_of,
)


_LABEL = r'\b(?:в наличии|на складе|наличие|остаток|доступное количество|доступно)\b'
_LABEL_PREFIX = rf'{_LABEL}\s*(?:[:–—-]\s*)?(?:\(\s*)?'
_UNITS = r'шт(?:ук[аи]?)?\b'
_NUMBER = r'[0-9]{1,12}(?: [0-9]{3}){0,3}'
_LABELED_COUNT = rf'{_LABEL_PREFIX}({_NUMBER})\s*{_UNITS}'
_AMOUNT = re.compile(
    rf'{_LABELED_COUNT}'
    r'(?!\.?(?:\s*\))?\s*(?:в|на|/)\s*(?:упак|уп\b|пачк|катушк|лент|короб))', re.I
)
# Only accept a leading count in a standalone phrase. A preceding price tier
# or pack size can otherwise be mistaken for the next block's stock.
_START = r'(?:^|[;|.!?]\s+)'
_LEADING_AMOUNT = re.compile(
    rf'{_START}({_NUMBER})\s*{_UNITS}\.?\s*(?:в наличии|на складе|доступно)\b'
    r'(?!\s*:?\s*(?:уточн|неизвест))', re.I
)
_BOUND = rf'(?:до|от|(?:не\s+)?(?:менее|более|меньше|больше)|около|[<>≤≥≈~]|{_NUMBER}\s*[-–—])\s*{_NUMBER}'
_BOUNDED_STOCK = re.compile(
    rf'{_LABEL_PREFIX}{_BOUND}|{_START}{_BOUND}\s*{_UNITS}\.?\s*{_LABEL}', re.I
)
_ORDER = re.compile(
    r'под заказ|предзаказ|\bбуд(?:ет|ут)\s+(?:в наличии|доступн[оы]|на складе)\b'
    rf'|(?:{_LABEL}|{_LABELED_COUNT}\.?(?:\s*\))?)\s+через\b', re.I
)
_PRODUCT = re.compile(r'(?:^|/)Product/?$', re.I)


def _ordering(heading):
    product = heading.find_parent(itemtype=_PRODUCT)
    # Without a Product scope, only accept an unambiguous sibling of the heading.
    scope = product or heading.parent
    for attrs in ({'id': 'ordering'}, {'itemprop': 'offers'}):
        candidates = [
            tag for tag in scope.find_all(attrs=attrs, recursive=product is not None)
            if tag.find_parent(itemtype=_PRODUCT) is product and is_visible(tag)
        ]
        if candidates:
            return candidates[0] if len(candidates) == 1 else None
    return None


def _stock_blocks(ordering):
    # Keep inline formatting inside the count but separate adjacent blocks.
    def block_id(node):
        return id(node.find_parent(['div', 'p', 'li', 'tr', 'td', 'th', 'section', 'dt', 'dd',
                                    'article', 'aside', 'header', 'footer', 'h2', 'h3', 'h4']))

    for line_break in ordering.find_all('br'):
        line_break.replace_with('|')
    for _, nodes in groupby(ordering.strings, key=block_id):
        yield ' '.join(' '.join(nodes).split())


def _amount(blocks, inventory=(), full_text=''):
    counts = set()
    for tag in inventory:
        value = tag.select_one('[itemprop="value"]') or tag
        raw = value.get('content') or text_of(value)
        if re.fullmatch(r'[0-9]{1,12}', raw):
            counts.add(int(raw))
    if 0 in counts:
        return 0
    # Joined blocks can contradict metadata, but cannot establish stock alone.
    if counts:
        blocks = chain(blocks, (full_text,))
    for block in blocks:
        # A label can precede a line break, but a price tier before one
        # must not become a leading stock count on the next line.
        text = ' '.join(block.replace('|', ' ').split())
        if _BOUNDED_STOCK.search(text):
            return None
        for match in _AMOUNT.findall(text) + _LEADING_AMOUNT.findall(block):
            digits = match.replace(' ', '')
            if len(digits) <= 12:
                counts.add(int(digits))
    return counts.pop() if len(counts) == 1 else None


class ChipdipProvider(Provider):
    store = 'chipdip'
    site = 'chipdip.ru'
    search_hint = (
        ' В начале info скопируй точный остаток из источника в виде «В наличии N шт.», '
        'только если он явно указан для этой карточки. Не подставляй quantity, тираж, '
        'минимальную партию, порог цены, упаковку, оценку или предел вместо остатка.'
    )
    product = re.compile(r'https://(?:www\.)?chipdip\.ru/(product0?/[\w+-][\w+.-]*)/*')

    def search_stock(self, snippet):
        if _ORDER.search(snippet) or UNAVAILABLE.search(snippet):
            return None
        count = _amount([snippet])
        if count:
            return f'В наличии {count} шт. (поиск)'
        return super().search_stock(snippet)

    def parse_card(self, html, quantity=1):
        soup = parse_html(html)
        if is_challenge(soup):
            return {'status': 'unchecked'}
        heading = soup.select_one('#content_main h1, h1[itemprop="name"]') or soup.select_one('h1')
        if not heading:
            return None
        ordering = _ordering(heading)
        if not is_visible(ordering):
            return None
        title = text_of(heading)
        for related in ordering.find_all(itemtype=_PRODUCT):
            related.extract()
        # A hidden quantity control can still define the order minimum and step.
        controls = ordering.select('input.ordering__value_quantity')
        field = next(
            (tag for tag in controls if tag.get('type', '').lower() != 'hidden' and is_visible(tag)),
            controls[0] if controls else None,
        )
        for hidden in ordering.find_all(is_hidden):
            hidden.extract()
        text = text_of(ordering, None)
        state = availability_schema(ordering)
        inventory = ordering.select('[itemprop="inventoryLevel"]')
        if not title or not (text or state or inventory) or re.search(
            r'не найден|страница удалена|ошибка 404', title, re.I
        ):
            return None

        def number(attr):
            value = (field.get('data-' + attr) or field.get(attr) or '') if field else ''
            return int(value) if re.fullmatch(r'[1-9]\d{0,8}', value) else None

        details = title + ' ' + text
        if (state in ('OutOfStock', 'Discontinued', 'SoldOut') or UNAVAILABLE.search(details)
                or re.search(r'снят[ао]? с продажи|закончился|недоступен', details, re.I)):
            return None
        count = _amount(_stock_blocks(ordering), inventory, text)
        if count == 0:
            return None
        status = 'unknown'
        stock = None
        if state in ('BackOrder', 'PreOrder') or _ORDER.search(text):
            status, stock, count = 'order', 'Под заказ', None
        elif count:
            status, stock = 'in_stock', f'В наличии {count} шт.'
        elif state == 'InStock' or re.search(r'\bв наличии\b(?!\s*:?\s*0\b)', text, re.I):
            status, stock = 'in_stock', 'В наличии'
        delivery = re.search(r'\b\d{1,3}(?:\s*[-–]\s*\d{1,3})?\s+(?:рабочих )?(?:день|дня|дней)\b', text, re.I)
        price = ordering.select_one('[itemprop="price"]')
        return {
            'title': title, 'status': status, 'stock': stock, 'available': count,
            'delivery': delivery[0] if delivery else None,
            'min_lot': number('min'), 'step': number('step'),
            'price': price_of(price),
        }


provider = ChipdipProvider()
