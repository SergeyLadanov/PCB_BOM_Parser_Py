from base64 import b64encode
from io import BytesIO
import json
from urllib.error import HTTPError

import pytest
from openpyxl import load_workbook

from Stores import chipdip_lookup as lookup
from Stores.ai import model as ai_model
from Stores.ai import service as ai_service
from Stores.ai import transport
from tests.test_bom_processing import make_json
from web_controller import app


MPN = 'STM32H743ZIT6'
URL = 'https://www.chipdip.ru/product/stm32h743zit6-st-microelectronics-8003138336'
PART = {'name': MPN, 'query': MPN}
OFFER = {'title': MPN, 'url': URL, 'info': 'ST Microelectronics'}


def api_offer(**values):
    return {
        'id': 1,
        'url': URL,
        'title': MPN,
        'info': 'ST Microelectronics',
        'mpn': MPN,
        'price': None,
        'stock': None,
        'delivery': None,
        'min_lot': None,
        'step': None,
        **values,
    }


@pytest.fixture
def client(monkeypatch):
    html = f'<div id="content_main"><h1>{MPN}, МК</h1><div id="ordering">В наличии 20 шт.</div></div>'
    monkeypatch.setattr('Stores.ai.cards.fetch', lambda *args: html)

    monkeypatch.delenv('YANDEX_API_KEY', raising=False)
    monkeypatch.delenv('YANDEX_FOLDER_ID', raising=False)
    monkeypatch.delenv('AI_DAILY_LIMIT', raising=False)
    monkeypatch.delenv('AI_CACHE_TTL', raising=False)
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: pytest.fail('unexpected network'))
    ai_service.reset_cache()
    ai_service.reset_usage()
    with app.test_client() as client:
        yield client


def enable(monkeypatch):
    monkeypatch.setenv('YANDEX_API_KEY', 'test-key')
    monkeypatch.setenv('YANDEX_FOLDER_ID', 'folder')


def completion(text):
    return {'choices': [{'message': {'content': text}}]}


