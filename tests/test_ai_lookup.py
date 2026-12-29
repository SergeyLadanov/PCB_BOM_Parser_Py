from io import BytesIO
import json
from types import SimpleNamespace
from urllib.error import HTTPError

import pytest
from openpyxl import load_workbook

from Stores.ai import credentials, service, transport
from tests.test_bom_processing import make_form, make_json
from tests.test_chipdip import MPN, URL, response as web_response
from web_controller import app


PART = {'name': MPN, 'query': MPN}
OFFER = {'title': MPN, 'url': URL, 'info': 'ST Microelectronics', 'match': 'exact'}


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


def verification():
    return BytesIO(json.dumps({'output': [{'type': 'message', 'content': [
        {'type': 'output_text', 'text': 'ok'}
    ]}]}).encode())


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
        'stores': ['chipdip', 'elitan', 'platan', 'promelec', 'dko_electronshik'],
        'model': 'aliceai-llm',
    }
    enable_server(monkeypatch)
    body = client.get('/ai/status', headers=headers()).json
    assert body['server_configured'] is True
    assert body['request_key'] is True
    assert body['stores'] == [
        'chipdip',
        'elitan',
        'platan',
        'promelec',
        'dko_electronshik',
    ]


def test_verify_uses_request_key_without_environment(client, monkeypatch):
    calls = []

    def respond(req, timeout):
        calls.append(req)
        assert req.get_header('Authorization') == 'Bearer user-key'
        assert req.get_header('X-project') == 'user-folder'
        assert 'tools' not in json.loads(req.data)
        return verification()

    monkeypatch.setattr(transport, 'urlopen', respond)
    response = client.post('/ai/verify', headers=headers())
    assert response.json == {'ok': True, 'model': 'aliceai-llm'}
    assert len(calls) == 1
    assert client.post('/ai/verify').status_code == 401


def test_lookup_uses_browser_key_and_caches_repeated_groups(client, monkeypatch):
    calls = []

    def respond(req, timeout):
        calls.append(req.full_url)
        body = json.loads(req.data)
        assert req.get_header('Authorization') == 'Bearer user-key'
        assert req.full_url == 'https://ai.api.cloud.yandex.net/v1/responses'
        assert req.get_header('X-project') == 'user-folder'
        assert body['model'] == 'gpt://user-folder/aliceai-llm'
        assert body['tool_choice'] == 'required'
        assert 'text' not in body and 'response_format' not in body
        assert body['store'] is False
        assert body['tools'] == [{
            'type': 'web_search', 'filters': {'allowed_domains': ['chipdip.ru']},
            'search_context_size': 'medium',
        }]
        assert json.loads(body['input']) == {
            **PART, 'site': 'chipdip.ru', 'quantity': 7
        }
        assert 'DD1' not in str(body) and 'user-key' not in str(body)
        return web_response([OFFER])

    enable_server(monkeypatch)
    monkeypatch.setattr(transport, 'urlopen', respond)
    body = {**PART, 'quantity': 7, 'designator': 'DD1'}
    first = client.post('/ai/lookup', headers=headers(), json=body)
    assert first.status_code == 200
    assert first.json['recommended'] == URL
    assert first.json['cached'] is False
    assert first.json['api_calls'] == 1
    second = client.post('/ai/lookup', headers=headers(), json=body)
    assert second.json['cached'] is True
    assert second.json['api_calls'] == 0
    assert len(calls) == 1


def assessment(answer):
    return BytesIO(json.dumps({'output': [{'type': 'message', 'content': [
        {'type': 'output_text', 'text': answer if isinstance(answer, str) else json.dumps(answer)}
    ]}]}).encode())


def test_elitan_uses_id_of_selected_lot():
    from Stores.ai.providers.elitan import _availability

    row = {'Ntovara': '410022', 'count_stock': 200, 'stock': [
        {'stock_cache': 100, 'id': 'a' * 32, 'term_delay': 5},
        {'stock_cache': 100, 'id': 'b' * 32, 'term_delay': 2},
    ]}
    assert _availability(row, 2)['lot_id'] == 'b' * 32
    row['stock'][1]['id'] = 'unknown'
    assert 'lot_id' not in _availability(row, 2)


