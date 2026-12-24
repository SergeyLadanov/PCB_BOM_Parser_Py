"""Store provider registry."""
from . import config
from .errors import LookupError
from .providers.chipdip import provider as chipdip
from .providers.elitan import provider as elitan


PROVIDERS = {
    chipdip.store: chipdip,
    elitan.store: elitan,
}


def get(store):
    provider = PROVIDERS.get((store or '').strip().lower())
    if provider is None:
        raise LookupError('Магазин не поддерживается.', 400)
    return provider


def enabled_stores():
    return [store for store in config.stores() if store in PROVIDERS]


def is_enabled(store):
    store = (store or '').strip().lower()
    return store in enabled_stores()
