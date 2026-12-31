#!/usr/bin/env python3
"""Makes the PDF of a Markdown guide of the OSCAR repository.

    python3 make_guide_pdf.py GUIDE.md OUT.pdf [--date "30 December 2026"]
        [--work DIR] [--repo ROOT] [--place PATH-OF-THE-GUIDE-IN-THE-REPOSITORY]
        [--keep-html FILE]

The Markdown is read by pandoc as GitHub reads it (GitHub-flavoured Markdown),
and the HTML is made a PDF by xhtml2pdf with the style sheet of the workflow
that PR #546 removed. Between the two, this script:

  - gives each character a font that draws it: Liberation Sans and Liberation
    Mono, DejaVu for the signs they lack, and a small picture made from Noto
    Color Emoji for an icon no text font draws (an icon inside a diagram, or
    one the emoji font lacks, is left out and said so);
  - writes a non-breaking hyphen as a plain one (reportlab breaks a line at a
    space only, and Liberation has no U+2011), once pandoc has named the
    headings: a heading's id is then the one GitHub gives it;
  - sends a link to another file of the repository to GitHub;
  - gives each table the widths of its columns, as a browser lays a table out,
    and sets the table of the scenario parameters (7.1) at 7pt;
  - keeps a heading, and a line that announces a list, with what follows; a
    heading above a table stays with the table's first rows, and the table
    goes on to the next page (reportlab alone would send both to a new page);
  - reads the PDF it made and makes it again where xhtml2pdf lost the space
    after an icon (in a paragraph that goes on to the next page): that space
    is then written as a non-breaking one.

--date is the day written in the footer (today when left out). --work is a
folder for the icons' pictures. --repo and --place say where the guide is in
the repository when a copy of it is read.

Needs: pandoc; poppler's pdftotext; Python 3 with xhtml2pdf (which brings
reportlab and pypdf), Pillow and fontTools; the fonts Liberation (Sans, Mono),
DejaVu (Sans, Sans Mono) and Noto Color Emoji.
The PDF of 30 December 2026 was made with pandoc 3.1.3, xhtml2pdf 0.2.29,
reportlab 5.1.3 and Pillow 13.0.0.
"""
import argparse
import datetime
import html
import os
import re
import subprocess
import sys
import urllib.parse
from pathlib import Path

import pypdf
from fontTools.ttLib import TTFont as FtFont
from PIL import Image, ImageDraw, ImageFont
from pypdf.generic import ContentStream
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont as RlFont
from reportlab.platypus import KeepTogether, Table
from reportlab.platypus.doctemplate import BaseDocTemplate
from reportlab.platypus.flowables import _listWrapOn
from xhtml2pdf import pisa
from xhtml2pdf.config.resources import ResourceAccessPolicy

REPO_URL = 'https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner'
LIB = '/usr/share/fonts/truetype/liberation/'
DEJ = '/usr/share/fonts/truetype/dejavu/'
NOTO = '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf'

# family -> (regular, bold, italic, bold italic); None: the family has no such file here
FONT_FILES = {
    'OscarSans': (LIB + 'LiberationSans-Regular.ttf', LIB + 'LiberationSans-Bold.ttf',
                  LIB + 'LiberationSans-Italic.ttf', LIB + 'LiberationSans-BoldItalic.ttf'),
    'OscarMono': (LIB + 'LiberationMono-Regular.ttf', LIB + 'LiberationMono-Bold.ttf',
                  LIB + 'LiberationMono-Italic.ttf', LIB + 'LiberationMono-BoldItalic.ttf'),
    'OscarSym': (DEJ + 'DejaVuSans.ttf', DEJ + 'DejaVuSans-Bold.ttf', None, None),
    'OscarSymMono': (DEJ + 'DejaVuSansMono.ttf', DEJ + 'DejaVuSansMono-Bold.ttf', None, None),
}

