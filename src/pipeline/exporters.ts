import type { PipelineRunResult, PlannedRow } from "../types";
import { serializeCsv } from "./parsers";

export interface MondayBatchMutation {
  batchIndex: number;
  operationCount: number;
  query: string;
  variables: Record<string, unknown>;
}

export interface MondayExportBundle {
  boardId: string;
  totalMutations: number;
  skippedUnchangedCount: number;
  batches: MondayBatchMutation[];
  combinedPreviewGraphql: string;
}

/**
 * Generates monday.com API v2 GraphQL batch upsert mutations (`create_item` + `change_multiple_column_values`),
 * automatically skipping UNCHANGED and QUARANTINED_ERROR rows and preserving protected columns on UPDATE.
 */
export function exportMondayGraphQL(
  result: PipelineRunResult,
  options?: {
    boardId?: string;
    groupId?: string;
    batchSize?: number;
    columnIdMap?: Record<string, string>;
  }
): MondayExportBundle {
  const boardId = options?.boardId ?? "1840295100";
  const groupId = options?.groupId ?? "topics";
  const batchSize = Math.max(1, Math.min(50, options?.batchSize ?? 25));

  const colMap: Record<string, string> = {
    sku: "sku_text",
    status: "status",
    wholesale_cost: "unit_cost_num",
    retail_price: "retail_price_num",
    stock_qty: "stock_qty_num",
    weight_grams: "weight_g_num",
    restock_date: "restock_date",
    supplier_name: "supplier_text",
    category: "category_text",
    warehouse_code: "warehouse_text",
    description: "ops_notes_long",
    ...(options?.columnIdMap ?? {}),
  };

  const actionable = result.plannedRows.filter(
    (r) =>
      r.classification === "CREATE" ||
      r.classification === "UPDATE" ||
      r.classification === "ARCHIVE_MISSING"
  );

  const buildColumnValuesObject = (row: PlannedRow): Record<string, unknown> => {
    const rec = row.record;
    // On UPDATE / ARCHIVE_MISSING, emit only changed fields (plus SKU reference) to minimize payload & protect untouched columns
    const changedSet =
      row.classification === "CREATE"
        ? null
        : new Set(row.fieldDiffs.map((d) => d.field));

    const out: Record<string, unknown> = {};
    for (const [targetField, mondayColId] of Object.entries(colMap)) {
      if (targetField === "item_name") continue;
      if (changedSet && !changedSet.has(targetField)) continue;
      const val = rec[targetField];
      if (val === null || val === undefined || val === "") continue;

      if (targetField === "status") {
        out[mondayColId] = { label: String(val) };
      } else if (targetField === "restock_date") {
        out[mondayColId] = { date: String(val) };
      } else if (targetField === "description") {
        out[mondayColId] = { text: String(val) };
      } else {
        out[mondayColId] = val;
      }
    }
    return out;
  };

  const batches: MondayBatchMutation[] = [];

  for (let start = 0; start < actionable.length; start += batchSize) {
    const slice = actionable.slice(start, start + batchSize);
    const varDefs: string[] = [];
    const mutationLines: string[] = [];
    const variables: Record<string, unknown> = {};

    slice.forEach((row, idx) => {
      const alias = `op_${idx}`;
      const colVarName = `cols_${idx}`;
      const colValuesJson = JSON.stringify(buildColumnValuesObject(row));
      variables[colVarName] = colValuesJson;

      if (row.classification === "CREATE") {
        const nameVarName = `name_${idx}`;
        variables[nameVarName] = String(row.record.item_name || row.record.title || row.normalizedKey);
        varDefs.push(`$${nameVarName}: String!`, `$${colVarName}: JSON!`);
        mutationLines.push(
          `  ${alias}: create_item(board_id: ${JSON.stringify(boardId)}, group_id: ${JSON.stringify(groupId)}, item_name: $${nameVarName}, column_values: $${colVarName}, create_labels_if_missing: true) { id name }`
        );
      } else {
        // Synthetic fallback ID when previewing against a CSV snapshot without monday_item_id
        const existingId =
          row.existingRecord?.monday_item_id ??
          `9900${String(start + idx + 1).padStart(4, "0")}`;
        const itemIdVar = `item_${idx}`;
        variables[itemIdVar] = String(existingId);
        varDefs.push(`$${itemIdVar}: ID!`, `$${colVarName}: JSON!`);
        mutationLines.push(
          `  ${alias}: change_multiple_column_values(board_id: ${JSON.stringify(boardId)}, item_id: $${itemIdVar}, column_values: $${colVarName}, create_labels_if_missing: true) { id name }`
        );
      }
    });

    const query = `mutation ClearSyncBatch_${batches.length + 1}(${varDefs.join(", ")}) {\n${mutationLines.join("\n")}\n}`;
    batches.push({
      batchIndex: batches.length + 1,
      operationCount: slice.length,
      query,
      variables,
    });
  }

  const previewSlice = batches.slice(0, 2);
  const combinedPreviewGraphql =
    previewSlice.length === 0
      ? "# Zero mutations required — all incoming rows matched existing monday.com items (UNCHANGED)."
      : previewSlice
          .map(
            (b) =>
              `# Batch ${b.batchIndex} (${b.operationCount} upsert operations)\n${b.query}\n# Variables:\n# ${JSON.stringify(b.variables)}`
          )
          .join("\n\n");

  return {
    boardId,
    totalMutations: actionable.length,
    skippedUnchangedCount: result.summary.unchangedCount,
    batches,
    combinedPreviewGraphql,
  };
}

