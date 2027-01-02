import io
from datetime import datetime
from pathlib import Path

import openpyxl
import pytest

from cfo_chatbot.errors import IngestError
from cfo_chatbot.ingest import fetch_page, html_to_text, is_public_address, parse_csv, table_to_text, text_from_file


async def test_csv_rows_carry_their_column_names():
    assert table_to_text(parse_csv('Oy;Tushum\nYanvar;"1 200; taxminan"\n')) == "Oy: Yanvar | Tushum: 1 200; taxminan"
    assert await text_from_file("a.csv", '\ufeffa,b\n1,"say ""hi"""'.encode()) == 'a: 1 | b: say "hi"'
    for name, data, code in (("a.exe", b"x", "unsupported_file"), ("a.pdf", b"not a pdf", "unreadable_file")):
        with pytest.raises(IngestError) as refused:
            await text_from_file(name, data)
        assert refused.value.code == code


@pytest.mark.parametrize(
    ("table", "text"),
    [
        pytest.param(
            [
                ["Отчёт, сентябрь 2026", None, None],
                [None, None, None],
                ["Статья", "План", "Факт"],
                ["Выручка", 4800, 4820],
            ],
            "Отчёт, сентябрь 2026\nСтатья: Выручка | План: 4800 | Факт: 4820",
            id="a title above the table",
        ),
        pytest.param(
            [["Modda", "III chorak", None], [None, "Reja", "Fakt"], ["Tushum", 4800, 4820]],
            "Modda: Tushum | III chorak Reja: 4800 | III chorak Fakt: 4820",
            id="two rows of names",
        ),
        pytest.param(
            [["Статья", 2025, 2026], ["Выручка", 4100, 4820]],
            "Статья: Выручка | 2025: 4100 | 2026: 4820",
            id="years as names",
        ),
        pytest.param([["Выручка", 4800], ["Расходы", "1 200"]], "Выручка: 4800\nРасходы: 1 200", id="no names"),
        pytest.param([[None, "Сумма"], ["Аренда", 5]], "#1: Аренда | Сумма: 5", id="a first column without a name"),
        pytest.param(
            [["", "Имя", "Отдел"], ["Смена 1", "Олег", "Продажи"], ["Смена 2", "Иван", "ИТ"]],
            "#1: Смена 1 | Имя: Олег | Отдел: Продажи\n#1: Смена 2 | Имя: Иван | Отдел: ИТ",
            id="a table of words",
        ),
    ],
)
def test_reads_a_table_with(table, text):
    assert table_to_text(table) == text


async def test_a_word_file_keeps_its_headings_and_its_figures_keep_their_names():
    text = await text_from_file("report.docx", (Path(__file__).parent / "fixtures/report.docx").read_bytes())
    assert "# Отчёт за сентябрь 2026" in text
    assert "Статья: Выручка | План: 4800 | Факт: 4820" in text


async def test_an_excel_file_is_read_sheet_by_sheet():
    book = openpyxl.Workbook()
    first = book.worksheets[0]
    first.title = "Sentabr"
    for row in (["Modda", "Reja", "Sana"], ["Tushum", 4800.5, datetime(2026, 9, 30)], ["Ijara", 48, None]):
        first.append(row)
    book.create_sheet("Empty")
    second = book.create_sheet("Oktabr")
    second.append(["Modda", "Reja"])
    second.append(["Tushum", 0.1 + 0.2])
    file = io.BytesIO()
    book.save(file)
    text = await text_from_file("hisobot.XLSX", file.getvalue())
    assert "Modda: Tushum | Reja: 4800.5 | Sana: 2026-09-30" in text
    assert "Modda: Ijara | Reja: 48" in text
    assert text.index("Sentabr") < text.index("Oktabr")
    assert "Reja: 0.3" in text
    assert "Empty" not in text


def simple_pdf(*pages: str) -> bytes:
    """A small PDF with one line of text on each page."""
    kids = " ".join(f"{4 + i * 2} 0 R" for i in range(len(pages)))
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Count {len(pages)} /Kids [{kids}] >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for i, text in enumerate(pages):
        content = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET"
        resources = "/Resources << /Font << /F1 3 0 R >> >>"
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {5 + i * 2} 0 R {resources} >>")
        objects.append(f"<< /Length {len(content)} >>\nstream\n{content}\nendstream")
    file, offsets = "%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(file))
        file += f"{number} 0 obj\n{body}\nendobj\n"
    table = "".join(f"{offset:010} 00000 n \n" for offset in offsets)
    end = f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{len(file)}\n%%EOF\n"
    return (file + f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n{table}" + end).encode()


async def test_every_page_of_a_pdf_is_read():
    text = await text_from_file("report.pdf", simple_pdf("Revenue 4820", "Rent 48"))
    assert text.split() == ["Revenue", "4820", "Rent", "48"]


def test_merged_cells_in_a_web_page():
    html = """<table><tr><th rowspan="2">Dept</th><th colspan="2">Q3</th></tr><tr><th>Plan</th><th>Fact</th></tr>
        <tr><td rowspan="2">Sales</td><td>5</td><td>6 &lt; 7</td></tr><tr><td>8</td><td>9</td></tr></table>"""
    assert html_to_text(html) == ("Dept: Sales | Q3 Plan: 5 | Q3 Fact: 6 < 7\nDept: Sales | Q3 Plan: 8 | Q3 Fact: 9")


def test_html_becomes_readable_text():
    html = "<style>p{}</style><p>Tushum &amp; foyda</p><script>x()</script><p>5&nbsp;%</p>"
    assert html_to_text(html) == "Tushum & foyda\n5 %"


async def test_internal_addresses_are_never_fetched():
    for address in (
        *("127.0.0.1", "10.1.2.3", "169.254.169.254", "0.0.0.0", "100.64.0.1"),
        *("::1", "::ffff:127.0.0.1", "fd00::1", "2002:7f00:1::"),
    ):
        assert not is_public_address(address), address
    assert is_public_address("8.8.8.8")
    assert is_public_address("2606:4700:4700::1111")
    for address, code in (
        ("http://169.254.169.254/latest", "bad_url"),
        ("http://[::1]/", "bad_url"),
        ("http://[::ffff:127.0.0.1]/", "bad_url"),
        ("file:///etc/passwd", "bad_url"),
        ("not an address", "bad_url"),
        ("http://localhost:1/", "site_unreachable"),
        # Other ways to write 127.0.0.1, which the operating system understands.
        ("http://2130706433/", "site_unreachable"),
        ("http://0x7f.1/", "site_unreachable"),
    ):
        with pytest.raises(IngestError) as refused:
            await fetch_page(address)
        assert refused.value.code == code, address
