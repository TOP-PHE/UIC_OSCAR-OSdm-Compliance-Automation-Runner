### Added

- **The two scripts that make and check the Tester User Guide's PDF are in the repository** (#1804; 31 December 2026). Documentation tooling only, no version.
  - `Documentation/User_Guides/guide-pdf/make_guide_pdf.py` and `check_guide_pdf.py` are the scripts that made and checked the PDF of release 2026.767 (#1802). They were kept in two comments of pull request #1803 and nowhere else; they are here as those comments hold them, byte for byte (584 and 877 lines). The checking script is also, byte for byte, the one of the earlier comment of that pull request.
  - `README.md` beside them says what they need (pandoc, poppler, Python 3 with xhtml2pdf, Pillow and fontTools, the fonts of three Ubuntu packages, with the versions of 30 December 2026), and gives the command that makes the PDF, the one that checks it, and how to compare with the PDF of before.
  - `CLAUDE.md` names the folder in its table of key files.
  - **No CI job and no test runs them**: what they need is not installed there, and the PDF stays made by hand. Neither the guide nor its PDF is changed.
  - **Not checked:** the two scripts were not run from their new place. The machine this was written on has neither pandoc nor the fonts; both files were read by Python as valid programs, and nothing in them depends on where they are (the repository's root is found from the guide's path).
