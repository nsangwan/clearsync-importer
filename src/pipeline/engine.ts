import { createHash } from "node:crypto";
import { summarizeHeaders } from "./repair";
import type {
  FieldDiff,
  FieldMappingRule,
  PipelineRunResult,
  PipelineSpec,
  PlannedRow,
  QuarantinedRow,
  RowFilterRule,
  RowValidationError,
  SkippedFilterRow,
  VariantGroupSummary,
  WorkspaceRowOverride,
} from "../types";
import {
  cleanParentProductTitle,
  executeTransformChain,
  extractSplitPart,
  normalizeSku,
  slugifyHandle,
  trimCollapseWhitespace,
} from "./transforms";

const PRODUCT_COLUMNS = new Set(["Title", "Body (HTML)", "Vendor", "Type", "Tags", "Published", "Status"]);
const INVENTORY_SUM_FIELDS = new Set(["inventory_qty", "stock_qty"]);

function extractRawField(row: Record<string, string>, rule: FieldMappingRule): string {
  if (rule.sourceColumns.length === 0) return "";
  if (rule.joinSeparator !== undefined) {
    const parts: string[] = [];
    for (const col of rule.sourceColumns) {
      const v = Object.hasOwn(row, col) ? row[col] : undefined;
      const str = v === null || v === undefined ? "" : String(v);
      if (str.trim() !== "") parts.push(str.trim());
    }
    const joined = parts.join(rule.joinSeparator);
    return rule.splitExtraction ? extractSplitPart(joined, rule.splitExtraction) : joined;
  }

  let selected = "";
  for (const col of rule.sourceColumns) {
    const v = Object.hasOwn(row, col) ? row[col] : undefined;
    const str = v === null || v === undefined ? "" : String(v);
    if (str.trim() !== "") {
      selected = str;
      break;
    }
  }
  return rule.splitExtraction ? extractSplitPart(selected, rule.splitExtraction) : selected;
}

function detectTypedParseFailure(
  rawVal: string,
  transformedVal: string | number | null,
  rule: FieldMappingRule
): RowValidationError | null {
  if (!rawVal || rawVal.trim() === "" || transformedVal !== null) {
    return null;
  }

  for (const step of rule.transforms) {
    if (step.kind === "parse_money") {
      return {
        field: rule.targetField,
        code: "INVALID_MONEY",
        message: `Cannot parse money amount "${rawVal}" for ${rule.targetField}`,
        rawValue: rawVal,
      };
    }
    if (step.kind === "normalize_weight") {
      return {
        field: rule.targetField,
        code: "INVALID_WEIGHT",
        message: `Cannot parse weight "${rawVal}" for ${rule.targetField}`,
        rawValue: rawVal,
      };
    }
    if (step.kind === "normalize_date") {
      return {
        field: rule.targetField,
        code: "INVALID_DATE",
        message: `Cannot parse calendar date "${rawVal}" into ISO YYYY-MM-DD for ${rule.targetField}`,
        rawValue: rawVal,
      };
    }
    if (step.kind === "parse_integer") {
      return {
        field: rule.targetField,
        code: "INVALID_INTEGER",
        message: `Cannot parse integer quantity "${rawVal}" for ${rule.targetField}`,
        rawValue: rawVal,
      };
    }
  }
  return null;
}

