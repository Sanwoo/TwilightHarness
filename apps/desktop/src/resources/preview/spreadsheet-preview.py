"""Bounded, read-only openpyxl extraction. Never save, calculate, or follow workbook links."""
import colorsys
import datetime
import io
import json
import math
import re
import sys
import warnings
import zipfile
from decimal import Decimal, ROUND_HALF_UP, localcontext
from fractions import Fraction
from pathlib import Path
from xml.etree import ElementTree as ET

from openpyxl import load_workbook
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.styles.colors import COLOR_INDEX
from openpyxl.utils.cell import coordinate_to_tuple, column_index_from_string

MAX_CELLS = 250000
MAX_JSON = 32 * 1024 * 1024
ns = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main'}


def main():
    source, destination = map(Path, sys.argv[1:])
    notices = set()
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        if len(entries) > 10000 or sum(entry.file_size for entry in entries) > 128 * 1024 * 1024:
            raise ValueError('工作簿解压大小或条目数量超过预览上限。')
        if len({entry.filename for entry in entries}) != len(entries):
            raise ValueError('工作簿包含重复 ZIP 条目，不能可靠预览。')
        # Omit unsupported drawings in memory so they cannot break value/style extraction.
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w') as clean:
            for entry in entries:
                name = entry.filename
                lower = name.lower()
                if '/charts/' in lower:
                    notices.add('图表')
                if '/media/' in lower:
                    notices.add('图片')
                if '/drawings/' in lower and lower.endswith('.xml'):
                    notices.add('绘图/形状')
                if '/pivottables/' in lower:
                    notices.add('数据透视表')
                if any(part in lower for part in ['/drawings/', '/charts/', '/media/']):
                    continue
                data = archive.read(entry)
                if lower.endswith('.rels'):
                    root = ET.fromstring(data)
                    for child in list(root):
                        if child.attrib.get('Type', '').rsplit('/', 1)[-1] in {'drawing', 'image', 'chart', 'vmlDrawing'}:
                            root.remove(child)
                    data = ET.tostring(root, encoding='utf-8')
                if lower.startswith('xl/worksheets/') and lower.endswith('.xml'):
                    root = ET.fromstring(data)
                    for child in list(root):
                        tag = child.tag.rsplit('}', 1)[-1]
                        if tag == 'conditionalFormatting':
                            notices.add('条件格式')
                        if tag in {'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture'}:
                            root.remove(child)
                    data = ET.tostring(root, encoding='utf-8')
                clean.writestr(entry, data)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', UserWarning)
        authored = load_workbook(io.BytesIO(buffer.getvalue()), data_only=False, keep_links=False, rich_text=True)
        saved = load_workbook(io.BytesIO(buffer.getvalue()), data_only=True, keep_links=False, rich_text=True)
    try:
        if len(authored.worksheets) > 256 or sum(sheet.max_row * sheet.max_column for sheet in authored) > MAX_CELLS:
            raise ValueError('工作簿超过 256 个工作表或 250000 个单元格的预览上限。')
        theme = []
        if authored.loaded_theme:
            scheme = ET.fromstring(authored.loaded_theme).find('.//a:clrScheme', ns)
            if scheme is not None:
                colors = {node.tag.rsplit('}', 1)[-1]: next(iter(node)).attrib.get('lastClr', next(iter(node)).attrib.get('val', '000000')) for node in scheme}
                theme = [colors.get(name, '000000') for name in ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']]
        sheets = []
        formulas = missing = 0
        for sheet, values in zip(authored, saved):
            row_count, column_count = sheet.max_row, sheet.max_column
            rows = [{'size': float(sheet.sheet_format.defaultRowHeight or 15) * 4 / 3, 'hidden': bool(sheet.sheet_format.zeroHeight)} for _ in range(row_count)]
            columns = [{'size': float(sheet.sheet_format.defaultColWidth or 8.43) * 7 + 5, 'hidden': False} for _ in range(column_count)]
            for index, dimension in sheet.row_dimensions.items():
                if 1 <= index <= row_count:
                    rows[index - 1] = {'size': float(dimension.height if dimension.height is not None else sheet.sheet_format.defaultRowHeight or 15) * 4 / 3, 'hidden': bool(dimension.hidden)}
            for key, dimension in sheet.column_dimensions.items():
                start = dimension.min or column_index_from_string(key)
                end = min(dimension.max or start, column_count)
                for index in range(start, end + 1):
                    columns[index - 1] = {'size': float(dimension.width) * 7 + 5 if dimension.width is not None else 64, 'hidden': bool(dimension.hidden)}
            cells = []
            for row in sheet:
                for cell in row:
                    if cell.value is None and not cell.has_style:
                        continue
                    formula = cell.value if cell.data_type == 'f' and isinstance(cell.value, str) else None
                    value = values.cell(cell.row, cell.column).value if formula else cell.value
                    if formula:
                        formulas += 1
                        missing += value is None
                    rich = isinstance(value, CellRichText)
                    primitive = str(value) if rich or isinstance(value, (datetime.datetime, datetime.date, datetime.time, datetime.timedelta)) else value
                    if isinstance(primitive, float) and not math.isfinite(primitive):
                        primitive = str(primitive)
                    if primitive is not None and not isinstance(primitive, (str, bool, int, float)):
                        primitive = str(primitive)
                    text = display(value, cell.number_format)
                    if text is None:
                        text = str(primitive)
                        notices.add('部分数字格式未支持，相关单元格显示原始值')
                    item = {'row': cell.row - 1, 'column': cell.column - 1, 'value': primitive, 'text': text, 'cached': not formula or value is not None, 'style': cell.style_id}
                    if formula:
                        item['formula'] = formula
                    if rich:
                        item['runs'] = [{'text': str(run.text) if isinstance(run, TextBlock) else str(run), 'font': font(run.font, theme, cell.font) if isinstance(run, TextBlock) else font(cell.font, theme)} for run in value]
                    cells.append(item)
            frozen = coordinate_to_tuple(str(sheet.freeze_panes)) if sheet.freeze_panes else (1, 1)
            sheets.append({'name': sheet.title, 'state': sheet.sheet_state, 'rows': rows, 'columns': columns, 'freeze': {'rows': frozen[0] - 1, 'columns': frozen[1] - 1},
                           'merges': [{'row': area.min_row - 1, 'column': area.min_col - 1, 'rows': area.max_row - area.min_row + 1, 'columns': area.max_col - area.min_col + 1} for area in sheet.merged_cells.ranges], 'cells': cells})
        # Style IDs are interned lazily by openpyxl while visiting cells.
        styles = [style(item, theme, authored) for item in authored._cell_styles]
        output = json.dumps({'sheets': sheets, 'styles': styles, 'formulas': formulas, 'missingResults': missing, 'notices': sorted(notices)}, ensure_ascii=False, allow_nan=False).encode('utf-8')
        if len(output) > MAX_JSON:
            raise ValueError('工作簿提取结果超过 32 MiB 预览上限。')
        destination.write_bytes(output)
    finally:
        authored.close()
        saved.close()


def color(value, theme, fallback='#000000'):
    if value is None:
        return fallback
    if value.type == 'rgb':
        raw = value.rgb[-6:]
    elif value.type == 'indexed' and 0 <= value.indexed < len(COLOR_INDEX):
        raw = COLOR_INDEX[value.indexed][-6:]
    elif value.type == 'theme' and 0 <= value.theme < len(theme):
        raw = theme[value.theme]
    else:
        return fallback
    if not re.fullmatch('[a-fA-F0-9]{6}', raw):
        return fallback
    if value.tint:
        rgb = [int(raw[index:index + 2], 16) / 255 for index in (0, 2, 4)]
        h, l, s = colorsys.rgb_to_hls(*rgb)
        l = l * (1 + value.tint) if value.tint < 0 else l * (1 - value.tint) + value.tint
        raw = ''.join(f'{round(channel * 255):02x}' for channel in colorsys.hls_to_rgb(h, l, s))
    return '#' + raw


def font(value, theme, fallback=None):
    def field(name, default):
        result = getattr(value, name, None)
        return result if result is not None else getattr(fallback, name, default) if fallback is not None else default
    return {'family': str(getattr(value, 'rFont', None) or field('name', None) or 'Arial'), 'size': max(1, float(field('sz', 11) or 11)), 'color': color(field('color', None), theme),
            'bold': bool(field('b', False)), 'italic': bool(field('i', False)), 'underline': bool(field('u', False)), 'strike': bool(field('strike', False))}


def style(value, theme, book):
    source_font, fill, border, alignment = book._fonts[value.fontId], book._fills[value.fillId], book._borders[value.borderId], book._alignments[value.alignmentId]
    from openpyxl.styles.numbers import BUILTIN_FORMATS
    number_format = BUILTIN_FORMATS.get(value.numFmtId, 'General') if value.numFmtId < 164 else book._number_formats[value.numFmtId - 164]
    borders = {}
    for side in ['top', 'right', 'bottom', 'left']:
        edge = getattr(border, side)
        kind = edge.style if edge else None
        width = 3 if kind == 'thick' else 2 if kind and kind.startswith('medium') else 1
        line = 'double' if kind == 'double' else 'dotted' if kind == 'dotted' else 'dashed' if kind and ('dash' in kind.lower() or kind == 'slantDashDot') else 'solid'
        borders[side] = f'{width}px {line} {color(edge.color, theme)}' if kind else ''
    return {'font': font(source_font, theme), 'fill': color(fill.fgColor, theme, '#ffffff') if fill.patternType == 'solid' else '#ffffff', 'borders': borders,
            'horizontal': alignment.horizontal if alignment.horizontal in {'left', 'right', 'center', 'justify'} else 'general',
            'vertical': 'middle' if alignment.vertical == 'center' else alignment.vertical if alignment.vertical in {'top', 'bottom'} else 'bottom', 'wrap': bool(alignment.wrap_text), 'numberFormat': number_format}


def display(value, number_format):
    if value is None:
        return ''
    if isinstance(value, bool):
        return 'TRUE' if value else 'FALSE'
    if not isinstance(value, (int, float, datetime.date, datetime.time, datetime.timedelta)) or number_format.lower() == 'general':
        return str(value)
    # Keep literals separate from format codes, including escaped commas and semicolons.
    tokens = re.findall(r'"[^"]*"|\\.|_.|\*.|\[[^\]]*\]|[^"\\\[_*]', number_format, re.S)
    if ''.join(tokens) != number_format:
        return None
    sections = [[]]
    for token in tokens:
        if token == ';':
            sections.append([])
        else:
            sections[-1].append(token)
    if len(sections) > 4:
        return None
    amount = value.total_seconds() if isinstance(value, datetime.timedelta) else value if isinstance(value, (int, float)) else 1
    selected = sections[1] if amount < 0 and len(sections) > 1 else sections[2] if amount == 0 and len(sections) > 2 else sections[0]
    literals, codes = [], []
    for token in selected:
        if token.startswith(('"', '\\', '_')):
            literals.append(token[1:-1] if token.startswith('"') else ' ' if token.startswith('_') else token[1:])
            codes.append('\0')
        elif token.startswith('*') or re.fullmatch(r'\[(?:black|blue|cyan|green|magenta|red|white|yellow|color\d+)\]', token, re.I):
            continue
        elif token.startswith('[$'):
            currency = re.fullmatch(r'\[\$([^\]-]*)(?:-[a-fA-F0-9]+)?\]', token)
            if not currency:
                return None
            literals.append(currency[1])
            codes.append('\0')
        elif token.startswith('[') and not re.fullmatch(r'\[(hh?|mm?|ss?)\]', token, re.I):
            return None
        else:
            codes.append(token)
    mask = ''.join(codes)
    negative = amount < 0 and len(sections) == 1
    if isinstance(value, datetime.timedelta) or re.search(r'\[(hh?|mm?|ss?)\]', mask, re.I):
        text = duration_display(value, mask)
    elif isinstance(value, (datetime.date, datetime.time)):
        text = date_display(value, mask)
    else:
        text = number_display(abs(value), mask)
    if text is None:
        return None
    values = iter(literals)
    return ('-' if negative else '') + re.sub('\0', lambda match: next(values), text)


def literal_affixes(prefix, suffix):
    return not re.search(r'[a-zA-Z0-9#?,./:@\[\]]', prefix + suffix)


def date_display(value, mask):
    fmt = mask.lower()
    pattern = r'am/pm|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s'
    if re.search(r'[^\0\s/.,:()\-]', re.sub(pattern, '', fmt)):
        return None
    parts, end = [], 0
    for match in re.finditer(pattern, fmt):
        token = match.group()
        minute = token in {'m', 'mm'} and (re.search(r'(?:h|m)[^a-z]*$', fmt[:match.start()]) or re.match(r'[^a-z]*s', fmt[match.end():]))
        field = 'minute' if minute else {'y': 'year', 'm': 'month', 'd': 'day', 'h': 'hour', 's': 'second', 'a': 'hour'}[token[0]]
        if not hasattr(value, field):
            return None
        spec = '%M' if minute else {'yyyy': '%Y', 'yy': '%y', 'mmmm': '%B', 'mmm': '%b', 'mm': '%m', 'm': '%m', 'dddd': '%A', 'ddd': '%a', 'dd': '%d', 'd': '%d', 'hh': '%I' if 'am/pm' in fmt else '%H', 'h': '%I' if 'am/pm' in fmt else '%H', 'ss': '%S', 's': '%S', 'am/pm': '%p'}[token]
        text = value.strftime(spec)
        parts.extend([fmt[end:match.start()], text.lstrip('0') or '0' if len(token) == 1 else text])
        end = match.end()
    return ''.join(parts) + fmt[end:]


def duration_display(value, mask):
    match = re.search(r'\[h{1,2}\](?::mm(?::ss)?)?|\[m{1,2}\](?::ss)?|\[s{1,2}\]', mask, re.I)
    if not match:
        return None
    prefix, suffix = mask[:match.start()], mask[match.end():]
    fraction = re.match(r'\.(0+)', suffix)
    precision = len(fraction[1]) if fraction else 0
    if precision > 6 or (fraction and not match.group().lower().endswith(('ss', 's]'))):
        return None
    suffix = suffix[len(fraction[0]):] if fraction else suffix
    if not literal_affixes(prefix, suffix):
        return None
    seconds = abs(Fraction(value.days * 86400 + value.seconds) + Fraction(value.microseconds, 1000000)) if isinstance(value, datetime.timedelta) else abs(Fraction(str(value))) * 86400
    ticks = math.floor(seconds * 10 ** precision + Fraction(1, 2))
    total, remainder = divmod(ticks, 10 ** precision)
    units = {'h': 3600, 'm': 60, 's': 1}
    elapsed = match.group().lower()
    unit = elapsed[1]
    width = elapsed.index(']') - 1
    text = str(total // units[unit]).zfill(width)
    text += ''.join(':' + str(total // units[token] % 60).zfill(2) for token in re.findall(r':([ms])', elapsed))
    return prefix + text + (f'.{remainder:0{precision}d}' if precision else '') + suffix


def number_display(value, mask):
    fraction = re.search(r'(?:(?P<whole>[#0?]+) +)?(?P<numerator>[#0?]+)/(?P<denominator>[1-9][0-9]*|[#0?]+)', mask)
    if fraction:
        prefix, suffix = mask[:fraction.start()], mask[fraction.end():]
        if not literal_affixes(prefix, suffix) or '%' in prefix + suffix:
            return None
        whole = math.floor(value) if fraction['whole'] else 0
        remainder = Fraction(str(value)) - whole
        denominator = fraction['denominator']
        if re.fullmatch(r'[1-9][0-9]*', denominator):
            divisor = int(denominator)
            numerator = math.floor(remainder * divisor + Fraction(1, 2))
        else:
            nearest = remainder.limit_denominator(10 ** len(denominator) - 1)
            numerator, divisor = nearest.numerator, nearest.denominator
        if fraction['whole']:
            carry, numerator = divmod(numerator, divisor)
            whole += carry
        integer = str(whole) if fraction['whole'] and (whole or '0' in fraction['whole']) else ''
        part = f'{numerator}/{divisor}' if numerator or '0' in fraction['numerator'] else ''
        return prefix + ' '.join(text for text in [integer, part] if text) + suffix
    match = re.search(r'[#0?][#0?,]*(?:\.[#0?]+)?(?:[Ee][+-]0+)?', mask)
    if not match:
        return mask if literal_affixes(mask, '') else None
    prefix, suffix = mask[:match.start()], mask[match.end():]
    spec = match.group().rstrip(',')
    scale = len(match.group()) - len(spec) + len(suffix) - len(suffix.lstrip(','))
    suffix = suffix.lstrip(',')
    number = re.fullmatch(r'([#0]+(?:,[#0]+)*)(?:\.([0#]+))?(?:([Ee])([+-])(0+))?', spec)
    if not number or not literal_affixes(prefix, suffix):
        return None
    integer, decimal, exponent, sign, digits = number.groups()
    if (',' in integer and (not re.fullmatch(r'[#0]{1,3}(?:,[#0]{3})+', integer) or integer.count('0') > 1)) or (exponent and integer != '0') or (decimal and not re.fullmatch(r'0*#*', decimal)):
        return None
    if not math.isfinite(value):
        return None
    decimals = len(decimal or '')
    with localcontext() as context:
        context.prec = max(28, len(str(value)))
        context.rounding = ROUND_HALF_UP
        amount = Decimal(str(value)).scaleb(2 * mask.count('%') - 3 * scale)
        text = format(amount, f'.{decimals}E' if exponent else (',' if ',' in integer else '') + f'.{decimals}f')
    if exponent:
        mantissa, power = text.split('E')
        text = mantissa + exponent + ('-' if int(power) < 0 else '+' if sign == '+' else '') + str(abs(int(power))).zfill(len(digits))
    else:
        whole, point, tail = text.partition('.')
        whole = whole.zfill(integer.count('0')) if '0' in integer else '' if whole == '0' else whole
        minimum = (decimal or '').count('0')
        while tail.endswith('0') and len(tail) > minimum:
            tail = tail[:-1]
        text = whole + (point + tail if tail else '')
    return prefix + text + suffix


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
