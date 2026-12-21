#!/usr/bin/env python3
"""Build the two approved T.Y.M.E. editions from one canonical text source.

Requires WeasyPrint 70, pypdf 6.21.4 and system fonts/libraries; see README.md.
Intermediate HTML and PDFs go only to the explicitly supplied output directory.
"""
from __future__ import annotations

import argparse
import hashlib
from html import escape
import json
import os
from pathlib import Path
import sys

if os.environ.get("TYME_PDF_DEPS"):
    sys.path.insert(0, os.environ["TYME_PDF_DEPS"])
from weasyprint import HTML
from pdf_artifacts import mark_footer_artifacts

ROOT = Path(__file__).resolve().parent
PRIVACY = (
    "Respect everyone’s privacy. Before discussion begins, explain the group’s "
    "confidentiality expectations and any limits. Keep participation voluntary."
)
PERSONAL_INTRO = [
    "This workbook is for your own reading and reflection. Choose a topic that connects "
    "with where you are, read the reflection, then work through the questions on the following worksheet.",
    "You can begin with any session and return to a topic whenever you wish. Read on your phone "
    "or print the pages you need. Write your responses on the worksheet, in a journal or in your own notes.",
    "These pages offer reflection and encouragement. They do not replace professional treatment or support.",
]


def e(value):
    return escape(str(value), quote=True)


def paras(values):
    return "".join(f"<p>{e(value)}</p>" for value in values)


def sheet(kind, label, body, anchor):
    return f'<section class="sheet {kind}" data-label="{e(label)}" id="{e(anchor)}">{body}</section>'


def cover(personal):
    alt = ("T.Y.M.E. — Today You Mean Everything. 30 Reflections for Recovery. "
           "A Workshop for Living, Learning and Beginning Again. "
           "www.tymetobegin.com. By William Meyers.")
    edition = "Personal workbook" if personal else "Group workshop"
    label = '<p class="edition-label">Personal workbook</p>' if personal else ''
    return sheet("cover personal-cover" if personal else "cover", "1" if personal else "", (
        f'<h1 style="bookmark-label: \'{edition}\'"><img src="{e((ROOT / "approved-cover.jpeg").as_uri())}" '
        f'alt="{e(alt)}"></h1>{label}'), "cover")


def introduction(front):
    d = front['introduction']
    body = f'<h2>{e(d["title"])}</h2>' + paras(d['paragraphs'])
    body += f'<h3>{e(d["topics_heading"])}</h3><ul class="topics-list">'
    body += ''.join(f'<li>{e(item)}</li>' for item in d['topics']) + '</ul>'
    body += f'<h3>{e(d["benefits_heading"])}</h3>' + paras([d['benefits_lead']])
    body += '<ul>' + ''.join(f'<li>{e(item)}</li>' for item in d['benefits']) + '</ul>'
    body += f'<h3>{e(d["audience_heading"])}</h3>' + paras(d['audience_paragraphs'])
    body += f'<p class="closing-note">{e(d["closing"])}</p><div class="signature">' + paras(d['signature']) + '</div>'
    return sheet("introduction", "Introduction", body, "introduction")


def personal_introduction():
    body = '<p class="eyebrow">YOUR OWN PACE · YOUR OWN PAGES</p><h2>Using your personal workbook</h2>'
    body += paras(PERSONAL_INTRO[:2])
    body += '<h3>What you’ll find</h3><p>30 reflections and 30 worksheets, with three questions and space to write for each topic.</p>'
    body += '<h3>Choose where to begin</h3><p>The contents page links to every reflection and worksheet. Choose any topic that speaks to you; there is no required order.</p>'
    body += '<h3>Keep your reflections your own</h3><p>Your answers are yours. Share them only if you choose.</p>'
    body += '<p class="personal-support">' + e(PERSONAL_INTRO[2]) + '</p>'
    body += '<div class="signature"><p>William Meyers</p><p>Founder of T.Y.M.E. — Today You Mean Everything</p><p>www.tymetobegin.com</p></div>'
    return sheet("personal-introduction", "2", body, "introduction")


def quick_start(front):
    d = front['quick_start']
    body = f'<h2>{e(d["title"])}</h2>' + paras(d['paragraphs'])
    body += '<table class="schedule"><thead><tr>' + ''.join(f'<th scope="col">{e(c)}</th>' for c in d['schedule']['columns']) + '</tr></thead><tbody>'
    for row in d['schedule']['rows']:
        body += '<tr><th scope="row">' + e(row[0]) + '</th>' + ''.join(f'<td>{e(c)}</td>' for c in row[1:]) + '</tr>'
    body += '</tbody></table>'
    for item in d['sections']:
        body += f'<h3>{e(item["heading"])}</h3>'
        body += paras([PRIVACY] if item['heading'] == 'Respect and Confidentiality' else item['paragraphs'])
    return sheet("quick-start", "2", body, "quick-start")