def test_elitan_search_and_excel(client, monkeypatch):
    def respond(req, timeout):
        body = json.loads(req.data)
        assert json.loads(body['input'])['site'] == 'elitan.ru'
        assert 'tools' not in body and 'tool_choice' not in body
        if 'candidates' in json.loads(body['input']):
            return assessment({'id': None, 'reason': 'Недостаточно данных'})
        items = [
            {'title': 'SMRES/0805-4K7-F'},
            {'title': 'SMRES/0603-4K7-*', 'url': URL, 'match': 'exact', 'info': '0603'},
            {'title': 'SMRES/0603-4K7-*'},
            {'title': 'https://example.org'},
        ]
        return BytesIO(json.dumps({'output': [{'type': 'message', 'content': [
            {'type': 'output_text', 'text': json.dumps({'offers': items})}
        ]}]}).encode())

    monkeypatch.setattr(transport, 'urlopen', respond)
    def catalog(term, timeout):
        assert term == 'SMRES/0603-4K7-*'
        return [
            {'Ntovara': '457365', 'partname': 'SMRES/0603-4K75-F@NONAME'},
            {'Ntovara': '410022?bad', 'partname': 'SMRES/0603-4K7-F'},
            {'Ntovara': '410022', 'partname': 'SMRES/0603-4K7-<u>F</u>@NONAME'},
            {'Ntovara': 410022, 'partname': 'SMRES/0603-4K7-F'},
        ]

    monkeypatch.setattr('Stores.ai.providers.elitan._catalog', catalog)
    part = dict(store='elitan', name='4.7 кОм 0603', query='4.7 кОм 0603')
    result = client.post('/ai/lookup', headers=headers(), json=part).json
    assert result['recommended'] is None and result['store'] == 'elitan'
    assert result['api_calls'] == 2 and not result.get('suggested')
    assert result['reason'] == 'Недостаточно данных'
    offer, = result['offers']
    search = 'https://www.elitan.ru/price/index.php?find=SMRES%2F0603-4K7-*&delay=-1&mfg=all&seenform=y'
    link = 'https://www.elitan.ru/price/item410022'
    assert offer['title'] == 'SMRES/0603-4K7-F@NONAME'
    assert offer['url'] == link and offer['verified'] is False
    assert offer['match'] == 'unknown' and offer['info'] == '0603'
    assert client.post('/ai/lookup', headers=headers(), json=part).json['cached']
    data = make_json('4.7 кОм 0603;1')
    data.update(excel_columns=['store_elitan', 'store_chipdip'],
                store_urls={'elitan': [link], 'chipdip': [URL]})
    ws = load_workbook(BytesIO(client.post('/download_excel', json=data).data)).active
    assert ws['D2'].hyperlink.target == link
    assert ws['E2'].hyperlink.target == URL
    for invalid in (search, URL, link + '&extra=1', link.replace('elitan.ru', 'elitan.ru.invalid')):
        data['store_urls']['elitan'] = [invalid]
        assert client.post('/download_excel', json=data).status_code == 400


@pytest.mark.parametrize('name,query,term,good,bad', [
    ('STM32H743ZIT6', '', '', 'STM32H743ZIT6<u></u>@ST', 'STM32H743ZIT6TR@ST'),
    ('HC-49S 8 МГц', '', '', 'HC49S-8.000MHz-20pF@OEM', 'HC49SMD-8MHz@OEM'),
    ('HC-49S 8 МГц', '', '', 'HC49S-8.0MHZ@OEM', 'HC49S-8.1MHZ@OEM'),
    ('100uF 10% 10V Tantalum Case D', '100мкФ 10% 10В Тип D', 'SMTCAP/D-10-100.0-K-*',
     'TAJD107K010RNJ@KYOCERA, SMTCAP/D-10-100.0-K-0R9', 'SMTCAP/C-10-100.0-K@NONAME'),
    ('10uF 10% 16V Tantalum Case A', '10мкФ 10% 16В Тип A', 'SMTCAP/A-16-10.0-K-*',
     'SMTCAP/A-16-10.0-K@NONAME', 'SMTCAP/A-16-10.0-M@NONAME'),
    ('0.1uF 1% 16V X7R 0603', '0.1мкФ 1% 16В X7R 0603', 'SMCCAP/0603-16-0.1-F-X7R',
     'SMCCAP/0603-16-0.1-F-X7R@OEM', 'SMCCAP/0603-16-0.1-K-X7R@OEM'),
])
def test_elitan_direct(client, monkeypatch, name, query, term, good, bad):
    def assess(req, timeout):
        body = json.loads(req.data)
        candidate, = json.loads(body['input'])['candidates']
        assert 'tools' not in body
        return assessment({'id': candidate['id'], 'reason': 'Совпадает'})

    monkeypatch.setattr(transport, 'urlopen', assess)
    def catalog(value, timeout):
        assert value == (term or name)
        return [dict(Ntovara=i, partname=x.split(',')[0], partname_full=x)
                for i, x in enumerate([bad, good], 1)]

    monkeypatch.setattr('Stores.ai.providers.elitan._catalog', catalog)
    part = dict(store='elitan', name=name, query=query or name, catalog_term=term)
    result = client.post('/ai/lookup', headers=headers(), json=part).json
    assert result['api_calls'] == 1
    assert result['suggested'] == result['offers'][0]['url']
    assert result['recommended'] is None and result['reason'] == 'Совпадает'
    assert result['offers'][0]['verified'] is False
    assert [o['url'] for o in result['offers']] == ['https://www.elitan.ru/price/item2']


@pytest.mark.parametrize('alias', [
    'SMRES/0603-4K7-F', 'SMCCAP/0603-16-0.1-K-X7R', 'SMTCAP/D-10-100.0-K-0R9',
])
def test_elitan_exact_alias_in_full_name(client, monkeypatch, alias):
    def catalog(term, timeout):
        assert term == alias
        return [
            dict(Ntovara=1, partname='OTHER@OEM', partname_full=f'OTHER@OEM, {alias}X'),
            dict(Ntovara=2, partname='MPN123@OEM', partname_full=f'MPN123@OEM, {alias}@OEM'),
        ]

    def assess(req, timeout):
        candidate, = json.loads(json.loads(req.data)['input'])['candidates']
        assert candidate['marking'] == 'MPN123'
        assert alias in candidate['description']
        return assessment({'id': candidate['id']})

    monkeypatch.setattr('Stores.ai.providers.elitan._catalog', catalog)
    monkeypatch.setattr(transport, 'urlopen', assess)
    part = dict(store='elitan', name=alias, query=alias)
    result = client.post('/ai/lookup', headers=headers(), json=part).json
    assert result['suggested'] == 'https://www.elitan.ru/price/item2'


