from io import BytesIO
import json
from urllib.parse import parse_qs, urlsplit

import pytest

from Stores.ai import cards, service, transport
from Stores.ai.providers.base import is_challenge, number_of, parse_html, price_of, stock_count
from Stores.ai.providers.dko import provider as dko
from Stores.ai.providers.platan import provider as platan
from Stores.ai.providers.promelec import provider as promelec

from tests.test_chipdip import response
from tests.test_ai_lookup import assessment, headers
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
    (platan, 'https://www.platan.ru/cgi-bin/qwery.pl/id=ps2017440366'),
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


@pytest.mark.parametrize('product_id', ['ps', 'ps0', 'ps01', 'psps123', 'abc123', 'ps123a'])
def test_platan_rejects_invalid_prefixed_ids(product_id):
    url = 'https://www.platan.ru/cgi-bin/qwery.pl/id=' + product_id
    assert not platan.validate_url(url)
    assert platan.normalize_url(url) is None


def test_promelec_adds_the_canonical_trailing_slash():
    assert promelec.normalize_url('https://www.promelec.ru/product/388006') == (
        'https://www.promelec.ru/product/388006/'
    )


@pytest.mark.parametrize('path', [
    '../STM32H743ZIT6', 'ST/.', 'ST/../', '%2e%2E/STM32H743ZIT6',
    'ST/.%2e', r'ST\other/STM32H743ZIT6',
])
def test_electronshik_rejects_non_product_paths(path):
    url = 'https://www.electronshik.ru/item/' + path
    assert dko.normalize_url(url) is None
    assert not dko.validate_url(url)


def test_electronshik_keeps_dots_inside_product_numbers():
    url = 'https://www.electronshik.ru/item/ST/LD1117S3.3TR'
    assert dko.normalize_url(url + '/?from=search') == url
    assert dko.validate_url(url)


@pytest.mark.parametrize('label, term', [
    ('Срок', '2 дня'), ('Поставка', '1 рабочий день'),
    ('Срок поставки', '3–5 рабочих дней'), ('Поставка', '12.01.2027'),
    ('Поставка', '20 января'), ('Срок', 'до 3 мая 2027'),
])
def test_platan_delivery_stops_before_stock_and_prices(label, term):
    html = f'''<h1>{MPN}</h1><div itemprop="offers">
      <link itemprop="availability" href="https://schema.org/InStock">
      <p>{label}: <b>{term} (после оплаты со склада в Москве)</b></p>
      <div>Остаток: 20 шт</div><div>от 10 - 2 руб. от 1 - 4 руб.</div>
    </div>'''
    card = platan.parse_card(html, 5)
    assert (card['delivery'], card['available'], card['price']) == (term, 20, 4)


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
    assert card['price_from'] is True


@pytest.mark.parametrize('quantity, minimum, expected', [
    (1, 1, 1063.51),
    (7, 1, 1063.51),
    (8, 1, 1011.95),
    (2, 8, 1011.95),
    (20, 1, 989.21),
])
def test_platan_price_for_order_quantity(quantity, minimum, expected):
    html = f'''<h1>{MPN}</h1><div itemprop="offers">
      <meta itemprop="price" content="989.21">
      <link itemprop="availability" href="http://schema.org/InStock">
      <table><tr><td class="text-monospace lead">
        от 16 - 989.21 руб.<br>от 8 – 1&nbsp;011,95 руб.<br>от 1 - 1063.51 руб.
      </td></tr></table><input name="min" value="{minimum}">
    </div>'''
    card = platan.parse_card(html, quantity)
    assert card['price'] == expected
    assert card['price_from'] is False


def test_promelec_card_prefers_stock_to_delivery():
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


def warehouse(term, stock, minimum=1, prices=''):
    return f'''<li class="table-popup-list__item">
      {prices}
      <div class="col-table_3"><span class="table-list__counter">{term}</span></div>
      <div class="col-table_4"><span class="table-list__counter">{stock}</span></div>
      <div class="jsMinAmount" data-amount="{minimum}">Минимум:</div>
    </li>'''


