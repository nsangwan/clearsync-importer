import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { ParsedTabularDataset } from "../types";

export class DatasetTooLarge extends Error {
  constructor() { super("Split the file into smaller batches or reduce the column count."); }
}

// Bound the expanded matrix, including sparse rows and the header.
export function checkDimensions(rows: number, columns: number) {
  if (rows > 10001 || columns > 512 || rows * columns > 500000) throw new DatasetTooLarge();
}

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isInvisibleCharCode(code: number): boolean {
  return code === 0xfeff || (code >= 0x200b && code <= 0x200d);
}

export function stripInvisibleEdgeChars(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isInvisibleCharCode(value.charCodeAt(start))) {
    start++;
  }
  while (end > start && isInvisibleCharCode(value.charCodeAt(end - 1))) {
    end--;
  }
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

function isBlankCell(value: string): boolean {
  return stripInvisibleEdgeChars(value.trim()).trim() === "";
}

/**
 * Auto-detects delimiter from the first non-empty logical header line while respecting quotes.
 */
export function detectCsvDelimiter(text: string): "," | ";" | "\t" {
  let start = 0;
  const textLen = text.length;
  // Skip leading blank/whitespace-only lines (and BOM/ZWSP) so a leading newline never forces comma fallback.
  while (start < textLen) {
    let lineEnd = start;
    let hasVisible = false;
    while (lineEnd < textLen) {
      const ch = text.charCodeAt(lineEnd);
      if (ch === 10 || ch === 13) break;
      if (ch !== 32 && ch !== 9 && ch !== 0xfeff && (ch < 0x200b || ch > 0x200d)) {
        hasVisible = true;
      }
      lineEnd++;
    }
    if (hasVisible) break;
    if (lineEnd >= textLen) return ",";
    if (text.charCodeAt(lineEnd) === 13 && lineEnd + 1 < textLen && text.charCodeAt(lineEnd + 1) === 10) {
      start = lineEnd + 2;
    } else {
      start = lineEnd + 1;
    }
  }

  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;
  let tabs = 0;
  const limit = Math.min(textLen, start + 4096);

  for (let i = start; i < limit; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 34) {
      // '"'
      if (inQuotes && i + 1 < limit && text.charCodeAt(i + 1) === 34) {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes) {
      if (ch === 10 || ch === 13) break;
      if (ch === 44) commas++;
      else if (ch === 59) semicolons++;
      else if (ch === 9) tabs++;
    }
  }

  if (tabs > commas && tabs >= semicolons && tabs > 0) return "\t";
  if (semicolons > commas && semicolons > 0) return ";";
  return ",";
}

/**
 * High-speed single-pass RFC-4180 CSV / TSV / Semicolon parser.
 * Handles UTF-8 BOM, quoted fields with embedded CRLF/LF, and escaped "" quotes.
 */