def test_search_and_model(client, monkeypatch):
    enable(monkeypatch)
    xml = f'''<yandexsearch><response><results><grouping><group>
    <doc><url>{URL}?from=search</url><title><hlword>{MPN}</hlword>, МК</title>
    <passages><passage>Бренд <hlword>ST</hlword></passage></passages></doc>
    <doc><url>{URL}</url><title>duplicate</title></doc>
    <doc><url>https://www.chipdip.ru/search?x=1</url><title>search</title></doc>
    </group></grouping></results></response></yandexsearch>'''
    calls = []

    def respond(req, timeout):
        calls.append(req.full_url)
        assert req.get_header('Authorization') == 'Api-Key test-key'
        body = json.loads(req.data)
        assert timeout > 0
        if req.full_url == transport.SEARCH_URL:
            assert body['query']['queryText'] == MPN + ' site:www.chipdip.ru'
            assert body['folderId'] == 'folder'
            result = {'rawData': b64encode(xml.encode()).decode()}
        else:
            assert body['model'] == 'gpt://folder/yandexgpt/latest'
            assert URL not in str(body)
            assert 'quantity' not in str(body)
            result = completion('{"id":1,"match":"exact","reason":"Артикул совпадает"}')
        return BytesIO(json.dumps(result).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    assert client.get('/chipdip').json == {'configured': True}
    res = client.post('/chipdip', json={**PART, 'quantity': 2, 'designator': 'DD1'})
    assert res.json == {
        'store': 'chipdip',
        'offers': [api_offer(title=MPN + ', МК', info='Бренд ST', stock='В наличии 20 шт.',
                             status='in_stock', available=20, required=2)],
        'recommended': URL,
        'match': 'exact',
        'reason': 'Артикул совпадает',
        'cached': False,
        'api_calls': 2,
        'warning': None,
    }
    assert calls == [transport.SEARCH_URL, transport.MODEL_URL]


def test_supplied_offers_without_key(client):
    assert client.get('/chipdip').json == {'configured': False}
    assert client.post('/chipdip', json=PART).status_code == 401
    res = client.post('/chipdip', json={**PART, 'offers': [OFFER]})
    assert res.json == {
        'store': 'chipdip',
        'offers': [api_offer()],
        'recommended': None,
        'match': 'unknown',
        'reason': '',
        'cached': False,
        'api_calls': 0,
        'warning': None,
    }


def test_model_receives_stock_and_delivery(client, monkeypatch):
    enable(monkeypatch)
    second = URL.replace('stm32h743zit6', 'stm32h743zit6-alt')
    seen = {}

    def post(url, body, credentials, timeout=20):
        seen['body'] = body
        return completion('{"id":2,"match":"exact","reason":"В наличии, 2 дня"}')

    monkeypatch.setattr(transport, 'post', post)
    terms = {'price': 12.50, 'min_lot': 10, 'step': 5}
    offers = [
        {**OFFER, **terms, 'stock': 'под заказ, 30 дней'},
        {**OFFER, 'url': second, 'stock': 'в наличии', 'delivery': '2 дня'},
    ]
    result = client.post('/chipdip', json={**PART, 'offers': offers}).json
    assert result['recommended'] == second
    assert result['offers'][0]['stock'] == 'под заказ, 30 дней'
    assert result['offers'][0]['delivery'] is None
    assert result['offers'][1]['delivery'] == '2 дня'

    assert 'наличи' in ai_model.PROMPT
    assert 'срок поставки' in ai_model.PROMPT
    prompt_offers = json.loads(seen['body']['messages'][1]['content'])['offers']
    for key, value in terms.items():
        assert prompt_offers[0][key] == result['offers'][0][key] == value
    assert prompt_offers[0]['stock'] == 'под заказ, 30 дней'
    assert prompt_offers[1]['delivery'] == '2 дня'
    assert URL not in json.dumps(seen['body'])


@pytest.mark.parametrize('url', [
    'http://www.chipdip.ru/product/1', 'https://www.chipdip.ru.evil.org/product/1',
    'https://www.chipdip.ru@evil.org/product/1', 'https://www.chipdip.ru/product/..',
    'https://www.chipdip.ru/catalog/1', 'javascript:alert(1)', 'https://www.chipdip.ru/product/x/x',
])
def test_reject_non_products(client, monkeypatch, url):
    enable(monkeypatch)
    result = client.post('/chipdip', json={**PART, 'offers': [{**OFFER, 'url': url}]})
    assert result.json['offers'] == []
    assert result.json['recommended'] is None
    data = make_json(MPN + ';1')
    assert client.post('/download_excel', json={**data, 'chipdip_urls': [url]}).status_code == 400


@pytest.mark.parametrize('value', ['null', 'bad', 'true', '99', '-1', '"https://example.com"'])
def test_invalid_recommendation_keeps_real_offers(client, monkeypatch, value):
    enable(monkeypatch)
    monkeypatch.setattr(
        ai_model.transport,
        'post',
        lambda *_args, **_kwargs: completion('{"id":' + value + '}'),
    )
    result = client.post('/chipdip', json={**PART, 'offers': [OFFER]}).json
    assert result['offers'] == [api_offer()]
    assert result['recommended'] is None
    assert result['warning']


@pytest.mark.parametrize('mpn', [MPN, 'MAX16054AZT+', 'MCP73831T-2ACI/OT', 'ESP32-WROOM-32'])
def test_full_part_number_without_cloud(client, mpn):
    titles = [mpn + 'TR', mpn + '-1', 'X' + mpn, mpn.lower() + ', описание']
    offers = [dict(OFFER, title=title) for title in titles]
    result = client.post('/chipdip', json={'name': mpn, 'query': mpn, 'offers': offers}).json
    assert [offer['url'] for offer in result['offers']] == [offers[-1]['url']]
    assert result['offers'][0]['mpn'] == mpn


def test_parameter_search_keeps_candidates_for_review(client):
    part = {'name': '10k 1% 0603', 'query': '10кОм 1% 0603'}
    offer = dict(OFFER, title='RC0603FR-0710KL, резистор 10 кОм 1%')
    result = client.post('/chipdip', json={**part, 'offers': [offer]}).json
    assert [item['title'] for item in result['offers']] == [offer['title']]
    assert result['offers'][0]['mpn'] is None


def test_provider_failure(client, monkeypatch):
    enable(monkeypatch)

    def fail(*args, **kwargs):
        raise HTTPError(transport.MODEL_URL, 403, 'test-key', {}, None)

    monkeypatch.setattr(transport, 'urlopen', fail)
    for offers in (None, [OFFER]):
        response = client.post('/chipdip', json={**PART, 'offers': offers})
        assert response.status_code == (200 if offers else 401)
        assert b'test-key' not in response.data


@pytest.mark.parametrize('payload', [[], {}, {**PART, 'query': ' '}, {**PART, 'offers': [OFFER]*11}])
def test_invalid_inputs(client, payload):
    assert client.post('/chipdip', json=payload).status_code == 400


def test_selected_card_in_excel(client):
    data = make_json(MPN + ';1\nRA-08H;2')
    data.update(excel_columns=['store_chipdip'], chipdip_urls=[URL, None])
    result = client.post('/download_excel', json=data)
    ws = load_workbook(BytesIO(result.data)).active
    assert ws['D2'].hyperlink.target == URL
    assert ws['D3'].hyperlink.target.startswith('https://www.chipdip.ru/search?')
