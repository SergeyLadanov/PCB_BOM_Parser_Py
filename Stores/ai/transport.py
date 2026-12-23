"""Yandex Responses API transport with local attempt accounting."""
from http.client import HTTPException
import json
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from . import quota
from .errors import LookupError

RESPONSES_URL = 'https://ai.api.cloud.yandex.net/v1/responses'
RETRY_STATUSES = (429, 500, 502, 503, 504)


def _request(body, credentials):
    headers = {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + credentials.api_key,
        'x-project': credentials.folder_id,
    }
    return Request(RESPONSES_URL, data=json.dumps(body).encode(), headers=headers)


def _status_error(status):
    if status in (401, 403):
        return LookupError(
            'Проверьте API-ключ, каталог и права доступа Яндекса.', 401
        )
    if status == 400:
        return LookupError('Яндекс отклонил запрос. Проверьте модель и поддержку Responses API с веб-поиском.', 502)
    if status == 429:
        return LookupError('Достигнут лимит запросов Яндекса.', 429)
    return LookupError('Ошибка API Яндекса (HTTP {}).'.format(status), 502)


def post(body, credentials, timeout, retries=1, retry_delay=1):
    """POST JSON and return the parsed object, retrying transient errors once."""
    attempt = 0
    while True:
        try:
            request = _request(body, credentials)
            quota.reserve_attempt()
            with urlopen(request, timeout=timeout) as response:
                data = json.loads(response.read(2_000_000))
                if not isinstance(data, dict):
                    raise ValueError()
                return data
        except HTTPError as exc:
            error = _status_error(exc.code)
            if exc.code not in RETRY_STATUSES:
                raise error from exc
        except ValueError as exc:
            raise LookupError('Некорректный ответ Яндекса.', 502) from exc
        except (OSError, HTTPException):
            error = LookupError('Не удалось получить ответ Яндекса.', 502)

        if attempt >= retries:
            raise error
        attempt += 1
        time.sleep(retry_delay)
