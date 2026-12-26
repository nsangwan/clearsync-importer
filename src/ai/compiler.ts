import {
  getTargetSchema,
  type CurrencyCode,
  type FieldMappingRule,
  type MoneyRoundingMode,
  type PipelineSpec,
  type RowFilterRule,
  type TargetFieldSpec,
  type TargetPlatform,
  type TransformStep,
  type ValidatorRule,
} from "../types";
import { detectCurrencyFromText } from "../pipeline/transforms";

export function tokenizeHeader(header: string): string[] {
  return header
    .toLowerCase()
    .replace(/€/g, " eur ")
    .replace(/\$/g, " usd ")
    .replace(/£/g, " gbp ")
    .replace(/₹/g, " inr ")
    .replace(/#/g, " number ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export interface ColumnValueProfile {
  header: string;
  nonEmptyCount: number;
  moneyRatio: number;
  detectedCurrency: CurrencyCode | null;
  weightRatio: number;
  integerRatio: number;
  dateRatio: number;
  slashPairRatio: number;
  skuLikeRatio: number;
  avgLength: number;
}

export function profileSampleColumns(
  headers: string[],
  sampleRows: Record<string, string>[]
): Map<string, ColumnValueProfile> {
  const sample = sampleRows.slice(0, 25);
  const map = new Map<string, ColumnValueProfile>();

  for (const h of headers) {
    let nonEmpty = 0;
    let moneyHits = 0;
    let weightHits = 0;
    let intHits = 0;
    let dateHits = 0;
    let slashHits = 0;
    let skuHits = 0;
    let totalLen = 0;
    let detectedCurrency: CurrencyCode | null = null;

    const currencyHeader = h.replace(/_/g, " ");
    if (/[€£₹$]|\b(?:EUR|GBP|INR|USD|CAD|AUD)\b/i.test(currencyHeader)) {
      detectedCurrency = detectCurrencyFromText(currencyHeader);
    }

    for (const row of sample) {
      const rawVal = Object.hasOwn(row, h) ? row[h] : undefined;
      const raw = (rawVal === null || rawVal === undefined ? "" : String(rawVal)).trim();
      if (!raw) continue;
      nonEmpty++;
      totalLen += raw.length;

      if (/[€$£₹]|\b(?:EUR|USD|GBP|INR)\b/i.test(raw) || /^\d+[.,]\d{2}$/.test(raw) || /^\d{1,3}(?:[.,]\d{3})+[.,]\d{2}$/.test(raw)) {
        moneyHits++;
        if (!detectedCurrency && /[€$£₹]|\b(?:EUR|USD|GBP|INR)\b/i.test(raw)) {
          detectedCurrency = detectCurrencyFromText(raw);
        }
      }
      if (/^[+-]?\d+(?:[.,]\d+)?\s*(?:g|gr|gram|grams|kg|kgs|oz|ozs|lb|lbs)\b/i.test(raw)) {
        weightHits++;
      }
      if (/^(?:[+-]?\d+(?:\s*(?:pcs|units))?|out of stock|oos|sold out|backorder)$/i.test(raw)) {
        intHits++;
      }
      if (
        /^\d{4}-\d{2}-\d{2}/.test(raw) ||
        /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(raw) ||
        /^4[567]\d{3}$/.test(raw)
      ) {
        dateHits++;
      }
      if (/^[^/]{1,30}\s*\/\s*[^/]{1,20}$/.test(raw) && !/^\d{1,2}\/\d{1,2}/.test(raw)) {
        slashHits++;
      }
      if (/^[A-Za-z0-9][A-Za-z0-9\-_ ]{2,24}$/.test(raw) && /\d/.test(raw)) {
        skuHits++;
      }
    }

    const denom = Math.max(1, nonEmpty);
    map.set(h, {
      header: h,
      nonEmptyCount: nonEmpty,
      moneyRatio: moneyHits / denom,
      detectedCurrency,
      weightRatio: weightHits / denom,
      integerRatio: intHits / denom,
      dateRatio: dateHits / denom,
      slashPairRatio: slashHits / denom,
      skuLikeRatio: skuHits / denom,
      avgLength: nonEmpty > 0 ? totalLen / nonEmpty : 0,
    });
  }

  return map;
}

export function scoreHeaderToTargetField(
  header: string,
  profile: ColumnValueProfile | undefined,
  field: TargetFieldSpec
): number {
  const normHeader = header.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  // A substring like "stock" in "In stock?" or "price" in "Compare At Price"
  // cannot establish a required Shopify value. Allow currency-qualified amounts.
  if (["title", "price", "inventory_qty", "cost_per_item"].includes(field.key)) {
    const name = field.type === "money" ? normHeader.replace(/_(usd|eur|gbp|cad|aud|inr)$/, "") : normHeader;
    const compact = name.replace(/_/g, "");
    if (compact === field.key.replace(/_/g, "")) return 150;
    if (compact === "variantprice" && field.key === "price" ||
        compact === "variantinventoryqty" && field.key === "inventory_qty") return 140;
    return field.synonyms.some(alias => alias.replace(/[ _]/g, "") === compact) ? 100 : 0;
  }
  const headerTokens = new Set(tokenizeHeader(header));
  let bestSynonymScore = 0;

  for (const syn of [field.key, ...field.synonyms]) {
    const normSyn = syn.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    if (normHeader === normSyn) {
      bestSynonymScore = Math.max(bestSynonymScore, 100);
      continue;
    }
    if (normHeader.includes(normSyn) || normSyn.includes(normHeader)) {
      bestSynonymScore = Math.max(bestSynonymScore, 76);
    }
    const synTokens = tokenizeHeader(syn);
    if (synTokens.length > 0) {
      let overlap = 0;
      for (const t of synTokens) {
        if (headerTokens.has(t)) overlap++;
      }
      if (overlap > 0) {
        const tokenScore = (overlap / Math.max(synTokens.length, headerTokens.size)) * 72;
        bestSynonymScore = Math.max(bestSynonymScore, tokenScore);
      }
    }
  }

  if (bestSynonymScore === 0) return 0;

  // Boost or penalize using value-profile evidence
  let typeBonus = 0;
  if (profile && profile.nonEmptyCount > 0) {
    if (field.type === "money") {
      typeBonus += profile.moneyRatio >= 0.5 ? 20 : -10;
    } else if (field.type === "weight_grams") {
      typeBonus += profile.weightRatio >= 0.4 ? 25 : 0;
    } else if (field.type === "integer") {
      typeBonus += profile.integerRatio >= 0.5 ? 18 : -10;
    } else if (field.type === "date") {
      typeBonus += profile.dateRatio >= 0.4 ? 25 : -10;
    } else if (field.type === "sku") {
      typeBonus += profile.skuLikeRatio >= 0.5 ? 15 : 0;
    }
  }

  return bestSynonymScore + typeBonus;
}

const MONDAY_STATUS_MAP: Record<string, string> = {
  "in stock": "In Stock",
  instock: "In Stock",
  avail: "In Stock",
  available: "In Stock",
  active: "In Stock",
  ok: "In Stock",
  ready: "In Stock",
  "low stock": "Low Stock",
  low: "Low Stock",
  low_qty: "Low Stock",
  limited: "Low Stock",
  "out of stock": "Out of Stock",
  oos: "Out of Stock",
  backorder: "Out of Stock",
  backordered: "Out of Stock",
  sold_out: "Out of Stock",
  "0": "Out of Stock",
  discontinued: "Discontinued",
  eol: "Discontinued",
  archived: "Discontinued",
  obsolete: "Discontinued",
  pending: "Pending QA",
  "pending qa": "Pending QA",
  qa: "Pending QA",
  draft: "Pending QA",
};

const SHOPIFY_STATUS_MAP: Record<string, string> = {
  active: "active",
  live: "active",
  published: "active",
  avail: "active",
  available: "active",
  "in stock": "active",
  draft: "draft",
  pending: "draft",
  staging: "draft",
  hidden: "draft",
  false: "draft",
  "0": "draft",
  archived: "archived",
  discontinued: "archived",
  eol: "archived",
};

function buildDefaultFieldRule(
  field: TargetFieldSpec,
  sourceColumn: string,
  profile: ColumnValueProfile | undefined,
  targetPlatform: TargetPlatform,
  splitPartIndex?: number,
  splitDelimiter?: string
): FieldMappingRule {
  const transforms: TransformStep[] = [];
  const validators: ValidatorRule[] = [];

  if (field.required) {
    validators.push({ kind: "required" });
  }

  switch (field.type) {
    case "sku": {
      transforms.push({
        kind: "normalize_sku",
        ...keyPolicyForColumn(sourceColumn),
      });
      break;
    }
    case "money": {
      const detectedCurrency = profile?.detectedCurrency ?? "USD";
      transforms.push({
        kind: "parse_money",
        defaultSourceCurrency: detectedCurrency,
        targetCurrency: "USD",
        multiplier: 1,
        rounding: "two_decimals",
      });
      validators.push({ kind: "positive_number", allowZero: false });
      break;
    }
    case "weight_grams": {
      transforms.push({
        kind: "normalize_weight",
        defaultSourceUnit: /\blbs?\b/i.test(sourceColumn) ? "lb" : "g",
        targetUnit: "g",
      });
      validators.push({ kind: "positive_number", allowZero: true });
      break;
    }
    case "integer": {
      transforms.push({ kind: "parse_integer" });
      validators.push({ kind: "integer_range", min: 0 });
      break;
    }
    case "date": {
      transforms.push({ kind: "normalize_date", dayFirst: true });
      validators.push({ kind: "iso_date" });
      break;
    }
    case "enum": {
      transforms.push({
        kind: "map_enum",
        mapping: targetPlatform === "shopify" ? SHOPIFY_STATUS_MAP : MONDAY_STATUS_MAP,
        fallback: targetPlatform === "shopify" ? "active" : "In Stock",
      });
      if (field.enumValues) {
        validators.push({ kind: "allowed_values", values: field.enumValues });
      }
      break;
    }
    case "html": {
      transforms.push({ kind: "trim_collapse_whitespace" });
      break;
    }
    default: {
      if (field.key === "handle") {
        transforms.push({ kind: "slugify_handle" });
      } else if (field.key === "title") {
        transforms.push({ kind: "clean_parent_title", stripTrailingVariantTokens: true });
      } else {
        transforms.push({ kind: "trim_collapse_whitespace" });
      }
      break;
    }
  }

  return {
    targetField: field.key,
    sourceColumns: [sourceColumn],
    splitExtraction:
      splitPartIndex !== undefined && splitDelimiter
        ? { delimiter: splitDelimiter, partIndex: splitPartIndex, trim: true }
        : undefined,
    transforms,
    validators,
  };
}

// Match complete names only. Substrings like "id" in "paid" or "code" in
// "postal_code" are unsafe for deduplication and snapshot matching.
const skuAliases = [
  "sku", "variant_sku", "sku_primary", "variantsku", "item_sku", "product_sku", "supplier_sku", "vendor_sku",
  "seller_sku", "merchant_sku", "manufacturer_sku", "mfg_sku",
  "sku_code", "sku_id", "sku_number", "sku_no",
  "part_number", "part_no", "part_code", "mpn", "mpn_reference",
  "mfg_part_number", "manufacturer_part_number", "oem_number", "oem_part_number",
  "article_no", "article_number", "art_nr", "art_no", "art_number", "artikelnummer",
  "supplier_ref", "supplier_ref_no", "ref", "ref_no", "ref_code", "reference_no", "reference_number", "external_ref",
  "product_code", "item_code", "item_number", "item_no", "product_number", "product_no",
  "model_number", "model_no", "model_code", "model",
  "catalog_number", "catalog_no", "cat_no",
  "style_code", "style_number", "style_no", "style_id",
];
const keyAliases = [
  ...skuAliases,
  "id", "item_id", "product_id", "variant_id", "material_id", "article_id", "catalog_id",
  "order_id", "order_number", "order_no", "po_number",
  "customer_id", "account_id", "user_id", "contact_id", "client_id", "company_id",
  "lead_id", "deal_id", "ticket_id", "invoice_id", "invoice_number", "invoice_no",
  "asset_id", "serial_number", "serial_no", "employee_id", "member_id",
  "store_id", "listing_id", "offer_id", "batch_id", "lot_number", "lot_no",
  "external_id", "record_id", "reference_id", "ref_id", "reference",
  "_clearsync_row_id", "uuid", "guid", "uid", "identifier", "primary_key", "pk", "key", "sku_key",
  "code", "upc", "upc_code", "ean", "ean13", "ean_code", "gtin", "gtin13", "gtin_13", "gtin14",
  "asin", "isbn", "isbn13", "isbn_13", "barcode", "ean_barcode", "variant_barcode", "barcode_number",
  "handle", "url_handle", "product_handle", "slug",
  "email", "email_address", "work_email", "contact_email", "customer_email", "user_email",
];

export function keyName(header: string): string {
  const cleaned = header
    .replace(/[\uFEFF\u200B-\u200D]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");
  return tokenizeHeader(cleaned).join("_");
}

function foldedKey(header: string): string {
  return header.trim().toLowerCase().replace(/[ _-]+/g, "_");
}

function keyAliasRank(header: string): number {
  const folded = keyAliases.indexOf(foldedKey(header));
  if (folded >= 0) return folded;
  const exact = keyAliases.indexOf(keyName(header));
  if (exact >= 0) return exact;
  if (header.includes("(") && header.includes(")")) {
    const withoutParens = keyName(header.replace(/\([^()]*\)/g, " "));
    if (withoutParens) {
      return keyAliases.indexOf(withoutParens);
    }
  }
  return -1;
}

// Resolve once across the feed. Never substitute a different identifier for a declared key.
export function matchDeclaredKey(headers: string[], source: string): string | undefined {
  if (headers.includes(source)) return source;
  const expected = foldedKey(source);
  if (!expected || ["__proto__", "constructor", "prototype"].includes(source.trim().toLowerCase())) return;
  const camelName = /^[a-z0-9 _-]+$/i.test(source) ? keyName(source) : "";
  const matches = headers.filter(h => foldedKey(h) === expected ||
    (camelName && /^[a-z0-9 _-]+$/i.test(h) && keyName(h) === camelName));
  return matches.length === 1 ? matches[0] : undefined;
}

export function selectPrimaryKeyColumn(
  headers: string[],
  profiles: Map<string, ColumnValueProfile>,
  explicit?: string
): string | undefined {
  if (typeof explicit === "string" && explicit.trim()) {
    return matchDeclaredKey(headers, explicit);
  }
  const candidates = headers
    .map(header => ({ header, rank: keyAliasRank(header) }))
    .filter(c => c.rank >= 0)
    .sort((a, b) => a.rank - b.rank);
  // Choose once per feed. A partially filled key must never borrow values from another column.
  return candidates.find(c => profiles.get(c.header)?.nonEmptyCount)?.header ?? candidates[0]?.header;
}

// Opaque IDs (especially email addresses) can differ only by punctuation or case.
export function keyPolicyForColumn(header?: string): PipelineSpec["keyNormalization"] {
  const stripped = header && header.includes("(") && header.includes(")")
    ? keyName(header.replace(/\([^()]*\)/g, " "))
    : "";
  const sku = !header || skuAliases.includes(foldedKey(header)) ||
    skuAliases.includes(keyName(header)) || (stripped !== "" && skuAliases.includes(stripped));
  return { stripHyphens: sku, stripSpaces: sku, stripLeadingZeros: false, caseFold: sku ? "upper" : "none" };
}

/**
 * Deterministic Fuzzy Header-Matching & Value-Profile Compiler.
 * Produces a complete, executable PipelineSpec in <2ms without requiring an LLM.
 */
export function compileDeterministicBaselineSpec(
  headers: string[],
  sampleRows: Record<string, string>[],
  targetPlatform: TargetPlatform,
  primaryKeyField?: string
): PipelineSpec {
  return compileProfiledColumns(headers, profileSampleColumns(headers, sampleRows), targetPlatform, primaryKeyField);
}

export function compileProfiledColumns(
  headers: string[],
  profiles: Map<string, ColumnValueProfile>,
  targetPlatform: TargetPlatform,
  primaryKeyField?: string
): PipelineSpec {
  const schema = getTargetSchema(targetPlatform);
  const usedHeaders = new Set<string>();
  const mappings = new Map<string, FieldMappingRule>();
  const notes: string[] = [];

  // Both exporters expect the canonical sku target, regardless of the source name.
  const source = selectPrimaryKeyColumn(headers, profiles, primaryKeyField) ?? primaryKeyField?.trim();
  if (source) {
    const field = schema.find(f => f.key === "sku")!;
    mappings.set("sku", buildDefaultFieldRule(field, source, profiles.get(source), targetPlatform));
    // Keep the native handle/barcode mapping as well when it supplies the key.
    const native = schema.some(f => (f.key === "handle" || f.key === "barcode") &&
      [f.key, ...f.synonyms].some(alias => keyName(alias) === keyName(source)));
    if (!native) usedHeaders.add(source);
  }

  const nativeShopifyCsv = targetPlatform === "shopify" &&
    ["Handle", "Title", "Option1 Value", "Variant Price", "Variant SKU"].every(h => headers.includes(h));
  // WooCommerce leaves Sale price empty unless a product is discounted.
  const regular = headers.find(h => keyName(h) === "regular_price");
  const sale = headers.find(h => keyName(h) === "sale_price");
  if (targetPlatform === "shopify" && regular && sale
      && !headers.some(h => /^(variant_?)?price$/.test(keyName(h)))) {
    const rule = buildDefaultFieldRule(schema.find(f => f.key === "price")!, sale,
      profiles.get(regular), targetPlatform);
    rule.sourceColumns.push(regular);
    mappings.set("price", rule);
    rule.sourceColumns.forEach(h => usedHeaders.add(h));
  }

  // Detect combined "Color / Size" or "Variant" slash-delimited column for Shopify
  let slashVariantColumn: string | null = null;
  if (targetPlatform === "shopify" && !nativeShopifyCsv) {
    for (const h of headers) {
      const prof = profiles.get(h);
      const lower = h.toLowerCase();
      if (
        prof &&
        prof.slashPairRatio >= 0.4 &&
        (lower.includes("variant") ||
          lower.includes("color") ||
          lower.includes("size") ||
          lower.includes("option"))
      ) {
        slashVariantColumn = h;
        break;
      }
    }
  }

  // Greedy highest-confidence bipartite assignment of headers -> target fields
  const candidatePairs: Array<{ header: string; field: TargetFieldSpec; score: number }> = [];
  for (const field of schema) {
    if (field.key === "sku") continue;
    for (const h of headers) {
      const score = scoreHeaderToTargetField(h, profiles.get(h), field);
      if (score >= 38) {
        candidatePairs.push({ header: h, field, score });
      }
    }
  }
  candidatePairs.sort((a, b) => b.score - a.score);

  for (const pair of candidatePairs) {
    if (mappings.has(pair.field.key)) continue;
    if (usedHeaders.has(pair.header)) continue;
    if (
      slashVariantColumn &&
      pair.header === slashVariantColumn &&
      (pair.field.key === "option1_value" || pair.field.key === "option2_value")
    ) {
      continue;
    }

    usedHeaders.add(pair.header);
    mappings.set(
      pair.field.key,
      buildDefaultFieldRule(pair.field, pair.header, profiles.get(pair.header), targetPlatform)
    );
  }

  if (nativeShopifyCsv) {
    const title = mappings.get("title");
    if (title) title.transforms = [{ kind: "trim_collapse_whitespace" }];
    notes.push("Shopify CSV: inherit product fields within each contiguous Handle and quarantine duplicate keys.");
  }

  // Wire slash-delimited variant extraction ("Navy / XL" -> Option1: Color, Option2: Size)
  if (targetPlatform === "shopify" && slashVariantColumn) {
    const opt1Field = schema.find((f) => f.key === "option1_value")!;
    const opt2Field = schema.find((f) => f.key === "option2_value")!;
    if (!mappings.has("option1_value")) {
      mappings.set(
        "option1_value",
        buildDefaultFieldRule(opt1Field, slashVariantColumn, profiles.get(slashVariantColumn), targetPlatform, 0, "/")
      );
    }
    if (!mappings.has("option2_value")) {
      mappings.set(
        "option2_value",
        buildDefaultFieldRule(opt2Field, slashVariantColumn, profiles.get(slashVariantColumn), targetPlatform, 1, "/")
      );
    }
    notes.push(`Auto-split combined variant column "${slashVariantColumn}" on "/" into Color (Option 1) and Size (Option 2).`);
  }

  // If Shopify retail `price` wasn't directly in the feed, derive it from `cost_per_item` with 1.4x retail markup rounded to .99
  if (targetPlatform === "shopify" && !mappings.has("price") && mappings.has("cost_per_item")) {
    const costRule = mappings.get("cost_per_item")!;
    const srcCol = costRule.sourceColumns[0];
    const prof = profiles.get(srcCol);
    mappings.set("price", {
      targetField: "price",
      sourceColumns: [srcCol],
      transforms: [
        {
          kind: "parse_money",
          defaultSourceCurrency: prof?.detectedCurrency ?? "USD",
          targetCurrency: "USD",
          multiplier: 1.45,
          rounding: "ceil_99",
        },
      ],
      validators: [
        { kind: "required" },
        { kind: "positive_number", allowZero: false },
        { kind: "price_gte_cost", costField: "cost_per_item" },
      ],
    });
    notes.push(
      `Derived Shopify retail "price" from wholesale "${srcCol}" with 1.45x markup rounded to .99 psychological pricing.`
    );
  } else if (targetPlatform === "shopify" && mappings.has("price") && mappings.has("cost_per_item")) {
    const priceRule = mappings.get("price")!;
    if (!priceRule.validators.some((v) => v.kind === "price_gte_cost")) {
      priceRule.validators.push({ kind: "price_gte_cost", costField: "cost_per_item" });
    }
  }

  // Default monday retail_price derivation if only wholesale_cost exists
  if (targetPlatform === "monday" && !mappings.has("retail_price") && mappings.has("wholesale_cost")) {
    const costRule = mappings.get("wholesale_cost")!;
    const srcCol = costRule.sourceColumns[0];
    const prof = profiles.get(srcCol);
    mappings.set("retail_price", {
      targetField: "retail_price",
      sourceColumns: [srcCol],
      transforms: [
        {
          kind: "parse_money",
          defaultSourceCurrency: prof?.detectedCurrency ?? "USD",
          targetCurrency: "USD",
          multiplier: 1.35,
          rounding: "ceil_99",
        },
      ],
      validators: [{ kind: "positive_number", allowZero: false }],
    });
    notes.push(`Derived monday.com "retail_price" from "${srcCol}" with +35% markup rounded to .99.`);
  }

  // Ensure default status field exists even if supplier feed omits a status column
  if (!mappings.has("status")) {
    mappings.set("status", {
      targetField: "status",
      sourceColumns: [],
      transforms: [
        {
          kind: "default_value",
          value: targetPlatform === "shopify" ? "active" : "In Stock",
        },
      ],
      validators: [],
    });
  }

  const protectedFields = schema.filter((f) => f.defaultProtected).map((f) => f.key);

  return {
    version: "2027.1",
    name:
      targetPlatform === "shopify"
        ? "Shopify Supplier Feed Normalizer & Variant Upserter"
        : "monday.com Vendor Inventory & Pricing Upserter",
    targetPlatform,
    compiledBy: "deterministic_compiler",
    primaryKeyField: source ? "sku" : "_clearsync_row_id",
    keyNormalization: keyPolicyForColumn(source),
    dedupStrategy: nativeShopifyCsv ? "quarantine_duplicates" : "merge_non_empty_sum_inventory",
    shopifyVariantGrouping:
      targetPlatform === "shopify"
        ? {
            enabled: true,
            deriveHandleFromTitle: true,
            nativeShopifyCsv,
            stripVariantSuffixFromTitle: !nativeShopifyCsv,
            option1Name: "Color",
            option2Name: mappings.has("option2_value") ? "Size" : undefined,
          }
        : undefined,
    rowFilters: [],
    fieldMappings: Array.from(mappings.values()),
    upsertPolicy: {
      protectedFields,
      missingFromFeedPolicy: "archive_missing",
      numericTolerance: 0.005,
    },
    notes,
  };
}

/**
 * Deterministically applies plain-English user exception steering instructions onto a PipelineSpec.
 * Handles splitting columns, markup multipliers & % margins, .99/.95 rounding, stock/price filters,
 * protected fields, SKU leading-zero stripping, deduplication strategy, and missing-item archiving.
 */
export function applyNaturalLanguageSteering(
  baseSpec: PipelineSpec,
  instruction: string,
  availableHeaders: string[]
): PipelineSpec {
  const trimmed = instruction.trim();
  if (!trimmed) return baseSpec;

  const spec: PipelineSpec = JSON.parse(JSON.stringify(baseSpec)) as PipelineSpec;
  spec.userInstruction = trimmed;
  const appliedNotes: string[] = [];

  const findHeaderIgnoreCase = (candidate: string): string | undefined => {
    const clean = candidate.replace(/^[`"']|[`"']$/g, "").trim().toLowerCase();
    return (
      availableHeaders.find((h) => h.toLowerCase() === clean) ??
      availableHeaders.find((h) => h.toLowerCase().includes(clean))
    );
  };

  // 1. Split column rule: e.g. `Split column Variant on / into Color and Size`
  const splitMatch =
    /split\s+(?:column\s+)?[`"']?([A-Za-z0-9_ /()-]+?)[`"']?\s+(?:on|by)\s+[`"']?([/\-|,:;])[`"']?(?:\s+into\s+([A-Za-z0-9_ ]+?)\s+and\s+([A-Za-z0-9_ ]+))?(?:[.,;]|$)/i.exec(
      trimmed
    );
  if (splitMatch) {
    const rawColName = splitMatch[1].trim();
    const delimiter = splitMatch[2];
    const part1Label = (splitMatch[3] ?? "Color").trim();
    const part2Label = (splitMatch[4] ?? "Size").trim();
    const matchedCol = findHeaderIgnoreCase(rawColName) ?? rawColName;

    if (spec.targetPlatform === "shopify") {
      const upsertMapping = (targetField: string, partIndex: number) => {
        const existing = spec.fieldMappings.find((m) => m.targetField === targetField);
        const rule: FieldMappingRule = {
          targetField,
          sourceColumns: [matchedCol],
          splitExtraction: { delimiter, partIndex, trim: true },
          transforms: [{ kind: "trim_collapse_whitespace" }],
          validators: [],
        };
        if (existing) Object.assign(existing, rule);
        else spec.fieldMappings.push(rule);
      };
      upsertMapping("option1_value", 0);
      upsertMapping("option2_value", 1);
      spec.shopifyVariantGrouping = {
        enabled: true,
        deriveHandleFromTitle: true,
        stripVariantSuffixFromTitle: true,
        option1Name: part1Label,
        option2Name: part2Label,
      };
      appliedNotes.push(
        `Split "${matchedCol}" on "${delimiter}" -> Option 1 (${part1Label}) & Option 2 (${part2Label}).`
      );
    }
  }

  // 2. Markup / multiplier & .99 rounding rules:
  // e.g. "apply 1.4x markup to Wholesale Cost", "Add 35% retail markup rounded to .99", "45% margin"
  let multiplier: number | undefined;
  const multMatch = /(\d+(?:\.\d+)?)\s*x\s*(?:retail\s*)?(?:markup|multiplier)/i.exec(trimmed);
  const pctMarkupMatch =
    /(?:add|apply|\+)?\s*(\d+(?:\.\d+)?)\s*%\s*(?:retail\s*)?(?:markup|margin)/i.exec(trimmed);
  if (multMatch) {
    multiplier = Number.parseFloat(multMatch[1]);
  } else if (pctMarkupMatch) {
    multiplier = Number((1 + Number.parseFloat(pctMarkupMatch[1]) / 100).toFixed(4));
  }

  let rounding: MoneyRoundingMode | undefined;
  if (/nearest\s*\.?99\b/i.test(trimmed)) {
    rounding = "nearest_99";
  } else if (/\.99\b|99\s*cents/i.test(trimmed)) {
    rounding = "ceil_99";
  } else if (/\.95\b/i.test(trimmed)) {
    rounding = "ceil_95";
  } else if (/nearest\s+(?:integer|dollar|whole)/i.test(trimmed)) {
    rounding = "nearest_integer";
  }

  if (multiplier !== undefined || rounding !== undefined) {
    const retailTarget = spec.targetPlatform === "shopify" ? "price" : "retail_price";
    const costTarget = spec.targetPlatform === "shopify" ? "cost_per_item" : "wholesale_cost";

    // Check if user named an explicit source column in "markup to `Wholesale Cost`"
    const namedColMatch = /markup\s+(?:to|on|from)\s+[`"']?([A-Za-z0-9_ (€$)/-]+?)[`"']?(?:[.,;]|$|\s+and\b|\s+rounded\b)/i.exec(
      trimmed
    );
    const explicitCol = namedColMatch ? findHeaderIgnoreCase(namedColMatch[1]) : undefined;
    const costMapping = spec.fieldMappings.find((m) => m.targetField === costTarget);
    let retailMapping = spec.fieldMappings.find((m) => m.targetField === retailTarget);

    const sourceColsForRetail = explicitCol
      ? [explicitCol]
      : costMapping?.sourceColumns.length
        ? [...costMapping.sourceColumns]
        : retailMapping?.sourceColumns ?? [];

    if (!retailMapping && sourceColsForRetail.length > 0) {
      retailMapping = {
        targetField: retailTarget,
        sourceColumns: sourceColsForRetail,
        transforms: [
          {
            kind: "parse_money",
            defaultSourceCurrency: "USD",
            targetCurrency: "USD",
            multiplier: multiplier ?? 1,
            rounding: rounding ?? "two_decimals",
          },
        ],
        validators:
          spec.targetPlatform === "shopify"
            ? [{ kind: "required" }, { kind: "positive_number", allowZero: false }]
            : [{ kind: "positive_number", allowZero: false }],
      };
      spec.fieldMappings.push(retailMapping);
    } else if (retailMapping) {
      if (explicitCol) {
        retailMapping.sourceColumns = [explicitCol];
      } else if (multiplier !== undefined && costMapping?.sourceColumns.length) {
        retailMapping.sourceColumns = [...costMapping.sourceColumns];
      }
      for (const step of retailMapping.transforms) {
        if (step.kind === "parse_money") {
          if (multiplier !== undefined) step.multiplier = multiplier;
          if (rounding !== undefined) step.rounding = rounding;
        }
      }
    }

    appliedNotes.push(
      `Configured "${retailTarget}" pricing${multiplier !== undefined ? ` with ${multiplier}x markup` : ""}${rounding ? ` (${rounding} rounding)` : ""}.`
    );
  }

  // 3. Row filter rule: e.g. "ignore rows with stock < 2", "skip rows where inventory <= 0", "quarantine rows with stock < 5"
  const filterRegex =
    /\b(ignore|skip|drop|exclude|quarantine)\s+(?:rows\s+)?(?:with|where)\s+[`"']?([A-Za-z0-9_ ]+?)[`"']?\s*(<=|>=|<|>|=|==)\s*(\d+(?:\.\d+)?)/gi;
  let fMatch: RegExpExecArray | null;
  while ((fMatch = filterRegex.exec(trimmed)) !== null) {
    const verb = fMatch[1].toLowerCase();
    const rawField = fMatch[2].trim().toLowerCase();
    const opRaw = fMatch[3];
    const threshold = Number.parseFloat(fMatch[4]);

    let targetOrCol = fMatch[2].trim();
    if (/stock|inventory|qty|quantity|on_hand/.test(rawField)) {
      targetOrCol = spec.targetPlatform === "shopify" ? "inventory_qty" : "stock_qty";
    } else if (/cost|wholesale/.test(rawField)) {
      targetOrCol = spec.targetPlatform === "shopify" ? "cost_per_item" : "wholesale_cost";
    } else if (/price|retail/.test(rawField)) {
      targetOrCol = spec.targetPlatform === "shopify" ? "price" : "retail_price";
    } else {
      targetOrCol = findHeaderIgnoreCase(targetOrCol) ?? targetOrCol;
    }

    const operator: RowFilterRule["operator"] =
      opRaw === "<="
        ? "lte"
        : opRaw === ">="
          ? "gte"
          : opRaw === "<"
            ? "lt"
            : opRaw === ">"
              ? "gt"
              : "eq";
    const action: RowFilterRule["action"] = verb === "quarantine" ? "quarantine" : "skip";

    // Replace existing filter on same field & operator or append
    spec.rowFilters = spec.rowFilters.filter((r) => !(r.fieldOrColumn === targetOrCol && r.operator === operator));
    spec.rowFilters.push({
      fieldOrColumn: targetOrCol,
      operator,
      value: threshold,
      action,
      reason: `Steered rule: ${action} rows where ${targetOrCol} ${opRaw} ${threshold}`,
    });
    appliedNotes.push(`Added row filter: ${action} rows where ${targetOrCol} ${opRaw} ${threshold}.`);
  }

  // 4. Protected fields steering: e.g. "protect existing Description", "never overwrite Title and Description"
  const protectClauseRegex =
    /(?:protect|never\s+overwrite|preserve)(?:\s+existing|\s+manual)?\s+([^.;]+?)(?=[.;]|$|,?\s+(?:and\s+)?(?:apply|add|split|ignore|skip|drop|exclude|quarantine|strip|archive|do\s+not)\b)/gi;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = protectClauseRegex.exec(trimmed)) !== null) {
    const clause = pMatch[1].toLowerCase();
    const candidates: Array<{ pattern: RegExp; shopify: string; monday: string }> = [
      { pattern: /description|body_html|body|notes|copy/, shopify: "body_html", monday: "description" },
      { pattern: /\btitle\b|\bitem[ _]?name\b|\bname\b/, shopify: "title", monday: "item_name" },
      { pattern: /\btags?\b/, shopify: "tags", monday: "category" },
      { pattern: /\bvendor\b|\bsupplier\b/, shopify: "vendor", monday: "supplier_name" },
      { pattern: /\bprice\b|\bretail\b/, shopify: "price", monday: "retail_price" },
    ];
    for (const c of candidates) {
      if (c.pattern.test(clause)) {
        const fieldKey = spec.targetPlatform === "shopify" ? c.shopify : c.monday;
        if (!spec.upsertPolicy.protectedFields.includes(fieldKey)) {
          spec.upsertPolicy.protectedFields.push(fieldKey);
          appliedNotes.push(`Protected existing "${fieldKey}" from being overwritten on UPDATE.`);
        }
      }
    }
  }

  // 5. Key normalization & deduplication steering
  if (/strip\s+leading\s+zeros?/i.test(trimmed)) {
    spec.keyNormalization.stripLeadingZeros = true;
    for (const m of spec.fieldMappings) {
      for (const t of m.transforms) {
        if (t.kind === "normalize_sku") t.stripLeadingZeros = true;
      }
    }
    appliedNotes.push("Enabled leading-zero stripping during SKU normalization.");
  }
  if (/quarantine\s+duplicates?/i.test(trimmed)) {
    spec.dedupStrategy = "quarantine_duplicates";
    appliedNotes.push("Changed duplicate SKU policy to quarantine duplicates.");
  } else if (/keep\s+last/i.test(trimmed)) {
    spec.dedupStrategy = "keep_last";
    appliedNotes.push("Changed duplicate SKU policy to keep last row.");
  } else if (/keep\s+first/i.test(trimmed)) {
    spec.dedupStrategy = "keep_first";
    appliedNotes.push("Changed duplicate SKU policy to keep first row.");
  }

  // 6. Missing from feed policy
  if (/do\s+not\s+archive\s+missing|ignore\s+missing/i.test(trimmed)) {
    spec.upsertPolicy.missingFromFeedPolicy = "ignore";
    appliedNotes.push("Set missing-from-feed policy to ignore absent catalog items.");
  } else if (/archive\s+missing|discontinue\s+missing/i.test(trimmed)) {
    spec.upsertPolicy.missingFromFeedPolicy = "archive_missing";
    appliedNotes.push("Set missing-from-feed policy to ARCHIVE_MISSING.");
  }

  if (appliedNotes.length > 0) {
    spec.notes = [...spec.notes, ...appliedNotes];
  }

  return spec;
}

export interface CompilePipelineInput {
  headers: string[];
  sampleRows: Record<string, string>[];
  targetPlatform: TargetPlatform;
  userInstruction?: string;
  primaryKeyField?: string;
  strictMode?: boolean;
  strictPrimaryKey?: boolean;
  existingSpec?: PipelineSpec;
  ai?: Ai;
  modelName?: string;
  allowAi?: boolean;
  reserveAi?: (tokens: number) => Promise<boolean>;
}

export interface CompilePipelineOutput {
  spec: PipelineSpec;
  estimatedAiTokens: number;
  usedWorkersAi: boolean;
  fallbackReason?: string;
}

/**
 * Sanitizes and merges any Workers AI JSON suggestion against the deterministic baseline
 * so invalid column names, hallucinated transform kinds, or eval expressions can NEVER enter execution.
 */
function mergeAiSuggestedMappings(
  baseline: PipelineSpec,
  aiJson: Record<string, unknown>,
  validHeaders: string[],
  targetPlatform: TargetPlatform,
  sampleRows: Record<string, string>[]
): PipelineSpec {
  const headerSet = new Set(validHeaders);
  const schema = getTargetSchema(targetPlatform);
  const profiles = profileSampleColumns(validHeaders, sampleRows);
  const merged: PipelineSpec = JSON.parse(JSON.stringify(baseline)) as PipelineSpec;

  if (typeof aiJson.name === "string" && aiJson.name.trim().length >= 4) {
    merged.name = aiJson.name.trim().slice(0, 100);
  }

  // Merge AI column mapping overrides ({ targetField: sourceColumn } or array)
  const rawMap = aiJson.columnMap;
  if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
    for (const [targetKey, srcVal] of Object.entries(rawMap as Record<string, unknown>)) {
      const fieldSpec = schema.find((f) => f.key === targetKey);
      if (!fieldSpec || targetKey === "sku" || targetKey === baseline.primaryKeyField) continue;
      const srcCol = typeof srcVal === "string" ? srcVal : "";
      if (!headerSet.has(srcCol)) continue;

      const existingIdx = merged.fieldMappings.findIndex((m) => m.targetField === targetKey);
      // Keep native Shopify fields, fallback chains and split mappings intact.
      if (
        existingIdx !== -1 &&
        (baseline.shopifyVariantGrouping?.nativeShopifyCsv ||
          merged.fieldMappings[existingIdx].sourceColumns.length > 1 ||
          merged.fieldMappings[existingIdx].splitExtraction !== undefined)
      ) {
        continue;
      }
      const rule = buildDefaultFieldRule(fieldSpec, srcCol, profiles.get(srcCol), targetPlatform);
      if (existingIdx !== -1) {
        merged.fieldMappings[existingIdx] = rule;
      } else {
        merged.fieldMappings.push(rule);
      }
    }
  }

  if (Array.isArray(aiJson.protectedFields)) {
    for (const pf of aiJson.protectedFields) {
      if (typeof pf === "string" && schema.some((s) => s.key === pf)) {
        if (!merged.upsertPolicy.protectedFields.includes(pf)) {
          merged.upsertPolicy.protectedFields.push(pf);
        }
      }
    }
  }

  if (typeof aiJson.rationale === "string" && aiJson.rationale.trim()) {
    merged.notes.push(`Workers AI Llama-3.3-70B: ${aiJson.rationale.trim().slice(0, 220)}`);
  }

  merged.compiledBy = "workers_ai_llama_3_3_70b";
  return merged;
}

/**
 * Compiles a typed zero-eval PipelineSpec by inspecting ONLY headers + <= 25 sample rows + target schema.
 * Uses Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) with deterministic compiler fallback
 * and deterministic plain-English steering enforcement.
 */
export async function compilePipelineSpec(input: CompilePipelineInput): Promise<CompilePipelineOutput> {
  const cappedSamples = input.sampleRows.slice(0, 25);
  const baseSpec =
    input.existingSpec && input.existingSpec.targetPlatform === input.targetPlatform
      ? (JSON.parse(JSON.stringify(input.existingSpec)) as PipelineSpec)
      : compileDeterministicBaselineSpec(input.headers, cappedSamples, input.targetPlatform, input.primaryKeyField);

  let workingSpec = baseSpec;
  let usedWorkersAi = false;
  let estimatedAiTokens = 0;
  let fallbackReason: string | undefined;

  if (input.ai && input.allowAi !== false && !input.existingSpec) {
    const model = input.modelName || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
    const schemaSummary = getTargetSchema(input.targetPlatform).map((f) => ({
      key: f.key,
      type: f.type,
      required: Boolean(f.required),
      description: f.description,
    }));

    const systemPrompt =
      "You are ClearSync's deterministic spreadsheet pipeline compiler. Return ONLY valid JSON (no markdown fences) with keys: " +
      '{"name": string, "columnMap": Record<targetFieldKey, exactSourceHeader>, "protectedFields": string[], "rationale": string}. ' +
      "Only map exact source headers present in the input headers list.";

    const userPrompt = JSON.stringify({
      targetPlatform: input.targetPlatform,
      targetSchema: schemaSummary,
      headers: input.headers,
      sampleRows: cappedSamples.slice(0, 8),
      userInstruction: input.userInstruction ?? "",
    });

    try {
      const estimate = Math.ceil((systemPrompt.length + userPrompt.length) / 4) + 900;
      if (input.reserveAi && !await input.reserveAi(estimate)) throw new Error("Monthly AI limit reached");
      const aiResponse = (await input.ai.run(model as Parameters<Ai["run"]>[0], {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.1,
        max_tokens: 900,
      })) as { response?: unknown };

      const rawText =
        typeof aiResponse?.response === "string"
          ? aiResponse.response
          : aiResponse?.response && typeof aiResponse.response === "object"
            ? JSON.stringify(aiResponse.response)
            : "";

      const jsonMatch = /\{[\s\S]*\}/.exec(rawText);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
        workingSpec = mergeAiSuggestedMappings(
          workingSpec,
          parsed,
          input.headers,
          input.targetPlatform,
          cappedSamples
        );
        usedWorkersAi = true;
        estimatedAiTokens = Math.ceil((systemPrompt.length + userPrompt.length + rawText.length) / 4);
      } else {
        fallbackReason = "Workers AI response did not contain JSON object; used deterministic compiler.";
      }
    } catch (err) {
      fallbackReason =
        err instanceof Error
          ? `Workers AI unavailable in current runtime (${err.message.slice(0, 120)}); used deterministic compiler.`
          : "Workers AI unavailable; used deterministic compiler.";
    }
  }

  if (input.userInstruction && input.userInstruction.trim()) {
    workingSpec = applyNaturalLanguageSteering(workingSpec, input.userInstruction, input.headers);
  }

  return {
    spec: { ...workingSpec, ...(input.strictMode || input.strictPrimaryKey ? { strictPrimaryKey: true } : {}) },
    estimatedAiTokens,
    usedWorkersAi,
    fallbackReason,
  };
}
