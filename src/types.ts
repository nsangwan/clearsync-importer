export type TargetPlatform = "shopify" | "monday";

export type FieldDataType =
  | "sku"
  | "string"
  | "html"
  | "money"
  | "integer"
  | "weight_grams"
  | "date"
  | "enum";

export interface TargetFieldSpec {
  key: string;
  label: string;
  type: FieldDataType;
  required?: boolean;
  description: string;
  enumValues?: string[];
  synonyms: string[];
  defaultProtected?: boolean;
}

export type CurrencyCode = "USD" | "EUR" | "GBP" | "INR" | "CAD" | "AUD" | "CHF" | "JPY";

export type MoneyRoundingMode =
  | "two_decimals"
  | "ceil_99"
  | "nearest_99"
  | "ceil_95"
  | "nearest_integer"
  | "none";

export type WeightUnit = "g" | "kg" | "oz" | "lb";

export type TransformStep =
  | { kind: "trim_collapse_whitespace" }
  | {
      kind: "normalize_sku";
      stripHyphens?: boolean;
      stripSpaces?: boolean;
      stripLeadingZeros?: boolean;
      caseFold?: "upper" | "lower" | "none";
      stripPrefix?: string;
    }
  | { kind: "case_transform"; mode: "title" | "upper" | "lower" }
  | { kind: "slugify_handle" }
  | {
      kind: "clean_parent_title";
      stripTrailingVariantTokens?: boolean;
    }
  | {
      kind: "parse_money";
      defaultSourceCurrency?: CurrencyCode;
      targetCurrency?: CurrencyCode;
      fxRatesToUsd?: Partial<Record<CurrencyCode, number>>;
      multiplier?: number;
      addFixed?: number;
      rounding?: MoneyRoundingMode;
    }
  | {
      kind: "normalize_weight";
      defaultSourceUnit?: WeightUnit;
      targetUnit?: WeightUnit;
    }
  | {
      kind: "normalize_date";
      dayFirst?: boolean;
    }
  | {
      kind: "parse_integer";
      zeroWords?: string[];
    }
  | {
      kind: "map_enum";
      mapping: Record<string, string>;
      fallback?: string;
    }
  | {
      kind: "default_value";
      value: string | number;
    };

export type ValidatorRule =
  | { kind: "required" }
  | { kind: "positive_number"; allowZero?: boolean }
  | { kind: "integer_range"; min?: number; max?: number }
  | { kind: "iso_date" }
  | { kind: "allowed_values"; values: string[] }
  | { kind: "price_gte_cost"; costField: string };

export interface SplitExtractionRule {
  delimiter: string;
  partIndex: number;
  trim?: boolean;
}

export interface FieldMappingRule {
  targetField: string;
  sourceColumns: string[];
  joinSeparator?: string;
  splitExtraction?: SplitExtractionRule;
  transforms: TransformStep[];
  validators: ValidatorRule[];
}

export interface RowFilterRule {
  fieldOrColumn: string;
  operator: "gte" | "gt" | "lte" | "lt" | "eq" | "neq" | "not_empty" | "in" | "not_in";
  value?: string | number | Array<string | number>;
  action: "skip" | "quarantine";
  reason: string;
}

export interface KeyNormalizationPolicy {
  stripHyphens: boolean;
  stripSpaces: boolean;
  stripLeadingZeros: boolean;
  caseFold: "upper" | "lower" | "none";
  stripPrefix?: string;
}

export type DedupStrategy =
  | "merge_non_empty_sum_inventory"
  | "keep_first"
  | "keep_last"
  | "quarantine_duplicates";

export interface ShopifyVariantGroupingPolicy {
  enabled: boolean;
  groupByColumn?: string;
  deriveHandleFromTitle?: boolean;
  stripVariantSuffixFromTitle?: boolean;
  nativeShopifyCsv?: boolean;
  option1Name: string;
  option2Name?: string;
  option3Name?: string;
}

export interface UpsertPolicy {
  protectedFields: string[];
  missingFromFeedPolicy: "ignore" | "archive_missing";
  numericTolerance: number;
}