def test_elitan_marking_and_formatted_assessment(client, monkeypatch):
    def respond(req, timeout):
        candidate, = json.loads(json.loads(req.data)['input'])['candidates']
        assert candidate['marking'] == MPN
        return assessment('```json\n{"id":"1","reason":"Артикул совпадает"}\n```')

    monkeypatch.setattr(transport, 'urlopen', respond)
    monkeypatch.setattr('Stores.ai.providers.elitan._catalog',
                        lambda *args: [dict(Ntovara=17, partname=MPN + '@ST')])
    result = client.post('/ai/lookup', headers=headers(), json=dict(PART, store='elitan')).json
    assert result['suggested'] == 'https://www.elitan.ru/price/item17'
    assert result['reason'] == 'Артикул совпадает'


def test_elitan_assessment_failure_keeps_links_and_allows_retry(client, monkeypatch):
    monkeypatch.setattr('Stores.ai.providers.elitan._catalog',
                        lambda *args: [dict(Ntovara=1, partname=MPN)])
    answers = iter([BytesIO(b'{}'), assessment({'id': 1})])
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: next(answers))
    part = dict(PART, store='elitan')
    first = client.post('/ai/lookup', headers=headers(), json=part).json
    assert not first.get('suggested') and first['reason']
    assert first['assessment_failed']
    retry = client.post('/ai/lookup', headers=headers(), json=part).json
    assert retry['suggested'] == first['offers'][0]['url']


@pytest.mark.parametrize('note, expected', [
    ('SPDT, coil 12V, contacts 5V DC', False),
    ('SPDT, coil voltage: 5V, contacts 12V DC', True),
    ('SPDT, 12V coil, 5V contacts', False),
    ('SPDT, contacts 5V DC', False),
    ('Реле SPDT, напряжение катушки: 12 В, контакты 5 В', False),
    ('Реле SPDT, катушка 5 В, контакты 12 В', True),
    ('Реле SPDT, обмотка 4,5 В, контакты 5 В', False),
    ('Реле SPDT 5V 12V', False),
])
def test_elitan_relay_coil_voltage(note, expected):
    from Stores.ai.providers.elitan import _matches
    assert _matches('Relay 5V SPDT', 'RELAY@OEM', {'bignote': note}) is expected


def test_elitan_relay_retry(client, monkeypatch):
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: assessment({'id': 99}))
    attempts = []

    def catalog(term, timeout):
        attempts.append(term)
        if len(attempts) == 1:
            raise TimeoutError
        return [dict(Ntovara=i, partname=f'R{i}', bignote=note)
                for i, note in enumerate(['Реле 15VDC SPDT', 'Реле 5VDC DPDT', 'Реле 5VDC SPDT'], 1)]

    monkeypatch.setattr('Stores.ai.providers.elitan._catalog', catalog)
    part = dict(store='elitan', name='Relay 5V SPDT', query='Relay 5V SPDT')
    result = client.post('/ai/lookup', headers=headers(), json=part).json
    assert attempts == [part['name']] * 2
    assert not result.get('suggested')
    assert [o['title'] for o in result['offers']] == ['R3']


@pytest.mark.parametrize('total,stocks,available,status,required,aggregate', [
    (8, [{'stock_cache': None, 'mincount': '2'}], 8, 'in_stock', 6, False),
    ('9', [{'min_count': '5', 'normoupakovka': '5'}], 9, 'short', 10, False),
    (20, [{'stock_cache': 20, 'normoupakovka': 100.0}], 20, 'short', 100, False),
    (20, [{'stock_cache': 20, 'mincount': '1 000'}], 20, 'short', 1000, False),
    (20, [{'stock_cache': 20, 'min_count': '1\u202f000'}], 20, 'short', 1000, False),
    (20, [{'stock_cache': 20, 'normoupakovka': '5.0'}], 20, 'in_stock', 10, False),
    (20, [{'stock_cache': 20, 'normoupakovka': 2.5}], 20, 'in_stock', 6, True),
    (20, [{'stock_cache': 20, 'mincount': '>10'}], 20, 'in_stock', 6, True),
    (20, [{'stock_cache': 20, 'min_count': '1 00'}], 20, 'in_stock', 6, True),
    (None, [{'stock_cache': 20, 'min_count': '?'}], None, 'unchecked', None, False),
    (30, [{'stock_cache': 20, 'mincount': '?', 'term_delay': 0},
          {'stock_cache': 10, 'term_delay': 2}], 10, 'in_stock', 6, False),
    (30, [{'stock_cache': '10', 'normoupakovka': '4', 'term_delay': '0'},
          {'stock_cache': '20', 'term_delay': '5'}], 10, 'in_stock', 8, False),
    (30, [{'stock_cache': '10', 'mincount': '15'},
          {'stock_cache': '20', 'term_delay': '5'}], 20, 'in_stock', 6, False),
    (77607, [{'stock_cache': None}, {'stock_cache': None}], 77607, 'in_stock', 6, True),
    (9, [{'stock_cache': '4'}, {'stock_cache': '5'}], 9, 'in_stock', 6, True),
    (4, [], 4, 'short', 6, True),
    ('>100', [], None, 'unchecked', None, False),
])
def test_elitan_stock_from_price_list(client, monkeypatch, total, stocks, available,
                                     status, required, aggregate):
    row = dict(Ntovara=17, partname='DWM1000@QORVO', count_stock=total, stock=stocks)
    monkeypatch.setattr('Stores.ai.providers.elitan._catalog', lambda *_: [row])
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: assessment({'id': 1}))
    body = dict(store='elitan', name='DWM1000', query='DWM1000', quantity=6)
    result = client.post('/ai/lookup', headers=headers(), json=body).json
    offer, = result['offers']
    assert offer['verified'] == (available is not None)
    assert (offer.get('available'), offer['status'], offer.get('required')) == (available, status, required)
    assert bool(offer.get('aggregate')) == aggregate
    assert bool(result['recommended']) == (status == 'in_stock' and not aggregate)
    if available:
        assert f'{available} шт.' in offer['stock']


