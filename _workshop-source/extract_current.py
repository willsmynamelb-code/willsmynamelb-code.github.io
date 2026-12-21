#!/usr/bin/env python3
"""Migrate the approved 94-page workshop to structured, shared source text.

This is a guarded, one-time migration tool, not the PDF build script. After the
migration, sessions.json and frontmatter.json are the editorial source. The
original master is identified by its SHA-256 digest; a later rebuilt PDF is not
accepted as a replacement source. Pass an archived copy with --source to repeat
the migration. Existing, different JSON is never overwritten implicitly.

Requires PyMuPDF (import fitz). Only layout whitespace is normalized. Wording,
punctuation, straight/curly apostrophes and paragraph boundaries are preserved.
Verification compares every session page's text with its structured fields;
reflection reading order is reconstructed from the physical text positions.
"""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess

import fitz


EXPECTED_SHA256 = "8f737fb2c469f15f503066b0c103e3ae8c5bbb22e50e1d372b8d9954ff44753e"
EXPECTED_PAGES = 94
SOURCE_RELATIVE_PATH = "resources/recovery-group-discussion-questions/TYME_Workshop_Quick_Start_Approved.pdf"
REPORTED_UPSTREAM_COMMIT = "76e21b6"
REFLECTION_LABELS = ("TODAY’S PRACTICE", "ASK YOURSELF", "CARRY THIS WITH YOU")


def clean(text: str) -> str:
    """Remove PDF layout wraps/NBSP only; do not normalize punctuation."""
    return " ".join(text.split())


def blocks(page: fitz.Page) -> list[dict]:
    result = []
    for block in page.get_text("dict")["blocks"]:
        if block.get("type") != 0:
            continue
        lines = []
        for line in block["lines"]:
            text = "".join(span["text"] for span in line["spans"])
            if clean(text):
                lines.append({"bbox": list(line["bbox"]), "text": clean(text)})
        if lines:
            result.append({
                "bbox": list(block["bbox"]),
                "text": clean(" ".join(line["text"] for line in lines)),
                "lines": lines,
            })
    return result


def content_blocks(page: fitz.Page) -> list[dict]:
    """Exclude the running header/footer; all content is inside these bounds."""
    return sorted(
        (block for block in blocks(page) if 50 <= block["bbox"][1] < 740),
        key=lambda block: (block["bbox"][1], block["bbox"][0]),
    )


def content_lines(page: fitz.Page) -> list[dict]:
    return sorted(
        (line for block in content_blocks(page) for line in block["lines"]),
        key=lambda line: (line["bbox"][1], line["bbox"][0]),
    )


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def verify_page(page: fitz.Page, canonical_parts: list[str], kind: str, reports: list[dict]) -> None:
    """Independent full-page token accounting catches omitted/added text.

    Raw PDF stream order may differ from visual reading order. Comparing token
    multiplicities retains punctuation and apostrophes while allowing the
    deliberate coordinate-based reordering. Field extraction separately checks
    the position and boundaries of every section.
    """
    source_text = clean(" ".join(block["text"] for block in content_blocks(page)))
    canonical_text = clean(" ".join(canonical_parts))
    source_tokens = Counter(source_text.split())
    canonical_tokens = Counter(canonical_text.split())
    missing = source_tokens - canonical_tokens
    added = canonical_tokens - source_tokens
    require(not missing and not added,
            f"PDF page {page.number + 1} ({kind}) differs: missing={dict(missing)}, added={dict(added)}")
    reports.append({
        "pdf_page": page.number + 1,
        "kind": kind,
        "token_count": sum(source_tokens.values()),
        "punctuation_preserving_token_accounting": "pass",
        "canonical_reading_text_sha256": hashlib.sha256(canonical_text.encode("utf-8")).hexdigest(),
    })


