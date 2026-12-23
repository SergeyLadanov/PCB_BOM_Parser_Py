"""Resolve AI Studio credentials from request headers or the environment.

The user key is never stored: it lives in the request header for the duration
of one lookup. Server variables stay as a backwards compatible fallback.
"""
from dataclasses import dataclass
import os

from . import config

API_KEY_HEADER = 'X-AI-Api-Key'
FOLDER_ID_HEADER = 'X-AI-Folder-Id'
MAX_CREDENTIAL_LENGTH = 200


@dataclass(frozen=True)
class Credentials:
    api_key: str
    folder_id: str
    source: str

    def __repr__(self):
        return 'Credentials(api_key={}, folder_id={}, source={})'.format(
            mask(self.api_key), mask(self.folder_id), self.source
        )


def mask(value, keep=4):
    value = value or ''
    if len(value) <= keep:
        return '*' * len(value)
    return '*' * (len(value) - keep) + value[-keep:]


def _clean(value, limit=MAX_CREDENTIAL_LENGTH):
    if not isinstance(value, str):
        return ''
    return ''.join(ch for ch in value.strip() if ch.isprintable())[:limit]


def _header(headers, name):
    if headers is None:
        return ''
    try:
        return headers.get(name, '')
    except AttributeError:
        return ''


def resolve(request=None, environ=None):
    """Return credentials for the request or ``None`` when not configured.

    Each field prefers the request header, then the environment variable.
    """
    env = os.environ if environ is None else environ
    headers = getattr(request, 'headers', None) if request is not None else None

    header_key = _clean(_header(headers, API_KEY_HEADER))
    header_folder = _clean(_header(headers, FOLDER_ID_HEADER))
    env_key = _clean(env.get(config.API_KEY_ENV, ''))
    env_folder = _clean(env.get(config.FOLDER_ID_ENV, ''))

    api_key = header_key or env_key
    folder_id = header_folder or env_folder
    if not api_key or not folder_id:
        return None

    source = 'request' if header_key or header_folder else 'server'
    return Credentials(api_key, folder_id, source)


def has_request_key(request):
    headers = getattr(request, 'headers', None) if request is not None else None
    return bool(_clean(_header(headers, API_KEY_HEADER)))