def lookup_card(client, monkeypatch, store, url, html, quantity):
    offer = {'title': MPN, 'url': url, 'match': 'exact'}
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: response([offer]))
    monkeypatch.setattr(cards, 'fetch', lambda *args: html)
    result = client.post('/ai/lookup', headers=headers(), json={
        'store': store, 'name': MPN, 'query': MPN, 'quantity': quantity,
    })
    assert result.status_code == 200
    return result.json


def test_platan_prefixed_card_with_delivery_date(client, monkeypatch):
    url = 'https://www.platan.ru/cgi-bin/qwery.pl/id=ps2017440366'
    html = f'''<h1 itemprop="name">{MPN}</h1><div itemprop="offers">
      <link itemprop="availability" href="http://schema.org/InStock">
      <table><tr><td>Наличие: <i></i>&nbsp;5000 шт</td></tr>
      <tr><td><b>Поставка:</b> <span>20&nbsp;января (после оплаты со склада в Москве)</span></td></tr>
      <tr><td>от 5000 - 6.47 руб.<br>от 2500 - 6.81 руб.</td></tr></table>
      <input name="min" value="2500">
    </div>'''
    body = lookup_card(client, monkeypatch, 'platan', url, html.encode('cp1251'), 2500)
    assert body['recommended'] == url
    offer, = body['offers']
    assert (offer['delivery'], offer['price'], offer['required']) == ('20 января', 6.81, 2500)


@pytest.mark.parametrize('text, expected', [
    ('Поставка: под заказ', 'Под заказ'), ('Предзаказ', 'Предзаказ'),
    ('Нет на складе', None), ('В наличии: нет', None),
    ('Не в наличии', None),
])
def test_platan_text_overrides_instock(client, monkeypatch, text, expected):
    html = f'''<h1>{MPN}</h1><div itemprop="offers">
      <link itemprop="availability" href="https://schema.org/InStock">
      <p>Остаток: 20 шт.</p><p>{text}</p>
    </div>'''
    body = lookup_card(client, monkeypatch, 'platan',
                       'https://www.platan.ru/cgi-bin/qwery.pl/id=2014989410', html, 5)
    assert body['recommended'] is None
    if expected is None:
        assert body['offers'] == []
    else:
        offer, = body['offers']
        assert (offer['status'], offer['stock'], offer['available']) == ('order', expected, None)


def test_platan_unavailable_title_overrides_offer_block(client, monkeypatch):
    html = f'''<h1>{MPN} (не поставляется)</h1><div itemprop="offers">
      <link itemprop="availability" href="https://schema.org/InStock">
      Остаток: 20 шт.
    </div>'''
    body = lookup_card(client, monkeypatch, 'platan',
                       'https://www.platan.ru/cgi-bin/qwery.pl/id=2014989410', html, 5)
    assert body['offers'] == []
    assert body['recommended'] is None


@pytest.mark.parametrize('store', ['promelec', 'dko_electronshik'])
@pytest.mark.parametrize('term', [
    'Не в наличии', 'НЕ на складе', 'Не в продаже', 'В наличии сейчас нет',
])
def test_negative_stock_label_overrides_positive_quantity(client, monkeypatch, store, term):
    if store == 'promelec':
        url = 'https://www.promelec.ru/product/388006/'
        html = f'<h1>{MPN}</h1><ul class="table-popup-list">{warehouse(term, "20 шт")}</ul>'
    else:
        url = 'https://www.electronshik.ru/item/ST/STM32H743ZIT6'
        html = f'''<h1>{MPN}</h1><table id="offers"><tr>
          <td class="offer-header-avail">20 шт</td>
          <td class="offer-header-dt">{term}</td>
        </tr></table>'''
    body = lookup_card(client, monkeypatch, store, url, html, 5)
    assert body['recommended'] is None
    assert body['offers'] == []