def extract_guide(page: fitz.Page, reports: list[dict]) -> tuple[str, dict]:
    lines = content_lines(page)
    title = clean(" ".join(line["text"] for line in lines if line["bbox"][1] < 90))
    intro = clean(" ".join(line["text"] for line in lines if 90 <= line["bbox"][1] < 125))
    number_lines = [line for line in lines
                    if line["bbox"][0] < 60 and re.fullmatch(r"0[1-9]|10", line["text"])]
    require([line["text"] for line in number_lines] == [f"{n:02d}" for n in range(1, 11)],
            f"PDF page {page.number + 1}: expected ten ordered guide step numbers")
    heading_lines = []
    for number in number_lines:
        candidates = [line for line in lines
                      if line["bbox"][0] >= 65
                      and abs(line["bbox"][1] - number["bbox"][1]) < 4]
        require(len(candidates) == 1,
                f"PDF page {page.number + 1}: ambiguous guide heading {number['text']}")
        heading_lines.append(candidates[0])
    steps = []
    for i, heading in enumerate(heading_lines):
        lower = heading["bbox"][1] + 4
        upper = heading_lines[i + 1]["bbox"][1] - 0.1 if i < 9 else 740
        body_lines = [line["text"] for line in lines
                      if line["bbox"][0] >= 65 and lower < line["bbox"][1] < upper]
        body = clean(" ".join(body_lines))
        require(body, f"PDF page {page.number + 1}: empty guide step {i + 1}")
        if i + 1 in (4, 6):
            # These two prompts appear on separate lines in each guide. A
            # wrapped prompt remains together until its question mark.
            paragraphs = re.split(r'(?<=\?)\s+|(?<=\?[”"])\s+', body)
            require(len(paragraphs) == 2 and all(re.search(r'\?[”"]?$', p) for p in paragraphs),
                    f"PDF page {page.number + 1}: review prompt boundaries in step {i + 1}: {body}")
        else:
            paragraphs = [body]
        steps.append({"number": i + 1, "heading": heading["text"], "paragraphs": paragraphs})
    require(bool(title) and bool(intro), f"PDF page {page.number + 1}: incomplete guide heading")
    guide = {"intro": intro, "steps": steps}
    canonical = [title, intro]
    for step in steps:
        canonical.extend([f"{step['number']:02d}", step["heading"], *step["paragraphs"]])
    verify_page(page, canonical, "facilitator_guide", reports)
    return title, guide


def extract_reflection(page: fitz.Page, reports: list[dict]) -> tuple[str, dict]:
    items = content_blocks(page)
    indices = []
    for label in REFLECTION_LABELS:
        matches = [i for i, item in enumerate(items) if item["text"] == label]
        require(len(matches) == 1, f"PDF page {page.number + 1}: expected one {label}")
        indices.append(matches[0])
    require(indices == sorted(indices) and indices[0] >= 3,
            f"PDF page {page.number + 1}: reflection section order is unexpected")
    title = items[0]["text"]
    epigraph = items[1]["text"]
    # PDF text blocks do not reliably represent paragraphs in this master:
    # session 2's story is one block, while some other stories are one block
    # per line. Each story has two distinct line-top increments: ordinary
    # leading and the larger increment at a paragraph break. Recover those
    # breaks from the physical line coordinates, independent of block IDs.
    story_lines = sorted((line for item in items[2:indices[0]] for line in item["lines"]),
                         key=lambda line: (line["bbox"][1], line["bbox"][0]))
    increments = [next_line["bbox"][1] - line["bbox"][1]
                  for line, next_line in zip(story_lines, story_lines[1:])]
    spacing_classes = sorted(set(round(increment, 1) for increment in increments))
    require(len(spacing_classes) == 2 and spacing_classes[1] - spacing_classes[0] >= 3,
            f"PDF page {page.number + 1}: review narrative paragraph spacing: {spacing_classes}")
    paragraph_threshold = sum(spacing_classes) / 2
    paragraph_lines = [[story_lines[0]["text"]]]
    paragraph_starts = [story_lines[0]["bbox"][1]]
    for increment, line in zip(increments, story_lines[1:]):
        if increment > paragraph_threshold:
            paragraph_lines.append([line["text"]])
            paragraph_starts.append(line["bbox"][1])
        else:
            paragraph_lines[-1].append(line["text"])
    paragraphs = [clean(" ".join(lines)) for lines in paragraph_lines]
    sections = []
    for i, start in enumerate(indices):
        end = indices[i + 1] if i < 2 else len(items)
        content = items[start + 1:end]
        require(len(content) == 1,
                f"PDF page {page.number + 1}: review paragraphs under {REFLECTION_LABELS[i]}")
        sections.append(content[0]["text"])
    reflection = {"epigraph": epigraph, "paragraphs": paragraphs,
                  "practice": sections[0], "question": sections[1], "carry": sections[2]}
    canonical = [title, epigraph, *paragraphs]
    for label, text in zip(REFLECTION_LABELS, sections):
        canonical.extend([label, text])
    verify_page(page, canonical, "reflection", reports)
    reports[-1].update({"paragraph_count": len(paragraphs),
                        "narrative_line_spacing_points": spacing_classes,
                        "paragraph_start_y": [round(y, 3) for y in paragraph_starts]})
    return title, reflection


