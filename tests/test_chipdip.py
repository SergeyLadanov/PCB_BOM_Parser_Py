from io import BytesIO
import json
from urllib.error import HTTPError

import pytest
from openpyxl import load_workbook

from Stores.ai.providers.chipdip import provider
from Stores.ai import service as ai_service
from Stores.ai import transport
from tests.test_bom_processing import make_json
from web_controller import app


MPN = 'STM32H743ZIT6'
URL = 'https://www.chipdip.ru/product/stm32h743zit6-st-microelectronics-8003138336'
PART = {'name': MPN, 'query': MPN}
OFFER = {'title': MPN, 'url': URL, 'info': 'ST Microelectronics'}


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


def response(offers, urls=None):
    if urls is None:
        urls = [o['url'] for o in offers]
    data = {
        'status': 'completed',
        'output': [
            {'type': 'web_search_call', 'status': 'completed'},
            {'type': 'message', 'content': [{
                'type': 'output_text', 'text': json.dumps({'offers': offers}),
                'annotations': [{'type': 'url_citation', 'url': u} for u in urls],
            }]},
        ],
    }
    return BytesIO(json.dumps(data).encode())


def test_chipdip_route_uses_same_search(client, monkeypatch):
    assert not client.get('/chipdip').json['configured']
    assert client.post('/chipdip', json=PART).status_code == 401
    enable(monkeypatch)
    assert client.get('/chipdip').json['configured']
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **k: response([
        dict(OFFER, url=URL + '?source=ai', match='exact'), OFFER,
    ]))
    result = client.post('/chipdip', json=PART).json
    assert result['recommended'] == URL
    assert len(result['offers']) == 1


def test_no_supplied_offers_mode(client, monkeypatch):
    enable(monkeypatch)
    for route in ('/chipdip', '/ai/lookup'):
        assert client.post(route, json={**PART, 'offers': [OFFER]}).status_code == 400


@pytest.mark.parametrize('url', [
    'http://www.chipdip.ru/product/1', 'https://www.chipdip.ru.evil.org/product/1',
    'https://www.chipdip.ru@evil.org/product/1', 'https://www.chipdip.ru/product/..',
    'https://www.chipdip.ru/catalog/1', 'javascript:alert(1)', 'https://www.chipdip.ru/product/x/x',
])
def test_reject_non_products(client, monkeypatch, url):
    enable(monkeypatch)
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **k: response([dict(OFFER, url=url)]))
    monkeypatch.setattr('Stores.ai.cards.fetch', lambda *a: pytest.fail('untrusted URL'))
    result = client.post('/chipdip', json=PART)
    assert result.json['offers'] == []
    assert result.json['recommended'] is None
    data = make_json(MPN + ';1')
    assert client.post('/download_excel', json={**data, 'chipdip_urls': [url]}).status_code == 400


@pytest.mark.parametrize('mpn', [MPN, 'MAX16054AZT+', 'MCP73831T-2ACI/OT', 'ESP32-WROOM-32'])
def test_full_part_number_without_cloud(client, mpn):
    titles = [mpn + 'TR', mpn + '-1', 'X' + mpn, mpn.lower() + ', описание']
    offers = [dict(OFFER, title=title) for title in titles]
    result = provider.offers(mpn, offers)
    assert [item['title'] for item in result] == [titles[-1]]
    assert result[0]['mpn'] == mpn


def test_parameter_search_keeps_candidates_for_review(client, monkeypatch):
    enable(monkeypatch)
    monkeypatch.setattr('Stores.ai.cards.fetch', lambda *a: None)
    part = {'name': '10k 1% 0603', 'query': '10кОм 1% 0603'}
    offer = dict(OFFER, title='RC0603FR-0710KL, резистор 10 кОм 1%')
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **k: response([offer]))
    result = client.post('/chipdip', json=part).json
    assert [item['title'] for item in result['offers']] == [offer['title']]
    assert result['offers'][0]['mpn'] is None
    assert not result['recommended']


def test_provider_failure(client, monkeypatch):
    enable(monkeypatch)

    def fail(*args, **kwargs):
        raise HTTPError(transport.RESPONSES_URL, 403, 'test-key', {}, None)

    monkeypatch.setattr(transport, 'urlopen', fail)
    result = client.post('/chipdip', json=PART)
    assert result.status_code == 401
    assert b'test-key' not in result.data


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
