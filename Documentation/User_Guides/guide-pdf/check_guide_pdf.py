#!/usr/bin/env python3
"""Checks the Tester User Guide's PDF against the guide it was made from.

    python3 check_guide_pdf.py GUIDE.md GUIDE.pdf --repo ROOT
        [--ref origin/main] [--place PATH-OF-THE-GUIDE-IN-THE-REPOSITORY]
        [--collection OTST_V2.0.303 --server 1.11.713 --release 2026.767]
        [--previous OLD.pdf --previous-md OLD.md] [--pictures DIR]

It reads the Markdown as GitHub does (pandoc, GitHub-flavoured Markdown) and the
PDF with poppler (pdftotext) and pypdf, and makes nothing: it prints one line
per check, the figures it counted, and ends with status 1 when a check found
something. It does not use the script that makes the PDF.

Needs: pandoc, poppler's pdftotext (and pdftoppm for --pictures), git, and
Python 3 with pypdf and fontTools.
"""
import argparse
import difflib
import html
import io
import re
import subprocess
import sys
import unicodedata
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, unquote

import pypdf
from fontTools.ttLib import TTFont
from pypdf.generic import ContentStream

REPO_URL = 'https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner'
PLACE = 'Documentation/User_Guides/OSCAR - Tester User Guide.md'
NOTO = '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf'
MARGIN_PT = 2 / 2.54 * 72  # the 2 cm margins of the page
FOOTER_BAND_PT = 1 / 2.54 * 72  # the footer's frame: from 2 cm to 1 cm above the paper's edge
EDGE_PT = 1.0  # a box may pass a margin by this much (a box is the font's, not the ink's)
OVER_X_PT, OVER_Y_PT = 0.5, 1.0  # two boxes are over one another past this, both ways
FOOTER = re.compile(r'^(.+) \| (\d{1,2} [A-Z][a-z]+ \d{4}) \| Page (\d+) of (\d+)$')
BLOCK_TAGS = {'p', 'li', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'ul', 'ol',
              'table', 'thead', 'tbody', 'tr', 'div', 'hr', 'br', 'body', 'html', 'head', 'dl', 'dt', 'dd'}
INLINE_TAGS = {'a', 'strong', 'em', 'code', 'span', 'del', 'sup', 'sub', 'img', 'input', 'kbd', 'b', 'i',
               'colgroup', 'col', 'title', 'meta', 'style', 'link', 'section'}
HEADINGS = ('h1', 'h2', 'h3', 'h4', 'h5', 'h6')


def run(*cmd, text=True, data=None):
  return subprocess.run(cmd, check=True, capture_output=True, text=text, input=data).stdout


def counted(ch):
  """A letter or a digit."""
  return unicodedata.category(ch)[0] in 'LN'


def letters(text):
  return ''.join(ch for ch in text if counted(ch))


def name_of(ch):
  return 'U+%04X %s' % (ord(ch), unicodedata.name(ch, '?'))


# -- the guide, as GitHub reads it

class Guide(HTMLParser):
  """The guide's HTML as its parts in reading order: text, list numbers, headings, links, tables."""

  def __init__(self):
    super().__init__(convert_charrefs=True)
    self.parts = []  # {'kind': 'text'|'number', 'text', 'table', 'head', 'pre', 'heading', 'cell'}
    self.headings = []  # {'level', 'id', 'text', 'part'}
    self.links = []  # {'href', 'text'}
    self.tables = []  # the text of each table's header row
    self.unknown = []  # tags that are no HTML: text written between angle brackets
    self.buf, self.stack, self.lists = [], [], []
    self.table, self.in_head, self.in_pre = None, False, False
    self.heading, self.link, self.cell = None, None, False
    self.bullets = 0

  def flush(self):
    text = ''.join(self.buf)
    self.buf = []
    if not text.strip():
      return
    self.parts.append({'kind': 'text', 'text': text, 'table': self.table, 'head': self.in_head,
                       'pre': self.in_pre, 'heading': self.heading is not None, 'cell': self.cell})
    if self.heading is not None:
      self.heading['text'] += text
      self.heading.setdefault('part', len(self.parts) - 1)
    if self.in_head and self.table is not None:
      self.tables[self.table] += ' ' + text

  def handle_starttag(self, tag, attrs):
    attrs = dict(attrs)
    if tag not in BLOCK_TAGS and tag not in INLINE_TAGS:
      self.unknown.append(tag)
      return
    if tag in BLOCK_TAGS:
      self.flush()
    if tag == 'table':
      self.tables.append('')
      self.table = len(self.tables) - 1
    elif tag == 'thead':
      self.in_head = True
    elif tag in ('td', 'th'):
      self.cell = True
    elif tag == 'pre':
      self.in_pre = True
    elif tag == 'ol':
      self.lists.append(['ol', int(attrs.get('start', 1)) - 1])
    elif tag == 'ul':
      self.lists.append(['ul', 0])
    elif tag == 'li' and self.lists:
      self.lists[-1][1] += 1
      if self.lists[-1][0] == 'ol':
        self.parts.append({'kind': 'number', 'text': str(self.lists[-1][1]), 'table': None,
                           'head': False, 'pre': False, 'heading': False, 'cell': False})
      else:
        self.bullets += 1
    elif tag in HEADINGS:
      self.heading = {'level': int(tag[1]), 'id': attrs.get('id', ''), 'text': ''}
      self.headings.append(self.heading)
    elif tag == 'a' and 'href' in attrs:
      self.link = {'href': attrs['href'], 'text': ''}
      self.links.append(self.link)

  def handle_endtag(self, tag):
    if tag in BLOCK_TAGS:
      self.flush()
    if tag == 'table':
      self.table = None
    elif tag == 'thead':
      self.in_head = False
    elif tag in ('td', 'th'):
      self.cell = False
    elif tag == 'pre':
      self.in_pre = False
    elif tag in ('ol', 'ul') and self.lists:
      self.lists.pop()
    elif tag in HEADINGS:
      self.heading = None
    elif tag == 'a':
      self.link = None

  def handle_data(self, data):
    self.buf.append(data)
    if self.link is not None:
      self.link['text'] += data


