"""Chip i Dip adapter."""
import re

from .base import Provider


class ChipdipProvider(Provider):
    store = 'chipdip'
    site = 'chipdip.ru'
    search_site = 'www.chipdip.ru'
    product = re.compile(r'https://(?:www\.)?chipdip\.ru/(product0?/[\w+-][\w+.-]*)/*')


provider = ChipdipProvider()