@pytest.mark.parametrize('schema, status', [
    ('PreOrder', 'order'), ('BackOrder', 'order'), ('OutOfStock', None), ('SoldOut', None),
])
def test_platan_schema_overrides_stock_count(schema, status):
    html = f'''<h1>{MPN}</h1><div itemprop="offers">
      <meta itemprop="availability" content="https://schema.org/{schema}">
      Остаток: 20 шт.
    </div>'''
    card = platan.parse_card(html, 5)
    assert (card and card['status']) == status


@pytest.mark.parametrize('stock', [
    '&lt; 5 шт.', 'менее 5 шт.', 'Осталось менее 5 шт.', 'до 5 шт.', '3–5 шт.', '≤ 5 шт.',
])
@pytest.mark.parametrize('store', ['promelec', 'dko_electronshik'])
def test_stock_bounds_are_not_exact_counts(client, monkeypatch, store, stock):
    if store == 'promelec':
        url = 'https://www.promelec.ru/product/388006/'
        rows = warehouse('В наличии', stock)
        html = f'<h1>{MPN}</h1><ul class="table-popup-list">{rows}</ul>'
    else:
        url = 'https://www.electronshik.ru/item/ST/STM32H743ZIT6'
        html = f'''<h1>{MPN}</h1><table id="offers"><tr>
          <td class="offer-header-avail" data-amount="5">{stock}</td>
        </tr></table>'''
    body = lookup_card(client, monkeypatch, store, url, html, 5)
    assert body['recommended'] is None
    offer, = body['offers']
    assert (offer['status'], offer['available'], offer['stock']) == ('unknown', None, None)


@pytest.mark.parametrize('quantity, status, available, delivery, price', [
    (1, 'in_stock', 1144, None, None),
    (1500, 'order', 4939, '25 дней', 777.03),
    (7000, 'short', 4939, '25 дней', 777.03),
])
def test_promelec_lookup_uses_one_warehouse_for_whole_order(
    client, monkeypatch, quantity, status, available, delivery, price
):
    prices = '''<div class="col-table_1">
      <span data-index="1" data-min-qty="9">9+</span>
      <span data-index="2" data-min-qty="629">629+</span>
    </div><div class="col-table_2">
      <span class="table-list__total-price" data-index-price="1">966,03 ₽</span>
      <span class="table-list__total-price" data-index-price="2">777,03 ₽</span>
    </div>'''
    html = f'''<h1>{MPN}</h1><ul class="table-popup-list">
      {warehouse('Нет в наличии', '—')}
      {warehouse('В наличии', '1 144 шт')}
      {warehouse('7 дней', '833 шт', 2)}
      {warehouse('25 дней', '4 939 шт', 9, prices)}
    </ul>'''
    body = lookup_card(client, monkeypatch, 'promelec',
                       'https://www.promelec.ru/product/388006/', html, quantity)
    offer, = body['offers']
    assert (offer['status'], offer['available'], offer['delivery']) == (status, available, delivery)
    assert offer['price'] == price
    assert bool(body['recommended']) == (status == 'in_stock')


@pytest.mark.parametrize('element, attrs', [
    ('section', 'aria-hidden="true"'), ('ul', 'hidden'), ('li', 'style="display:none"'),
])
def test_promelec_ignores_hidden_warehouses(client, monkeypatch, element, attrs):
    hidden = f'''<section><ul class="table-popup-list">
        {warehouse('В наличии', '20 шт')}
    </ul></section>'''
    hidden = hidden.replace('<' + element, f'<{element} {attrs}')
    html = f'''<h1>{MPN}</h1>
      <ul class="table-popup-list">{warehouse('В наличии', '2 шт')}</ul>
      {hidden}'''
    body = lookup_card(client, monkeypatch, 'promelec',
                       'https://www.promelec.ru/product/388006/', html, 5)
    offer, = body['offers']
    assert (offer['status'], offer['available']) == ('short', 2)
    assert body['recommended'] is None


