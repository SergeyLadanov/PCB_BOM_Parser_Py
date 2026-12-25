import json
from io import BytesIO

import pytest

from Stores.ai import cards, service, transport
from Stores.ai.providers.base import is_challenge, parse_html, price_of
from Stores.ai.providers.dko import provider as dko
from Stores.ai.providers.platan import provider as platan
from Stores.ai.providers.promelec import provider as promelec

from tests.test_chipdip import response
from tests.test_ai_lookup import headers
from web_controller import app


MPN = 'STM32H743ZIT6'


@pytest.fixture
def client(monkeypatch):
    for name in (
        'YANDEX_API_KEY',
        'YANDEX_FOLDER_ID',
        'AI_ENABLED',
        'AI_STORES',
        'AI_MODEL',
        'AI_DAILY_LIMIT',
        'AI_CACHE_TTL',
    ):
        monkeypatch.delenv(name, raising=False)
    service.reset_cache()
    service.reset_usage()
    with app.test_client() as client:
        yield client


@pytest.mark.parametrize('provider, url', [
    (platan, 'https://www.platan.ru/cgi-bin/qwery.pl/id=2014989410'),
    (promelec, 'https://www.promelec.ru/product/388006/'),
    (dko, 'https://www.electronshik.ru/item/ST/STM32H743ZIT6'),
])
def test_new_store_urls_are_normalized_and_limited(provider, url):
    assert provider.normalize_url(url + '?from=search#x') == url
    assert provider.validate_url(url)
    for bad in (
        url.replace('https://', 'http://'),
        url.replace('.ru', '.ru.evil.org'),
        url + '/extra',
        'https://example.org/' + url.split('/')[-1],
    ):
        assert provider.normalize_url(bad) is None
        assert not provider.validate_url(bad)


def test_promelec_adds_the_canonical_trailing_slash():
    assert promelec.normalize_url('https://www.promelec.ru/product/388006') == (
        'https://www.promelec.ru/product/388006/'
    )


def test_platan_card_reads_stock_and_minimum():
    html = '''<h1 itemprop="name">STM32H743ZIT6, МК</h1>
    <div itemprop="offers">
      <meta itemprop="price" content="1001.28">
      <link itemprop="availability" href="http://schema.org/InStock">
      <div>Остаток: 1 144 шт</div>
      <form><input name="min" value="5"></form>
    </div>'''
    card = platan.parse_card(html.encode('cp1251'))
    assert card['title'] == 'STM32H743ZIT6, МК'
    assert (card['status'], card['available'], card['min_lot']) == ('in_stock', 1144, 5)
    assert card['price'] == 1001.28


def test_promelec_card_reads_the_first_warehouse():
    html = '''<h1>STM32H743ZIT6, МК</h1>
    <ul class="table-popup-list">
      <li class="table-popup-list__item">
        <span class="table-list__item_title">Цена</span>
      </li>
      <li class="table-popup-list__item">
        <div class="col-table_3"><span class="table-list__counter">В наличии</span></div>
        <div class="col-table_4"><span class="table-list__counter">1 144 шт</span></div>
        <div class="col-table_6"><span class="table-list__counter">1 шт</span></div>
        <span class="table-list__total-price">1 076,48 ₽</span>
      </li>
      <li class="table-popup-list__item">
        <div class="col-table_3"><span class="table-list__counter">7 дней</span></div>
        <div class="col-table_4"><span class="table-list__counter">831 шт</span></div>
        <div class="col-table_6"><span class="table-list__counter">2 шт</span></div>
      </li>
    </ul>'''
    card = promelec.parse_card(html)
    assert (card['status'], card['available'], card['min_lot']) == ('in_stock', 1144, 1)
    assert card['price'] == 1076.48
    assert card['delivery'] is None


def test_promelec_order_warehouse_keeps_the_term():
    html = '''<h1>STM32H743ZIT6, МК</h1>
    <ul class="table-popup-list">
      <li class="table-popup-list__item">
        <div class="col-table_3"><span class="table-list__counter">7 дней</span></div>
        <div class="col-table_4"><span class="table-list__counter">831 шт</span></div>
        <div class="col-table_6"><span class="table-list__counter">2 шт</span></div>
      </li>
    </ul>'''
    card = promelec.parse_card(html)
    assert (card['status'], card['available'], card['delivery']) == ('order', 831, '7 дней')


def test_electronshik_card_reads_offers_and_rejects_discontinued():
    html = '''<h1 class="item-page_name">
      <span itemprop="name">STM32H743ZIT6</span> / <span itemprop="brand">ST</span>
    </h1>
    <link itemprop="availability" href="http://schema.org/InStock">
    <meta itemprop="price" content="1001.28">
    <table id="offers"><tbody><tr>
      <td class="offer-header-avail">7 054 шт</td>
      <td class="offer-header-dt">2 дня</td>
    </tr></tbody></table>'''
    card = dko.parse_card(html)
    assert card['title'] == 'STM32H743ZIT6 / ST'
    assert (card['status'], card['available'], card['delivery']) == ('in_stock', 7054, '2 дня')
    assert card['price'] == 1001.28

    discontinued = '''<h1 class="item-page_name">STM32F103C8T6 / ST</h1>
    <div class="item-page-top-block"><h2><b>Не поставляется</b></h2></div>'''
    assert dko.parse_card(discontinued) is None


