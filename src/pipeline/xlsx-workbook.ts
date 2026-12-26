import { strToU8, zipSync } from "fflate";
import type {
  DriftHealReport,
  PipelineRunResult,
  PipelineSpec,
  WorkspaceAuditEntry,
} from "../types";
import { neutralizeCsvCell } from "./parsers";

export interface AuditWorkbookOptions {
  workspaceId: string;
  filename: string;
  activeSheet?: string;
  revision: number;
  spec: PipelineSpec;
  result: PipelineRunResult;
  driftReport?: DriftHealReport | null;
  auditLog?: WorkspaceAuditEntry[];
  generatedAt?: string;
}

type CellSpec =
  | { type: "text"; value: string; style?: number }
  | { type: "number"; value: number; style?: number }
  | { type: "formula"; formula: string; cached: number; style?: number };

function escapeXml(str: string): string {
  // Strip XML 1.0 invalid control characters and enforce Excel's 32,767-char cell limit
  const cleaned = str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "");
  const bounded = cleaned.length > 32767 ? cleaned.slice(0, 32767) : cleaned;
  return bounded
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toFiniteNumber(val: unknown): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : 0;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function colLetter(colIdx: number): string {
  let n = colIdx + 1;
  let col = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

function safeText(val: unknown): string {
  if (val === null || val === undefined) return "";
  return neutralizeCsvCell(String(val));
}

function renderSheetXml(rows: CellSpec[][], freezeHeader = true): string {
  const xmlRows = rows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const xmlCells = cells
        .map((cell, cIdx) => {
          const ref = `${colLetter(cIdx)}${rowNum}`;
          const styleAttr = cell.style !== undefined ? ` s="${cell.style}"` : "";
          if (cell.type === "number") {
            const num = Number.isFinite(cell.value) ? cell.value : 0;
            return `<c r="${ref}"${styleAttr}><v>${num}</v></c>`;
          }
          if (cell.type === "formula") {
            const cached = Number.isFinite(cell.cached) ? cell.cached : 0;
            return `<c r="${ref}"${styleAttr}><f>${escapeXml(cell.formula)}</f><v>${cached}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${escapeXml(cell.value)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowNum}">${xmlCells}</row>`;
    })
    .join("");

  const sheetViews = freezeHeader
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  ${sheetViews}
  <sheetData>${xmlRows}</sheetData>
</worksheet>`;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="$#,##0.00"/>
    <numFmt numFmtId="165" formatCode="0.0%"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF181C32"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;

const S_DEFAULT = 0;
const S_HEADER = 1;
const S_CURRENCY = 2;
const S_PERCENT = 3;

/**
 * Generates a formula-live, 5-tab Import Readiness & Transformation Audit Workbook (.xlsx)
 * with cached values on every formula cell and fullCalcOnLoad="1".
 */
export function buildImportAuditWorkbookXlsx(opts: AuditWorkbookOptions): Uint8Array {
  const { result, spec, auditLog = [], driftReport } = opts;
  const generatedAt = opts.generatedAt ?? new Date().toISOString();

  // --- Tab 2: Clean_Ready_Import ---
  // Canonical column indices derived programmatically so formulas never rely on hardcoded letters.
  const CLEAN_COLS = [
    "SKU",
    "Action",
    "Title",
    "Option_Variant",
    "Status",
    "Unit_Cost",
    "Retail_Price",
    "Margin_Amount",
    "Margin_Pct",
    "Stock_Qty",
    "Extended_Retail_Value",
    "Weight_Grams",
    "Protected_Fields",
    "Source_Lines",
  ] as const;

  const colIdx = (name: (typeof CLEAN_COLS)[number]) => CLEAN_COLS.indexOf(name);
  const cAction = colLetter(colIdx("Action"));
  const cCost = colLetter(colIdx("Unit_Cost"));
  const cRetail = colLetter(colIdx("Retail_Price"));
  const cMarginAmt = colLetter(colIdx("Margin_Amount"));
  const cMarginPct = colLetter(colIdx("Margin_Pct"));
  const cQty = colLetter(colIdx("Stock_Qty"));
  const cExtVal = colLetter(colIdx("Extended_Retail_Value"));

  const cleanRows: CellSpec[][] = [
    CLEAN_COLS.map((h) => ({ type: "text", value: h, style: S_HEADER })),
  ];

  let totalExtRetailValue = 0;
  let totalStockUnits = 0;

  result.plannedRows.forEach((row, idx) => {
    const excelRow = idx + 2;
    const rec = row.record;
    const title = String(rec.title ?? rec.item_name ?? row.normalizedKey);
    const variant = [rec.option1_value, rec.option2_value].filter(Boolean).join(" / ");
    const costRaw = rec.cost_per_item ?? rec.wholesale_cost;
    const retailRaw = rec.price ?? rec.retail_price;
    const qtyRaw = rec.inventory_qty ?? rec.stock_qty;
    const weightRaw = rec.weight_grams;

    const hasCost = costRaw !== null && costRaw !== undefined && String(costRaw).trim() !== "";
    const cost = hasCost ? toFiniteNumber(costRaw) : 0;
    const retail = toFiniteNumber(retailRaw);
    const qty = toFiniteNumber(qtyRaw);
    const weight = toFiniteNumber(weightRaw);

    const marginAmt = hasCost ? Math.round((retail - cost) * 100) / 100 : 0;
    const marginPct = hasCost && retail > 0 ? Math.round(((retail - cost) / retail) * 10000) / 10000 : 0;
    const extVal = Math.round(retail * qty * 100) / 100;

    totalExtRetailValue += extVal;
    totalStockUnits += qty;

    cleanRows.push([
      { type: "text", value: safeText(row.normalizedKey) },
      { type: "text", value: row.classification },
      { type: "text", value: safeText(title) },
      { type: "text", value: safeText(variant) },
      { type: "text", value: safeText(rec.status ?? "") },
      hasCost ? { type: "number", value: cost, style: S_CURRENCY } : { type: "text", value: "" },
      { type: "number", value: retail, style: S_CURRENCY },
      hasCost
        ? {
            type: "formula",
            formula: `${cRetail}${excelRow}-${cCost}${excelRow}`,
            cached: marginAmt,
            style: S_CURRENCY,
          }
        : { type: "text", value: "" },
      hasCost
        ? {
            type: "formula",
            formula: `IF(AND(ISNUMBER(${cCost}${excelRow}),${cRetail}${excelRow}>0),(${cRetail}${excelRow}-${cCost}${excelRow})/${cRetail}${excelRow},0)`,
            cached: marginPct,
            style: S_PERCENT,
          }
        : { type: "text", value: "" },
      { type: "number", value: qty },
      {
        type: "formula",
        formula: `${cRetail}${excelRow}*${cQty}${excelRow}`,
        cached: extVal,
        style: S_CURRENCY,
      },
      { type: "number", value: weight },
      { type: "text", value: safeText(row.protectedFieldsPreserved.join("; ")) },
      { type: "text", value: safeText(row.sourceRowNumbers.join("+")) },
    ]);
  });

  const cleanEndRow = Math.max(2, result.plannedRows.length + 1);
  const hasCleanData = result.plannedRows.length > 0;

  // --- Tab 3: Quarantined_Exceptions ---
  const rawHeaderSet = new Set<string>();
  for (const q of result.quarantinedRows) {
    for (const k of Object.keys(q.rawRow)) rawHeaderSet.add(k);
  }
  const reservedQ = ["Source_Line", "SKU", "Error_Codes", "Validation_Errors"];
  const usedQ = new Set<string>(reservedQ);
  const rawQCols: Array<{ rawKey: string; outKey: string }> = [];
  for (const rawKey of rawHeaderSet) {
    let outKey = rawKey;
    if (usedQ.has(outKey)) {
      let cand = `raw_${rawKey}`;
      let n = 2;
      while (usedQ.has(cand)) cand = `raw_${rawKey}_${n++}`;
      outKey = cand;
    }
    usedQ.add(outKey);
    rawQCols.push({ rawKey, outKey });
  }

  const quarantineRows: CellSpec[][] = [
    [...reservedQ, ...rawQCols.map((c) => safeText(c.outKey))].map((h) => ({
      type: "text",
      value: h,
      style: S_HEADER,
    })),
  ];

  for (const q of result.quarantinedRows) {
    quarantineRows.push([
      { type: "number", value: q.sourceRowNumber },
      { type: "text", value: safeText(q.normalizedKey ?? "") },
      { type: "text", value: safeText(q.errors.map((e) => e.code).join("; ")) },
      { type: "text", value: safeText(q.errors.map((e) => `[${e.field}] ${e.message}`).join(" | ")) },
      ...rawQCols.map(({ rawKey }) => ({ type: "text" as const, value: safeText(q.rawRow[rawKey] ?? "") })),
    ]);
  }
  const qEndRow = Math.max(2, result.quarantinedRows.length + 1);
  const hasQuarantineData = result.quarantinedRows.length > 0;

  // --- Tab 4: Field_Diffs_Audit ---
  const diffRows: CellSpec[][] = [
    ["SKU", "Action", "Field", "Before", "After", "Protected_Preserved"].map((h) => ({
      type: "text",
      value: h,
      style: S_HEADER,
    })),
  ];
  for (const row of result.plannedRows) {
    if (row.fieldDiffs.length === 0 && row.protectedFieldsPreserved.length === 0) continue;
    if (row.fieldDiffs.length === 0) {
      diffRows.push([
        { type: "text", value: safeText(row.normalizedKey) },
        { type: "text", value: row.classification },
        { type: "text", value: "(protected only)" },
        { type: "text", value: "" },
        { type: "text", value: "" },
        { type: "text", value: safeText(row.protectedFieldsPreserved.join("; ")) },
      ]);
      continue;
    }
    for (const d of row.fieldDiffs) {
      diffRows.push([
        { type: "text", value: safeText(row.normalizedKey) },
        { type: "text", value: row.classification },
        { type: "text", value: safeText(d.field) },
        { type: "text", value: safeText(d.before ?? "") },
        { type: "text", value: safeText(d.after ?? "") },
        { type: "text", value: safeText(row.protectedFieldsPreserved.join("; ")) },
      ]);
    }
  }

  // --- Tab 5: Rule_Audit_Log ---
  const ruleRows: CellSpec[][] = [
    ["Section", "Revision", "Target_Or_Action", "Detail", "Timestamp"].map((h) => ({
      type: "text",
      value: h,
      style: S_HEADER,
    })),
  ];
  for (const m of spec.fieldMappings) {
    ruleRows.push([
      { type: "text", value: "Column Mapping" },
      { type: "number", value: opts.revision },
      { type: "text", value: safeText(m.targetField) },
      {
        type: "text",
        value: safeText(
          `${m.sourceColumns.join(", ") || "(default)"} -> transforms: ${m.transforms.map((t) => t.kind).join(", ") || "none"}`
        ),
      },
      { type: "text", value: generatedAt },
    ]);
  }
  if (driftReport && driftReport.remappedColumns.length > 0) {
    for (const r of driftReport.remappedColumns) {
      ruleRows.push([
        { type: "text", value: "Schema Drift Remap" },
        { type: "number", value: opts.revision },
        { type: "text", value: safeText(`${r.oldHeader} -> ${r.newHeader}`) },
        { type: "text", value: safeText(`${Math.round(r.confidence * 100)}% confidence — ${r.reason}`) },
        { type: "text", value: generatedAt },
      ]);
    }
  }
  for (const entry of auditLog) {
    ruleRows.push([
      { type: "text", value: `Mutation (${entry.actor})` },
      { type: "number", value: entry.revision },
      { type: "text", value: safeText(entry.actionType) },
      {
        type: "text",
        value: safeText(
          `${entry.summary} [Blocked: ${entry.before.quarantinedErrorCount} -> ${entry.after.quarantinedErrorCount}, Ready: ${entry.before.readyToImportCount} -> ${entry.after.readyToImportCount}]`
        ),
      },
      { type: "text", value: entry.createdAt },
    ]);
  }

  // --- Tab 1: Executive_Summary (Live formulas referencing Tabs 2 & 3) ---
  const s = result.summary;
  const readyActionable = s.createCount + s.updateCount;
  const totalUniqueAndBlocked = result.plannedRows.length + result.quarantinedRows.length;
  const readinessRatio =
    totalUniqueAndBlocked > 0
      ? Math.round((result.plannedRows.length / totalUniqueAndBlocked) * 10000) / 10000
      : 1;

  const summaryRows: CellSpec[][] = [
    [
      { type: "text", value: "ClearSync Import Readiness & Audit Workbook", style: S_HEADER },
      { type: "text", value: "Value", style: S_HEADER },
      { type: "text", value: "Notes", style: S_HEADER },
    ],
    [{ type: "text", value: "Source File" }, { type: "text", value: safeText(opts.filename) }, { type: "text", value: opts.activeSheet ? `Worksheet: ${safeText(opts.activeSheet)}` : "Single-sheet / delimited feed" }],
    [{ type: "text", value: "Target Platform" }, { type: "text", value: result.targetPlatform === "shopify" ? "Shopify Products & Variants" : "monday.com Ops & Inventory Board" }, { type: "text", value: safeText(spec.name) }],
    [{ type: "text", value: "Workspace Revision" }, { type: "number", value: opts.revision }, { type: "text", value: `Generated ${generatedAt}` }],
    [{ type: "text", value: "Total Source Rows" }, { type: "number", value: s.totalInputRows }, { type: "text", value: `Duplicates merged: ${s.duplicatesMergedCount}; Filtered/skipped: ${s.skippedByFilterCount}` }],
    [
      { type: "text", value: "New Items (CREATE)" },
      hasCleanData
        ? { type: "formula", formula: `COUNTIF(Clean_Ready_Import!${cAction}2:${cAction}${cleanEndRow},"CREATE")`, cached: s.createCount }
        : { type: "number", value: 0 },
      { type: "text", value: "Will be created in target system" },
    ],
    [
      { type: "text", value: "Updated Items (UPDATE)" },
      hasCleanData
        ? { type: "formula", formula: `COUNTIF(Clean_Ready_Import!${cAction}2:${cAction}${cleanEndRow},"UPDATE")`, cached: s.updateCount }
        : { type: "number", value: 0 },
      { type: "text", value: `${s.protectedFieldsPreservedCount} records preserved protected manual copy` },
    ],
    [
      { type: "text", value: "Actionable Ready-to-Import (CREATE + UPDATE)" },
      { type: "formula", formula: "B6+B7", cached: readyActionable },
      { type: "text", value: "Records requiring write calls" },
    ],
    [
      { type: "text", value: "Unchanged Skipped (UNCHANGED)" },
      hasCleanData
        ? { type: "formula", formula: `COUNTIF(Clean_Ready_Import!${cAction}2:${cAction}${cleanEndRow},"UNCHANGED")`, cached: s.unchangedCount }
        : { type: "number", value: 0 },
      { type: "text", value: `${s.apiCallsSavedCount} redundant API calls avoided` },
    ],
    [
      { type: "text", value: "Archive Missing (ARCHIVE_MISSING)" },
      hasCleanData
        ? { type: "formula", formula: `COUNTIF(Clean_Ready_Import!${cAction}2:${cAction}${cleanEndRow},"ARCHIVE_MISSING")`, cached: s.archiveMissingCount }
        : { type: "number", value: 0 },
      { type: "text", value: "Existing items absent from incoming feed" },
    ],
    [
      { type: "text", value: "Blocked / Quarantined Rows" },
      hasQuarantineData
        ? { type: "formula", formula: `COUNTA(Quarantined_Exceptions!A2:A${qEndRow})`, cached: s.quarantinedErrorCount }
        : { type: "number", value: 0 },
      { type: "text", value: "Held back with line number & reason in Quarantined_Exceptions tab" },
    ],
    [
      { type: "text", value: "Catalog Readiness %" },
      {
        type: "formula",
        formula: "IF((B6+B7+B9+B10+B11)>0,(B6+B7+B9+B10)/(B6+B7+B9+B10+B11),1)",
        cached: readinessRatio,
        style: S_PERCENT,
      },
      { type: "text", value: "Valid planned rows divided by (valid + blocked) rows" },
    ],
    [
      { type: "text", value: "Total Planned Inventory Units" },
      hasCleanData
        ? { type: "formula", formula: `SUM(Clean_Ready_Import!${cQty}2:${cQty}${cleanEndRow})`, cached: totalStockUnits }
        : { type: "number", value: 0 },
      { type: "text", value: "Sum of normalized stock quantities" },
    ],
    [
      { type: "text", value: "Total Extended Retail Value" },
      hasCleanData
        ? {
            type: "formula",
            formula: `SUM(Clean_Ready_Import!${cExtVal}2:${cExtVal}${cleanEndRow})`,
            cached: Math.round(totalExtRetailValue * 100) / 100,
            style: S_CURRENCY,
          }
        : { type: "number", value: 0, style: S_CURRENCY },
      { type: "text", value: "Retail price x Stock qty across planned rows (reference FX applied when converted)" },
    ],
  ];

  // Ensure cMarginAmt & cMarginPct are referenced cleanly (already used in Clean_Ready_Import formulas)
  void cMarginAmt;
  void cMarginPct;

  const sheets = [
    { name: "Executive_Summary", xml: renderSheetXml(summaryRows, true) },
    { name: "Clean_Ready_Import", xml: renderSheetXml(cleanRows, true) },
    { name: "Quarantined_Exceptions", xml: renderSheetXml(quarantineRows, true) },
    { name: "Field_Diffs_Audit", xml: renderSheetXml(diffRows, true) },
    { name: "Rule_Audit_Log", xml: renderSheetXml(ruleRows, true) },
  ];

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("\n  ")}
</Types>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets
      .map(
        (sh, i) =>
          `<sheet name="${escapeXml(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
      )
      .join("\n    ")}
  </sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    )
    .join("\n  ")}
  <Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const zipEntries: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8(rootRels),
    "xl/workbook.xml": strToU8(workbookXml),
    "xl/_rels/workbook.xml.rels": strToU8(wbRels),
    "xl/styles.xml": strToU8(STYLES_XML),
  };
  sheets.forEach((sh, i) => {
    zipEntries[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sh.xml);
  });

  return zipSync(zipEntries);
}
