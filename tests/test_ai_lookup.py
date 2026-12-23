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


def test_lookup_without_key_or_extension_is_rejected(client):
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