def test_elitan_ignores_incoming_only(client, monkeypatch):
    row = dict(Ntovara=17, partname=MPN, count_stock=0, count_race=500)
    monkeypatch.setattr('Stores.ai.providers.elitan._catalog', lambda *_: [row])
    result = client.post('/ai/lookup', headers=headers(), json=dict(PART, store='elitan')).json
    assert not result['offers']


def test_elitan_mpn_and_store_setting(client, monkeypatch):
    from Stores.ai.registry import get
    offers = get('elitan').offers(MPN, [{'title': MPN + '-other'}, OFFER])
    assert [o['title'] for o in offers] == [MPN]
    monkeypatch.setenv('AI_STORES', 'chipdip')
    response = client.post('/ai/lookup', headers=headers(), json=dict(PART, store='elitan'))
    assert response.status_code == 400


def test_lookup_without_key_is_rejected(client):
    assert client.post('/ai/lookup', json=PART).status_code == 401


def test_model_name_is_configurable_and_cache_can_be_disabled(client, monkeypatch):
    monkeypatch.setenv('AI_MODEL', 'aliceai-llm-flash')
    monkeypatch.setenv('AI_CACHE_TTL', '0')
    enable_server(monkeypatch)

    def respond(req, timeout):
        assert json.loads(req.data)['model'] == 'gpt://server-folder/aliceai-llm-flash'
        return web_response([])

    monkeypatch.setattr(transport, 'urlopen', respond)
    for _ in range(2):
        result = client.post('/ai/lookup', json=PART)
        assert result.status_code == 200 and result.json['offers'] == []
    assert service.usage() == 2


@pytest.mark.parametrize('checked', [False, True])
def test_excel_preserves_enabled_ai_headers_without_autoselecting_cards(client, checked):
    stores = ['elitan', 'chipdip', 'platan', 'promelec', 'dko_electronshik']
    ai_columns = [f'ai_{store}' for store in stores]
    data = make_json('DD1,DD2;STM32H743ZIT6;2\nZQ1;HC-49S 8 МГц;1')
    elitan = 'https://www.elitan.ru/price/item410022'
    data.update(
        excel_columns=['designator', 'component_type', 'parameters',
                       *[f'store_{store}' for store in stores], *ai_columns],
        store_urls={'elitan': [elitan, None]} if checked else {},
    )
    response = client.post('/download_excel', json=data)
    assert response.status_code == 200
    ws = load_workbook(BytesIO(response.data)).active
    assert [cell.value for cell in ws[1][6:]] == stores + ai_columns
    assert [cell.value for cell in ws[2][6:11]] == ['ссылка'] * 5
    if checked:
        assert ws['L2'].value == 'ai_elitan'
        assert ws['L2'].hyperlink.target == elitan
    for cell in ws[2][12 if checked else 11:] + ws[3][11:]:
        assert cell.value is None and cell.hyperlink is None


def test_excel_separates_checked_cards_from_search_links(client):
    elitan = 'https://www.elitan.ru/price/item410022'
    data = make_json(MPN + ';1\nRA-08H;2')
    data.update(
        excel_columns=['store_chipdip', 'ai_chipdip', 'ai_elitan', 'ai_promelec'],
        store_urls={
            'chipdip': [URL, None],
            'elitan': [None, elitan],
            'promelec': [None, None],
            'platan': ['https://www.platan.ru/cgi-bin/qwery.pl/id=2014989410', None],
        },
    )
    result = client.post('/download_excel', json=data)
    assert result.status_code == 200
    ws = load_workbook(BytesIO(result.data)).active
    assert [cell.value for cell in ws[1][3:]] == [
        'chipdip', 'ai_elitan', 'ai_chipdip', 'ai_promelec',
    ]
    for row in (2, 3):
        assert ws[f'D{row}'].value == 'ссылка'
        assert ws[f'D{row}'].hyperlink.target.startswith('https://www.chipdip.ru/search?')
    assert ws['F2'].value == 'ai_chipdip' and ws['F2'].hyperlink.target == URL
    assert ws['E3'].value == 'ai_elitan' and ws['E3'].hyperlink.target == elitan
    for cell in (ws['E2'], ws['F3'], ws['G2'], ws['G3']):
        assert cell.value is None and cell.hyperlink is None