@pytest.mark.parametrize('store, url, html', [
    (
        'platan',
        'https://www.platan.ru/cgi-bin/qwery.pl/id=2014989410',
        '''<h1 itemprop="name">STM32H743ZIT6, МК</h1>
        <div itemprop="offers">
          <link itemprop="availability" href="http://schema.org/InStock">
          <div>Остаток: 20 шт</div>
          <input name="min" value="5">
        </div>''',
    ),
    (
        'promelec',
        'https://www.promelec.ru/product/388006/',
        '''<h1>STM32H743ZIT6, МК</h1>
        <ul class="table-popup-list"><li class="table-popup-list__item">
          <div class="col-table_3"><span class="table-list__counter">В наличии</span></div>
          <div class="col-table_4"><span class="table-list__counter">20 шт</span></div>
          <div class="col-table_6"><span class="table-list__counter">5 шт</span></div>
        </li></ul>''',
    ),
    (
        'dko_electronshik',
        'https://www.electronshik.ru/item/ST/STM32H743ZIT6',
        '''<h1 class="item-page_name">STM32H743ZIT6 / ST</h1>
        <link itemprop="availability" href="http://schema.org/InStock">
        <table id="offers"><tbody><tr>
          <td class="offer-header-avail">20 шт</td>
        </tr></tbody></table>''',
    ),
])
def test_lookup_supports_new_stores(client, monkeypatch, store, url, html):
    monkeypatch.setenv('YANDEX_API_KEY', 'server-key')
    monkeypatch.setenv('YANDEX_FOLDER_ID', 'server-folder')
    offer = {'title': MPN, 'url': url, 'info': 'ST Microelectronics', 'match': 'exact'}
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: response([offer]))
    monkeypatch.setattr(service.cards, 'fetch', lambda *args: html)
    result = client.post('/ai/lookup', headers=headers(), json={
        'store': store, 'name': MPN, 'query': MPN, 'quantity': 2,
    })
    assert result.status_code == 200
    body = result.json
    assert body['store'] == store
    assert body['recommended'] == url
    assert body['offers'][0]['verified'] is True
    assert body['offers'][0]['available'] == 20
    assert body['api_calls'] == 1


def test_new_store_urls_are_exported_to_excel(client):
    from openpyxl import load_workbook
    from tests.test_bom_processing import make_json

    urls = {
        'platan': 'https://www.platan.ru/cgi-bin/qwery.pl/id=2014989410',
        'promelec': 'https://www.promelec.ru/product/388006/',
        'dko_electronshik': 'https://www.electronshik.ru/item/ST/STM32H743ZIT6',
    }
    data = make_json(MPN + ';1')
    data.update(
        excel_columns=['store_platan', 'store_promelec', 'store_dko_electronshik'],
        store_urls={store: [url] for store, url in urls.items()},
    )
    result = client.post('/download_excel', json=data)
    assert result.status_code == 200
    row = load_workbook(BytesIO(result.data)).active[2]
    assert [cell.hyperlink.target for cell in row[3:]] == list(urls.values())

    for store, url in urls.items():
        bad = dict(data, store_urls={store: [url + '/extra']})
        assert client.post('/download_excel', json=bad).status_code == 400


class _HtmlResponse:
    status = 200

    class headers:
        @staticmethod
        def get_content_type():
            return 'text/html'

    def read(self, size):
        return b'<html></html>'

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_cards_fetch_sends_a_browser_user_agent(monkeypatch):
    seen = {}

    class Opener:
        def open(self, request, timeout=None):
            seen['agent'] = request.get_header('User-agent')
            return _HtmlResponse()

    monkeypatch.setattr(cards, '_opener', Opener())
    url = 'https://www.electronshik.ru/item/ST/STM32H743ZIT6'
    assert cards.fetch(dko, url, 1) == b'<html></html>'
    assert seen['agent'].startswith('Mozilla/5.0')


def test_price_of_supports_both_decimal_formats():
    assert price_of(parse_html('<span>1 076,48 ₽</span>').span) == 1076.48
    assert price_of(parse_html('<meta content="1,076.48">').meta) == 1076.48
    assert price_of(parse_html('<span>1001.28</span>').span) == 1001.28


def test_generic_captcha_widget_is_not_an_access_challenge():
    assert not is_challenge(parse_html('<div class="captcha"></div><h1>Товар</h1>'))
    assert is_challenge(parse_html('<form id="captcha"></form>'))


def test_promelec_does_not_treat_missing_stock_as_available():
    html = '''<h1>STM32H743ZIT6, МК</h1>
    <ul class="table-popup-list"><li class="table-popup-list__item">
      <div class="col-table_3"><span class="table-list__counter">Нет в наличии</span></div>
      <div class="col-table_4"><span class="table-list__counter">0 шт</span></div>
    </li></ul>'''
    card = promelec.parse_card(html)
    assert card['status'] == 'unknown'
    assert card['available'] == 0


def test_electronshik_without_availability_is_unknown_not_dead():
    html = '''<h1 class="item-page_name">STM32F103C8T6 / ST</h1>
    <table><tbody id="offers">
      <tr class="table-header"><th>Наличие</th><th>Срок</th></tr>
      <tr><td class="offer-header-dt">2 дня</td></tr>
    </tbody></table>'''
    card = dko.parse_card(html)
    assert (card['status'], card['available'], card['delivery']) == (
        'unknown', None, '2 дня'
    )
    assert dko.parse_card('<h1 class="item-page_name">X</h1>') is None
