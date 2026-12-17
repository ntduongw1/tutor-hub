"""Generate the shared A4 Word reference template for Tutor Hub DOCX builds.

Contains zero personal information; the header carries only {{HEADER_TEXT}}
for runtime substitution by build-doc.py.
"""

from __future__ import annotations

import shutil
import tempfile
import zipfile
from pathlib import Path

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Pt, RGBColor

HEADER_PLACEHOLDER = "{{HEADER_TEXT}}"
FONT_BODY = "Times New Roman"
FONT_MATH = "Cambria Math"

COLOR_TEXT = RGBColor(0x1A, 0x1A, 0x1A)
COLOR_NAVY = RGBColor(0x1B, 0x36, 0x5D)
COLOR_BLUE = RGBColor(0x2B, 0x4C, 0x7E)
COLOR_DARK = RGBColor(0x1A, 0x20, 0x2C)
COLOR_MUTED = RGBColor(0x4A, 0x55, 0x68)
COLOR_HEADER_FOOTER = RGBColor(0x64, 0x74, 0x8B)

MATH_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"


def set_run_fonts(rpr_parent, font_name: str = FONT_BODY) -> None:
    """Bind ascii, hAnsi, cs, and eastAsia font slots to the target family."""
    rpr = rpr_parent.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    for attr in ("w:ascii", "w:hAnsi", "w:cs", "w:eastAsia"):
        rfonts.set(qn(attr), font_name)


def set_paragraph_borders(
    ppr,
    *,
    left: tuple[str, str, int] | None = None,
    top: tuple[str, str, int] | None = None,
    right: tuple[str, str, int] | None = None,
    bottom: tuple[str, str, int] | None = None,
) -> None:
    """Attach w:pBdr edges on a w:pPr element using (color_hex, val, sz_eighths)."""
    existing = ppr.find(qn("w:pBdr"))
    if existing is not None:
        ppr.remove(existing)
    pbdr = OxmlElement("w:pBdr")
    for side, spec in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        if spec is None:
            continue
        color_hex, val, sz = spec
        el = OxmlElement(f"w:{side}")
        el.set(qn("w:val"), val)
        el.set(qn("w:sz"), str(sz))
        el.set(qn("w:space"), "6")
        el.set(qn("w:color"), color_hex)
        pbdr.append(el)
    ppr.append(pbdr)


def set_paragraph_shading(ppr, fill_hex: str) -> None:
    """Apply solid fill shading to a w:pPr element."""
    existing = ppr.find(qn("w:shd"))
    if existing is not None:
        ppr.remove(existing)
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="{fill_hex}"/>')
    ppr.append(shd)


def append_field(paragraph, instruction: str, font_size_pt: float, color: RGBColor) -> None:
    """Insert a native Word field code (e.g. PAGE or NUMPAGES) into a paragraph."""
    run_begin = paragraph.add_run()
    run_begin.font.name = FONT_BODY
    run_begin.font.size = Pt(font_size_pt)
    run_begin.font.color.rgb = color
    set_run_fonts(run_begin._r, FONT_BODY)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    run_begin._r.append(fld_begin)

    run_instr = paragraph.add_run()
    run_instr.font.name = FONT_BODY
    run_instr.font.size = Pt(font_size_pt)
    run_instr.font.color.rgb = color
    set_run_fonts(run_instr._r, FONT_BODY)
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = f" {instruction} "
    run_instr._r.append(instr)

    run_sep = paragraph.add_run()
    run_sep.font.name = FONT_BODY
    run_sep.font.size = Pt(font_size_pt)
    run_sep.font.color.rgb = color
    set_run_fonts(run_sep._r, FONT_BODY)
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    run_sep._r.append(fld_sep)

    run_val = paragraph.add_run("1")
    run_val.font.name = FONT_BODY
    run_val.font.size = Pt(font_size_pt)
    run_val.font.color.rgb = color
    set_run_fonts(run_val._r, FONT_BODY)

    run_end = paragraph.add_run()
    run_end.font.name = FONT_BODY
    run_end.font.size = Pt(font_size_pt)
    run_end.font.color.rgb = color
    set_run_fonts(run_end._r, FONT_BODY)
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run_end._r.append(fld_end)