export interface PipelineSpec {
  version: "2027.1";
  name: string;
  targetPlatform: TargetPlatform;
  compiledBy: "workers_ai_llama_3_3_70b" | "deterministic_compiler" | "drift_healer";
  userInstruction?: string;
  primaryKeyField: string;
  strictPrimaryKey?: boolean;
  strictMode?: boolean;
  keyNormalization: KeyNormalizationPolicy;
  dedupStrategy: DedupStrategy;
  shopifyVariantGrouping?: ShopifyVariantGroupingPolicy;
  rowFilters: RowFilterRule[];
  fieldMappings: FieldMappingRule[];
  upsertPolicy: UpsertPolicy;
  notes: string[];
}

export type RowClassification =
  | "CREATE"
  | "UPDATE"
  | "UNCHANGED"
  | "ARCHIVE_MISSING"
  | "QUARANTINED_ERROR";

export interface FieldDiff {
  field: string;
  before: string | number | null;
  after: string | number | null;
}

export interface RowValidationError {
  conflictsWithRow?: number;
  field: string;
  code: string;
  message: string;
  rawValue?: string;
}

export interface PlannedRow {
  classification: "CREATE" | "UPDATE" | "UNCHANGED" | "ARCHIVE_MISSING";
  normalizedKey: string;
  sourceRowNumbers: number[];
  mergedDuplicateCount: number;
  record: Record<string, string | number | null>;
  existingRecord?: Record<string, string | number | null>;
  fieldDiffs: FieldDiff[];
  protectedFieldsPreserved: string[];
  parentHandle?: string;
}

export interface QuarantinedRow {
  classification: "QUARANTINED_ERROR";
  sourceRowNumber: number;
  normalizedKey?: string;
  rawRow: Record<string, string>;
  partialRecord: Record<string, string | number | null>;
  errors: RowValidationError[];
}

export interface SkippedFilterRow {
  sourceRowNumber: number;
  reason: string;
  rawSku?: string;
}

export interface VariantGroupSummary {
  handle: string;
  title: string;
  vendor: string;
  optionNames: string[];
  variantCount: number;
  totalInventory: number;
  variantSkus: string[];
}

export interface PipelineSummaryMetrics {
  totalInputRows: number;
  skippedByFilterCount: number;
  duplicatesMergedCount: number;
  uniqueValidKeysCount: number;
  createCount: number;
  updateCount: number;
  unchangedCount: number;
  archiveMissingCount: number;
  quarantinedErrorCount: number;
  protectedFieldsPreservedCount: number;
  apiCallsSavedCount: number;
  variantGroupsCount: number;
  durationMs: number;
  throughputRowsPerSec: number;
}

export interface PipelineRunResult {
  warnings?: string[];
  specName: string;
  targetPlatform: TargetPlatform;
  summary: PipelineSummaryMetrics;
  plannedRows: PlannedRow[];
  quarantinedRows: QuarantinedRow[];
  skippedRows: SkippedFilterRow[];
  variantGroups: VariantGroupSummary[];
}

export interface ColumnRemapDecision {
  oldHeader: string;
  newHeader: string;
  targetFields: string[];
  confidence: number;
  reason: string;
}

export interface DriftHealReport {
  driftDetected: boolean;
  unchangedHeaders: string[];
  missingHeaders: string[];
  addedHeaders: string[];
  remappedColumns: ColumnRemapDecision[];
  addedIgnoredColumns: string[];
  unmappedFields: string[];
  sampleVerification: {
    testedRows: number;
    validRows: number;
    quarantinedRows: number;
    verifiedZeroUnexpectedQuarantines: boolean;
  };
  healedSpec: PipelineSpec;
  healedBy: "workers_ai_plus_signature" | "deterministic_signature";
}