@pytest.mark.parametrize('term', ['Будет в наличии через 7 дней', 'В наличии через неделю'])
def test_promelec_future_stock_is_not_recommended(client, monkeypatch, term):
    html = f'<h1>{MPN}</h1><ul class="table-popup-list">{warehouse(term, "20 шт")}</ul>'
    body = lookup_card(client, monkeypatch, 'promelec',
                       'https://www.promelec.ru/product/388006/', html, 5)
    offer, = body['offers']
    assert (offer['status'], offer['delivery'], offer['stock']) == ('order', term, None)
    assert body['recommended'] is None


def test_promelec_respects_minimum_and_prefers_earlier_delivery():
    html = f'''<h1>{MPN}</h1><ul class="table-popup-list">
      {warehouse('В наличии', '10 шт', 20)}
      {warehouse('2 недели', '100 шт')}
      {warehouse('9 дней', '50 шт')}
    </ul>'''
    assert promelec.parse_card(html, 5)['delivery'] == '9 дней'


@pytest.mark.parametrize('term', ['1 рабочий день', '2 рабочих дня', '3 раб. дня', '5 дней'])
def test_promelec_prefers_shorter_delivery(term):
    html = f'''<h1>{MPN}</h1><ul class="table-popup-list">
      {warehouse('1 неделя', '50 шт')}
      {warehouse(term, '15 шт')}
    </ul>'''
    assert promelec.parse_card(html, 5)['delivery'] == term


def test_promelec_compares_upper_bound_of_delivery_range():
    html = f'''<h1>{MPN}</h1><ul class="table-popup-list">
      {warehouse('1–2 недели', '50 шт')}
      {warehouse('10 дней', '15 шт')}
    </ul>'''
    assert promelec.parse_card(html, 5)['delivery'] == '10 дней'


def test_promelec_header_is_never_a_warehouse():
    header = '''<li class="table-popup-list__item"><div class="col-table_4">
      <span class="table-list__counter table-list__item_title">Остаток</span>
    </div></li>'''
    html = f'<h1>{MPN}</h1><ul class="table-popup-list">{header}</ul>'
    assert promelec.parse_card(html) is None
    html = html.replace('</ul>', warehouse('В наличии', '3 шт') + '</ul>')
    assert promelec.parse_card(html, 10)['available'] == 3


def test_promelec_minimum_with_attached_unit_blocks_recommendation(client, monkeypatch):
    html = f'''<h1>{MPN}</h1><ul class="table-popup-list">
      <li class="table-popup-list__item">
        <div class="col-table_3"><span class="table-list__counter">В наличии</span></div>
        <div class="col-table_4"><span class="table-list__counter">20 шт</span></div>
        <div class="col-table_6">1&nbsp;000шт.</div>
      </li></ul>'''
    body = lookup_card(client, monkeypatch, 'promelec',
                       'https://www.promelec.ru/product/388006/', html, 5)
    offer, = body['offers']
    assert (offer['min_lot'], offer['required'], offer['status']) == (1000, 1000, 'short')
    assert body['recommended'] is None


def test_electronshik_zero_stock_heading_overrides_warehouse(client, monkeypatch):
    html = f'''<h1>{MPN}</h1>
    <div class="item-page-top-block"><h2>В наличии: 0 шт.</h2></div>
    <table id="offers"><tr><td class="offer-header-avail">20 шт</td></tr></table>'''
    body = lookup_card(client, monkeypatch, dko.store,
                       'https://www.electronshik.ru/item/ST/STM32H743ZIT6', html, 5)
    assert body['offers'] == []
    assert body['recommended'] is None