PAGE_WIDTH_PT = 595.276 - 2 * 56.693  # A4 less the two 2 cm margins
CELL_PAD_PT = 6.0  # the style sheet's "padding: 4pt 6pt" of a cell
CELL_SLACK_PT = 1.0  # room kept so that a measured word is not at its cell's edge
CODE_PAD_PT = 3.0  # what the padding of code in a line adds to its width
BODY_PT, TABLE_PT, PRE_PT = 10.0, 9.0, 8.5
ICON_PX, ICON_SIDE_PX = 72, 10  # an icon's picture: its height, the clear band on each side
PRE_ROOM_PT = PAGE_WIDTH_PT - 2 * 8.75  # a diagram's box less its padding and border
WIDE = '\u23f0'  # icons below U+1F000 that take two columns of a diagram
SMALL_TABLE_PT = 7.0  # the table of the scenario parameters (7.1)
SMALL_TABLE_HEADING = '7.1 '  # the heading that table follows

CSS = """
@page { size: A4; margin: 2cm; @frame footer_frame {
  -pdf-frame-content: footer_content; left:2cm; right:2cm;
  top:27.7cm; height:1cm; } }
body { font-family: OscarSans; font-size: 10pt;
       line-height: 1.45; color: #222; }
h1 { font-size: 22pt; color: #0090D4;
     border-bottom: 2px solid #0090D4; padding-bottom: 4pt;
     margin-top: 16pt; margin-bottom: 12pt; }
h2 { font-size: 15pt; color: #1a2e40;
     border-bottom: 1px solid #cfd8dc; padding-bottom: 3pt;
     margin-top: 18pt; margin-bottom: 8pt; }
h3 { font-size: 12pt; color: #1a2e40; margin-top: 12pt; margin-bottom: 6pt; }
h4 { font-size: 11pt; color: #455a64; margin-top: 10pt; margin-bottom: 4pt; }
h1, h2, h3, h4 { -pdf-keep-with-next: true; }
p { margin: 4pt 0; text-align: left; }
p.announces { -pdf-keep-with-next: true; }
li.announces { -pdf-keep-with-next: true; }
a { color: #0090D4; text-decoration: none; }
strong { color: #1a2e40; }
hr { border: 0; border-top: 1px dashed #cfd8dc; margin: 16pt 0; }
blockquote { border-left: 3px solid #0090D4; margin: 6pt 0;
             padding: 4pt 10pt; background-color: #f5fcff;
             color: #455a64; font-style: italic; }
code { font-family: OscarMono; font-size: 9pt;
       background-color: #f4f4f4; padding: 1pt 3pt; color: #c2185b; }
pre { font-family: OscarMono; font-size: 8.5pt; line-height: 1.3;
      background-color: #f7f7f7; border: 1px solid #e0e0e0;
      padding: 6pt 8pt; margin: 6pt 0; }
pre code { background: transparent; padding: 0; color: #222; }
table { border-collapse: collapse; margin: 8pt 0;
        width: 100%; font-size: 9pt; }
th { background-color: #0090D4; color: white; font-weight: bold;
     padding: 4pt 6pt; text-align: left; border: 1px solid #0090D4; }
td { padding: 4pt 6pt; border: 1px solid #cfd8dc; vertical-align: top; }
tr:nth-child(even) td { background-color: #fafbfc; }
ul, ol { margin: 4pt 0 4pt 18pt; padding: 0; }
li { margin: 2pt 0; }
td, th { overflow-wrap: break-word; }
td code, th code, td strong, th strong, td em, th em, td a, th a { overflow-wrap: break-word; }
table.small { font-size: 7pt; }
table.small td, table.small th { font-size: 7pt; }
table.small code { font-size: 7pt; }
.sym { font-family: OscarSym; font-style: normal; }
.symmono { font-family: OscarSymMono; font-style: normal; }
"""


