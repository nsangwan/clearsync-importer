# monday.com Marketplace WorkForm Submission Pack

Ready-to-paste Developer Center & Marketplace WorkForm submission answers for **ClearSync — Self-Healing Spreadsheet & Vendor Feed Upserter** (PiStack).

---

## 1. Core App Identity

- **App Name:** `ClearSync — Self-Healing Spreadsheet & Vendor Feed Upserter`
- **monday.com App ID:** `13051721`
- **Vendor / Publisher:** PiStack (`hello@pistacks.com`)
- **Production Base URL:** `https://clearsync.pistacks.com`
- **Monetization Model:** Native `monday.com` Marketplace Monetization (`Free: $0/mo ≤3 users`, `Team: $19/mo ≤15 users`, `Pro: $39/mo ≤50 users`, `Enterprise: $79/mo unlimited users`)

---

## 2. Short Description (`58 / 60` characters — strictly `<= 60`)

```text
Self-healing 5,000-row CSV/XLSX upserts & drift remapping.
```

- **Exact Character Count:** `58` characters (verified `<= 60` WorkForm limit).

---

## 3. Long Description (`1221` characters — within `600–1,600` range)

```text
Importing recurring vendor catalogs, inventory drops, and messy operational spreadsheets into monday.com breaks static column mappers whenever a supplier renames headers, mixes European decimals (€ 1.249,50), duplicates warehouse bin SKUs, or overwrites manual buyer notes. Sending full 5,000-row sheets through an LLM is slow, costly, and hallucinates rows.

• Compile Once from Headers + 25 Sample Rows: ClearSync inspects only column headers, at most 25 sample rows, and your plain-English steering rules via included Cloudflare Workers AI—consuming zero monday.com AI credits and never sending full spreadsheets to an LLM—to compile an auditable, zero-eval() JSON PipelineSpec.
• <200ms 5,000-Row Deterministic Upsert Engine: Executes in pure TypeScript on Cloudflare's edge, summing duplicate SKU bins, protecting non-empty buyer notes, skipping 100% unchanged rows to save API quota, and classifying every row into CREATE, UPDATE, UNCHANGED, ARCHIVE_MISSING, or line-numbered QUARANTINED_ERROR.
• Self-Healing Vendor Schema Drift: Automatically detects renamed Week-2 supplier headers via value-distribution signatures and verifies zero unexpected quarantines before syncing batched GraphQL mutations to monday.com.
```

- **Exact Character Count:** `1221` characters (verified within `600–1,600` range).

---

## 4. Mandatory 2026 AI Capability Disclosure

- **Includes AI capabilities?** `Yes`
- **Consumes monday.com AI credits?** `No (0 monday AI credits required — Cloudflare Workers AI compilation is included)`
- **Reviewer Architecture & Safety Explanation (paste into AI Disclosure notes):**

```text
Includes AI capabilities: YES (0 monday.com AI credits consumed).
ClearSync uses Cloudflare Workers AI (@cf/meta/llama-3.3-70b-instruct-fp8-fast) solely to compile or heal declarative JSON PipelineSpec column mappings from header names and at most 25 sample rows (full spreadsheets never leave ephemeral Worker V8 memory and are never sent to any LLM). Every compiled or drift-healed PipelineSpec is deterministically verified against sample rows and produces a complete Before -> After upsert diff table (CREATE, UPDATE, UNCHANGED, ARCHIVE_MISSING, QUARANTINED_ERROR) before any batched GraphQL mutations run against monday.com. Zero eval() is used anywhere.
```

---

## 5. OAuth Scopes Requested & Per-Scope Justification

| OAuth Scope | Exact Least-Privilege Justification for monday.com Reviewers |
| :--- | :--- |
| `boards:read` | Read target monday.com board columns and existing item snapshots so ClearSync can compute deterministic CREATE/UPDATE/UNCHANGED diffs and protect manual buyer notes. |
| `boards:write` | Execute rate-limit-safe batched GraphQL create_item and change_multiple_column_values mutations for verified CREATE and UPDATE rows. |
| `me:read` | Identify the authenticated monday.com workspace operator managing saved supplier profiles inside the embedded Board View and Dashboard Widget. |

---

## 6. Required Marketplace & Compliance URLs

> **Reviewer & WorkForm Note (Native Monetization Compliance):** Always paste `https://clearsync.pistacks.com/monday-pricing` in the monday.com Marketplace WorkForm. It renders pure native monday.com Marketplace seat-tier billing (`$0 / $19 / $39 / $79`) with zero external checkout links. (`https://clearsync.pistacks.com/pricing` documents dual standalone Web/Shopify vs monday.com native billing.)

- **Pricing URL (Native monday.com Monetization):** `https://clearsync.pistacks.com/monday-pricing`
- **How to Use / Setup & Reviewer Verification Guide:** `https://clearsync.pistacks.com/how-to-use`
- **Shareable Zero-Login Reviewer Demo Video / Animated Walkthrough URL:** `https://clearsync.pistacks.com/demo-video`
- **Privacy Policy URL:** `https://clearsync.pistacks.com/privacy`
- **Terms of Service URL:** `https://clearsync.pistacks.com/terms`
- **Support URL:** `https://clearsync.pistacks.com/support`
- **Support Email:** `hello@pistacks.com`
- **LLM & Crawler Discovery Endpoints:** `https://clearsync.pistacks.com/llms.txt`, `https://clearsync.pistacks.com/sitemap.xml`, `https://clearsync.pistacks.com/robots.txt`

### Feature Deployment URLs (`Feature Details > 2. Deployment > External hosting` -> Promote to `Live`)

- **Board View:** `https://clearsync.pistacks.com/monday-view` — Configure under Feature Details > 2. Deployment > External hosting and promote to Live.
- **Dashboard Widget:** `https://clearsync.pistacks.com/monday-view?mode=widget` — Configure under Feature Details > 2. Deployment > External hosting and promote to Live.

---

## 7. Exact-Dimension Marketplace Graphic Assets (`docs/marketplace-assets/`)

All assets incorporate the official PiStack mark and have been verified with `PIL` and macOS `sips`:

| WorkForm Slot | Required Dimensions | Verified File Path in Repository |
| :--- | :--- | :--- |
| **App Icon** | `192 x 192` PNG | `docs/marketplace-assets/app-icon-192x192.png` |
| **App Card** | `592 x 348` PNG | `docs/marketplace-assets/app-card-592x348.png` |
| **Gallery Image 1 (Step 1: AI Compiler)** | `1920 x 960` PNG | `docs/marketplace-assets/gallery-1-compiler-1920x960.png` |
| **Gallery Image 2 (Step 2: Deterministic Verifier)** | `1920 x 960` PNG | `docs/marketplace-assets/gallery-2-verifier-1920x960.png` |
| **Gallery Image 3 (Step 3: Zero-Token Live Run)** | `1920 x 960` PNG | `docs/marketplace-assets/gallery-3-live-1920x960.png` |
