import { describe, expect, it } from "vitest";
import { compileDeterministicBaselineSpec, compilePipelineSpec } from "../src/ai/compiler";
import { healSchemaDrift } from "../src/ai/drift-healer";
import { runDeterministicPipeline } from "../src/pipeline/engine";
import { normalizeTabularRowsArray, parseTabularInput } from "../src/pipeline/parsers";

describe("Primary key source selection", () => {
  it.each([
    "id", "part_number", "variant_sku", "order_id", "email", "item_id", "product_id",
    "customer_id", "handle", "code", "upc", "ean", "Product ID", "partNumber",
  ])("maps %s to the exporter key on both platforms", (header) => {
    const rows = [{ [header]: "001", Title: "Cap" }, { [header]: "002", Title: "Hat" }];
    for (const platform of ["shopify", "monday"] as const) {
      const spec = compileDeterministicBaselineSpec(Object.keys(rows[0]), rows, platform);
      expect(spec.fieldMappings.find(m => m.targetField === spec.primaryKeyField)?.sourceColumns).toEqual([header]);
      expect(runDeterministicPipeline(rows, spec).summary).toMatchObject({
        createCount: 2, quarantinedErrorCount: 0,
      });
    }
  });

  it("skips an entirely empty candidate but never fills blank cells from another column", () => {
    const rows = [
      { SKU: " ", id: "101", email: "a@example.org" },
      { SKU: "", id: "", email: "b@example.org" },
    ];
    const spec = compileDeterministicBaselineSpec(Object.keys(rows[0]), rows, "shopify");
    const result = runDeterministicPipeline(rows, { ...spec, strictMode: true });
    expect(result.summary.createCount).toBe(1);
    expect(result.quarantinedRows).toMatchObject([{
      sourceRowNumber: 3, errors: expect.arrayContaining([expect.objectContaining({
        code: "MISSING_PRIMARY_KEY", message: expect.stringContaining('column "id"'),
      })]),
    }]);
  });

  it("does not treat incidental substrings or unique values as IDs", () => {
    const rows = [{ paid: "yes", postal_code: "90210", Title: "Hat" }];
    const spec = compileDeterministicBaselineSpec(Object.keys(rows[0]), rows, "shopify");
    expect(runDeterministicPipeline(rows, { ...spec, strictPrimaryKey: true }).quarantinedRows[0].errors[0]).toMatchObject({
      code: "MISSING_PRIMARY_KEY", message: expect.stringContaining("paid, postal_code, Title"),
    });
  });

  it("keeps the explicit source even when AI suggests SKU and the chosen cell is blank", async () => {
    const rows = [{ SKU: "A1", ReferenceKey: "" }];
    const { spec } = await compilePipelineSpec({
      headers: Object.keys(rows[0]), sampleRows: rows, targetPlatform: "shopify",
      primaryKeyField: "ReferenceKey",
      ai: { run: async () => ({ response: JSON.stringify({ columnMap: { sku: "SKU" } }) }) } as unknown as Ai,
    });
    expect(spec.fieldMappings.find(m => m.targetField === "sku")?.sourceColumns).toEqual(["ReferenceKey"]);
    expect(runDeterministicPipeline(rows, spec).summary.quarantinedErrorCount).toBe(1);
  });

  it("heals a missing SKU to email without merging distinct addresses or using a postal code", async () => {
    const spec = compileDeterministicBaselineSpec(["SKU"], [], "shopify");
    const sampleRows = ["a.b@example.org", "ab@example.org"].map(email => ({ postal_code: "12345", email }));
    const report = await healSchemaDrift({ spec, newHeaders: Object.keys(sampleRows[0]), sampleRows });
    expect(report.remappedColumns[0]).toMatchObject({ oldHeader: "SKU", newHeader: "email" });
    expect(report.sampleVerification).toMatchObject({ validRows: 2, quarantinedRows: 0 });
  });

  it.each([
    "SKU (Required)",
    "Variant SKU (Shopify)",
    "Model_Number",
    "Item #",
    "Order #",
    "SKUCode",
    "Seller_SKU",
    "ASIN",
    "Invoice_No",
    "Catalog_No",
  ])("resolves extended primary key header alias %s cleanly", (header) => {
    const rows = [{ [header]: "REF-101", Title: "Widget", Price: "25.00" }];
    const spec = compileDeterministicBaselineSpec(Object.keys(rows[0]), rows, "shopify");
    expect(spec.fieldMappings.find((m) => m.targetField === "sku")?.sourceColumns).toEqual([header]);
    expect(runDeterministicPipeline(rows, spec).summary).toMatchObject({
      createCount: 1,
      quarantinedErrorCount: 0,
    });
  });

  it("handles leading blank lines, BOM/ZWSP headers, semicolon/tab delimiters, and trailing empty rows without false MISSING_PRIMARY_KEY", () => {
    const messySemicolonCsv =
      "\n  \n\uFEFF\"SKU (Required)\";\u200BTitle;Price\nA-100;Merino Crew;49.00\n ; ; \n\u200B;\u200B;\u200B\n";
    const parsed = parseTabularInput(messySemicolonCsv);
    expect(parsed.format).toBe("semicolon_csv");
    expect(parsed.headers).toEqual(["SKU (Required)", "Title", "Price"]);
    expect(parsed.rows).toHaveLength(1);

    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const res = runDeterministicPipeline(parsed.rows, spec);
    expect(res.summary).toMatchObject({
      totalInputRows: 1,
      createCount: 1,
      quarantinedErrorCount: 0,
    });
  });

  it("parses double-escaped literal newline CSV strings while still quarantining genuinely blank primary keys", () => {
    const escapedCsv = "SKU,Title,Price\\nA-1,Valid Cap,15.00\\n,Orphan Cap,15.00";
    const parsed = parseTabularInput(escapedCsv);
    expect(parsed.rows).toHaveLength(2);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const res = runDeterministicPipeline(parsed.rows, { ...spec, strictPrimaryKey: true });
    expect(res.summary).toMatchObject({ createCount: 1, quarantinedErrorCount: 1 });
    expect(res.quarantinedRows[0]?.errors[0]?.code).toBe("MISSING_PRIMARY_KEY");
  });

  it("normalizes object rows with numeric IDs, BOM keys, trailing blank objects, and blocks prototype pollution keys", () => {
    const malicious = JSON.parse(
      '[{"\\uFEFFid":101,"Title":"Hat","Price":19.99,"__proto__":{"polluted":true}},{"id":"","Title":"","Price":""}]'
    ) as unknown[];
    const normalized = normalizeTabularRowsArray(malicious);
    expect(normalized.headers).toEqual(["id", "Title", "Price"]);
    expect(normalized.rows).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const spec = compileDeterministicBaselineSpec(normalized.headers, normalized.rows, "shopify");
    const res = runDeterministicPipeline(normalized.rows, spec);
    expect(res.summary).toMatchObject({ createCount: 1, quarantinedErrorCount: 0 });
  });
});

