"""Mark only the two known orphan WeasyPrint footer spans as PDF artifacts.

This narrowly scoped postprocessor accepts the 94-page facilitator edition or
63-page personal edition. It fails closed if their footer text, position, MCID
coverage or structure differs from the inspected layout. It preserves all other
decoded page-content bytes, clones the whole document, and nulls only the footer
ParentTree slots. No accessibility-conformance certification is implied.

Requires pypdf; developed and verified with pypdf 6.21.4. Call
``mark_footer_artifacts(input_path, output_path)`` or omit output_path for an
atomic in-place replacement after every guard and postcondition passes.
"""

from __future__ import annotations

import argparse
from collections import defaultdict
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile

import pypdf
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject, BooleanObject, ByteStringObject, ContentStream,
    DecodedStreamObject, DictionaryObject, IndirectObject, NullObject, StreamObject,
)


class FooterArtifactError(ValueError):
    """The input did not satisfy this publication-specific safety guard."""


def _require(condition, message):
    if not condition:
        raise FooterArtifactError(message)


def _key(obj):
    ref = obj if isinstance(obj, IndirectObject) else getattr(obj, "indirect_reference", None)
    return (ref.idnum, ref.generation) if ref is not None else None


def _resolve(obj):
    return obj.get_object() if isinstance(obj, IndirectObject) else obj


def _parent_tree(root):
    result = {}

    def walk(value):
        node = _resolve(value)
        nums = node.get("/Nums", [])
        _require(len(nums) % 2 == 0, "Malformed ParentTree number array")
        for i in range(0, len(nums), 2):
            key = int(nums[i])
            _require(key not in result, "Duplicate ParentTree key")
            result[key] = _resolve(nums[i + 1])
        for child in node.get("/Kids", []):
            walk(child)

    walk(root["/StructTreeRoot"]["/ParentTree"])
    return result


def _structure(reader):
    page_ids = {_key(page): i for i, page in enumerate(reader.pages)}
    mcids, reachable = defaultdict(dict), set()

    def walk(value, page=None, owner=None):
        reference = _key(value)
        value = _resolve(value)
        if isinstance(value, (list, ArrayObject)):
            for child in value:
                walk(child, page, owner)
        elif isinstance(value, dict):
            if "/Pg" in value:
                _require(_key(value.get("/Pg")) in page_ids, "Unknown structural page reference")
                page = page_ids[_key(value.get("/Pg"))]
            if value.get("/Type") == "/StructElem" or "/S" in value:
                _require(reference is not None and reference not in reachable, "Repeated/direct structure element")
                reachable.add(reference)
                owner = reference
            if "/K" in value:
                walk(value["/K"], page, owner)
            elif "/MCID" in value:
                _require("/Stm" not in value, "Form-stream MCIDs are outside this helper's scope")
                walk(int(value["/MCID"]), page, owner)
        elif isinstance(value, int):
            _require(page is not None and owner is not None, "Unowned structural MCID")
            _require(value not in mcids[page], "Repeated structural MCID")
            mcids[page][int(value)] = owner

    walk(reader.trailer["/Root"]["/StructTreeRoot"]["/K"])
    return mcids, reachable, page_ids


def _freeze(value, page_ids):
    """Semantic comparison independent of cloned indirect-object numbers."""
    if _key(value) in page_ids:
        return {"page": page_ids[_key(value)]}
    value = _resolve(value)
    if isinstance(value, NullObject) or value is None:
        return None
    if isinstance(value, BooleanObject):
        return value.value
    if isinstance(value, ByteStringObject):
        return {"bytes": bytes(value).hex()}
    if isinstance(value, StreamObject):
        return {"data_sha256": hashlib.sha256(value.get_data()).hexdigest(),
                "attributes": {str(k): _freeze(v, page_ids) for k, v in value.items() if k != "/Length"}}
    if isinstance(value, dict):
        skip = {"/P"} if value.get("/Type") == "/StructElem" else set()
        return {str(k): _freeze(v, page_ids) for k, v in value.items() if k not in skip}
    if isinstance(value, (list, tuple, ArrayObject)):
        return [_freeze(item, page_ids) for item in value]
    if isinstance(value, (str, int, float, bool)):
        return value
    raise FooterArtifactError(f"Unexpected object type during preservation check: {type(value).__name__}")


def _snapshot(reader, page_ids):
    root = reader.trailer["/Root"]
    structure = {k: v for k, v in root["/StructTreeRoot"].items() if k != "/ParentTree"}
    return {
        "header": reader.pdf_header,
        "info": _freeze(reader.trailer.get("/Info"), page_ids),
        "catalog": _freeze({k: v for k, v in root.items()
                            if k not in {"/Pages", "/StructTreeRoot", "/Outlines", "/Names"}}, page_ids),
        "structure": _freeze(structure, page_ids),
        "outlines": _freeze(reader.outline, page_ids),
        "names": _freeze(root.get("/Names"), page_ids),
        "annotations": [_freeze(page.get("/Annots"), page_ids) for page in reader.pages],
    }


