import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import mammoth from "mammoth";
import readExcel from "read-excel-file/node";
import { extractText } from "unpdf";

export class IngestError extends Error {}

const TEXT_TYPES = ["txt", "md", "csv", "json"];
export const FILE_TYPES = [...TEXT_TYPES, "pdf", "docx", "xlsx"];

const noImages = mammoth.images.imgElement(async () => ({ src: "" }));

export async function textFromFile(name: string, data: Buffer): Promise<string> {
  const type = name.split(".").pop()?.toLowerCase() ?? "";
  if (!FILE_TYPES.includes(type)) throw new IngestError("unsupported_file");
  let text: string;
  try {
    if (type === "pdf") {
      text = (await extractText(new Uint8Array(data), { mergePages: true })).text;
    } else if (type === "docx") {
      // Through HTML, because plain text would lose which row and column a figure belongs to.
      const html = await mammoth.convertToHtml({ buffer: data }, { convertImage: noImages });
      text = htmlToText(html.value);
    } else if (type === "xlsx") {
      const sheets = await readExcel(data);
      text = sheets.map(({ sheet, data: rows }) => `${sheet}\n${tableToText(rows)}`).join("\n\n");
    } else {
      text = data.toString("utf8").replace(/^\ufeff/, "");
      if (type === "csv") text = tableToText(parseCsv(text));
    }
  } catch {
    throw new IngestError("unreadable_file");
  }
  if (!text.trim()) throw new IngestError("empty_file");
  return text.trim();
}

/** Accepts comma, semicolon or tab, whichever the first line uses most. */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split("\n", 1)[0];
  const delimiter = [",", ";", "\t"].sort(
    (a, b) => firstLine.split(b).length - firstLine.split(a).length,
  )[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (quoted && char !== undefined) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (char === '"' && !cell) {
      quoted = true;
    } else if (char === delimiter || char === "\n" || char === undefined) {
      row.push(cell.trim());
      cell = "";
      if (char !== delimiter) {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else {
      cell += char;
    }
  }
  return rows;
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).replace(/\s+/g, " ").trim();
}

/** A figure, as opposed to a name, a date or a year, any of which can be a column name. */
const isFigure = (text: string) =>
  /^[-+(]?\d[\d\s.,]*[)%]?$/.test(text) && !/^((19|20)\d\d|\d{4}-\d\d-\d\d)$/.test(text);

/** Finds the column names. Reports often have a title above them, or two rows of names. */
function readHeader(rows: string[][]): { titles: string[][]; names?: string[]; body: string[][] } {
  const filled = (row: string[]) => row.filter(Boolean).length;
  const width = Math.max(...rows.map(filled));
  // The table itself starts at the first row that is mostly filled in.
  const start = width > 1 ? rows.findIndex((row) => filled(row) * 2 > width) : rows.length;
  const from = (names: number, count: number) => ({ titles: rows.slice(0, names), body: rows.slice(names + count) });
  if (start === rows.length) return { titles: rows, body: [] };

  const row = rows[start];
  if (row.some(isFigure)) {
    // Already data. The row above names the columns only if it reaches past the first one.
    const above = rows[start - 1];
    return above?.slice(1).some(Boolean) ? { ...from(start - 1, 1), names: above } : from(start, 0);
  }

  const next = rows[start + 1] ?? [];
  const twoRows =
    !next.some(isFigure) &&
    next.some((name, i) => i > 0 && name && !row[i]) &&
    rows.slice(start + 2).some((r) => r.some(isFigure));
  if (!twoRows) return { ...from(start, 1), names: row };
  // "III chorak" above "Reja" and "Fakt": a merged cell holds its text in its first column only.
  let group = "";
  const names = Array.from({ length: Math.max(row.length, next.length) }, (_, i) => {
    group = row[i] || group;
    return next[i] && next[i] !== row[i] ? `${group} ${next[i]}`.trim() : (row[i] ?? "");
  });
  return { ...from(start, 2), names };
}

