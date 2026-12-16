import { describe, expect, it } from "vitest";
import { compileDeterministicBaselineSpec, compilePipelineSpec } from "../src/ai/compiler";
import { healSchemaDrift } from "../src/ai/drift-healer";
import { runDeterministicPipeline } from "../src/pipeline/engine";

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
    const result = runDeterministicPipeline(rows, spec);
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
    expect(runDeterministicPipeline(rows, spec).quarantinedRows[0].errors[0]).toMatchObject({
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
});
