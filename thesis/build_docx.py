"""
build_docx.py
-------------
卒論草稿（Markdown）から、図を挿入した Word 版を作る。

使い方（このリポジトリのルートで）:
    python thesis/make_figures.py     # 図を作り直す（分析結果が変わったとき）
    python thesis/build_docx.py       # thesis/卒論草稿.docx を作る

草稿の正本は Wiki 側の Markdown（DRAFT_MD）。Word 版は毎回ここから作り直すので、
本文の修正は Markdown 側で行う（Word 側で直接直した内容は、次に作り直すと消える）。

Markdown 中の次の形の行を、図（画像＋図番号・題）に置き換える:
    ［図3.1　題］（Word版に図を掲載：thesis/figures/fig3_1_system.png）

依存: python-docx
"""

import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ROOT = Path(__file__).resolve().parent.parent
DRAFT_MD = Path(r"C:\Users\mets8_01ua6fp\Documents\obsidian\My LLM Wiki\Self-Learning-Wiki\04_research\drafts\論文草稿.md")
OUT = Path(__file__).resolve().parent / "卒論草稿.docx"

MINCHO, GOTHIC, LATIN, MONO = "Yu Mincho", "Yu Gothic", "Century", "Consolas"
BODY_PT = 10.5
FIG_RE = re.compile(r"^［(図\d+\.\d+)　(.+)］（Word版に図を掲載：(\S+)）\s*$")
TABLE_CAPTION_RE = re.compile(r"^表\d+\.\d+　")
INLINE_RE = re.compile(r"(\*\*.+?\*\*|`[^`]+`|(?<!\*)\*[^*\s][^*]*?\*(?!\*))")


def set_fonts(run_or_style, east=MINCHO, latin=LATIN):
    el = run_or_style.element if hasattr(run_or_style, "element") else run_or_style._element
    rpr = el.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.insert(0, rfonts)
    for k in ("w:ascii", "w:hAnsi", "w:cs"):
        rfonts.set(qn(k), latin)
    rfonts.set(qn("w:eastAsia"), east)
    for k in ("w:asciiTheme", "w:hAnsiTheme", "w:eastAsiaTheme", "w:cstheme"):
        if rfonts.get(qn(k)) is not None:
            del rfonts.attrib[qn(k)]


def setup_styles(doc):
    st = doc.styles
    normal = st["Normal"]
    normal.font.size = Pt(BODY_PT)
    set_fonts(normal)
    pf = normal.paragraph_format
    pf.space_after = Pt(4)
    pf.line_spacing = 1.25
    for name, size, before, after in [("Title", 16, 0, 6), ("Heading 1", 14, 18, 8), ("Heading 2", 12, 12, 4),
                                      ("Heading 3", 11, 8, 2)]:
        s = st[name]
        s.font.size = Pt(size)
        s.font.bold = True
        s.font.italic = False
        s.font.color.rgb = RGBColor(0, 0, 0)
        set_fonts(s, GOTHIC, GOTHIC)
        s.paragraph_format.space_before = Pt(before)
        s.paragraph_format.space_after = Pt(after)
        s.paragraph_format.keep_with_next = True
    for name in ("List Bullet", "List Number"):
        set_fonts(st[name])
        st[name].font.size = Pt(BODY_PT)


def add_inline(par, text, size=None, color=None, italic=False):
    for tok in INLINE_RE.split(text):
        if not tok:
            continue
        if tok.startswith("**") and tok.endswith("**"):
            r = par.add_run(tok[2:-2]); r.bold = True
        elif tok.startswith("`") and tok.endswith("`"):
            r = par.add_run(tok[1:-1]); set_fonts(r, GOTHIC, MONO)
        elif tok.startswith("*") and tok.endswith("*") and len(tok) > 2:
            r = par.add_run(tok[1:-1]); r.italic = True
        else:
            r = par.add_run(tok)
        if size:
            r.font.size = Pt(size)
        if color:
            r.font.color.rgb = color
        if italic:
            r.italic = True
    return par


def shade(cell, hex_fill):
    tcpr = cell._element.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear"); shd.set(qn("w:color"), "auto"); shd.set(qn("w:fill"), hex_fill)
    tcpr.append(shd)


