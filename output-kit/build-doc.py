"""Build student (-HS.docx) and teacher (-GV.docx) Word documents from Markdown.

Pipeline stages (all fail-closed):
1. Pre-build lint: YAML frontmatter, required sections by type, balanced LaTeX,
   local image existence (inline, HTML, reference-style), and exactly one
   <!-- ANSWER_KEY --> marker outside fenced code blocks.
2. Split into HS and GV Markdown variants and render into temp dir via Pandoc (OMML).
3. Post-process OOXML: inject headerText from private config, ensure Cambria Math,
   schema-ordered w:keepNext / w:cantSplit, style callout boxes, and clamp drawing sizes.
4. Post-build QA gate: validate OOXML integrity, OMML presence, drawing count,
   raw LaTeX leak patterns, header substitution, and structural HS/GV answer separation
   before atomically replacing target (-HS.docx, -GV.docx) files.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import zipfile
from pathlib import Path
from typing import Iterable

from lxml import etree

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"

W = f"{{{W_NS}}}"
M = f"{{{M_NS}}}"
WP = f"{{{WP_NS}}}"
A = f"{{{A_NS}}}"

HEADER_PLACEHOLDER = "{{HEADER_TEXT}}"
ANSWER_MARKER = "<!-- ANSWER_KEY -->"
VALID_TYPES = {"buoi", "chuyende", "de"}
REQUIRED_META_KEYS = ("title", "type", "date", "slug", "student", "subject")
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
KEEP_NEXT_TEXT_RE = re.compile(
    r"^(?:câu|bài|ví dụ|dạng|phần)\s+(?:\d+|[ivxlcdm]+)[\.\:\)]",
    re.IGNORECASE,
)
CALLOUT_WARN_RE = re.compile(r"^(?:lưu ý|chú ý|cảnh báo)\b", re.IGNORECASE)
HS_ANSWER_HEADING_RE = re.compile(
    r"^\s{0,3}#{1,6}\s+.*\b(?:đáp án|biểu điểm|lời giải|hướng dẫn chấm)\b",
    re.IGNORECASE,
)
HS_ANSWER_LABEL_RE = re.compile(
    r"^\s*(?:\*\*|__|\*|_)?(?:đáp án(?:\s+(?:câu|bài)\s+\d+)?|biểu điểm|lời giải(?:\s+chi tiết)?|hướng dẫn chấm)(?:\*\*|__|\*|_)?(?:\s*[:.\-–]|\s+(?:câu|bài)\s+\d+|\s*$)",
    re.IGNORECASE,
)
PANDOC_WARN_RE = re.compile(
    r"could not (?:fetch|find) resource|unable to find|replacing image|could not convert tex math",
    re.IGNORECASE,
)

MAX_IMAGE_WIDTH_EMU = 15.5 * 360_000  # 15.5 cm within A4 17 cm text width
MAX_IMAGE_HEIGHT_EMU = 20.0 * 360_000

RAW_LATEX_PATTERNS = (
    re.compile(r"\$\$"),
    re.compile(r"(?<!\\)\$[^$\n]{1,120}(?<!\\)\$"),
    re.compile(r"\\[A-Za-z]{2,}\s*\{"),
    re.compile(
        r"\\(?:frac|dfrac|tfrac|binom|sqrt|begin|end|text|vec|overrightarrow|overline|underline|widehat|widetilde|sin|cos|tan|cot|lim|sum|prod|int|angle|triangle|parallel|perp|equiv|cong|sim|propto|subset|supset|in|notin|cup|cap|forall|exists|to|mapsto|Leftrightarrow|Rightarrow|Leftarrow|implies|iff|cdot|times|div|pm|mp|le|leq|ge|geq|ne|neq|approx|infty|ldots|cdots|circ|degree|alpha|beta|gamma|delta|Delta|theta|lambda|mu|pi|sigma|phi|omega|Omega)\b"
    ),
)

PPR_ORDER = (
    "pStyle",
    "keepNext",
    "keepLines",
    "pageBreakBefore",
    "framePr",
    "widowControl",
    "numPr",
    "suppressLineNumbers",
    "pBdr",
    "shd",
    "tabs",
    "suppressAutoHyphens",
    "kinsoku",
    "wordWrap",
    "overflowPunct",
    "topLinePunct",
    "autoSpaceDE",
    "autoSpaceDN",
    "bidi",
    "adjustRightInd",
    "snapToGrid",
    "spacing",
    "ind",
    "contextualSpacing",
    "mirrorIndents",
    "suppressOverlap",
    "jc",
    "textDirection",
    "textAlignment",
    "textboxTightWrap",
    "outlineLvl",
    "divId",
    "cnfStyle",
    "rPr",
    "sectPr",
    "pPrChange",
)
TBLPR_ORDER = (
    "tblStyle",
    "tblpPr",
    "tblOverlap",
    "bidiVisual",
    "tblStyleRowBandSize",
    "tblStyleColBandSize",
    "tblW",
    "jc",
    "tblCellSpacing",
    "tblInd",
    "tblBorders",
    "shd",
    "tblLayout",
    "tblCellMar",
    "tblLook",
    "tblCaption",
    "tblDescription",
    "tblPrChange",
)
TRPR_ORDER = (
    "cnfStyle",
    "divId",
    "gridBefore",
    "gridAfter",
    "wBefore",
    "wAfter",
    "cantSplit",
    "trHeight",
    "tblHeader",
    "tblCellSpacing",
    "jc",
    "hidden",
    "ins",
    "del",
    "trPrChange",
)

OPENXML_PAGE_BREAK_BLOCK = (
    "\n\n```{=openxml}\n"
    "<w:p><w:r><w:br w:type=\"page\"/></w:r></w:p>\n"
    "```\n\n"
)


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def parse_frontmatter(md_text: str) -> tuple[dict[str, str], str, list[str]]:
    """Parse leading flat YAML frontmatter into a string dict and return body + errors."""
    normalized = md_text.lstrip("\ufeff").replace("\r\n", "\n")
    lines = normalized.split("\n")
    if not lines or lines[0].strip() != "---":
        return {}, normalized, ["Missing YAML frontmatter opening '---' on line 1."]

    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        return {}, normalized, ["Unclosed YAML frontmatter (missing closing '---')."]

    meta: dict[str, str] = {}
    errors: list[str] = []
    seen_keys: set[str] = set()
    for line_no, raw_line in enumerate(lines[1:end_idx], start=2):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if raw_line[0].isspace():
            errors.append(
                f"Frontmatter line {line_no} uses unsupported indentation/nesting: {raw_line!r}"
            )
            continue
        if ":" not in raw_line:
            errors.append(f"Frontmatter line {line_no} is not 'key: value': {raw_line!r}")
            continue
        key, val = raw_line.split(":", 1)
        key = key.strip()
        val = val.strip()
        if not key:
            errors.append(f"Empty key on frontmatter line {line_no}.")
            continue
        if key in seen_keys:
            errors.append(f"Duplicate frontmatter key '{key}' on line {line_no}.")
            continue
        seen_keys.add(key)

        if val and val[0] in ('"', "'"):
            quote = val[0]
            if len(val) < 2 or val[-1] != quote:
                errors.append(f"Unclosed quote for frontmatter key '{key}' on line {line_no}.")
                continue
            val = val[1:-1]
        elif val and val[-1] in ('"', "'"):
            errors.append(f"Unmatched trailing quote for frontmatter key '{key}' on line {line_no}.")
            continue

        if key in ("type", "date", "slug") and val != val.strip():
            errors.append(
                f"Frontmatter key '{key}' on line {line_no} cannot have leading or trailing whitespace."
            )
            continue

        meta[key] = val

    body = "\n".join(lines[end_idx + 1 :])
    return meta, body, errors


def _iter_fenced_lines(text: str) -> Iterable[tuple[int, int, str, bool]]:
    """Yield (line_no, char_offset, raw_line, is_fenced) tracking Markdown code fences."""
    in_fence = False
    fence_char = ""
    fence_len = 0
    offset = 0
    for line_no, raw_line in enumerate(text.splitlines(keepends=True), start=1):
        line = raw_line.rstrip("\r\n")
        m = re.match(r"^\s*(`{3,}|~{3,})", line)
        if m:
            token = m.group(1)
            if not in_fence:
                in_fence = True
                fence_char = token[0]
                fence_len = len(token)
                yield line_no, offset, raw_line, True
                offset += len(raw_line)
                continue
            if token[0] == fence_char and len(token) >= fence_len and line.strip() == token:
                in_fence = False
                yield line_no, offset, raw_line, True
                offset += len(raw_line)
                continue
        yield line_no, offset, raw_line, in_fence
        offset += len(raw_line)


def _find_answer_marker_spans(body: str) -> list[tuple[int, int]]:
    """Return exact (start, end) offsets of ANSWER_KEY markers outside fenced code blocks."""
    spans: list[tuple[int, int]] = []
    marker_re = re.compile(re.escape(ANSWER_MARKER))
    for _, offset, raw_line, is_fenced in _iter_fenced_lines(body):
        if is_fenced:
            continue
        line = raw_line.rstrip("\r\n")
        for match in marker_re.finditer(line):
            spans.append((offset + match.start(), offset + match.end()))
    return spans


def _strip_fenced_code(text: str) -> str:
    """Replace fenced code block contents with empty lines while preserving line count."""
    parts: list[str] = []
    for _, _, raw_line, is_fenced in _iter_fenced_lines(text):
        if is_fenced:
            parts.append("\n" if raw_line.endswith("\n") else "")
        else:
            parts.append(raw_line)
    return "".join(parts)


def _strip_inline_code(line: str) -> str:
    """Remove inline backtick spans from a single line."""
    return re.sub(r"`[^`]*`", " ", line)


def _check_latex_balance(text: str) -> list[str]:
    """Validate balanced $$ display blocks and $ inline math delimiters outside code."""
    errors: list[str] = []
    cleaned = _strip_fenced_code(text)
    lines = cleaned.split("\n")

    in_display = False
    display_start_line = 0

    for line_idx, raw_line in enumerate(lines, start=1):
        line = _strip_inline_code(raw_line)
        i = 0
        in_inline = False
        inline_start_col = 0
        n = len(line)
        while i < n:
            ch = line[i]
            if ch == "\\" and i + 1 < n and line[i + 1] == "$":
                i += 2
                continue
            if ch == "$":
                if i + 1 < n and line[i + 1] == "$":
                    if in_inline:
                        errors.append(
                            f"Line {line_idx}: encountered '$$' inside unclosed inline '$' opened at column {inline_start_col}."
                        )
                        in_inline = False
                    in_display = not in_display
                    if in_display:
                        display_start_line = line_idx
                    i += 2
                    continue
                if in_display:
                    errors.append(
                        f"Line {line_idx}: encountered single '$' inside display '$$' opened at line {display_start_line}."
                    )
                    i += 1
                    continue
                if not in_inline:
                    if i + 1 < n and line[i + 1].isspace():
                        errors.append(
                            f"Line {line_idx}: opening '$' cannot be followed by whitespace (col {i + 1})."
                        )
                    in_inline = True
                    inline_start_col = i + 1
                else:
                    if i > 0 and line[i - 1].isspace():
                        errors.append(
                            f"Line {line_idx}: closing '$' cannot be preceded by whitespace (col {i + 1})."
                        )
                    in_inline = False
            i += 1
        if in_inline:
            errors.append(
                f"Line {line_idx}: unclosed inline '$' opened at column {inline_start_col}."
            )

    if in_display:
        errors.append(f"Unclosed display math '$$' opened at line {display_start_line}.")

    return errors


def _extract_headings(markdown_part: str) -> list[str]:
    """Return NFC-normalized heading texts from Markdown outside fenced code blocks."""
    headings: list[str] = []
    for line in _strip_fenced_code(markdown_part).split("\n"):
        m = re.match(r"^\s{0,3}#{1,6}\s+(.+?)\s*$", line)
        if m:
            headings.append(_nfc(m.group(1).strip()).lower())
    return headings


def _normalize_image_target(raw_target: str) -> str:
    target = raw_target.strip()
    if target.startswith("<") and ">" in target:
        return target[1 : target.index(">")].strip()
    title_split = re.match(r'^(\S+)\s+["\'].*["\']$', target)
    if title_split:
        return title_split.group(1)
    return target


def _extract_image_refs_and_errors(markdown_part: str) -> tuple[list[str], list[str]]:
    """Return image paths (inline, HTML, reference-style) and unresolved reference errors."""
    refs: list[str] = []
    errors: list[str] = []
    cleaned = _strip_fenced_code(markdown_part)

    ref_defs: dict[str, str] = {}
    for m in re.finditer(r"^\s{0,3}\[([^\]]+)\]:\s*(.+?)\s*$", cleaned, re.MULTILINE):
        ref_id = _nfc(m.group(1).strip()).lower()
        target = _normalize_image_target(m.group(2))
        if ref_id and target:
            ref_defs[ref_id] = target

    for m in re.finditer(r"!\[[^\]]*\]\(([^)]+)\)", cleaned):
        target = _normalize_image_target(m.group(1))
        if target:
            refs.append(target)

    for m in re.finditer(r"!\[([^\]]*)\]\[([^\]]*)\]", cleaned):
        alt_text, raw_id = m.group(1), m.group(2)
        key = _nfc((raw_id or alt_text).strip()).lower()
        if key in ref_defs:
            refs.append(ref_defs[key])
        else:
            errors.append(f"Unresolved reference-style image '[{raw_id or alt_text}]'.")

    for m in re.finditer(r"!\[([^\]]+)\](?![(\[])", cleaned):
        key = _nfc(m.group(1).strip()).lower()
        if key in ref_defs:
            refs.append(ref_defs[key])

    for m in re.finditer(r'<img\b[^>]*\bsrc=["\']([^"\']+)["\']', cleaned, re.IGNORECASE):
        target = m.group(1).strip()
        if target:
            refs.append(target)

    return refs, errors


def _check_required_sections(doc_type: str, hs_part: str, gv_part: str) -> list[str]:
    """Validate mandatory headings per document type."""
    errors: list[str] = []
    hs_headings = _extract_headings(hs_part)
    gv_headings = _extract_headings(gv_part)
    hs_joined = "\n".join(hs_headings)
    gv_joined = "\n".join(gv_headings)

    if doc_type == "buoi":
        if not any(k in hs_joined for k in ("lý thuyết", "trọng tâm", "kiến thức")):
            errors.append("Missing theory section heading for type 'buoi' (e.g. '## I. Trọng tâm lý thuyết').")
        if not any(k in hs_joined for k in ("bài tập", "thực hành", "luyện tập")):
            errors.append("Missing exercises section heading for type 'buoi' (e.g. '## II. Bài tập thực hành').")
    elif doc_type == "chuyende":
        if not any(k in hs_joined for k in ("lý thuyết", "kiến thức", "trọng tâm")):
            errors.append("Missing theory section heading for type 'chuyende'.")
        if not any(k in hs_joined for k in ("phương pháp", "dạng", "ví dụ")):
            errors.append("Missing method/examples section heading for type 'chuyende'.")
        if not any(k in hs_joined for k in ("bài tập", "luyện tập")):
            errors.append("Missing exercises section heading for type 'chuyende'.")
    elif doc_type == "de":
        has_problem_heading = any(
            k in hs_joined for k in ("đề bài", "phần", "trắc nghiệm", "tự luận", "bài tập", "câu")
        )
        if not has_problem_heading:
            errors.append("Missing exam section heading for type 'de'.")

    if not any(k in gv_joined for k in ("đáp án", "lời giải", "hướng dẫn", "biểu điểm")):
        errors.append("Missing answer key section heading after <!-- ANSWER_KEY --> (e.g. '## III. Đáp án & Gợi ý chấm nhanh').")

    return errors


def _strip_md_line_prefixes(line: str) -> str:
    """Strip leading blockquote and list prefixes so answer labels inside lists/quotes match."""
    cleaned = line.strip()
    while True:
        updated = re.sub(r"^(?:>\s*)+", "", cleaned)
        updated = re.sub(r"^(?:[-*+]\s+|\d+[.)]\s+)", "", updated).strip()
        if updated == cleaned:
            return cleaned
        cleaned = updated


def _is_answer_leak_text(text: str) -> bool:
    stripped = _strip_md_line_prefixes(text)
    return bool(HS_ANSWER_HEADING_RE.match(stripped) or HS_ANSWER_LABEL_RE.match(stripped))


def _check_hs_answer_leaks(hs_part: str) -> list[str]:
    """Detect answer headings or leading answer/rubric labels placed before <!-- ANSWER_KEY -->."""
    errors: list[str] = []
    for line_no, raw_line in enumerate(_strip_fenced_code(hs_part).split("\n"), start=1):
        line = _nfc(raw_line).strip()
        if not line:
            continue
        matched = _is_answer_leak_text(line)
        if not matched and line.startswith("|"):
            cells = [c.strip() for c in line.strip("|").split("|")]
            matched = any(c and _is_answer_leak_text(c) for c in cells)
        if matched:
            errors.append(
                f"Potential answer/rubric block placed before <!-- ANSWER_KEY --> (body line {line_no}): {line!r}"
            )
    return errors


def _has_substantive_answer_content(gv_part: str) -> bool:
    """Return True if the answer section contains content beyond headings, rules, and blanks."""
    hr_re = re.compile(r"^\s*([-*_])(?:\s*\1){2,}\s*$")
    table_sep_re = re.compile(r"^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{0,}:?\s*$")
    for raw_line in _strip_fenced_code(gv_part).split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        if re.match(r"^#{1,6}\s+", line) or hr_re.match(line) or table_sep_re.match(line):
            continue
        return True
    return False


def _parse_and_lint(
    md_text: str, source_dir: Path
) -> tuple[dict[str, str], str, tuple[int, int] | None, list[str]]:
    """Parse frontmatter, locate marker, and run fail-closed pre-build lint checks."""
    meta, body, errors = parse_frontmatter(md_text)

    for key in REQUIRED_META_KEYS:
        if not meta.get(key, "").strip():
            errors.append(f"Missing required frontmatter key: '{key}'.")

    doc_type = meta.get("type", "").strip()
    if doc_type and doc_type not in VALID_TYPES:
        errors.append(f"Invalid frontmatter type '{doc_type}'. Expected one of: {sorted(VALID_TYPES)}.")

    date_val = meta.get("date", "").strip()
    if date_val:
        if not DATE_RE.match(date_val):
            errors.append(f"Invalid frontmatter date '{date_val}'. Expected YYYY-MM-DD.")
        else:
            try:
                dt.date.fromisoformat(date_val)
            except ValueError:
                errors.append(f"Invalid frontmatter date '{date_val}'. Expected YYYY-MM-DD.")

    slug_val = meta.get("slug", "").strip()
    if slug_val and not SLUG_RE.match(slug_val):
        errors.append(f"Invalid frontmatter slug '{slug_val}'. Expected ASCII kebab-case.")

    marker_spans = _find_answer_marker_spans(body)
    marker_span: tuple[int, int] | None = None
    if len(marker_spans) != 1:
        errors.append(
            f"Expected exactly 1 '{ANSWER_MARKER}' marker outside code blocks, found {len(marker_spans)}."
        )
    else:
        marker_span = marker_spans[0]
        start, end = marker_span
        hs_part = body[:start].strip()
        gv_part = body[end:].strip()
        if not hs_part:
            errors.append("Content before <!-- ANSWER_KEY --> is empty.")
        if not gv_part:
            errors.append("Content after <!-- ANSWER_KEY --> is empty.")
        if hs_part and gv_part:
            if doc_type in VALID_TYPES:
                errors.extend(_check_required_sections(doc_type, hs_part, gv_part))
            errors.extend(_check_hs_answer_leaks(hs_part))
            if not _has_substantive_answer_content(gv_part):
                errors.append(
                    "Answer section after <!-- ANSWER_KEY --> contains only headings/whitespace."
                )

    errors.extend(_check_latex_balance(body))

    if marker_span is not None:
        hs_part = body[: marker_span[0]].strip()
        hs_refs, hs_ref_errors = _extract_image_refs_and_errors(hs_part)
        for err in hs_ref_errors:
            errors.append(f"[HS] {err} (definition may be missing or placed after <!-- ANSWER_KEY -->)")
        gv_refs, gv_ref_errors = _extract_image_refs_and_errors(body)
        errors.extend(gv_ref_errors)
        all_refs = list(dict.fromkeys(hs_refs + gv_refs))
    else:
        all_refs, ref_errors = _extract_image_refs_and_errors(body)
        errors.extend(ref_errors)

    for ref in all_refs:
        if ref.startswith(("http://", "https://", "data:")):
            continue
        candidate = (source_dir / ref).resolve()
        if not candidate.is_file():
            errors.append(f"Referenced image not found: '{ref}' (resolved to {candidate}).")

    return meta, body, marker_span, errors


def lint_markdown(md_text: str, source_dir: Path) -> tuple[dict[str, str], list[str]]:
    """Run all fail-closed pre-build lint checks on Markdown source."""
    meta, _, _, errors = _parse_and_lint(md_text, source_dir)
    return meta, errors


def _line_prose_fragments(line: str) -> list[str]:
    """Extract normalized non-math prose fragments from a non-heading Markdown line."""
    stripped = line.strip()
    if not stripped or re.match(r"^#{1,6}\s+", stripped):
        return []
    no_math = re.sub(r"\$\$[\s\S]*?\$\$", " ", stripped)
    no_math = re.sub(r"(?<!\\)\$[^$\n]+\$", " ", no_math)
    cleaned = re.sub(r"[#>*`*_~|]", " ", no_math)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if len(cleaned) < 4 or "\\" in cleaned:
        return []
    return [_nfc(cleaned)]


def split_versions(
    body: str, marker_span: tuple[int, int] | None = None
) -> tuple[str, str, list[str]]:
    """Split body into (hs_markdown, gv_markdown, answer_fingerprints)."""
    if marker_span is None:
        spans = _find_answer_marker_spans(body)
        if len(spans) != 1:
            raise ValueError(f"Expected exactly 1 marker {ANSWER_MARKER} outside code blocks")
        marker_span = spans[0]

    start, end = marker_span
    hs_body = body[:start].rstrip() + "\n"
    answer_body = body[end:].lstrip()
    gv_body = hs_body + OPENXML_PAGE_BREAK_BLOCK + answer_body.rstrip() + "\n"

    hs_lower = _nfc(hs_body).lower()
    fingerprints: list[str] = []
    seen: set[str] = set()
    for line in _strip_fenced_code(answer_body).split("\n"):
        for frag in _line_prose_fragments(line):
            frag_lower = frag.lower()
            if frag_lower in hs_lower or frag_lower in seen:
                continue
            seen.add(frag_lower)
            fingerprints.append(frag)
            if len(fingerprints) >= 12:
                return hs_body, gv_body, fingerprints

    return hs_body, gv_body, fingerprints


def contains_latex(body: str) -> bool:
    """Return True if the Markdown body contains inline or display TeX math."""
    cleaned = _strip_fenced_code(body)
    return bool(re.search(r"(?<!\\)\$", cleaned))


def find_pandoc() -> str:
    """Resolve the pandoc executable path or raise FileNotFoundError."""
    which = shutil.which("pandoc")
    if which:
        return which
    candidates = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "Pandoc" / "pandoc.exe",
        Path("C:/Program Files/Pandoc/pandoc.exe"),
        Path("C:/Program Files (x86)/Pandoc/pandoc.exe"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    raise FileNotFoundError(
        "Pandoc executable not found in PATH or standard Windows install directories."
    )


def load_header_text(config_path: Path) -> str:
    """Load and validate headerText from the private output-config.json file."""
    if not config_path.is_file():
        raise FileNotFoundError(
            f"Missing private header config at '{config_path}'. "
            "Copy 'output-kit/output-config.example.json' to 'data/output-config.json' and set headerText."
        )
    data = json.loads(config_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"Invalid JSON object in '{config_path}'.")
    raw_header = data.get("headerText")
    if not isinstance(raw_header, str):
        raise ValueError(f"Invalid headerText in '{config_path}': expected non-empty string.")
    header_text = raw_header.strip()
    if not header_text or HEADER_PLACEHOLDER in header_text:
        raise ValueError(f"Invalid headerText in '{config_path}'.")
    return header_text


def build_with_pandoc(
    md_content: str,
    out_docx: Path,
    reference_docx: Path,
    resource_dir: Path,
    title: str,
    subtitle: str,
) -> None:
    """Render Markdown string to DOCX via Pandoc with native OMML math."""
    pandoc_bin = find_pandoc()
    out_docx.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmpdir:
        md_file = Path(tmpdir) / "source.md"
        md_file.write_text(md_content, encoding="utf-8")
        cmd = [
            pandoc_bin,
            str(md_file),
            "-f",
            "markdown+tex_math_dollars+raw_attribute+pipe_tables+strikeout-raw_tex",
            "-t",
            "docx",
            f"--reference-doc={reference_docx}",
            f"--resource-path={resource_dir}",
            "-M",
            f"title={title}",
            "-M",
            f"subtitle={subtitle}",
            "-o",
            str(out_docx),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
        if result.returncode != 0:
            raise RuntimeError(f"Pandoc failed ({result.returncode}): {result.stderr.strip()}")
        stderr_text = result.stderr.strip()
        if stderr_text and PANDOC_WARN_RE.search(stderr_text):
            raise RuntimeError(f"Pandoc conversion warning (fail-closed): {stderr_text}")


def _local_tag(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _insert_ordered(parent: etree._Element, elem: etree._Element, order: tuple[str, ...]) -> None:
    """Insert elem into parent following OOXML schema child ordering."""
    target_local = _local_tag(elem.tag)
    if target_local not in order:
        parent.append(elem)
        return
    target_rank = order.index(target_local)
    for idx, child in enumerate(parent):
        child_local = _local_tag(child.tag)
        if child_local in order and order.index(child_local) > target_rank:
            parent.insert(idx, elem)
            return
    parent.append(elem)


def _get_or_add_ppr(p_elem: etree._Element) -> etree._Element:
    ppr = p_elem.find(f"{W}pPr")
    if ppr is None:
        ppr = etree.Element(f"{W}pPr")
        p_elem.insert(0, ppr)
    return ppr


def _ensure_flag(parent: etree._Element, tag: str, order: tuple[str, ...]) -> None:
    if parent.find(f"{W}{tag}") is None:
        _insert_ordered(parent, etree.Element(f"{W}{tag}"), order)


def _paragraph_text(p_elem: etree._Element) -> str:
    return "".join(t.text or "" for t in p_elem.iter(f"{W}t"))


def _replace_placeholder_in_paragraph(p_elem: etree._Element, placeholder: str, replacement: str) -> bool:
    """Replace placeholder in a paragraph even when Word/Pandoc splits it across runs."""
    t_nodes = list(p_elem.iter(f"{W}t"))
    full = "".join(node.text or "" for node in t_nodes)
    if placeholder not in full:
        return False

    replaced = False
    while placeholder in full:
        start = full.index(placeholder)
        end = start + len(placeholder)
        cursor = 0
        new_parts: list[str] = []
        for node in t_nodes:
            txt = node.text or ""
            node_start = cursor
            node_end = cursor + len(txt)
            cursor = node_end
            if node_end <= start or node_start >= end:
                new_parts.append(txt)
            else:
                prefix = txt[: max(0, start - node_start)]
                suffix = txt[max(0, end - node_start) :]
                if node_start <= start < node_end:
                    new_parts.append(prefix + replacement + suffix)
                else:
                    new_parts.append(suffix)
        for node, new_txt in zip(t_nodes, new_parts):
            node.text = new_txt
            if new_txt != new_txt.strip():
                node.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
        full = "".join(node.text or "" for node in t_nodes)
        replaced = True
    return replaced


def _set_callout_box(ppr: etree._Element, is_warning: bool) -> None:
    left_color = "D97706" if is_warning else "2B6CB0"
    edge_color = "FCD34D" if is_warning else "CBD5E0"
    fill_color = "FFFBEB" if is_warning else "F4F7FA"

    for old_tag in (f"{W}pBdr", f"{W}shd"):
        old = ppr.find(old_tag)
        if old is not None:
            ppr.remove(old)

    pbdr = etree.Element(f"{W}pBdr")
    for side, color, sz in (
        ("top", edge_color, "4"),
        ("left", left_color, "18"),
        ("bottom", edge_color, "4"),
        ("right", edge_color, "4"),
    ):
        el = etree.SubElement(pbdr, f"{W}{side}")
        el.set(f"{W}val", "single")
        el.set(f"{W}sz", sz)
        el.set(f"{W}space", "6")
        el.set(f"{W}color", color)
    _insert_ordered(ppr, pbdr, PPR_ORDER)

    shd = etree.Element(f"{W}shd")
    shd.set(f"{W}val", "clear")
    shd.set(f"{W}color", "auto")
    shd.set(f"{W}fill", fill_color)
    _insert_ordered(ppr, shd, PPR_ORDER)
    _ensure_flag(ppr, "keepLines", PPR_ORDER)


def _postprocess_document_xml(doc_bytes: bytes) -> bytes:
    parser = etree.XMLParser(remove_blank_text=False)
    root = etree.fromstring(doc_bytes, parser)

    heading_styles = {"title", "subtitle", "heading1", "heading2", "heading3", "heading4"}
    block_styles = {"blocktext"}

    for p_elem in root.iter(f"{W}p"):
        ppr = _get_or_add_ppr(p_elem)
        pstyle = ppr.find(f"{W}pStyle")
        style_val = (pstyle.get(f"{W}val") or "").replace(" ", "").lower() if pstyle is not None else ""
        text = _paragraph_text(p_elem).strip()

        if style_val in heading_styles or KEEP_NEXT_TEXT_RE.match(text):
            _ensure_flag(ppr, "keepNext", PPR_ORDER)
            _ensure_flag(ppr, "keepLines", PPR_ORDER)

        if style_val in block_styles:
            _set_callout_box(ppr, is_warning=bool(CALLOUT_WARN_RE.match(text)))

        has_drawing = p_elem.find(f".//{W}drawing") is not None
        if has_drawing and not text:
            jc = ppr.find(f"{W}jc")
            if jc is None:
                jc = etree.Element(f"{W}jc")
                _insert_ordered(ppr, jc, PPR_ORDER)
            jc.set(f"{W}val", "center")

    for tbl in root.iter(f"{W}tbl"):
        tbl_pr = tbl.find(f"{W}tblPr")
        if tbl_pr is None:
            tbl_pr = etree.Element(f"{W}tblPr")
            tbl.insert(0, tbl_pr)
        if tbl_pr.find(f"{W}tblBorders") is None:
            borders = etree.Element(f"{W}tblBorders")
            for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
                edge = etree.SubElement(borders, f"{W}{side}")
                edge.set(f"{W}val", "single")
                edge.set(f"{W}sz", "4")
                edge.set(f"{W}space", "0")
                edge.set(f"{W}color", "CBD5E0")
            _insert_ordered(tbl_pr, borders, TBLPR_ORDER)
        if tbl_pr.find(f"{W}tblCellMar") is None:
            cell_mar = etree.Element(f"{W}tblCellMar")
            for side, width in (("top", "80"), ("left", "120"), ("bottom", "80"), ("right", "120")):
                edge = etree.SubElement(cell_mar, f"{W}{side}")
                edge.set(f"{W}w", width)
                edge.set(f"{W}type", "dxa")
            _insert_ordered(tbl_pr, cell_mar, TBLPR_ORDER)

        rows = tbl.findall(f"{W}tr")
        for idx, tr in enumerate(rows):
            tr_pr = tr.find(f"{W}trPr")
            if tr_pr is None:
                tr_pr = etree.Element(f"{W}trPr")
                tr.insert(0, tr_pr)
            _ensure_flag(tr_pr, "cantSplit", TRPR_ORDER)
            if idx == 0 and len(rows) > 1:
                _ensure_flag(tr_pr, "tblHeader", TRPR_ORDER)

    for drawing in root.iter(f"{W}drawing"):
        extents = list(drawing.iter(f"{WP}extent")) + list(drawing.iter(f"{A}ext"))
        for ext in extents:
            try:
                cx = int(ext.get("cx", "0"))
                cy = int(ext.get("cy", "0"))
            except ValueError:
                continue
            if cx <= 0 or cy <= 0:
                continue
            scale = min(1.0, MAX_IMAGE_WIDTH_EMU / cx, MAX_IMAGE_HEIGHT_EMU / cy)
            if scale < 1.0:
                ext.set("cx", str(int(round(cx * scale))))
                ext.set("cy", str(int(round(cy * scale))))

    return etree.tostring(root, xml_declaration=True, encoding="UTF-8")


def _postprocess_settings_xml(settings_bytes: bytes) -> bytes:
    parser = etree.XMLParser(remove_blank_text=False)
    root = etree.fromstring(settings_bytes, parser)
    nsmap = dict(root.nsmap)
    if "m" not in nsmap:
        nsmap["m"] = M_NS
        new_root = etree.Element(root.tag, nsmap=nsmap)
        for k, v in root.attrib.items():
            new_root.set(k, v)
        for child in root:
            new_root.append(child)
        root = new_root
    math_pr = root.find(f"{M}mathPr")
    if math_pr is None:
        math_pr = etree.SubElement(root, f"{M}mathPr")
    math_font = math_pr.find(f"{M}mathFont")
    if math_font is None:
        math_font = etree.SubElement(math_pr, f"{M}mathFont")
    math_font.set(f"{M}val", "Cambria Math")
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8")


def _postprocess_header_xml(header_bytes: bytes, header_text: str) -> bytes:
    parser = etree.XMLParser(remove_blank_text=False)
    root = etree.fromstring(header_bytes, parser)
    for p_elem in root.iter(f"{W}p"):
        _replace_placeholder_in_paragraph(p_elem, HEADER_PLACEHOLDER, header_text)
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8")


def postprocess_docx(docx_path: Path, header_text: str) -> None:
    """Apply OOXML post-processing (header, Cambria Math, keepNext, cantSplit, boxes, images)."""
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_zip = Path(tmpdir) / "processed.docx"
        with zipfile.ZipFile(docx_path, "r") as zin, zipfile.ZipFile(tmp_zip, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "word/document.xml":
                    data = _postprocess_document_xml(data)
                elif item.filename == "word/settings.xml":
                    data = _postprocess_settings_xml(data)
                elif item.filename.startswith("word/header") and item.filename.endswith(".xml"):
                    data = _postprocess_header_xml(data, header_text)
                zout.writestr(item, data)
        shutil.move(str(tmp_zip), str(docx_path))


def _non_math_texts(doc_root: etree._Element) -> Iterable[str]:
    """Yield contiguous non-math, non-code text segments within each paragraph."""
    def flush(buf: list[str], segments: list[str]) -> None:
        if buf:
            text = "".join(buf)
            if text:
                segments.append(text)
            buf.clear()

    def walk(node: etree._Element, buf: list[str], segments: list[str]) -> None:
        for child in node:
            tag = child.tag
            if tag in (f"{W}pPr", f"{W}del"):
                continue
            if tag in (f"{M}oMath", f"{M}oMathPara"):
                flush(buf, segments)
                continue
            if tag == f"{W}r":
                rstyle = child.find(f"{W}rPr/{W}rStyle")
                if rstyle is not None and (rstyle.get(f"{W}val") or "").lower() == "verbatimchar":
                    flush(buf, segments)
                    continue
                for t_node in child.findall(f"{W}t"):
                    if t_node.text:
                        buf.append(t_node.text)
                continue
            walk(child, buf, segments)

    for p in doc_root.iter(f"{W}p"):
        pstyle = p.find(f"{W}pPr/{W}pStyle")
        if pstyle is not None and (pstyle.get(f"{W}val") or "").lower() == "sourcecode":
            continue
        buf: list[str] = []
        segments: list[str] = []
        walk(p, buf, segments)
        flush(buf, segments)
        yield from segments


def _inspect_single_docx(
    docx_path: Path,
    expected_header: str,
    source_has_latex: bool,
    label: str,
    expected_images: int = 0,
) -> tuple[str, str, int, list[str]]:
    """Validate OOXML integrity, header, OMML math presence, drawings, and raw LaTeX leaks."""
    errors: list[str] = []
    if not docx_path.is_file():
        return "", "", 0, [f"[{label}] Output file does not exist: {docx_path}"]

    try:
        zf = zipfile.ZipFile(docx_path, "r")
    except zipfile.BadZipFile:
        return "", "", 0, [f"[{label}] Invalid ZIP/OOXML file: {docx_path}"]

    with zf:
        names = set(zf.namelist())
        if "word/document.xml" not in names:
            return "", "", 0, [f"[{label}] Missing word/document.xml in {docx_path}"]

        for name in names:
            if name.endswith((".xml", ".rels")):
                try:
                    etree.fromstring(zf.read(name))
                except etree.XMLSyntaxError as exc:
                    errors.append(f"[{label}] Malformed XML in {name}: {exc}")
        if errors:
            return "", "", 0, errors

        header_files = [n for n in names if n.startswith("word/header") and n.endswith(".xml")]
        if not header_files:
            errors.append(f"[{label}] Missing word/header*.xml.")
        else:
            all_header_text = ""
            for hname in header_files:
                hroot = etree.fromstring(zf.read(hname))
                htext = "".join(t.text or "" for t in hroot.iter(f"{W}t"))
                all_header_text += htext
                if HEADER_PLACEHOLDER in htext:
                    errors.append(f"[{label}] Unreplaced '{HEADER_PLACEHOLDER}' found in {hname}.")
            if expected_header not in all_header_text:
                errors.append(f"[{label}] Configured headerText was not found in document headers.")

        doc_root = etree.fromstring(zf.read("word/document.xml"))
        omath_count = sum(1 for _ in doc_root.iter(f"{M}oMath"))
        if source_has_latex and omath_count == 0:
            errors.append(f"[{label}] Source contains LaTeX but zero <m:oMath> elements were produced.")

        drawing_count = sum(1 for _ in doc_root.iter(f"{W}drawing"))
        if expected_images > 0 and drawing_count < expected_images:
            errors.append(
                f"[{label}] Expected at least {expected_images} embedded drawing(s), found {drawing_count}."
            )

        non_math_chunks = list(_non_math_texts(doc_root))
        for chunk in non_math_chunks:
            for pat in RAW_LATEX_PATTERNS:
                match = pat.search(chunk)
                if match:
                    errors.append(
                        f"[{label}] Raw LaTeX leak '{match.group(0)}' detected in text: {chunk!r}"
                    )
                    break

        plain_text = "\n".join(
            re.sub(r"\s+", " ", _paragraph_text(p)).strip() for p in doc_root.iter(f"{W}p")
        )
        non_code_lines: list[str] = []
        for p in doc_root.iter(f"{W}p"):
            pstyle = p.find(f"{W}pPr/{W}pStyle")
            if pstyle is not None and (pstyle.get(f"{W}val") or "").lower() == "sourcecode":
                continue
            parts: list[str] = []
            for r in p.iter(f"{W}r"):
                rstyle = r.find(f"{W}rPr/{W}rStyle")
                if rstyle is not None and (rstyle.get(f"{W}val") or "").lower() == "verbatimchar":
                    continue
                parts.append("".join(t.text or "" for t in r.iter(f"{W}t")))
            line = re.sub(r"\s+", " ", "".join(parts)).strip()
            if line:
                non_code_lines.append(line)
        non_code_text = "\n".join(non_code_lines)
        if label == "HS":
            for line in non_code_lines:
                if _is_answer_leak_text(_nfc(line)):
                    errors.append(
                        f"[HS] Rendered paragraph looks like an answer/rubric label: {line!r}"
                    )
                    break
        return plain_text, non_code_text, omath_count, errors


def qa_check_pair(
    hs_docx: Path,
    gv_docx: Path,
    *,
    hs_has_latex: bool,
    gv_has_latex: bool,
    answer_fingerprints: list[str] | None = None,
    expected_header: str = "",
    hs_expected_images: int = 0,
    gv_expected_images: int = 0,
    answer_has_latex: bool = False,
) -> list[str]:
    """Run fail-closed QA gate across the generated (-HS.docx, -GV.docx) pair."""
    errors: list[str] = []
    fps = answer_fingerprints or []

    hs_text, hs_non_code, hs_omath, hs_errors = _inspect_single_docx(
        hs_docx, expected_header, hs_has_latex, "HS", expected_images=hs_expected_images
    )
    gv_text, _, gv_omath, gv_errors = _inspect_single_docx(
        gv_docx, expected_header, gv_has_latex, "GV", expected_images=gv_expected_images
    )
    errors.extend(hs_errors)
    errors.extend(gv_errors)

    if hs_text:
        if "ANSWER_KEY" in hs_non_code:
            errors.append("[HS] Raw 'ANSWER_KEY' marker text leaked into HS document.")
        hs_norm = re.sub(r"\s+", " ", _nfc(hs_text)).lower()
        for fp in fps:
            if fp.lower() in hs_norm:
                errors.append(f"[HS] Answer-key content leaked into HS document: {fp!r}")

    if gv_text:
        if fps:
            gv_norm = re.sub(r"\s+", " ", _nfc(gv_text)).lower()
            if not any(fp.lower() in gv_norm for fp in fps):
                errors.append("[GV] Expected answer-key content not found in GV document.")
        elif answer_has_latex and gv_omath <= hs_omath:
            errors.append("[GV] Answer section contains LaTeX math, but GV has no additional <m:oMath>.")

    return errors


def resolve_default_out_dir(input_md: Path) -> Path:
    """Resolve sibling ../docx/ when input lives in sources/, otherwise input parent."""
    parent = input_md.resolve().parent
    if parent.name.lower() == "sources":
        return parent.parent / "docx"
    return parent


def validate_path_boundaries(input_md: Path, out_dir: Path) -> None:
    """Enforce that sources come from .../Bai_Soan/sources/ and outputs go to .../Bai_Soan/docx/."""
    src_parent = input_md.resolve().parent
    src_container = src_parent.parent
    if src_parent.name.lower() != "sources" or src_container.name.lower() != "bai_soan":
        raise ValueError(
            f"Source Markdown must reside inside '.../Bai_Soan/sources/', got: {input_md}"
        )

    dst = out_dir.resolve()
    if dst.name.lower() != "docx" or dst.parent.name.lower() != "bai_soan":
        raise ValueError(f"Output directory must be '.../Bai_Soan/docx/', got: {dst}")
    if dst.parent != src_container:
        raise ValueError(
            f"Output directory '{dst}' must share the same Bai_Soan root as '{input_md}'."
        )


def _commit_docx_pair(tmp_hs: Path, tmp_gv: Path, hs_docx: Path, gv_docx: Path) -> None:
    """Replace target (-HS.docx, -GV.docx) pair using per-file atomic os.replace with rollback.

    Two sequential os.replace calls do not provide crash-level cross-file atomicity,
    but if replacing GV fails, HS is rolled back; if rollback itself fails, the prior
    HS backup is preserved in target_dir as a recovery file before raising.
    """
    target_dir = hs_docx.parent
    target_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target_dir, prefix=".staging_") as stage_dir_str:
        stage_dir = Path(stage_dir_str)
        stage_hs = stage_dir / hs_docx.name
        stage_gv = stage_dir / gv_docx.name
        shutil.copy2(tmp_hs, stage_hs)
        shutil.copy2(tmp_gv, stage_gv)

        backup_hs: Path | None = None
        if hs_docx.exists():
            backup_hs = stage_dir / f"{hs_docx.name}.bak"
            shutil.copy2(hs_docx, backup_hs)

        os.replace(stage_hs, hs_docx)
        try:
            os.replace(stage_gv, gv_docx)
        except Exception as commit_exc:
            if backup_hs is not None and backup_hs.exists():
                try:
                    os.replace(backup_hs, hs_docx)
                except Exception as rollback_exc:
                    fd, rec_str = tempfile.mkstemp(
                        dir=target_dir,
                        prefix=f"{hs_docx.stem}.recovery-",
                        suffix=".docx",
                    )
                    os.close(fd)
                    recovery_path = Path(rec_str)
                    shutil.copy2(backup_hs, recovery_path)
                    raise RuntimeError(
                        f"Failed to replace GV ({gv_docx.name}: {commit_exc}) AND failed to roll back HS "
                        f"({hs_docx.name}: {rollback_exc}). HS now holds the new version while GV still "
                        f"holds the previous version. Previous HS backup preserved at: {recovery_path}"
                    ) from commit_exc
            elif hs_docx.exists():
                try:
                    hs_docx.unlink()
                except Exception as unlink_exc:
                    raise RuntimeError(
                        f"Failed to replace GV ({gv_docx.name}: {commit_exc}) AND failed to remove newly "
                        f"created HS ({hs_docx.name}: {unlink_exc})."
                    ) from commit_exc
            raise


def build_document(
    input_md: Path,
    out_dir: Path | None = None,
    config_path: Path | None = None,
    reference_path: Path | None = None,
) -> tuple[Path, Path]:
    """Execute the 4-stage pipeline in temp storage and commit (hs_docx, gv_docx) with rollback."""
    input_md = input_md.resolve()
    if not input_md.is_file():
        raise FileNotFoundError(f"Source Markdown not found: {input_md}")

    target_dir = (out_dir or resolve_default_out_dir(input_md)).resolve()
    validate_path_boundaries(input_md, target_dir)

    kit_dir = Path(__file__).resolve().parent
    repo_root = kit_dir.parent
    cfg_path = (config_path or (repo_root / "data" / "output-config.json")).resolve()
    ref_path = (reference_path or (kit_dir / "reference.docx")).resolve()

    if not ref_path.is_file():
        raise FileNotFoundError(f"Reference DOCX not found: {ref_path}")

    header_text = load_header_text(cfg_path)
    md_text = input_md.read_text(encoding="utf-8")

    meta, body, marker_span, lint_errors = _parse_and_lint(md_text, input_md.parent)
    if lint_errors:
        raise ValueError("Pre-build lint failed:\n- " + "\n- ".join(lint_errors))

    hs_md, gv_md, fingerprints = split_versions(body, marker_span)
    hs_has_latex = contains_latex(hs_md)
    gv_has_latex = contains_latex(gv_md)
    answer_md = body[marker_span[1] :] if marker_span is not None else ""
    answer_has_latex = contains_latex(answer_md)
    hs_refs, hs_ref_errors = _extract_image_refs_and_errors(hs_md)
    gv_refs, gv_ref_errors = _extract_image_refs_and_errors(gv_md)
    if hs_ref_errors or gv_ref_errors:
        raise ValueError(
            "Unresolved image references after split:\n- " + "\n- ".join(hs_ref_errors + gv_ref_errors)
        )
    hs_expected_images = sum(
        1 for r in hs_refs if not r.startswith(("http://", "https://", "data:"))
    )
    gv_expected_images = sum(
        1 for r in gv_refs if not r.startswith(("http://", "https://", "data:"))
    )

    stem = f"{meta['date']}_{meta['type']}_{meta['slug']}"
    hs_docx = target_dir / f"{stem}-HS.docx"
    gv_docx = target_dir / f"{stem}-GV.docx"
    subtitle_base = f"{meta['student']} · {meta['subject']} · {meta['date']}"

    with tempfile.TemporaryDirectory() as build_tmp_str:
        build_tmp = Path(build_tmp_str)
        tmp_hs = build_tmp / hs_docx.name
        tmp_gv = build_tmp / gv_docx.name

        build_with_pandoc(hs_md, tmp_hs, ref_path, input_md.parent, meta["title"], subtitle_base)
        build_with_pandoc(
            gv_md,
            tmp_gv,
            ref_path,
            input_md.parent,
            meta["title"],
            f"{subtitle_base} · Bản Giáo Viên",
        )

        postprocess_docx(tmp_hs, header_text)
        postprocess_docx(tmp_gv, header_text)

        qa_errors = qa_check_pair(
            tmp_hs,
            tmp_gv,
            answer_fingerprints=fingerprints,
            expected_header=header_text,
            hs_has_latex=hs_has_latex,
            gv_has_latex=gv_has_latex,
            hs_expected_images=hs_expected_images,
            gv_expected_images=gv_expected_images,
            answer_has_latex=answer_has_latex,
        )
        if qa_errors:
            raise RuntimeError("Post-build QA failed:\n- " + "\n- ".join(qa_errors))

        _commit_docx_pair(tmp_hs, tmp_gv, hs_docx, gv_docx)

    return hs_docx, gv_docx


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build fail-closed HS and GV DOCX learning materials from Markdown."
    )
    parser.add_argument("input_md", type=Path, help="Path to source Markdown file.")
    parser.add_argument("--out-dir", type=Path, default=None, help="Output directory for DOCX pair.")
    parser.add_argument("--config", type=Path, default=None, help="Path to output-config.json.")
    parser.add_argument("--reference", type=Path, default=None, help="Path to reference.docx.")
    args = parser.parse_args(argv)

    try:
        hs_docx, gv_docx = build_document(
            args.input_md,
            out_dir=args.out_dir,
            config_path=args.config,
            reference_path=args.reference,
        )
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    print(f"OK HS: {hs_docx}")
    print(f"OK GV: {gv_docx}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
