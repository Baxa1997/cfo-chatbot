"""Turns files and web pages into text that the search can use."""

import asyncio
import csv
import io
import ipaddress
import re
import socket
import threading
from collections.abc import Iterable, Sequence
from datetime import date, datetime
from typing import Any

import httpx
import mammoth
import openpyxl
import pypdfium2

from .errors import IngestError

FILE_TYPES = {"txt", "md", "csv", "json", "pdf", "docx", "xlsx"}

# The PDF library can't be used by two threads at once.
_pdf_lock = threading.Lock()


async def text_from_file(name: str, data: bytes) -> str:
    kind = name.rsplit(".", 1)[-1].lower()
    if kind not in FILE_TYPES:
        raise IngestError("unsupported_file")
    try:
        # In a thread, because a large file takes seconds.
        text = (await asyncio.to_thread(_read_file, kind, data)).strip()
    except Exception as error:
        raise IngestError("unreadable_file") from error
    if not text:
        raise IngestError("empty_file")
    return text


def _read_file(kind: str, data: bytes) -> str:
    if kind == "pdf":
        return _read_pdf(data)
    if kind == "docx":
        # Through HTML, because plain text would lose which row and column a figure belongs to.
        no_images = mammoth.images.img_element(lambda image: {"src": ""})
        return html_to_text(mammoth.convert_to_html(io.BytesIO(data), convert_image=no_images).value)
    if kind == "xlsx":
        return _read_excel(data)
    text = data.decode("utf-8", "replace").removeprefix("\ufeff")
    return table_to_text(parse_csv(text)) if kind == "csv" else text


def _read_pdf(data: bytes) -> str:
    with _pdf_lock:
        document = pypdfium2.PdfDocument(data)
        try:
            pages = [page.get_textpage().get_text_range() for page in document]
        finally:
            document.close()
    # U+FFFE stands for the hyphen of a word that is split over two lines.
    return "\n\n".join(pages).replace("\r\n", "\n").replace("\ufffe\n", "").replace("\ufffe", "")


def _read_excel(data: bytes) -> str:
    workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    sheets = []
    for sheet in workbook.worksheets:
        # The size written in the file is often wrong.
        sheet.reset_dimensions()
        if text := table_to_text(sheet.iter_rows(values_only=True)):
            sheets.append(f"{sheet.title}\n{text}")
    return "\n\n".join(sheets)


def parse_csv(text: str) -> list[list[str]]:
    """Accepts comma, semicolon or tab, whichever the first line uses most."""
    delimiter = max(",;\t", key=text.split("\n", 1)[0].count)
    csv.field_size_limit(max(len(text), 131_072))
    rows = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter)
    return [cells for row in rows if any(cells := [cell.strip() for cell in row])]


# ----------------------------------------------------------------- Tables


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return " ".join(str(value).split())


def _is_figure(text: str) -> bool:
    """A figure, as opposed to a name, a date or a year, any of which can be a column name."""
    return bool(re.fullmatch(r"[-+(]?[0-9][0-9\s.,]*[)%]?", text)) and not re.fullmatch(
        r"(19|20)[0-9]{2}|[0-9]{4}-[0-9]{2}-[0-9]{2}", text
    )


def _read_header(rows: list[list[str]]) -> tuple[list[list[str]], list[str] | None, list[list[str]]]:
    """The titles, the column names and the rest. Reports often have a title above, or two rows of names."""

    def filled(row: list[str]) -> int:
        return sum(map(bool, row))

    def at(row: list[str], i: int) -> str:
        return row[i] if i < len(row) else ""

    width = max(map(filled, rows))
    # The table itself starts at the first row that is mostly filled in.
    start = next((i for i, row in enumerate(rows) if filled(row) * 2 > width), None) if width > 1 else None
    if start is None:
        return rows, None, []

    row = rows[start]
    if any(map(_is_figure, row)):
        # Already data. The row above names the columns only if it reaches past the first one.
        if start and any(rows[start - 1][1:]):
            return rows[: start - 1], rows[start - 1], rows[start:]
        return rows[:start], None, rows[start:]

    below = rows[start + 1] if start + 1 < len(rows) else []
    two_rows = (
        not any(map(_is_figure, below))
        and any(i > 0 and name and not at(row, i) for i, name in enumerate(below))
        and any(any(map(_is_figure, r)) for r in rows[start + 2 :])
    )
    if not two_rows:
        return rows[:start], row, rows[start + 1 :]
    # "III chorak" above "Reja" and "Fakt": a merged cell holds its text in its first column only.
    group = ""
    names = []
    for i in range(max(len(row), len(below))):
        group = at(row, i) or group
        name = at(below, i)
        names.append(f"{group} {name}".strip() if name and name != at(row, i) else at(row, i))
    return rows[:start], names, rows[start + 2 :]