def add_table(doc, rows):
    rows = [r for r in rows if not re.match(r"^\|\s*:?-{2,}", r)]
    cells = [[c.strip() for c in r.strip().strip("|").split("|")] for r in rows]
    ncol = max(len(r) for r in cells)
    t = doc.add_table(rows=len(cells), cols=ncol)
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, row in enumerate(cells):
        for j in range(ncol):
            text = row[j] if j < len(row) else ""
            cell = t.cell(i, j)
            p = cell.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = 1.0
            add_inline(p, text, size=8.5)
            if i == 0:
                for r in p.runs:
                    r.bold = True
                shade(cell, "EFEFEF")
    # セルの左右の余白を狭くする（既定 0.19cm → 0.1cm）
    tblpr = t._tbl.tblPr
    mar = OxmlElement("w:tblCellMar")
    for side in ("left", "right"):
        e = OxmlElement(f"w:{side}")
        e.set(qn("w:w"), str(int(Cm(0.1).twips))); e.set(qn("w:type"), "dxa")
        mar.append(e)
    tblpr.append(mar)
    # 行の途中でページをまたがせない。表が1ページに収まるなら途中で切らない。見出し行は次のページでも繰り返す
    for i, row in enumerate(t.rows):
        trpr = row._tr.get_or_add_trPr()
        trpr.append(OxmlElement("w:cantSplit"))
        if i == 0:
            trpr.append(OxmlElement("w:tblHeader"))
        if i < len(t.rows) - 1:
            for cell in row.cells:
                for p in cell.paragraphs:
                    p.paragraph_format.keep_with_next = True
    # 列幅（2026-12-14 改訂）：各列の最長のセルを1行で書くのに必要な幅（8.5pt で全角 0.31cm・半角 0.16cm と見積もる）を求め、
    # 本文幅16cmに収まればその比で広げる。収まらなければ、見出しが1行に収まる幅を下限に、各列の余裕に比例して削る
    TOTAL = 16.0
    def need(s, bold=False):
        s = re.sub(r"[*`]|\\(?=\|)", "", s)
        w = sum(0.31 if ord(ch) > 0x2E7F else 0.16 for ch in s)
        return w * (1.05 if bold else 1.0) + 0.3
    natural = [max(need(r[j], i == 0) if j < len(r) else 0.5 for i, r in enumerate(cells)) for j in range(ncol)]
    floor = [max(need(cells[0][j], True) if j < len(cells[0]) else 0.5, 1.0) for j in range(ncol)]
    widths = list(natural)
    if sum(widths) <= TOTAL:
        widths = [w * TOTAL / sum(widths) for w in widths]
    else:
        while sum(widths) > TOTAL + 1e-6:
            cand = [j for j in range(ncol) if widths[j] > floor[j] + 1e-6]
            if not cand:
                widths = [w * TOTAL / sum(widths) for w in widths]
                break
            # はみ出す分を、下限より余裕のある列で、余裕に比例して分け合う
            over = sum(widths) - TOTAL
            slack = {k: widths[k] - floor[k] for k in cand}
            tot = sum(slack.values())
            for k in cand:
                widths[k] -= min(slack[k], over * slack[k] / tot)
    t.autofit = False
    grid = t._tbl.tblGrid
    for j, w in enumerate(widths):
        grid.gridCol_lst[j].w = Cm(w)
        for cell in t.columns[j].cells:
            cell.width = Cm(w)
    # 一番左の列が空のセルは、上のセルと縦に結合する（例：表4.3の「4秒」が下の3行にもかかる）（2026-12-14追加）
    def vmerge(cell, restart):
        tcpr = cell._element.get_or_add_tcPr()
        v = OxmlElement("w:vMerge")
        if restart:
            v.set(qn("w:val"), "restart")
        tcpr.append(v)
    start = None
    for i in range(1, len(cells)):
        empty = not (cells[i][0] if cells[i] else "").strip()
        if empty and start is not None:
            if start == i - 1:
                vmerge(t.cell(start, 0), True)
            vmerge(t.cell(i, 0), False)
        elif not empty:
            start = i
    doc.add_paragraph().paragraph_format.space_after = Pt(2)


def add_figure(doc, num, caption, rel_path):
    img = ROOT / rel_path.replace("thesis/", "thesis/", 1)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.keep_with_next = True
    if img.exists():
        p.add_run().add_picture(str(img), width=Cm(14.5))
    else:
        add_inline(p, f"（図のファイルが見つかりません：{rel_path}）", color=RGBColor(0xC0, 0, 0))
    c = doc.add_paragraph()
    c.alignment = WD_ALIGN_PARAGRAPH.CENTER
    c.paragraph_format.space_after = Pt(10)
    r = c.add_run(f"{num}　"); r.bold = True; r.font.size = Pt(9.5)
    add_inline(c, caption, size=9.5)