@pytest.mark.parametrize('query,term,description,wrong', [
    ('4,7кОм 1% 0603', '0603 4K7 1%', '4.7 кОм 1% 0603', '47 кОм 1% 0603'),
    ('10кОм 1% 0.1Вт 0603', '0603 10K 1%', '10 кОм 1% 100 мВт 0603', '10 кОм 1% 50 мВт 0603'),
    ('0Ом 0603', '0603 0R', '0 Ом 0603', '0.1 Ом 0603'),
    ('100нФ 16В X7R 10% 0603', '0603 0.1uF 16V X7R 10%',
     '0.1 мкФ ±10% 16 В X7R 0603', '0.1 мкФ ±10% 6.3 В X7R 0603'),
    ('12пФ 50В C0G 0603', '0603 12pF 50V NP0', '12 пФ 50 В NP0 0603', '12 пФ 50 В X7R 0603'),
])
def test_electronshik_checks_catalog_descriptions_before_assessment(
        client, monkeypatch, query, term, description, wrong):
    searches = []
    def fetch(site, url, timeout):
        assert site == 'electronshik.ru'
        if '/search?' in url:
            searches.append(parse_qs(urlsplit(url).query)['query'][0])
            return ''.join(f'''<tr class="product-row"><td>
                <a class="part-name" href="{path}">Part</a></td></tr>''' for path in (
                    'https://example.org/item/YAG/INVALID', '/item/YAG/WRONG',
                    '/item/YAG/GOOD', '/item/YAG/GOOD', '/item/../BAD'))
        assert url in ('https://www.electronshik.ru/item/YAG/GOOD',
                       'https://www.electronshik.ru/item/YAG/WRONG')
        return f'''<meta itemprop="description" content="Part / Yageo">
            <h1>Part / Yageo</h1>
            <div class="item-page_description">{description if url.endswith('GOOD') else wrong}</div>
            <table id="offers"><tr class="element-invisible--seo-friendly">
            <td class="offer-header-avail">100 шт.</td></tr></table>'''

    def assess(request, timeout):
        body = json.loads(request.data)
        assert 'tools' not in body
        candidate, = json.loads(body['input'])['candidates']
        assert candidate['description'] == description
        return assessment({'id': candidate['id'], 'reason': 'Верные параметры'})

    monkeypatch.setattr(cards, 'fetch_html', fetch)
    monkeypatch.setattr(transport, 'urlopen', assess)
    part = dict(store=dko.store, name=query, query=query, quantity=3)
    result = client.post('/ai/lookup', headers=headers(), json=part).json
    assert searches == [term]
    offer, = result['offers']
    assert offer['status'] == 'unknown' and offer['available'] is None
    assert result['suggested'].endswith('/GOOD') and not result['recommended']
    assert result['api_calls'] == 1


@pytest.mark.parametrize('description', [
    '<meta itemprop="description" content="47 кОм 0603">',
    '<meta itemprop="description" content="10 кОм 0603">'
    '<div class="item-page_description">47 кОм 0603</div>',
    '<div itemprop="description">47 кОм 0603</div>',
])
def test_electronshik_web_search_rejects_conflicting_description(client, monkeypatch, description):
    url = 'https://www.electronshik.ru/item/YAG/RC0603'
    html = f'''<h1>RC0603</h1>{description}
        <table id="offers"><tr><td class="offer-header-avail">100 шт.</td></tr></table>'''
    monkeypatch.setattr(cards, 'fetch_html', lambda *a: None)
    monkeypatch.setattr(cards, 'fetch', lambda *a: html)
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: response([
        dict(url=url, title='RC0603', match='exact')
    ]))
    part = dict(store=dko.store, name='10k 0603', query='10кОм 0603')
    result = client.post('/ai/lookup', headers=headers(), json=part).json
    assert not result['offers'] and not result['recommended']


def test_electronshik_falls_back_to_web_search(client, monkeypatch):
    url = 'https://www.electronshik.ru/item/YAG/RC0603'
    def respond(request, timeout):
        assert json.loads(request.data)['tools'][0]['type'] == 'web_search'
        return response([dict(url=url, title='RC0603', match='exact')])

    monkeypatch.setattr(cards, 'fetch_html', lambda *a: None)
    monkeypatch.setattr(transport, 'urlopen', respond)
    part = dict(store=dko.store, name='10k 0603', query='10кОм 0603')
    result = client.post('/ai/lookup', headers=headers(), json=part).json
    assert result['suggested'] == url and result['api_calls'] == 1