def font_face_css():
  out = []
  for family, (regular, bold, italic, bold_italic) in FONT_FILES.items():
    for path, weight, style in ((regular, 'normal', 'normal'), (bold, 'bold', 'normal'),
                                (italic, 'normal', 'italic'), (bold_italic, 'bold', 'italic')):
      if path:
        out.append('@font-face { font-family: %s; src: url("%s"); font-weight: %s; '
                   'font-style: %s; }' % (family, path, weight, style))
  return '\n'.join(out)


class Fonts:
  """What each font can draw, and how wide a text is in it."""

  def __init__(self):
    self.cmap = {}
    for family, files in FONT_FILES.items():
      self.cmap[family] = set(FtFont(files[0], lazy=True).getBestCmap())
      for i, path in enumerate(files):
        if path:
          pdfmetrics.registerFont(RlFont('measure-%s-%d' % (family, i), path))
    self.emoji = set(FtFont(NOTO, lazy=True).getBestCmap())

  def width(self, text, family, size, bold=False, italic=False):
    i = (1 if bold else 0) + (2 if italic else 0)
    if not FONT_FILES[family][i]:
      i = 1 if bold else 0
    return pdfmetrics.stringWidth(text, 'measure-%s-%d' % (family, i), size)


class Icons:
  """A character no text font draws, as a small picture made from the emoji font."""

  def __init__(self, fonts, workdir):
    self.fonts, self.dir = fonts, Path(workdir).resolve()
    self.dir.mkdir(parents=True, exist_ok=True)
    self.font = ImageFont.truetype(NOTO, 109)
    self.made = {}  # character -> (path, width px, height px)
    self.used = []  # every character drawn as a picture, in order
    self.left_out = []  # every character no font draws, in order

  def picture(self, ch):
    if ch not in self.made:
      canvas = Image.new('RGBA', (320, 320), (0, 0, 0, 0))
      ImageDraw.Draw(canvas).text((60, 60), ch, font=self.font, embedded_color=True)
      glyph = canvas.crop(canvas.getbbox())
      width = max(1, round(glyph.width * ICON_PX / glyph.height))
      glyph = glyph.resize((width, ICON_PX), Image.LANCZOS)
      picture = Image.new('RGBA', (width + 2 * ICON_SIDE_PX, ICON_PX), (0, 0, 0, 0))
      picture.paste(glyph, (ICON_SIDE_PX, 0))
      path = self.dir / ('u%05x.png' % ord(ch))
      picture.save(path)
      self.made[ch] = (path, picture.width, ICON_PX)
    return self.made[ch]

  def img(self, ch, font_pt):
    path, w, h = self.picture(ch)
    height = font_pt - 0.5
    width = round(height * w / h, 1)
    self.used.append(ch)
    # the tag's name apart: GitHub rewrites a whole one, even in the code of a comment
    return '<%s src="%s" style="width:%spt;height:%spt" />' % ('img', path, width, height), width


TAG = re.compile(r'(<[^>]*>)')
BLOCKS = {'p', 'li', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'div'}
ENTITY = re.compile(r'&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);')
SELECTORS = '\ufe0e\ufe0f'  # "as text" / "as emoji": no glyph of their own


def tag_name(tag):
  m = re.match(r'</?\s*([a-zA-Z0-9]+)', tag)
  return m.group(1).lower() if m else ''


def pandoc_html(markdown):
  return subprocess.run(
      ['pandoc', '-f', 'gfm', '-t', 'html', '--wrap=none', '--no-highlight'],
      input=markdown, capture_output=True, text=True, check=True).stdout


def plain_hyphens(page):
  """A non-breaking hyphen of the text is written as a plain one; what a tag holds is left as it is."""
  return ''.join(tok if tok.startswith('<') else tok.replace('\u2011', '-') for tok in TAG.split(page))


def rewrite_links(page, place, repo_root):
  """A link to another file of the repository goes to GitHub.

  place: where the guide is in the repository (it may be read from a copy)."""
  root = repo_root.resolve()
  base = (root / place).parent

  def one(m):
    href = html.unescape(m.group(1))
    if href.startswith('#') or re.match(r'[a-z][a-z0-9+.-]*:', href):
      return m.group(0)
    path, _, fragment = href.partition('#')
    target = (base / urllib.parse.unquote(path)).resolve()
    rel = target.relative_to(root).as_posix()
    url = REPO_URL + '/blob/main/' + urllib.parse.quote(rel)
    if fragment:
      url += '#' + fragment
    return 'href="%s"' % html.escape(url, quote=True)

  return re.sub(r'href="([^"]*)"', one, page)


