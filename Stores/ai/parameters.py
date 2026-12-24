"""Reject explicit contradictions in passive component titles."""
from decimal import Decimal
import re

_PACKAGE = re.compile(r'\b(?:01005|0201|0402|0603|0805|1206|1210|1812|2010|2512)\b')
_DIELECTRIC = re.compile(r'\b(?:X7R|X5R|X7S|Y5V|Z5U|C0G|NP0)\b', re.I)
# BOM queries start with the nominal value. Recognize even units whose
# magnitude we cannot safely compare (e.g. milli vs mega after case folding).
_PASSIVE = re.compile(
    r'^\d+(?:[.,]\d+)?\s*(?:[кkмm]?(?:Ом|Ohm|Ω)|(?:мк|[мmуuµμнnпp])?[ФF])(?!\w)',
    re.I,
)
_VALUE = re.compile(
    r'(?<![\w.,/])(\d+(?:[.,]\d+)?)\s*'
    r'(кОм|kOhm|kΩ|МОм|MOhm|MΩ|Ом|Ohm|Ω|мкФ|[uµμ]F|нФ|n[ФF]|пФ|pF|мВт|mW|Вт|W|В|V|%)(?!\w)',
    re.I,
)
_UNITS = {
    'ohm': ('resistance', 1), 'kohm': ('resistance', 1000),
    'mohm': ('resistance', 1000000), 'pf': ('capacitance', 1),
    'nf': ('capacitance', 1000), 'uf': ('capacitance', 1000000),
    'v': ('voltage', 1), '%': ('tolerance', 1),
    'w': ('power', 1000), 'mw': ('power', 1),
}


def search_name(name, query):
    # The raw BOM name can reintroduce values removed by the R/C filters.
    return query if _PASSIVE.match(query) else name


def parameters(text):
    fields = {}
    for key, pattern in [('package', _PACKAGE), ('dielectric', _DIELECTRIC)]:
        values = {v.upper().replace('NP0', 'C0G') for v in pattern.findall(text)}
        if values:
            fields[key] = values
    for value, unit in _VALUE.findall(text):
        # Lowercase m is milli, uppercase M is mega. Do not guess ambiguous units.
        if unit.startswith(('M', 'М')) and unit.lower() in ('mw', 'мвт'):
            continue
        if unit.startswith(('m', 'м')) and unit.lower() not in ('мкф', 'mw', 'мвт'):
            continue
        unit = (unit.casefold().replace('вт', 'w').replace('ом', 'ohm').replace('ω', 'ohm')
                .replace('мк', 'u').replace('μ', 'u')
                .translate(str.maketrans('кмнпфв', 'kmnpfv')))
        if unit in _UNITS:
            key, factor = _UNITS[unit]
            fields.setdefault(key, set()).add(Decimal(value.replace(',', '.')) * factor)
    return fields


def compatible(expected, title):
    actual = parameters(title)
    if ('resistance' in expected and 'capacitance' in actual or
            'capacitance' in expected and 'resistance' in actual):
        return False
    return all(not expected[k].isdisjoint(actual[k]) for k in expected.keys() & actual.keys())
