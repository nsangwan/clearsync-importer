import type { TargetPlatform } from "../types";

export interface PresetDatasetBundle {
  id: "european-apparel-shopify" | "vendor-inventory-monday";
  title: string;
  subtitle: string;
  targetPlatform: TargetPlatform;
  rowCount: number;
  defaultInstruction: string;
  rawCsv: string;
  driftedWeek2Csv: string;
  existingSnapshot: Array<Record<string, string | number | null>>;
}

const APPAREL_STYLES = [
  { code: "101", name: "Merino Ribbed Crewneck", type: "Knitwear", vendor: "Atelier Nord GmbH", baseEur: 48.5, weightIdx: 0 },
  { code: "102", name: "Organic Heavyweight Oxford Shirt", type: "Shirts", vendor: "Atelier Nord GmbH", baseEur: 42.0, weightIdx: 1 },
  { code: "103", name: " Selvedge Tapered Chino", type: "Trousers", vendor: "Atelier Nord GmbH", baseEur: 64.9, weightIdx: 2 },
  { code: "104", name: " Alpaka Bouclé Cardigan", type: "Knitwear", vendor: "Atelier Nord GmbH", baseEur: 78.25, weightIdx: 3 },
  { code: "105", name: "Waxed Cotton Field Jacket", type: "Outerwear", vendor: "Atelier Nord GmbH", baseEur: 128.0, weightIdx: 4 },
  { code: "106", name: "Linen Camp Collar Overshirt", type: "Shirts", vendor: "Atelier Nord GmbH", baseEur: 51.4, weightIdx: 1 },
  { code: "107", name: "Brushed Flannel Lounge Trouser", type: "Trousers", vendor: "Atelier Nord GmbH", baseEur: 46.8, weightIdx: 2 },
  { code: "108", name: "Cashmere Blend Fisherman Beanie", type: "Accessories", vendor: "Atelier Nord GmbH", baseEur: 24.5, weightIdx: 5 },
  { code: "109", name: "Waterproof Storm Parka", type: "Outerwear", vendor: "Atelier Nord GmbH", baseEur: 165.0, weightIdx: 4 },
  { code: "110", name: "Pima Interlock Polo", type: "Tops", vendor: "Atelier Nord GmbH", baseEur: 36.75, weightIdx: 0 },
  { code: "111", name: "Tailored Wool Pleated Pant", type: "Trousers", vendor: "Atelier Nord GmbH", baseEur: 84.0, weightIdx: 2 },
  { code: "112", name: "Recycled Ripstop Travel Vest", type: "Outerwear", vendor: "Atelier Nord GmbH", baseEur: 59.5, weightIdx: 3 },
  { code: "113", name: "Garment-Dyed Twill Chore Coat", type: "Outerwear", vendor: "Atelier Nord GmbH", baseEur: 92.0, weightIdx: 4 },
  { code: "114", name: "Fine Gauge Rollneck Sweater", type: "Knitwear", vendor: "Atelier Nord GmbH", baseEur: 54.2, weightIdx: 0 },
  { code: "115", name: "French Terry Raglan Sweatshirt", type: "Tops", vendor: "Atelier Nord GmbH", baseEur: 44.0, weightIdx: 1 },
  { code: "116", name: "Suede Belt with Brass Buckle", type: "Accessories", vendor: "Atelier Nord GmbH", baseEur: 31.0, weightIdx: 5 },
  { code: "117", name: "Corduroy Oversized Work Shirt", type: "Shirts", vendor: "Atelier Nord GmbH", baseEur: 53.6, weightIdx: 3 },
  { code: "118", name: "Thermal Waffle Henley", type: "Tops", vendor: "Atelier Nord GmbH", baseEur: 38.9, weightIdx: 0 },
  { code: "119", name: "Double-Breasted Trench Coat", type: "Outerwear", vendor: "Atelier Nord GmbH", baseEur: 185.0, weightIdx: 4 },
  { code: "120", name: "Structured Canvas Weekender Tote", type: "Accessories", vendor: "Atelier Nord GmbH", baseEur: 68.0, weightIdx: 2 },
];

