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

function parseSepDirective(text: string): { delimiter: "," | ";" | "\t" | "|"; restOffset: number; skippedLines: number } | null {
  const m = /^sep=(,|;|\t|\|)(?:\r?\n|$)/i.exec(text);
  if (!m) return null;
  const rawDelim = m[1];
  const delimiter = (rawDelim === ";" || rawDelim === "\t" || rawDelim === "|" ? rawDelim : ",") as "," | ";" | "\t" | "|";
  return { delimiter, restOffset: m[0].length, skippedLines: 1 };
}

/**
 * Auto-detects delimiter from up to 5 non-empty logical lines while respecting quotes.
 * Recognizes Excel `sep=X` directives, comma, semicolon, tab, and pipe (`|`).
 */
export function detectCsvDelimiter(text: string): "," | ";" | "\t" | "|" {
  const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const sep = parseSepDirective(cleaned);
  if (sep) return sep.delimiter;

  let pos = 0;
  const textLen = cleaned.length;
  let commas = 0;
  let semicolons = 0;
  let tabs = 0;
  let pipes = 0;
  let sampledLines = 0;

  while (pos < textLen && sampledLines < 5) {
    let lineEnd = pos;
    let hasVisible = false;
    let inQuotes = false;
    let lineCommas = 0;
    let lineSemicolons = 0;
    let lineTabs = 0;
    let linePipes = 0;
    const limit = Math.min(textLen, pos + 4096);

    while (lineEnd < limit) {
      const ch = cleaned.charCodeAt(lineEnd);
      if (ch === 34) {
        if (inQuotes && lineEnd + 1 < limit && cleaned.charCodeAt(lineEnd + 1) === 34) {
          lineEnd += 2;
          continue;
        }
        inQuotes = !inQuotes;
        hasVisible = true;
        lineEnd++;
        continue;
      }
      if (!inQuotes) {
        if (ch === 10 || ch === 13) break;
        if (ch === 44) lineCommas++;
        else if (ch === 59) lineSemicolons++;
        else if (ch === 9) lineTabs++;
        else if (ch === 124) linePipes++;
      }
      if (ch !== 32 && ch !== 9 && ch !== 0xfeff && (ch < 0x200b || ch > 0x200d)) {
        hasVisible = true;
      }
      lineEnd++;
    }

    if (hasVisible) {
      sampledLines++;
      commas += lineCommas;
      semicolons += lineSemicolons;
      tabs += lineTabs;
      pipes += linePipes;
      // If first line already has clear delimiters, stop early for speed
      if (sampledLines === 1 && Math.max(lineCommas, lineSemicolons, lineTabs, linePipes) >= 2) {
        break;
      }
    }

    if (lineEnd >= textLen) break;
    if (cleaned.charCodeAt(lineEnd) === 13 && lineEnd + 1 < textLen && cleaned.charCodeAt(lineEnd + 1) === 10) {
      pos = lineEnd + 2;
    } else {
      pos = lineEnd + 1;
    }
  }

  const maxCount = Math.max(commas, semicolons, tabs, pipes);
  if (maxCount === 0) return ",";
  if (tabs === maxCount && tabs > commas) return "\t";
  if (pipes === maxCount && pipes > commas && pipes >= semicolons) return "|";
  if (semicolons === maxCount && semicolons > commas) return ";";
  return ",";
}

/**
 * High-speed single-pass RFC-4180 CSV / TSV / Semicolon / Pipe parser.
 * Handles UTF-8 BOM, Excel `sep=X` directives, preamble banners, quoted fields with embedded CRLF/LF,
 * escaped "" quotes, and physical 1-based line provenance.
 */