export function parseDelimitedText(
  rawInput: string,
  explicitDelimiter?: "," | ";" | "\t",
  diagnostics?: CsvDiagnostics
): ParsedTabularDataset {
  const input = rawInput.charCodeAt(0) === 0xfeff ? rawInput.slice(1) : rawInput;
  if (!input.trim()) {
    return { format: "csv", headers: [], rows: [] };
  }

  const delimiter = explicitDelimiter ?? detectCsvDelimiter(input);
  const delimCode = delimiter.charCodeAt(0);
  const rawMatrix: string[][] = [];

  let currentRow: string[] = [];
  let fieldStart = 0;
  let inQuotes = false;
  let quotedBuffer: string | null = null;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const code = input.charCodeAt(i);

    if (inQuotes) {
      if (code === 34) {
        if (i + 1 < len && input.charCodeAt(i + 1) === 34) {
          quotedBuffer += input.slice(fieldStart, i) + '"';
          i += 2;
          fieldStart = i;
        } else {
          quotedBuffer += input.slice(fieldStart, i);
          inQuotes = false;
          i++;
          // Skip optional horizontal whitespace after closing quote until delimiter or newline
          while (i < len) {
            const next = input.charCodeAt(i);
            if (next === delimCode || next === 10 || next === 13) break;
            i++;
          }
          fieldStart = i;
        }
      } else {
        i++;
      }
      continue;
    }

    if ((code === 0xfeff || (code >= 0x200b && code <= 0x200d)) && i === fieldStart) {
      i++;
      fieldStart = i;
      continue;
    }

    if (code === 34 && i === fieldStart) {
      inQuotes = true;
      quotedBuffer = "";
      i++;
      fieldStart = i;
      continue;
    }

    if (code === delimCode) {
      checkDimensions(rawMatrix.length + 1, currentRow.length + 2);
      const value = quotedBuffer !== null ? quotedBuffer : input.slice(fieldStart, i);
      currentRow.push(value);
      quotedBuffer = null;
      i++;
      fieldStart = i;
      continue;
    }

    if (code === 13 || code === 10) {
      const value = quotedBuffer !== null ? quotedBuffer : input.slice(fieldStart, i);
      currentRow.push(value);
      quotedBuffer = null;

      if (!(currentRow.length === 1 && isBlankCell(currentRow[0]))) {
        checkDimensions(rawMatrix.length + 1, rawMatrix[0]?.length ?? currentRow.length);
        rawMatrix.push(currentRow);
      }
      currentRow = [];

      if (code === 13 && i + 1 < len && input.charCodeAt(i + 1) === 10) {
        i += 2;
      } else {
        i++;
      }
      fieldStart = i;
      continue;
    }

    i++;
  }

  if (inQuotes && diagnostics) diagnostics.unclosedQuote = true;
  // Flush final trailing field/row if non-empty
  if (inQuotes && quotedBuffer !== null) {
    quotedBuffer += input.slice(fieldStart);
  }
  if (fieldStart < len || quotedBuffer !== null || currentRow.length > 0) {
    const value = quotedBuffer !== null ? quotedBuffer : input.slice(fieldStart);
    currentRow.push(value);
    if (!(currentRow.length === 1 && isBlankCell(currentRow[0]))) {
      rawMatrix.push(currentRow);
    }
  }

  if (rawMatrix.length === 0) {
    return {
      format: delimiter === "\t" ? "tsv" : delimiter === ";" ? "semicolon_csv" : "csv",
      headers: [],
      rows: [],
    };
  }

  checkDimensions(rawMatrix.length, rawMatrix[0].length);
  if (diagnostics) diagnostics.rawHeaders = rawMatrix[0];
  const headers = deduplicateHeaders(rawMatrix[0]);
  const rows: Record<string, string>[] = new Array(rawMatrix.length - 1);
  let outIdx = 0;

  for (let r = 1; r < rawMatrix.length; r++) {
    const cells = rawMatrix[r];
    let hasNonEmpty = false;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const val = c < cells.length ? cells[c] : "";
      if (val !== "" && !hasNonEmpty && !isBlankCell(val)) {
        hasNonEmpty = true;
      }
      obj[headers[c]] = val;
    }
    if (hasNonEmpty) {
      rows[outIdx++] = obj;
    }
  }
  rows.length = outIdx;

  return {
    format: delimiter === "\t" ? "tsv" : delimiter === ";" ? "semicolon_csv" : "csv",
    headers,
    rows,
  };
}