@pytest.mark.parametrize('outcome', [
    'found', 'empty', 'assessment_error', 'web_error', 'web_error_with_citation', 'no_web_access',
])
def test_electronshik_web_search_after_negative_assessment(client, monkeypatch, outcome):
    original = 'https://www.electronshik.ru/item/YAG/INCOMPLETE'
    alternative = 'https://www.electronshik.ru/item/YAG/EXACT'
    calls = []

    def fetch(site, url, timeout):
        if '/search?' in url:
            return '''<tr class="product-row"><td>
                <a class="part-name" href="/item/YAG/INCOMPLETE">Part</a></td></tr>'''
        assert url in (original, alternative)
        description = '10 кОм 0603' + (' 1%' if url == alternative else '')
        return f'''<h1>Part</h1><div class="item-page_description">{description}</div>
            <table id="offers"><tr><td class="offer-header-avail">100 шт.</td></tr></table>'''

    def respond(request, timeout):
        body = json.loads(request.data)
        if 'tools' not in body:
            calls.append('assessment')
            if outcome == 'assessment_error':
                return assessment('invalid')
            return assessment({'id': None, 'reason': 'Не указан допуск'})
        calls.append(body['tools'][0]['type'])
        if outcome == 'no_web_access':
            return assessment('invalid')
        if outcome in ('web_error', 'web_error_with_citation'):
            sources = [alternative] if outcome == 'web_error_with_citation' else []
            data = json.load(response([], sources))
            data['output'][-1]['content'][0]['text'] = '{"offers":['
            return BytesIO(json.dumps(data).encode())
        # A search hit must not promote a previously rejected catalog card.
        return response([dict(url=url, title='Part', match='exact')
                         for url in (original, alternative)] if outcome == 'found' else [])

    monkeypatch.setattr(cards, 'fetch_html', fetch)
    monkeypatch.setattr(transport, 'urlopen', respond)
    part = dict(store=dko.store, name='10k 1% 0603', query='10кОм 1% 0603')
    reply = client.post('/ai/lookup', headers=headers(), json=part)
    result = reply.json
    if outcome == 'no_web_access':
        assert reply.status_code == 502 and 'не подтвердила веб-поиск' in result['error']
        return
    assert reply.status_code == 200
    if outcome == 'assessment_error':
        assert result['assessment_failed'] and calls == ['assessment']
        assert result['api_calls'] == 1
        return
    assert calls == ['assessment', 'web_search'] and result['api_calls'] == 2
    if outcome in ('web_error', 'web_error_with_citation'):
        assert result['web_search_failed'] and not result.get('assessment_failed')
        assert result['reason'] == 'Не указан допуск'
        assert not result['recommended'] and not result.get('suggested')
        offer, = result['offers']
        assert offer['url'] == original and offer['verified'] and offer['match'] == 'unknown'
        retry = client.post('/ai/lookup', headers=headers(), json=part).json
        assert not retry['cached'] and retry['api_calls'] == 2
        return
    if outcome == 'found':
        assert result['recommended'] == alternative
        assert not any(o['match'] == 'exact' and o['url'] == original for o in result['offers'])
    else:
        assert not result['recommended'] and result['reason'] == 'Не указан допуск'
        assert result['offers'][0]['url'] == original
    cached = client.post('/ai/lookup', headers=headers(), json=part).json
    assert cached['cached'] and cached['api_calls'] == 0


def test_electronshik_manual_search_keeps_package_and_value(client, monkeypatch):
    monkeypatch.setattr(cards, 'fetch_html', lambda *a: b'<html></html>')
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: response([]))
    part = dict(store=dko.store, name='4.7k 1% 0603', query='4.7кОм 1% 0603')
    result = client.post('/ai/lookup', headers=headers(), json=part).json
    assert result['catalog_search'] == '0603 4K7'
    assert not result['offers'] and not result['recommended']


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