export function parseDelimitedText(
  rawInput: string,
  explicitDelimiter?: "," | ";" | "\t" | "|",
  diagnostics?: CsvDiagnostics
): ParsedTabularDataset {
  const bomStripped = rawInput.charCodeAt(0) === 0xfeff ? rawInput.slice(1) : rawInput;
  if (!bomStripped.trim()) {
    return { format: "csv", headers: [], rows: [] };
  }

  const sepDirective = parseSepDirective(bomStripped);
  const input = sepDirective ? bomStripped.slice(sepDirective.restOffset) : bomStripped;
  const delimiter = explicitDelimiter ?? sepDirective?.delimiter ?? detectCsvDelimiter(input);
  const format: ParsedTabularDataset["format"] =
    delimiter === "\t" ? "tsv" : delimiter === ";" ? "semicolon_csv" : delimiter === "|" ? "pipe_csv" : "csv";

  const delimCode = delimiter.charCodeAt(0);
  const rawMatrix: string[][] = [];
  const rowLineNumbers: number[] = [];

  let currentRow: string[] = [];
  let currentLine = 1 + (sepDirective?.skippedLines ?? 0);
  let rowStartLine = currentLine;
  let fieldStart = 0;
  let inQuotes = false;
  let quotedBuffer: string | null = null;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const code = input.charCodeAt(i);

    if (inQuotes) {
      if (code === 10) {
        currentLine++;
      } else if (code === 13) {
        if (!(i + 1 < len && input.charCodeAt(i + 1) === 10)) currentLine++;
      }
      if (code === 34) {
        if (i + 1 < len && input.charCodeAt(i + 1) === 34) {
          quotedBuffer += input.slice(fieldStart, i) + '"';
          i += 2;
          fieldStart = i;
        } else {
          quotedBuffer += input.slice(fieldStart, i);
          inQuotes = false;
          i++;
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
        rowLineNumbers.push(rowStartLine);
      }
      currentRow = [];

      if (code === 13 && i + 1 < len && input.charCodeAt(i + 1) === 10) {
        i += 2;
      } else {
        i++;
      }
      currentLine++;
      rowStartLine = currentLine;
      fieldStart = i;
      continue;
    }

    i++;
  }

  if (inQuotes && diagnostics) diagnostics.unclosedQuote = true;
  if (inQuotes && quotedBuffer !== null) {
    quotedBuffer += input.slice(fieldStart);
  }
  if (fieldStart < len || quotedBuffer !== null || currentRow.length > 0) {
    const value = quotedBuffer !== null ? quotedBuffer : input.slice(fieldStart);
    currentRow.push(value);
    if (!(currentRow.length === 1 && isBlankCell(currentRow[0]))) {
      rawMatrix.push(currentRow);
      rowLineNumbers.push(rowStartLine);
    }
  }

  if (rawMatrix.length === 0) {
    return { format, headers: [], rows: [] };
  }

  // Conservative preamble skipping: only when leading banner row has exactly 1 non-empty cell
  // (e.g. "Supplier Price List Q4") and a subsequent row within the first 8 rows has >= 2 non-empty cells
  // plus at least one data row after it. Never promote data rows past an all-blank header row (",,").
  let headerIdx = 0;
  const nonEmptyCount = (cells: string[]) => cells.filter((c) => !isBlankCell(c)).length;
  if (rawMatrix.length >= 3 && nonEmptyCount(rawMatrix[0]) === 1) {
    const scanLimit = Math.min(8, rawMatrix.length - 2);
    for (let k = 1; k <= scanLimit; k++) {
      if (nonEmptyCount(rawMatrix[k]) >= 2) {
        headerIdx = k;
        break;
      }
    }
  }

  // Prune trailing blank header columns only when every data row is also empty in those columns
  const rawHeaderRow = [...rawMatrix[headerIdx]];
  while (rawHeaderRow.length > 1 && isBlankCell(rawHeaderRow[rawHeaderRow.length - 1])) {
    const colIdx = rawHeaderRow.length - 1;
    let hasData = false;
    for (let r = headerIdx + 1; r < rawMatrix.length; r++) {
      if (colIdx < rawMatrix[r].length && !isBlankCell(rawMatrix[r][colIdx])) {
        hasData = true;
        break;
      }
    }
    if (hasData) break;
    rawHeaderRow.pop();
  }

  checkDimensions(rawMatrix.length - headerIdx, rawHeaderRow.length);
  if (diagnostics) diagnostics.rawHeaders = rawHeaderRow;
  const headers = deduplicateHeaders(rawHeaderRow);
  const rows: Record<string, string>[] = new Array(rawMatrix.length - headerIdx - 1);
  const rowNumbers: number[] = new Array(rawMatrix.length - headerIdx - 1);
  let outIdx = 0;

  for (let r = headerIdx + 1; r < rawMatrix.length; r++) {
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
      rows[outIdx] = obj;
      rowNumbers[outIdx] = rowLineNumbers[r];
      outIdx++;
    }
  }
  rows.length = outIdx;
  rowNumbers.length = outIdx;

  return {
    format,
    headers,
    rows,
    rowNumbers,
    headerRowNumber: rowLineNumbers[headerIdx],
    skippedPreambleLines: headerIdx + (sepDirective?.skippedLines ?? 0),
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

interface WorkbookSheetEntry {
  name: string;
  path: string;
  hidden: boolean;
}

function normalizeZipPath(target: string): string {
  const cleaned = target.replace(/^\/+/, "");
  const full = cleaned.startsWith("xl/") ? cleaned : `xl/${cleaned}`;
  const parts = full.split("/").filter((p) => p && p !== ".");
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === "..") resolved.pop();
    else resolved.push(part);
  }
  return resolved.join("/");
}