def read_guide(markdown):
  guide = Guide()
  guide.feed(run('pandoc', '-f', 'gfm', '-t', 'html', '--wrap=none', '--no-highlight', data=markdown))
  guide.close()
  guide.flush()
  return guide


# -- the PDF's text, in the order it is drawn

class PdfText:
  """The PDF's text without its footers: the lines, and the letters and digits with where each is."""

  def __init__(self, pdf):
    pages = run('pdftotext', '-raw', str(pdf), '-').split('\f')
    if pages and not pages[-1].strip():
      pages.pop()
    self.pages = len(pages)
    self.footers, self.lines = [], []  # lines: (page, text)
    self.first = pages[0] if pages else ''
    for number, page in enumerate(pages, 1):
      found = None
      for line in page.split('\n'):
        match = FOOTER.match(line.strip())
        if match and found is None:
          found = match
        elif line.strip():
          self.lines.append((number, line))
      self.footers.append(found)
    self.stream, self.line_of = [], []
    for index, (_, line) in enumerate(self.lines):
      for ch in line:
        if counted(ch):
          self.stream.append(ch)
          self.line_of.append(index)
    self.stream = ''.join(self.stream)
    self.others = Counter(ch for _, line in self.lines for ch in line
                          if not counted(ch) and not ch.isspace())

  def page_at(self, pos):
    return self.lines[self.line_of[min(pos, len(self.line_of) - 1)]][0] if self.line_of else 0


def follow(guide, pdf):
  """Follows the guide's letters and digits through the PDF's, word by word.

  Gives where each part of the guide starts and ends in the PDF's stream, the
  words written on two lines, the header rows a table repeats on a new page,
  and what one of the two holds and the other does not."""
  stream, pos = pdf.stream, 0
  headers = [letters(text) for text in guide.tables]
  spans, broken, repeats = [], [], Counter()
  missing, extra, compared = [], [], 0
  words = []
  for index, part in enumerate(guide.parts):
    for word in part['text'].split():
      if letters(word):
        words.append((index, word, letters(word)))
  starts, ends = {}, {}
  for at, (index, word, want) in enumerate(words):
    part = guide.parts[index]
    if not stream.startswith(want, pos):
      head = headers[part['table']] if part['table'] is not None else ''
      if head and not part['head'] and stream.startswith(head, pos) \
              and stream.startswith(want, pos + len(head)):
        repeats[part['table']] += 1
        pos += len(head)
      else:
        ahead = ''.join(w[2] for w in words[at:at + 12])[:40]
        found = stream.find(ahead, pos, pos + 4000)
        if found < 0:
          missing.append((pdf.page_at(pos), word))
          continue
        extra.append((pdf.page_at(pos), stream[pos:found]))
        pos = found
    end = pos + len(want)
    if pdf.line_of[pos] != pdf.line_of[end - 1]:
      broken.append({'word': word, 'page': pdf.page_at(pos), 'table': part['table'],
                     'cell': part['cell'], 'pre': part['pre']})
    starts.setdefault(index, pos)
    ends[index] = end
    compared += len(want) if part['kind'] == 'text' else 0
    pos = end
  if pos < len(stream):
    extra.append((pdf.page_at(pos), stream[pos:]))
  for index in range(len(guide.parts)):
    spans.append((starts.get(index), ends.get(index)))
  return {'spans': spans, 'broken': broken, 'repeats': repeats, 'missing': missing, 'extra': extra,
          'compared': compared}


# -- the PDF's pages: boxes of the words, pictures, fonts, links

def word_boxes(pdf):
  """Per page: its size, and its lines as lists of words (text, xMin, yMin, xMax, yMax), y from the top."""
  out = run('pdftotext', '-bbox-layout', str(pdf), '-')
  pages = []
  for page in re.finditer(r'<page width="([\d.]+)" height="([\d.]+)">(.*?)</page>', out, re.S):
    lines = []
    for line in re.finditer(r'<line [^>]*>(.*?)</line>', page.group(3), re.S):
      words = [(html.unescape(m.group(5)),) + tuple(float(m.group(i)) for i in (1, 2, 3, 4))
               for m in re.finditer(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" '
                                    r'yMax="([\d.]+)">(.*?)</word>', line.group(1), re.S)]
      if words:
        lines.append(words)
    pages.append({'width': float(page.group(1)), 'height': float(page.group(2)), 'lines': lines})
  return pages


