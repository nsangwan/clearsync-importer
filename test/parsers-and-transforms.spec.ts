import { describe, expect, it } from "vitest";
import {
  buildMinimalXlsxBytes,
  parseDelimitedText,
  parseJsonOrJsonl,
  parseTabularInput,
  parseXlsxBytes,
  serializeCsv,
} from "../src/pipeline/parsers";
import {
  applyMoneyRounding,
  cleanParentProductTitle,
  extractSplitPart,
  normalizeDateValue,
  normalizeSku,
  normalizeWeightValue,
  parseIntegerValue,
  parseMoneyValue,
  slugifyHandle,
} from "../src/pipeline/transforms";

describe("RFC-4180 CSV, Semicolon CSV, TSV, JSON/JSONL, and XLSX Parsers", () => {
  it("parses RFC-4180 CSV with UTF-8 BOM, quoted multiline cells, and escaped double quotes", () => {
    const csv =
      '\uFEFFSKU,Title,Notes,Qty\r\n' +
      'AN-101,"Merino ""Signature"" Crew","Line 1\r\nLine 2, comma inside",14\r\n' +
      "AN-102,Oxford Shirt,Simple note,8\r\n\r\n";

    const parsed = parseDelimitedText(csv);
    expect(parsed.format).toBe("csv");
    expect(parsed.headers).toEqual(["SKU", "Title", "Notes", "Qty"]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].Title).toBe('Merino "Signature" Crew');
    expect(parsed.rows[0].Notes).toBe("Line 1\r\nLine 2, comma inside");
    expect(parsed.rows[0].Qty).toBe("14");
  });

  it("auto-detects European semicolon-delimited CSV without breaking decimal commas", () => {
    const euroCsv =
      "Item_SKU;Product_Title;Unit_Cost_EUR;Weight\n" +
      'an-001;"Cashmere Sweater; Winter";€ 1.249,50;0,45 kg\n';

    const parsed = parseDelimitedText(euroCsv);
    expect(parsed.format).toBe("semicolon_csv");
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].Product_Title).toBe("Cashmere Sweater; Winter");
    expect(parsed.rows[0].Unit_Cost_EUR).toBe("€ 1.249,50");
    expect(parsed.rows[0].Weight).toBe("0,45 kg");
  });

  it("auto-detects TSV feeds and disambiguates duplicate column headers", () => {
    const tsv = "SKU\tWarehouse\tWarehouse\nSKU-1\tDE-HAM\tNL-AMS\n";
    const parsed = parseTabularInput(tsv, { filename: "feed.tsv" });
    expect(parsed.format).toBe("tsv");
    expect(parsed.headers).toEqual(["SKU", "Warehouse", "Warehouse (2)"]);
    expect(parsed.rows[0]["Warehouse"]).toBe("DE-HAM");
    expect(parsed.rows[0]["Warehouse (2)"]).toBe("NL-AMS");
  });

  it("parses JSON object-wrapped product arrays and JSONL streams", () => {
    const wrappedJson = JSON.stringify({
      products: [
        { sku: "P-1", price: "$19.99", qty: 5 },
        { sku: "P-2", price: "$24.00", qty: 12 },
      ],
    });
    const p1 = parseJsonOrJsonl(wrappedJson);
    expect(p1.format).toBe("json");
    expect(p1.rows).toHaveLength(2);
    expect(p1.rows[1].sku).toBe("P-2");

    const jsonl = '{"sku":"J-1","qty":3}\n{"sku":"J-2","qty":9}\n';
    const p2 = parseTabularInput(jsonl, { filename: "drop.jsonl" });
    expect(p2.format).toBe("jsonl");
    expect(p2.rows).toHaveLength(2);
    expect(p2.rows[0].qty).toBe("3");
  });

  it("round-trips genuine OpenXML .xlsx workbooks in pure Web/Workers memory", () => {
    const bytes = buildMinimalXlsxBytes(
      ["Item_SKU", "Color / Size", "Unit_Cost_EUR"],
      [
        { Item_SKU: "AN-500-NVY-L", "Color / Size": "Navy / L", Unit_Cost_EUR: "€ 54,90" },
        { Item_SKU: "AN-500-ESP-M", "Color / Size": "Espresso / M", Unit_Cost_EUR: "€ 54,90" },
      ]
    );
    const parsedDirect = parseXlsxBytes(bytes);
    expect(parsedDirect.format).toBe("xlsx");
    expect(parsedDirect.headers).toEqual(["Item_SKU", "Color / Size", "Unit_Cost_EUR"]);
    expect(parsedDirect.rows).toHaveLength(2);
    expect(parsedDirect.rows[0]["Unit_Cost_EUR"]).toBe("€ 54,90");

    // Also verify Base64 XLSX entry path used by browser upload
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const parsedB64 = parseTabularInput(btoa(bin), { formatHint: "xlsx_base64" });
    expect(parsedB64.rows[1]["Color / Size"]).toBe("Espresso / M");
  });

  it("serializes RFC-4180 CSV escaping embedded quotes, commas, and newlines", () => {
    const out = serializeCsv(["SKU", "Copy"], [{ SKU: "A1", Copy: '100% "Merino", soft\nwarm' }]);
    const reparsed = parseDelimitedText(out);
    expect(reparsed.rows[0].Copy).toBe('100% "Merino", soft\nwarm');
  });
});