def extract_worksheet(page: fitz.Page, reports: list[dict]) -> tuple[str, dict]:
    items = content_blocks(page)
    require(len(items) == 5, f"PDF page {page.number + 1}: expected title, intro and three questions")
    title, intro = items[0]["text"], items[1]["text"]
    questions = []
    for number, item in enumerate(items[2:], 1):
        match = re.fullmatch(rf"{number}\.\s+(.+)", item["text"])
        require(match is not None, f"PDF page {page.number + 1}: missing question {number}")
        questions.append(match.group(1))
    worksheet = {"intro": intro, "questions": questions}
    verify_page(page, [title, intro, *[f"{n}. {q}" for n, q in enumerate(questions, 1)]],
                "personal_worksheet", reports)
    return title, worksheet


def extract_frontmatter(doc: fitz.Document, source: dict, sessions: list[dict], reports: list[dict]) -> dict:
    intro_items = content_blocks(doc[1])
    require(len(intro_items) == 14, "Review the introduction page layout")
    intro = {
        "source_page": 2,
        "title": intro_items[0]["text"],
        "paragraphs": [item["text"] for item in intro_items[1:3]],
        "topics_heading": intro_items[3]["text"],
        "topics": [line["text"] for item in intro_items[4:6] for line in item["lines"]],
        "benefits_heading": intro_items[6]["text"],
        "benefits_lead": intro_items[7]["text"],
        "benefits": [re.sub(r"^•\s+", "", line["text"]) for line in intro_items[8]["lines"]],
        "audience_heading": intro_items[9]["text"],
        "audience_paragraphs": [item["text"] for item in intro_items[10:12]],
        "closing": intro_items[12]["text"],
        "signature": [line["text"] for line in intro_items[13]["lines"]],
    }
    require(len(intro["topics"]) == 14 and len(intro["benefits"]) == 6,
            "Introduction lists have unexpected lengths")
    verify_page(doc[1], [intro["title"], *intro["paragraphs"], intro["topics_heading"],
                        *intro["topics"], intro["benefits_heading"], intro["benefits_lead"],
                        *["• " + text for text in intro["benefits"]], intro["audience_heading"],
                        *intro["audience_paragraphs"], intro["closing"], *intro["signature"]],
                "introduction", reports)

    quick_items = content_blocks(doc[2])
    require(len(quick_items) == 16, "Review the quick-start page layout")
    table_lines = [[line["text"] for line in item["lines"]] for item in quick_items[2:8]]
    require(all(len(row) == 4 for row in table_lines), "Quick-start table has unexpected columns")
    quick = {
        "source_page": 3,
        "printed_page": 2,
        "title": quick_items[0]["text"],
        "paragraphs": [quick_items[1]["text"]],
        "schedule": {"columns": table_lines[0], "rows": table_lines[1:]},
        "sections": [{"heading": quick_items[i]["text"], "paragraphs": [quick_items[i + 1]["text"]]}
                     for i in range(8, 16, 2)],
    }
    quick_text = [quick["title"], *quick["paragraphs"], *quick["schedule"]["columns"]]
    for row in quick["schedule"]["rows"]:
        quick_text.extend(row)
    for section in quick["sections"]:
        quick_text.extend([section["heading"], *section["paragraphs"]])
    verify_page(doc[2], quick_text, "facilitator_quick_start", reports)

    contents_items = content_blocks(doc[3])
    require(len(contents_items) == 33, "Review the contents page layout")
    contents = {
        "source_page": 4,
        "title": contents_items[0]["text"],
        "introduction": contents_items[1]["text"],
        "columns": [line["text"] for line in contents_items[2]["lines"]],
        "entries": [],
    }
    contents_text = [contents["title"], contents["introduction"], *contents["columns"]]
    for session, item in zip(sessions, contents_items[3:]):
        row_lines = [line["text"] for line in item["lines"]]
        require(len(row_lines) == 2, f"Contents entry {session['number']} has unexpected layout")
        expected_title = f"{session['number']:02d} · {session['title']}"
        printed = [session["source_pages"][part]["printed"] for part in ("guide", "reflection", "worksheet")]
        expected_pages = " / ".join(str(page) for page in printed)
        require(row_lines == [expected_title, expected_pages], f"Contents entry mismatch: {row_lines}")
        contents["entries"].append({"number": session["number"], "title": session["title"],
                                    "printed_pages": {part: session["source_pages"][part]["printed"]
                                                      for part in ("guide", "reflection", "worksheet")}})
        contents_text.extend(row_lines)
    verify_page(doc[3], contents_text, "contents", reports)
    return {"schema_version": 1, "source": source,
            "cover": {"source_page": 1, "extractable_text": False,
                      "note": "The approved cover is image-based; retain its artwork separately."},
            "introduction": intro, "quick_start": quick, "contents": contents}


