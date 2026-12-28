"""DKO Electronshik adapter."""
import re
import time
from urllib.parse import urlencode

from .. import cards, parameters
from .base import (
    UNAVAILABLE, Provider, availability_schema, best_warehouse, is_challenge,
    is_hidden, is_visible, parse_html, price_of, stock_count, text_of,
)


# Browsers resolve both literal and percent-encoded dot segments before navigation.
_SEGMENT = r'(?!(?:\.|%2[eE]){1,2}(?:/|$))[^/?#\\\s]+'
_ORDER = re.compile(r'под заказ|предзаказ', re.I)


def _decimal(value):
    return format(value.normalize(), 'f')


def _search_terms(expected):
    """Use the shop's abbreviations, then broaden only the search, not the checks."""
    if 'package' not in expected or any(len(values) != 1 for values in expected.values()):
        return []
    fields = {k: next(iter(v)) for k, v in expected.items()}
    package = fields['package']
    suffix = []
    if 'resistance' in fields:
        ohms = fields['resistance']
        factor, unit = (1000000, 'M') if ohms >= 1000000 else (1000, 'K') if ohms >= 1000 else (1, 'R')
        number = _decimal(ohms / factor)
        value = number.replace('.', unit) if '.' in number else number + unit
        alternate = number + unit
    elif 'capacitance' in fields:
        pf = fields['capacitance']
        value = _decimal(pf / 1000000) + 'uF' if pf >= 10000 else _decimal(pf) + 'pF'
        alternate = _decimal(pf / 1000) + 'nF'
        if 'voltage' in fields:
            suffix.append(_decimal(fields['voltage']) + 'V')
        if 'dielectric' in fields:
            suffix.append(fields['dielectric'].replace('C0G', 'NP0'))
    else:
        return []
    if 'tolerance' in fields:
        suffix.append(_decimal(fields['tolerance']) + '%')
    return list(dict.fromkeys([' '.join([package, value, *suffix]),
                               f'{package} {value}', f'{package} {alternate}']))


def _description(doc):
    for selector in ('.item-page_description', '[itemprop="description"]'):
        for tag in doc.select(selector):
            description = text_of(tag, 500) or ' '.join(tag.get('content', '').split())[:500]
            if description:
                return description
    return ''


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
    search_hint = (
        ' У Электронщика ищи /item/ по корпусу и номиналу (0603 4K7, 0603 0.1uF), '
        'затем сверяй характеристики по описанию. Неизвестное наличие или требование '
        'войти для просмотра складов не означает отсутствия товара.'
    )
    assessment_hint = (
        'У Электронщика в заголовке часто указаны только артикул и производитель. '
        'Сверяй параметры по description с пересчётом единиц, например 0.1 мкФ = 100 нФ. '
    )
    product = re.compile(
        rf'https://(?:www\.)?electronshik\.ru/(item/{_SEGMENT}/{_SEGMENT})/?'
    )

    def passive_terms(self, name, expected):
        return [] if self._mpn_token(name)[1] else _search_terms(expected)

    def find_passives(self, terms, expected, quantity, deadline):
        seen = set()
        found = []
        nominal = 'resistance' if 'resistance' in expected else 'capacitance'
        category = 'резистор' if nominal == 'resistance' else 'конденсатор'
        for term in terms:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or len(seen) >= 6:
                break
            search = 'https://www.electronshik.ru/search?' + urlencode({'query': term})
            html = cards.fetch_html(self.site, search, min(3, remaining))
            if html is None:
                break
            doc = parse_html(html)
            if is_challenge(doc):
                break
            for link in doc.select('tr.product-row a.part-name[href^="/item/"]'):
                if len(seen) >= 6 or time.monotonic() >= deadline:
                    break
                row = link.find_parent('tr')
                cell = link.find_parent('td')
                kind = cell.get('data-cat', '').lower() if cell else ''
                if (kind and category not in kind) or UNAVAILABLE.search(text_of(row)):
                    continue
                url = self.normalize_url('https://www.electronshik.ru' + link['href'])
                if not url or url in seen or not parameters.compatible(expected, text_of(link)):
                    continue
                seen.add(url)
                candidates = self.offers('', [{'url': url, 'title': text_of(link)}])
                for offer in cards.check(self, candidates, quantity, deadline):
                    if not offer['verified']:
                        continue
                    details = offer['title'] + ' ' + offer['description']
                    actual = parameters.parameters(details)
                    if (not parameters.compatible(expected, offer['description'])
                            or not parameters.compatible(expected, offer['title'])
                            or actual.get(nominal) != expected[nominal]
                            or actual.get('package') != expected['package']):
                        continue
                    offer['info'] = offer['description']
                    found.append(offer)
                    if len(found) == 3:
                        return found
            if found:
                break
        return found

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
            'description': _description(doc),
            **best,
            'min_lot': None,
            'step': None,
            'price': price_of(doc.select_one('meta[itemprop="price"]')),
        }


provider = ElectronshikProvider()