def times(m, n):
  """The matrix m, then n."""
  return (m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
          m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
          m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5])


def raw_bytes(string):
  return string.original_bytes if hasattr(string, 'original_bytes') else bytes(string)


def to_unicode(font):
  """A font's own table from its codes to characters."""
  table = {}
  if '/ToUnicode' not in font:
    return table
  data = font['/ToUnicode'].get_data().decode('latin1')
  for block in re.findall(r'beginbfchar(.*?)endbfchar', data, re.S):
    for code, value in re.findall(r'<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>', block):
      table[int(code, 16)] = bytes.fromhex(value).decode('utf-16-be', 'replace')
  for block in re.findall(r'beginbfrange(.*?)endbfrange', data, re.S):
    for low, high, value in re.findall(r'<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>', block):
      for step in range(int(high, 16) - int(low, 16) + 1):
        table[int(low, 16) + step] = chr(int(value, 16) + step)
  return table


def read_drawing(reader):
  """What each page draws: the codes shown in each font, and where each picture is."""
  fonts, pictures = {}, []
  for number, page in enumerate(reader.pages, 1):
    resources = page['/Resources']
    page_fonts = resources.get('/Font') or {}
    xobjects = resources.get('/XObject') or {}
    height = float(page.mediabox.height)
    ctm, stack, font = (1, 0, 0, 1, 0, 0), [], None
    for operands, operator in ContentStream(page.get_contents(), reader).operations:
      if operator == b'q':
        stack.append(ctm)
      elif operator == b'Q':
        ctm = stack.pop() if stack else ctm
      elif operator == b'cm':
        ctm = times(tuple(float(v) for v in operands), ctm)
      elif operator == b'Tf':
        ref = page_fonts.raw_get(operands[0])
        font = fonts.setdefault(ref.idnum, {'font': ref.get_object(), 'codes': Counter()})
      elif operator in (b'Tj', b"'", b'"') and font is not None:
        font['codes'].update(raw_bytes(operands[-1]))
      elif operator == b'TJ' and font is not None:
        for item in operands[0]:
          if isinstance(item, (str, bytes)):
            font['codes'].update(raw_bytes(item))
      elif operator == b'Do':
        target = xobjects[operands[0]].get_object()
        if target.get('/Subtype') == '/Image':
          xs = [ctm[0] * x + ctm[2] * y + ctm[4] for x in (0, 1) for y in (0, 1)]
          ys = [ctm[1] * x + ctm[3] * y + ctm[5] for x in (0, 1) for y in (0, 1)]
          pictures.append({'page': number, 'id': xobjects.raw_get(operands[0]).idnum,
                           'box': (min(xs), height - max(ys), max(xs), height - min(ys))})
        else:
          raise SystemExit('page %d draws a form: this script does not read inside one' % number)
  return fonts, pictures


def check_fonts(fonts):
  """Per font: how many characters it draws, and those it cannot draw."""
  rows, undrawn, empty, outside = [], [], [], []
  for entry in fonts.values():
    font, codes = entry['font'], entry['codes']
    name = str(font.get('/BaseFont', '?')).lstrip('/')
    table = to_unicode(font)
    descriptor = font.get('/FontDescriptor')
    program = descriptor.get_object().get('/FontFile2') if descriptor is not None else None
    if program is None:
      drawn = Counter()
      for code, count in codes.items():
        if name == 'Symbol':
          drawn['•' if code == 0xB7 else 'Symbol code %d' % code] += count
        else:
          drawn[bytes([code]).decode('cp1252', 'replace')] += count
      visible = {ch: n for ch, n in drawn.items() if not ch.isspace()}
      rows.append((name, 'not in the file', sum(codes.values()), len(codes)))
      outside.append((name, visible))
      continue
    tt = TTFont(io.BytesIO(program.get_data()))
    cmap = tt['cmap'].tables[0].cmap
    glyf = tt['glyf']
    for code, count in sorted(codes.items()):
      ch = table.get(code, '')
      glyph = cmap.get(code)
      if glyph is None or tt.getGlyphID(glyph) == 0:
        undrawn.append((name, code, ch, count))
      elif glyf[glyph].numberOfContours == 0 and ch.strip() and ch != '\xa0':
        empty.append((name, code, ch, count))
    rows.append((name, 'in the file', sum(codes.values()), len(codes)))
  return rows, undrawn, empty, outside


def over(a, b):
  """Two boxes are over one another."""
  return (min(a[2], b[2]) - max(a[0], b[0]) > OVER_X_PT) and (min(a[3], b[3]) - max(a[1], b[1]) > OVER_Y_PT)