function parseWorkbookSheets(files: Record<string, Uint8Array>): WorkbookSheetEntry[] {
  const wbEntry = files["xl/workbook.xml"];
  const relsEntry = files["xl/_rels/workbook.xml.rels"];
  if (!wbEntry || !relsEntry) {
    return Object.keys(files)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort()
      .map((p, idx) => ({ name: `Sheet${idx + 1}`, path: p, hidden: false }));
  }

  const relsXml = strFromU8(relsEntry);
  const relMap = new Map<string, string>();
  const relRegex = /<Relationship\b([^>]*?)\/>/gi;
  let rm: RegExpExecArray | null;
  while ((rm = relRegex.exec(relsXml)) !== null) {
    const attrs = rm[1];
    if (/\bTargetMode\s*=\s*"External"/i.test(attrs)) continue;
    const idMatch = /\bId="([^"]+)"/.exec(attrs);
    const targetMatch = /\bTarget="([^"]+)"/.exec(attrs);
    if (idMatch && targetMatch) {
      const normalized = normalizeZipPath(decodeXmlEntities(targetMatch[1]));
      if (/^xl\/worksheets\/[^/]+\.xml$/i.test(normalized)) {
        relMap.set(idMatch[1], normalized);
      }
    }
  }

  const wbXml = strFromU8(wbEntry);
  const sheets: WorkbookSheetEntry[] = [];
  const sheetRegex = /<sheet\b([^>]*?)\/?>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRegex.exec(wbXml)) !== null) {
    const attrs = sm[1];
    const nameMatch = /\bname="([^"]+)"/.exec(attrs);
    const ridMatch = /\br:id="([^"]+)"/.exec(attrs);
    const stateMatch = /\bstate="([^"]+)"/.exec(attrs);
    if (!nameMatch || !ridMatch) continue;
    const path = relMap.get(ridMatch[1]);
    if (!path || !files[path]) continue;
    const state = (stateMatch?.[1] ?? "").toLowerCase();
    sheets.push({
      name: decodeXmlEntities(nameMatch[1]),
      path,
      hidden: state === "hidden" || state === "veryhidden",
    });
  }

  if (sheets.length > 0) return sheets;
  return Object.keys(files)
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    .sort()
    .map((p, idx) => ({ name: `Sheet${idx + 1}`, path: p, hidden: false }));
}

function parseWorksheetXml(
  sheetXml: string,
  sharedStrings: string[]
): { matrix: string[][]; rowNumbers: number[]; maxCols: number } {
  const matrix: string[][] = [];
  const rowNumbers: number[] = [];
  let maxCols = 0;
  let characters = 0;
  let fallbackRowNum = 0;

  const rowRegex = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowAttrs = rowMatch[1] ?? "";
    const rowXml = rowMatch[2] ?? "";
    const rAttrMatch = /\br="(\d+)"/.exec(rowAttrs);
    const physicalRowNum = rAttrMatch ? Number.parseInt(rAttrMatch[1], 10) : fallbackRowNum + 1;
    fallbackRowNum = physicalRowNum;
    if (!rowXml) continue;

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
      rowNumbers.push(physicalRowNum);
    }
  }

  return { matrix, rowNumbers, maxCols };
}

