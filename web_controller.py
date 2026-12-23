#!/usr/bin/env python3
from flask import Flask, Response,render_template, request, make_response, send_file
from functools import wraps
import json
import os
import re
import sys
import socket
import time
from ParamFilter import FilterObj as Filter

import ManufacturerManager

from io import BytesIO

import model
from Stores import chipdip_lookup
from Stores.ai import config as ai_config
from Stores.ai import credentials as ai_credentials
from Stores.ai import registry as ai_registry
from Stores.ai import service as ai_service
from Stores.ai.errors import LookupError as AiLookupError
from Components.ReferenceDesignator import is_component_type, is_reference_designator

from openpyxl import Workbook
from openpyxl.utils import get_column_letter
from openpyxl.styles import Alignment, Font


path = os.path.realpath(os.path.dirname(sys.argv[0]))

#------------------------------
app = Flask(__name__)


EXCEL_COLUMNS = (
    {"key": "number", "title": "#", "width": 7, "required": True},
    {"key": "designator", "title": "Поз. обознач.", "width": 20},
    {
        "key": "source_name",
        "title": "Исходное наименование",
        "width": 35,
        "required": True,
    },
    {"key": "component_type", "title": "Тип элемента", "width": 24},
    {"key": "parameters", "title": "Параметры", "width": 30},
    {"key": "english_name", "title": "Список на англ.", "width": 30},
    {"key": "russian_name", "title": "Список на рус.", "width": 30},
    {
        "key": "manufacturer_part_name",
        "title": "Наимен. произв.",
        "width": 30,
    },
    {"key": "manufacturer", "title": "Производитель", "width": 20},
    {
        "key": "quantity",
        "title": "Количество",
        "width": 12,
        "required": True,
    },
    {"key": "store_elitan", "title": "elitan", "width": 15, "link": True},
    {
        "key": "store_chipdip",
        "title": "chipdip",
        "width": 15,
        "link": True,
    },
    {"key": "store_platan", "title": "platan", "width": 15, "link": True},
    {
        "key": "store_promelec",
        "title": "promelec",
        "width": 15,
        "link": True,
    },
    {
        "key": "store_dko_electronshik",
        "title": "dko_electronshik",
        "width": 15,
        "link": True,
    },
)

DEFAULT_EXCEL_COLUMN_KEYS = {column["key"] for column in EXCEL_COLUMNS}
REQUIRED_EXCEL_COLUMN_KEYS = {
    column["key"] for column in EXCEL_COLUMNS if column.get("required")
}
STORE_COLUMNS = {
    column["key"][len("store_"):]: column["key"]
    for column in EXCEL_COLUMNS
    if column["key"].startswith("store_")
}

AI_MAX_BODY = 65536
AI_MAX_OFFERS = 10
AI_MAX_TEXT = 300
CONTROL_CHARS = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]')


def __ParseSpecRow(row):
    separator = '\t' if '\t' in row else (';' if ';' in row else None)
    if separator is None:
        return None

    columns = row.split(separator)
    if len(columns) < 2:
        return None

    count = columns[-1]
    content_columns = columns[:-1]
    if len(content_columns) >= 2:
        first_column = content_columns[0].strip()
        if is_reference_designator(first_column):
            return (
                content_columns[0],
                '',
                separator.join(content_columns[1:]),
                count,
            )
        if is_component_type(first_column):
            return (
                '',
                content_columns[0],
                separator.join(content_columns[1:]),
                count,
            )

    return '', '', separator.join(content_columns), count


def __GetSpec(data):
    result = []
    rows = data.split('\n')

    for line_number, row in enumerate(rows, start=1):
        columns = __ParseSpecRow(row.rstrip('\r'))
        if columns is None:
            continue

        designator, component_type, name, count = columns
        temp_item = {
            'designator': designator.strip(),
            'component_type': component_type.strip(),
            'name': name,
            'count': count or 1,
            'source_line': line_number,
        }
        result.append(temp_item)

    return result


def __AiError(exc):
    return {'error': str(exc), 'api_calls': getattr(exc, 'api_calls', 0)}, exc.status


def __Text(value, limit=AI_MAX_TEXT):
    return (
        isinstance(value, str)
        and 0 < len(value.strip()) <= limit
        and CONTROL_CHARS.search(value) is None
    )


def __OptionalText(value, limit):
    if value is None:
        return None
    if not isinstance(value, str):
        return False
    value = ' '.join(value.split())
    if len(value) > limit or CONTROL_CHARS.search(value) is not None:
        return False
    return value or None