def check_boxes(pages, pictures):
  """Words and pictures against the margins and against one another."""
  outside, overlaps, on_picture, footer_wrong = [], [], [], []
  extremes = {'left': 1e9, 'top': 1e9, 'right': -1e9, 'bottom': -1e9}
  count = 0
  for number, page in enumerate(pages, 1):
    width, height = page['width'], page['height']
    body = []
    for line in page['lines']:
      in_footer = line[0][2] > height - MARGIN_PT - EDGE_PT
      for word in line:
        box = word[1:]
        count += 1
        if in_footer:
          if not (box[0] >= MARGIN_PT - EDGE_PT and box[2] <= width - MARGIN_PT + EDGE_PT
                  and box[1] >= height - MARGIN_PT - EDGE_PT
                  and box[3] <= height - FOOTER_BAND_PT + EDGE_PT):
            footer_wrong.append((number, word[0]))
          continue
        body.append(word)
        extremes['left'] = min(extremes['left'], box[0])
        extremes['top'] = min(extremes['top'], box[1])
        extremes['right'] = max(extremes['right'], box[2])
        extremes['bottom'] = max(extremes['bottom'], box[3])
        if (box[0] < MARGIN_PT - EDGE_PT or box[2] > width - MARGIN_PT + EDGE_PT
                or box[1] < MARGIN_PT - EDGE_PT or box[3] > height - MARGIN_PT + EDGE_PT):
          outside.append((number, word[0], box))
    body.sort(key=lambda w: w[2])
    for i, a in enumerate(body):
      for b in body[i + 1:]:
        if b[2] >= a[4]:
          break
        if over(a[1:], b[1:]):
          overlaps.append((number, a[0], b[0]))
    for picture in pictures:
      if picture['page'] != number:
        continue
      box = picture['box']
      if (box[0] < MARGIN_PT - EDGE_PT or box[2] > width - MARGIN_PT + EDGE_PT
              or box[1] < MARGIN_PT - EDGE_PT or box[3] > height - MARGIN_PT + EDGE_PT):
        outside.append((number, 'a picture', box))
      for word in body:
        if over(box, word[1:]):
          on_picture.append((number, word[0]))
  return {'words': count, 'outside': outside, 'overlaps': overlaps, 'on_picture': on_picture,
          'footer_wrong': footer_wrong, 'extremes': extremes}


def check_icon_spaces(guide, pictures, pages, icons):
  """An icon the guide follows with a space does not touch the word after it."""
  spaced = []
  for part in guide.parts:
    if part['kind'] != 'text' or part['pre']:
      continue
    text = part['text'].replace('\ufe0e', '').replace('\ufe0f', '')
    for at, ch in enumerate(text):
      if ch in icons:
        spaced.append(text[at + 1:at + 2].isspace())
  if len(spaced) != len(pictures):
    return None
  touching = []
  for wants_space, picture in zip(spaced, pictures):
    x0, y0, x1, y1 = picture['box']
    after = [w for line in pages[picture['page'] - 1]['lines'] for w in line
             if w[2] < (y0 + y1) / 2 < w[4] and w[1] > x1 - 1.5]
    if wants_space and after and min(w[1] for w in after) - x1 < 0.6:
      touching.append((picture['page'], min(after, key=lambda w: w[1])[0]))
  return touching


def anchors_of(markdown):
  return {h['id'] for h in read_guide(markdown).headings}


