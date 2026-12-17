"""Unit and integration tests for output-kit/build-doc.py and reference.docx."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import shutil
import tempfile
import unicodedata
import unittest
from unittest import mock
import zipfile
from pathlib import Path

from lxml import etree
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
OUTPUT_KIT = REPO_ROOT / "output-kit"
BUILD_DOC_PATH = OUTPUT_KIT / "build-doc.py"
REFERENCE_DOCX = OUTPUT_KIT / "reference.docx"
TEMPLATE_BUOI = OUTPUT_KIT / "templates" / "buoi.md"
TEMPLATE_CHUYENDE = OUTPUT_KIT / "templates" / "chuyende.md"
TEMPLATE_DE = OUTPUT_KIT / "templates" / "de.md"
FIG_HELPERS_PATH = OUTPUT_KIT / "fig_helpers.py"

SPEC = importlib.util.spec_from_file_location("build_doc", BUILD_DOC_PATH)
assert SPEC and SPEC.loader
build_doc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(build_doc)

FIG_SPEC = importlib.util.spec_from_file_location("fig_helpers", FIG_HELPERS_PATH)
assert FIG_SPEC and FIG_SPEC.loader
fig_helpers = importlib.util.module_from_spec(FIG_SPEC)
FIG_SPEC.loader.exec_module(fig_helpers)

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
W = f"{{{W_NS}}}"
M = f"{{{M_NS}}}"
WP = f"{{{WP_NS}}}"


VALID_SAMPLE_MD = """---
title: "Ôn tập hệ thức lượng"
type: buoi
date: 2026-12-17
slug: on-tap-he-thuc-luong
student: "Học sinh A"
subject: "Toán 9"
---

## I. Trọng tâm lý thuyết

> **Lý thuyết:** Trong tam giác vuông, $a^2 = b^2 + c^2$ và $h^2 = b' \\cdot c'$.

> **Lưu ý:** Cần ghi rõ điều kiện góc nhọn trước khi dùng tỉ số lượng giác.

$$
\\sin^2 \\alpha + \\cos^2 \\alpha = 1
$$

| Góc | $\\sin$ | $\\cos$ |
|---|---|---|
| $30^\\circ$ | $\\frac{1}{2}$ | $\\frac{\\sqrt{3}}{2}$ |

![Minh họa](fig.png)

## II. Bài tập thực hành

**Câu 1.** Tính $x = \\sqrt{3^2 + 4^2}$.

**Bài 2.** Chứng minh $\\tan \\alpha = \\frac{\\sin \\alpha}{\\cos \\alpha}$.

<!-- ANSWER_KEY -->

## III. Đáp án & Gợi ý chấm nhanh

**Câu 1.** Ta có đáp số chính xác là năm đơn vị: $x = 5$.