function validateRecord(
  record: Record<string, string | number | null>,
  rawRow: Record<string, string>,
  spec: PipelineSpec
): RowValidationError[] {
  const errors: RowValidationError[] = [];

  for (const rule of spec.fieldMappings) {
    const val = record[rule.targetField];
    const isEmpty = val === null || val === undefined || (typeof val === "string" && val.trim() === "");

    for (const validator of rule.validators) {
      switch (validator.kind) {
        case "required": {
          if (isEmpty) {
            errors.push({
              field: rule.targetField,
              code: "REQUIRED_FIELD_MISSING",
              message: `Required target field "${rule.targetField}" is missing or empty`,
              rawValue: extractRawField(rawRow, rule),
            });
          }
          break;
        }
        case "positive_number": {
          if (!isEmpty) {
            const num = typeof val === "number" ? val : Number(val);
            const allowZero = validator.allowZero ?? false;
            if (!Number.isFinite(num) || (allowZero ? num < 0 : num <= 0)) {
              errors.push({
                field: rule.targetField,
                code: "NON_POSITIVE_NUMBER",
                message: `Field "${rule.targetField}" must be ${allowZero ? ">= 0" : "> 0"} (got ${String(val)})`,
                rawValue: String(val),
              });
            }
          }
          break;
        }
        case "integer_range": {
          if (!isEmpty) {
            const num = typeof val === "number" ? val : Number(val);
            if (
              !Number.isInteger(num) ||
              (validator.min !== undefined && num < validator.min) ||
              (validator.max !== undefined && num > validator.max)
            ) {
              errors.push({
                field: rule.targetField,
                code: "INTEGER_OUT_OF_RANGE",
                message: `Field "${rule.targetField}" integer ${String(val)} violates bounds [${validator.min ?? "-inf"}, ${validator.max ?? "+inf"}]`,
                rawValue: String(val),
              });
            }
          }
          break;
        }
        case "iso_date": {
          if (!isEmpty && !/^\d{4}-\d{2}-\d{2}$/.test(String(val))) {
            errors.push({
              field: rule.targetField,
              code: "INVALID_ISO_DATE",
              message: `Field "${rule.targetField}" is not a valid YYYY-MM-DD date (got "${String(val)}")`,
              rawValue: String(val),
            });
          }
          break;
        }
        case "allowed_values": {
          if (!isEmpty) {
            const sVal = String(val);
            if (!validator.values.includes(sVal)) {
              errors.push({
                field: rule.targetField,
                code: "DISALLOWED_ENUM_VALUE",
                message: `Field "${rule.targetField}" value "${sVal}" is not in [${validator.values.join(", ")}]`,
                rawValue: sVal,
              });
            }
          }
          break;
        }
        case "price_gte_cost": {
          const costVal = record[validator.costField];
          if (typeof val === "number" && typeof costVal === "number" && val < costVal) {
            errors.push({
              field: rule.targetField,
              code: "PRICE_BELOW_COST",
              message: `Retail "${rule.targetField}" (${val}) is lower than wholesale "${validator.costField}" (${costVal})`,
              rawValue: String(val),
            });
          }
          break;
        }
      }
    }
  }

  return errors;
}

function matchesFilter(
  filter: RowFilterRule,
  record: Record<string, string | number | null>,
  rawRow: Record<string, string>
): boolean {
  const candidate =
    record[filter.fieldOrColumn] !== undefined
      ? record[filter.fieldOrColumn]
      : rawRow[filter.fieldOrColumn] ?? null;

  if (filter.operator === "not_empty") {
    return candidate !== null && candidate !== undefined && String(candidate).trim() !== "";
  }

  const numCandidate =
    typeof candidate === "number"
      ? candidate
      : candidate !== null && candidate !== "" && !Number.isNaN(Number(candidate))
        ? Number(candidate)
        : null;
  const numTarget = typeof filter.value === "number" ? filter.value : Number(filter.value);

  switch (filter.operator) {
    case "lt":
      return numCandidate !== null && Number.isFinite(numTarget) && numCandidate < numTarget;
    case "lte":
      return numCandidate !== null && Number.isFinite(numTarget) && numCandidate <= numTarget;
    case "gt":
      return numCandidate !== null && Number.isFinite(numTarget) && numCandidate > numTarget;
    case "gte":
      return numCandidate !== null && Number.isFinite(numTarget) && numCandidate >= numTarget;
    case "eq":
      if (numCandidate !== null && typeof filter.value === "number") {
        return numCandidate === filter.value;
      }
      return String(candidate ?? "").trim().toLowerCase() === String(filter.value ?? "").trim().toLowerCase();
    case "neq":
      if (numCandidate !== null && typeof filter.value === "number") {
        return numCandidate !== filter.value;
      }
      return String(candidate ?? "").trim().toLowerCase() !== String(filter.value ?? "").trim().toLowerCase();
    case "in": {
      const arr = Array.isArray(filter.value) ? filter.value.map((x) => String(x).toLowerCase()) : [];
      return arr.includes(String(candidate ?? "").trim().toLowerCase());
    }
    case "not_in": {
      const arr = Array.isArray(filter.value) ? filter.value.map((x) => String(x).toLowerCase()) : [];
      return !arr.includes(String(candidate ?? "").trim().toLowerCase());
    }
  }
}