describe("Declared and inferred key safety", () => {
  it.each(["iD", "sKu", "oRDer_id", "Record ID", "INVOICE_ID", "eMail"])(
    "accepts a padded BOM header %s without borrowing a blank key", header => {
      const { headers, rows } = parseTabularInput(`\uFEFF  ${header}  ,Title\n001,Hat\n,Cap`);
      const spec = compileDeterministicBaselineSpec(headers, rows, "shopify");
      expect(runDeterministicPipeline(rows, spec).summary).toMatchObject({
        createCount: 1, quarantinedErrorCount: 1,
      });
    }
  );

  it.each(["invoice_id", "order_id", "constructor", "__proto__", "toString", "字段"])(
    "quarantines absent or ambiguous declared key %s", key => {
      const { headers, rows } = parseTabularInput("ORDER_ID,Order ID,sku,Title,名称\n101,102,X,Hat,A");
      const spec = compileDeterministicBaselineSpec(headers, rows, "shopify", key);
      expect(runDeterministicPipeline(rows, { ...spec, strictPrimaryKey: true }).quarantinedRows[0].errors[0].code).toBe("MISSING_PRIMARY_KEY");
    }
  );
});

it("matches a declared camelCase key but blocks default IDs on blank or invisible cells", () => {
  const { headers, rows } = parseTabularInput("Order ID,Title\n1,Hat\n,Cap\n\u200B,Top");
  const spec = compileDeterministicBaselineSpec(headers, rows, "shopify", "orderId");
  const key = spec.fieldMappings.find(m => m.targetField === "sku")!;
  expect(key.sourceColumns).toEqual(["Order ID"]);
  key.transforms.unshift({ kind: "default_value", value: "fallback" });
  expect(runDeterministicPipeline(rows, spec).summary).toMatchObject({
    createCount: 1, quarantinedErrorCount: 2,
  });
});

it("unifies case variants across JSON rows without filling a missing identifier", () => {
  const input = [{ SKU: "A1", Title: "Cap" }, { " \uFEFFsku ": "B2", Title: "Hat" }, { Title: "Blank" }];
  for (const { headers, rows } of [normalizeTabularRowsArray(input), parseTabularInput(JSON.stringify(input))]) {
    expect(headers).toEqual(["SKU", "Title"]);
    const spec = compileDeterministicBaselineSpec(headers, rows, "shopify", "sku");
    expect(runDeterministicPipeline(rows, spec).summary).toMatchObject({ createCount: 2, quarantinedErrorCount: 1 });
  }
});

it("keeps case variants separate throughout a feed if they coexist on any row", () => {
  const { headers, rows } = normalizeTabularRowsArray([{ SKU: "A" }, { sku: "B" }, { SKU: "", sku: "C" }]);
  expect(headers).toEqual(["SKU", "sku"]);
  expect(rows.map(row => row.SKU)).toEqual(["A", "", ""]);
  expect(rows.map(row => row.sku)).toEqual(["", "B", "C"]);
});

it("generates stable IDs across column and row reordering without merging identical rows", () => {
  const rows = [{ Title: "Hat", Region: "CA" }, { Title: "Cap", Region: "EU" }];
  const spec = compileDeterministicBaselineSpec(Object.keys(rows[0]), rows, "shopify");
  const result = runDeterministicPipeline([...rows, rows[0]], spec);
  expect(spec.primaryKeyField).toBe("_clearsync_row_id");
  expect(result.warnings?.[0]).toContain("_clearsync_row_id");
  expect(new Set(result.plannedRows.map(row => row.record._clearsync_row_id)).size).toBe(3);
  const reversed = runDeterministicPipeline([rows[1], { Region: "CA", Title: "Hat" }], spec);
  expect(result.plannedRows[0].normalizedKey).toBe(reversed.plannedRows[1].normalizedKey);
  expect(rows[0]).toEqual({ Title: "Hat", Region: "CA" });
});