@pytest.mark.parametrize('legacy', [True, False])
def test_excel_without_column_list_keeps_original_store_links(client, legacy):
    data = make_json(MPN + ';1\nRA-08H;2')
    urls = [URL, None]
    if legacy:
        data['chipdip_urls'] = urls
    else:
        data['store_urls'] = {'chipdip': urls}
    response = client.post('/download_excel', json=data)
    assert response.status_code == 200
    ws = load_workbook(BytesIO(response.data)).active
    assert [cell.value for cell in ws[1][10:]] == [
        'elitan', 'chipdip', 'platan', 'promelec', 'dko_electronshik',
    ]
    assert ws['L2'].hyperlink.target == URL
    assert ws['L3'].hyperlink.target.startswith('https://www.chipdip.ru/search?')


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
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: verification())
    assert client.post('/ai/verify').status_code == 200
    assert service.usage() == 1
    blocked = client.post('/ai/verify')
    assert blocked.status_code == 429
    assert blocked.json['api_calls'] == 0
    assert client.post('/ai/lookup', json=PART).status_code == 429


@pytest.mark.parametrize('response', [
    {'status': 'failed'}, {'status': 'incomplete'}, {},
    {'output': [{'type': 'message', 'content': [{'type': 'output_text', 'text': '{}'}]}]},
    {'output': [{'type': 'web_search_call', 'status': 'completed'},
                {'type': 'message', 'content': [{'type': 'output_text', 'text': 'bad'}]}]},
])
def test_bad_response_is_rejected_and_not_cached(client, monkeypatch, response):
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: BytesIO(json.dumps(response).encode()))
    for _ in range(2):
        res = client.post('/ai/lookup', headers=headers(), json=PART)
        assert res.status_code == 502
        assert res.json['api_calls'] == 1
    assert service.usage() == 2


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
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: web_response([OFFER]))
    for key, folder in [('a', 'one'), ('b', 'one'), ('b', 'two')]:
        for cached in (False, True):
            response = client.post('/ai/lookup', headers=headers(key, folder),
                                   json=PART)
            assert response.json['cached'] is cached
            assert response.json['api_calls'] == int(not cached)
    assert service.usage() == 3


@pytest.mark.parametrize('field, value', [
    ('quantity', -1), ('quantity', True), ('quantity', 0), ('quantity', 1.1),
    ('quantity', 2**53), ('quantity', '1'), ('refresh', 1), ('refresh', 'yes'),
    ('name', 'A' * 301), ('query', ''), ('catalog_term', 'B' * 301),
])
def test_invalid_lookup_options(client, field, value):
    response = client.post('/ai/lookup', json={**PART, field: value})
    assert response.status_code == 400
    assert response.json['code'] == 'invalid_part'


def card(stock, title=MPN):
    return f"""<div id="content_main"><h1>{title}</h1>
    <div id="ordering">{stock}
    <input class="ordering__value_quantity" data-min="5" data-step="5">
    </div></div>""".encode()


def lookup_pages(client, monkeypatch, pages, **params):
    docs = [dict(OFFER, url=URL + str(i)) for i in range(len(pages))]
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: web_response(docs))
    monkeypatch.setattr(service.cards, 'fetch', lambda p, url, t: pages[int(url[len(URL):])])
    return client.post('/ai/lookup', headers=headers(), json={**PART, **params}).json


@pytest.mark.parametrize('bad', [
    b'', b'<html></html>', card('Нет в наличии'), card('В наличии 0 шт.'),
    card('Не в наличии 20 шт.'),
    card('Снят с производства'), card('В наличии 20 шт.', MPN + 'TR'),
])
def test_discard_dead_or_wrong_card_and_select_next(client, monkeypatch, bad):
    result = lookup_pages(client, monkeypatch, [bad, card('В наличии 1 200 шт.')], quantity=6)
    assert result['recommended'] == URL + '1'
    assert len(result['offers']) == 1
    assert result['offers'][0]['available'] == 1200
    assert result['offers'][0]['required'] == 10


def test_verified_stock_beats_model_order(client, monkeypatch):
    pages = [card('В наличии 9 шт.'), card('Под заказ, 2 дня'), card('В наличии 20 шт.')]
    result = lookup_pages(client, monkeypatch, pages, quantity=6)
    assert result['recommended'] == URL + '2'
    assert [o['status'] for o in result['offers']] == ['in_stock', 'order', 'short']
    assert result['offers'][1]['delivery'] == '2 дня'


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
    assert response['offers'][0]['stock'] == 'В наличии 500 шт. (поиск)'
    assert response['offers'][0].get('available') is None
    for text in ('Нет в наличии', 'Не в наличии'):
        monkeypatch.setitem(OFFER, 'info', text)
        assert not lookup_pages(client, monkeypatch, [None], refresh=True)['offers']


@pytest.mark.parametrize('source', ['chipdip.ru', URL + '-other', 'https://example.org'])
def test_uncited_link_requires_a_live_card(client, monkeypatch, source):
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: web_response([OFFER], [source]))
    assert client.post('/ai/lookup', headers=headers(), json=PART).json['recommended'] == URL
    monkeypatch.setattr(service.cards, 'fetch', lambda *args: None)
    result = client.post('/ai/lookup', headers=headers(), json={**PART, 'refresh': True}).json
    assert result['offers'] == [] and result['manual_titles'] == [MPN]
    assert URL not in str(result)