@pytest.mark.parametrize('state, term, status', [
    ('PreOrder', '—', 'order'), ('BackOrder', '10 дней', 'order'),
    ('InStock', 'Под заказ', 'order'), ('InStock', 'Предзаказ', 'order'),
    ('InStock', 'Нет в наличии', None), ('SoldOut', '—', None),
])
def test_electronshik_status_overrides_quantity(client, monkeypatch, state, term, status):
    html = f'''<h1>{MPN}</h1>
    <link itemprop="availability" href="https://schema.org/{state}">
    <table id="offers"><tr>
      <td class="offer-header-avail">20 шт</td>
      <td class="offer-header-dt">{term}</td>
    </tr></table>'''
    body = lookup_card(client, monkeypatch, dko.store,
                       'https://www.electronshik.ru/item/ST/STM32H743ZIT6', html, 5)
    assert body['recommended'] is None
    if status is None:
        assert body['offers'] == []
    else:
        offer, = body['offers']
        assert offer['status'] == status
        assert 'В наличии' not in (offer['stock'] or '')


@pytest.mark.parametrize('element, attrs', [
    ('tr', 'style="display:none"'), ('tr', 'style="color: red; DISPLAY: none !important"'),
    ('tbody', 'style="visibility: hidden"'), ('table', 'hidden'), ('td', 'aria-hidden="true"'),
])
def test_electronshik_ignores_hidden_stock_and_ancestors(element, attrs):
    html = f'''<h1>{MPN}</h1><table id="offers"><tbody><tr>
      <td class="offer-header-avail">20 шт</td>
    </tr></tbody></table>'''
    card = dko.parse_card(html.replace('<' + element, f'<{element} {attrs}'))
    assert (card['status'], card['available']) == ('unknown', None)


def test_electronshik_skips_unavailable_rows_and_hidden_text():
    html = f'''<h1>{MPN}</h1><table id="offers">
      <tr><td class="offer-header-avail">Нет в наличии</td></tr>
      <tr><td class="offer-header-avail"><span hidden>900</span>7 шт</td></tr>
    </table>'''
    card = dko.parse_card(html)
    assert (card['status'], card['available']) == ('in_stock', 7)


@pytest.mark.parametrize('first', [
    '<th class="offer-header-avail">Остаток</th>',
    '<td class="offer-header-avail">0 шт.</td>',
    '<td class="offer-header-avail">2 шт.</td>',
    '<td class="offer-header-avail">менее 20 шт.</td>',
    '<td class="offer-header-avail">20 шт.</td><td class="offer-header-dt">Под заказ</td>',
])
def test_electronshik_selects_a_visible_row_covering_the_order(client, monkeypatch, first):
    url = 'https://www.electronshik.ru/item/ST/STM32H743ZIT6'
    html = f'''<h1>{MPN}</h1><table id="offers">
      <tr>{first}</tr>
      <tr><td class="offer-header-avail">12 шт.</td><td class="offer-header-dt">2 дня</td></tr>
    </table>'''
    body = lookup_card(client, monkeypatch, dko.store, url, html, 5)
    assert body['recommended'] == url
    offer, = body['offers']
    assert (offer['status'], offer['available'], offer['delivery']) == ('in_stock', 12, '2 дня')


def test_electronshik_does_not_add_stock_across_warehouses(client, monkeypatch):
    html = f'''<h1>{MPN}</h1><table id="offers">
      <tr><td class="offer-header-avail">2 шт.</td></tr>
      <tr><td class="offer-header-avail">4 шт.</td></tr>
    </table>'''
    body = lookup_card(client, monkeypatch, dko.store,
                       'https://www.electronshik.ru/item/ST/STM32H743ZIT6', html, 5)
    assert body['recommended'] is None
    offer, = body['offers']
    assert (offer['status'], offer['available']) == ('short', 4)