class Writer:
  """Goes through pandoc's HTML once and gives each character a font that draws it, or a picture."""

  def __init__(self, fonts, icons, glued=()):
    self.fonts, self.icons = fonts, icons
    self.glued = set(glued)  # the icons (by their number) whose space after is written non-breaking
    self.spaced = set()  # the icons the guide follows with a space

  # -- characters
  def text(self, text, mono, size, pre):
    """The text of one text node, each character in a font that draws it; size: of an icon's line."""
    out, pos = [], 0
    base = 'OscarMono' if mono else 'OscarSans'
    fallback, css = ('OscarSymMono', 'symmono') if mono else ('OscarSym', 'sym')
    while pos < len(text):
      m = ENTITY.match(text, pos)
      if m:
        out.append(m.group(0))
        pos = m.end()
        self.at_start = self.keep_space = False
        self.after_icon = None
        continue
      ch = text[pos]
      pos += 1
      code = ord(ch)
      if ch in SELECTORS:
        continue
      if ch.isspace():
        # xhtml2pdf drops a space that follows a picture at the start of a block
        out.append('&nbsp;' if self.keep_space and not pre else ch)
        if self.after_icon is not None:
          self.spaced.add(self.after_icon)
        self.keep_space, self.after_icon = False, None
        continue
      opens_block, self.at_start, self.keep_space, self.after_icon = self.at_start, False, False, None
      if code < 127 or code in self.fonts.cmap[base]:
        out.append(ch)
      elif code in self.fonts.cmap[fallback]:
        run = ch
        while pos < len(text) and ord(text[pos]) > 126 and text[pos] not in SELECTORS \
                and ord(text[pos]) not in self.fonts.cmap[base] \
                and ord(text[pos]) in self.fonts.cmap[fallback]:
          run += text[pos]
          pos += 1
        out.append('<span class="%s">%s</span>' % (css, run))
      elif code in self.fonts.emoji and not pre:
        self.after_icon = len(self.icons.used)
        out.append(self.icons.img(ch, size)[0])
        self.keep_space = opens_block or self.after_icon in self.glued
      else:
        self.icons.left_out.append(ch)
        if pre:
          out.append('  ')  # an icon takes two columns of a diagram
    return ''.join(out)

  def run(self, page):
    tokens = TAG.split(page)
    out = []
    stack = []
    small = False
    self.at_start = False  # nothing drawn yet in this block
    self.keep_space = False  # the space after the icon just drawn is written non-breaking
    self.after_icon = None  # the number of the icon just drawn
    for tok in tokens:
      if not tok:
        continue
      if tok.startswith('<'):
        name = tag_name(tok)
        closing = tok.startswith('</')
        if name in BLOCKS:
          self.at_start, self.keep_space, self.after_icon = not closing, False, None
        selfclosing = tok.endswith('/>') or name in ('br', 'hr', 'img', 'col')
        if closing:
          while stack and stack[-1] != name:
            stack.pop()
          if stack:
            stack.pop()
        elif not selfclosing:
          stack.append(name)
        if name == 'table':
          small = not closing and 'class="small"' in tok
        out.append(tok)
        continue
      mono = 'code' in stack or 'pre' in stack
      pre = 'pre' in stack
      # an icon is as high as the text of its paragraph or cell, in code too
      size = (SMALL_TABLE_PT if small else TABLE_PT) if 'table' in stack else BODY_PT
      out.append(self.text(tok, mono, size, pre))
    return ''.join(out)


