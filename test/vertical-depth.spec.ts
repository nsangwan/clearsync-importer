import { env, SELF } from "cloudflare:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { compileDeterministicBaselineSpec } from "../src/ai/compiler";
import { runDeterministicPipeline } from "../src/pipeline/engine";
import { exportCleanNormalizedCsv, exportQuarantineCsv, exportShopifyProductCsv } from "../src/pipeline/exporters";
import { neutralizeCsvCell, parseTabularInput, parseXlsxBytes } from "../src/pipeline/parsers";
import { parseIntegerValue, parseMoneyValue } from "../src/pipeline/transforms";
import { buildImportAuditWorkbookXlsx } from "../src/pipeline/xlsx-workbook";
import { buildPreImportSignOffHtml } from "../src/pipeline/signoff-report";

function buildMultiTabXlsxBytes(): Uint8Array {
  const coverSheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Supplier Price List Instructions</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>See Wholesale_Catalog tab for SKUs</t></is></c></row>
  </sheetData>
</worksheet>`;

  const hiddenSheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Secret_SKU</t></is></c><c r="B1" t="inlineStr"><is><t>Title</t></is></c><c r="C1" t="inlineStr"><is><t>Price</t></is></c><c r="D1" t="inlineStr"><is><t>Stock</t></is></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>HID-1</t></is></c><c r="B2" t="inlineStr"><is><t>Hidden Row</t></is></c><c r="C2"><v>10</v></c><c r="D2"><v>5</v></c></row>
  </sheetData>
</worksheet>`;

  // Note: Row 1 is a single-cell title banner; headers on row 3; sparse rows at 5 and 8!
  const catalogSheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>Nordic Apparel Wholesale Catalog Q4</t></is></c></row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>SKU</t></is></c>
      <c r="B3" t="inlineStr"><is><t>Title</t></is></c>
      <c r="C3" t="inlineStr"><is><t>Price</t></is></c>
      <c r="D3" t="inlineStr"><is><t>Stock</t></is></c>
    </row>
    <row r="5">
      <c r="A5" t="inlineStr"><is><t>ND-100</t></is></c>
      <c r="B5" t="inlineStr"><is><t>Wool Beanie</t></is></c>
      <c r="C5"><v>24.5</v></c>
      <c r="D5"><v>12</v></c>
    </row>
    <row r="8">
      <c r="A8" t="inlineStr"><is><t>ND-101</t></is></c>
      <c r="B8" t="inlineStr"><is><t>Cashmere Scarf</t></is></c>
      <c r="C8" t="inlineStr"><is><t>TBD_PRICE</t></is></c>
      <c r="D8"><v>4</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Instructions" sheetId="1" r:id="rId1"/>
    <sheet name="InternalLookup" sheetId="2" state="hidden" r:id="rId2"/>
    <sheet name="Wholesale_Catalog" sheetId="3" r:id="rId3"/>
  </sheets>
</workbook>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
</Relationships>`;

  return zipSync({
    "xl/workbook.xml": strToU8(workbookXml),
    "xl/_rels/workbook.xml.rels": strToU8(wbRels),
    "xl/worksheets/sheet1.xml": strToU8(coverSheet),
    "xl/worksheets/sheet2.xml": strToU8(hiddenSheet),
    "xl/worksheets/sheet3.xml": strToU8(catalogSheet),
  });
}

describe("Pillar 1 — Messy Real-World Data Hardening", () => {
  it("auto-selects the visible catalog sheet over cover & hidden tabs and preserves physical Excel row numbers", () => {
    const parsed = parseXlsxBytes(buildMultiTabXlsxBytes());
    expect(parsed.activeSheet).toBe("Wholesale_Catalog");
    expect(parsed.sheetNames).toEqual(["Instructions", "Wholesale_Catalog"]);
    expect(parsed.headers).toEqual(["SKU", "Title", "Price", "Stock"]);
    expect(parsed.headerRowNumber).toBe(3);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rowNumbers).toEqual([5, 8]);

    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const run = runDeterministicPipeline(parsed.rows, spec, [], { rowNumbers: parsed.rowNumbers });
    expect(run.summary.createCount).toBe(1);
    expect(run.summary.quarantinedErrorCount).toBe(1);
    // Physical Excel row number 8 is preserved instead of shifted to 3!
    expect(run.quarantinedRows[0].sourceRowNumber).toBe(8);
  });

  it("handles Excel sep=; directives, preamble banners, pipe delimiters, and physical line provenance", () => {
    const euroCsv = [
      "\uFEFFsep=;",
      "Atelier Nord Wholesale Export Q4",
      "",
      "SKU;Title;Price;Stock;;",
      "SKU-1;Linen Shirt;€ 42,50;10;;",
      "",
      "SKU-2;Broken Coat;NOT_A_PRICE;5;;",
    ].join("\r\n");

    const parsed = parseTabularInput(euroCsv);
    expect(parsed.format).toBe("semicolon_csv");
    expect(parsed.headers).toEqual(["SKU", "Title", "Price", "Stock"]);
    expect(parsed.headerRowNumber).toBe(4);
    expect(parsed.rowNumbers).toEqual([5, 7]);
    expect(parsed.rows).toHaveLength(2);

    const pipeCsv = "SKU|Title|Price|Stock\nP-1|Steel Bolt|$12.50|40\nP-2|Brass Nut|$3.25|100";
    const parsedPipe = parseTabularInput(pipeCsv);
    expect(parsedPipe.format).toBe("pipe_csv");
    expect(parsedPipe.headers).toEqual(["SKU", "Title", "Price", "Stock"]);
    expect(parsedPipe.rows).toHaveLength(2);
  });

  it("neutralizes OWASP CSV formula injection while preserving valid negative numbers and lossless Shopify SKUs", () => {
    expect(neutralizeCsvCell("=HYPERLINK(\"http://evil\",\"click\")")).toBe("'=HYPERLINK(\"http://evil\",\"click\")");
    expect(neutralizeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(neutralizeCsvCell("@SUM(1+1)")).toBe("'@SUM(1+1)");
    expect(neutralizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(neutralizeCsvCell("＝1+1")).toBe("'＝1+1");
    expect(neutralizeCsvCell("-cmd|calc")).toBe("'-cmd|calc");
    expect(neutralizeCsvCell("-14")).toBe("-14");
    expect(neutralizeCsvCell("-24.50")).toBe("-24.50");

    const csv = 'SKU,Title,Price,Stock,Description\nSKU-01,"=cmd|calc",29.99,5,"@evil_note"';
    const parsed = parseTabularInput(csv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const run = runDeterministicPipeline(parsed.rows, spec);

    const shopifyCsv = exportShopifyProductCsv(run);
    expect(shopifyCsv).toContain("'=cmd|calc");
    expect(shopifyCsv).toContain("'@evil_note");
    expect(shopifyCsv).toContain(",SKU01,"); // SKU remains lossless

    const cleanCsv = exportCleanNormalizedCsv(run);
    expect(cleanCsv).toContain("'=cmd|calc");
  });

  it("disambiguates colliding quarantine headers even when both reserved and raw_ columns exist", () => {
    const csv = "SKU,Title,Price,Stock,source_csv_line,raw_source_csv_line\n,Missing Key,19.99,4,foo,bar";
    const parsed = parseTabularInput(csv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const run = runDeterministicPipeline(parsed.rows, spec);
    const qCsv = exportQuarantineCsv(run);
    const headerLine = qCsv.split("\r\n")[0];
    expect(headerLine).toContain("source_csv_line,normalized_sku,error_codes,validation_errors");
    expect(headerLine).toContain("raw_source_csv_line");
    expect(headerLine).toContain("raw_raw_source_csv_line");
    expect(qCsv).toContain("2,,"); // Real source_csv_line metadata preserved (not overwritten by "foo")
  });

  it("supports CHF/JPY currency conversion and avoids thousand-fold ambiguity on 1.000", () => {
    expect(parseMoneyValue("CHF 100.00", { targetCurrency: "USD" })).toBe(113);
    expect(parseMoneyValue("¥10,000", { targetCurrency: "USD" })).toBe(65);
    expect(parseMoneyValue("$10.00", { targetCurrency: "JPY" })).toBe(1538);
    expect(parseIntegerValue("1.000")).toBe(1);
    expect(parseIntegerValue("1.250.000 pcs")).toBe(1250000);
  });

  it("applies rowOverrides (patch & safe skip without triggering unintended ARCHIVE_MISSING)", () => {
    const csv = "SKU,Title,Price,Stock\nSKU-1,Hat,20.00,10\nSKU-2,Scarf,BAD_PRICE,5";
    const parsed = parseTabularInput(csv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const snapshot = [
      { sku: "SKU1", handle: "hat", title: "Hat", price: 20, inventory_qty: 10, status: "active" },
      { sku: "SKU2", handle: "scarf", title: "Scarf", price: 30, inventory_qty: 5, status: "active" },
    ];

    // Patching line 3 fixes SKU-2 cleanly
    const patched = runDeterministicPipeline(parsed.rows, spec, snapshot, {
      rowNumbers: parsed.rowNumbers,
      rowOverrides: { 3: { sourceRowNumber: 3, action: "patch", cells: { Price: "35.00" } } },
    });
    expect(patched.summary.quarantinedErrorCount).toBe(0);
    expect(patched.summary.updateCount).toBe(1);

    // Skipping line 3 excludes SKU-2 WITHOUT archiving SKU-2 from snapshot!
    const skipped = runDeterministicPipeline(parsed.rows, spec, snapshot, {
      rowNumbers: parsed.rowNumbers,
      rowOverrides: { 3: { sourceRowNumber: 3, action: "skip", reason: "Hold for supplier check" } },
    });
    expect(skipped.summary.quarantinedErrorCount).toBe(0);
    expect(skipped.summary.skippedByFilterCount).toBe(1);
    expect(skipped.summary.archiveMissingCount).toBe(0);
  });
});

describe("Pillar 2 & 3 — Durable Workspace Auth, Revision Safety, Agent Route & Deliverables", () => {
  it("enforces capability token auth, expectedRevision 409 guards, live mutation recalculation, clearMessages, and deliverables", async () => {
    const wsId = `ws_vd_${crypto.randomUUID().slice(0, 12)}`;
    const csv = [
      "SKU,Title,Price,Stock",
      "VD-100,Merino Sweater,89.99,15",
      "VD-101,Broken Jacket,TBD_CALL,4",
    ].join("\n");

    // 1. Load dataset -> issues 64-hex capability token & revision 1
    const loadRes = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Workspace-Id": wsId },
      body: JSON.stringify({ workspaceId: wsId, rawInput: csv, filename: "vendor-q4.csv", targetPlatform: "shopify" }),
    });
    expect(loadRes.status).toBe(200);
    const loaded = (await loadRes.json()) as {
      workspaceToken: string;
      revision: number;
      counts: { readyToImportCount: number; quarantinedErrorCount: number };
    };
    expect(loaded.workspaceToken).toMatch(/^[a-f0-9]{64}$/);
    expect(loaded.revision).toBe(1);
    expect(loaded.counts.readyToImportCount).toBe(1);
    expect(loaded.counts.quarantinedErrorCount).toBe(1);

    // 2. Unauthorized requests without token -> 401 on BOTH workspace REST and /agents/import-engineer/*
    const unauthState = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/state`);
    expect(unauthState.status).toBe(401);

    const unauthAgent = await SELF.fetch(`https://clearsync.pistacks.com/agents/import-engineer/${wsId}/get-messages`);
    expect(unauthAgent.status).toBe(401);

    // Authorized /agents/import-engineer/:id/get-messages succeeds (confirms routeAgentRequest binding match)
    const authAgent = await SELF.fetch(
      `https://clearsync.pistacks.com/agents/import-engineer/${wsId}/get-messages?token=${loaded.workspaceToken}`
    );
    expect(authAgent.status).toBe(200);

    // 3. Stale expectedRevision -> 409 Conflict
    const staleRes = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/mutate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Workspace-Id": wsId,
        "X-Workspace-Token": loaded.workspaceToken,
      },
      body: JSON.stringify({
        workspaceId: wsId,
        expectedRevision: 99,
        mutation: { kind: "patch_quarantined_row", sourceRowNumber: 3, cells: { Price: "129.99" } },
      }),
    });
    expect(staleRes.status).toBe(409);

    // 4. Valid mutation patches quarantined line 3 -> Blocked drops 1 -> 0, Ready increases 1 -> 2, revision 1 -> 2
    const mutateRes = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/mutate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Workspace-Id": wsId,
        "X-Workspace-Token": loaded.workspaceToken,
      },
      body: JSON.stringify({
        workspaceId: wsId,
        expectedRevision: 1,
        mutation: { kind: "patch_quarantined_row", sourceRowNumber: 3, cells: { Price: "129.99" } },
      }),
    });
    expect(mutateRes.status).toBe(200);
    const mutated = (await mutateRes.json()) as {
      revision: number;
      counts: { readyToImportCount: number; quarantinedErrorCount: number };
      auditLog: Array<{ actionType: string }>;
    };
    expect(mutated.revision).toBe(2);
    expect(mutated.counts.quarantinedErrorCount).toBe(0);
    expect(mutated.counts.readyToImportCount).toBe(2);
    expect(mutated.auditLog[0].actionType).toBe("patch_quarantined_row");

    // 5. Pillar 3 Deliverable 1: Formula-live multi-tab .xlsx workbook with cached values & fullCalcOnLoad="1"
    const xlsxRes = await SELF.fetch(
      `https://clearsync.pistacks.com/api/v1/workspace/${wsId}/deliverables/audit-xlsx`,
      { headers: { "X-Workspace-Id": wsId, "X-Workspace-Token": loaded.workspaceToken } }
    );
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers.get("Content-Type")).toContain("spreadsheetml.sheet");
    const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
    const unzipped = unzipSync(xlsxBytes);
    const wbXml = strFromU8(unzipped["xl/workbook.xml"]);
    expect(wbXml).toContain('fullCalcOnLoad="1"');
    expect(wbXml).toContain("Executive_Summary");
    expect(wbXml).toContain("Clean_Ready_Import");
    expect(wbXml).toContain("Quarantined_Exceptions");
    expect(wbXml).toContain("Field_Diffs_Audit");
    expect(wbXml).toContain("Rule_Audit_Log");
    const summaryXml = strFromU8(unzipped["xl/worksheets/sheet1.xml"]);
    expect(summaryXml).toContain("<f>COUNTIF(Clean_Ready_Import!");
    expect(summaryXml).toContain("<v>2</v>");
    const cleanXml = strFromU8(unzipped["xl/worksheets/sheet2.xml"]);
    expect(cleanXml).toContain("<f>");
    expect(cleanXml).toContain("<v>");

    // 6. Pillar 3 Deliverable 2: Printable Pre-Import Sign-Off Report .html with strict CSP
    const htmlRes = await SELF.fetch(
      `https://clearsync.pistacks.com/api/v1/workspace/${wsId}/deliverables/signoff-html`,
      { headers: { "X-Workspace-Id": wsId, "X-Workspace-Token": loaded.workspaceToken } }
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'"
    );
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain("READY FOR IMPORT");
    expect(htmlText).toContain('http-equiv="Content-Security-Policy"');
    expect(htmlText).not.toContain("<script");

    // 7. Clear workspace requires matching expectedRevision and calls clearMessages() without destroy()
    const clearRes = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/clear`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Workspace-Id": wsId,
        "X-Workspace-Token": loaded.workspaceToken,
      },
      body: JSON.stringify({ workspaceId: wsId, expectedRevision: 2 }),
    });
    expect(clearRes.status).toBe(200);

    const stateAfterClear = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/state`, {
      headers: { "X-Workspace-Id": wsId, "X-Workspace-Token": loaded.workspaceToken },
    });
    expect(stateAfterClear.status).toBe(200);
    const clearedJson = (await stateAfterClear.json()) as { empty?: boolean; revision: number };
    expect(clearedJson.empty).toBe(true);
    expect(clearedJson.revision).toBe(3);
  });

  it("deduplicates billing row debits atomically in SyncProfileDO when idempotencyKey matches", async () => {
    const wsId = `ws_idem_${crypto.randomUUID().slice(0, 12)}`;
    const stub = env.SYNC_PROFILES.getByName(wsId);
    const key = "idem-dataset-sheet1-full";

    expect(await stub.consumeRows(wsId, 500, false, key)).toBe(true);
    expect(await stub.consumeRows(wsId, 500, false, key)).toBe(true);
    const ent = await stub.getEntitlement(wsId);
    expect(ent.rowsSyncedThisMonth).toBe(500); // Charged once, not 1000!
  });

  it("never consumes billing rows on unauthenticated or stale-revision loads and rejects oversized drift metadata atomically", async () => {
    const wsId = `ws_sec_${crypto.randomUUID().slice(0, 12)}`;
    const csv1 = "SKU,Title,Price,Stock\nSEC-1,Widget,15.00,10";
    const csv2 = "SKU,Title,Price,Stock\nSEC-2,Gadget,25.00,20\nSEC-3,Bolt,5.00,30";

    const r1 = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Workspace-Id": wsId },
      body: JSON.stringify({ workspaceId: wsId, rawInput: csv1, filename: "one.csv", targetPlatform: "shopify" }),
    });
    expect(r1.status).toBe(200);
    const d1 = (await r1.json()) as { workspaceToken: string; revision: number };
    const entAfter1 = await env.SYNC_PROFILES.getByName(wsId).getEntitlement(wsId);
    expect(entAfter1.rowsSyncedThisMonth).toBe(1);

    // Unauthenticated replacement -> 401 and ZERO billing increase
    const rUnauth = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Workspace-Id": wsId },
      body: JSON.stringify({ workspaceId: wsId, rawInput: csv2, filename: "two.csv", targetPlatform: "shopify" }),
    });
    expect(rUnauth.status).toBe(401);
    expect((await env.SYNC_PROFILES.getByName(wsId).getEntitlement(wsId)).rowsSyncedThisMonth).toBe(1);

    // Stale revision replacement -> 409 and ZERO billing increase
    const rStale = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/load`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Workspace-Id": wsId,
        "X-Workspace-Token": d1.workspaceToken,
      },
      body: JSON.stringify({
        workspaceId: wsId,
        expectedRevision: 99,
        rawInput: csv2,
        filename: "two.csv",
        targetPlatform: "shopify",
      }),
    });
    expect(rStale.status).toBe(409);
    expect((await env.SYNC_PROFILES.getByName(wsId).getEntitlement(wsId)).rowsSyncedThisMonth).toBe(1);

    // Oversized drift metadata rejected cleanly without corrupting previous dataset
    const rOversized = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/load`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Workspace-Id": wsId,
        "X-Workspace-Token": d1.workspaceToken,
      },
      body: JSON.stringify({
        workspaceId: wsId,
        expectedRevision: 1,
        rawInput: csv2,
        filename: "two.csv",
        targetPlatform: "shopify",
        driftReport: { blob: "x".repeat(300_000) },
      }),
    });
    expect(rOversized.status).toBe(400);
    const stateCheck = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/state`, {
      headers: { "X-Workspace-Id": wsId, "X-Workspace-Token": d1.workspaceToken },
    });
    const stateJson = (await stateCheck.json()) as { filename: string; revision: number };
    expect(stateJson.filename).toBe("one.csv");
    expect(stateJson.revision).toBe(1);
  });

  it("blocks paid deliverables with 402 on >500-row free-tier loads without Clean-Pack", async () => {
    const wsId = `ws_cap_${crypto.randomUUID().slice(0, 12)}`;
    const lines = ["SKU,Title,Price,Stock"];
    for (let i = 1; i <= 501; i++) {
      lines.push(`CAP-${i},Item ${i},19.99,10`);
    }
    const loadRes = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Workspace-Id": wsId },
      body: JSON.stringify({ workspaceId: wsId, rawInput: lines.join("\n"), filename: "big.csv", targetPlatform: "shopify" }),
    });
    expect(loadRes.status).toBe(200);
    const loaded = (await loadRes.json()) as { workspaceToken: string; authorizedFull: boolean };
    expect(loaded.authorizedFull).toBe(false);

    const dlRes = await SELF.fetch(`https://clearsync.pistacks.com/api/v1/workspace/${wsId}/deliverables/clean-csv`, {
      headers: { "X-Workspace-Id": wsId, "X-Workspace-Token": loaded.workspaceToken },
    });
    expect(dlRes.status).toBe(402);
  });

  it("neutralizes formula-prefixed SKUs in both Shopify and Clean CSV exports", () => {
    const csv = "SKU,Title,Price,Stock\n=1+1,Sneaky Item,19.99,5";
    const parsed = parseTabularInput(csv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec.keyNormalization = { stripHyphens: false, stripSpaces: false, stripLeadingZeros: false, caseFold: "none" };
    spec.fieldMappings.find((m) => m.targetField === "sku")!.transforms = [];
    const run = runDeterministicPipeline(parsed.rows, spec);
    expect(exportShopifyProductCsv(run)).toContain("'=1+1");
    expect(exportCleanNormalizedCsv(run)).toContain("'=1+1");
  });

  it("emits an explicit warning when a native Shopify CSV has blank Variant SKU and falls back to Handle", () => {
    const csv = [
      "Handle,Title,Option1 Name,Option1 Value,Variant SKU,Variant Price,Variant Inventory Qty",
      "classic-varsity-top,Classic Varsity Top,Size,Small,,60,1",
      "classic-varsity-top,,,Medium,,60,1",
      "classic-varsity-top,,,Large,,60,1",
    ].join("\n");
    const parsed = parseTabularInput(csv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const run = runDeterministicPipeline(parsed.rows, spec);
    expect(run.warnings?.some((w) => w.includes("Variant SKU is blank"))).toBe(true);
    expect(run.summary.quarantinedErrorCount).toBe(2);
  });

  it("leaves cost and margin blank in audit workbook when source cost is missing (never fabricating 100% margin)", () => {
    const csv = "SKU,Title,Price,Stock\nM-1,Ocean Shirt,50.00,1";
    const parsed = parseTabularInput(csv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const result = runDeterministicPipeline(parsed.rows, spec);
    const wb = buildImportAuditWorkbookXlsx({
      workspaceId: "ws_nocost",
      filename: "nocost.csv",
      revision: 1,
      spec,
      result,
    });
    const cleanXml = strFromU8(unzipSync(wb)["xl/worksheets/sheet2.xml"]);
    // F2 (Unit_Cost), H2 (Margin_Amount), I2 (Margin_Pct) should be blank inlineStr, NOT <v>1</v> (100% margin)
    expect(cleanXml).toContain('<c r="F2" t="inlineStr"><is><t></t></is></c>');
    expect(cleanXml).toContain('<c r="H2" t="inlineStr"><is><t></t></is></c>');
    expect(cleanXml).toContain('<c r="I2" t="inlineStr"><is><t></t></is></c>');
  });

  it("escapes XSS payloads in standalone sign-off HTML and workbook text cells", () => {
    const csv = 'SKU,Title,Price,Stock\nSKU-XSS,"<script>alert(1)</script>",19.99,3';
    const parsed = parseTabularInput(csv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const result = runDeterministicPipeline(parsed.rows, spec);

    const html = buildPreImportSignOffHtml({
      workspaceId: "ws_xss_test",
      filename: '"><img src=x onerror=alert(1)>.csv',
      revision: 1,
      spec,
      result,
    });
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("<img src=x");

    const wb = buildImportAuditWorkbookXlsx({
      workspaceId: "ws_xss_test",
      filename: "xss.csv",
      revision: 1,
      spec,
      result,
    });
    const unzipped = unzipSync(wb);
    const cleanXml = strFromU8(unzipped["xl/worksheets/sheet2.xml"]);
    expect(cleanXml).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});
