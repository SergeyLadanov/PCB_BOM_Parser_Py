"""Common provider checks for store offer lookup."""
import re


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
