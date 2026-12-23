from base64 import b64encode
from io import BytesIO
import json
from types import SimpleNamespace
from urllib.error import HTTPError

import pytest
from openpyxl import load_workbook

from Stores.ai import credentials, model as ai_model, service, transport
from tests.test_bom_processing import make_json
from tests.test_chipdip import MPN, URL, completion
from web_controller import app


PART = {'name': MPN, 'query': MPN}
OFFER = {'title': MPN, 'url': URL, 'info': 'ST Microelectronics'}


@pytest.fixture
def client(monkeypatch):
    html = f'<div id="content_main"><h1>{MPN}, МК</h1><div id="ordering">В наличии 20 шт.</div></div>'
    monkeypatch.setattr('Stores.ai.cards.fetch', lambda *args: html)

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
    monkeypatch.setattr(
        transport, 'urlopen', lambda *a, **kw: pytest.fail('unexpected network')
    )
    service.reset_cache()
    service.reset_usage()
    with app.test_client() as client:
        yield client


def headers(key='user-key', folder='user-folder'):
    return {'X-AI-Api-Key': key, 'X-AI-Folder-Id': folder}


def enable_server(monkeypatch):
    monkeypatch.setenv('YANDEX_API_KEY', 'server-key')
    monkeypatch.setenv('YANDEX_FOLDER_ID', 'server-folder')


def search_xml():
    return f'''<yandexsearch><response><results><grouping><group>
    <doc><url>{URL}</url><title>{MPN}, МК</title>
    <passages><passage>ST</passage></passages></doc>
    </group></grouping></results></response></yandexsearch>'''


def test_request_headers_take_priority_over_environment():
    request = SimpleNamespace(headers=headers())
    resolved = credentials.resolve(
        request,
        {'YANDEX_API_KEY': 'server-key', 'YANDEX_FOLDER_ID': 'server-folder'},
    )
    assert resolved.api_key == 'user-key'
    assert resolved.folder_id == 'user-folder'
    assert resolved.source == 'request'
    assert 'user-key' not in repr(resolved)


def test_environment_is_the_fallback_and_missing_values_are_unconfigured():
    resolved = credentials.resolve(
        None,
        {'YANDEX_API_KEY': 'server-key', 'YANDEX_FOLDER_ID': 'server-folder'},
    )
    assert (resolved.api_key, resolved.folder_id, resolved.source) == (
        'server-key',
        'server-folder',
        'server',
    )
    assert credentials.resolve(None, {'YANDEX_API_KEY': 'server-key'}) is None
    assert credentials.resolve(SimpleNamespace(headers={}), {}) is None


def test_status_reports_request_key_and_server_configuration(client, monkeypatch):
    assert client.get('/ai/status').json == {
        'enabled': True,
        'server_configured': False,
        'request_key': False,
        'stores': ['chipdip'],
        'model': 'yandexgpt/latest',
    }
    enable_server(monkeypatch)
    body = client.get('/ai/status', headers=headers()).json
    assert body['server_configured'] is True
    assert body['request_key'] is True
    assert body['stores'] == ['chipdip']