def _markers(page, reader):
    stream = _resolve(page.raw_get("/Contents"))
    _require(isinstance(stream, StreamObject), "Expected one page-content stream")
    _require(set(stream) <= {"/Filter", "/Length", "/DecodeParms"}, "Unexpected content-stream attributes")
    raw = stream.get_data()
    operations = ContentStream(stream, reader).operations
    stack, records = [], {}
    for index, (args, op) in enumerate(operations):
        if op in (b"BDC", b"BMC"):
            mcid = args[1].get("/MCID") if op == b"BDC" and isinstance(args[1], dict) else None
            frame = {"tag": str(args[0]), "mcid": int(mcid) if mcid is not None else None}
            if mcid is not None:
                _require(frame["mcid"] not in records, "Duplicate declared MCID")
                _require(not any(parent["tag"] == "/Artifact" for parent in stack), "MCID inside an artifact")
                frame.update(start=index, properties=args[1])
                records[frame["mcid"]] = frame
            stack.append(frame)
        elif op == b"EMC":
            _require(bool(stack), "Unbalanced marked-content close")
            stack.pop()["end"] = index
    _require(not stack, "Unclosed marked-content sequence")
    return raw, operations, records


def _text_chunks(page):
    stack, text, positions = [], defaultdict(str), defaultdict(list)

    def before(op, args, cm, tm):
        if op == b"BDC":
            stack.append((args[1].get("/MCID"), str(args[0])))
        elif op == b"BMC":
            stack.append((None, str(args[0])))
        elif op == b"EMC":
            stack.pop()

    def visit(chunk, cm, tm, font, size):
        if chunk and stack and stack[-1][0] is not None and not any(tag == "/Artifact" for _, tag in stack):
            mcid = int(stack[-1][0])
            text[mcid] += chunk
            if chunk.strip():
                positions[mcid].append((tm[4] * cm[0] + tm[5] * cm[2] + cm[4],
                                        tm[4] * cm[1] + tm[5] * cm[3] + cm[5],
                                        size * math.hypot(cm[0], cm[1])))

    page.extract_text(visitor_operand_before=before, visitor_text=visit)
    return {key: " ".join(value.split()) for key, value in text.items()}, positions


def _label(edition, physical_page):
    if edition == "personal":
        return str(physical_page)
    return {2: "Introduction", 3: "2", 4: "Contents"}.get(physical_page, str(physical_page - 2))