def __Offers(value):
    if value is None:
        return None
    if not isinstance(value, list) or len(value) > AI_MAX_OFFERS:
        return False
    result = []
    for item in value:
        if not isinstance(item, dict):
            return False
        if not all(
            isinstance(item.get(key), str) for key in ('url', 'title', 'info')
        ):
            return False
        url = item.get('url', '').strip()
        title = ' '.join(item.get('title', '').split())
        info = ' '.join(item.get('info', '').split())
        stock = __OptionalText(item.get('stock'), 80)
        delivery = __OptionalText(
            item.get('delivery', item.get('lead_time')), 80
        )
        if stock is False or delivery is False:
            return False
        if len(url) > 2048 or len(title) > 250 or len(info) > 350:
            return False
        price = item.get('price')
        if price is not None and (
            type(price) not in (int, float) or not 0 <= price <= 2**53 - 1
        ):
            return False
        for key in ('min_lot', 'step'):
            value = item.get(key)
            if value is not None and (type(value) is not int or not 1 <= value <= 2**53 - 1):
                return False
        result.append({
            'price': price,
            'min_lot': item.get('min_lot'),
            'step': item.get('step'),
            'url': url,
            'title': title,
            'info': info,
            'stock': stock,
            'delivery': delivery,
        })
    return result


def __StoreUrls(data, count):
    """Validate store_urls and the legacy chipdip_urls list for Excel export."""
    store_urls = data.get('store_urls')
    selected = {}
    if store_urls is not None:
        if not isinstance(store_urls, dict):
            return None, 'Некорректные ссылки на товары.'
        for store, urls in store_urls.items():
            if not isinstance(store, str) or store not in STORE_COLUMNS:
                return None, 'Неизвестный магазин в ссылках на товары.'
            if not isinstance(urls, list) or len(urls) != count:
                return None, 'Некорректные ссылки на товары.'
            try:
                provider = ai_registry.get(store)
            except AiLookupError:
                return None, 'Неизвестный магазин в ссылках на товары.'
            if any(
                url is not None and not provider.validate_url(url)
                for url in urls
            ):
                return None, (
                    'Некорректные ссылки на товары магазина «{}».'.format(
                        provider.store
                    )
                )
            selected[store] = urls

    legacy = data.get('chipdip_urls')
    if legacy is not None and 'chipdip' not in selected:
        if (
            not isinstance(legacy, list)
            or len(legacy) != count
            or any(
                url is not None
                and (
                    not isinstance(url, str)
                    or not chipdip_lookup.PRODUCT.fullmatch(url)
                )
                for url in legacy
            )
        ):
            return None, 'Некорректные ссылки на товары «Чип и Дип».'
        selected['chipdip'] = legacy

    return selected, None


@app.route("/")
def index():
    return render_template('index.html')


@app.get('/chipdip')
def chipdip_config():
    return {'configured': ai_credentials.resolve(request) is not None}


@app.get('/ai/status')
def ai_status():
    return {
        'enabled': ai_config.enabled(),
        'server_configured': ai_credentials.resolve(None) is not None,
        'request_key': ai_credentials.has_request_key(request),
        'stores': ai_registry.enabled_stores(),
        'model': ai_config.model(),
    }


@app.post('/ai/verify')
def ai_verify():
    credentials = ai_credentials.resolve(request)
    if credentials is None:
        return {'error': 'Укажите API-ключ и каталог AI Studio.'}, 401
    try:
        return {'ok': True, 'model': ai_service.verify(credentials)}
    except AiLookupError as exc:
        return __AiError(exc)


def __lookup(store=None):
    if not request.content_length or request.content_length > AI_MAX_BODY:
        return {'error': 'Неверный размер запроса.'}, 400
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return {
            'error': 'Укажите наименование и запрос длиной до 300 символов.'
        }, 400
    selected_store = store or data.get('store', ai_config.DEFAULT_STORE)
    if not isinstance(selected_store, str) or not 0 < len(selected_store) <= 50:
        return {'error': 'Укажите магазин.'}, 400
    if not all(__Text(data.get(key)) for key in ('name', 'query')):
        return {
            'error': 'Укажите наименование и запрос длиной до 300 символов.'
        }, 400
    quantity = data.get('quantity', 1)
    refresh = data.get('refresh', False)
    if type(quantity) is not int or not 1 <= quantity <= 2**53 - 1 or type(refresh) is not bool:
        return {'error': 'Проверьте количество и режим обновления.'}, 400
    items = __Offers(data.get('offers'))
    if items is False:
        return {'error': 'Некорректный список предложений.'}, 400
    credentials = ai_credentials.resolve(request)
    started = time.monotonic()
    if items is None and credentials is None:
        return {
            'error': 'Укажите API-ключ и каталог AI Studio.'
        }, 401
    try:
        result = ai_service.lookup(
            selected_store,
            data['name'].strip(),
            data['query'].strip(),
            items,
            credentials,
            quantity=quantity,
            refresh=refresh,
        )
    except AiLookupError as exc:
        return __AiError(exc)


    app.logger.info(
        'event=ai_lookup store=%s cached=%s candidates=%d recommended=%d '
        'match=%s latency_ms=%d',
        result['store'],
        result['cached'],
        len(result['offers']),
        1 if result['recommended'] else 0,
        result['match'],
        (time.monotonic() - started) * 1000,
    )
    return result


