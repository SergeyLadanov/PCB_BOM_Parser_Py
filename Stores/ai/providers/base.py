"""Common provider checks for store offer lookup."""
import re

from bs4 import BeautifulSoup


CHALLENGE = re.compile(
    r'доступ ограничен|access denied|проверка браузера|captcha|robot check|ddos-guard', re.I
)

NO_STOCK = r'\b(?:нет|не)\s+(?:в\s+наличии|на\s+складе|в\s+продаже)\b'
UNAVAILABLE = re.compile(
    NO_STOCK + r'|не поставляется|отсутствует|распродан'
    r'|снят[ао]? с производства|(?:в наличии|на складе|наличие|остаток)\s*[:–—-]?\s*'
    r'(?:сейчас\s+)?(?:нет\b|0(?!\d|[.,]\d))',
    re.I,
)
_HIDDEN_STYLE = re.compile(r'(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b', re.I)
_STOCK_COUNT = re.compile(
    r'(?:(?:в наличии|наличие|остаток|на складе|осталось|доступно)\s*:?\s*)?'
    r'(?P<count>\d+(?: \d{3})*)(?:\s*шт\.?)?(?:\s*\(\d+\s*уп\.?\))?',
    re.I,
)

# For a range, use its upper bound when comparing delivery times.
DELIVERY_PERIOD = (
    r'(?:\d{1,4}\s*(?:[-–—]|до)\s*)?(?P<count>\d{1,4})\s*'
    r'(?:(?:рабочий|рабочих|раб\.)\s*)?'
    r'(?P<unit>день|дня|дней|дн|неделя|недели|неделю|недель|нед)\b\.?'
)
DELIVERY_RE = re.compile(DELIVERY_PERIOD, re.I)
_STATUS_PRIORITY = {'in_stock': 0, 'order': 1, 'unknown': 2}


def best_warehouse(offers, quantity):
    """Select a single warehouse that can cover the order, then prefer faster delivery."""
    def rank(offer):
        available = offer['available']
        required = max(quantity, offer.get('min_lot') or 1)
        if available is not None and available < required:
            return (2, required - available)
        delivery = DELIVERY_RE.search(offer['delivery'] or '')
        days = float('inf')
        if delivery:
            days = int(delivery['count']) * (7 if delivery['unit'].lower().startswith('нед') else 1)
        return (int(available is None), _STATUS_PRIORITY[offer['status']], days)

    return min(filter(None, offers), key=rank, default=None)


def parse_html(html):
    """Decode a store page with its usual encodings and return a DOM."""
    if isinstance(html, bytes):
        try:
            html = html.decode('utf-8')
        except UnicodeDecodeError:
            html = html.decode('cp1251', errors='replace')
    return BeautifulSoup(html, 'html.parser')


def is_challenge(doc):
    if doc.select_one('form[action*="captcha"], #captcha'):
        return True
    title = doc.title.get_text(' ', strip=True) if doc.title else ''
    return bool(CHALLENGE.search(title))


def is_hidden(tag):
    return (
        tag.has_attr('hidden') or tag.get('aria-hidden', '').lower() == 'true'
        or 'element-invisible--seo-friendly' in tag.get('class', [])
        or bool(_HIDDEN_STYLE.search(tag.get('style', '')))
    )


def is_visible(tag):
    return tag is not None and not is_hidden(tag) and not tag.find_parent(is_hidden)


def availability_schema(doc):
    tag = doc.select_one('[itemprop="availability"]:is([href], [content])')
    if not tag:
        return ''
    value = tag.get('href') or tag.get('content') or ''
    return value.rstrip('/').split('/')[-1]


def text_of(tag, limit=250):
    if tag is None:
        return ''
    return ' '.join(tag.get_text(' ', strip=True).split())[:limit]


def number_of(tag):
    """Return the first integer in a tag, its data-amount or its value."""
    if tag is None:
        return None
    raw = (
        tag.get('data-amount') or tag.get('value')
        or tag.get_text(' ', strip=True)
    )
    match = re.search(r'\d+(?:\s+\d{3}(?!\d))*', raw or '')
    if not match:
        return None
    digits = ''.join(match[0].split())
    return int(digits) if len(digits) <= 12 else None


def stock_count(tag):
    """Only accept exact counts. Visible bounds take precedence over numeric attributes."""
    if tag is None:
        return None
    raw = text_of(tag, None) or tag.get('data-amount') or tag.get('value') or ''
    match = _STOCK_COUNT.fullmatch(raw)
    if not match:
        return None
    digits = match['count'].replace(' ', '')
    return int(digits) if len(digits) <= 12 else None


def price_of(tag):
    if tag is None:
        return None
    raw = tag.get('content') or tag.get_text(' ', strip=True)
    match = re.search(r'\d[\d\s.,]*', raw or '')
    if not match:
        return None
    value = ''.join(match[0].split()).strip('.,')
    # Support both "1 076,48" and "1,076.48" decimal formats.
    if ',' in value and '.' in value:
        if value.rfind(',') > value.rfind('.'):
            value = value.replace('.', '').replace(',', '.')
        else:
            value = value.replace(',', '')
    else:
        value = value.replace(',', '.')
    try:
        return float(value)
    except ValueError:
        return None


class Provider:
    """Store adapter: URL allowlist, MPN matching and offer normalisation."""

    store = ''
    site = ''
    product = None
    query_prompt = None
    search_hint = ''
    assessment_hint = ''

    def passive_terms(self, name, expected):
        return []

    def parse_card(self, html, quantity=1):
        """Return fields for this quantity, unchecked on challenges, or None for dead links."""
        raise NotImplementedError

    def search_stock(self, snippet):
        return 'В наличии (поиск)' if re.search(r'\bв наличии\b', snippet, re.I) else None

    def normalize_url(self, raw):
        if not isinstance(raw, str):
            return None
        match = self.product.fullmatch(raw.split('?')[0].split('#')[0])
        if not match:
            return None
        return 'https://www.{}/{}'.format(self.site, match[1])

    def validate_url(self, url):
        return isinstance(url, str) and bool(self.product.fullmatch(url))

    def _mpn_token(self, name):
        # For a single MPN, match the whole token, including package suffixes.
        mpn = re.fullmatch(r'(?=.*\d)[A-Za-z][A-Za-z0-9./+-]{4,}', name)
        if not mpn:
            return None, False
        return re.compile(
            r'(?<![\w./+-])' + re.escape(name) + r'(?![\w./+-])', re.I
        ), True

    def matches_title(self, mpn, title):
        token, _ = self._mpn_token(mpn)
        return token is None or bool(token.search(title))

    def offers(self, name, items):
        token, is_mpn = self._mpn_token(name)
        offers = {}
        for item in items or []:
            if not isinstance(item, dict) or not all(
                isinstance(item.get(key, ''), str) for key in ('url', 'title', 'info')
            ):
                continue
            url = self.normalize_url(item.get('url', ''))
            title = ' '.join(item.get('title', '').split())[:250]
            if not url or (title and token and not token.search(title)):
                continue
            if url in offers:
                continue
            offers[url] = {
                'url': url,
                'title': title,
                'info': ' '.join(item.get('info', '').split())[:350],
                'mpn': name if is_mpn else None,
                'match': 'exact' if title and item.get('match') == 'exact' else 'unknown',
                'price': None,
                'stock': None,
                'delivery': None,
                'min_lot': None,
                'step': None,
            }
            if len(offers) == 3:
                break
        return list(offers.values())