def get_or_create_paragraph_style(doc: Document, style_name: str, base_style: str = "Normal"):
    """Fetch an existing paragraph style or create one inheriting from base_style."""
    try:
        return doc.styles[style_name]
    except KeyError:
        style = doc.styles.add_style(style_name, WD_STYLE_TYPE.PARAGRAPH)
        style.base_style = doc.styles[base_style]
        return style


def configure_styles(doc: Document) -> None:
    """Configure typography, spacing, and Pandoc-compatible styles."""
    normal = doc.styles["Normal"]
    normal.font.name = FONT_BODY
    normal.font.size = Pt(12)
    normal.font.color.rgb = COLOR_TEXT
    normal.paragraph_format.line_spacing = 1.15
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(4)
    set_run_fonts(normal._element, FONT_BODY)

    for alias_name in ("Body Text", "First Paragraph", "Compact", "List Paragraph"):
        alias = get_or_create_paragraph_style(doc, alias_name, "Normal")
        alias.font.name = FONT_BODY
        alias.font.size = Pt(12)
        alias.font.color.rgb = COLOR_TEXT
        alias.paragraph_format.line_spacing = 1.15
        alias.paragraph_format.space_after = Pt(4 if alias_name != "Compact" else 2)
        set_run_fonts(alias._element, FONT_BODY)

    title = get_or_create_paragraph_style(doc, "Title", "Normal")
    title.font.name = FONT_BODY
    title.font.size = Pt(16)
    title.font.bold = True
    title.font.color.rgb = COLOR_NAVY
    title.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.space_before = Pt(0)
    title.paragraph_format.space_after = Pt(4)
    title.paragraph_format.keep_with_next = True
    set_run_fonts(title._element, FONT_BODY)

    subtitle = get_or_create_paragraph_style(doc, "Subtitle", "Normal")
    subtitle.font.name = FONT_BODY
    subtitle.font.size = Pt(11)
    subtitle.font.italic = True
    subtitle.font.color.rgb = COLOR_MUTED
    subtitle.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER
    subtitle.paragraph_format.space_before = Pt(0)
    subtitle.paragraph_format.space_after = Pt(10)
    subtitle.paragraph_format.keep_with_next = True
    set_run_fonts(subtitle._element, FONT_BODY)

    h1 = get_or_create_paragraph_style(doc, "Heading 1", "Normal")
    h1.font.name = FONT_BODY
    h1.font.size = Pt(13.5)
    h1.font.bold = True
    h1.font.color.rgb = COLOR_NAVY
    h1.paragraph_format.space_before = Pt(12)
    h1.paragraph_format.space_after = Pt(4)
    h1.paragraph_format.keep_with_next = True
    set_run_fonts(h1._element, FONT_BODY)
    set_paragraph_borders(h1._element.get_or_add_pPr(), bottom=("CBD5E0", "single", 6))

    h2 = get_or_create_paragraph_style(doc, "Heading 2", "Normal")
    h2.font.name = FONT_BODY
    h2.font.size = Pt(12.5)
    h2.font.bold = True
    h2.font.color.rgb = COLOR_BLUE
    h2.paragraph_format.space_before = Pt(10)
    h2.paragraph_format.space_after = Pt(3)
    h2.paragraph_format.keep_with_next = True
    set_run_fonts(h2._element, FONT_BODY)

    h3 = get_or_create_paragraph_style(doc, "Heading 3", "Normal")
    h3.font.name = FONT_BODY
    h3.font.size = Pt(12)
    h3.font.bold = True
    h3.font.color.rgb = COLOR_DARK
    h3.paragraph_format.space_before = Pt(6)
    h3.paragraph_format.space_after = Pt(2)
    h3.paragraph_format.keep_with_next = True
    set_run_fonts(h3._element, FONT_BODY)

    block_text = get_or_create_paragraph_style(doc, "Block Text", "Normal")
    block_text.font.name = FONT_BODY
    block_text.font.size = Pt(11.5)
    block_text.font.color.rgb = COLOR_TEXT
    block_text.paragraph_format.left_indent = Cm(0.4)
    block_text.paragraph_format.right_indent = Cm(0.3)
    block_text.paragraph_format.space_before = Pt(4)
    block_text.paragraph_format.space_after = Pt(6)
    block_text.paragraph_format.keep_together = True
    set_run_fonts(block_text._element, FONT_BODY)
    block_ppr = block_text._element.get_or_add_pPr()
    set_paragraph_borders(
        block_ppr,
        left=("2B6CB0", "single", 18),
        top=("CBD5E0", "single", 4),
        right=("CBD5E0", "single", 4),
        bottom=("CBD5E0", "single", 4),
    )
    set_paragraph_shading(block_ppr, "F4F7FA")


