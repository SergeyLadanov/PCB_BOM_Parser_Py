"""Common provider checks for store offer lookup."""
import re

from bs4 import BeautifulSoup


CHALLENGE = re.compile(
    r'доступ ограничен|access denied|проверка браузера|captcha|robot check', re.I
)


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
    digits = re.sub(r'\D', '', raw or '')
    return int(digits) if digits and len(digits) <= 12 else None


def price_of(tag):
    if tag is None:
        return None
    raw = tag.get('content') or tag.get_text(' ', strip=True)
    match = re.search(r'\d[\d\s.,]*', raw or '')
    if not match:
        return None
    value = match[0].replace(' ', '').strip('.,')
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

    def parse_card(self, html):
        """Return live fields, unchecked status for access challenges, or None for dead links."""
        raise NotImplementedError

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