**Bài 2.** Biến đổi tỉ số cạnh đối và cạnh kề theo định nghĩa góc nhọn.
"""


class TestPrebuildLint(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self.tmp.name)
        Image.new("RGB", (2400, 1200), "white").save(self.tmp_dir / "fig.png")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_template_buoi_passes_lint(self) -> None:
        text = TEMPLATE_BUOI.read_text(encoding="utf-8")
        meta, errors = build_doc.lint_markdown(text, TEMPLATE_BUOI.parent)
        self.assertEqual(errors, [])
        self.assertEqual(meta["type"], "buoi")

    def test_templates_chuyende_and_de_pass_lint(self) -> None:
        for path, expected_type in (
            (TEMPLATE_CHUYENDE, "chuyende"),
            (TEMPLATE_DE, "de"),
        ):
            text = path.read_text(encoding="utf-8")
            meta, errors = build_doc.lint_markdown(text, path.parent)
            self.assertEqual(errors, [], f"Lint errors for {path.name}: {errors}")
            self.assertEqual(meta["type"], expected_type)

    def test_rejects_missing_frontmatter(self) -> None:
        _, errors = build_doc.lint_markdown("## I. Lý thuyết\n", self.tmp_dir)
        self.assertTrue(any("frontmatter" in e.lower() for e in errors))

    def test_rejects_invalid_type_date_and_slug(self) -> None:
        bad = VALID_SAMPLE_MD.replace("type: buoi", "type: unknown").replace(
            "date: 2026-12-17", "date: 17/12/2026"
        ).replace("slug: on-tap-he-thuc-luong", "slug: Sai Định Dạng")
        _, errors = build_doc.lint_markdown(bad, self.tmp_dir)
        joined = "\n".join(errors)
        self.assertIn("Invalid frontmatter type", joined)
        self.assertIn("Invalid frontmatter date", joined)
        self.assertIn("Invalid frontmatter slug", joined)

    def test_rejects_missing_required_buoi_sections(self) -> None:
        bad = VALID_SAMPLE_MD.replace("## I. Trọng tâm lý thuyết", "## I. Mở đầu")
        _, errors = build_doc.lint_markdown(bad, self.tmp_dir)
        self.assertTrue(any("theory section" in e.lower() for e in errors))

    def test_rejects_unbalanced_inline_and_display_math(self) -> None:
        bad_inline = VALID_SAMPLE_MD.replace("Tính $x = \\sqrt{3^2 + 4^2}$.", "Tính $x = 5.")
        _, err1 = build_doc.lint_markdown(bad_inline, self.tmp_dir)
        self.assertTrue(any("unclosed inline" in e.lower() for e in err1))

        bad_display = VALID_SAMPLE_MD + "\n$$\n\\frac{1}{2}\n"
        _, err2 = build_doc.lint_markdown(bad_display, self.tmp_dir)
        self.assertTrue(any("unclosed display" in e.lower() for e in err2))

    def test_rejects_missing_answer_marker(self) -> None:
        bad = VALID_SAMPLE_MD.replace("<!-- ANSWER_KEY -->", "")
        _, errors = build_doc.lint_markdown(bad, self.tmp_dir)
        self.assertTrue(any("ANSWER_KEY" in e for e in errors))

    def test_rejects_missing_local_image(self) -> None:
        bad = VALID_SAMPLE_MD.replace("fig.png", "missing_chart.png")
        _, errors = build_doc.lint_markdown(bad, self.tmp_dir)
        self.assertTrue(any("missing_chart.png" in e for e in errors))


class TestEndToEndBuildAndQA(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self.tmp.name)
        self.sources_dir = self.tmp_dir / "Bai_Soan" / "sources"
        self.sources_dir.mkdir(parents=True)
        Image.new("RGB", (3200, 1600), "white").save(self.sources_dir / "fig.png")

        self.md_path = self.sources_dir / "2026-12-17_buoi_on-tap-he-thuc-luong.md"
        self.md_path.write_text(VALID_SAMPLE_MD, encoding="utf-8")

        self.cfg_path = self.tmp_dir / "output-config.json"
        self.fake_header = "Test Tutor - Contact Sample"
        self.cfg_path.write_text(
            json.dumps({"headerText": self.fake_header}, ensure_ascii=False),
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_build_pair_ooxml_properties_and_separation(self) -> None:
        hs_docx, gv_docx = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )
        expected_docx_dir = self.tmp_dir / "Bai_Soan" / "docx"
        self.assertEqual(hs_docx, expected_docx_dir / "2026-12-17_buoi_on-tap-he-thuc-luong-HS.docx")
        self.assertEqual(gv_docx, expected_docx_dir / "2026-12-17_buoi_on-tap-he-thuc-luong-GV.docx")
        self.assertTrue(hs_docx.is_file())
        self.assertTrue(gv_docx.is_file())

        with zipfile.ZipFile(hs_docx, "r") as zhs:
            hs_doc = etree.fromstring(zhs.read("word/document.xml"))
            hs_settings = etree.fromstring(zhs.read("word/settings.xml"))
            hs_hdr = "".join(
                t.text or ""
                for t in etree.fromstring(zhs.read("word/header1.xml")).iter(f"{W}t")
            )

        with zipfile.ZipFile(gv_docx, "r") as zgv:
            gv_doc = etree.fromstring(zgv.read("word/document.xml"))

        # OMML math & Cambria Math settings
        self.assertGreater(sum(1 for _ in hs_doc.iter(f"{M}oMath")), 0)
        self.assertGreater(sum(1 for _ in gv_doc.iter(f"{M}oMath")), 0)
        math_font = hs_settings.find(f".//{M}mathFont")
        self.assertIsNotNone(math_font)
        self.assertEqual(math_font.get(f"{M}val"), "Cambria Math")

        # Header replacement
        self.assertIn(self.fake_header, hs_hdr)
        self.assertNotIn("{{HEADER_TEXT}}", hs_hdr)

        # keepNext on Câu 1 / Bài 2 and cantSplit on table rows
        keep_next_texts = [
            "".join(t.text or "" for t in p.iter(f"{W}t")).strip()
            for p in hs_doc.iter(f"{W}p")
            if p.find(f"{W}pPr/{W}keepNext") is not None
        ]
        self.assertTrue(any(t.startswith("Câu 1.") for t in keep_next_texts))
        self.assertTrue(any(t.startswith("Bài 2.") for t in keep_next_texts))

        rows = list(hs_doc.iter(f"{W}tr"))
        self.assertGreaterEqual(len(rows), 2)
        for tr in rows:
            self.assertIsNotNone(tr.find(f"{W}trPr/{W}cantSplit"))

        # Callout boxes (blue for Lý thuyết, amber for Lưu ý)
        shd_fills = [shd.get(f"{W}fill") for shd in hs_doc.iter(f"{W}shd")]
        self.assertIn("F4F7FA", shd_fills)
        self.assertIn("FFFBEB", shd_fills)

        # Drawing size clamped to <= 15.5 cm (5,580,000 EMU)
        extents = list(hs_doc.iter(f"{WP}extent"))
        self.assertGreater(len(extents), 0)
        for ext in extents:
            self.assertLessEqual(int(ext.get("cx")), int(build_doc.MAX_IMAGE_WIDTH_EMU))

        # HS/GV answer separation
        hs_plain = " ".join("".join(t.text or "" for t in p.iter(f"{W}t")) for p in hs_doc.iter(f"{W}p"))
        gv_plain = " ".join("".join(t.text or "" for t in p.iter(f"{W}t")) for p in gv_doc.iter(f"{W}p"))
        self.assertNotIn("Đáp án & Gợi ý chấm nhanh", hs_plain)
        self.assertNotIn("đáp số chính xác là năm đơn vị", hs_plain)
        self.assertIn("Đáp án & Gợi ý chấm nhanh", gv_plain)
        self.assertIn("đáp số chính xác là năm đơn vị", gv_plain)

    def test_qa_gate_catches_raw_latex_leak_and_answer_leak(self) -> None:
        hs_docx, gv_docx = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )
        tampered_hs = self.tmp_dir / "tampered-HS.docx"
        shutil.copy2(hs_docx, tampered_hs)

        with zipfile.ZipFile(hs_docx, "r") as zin, zipfile.ZipFile(tampered_hs, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "word/document.xml":
                    root = etree.fromstring(data)
                    body = root.find(f"{W}body")
                    p = etree.SubElement(body, f"{W}p")
                    r = etree.SubElement(p, f"{W}r")
                    t = etree.SubElement(r, f"{W}t")
                    t.text = r"Leaked \frac{1}{2} and Đáp án & Gợi ý chấm nhanh"
                    data = etree.tostring(root, xml_declaration=True, encoding="UTF-8")
                zout.writestr(item, data)

        qa_errors = build_doc.qa_check_pair(
            tampered_hs,
            gv_docx,
            answer_fingerprints=["Đáp án & Gợi ý chấm nhanh"],
            expected_header=self.fake_header,
            hs_has_latex=True,
            gv_has_latex=True,
            hs_expected_images=1,
            gv_expected_images=1,
        )
        joined = "\n".join(qa_errors)
        self.assertIn("Raw LaTeX leak", joined)
        self.assertIn("Answer-key content leaked", joined)

    def test_chuyende_and_de_templates_build_cleanly(self) -> None:
        for tpl_path in (TEMPLATE_CHUYENDE, TEMPLATE_DE):
            copied = self.sources_dir / tpl_path.name
            copied.write_text(tpl_path.read_text(encoding="utf-8"), encoding="utf-8")
            hs_docx, gv_docx = build_doc.build_document(
                copied,
                config_path=self.cfg_path,
                reference_path=REFERENCE_DOCX,
            )
            self.assertTrue(hs_docx.is_file())
            self.assertTrue(gv_docx.is_file())
            with zipfile.ZipFile(hs_docx, "r") as zhs, zipfile.ZipFile(gv_docx, "r") as zgv:
                hs_doc = etree.fromstring(zhs.read("word/document.xml"))
                gv_doc = etree.fromstring(zgv.read("word/document.xml"))
                self.assertGreater(sum(1 for _ in hs_doc.iter(f"{M}oMath")), 0)
                self.assertGreater(sum(1 for _ in gv_doc.iter(f"{M}oMath")), 0)

    def test_fig_helpers_diagram_embeds_into_built_docx(self) -> None:
        fig_path = self.sources_dir / "diagram.png"
        fig, ax = fig_helpers.setup_figure()
        fig_helpers.draw_coordinate_axes(ax, x_range=(-1, 5), y_range=(-1, 4))
        fig_helpers.draw_segment(ax, (0, 0), (3, 0), label="3")
        fig_helpers.draw_segment(ax, (0, 0), (0, 3), label="3")
        fig_helpers.draw_right_angle(ax, (0, 0), (3, 0), (0, 3))
        fig_helpers.draw_circle(ax, (1.5, 1.5), 1.0, label="(O)")
        fig_helpers.draw_point(ax, (0, 0), "A")
        saved = fig_helpers.save_figure(fig, fig_path)
        self.assertTrue(saved.is_file())
        self.assertGreater(saved.stat().st_size, 1000)

        md_with_fig = VALID_SAMPLE_MD.replace("fig.png", "diagram.png")
        self.md_path.write_text(md_with_fig, encoding="utf-8")
        hs_docx, _ = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )
        with zipfile.ZipFile(hs_docx, "r") as zhs:
            hs_doc = etree.fromstring(zhs.read("word/document.xml"))
            self.assertGreater(sum(1 for _ in hs_doc.iter(f"{W}drawing")), 0)

    def test_failed_qa_preserves_existing_docx_hashes(self) -> None:
        docx_dir = self.tmp_dir / "Bai_Soan" / "docx"
        docx_dir.mkdir(parents=True)
        hs_target = docx_dir / "2026-12-17_buoi_on-tap-he-thuc-luong-HS.docx"
        gv_target = docx_dir / "2026-12-17_buoi_on-tap-he-thuc-luong-GV.docx"
        hs_target.write_bytes(b"old-hs-bytes")
        gv_target.write_bytes(b"old-gv-bytes")
        hs_sha = hashlib.sha256(hs_target.read_bytes()).hexdigest()
        gv_sha = hashlib.sha256(gv_target.read_bytes()).hexdigest()

        bad_md = VALID_SAMPLE_MD + "\n\\dfrac{2}{3}\n"
        self.md_path.write_text(bad_md, encoding="utf-8")

        with self.assertRaises(RuntimeError):
            build_doc.build_document(
                self.md_path,
                config_path=self.cfg_path,
                reference_path=REFERENCE_DOCX,
            )

        self.assertEqual(hashlib.sha256(hs_target.read_bytes()).hexdigest(), hs_sha)
        self.assertEqual(hashlib.sha256(gv_target.read_bytes()).hexdigest(), gv_sha)

    def test_commit_rolls_back_hs_when_gv_replace_fails(self) -> None:
        docx_dir = self.tmp_dir / "Bai_Soan" / "docx"
        docx_dir.mkdir(parents=True)
        hs_target = docx_dir / "2026-12-17_buoi_on-tap-he-thuc-luong-HS.docx"
        gv_target = docx_dir / "2026-12-17_buoi_on-tap-he-thuc-luong-GV.docx"
        hs_target.write_bytes(b"original-hs")
        gv_target.write_bytes(b"original-gv")

        real_replace = os.replace

        def fail_on_gv(src: Path | str, dst: Path | str) -> None:
            if Path(dst) == gv_target:
                raise PermissionError("Simulated Word lock on GV")
            real_replace(src, dst)

        with mock.patch.object(build_doc.os, "replace", side_effect=fail_on_gv):
            with self.assertRaises(PermissionError):
                build_doc.build_document(
                    self.md_path,
                    config_path=self.cfg_path,
                    reference_path=REFERENCE_DOCX,
                )

        self.assertEqual(hs_target.read_bytes(), b"original-hs")
        self.assertEqual(gv_target.read_bytes(), b"original-gv")

    def test_enforces_bai_soan_path_boundaries(self) -> None:
        outside_md = self.tmp_dir / "outside.md"
        outside_md.write_text(VALID_SAMPLE_MD, encoding="utf-8")
        with self.assertRaises(ValueError):
            build_doc.build_document(
                outside_md,
                config_path=self.cfg_path,
                reference_path=REFERENCE_DOCX,
            )

        bad_out = self.tmp_dir / "elsewhere"
        with self.assertRaises(ValueError):
            build_doc.build_document(
                self.md_path,
                out_dir=bad_out,
                config_path=self.cfg_path,
                reference_path=REFERENCE_DOCX,
            )

    def test_fenced_marker_does_not_affect_split(self) -> None:
        fenced_sample = VALID_SAMPLE_MD.replace(
            "## II. Bài tập thực hành",
            "```markdown\n<!-- ANSWER_KEY -->\n```\n\n## II. Bài tập thực hành",
        )
        self.md_path.write_text(fenced_sample, encoding="utf-8")
        hs_docx, gv_docx = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )
        self.assertTrue(hs_docx.is_file())
        self.assertTrue(gv_docx.is_file())

    def test_rejects_answer_leak_labels_before_marker_but_allows_prompt_phrase(self) -> None:
        leaked_heading = VALID_SAMPLE_MD.replace(
            "<!-- ANSWER_KEY -->",
            "## Đáp án\n\nCâu 1. Chọn B\n\n<!-- ANSWER_KEY -->",
        )
        _, err1 = build_doc.lint_markdown(leaked_heading, self.sources_dir)
        self.assertTrue(any("before <!-- ANSWER_KEY -->" in e for e in err1))

        leaked_label = VALID_SAMPLE_MD.replace(
            "**Câu 1.**",
            "Đáp án câu 1. Chọn B\n\n**Câu 1.**",
        )
        _, err2 = build_doc.lint_markdown(leaked_label, self.sources_dir)
        self.assertTrue(any("before <!-- ANSWER_KEY -->" in e for e in err2))

        valid_question = VALID_SAMPLE_MD.replace(
            "**Câu 1.**",
            "**Câu 1.** Chọn đáp án đúng cho $x = \\sqrt{3^2 + 4^2}$.",
        )
        _, err3 = build_doc.lint_markdown(valid_question, self.sources_dir)
        self.assertEqual(err3, [])

    def test_rejects_heading_only_answer_section(self) -> None:
        heading_only = VALID_SAMPLE_MD.split("<!-- ANSWER_KEY -->")[0] + "<!-- ANSWER_KEY -->\n\n## Đáp án\n"
        _, errors = build_doc.lint_markdown(heading_only, self.sources_dir)
        self.assertTrue(any("only headings/whitespace" in e for e in errors))

    def test_gv_only_latex_builds_cleanly(self) -> None:
        gv_only_md = """---