@app.post('/chipdip')
def chipdip_products():
    return __lookup(ai_config.DEFAULT_STORE)


@app.post('/ai/lookup')
def ai_lookup():
    return __lookup()


@app.route("/version", methods=['GET'])
def getversion():
    res = { 
        'version': model.GetVersion()
    }
    return res


# Маршрут для обработки POST запроса и генерации файла
@app.route('/get_manufacturers_info', methods=['GET'])
def get_manufacturers_info():

    res = { 
        'res_smd': ManufacturerManager.GetSmdResManufacturers(), 
        'cer_cap_smd': ManufacturerManager.GetSmdCerCapManufacturers(), 
        'tant_cap_smd': ManufacturerManager.GetSmdTantCapManufacturers(), 
        }
    return res


# Маршрут для обработки POST запроса и генерации файла
@app.route('/download_csv', methods=['POST'])
def download():
    # Получение данных с формы
    name = request.form.get('bom_list')
    # name = name.replace("\t", ";")
    name = name.replace("\r\n", "\n")

    columns = len(name.split("\n")[0].split("\t"))
    # Создание текста для файла

    if (columns < 3):
        file_content = f'Name\tQuantity\n{name}'
    else:
        file_content = f'Name\tQuantity\tManufacturer\n{name}'

    # Создание файла в памяти
    file_stream = BytesIO()
    file_stream.write(file_content.encode('utf-16'))
    file_stream.seek(0)

    # Отправка файла пользователю для скачивания
    return send_file(file_stream, as_attachment=True, download_name="BOM.csv", mimetype='text/plain')



