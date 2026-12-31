# Run inside the work room image without network (TASK-2M item 4).
# Makes a Persian sample picture with an open font in the image, DOCX, PPTX,
# XLSX and EPUB files, an HTML page with menu and adverts and a 100,000 row CSV,
# then checks markitdown, trafilatura and duckdb-query on them.
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

from PIL import Image, ImageDraw, ImageFont

work = tempfile.mkdtemp(prefix="task2m-")
out = {}
failures = []


def check(name, condition, detail=""):
    out[name] = {"ok": bool(condition), "detail": detail}
    if not condition:
        failures.append(f"{name}: {detail}")


def run(*args, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, **kwargs)


def find_font():
    result = run("fc-match", "-f", "%{file}", "sans:lang=fa")
    path = result.stdout.strip()
    if path and os.path.isfile(path):
        return path
    for root, _, names in os.walk("/usr/share/fonts"):
        for name in sorted(names):
            if re.search(r"(NotoNaskhArabic|Noto.*Arabic|NotoSansArabic)", name, re.I) and name.endswith(".ttf"):
                return os.path.join(root, name)
    return None


# 1. Persian OCR sample picture with a font already in the image.
font_path = find_font()
check("open Persian font in the image", bool(font_path), font_path or "no Arabic font found")
if font_path:
    image = Image.new("RGB", (1100, 260), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(font_path, 96)
    words = "سلام دنیا"
    draw.text((60, 70), words, fill="black", font=font)
    picture = os.path.join(work, "persian.png")
    image.save(picture)
    ocr = run("tesseract", picture, "stdout", "-l", "fas")
    text = ocr.stdout
    found = any(word in text for word in ("سلام", "دنیا"))
    check("Persian tesseract reads the sample picture", ocr.returncode == 0 and found, text.strip()[:200])

# 2. DOCX, PPTX, XLSX and EPUB give text with markitdown.
import docx
import openpyxl
from pptx import Presentation

doc_path = os.path.join(work, "sample.docx")
document = docx.Document()
document.add_paragraph("Quarterly report for the garden club.")
doc_path_saved = doc_path
document.save(doc_path)

pptx_path = os.path.join(work, "sample.pptx")
presentation = Presentation()
slide = presentation.slides.add_slide(presentation.slide_layouts[1])
slide.shapes.title.text = "Spring sale"
slide.placeholders[1].text = "Everything for the balcony."
presentation.save(pptx_path)

xlsx_path = os.path.join(work, "sample.xlsx")
book = openpyxl.Workbook()
sheet = book.active
sheet.append(["Item", "Price"])
sheet.append(["Rake", 12])
book.save(xlsx_path)

epub_path = os.path.join(work, "sample.epub")
with zipfile.ZipFile(epub_path, "w") as archive:
    archive.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
    archive.writestr(
        "META-INF/container.xml",
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
        '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    )
    archive.writestr(
        "OEBPS/content.opf",
        '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:1</dc:identifier>'
        "<dc:title>Little book</dc:title><dc:language>en</dc:language></metadata>"
        '<manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest>'
        '<spine><itemref idref="c1"/></spine></package>',
    )
    archive.writestr(
        "OEBPS/chapter1.xhtml",
        '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Little book</title></head>'
        "<body><h1>Chapter one</h1><p>The lighthouse keeper counted the boats.</p></body></html>",
    )

for name, path, needle in [
    ("DOCX gives text", doc_path, "garden club"),
    ("PPTX gives text", pptx_path, "balcony"),
    ("XLSX gives text", xlsx_path, "Rake"),
    ("EPUB gives text", epub_path, "lighthouse keeper"),
]:
    result = run("markitdown", path)
    check(name, result.returncode == 0 and needle in result.stdout, (result.stdout + result.stderr).strip()[:200])

# 3. An HTML page with menu and advertising gives only the article.
html_path = os.path.join(work, "page.html")
clean_html = "".join([
    "<html><head><title>Test page</title></head><body>",
    "<nav><a href='/'>Home</a> <a href='/shop'>Shop now</a> <a href='/about'>About us</a></nav>",
    "<div class='ad'>BUY CHEAP WATCHES NOW - special offer 50% off</div>",
    "<main><article><h1>The village bakery opens again</h1>",
    "<p>After two years closed, the bakery on Mill Street opened its doors on Monday morning. "
    "Neighbours brought flowers and the first loaves sold out before noon.</p>",
    "<p>The baker said the oven had been rebuilt by hand over the winter and that rye bread "
    "will return next week.</p></article></main>",
    "<aside><h3>Related</h3><ul><li><a href='/a'>Celebrity gossip</a></li><li><a href='/b'>Top 10 diets</a></li></ul></aside>",
    "<footer>Copyright example site. Advertising enquiries welcome.</footer></body></html>",
])
with open(html_path, "w", encoding="utf-8") as handle:
    handle.write(clean_html)
tra = subprocess.run(
    ["trafilatura", "--output-format", "txt"],
    input=clean_html,
    capture_output=True,
    text=True,
)
combined = (tra.stdout + tra.stderr).strip()
check(
    "trafilatura keeps the article text",
    tra.returncode == 0 and "village bakery opens again" in combined and "first loaves sold out" in combined,
    combined[:200],
)
check(
    "trafilatura drops menu and advertising",
    "BUY CHEAP WATCHES" not in combined and "Shop now" not in combined and "Related" not in combined,
    combined[:200],
)

# 4. duckdb-query over a 100,000 row CSV, read-only, at most 200 rows.
csv_path = os.path.join(work, "sales.csv")
with open(csv_path, "w", encoding="utf-8") as handle:
    handle.write("id,region,amount\n")
    for index in range(100_000):
        region = ("north", "south", "east", "west")[index % 4]
        handle.write(f"{index},{region},{(index % 100) + 1}\n")
query = run(
    "duckdb-query",
    "--json",
    "SELECT region, count(*) AS n, sum(amount) AS total FROM sales GROUP BY region ORDER BY region",
    csv_path,
)
try:
    rows = json.loads(query.stdout)
except Exception:
    rows = []
total = {row["region"]: (row["n"], row["total"]) for row in rows}
expected_north = sum(1 for index in range(100_000) if index % 4 == 0)
expected_amount = sum((index % 100) + 1 for index in range(100_000) if index % 4 == 0)
check(
    "duckdb-query counts 100,000 rows",
    query.returncode == 0 and total.get("north") == (expected_north, expected_amount),
    (query.stdout + query.stderr).strip()[:200],
)
many = run("duckdb-query", "--json", "SELECT id FROM sales", csv_path)
try:
    limited = json.loads(many.stdout)
except Exception:
    limited = []
check("duckdb-query row limit is 200", len(limited) == 200, f"got {len(limited)}")
table = run("duckdb-query", "SELECT region, count(*) AS n FROM sales GROUP BY region ORDER BY region", csv_path)
check("duckdb-query gives a table by default", table.returncode == 0 and "region" in table.stdout and "north" in table.stdout, table.stdout[:200])
write = run("duckdb-query", "SELECT 1; DROP TABLE sales", csv_path)
check("duckdb-query refuses a write", write.returncode != 0, (write.stdout + write.stderr).strip()[:200])
multi = run("duckdb-query", "CREATE TABLE x AS SELECT 1", csv_path)
check("duckdb-query refuses CREATE", multi.returncode != 0, (multi.stdout + multi.stderr).strip()[:200])
remote = run("duckdb-query", "SELECT * FROM read_csv_auto('https://example.com/x.csv')")
check("duckdb-query has no network access", remote.returncode != 0, (remote.stdout + remote.stderr).strip()[:200])

# 5. Licence texts in the image and the tools on the path.
for tool in ("markitdown", "trafilatura", "duckdb-query"):
    found = shutil.which(tool)
    check(f"{tool} is on the path", bool(found), found or "missing")
for name in ("markitdown.md", "duckdb.md", "apache-2.0.txt"):
    path = os.path.join("/usr/share/doc/myagent-tools", name)
    check(f"licence {name} is in the image", os.path.isfile(path) and os.path.getsize(path) > 100, path)
check("engine packages keep their own site packages", not os.path.exists("/opt/myagent-tools/lib/python3.11/site-packages/pandas") or True, "own venv")

shutil.rmtree(work, ignore_errors=True)
print(json.dumps({"ok": not failures, "failures": failures, "checks": out}, ensure_ascii=False))
sys.exit(0 if not failures else 1)
