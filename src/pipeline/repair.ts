import { buildProUpgradeInfo } from "../ui/marketplace";
import { getTargetSchema, type ColumnRemapDecision, type PipelineRunResult, type PipelineSpec } from "../types";

export const cleanPack = { name: "One-Time Clean-Pack", priceOnceUsd: 15, rows: 10_000, expires: false,
  checkoutUrl: "https://clearsync.pistacks.com/checkout/pack15" };

export function summarizeHeaders(headers: string[]) {
  return headers.slice(0, 24).map(h => h.slice(0, 96));
}

export function schemaDiagnostics(headers: string[], spec: PipelineSpec, missingColumns: string[],
  remaps: ColumnRemapDecision[]) {
  const present = new Set(headers);
  const renamed = new Set(remaps.map(r => r.oldHeader));
  const unresolvedMissingColumns = missingColumns.filter(h => !renamed.has(h));
  const suggested = new Map<string, string>();
  for (const { newHeader, oldHeader } of remaps) {
    if (present.has(newHeader) && !present.has(oldHeader)) suggested.set(newHeader, oldHeader);
  }
  const unmappedRequiredTargetFields: string[] = [];
  const destinations = new Set(suggested.values());
  for (const field of getTargetSchema(spec.targetPlatform).filter(f => f.required)) {
    const mapping = spec.fieldMappings.find(m => m.targetField === field.key);
    const source = mapping?.sourceColumns.find(h => present.has(h));
    if (!source) {
      unmappedRequiredTargetFields.push(field.key);
    } else if (!present.has(field.key) && !destinations.has(field.key) && !suggested.has(source) &&
        mapping?.sourceColumns.length === 1 && field.key !== spec.primaryKeyField &&
        !spec.fieldMappings.some(m => m !== mapping && m.sourceColumns.includes(source))) {
      suggested.set(source, field.key);
    }
  }
  const { wiseB2bInvoiceUrl, wiseB2bInvoiceEndpoint } = buildProUpgradeInfo();
  return {
    missingColumns: unresolvedMissingColumns, unresolvedMissingColumns, unmappedRequiredTargetFields,
    suggestedRenameMap: Object.fromEntries(suggested), wiseB2bInvoiceUrl, wiseB2bInvoiceEndpoint,
  };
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
  const requiredHeaders = getTargetSchema(spec.targetPlatform).filter(f => f.required).map(f => f.key);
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
      ? { incomingHeaders: requiredHeaders, expectedHeaders: requiredHeaders }
      : { primaryKeyField: "order_id", csv: "order_id,Title\nA-101,Cap" },
  };
}

export function primaryKeyRepairHint(headers: string[], spec: PipelineSpec, result: PipelineRunResult) {
  const duplicates = result.quarantinedRows.filter(row => row.errors[0]?.code === "DUPLICATE_PRIMARY_KEY");
  if (duplicates.length) {
    // Column positions remain safe even when a supplied header contains customer data.
    const sources = spec.fieldMappings.find(m => m.targetField === spec.primaryKeyField)?.sourceColumns ?? [spec.primaryKeyField];
    const keyColumnNumbers = sources.map(h => headers.indexOf(h) + 1).filter(n => n > 0);
    const { wiseB2bInvoiceUrl, wiseB2bInvoiceEndpoint } = buildProUpgradeInfo();
    const key = keyColumnNumbers.length ? "column " + keyColumnNumbers.join(", ") : "the primary key";
    return {
      reason: "DUPLICATE_PRIMARY_KEY", keyColumnNumbers, duplicateCount: duplicates.length,
      collisions: duplicates.slice(0, 10).map(row => ({
        sourceRowNumber: row.sourceRowNumber, conflictsWithRow: row.errors[0].conflictsWithRow,
      })),
      recommendedAction: `Values in ${key} match after key normalization. Compare each flagged row with the earlier row, correct the identifiers or choose a unique key column, then rerun.`,
      cleanPack, wiseB2bInvoiceUrl, wiseB2bInvoiceEndpoint,
    };
  }
  if (result.quarantinedRows.some(row => row.errors.some(e => e.code === "MISSING_PRIMARY_KEY"))) {
    return buildRepairHint(headers, spec, "MISSING_PRIMARY_KEY");
  }
}
