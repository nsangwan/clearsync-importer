import { expect, it } from "vitest";
import { compileDeterministicBaselineSpec as compile } from "../src/ai/compiler";
import { healSchemaDrift } from "../src/ai/drift-healer";
import { runDeterministicPipeline as run } from "../src/pipeline/engine";

// Field projections from shopifypartners/shopify-product-csvs-and-images, csv-files/
// Record numbers below exclude the header. Keep empty cells as published.
function processRows(rows: Record<string, string>[]) {
  return run(rows, compile(Object.keys(rows[0]), rows, "shopify"));
}

it("snowdevil 11–12 keeps slash colors, names and parent title on the second barcode", () => {
  const rows = [
    { Handle: "spyder-overweb-gore-tex-glove-2016", Title: "Gore-Tex Glove", Published: "true",
      "Option1 Name": "Size", "Option1 Value": "Medium", "Option2 Name": "Color", "Option2 Value": "Black/Polar",
      "Variant SKU": "", "Variant Barcode": "'889212070045", "Variant Inventory Qty": "10", "Variant Price": "85.00" },
    { Handle: "spyder-overweb-gore-tex-glove-2016", Title: "", Published: "",
      "Option1 Name": "", "Option1 Value": "Medium", "Option2 Name": "", "Option2 Value": "Black/Volcano",
      "Variant SKU": "", "Variant Barcode": "'889212070052", "Variant Inventory Qty": "10", "Variant Price": "85.00" },
  ];
  const result = processRows(rows);
  expect(result.plannedRows[1].record).toMatchObject({
    title: "Gore-Tex Glove", option1_name: "Size", option2_name: "Color", option2_value: "Black/Volcano",
  });
  expect(result.variantGroups[0].optionNames).toEqual(["Size", "Color"]);
  expect(processRows(rows.slice(1)).quarantinedRows[0].errors).toContainEqual(
    expect.objectContaining({ field: "title", code: "REQUIRED_FIELD_MISSING" }));
});

it("bicycles 24–25 keeps unpublished variants in draft", () => {
  const result = processRows([
    { Handle: "bmx-bars", Title: "Freestyle Riser Bars", Published: "false", "Option1 Value": "Alloy",
      "Variant SKU": "Handlebar - BMX 22.2 - Silver", "Variant Price": "14.00", "Variant Inventory Qty": "0" },
    { Handle: "bmx-bars", Title: "", Published: "", "Option1 Value": "Black",
      "Variant SKU": "Handlebar - BMX 22.2 - Black", "Variant Price": "26.00", "Variant Inventory Qty": "12" },
  ]);
  expect(result.plannedRows.map(r => r.record.status)).toEqual(["draft", "draft"]);
});

it("jewelry 18–19 quarantines a repeated handle without combining sizes or editing raw cells", () => {
  const rows = [
    { Handle: "18k-pedal-ring", Title: "18k Pedal Ring", "Option1 Name": "Size", "Option1 Value": "6",
      "Variant SKU": "", "Variant Price": "399.00", "Variant Inventory Qty": "1" },
    { Handle: "18k-pedal-ring", Title: "", "Option1 Name": "", "Option1 Value": "7",
      "Variant SKU": "", "Variant Price": "399.00", "Variant Inventory Qty": "1" },
  ];
  const result = processRows(rows);
  expect(result.plannedRows[0].record.inventory_qty).toBe(1);
  expect(result.quarantinedRows[0]).toMatchObject({
    rawRow: { Title: "", "Option1 Value": "7" }, errors: [{ code: "DUPLICATE_PRIMARY_KEY" }],
  });
});

// woocommerce/woocommerce, plugins/woocommerce/sample-data/sample_products.csv, records 4–5
const woo = [
  { SKU: "woo-tshirt", Name: "T-Shirt", "In stock?": "1", Stock: "", "Weight (lbs)": ".8",
    "Date sale price starts": "", "Date sale price ends": "", "Sale price": "", "Regular price": "18" },
  { SKU: "woo-beanie", Name: "Beanie", "In stock?": "1", Stock: "", "Weight (lbs)": ".2",
    "Date sale price starts": "", "Date sale price ends": "", "Sale price": "18", "Regular price": "20" },
];

it("uses regular price when off sale and converts fractional pounds without inventing stock", () => {
  const result = processRows(woo);
  expect(result.quarantinedRows.map(q => q.partialRecord)).toMatchObject([
    { price: 18, weight_grams: 362.87 }, { price: 18, weight_grams: 90.72 },
  ]);
  for (const q of result.quarantinedRows) {
    expect(q.errors).toMatchObject([{ code: "REQUIRED_FIELD_MISSING", field: "inventory_qty" }]);
  }
});

it("heals WooCommerce quantity and price using amounts, excluding stock flags and sale dates", async () => {
  const { healedSpec } = await healSchemaDrift({
    spec: compile(["sku", "title", "inventory_qty", "price"], [], "shopify"),
    newHeaders: Object.keys(woo[0]), sampleRows: woo,
  });
  const columns = (key: string) => healedSpec.fieldMappings.find(m => m.targetField === key)?.sourceColumns;
  expect(columns("inventory_qty")).toEqual(["Stock"]);
  expect(columns("price")).toEqual(["Sale price", "Regular price"]);
});
