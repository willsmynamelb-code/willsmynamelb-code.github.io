# T.Y.M.E. workshop editions

## Current PDF editions · December 27, 2026

The author-approved December 27 trademark editions retain the December 24 facilitator and December 23 personal workshop content. Fresh dated PDF URLs are used for all website downloads, previews and page-fragment links, avoiding reuse of previously cached previews. All seven earlier public addresses remain available with identical current bytes for existing bookmarks and shared links.

| Edition | File under `resources/recovery-group-discussion-questions/` | Pages |
| --- | --- | --- |
| Personal Reflection Workbook | `TYME_Personal_Reflection_Workbook_2026-12-27.pdf` | 94 |
| Facilitator Workshop | `TYME_Facilitator_Workshop_2026-12-27.pdf` | 96 |

Use `release-manifest.json` for hashes, sizes, aliases and the historical December 22 and 23 records. The December 22 personal preview address serves the current workbook. Personal topics start on page 4 and group guides on page 5, advancing three pages per topic. Preserve page fragments when issuing new files. The historical generator cannot reproduce the current masters.

The website preserves the approved voluntary worksheet-submission guidance: participants may keep worksheets private or voluntarily turn them in, and facilitators explain who will review them and why. The December 27 trademark presentation does not change the workshop content.

## Historical source and build (December 20, 2026)

These files maintained one approved set of 30 sessions for two public editions:

| Edition | Public file under `resources/recovery-group-discussion-questions/` | Pages |
| --- | --- | --- |
| Personal workbook | `TYME_Personal_Reflection_Workbook.pdf` | 63 |
| Group workshop | `TYME_Workshop_Quick_Start_Approved.pdf` | 94 |

`TYME_Recovery_Group_Discussion_Guide.pdf` is the legacy group URL and must remain
byte-identical to `TYME_Workshop_Quick_Start_Approved.pdf`.

## Editorial source and provenance

`sessions.json` contains the exact approved titles, ten facilitator steps per
session, reflections and three worksheet questions per session. `frontmatter.json`
preserves the original introduction, quick start and contents. Both were migrated
from the approved 94-page master; neither uses the older 92-page Library export.
The original source is identified by this SHA-256 digest:

`8f737fb2c469f15f503066b0c103e3ae8c5bbb22e50e1d372b8d9954ff44753e`

The upstream baseline is `76e21b62538343a92afb18545eb1b23d1ec37284`, verified through
GitHub during release preparation. The archive-derived local checkout has a
different Git history, recorded separately in the JSON provenance. The digest is
the authoritative identity of the migrated PDF.

Only PDF layout whitespace was normalized. Story paragraph boundaries were
recovered from physical line spacing and checked independently. Every word and
punctuation token on all 93 text pages was accounted for, including all 90 session
pages. `approved-cover.jpeg` is the unchanged embedded cover artwork.

The source front matter retains the original confidentiality sentence for
provenance. `build_editions.py` applies the separately approved replacement:

> Respect everyone’s privacy. Before discussion begins, explain the group’s confidentiality expectations and any limits. Keep participation voluntary.

The builder also supplies the approved personal introduction and edition label.
The session wording is shared, rather than copied into two independently edited
documents. Future editorial revisions should be made in the JSON before rebuilding
both editions and obtaining any necessary publication approval.

## Build

Use Python 3, WeasyPrint 70.0, pypdf 6.21.4 and the Pango system libraries. The print stylesheet
uses the installed Lato Regular/Bold/Italic, Liberation Serif and DejaVu Serif
fonts. Output must go to a separate working directory, not the public website:

```sh
python -m pip install -r _workshop-source/requirements.txt
python _workshop-source/build_editions.py --output-dir /tmp/tyme-editions
```

When dependencies are installed into an isolated directory, set `TYME_PDF_DEPS`
to that directory. No paid services or subscriptions are required. Font/library
versions can affect layout; the builder refuses unexpected page counts.

The output directory contains the two PDFs, intermediate semantic HTML and a
manifest of page counts, byte sizes and SHA-256 digests. The HTML provides real
headings, lists, table headers, internal links, cover alternative text and an
explicit document language. WeasyPrint emits the tagged PDF structure. The guarded
`pdf_artifacts.py` pass marks only the two decorative footer spans on each body
page as artifacts, preserving the body structure, links and bookmarks. It refuses
unexpected untagged content instead of hiding it.

`extract_current.py` is a guarded one-time migration helper, not the normal
builder. It requires PyMuPDF and an archived copy of the exact original hash via
`--source`, plus a private `--verification-dir`. It refuses an unrecognized master
or an implicit overwrite of changed source text. Do not rerun migration on a
newly generated edition.

## Publication checks

- Compare every generated reflection, worksheet and group guide with the shared
  approved source; only the documented front-matter revision is permitted.
- Preserve the group edition’s 94 physical pages and existing printed references:
  the first guide is physical page 5, followed by its reflection and worksheet.
- Preserve the personal edition’s 63 pages: cover, introduction, contents, then
  30 reflection/worksheet pairs. The first reflection is physical/printed page 4.
- Check all 120 group contents links and 90 personal contents links, plus all
  page bookmarks and the website’s 60 topic destinations.
- Check selectable text, logical reading order, language, tag structure, page
  bounds and rendered layout. These checks do not constitute a PDF/UA
  certification or testing by a screen-reader user.
- Copy only reviewed PDFs into the public resource directory. Copy the group PDF
  to the legacy filename, update the two visible file-size labels, and pin the
  reviewed bytes/hashes in the existing browser and production QA.
- Run the existing responsive/accessibility/privacy/reader checks before merging,
  then verify the live page and all three download URLs after deployment.

This directory begins with `_` so the current GitHub Pages/Jekyll build excludes
it from the website. It remains visible in the public GitHub repository. A future
raw-file deployment must explicitly preserve this exclusion. Keep archived PDFs,
intermediate HTML, private verification evidence and generated Python caches out
of the repository.
