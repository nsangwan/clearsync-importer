import { describe, expect, it } from "vitest";
import {
  applyNaturalLanguageSteering,
  compileDeterministicBaselineSpec,
} from "../src/ai/compiler";
import { runDeterministicPipeline } from "../src/pipeline/engine";
import {
  exportMondayGraphQL,
  exportQuarantineCsv,
  exportShopifyProductCsv,
  exportShopifyProductSetJsonl,
} from "../src/pipeline/exporters";
import { parseDelimitedText } from "../src/pipeline/parsers";

describe("Deterministic Pipeline Engine: Deduplication, Protected Upsert Diffs, Exporters & 5,000-Row Benchmark", () => {
  const sampleCsv = [
    "Item_SKU;Product_Title;Color / Size;Unit_Cost_EUR;On_Hand_Qty;Gross_Weight;Supplier_Copy",
    'an-00101-nvy-s;"Merino Crewneck (Navy / S)";"Navy / S";€ 50,00;10;12 oz;"Raw supplier lot text 1"',
    'AN 00101 NVY S;"Merino Crewneck - Navy / S";"Navy / S";€ 50,00;6;12 oz;""',
    'AN-00101-NVY-M;"Merino Crewneck (Navy / M)";"Navy / M";€ 50,00;12;12 oz;"Raw supplier lot text 2"',
    'AN-00101-ESP-L;"Merino Crewneck - Espresso / L";"Espresso / L";€ 50,00;8;0.40 kg;"Brand new variant copy"',
    'AN-00102-LOW;"Linen Overshirt - Ecru / S";"Ecru / S";€ 40,00;1;300 g;"Low stock item to filter"',
    ';"Missing SKU Row";"Black / M";€ 30,00;5;200 g;"Bad row 1"',
    'AN-ERR-NEG;"Credit Memo Row";"Black / L";-€ 15,00;4;200 g;"Bad row 2"',
  ].join("\n");

  it("merges duplicate SKUs and sums warehouse inventory while grouping sibling Shopify variants", () => {
    const parsed = parseDelimitedText(sampleCsv);
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(
      spec,
      "Split column Color / Size on / into Color and Size, apply 1.45x retail markup rounded to .99, ignore rows with stock < 2, and protect existing Description",
      parsed.headers
    );

    const existingSnapshot = [
      {
        // Should become UPDATE (inventory 10+6=16 vs 10), while preserving protected manual body_html!
        sku: "AN00101NVYS",
        handle: "merino-crewneck",
        title: "Merino Crewneck",
        body_html: "<p>Curated Flagship SEO Copy — Do Not Overwrite</p>",
        vendor: "",
        product_type: "",
        tags: "",
        option1_value: "Navy",
        option2_value: "S",
        cost_per_item: 54,
        price: 78.99,
        inventory_qty: 10,
        weight_grams: 340.19,
        status: "active",
      },
      {
        // Should become UNCHANGED (even though supplier copy differs, body_html is protected and all numbers match!)
        sku: "AN00101NVYM",
        handle: "merino-crewneck",
        title: "Merino Crewneck",
        body_html: "<p>Curated Flagship SEO Copy M</p>",
        option1_value: "Navy",
        option2_value: "M",
        cost_per_item: 54,
        price: 78.99,
        inventory_qty: 12,
        weight_grams: 340.19,
        status: "active",
      },
      {
        // Absent from feed -> ARCHIVE_MISSING
        sku: "AN00099OLD",
        handle: "old-2024-coat",
        title: "Old 2024 Coat",
        body_html: "<p>Retired</p>",
        cost_per_item: 80,
        price: 129.99,
        inventory_qty: 0,
        weight_grams: 900,
        status: "active",
      },
    ];

    const res = runDeterministicPipeline(parsed.rows, spec, existingSnapshot);

    expect(res.summary.totalInputRows).toBe(7);
    expect(res.summary.skippedByFilterCount).toBe(1); // AN-00102-LOW (stock 1 < 2)
    expect(res.summary.duplicatesMergedCount).toBe(1); // AN00101NVYS merged 10 + 6 = 16
    expect(res.summary.createCount).toBe(1); // AN00101ESPL
    expect(res.summary.updateCount).toBe(1); // AN00101NVYS
    expect(res.summary.unchangedCount).toBe(1); // AN00101NVYM
    expect(res.summary.archiveMissingCount).toBe(1); // AN00099OLD
    expect(res.summary.quarantinedErrorCount).toBe(2); // Missing SKU + Negative money

    const updated = res.plannedRows.find((r) => r.normalizedKey === "AN00101NVYS")!;
    expect(updated.classification).toBe("UPDATE");
    expect(updated.record.inventory_qty).toBe(16);
    expect(updated.record.body_html).toBe("<p>Curated Flagship SEO Copy — Do Not Overwrite</p>");
    expect(updated.protectedFieldsPreserved).toContain("body_html");

    const unchanged = res.plannedRows.find((r) => r.normalizedKey === "AN00101NVYM")!;
    expect(unchanged.classification).toBe("UNCHANGED");

    const created = res.plannedRows.find((r) => r.normalizedKey === "AN00101ESPL")!;
    expect(created.classification).toBe("CREATE");
    expect(created.record.option1_value).toBe("Espresso");
    expect(created.record.option2_value).toBe("L");
    expect(created.record.price).toBe(78.99);

    // Verify exact 1-based spreadsheet line numbers on quarantined rows
    expect(res.quarantinedRows[0].sourceRowNumber).toBe(7);
    expect(res.quarantinedRows[0].errors.map((e) => e.code)).toContain("REQUIRED_FIELD_MISSING");
    expect(res.quarantinedRows[1].sourceRowNumber).toBe(8);
    expect(res.quarantinedRows[1].errors.map((e) => e.code)).toContain("NON_POSITIVE_NUMBER");
  });

  it("supports quarantine_duplicates dedup policy when steered in plain English", () => {
    const parsed = parseDelimitedText(sampleCsv);
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(spec, "Quarantine duplicate SKUs", parsed.headers);

    const res = runDeterministicPipeline(parsed.rows, spec, []);
    const dupErr = res.quarantinedRows.find((q) =>
      q.errors.some((e) => e.code === "DUPLICATE_PRIMARY_KEY")
    );
    expect(dupErr).toBeDefined();
    expect(dupErr?.sourceRowNumber).toBe(3);
  });

  it("quarantines underwater listings when retail price is lower than wholesale cost (PRICE_BELOW_COST)", () => {
    const csv =
      "SKU,Title,Cost,Price,Qty\n" +
      "U-1,Healthy Margin Jacket,$40.00,$79.99,5\n" +
      "U-2,Underwater Typo Jacket,$95.00,$49.99,5\n";
    const parsed = parseDelimitedText(csv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const res = runDeterministicPipeline(parsed.rows, spec, []);

    expect(res.summary.createCount).toBe(1);
    expect(res.summary.quarantinedErrorCount).toBe(1);
    expect(res.quarantinedRows[0].normalizedKey).toBe("U2");
    expect(res.quarantinedRows[0].errors[0].code).toBe("PRICE_BELOW_COST");
  });

  it("emits valid Official Shopify Product CSV and Shopify Admin GraphQL productSet JSONL", () => {
    const parsed = parseDelimitedText(sampleCsv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const res = runDeterministicPipeline(parsed.rows, spec, []);

    const shopifyCsv = exportShopifyProductCsv(res);
    const reparsed = parseDelimitedText(shopifyCsv);
    expect(reparsed.headers).toContain("Handle");
    expect(reparsed.headers).toContain("Option1 Name");
    expect(reparsed.headers).toContain("Variant Price");
    const merinoRows = reparsed.rows.filter((r) => r.Handle === "merino-crewneck");
    expect(merinoRows).toHaveLength(3); // S (merged), M, L under one contiguous Handle
    expect(merinoRows[0].Title).toBe("Merino Crewneck");
    expect(merinoRows[1].Title).toBe(""); // Sibling variant row leaves parent Title blank per Shopify CSV spec

    const productSet = exportShopifyProductSetJsonl(res);
    expect(productSet.productCount).toBe(2);
    expect(productSet.variantCount).toBe(4);
    expect(productSet.bulkMutationGraphql).toContain("productSet(input: $input");
    const lines = productSet.jsonl.split("\n").map((l) => JSON.parse(l));
    const merinoSet = lines.find((l) => l.input.handle === "merino-crewneck");
    expect(merinoSet.input.variants).toHaveLength(3);
    expect(merinoSet.input.productOptions).toHaveLength(2);
  });

  it("emits batched monday.com GraphQL create_item & change_multiple_column_values mutations skipping UNCHANGED rows", () => {
    const csv =
      "Part_Code,Material_Name,Supply_State,Supplier_Price,Stock_On_Hand,ETA_Date\n" +
      "IND-100,Servo Controller,AVAIL,$120.00,15,18/05/2026\n" +
      "IND-200,Proximity Sensor,low_qty,€ 50,00,4,46191\n" +
      "IND-300,Power Supply,AVAIL,$90.00,20,2026-07-01\n";

    // Note: € 50,00 in comma-delimited CSV needs quotes so it doesn't split on comma!
    const safeCsv = csv.replace("€ 50,00", '"€ 50,00"');
    const parsed = parseDelimitedText(safeCsv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "monday");

    const existing = [
      {
        monday_item_id: "77001",
        sku: "IND100",
        item_name: "Servo Controller",
        status: "In Stock",
        wholesale_cost: 120,
        retail_price: 162.99,
        stock_qty: 15,
        restock_date: "2026-05-18",
      },
      {
        monday_item_id: "77002",
        sku: "IND200",
        item_name: "Proximity Sensor",
        status: "In Stock",
        wholesale_cost: 50,
        retail_price: 68.99,
        stock_qty: 12,
        restock_date: "2026-06-18",
      },
    ];

    const res = runDeterministicPipeline(parsed.rows, spec, existing);
    expect(res.summary.unchangedCount).toBe(1); // IND100 skipped!
    expect(res.summary.updateCount).toBe(1); // IND200 updated!
    expect(res.summary.createCount).toBe(1); // IND300 created!

    const mondayExport = exportMondayGraphQL(res, { boardId: "99112233", batchSize: 10 });
    expect(mondayExport.totalMutations).toBe(2);
    expect(mondayExport.skippedUnchangedCount).toBe(1);
    expect(mondayExport.batches).toHaveLength(1);
    expect(mondayExport.batches[0].query).toContain("change_multiple_column_values");
    expect(mondayExport.batches[0].query).toContain("create_item");
  });

  it("exports Quarantine CSV with exact 1-based CSV line numbers and validator explanations", () => {
    const parsed = parseDelimitedText(sampleCsv);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    const res = runDeterministicPipeline(parsed.rows, spec, []);
    const qCsv = exportQuarantineCsv(res);
    const qParsed = parseDelimitedText(qCsv);
    expect(qParsed.rows).toHaveLength(2);
    expect(qParsed.rows[0].source_csv_line).toBe("7");
    expect(qParsed.rows[0].error_codes).toContain("REQUIRED_FIELD_MISSING");
  });

  it("BENCHMARK: normalizes, deduplicates, and diffs 5,200 dirty rows against 1,500 existing catalog items in <500ms", () => {
    const lines: string[] = [
      "Item_SKU;Product_Title;Color / Size;Unit_Cost_EUR;On_Hand_Qty;Gross_Weight;Supplier_Copy",
    ];
    const existingSnapshot: Array<Record<string, string | number>> = [];

    for (let i = 1; i <= 5200; i++) {
      const logicalIdx = i <= 5000 ? i : i - 200;
      const styleNum = Math.ceil(logicalIdx / 10);
      const color = logicalIdx % 2 === 0 ? "Navy" : "Olive";
      const size = ["S", "M", "L", "XL", "XXL"][logicalIdx % 5];
      const sku =
        i <= 5000
          ? `bn-${String(styleNum).padStart(4, "0")}-${color.slice(0, 3).toLowerCase()}-${size}-${logicalIdx}`
          : `BN ${String(styleNum).padStart(4, "0")} ${color.slice(0, 3).toUpperCase()} ${size} ${logicalIdx}`;
      lines.push(
        `${sku};"Benchmark Jacket ${styleNum} (${color} / ${size})";"${color} / ${size}";€ 64,50;${(i % 40) + 2};12 oz;"Factory lot ${styleNum}"`
      );

      if (i <= 1500) {
        const normKey = `BN${String(styleNum).padStart(4, "0")}${color.slice(0, 3).toUpperCase()}${size}${i}`;
        existingSnapshot.push({
          sku: normKey,
          handle: `benchmark-jacket-${styleNum}`,
          title: `Benchmark Jacket ${styleNum}`,
          body_html: i % 2 === 0 ? "<p>Protected manual description</p>" : `Factory lot ${styleNum}`,
          option1_value: color,
          option2_value: size,
          cost_per_item: 69.66,
          price: i % 3 === 0 ? 101.99 : 95.99,
          inventory_qty: (i % 40) + 2,
          weight_grams: 340.19,
          status: "active",
        });
      }
    }

    const csvText = lines.join("\n");
    const t0 = performance.now();
    const parsed = parseDelimitedText(csvText);
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows.slice(0, 25), "shopify");
    const result = runDeterministicPipeline(parsed.rows, spec, existingSnapshot);
    const totalWallMs = performance.now() - t0;

    expect(parsed.rows).toHaveLength(5200);
    expect(result.summary.duplicatesMergedCount).toBe(200);
    expect(result.summary.uniqueValidKeysCount).toBe(5000);
    expect(result.summary.quarantinedErrorCount).toBe(0);
    expect(result.summary.durationMs).toBeLessThan(500);
    expect(totalWallMs).toBeLessThan(500);
  });
});