def check_links(reader, pages, guide, args):
  """Each link of the PDF against the guide's, and where it goes."""
  problems, notes = [], []
  page_of = {page.indirect_reference.idnum: number for number, page in enumerate(reader.pages, 1)}
  found = []
  for number, page in enumerate(reader.pages, 1):
    height = pages[number - 1]['height']
    for annot in page.get('/Annots') or []:
      annot = annot.get_object()
      if annot.get('/Subtype') != '/Link':
        continue
      x0, y0, x1, y1 = (float(v) for v in annot['/Rect'])
      rect = (min(x0, x1), height - max(y0, y1), max(x0, x1), height - min(y0, y1))
      text = ' '.join(w[0] for line in pages[number - 1]['lines'] for w in line
                      if rect[0] - 1 <= (w[1] + w[3]) / 2 <= rect[2] + 1
                      and rect[1] - 1 <= (w[2] + w[4]) / 2 <= rect[3] + 1)
      if '/Dest' in annot:
        dest = annot['/Dest']
        target = page_of.get(dest[0].idnum)
        top = pages[target - 1]['height'] - float(dest[3]) if target else None
        found.append({'kind': 'inside', 'page': number, 'y': rect[1], 'x': rect[0], 'text': text,
                      'to': (target, top)})
      elif '/A' in annot and annot['/A'].get('/S') == '/URI':
        found.append({'kind': 'web', 'page': number, 'y': rect[1], 'x': rect[0], 'text': text,
                      'to': str(annot['/A']['/URI'])})
      else:
        problems.append('page %d: a link of a kind this script does not know' % number)
  found.sort(key=lambda f: (f['page'], round(f['y']), f['x']))
  merged = []
  for link in found:
    if merged and merged[-1]['kind'] == link['kind'] and merged[-1]['to'] == link['to'] \
            and merged[-1]['parts'] == 1 and link['page'] == merged[-1]['page'] \
            and 0 < link['y'] - merged[-1]['y'] < 20:
      merged[-1]['text'] += ' ' + link['text']
      merged[-1]['parts'] += 1
    else:
      merged.append(dict(link, parts=1))
  inside = [m for m in merged if m['kind'] == 'inside']
  web = [m for m in merged if m['kind'] == 'web']
  by_id = {h['id']: h for h in guide.headings}
  loose = {h['id'].replace('-', ''): h for h in guide.headings}
  want_inside = [l for l in guide.links if l['href'].startswith('#')]
  want_web = [l for l in guide.links if not l['href'].startswith('#')]
  if len(inside) != len(want_inside):
    problems.append('%d links inside the PDF for %d in the guide' % (len(inside), len(want_inside)))
  for link, want in zip(inside, want_inside):
    anchor = want['href'][1:]
    heading = by_id.get(anchor)
    if heading is None:
      heading = loose.get(anchor.replace('-', ''))
      if heading is not None:
        notes.append('the guide\'s link %s names no heading as GitHub names them (GitHub\'s anchor is '
                     '#%s): on GitHub it goes nowhere' % (want['href'], heading['id']))
    if letters(link['text']) != letters(want['text']):
      problems.append('page %d: the link reads "%s", the guide\'s "%s"'
                      % (link['page'], link['text'], want['text']))
    target, top = link['to']
    if target is None or heading is None:
      problems.append('page %d: the link "%s" has no destination' % (link['page'], link['text']))
      continue
    below = sorted((line for line in pages[target - 1]['lines'] if line[0][2] >= top - 3),
                   key=lambda line: line[0][2])
    landing = ' '.join(w[0] for w in below[0]) if below else ''
    if not letters(landing) or not (letters(heading['text']).startswith(letters(landing))
                                    or letters(landing).startswith(letters(heading['text']))):
      problems.append('page %d: the link "%s" lands on "%s", not on its heading "%s"'
                      % (link['page'], link['text'], landing, heading['text']))
  if len(web) != len(want_web):
    problems.append('%d links out of the PDF for %d in the guide' % (len(web), len(want_web)))
  files, others = 0, []
  folder = Path(args.place).parent
  for link, want in zip(web, want_web):
    href = want['href']
    if letters(link['text']) != letters(want['text']):
      problems.append('page %d: the link reads "%s", the guide\'s "%s"'
                      % (link['page'], link['text'], want['text']))
    if re.match(r'[a-z]+://', href):
      if link['to'] != href:
        problems.append('page %d: the link goes to %s, the guide\'s to %s' % (link['page'], link['to'], href))
      others.append(href)
      continue
    path, _, fragment = unquote(href).partition('#')
    parts = []
    for piece in (folder / path).parts:
      if piece == '..':
        parts.pop()
      elif piece != '.':
        parts.append(piece)
    path = '/'.join(parts)
    url = '%s/blob/main/%s%s' % (REPO_URL, quote(path), '#' + fragment if fragment else '')
    if link['to'] != url:
      problems.append('page %d: the link goes to %s, expected %s' % (link['page'], link['to'], url))
    exists = subprocess.run(['git', '-C', args.repo, 'cat-file', '-e', '%s:%s' % (args.ref, path)],
                            capture_output=True).returncode == 0
    if not exists:
      problems.append('page %d: %s is not a file of %s' % (link['page'], path, args.ref))
      continue
    files += 1
    if fragment and path.endswith('.md'):
      target = run('git', '-C', args.repo, 'show', '%s:%s' % (args.ref, path))
      if fragment not in anchors_of(target):
        problems.append('page %d: %s has no heading #%s' % (link['page'], path, fragment))
  return {'inside': len(inside), 'inside_parts': sum(m['parts'] for m in inside), 'web': len(web),
          'web_parts': sum(m['parts'] for m in web), 'files': files, 'others': others,
          'problems': problems, 'notes': notes}


def outline_titles(reader):
  titles = []

  def walk(items):
    for item in items:
      if isinstance(item, list):
        walk(item)
      else:
        titles.append(str(item['/Title']))
  walk(reader.outline or [])
  return titles


# -- the guide's characters that are no letter and no digit

def check_other_characters(guide, pdf, result):
  """Punctuation, arrows and signs: as many in the PDF as in the guide; the rest are pictures or left out."""
  want = Counter()
  in_pre = Counter()
  for part in guide.parts:
    if part['kind'] != 'text':
      continue
    for ch in part['text']:
      if not counted(ch) and not ch.isspace():
        want[ch] += 1
        if part['pre']:
          in_pre[ch] += 1
  have = Counter(pdf.others)
  for table, times_repeated in result['repeats'].items():
    for ch in guide.tables[table]:
      if not counted(ch) and not ch.isspace():
        have[ch] -= times_repeated
  have['•'] -= guide.bullets  # the bullets the lists draw
  have['-'] -= want['\u2011']  # a non-breaking hyphen is written as a plain one
  have['.'] -= sum(1 for part in guide.parts if part['kind'] == 'number')  # the dot after a list's number
  same, absent, differ = 0, Counter(), []
  for ch in sorted(set(want) | set(k for k, v in have.items() if v)):
    if want[ch] == have[ch]:
      same += want[ch]
    elif have[ch] == 0 and want[ch]:
      absent[ch] = want[ch]
    else:
      differ.append((ch, want[ch], have[ch]))
  return {'same': same, 'absent': absent, 'differ': differ, 'in_pre': in_pre}