def configure_page_and_chrome(doc: Document) -> None:
    """Configure A4 dimensions, 2cm margins, placeholder header, and page-numbered footer."""
    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.0)
    section.bottom_margin = Cm(2.0)
    section.left_margin = Cm(2.0)
    section.right_margin = Cm(2.0)
    section.header_distance = Cm(1.0)
    section.footer_distance = Cm(1.0)

    header = section.header
    hp = header.paragraphs[0]
    hp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    hp.paragraph_format.space_after = Pt(2)
    hrun = hp.add_run(HEADER_PLACEHOLDER)
    hrun.font.name = FONT_BODY
    hrun.font.size = Pt(10)
    hrun.font.color.rgb = COLOR_HEADER_FOOTER
    set_run_fonts(hrun._r, FONT_BODY)
    set_paragraph_borders(hp._p.get_or_add_pPr(), bottom=("CBD5E0", "single", 4))

    footer = section.footer
    fp = footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    fp.paragraph_format.space_before = Pt(2)
    frun_prefix = fp.add_run("Trang ")
    frun_prefix.font.name = FONT_BODY
    frun_prefix.font.size = Pt(10)
    frun_prefix.font.color.rgb = COLOR_HEADER_FOOTER
    set_run_fonts(frun_prefix._r, FONT_BODY)

    append_field(fp, "PAGE", 10, COLOR_HEADER_FOOTER)

    frun_mid = fp.add_run(" / ")
    frun_mid.font.name = FONT_BODY
    frun_mid.font.size = Pt(10)
    frun_mid.font.color.rgb = COLOR_HEADER_FOOTER
    set_run_fonts(frun_mid._r, FONT_BODY)

    append_field(fp, "NUMPAGES", 10, COLOR_HEADER_FOOTER)


def ensure_cambria_math_settings(docx_path: Path) -> None:
    """Inject <m:mathPr><m:mathFont m:val='Cambria Math'/></m:mathPr> into word/settings.xml."""
    from lxml import etree

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_zip = Path(tmpdir) / "out.docx"
        with zipfile.ZipFile(docx_path, "r") as zin, zipfile.ZipFile(tmp_zip, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "word/settings.xml":
                    parser = etree.XMLParser(remove_blank_text=False)
                    root = etree.fromstring(data, parser)
                    # Register math namespace on root if absent so Pandoc/Word preserve it cleanly
                    nsmap = dict(root.nsmap)
                    if "m" not in nsmap:
                        nsmap["m"] = MATH_NS
                        new_root = etree.Element(root.tag, nsmap=nsmap)
                        for k, v in root.attrib.items():
                            new_root.set(k, v)
                        for child in root:
                            new_root.append(child)
                        root = new_root
                    math_pr = root.find(f"{{{MATH_NS}}}mathPr")
                    if math_pr is None:
                        math_pr = etree.SubElement(root, f"{{{MATH_NS}}}mathPr")
                    math_font = math_pr.find(f"{{{MATH_NS}}}mathFont")
                    if math_font is None:
                        math_font = etree.SubElement(math_pr, f"{{{MATH_NS}}}mathFont")
                    math_font.set(f"{{{MATH_NS}}}val", FONT_MATH)
                    data = etree.tostring(root, xml_declaration=True, encoding="UTF-8")
                zout.writestr(item, data)
        shutil.move(str(tmp_zip), str(docx_path))


def generate_reference_docx(output_path: Path) -> Path:
    """Build and write reference.docx to output_path."""
    doc = Document()
    configure_styles(doc)
    configure_page_and_chrome(doc)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(output_path))
    ensure_cambria_math_settings(output_path)
    return output_path


def main() -> int:
    default_out = Path(__file__).resolve().parent / "reference.docx"
    out = generate_reference_docx(default_out)
    print(f"Generated reference template: {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