interface CandidateRow {
  normalizedKey: string;
  sourceRowNumbers: number[];
  mergedDuplicateCount: number;
  rawRow: Record<string, string>;
  record: Record<string, string | number | null>;
}

function normalizeExistingValue(val: unknown): string | number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "boolean") return val ? "true" : "false";
  return String(val);
}

function valuesAreEquivalent(
  before: string | number | null | undefined,
  after: string | number | null | undefined,
  numericTolerance: number
): boolean {
  const bEmpty = before === null || before === undefined || String(before).trim() === "";
  const aEmpty = after === null || after === undefined || String(after).trim() === "";
  if (bEmpty && aEmpty) return true;
  if (bEmpty !== aEmpty) return false;

  if (typeof before === "number" || typeof after === "number") {
    const bNum = typeof before === "number" ? before : Number(before);
    const aNum = typeof after === "number" ? after : Number(after);
    if (Number.isFinite(bNum) && Number.isFinite(aNum)) {
      return Math.abs(bNum - aNum) <= numericTolerance;
    }
  }

  return trimCollapseWhitespace(String(before)) === trimCollapseWhitespace(String(after));
}

export interface PipelineExecutionOptions {
  rowNumbers?: number[];
  rowOverrides?: Record<number, WorkspaceRowOverride>;
  disableArchiveMissing?: boolean;
}

/**
 * High-speed deterministic execution engine: normalizes, filters, validates, deduplicates,
 * groups Shopify variants, and plans CREATE / UPDATE / UNCHANGED / ARCHIVE_MISSING / QUARANTINED_ERROR
 * across 5,000+ rows in <200ms with zero eval().
 */