# -- the PDF of before

def sections_of(markdown):
  """The guide cut at its headings: (heading line, text under it)."""
  out, fence = [], False
  for line in markdown.split('\n'):
    if line.startswith('```'):
      fence = not fence
    if not fence and re.match(r'#{1,6} ', line):
      out.append([line.strip(), []])
    elif out:
      out[-1][1].append(line.rstrip())
  return [(head, '\n'.join(body).strip()) for head, body in out]


def section_lines(markdown, guide, pdf, result):
  """Per section of the guide: the PDF's lines it takes, and which of them hold a table's text."""
  heads = sections_of(markdown)
  if len(heads) != len(guide.headings):
    raise SystemExit('%d headings in the Markdown, %d in its HTML' % (len(heads), len(guide.headings)))
  first, last = {}, {}
  for part, (start, end) in zip(guide.parts, result['spans']):
    if part['table'] is not None and start is not None:
      first.setdefault(part['table'], pdf.line_of[start])
      last[part['table']] = pdf.line_of[end - 1]
  in_table = set()  # with the cells that hold no letter and the header rows repeated
  for table in first:
    in_table.update(range(first[table], last[table] + 1))
  starts = []
  for heading in guide.headings:
    start = result['spans'][heading['part']][0]
    starts.append(pdf.line_of[start])
  starts.append(len(pdf.lines))
  out, seen = {}, Counter()
  for index, (head, body) in enumerate(heads):
    seen[head] += 1
    lines = [(pdf.lines[i][1].strip(), i in in_table) for i in range(starts[index], starts[index + 1])]
    out[(head, seen[head])] = (body, lines)
  return out