def build(md_text):
    doc = Document()
    sec = doc.sections[0]
    sec.page_height, sec.page_width = Cm(29.7), Cm(21.0)
    sec.left_margin = sec.right_margin = Cm(2.5)
    sec.top_margin = sec.bottom_margin = Cm(2.5)
    setup_styles(doc)

    # ページ番号（フッター中央）
    fp = sec.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    for tag, text in (("begin", None), (None, "PAGE"), ("end", None)):
        r = fp.add_run()
        if tag:
            fc = OxmlElement("w:fldChar"); fc.set(qn("w:fldCharType"), tag); r._element.append(fc)
        else:
            it = OxmlElement("w:instrText"); it.set(qn("xml:space"), "preserve"); it.text = text; r._element.append(it)

    md_text = re.sub(r"<!--.*?-->", "", md_text, flags=re.S)
    # Obsidian の内部リンク [[ノート名]] / [[ノート名|表示名]]（表の中は \|）を表示名だけにする
    md_text = re.sub(r"\[\[([^\]|\\]+)(?:\\?\|([^\]]+))?\]\]", lambda m: m.group(2) or m.group(1), md_text)
    lines = md_text.split("\n")
    i, n_title, first_chapter = 0, 0, True
    while i < len(lines):
        line = lines[i].rstrip()
        if not line.strip() or re.fullmatch(r"-{3,}", line.strip()):
            i += 1; continue
        if line.startswith("```"):
            j = i + 1
            while j < len(lines) and not lines[j].startswith("```"):
                p = doc.add_paragraph(); p.paragraph_format.space_after = Pt(0)
                r = p.add_run(lines[j]); set_fonts(r, GOTHIC, MONO); r.font.size = Pt(8.5)
                j += 1
            i = j + 1; continue
        if line.startswith("|"):
            j = i
            while j < len(lines) and lines[j].startswith("|"):
                j += 1
            add_table(doc, lines[i:j]); i = j; continue
        m = re.match(r"^(#{1,4})\s+(.*)$", line)
        if m:
            level, text = len(m.group(1)), m.group(2)
            if level == 1:
                p = doc.add_paragraph(style="Title")
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                add_inline(p, text)
                n_title += 1
            else:
                if level == 2 and not first_chapter:
                    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
                if level == 2:
                    first_chapter = False
                p = doc.add_heading(level=level - 1)
                add_inline(p, text)
                for r in p.runs:
                    set_fonts(r, GOTHIC, GOTHIC); r.font.color.rgb = RGBColor(0, 0, 0)
            i += 1; continue
        fm = FIG_RE.match(line)
        if fm:
            add_figure(doc, fm.group(1), fm.group(2), fm.group(3)); i += 1; continue
        if line.startswith(">"):
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.5)
            add_inline(p, line.lstrip("> ").strip(), size=9, color=RGBColor(0x66, 0x66, 0x66))
            i += 1; continue
        lm = re.match(r"^(\s*)([-*]|\d+\.)\s+(.*)$", line)
        if lm and not line.startswith("**"):
            indent, mark, text = len(lm.group(1)), lm.group(2), lm.group(3)
            p = doc.add_paragraph()
            pf = p.paragraph_format
            pf.left_indent = Cm(0.8 + 0.6 * (indent // 2))
            pf.first_line_indent = Cm(-0.5)
            pf.space_after = Pt(2)
            if mark in "-*":
                if not re.match(r"^[①-⑳]", text):   # 「- ①…」は①を見出しにし、・は付けない
                    p.add_run("・")
            else:
                p.add_run(mark + " ")
            add_inline(p, text)
            i += 1; continue
        # 段落（空行まで。行は連結する）
        buf = [line.strip()]
        j = i + 1
        while j < len(lines) and lines[j].strip() and not re.match(r"^(#|\||>|```|\s*([-*]|\d+\.)\s|［図)", lines[j]):
            buf.append(lines[j].strip()); j += 1
        text = "".join(buf)
        p = doc.add_paragraph()
        if TABLE_CAPTION_RE.match(text):
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.keep_with_next = True
            p.paragraph_format.space_before = Pt(6)
            num, _, rest = text.partition("　")
            r = p.add_run(num + "　"); r.bold = True; r.font.size = Pt(9.5)
            add_inline(p, rest, size=9.5)
        else:
            p.paragraph_format.first_line_indent = Pt(BODY_PT) if not text.startswith(("**", "（", "注：")) else None
            add_inline(p, text, size=9 if text.startswith("注：") else None)
        i = j
    return doc


def main():
    md = Path(sys.argv[1]) if len(sys.argv) > 1 else DRAFT_MD
    doc = build(md.read_text(encoding="utf-8"))
    doc.save(OUT)
    print(f"保存しました: {OUT}")


if __name__ == "__main__":
    main()