def test_citation_without_scheme_and_no_search_call(client, monkeypatch):
    data = json.load(web_response([dict(OFFER, available=500, status='in_stock', verified=True)],
                                  [URL.removeprefix('https://') + '?test=1']))
    data['output'].pop(0)
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: BytesIO(json.dumps(data).encode()))
    monkeypatch.setattr(service.cards, 'fetch', lambda *a: None)
    result = client.post('/ai/lookup', headers=headers(), json=PART).json
    assert result['suggested'] == URL and result['recommended'] is None
    assert result['offers'][0]['verified'] is False
    assert result['offers'][0]['status'] == 'unchecked'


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


@pytest.mark.parametrize('option,conflict', [
    ('res_filter[skip_power]', '0.125 W'),
    ('res_filter[skip_tol]', '5%'),
    ('cap_filter[skip_tol]', '5%'),
    ('cap_filter[skip_voltage]', '25 V'),
    ('cap_filter[skip_dielectric]', 'X5R'),
])
def test_ai_uses_corrected_bom_parameters(client, monkeypatch, option, conflict):
    resistor = option.startswith('res_filter')
    name = '10 кОм 0.063W 1% 0603' if resistor else '0.1 мкФ 16V 10% X7R 0603'
    value = '10 кОм' if resistor else '100 nF'
    offer = dict(OFFER, title=f'{value} 0603 {conflict}')
    sent = []

    def respond(request, **kwargs):
        sent.append(json.loads(json.loads(request.data)['input']))
        return web_response([offer])

    monkeypatch.setattr(transport, 'urlopen', respond)
    monkeypatch.setattr('Stores.ai.cards.fetch', lambda *args: None)
    for skip in (False, True):
        form = make_form(f'{name};1')
        form[option] = str(skip).lower()
        row = client.post('/bom_data', data=form).json[0]
        part = {'name': row['name'], 'query': row['ru']}
        result = client.post('/ai/lookup', headers=headers(), json=part)
        assert result.status_code == 200
        assert sent[-1]['name'] == sent[-1]['query'] == row['ru']
        assert bool(result.json['offers']) == skip


@pytest.mark.parametrize('query', ['10мОм 0603', '1мФ 1210', '10nФ 0805', '0Ом 0603'])
def test_passive_search_omits_unfiltered_name(query):
    from Stores.ai.parameters import search_name
    assert search_name(query + ' 5%', query) == query