/**
 * Pure TypeScript / Web-runtime safe multi-tab XLSX parser (zero eval, zero Node fs dependency).
 * Resolves xl/workbook.xml + relationships, skips hidden sheets on auto-selection, skips sparse cover sheets,
 * and preserves physical Excel row numbers.
 */
export function parseXlsxBytes(bytes: Uint8Array, options?: { sheetName?: string }): ParsedTabularDataset {
  let expanded = 0;
  let entries = 0;
  const files = unzipSync(bytes, {
    filter(file) {
      if (++entries > 2048) throw new DatasetTooLarge();
      if (
        !/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/i.test(
          file.name
        )
      ) {
        return false;
      }
      expanded += Math.max(file.size, file.originalSize);
      if (expanded > 16 * 1024 * 1024) throw new DatasetTooLarge();
      return true;
    },
  });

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

  const allSheets = parseWorkbookSheets(files);
  if (allSheets.length === 0) {
    throw new Error("Invalid XLSX workbook: no worksheet XML found under xl/worksheets/.");
  }

  const visibleSheets = allSheets.filter((s) => !s.hidden);
  const selectableSheets = visibleSheets.length > 0 ? visibleSheets : allSheets;
  const sheetNames = selectableSheets.map((s) => s.name);

  let chosenSheet = selectableSheets[0];
  let parsedChosen: { matrix: string[][]; rowNumbers: number[]; maxCols: number } | null = null;

  if (options?.sheetName !== undefined) {
    const requested = visibleSheets.find((s) => s.name === options.sheetName);
    if (!requested) {
      throw new Error(`Worksheet "${options.sheetName}" not found in visible workbook sheets.`);
    }
    chosenSheet = requested;
  } else if (selectableSheets.length > 1) {
    // Auto-select richest visible sheet if Sheet 1 looks like a sparse cover/instructions tab
    const firstParsed = parseWorksheetXml(strFromU8(files[selectableSheets[0].path]), sharedStrings);
    const firstNonEmptyCols = firstParsed.matrix[0]?.filter((c) => !isBlankCell(c)).length ?? 0;
    const looksLikeCover = firstParsed.matrix.length < 3 || firstNonEmptyCols < 3;
    if (looksLikeCover) {
      let bestSheet = selectableSheets[0];
      let bestParsed = firstParsed;
      let bestScore = firstParsed.matrix.length * Math.max(1, firstNonEmptyCols);
      for (let idx = 1; idx < Math.min(selectableSheets.length, 10); idx++) {
        const cand = selectableSheets[idx];
        const candParsed = parseWorksheetXml(strFromU8(files[cand.path]), sharedStrings);
        const candCols = Math.max(
          ...candParsed.matrix.slice(0, 8).map((r) => r.filter((c) => !isBlankCell(c)).length),
          0
        );
        if (candParsed.matrix.length >= 2 && candCols >= 3) {
          const score = candParsed.matrix.length * candCols;
          if (score > bestScore) {
            bestScore = score;
            bestSheet = cand;
            bestParsed = candParsed;
          }
        }
      }
      chosenSheet = bestSheet;
      parsedChosen = bestParsed;
    } else {
      parsedChosen = firstParsed;
    }
  }

  const { matrix, rowNumbers: physicalRowNums, maxCols } =
    parsedChosen ?? parseWorksheetXml(strFromU8(files[chosenSheet.path]), sharedStrings);

  if (matrix.length === 0) {
    return { format: "xlsx", headers: [], rows: [], sheetNames, activeSheet: chosenSheet.name };
  }

  // Conservative preamble skipping on worksheet title banners
  let headerIdx = 0;
  const nonEmptyCount = (cells: string[]) => cells.filter((c) => !isBlankCell(c)).length;
  if (matrix.length >= 3 && nonEmptyCount(matrix[0]) === 1) {
    const scanLimit = Math.min(8, matrix.length - 2);
    for (let k = 1; k <= scanLimit; k++) {
      if (nonEmptyCount(matrix[k]) >= 2) {
        headerIdx = k;
        break;
      }
    }
  }

  const rawHeaderRow = [...matrix[headerIdx]];
  while (rawHeaderRow.length < maxCols) rawHeaderRow.push("");
  while (rawHeaderRow.length > 1 && isBlankCell(rawHeaderRow[rawHeaderRow.length - 1])) {
    const colIdx = rawHeaderRow.length - 1;
    let hasData = false;
    for (let r = headerIdx + 1; r < matrix.length; r++) {
      if (colIdx < matrix[r].length && !isBlankCell(matrix[r][colIdx])) {
        hasData = true;
        break;
      }
    }
    if (hasData) break;
    rawHeaderRow.pop();
  }

  const headers = deduplicateHeaders(rawHeaderRow);
  const rows: Record<string, string>[] = [];
  const outRowNumbers: number[] = [];

  for (let r = headerIdx + 1; r < matrix.length; r++) {
    const obj: Record<string, string> = {};
    let nonEmpty = false;
    for (let c = 0; c < headers.length; c++) {
      const val = matrix[r][c] ?? "";
      if (val.trim() !== "") nonEmpty = true;
      obj[headers[c]] = val;
    }
    if (nonEmpty) {
      rows.push(obj);
      outRowNumbers.push(physicalRowNums[r]);
    }
  }

  return {
    format: "xlsx",
    headers,
    rows,
    rowNumbers: outRowNumbers,
    sheetNames,
    activeSheet: chosenSheet.name,
    headerRowNumber: physicalRowNums[headerIdx],
    skippedPreambleLines: headerIdx,
  };
}