title: "Đề kiểm tra: Cơ bản"
type: de
date: 2026-12-17
slug: co-ban
student: "Học sinh A"
subject: "Toán 9"
---

## Phần I. Tự luận

**Câu 1.** Tính một cộng một.

<!-- ANSWER_KEY -->

## Đáp án

$1 + 1 = 2$
"""
        self.md_path.write_text(gv_only_md, encoding="utf-8")
        hs_docx, gv_docx = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )
        self.assertTrue(hs_docx.is_file())
        self.assertTrue(gv_docx.is_file())

    def test_missing_reference_style_image_fails_build(self) -> None:
        ref_img_md = VALID_SAMPLE_MD.replace(
            "![Minh họa](fig.png)",
            "![Hình minh họa][missing-id]\n\n[missing-id]: missing_ref.png",
        )
        self.md_path.write_text(ref_img_md, encoding="utf-8")
        with self.assertRaises(ValueError):
            build_doc.build_document(
                self.md_path,
                config_path=self.cfg_path,
                reference_path=REFERENCE_DOCX,
            )

    def test_bare_dfrac_outside_math_fails_qa(self) -> None:
        bare_tex_md = VALID_SAMPLE_MD + "\nKết quả là \\dfrac{2}{3}.\n"
        self.md_path.write_text(bare_tex_md, encoding="utf-8")
        with self.assertRaises(RuntimeError):
            build_doc.build_document(
                self.md_path,
                config_path=self.cfg_path,
                reference_path=REFERENCE_DOCX,
            )

    def test_fail_closed_yaml_and_null_header_config(self) -> None:
        dup_yaml = VALID_SAMPLE_MD.replace("type: buoi", "type: buoi\ntype: de")
        _, err_dup = build_doc.lint_markdown(dup_yaml, self.sources_dir)
        self.assertTrue(any("Duplicate frontmatter key" in e for e in err_dup))

        compact_date = VALID_SAMPLE_MD.replace("date: 2026-12-17", "date: 20261217")
        _, err_date = build_doc.lint_markdown(compact_date, self.sources_dir)
        self.assertTrue(any("Invalid frontmatter date" in e for e in err_date))

        null_cfg = self.tmp_dir / "null-config.json"
        null_cfg.write_text(json.dumps({"headerText": None}), encoding="utf-8")
        with self.assertRaises(ValueError):
            build_doc.load_header_text(null_cfg)

    def test_nfd_headings_and_bieu_diem_accepted(self) -> None:
        nfd_sample = unicodedata.normalize("NFD", VALID_SAMPLE_MD).replace(
            unicodedata.normalize("NFD", "## III. Đáp án & Gợi ý chấm nhanh"),
            unicodedata.normalize("NFD", "## III. Biểu điểm chấm chi tiết"),
        )
        _, errors = build_doc.lint_markdown(nfd_sample, self.sources_dir)
        self.assertEqual(errors, [])

    def test_callout_ooxml_keeps_lines_before_borders_and_shading(self) -> None:
        hs_docx, _ = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )
        with zipfile.ZipFile(hs_docx, "r") as zhs:
            hs_doc = etree.fromstring(zhs.read("word/document.xml"))

        checked_callouts = 0
        for p_elem in hs_doc.iter(f"{W}p"):
            ppr = p_elem.find(f"{W}pPr")
            if ppr is None:
                continue
            pstyle = ppr.find(f"{W}pStyle")
            if pstyle is not None and (pstyle.get(f"{W}val") or "").lower() == "blocktext":
                tags = [child.tag.rsplit("}", 1)[-1] for child in ppr]
                self.assertIn("keepLines", tags)
                self.assertIn("pBdr", tags)
                self.assertIn("shd", tags)
                self.assertLess(tags.index("keepLines"), tags.index("pBdr"))
                self.assertLess(tags.index("pBdr"), tags.index("shd"))
                checked_callouts += 1
        self.assertGreaterEqual(checked_callouts, 2)

    def test_header_mismatch_error_does_not_leak_header_value(self) -> None:
        hs_docx, gv_docx = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )
        secret_header = "Secret Tutor Name - Unique Token"
        qa_errors = build_doc.qa_check_pair(
            hs_docx,
            gv_docx,
            answer_fingerprints=["đáp số chính xác"],
            expected_header=secret_header,
            hs_has_latex=True,
            gv_has_latex=True,
        )
        joined = "\n".join(qa_errors)
        self.assertIn("Configured headerText was not found", joined)
        self.assertNotIn(secret_header, joined)

    def test_preserves_recovery_backup_if_both_gv_replace_and_hs_rollback_fail(self) -> None:
        docx_dir = self.tmp_dir / "Bai_Soan" / "docx"
        docx_dir.mkdir(parents=True)
        hs_target = docx_dir / "2026-12-17_buoi_on-tap-he-thuc-luong-HS.docx"
        gv_target = docx_dir / "2026-12-17_buoi_on-tap-he-thuc-luong-GV.docx"
        hs_target.write_bytes(b"original-hs-bytes")
        gv_target.write_bytes(b"original-gv-bytes")

        real_replace = os.replace

        def fail_gv_and_rollback(src: Path | str, dst: Path | str) -> None:
            dst_path = Path(dst)
            src_path = Path(src)
            if dst_path == gv_target:
                raise PermissionError("Simulated GV lock")
            if dst_path == hs_target and src_path.name.endswith(".bak"):
                raise PermissionError("Simulated HS rollback lock")
            real_replace(src, dst)

        with mock.patch.object(build_doc.os, "replace", side_effect=fail_gv_and_rollback):
            with self.assertRaises(RuntimeError) as ctx:
                build_doc.build_document(
                    self.md_path,
                    config_path=self.cfg_path,
                    reference_path=REFERENCE_DOCX,
                )

        err_msg = str(ctx.exception)
        self.assertIn("Previous HS backup preserved at:", err_msg)
        recovery_files = list(docx_dir.glob("*.recovery-*.docx"))
        self.assertEqual(len(recovery_files), 1)
        self.assertEqual(recovery_files[0].read_bytes(), b"original-hs-bytes")
        self.assertEqual(gv_target.read_bytes(), b"original-gv-bytes")

    def test_rejects_list_blockquote_and_table_answer_leaks_before_marker(self) -> None:
        variants = [
            "- **Đáp án:** Chọn B",
            "* **Lời giải:** $x = 2$",
            "1. **Đáp án:** Chọn C",
            "> **Đáp án:** Chọn B",
            "| Câu 1 | **Đáp án:** Chọn B |",
        ]
        for snippet in variants:
            bad = VALID_SAMPLE_MD.replace("**Câu 1.**", f"{snippet}\n\n**Câu 1.**")
            _, errors = build_doc.lint_markdown(bad, self.sources_dir)
            self.assertTrue(
                any("before <!-- ANSWER_KEY -->" in e for e in errors),
                f"Expected leak error for snippet: {snippet!r}, got: {errors}",
            )

        chuyende_text = TEMPLATE_CHUYENDE.read_text(encoding="utf-8")
        _, chuyende_errors = build_doc.lint_markdown(chuyende_text, TEMPLATE_CHUYENDE.parent)
        self.assertEqual(chuyende_errors, [])

    def test_rejects_reference_image_definition_placed_after_marker(self) -> None:
        split_ref_md = VALID_SAMPLE_MD.replace(
            "![Minh họa](fig.png)",
            "![Hình minh họa][after-id]",
        ) + "\n\n[after-id]: fig.png\n"
        self.md_path.write_text(split_ref_md, encoding="utf-8")
        with self.assertRaises(ValueError) as ctx:
            build_doc.build_document(
                self.md_path,
                config_path=self.cfg_path,
                reference_path=REFERENCE_DOCX,
            )
        self.assertIn("[HS] Unresolved reference-style image", str(ctx.exception))

    def test_bare_vec_and_overrightarrow_outside_math_fail_qa(self) -> None:
        for tex in (r"\vec{AB}", r"\overrightarrow{MN}"):
            bad_md = VALID_SAMPLE_MD + f"\nĐộ dài {tex} bằng 5.\n"
            self.md_path.write_text(bad_md, encoding="utf-8")
            with self.assertRaises(RuntimeError, msg=f"Expected QA failure for {tex}"):
                build_doc.build_document(
                    self.md_path,
                    config_path=self.cfg_path,
                    reference_path=REFERENCE_DOCX,
                )

    def test_fig_helpers_save_figure_enforces_sources_boundary_unless_allow_external(self) -> None:
        fig, _ = fig_helpers.setup_figure()
        outside_path = self.tmp_dir / "outside.png"
        with self.assertRaises(ValueError):
            fig_helpers.save_figure(fig, outside_path)
        saved = fig_helpers.save_figure(fig, outside_path, allow_external=True)
        self.assertTrue(saved.is_file())

    def test_rejects_padded_quoted_structural_metadata(self) -> None:
        for bad_line in ('type: " de "', 'slug: " my-slug "'):
            key = bad_line.split(":", 1)[0]
            bad = VALID_SAMPLE_MD.replace(
                f"{key}: buoi" if key == "type" else f"{key}: on-tap-he-thuc-luong",
                bad_line,
            )
            _, errors = build_doc.lint_markdown(bad, self.sources_dir)
            self.assertTrue(
                any("leading or trailing whitespace" in e for e in errors),
                f"Expected whitespace error for {bad_line!r}, got: {errors}",
            )

    def test_qa_check_pair_handles_missing_bad_zip_and_malformed_xml(self) -> None:
        _, gv_docx = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )

        missing_errors = build_doc.qa_check_pair(
            self.tmp_dir / "missing-HS.docx",
            gv_docx,
            expected_header=self.fake_header,
            hs_has_latex=True,
            gv_has_latex=True,
        )
        self.assertTrue(any("Output file does not exist" in e for e in missing_errors))

        bad_zip = self.tmp_dir / "bad-zip-HS.docx"
        bad_zip.write_bytes(b"not-a-zip")
        bad_zip_errors = build_doc.qa_check_pair(
            bad_zip,
            gv_docx,
            expected_header=self.fake_header,
            hs_has_latex=True,
            gv_has_latex=True,
        )
        self.assertTrue(any("Invalid ZIP/OOXML file" in e for e in bad_zip_errors))

        no_doc_zip = self.tmp_dir / "no-doc-HS.docx"
        with zipfile.ZipFile(no_doc_zip, "w", zipfile.ZIP_DEFLATED) as zout:
            zout.writestr("[Content_Types].xml", "<Types/>")
        no_doc_errors = build_doc.qa_check_pair(
            no_doc_zip,
            gv_docx,
            expected_header=self.fake_header,
            hs_has_latex=True,
            gv_has_latex=True,
        )
        self.assertTrue(any("Missing word/document.xml" in e for e in no_doc_errors))

        malformed_zip = self.tmp_dir / "malformed-HS.docx"
        with zipfile.ZipFile(gv_docx, "r") as zin, zipfile.ZipFile(malformed_zip, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = b"<w:document><broken" if item.filename == "word/document.xml" else zin.read(item.filename)
                zout.writestr(item, data)
        malformed_errors = build_doc.qa_check_pair(
            malformed_zip,
            gv_docx,
            expected_header=self.fake_header,
            hs_has_latex=True,
            gv_has_latex=True,
        )
        self.assertTrue(any("Malformed XML" in e for e in malformed_errors))

    def test_qa_gate_catches_raw_latex_split_across_runs(self) -> None:
        hs_docx, gv_docx = build_doc.build_document(
            self.md_path,
            config_path=self.cfg_path,
            reference_path=REFERENCE_DOCX,
        )
        split_hs = self.tmp_dir / "split-runs-HS.docx"
        with zipfile.ZipFile(hs_docx, "r") as zin, zipfile.ZipFile(split_hs, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "word/document.xml":
                    root = etree.fromstring(data)
                    body = root.find(f"{W}body")
                    p = etree.SubElement(body, f"{W}p")
                    for part in ("Kết quả $x", " = 1$"):
                        r = etree.SubElement(p, f"{W}r")
                        t = etree.SubElement(r, f"{W}t")
                        t.text = part
                    data = etree.tostring(root, xml_declaration=True, encoding="UTF-8")
                zout.writestr(item, data)

        qa_errors = build_doc.qa_check_pair(
            split_hs,
            gv_docx,
            answer_fingerprints=["đáp số chính xác"],
            expected_header=self.fake_header,
            hs_has_latex=True,
            gv_has_latex=True,
            hs_expected_images=1,
            gv_expected_images=1,
        )
        self.assertTrue(any("Raw LaTeX leak" in e for e in qa_errors))


class TestPublicKitSecurity(unittest.TestCase):
    def test_public_repo_and_reference_contain_no_personal_data(self) -> None:
        example_cfg = json.loads((OUTPUT_KIT / "output-config.example.json").read_text(encoding="utf-8"))
        self.assertEqual(example_cfg["headerText"], "Tên Gia Sư - SĐT/Zalo")

        phone_re = re.compile(r"(?:\+84[\s\.\-]?\d(?:[\s\.\-]?\d){7,9}|\b0\d(?:[\s\.\-]?\d){7,9}\b)")
        scan_roots = [
            OUTPUT_KIT,
            REPO_ROOT / "public",
            REPO_ROOT / "lib",
            REPO_ROOT / "tests",
            REPO_ROOT / "server.mjs",
            REPO_ROOT / "README.md",
            REPO_ROOT / "AGENT_WORKFLOW.md",
        ]
        scan_exts = {".py", ".json", ".md", ".mjs", ".js", ".html", ".css"}
        for root in scan_roots:
            paths = [root] if root.is_file() else [p for p in root.rglob("*") if p.is_file()]
            for path in paths:
                if path.suffix.lower() in scan_exts:
                    content = path.read_text(encoding="utf-8")
                    self.assertIsNone(phone_re.search(content), f"Phone-like digits found in {path}")

        with zipfile.ZipFile(REFERENCE_DOCX, "r") as zf:
            header_texts = []
            for name in zf.namelist():
                if name.endswith((".xml", ".rels")):
                    raw = zf.read(name).decode("utf-8", errors="ignore")
                    self.assertIsNone(phone_re.search(raw), f"Phone-like digits found in {name}")
                    if name.startswith("word/header") and name.endswith(".xml"):
                        header_texts.append(raw)
            self.assertTrue(any("{{HEADER_TEXT}}" in h for h in header_texts))


if __name__ == "__main__":
    unittest.main()