def test_electronshik_hidden_stock_never_recommended(client, monkeypatch):
    url = 'https://www.electronshik.ru/item/ST/STM32H743ZIT6'
    html = f'''<h1 class="item-page_name">{MPN} / ST</h1>
    <table><tbody id="offers">
      <tr class="dms_offer element-invisible--seo-friendly">
        <td class="offer-header-avail">120630 шт</td>
        <td class="offer-header-dt">—</td>
      </tr>
      <tr><td><div class="storage_search">Поиск по складам...</div></td></tr>
    </tbody></table>'''
    body = lookup_card(client, monkeypatch, 'dko_electronshik', url, html, 5)
    offer, = body['offers']
    assert body['recommended'] is None
    assert offer['url'] == url
    assert (offer['status'], offer['stock'], offer['available']) == ('unknown', None, None)

    visible = '<tr><td class="offer-header-avail">7 шт</td></tr>'
    card = dko.parse_card(html.replace('</tbody>', visible + '</tbody>'))
    assert (card['status'], card['available']) == ('in_stock', 7)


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


@pytest.mark.parametrize('platan_id', ['2014989410', 'ps2017440366'])
def test_new_store_urls_are_exported_to_excel(client, platan_id):
    from openpyxl import load_workbook
    from tests.test_bom_processing import make_json

    urls = {
        'platan': f'https://www.platan.ru/cgi-bin/qwery.pl/id={platan_id}',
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

    data['excel_columns'] = [f'ai_{store}' for store in urls]
    result = client.post('/download_excel', json=data)
    ws = load_workbook(BytesIO(result.data)).active
    assert [cell.value for cell in ws[1][3:]] == data['excel_columns']
    assert [cell.value for cell in ws[2][3:]] == data['excel_columns']
    assert [cell.hyperlink.target for cell in ws[2][3:]] == list(urls.values())

    for store, url in urls.items():
        bad = dict(data, store_urls={store: [url + '/extra']})
        assert client.post('/download_excel', json=bad).status_code == 400
    bad = dict(data, store_urls={dko.store: ['https://www.electronshik.ru/item/../X']})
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
    assert price_of(parse_html('<span>1&nbsp;076,48 ₽</span>').span) == 1076.48
    assert price_of(parse_html('<meta content="1,076.48">').meta) == 1076.48
    assert price_of(parse_html('<span>1001.28</span>').span) == 1001.28


def test_number_of_does_not_append_unrelated_counts():
    assert number_of(parse_html('<span>1&nbsp;144 шт (2 уп.)</span>').span) == 1144
    assert number_of(parse_html('<span>1 144 357шт.</span>').span) == 1144357


@pytest.mark.parametrize('html, expected', [
    ('<span>В наличии: 1&nbsp;144 шт. (2 уп.)</span>', 1144),
    ('<span>7шт.</span>', 7),
    ('<span data-amount="15"></span>', 15),
    ('<span>Осталось 0 шт.</span>', 0),
])
def test_stock_count_accepts_exact_quantities(html, expected):
    assert stock_count(parse_html(html).span) == expected


def test_generic_captcha_widget_is_not_an_access_challenge():
    assert not is_challenge(parse_html('<div class="captcha"></div><h1>Товар</h1>'))
    assert is_challenge(parse_html('<form id="captcha"></form>'))


@pytest.mark.parametrize('term, stock', [
    ('Нет в наличии', '0 шт'), ('Нет в наличии', '—'), ('В наличии', '0 шт'),
    ('В наличии нет', '20 шт'), ('В наличии: нет', '20 шт'), ('В наличии', 'нет'),
    ('В наличии сейчас нет', '20 шт'),
])
def test_promelec_drops_unavailable_rows(term, stock):
    html = f'<h1>{MPN}</h1><ul class="table-popup-list">{warehouse(term, stock)}</ul>'
    assert promelec.parse_card(html) is None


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