@pytest.mark.parametrize('query,title,ok', [
    ('22Ом 1% 0.063Вт 0603', 'AT0603FRE0722RL, SMD чип резистор, 22 Ом, ± 1%, 100 мВт, 0603', False),
    ('22Ом 1% 0.063Вт 0603', '22 Ом 1% 63 mW 0603', True),
    ('22Ом 1% 0603', '22 Ом 1% 100 мВт 0603', True),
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


@pytest.mark.parametrize('html', [b'<form id="captcha"></form>', b'<title>DDoS-Guard</title>'])
def test_access_challenge_is_not_a_product_or_a_dead_link(client, monkeypatch, html):
    result = lookup_pages(client, monkeypatch, [html])
    assert result['offers'][0]['status'] == 'unchecked'
    assert result['offers'][0]['access_limited'] is True
    assert not result['recommended']


@pytest.mark.parametrize('stock', [
    'Остаток: <b>1&nbsp;240</b> шт.',
    '1 240 шт. на складе',
    '<div>Упаковка: 100 шт.</div><div><b>1 240</b> шт. в наличии</div>',
    'В наличии<br><span>1 240</span> шт.',
    '<div>Минимальная партия 100 шт.</div><div>Остаток: 1 240 шт.</div>',
    'В наличии (1 240 штук)',
    'В наличии: ( <b>1 240</b> шт. )',
    'Цена от 10 шт. В наличии 1 240 шт.',
    '<meta itemprop="inventoryLevel" content="1240">',
    '<span itemprop="inventoryLevel"><meta itemprop="value" content="1240"></span>',
    '<meta itemprop="inventoryLevel" content="1240"> Минимальная партия 10 шт.',
    '<meta itemprop="inventoryLevel" content="1240"> Упаковка 100 шт. Цена от 10 шт.',
    '<meta itemprop="inventoryLevel" content="1240"> В наличии 1 240 шт.',
])
def test_chipdip_verified_quantity_formats(client, monkeypatch, stock):
    html = f'''<h1>{MPN}</h1><div itemprop="offers">
        <span hidden>В наличии 0 шт.</span>{stock}
        <input class="ordering__value_quantity" min="5" step="5"></div>'''
    result = lookup_pages(client, monkeypatch, [html], quantity=7)
    offer, = result['offers']
    assert offer['verified'] and result['recommended'] == offer['url']
    assert (offer['available'], offer['required']) == (1240, 10)


@pytest.mark.parametrize('controls,minimum,step,required', [
    ('<input hidden class="ordering__value_quantity" data-min="150" data-step="50">', 150, 50, 150),
    ('<div style="display:none">В наличии 500 шт.'
     '<input class="ordering__value_quantity" min="40" step="80"></div>', 40, 80, 120),
    ('<input hidden class="ordering__value_quantity" data-min="1" data-step="1">'
     '<input class="ordering__value_quantity" min="150" step="50">', 150, 50, 150),
    ('<input type="hidden" class="ordering__value_quantity" min="1" step="1">'
     '<input class="ordering__value_quantity" min="150" step="50">', 150, 50, 150),
])
def test_chipdip_lot_constraints_survive_hidden_controls(client, monkeypatch, controls,
                                                        minimum, step, required):
    html = f'<h1>{MPN}</h1><div id="ordering">В наличии 100 шт.{controls}</div>'
    result = lookup_pages(client, monkeypatch, [html], quantity=50)
    offer, = result['offers']
    assert (offer['min_lot'], offer['step'], offer['required']) == (minimum, step, required)
    assert offer['available'] == 100 and offer['status'] == 'short'
    assert not result['recommended'] and not result.get('suggested')


@pytest.mark.parametrize('stock', [
    'В наличии более 10 шт.', 'до 500 шт. в наличии', 'В наличии 10–20 шт.',
    'В наличии, цена от 10 шт.', 'В наличии 10 шт. Под заказ',
    'В наличии 10 шт. <span itemprop="availability" content="PreOrder"></span>',
    'На складе 10 шт. На складе 15 шт.',
    '<div>Минимальная партия 100 шт.</div><div>Остаток: менее 5 шт.</div>',
    '<div>100 шт.</div><div>В наличии менее 5 шт.</div>',
    '<b>100</b> шт.<br>На складе уточняйте',
    'Упаковка: 100 шт. В наличии менее 5 шт.',
    'Цена за 100 шт. На складе уточняйте',
    '<div>Остаток</div><div>100 шт. в упаковке</div>',
    '<div>Доступно</div><table><tr><td>100 шт.</td><td>2 руб./шт.</td></tr></table>',
    'В наличии <b>100 шт.</b> в упаковке',
    'В наличии (100 шт.) в упаковке',
    '<div>100 шт. В наличии уточняйте</div>',
    '<meta itemprop="inventoryLevel" content="500"><meta itemprop="inventoryLevel" content="5">',
    '<meta itemprop="inventoryLevel" content="500"> В наличии 3 шт.',
    '<meta itemprop="inventoryLevel" content="500"> На складе 10 шт. На складе 15 шт.',
    '<meta itemprop="inventoryLevel" content="500"> Остаток: менее 5 шт.',
    '<meta itemprop="inventoryLevel" content="500"> В наличии (менее 5 шт.)',
    '<meta itemprop="inventoryLevel" content="500"> На складе: ( <b>3–5</b> шт. )',
    '<meta itemprop="inventoryLevel" content="500"> В наличии 10–20 шт.',
    '<meta itemprop="inventoryLevel" content="500"> До 5 шт. в наличии',
    '<meta itemprop="inventoryLevel" content="500"> В наличии: не более 3 шт.',
    '<meta itemprop="inventoryLevel" content="500"> Не менее 3 шт. на складе',
    '<meta itemprop="inventoryLevel" content="500"><div>На складе</div><div>3 шт.</div>',
    '<meta itemprop="inventoryLevel" content="500"><div>Остаток:</div><div>не более 3 шт.</div>',
])
def test_chipdip_rejects_ambiguous_stock(client, monkeypatch, stock):
    result = lookup_pages(client, monkeypatch, [card(stock)])
    assert not result['recommended']
    assert result['offers'][0]['available'] is None


@pytest.mark.parametrize('stock', [
    'Будет доступно 100 шт. через 5 дней',
    '100 шт. будут доступны через 5 дней',
    'Доступно через 5 дней',
    'Доступно 100 шт. через 5 дней',
    'В наличии (100 шт.) через 5 дней',
    'На складе: ( <b>100</b> шт. ) через 5 дней',
])
def test_chipdip_future_stock_is_not_available_now(client, monkeypatch, stock):
    result = lookup_pages(client, monkeypatch, [
        card('<meta itemprop="inventoryLevel" content="100">' + stock)
    ], quantity=50)
    offer, = result['offers']
    assert offer['status'] == 'order' and offer['available'] is None
    assert not result['recommended'] and not result.get('suggested')


def test_chipdip_unscoped_ordering_must_belong_to_heading(client, monkeypatch):
    html = f'''<main><h1>{MPN}</h1></main>
        <aside><h2>Другой товар</h2><div id="ordering">В наличии 100 шт.</div></aside>'''
    result = lookup_pages(client, monkeypatch, [html], quantity=50)
    assert not result['offers'] and not result['recommended']


@pytest.mark.parametrize('related', [
    '<aside itemscope itemtype="https://schema.org/Product"><h2>Другой товар</h2>'
    '<div itemprop="offers">В наличии 100 шт.</div></aside>',
    '<aside><div itemprop="offers">В наличии 100 шт.</div></aside>',
    '<aside itemscope itemtype="https://schema.org/Product"><div id="ordering">В наличии 100 шт.</div></aside>',
])
def test_chipdip_does_not_borrow_other_product_stock(client, monkeypatch, related):
    html = f'''<main itemscope itemtype="https://schema.org/Product">
        <h1 itemprop="name">{MPN}</h1></main>{related}'''
    result = lookup_pages(client, monkeypatch, [html])
    assert not result['offers'] and not result['recommended']


def test_chipdip_uses_only_the_main_product_offer(client, monkeypatch):
    html = f'''<main itemscope itemtype="https://schema.org/Product">
        <h1 itemprop="name">{MPN}</h1>
        <aside itemscope itemtype="https://schema.org/Product">
          <div itemprop="offers">В наличии 100 шт.</div>
        </aside>
        <section><div itemprop="offers">В наличии 3 шт.</div></section>
        </main>'''
    result = lookup_pages(client, monkeypatch, [html], quantity=4)
    offer, = result['offers']
    assert offer['available'] == 3 and offer['status'] == 'short'
    assert not result['recommended']


def test_search_action_sources_back_manual_review(client, monkeypatch):
    data = json.load(web_response([OFFER], []))
    data['output'][0]['action'] = {'sources': [{'type': 'url', 'url': URL}]}
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: BytesIO(json.dumps(data).encode()))
    monkeypatch.setattr(service.cards, 'fetch', lambda *args: None)
    result = client.post('/ai/lookup', headers=headers(), json=PART).json
    assert result['suggested'] == URL
    assert result['recommended'] is None
    assert result['manual_titles'] == []


def test_unknown_match_cannot_be_promoted_by_stock(client, monkeypatch):
    docs = [dict(OFFER, match='unknown', recommended=True)]
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: web_response(docs))
    result = client.post('/ai/lookup', headers=headers(), json=PART).json
    assert result['offers'][0]['status'] == 'in_stock'
    assert result['recommended'] is None and 'suggested' not in result