export const SHOPIFY_CSV_HEADERS = [
  "Handle",
  "Title",
  "Body (HTML)",
  "Vendor",
  "Type",
  "Tags",
  "Published",
  "Option1 Name",
  "Option1 Value",
  "Option2 Name",
  "Option2 Value",
  "Variant SKU",
  "Variant Grams",
  "Variant Inventory Tracker",
  "Variant Inventory Qty",
  "Variant Inventory Policy",
  "Variant Fulfillment Service",
  "Variant Price",
  "Variant Compare At Price",
  "Variant Cost",
  "Variant Barcode",
  "Status",
];

/**
 * Exports official Shopify Product CSV grouping sibling color/size variants under shared Handles.
 */
export function exportShopifyProductCsv(
  result: PipelineRunResult,
  options?: { includeUnchanged?: boolean }
): string {
  const includeUnchanged = options?.includeUnchanged ?? false;

  // Group rows by Handle so sibling variants stay contiguous as Shopify CSV importer requires
  const activeHandles = new Set<string>();
  for (const r of result.plannedRows) {
    if (includeUnchanged || r.classification !== "UNCHANGED") {
      const h = String(r.record.handle || r.normalizedKey).toLowerCase();
      activeHandles.add(h);
    }
  }

  // Include all sibling variants of any modified/created parent product so Shopify doesn't drop sibling variants
  const grouped = new Map<string, PlannedRow[]>();
  for (const r of result.plannedRows) {
    const h = String(r.record.handle || r.normalizedKey).toLowerCase();
    if (!activeHandles.has(h)) continue;
    const list = grouped.get(h) ?? [];
    list.push(r);
    grouped.set(h, list);
  }

  const csvRows: Array<Record<string, string | number | null>> = [];

  for (const [handle, variants] of grouped.entries()) {
    variants.forEach((v, idx) => {
      const rec = v.record;
      const isFirst = idx === 0;
      const statusRaw = String(rec.status || "active").toLowerCase();
      const status =
        statusRaw === "draft" || statusRaw === "archived" ? statusRaw : "active";

      csvRows.push({
        Handle: handle,
        Title: isFirst ? String(rec.title ?? "") : "",
        "Body (HTML)": isFirst ? String(rec.body_html ?? "") : "",
        Vendor: isFirst ? String(rec.vendor ?? "") : "",
        Type: isFirst ? String(rec.product_type ?? "") : "",
        Tags: isFirst ? String(rec.tags ?? "") : "",
        Published: isFirst ? (status === "active" ? "TRUE" : "FALSE") : "",
        "Option1 Name": isFirst
          ? String(rec.option1_name || (rec.option1_value ? "Color" : "Title"))
          : "",
        "Option1 Value": String(rec.option1_value || "Default Title"),
        "Option2 Name": isFirst && rec.option2_value ? String(rec.option2_name || "Size") : "",
        "Option2 Value": rec.option2_value ? String(rec.option2_value) : "",
        "Variant SKU": v.normalizedKey,
        "Variant Grams":
          rec.weight_grams !== null && rec.weight_grams !== undefined ? Number(rec.weight_grams) : 0,
        "Variant Inventory Tracker": "shopify",
        "Variant Inventory Qty":
          rec.inventory_qty !== null && rec.inventory_qty !== undefined ? Number(rec.inventory_qty) : 0,
        "Variant Inventory Policy": "deny",
        "Variant Fulfillment Service": "manual",
        "Variant Price":
          typeof rec.price === "number" ? rec.price.toFixed(2) : String(rec.price ?? "0.00"),
        "Variant Compare At Price":
          typeof rec.compare_at_price === "number"
            ? rec.compare_at_price.toFixed(2)
            : String(rec.compare_at_price ?? ""),
        "Variant Cost":
          typeof rec.cost_per_item === "number"
            ? rec.cost_per_item.toFixed(2)
            : String(rec.cost_per_item ?? ""),
        "Variant Barcode": String(rec.barcode ?? ""),
        Status: isFirst ? status : "",
      });
    });
  }

  return serializeCsv(SHOPIFY_CSV_HEADERS, csvRows);
}