# Маршрут для обработки POST запроса и генерации файла
@app.route('/download_excel', methods=['POST'])
def download_excel():
    parser_filter = Filter()
    data = request.get_json()
    bom = data['bom']
    spec_list = __GetSpec(bom)

    store_urls, error = __StoreUrls(data, len(spec_list))
    if error is not None:
        return {'error': {'message': error}}, 400

    # Final table quantities already include scaling, reserve and minimum lots.
    final_quantities = data.get('final_quantities')
    if final_quantities is not None and (
        not isinstance(final_quantities, list)
        or len(final_quantities) != len(spec_list)
        or any(
            type(quantity) is not int or not 0 <= quantity <= 9007199254740991
            for quantity in final_quantities
        )
    ):
        return {'error': {'message': 'Некорректные итоговые количества.'}}, 400

    requested_column_keys = data.get('excel_columns')
    if requested_column_keys is None:
        selected_column_keys = DEFAULT_EXCEL_COLUMN_KEYS
    elif isinstance(requested_column_keys, list):
        selected_column_keys = {
            key for key in requested_column_keys if isinstance(key, str)
        }
    else:
        selected_column_keys = set()

    selected_column_keys = selected_column_keys | REQUIRED_EXCEL_COLUMN_KEYS
    selected_columns = [
        column
        for column in EXCEL_COLUMNS
        if column['key'] in selected_column_keys
    ]


    device_count = int(data['count'])
    tech_reseve = float(data['tech_res'])

    parser_filter.SetSkipingEndurance('R', data['res_filter']['skip_power'])
    parser_filter.SetSkipingTolerance('R', data['res_filter']['skip_tol'])

    parser_filter.SetSkipingTolerance('C', data['cap_filter']['skip_tol'])
    parser_filter.SetSkipingEndurance('C', data['cap_filter']['skip_voltage'])
    parser_filter.SetSkipingVariant('C', data['cap_filter']['skip_dielectric'])


    man_res_settings = data['man_settings']['smd_res']
    man_cercap_settings = data['man_settings']['smd_cer_cap']
    man_tantcap_settings = data['man_settings']['smd_tant_cap']

    manufacturers_settings = ManufacturerManager.Settings(chip_res_man=man_res_settings, chip_cap_man=man_cercap_settings, chip_tant_cap_man=man_tantcap_settings)

    wb = Workbook()
    ws = wb.active
    ws.append([column['title'] for column in selected_columns])

    row_number = 1
    for item in spec_list:
        model.CorrectionCount(item, device_count, tech_reseve)
        if final_quantities is not None:
            item['count'] = final_quantities[row_number - 1]
        parse_res = model.HandleRowBOM(item, ['elitan', 'chipdip', 'platan', 'promelec', 'dko_electronshik'], manufacturers_settings, parser_filter)

        store_links = {
            store['store_name']: store['order_link']
            for store in parse_res['ordering']
        }
        values = {
            'number': row_number,
            'designator': item['designator'],
            'source_name': item['name'],
            'component_type': parse_res['type'],
            'parameters': '\n'.join(parse_res['params']),
            'english_name': parse_res['en_text_item'],
            'russian_name': parse_res['ru_text_item'],
            'manufacturer_part_name': parse_res['manufacturer_info']['component_name'],
            'manufacturer': parse_res['manufacturer_info']['manufacturer_name'],
            'quantity': int(item['count']),
        }
        for store, column_key in STORE_COLUMNS.items():
            selected = store_urls.get(store)
            values[column_key] = (
                (selected[row_number - 1] if selected else None)
                or store_links.get(store, '')
            )
        ws.append([values[column['key']] for column in selected_columns])
        row_number += 1

    for cell in ws[1]:
        cell.font = Font(bold=True)
        cell.alignment = Alignment(wrap_text=True, vertical='top')

    for column_index, column in enumerate(selected_columns, start=1):
        column_letter = get_column_letter(column_index)
        ws.column_dimensions[column_letter].width = column['width']

        for cell in ws[column_letter][1:]:
            cell.alignment = Alignment(wrap_text=True, vertical='top')
            if column.get('link') and cell.value:
                cell.style = "Hyperlink"
                cell.hyperlink = cell.value
                cell.value = "ссылка"

    if selected_columns and selected_columns[0]['key'] == 'number':
        ws['A1'].alignment = Alignment(
            wrap_text=True,
            vertical='top',
            horizontal='right',
        )

    output = BytesIO()
    # Сохраняем рабочую книгу в память
    wb.save(output)
    output.seek(0)  # Перематываем указатель в начало файла

    # Отправляем файл в ответ на запрос
    return send_file(output, as_attachment=True, download_name="ResultTable1.xlsx", mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    

@app.route('/bom_data', methods=['GET', 'POST'])
def handle_bom():
    parser_filter = Filter()
    bom = request.form.get('bom')
    spec_list = __GetSpec(bom)

    device_count = int(request.form.get('count'))
    tech_reseve = float(request.form.get('tech_res'))

    parser_filter.SetSkipingEndurance('R', request.form.get('res_filter[skip_power]') == 'true')
    parser_filter.SetSkipingTolerance('R', request.form.get('res_filter[skip_tol]') == 'true')

    parser_filter.SetSkipingTolerance('C', request.form.get('cap_filter[skip_tol]') == 'true')
    parser_filter.SetSkipingEndurance('C', request.form.get('cap_filter[skip_voltage]') == 'true')
    parser_filter.SetSkipingVariant('C', request.form.get('cap_filter[skip_dielectric]') == 'true')


    man_res_settings = request.form.get('man_settings[smd_res]')
    man_cercap_settings = request.form.get('man_settings[smd_cer_cap]')
    man_tantcap_settings = request.form.get('man_settings[smd_tant_cap]')


    res_list = []
    for item in spec_list:
        try:
            model.CorrectionCount(item, device_count, tech_reseve)

            manufacturers_settings = ManufacturerManager.Settings(chip_res_man=man_res_settings, chip_cap_man=man_cercap_settings, chip_tant_cap_man=man_tantcap_settings)

            parse_res = model.HandleRowBOM(item, ['elitan', 'chipdip', 'platan', 'promelec', 'dko_electronshik'], manufacturers_settings, parser_filter)

            temp_item = {
                'designator': item['designator'],
                'source_line': item['source_line'],
                'name': item['name'],
                'type': parse_res['type'],
                'count': item['count'],
                'params': parse_res['params'],
                'ordering': parse_res['ordering'],
                'ru': parse_res['ru_text_item'],
                'en': parse_res['en_text_item'],
                'elitan': parse_res['elitan_text_item'],
                'manufacturer_info': parse_res['manufacturer_info']
                }
            res_list.append(temp_item)
        except Exception:
            line_number = item['source_line']
            app.logger.exception('Failed to process BOM item on line %s', line_number)
            return {
                'error': {
                    'code': 'bom_item_processing_failed',
                    'line': line_number,
                    'message': f'Не удалось обработать элемент в строке {line_number}.'
                }
            }, 422

    return res_list
    



if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5003)