export interface ParsedTabularDataset {
  format: "csv" | "tsv" | "semicolon_csv" | "pipe_csv" | "json" | "jsonl" | "xlsx";
  headers: string[];
  rows: Record<string, string>[];
  rowNumbers?: number[];
  sheetNames?: string[];
  activeSheet?: string;
  headerRowNumber?: number;
  skippedPreambleLines?: number;
}

export interface WorkspaceRowOverride {
  sourceRowNumber: number;
  action: "patch" | "skip";
  cells?: Record<string, string>;
  reason?: string;
}

export type WorkspaceMutation =
  | {
      kind: "remap_column";
      targetField: string;
      sourceColumn: string;
      splitDelimiter?: string;
      splitPartIndex?: number;
    }
  | {
      kind: "update_pricing_rule";
      markupMultiplier?: number;
      rounding?: MoneyRoundingMode;
      targetCurrency?: CurrencyCode;
      addFixed?: number;
    }
  | {
      kind: "update_policy";
      dedupStrategy?: DedupStrategy;
      protectedFields?: string[];
      missingFromFeedPolicy?: "ignore" | "archive_missing";
      primaryKeyField?: string;
      stripLeadingZeros?: boolean;
      addFilter?: RowFilterRule;
      clearFilters?: boolean;
    }
  | {
      kind: "patch_quarantined_row";
      sourceRowNumber: number;
      cells: Record<string, string>;
      reason?: string;
    }
  | {
      kind: "skip_quarantined_row";
      sourceRowNumber: number;
      reason: string;
    }
  | {
      kind: "switch_sheet";
      sheetName: string;
    };

export interface WorkspaceReadinessCounts {
  totalInputRows: number;
  readyToImportCount: number;
  createCount: number;
  updateCount: number;
  unchangedCount: number;
  archiveMissingCount: number;
  skippedByFilterCount: number;
  quarantinedErrorCount: number;
  duplicatesMergedCount: number;
  protectedFieldsPreservedCount: number;
}

export interface WorkspaceProposalSummary {
  proposalId: string;
  expectedRevision: number;
  title: string;
  explanation: string;
  mutation: WorkspaceMutation;
  affectedExamples: string[];
  dryRunImpact: {
    before: WorkspaceReadinessCounts;
    after: WorkspaceReadinessCounts;
  };
  status: "pending" | "applied" | "dismissed" | "expired";
  createdAt: string;
}

export interface WorkspaceAuditEntry {
  id: string;
  revision: number;
  actor: "user" | "agent_confirmed" | "system";
  actionType: string;
  summary: string;
  before: WorkspaceReadinessCounts;
  after: WorkspaceReadinessCounts;
  createdAt: string;
}

export interface SyncProfileRecord {
  id: string;
  name: string;
  targetPlatform: TargetPlatform;
  headers: string[];
  spec: PipelineSpec;
  createdAt: string;
  updatedAt: string;
}

export interface SyncRunLogRecord {
  id: string;
  profileId: string | null;
  targetPlatform: TargetPlatform;
  totalInputRows: number;
  createCount: number;
  updateCount: number;
  unchangedCount: number;
  archiveMissingCount: number;
  quarantinedCount: number;
  durationMs: number;
  createdAt: string;
}

export type PlanTier = "starter" | "free" | "pro" | "business";

export interface WorkspaceEntitlement {
  workspaceId: string;
  tier: PlanTier;
  billingProvider: "none" | "polar" | "dodo" | "monday_marketplace";
  monthKey: string;
  aiTokensUsed: number;
  aiTokensCap: number;
  rowsSyncedThisMonth: number;
  rowsCap: number;
  packRows?: number;
  updatedAt: string;
}

export const DEFAULT_FX_TO_USD: Record<CurrencyCode, number> = {
  USD: 1,
  EUR: 1.08,
  GBP: 1.27,
  INR: 0.012,
  CAD: 0.74,
  AUD: 0.66,
  CHF: 1.13,
  JPY: 0.0065,
};

