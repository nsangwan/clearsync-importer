import type { PipelineRunResult, PipelineSpec } from "../types";

export const cleanPack = { name: "One-Time Clean-Pack", priceOnceUsd: 15, rows: 10_000, expires: false,
  checkoutUrl: "https://clearsync.pistacks.com/checkout/clean-pack" };

export function summarizeHeaders(headers: string[]) {
  return headers.slice(0, 24).map(h => h.slice(0, 96));
}

export function buildRepairHint(
  headers: string[],
  spec: PipelineSpec,
  reason: "MISSING_PRIMARY_KEY" | "csv_schema_drift",
  missingColumns: string[] = []
) {
  const sources = spec.fieldMappings.find(m => m.targetField === spec.primaryKeyField)?.sourceColumns;
  const expected = sources?.length ? sources : [spec.primaryKeyField];
  const detectedHeaders = summarizeHeaders(headers);
  const expectedKeyColumns = summarizeHeaders(expected);
  const drift = reason === "csv_schema_drift";
  return {
    reason,
    cleanPack,
    detectedHeaders,
    headerCount: headers.length,
    expectedKeyColumns,
    ...(drift && { missingColumns: summarizeHeaders(missingColumns) }),
    recommendedAction: drift
      ? "Restore missing headers, name blank columns and rename duplicates. Verify suggested remaps before importing."
      : "Fill blank keys with real identifiers. If the identifier has another header, set primaryKeyField to that header and recompile without the old spec.",
    minimalExample: drift
      ? { incomingHeaders: ["SKU", "Title"], expectedHeaders: ["SKU", "Title"] }
      : { primaryKeyField: "order_id", csv: "order_id,Title\nA-101,Cap" },
  };
}

export function missingKeyHint(headers: string[], spec: PipelineSpec, result: PipelineRunResult) {
  if (result.quarantinedRows.some(row => row.errors.some(e => e.code === "MISSING_PRIMARY_KEY"))) {
    return buildRepairHint(headers, spec, "MISSING_PRIMARY_KEY");
  }
}