function deduplicateHeaders(rawHeaders: string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((h, index) => {
    const cleaned = stripInvisibleEdgeChars(h.trim()).trim();
    const base = cleaned && !FORBIDDEN_OBJECT_KEYS.has(cleaned) ? cleaned : `Column_${index + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });
}

/**
 * Normalizes an array of row objects or raw delimited CSV lines into clean string-valued rows,
 * taking the union of headers across all rows, stripping BOM/ZWSP/whitespace on keys,
 * blocking prototype-pollution keys, and dropping completely empty rows.
 */
export function normalizeTabularRowsArray(rawRows: unknown[]): ParsedTabularDataset {
  if (rawRows.length === 0) {
    return { format: "json", headers: [], rows: [] };
  }

  if (typeof rawRows[0] === "string") {
    const lines = rawRows.filter((item): item is string => typeof item === "string");
    return parseTabularInput(lines.join("\n"));
  }

  const objRows = rawRows.filter(
    (r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r)
  );
  if (objRows.length === 0) {
    return { format: "json", headers: [], rows: [] };
  }

  checkDimensions(objRows.length + 1, 1);
  const headerSet = new Set<string>();
  // Treat casing as spelling drift only when no object declares both columns.
  const firstSpelling = new Map<string, string>();
  const distinct = new Set<string>();
  const cleanedRowEntries: Array<Map<string, string>> = [];

  for (const obj of objRows) {
    const entry = new Map<string, string>();
    const seen = new Set<string>();
    let hasNonEmpty = false;
    for (const rawKey of Object.keys(obj)) {
      const cleanKey = stripInvisibleEdgeChars(rawKey.trim()).trim();
      if (!cleanKey || FORBIDDEN_OBJECT_KEYS.has(cleanKey)) continue;
      const folded = cleanKey.toLowerCase();
      if (seen.has(folded)) distinct.add(folded);
      seen.add(folded);
      if (!firstSpelling.has(folded)) firstSpelling.set(folded, cleanKey);
      headerSet.add(cleanKey);
      checkDimensions(objRows.length + 1, headerSet.size);
      const rawVal = obj[rawKey];
      const strVal =
        rawVal === null || rawVal === undefined
          ? ""
          : typeof rawVal === "object"
            ? JSON.stringify(rawVal)
            : String(rawVal);
      if (!hasNonEmpty && !isBlankCell(strVal)) {
        hasNonEmpty = true;
      }
      if (!entry.has(cleanKey) || isBlankCell(entry.get(cleanKey)!)) {
        entry.set(cleanKey, strVal);
      }
    }
    if (hasNonEmpty) {
      cleanedRowEntries.push(entry);
    }
  }

  const canonical = new Map<string, string>();
  for (const h of headerSet) {
    const folded = h.toLowerCase();
    canonical.set(h, distinct.has(folded) ? h : firstSpelling.get(folded)!);
  }
  const headers = [...new Set(canonical.values())];
  const rows: Record<string, string>[] = cleanedRowEntries.map((entry) => {
    const out: Record<string, string> = {};
    for (const h of headers) out[h] = "";
    for (const [h, value] of entry) out[canonical.get(h)!] = value;
    return out;
  });

  return { format: "json", headers, rows };
}

export function parseJsonOrJsonl(rawInput: string): ParsedTabularDataset {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { format: "json", headers: [], rows: [] };
  }

  let objects: Array<Record<string, unknown>> = [];
  let format: "json" | "jsonl" = "json";

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        objects = parsed.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object");
      } else if (parsed && typeof parsed === "object") {
        const container = parsed as Record<string, unknown>;
        const candidateKey = ["rows", "items", "products", "data", "records"].find((k) =>
          Array.isArray(container[k])
        );
        if (candidateKey) {
          objects = (container[candidateKey] as unknown[]).filter(
            (x): x is Record<string, unknown> => Boolean(x) && typeof x === "object"
          );
        } else {
          objects = [container];
        }
      }
    } catch {
      // Fall through to JSONL line-by-line parsing
      format = "jsonl";
    }
  } else {
    format = "jsonl";
  }

  if (format === "jsonl") {
    const lines = trimmed.split(/\r?\n/);
    for (const line of lines) {
      const l = line.trim();
      if (!l) continue;
      const item = JSON.parse(l) as unknown;
      if (item && typeof item === "object" && !Array.isArray(item)) {
        objects.push(item as Record<string, unknown>);
      }
    }
  }

  const normalized = normalizeTabularRowsArray(objects);
  return { format, headers: normalized.headers, rows: normalized.rows };
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&");
}

function excelColToIndex(cellRef: string): number {
  let idx = 0;
  for (let i = 0; i < cellRef.length; i++) {
    const code = cellRef.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      idx = idx * 26 + (code - 64);
    } else if (code >= 97 && code <= 122) {
      idx = idx * 26 + (code - 96);
    } else {
      break;
    }
  }
  return Math.max(0, idx - 1);
}

/**
 * Pure TypeScript / Web-runtime safe XLSX parser (zero eval, zero Node fs dependency).
 */
export function parseXlsxBytes(bytes: Uint8Array): ParsedTabularDataset {
  let expanded = 0;
  let entries = 0;
  const files = unzipSync(bytes, { filter(file) {
    if (++entries > 2048) throw new DatasetTooLarge();
    if (!/^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/i.test(file.name)) return false;
    expanded += Math.max(file.size, file.originalSize);
    if (expanded > 16 * 1024 * 1024) throw new DatasetTooLarge();
    return true;
  } });

  const sharedStrings: string[] = [];
  const sstEntry = files["xl/sharedStrings.xml"];
  if (sstEntry) {
    const sstXml = strFromU8(sstEntry);
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let siMatch: RegExpExecArray | null;
    while ((siMatch = siRegex.exec(sstXml)) !== null) {
      const inner = siMatch[1];
      const textParts: string[] = [];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRegex.exec(inner)) !== null) {
        textParts.push(decodeXmlEntities(tMatch[1]));
      }
      sharedStrings.push(textParts.join(""));
    }
  }

  const sheetKey =
    files["xl/worksheets/sheet1.xml"] !== undefined
      ? "xl/worksheets/sheet1.xml"
      : Object.keys(files)
          .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
          .sort()[0];

  if (!sheetKey || !files[sheetKey]) {
    throw new Error("Invalid XLSX workbook: no worksheet XML found under xl/worksheets/.");
  }

  const sheetXml = strFromU8(files[sheetKey]);
  const matrix: string[][] = [];
  let maxCols = 0;
  let characters = 0;

  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowXml = rowMatch[1];
    const rowCells: string[] = [];
    let nextFallbackCol = 0;

    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
      const attrs = cellMatch[1];
      const body = cellMatch[2] ?? "";
      const refMatch = /\br="([A-Za-z]+\d+)"/.exec(attrs);
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const colIndex = refMatch ? excelColToIndex(refMatch[1]) : nextFallbackCol;
      nextFallbackCol = colIndex + 1;

      const cellType = typeMatch ? typeMatch[1] : "n";
      let value = "";

      if (cellType === "inlineStr") {
        const tParts: string[] = [];
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm: RegExpExecArray | null;
        while ((tm = tRegex.exec(body)) !== null) {
          tParts.push(decodeXmlEntities(tm[1]));
        }
        value = tParts.join("");
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : "";
        if (cellType === "s") {
          const sIdx = parseInt(rawV, 10);
          value = !Number.isNaN(sIdx) && sIdx < sharedStrings.length ? sharedStrings[sIdx] : rawV;
        } else if (cellType === "b") {
          value = rawV === "1" ? "TRUE" : "FALSE";
        } else {
          value = rawV;
        }
      }

      checkDimensions(matrix.length + 1, Math.max(maxCols, colIndex + 1));
      characters += value.length;
      if (characters > 12 * 1024 * 1024) throw new DatasetTooLarge();
      while (rowCells.length <= colIndex) {
        rowCells.push("");
      }
      rowCells[colIndex] = value;
    }

    if (rowCells.some((c) => c.trim() !== "")) {
      if (rowCells.length > maxCols) maxCols = rowCells.length;
      matrix.push(rowCells);
    }
  }

  if (matrix.length === 0) {
    return { format: "xlsx", headers: [], rows: [] };
  }

  const rawHeaderRow = matrix[0];
  while (rawHeaderRow.length < maxCols) rawHeaderRow.push("");
  const headers = deduplicateHeaders(rawHeaderRow);
  const rows: Record<string, string>[] = [];

  for (let r = 1; r < matrix.length; r++) {
    const obj: Record<string, string> = {};
    let nonEmpty = false;
    for (let c = 0; c < headers.length; c++) {
      const val = matrix[r][c] ?? "";
      if (val.trim() !== "") nonEmpty = true;
      obj[headers[c]] = val;
    }
    if (nonEmpty) rows.push(obj);
  }

  return { format: "xlsx", headers, rows };
}

export function parseXlsxBase64(base64Payload: string): ParsedTabularDataset {
  const cleaned = base64Payload.replace(/^data:[^;]+;base64,/, "").trim();
  const binStr = atob(cleaned);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return parseXlsxBytes(bytes);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function indexToExcelCol(idx: number): string {
  let n = idx + 1;
  let col = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

/**
 * Generates a valid minimal OpenXML .xlsx byte buffer for tests and round-trip exports.
 */
export function buildMinimalXlsxBytes(headers: string[], rows: Array<Record<string, string | number | null>>): Uint8Array {
  const allRows: string[][] = [
    headers,
    ...rows.map((r) => headers.map((h) => (r[h] === null || r[h] === undefined ? "" : String(r[h])))),
  ];

  const xmlRows = allRows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const xmlCells = cells
        .map((val, cIdx) => {
          const ref = `${indexToExcelCol(cIdx)}${rowNum}`;
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowNum}">${xmlCells}</row>`;
    })
    .join("");

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${xmlRows}</sheetData>
</worksheet>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="ClearSync" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  return zipSync({
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rootRels),
    "xl/workbook.xml": strToU8(workbookXml),
    "xl/_rels/workbook.xml.rels": strToU8(wbRels),
    "xl/worksheets/sheet1.xml": strToU8(sheetXml),
  });
}