def table_to_text(table: Iterable[Sequence[Any]]) -> str:
    """Repeats the column names on every row, so a row still makes sense when the table is split."""
    rows = [cells for row in table if any(cells := [_cell(value) for value in row])]
    if not rows:
        return ""
    titles, names, body = _read_header(rows)
    lines = [" ".join(filter(None, row)) for row in titles]
    if names and not body:
        lines.append(" | ".join(filter(None, names)))
    for row in body:
        if names:
            columns = [names[i] if i < len(names) and names[i] else f"#{i + 1}" for i in range(len(row))]
            cells = [f"{column}: {value}" for column, value in zip(columns, row, strict=True) if value]
            lines.append(" | ".join(cells))
        else:
            cells = [value for value in row if value]
            lines.append((": " if len(cells) == 2 else " | ").join(cells))
    return "\n".join(lines)


# ------------------------------------------------------------------- HTML

_ENTITIES = {
    "amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'", "nbsp": " ", "mdash": "—", "ndash": "–",
}  # fmt: skip
_COMMENT = re.compile(r"<!--.*?-->", re.S)
_HIDDEN = re.compile(r"<(script|style|noscript|svg|head|nav|footer)\b.*?</\1\s*>", re.S | re.I)
# Innermost tables only: an outer one is page layout.
_TABLE = re.compile(r"<table\b(?:(?!<table\b).)*?</table\s*>", re.S | re.I)
_TABLE_ROW = re.compile(r"<tr\b.*?(?=<tr\b|\Z)", re.S | re.I)
_TABLE_CELL = re.compile(r"<t[dh]\b([^>]*)>(.*?)(?=</?t[dhr]\b|\Z)", re.S | re.I)
_HEADING = re.compile(r"<h([1-6])\b[^>]*>", re.I)
_LINE_END = re.compile(r"<br\s*/?>|</(p|div|li|tr|h[1-6]|section|article|table|ul|ol)>", re.I)
_ENTITY = re.compile(r"&(#x?[0-9a-f]+|[a-z]+);", re.I)


def _html_table(html: str) -> str:
    """Lays the cells out on a grid, because a merged cell moves the ones after it."""
    table_rows = _TABLE_ROW.findall(html)
    grid: list[dict[int, str]] = [{} for _ in table_rows]
    room = 200_000  # Cells. A page can ask for far more with a few merged ones.
    for y, table_row in enumerate(table_rows):
        x = 0
        for attributes, content in _TABLE_CELL.findall(table_row):
            spans = {}
            for name in ("colspan", "rowspan"):
                span = re.search(rf"{name}\s*=\s*[\"']?([0-9]{{1,6}})", attributes, re.I)
                spans[name] = min(100, max(1, int(span[1]))) if span else 1
            while x in grid[y]:
                x += 1
            text = html_to_text(content)
            width, height = spans["colspan"], min(spans["rowspan"], len(table_rows) - y)
            room -= width * height
            if room < 0:
                break
            for row in grid[y : y + height]:
                # Down a merged cell its text applies to every row; across, to its first column.
                row.update({x + i: "" if i else text for i in range(width)})
            x += width
    return table_to_text([[row.get(x, "") for x in range(max(row, default=-1) + 1)] for row in grid])


def _table_as_html(table: re.Match[str]) -> str:
    text = _html_table(table[0]).replace("&", "&amp;").replace("<", "&lt;")
    return f"<p></p>\n{text}\n<p></p>"


def _entity(match: re.Match[str]) -> str:
    name = match[1].lower()
    if name[0] != "#":
        return _ENTITIES.get(name, match[0])
    try:
        code = int(name[2:], 16) if name[1] == "x" else int(name[1:])
    except ValueError:
        return ""
    # Halves of a pair of characters can't be stored.
    return chr(code) if 0 < code <= 0x10FFFF and not 0xD800 <= code <= 0xDFFF else ""