export function runDeterministicPipeline(
  rows: Record<string, string>[],
  spec: PipelineSpec,
  existingSnapshot: Array<Record<string, unknown>> = [],
  options?: PipelineExecutionOptions
): PipelineRunResult {
  const t0 = performance.now();

  const quarantinedRows: QuarantinedRow[] = [];
  const skippedRows: SkippedFilterRow[] = [];
  const dedupMap = new Map<string, CandidateRow>();
  const feedPresentKeys = new Set<string>();
  let duplicatesMergedCount = 0;
  const keySource = spec.fieldMappings.find(m => m.targetField === spec.primaryKeyField)?.sourceColumns[0];
  const strict = spec.strictPrimaryKey === true || spec.strictMode === true;
  const generated = !strict && (!keySource || !rows.some(row => Object.hasOwn(row, keySource)));
  const occurrences = new Map<string, number>();
  let missingKeyHint: string | undefined;
  const nativeCsv = spec.targetPlatform === "shopify" && spec.shopifyVariantGrouping?.nativeShopifyCsv;
  let parent: Record<string, string> | undefined;
  const rowOverrides = options?.rowOverrides;

  for (let i = 0; i < rows.length; i++) {
    const sourceRowNumber = options?.rowNumbers?.[i] ?? (i + 2); // Physical 1-based line/row number
    const override = rowOverrides?.[sourceRowNumber];
    const rawRow =
      override?.action === "patch" && override.cells
        ? { ...rows[i], ...override.cells }
        : rows[i];
    const record: Record<string, string | number | null> = {};
    const parseErrors: RowValidationError[] = [];

    // A Shopify product spans adjacent rows. Keep rawRow intact for quarantine/replay.
    if (nativeCsv) {
      if (!rawRow.Handle?.trim() || rawRow.Handle !== parent?.Handle) parent = undefined;
      if (rawRow.Handle?.trim() && rawRow.Title?.trim()) parent = rawRow;
      for (const n of [1, 2]) {
        const column = `Option${n} Name`;
        const label = rawRow[column] || parent?.[column];
        if (label) record[`option${n}_name`] = label;
      }
    }

    if (override?.action === "skip") {
      // Derive canonical key through the exact same transform chain before skipping
      // so intentionally dismissed rows NEVER trigger unintended ARCHIVE_MISSING.
      const pkRule = spec.fieldMappings.find((m) => m.targetField === spec.primaryKeyField);
      const rawPkSkip = pkRule ? extractRawField(rawRow, pkRule) : "";
      const transformedPkSkip =
        pkRule && /[^\s\u200B-\u200D]/.test(rawPkSkip)
          ? executeTransformChain(rawPkSkip, pkRule.transforms)
          : "";
      const normSkipKey =
        transformedPkSkip !== null && transformedPkSkip !== undefined && String(transformedPkSkip).trim() !== ""
          ? normalizeSku(String(transformedPkSkip), spec.keyNormalization)
          : "";
      if (normSkipKey) feedPresentKeys.add(normSkipKey);
      skippedRows.push({
        sourceRowNumber,
        reason: override.reason || "Excluded by operator",
        rawSku: normSkipKey || undefined,
      });
      continue;
    }

    for (let m = 0; m < spec.fieldMappings.length; m++) {
      const rule = spec.fieldMappings[m];
      let rawVal = extractRawField(rawRow, rule);
      if (parent && !rawVal && rule.targetField !== spec.primaryKeyField &&
          rule.sourceColumns.length === 1 && PRODUCT_COLUMNS.has(rule.sourceColumns[0])) {
        rawVal = extractRawField(parent, rule);
      }
      const blankKey = rule.targetField === spec.primaryKeyField && !/[^\s\u200B-\u200D]/.test(rawVal);
      const transformed = blankKey ? "" : executeTransformChain(rawVal, rule.transforms);
      record[rule.targetField] = transformed;

      const parseErr = detectTypedParseFailure(rawVal, transformed, rule);
      if (parseErr) parseErrors.push(parseErr);
    }

    // Hash the original cells in column-name order. Identical rows remain distinct.
    if (generated) {
      const cells = Object.keys(rawRow).sort().map(key => [key, rawRow[key]]);
      const digest = createHash("sha256").update(JSON.stringify(cells)).digest("hex").slice(0, 32).toUpperCase();
      const occurrence = (occurrences.get(digest) ?? 0) + 1;
      occurrences.set(digest, occurrence);
      record[spec.primaryKeyField] = record._clearsync_row_id = "CS" + digest + "R" + occurrence;
      // Retain unmapped cells on generic sheets without a catalog schema.
      const used = new Set(spec.fieldMappings.flatMap(rule => rule.sourceColumns));
      for (const [key, value] of cells) {
        if (used.has(key)) continue;
        let name = key;
        while (name in record || ["sku", "upsert_action", "protected_fields_preserved", "source_csv_lines"].includes(name)) name = "source_" + name;
        record[name] = value;
      }
    }

    // Normalize primary key
    const rawPk = Object.hasOwn(record, spec.primaryKeyField) ? record[spec.primaryKeyField] : null;
    const normalizedKey =
      rawPk === null || rawPk === undefined ? "" : normalizeSku(String(rawPk), spec.keyNormalization);
    record[spec.primaryKeyField] = normalizedKey;
    if (normalizedKey) {
      feedPresentKeys.add(normalizedKey);
    }

    // Apply row filters before validation/dedup so intentional exclusions (e.g. "ignore stock < 2") skip cleanly,
    // while never allowing negative corrupt stock/money (< 0) to masquerade as a low-stock skip.
    let filteredOut = false;
    for (let f = 0; f < spec.rowFilters.length; f++) {
      const filter = spec.rowFilters[f];
      const candidateVal = record[filter.fieldOrColumn];
      if (
        filter.action === "skip" &&
        (filter.operator === "lt" || filter.operator === "lte") &&
        typeof candidateVal === "number" &&
        candidateVal < 0
      ) {
        continue;
      }
      if (matchesFilter(filter, record, rawRow)) {
        if (filter.action === "skip") {
          skippedRows.push({
            sourceRowNumber,
            reason: filter.reason,
            rawSku: normalizedKey || undefined,
          });
          filteredOut = true;
          break;
        } else {
          parseErrors.push({
            field: filter.fieldOrColumn,
            code: "FILTER_QUARANTINE",
            message: filter.reason,
          });
        }
      }
    }
    if (filteredOut) continue;

    if (!normalizedKey && strict) {
      missingKeyHint ??= (keySource
        ? `Fill in the primary key column "${keySource.slice(0, 96)}" or remap it`
        : "Map a non-empty identifier column") +
        ` using primaryKeyField when compiling. Detected headers: ${summarizeHeaders(Object.keys(rawRow)).join(", ")}.`;
      parseErrors.push({
        field: spec.primaryKeyField,
        code: "MISSING_PRIMARY_KEY",
        message: missingKeyHint,
      });
    }

    const validationErrors = validateRecord(record, rawRow, spec);
    if (!normalizedKey && !strict && !validationErrors.some(error => error.field === spec.primaryKeyField)) {
      validationErrors.push({ field: spec.primaryKeyField, code: "REQUIRED_FIELD_MISSING", message: "Fill the blank identifier in " + keySource });
    }
    const allErrors = parseErrors.length > 0 ? [...parseErrors, ...validationErrors] : validationErrors;

    if (allErrors.length > 0) {
      quarantinedRows.push({
        classification: "QUARANTINED_ERROR",
        sourceRowNumber,
        normalizedKey: normalizedKey || undefined,
        rawRow,
        partialRecord: record,
        errors: allErrors,
      });
      continue;
    }

    // Deduplication
    const existingCandidate = dedupMap.get(normalizedKey);
    if (!existingCandidate) {
      dedupMap.set(normalizedKey, {
        normalizedKey,
        sourceRowNumbers: [sourceRowNumber],
        mergedDuplicateCount: 0,
        rawRow,
        record,
      });
    } else if (strict || spec.dedupStrategy === "quarantine_duplicates") {
      quarantinedRows.push({
        classification: "QUARANTINED_ERROR",
        sourceRowNumber,
        normalizedKey,
        rawRow,
        partialRecord: record,
        errors: [
          {
            field: spec.primaryKeyField,
            code: "DUPLICATE_PRIMARY_KEY",
            conflictsWithRow: existingCandidate.sourceRowNumbers[0],
            message: `Normalized key matches earlier row ${existingCandidate.sourceRowNumbers[0]}.`,
          },
        ],
      });
    } else if (spec.dedupStrategy === "keep_first") {
      existingCandidate.sourceRowNumbers.push(sourceRowNumber);
      existingCandidate.mergedDuplicateCount++;
      duplicatesMergedCount++;
    } else if (spec.dedupStrategy === "keep_last") {
      existingCandidate.sourceRowNumbers.push(sourceRowNumber);
      existingCandidate.mergedDuplicateCount++;
      existingCandidate.record = record;
      existingCandidate.rawRow = rawRow;
      duplicatesMergedCount++;
    } else {
      // merge_non_empty_sum_inventory
      existingCandidate.sourceRowNumbers.push(sourceRowNumber);
      existingCandidate.mergedDuplicateCount++;
      duplicatesMergedCount++;

      for (const [k, incomingVal] of Object.entries(record)) {
        if (INVENTORY_SUM_FIELDS.has(k)) {
          const curQty = typeof existingCandidate.record[k] === "number" ? (existingCandidate.record[k] as number) : 0;
          const addQty = typeof incomingVal === "number" ? incomingVal : 0;
          existingCandidate.record[k] = curQty + addQty;
        } else {
          const curVal = existingCandidate.record[k];
          const curEmpty = curVal === null || curVal === undefined || String(curVal).trim() === "";
          const incEmpty = incomingVal === null || incomingVal === undefined || String(incomingVal).trim() === "";
          if (curEmpty && !incEmpty) {
            existingCandidate.record[k] = incomingVal;
          }
        }
      }
    }
  }

  // Shopify Parent Product + Variant Grouping
  const variantGroupMap = new Map<string, VariantGroupSummary>();
  if (spec.targetPlatform === "shopify" && spec.shopifyVariantGrouping?.enabled) {
    const vg = spec.shopifyVariantGrouping;
    for (const candidate of dedupMap.values()) {
      const rec = candidate.record;
      const rawTitle = String(rec.title ?? "");
      const cleanedTitle =
        vg.stripVariantSuffixFromTitle !== false ? cleanParentProductTitle(rawTitle) : trimCollapseWhitespace(rawTitle);
      if (cleanedTitle) {
        rec.title = cleanedTitle;
      }

      let handle = rec.handle ? slugifyHandle(String(rec.handle)) : "";
      if (!handle && vg.groupByColumn && candidate.rawRow[vg.groupByColumn]) {
        handle = slugifyHandle(candidate.rawRow[vg.groupByColumn]);
      }
      if (!handle && cleanedTitle) {
        handle = slugifyHandle(cleanedTitle);
      }
      if (!handle) {
        handle = slugifyHandle(candidate.normalizedKey);
      }
      rec.handle = handle;
      const option1 = String(rec.option1_name || vg.option1Name || "Color");
      const option2 = String(rec.option2_name || vg.option2Name || "");
      rec.option1_name = option1;
      if (option2 && rec.option2_value) rec.option2_name = option2;

      const existingGroup = variantGroupMap.get(handle);
      const qty = typeof rec.inventory_qty === "number" ? rec.inventory_qty : 0;
      if (!existingGroup) {
        const optNames = [option1];
        if (option2 && rec.option2_value) optNames.push(option2);
        variantGroupMap.set(handle, {
          handle,
          title: cleanedTitle || handle,
          vendor: String(rec.vendor ?? ""),
          optionNames: optNames,
          variantCount: 1,
          totalInventory: qty,
          variantSkus: [candidate.normalizedKey],
        });
      } else {
        existingGroup.variantCount++;
        existingGroup.totalInventory += qty;
        existingGroup.variantSkus.push(candidate.normalizedKey);
        if (option2 && rec.option2_value && !existingGroup.optionNames.includes(option2)) {
          existingGroup.optionNames.push(option2);
        }
      }
    }
  }

  // Index existing target snapshot for Upsert & Diff Planning
  const existingByKey = new Map<string, Record<string, string | number | null>>();
  for (let e = 0; e < existingSnapshot.length; e++) {
    const rawExisting = existingSnapshot[e];
    const pkRaw = rawExisting[spec.primaryKeyField];
    if (pkRaw === null || pkRaw === undefined) continue;
    const normKey = normalizeSku(String(pkRaw), spec.keyNormalization);
    if (!normKey) continue;

    const normalizedExisting: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(rawExisting)) {
      normalizedExisting[k] = normalizeExistingValue(v);
    }
    normalizedExisting[spec.primaryKeyField] = normKey;
    existingByKey.set(normKey, normalizedExisting);
  }

  const protectedSet = new Set(spec.upsertPolicy.protectedFields);
  const tolerance = spec.upsertPolicy.numericTolerance ?? 0.005;
  const plannedRows: PlannedRow[] = [];
  const seenKeys = new Set<string>();

  let createCount = 0;
  let updateCount = 0;
  let unchangedCount = 0;
  let archiveMissingCount = 0;
  let protectedFieldsPreservedCount = 0;

  // Determine the full set of target fields to compare during diffing
  const mappedFields = new Set<string>(spec.fieldMappings.map((m) => m.targetField));
  if (spec.targetPlatform === "shopify" && spec.shopifyVariantGrouping?.enabled) {
    mappedFields.add("handle");
  }

  for (const candidate of dedupMap.values()) {
    seenKeys.add(candidate.normalizedKey);
    const existingRecord = existingByKey.get(candidate.normalizedKey);

    if (!existingRecord) {
      createCount++;
      plannedRows.push({
        classification: "CREATE",
        normalizedKey: candidate.normalizedKey,
        sourceRowNumbers: candidate.sourceRowNumbers,
        mergedDuplicateCount: candidate.mergedDuplicateCount,
        record: candidate.record,
        fieldDiffs: [],
        protectedFieldsPreserved: [],
        parentHandle: typeof candidate.record.handle === "string" ? candidate.record.handle : undefined,
      });
      continue;
    }

    const finalRecord: Record<string, string | number | null> = { ...candidate.record };
    const protectedFieldsPreserved: string[] = [];

    // Enforce protected fields (e.g., never overwrite manual descriptions on UPDATE)
    for (const pf of protectedSet) {
      const existingVal = existingRecord[pf];
      const hasExistingContent =
        existingVal !== null && existingVal !== undefined && String(existingVal).trim() !== "";
      if (hasExistingContent) {
        if (!valuesAreEquivalent(existingVal, finalRecord[pf], tolerance)) {
          protectedFieldsPreserved.push(pf);
        }
        finalRecord[pf] = existingVal;
      }
    }

    if (protectedFieldsPreserved.length > 0) {
      protectedFieldsPreservedCount++;
    }

    const fieldDiffs: FieldDiff[] = [];
    for (const field of mappedFields) {
      if (field === spec.primaryKeyField) continue;
      const beforeVal = existingRecord[field] ?? null;
      const afterVal = finalRecord[field] ?? null;
      if (!valuesAreEquivalent(beforeVal, afterVal, tolerance)) {
        fieldDiffs.push({
          field,
          before: beforeVal,
          after: afterVal,
        });
      }
    }

    if (fieldDiffs.length === 0) {
      unchangedCount++;
      plannedRows.push({
        classification: "UNCHANGED",
        normalizedKey: candidate.normalizedKey,
        sourceRowNumbers: candidate.sourceRowNumbers,
        mergedDuplicateCount: candidate.mergedDuplicateCount,
        record: finalRecord,
        existingRecord,
        fieldDiffs: [],
        protectedFieldsPreserved,
        parentHandle: typeof finalRecord.handle === "string" ? finalRecord.handle : undefined,
      });
    } else {
      updateCount++;
      plannedRows.push({
        classification: "UPDATE",
        normalizedKey: candidate.normalizedKey,
        sourceRowNumbers: candidate.sourceRowNumbers,
        mergedDuplicateCount: candidate.mergedDuplicateCount,
        record: finalRecord,
        existingRecord,
        fieldDiffs,
        protectedFieldsPreserved,
        parentHandle: typeof finalRecord.handle === "string" ? finalRecord.handle : undefined,
      });
    }
  }

  // Handle existing target items absent from the new supplier drop
  if (!generated && !options?.disableArchiveMissing && spec.upsertPolicy.missingFromFeedPolicy === "archive_missing") {
    for (const [existingKey, existingRecord] of existingByKey.entries()) {
      if (seenKeys.has(existingKey) || feedPresentKeys.has(existingKey)) continue;
      const curStatus = String(existingRecord.status ?? "").toLowerCase();
      if (curStatus === "archived" || curStatus === "discontinued") continue;

      const archivedStatus = spec.targetPlatform === "shopify" ? "archived" : "Discontinued";
      const archivedRecord: Record<string, string | number | null> = {
        ...existingRecord,
        status: archivedStatus,
      };
      archiveMissingCount++;
      plannedRows.push({
        classification: "ARCHIVE_MISSING",
        normalizedKey: existingKey,
        sourceRowNumbers: [],
        mergedDuplicateCount: 0,
        record: archivedRecord,
        existingRecord,
        fieldDiffs: [
          {
            field: "status",
            before: existingRecord.status ?? null,
            after: archivedStatus,
          },
        ],
        protectedFieldsPreserved: [],
        parentHandle: typeof existingRecord.handle === "string" ? existingRecord.handle : undefined,
      });
    }
  }

  const durationMs = Math.max(0.05, Math.round((performance.now() - t0) * 100) / 100);
  const throughputRowsPerSec =
    rows.length > 0 ? Math.round((rows.length / (durationMs / 1000))) : 0;

  const warnings: string[] = [];
  if (generated) {
    warnings.push("No identifier column found. Added _clearsync_row_id from row contents. Editing a row changes its ID. Missing items will not be archived.");
  }
  if (nativeCsv && keySource === "Handle") {
    warnings.push("Variant SKU is blank — rows were keyed by Handle. Multi-size variants sharing a Handle are quarantined as duplicate keys until Variant SKU is populated.");
  }

  return {
    ...(warnings.length > 0 && { warnings }),
    specName: spec.name,
    targetPlatform: spec.targetPlatform,
    summary: {
      totalInputRows: rows.length,
      skippedByFilterCount: skippedRows.length,
      duplicatesMergedCount,
      uniqueValidKeysCount: dedupMap.size,
      createCount,
      updateCount,
      unchangedCount,
      archiveMissingCount,
      quarantinedErrorCount: quarantinedRows.length,
      protectedFieldsPreservedCount,
      apiCallsSavedCount: unchangedCount + duplicatesMergedCount + skippedRows.length,
      variantGroupsCount: variantGroupMap.size,
      durationMs,
      throughputRowsPerSec,
    },
    plannedRows,
    quarantinedRows,
    skippedRows,
    variantGroups: Array.from(variantGroupMap.values()),
  };
}