export interface CsvDiagnostics {
  rawHeaders?: string[];
  unclosedQuote?: boolean;
}

/**
 * Unified tabular parser for CSV, TSV, Semicolon CSV, JSON, JSONL, or Base64 XLSX.
 */
export function parseTabularInput(
  payload: string,
  options?: { formatHint?: "auto" | "csv" | "tsv" | "json" | "jsonl" | "xlsx_base64"; filename?: string; diagnostics?: CsvDiagnostics }
): ParsedTabularDataset {
  const hint = options?.formatHint ?? "auto";
  const lowerName = (options?.filename ?? "").toLowerCase();

  if (hint === "xlsx_base64" || lowerName.endsWith(".xlsx")) {
    return parseXlsxBase64(payload);
  }
  if (hint === "tsv" || lowerName.endsWith(".tsv")) {
    return parseDelimitedText(payload, "\t");
  }
  if (hint === "json" || lowerName.endsWith(".json")) {
    return parseJsonOrJsonl(payload);
  }
  if (hint === "jsonl" || lowerName.endsWith(".jsonl")) {
    return parseJsonOrJsonl(payload);
  }

  const bomStripped = payload.charCodeAt(0) === 0xfeff ? payload.slice(1) : payload;
  const trimmed = bomStripped.trimStart();
  if (hint === "auto") {
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        return parseJsonOrJsonl(bomStripped);
      } catch (err) {
        if (err instanceof DatasetTooLarge) throw err;
        // Fallback to delimited text if a CSV happened to start with brace
      }
    }
  }

  let normalizedPayload = bomStripped;
  if (
    !normalizedPayload.includes("\n") &&
    !normalizedPayload.includes("\r") &&
    normalizedPayload.includes("\\n")
  ) {
    normalizedPayload = normalizedPayload.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n");
    if (
      !normalizedPayload.includes(",") &&
      !normalizedPayload.includes(";") &&
      normalizedPayload.includes("\\t")
    ) {
      normalizedPayload = normalizedPayload.replace(/\\t/g, "\t");
    }
  }

  return parseDelimitedText(normalizedPayload, undefined, options?.diagnostics);
}

/**
 * RFC-4180 CSV serializer.
 */
export function serializeCsv(
  headers: string[],
  rows: Array<Record<string, string | number | boolean | null | undefined>>
): string {
  const escapeCell = (val: string | number | boolean | null | undefined): string => {
    if (val === null || val === undefined) return "";
    const str = String(val);
    if (
      str.includes(",") ||
      str.includes('"') ||
      str.includes("\n") ||
      str.includes("\r") ||
      str.startsWith(" ") ||
      str.endsWith(" ")
    ) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines: string[] = [headers.map(escapeCell).join(",")];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const cells = new Array(headers.length);
    for (let c = 0; c < headers.length; c++) {
      cells[c] = escapeCell(row[headers[c]]);
    }
    lines.push(cells.join(","));
  }
  return lines.join("\r\n");
}