def columns(line):
  """How many columns a line of a diagram takes: an icon takes two."""
  return sum(0 if ch in SELECTORS else 2 if ord(ch) >= 0x1F000 or ch in WIDE else 1
             for ch in html.unescape(line))


def plain_pre(page):
  """A diagram or a command is its <pre> alone, set smaller when its longest line needs it."""
  def one(m):
    longest = max(columns(line) for line in m.group(1).split('\n'))
    size = min(PRE_PT, int(10 * PRE_ROOM_PT / (0.6 * longest)) / 10)
    style = '' if size == PRE_PT else ' style="font-size:%spt"' % size
    return '<pre%s>%s</pre>' % (style, m.group(1))
  return re.sub(r'<pre[^>]*>\s*<code[^>]*>(.*?)</code>\s*</pre>', one, page, flags=re.S)


def mark_small_table(page):
  """The table that follows the heading of the scenario parameters is set smaller."""
  m = re.search(r'<h[1-6][^>]*>\s*' + re.escape(SMALL_TABLE_HEADING), page)
  if not m:
    sys.exit('no heading starts with %r: which table is set at 7pt?' % SMALL_TABLE_HEADING)
  at = page.index('<table', m.end())
  return page[:at] + '<table class="small"' + page[at + len('<table'):]


def announce_lists(page):
  """A line that announces a list (it ends with a colon) stays with the list's first item."""
  page = re.sub(r'<p>((?:(?!</p>).)*:(?:</(?:strong|em|code|a)>)*)</p>(\s*<[uo]l[ >])',
                r'<p class="announces">\1</p>\2', page, flags=re.S)
  return re.sub(r'<li>((?:(?!</?li|</?[uo]l|<p>).)*:(?:</(?:strong|em|code|a)>)*\s*<[uo]l[ >])',
                r'<li class="announces">\1', page, flags=re.S)


class Tables:
  """A table's columns follow their content, as a browser lays a table out.

  A column is at least as wide as its longest word and at most as wide as its
  longest cell on one line; between the two, the columns share the page's width
  in proportion to what each would still take."""

  def __init__(self, fonts):
    self.fonts = fonts

  def pieces(self, inner, size, header):
    """A cell as its unbreakable pieces: (width, width of the space before)."""
    bold, italic, mono, sym = header, False, False, False
    out, cur, has, space = [], 0.0, False, 0.0
    for tok in TAG.split(inner):
      if not tok:
        continue
      if tok.startswith('<'):
        name, closing = tag_name(tok), tok.startswith('</')
        if name == 'strong':
          bold = header or not closing
        elif name == 'em':
          italic = not closing
        elif name == 'code':
          mono = not closing
          cur += CODE_PAD_PT  # a code span's padding, on each side
        elif name == 'span':
          sym = not closing
        elif name == 'img':
          cur += float(re.search(r'width:([\d.]+)pt', tok).group(1))
          has = True
        continue
      if mono:
        family = 'OscarSymMono' if sym else 'OscarMono'
      else:
        family = 'OscarSym' if sym else 'OscarSans'
      for part in re.split(r'(\s+)', html.unescape(tok)):
        if not part:
          continue
        if part.isspace():
          if has:
            out.append((cur, space))
          cur, has = 0.0, False
          space = self.fonts.width(' ', family, size, bold, italic)
        else:
          cur += self.fonts.width(part, family, size, bold, italic)
          has = True
    if has:
      out.append((cur, space))
    return out

  def widths(self, table, size):
    lows, highs = [], []
    for row in re.findall(r'<tr[^>]*>(.*?)</tr>', table, re.S):
      cells = re.findall(r'<(t[hd])(?:\s[^>]*)?>(.*?)</t[hd]>', row, re.S)
      for i, (kind, inner) in enumerate(cells):
        pieces = self.pieces(inner.strip(), size, kind == 'th')
        low = max((w for w, _ in pieces), default=0.0)
        high = sum(w + sp for w, sp in pieces) - (pieces[0][1] if pieces else 0.0)
        if i == len(lows):
          lows.append(0.0)
          highs.append(0.0)
        lows[i] = max(lows[i], low + 2 * CELL_PAD_PT + CELL_SLACK_PT)
        highs[i] = max(highs[i], high + 2 * CELL_PAD_PT + CELL_SLACK_PT)
    room = PAGE_WIDTH_PT
    if sum(highs) <= room:  # every cell on one line: share what is left
      return [h * room / sum(highs) for h in highs]
    if sum(lows) >= room:  # no room for the longest words: they are broken
      return [l * room / sum(lows) for l in lows]
    share = (room - sum(lows)) / (sum(highs) - sum(lows))
    return [l + (h - l) * share for l, h in zip(lows, highs)]

  def run(self, page):
    self.report = []

    def one(m):
      table = m.group(0)
      small = table.startswith('<table class="small"')
      widths = self.widths(table, SMALL_TABLE_PT if small else TABLE_PT)
      self.report.append(widths)
      cells = iter(widths)
      head, rest = table.split('</tr>', 1)
      head = re.sub(r'<th(\s[^>]*)?>',
                    lambda c: '<th%s style="width:%.2fpt">' % (c.group(1) or '', next(cells)),
                    head)
      return head + '</tr>' + rest

    return re.sub(r'<table[^>]*>.*?</table>', one, page, flags=re.S)


