# ClearSync — Self-Healing AI-Compiled 5,000-Row Spreadsheet & Supplier-Feed Upserter

**Live Production App:** https://clearsync-importer.nitin-sngwn.workers.dev

ClearSync replaces brittle static CSV column templates (e.g., *Update with Excel / CSV* on monday.com) and fragile manual wholesale feed cleanups on Shopify without pushing full 5,000-row spreadsheets through an LLM.

## Why AI-Compiled Deterministic Plumbing Beats Static Templates & Raw ChatGPT

1. **Compile Once from Headers + 25 Sample Rows (`/api/v1/compile-pipeline`):** Sends only column headers, at most 25 sample rows, the target schema (`shopify` or `monday`), and optional plain-English exception steering to Cloudflare Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) backed by a deterministic fuzzy header & value-signature compiler.
2. **Zero-`eval()` Typed `PipelineSpec`:** Produces an auditable JSON specification of composable transforms (`normalize_sku`, `parse_money`, `normalize_weight`, `normalize_date`, `map_enum`) and row validators.
3. **`<200ms` 5,000-Row Deterministic Engine (`src/pipeline/`):**
   - **Parsers:** Single-pass RFC-4180 CSV, European semicolon CSV, TSV, JSON/JSONL, and pure-Web OpenXML `.xlsx` workbooks (`fflate`).
   - **Normalizers:** Global currencies (`"€ 1.249,50"`, `"$42.00 USD"`, `"₹1,999"`, `"Rs. 1,25,000.50"`), FX conversion, `.99` / `.95` retail psychological markup rounding, metric/imperial weight normalization (`12 oz` -> `340.19 g`, `1.5 kg` -> `1500 g`), and ISO/DD-MM-YYYY/Excel 1900 serial dates (`46191` -> `2026-06-18`).
   - **Key Deduplication & Shopify Variant Grouping:** Strips SKU punctuation/spaces/leading zeros, merges duplicate warehouse bin rows while summing inventory, strips variant suffixes from parent product titles, and splits `"Navy / XL"` into `Option1: Color` & `Option2: Size`.
   - **Upsert & Diff Planner:** Diffs against an existing catalog snapshot to classify every row into `CREATE`, `UPDATE` (respecting **protected fields** like manual SEO `body_html` or monday.com buyer `description` notes), `UNCHANGED` (skipping redundant API mutations), `ARCHIVE_MISSING`, or `QUARANTINED_ERROR` (exact 1-based spreadsheet line number + failing validator code).
4. **Self-Healing Schema Drift (`/api/v1/heal-drift`):** Detects when a vendor renames columns (e.g., `Unit_Cost_EUR` -> `WholesalePrice (€)`) or inserts extra columns, auto-remaps `PipelineSpec` via header semantics + cell value signatures, and verifies zero unexpected schema quarantines on sample rows.
5. **SQLite Durable Object (`SyncProfileDO`):** Per-workspace profile storage, snapshot persistence, sync run telemetry, Polar.sh / Dodo Payments / monday.com Marketplace entitlement hooks, and hard monthly AI compiler token caps.

## Multi-Target Exports & Routes

- `/` — Interactive Split-Pane Web Workbench (includes 1-click **520-Row EU Apparel Supplier Feed -> Shopify Variants** and **525-Row Multi-Vendor Inventory Drop -> monday.com Board** dirty datasets + **1-Click Week-2 Schema Drift Simulator**)
- `/monday-view` — Embedded monday.com Board View (`monday-sdk-js` live context & batched `create_item` / `change_multiple_column_values` GraphQL mutations)
- `/shopify-guide` — Shopify Variant Grouping, Official Product CSV & Admin GraphQL `productSet` Bulk JSONL Guide
- `/how-to-use` — Architecture & REST API v1 Reference
- `/privacy`, `/terms`, `/support`, `/monday-app-manifest.json`

## Local Development, Testing & Deployment

```bash
npm install
npx wrangler types
npm test          # Runs 42 Vitest tests in workerd via @cloudflare/vitest-plugin
npm run build     # Runs tsc --noEmit && wrangler deploy --dry-run
npx wrangler deploy
```