export interface ShopifyProductSetExport {
  productCount: number;
  variantCount: number;
  bulkMutationGraphql: string;
  jsonl: string;
}

/**
 * Exports Shopify Admin GraphQL API `productSet` JSONL bulk mutation payload
 * compatible with `stagedUploadsCreate` + `bulkOperationRunMutation`.
 */
export function exportShopifyProductSetJsonl(
  result: PipelineRunResult,
  options?: { includeUnchanged?: boolean }
): ShopifyProductSetExport {
  const includeUnchanged = options?.includeUnchanged ?? false;

  const activeHandles = new Set<string>();
  for (const r of result.plannedRows) {
    if (includeUnchanged || r.classification !== "UNCHANGED") {
      const h = String(r.record.handle || r.normalizedKey).toLowerCase();
      activeHandles.add(h);
    }
  }

  const grouped = new Map<string, PlannedRow[]>();
  for (const r of result.plannedRows) {
    const h = String(r.record.handle || r.normalizedKey).toLowerCase();
    if (!activeHandles.has(h)) continue;
    const list = grouped.get(h) ?? [];
    list.push(r);
    grouped.set(h, list);
  }

  const jsonlLines: string[] = [];
  let variantCount = 0;

  for (const [handle, variants] of grouped.entries()) {
    const first = variants[0].record;
    const opt1Name = String(first.option1_name || (first.option1_value ? "Color" : "Title"));
    const hasOpt2 = variants.some((v) => Boolean(v.record.option2_value));
    const opt2Name = hasOpt2 ? String(first.option2_name || "Size") : null;

    const opt1Values = Array.from(
      new Set(variants.map((v) => String(v.record.option1_value || "Default Title")))
    );
    const opt2Values = hasOpt2
      ? Array.from(
          new Set(
            variants
              .map((v) => String(v.record.option2_value || ""))
              .filter((x) => x !== "")
          )
        )
      : [];

    const productOptions: Array<{ name: string; values: Array<{ name: string }> }> = [
      {
        name: opt1Name,
        values: opt1Values.map((name) => ({ name })),
      },
    ];
    if (opt2Name && opt2Values.length > 0) {
      productOptions.push({
        name: opt2Name,
        values: opt2Values.map((name) => ({ name })),
      });
    }

    const statusUpper = String(first.status || "active").toUpperCase();
    const shopifyStatus =
      statusUpper === "DRAFT" || statusUpper === "ARCHIVED" ? statusUpper : "ACTIVE";

    const rawTags = String(first.tags ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    const variantInputs = variants.map((v) => {
      variantCount++;
      const rec = v.record;
      const optionValues: Array<{ optionName: string; name: string }> = [
        {
          optionName: opt1Name,
          name: String(rec.option1_value || "Default Title"),
        },
      ];
      if (opt2Name && rec.option2_value) {
        optionValues.push({
          optionName: opt2Name,
          name: String(rec.option2_value),
        });
      }

      const variantPayload: Record<string, unknown> = {
        sku: v.normalizedKey,
        price: typeof rec.price === "number" ? rec.price.toFixed(2) : String(rec.price ?? "0.00"),
        optionValues,
      };
      if (rec.compare_at_price !== null && rec.compare_at_price !== undefined && rec.compare_at_price !== "") {
        variantPayload.compareAtPrice =
          typeof rec.compare_at_price === "number"
            ? rec.compare_at_price.toFixed(2)
            : String(rec.compare_at_price);
      }
      if (rec.barcode) {
        variantPayload.barcode = String(rec.barcode);
      }

      const inventoryItem: Record<string, unknown> = { tracked: true };
      if (typeof rec.cost_per_item === "number") {
        inventoryItem.cost = rec.cost_per_item.toFixed(2);
      }
      if (typeof rec.weight_grams === "number" && rec.weight_grams > 0) {
        inventoryItem.measurement = {
          weight: {
            value: rec.weight_grams,
            unit: "GRAMS",
          },
        };
      }
      variantPayload.inventoryItem = inventoryItem;

      return variantPayload;
    });

    const productSetLine = {
      input: {
        handle,
        title: String(first.title || handle),
        descriptionHtml: String(first.body_html ?? ""),
        vendor: String(first.vendor ?? ""),
        productType: String(first.product_type ?? ""),
        tags: rawTags,
        status: shopifyStatus,
        productOptions,
        variants: variantInputs,
      },
    };

    jsonlLines.push(JSON.stringify(productSetLine));
  }

  const bulkMutationGraphql = `mutation ClearSyncShopifyBulkProductSet($input: ProductSetInput!) {
  productSet(input: $input, synchronous: false) {
    product {
      id
      handle
      status
    }
    userErrors {
      code
      field
      message
    }
  }
}`;

  return {
    productCount: grouped.size,
    variantCount,
    bulkMutationGraphql,
    jsonl: jsonlLines.join("\n"),
  };
}

/**
 * Exports clean normalized CSV across all planned rows, annotated with Upsert Action & Protected Fields.
 */
export function exportCleanNormalizedCsv(result: PipelineRunResult): string {
  const fieldSet = new Set<string>(["upsert_action", "sku"]);
  for (const r of result.plannedRows) {
    for (const k of Object.keys(r.record)) {
      fieldSet.add(k);
    }
  }
  fieldSet.add("protected_fields_preserved");
  fieldSet.add("source_csv_lines");

  const headers = Array.from(fieldSet);
  const rows = result.plannedRows.map((r) => ({
    upsert_action: r.classification,
    ...r.record,
    sku: r.normalizedKey,
    protected_fields_preserved: r.protectedFieldsPreserved.join("; "),
    source_csv_lines: r.sourceRowNumbers.join("+"),
  }));

  return serializeCsv(headers, rows);
}

const RESERVED_QUARANTINE_HEADERS = [
  "source_csv_line",
  "normalized_sku",
  "error_codes",
  "validation_errors",
] as const;

/**
 * Exports quarantined rows with exact CSV line number and failing validator codes
 * so operations teams can return a ready-to-fix spreadsheet to their supplier.
 * Disambiguates colliding supplier column names so audit metadata is never overwritten.
 */
export function exportQuarantineCsv(result: PipelineRunResult): string {
  const rawHeaderSet = new Set<string>();
  for (const q of result.quarantinedRows) {
    for (const k of Object.keys(q.rawRow)) {
      rawHeaderSet.add(k);
    }
  }

  const usedHeaders = new Set<string>(RESERVED_QUARANTINE_HEADERS);
  const rawHeaderPairs: Array<{ rawKey: string; outKey: string }> = [];
  for (const rawKey of rawHeaderSet) {
    let outKey = rawKey;
    if (usedHeaders.has(outKey)) {
      let candidate = `raw_${rawKey}`;
      let suffix = 2;
      while (usedHeaders.has(candidate)) {
        candidate = `raw_${rawKey}_${suffix++}`;
      }
      outKey = candidate;
    }
    usedHeaders.add(outKey);
    rawHeaderPairs.push({ rawKey, outKey });
  }

  const headers = [
    ...RESERVED_QUARANTINE_HEADERS,
    ...rawHeaderPairs.map((p) => p.outKey),
  ];

  const rows = result.quarantinedRows.map((q) => {
    const out: Record<string, string | number> = {
      source_csv_line: q.sourceRowNumber,
      normalized_sku: q.normalizedKey ?? "",
      error_codes: q.errors.map((e) => e.code).join("; "),
      validation_errors: q.errors.map((e) => `[${e.field}] ${e.message}`).join(" | "),
    };
    for (const { rawKey, outKey } of rawHeaderPairs) {
      out[outKey] = q.rawRow[rawKey] ?? "";
    }
    return out;
  });

  return serializeCsv(headers, rows);
}