class HeadingAboveTable(KeepTogether):
  """What reportlab keeps together, but for a table: its headings stay with its first rows.

  reportlab sends headings and the whole table to a new page as soon as the
  table is longer than what is left of the page, and leaves that page empty.
  When the headings, the table's header row and one more row fit, they stay,
  and the table goes on to the next page by itself."""

  def split(self, aW, aH):
    table, above = self._content[-1], self._content[:-1]
    if isinstance(table, Table) and above:
      if getattr(self, '_wrapInfo', None) != (aW, aH):
        self.wrap(aW, aH)
      used = _listWrapOn(above, aW, self.canv)[1] + table.getSpaceBefore()
      if self._H > aH and table.split(aW, aH - used - 2):
        return self._content[:]
    return KeepTogether.split(self, aW, aH)


def touching_icons(pdf_path):
  """The pictures of a PDF, by their number in the order drawn, that touch the word after them."""
  out = subprocess.run(['pdftotext', '-bbox', str(pdf_path), '-'], capture_output=True, text=True,
                       check=True).stdout
  words = [[tuple(float(v) for v in m.groups())
            for m in re.finditer(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">', page)]
           for page in out.split('<page ')[1:]]
  reader = pypdf.PdfReader(str(pdf_path))
  touching, number = set(), 0
  for index, page in enumerate(reader.pages):
    xobjects = page['/Resources'].get('/XObject') or {}
    height = float(page.mediabox.height)
    ctm, stack = (1, 0, 0, 1, 0, 0), []
    for operands, operator in ContentStream(page.get_contents(), reader).operations:
      if operator == b'q':
        stack.append(ctm)
      elif operator == b'Q':
        ctm = stack.pop()
      elif operator == b'cm':
        m = tuple(float(v) for v in operands)
        ctm = (m[0] * ctm[0] + m[1] * ctm[2], m[0] * ctm[1] + m[1] * ctm[3],
               m[2] * ctm[0] + m[3] * ctm[2], m[2] * ctm[1] + m[3] * ctm[3],
               m[4] * ctm[0] + m[5] * ctm[2] + ctm[4], m[4] * ctm[1] + m[5] * ctm[3] + ctm[5])
      elif operator == b'Do' and xobjects[operands[0]].get_object().get('/Subtype') == '/Image':
        right = ctm[0] + ctm[4]  # an icon is drawn upright
        middle = height - (ctm[5] + ctm[3] / 2)
        after = [w[0] - right for w in words[index] if w[1] < middle < w[3] and w[0] > right - 1.5]
        if after and min(after) < 0.6:
          touching.add(number)
        number += 1
  return touching


def build(md_path, out_path, date, workdir, repo_root, place, keep_html=None):
  fonts = Fonts()
  markdown = md_path.read_text(encoding='utf-8')
  # A heading's id, which pandoc writes as GitHub does, is the destination of the
  # links to it: pandoc reads the guide as it is written, so that a heading
  # written with a non-breaking hyphen has the id GitHub gives it, the one a
  # link that works on GitHub names. Only then is that hyphen written as a
  # plain one: reportlab breaks a line at a space only, so a plain hyphen is
  # already one that does not break, and Liberation draws it (it has no U+2011).
  page = plain_hyphens(pandoc_html(markdown))
  page = plain_pre(page)
  page = rewrite_links(page, place, repo_root)
  page = mark_small_table(page)
  page = announce_lists(page)
  title = md_path.stem
  footer = ('<div id="footer_content" style="font-size:8pt;color:#90a4ae;text-align:center;">'
            '%s | %s | Page <pdf:pagenumber/> of <pdf:pagecount/></div>' % (html.escape(title), date))
  # the document reads the icon pictures and the fonts, and nothing from the network
  policy = ResourceAccessPolicy(allow_remote=False, base_dir=Path(workdir).resolve(),
                                extra_roots=(Path(LIB), Path(DEJ)))
  # the class reportlab keeps blocks together with is a default of its document template
  BaseDocTemplate._initArgs['keepTogetherClass'] = HeadingAboveTable
  glued, renderings = set(), 0
  while True:
    icons = Icons(fonts, workdir)
    writer = Writer(fonts, icons, glued)
    tables = Tables(fonts)
    body = tables.run(writer.run(page))
    doc = ('<!DOCTYPE html><html><head><meta charset="utf-8"><title>%s</title>'
           '<style>%s\n%s</style></head><body>%s%s</body></html>'
           % (html.escape(title), font_face_css(), CSS, footer, body))
    with open(out_path, 'wb') as f:
      result = pisa.CreatePDF(doc, dest=f, encoding='utf-8', resource_policy=policy)
    if result.err:
      sys.exit('xhtml2pdf: %d errors' % result.err)
    renderings += 1
    # xhtml2pdf loses the space after a picture in a paragraph that goes on to the
    # next page: such a space is written non-breaking, and the PDF is made again
    lost = (touching_icons(out_path) & writer.spaced) - glued
    if not lost:
      break
    if renderings == 6:
      sys.exit('an icon still touches the word after it, after %d renderings' % renderings)
    glued |= lost
  if keep_html:
    Path(keep_html).write_text(doc, encoding='utf-8')
  print('tables: %d' % len(tables.report))
  kinds = sorted(set(icons.used))
  print('icons drawn as pictures: %d, of %d kinds' % (len(icons.used), len(kinds)))
  print('characters no font draws, left out: %d %s'
        % (len(icons.left_out), ' '.join('U+%05X' % ord(c) for c in icons.left_out)))
  print('renderings: %d; spaces after an icon written non-breaking because xhtml2pdf lost them: %d'
        % (renderings, len(glued)))
  print('written: %s (%d bytes)' % (out_path, os.path.getsize(out_path)))


def main():
  ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
  ap.add_argument('markdown', type=Path)
  ap.add_argument('pdf', type=Path)
  ap.add_argument('--date', default=None, help='the day written in the footer')
  ap.add_argument('--work', default='work', help='folder for the icon pictures')
  ap.add_argument('--repo', type=Path, default=None, help='root of the repository')
  ap.add_argument('--place', default=None,
                  help='path of the guide in the repository, when a copy is read')
  ap.add_argument('--keep-html', default=None)
  a = ap.parse_args()
  today = datetime.date.today()
  date = a.date or '%d %s' % (today.day, today.strftime('%B %Y'))
  repo = (a.repo or a.markdown.resolve().parents[2]).resolve()
  place = a.place or a.markdown.resolve().relative_to(repo).as_posix()
  build(a.markdown, a.pdf, date, a.work, repo, place, a.keep_html)


if __name__ == '__main__':
  main()