def html_to_text(html: str) -> str:
    text = _HIDDEN.sub("", _COMMENT.sub("", html))
    text = _TABLE.sub(_table_as_html, text)
    text = _HEADING.sub(lambda heading: f"\n\n{'#' * int(heading[1])} ", text)
    text = re.sub(r"</(td|th)>", " | ", text, flags=re.I)
    text = _LINE_END.sub("\n", text)
    text = _ENTITY.sub(_entity, re.sub(r"<[^>]+>", "", text))
    text = "\n".join(re.sub(r"[ \t\u00a0]+", " ", line).strip() for line in text.split("\n"))
    return re.sub(r"\n{3,}", "\n\n", text).strip()


# -------------------------------------------------------------- Web pages

_PRIVATE = [
    ipaddress.ip_network(network)
    for network in (
        "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
        "192.0.0.0/24", "192.168.0.0/16", "198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4",
    )
]  # fmt: skip
# Only 2000::/3 is public IPv6, minus the tunnels that can carry a private IPv4.
_PUBLIC_V6 = ipaddress.ip_network("2000::/3")
_TUNNELS = [ipaddress.ip_network("2001::/32"), ipaddress.ip_network("2002::/16")]

MAX_PAGE_BYTES = 2_000_000


def is_public_address(address: str) -> bool:
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    if ip.version == 4:
        return not any(ip in network for network in _PRIVATE)
    return ip in _PUBLIC_V6 and not any(ip in network for network in _TUNNELS)


def _is_address(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


async def fetch_page(address: str) -> str:
    """Fetches a public web page. Internal addresses are refused, also after a redirect."""
    async with httpx.AsyncClient(timeout=15, trust_env=False) as client:
        for _ in range(4):
            html, redirect = await _get(client, address)
            if redirect is None:
                text = await asyncio.to_thread(html_to_text, html)
                if not text:
                    raise IngestError("empty_site")
                return text
            address = redirect
    raise IngestError("site_unreachable")


async def _get(client: httpx.AsyncClient, address: str) -> tuple[str, str | None]:
    """The page, or where it has moved to."""
    try:
        url = httpx.URL(address)
    except httpx.InvalidURL as error:
        raise IngestError("bad_url") from error
    host = url.host
    if url.scheme not in ("http", "https") or not host or (_is_address(host) and not is_public_address(host)):
        raise IngestError("bad_url")
    try:
        async with asyncio.timeout(15):
            port = url.port or (443 if url.scheme == "https" else 80)
            found = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
            addresses = list(dict.fromkeys(str(entry[4][0]) for entry in found))
            if not addresses or not all(map(is_public_address, addresses)):
                raise IngestError("site_unreachable")
            for i, ip in enumerate(addresses):
                try:
                    return await _get_from(client, url, ip)
                except httpx.ConnectError:
                    if i == len(addresses) - 1:
                        raise
    except (OSError, UnicodeError, httpx.HTTPError, httpx.InvalidURL) as error:
        raise IngestError("site_unreachable") from error
    raise IngestError("site_unreachable")


async def _get_from(client: httpx.AsyncClient, url: httpx.URL, ip: str) -> tuple[str, str | None]:
    """
    Connects to the address that was checked. Looking the name up again could give another one.
    The certificate still has to be the one of the site.
    """
    request = client.build_request(
        "GET",
        url.copy_with(host=ip),
        headers={
            "host": url.netloc.decode("ascii"),
            "user-agent": "KnowledgeImporter/1.0",
            "accept": "text/html,text/plain",
            "accept-encoding": "identity",
        },
        extensions={"sni_hostname": url.raw_host.decode("ascii")},
    )
    response = await client.send(request, stream=True)
    try:
        if response.has_redirect_location:
            return "", str(url.join(response.headers["location"]))
        if response.status_code != 200 or not re.search(r"text/(html|plain)", response.headers.get("content-type", "")):
            raise IngestError("site_unreachable")
        page = bytearray()
        async for part in response.aiter_bytes():
            page += part
            if len(page) > MAX_PAGE_BYTES:
                raise IngestError("site_unreachable")
        return page.decode("utf-8", "replace"), None
    finally:
        await response.aclose()