export const SHOPIFY_TARGET_SCHEMA: TargetFieldSpec[] = [
  {
    key: "sku",
    label: "Variant SKU",
    type: "sku",
    required: true,
    description: "Canonical deduplicated SKU used as upsert primary key",
    synonyms: ["sku", "variant sku", "item_sku", "article_no", "art_nr", "supplier_ref", "product_code", "part_no", "mpn", "ref"],
  },
  {
    key: "handle",
    label: "Product Handle",
    type: "string",
    description: "URL-safe Shopify handle grouping sibling color/size variants",
    synonyms: ["handle", "slug", "style_code", "parent_sku", "model_code", "style", "family"],
  },
  {
    key: "title",
    label: "Product Title",
    type: "string",
    required: true,
    description: "Clean customer-facing parent product title",
    synonyms: ["title", "product_title", "item title", "material name", "item designation", "name", "product_name", "item_name", "article_name", "designation"],
  },
  {
    key: "body_html",
    label: "Body (HTML) Description",
    type: "html",
    description: "Product merchandising copy (commonly protected from supplier overwrite)",
    synonyms: ["body_html", "body (html)", "description", "long_description", "product_description", "details", "copy", "notes"],
    defaultProtected: true,
  },
  {
    key: "vendor",
    label: "Vendor / Brand",
    type: "string",
    description: "Brand or supplier name",
    synonyms: ["vendor", "brand", "manufacturer", "supplier", "maker"],
  },
  {
    key: "product_type",
    label: "Product Type",
    type: "string",
    description: "Catalog taxonomy / category",
    synonyms: ["product_type", "type", "category", "department", "product_category", "group"],
  },
  {
    key: "tags",
    label: "Tags",
    type: "string",
    description: "Comma-separated Shopify tags",
    synonyms: ["tags", "keywords", "season", "collection"],
  },
  {
    key: "option1_value",
    label: "Option 1 Value (e.g. Color)",
    type: "string",
    description: "Primary variant option value (often split from Variant column)",
    synonyms: ["option1_value", "option1 value", "color", "colour", "finish", "shade", "variant", "color / size", "color_size", "options"],
  },
  {
    key: "option2_value",
    label: "Option 2 Value (e.g. Size)",
    type: "string",
    description: "Secondary variant option value (often split from Variant column)",
    synonyms: ["option2_value", "option2 value", "size", "dimension", "fit", "variant", "color / size", "color_size", "options"],
  },
  {
    key: "cost_per_item",
    label: "Cost per Item (Wholesale)",
    type: "money",
    description: "Normalized supplier wholesale unit cost",
    synonyms: ["cost_per_item", "variant cost", "variant cost per item", "wholesale price", "net unit cost", "cost", "wholesale", "wholesale_cost", "unit_cost", "unit_cost_eur", "wholesaleprice", "buy_price", "net_price"],
  },
  {
    key: "price",
    label: "Retail Variant Price",
    type: "money",
    required: true,
    description: "Customer retail price (either mapped directly or derived via markup from cost)",
    synonyms: ["price", "variant price", "retail variant price", "unit selling price", "unit price", "sell price", "retail", "retail_price", "msrp", "rrp", "selling_price", "sale_price", "regular_price"],
  },
  {
    key: "compare_at_price",
    label: "Compare-At Price",
    type: "money",
    description: "Optional strikethrough MSRP",
    synonyms: ["compare_at_price", "variant compare at price", "list_price", "original_price"],
  },
  {
    key: "inventory_qty",
    label: "Inventory Quantity",
    type: "integer",
    required: true,
    description: "Available sellable stock quantity",
    synonyms: ["inventory_qty", "variant inventory qty", "variant inventory quantity", "inventory quantity", "stock quantity", "stock on hand", "inventory on hand", "available stock", "on hand qty", "qty available", "quantity on hand", "stock level", "qty", "quantity", "stock", "stock_qty", "on_hand", "available", "avail_qty", "inventory"],
  },
  {
    key: "weight_grams",
    label: "Variant Grams",
    type: "weight_grams",
    description: "Shipping weight normalized to grams",
    synonyms: ["weight_grams", "variant grams", "weight", "gross_weight", "net_weight", "shipping_weight", "wt"],
  },
  {
    key: "barcode",
    label: "Barcode (EAN / UPC / GTIN)",
    type: "string",
    description: "Global trade item barcode",
    synonyms: ["barcode", "variant barcode", "ean", "ean13", "upc", "gtin", "isbn"],
  },
  {
    key: "status",
    label: "Product Status",
    type: "enum",
    enumValues: ["active", "draft", "archived"],
    description: "Shopify publication status",
    synonyms: ["status", "state", "lifecycle", "availability", "published_status"],
  },
];

