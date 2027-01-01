### Changed

- **The Tester User Guide's PDF follows the guide of release 2026.770** (#1817; 1 January 2027). Documentation only, no version.
  - **The PDF**, `Documentation/User_Guides/OSCAR - Tester User Guide.pdf`, was the guide of release 2026.767 (#1802). It is now the guide as `main` holds it: 49 pages, and an opening note that reads collection OTST_V2.0.303, server 1.11.716 and release 2026.770. The guide's text is not changed: since the PDF of before it differs in that one line (#1814).
  - **Made and checked with the two scripts of `Documentation/User_Guides/guide-pdf/` as they are** (#1804), on the versions that folder's `README.md` gives for the PDF of before: pandoc 3.1.3, xhtml2pdf 0.2.29, reportlab 5.1.3, Pillow 13.0.0, poppler 24.02, and the fonts of the same three packages. No script and no line of that `README.md` changes.
  - **What differs from the PDF of 30 December**, the 49 pages of each compared one by one:
    - page 1: in the opening note, `1.11.716` and `2026.770` stand where `1.11.713` and `2026.767` stood, each in the same place;
    - every page: the footer gives 1 January 2027, the day the PDF was made. The line is centred, so its other words move with the shorter date;
    - nothing else. The 24,084 other words above the footers are the same words in the same places, and no line is on another page. As pictures at 100 dots per inch, 48 pages are the same above the footer, pixel for pixel, and page 1 differs in the note's first line only. The links, the outline's 73 entries and the pictures of the icons are the same, on the same pages.
  - **Checked** by `check_guide_pdf.py`, its 16 lines `ok`:
    - words and pictures outside the 2 cm margins: 0 of 24,772 words; footer words outside the footer's band: 0; words drawn over another: 0; words drawn over a picture: 0; each of the 49 footers gives its page, the count and the one date;
    - every letter and digit of the guide is in the PDF, in the guide's order: 110,738 compared, no word missing and nothing more; the 6,679 other characters are counted the same in both;
    - icons: 68 of the guide's 74 are drawn as pictures, of 33 kinds, and none touches the word that follows it; 6 are left out as before (the icon of **Duplicate**, twice, and the four inside two diagrams);
    - characters no font of the file can draw: 0, of 142,109 drawn in the 11 fonts of the file; no text in a font that is not in the file, but the 262 bullets;
    - links: the 10 inside the PDF each land on their heading; of the 9 that leave it, 8 name a file of the repository, each a file of `main`; the outline holds the 73 headings in order;
    - no page ends with a heading, none with a table's header row alone; no word is written on two lines;
    - the first page reads "Reflects collection OTST_V2.0.303 / server 1.11.716 / release 2026.770.";
    - in the 72 sections whose text is as before, the 1,346 lines outside tables and the 990 lines in tables all hold the same words as before.
  - **Looked at:** page 1 as a picture, beside the page 1 of before; the 48 other pages as small pictures, eight to a sheet.
  - **Not checked:** the PDF was read with poppler and pypdf only, in no other reader, and was not printed; the one link to another site was not opened, and the links to the repository were checked against `main`, not by opening GitHub; nothing was checked of how a screen reader reads the file, which has no tags, as before. The two defects of the guide's text that #1802 found and left are as they were.