def contents(sessions, personal, front):
    description = ('Select a title to open its reflection, or a page number to open a reflection or worksheet. Numbers match the PDF pages.'
                   if personal else front['contents']['introduction'])
    body = '<h2>Table of contents</h2>' + paras([description])
    body += '<table class="contents"><thead><tr><th scope="col">' + ('REFLECTION' if personal else 'WORKSHOP') + '</th><th scope="col">'
    body += 'READING / WORKSHEET' if personal else 'GUIDE / READING / WORKSHEET'
    body += '</th></tr></thead><tbody>'
    for s in sessions:
        n = s['number']
        target = f'reflection-{n}' if personal else f'guide-{n}'
        body += f'<tr><th scope="row"><a href="#{target}">{n:02d}. {e(s["title"])}</a></th><td>'
        parts = [('reflection', 4 + 2 * (n - 1)), ('worksheet', 5 + 2 * (n - 1))] if personal else [
            (kind, s['source_pages'][kind]['printed']) for kind in ('guide', 'reflection', 'worksheet')]
        body += ' / '.join(f'<a href="#{kind}-{n}" aria-label="{e(kind)} for {e(s["title"])}">{page}</a>' for kind, page in parts)
        body += '</td></tr>'
    body += '</tbody></table>'
    return sheet("contents-page", "3" if personal else "Contents", body, "contents")


def guide(s):
    n, d = s['number'], s['guide']
    body = f'<p class="eyebrow">FACILITATOR GUIDE / {n:02d}</p><h2 data-bookmark="{n:02d}. {e(s["title"])}">{e(s["title"])}</h2>'
    body += f'<p class="guide-note">{e(d["intro"])}</p><ol class="steps">'
    for step in d['steps']:
        body += f'<li><h3>{e(step["heading"])}</h3>{paras(step["paragraphs"])}</li>'
    body += '</ol>'
    return sheet("guide", s['source_pages']['guide']['printed'], body, f'guide-{n}')


def reflection(s, personal):
    n, d = s['number'], s['reflection']
    bookmark = f'{n:02d}. {s["title"]}' if personal else 'Today’s reflection'
    body = f'<p class="eyebrow">TODAY’S REFLECTION / {n:02d}</p><h2 data-bookmark="{e(bookmark)}">{e(s["title"])}</h2>'
    body += f'<p class="epigraph">{e(d["epigraph"])}</p><div class="narrative">{paras(d["paragraphs"])}</div>'
    for key, title in [('practice', 'TODAY’S PRACTICE'), ('question', 'ASK YOURSELF'), ('carry', 'CARRY THIS WITH YOU')]:
        body += f'<div class="reflection-prompt"><h3>{title}</h3><p>{e(d[key])}</p></div>'
    label = 4 + 2 * (n - 1) if personal else s['source_pages']['reflection']['printed']
    return sheet("reflection personal-reflection" if personal else "reflection", label, body, f'reflection-{n}')


def worksheet(s, personal):
    n, d = s['number'], s['worksheet']
    body = f'<p class="eyebrow">PERSONAL REFLECTION / {n:02d}</p><h2 data-bookmark="Personal reflection worksheet">{e(s["title"])}</h2>'
    body += f'<p class="worksheet-intro">{e(d["intro"])}</p><ol class="worksheet-questions">'
    for question in d['questions']:
        body += f'<li><p>{e(question)}</p><div class="writing-lines"><span></span><span></span><span></span><span></span></div></li>'
    body += '</ol>'
    label = 5 + 2 * (n - 1) if personal else s['source_pages']['worksheet']['printed']
    return sheet("worksheet", label, body, f'worksheet-{n}')


def make_document(sessions, front, personal):
    title = 'T.Y.M.E. — 30 Reflections for Recovery: ' + ('Personal Workbook' if personal else 'Group Workshop')
    pages = [cover(personal), personal_introduction() if personal else introduction(front)]
    if not personal:
        pages.append(quick_start(front))
    pages.append(contents(sessions, personal, front))
    for s in sessions:
        if not personal:
            pages.append(guide(s))
        pages.extend([reflection(s, personal), worksheet(s, personal)])
    return ('<!doctype html><html lang="en-US"><head><meta charset="utf-8">'
            f'<title>{e(title)}</title><meta name="author" content="William Meyers">'
            '<meta name="description" content="30 approved recovery reflections and personal worksheets by William Meyers.">'
            f'<style>{(ROOT / "print.css").read_text()}</style></head><body>{"".join(pages)}</body></html>')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-dir', type=Path, required=True)
    args = parser.parse_args()
    out = args.output_dir.resolve()
    out.mkdir(parents=True, exist_ok=True)
    source = json.loads((ROOT / 'sessions.json').read_text())
    front = json.loads((ROOT / 'frontmatter.json').read_text())
    sessions = source['sessions']
    assert len(sessions) == 30 and [s['number'] for s in sessions] == list(range(1, 31))
    assert source['source']['sha256'] == front['source']['sha256']
    manifest = {'source_pdf_sha256': source['source']['sha256'], 'editions': []}
    for personal, stem, expected in [
        (False, 'TYME_Workshop_Quick_Start_Approved', 94),
        (True, 'TYME_Personal_Reflection_Workbook', 63),
    ]:
        html = make_document(sessions, front, personal)
        (out / f'{stem}.html').write_text(html)
        rendered = HTML(string=html, base_url=str(ROOT)).render()
        if len(rendered.pages) != expected:
            raise RuntimeError(f'{stem}: expected {expected} pages, found {len(rendered.pages)}. No PDF published.')
        path = out / f'{stem}.pdf'
        rendered.write_pdf(path, pdf_tags=True)
        artifact_report = mark_footer_artifacts(path)
        data = path.read_bytes()
        manifest['editions'].append({'filename': path.name, 'pages': expected, 'bytes': len(data),
                                    'sha256': hashlib.sha256(data).hexdigest(),
                                    'decorative_footer_spans': artifact_report['footer_spans_marked_artifact'],
                                    'semantic_preservation_checks': artifact_report['semantic_preservation_checks']})
    (out / 'build-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps(manifest, indent=2))


if __name__ == '__main__':
    main()