describe("Global Currency, .99 Retail Markup, Weight, Date, and SKU Normalizers", () => {
  it("parses European, French-spaced, US, UK, and Indian money strings accurately", () => {
    expect(parseMoneyValue("€ 1.249,50", { targetCurrency: "EUR" })).toBe(1249.5);
    expect(parseMoneyValue("1 249,50 €", { targetCurrency: "EUR" })).toBe(1249.5);
    expect(parseMoneyValue("$42.00 USD", { targetCurrency: "USD" })).toBe(42);
    expect(parseMoneyValue("₹1,999", { targetCurrency: "INR" })).toBe(1999);
    expect(parseMoneyValue("Rs. 1,25,000.50", { targetCurrency: "INR" })).toBe(125000.5);
    expect(parseMoneyValue("£89.95", { targetCurrency: "GBP" })).toBe(89.95);
  });

  it("handles accounting negative money strings and rejects unparseable placeholders", () => {
    expect(parseMoneyValue("($18.75)")).toBe(-18.75);
    expect(parseMoneyValue("-€ 24,50", { targetCurrency: "EUR" })).toBe(-24.5);
    expect(parseMoneyValue("TBD_CALL_BUYER")).toBeNull();
  });

  it("converts EUR/GBP/INR to USD deterministically and applies +35% retail markup rounded to .99", () => {
    // €100.00 -> $108.00 USD -> * 1.35 = 145.80 -> ceil_99 = 145.99
    const price = parseMoneyValue("€ 100,00", {
      targetCurrency: "USD",
      fxRatesToUsd: { EUR: 1.08, USD: 1 },
      multiplier: 1.35,
      rounding: "ceil_99",
    });
    expect(price).toBe(145.99);

    expect(applyMoneyRounding(39.42, "ceil_99")).toBe(39.99);
    expect(applyMoneyRounding(39.99, "ceil_99")).toBe(39.99);
    expect(applyMoneyRounding(135.0, "nearest_99")).toBe(134.99);
    expect(applyMoneyRounding(24.2, "ceil_95")).toBe(24.95);
  });

  it("normalizes imperial and metric weights (oz, lb, kg, g) into canonical grams", () => {
    expect(normalizeWeightValue("12 oz")).toBe(340.19);
    expect(normalizeWeightValue("1.5 kg")).toBe(1500);
    expect(normalizeWeightValue("1,25 kg")).toBe(1250);
    expect(normalizeWeightValue("2.2 lbs")).toBe(997.9);
    expect(normalizeWeightValue("450 g")).toBe(450);
    expect(normalizeWeightValue("HEAVY_CRATE")).toBeNull();
  });

  it("normalizes DD/MM/YYYY, US MM/DD/YYYY, named months, and Excel 1900 serial dates to YYYY-MM-DD", () => {
    expect(normalizeDateValue("18/05/2026")).toBe("2026-05-18");
    expect(normalizeDateValue("05/18/2026")).toBe("2026-05-18");
    expect(normalizeDateValue("15.04.2026")).toBe("2026-04-15");
    expect(normalizeDateValue("15-Mar-2026")).toBe("2026-03-15");
    expect(normalizeDateValue("46191")).toBe("2026-06-18");
  });

  it("rejects impossible calendar dates like February 31 instead of silently rolling to March", () => {
    expect(normalizeDateValue("31/02/2026")).toBeNull();
    expect(normalizeDateValue("2026-02-29")).toBeNull(); // 2026 is not a leap year
  });

  it("normalizes SKUs across hyphens, spaces, prefixes, case folding, and leading zeros", () => {
    const policy = {
      stripHyphens: true,
      stripSpaces: true,
      stripLeadingZeros: true,
      caseFold: "upper" as const,
      stripPrefix: "SKU:",
    };
    expect(normalizeSku("  sku: an-00101_nvy s ", policy)).toBe("AN101NVYS");
    expect(normalizeSku("0004289", policy)).toBe("4289");
  });

  it("splits combined variant strings and cleans parent Shopify product titles/handles", () => {
    expect(extractSplitPart(" Navy / XL ", { delimiter: "/", partIndex: 0, trim: true })).toBe("Navy");
    expect(extractSplitPart(" Navy / XL ", { delimiter: "/", partIndex: 1, trim: true })).toBe("XL");
    expect(cleanParentProductTitle("Merino Ribbed Crewneck (Navy / XL)")).toBe("Merino Ribbed Crewneck");
    expect(cleanParentProductTitle("Organic Oxford Shirt - Heather Grey / M")).toBe("Organic Oxford Shirt");
    expect(slugifyHandle("Alpaka Bouclé Cardigan & Vest")).toBe("alpaka-boucle-cardigan-and-vest");
  });

  it("parses stock integers with unit suffixes and maps out-of-stock words to 0", () => {
    expect(parseIntegerValue("24 pcs")).toBe(24);
    expect(parseIntegerValue("1,250 units")).toBe(1250);
    expect(parseIntegerValue("Out of stock")).toBe(0);
    expect(parseIntegerValue("backorder")).toBe(0);
  });
});

it("bounds expanded CSV, sparse JSON and XLSX dimensions", () => {
  const tooLarge = /smaller batches/;
  expect(() => parseDelimitedText("X,".repeat(512) + "Y\n1")).toThrow(tooLarge);
  expect(() => parseDelimitedText("SKU\n" + "X\n".repeat(10001))).toThrow(tooLarge);
  const rows = Array.from({ length: 2000 }, (_, i) => ({ ["field" + (i % 300)]: i }));
  expect(() => parseTabularInput(JSON.stringify(rows))).toThrow(tooLarge);
  const workbook = buildMinimalXlsxBytes(Array.from({ length: 513 }, (_, i) => "field" + i), []);
  expect(() => parseXlsxBytes(workbook)).toThrow(tooLarge);
});