def mark_footer_artifacts(input_path, output_path=None):
    """Return a change report; replace the destination only after validation."""
    input_path = Path(input_path)
    output_path = Path(output_path) if output_path is not None else input_path
    reader = PdfReader(input_path)
    _require(not reader.is_encrypted, "Encrypted documents are outside this helper's scope")
    edition = {94: "group", 63: "personal"}.get(len(reader.pages))
    _require(edition is not None, "Expected the 94-page group or 63-page personal edition")
    root = reader.trailer["/Root"]
    _require(root.get("/MarkInfo", {}).get("/Marked", False) and "/StructTreeRoot" in root, "Expected a tagged document")
    tree, reachable, page_ids = _structure(reader)
    parents = _parent_tree(root)
    snapshot = _snapshot(reader, page_ids)
    expected_parent_tree = _freeze(parents, page_ids)
    plans, null_slots = [], []
    for index, page in enumerate(reader.pages):
        _require(list(page.mediabox) == [0, 0, 612, 792] and int(page.get("/Rotate", 0)) == 0,
                 f"Page {index + 1}: unexpected page geometry")
        raw, operations, markers = _markers(page, reader)
        _require(set(tree[index]).issubset(markers), f"Page {index + 1}: structural MCID missing from content")
        orphan_ids = sorted(set(markers) - set(tree[index]))
        _require(len(orphan_ids) == (0 if index == 0 else 2), f"Page {index + 1}: unexpected orphan count {orphan_ids}")
        parent_key = int(page["/StructParents"])
        entries = parents[parent_key]
        _require(isinstance(entries, ArrayObject), f"Page {index + 1}: expected a ParentTree array")
        for mcid, owner in tree[index].items():
            _require(mcid < len(entries) and _key(entries[mcid]) == owner, f"Page {index + 1}: body ParentTree mismatch")
        chunks, positions = _text_chunks(page)
        expected_texts = {"T.Y.M.E. / tymetobegin.com", f"© 2026 William Meyers · {_label(edition, index + 1)}"}
        if index == 0:
            _require(not any(text.startswith(("T.Y.M.E. / tymetobegin.com", "© 2026 William Meyers ·")) for text in chunks.values()),
                     "Unexpected footer on the cover")
        else:
            _require(orphan_ids == sorted(markers)[-2:], f"Page {index + 1}: footers are not the final MCIDs")
            _require({chunks.get(mcid) for mcid in orphan_ids} == expected_texts, f"Page {index + 1}: footer text differs")
        updated = raw
        for mcid in orphan_ids:
            record = markers[mcid]
            _require(record["tag"] == "/Span" and set(record["properties"]) == {"/MCID"}, "Unexpected footer marker")
            interior = [op for _, op in operations[record["start"] + 1:record["end"]]]
            _require(interior == [b"gs", b"rg", b"BT", b"Tm", b"Tf", b"TJ", b"ET"], "Unexpected footer operations")
            _require(bool(positions[mcid]), "Missing footer position")
            for x, y, size in positions[mcid]:
                _require(abs(y - 18.57905) < 0.25 and abs(size - 8) < 0.05, "Footer baseline or font size differs")
                _require(abs(x - 46) < 0.25 if chunks[mcid].startswith("T.Y.M.E.") else 400 < x < 500,
                         "Footer horizontal position differs")
            if mcid < len(entries) and not isinstance(_resolve(entries[mcid]), NullObject):
                entry = _resolve(entries[mcid])
                _require(_key(entries[mcid]) not in reachable and entry.get("/S") == "/Span"
                         and list(entry.get("/K", [])) == [mcid] and _key(entry.get("/Pg")) == _key(page),
                         "Footer ParentTree entry is not an isolated orphan span")
                null_slots.append((parent_key, mcid))
                expected_parent_tree[str(parent_key)][mcid] = None
            pattern = re.compile(rb"(?m)^[ \t]*/Span[ \t\r\n]+<<[ \t\r\n]*/MCID[ \t\r\n]+" + str(mcid).encode()
                                 + rb"[ \t\r\n]*>>[ \t\r\n]+BDC[ \t]*(?=\r?$)")
            _require(len(pattern.findall(updated)) == 1, "Footer marker has an unexpected byte representation")
            updated = pattern.sub(b"/Artifact BMC", updated, count=1)
        # Reparse the proposed raw-byte change and require exactly those two
        # opener substitutions. Every other operator/operand remains identical.
        check_stream = DecodedStreamObject()
        check_stream.set_data(updated)
        actual_ops = ContentStream(check_stream, reader).operations
        expected_ops = list(operations)
        for mcid in orphan_ids:
            expected_ops[markers[mcid]["start"]] = (["/Artifact"], b"BMC")
        _require(actual_ops == expected_ops, "Proposed content edit changed another operator")
        plans.append({"raw": updated, "mcids": orphan_ids, "parent_key": parent_key})

    writer = PdfWriter(clone_from=reader)
    # pypdf's clone_from constructor otherwise starts with its PDF-1.3 header.
    # Retain the original PDF version used by the tagged WeasyPrint document.
    writer.pdf_header = reader.pdf_header
    writer_parents = _parent_tree(writer._root_object)
    for index, plan in enumerate(plans):
        if plan["mcids"]:
            stream = DecodedStreamObject()
            stream.set_data(plan["raw"])
            writer.pages[index].replace_contents(stream.flate_encode())
    for parent_key, mcid in null_slots:
        writer_parents[parent_key][mcid] = NullObject()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(prefix=".footer-artifacts-", suffix=".pdf", dir=output_path.parent)
    os.close(handle)
    temporary = Path(temporary_name)
    try:
        writer.write(temporary)
        checked = PdfReader(temporary)
        checked_tree, _, checked_page_ids = _structure(checked)
        _require(_snapshot(checked, checked_page_ids) == snapshot, "Structure, outlines, metadata or annotations changed")
        _require(_freeze(_parent_tree(checked.trailer["/Root"]), checked_page_ids) == expected_parent_tree,
                 "Unexpected ParentTree change")
        for index, (page, plan) in enumerate(zip(checked.pages, plans)):
            raw, _, markers = _markers(page, checked)
            _require(raw == plan["raw"], f"Page {index + 1}: decoded content bytes changed unexpectedly")
            _require(set(markers) == set(checked_tree[index]), f"Page {index + 1}: postprocessing left an orphan MCID")
        input_digest = hashlib.sha256(input_path.read_bytes()).hexdigest()
        output_digest = hashlib.sha256(temporary.read_bytes()).hexdigest()
        os.replace(temporary, output_path)
    finally:
        if temporary.exists():
            temporary.unlink()
    return {"edition": edition, "pages": len(plans), "footer_spans_marked_artifact": sum(len(p["mcids"]) for p in plans),
            "parent_tree_slots_nulled": len(null_slots), "cover_unchanged": True,
            "other_decoded_content_bytes_unchanged": True, "semantic_preservation_checks": "passed",
            "pypdf_version": pypdf.__version__, "input_sha256": input_digest, "output_sha256": output_digest,
            "output": str(output_path)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path, nargs="?", help="Omit for an atomic in-place replacement")
    args = parser.parse_args()
    print(json.dumps(mark_footer_artifacts(args.input, args.output), indent=2))