/** Repeats the column names on every row, so a row still makes sense when the table is split. */
export function tableToText(table: unknown[][]): string {
  const rows = table.map((row) => row.map(cell)).filter((row) => row.some(Boolean));
  if (!rows.length) return "";
  const { titles, names, body } = readHeader(rows);
  const plain = (row: string[], separator: string) => row.filter(Boolean).join(separator);
  return [
    ...titles.map((row) => plain(row, " ")),
    ...(names && !body.length ? [plain(names, " | ")] : []),
    ...body.map((row) => {
      if (!names) return plain(row, row.filter(Boolean).length === 2 ? ": " : " | ");
      return plain(row.map((value, i) => value && `${names[i] || `#${i + 1}`}: ${value}`), " | ");
    }),
  ].join("\n");
}

const privateRanges = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) {
  privateRanges.addSubnet(address, prefix, "ipv4");
}
// Only 2000::/3 is public IPv6, minus the tunnels that can carry a private IPv4.
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
const tunnelV6 = new BlockList();
tunnelV6.addSubnet("2001::", 32, "ipv6");
tunnelV6.addSubnet("2002::", 16, "ipv6");

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !privateRanges.check(address, "ipv4");
  if (version === 6) return publicV6.check(address, "ipv6") && !tunnelV6.check(address, "ipv6");
  return false;
}

const MAX_PAGE_BYTES = 2_000_000;

/** Fetches a public web page. Internal addresses are refused at connection time. */
export async function fetchPage(address: string, redirects = 3): Promise<string> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new IngestError("bad_url");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["http:", "https:"].includes(url.protocol) || (isIP(host) && !isPublicAddress(host))) {
    throw new IngestError("bad_url");
  }

  const result = await new Promise<{ redirect?: string; html?: string }>((resolve, reject) => {
    const fail = () => reject(new IngestError("site_unreachable"));
    const request = (url.protocol === "https:" ? https : http).get(
      url,
      {
        signal: AbortSignal.timeout(15_000),
        headers: { "user-agent": "KnowledgeImporter/1.0", accept: "text/html,text/plain" },
        lookup: (hostname, options, callback) => {
          lookup(hostname, { ...options, all: true }, (error, addresses) => {
            if (error) return callback(error, "", 0);
            if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
              return callback(new Error("private address"), "", 0);
            }
            if (options.all) return callback(null, addresses);
            callback(null, addresses[0].address, addresses[0].family);
          });
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.destroy();
          return resolve({ redirect: response.headers.location });
        }
        if (status !== 200 || !/text\/(html|plain)/.test(response.headers["content-type"] ?? "")) {
          response.destroy();
          return fail();
        }
        const parts: Buffer[] = [];
        let size = 0;
        response.on("data", (part: Buffer) => {
          size += part.length;
          if (size > MAX_PAGE_BYTES) {
            response.destroy();
            return fail();
          }
          parts.push(part);
        });
        response.on("end", () => resolve({ html: Buffer.concat(parts).toString("utf8") }));
        response.on("error", fail);
      },
    );
    request.on("error", fail);
  });

  if (result.redirect !== undefined) {
    if (!redirects) throw new IngestError("site_unreachable");
    return fetchPage(new URL(result.redirect, url).href, redirects - 1);
  }
  const text = htmlToText(result.html ?? "");
  if (!text) throw new IngestError("empty_site");
  return text;
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–",
};

/** Lays the cells out on a grid, because a merged cell moves the ones after it. */
function htmlTable(html: string): string {
  const grid: string[][] = [];
  let room = 200_000; // Cells. A page can ask for far more with a few merged ones.
  const tableRows = html.match(/<tr\b[\s\S]*?(?=<tr\b|$)/gi) ?? [];
  tableRows.forEach((tr, y) => {
    const row = (grid[y] ??= []);
    let x = 0;
    for (const [, attributes, content] of tr.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)(?=<\/?t[dhr]\b|$)/gi)) {
      const span = (name: string) =>
        Math.min(100, Math.max(1, Number(new RegExp(`${name}\\s*=\\s*["']?(\\d+)`, "i").exec(attributes)?.[1]) || 1));
      while (row[x] !== undefined) x++;
      const text = htmlToText(content);
      const width = span("colspan");
      const height = Math.min(span("rowspan"), tableRows.length - y);
      if ((room -= width * height) < 0) return;
      for (let dy = 0; dy < height; dy++) {
        // Down a merged cell its text applies to every row; across, to its first column.
        for (let dx = 0; dx < width; dx++) (grid[y + dy] ??= [])[x + dx] = dx ? "" : text;
      }
      x += width;
    }
  });
  return tableToText(grid.map((row) => Array.from(row)));
}

const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1\s*>/gi, "")
    // Innermost tables only: an outer one is page layout.
    .replace(/<table\b(?:(?!<table\b)[\s\S])*?<\/table\s*>/gi, (table) => `<p></p>\n${escapeHtml(htmlTable(table))}\n<p></p>`)
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6]|section|article|table|ul|ol)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? match;
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