def compare_previous(args, markdown, guide, pdf, result):
  old_markdown = Path(args.previous_md).read_text(encoding='utf-8')
  old_guide = read_guide(old_markdown)
  old_pdf = PdfText(args.previous)
  old_result = follow(old_guide, old_pdf)
  if old_result['missing'] or old_result['extra']:
    print('   the PDF of before does not hold its own guide letter for letter: %d words missing, %d runs more'
          % (len(old_result['missing']), len(old_result['extra'])))
  new = section_lines(markdown, guide, pdf, result)
  old = section_lines(old_markdown, old_guide, old_pdf, old_result)
  same_sections = [key for key in new if key in old and new[key][0] == old[key][0]]
  lines = {True: 0, False: 0}  # in a table or not: the lines of the new PDF
  same = {True: 0, False: 0}
  samples = []
  for key in same_sections:
    a, b = old[key][1], new[key][1]
    text_a = [t for t, _ in a]
    text_b = [t for t, _ in b]
    matcher = difflib.SequenceMatcher(None, text_a, text_b, autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
      for j in range(j1, j2):
        lines[b[j][1]] += 1
        if tag == 'equal':
          same[b[j][1]] += 1
        elif not b[j][1] and len(samples) < 40:
          samples.append((key[0], ' / '.join(text_a[i1:i2])[:110], b[j][0][:110]))
  print('   sections of the guide: %d; with the same text as before: %d (of %d before)'
        % (len(new), len(same_sections), len(old)))
  print('   their lines outside tables: %d, of which %d hold the same words as before'
        % (lines[False], same[False]))
  print('   their lines in tables: %d, of which %d hold the same words as before' % (lines[True], same[True]))
  for head, before, now in samples:
    print('      %s\n         before: %s\n         now:    %s' % (head, before, now))
  print('   pages: %d before, %d now' % (old_pdf.pages, pdf.pages))


# -- the report

class Report:
  def __init__(self):
    self.failed = 0

  def line(self, ok, text):
    print('%s %s' % ('ok  ' if ok else 'FAIL', text))
    if not ok:
      self.failed += 1

  @staticmethod
  def detail(items, limit=25):
    for item in items[:limit]:
      print('      %s' % (item,))
    if len(items) > limit:
      print('      … and %d more' % (len(items) - limit))


def main():
  parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
  parser.add_argument('guide')
  parser.add_argument('pdf')
  parser.add_argument('--repo', required=True, help='a checkout of the repository')
  parser.add_argument('--ref', default='origin/main', help='where a linked file must exist')
  parser.add_argument('--place', default=PLACE, help='the path of the guide in the repository')
  parser.add_argument('--collection')
  parser.add_argument('--server')
  parser.add_argument('--release')
  parser.add_argument('--previous', help='the PDF of before, to compare the sections whose text is the same')
  parser.add_argument('--previous-md', help='the guide the PDF of before was made from')
  parser.add_argument('--pictures', help='a folder to write each page as a picture, to look at')
  args = parser.parse_args()

  markdown = Path(args.guide).read_text(encoding='utf-8')
  guide = read_guide(markdown)
  pdf = PdfText(args.pdf)
  reader = pypdf.PdfReader(args.pdf)
  pages = word_boxes(args.pdf)
  report = Report()
  print('%s: %d pages, %d bytes' % (Path(args.pdf).name, len(reader.pages), Path(args.pdf).stat().st_size))
  print('%s: %d lines, %d headings, %d tables, %d links'
        % (Path(args.guide).name, markdown.count('\n'), len(guide.headings), len(guide.tables), len(guide.links)))

  # 1. the margins, and words over one another
  drawing_fonts, pictures = read_drawing(reader)
  boxes = check_boxes(pages, pictures)
  report.line(not boxes['outside'], 'words and pictures outside the 2 cm margins: %d (of %d words; a box may pass '
              'by %.1f pt)' % (len(boxes['outside']), boxes['words'], EDGE_PT))
  report.detail(boxes['outside'])
  e = boxes['extremes']
  print('   the text goes from %.2f to %.2f pt across (margins at %.2f and %.2f) and from %.2f to %.2f pt down '
        '(margins at %.2f and %.2f)' % (e['left'], e['right'], MARGIN_PT, pages[0]['width'] - MARGIN_PT,
                                        e['top'], e['bottom'], MARGIN_PT, pages[0]['height'] - MARGIN_PT))
  report.line(not boxes['footer_wrong'], 'footer words outside the footer\'s band: %d' % len(boxes['footer_wrong']))
  report.line(not boxes['overlaps'], 'words drawn over another: %d' % len(boxes['overlaps']))
  report.detail(boxes['overlaps'])
  report.line(not boxes['on_picture'], 'words drawn over a picture: %d' % len(boxes['on_picture']))
  report.detail(boxes['on_picture'])

  # 2. the footers
  dates = Counter(f.group(2) for f in pdf.footers if f)
  wrong = [n for n, f in enumerate(pdf.footers, 1)
           if not f or int(f.group(3)) != n or int(f.group(4)) != pdf.pages]
  report.line(not wrong and len(dates) == 1, 'pages whose footer does not give the page, the count and one date: %d'
              % len(wrong) + (' (the date: %s)' % ', '.join(dates) if dates else ''))

  # 3. letters and digits
  result = follow(guide, pdf)
  report.line(not result['missing'] and not result['extra'],
              'letters and digits of the guide: %d compared; words not found in the PDF: %d; runs the PDF has '
              'and the guide has not: %d' % (result['compared'], len(result['missing']), len(result['extra'])))
  report.detail(result['missing'])
  report.detail([(page, text[:80]) for page, text in result['extra']])
  numbers = sum(1 for part in guide.parts if part['kind'] == 'number')
  print('   beside them the PDF holds: %d footers, %d numbers of numbered lists, %d header rows repeated at the '
        'top of a page (%d tables)' % (pdf.pages, numbers, sum(result['repeats'].values()), len(result['repeats'])))
  print('   letters and digits in the PDF, footers apart: %d' % len(pdf.stream))

  # 4. the other characters
  other = check_other_characters(guide, pdf, result)
  report.line(not other['differ'], 'other characters (punctuation, arrows, signs): %d the same in both; kinds '
              'with another count: %d' % (other['same'], len(other['differ'])))
  report.detail([(name_of(ch), 'guide %d' % a, 'PDF %d' % b) for ch, a, b in other['differ']])
  absent = other['absent']
  noto = set(TTFont(NOTO)['cmap'].getBestCmap()) if Path(NOTO).exists() else None
  plain = {ch: n for ch, n in absent.items() if unicodedata.category(ch) in ('Mn', 'Cf', 'Pd')}
  icons = {ch: n for ch, n in absent.items() if ch not in plain}
  print('   characters of the guide the PDF\'s text does not hold: %d' % sum(absent.values()))
  for ch, n in sorted(plain.items()):
    print('      %d × %s (%s)' % (n, name_of(ch), 'written as a plain hyphen' if ch == '\u2011'
                                  else 'not a sign to draw'))
  expected_out = 0
  if noto is not None:
    for ch, n in sorted(icons.items()):
      if ord(ch) not in noto:
        expected_out += n
        print('      %d × %s: not in the emoji font, left out' % (n, name_of(ch)))
      elif other['in_pre'][ch]:
        expected_out += other['in_pre'][ch]
        print('      %d × %s inside a diagram, left out' % (other['in_pre'][ch], name_of(ch)))
  icon_count = sum(icons.values())
  kinds = len({p['id'] for p in pictures})
  report.line(noto is None or icon_count - expected_out == len(pictures),
              'icons of the guide: %d of %d kinds; pictures in the PDF: %d of %d kinds; left out: %d'
              % (icon_count, len(icons), len(pictures), kinds, icon_count - len(pictures)))
  if noto is not None:
    drawn = {ch for ch in icons if ord(ch) in noto}
    touching = check_icon_spaces(guide, pictures, pages, drawn)
    if touching is None:
      report.line(False, 'the pictures could not be set beside the guide\'s icons, one for one')
    else:
      report.line(not touching, 'icons the guide follows with a space and the PDF draws against the next '
                  'word: %d' % len(touching))
      report.detail(touching)

  # 5. the fonts
  rows, undrawn, empty, outside = check_fonts(drawing_fonts)
  for name, where, count, kinds_ in sorted(rows):
    print('   font %-36s %-15s %7d characters, %3d different' % (name, where, count, kinds_))
  report.line(not undrawn and not empty, 'characters no font of the file can draw: %d; drawn as nothing: %d'
              % (sum(u[3] for u in undrawn), sum(u[3] for u in empty)))
  report.detail(['%s code %d %s × %d' % (n, c, name_of(ch) if ch else '?', k) for n, c, ch, k in undrawn + empty])
  stray = {name: visible for name, visible in outside
           if visible and not (name == 'Symbol' and set(visible) == {'•'})}
  report.line(not stray, 'text drawn in a font that is not in the file, the lists\' bullets apart: %d characters'
              % sum(sum(v.values()) for v in stray.values()))
  report.detail(['%s: %s' % item for item in stray.items()])
  bullets = sum(v.get('•', 0) for name, v in outside if name == 'Symbol')
  print('   bullets in the standard Symbol font: %d (the guide\'s lists have %d bulleted items)'
        % (bullets, guide.bullets))

  # 6. the links and the outline
  links = check_links(reader, pages, guide, args)
  report.line(not links['problems'],
              'links: %d inside the PDF (%d clickable areas), each on its heading; %d out of it (%d areas), of '
              'which %d to a file of the repository, each a file of %s; problems: %d'
              % (links['inside'], links['inside_parts'], links['web'], links['web_parts'], links['files'],
                 args.ref, len(links['problems'])))
  report.detail(links['problems'])
  for other_link in links['others']:
    print('   link to another site, not opened: %s' % other_link)
  for note in links['notes']:
    print('   note: %s' % note)
  titles = outline_titles(reader)
  heads = [h['text'].replace('\u2011', '-') for h in guide.headings]
  report.line([letters(t) for t in titles] == [letters(h) for h in heads],
              'outline: %d entries for the guide\'s %d headings, in the same order' % (len(titles), len(heads)))

  # 7. where the pages end
  page_end = {}
  for pos in range(len(pdf.stream)):
    page_end[pdf.page_at(pos)] = pos + 1
  ends = {end: page for page, end in page_end.items()}
  last_heading, announces, lone_head = [], [], []
  for part, (start, end) in zip(guide.parts, result['spans']):
    if end is None or end not in ends or ends[end] == pdf.pages:
      continue
    if part['heading']:
      last_heading.append((ends[end], part['text'].strip()))
    elif part['head']:
      lone_head.append((ends[end], part['text'].strip()))
    elif part['text'].rstrip().endswith(':'):
      announces.append((ends[end], part['text'].strip()[-70:]))
  report.line(not last_heading, 'pages that end with a heading: %d' % len(last_heading))
  report.detail(last_heading)
  report.line(not lone_head, 'pages that end with a table\'s header row: %d' % len(lone_head))
  report.detail(lone_head)
  print('   pages whose last line announces what the next page holds (it ends with a colon): %d' % len(announces))
  report.detail(announces)

  # 8. words on two lines
  broken = result['broken']
  in_cells = [b for b in broken if b['cell']]
  print('   words written on two lines: %d, of which %d in a table\'s cell' % (len(broken), len(in_cells)))
  by_table = Counter(b['table'] for b in in_cells)
  for table, count in sorted(by_table.items()):
    print('      table %d (%s…): %d — %s' % (table + 1, guide.tables[table].strip()[:40], count,
                                           ', '.join('%s (p. %d)' % (b['word'], b['page'])
                                                     for b in in_cells if b['table'] == table)[:400]))
  report.detail(['%s (p. %d)' % (b['word'], b['page']) for b in broken if not b['cell']])

  # 9. the opening note
  if args.collection and args.server and args.release:
    note = 'Reflects collection %s / server %s / release %s.' % (args.collection, args.server, args.release)
    report.line(note in ' '.join(pdf.first.split()), 'the first page reads: %s' % note)

  # 10. text between angle brackets
  if guide.unknown:
    print('   note: the guide writes %d words between angle brackets outside a code span (%s): GitHub reads '
          'them as tags and shows nothing, and so does the PDF'
          % (len(guide.unknown), ', '.join('<%s>' % tag for tag in guide.unknown)))

  if args.previous and args.previous_md:
    print('against the PDF of before:')
    compare_previous(args, markdown, guide, pdf, result)

  if args.pictures:
    Path(args.pictures).mkdir(parents=True, exist_ok=True)
    run('pdftoppm', '-r', '80', '-png', str(args.pdf), str(Path(args.pictures) / 'page'))
    print('pages written as pictures in %s: look at each' % args.pictures)

  print('%d check(s) found something' % report.failed if report.failed else 'every check passed')
  sys.exit(1 if report.failed else 0)


if __name__ == '__main__':
  main()