export function parseXlsxBase64(base64Payload: string, options?: { sheetName?: string }): ParsedTabularDataset {
  const cleaned = base64Payload.replace(/^data:[^;]+;base64,/, "").trim();
  const binStr = atob(cleaned);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return parseXlsxBytes(bytes, options);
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
  options?: {
    formatHint?: "auto" | "csv" | "tsv" | "json" | "jsonl" | "xlsx_base64";
    filename?: string;
    sheetName?: string;
    diagnostics?: CsvDiagnostics;
  }
): ParsedTabularDataset {
  const hint = options?.formatHint ?? "auto";
  const lowerName = (options?.filename ?? "").toLowerCase();

  if (hint === "xlsx_base64" || lowerName.endsWith(".xlsx")) {
    return parseXlsxBase64(payload, { sheetName: options?.sheetName });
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
 * OWASP CSV / Spreadsheet Formula-Injection neutralization.
 * Prefixes leading formula triggers (=, +, @, TAB, CR, LF, full-width equivalents,
 * and non-numeric leading -) with a single apostrophe while preserving valid finite negative numbers.
 */
export function neutralizeCsvCell(value: string): string {
  if (!value) return value;
  const first = value[0];
  if (
    first === "=" ||
    first === "+" ||
    first === "@" ||
    first === "\t" ||
    first === "\r" ||
    first === "\n" ||
    first === "\uFF1D" ||
    first === "\uFF0B" ||
    first === "\uFF0D" ||
    first === "\uFF20"
  ) {
    return `'${value}`;
  }
  if (first === "-" && !/^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    return `'${value}`;
  }
  return value;
}

/**
 * RFC-4180 CSV serializer with OWASP formula-injection safety enabled by default.
 */
export function serializeCsv(
  headers: string[],
  rows: Array<Record<string, string | number | boolean | null | undefined>>,
  options?: { neutralizeFormulas?: boolean; skipNeutralizeColumns?: Set<string> }
): string {
  const shouldNeutralize = options?.neutralizeFormulas !== false;
  const skipCols = options?.skipNeutralizeColumns;

  const escapeCell = (
    val: string | number | boolean | null | undefined,
    neutralize: boolean
  ): string => {
    if (val === null || val === undefined) return "";
    let str = String(val);
    if (neutralize && typeof val === "string") {
      str = neutralizeCsvCell(str);
    }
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

  const lines: string[] = [headers.map((h) => escapeCell(h, shouldNeutralize)).join(",")];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const cells = new Array(headers.length);
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      cells[c] = escapeCell(row[h], shouldNeutralize && !(skipCols?.has(h)));
    }
    lines.push(cells.join(","));
  }
  return lines.join("\r\n");
}