def json_text(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def main() -> None:
    repo = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=repo / SOURCE_RELATIVE_PATH)
    parser.add_argument("--output-dir", type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument("--verification-dir", type=Path, required=True,
                        help="Scratch location for private evidence, outside the public repository")
    parser.add_argument("--overwrite", action="store_true", help="Explicitly replace different migration output")
    args = parser.parse_args()
    source_bytes = args.source.read_bytes()
    digest = hashlib.sha256(source_bytes).hexdigest()
    require(digest == EXPECTED_SHA256,
            f"Refusing another source PDF: expected {EXPECTED_SHA256}, got {digest}")
    doc = fitz.open(stream=source_bytes, filetype="pdf")
    require(len(doc) == EXPECTED_PAGES, "Expected the approved 94-page master")
    require(not clean(doc[0].get_text()), "Expected the original image-based cover")
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
    source = {
        "path": SOURCE_RELATIVE_PATH,
        "sha256": digest,
        "byte_size": len(source_bytes),
        "page_count": len(doc),
        "reported_upstream_commit": REPORTED_UPSTREAM_COMMIT,
        "workspace_commit_at_extraction": head,
        "provenance_note": "The PDF digest is authoritative. The reported upstream commit is not available in the local checkout.",
        "normalization": "PDF layout whitespace (including nonbreaking spaces) is folded to ordinary spaces. All other Unicode characters and wording are retained.",
    }
    sessions, reports = [], []
    for number in range(1, 31):
        index = 4 + (number - 1) * 3
        title, guide = extract_guide(doc[index], reports)
        reflection_title, reflection = extract_reflection(doc[index + 1], reports)
        worksheet_title, worksheet = extract_worksheet(doc[index + 2], reports)
        require(title == reflection_title == worksheet_title,
                f"Session {number} titles differ: {title!r}, {reflection_title!r}, {worksheet_title!r}")
        source_pages = {part: {"pdf": index + offset + 1, "printed": index + offset - 1}
                        for offset, part in enumerate(("guide", "reflection", "worksheet"))}
        sessions.append({"number": number, "title": title, "source_pages": source_pages,
                         "guide": guide, "reflection": reflection, "worksheet": worksheet})
    payload = {"schema_version": 1, "source": source, "sessions": sessions}
    frontmatter = extract_frontmatter(doc, source, sessions, reports)
    outputs = {"sessions.json": json_text(payload), "frontmatter.json": json_text(frontmatter)}
    for name, text in outputs.items():
        path = args.output_dir / name
        if path.exists() and path.read_text() != text:
            require(args.overwrite, f"Refusing to overwrite different canonical source: {path}")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    for name, text in outputs.items():
        path = args.output_dir / name
        temporary = path.with_suffix(path.suffix + ".tmp")
        temporary.write_text(text, encoding="utf-8")
        temporary.replace(path)
    args.verification_dir.mkdir(parents=True, exist_ok=True)
    archive = args.verification_dir / "approved-master-94-pages.pdf"
    archive.write_bytes(source_bytes)
    verification = {
        "source_sha256": digest,
        "sessions": 30,
        "guide_steps": sum(len(session["guide"]["steps"]) for session in sessions),
        "worksheet_questions": sum(len(session["worksheet"]["questions"]) for session in sessions),
        "session_pages_verified": 90,
        "frontmatter_pages_verified": 3,
        "cover": "image-based; preserved as source artwork, not transcribed",
        "source_wording_changes": [],
        "output_sha256": {name: hashlib.sha256(text.encode("utf-8")).hexdigest() for name, text in outputs.items()},
        "pages": sorted(reports, key=lambda report: report["pdf_page"]),
    }
    (args.verification_dir / "verification.json").write_text(json_text(verification), encoding="utf-8")
    (args.verification_dir / "page-blocks.json").write_text(
        json_text({"source_sha256": digest, "pages": [{"pdf_page": i + 1, "blocks": blocks(page)}
                                                     for i, page in enumerate(doc)]}), encoding="utf-8")
    notes = f"""# Approved workshop source migration

Source PDF: `{SOURCE_RELATIVE_PATH}`

- SHA-256: `{digest}`
- Bytes: {len(source_bytes):,}; pages: {len(doc)}.
- Reported upstream baseline: `{REPORTED_UPSTREAM_COMMIT}` (not available in local Git).
- Local Git HEAD during extraction: `{head}`.
- The archived source copy is `{archive.name}` in this private verification directory.

## Content and reading order

All 30 sessions were extracted from this current 94-page master, not the earlier
92-page Library copy. The session titles match across guide, reflection and
worksheet. Every guide has ten numbered steps and its approved opening line.
Every worksheet has its approved introduction and exactly three current questions.

The reflection text is ordered by physical page coordinates: title, epigraph,
narrative paragraphs, Today's Practice, Ask Yourself, Carry This With You. This
corrects the PDF text-stream ordering where closing prompts preceded the story.
Narrative paragraphs are recovered from the actual vertical line spacing, not
PDF text-block IDs: each story has two distinct spacing increments, and the
larger increment identifies its paragraph breaks. This avoids both merged
stories and line fragments incorrectly becoming paragraphs. Guide steps 4 and 6 retain their two
individual discussion prompts. PDF line wraps and nonbreaking spaces are layout
whitespace and become ordinary spaces; punctuation and all other Unicode are
unchanged, including the source's mix of straight and curly apostrophes.

## Verification

All 90 session pages and all three text front-matter pages pass complete,
punctuation-preserving token accounting against their source pages: no omitted,
added or duplicated word/punctuation tokens. Position and section-boundary checks
restore reading order, and the source contents table agrees with all thirty titles
and printed-page mappings. Full per-page evidence is in `verification.json` and
`page-blocks.json`. This verification establishes text fidelity, not the eventual
rendered PDFs' accessibility or visual layout.

## Editorial boundaries

No content wording was changed in this migration. The source's current
confidentiality statement remains in `frontmatter.json` under the quick-start
section named `Respect and Confidentiality`; the parent implementation handles
the separately approved revision. The source's current semicolon in guide step 9
("Sharing is optional; participants may pass.") is retained. Worksheet questions
come from the current strengthened master, not earlier versions of the workshop.

The JSON files are the shared editorial source for subsequent editions. This
migration helper accepts only this exact original PDF hash and will not silently
re-import a later generated PDF or overwrite changed source files. The running
headers, footers, printed page numbers and artwork belong to each PDF build;
source-page mappings retain their original identity here.
"""
    (args.verification_dir / "extraction-notes.md").write_text(notes, encoding="utf-8")
    print(json_text({"status": "verified", "sessions": 30, "guide_steps": 300,
                     "worksheet_questions": 90, "verified_text_pages": 93,
                     "outputs": [str(args.output_dir / name) for name in outputs],
                     "verification_dir": str(args.verification_dir), "source_sha256": digest}))


if __name__ == "__main__":
    main()