export const MONDAY_TARGET_SCHEMA: TargetFieldSpec[] = [
  {
    key: "sku",
    label: "SKU / Part Code",
    type: "sku",
    required: true,
    description: "Unique item key used to match existing monday.com board items",
    synonyms: ["sku", "part_no", "part_number", "item_code", "item_sku", "supplier_ref", "material_id", "code", "ref"],
  },
  {
    key: "item_name",
    label: "Board Item Name",
    type: "string",
    required: true,
    description: "monday.com primary item name",
    synonyms: ["item_name", "name", "title", "product_name", "part_name", "item", "material_name"],
  },
  {
    key: "status",
    label: "Inventory Status Column",
    type: "enum",
    enumValues: ["In Stock", "Low Stock", "Out of Stock", "Discontinued", "Pending QA"],
    description: "monday.com Status label",
    synonyms: ["status", "availability", "stock_status", "state", "supply_state"],
  },
  {
    key: "wholesale_cost",
    label: "Unit Cost (USD)",
    type: "money",
    required: true,
    description: "Normalized supplier cost in board currency",
    synonyms: ["wholesale_cost", "unit_cost", "cost", "buy_price", "supplier_price", "net_cost", "price_eur", "unit_price"],
  },
  {
    key: "retail_price",
    label: "Target Sell Price (USD)",
    type: "money",
    description: "Calculated or mapped sell price with margin",
    synonyms: ["retail_price", "sell_price", "msrp", "list_price", "target_price"],
  },
  {
    key: "stock_qty",
    label: "Available Qty",
    type: "integer",
    required: true,
    description: "Integer stock on hand",
    synonyms: ["stock_qty", "qty", "quantity", "on_hand", "stock", "available", "units", "inventory"],
  },
  {
    key: "weight_grams",
    label: "Unit Weight (g)",
    type: "weight_grams",
    description: "Normalized weight in grams",
    synonyms: ["weight_grams", "weight", "unit_weight", "ship_weight", "mass", "wt"],
  },
  {
    key: "restock_date",
    label: "Next Restock Date",
    type: "date",
    description: "ISO YYYY-MM-DD date for monday.com Date column",
    synonyms: ["restock_date", "eta", "next_delivery", "arrival_date", "ship_date", "available_date", "lead_date"],
  },
  {
    key: "supplier_name",
    label: "Supplier / Vendor",
    type: "string",
    description: "Vendor name column",
    synonyms: ["supplier_name", "supplier", "vendor", "manufacturer", "distributor", "brand"],
  },
  {
    key: "category",
    label: "Category / Group",
    type: "string",
    description: "Department or product line",
    synonyms: ["category", "department", "line", "product_group", "type", "segment"],
  },
  {
    key: "warehouse_code",
    label: "Warehouse Location",
    type: "string",
    description: "Warehouse or bin location",
    synonyms: ["warehouse_code", "warehouse", "location", "depot", "bin", "facility"],
  },
  {
    key: "description",
    label: "Ops Notes / Description",
    type: "string",
    description: "Long-text notes column (protected by default so supplier drops never wipe buyer notes)",
    synonyms: ["description", "notes", "ops_notes", "buyer_notes", "comments", "remarks", "spec"],
    defaultProtected: true,
  },
];

export function getTargetSchema(platform: TargetPlatform): TargetFieldSpec[] {
  return platform === "shopify" ? SHOPIFY_TARGET_SCHEMA : MONDAY_TARGET_SCHEMA;
}