def test_verify_uses_request_key_without_environment(client, monkeypatch):
    calls = []

    def respond(req, timeout):
        calls.append(req)
        assert req.get_header('Authorization') == 'Api-Key user-key'
        assert req.get_header('Openai-project') == 'user-folder'
        return BytesIO(json.dumps(completion('ok')).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    response = client.post('/ai/verify', headers=headers())
    assert response.json == {'ok': True, 'model': 'yandexgpt/latest'}
    assert len(calls) == 1
    assert client.post('/ai/verify').status_code == 401


def test_lookup_uses_browser_key_and_caches_repeated_groups(client, monkeypatch):
    calls = []

    def respond(req, timeout):
        calls.append(req.full_url)
        body = json.loads(req.data)
        assert req.get_header('Authorization') == 'Api-Key user-key'
        if req.full_url == transport.SEARCH_URL:
            assert body['folderId'] == 'user-folder'
            return BytesIO(json.dumps({'rawData': b64encode(search_xml().encode()).decode()}).encode())
        assert body['model'] == 'gpt://user-folder/yandexgpt/latest'
        return BytesIO(json.dumps(completion('{"id":1,"match":"exact","reason":"OK"}')).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    first = client.post('/ai/lookup', headers=headers(), json=PART)
    assert first.status_code == 200
    assert first.json['recommended'] == URL
    assert first.json['cached'] is False
    assert first.json['api_calls'] == 2
    assert len(calls) == 2

    second = client.post('/ai/lookup', headers=headers(), json=PART)
    assert second.json['cached'] is True
    assert second.json['api_calls'] == 0
    assert len(calls) == 2


def test_lookup_without_key_is_rejected(client):
    response = client.post('/ai/lookup', json=PART)
    assert response.status_code == 401
    assert 'ключ' in response.json['error'].lower()


def test_header_key_overrides_environment_in_lookup(client, monkeypatch):
    enable_server(monkeypatch)

    def respond(req, timeout):
        assert req.get_header('Authorization') == 'Api-Key user-key'
        body = json.loads(req.data)
        if req.full_url == transport.SEARCH_URL:
            assert body['folderId'] == 'user-folder'
            return BytesIO(json.dumps({'rawData': b64encode(search_xml().encode()).decode()}).encode())
        return BytesIO(json.dumps(completion('{"id":0,"match":"unknown","reason":""}')).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    assert client.post('/ai/lookup', headers=headers(), json=PART).status_code == 200


def test_model_name_is_configurable(client, monkeypatch):
    monkeypatch.setenv('AI_MODEL', 'yandexgpt-lite/latest')

    def respond(req, timeout):
        if req.full_url == transport.SEARCH_URL:
            return BytesIO(json.dumps({'rawData': b64encode(search_xml().encode()).decode()}).encode())
        assert json.loads(req.data)['model'] == 'gpt://user-folder/yandexgpt-lite/latest'
        return BytesIO(json.dumps(completion('{"id":1,"match":"exact","reason":"OK"}')).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    assert client.post('/ai/lookup', headers=headers(), json=PART).status_code == 200


def test_broken_json_is_retried_once_and_keeps_offers(client, monkeypatch):
    enable_server(monkeypatch)
    replies = iter(['not json', '{"id":1,"match":"exact","reason":"OK"}'])

    def post(*args, **kwargs):
        return completion(next(replies))

    monkeypatch.setattr(transport, 'post', post)
    result = client.post('/chipdip', json={**PART, 'offers': [OFFER]}).json
    assert result['recommended'] == URL
    assert result['match'] == 'exact'

    monkeypatch.setattr(transport, 'post', lambda *a, **k: completion('not json'))
    result = client.post(
        '/chipdip', json={**PART, 'query': 'second', 'offers': [OFFER]}
    ).json
    assert result['offers']
    assert result['recommended'] is None
    assert result['warning']


def test_daily_limit_returns_429_without_calling_the_network(client, monkeypatch):
    enable_server(monkeypatch)
    monkeypatch.setenv('AI_DAILY_LIMIT', '1')

    def respond(req, timeout):
        if req.full_url == transport.SEARCH_URL:
            return BytesIO(json.dumps({'rawData': b64encode(search_xml().encode()).decode()}).encode())
        return BytesIO(json.dumps(completion('{"id":1,"match":"exact","reason":"OK"}')).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    first = client.post('/ai/lookup', json={**PART, 'query': 'one'})
    assert first.status_code == 200
    second = client.post('/ai/lookup', json={**PART, 'query': 'two'})
    assert second.status_code == 429
    assert 'лимит' in second.json['error'].lower()


def test_cache_disabled_by_ttl(client, monkeypatch):
    enable_server(monkeypatch)
    monkeypatch.setenv('AI_CACHE_TTL', '0')
    calls = []

    def respond(req, timeout):
        calls.append(req.full_url)
        if req.full_url == transport.SEARCH_URL:
            return BytesIO(json.dumps({'rawData': b64encode(search_xml().encode()).decode()}).encode())
        return BytesIO(json.dumps(completion('{"id":0,"match":"unknown","reason":""}')).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    client.post('/ai/lookup', json=PART)
    client.post('/ai/lookup', json=PART)
    assert len(calls) == 4


def test_excel_accepts_store_urls_and_rejects_unknown_stores(client):
    data = make_json(MPN + ';1\nRA-08H;2')
    data.update(excel_columns=['store_chipdip'], store_urls={'chipdip': [URL, None]})
    result = client.post('/download_excel', json=data)
    assert result.status_code == 200
    ws = load_workbook(BytesIO(result.data)).active
    assert ws['D2'].hyperlink.target == URL
    assert ws['D3'].hyperlink.target.startswith('https://www.chipdip.ru/search?')

    for store_urls in (
        {'chipdip': ['https://evil.example/product/1', None]},
        {'unknown': [None, None]},
        {'chipdip': [URL]},
        {'chipdip': 'not-a-list'},
    ):
        bad = dict(data, store_urls=store_urls)
        assert client.post('/download_excel', json=bad).status_code == 400


def test_store_urls_wins_over_legacy_chipdip_urls(client):
    data = make_json(MPN + ';1')
    data.update(
        excel_columns=['store_chipdip'],
        chipdip_urls=[URL],
        store_urls={'chipdip': [None]},
    )
    ws = load_workbook(BytesIO(client.post('/download_excel', json=data).data)).active
    assert ws['D2'].hyperlink.target.startswith('https://www.chipdip.ru/search?')


def test_verify_respects_switch_and_shared_limit(client, monkeypatch):
    enable_server(monkeypatch)
    monkeypatch.setenv('AI_ENABLED', 'false')
    assert client.post('/ai/verify').status_code == 503
    assert service.usage() == 0
    monkeypatch.setenv('AI_ENABLED', 'true')
    monkeypatch.setenv('AI_DAILY_LIMIT', '1')
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: BytesIO(b'{}'))
    assert client.post('/ai/verify').status_code == 200
    assert service.usage() == 1
    blocked = client.post('/ai/verify')
    assert blocked.status_code == 429
    assert blocked.json['api_calls'] == 0
    assert client.post('/ai/lookup', json=PART).status_code == 429


@pytest.mark.parametrize('limit, expected', [(1, 1), (2, 2)])
def test_invalid_model_answer_charges_each_attempt(client, monkeypatch, limit, expected):
    monkeypatch.setenv('AI_DAILY_LIMIT', str(limit))
    calls = []

    def respond(req, timeout):
        calls.append(req)
        reply = 'invalid' if len(calls) == 1 else '{"id":1,"match":"exact"}'
        return BytesIO(json.dumps(completion(reply)).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    result = client.post('/ai/lookup', headers=headers(), json={**PART, 'offers': [OFFER]}).json
    assert result['api_calls'] == len(calls) == service.usage() == expected
    assert result['recommended'] == (URL if limit == 2 else None)
    if limit == 1:
        assert 'лимит' in result['warning']


@pytest.mark.parametrize('code, limit, expected', [
    (401, 2, 1), (403, 2, 1), (400, 2, 1), (503, 2, 2), (503, 1, 1),
])
def test_http_retries_and_error_count(client, monkeypatch, code, limit, expected):
    monkeypatch.setenv('AI_DAILY_LIMIT', str(limit))
    monkeypatch.setattr(transport.time, 'sleep', lambda seconds: None)
    calls = []

    def fail(req, timeout):
        calls.append(req)
        raise HTTPError(req.full_url, code, 'error', {}, None)

    monkeypatch.setattr(transport, 'urlopen', fail)
    response = client.post('/ai/lookup', headers=headers(), json=PART)
    assert response.status_code >= 400
    assert response.json['api_calls'] == service.usage() == len(calls) == expected


def test_cache_isolated_by_key_and_folder(client, monkeypatch):
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: BytesIO(
        json.dumps(completion('{"id":1}')).encode()
    ))
    for key, folder in [('a', 'one'), ('b', 'one'), ('b', 'two')]:
        for cached in (False, True):
            response = client.post('/ai/lookup', headers=headers(key, folder),
                                   json={**PART, 'offers': [OFFER]})
            assert response.json['cached'] is cached
            assert response.json['api_calls'] == int(not cached)
    assert service.usage() == 3


@pytest.mark.parametrize('field, value', [
    ('price', -1), ('price', True), ('price', float('nan')), ('price', float('inf')),
    ('step', 0), ('step', 1.5), ('min_lot', False), ('min_lot', '10'),
])
def test_invalid_offer_numbers(client, field, value):
    response = client.post('/ai/lookup', json={**PART, 'offers': [{**OFFER, field: value}]})
    assert response.status_code == 400


def card(stock, title=MPN):
    return f"""<div id="content_main"><h1>{title}</h1>
    <div id="ordering">{stock}
    <input class="ordering__value_quantity" data-min="5" data-step="5">
    </div></div>""".encode()


def lookup_pages(client, monkeypatch, pages, **params):
    docs = [dict(OFFER, url=URL + str(i)) for i in range(len(pages))]
    monkeypatch.setattr(service.search, 'search', lambda *a: docs)
    monkeypatch.setattr(service.cards, 'fetch', lambda p, url, t: pages[int(url[len(URL):])])
    monkeypatch.setattr(ai_model, 'recommend', lambda *a: {'id': 1, 'match': 'exact', 'reason': 'OK'})
    return client.post('/ai/lookup', headers=headers(), json={**PART, **params}).json


def test_checks_before_shortlist_and_rejects_invalid_cards(client, monkeypatch):
    pages = [
        b'', b'<html></html>', card('Нет в наличии'), card('В наличии 0 шт.'),
        card('Снят с производства'), card('В наличии 20 шт.', MPN + 'TR'),
        card('В наличии 9 шт.'), card('Под заказ, 2 дня'), None,
        card('В наличии 1 200 шт.'),
    ]
    result = lookup_pages(client, monkeypatch, pages, quantity=6)
    assert result['recommended'] == URL + '9'
    assert [o['status'] for o in result['offers']] == ['in_stock', 'unchecked', 'order', 'short']
    assert result['offers'][0]['available'] == 1200
    assert result['offers'][0]['required'] == 10
    assert result['offers'][2]['delivery'] == '2 дня'


def test_cache_separates_quantities_and_allows_refresh(client, monkeypatch):
    assert lookup_pages(client, monkeypatch, [card('В наличии 5 шт.')])['recommended']
    assert not lookup_pages(client, monkeypatch, [card('В наличии 5 шт.')], quantity=6)['recommended']
    assert lookup_pages(client, monkeypatch, [b''])['cached']
    assert not lookup_pages(client, monkeypatch, [b''], refresh=True)['offers']


def test_unverified_snippet_is_only_a_suggestion(client, monkeypatch):
    monkeypatch.setitem(OFFER, 'info', 'В наличии 500 шт.')
    response = lookup_pages(client, monkeypatch, [None])
    assert response['recommended'] is None
    assert response['suggested'] == URL + '0'
    assert response['offers'][0]['status'] == 'unchecked'
    monkeypatch.setitem(OFFER, 'info', 'Нет в наличии')
    assert not lookup_pages(client, monkeypatch, [None], refresh=True)['offers']


def test_retry_uses_original_name_and_skips_duplicate_links(client, monkeypatch):
    calls = []
    def search(term, *args):
        calls.append(term)
        return [OFFER] if term == MPN else []
    monkeypatch.setattr(service.search, 'search', search)
    monkeypatch.setattr(ai_model, 'recommend', lambda *a: {'id': 1, 'match': 'analog', 'reason': ''})
    result = client.post('/ai/lookup', headers=headers(), json={**PART, 'query': 'another'}).json
    assert calls == ['another', MPN]
    assert result['offers'] and not result['recommended']


@pytest.mark.parametrize('code,expected', [(403, None), (429, None), (404, b''), (410, b''), (302, b'')])
def test_card_http_failures_do_not_forward_keys_or_follow_redirects(monkeypatch, code, expected):
    from Stores.ai import cards, registry
    monkeypatch.setattr(cards, '_blocked_until', {})
    calls = []
    def fail(request, timeout):
        calls.append(request.full_url)
        assert not request.has_header('Authorization')
        raise HTTPError(URL, code, 'error', {}, None)
    monkeypatch.setattr(cards._opener, 'open', fail)
    provider = registry.get('chipdip')
    assert cards.fetch(provider, 'https://example.org/product/x', 1) is None
    assert cards.fetch(provider, URL, 1) == expected
    if code in (403, 429):
        assert cards.fetch(provider, URL, 1) is None
    assert calls == [URL]


@pytest.mark.parametrize('query,title,ok', [
    ('10кОм 1% 0603', 'Резистор 0603 10 kOhm ±1%', True),
    ('10кОм 1% 0603', 'Резистор 0603 10 кОм 5%', False),
    ('10кОм 1% 0603', 'Резистор 0805 10 кОм 1%', False),
    ('10кОм 1% 0603', 'Резистор 0603 100 кОм 1%', False),
    ('10кОм 1% 0603', 'Конденсатор 0603 100 нФ', False),
    ('0,1мкФ 16В X7R', '100 nF 16 V X7R', True),
    ('0,1мкФ 16В X7R', '100 nF 16 V X5R', False),
    ('0,1мкФ 16В X7R', '100 nF 6.3 V X7R', False),
    ('0,1мкФ 16В X7R', '100 nF', True),
])
def test_explicit_parameter_conflicts(query, title, ok):
    from Stores.ai.parameters import compatible, parameters
    assert compatible(parameters(query), title) is ok


def test_access_challenge_is_not_a_product_or_a_dead_link(client, monkeypatch):
    result = lookup_pages(client, monkeypatch, [b'<form id="captcha"></form>'])
    assert result['offers'][0]['status'] == 'unchecked'
    assert not result['recommended']
