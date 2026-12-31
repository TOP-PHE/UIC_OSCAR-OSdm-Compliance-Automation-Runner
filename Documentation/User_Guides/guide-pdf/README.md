# The Tester User Guide's PDF

`OSCAR - Tester User Guide.pdf` is made by hand from `OSCAR - Tester User Guide.md`:
no workflow renders it since #546. The two scripts of this folder made and
checked the PDF of release 2026.767 (#1802). They are kept here so that the
next PDF is made by running them (#1804).

| Script | What it does |
|---|---|
| `make_guide_pdf.py` | Makes the PDF: pandoc reads the Markdown as GitHub reads it, and xhtml2pdf makes the PDF. Its first lines say what it does between the two: the fonts, the icons, the tables' widths, the links, and what stays together on a page. |
| `check_guide_pdf.py` | Checks a PDF against the guide it was made from, and makes nothing. It prints one line per check, `ok` or `FAIL`, with the figures it counted, and ends with status 1 when a check found something. It does not use the first script. |

**No CI job and no test runs them**: what they need is not installed there. A
change of one of them is proved by running both, as below, and the pull request
says what changed and why.

## What they need

A machine with Ubuntu or Debian: the fonts are read at the paths they have
there, under `/usr/share/fonts/truetype/`.

- pandoc, poppler's `pdftotext` and `pdftoppm`, and git;
- Python 3 with xhtml2pdf (which brings reportlab and pypdf), Pillow and
  fontTools;
- the fonts of the packages `fonts-liberation`, `fonts-dejavu-core` and
  `fonts-noto-color-emoji`.

The PDF of 30 December 2026 was made with pandoc 3.1.3, xhtml2pdf 0.2.29,
reportlab 5.1.3 and Pillow 13.0.0, and read with poppler 24.02; the fonts were
those of `fonts-liberation` 2.1.5, `fonts-dejavu-core` 2.37 and
`fonts-noto-color-emoji` 2.047. Another version of one of them can move a line
to the next page: compare with the PDF of before, as below.

## Making the PDF

From the root of a checkout that holds the guide as its release holds it.
Nothing is written in the repository: the PDF and the icons' pictures go to a
folder outside it.

```bash
mkdir -p /tmp/guide-pdf
python3 Documentation/User_Guides/guide-pdf/make_guide_pdf.py \
  "Documentation/User_Guides/OSCAR - Tester User Guide.md" /tmp/guide-pdf/guide.pdf \
  --date "30 December 2026" --work /tmp/guide-pdf/work
```

- `--date` is the day written in each page's footer: today when left out.
- `--work` is the folder of the icons' pictures. Left out, it is a folder
  `work` where the command is run: name one outside the repository.
- The script ends with what it drew as pictures, the characters no font draws
  and that it left out, and the file it wrote.

## Checking it

```bash
python3 Documentation/User_Guides/guide-pdf/check_guide_pdf.py \
  "Documentation/User_Guides/OSCAR - Tester User Guide.md" /tmp/guide-pdf/guide.pdf \
  --repo . --ref origin/main \
  --collection OTST_V2.0.303 --server 1.11.713 --release 2026.767 \
  --pictures /tmp/guide-pdf/pages
```

- `--collection`, `--server` and `--release` are the three versions the
  guide's opening note must read on the first page: those of the release the
  PDF is made for.
- `--ref` is where a file the guide links to must exist.
- `--pictures` writes each page as a picture. **Look at each**: the script
  counts words and boxes, it does not see a page.

**To compare with the PDF of before**, add `--previous` and `--previous-md`:
the PDF the repository holds, and the guide as it was at the commit that last
changed that PDF. The copy of the guide keeps the guide's file name, which the
footer is made from. The sections whose text did not change are then compared
with the PDF of before.

```bash
BEFORE=$(git log -1 --format=%H -- "Documentation/User_Guides/OSCAR - Tester User Guide.pdf")
mkdir -p /tmp/guide-pdf/before
git show "$BEFORE:Documentation/User_Guides/OSCAR - Tester User Guide.pdf" > /tmp/guide-pdf/before/guide.pdf
git show "$BEFORE:Documentation/User_Guides/OSCAR - Tester User Guide.md" > "/tmp/guide-pdf/before/OSCAR - Tester User Guide.md"
```

and, on the checking command:
`--previous /tmp/guide-pdf/before/guide.pdf --previous-md "/tmp/guide-pdf/before/OSCAR - Tester User Guide.md"`.

## Then

- The PDF made replaces `Documentation/User_Guides/OSCAR - Tester User Guide.pdf`.
- The pull request's file of `changes/` gives the number of pages, the lines
  the checking script printed, and what was not checked (another reader, a
  print).
- A defect of the guide's text met while rendering is reported, and corrected
  only when the maintainer says so: the PDF follows the text, it does not
  decide it.
