import {
  DEFAULT_FX_TO_USD,
  type CurrencyCode,
  type KeyNormalizationPolicy,
  type MoneyRoundingMode,
  type SplitExtractionRule,
  type TransformStep,
  type WeightUnit,
} from "../types";

export function trimCollapseWhitespace(input: string): string {
  return input.replace(/[\s\u00A0]+/g, " ").trim();
}

export function toTitleCase(input: string): string {
  const smallWords = new Set(["and", "or", "the", "of", "in", "on", "for", "with", "to", "by", "at"]);
  const cleaned = trimCollapseWhitespace(input);
  if (!cleaned) return "";
  return cleaned
    .split(" ")
    .map((word, idx) => {
      if (/^[A-Z0-9]{2,5}$/.test(word)) {
        // Keep acronyms / size codes like XL, XXL, USB, LED intact
        return word;
      }
      const lower = word.toLowerCase();
      if (idx > 0 && smallWords.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

export function slugifyHandle(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Strips trailing variant tokens like " - Navy / XL", " (Navy, XL)", or " / Small"
 * so sibling variants share one clean Shopify parent product title & handle.
 */
export function cleanParentProductTitle(rawTitle: string): string {
  let title = trimCollapseWhitespace(rawTitle);
  // Strip trailing parenthetical size/color e.g. "Merino Crewneck (Navy / XL)"
  title = title.replace(/\s*\((?:[^()]*\/[^()]*|(?:XXS|XS|S|M|L|XL|XXL|2XL|3XL))\)\s*$/i, "");
  // Strip trailing " - Color / Size" or " - XL"
  title = title.replace(
    /\s+[-–—|]\s+(?:[A-Za-z ]+\s*\/\s*[A-Za-z0-9.]+|(?:XXS|XS|S|M|L|XL|XXL|2XL|3XL|Small|Medium|Large))$/i,
    ""
  );
  return trimCollapseWhitespace(title);
}

export function normalizeSku(rawInput: string, policy: KeyNormalizationPolicy): string {
  let s = rawInput.trim();
  if (!s) return "";

  if (policy.stripPrefix) {
    const escaped = policy.stripPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    s = s.replace(new RegExp(`^${escaped}`, "i"), "").trim();
  }

  if (policy.stripSpaces) {
    s = s.replace(/[\s\u00A0]+/g, "");
  } else {
    s = trimCollapseWhitespace(s);
  }

  if (policy.stripHyphens) {
    s = s.replace(/[-_./\\]+/g, "");
  }

  if (policy.stripLeadingZeros) {
    // Strip leading zeros on pure numeric SKUs ("00042" -> "42") or alpha-prefixed SKUs ("AN00101" -> "AN101")
    s = s.replace(/^([A-Za-z]*)0+(?=\d)/, "$1");
  }

  if (policy.caseFold === "upper") {
    s = s.toUpperCase();
  } else if (policy.caseFold === "lower") {
    s = s.toLowerCase();
  }

  return s;
}

export function extractSplitPart(rawInput: string, rule: SplitExtractionRule): string {
  if (!rawInput) return "";
  const parts = rawInput.split(rule.delimiter);
  const idx = rule.partIndex < 0 ? parts.length + rule.partIndex : rule.partIndex;
  if (idx < 0 || idx >= parts.length) return "";
  const selected = parts[idx];
  return rule.trim !== false ? trimCollapseWhitespace(selected) : selected;
}

export interface ParsedMoneyResult {
  amount: number;
  detectedCurrency: CurrencyCode;
}

export function detectCurrencyFromText(raw: string, fallback: CurrencyCode = "USD"): CurrencyCode {
  if (raw.includes("€") || /\bEUR\b/i.test(raw)) return "EUR";
  if (raw.includes("£") || /\bGBP\b/i.test(raw)) return "GBP";
  if (raw.includes("₹") || /\bINR\b/i.test(raw) || /\bRs\.?(?=\s|\d)/i.test(raw)) return "INR";
  if (/\bCHF\b/i.test(raw)) return "CHF";
  if (raw.includes("¥") || /\bJPY\b/i.test(raw)) return "JPY";
  if (/\bCAD\b/i.test(raw) || /C\$/i.test(raw)) return "CAD";
  if (/\bAUD\b/i.test(raw) || /A\$/i.test(raw)) return "AUD";
  if (raw.includes("$") || /\bUSD\b/i.test(raw)) return "USD";
  return fallback;
}

export function applyMoneyRounding(value: number, mode: MoneyRoundingMode = "two_decimals"): number {
  if (!Number.isFinite(value)) return NaN;
  if (mode === "none") return value;
  if (mode === "nearest_integer") return Math.round(value);
  if (value <= 0) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  if (mode === "ceil_99") {
    // Round up to psychological .99 ending (e.g. 39.42 -> 39.99, 39.99 -> 39.99, 40.05 -> 40.99)
    const twoDec = Math.round((value + Number.EPSILON) * 100) / 100;
    const whole = Math.floor(twoDec);
    const candidate = whole + 0.99;
    return twoDec <= candidate + 1e-6 ? Number(candidate.toFixed(2)) : Number((whole + 1.99).toFixed(2));
  }

  if (mode === "nearest_99") {
    // Nearest .99 ending (e.g. 135.00 -> 134.99, 39.60 -> 39.99, 0.40 -> 0.99)
    const candidate = Math.round(value - 0.99) + 0.99;
    return Number(Math.max(0.99, candidate).toFixed(2));
  }

  if (mode === "ceil_95") {
    const twoDec = Math.round((value + Number.EPSILON) * 100) / 100;
    const whole = Math.floor(twoDec);
    const candidate = whole + 0.95;
    return twoDec <= candidate + 1e-6 ? Number(candidate.toFixed(2)) : Number((whole + 1.95).toFixed(2));
  }

  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Parses messy global money strings ("€ 1.249,50", "$42.00 USD", "₹1,999", "1 249,50 €", "($15.20)"),
 * converts currency when requested, applies markup/margin multiplier, and rounds deterministically.
 */
export function parseMoneyValue(
  rawInput: string | number,
  options?: {
    defaultSourceCurrency?: CurrencyCode;
    targetCurrency?: CurrencyCode;
    fxRatesToUsd?: Partial<Record<CurrencyCode, number>>;
    multiplier?: number;
    addFixed?: number;
    rounding?: MoneyRoundingMode;
  }
): number | null {
  if (typeof rawInput === "number") {
    if (!Number.isFinite(rawInput)) return null;
    const mult = options?.multiplier ?? 1;
    const add = options?.addFixed ?? 0;
    return applyMoneyRounding(rawInput * mult + add, options?.rounding ?? "two_decimals");
  }

  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const sourceCurrency = detectCurrencyFromText(trimmed, options?.defaultSourceCurrency ?? "USD");
  const isParenNegative = /^\(.*\)$/.test(trimmed);
  const hasMinus = trimmed.includes("-");

  // Strip alphabetic abbreviations with trailing dots (e.g. "Rs.", "CHF.", "kr.") before extracting digits
  let numericToken = trimmed
    .replace(/[A-Za-z]+\./g, "")
    .replace(/[\u00A0\s']/g, "")
    .replace(/[^0-9.,]/g, "");

  if (!numericToken || !/\d/.test(numericToken)) {
    return null;
  }

  const lastComma = numericToken.lastIndexOf(",");
  const lastDot = numericToken.lastIndexOf(".");

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // European format: 1.249,50
      numericToken = numericToken.replace(/\./g, "").replace(",", ".");
    } else {
      // US/UK/Indian format: 1,249.50 or 1,25,000.50
      numericToken = numericToken.replace(/,/g, "");
    }
  } else if (lastComma !== -1) {
    const commaCount = (numericToken.match(/,/g) ?? []).length;
    const digitsAfterLastComma = numericToken.length - lastComma - 1;
    if (commaCount === 1 && (digitsAfterLastComma === 1 || digitsAfterLastComma === 2)) {
      // European decimal comma: 48,50 or 48,5
      numericToken = numericToken.replace(",", ".");
    } else {
      // Thousands commas: 1,999 or 1,25,000
      numericToken = numericToken.replace(/,/g, "");
    }
  } else if (lastDot !== -1) {
    const dotCount = (numericToken.match(/\./g) ?? []).length;
    if (dotCount > 1) {
      // Multiple dots e.g. 1.250.000 -> thousands separators
      numericToken = numericToken.replace(/\./g, "");
    }
  }

  let parsed = Number.parseFloat(numericToken);
  if (!Number.isFinite(parsed)) return null;
  if (isParenNegative || hasMinus) {
    parsed = -Math.abs(parsed);
  }

  // Optional deterministic FX conversion
  const targetCurrency = options?.targetCurrency;
  if (targetCurrency && targetCurrency !== sourceCurrency) {
    const fx = { ...DEFAULT_FX_TO_USD, ...(options?.fxRatesToUsd ?? {}) };
    const srcRate = fx[sourceCurrency] ?? 1;
    const dstRate = fx[targetCurrency] ?? 1;
    parsed = (parsed * srcRate) / dstRate;
  }

  const multiplier = options?.multiplier ?? 1;
  const addFixed = options?.addFixed ?? 0;
  const transformed = parsed * multiplier + addFixed;
  const effectiveRounding: MoneyRoundingMode =
    options?.rounding ?? (targetCurrency === "JPY" ? "nearest_integer" : "two_decimals");

  return applyMoneyRounding(transformed, effectiveRounding);
}

const WEIGHT_TO_GRAMS: Record<WeightUnit, number> = {
  g: 1,
  kg: 1000,
  oz: 28.349523125,
  lb: 453.59237,
};

/**
 * Normalizes weight strings ("12 oz" -> 340.19 g, "1.5 kg" -> 1500 g, "2.2 lbs" -> 997.9 g).
 */
export function normalizeWeightValue(
  rawInput: string | number,
  options?: { defaultSourceUnit?: WeightUnit; targetUnit?: WeightUnit }
): number | null {
  const defaultUnit = options?.defaultSourceUnit ?? "g";
  const targetUnit = options?.targetUnit ?? "g";

  if (typeof rawInput === "number") {
    if (!Number.isFinite(rawInput)) return null;
    const grams = rawInput * WEIGHT_TO_GRAMS[defaultUnit];
    return Math.round(((grams / WEIGHT_TO_GRAMS[targetUnit]) + Number.EPSILON) * 100) / 100;
  }

  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const match = /^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+))\s*([a-zA-Z.]+)?$/.exec(trimmed);
  if (!match) return null;

  const num = Number.parseFloat(match[1].replace(",", "."));
  if (!Number.isFinite(num)) return null;

  const rawUnit = (match[2] ?? "").toLowerCase().replace(/\./g, "");
  let unit: WeightUnit = defaultUnit;

  if (!rawUnit) {
    unit = defaultUnit;
  } else if (rawUnit === "kg" || rawUnit === "kgs" || rawUnit.startsWith("kilo")) {
    unit = "kg";
  } else if (rawUnit === "g" || rawUnit === "gr" || rawUnit === "gm" || rawUnit.startsWith("gram")) {
    unit = "g";
  } else if (rawUnit === "oz" || rawUnit === "ozs" || rawUnit.startsWith("ounce")) {
    unit = "oz";
  } else if (rawUnit === "lb" || rawUnit === "lbs" || rawUnit.startsWith("pound")) {
    unit = "lb";
  } else {
    return null;
  }

  const grams = num * WEIGHT_TO_GRAMS[unit];
  const converted = grams / WEIGHT_TO_GRAMS[targetUnit];
  return Math.round((converted + Number.EPSILON) * 100) / 100;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatValidIsoDate(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Normalizes ISO dates, DD/MM/YYYY, MM/DD/YYYY, DD.MM.YYYY, named-month dates,
 * and Excel 1900 serial date numbers (e.g. 46096) to canonical YYYY-MM-DD.
 */
export function normalizeDateValue(
  rawInput: string | number,
  options?: { dayFirst?: boolean }
): string | null {
  const dayFirst = options?.dayFirst ?? true;
  const raw = typeof rawInput === "number" ? String(rawInput) : rawInput.trim();
  if (!raw) return null;

  // 1. Excel 1900 serial date number (e.g. 35000..75000)
  if (/^\d{5}(?:\.\d+)?$/.test(raw)) {
    const serial = Number.parseFloat(raw);
    if (serial >= 20000 && serial <= 80000) {
      // Excel epoch offset 25569 days from 1970-01-01 UTC (accounts for Excel 1900 leap-year bug)
      const utcMs = Math.round((Math.floor(serial) - 25569) * 86_400_000);
      const dt = new Date(utcMs);
      return formatValidIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
  }

  // 2. ISO YYYY-MM-DD or YYYY/MM/DD (with optional timestamp suffix)
  const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(raw);
  if (isoMatch) {
    return formatValidIsoDate(
      Number.parseInt(isoMatch[1], 10),
      Number.parseInt(isoMatch[2], 10),
      Number.parseInt(isoMatch[3], 10)
    );
  }

  // 3. Slash, dash, or dot numeric dates: DD/MM/YYYY or MM/DD/YYYY
  const dmyMatch = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2,4})$/.exec(raw);
  if (dmyMatch) {
    const p1 = Number.parseInt(dmyMatch[1], 10);
    const sep = dmyMatch[2];
    const p2 = Number.parseInt(dmyMatch[3], 10);
    let year = Number.parseInt(dmyMatch[4], 10);
    if (year < 100) year += year >= 70 ? 1900 : 2000;

    let day: number;
    let month: number;
    if (p1 > 12) {
      day = p1;
      month = p2;
    } else if (p2 > 12) {
      month = p1;
      day = p2;
    } else if (sep === "." || dayFirst) {
      day = p1;
      month = p2;
    } else {
      month = p1;
      day = p2;
    }
    return formatValidIsoDate(year, month, day);
  }

  // 4. Named month: "15 Mar 2026" or "15-Mar-26"
  const namedDayFirst = /^(\d{1,2})[\s/-]+([A-Za-z]+)[\s,/-]+(\d{2,4})$/.exec(raw);
  if (namedDayFirst) {
    const day = Number.parseInt(namedDayFirst[1], 10);
    const month = MONTH_NAME_MAP[namedDayFirst[2].toLowerCase()];
    let year = Number.parseInt(namedDayFirst[3], 10);
    if (year < 100) year += 2000;
    if (month) return formatValidIsoDate(year, month, day);
  }

  // 5. Named month first: "Mar 15, 2026"
  const namedMonthFirst = /^([A-Za-z]+)[\s/-]+(\d{1,2}),?[\s/-]+(\d{2,4})$/.exec(raw);
  if (namedMonthFirst) {
    const month = MONTH_NAME_MAP[namedMonthFirst[1].toLowerCase()];
    const day = Number.parseInt(namedMonthFirst[2], 10);
    let year = Number.parseInt(namedMonthFirst[3], 10);
    if (year < 100) year += 2000;
    if (month) return formatValidIsoDate(year, month, day);
  }

  return null;
}

const DEFAULT_ZERO_WORDS = new Set([
  "out of stock",
  "oos",
  "none",
  "nil",
  "n/a",
  "na",
  "sold out",
  "unavailable",
  "discontinued",
  "backorder",
]);

export function parseIntegerValue(
  rawInput: string | number,
  zeroWords?: string[]
): number | null {
  if (typeof rawInput === "number") {
    return Number.isFinite(rawInput) ? Math.trunc(rawInput) : null;
  }
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (DEFAULT_ZERO_WORDS.has(lower) || (zeroWords && zeroWords.some((w) => w.toLowerCase() === lower))) {
    return 0;
  }

  // Handle "24 pcs", "1,250 units", "+15", and multi-group EU thousands "1.250.000"
  // Keep single-dot "1.000" as decimal 1 to avoid thousand-fold ambiguity.
  let cleaned = trimmed.replace(/,/g, "");
  if (/^[+-]?\d{1,3}(?:\.\d{3}){2,}(?:\s*[a-zA-Z.]+)?$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, "");
  }
  const match = /^([+-]?\d+)(?:\.0+)?(?:\s*[a-zA-Z.]+)?$/.exec(cleaned);
  if (!match) return null;

  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Executes a composable chain of deterministic TransformSteps without eval().
 */
export function executeTransformChain(
  initialRawValue: string,
  transforms: TransformStep[]
): string | number | null {
  let current: string | number | null = initialRawValue;

  for (let i = 0; i < transforms.length; i++) {
    const step = transforms[i];

    switch (step.kind) {
      case "default_value": {
        if (current === null || current === undefined || String(current).trim() === "") {
          current = step.value;
        }
        break;
      }
      case "trim_collapse_whitespace": {
        if (current !== null) {
          current = trimCollapseWhitespace(String(current));
        }
        break;
      }
      case "normalize_sku": {
        if (current !== null) {
          current = normalizeSku(String(current), {
            stripHyphens: step.stripHyphens ?? true,
            stripSpaces: step.stripSpaces ?? true,
            stripLeadingZeros: step.stripLeadingZeros ?? false,
            caseFold: step.caseFold ?? "upper",
            stripPrefix: step.stripPrefix,
          });
        }
        break;
      }
      case "case_transform": {
        if (current !== null) {
          const textVal: string = String(current);
          current =
            step.mode === "upper"
              ? textVal.toUpperCase()
              : step.mode === "lower"
                ? textVal.toLowerCase()
                : toTitleCase(textVal);
        }
        break;
      }
      case "slugify_handle": {
        if (current !== null) {
          current = slugifyHandle(String(current));
        }
        break;
      }
      case "clean_parent_title": {
        if (current !== null) {
          current =
            step.stripTrailingVariantTokens !== false
              ? cleanParentProductTitle(String(current))
              : trimCollapseWhitespace(String(current));
        }
        break;
      }
      case "parse_money": {
        if (current === null || String(current).trim() === "") {
          current = null;
        } else {
          current = parseMoneyValue(current, {
            defaultSourceCurrency: step.defaultSourceCurrency,
            targetCurrency: step.targetCurrency,
            fxRatesToUsd: step.fxRatesToUsd,
            multiplier: step.multiplier,
            addFixed: step.addFixed,
            rounding: step.rounding,
          });
        }
        break;
      }
      case "normalize_weight": {
        if (current === null || String(current).trim() === "") {
          current = null;
        } else {
          current = normalizeWeightValue(current, {
            defaultSourceUnit: step.defaultSourceUnit,
            targetUnit: step.targetUnit,
          });
        }
        break;
      }
      case "normalize_date": {
        if (current === null || String(current).trim() === "") {
          current = null;
        } else {
          current = normalizeDateValue(current, { dayFirst: step.dayFirst });
        }
        break;
      }
      case "parse_integer": {
        if (current === null || String(current).trim() === "") {
          current = null;
        } else {
          current = parseIntegerValue(current, step.zeroWords);
        }
        break;
      }
      case "map_enum": {
        if (current !== null) {
          const rawKey = trimCollapseWhitespace(String(current)).toLowerCase();
          if (!rawKey) {
            current = step.fallback ?? "";
          } else {
            // Case-insensitive lookup across mapping dictionary
            let matched: string | undefined;
            for (const [k, v] of Object.entries(step.mapping)) {
              if (k.toLowerCase() === rawKey) {
                matched = v;
                break;
              }
            }
            current = matched ?? step.fallback ?? String(current);
          }
        }
        break;
      }
    }
  }

  if (typeof current === "string" && current === "") {
    return "";
  }
  return current;
}