const COLORS = [
  { label: "Navy", code: "NVY" },
  { label: "Heather Grey", code: "HGR" },
  { label: "Espresso", code: "ESP" },
  { label: "Olive Drab", code: "OLV" },
  { label: "Ecru", code: "ECR" },
];

const SIZES = ["S", "M", "L", "XL", "XXL"];

const WEIGHT_SAMPLES = ["12 oz", "0.38 kg", "540 g", "1.15 lb", "1,25 kg", "145 g"];

function formatEuroDirty(amount: number, idx: number): string {
  const fixed = amount.toFixed(2);
  const [whole, dec] = fixed.split(".");
  const withDot = whole.length > 3 ? `${whole.slice(0, -3)}.${whole.slice(-3)}` : whole;
  if (idx % 4 === 0) return `€ ${withDot},${dec}`;
  if (idx % 4 === 1) return `${withDot},${dec} EUR`;
  if (idx % 4 === 2) return `EUR ${withDot},${dec}`;
  return `$${(amount * 1.08).toFixed(2)} USD`;
}

export function buildEuropeanApparelShopifyPreset(): PresetDatasetBundle {
  const lines: string[] = [
    "Item_SKU;Product_Title;Color / Size;Unit_Cost_EUR;On_Hand_Qty;Gross_Weight;Supplier_Copy;EAN_Barcode",
  ];
  const driftedLines: string[] = [
    "Supplier_Ref_No;Product_Title;Variant_Options;WholesalePrice (€);Available_Stock;EU_Tariff_HS_Code;Gross_Weight;Supplier_Copy;EAN_Barcode",
  ];

  const existingSnapshot: Array<Record<string, string | number | null>> = [];
  let idx = 0;

  // 20 styles * 5 colors * 5 sizes = 500 core variant rows + 14 duplicate warehouse bin rows + 6 dirty quarantine rows = 520 rows!
  for (let s = 0; s < APPAREL_STYLES.length; s++) {
    const style = APPAREL_STYLES[s];
    for (let c = 0; c < COLORS.length; c++) {
      const color = COLORS[c];
      for (let z = 0; z < SIZES.length; z++) {
        const size = SIZES[z];
        idx++;

        const dirtySku =
          idx % 3 === 0
            ? `an-00${style.code}-${color.code.toLowerCase()}-${size.toLowerCase()}`
            : idx % 3 === 1
              ? `AN 00${style.code} ${color.code} ${size}`
              : `AN-00${style.code}-${color.code}-${size}`;

        const canonicalSku = `AN00${style.code}${color.code}${size}`;
        const dirtyTitle =
          idx % 2 === 0
            ? `${style.name.trim()} (${color.label} / ${size})`
            : `${style.name.trim()} - ${color.label} / ${size}`;
        const cleanTitle = style.name.trim();
        const handle = cleanTitle
          .normalize("NFKD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "");

        const eurCost = Number((style.baseEur + z * 1.5).toFixed(2));
        const usdCost =
          idx % 4 === 3
            ? Number((eurCost * 1.08).toFixed(2))
            : Number((eurCost * 1.08).toFixed(2));
        const retail99 = Math.floor(usdCost * 1.45) + 0.99;

        const qty = idx % 17 === 0 ? 1 : 4 + ((idx * 7) % 38);
        const qtyStr = idx % 19 === 0 ? `${qty} pcs` : String(qty);
        const weightRaw = WEIGHT_SAMPLES[(style.weightIdx + z) % WEIGHT_SAMPLES.length];
        const weightGramsMap: Record<string, number> = {
          "12 oz": 340.19,
          "0.38 kg": 380,
          "540 g": 540,
          "1.15 lb": 521.63,
          "1,25 kg": 1250,
          "145 g": 145,
        };
        const supplierCopy = `Factory spec: ${cleanTitle} in ${color.label}, 100% EU standard lot #${style.code}.`;
        const barcode = `4006381${String(10000 + idx).slice(-5)}4`;

        lines.push(
          `${dirtySku};"${dirtyTitle}";" ${color.label} / ${size} ";${formatEuroDirty(eurCost, idx)};${qtyStr};${weightRaw};"${supplierCopy}";${barcode}`
        );

        driftedLines.push(
          `${dirtySku};"${dirtyTitle}";" ${color.label} / ${size} ";€ ${eurCost.toFixed(2).replace(".", ",")};${qty};6110.20.91;${weightRaw};"${supplierCopy}";${barcode}`
        );

        // Seed 180 existing catalog items (60 UNCHANGED, 120 UPDATE of which 50 have protected custom SEO copy)
        if (idx <= 180) {
          const isUnchanged = idx <= 60;
          const hasCustomProtectedCopy = idx > 60 && idx <= 115;

          existingSnapshot.push({
            sku: canonicalSku,
            handle,
            title: cleanTitle,
            body_html: hasCustomProtectedCopy
              ? `<p><strong>Curated Merchandising Copy:</strong> Hand-finished ${cleanTitle} tailored for flagship winter editorial. Never overwrite with raw supplier lot text.</p>`
              : supplierCopy,
            vendor: style.vendor,
            product_type: "",
            tags: "",
            option1_name: "Color",
            option1_value: color.label,
            option2_name: "Size",
            option2_value: size,
            cost_per_item: isUnchanged ? usdCost : Number((usdCost - 2.5).toFixed(2)),
            price: isUnchanged ? retail99 : Number((retail99 - 4).toFixed(2)),
            inventory_qty: isUnchanged ? qty : Math.max(0, qty - 5),
            weight_grams: weightGramsMap[weightRaw],
            barcode,
            status: "active",
          });
        }

        // Inject 14 realistic duplicate bin rows that merge & sum inventory
        if (idx <= 14) {
          lines.push(
            `an00${style.code}_${color.code}_${size};"${cleanTitle}";"${color.label} / ${size}";${formatEuroDirty(eurCost, idx)};6;${weightRaw};"";"4006381${String(10000 + idx).slice(-5)}4"`
          );
        }
      }
    }
  }

  // Add 8 existing discontinued items NOT in the new supplier feed to trigger ARCHIVE_MISSING
  for (let d = 1; d <= 8; d++) {
    existingSnapshot.push({
      sku: `AN00099LEGACY0${d}`,
      handle: "legacy-2025-wool-overcoat",
      title: "Legacy 2025 Wool Overcoat",
      body_html: "<p>Last season flagship overcoat.</p>",
      vendor: "Atelier Nord GmbH",
      option1_name: "Color",
      option1_value: "Charcoal",
      option2_name: "Size",
      option2_value: SIZES[d % SIZES.length],
      cost_per_item: 95,
      price: 189.99,
      inventory_qty: 0,
      weight_grams: 1100,
      barcode: `40063819900${d}1`,
      status: "active",
    });
  }

  // Add 6 intentionally broken supplier rows to showcase QUARANTINED_ERROR diagnostics with exact line numbers
  lines.push(
    `;"Orphan Sample Jacket (No SKU)";"Black / L";€ 55,00;10;500 g;"Missing supplier SKU";4006381880019`,
    `AN-ERR-NEGCOST;"Damaged Credit Memo Row";"Navy / M";-€ 24,50;4;340 g;"Negative cost credit note mixed into feed";4006381880026`,
    `AN-ERR-BADMONEY;"Prototype Parka Unpriced";"Olive / XL";TBD_CALL_BUYER;8;1.1 kg;"Unpriced prototype";4006381880033`,
    `AN-ERR-NEGQTY;"Warehouse Sync Glitch Tee";"Ecru / S";€ 22,00;-14;180 g;"Negative stock count";4006381880040`,
    `AN-ERR-BADWT;"Corrupt Weight Entry Coat";"Navy / L";€ 94,00;5;HEAVY_BOX;"Invalid weight unit";4006381880057`,
    `AN-ERR-NOTITLE;"";"Grey / M";€ 31,00;7;250 g;"Blank required product title";4006381880064`
  );

  return {
    id: "european-apparel-shopify",
    title: "Dirty European Apparel Supplier Feed -> Shopify Variants (520 Rows)",
    subtitle:
      "Semicolon CSV from Atelier Nord GmbH: EUR/USD mixed pricing, slash-combined Color/Size, duplicate bin SKUs, protected SEO descriptions, and Week-2 drifted headers.",
    targetPlatform: "shopify",
    rowCount: lines.length - 1,
    defaultInstruction:
      "Split column Color / Size on / into Color and Size, apply 1.45x retail markup rounded to .99, ignore rows with stock < 2, and protect existing Description.",
    rawCsv: lines.join("\n"),
    driftedWeek2Csv: driftedLines.join("\n"),
    existingSnapshot,
  };
}

const INDUSTRIAL_FAMILIES = [
  { prefix: "IND", name: "Brushless Servo Controller 48V", cat: "Motion Control", vendor: "RheinTech Automation", cost: 142.0 },
  { prefix: "SEN", name: "IP68 Photoelectric Proximity Sensor", cat: "Sensors", vendor: "Kansai Precision", cost: 54.5 },
  { prefix: "PSU", name: "DIN-Rail Industrial Power Supply 240W", cat: "Power", vendor: "RheinTech Automation", cost: 89.5 },
  { prefix: "VLV", name: "Proportional Pneumatic Solenoid Valve", cat: "Fluidics", vendor: "Nordic Pneumatics", cost: 116.0 },
  { prefix: "PLC", name: "Compact EtherCAT Edge IO Module", cat: "Controllers", vendor: "RheinTech Automation", cost: 210.0 },
  { prefix: "CAB", name: "Shielded M12 Gigabit Torsion Cable 10m", cat: "Cabling", vendor: "Kansai Precision", cost: 34.25 },
  { prefix: "DRV", name: "Variable Frequency Micro-Drive 2.2kW", cat: "Drives", vendor: "Apex Drives Inc", cost: 275.0 },
  { prefix: "HMI", name: "7-Inch Sunlight-Readable Touch HMI", cat: "Displays", vendor: "Kansai Precision", cost: 320.0 },
  { prefix: "ENC", name: "Absolute Magnetic Rotary Encoder 17-Bit", cat: "Sensors", vendor: "Nordic Pneumatics", cost: 164.0 },
  { prefix: "RLY", name: "Solid-State Zero-Cross Contactor 40A", cat: "Power", vendor: "Apex Drives Inc", cost: 47.8 },
];

export function buildVendorInventoryMondayPreset(): PresetDatasetBundle {
  const lines: string[] = [
    "Part_Code,Material_Name,Supply_State,Supplier_Price,Stock_On_Hand,Ship_Weight,ETA_Date,Vendor_Name,Category_Group,Warehouse_Bin,Ops_Notes",
  ];
  const driftedLines: string[] = [
    "MPN_Reference,Item_Designation,Availability_Code,Net_Unit_Cost,Qty_Available,Customs_Origin,Ship_Weight,Next_Delivery_ETA,Vendor_Name,Category_Group,Warehouse_Bin,Ops_Notes",
  ];

  const existingSnapshot: Array<Record<string, string | number | null>> = [];
  const rawStatuses = ["AVAIL", "In Stock", "low_qty", "backorder", "EOL", "Active"];
  const mappedStatusExpect: Record<string, string> = {
    AVAIL: "In Stock",
    "In Stock": "In Stock",
    low_qty: "Low Stock",
    backorder: "Out of Stock",
    EOL: "Discontinued",
    Active: "In Stock",
  };
  const weights = ["16 oz", "0.85 kg", "420 g", "2.4 lb", "1,5 kg"];
  const weightGrams: Record<string, number> = {
    "16 oz": 453.59,
    "0.85 kg": 850,
    "420 g": 420,
    "2.4 lb": 1088.62,
    "1,5 kg": 1500,
  };

  let idx = 0;
  // 10 families * 50 specs = 500 rows + 18 duplicate bin rows + 7 quarantine rows = 525 rows!
  for (let f = 0; f < INDUSTRIAL_FAMILIES.length; f++) {
    const fam = INDUSTRIAL_FAMILIES[f];
    for (let n = 1; n <= 50; n++) {
      idx++;
      const padded = String(1000 + n);
      const dirtyPart =
        idx % 3 === 0
          ? `${fam.prefix.toLowerCase()}-00${padded}-r2`
          : idx % 3 === 1
            ? `${fam.prefix} 00${padded} R2`
            : `${fam.prefix}-00${padded}-R2`;
      const canonicalSku = `${fam.prefix}00${padded}R2`;
      const itemName = `${fam.name} Rev-${n}`;
      const rawStatus = rawStatuses[idx % rawStatuses.length];

      // Mixed global vendor currencies
      const baseUsd = Number((fam.cost + (n % 9) * 3.25).toFixed(2));
      let priceCell: string;
      let normalizedUsdCost: number;
      if (idx % 4 === 0) {
        const eur = Number((baseUsd / 1.08).toFixed(2));
        priceCell = `"€ ${eur.toFixed(2).replace(".", ",")}"`;
        normalizedUsdCost = Number((eur * 1.08).toFixed(2));
      } else if (idx % 4 === 1) {
        priceCell = `"$${baseUsd.toFixed(2)} USD"`;
        normalizedUsdCost = baseUsd;
      } else if (idx % 4 === 2) {
        const gbp = Number((baseUsd / 1.27).toFixed(2));
        priceCell = `"£${gbp.toFixed(2)}"`;
        normalizedUsdCost = Number((gbp * 1.27).toFixed(2));
      } else {
        const inr = Math.round(baseUsd / 0.012);
        priceCell = `"₹${inr.toLocaleString("en-US")}"`;
        normalizedUsdCost = Number((inr * 0.012).toFixed(2));
      }

      const retailUsd = Math.floor(normalizedUsdCost * 1.35) + 0.99;
      const qty = rawStatus === "backorder" || rawStatus === "EOL" ? 0 : 5 + ((idx * 11) % 120);
      const wtRaw = weights[idx % weights.length];

      // Messy dates: DD/MM/YYYY, Excel serial 46160 (2026-05-18), or ISO
      let dateRaw: string;
      let isoDate: string;
      if (idx % 3 === 0) {
        dateRaw = "18/05/2026";
        isoDate = "2026-05-18";
      } else if (idx % 3 === 1) {
        dateRaw = "46191"; // Excel 1900 serial -> 2026-06-18
        isoDate = "2026-06-18";
      } else {
        dateRaw = "15-Jul-2026";
        isoDate = "2026-07-15";
      }

      const bin = `WH-${(idx % 4) + 1}-B${(n % 12) + 1}`;
      const supplierNote = `Vendor feed lot #${idx}, RoHS certified.`;

      lines.push(
        `${dirtyPart},"${itemName}",${rawStatus},${priceCell},${qty},"${wtRaw}",${dateRaw},"${fam.vendor}","${fam.cat}",${bin},"${supplierNote}"`
      );
      driftedLines.push(
        `${dirtyPart},"${itemName}",${rawStatus},"$${normalizedUsdCost.toFixed(2)}",${qty},DE,"${wtRaw}",${isoDate},"${fam.vendor}","${fam.cat}",${bin},"${supplierNote}"`
      );

      if (idx <= 195) {
        const isUnchanged = idx <= 70;
        const hasBuyerProtectedNotes = idx > 70 && idx <= 135;
        existingSnapshot.push({
          monday_item_id: `8840${String(idx).padStart(4, "0")}`,
          sku: canonicalSku,
          item_name: itemName,
          status: isUnchanged ? mappedStatusExpect[rawStatus] : "Low Stock",
          wholesale_cost: isUnchanged ? normalizedUsdCost : Number((normalizedUsdCost - 4.5).toFixed(2)),
          retail_price: isUnchanged ? retailUsd : Number((retailUsd - 6).toFixed(2)),
          stock_qty: isUnchanged ? qty : Math.max(0, qty - 8),
          weight_grams: weightGrams[wtRaw],
          restock_date: isoDate,
          supplier_name: fam.vendor,
          category: fam.cat,
          warehouse_code: bin,
          description: hasBuyerProtectedNotes
            ? `CRITICAL BUYER NOTE: Negotiated Q3 rebate lock & QA inspection required on arrival. Do not overwrite.`
            : supplierNote,
        });
      }

      if (idx <= 18) {
        lines.push(
          `${fam.prefix}-00${padded}-R2,"${itemName}",${rawStatus},${priceCell},10,"${wtRaw}",${dateRaw},"${fam.vendor}","${fam.cat}",${bin},""`
        );
      }
    }
  }

  // Add 6 discontinued items only in existing monday.com board snapshot -> ARCHIVE_MISSING
  for (let m = 1; m <= 6; m++) {
    existingSnapshot.push({
      monday_item_id: `8840990${m}`,
      sku: `LEGACYPLC20240${m}`,
      item_name: `Obsolete RS-232 Gateway v1.${m}`,
      status: "In Stock",
      wholesale_cost: 98,
      retail_price: 132.99,
      stock_qty: 2,
      weight_grams: 500,
      restock_date: "2026-01-15",
      supplier_name: "RheinTech Automation",
      category: "Controllers",
      warehouse_code: "WH-1-OLD",
      description: "Pending phase-out confirmation.",
    });
  }

  // Add 7 malformed vendor rows to trigger QUARANTINED_ERROR with exact line numbers
  lines.push(
    `,"Unnamed Loose Gasket",AVAIL,"$12.00",40,"50 g",18/05/2026,"Nordic Pneumatics","Fluidics",WH-2-B1,"Blank Part_Code"`,
    `IND-ERR-BADDATE,"Servo Amplifier Bad Calendar ETA",AVAIL,"$195.00",12,"900 g",31/02/2026,"RheinTech Automation","Drives",WH-1-B3,"Impossible Feb 31 date"`,
    `IND-ERR-NEGPRICE,"Credit Reversal Entry",AVAIL,"($85.00)",5,"400 g",18/05/2026,"Apex Drives Inc","Power",WH-1-B2,"Accounting negative price"`,
    `IND-ERR-CALLPRICE,"Custom Winding Motor",AVAIL,"CALL_FOR_QUOTE",3,"4.5 kg",18/05/2026,"Apex Drives Inc","Drives",WH-3-B4,"Unparseable quote string"`,
    `IND-ERR-NEGSTOCK,"Inventory Sync Corrupt Row",low_qty,"$44.00",-9,"300 g",18/05/2026,"Kansai Precision","Sensors",WH-2-B8,"Negative stock quantity"`,
    `IND-ERR-BADWT,"Mystery Crate Assembly",AVAIL,"$310.00",2,"PALLET_TBD",18/05/2026,"RheinTech Automation","Controllers",WH-4-B1,"Invalid weight unit"`,
    `IND-ERR-BLANKNAME,"",AVAIL,"$28.50",15,"120 g",18/05/2026,"Kansai Precision","Cabling",WH-2-B5,"Missing required Board Item Name"`
  );

  return {
    id: "vendor-inventory-monday",
    title: "Messy Vendor Inventory & Pricing Drop -> monday.com Ops Board (525 Rows)",
    subtitle:
      "Multi-currency (EUR/USD/GBP/INR) & mixed Excel-serial/DD-MM-YYYY dates from 4 industrial distributors, diffed against 201 monday.com items with protected buyer notes.",
    targetPlatform: "monday",
    rowCount: lines.length - 1,
    defaultInstruction:
      "Add 35% retail markup rounded to .99, protect existing Description, and archive missing items.",
    rawCsv: lines.join("\n"),
    driftedWeek2Csv: driftedLines.join("\n"),
    existingSnapshot,
  };
}

// Both weeks retain the first product's ID and a second identifying field.
// Also recognize replays of just the intentionally quarantined rows.
// Match parsed values so CSV line endings and direct rows submissions behave alike.
export function containsBuiltInSample(rows: Record<string, string>[]): boolean {
  return rows.some((row) =>
    (row.Product_Title === "Orphan Sample Jacket (No SKU)" && row.EAN_Barcode === "4006381880019") ||
    (row.Material_Name === "Unnamed Loose Gasket" && row.Ops_Notes === "Blank Part_Code") ||
    ((row.Item_SKU ?? row.Supplier_Ref_No) === "AN 00101 NVY S" &&
      row.EAN_Barcode === "4006381100014") ||
    ((row.Part_Code ?? row.MPN_Reference) === "IND 001001 R2" &&
      row.Ops_Notes === "Vendor feed lot #1, RoHS certified.")
  );
}

export function getPresetById(id: string): PresetDatasetBundle | null {
  if (id === "european-apparel-shopify") return buildEuropeanApparelShopifyPreset();
  if (id === "vendor-inventory-monday") return buildVendorInventoryMondayPreset();
  return null;
}
