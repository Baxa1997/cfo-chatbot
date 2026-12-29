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

export async function textFromFile(name: string, data: Buffer): Promise<string> {
  const type = name.split(".").pop()?.toLowerCase() ?? "";
  if (!FILE_TYPES.includes(type)) throw new IngestError("unsupported_file");
  let text: string;
  try {
    if (type === "pdf") {
      text = (await extractText(new Uint8Array(data), { mergePages: true })).text;
    } else if (type === "docx") {
      text = (await mammoth.extractRawText({ buffer: data })).value;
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

/** Repeats the column names on every row, so a row still makes sense when the table is split. */
export function tableToText(rows: unknown[][]): string {
  const cell = (value: unknown) =>
    value === null || value === undefined
      ? ""
      : value instanceof Date
        ? value.toISOString().slice(0, 10)
        : String(value);
  const [header, ...body] = rows;
  if (!header) return "";
  if (!body.length) return header.map(cell).join(" | ");
  return body
    .map((row) =>
      row
        .map((value, i) => (cell(value) ? `${cell(header[i]) || `#${i + 1}`}: ${cell(value)}` : ""))
        .filter(Boolean)
        .join(" | "),
    )
    .filter(Boolean)
    .join("\n");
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

export function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1\s*>/gi, "")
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