def test_three_unique_candidates_and_per_offer_explanation(client, monkeypatch):
    docs = [None, {}, dict(OFFER, info='У первого нет остатка'), OFFER]
    docs.extend(dict(OFFER, url=URL + str(i), info=f'Вариант {i}') for i in range(1, 5))
    data = json.load(web_response(docs, [URL]))
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: BytesIO(json.dumps(data).encode()))
    checked = []

    def fetch(provider, url, timeout):
        checked.append(url)
        return card('Нет в наличии' if url == URL else 'В наличии 12 шт.')

    monkeypatch.setattr(service.cards, 'fetch', fetch)
    result = client.post('/ai/lookup', headers=headers(), json=PART).json
    assert checked == [URL, URL + '1', URL + '2']
    assert result['recommended'] == URL + '1'
    assert result['reason'] == 'Вариант 1'


def answer_text(monkeypatch, texts, citations=()):
    data = json.load(web_response([], citations))
    content = data['output'][-1]['content']
    content[0]['text'] = texts[0]
    content.extend({'type': 'output_text', 'text': t} for t in texts[1:])
    monkeypatch.setattr(transport, 'urlopen', lambda *a, **kw: BytesIO(json.dumps(data).encode()))


@pytest.mark.parametrize('style', ['fenced', 'preface', 'parts', 'array', 'several', 'empty'])
def test_web_search_answer_wrappers(client, monkeypatch, style):
    payload = json.dumps({'offers': [dict(OFFER, info='скобки } ] и "кавычки"')]})
    fence = chr(96) * 3
    texts = {
        'fenced': [f'{fence}json\n{payload}\n{fence}'],
        'preface': ['\ufeffРезультат поиска:\n' + payload + '\n[1] ' + URL],
        'parts': ['Проверяю... ', payload[:13], payload[13:], ' [1]'],
        'array': [json.dumps([OFFER])],
        'several': ['{"offers": []}', payload],
        'empty': ['Нет подходящих предложений. {"offers":[]}'],
    }
    answer_text(monkeypatch, texts[style], [URL])
    response = client.post('/ai/lookup', headers=headers(), json=PART)
    assert response.status_code == 200 and response.json['api_calls'] == 1
    if style == 'empty':
        assert response.json['offers'] == []
    else:
        assert response.json['recommended'] == URL


@pytest.mark.parametrize('text', [
    'Есть вариант, см. источник [1].', f'Найден {URL}.',
    f'[{MPN}]({URL})', '{"offers":[' + json.dumps(OFFER),
])
def test_unstructured_answers_are_manual_only(client, monkeypatch, text):
    answer_text(monkeypatch, [text], [URL] if '[1]' in text else [])
    response = client.post('/ai/lookup', headers=headers(), json=PART)
    assert response.status_code == 200 and response.json['api_calls'] == 1
    assert response.json['offers'][0]['url'] == URL
    assert response.json['offers'][0]['match'] == 'unknown'
    assert response.json['recommended'] is None and 'suggested' not in response.json


def test_markdown_link_needs_citation_or_live_card(client, monkeypatch):
    monkeypatch.setattr(service.cards, 'fetch', lambda *a: None)
    answer_text(monkeypatch, [f'[{MPN}]({URL})'])
    result = client.post('/ai/lookup', headers=headers(), json=PART).json
    assert result['offers'] == [] and result['manual_titles'] == [MPN]
    answer_text(monkeypatch, [f'[{MPN}]({URL})'], [URL])
    result = client.post('/ai/lookup', headers=headers(), json={**PART, 'refresh': True}).json
    assert result['offers'][0]['verified'] is False and result['recommended'] is None


@pytest.mark.parametrize('text', ['', 'Не удалось получить данные', 'https://www.chipdip.ru.evil.org/product/1'])
def test_unusable_answer_is_row_specific_and_private(client, monkeypatch, caplog, text):
    monkeypatch.setattr(service.cards, 'fetch', lambda *a: pytest.fail('untrusted address'))
    answer_text(monkeypatch, [text], ['chipdip.ru'])
    response = client.post('/ai/lookup', headers=headers(), json=PART)
    assert response.status_code == 502 and response.json['code'] == 'invalid_answer'
    assert response.json['api_calls'] == 1
    assert 'user-key' not in caplog.text and MPN not in caplog.text
    if text:
        assert text not in caplog.text
