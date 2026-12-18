import { renderPageLayout } from "./layout";
import {
  renderDemoVideoBodyHtml,
  renderDualPricingBodyHtml,
  renderMondayPricingBodyHtml,
  SUPPORT_EMAIL,
} from "./marketplace";

export function renderShopifyGuidePage(): string {
  return renderPageLayout({
    title: "Shopify Variant & Bulk Supplier Import Guide — ClearSync",
    description:
      "How to normalize dirty wholesale supplier spreadsheets into grouped Shopify parent handles, Option1/Option2 matrices, Product CSVs, and Admin GraphQL productSet JSONL payloads.",
    activePath: "/shopify-guide",
    bodyHtml: `
      <article class="doc-prose">
        <h1>Shopify Wholesale Supplier Feed &amp; Variant Grouping Guide</h1>
        <p>
          Wholesale apparel, hardware, and distributor spreadsheets almost never arrive in Shopify's multi-row parent/variant structure. Vendors send European semicolon CSVs (<code>€ 1.249,50</code>), combine variant options into one cell (<code>"Navy / XL"</code>), duplicate SKUs across warehouse bins, and overwrite your hand-written SEO descriptions if imported blindly.
        </p>

        <h2>1. How ClearSync Groups Flat Supplier Rows into Shopify Parent Handles</h2>
        <ul>
          <li><strong>Clean Parent Product Titles:</strong> Strips trailing variant tokens such as <code>"Merino Ribbed Crewneck (Navy / XL)"</code> or <code>" - Navy / XL"</code> so every color and size shares one clean merchandising title and URL-safe <code>Handle</code>.</li>
          <li><strong>Deterministic Option Splitting:</strong> Splits combined columns like <code>Color / Size</code> on <code>/</code> (or <code>-</code>) into <code>Option1 Name: Color</code> and <code>Option2 Name: Size</code>.</li>
          <li><strong>Duplicate Bin SKU Consolidation:</strong> Normalizes messy vendor SKUs (<code>an-00101-nvy-s</code> and <code>AN 00101 NVY S</code> &rarr; <code>AN00101NVYS</code>) and sums available inventory across duplicate rows instead of overwriting stock with the last row.</li>
          <li><strong>Protected Merchandising Copy:</strong> When diffing against your existing Shopify catalog export, ClearSync preserves non-empty <code>Body (HTML)</code> descriptions on <code>UPDATE</code> rows so weekly supplier price/stock drops never wipe out curated storefront copy.</li>
        </ul>

        <h2>2. Choosing Between Official Shopify Product CSV and GraphQL <code>productSet</code> JSONL</h2>
        <ul>
          <li><strong>Official Shopify Product CSV (1 to 5,000 Variants):</strong> Download from the <em>Download CSV &amp; GraphQL Payloads</em> tab and upload directly in <em>Shopify Admin &rarr; Products &rarr; Import</em>. ClearSync keeps all sibling variants contiguous under their parent <code>Handle</code> and skips 100% unchanged products so imports finish fast.</li>
          <li><strong>Admin GraphQL <code>productSet</code> Bulk JSONL (5,000 to 100,000+ Variants):</strong> Upload the generated <code>.jsonl</code> file via Shopify's <code>stagedUploadsCreate</code> target and trigger <code>bulkOperationRunMutation</code> with the accompanying <code>productSet(input: $input, synchronous: false)</code> mutation.</li>
        </ul>

        <pre><code>mutation ClearSyncShopifyBulkProductSet($input: ProductSetInput!) {
  productSet(input: $input, synchronous: false) {
    product { id handle status }
    userErrors { code field message }
  }
}</code></pre>

        <p style="margin-top: 1.5rem;">
          <a href="/" class="btn btn-primary" style="text-decoration: none;">
            <span>Open Workbench with 520-Row EU Apparel Supplier Feed</span>
            <span class="btn-sub">Test live variant grouping, .99 retail markup &amp; protected SEO descriptions right now</span>
          </a>
        </p>
      </article>
    `,
  });
}

export function renderHowToUsePage(): string {
  return renderPageLayout({
    title: "How ClearSync Works & REST API Reference — ClearSync",
    description:
      "Architecture guide and REST API v1 documentation for ClearSync's AI-compiled 5,000-row deterministic spreadsheet normalizer and self-healing drift engine.",
    activePath: "/how-to-use",
    bodyHtml: `
      <article class="doc-prose">
        <h1>How ClearSync Works: AI-Compiled Deterministic Plumbing</h1>
        <p>
          Pushing a 5,000-row supplier spreadsheet directly through an LLM takes minutes, burns tokens, and silently drops or hallucinates rows. Legacy 2022 column-mapper templates (like static CSV updaters) break the moment a vendor renames <code>Unit_Cost_EUR</code> to <code>WholesalePrice (€)</code>.
        </p>
        <p>
          <strong>ClearSync combines the best of both worlds:</strong>
        </p>
        <ol>
          <li><strong>Compile Once from Headers + 25 Sample Rows:</strong> <code>POST /api/v1/compile-pipeline</code> inspects only column headers, at most 25 sample rows, your target schema (<code>shopify</code> or <code>monday</code>), and plain-English steering rules using Cloudflare Workers AI (<code>@cf/meta/llama-3.3-70b-instruct-fp8-fast</code>) backed by a deterministic fuzzy header/value-signature compiler.</li>
          <li><strong>Zero-<code>eval()</code> Typed <code>PipelineSpec</code>:</strong> Outputs an auditable JSON specification of composable transforms (<code>normalize_sku</code>, <code>parse_money</code>, <code>normalize_weight</code>, <code>normalize_date</code>, <code>map_enum</code>) and strict validators.</li>
          <li><strong>&lt;200ms 5,000-Row Deterministic Engine:</strong> <code>POST /api/v1/run-pipeline</code> runs in pure TypeScript on Cloudflare's edge, deduplicating keys, protecting manual fields, classifying every row into <code>CREATE</code>, <code>UPDATE</code>, <code>UNCHANGED</code>, <code>ARCHIVE_MISSING</code>, or <code>QUARANTINED_ERROR</code>, and emitting ready-to-run Shopify &amp; monday.com payloads.</li>
          <li><strong>Self-Healing Schema Drift:</strong> <code>POST /api/v1/heal-drift</code> detects renamed or shifted vendor columns, remaps your saved <code>PipelineSpec</code> via header semantics + value distributions, and verifies zero unexpected schema quarantines before syncing.</li>
        </ol>

        <h2>Plain-English Exception Steering Examples</h2>
        <ul>
          <li><code>"Split column Color / Size on / into Color and Size"</code></li>
          <li><code>"Add 35% retail markup rounded to .99"</code> or <code>"Apply 1.45x markup to Unit_Cost_EUR rounded to .99"</code></li>
          <li><code>"Ignore rows with stock &lt; 2"</code> or <code>"Quarantine rows where stock &lt; 5"</code></li>
          <li><code>"Protect existing Description and Title"</code></li>
          <li><code>"Strip leading zeros from SKU and archive missing items"</code></li>
        </ul>

        <h2>REST API v1 Reference</h2>
        <h3>1. Compile Deterministic Pipeline Spec</h3>
        <pre><code>POST /api/v1/compile-pipeline
Content-Type: application/json
X-Workspace-Id: my-ops-team

{
  "targetPlatform": "shopify",
  "rawInput": "Item_SKU;Product_Title;Color / Size;Unit_Cost_EUR;On_Hand_Qty\\nAN-101-NVY-S;Merino Crew;Navy / S;€ 48,50;14",
  "userInstruction": "Split column Color / Size on / into Color and Size, apply 1.45x markup rounded to .99"
}</code></pre>

        <h3>2. Execute 5,000-Row Pipeline &amp; Multi-Target Diff</h3>
        <pre><code>POST /api/v1/run-pipeline
Content-Type: application/json

{
  "rawInput": "...",
  "spec": { "...compiled PipelineSpec..." },
  "existingSnapshot": [
    { "sku": "AN101NVYS", "title": "Merino Crew", "body_html": "&lt;p&gt;Protected SEO copy&lt;/p&gt;", "price": 76.99, "inventory_qty": 10 }
  ]
}</code></pre>

        <h3>3. Self-Heal Drifted Supplier Headers</h3>
        <pre><code>POST /api/v1/heal-drift
Content-Type: application/json

{
  "spec": { "...saved Week-1 PipelineSpec..." },
  "previousHeaders": ["Item_SKU", "Product_Title", "Color / Size", "Unit_Cost_EUR", "On_Hand_Qty"],
  "rawInput": "Supplier_Ref_No;Product_Title;Variant_Options;WholesalePrice (€);Available_Stock;EU_Tariff_HS_Code\\n..."
}</code></pre>

        <h2>monday.com Reviewer Verification Checklist &amp; Support</h2>
        <ul>
          <li><strong>What Each Feature Is, What Happens on Use &amp; Why It Matters:</strong> The <em>Headers + 25-Row AI Compiler</em> drafts a zero-<code>eval()</code> JSON <code>PipelineSpec</code> via included Cloudflare Workers AI (0 monday AI credits) without ever sending full 5,000-row sheets to an LLM; the <em>Deterministic Upsert Diff Engine</em> classifies rows into <code>CREATE</code>, <code>UPDATE</code>, <code>UNCHANGED</code>, <code>ARCHIVE_MISSING</code>, and line-numbered <code>QUARANTINED_ERROR</code> while protecting manual buyer notes; the <em>Self-Healing Drift Engine</em> remaps renamed Week-2 vendor columns automatically.</li>
          <li><strong>Zero-Login Animated Walkthrough:</strong> Visit <a href="/demo-video"><code>/demo-video</code></a> for an instant self-playing 3-step visual demo.</li>
          <li><strong>Direct Reviewer &amp; Customer Support Email:</strong> <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> (PiStack Engineering).</li>
        </ul>
      </article>
    `,
  });
}

export function renderPrivacyPage(): string {
  return renderPageLayout({
    title: "Privacy Policy & Zero-Full-Sheet-LLM Guarantee — ClearSync",
    description:
      "ClearSync privacy architecture: full supplier spreadsheets execute deterministically in ephemeral Cloudflare Worker memory without persisting raw customer or catalog rows.",
    activePath: "/privacy",
    bodyHtml: `
      <article class="doc-prose">
        <h1>Privacy Policy &amp; Data Handling Architecture</h1>
        <p><strong>Effective Date:</strong> December 12, 2026</p>

        <h2>1. Zero Full-Spreadsheet LLM Exfiltration</h2>
        <p>
          ClearSync is architected so your complete 5,000+ row spreadsheets and pricing catalogs are <strong>never</strong> transmitted to external third-party AI training endpoints:
        </p>
        <ul>
          <li>When compiling or healing a <code>PipelineSpec</code>, ClearSync inspects <strong>only column header names and at most 25 sample rows</strong> via Cloudflare Workers AI on Cloudflare's edge network (where customer inputs are never used to train foundation models).</li>
          <li>Full-dataset parsing, SKU deduplication, currency conversion, and upsert diffing run 100% deterministically in ephemeral V8 isolate memory and are discarded immediately after returning your HTTP response.</li>
        </ul>

        <h2>2. What State Is Stored in <code>SyncProfileDO</code></h2>
        <ul>
          <li><strong>Saved Pipeline Profiles:</strong> Only column header lists and declarative JSON transform rules (<code>PipelineSpec</code>) that you explicitly save for reuse and schema-drift healing.</li>
          <li><strong>Sync Telemetry Counters:</strong> Aggregate row counts, execution latency (ms), and monthly AI compiler token counters per workspace ID for quota enforcement.</li>
          <li><strong>Zero Credentials Stored in Plaintext:</strong> Embedded monday.com Board View mutations execute through the authenticated user's session via <code>monday-sdk-js</code> without storing personal OAuth tokens on ClearSync servers.</li>
        </ul>

        <h2>3. GDPR, CCPA &amp; Profile Deletion</h2>
        <p>
          Workspace administrators can list and permanently delete saved supplier profiles at any time via the Workbench Profile Inspector or <code>DELETE /api/v1/profiles/:id</code>. For data protection inquiries, contact <a href="/support">ClearSync Operations Support</a> or email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.
        </p>
      </article>
    `,
  });
}

export function renderTermsPage(): string {
  return renderPageLayout({
    title: "Terms of Service & Workspace Quotas — ClearSync",
    description: "ClearSync terms of service, deterministic execution guarantees, and workspace tier entitlements.",
    activePath: "/terms",
    bodyHtml: `
      <article class="doc-prose">
        <h1>Terms of Service &amp; Plan Quotas</h1>
        <p><strong>Effective Date:</strong> December 12, 2026</p>

        <h2>1. Deterministic Preview Before Production Mutation</h2>
        <p>
          ClearSync classifies every row into <code>CREATE</code>, <code>UPDATE</code>, <code>UNCHANGED</code>, <code>ARCHIVE_MISSING</code>, or <code>QUARANTINED_ERROR</code> prior to export or board execution. Customers are responsible for reviewing the Upsert Diff Table and Quarantined Row Errors before applying bulk mutations to production Shopify stores or monday.com boards.
        </p>

        <h2>2. Workspace Tiers &amp; Hard Monthly AI Token Caps</h2>
        <p>
          To guarantee predictable multi-tenant performance and zero surprise overage charges, each workspace enforces a hard monthly AI compiler token cap inside <code>SyncProfileDO</code> (when reached, ClearSync seamlessly falls back to its built-in deterministic fuzzy header compiler so production feeds never halt):
        </p>
        <ul>
          <li><strong>Free Starter Tier:</strong> Up to 25,000 deterministically normalized rows/month &amp; 50,000 Workers AI compiler tokens/month.</li>
          <li><strong>Pro Merchandising Tier:</strong> Up to 500,000 rows/month, 1,000,000 AI compiler tokens/month, and unlimited saved Self-Healing Supplier Profiles (billed via Polar.sh, Dodo Payments, or monday.com Marketplace).</li>
          <li><strong>Business Supply Chain Tier:</strong> Up to 5,000,000 rows/month &amp; 5,000,000 AI compiler tokens/month with multi-board GraphQL batch orchestration.</li>
        </ul>
      </article>
    `,
  });
}

export function renderSupportPage(): string {
  return renderPageLayout({
    title: "Quarantine Diagnostic Reference & Operations Support — ClearSync",
    description: "Troubleshooting quarantined supplier spreadsheet rows, schema drift alerts, and monday.com / Shopify sync workflows.",
    activePath: "/support",
    bodyHtml: `
      <article class="doc-prose">
        <h1>Quarantine Diagnostic Playbook &amp; Support</h1>
        <p>
          Whenever ClearSync isolates a supplier row into <code>QUARANTINED_ERROR</code>, it records the exact 1-based spreadsheet line number and a deterministic error code so you can either steer an exception rule or send the downloadable Quarantine CSV back to your vendor.
        </p>

        <h2>Deterministic Validator Error Codes</h2>
        <ul>
          <li><code>MISSING_PRIMARY_KEY</code> — The mapped SKU / Part Code cell was blank after stripping punctuation. Fix the vendor row or map a fallback reference column.</li>
          <li><code>INVALID_MONEY</code> — Cell contained non-numeric placeholder text like <code>"TBD"</code> or <code>"CALL_BUYER"</code> instead of a parseable price.</li>
          <li><code>NON_POSITIVE_NUMBER</code> — Cost or retail price was zero or negative (common when vendors mix accounting credit memos into inventory drops). Add a steering filter or send back to vendor.</li>
          <li><code>PRICE_BELOW_COST</code> — Computed retail price is lower than normalized wholesale cost, preventing accidental negative-margin listings.</li>
          <li><code>INVALID_DATE</code> — Supplier ETA date was an impossible calendar date (e.g., <code>31/02/2026</code>) or unrecognized text.</li>
          <li><code>INVALID_WEIGHT</code> — Weight column contained unknown text (e.g., <code>"PALLET_TBD"</code>) rather than <code>g</code>, <code>kg</code>, <code>oz</code>, or <code>lb</code>.</li>
          <li><code>DUPLICATE_PRIMARY_KEY</code> — Triggered when you steer <code>"quarantine duplicate SKUs"</code> instead of merging and summing warehouse bin quantities.</li>
        </ul>

        <h2>Contact ClearSync Engineering</h2>
        <ul>
          <li><strong>Support Email:</strong> <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></li>
          <li><strong>GitHub Issue Tracker:</strong> <a href="https://github.com/nsangwan/clearsync-importer/issues">github.com/nsangwan/clearsync-importer/issues</a></li>
          <li><strong>Support SLA:</strong> Business &amp; Pro workspaces receive priority schema-drift engineering response within 1 business day.</li>
        </ul>
      </article>
    `,
  });
}

export function renderMondayPricingPage(): string {
  return renderPageLayout({
    title: "Native monday.com Pricing — ClearSync",
    description:
      "ClearSync native monday.com Marketplace seat-tier pricing ($0 Free, $19 Team, $39 Pro, $79 Enterprise) with zero external checkout links.",
    activePath: "/monday-pricing",
    bodyHtml: renderMondayPricingBodyHtml(),
  });
}

export function renderPricingPage(options?: { polarCheckoutUrl?: string | null }): string {
  return renderPageLayout({
    title: "Pricing (monday.com Native & Standalone Web / Shopify) — ClearSync",
    description:
      "ClearSync dual-platform pricing covering native monday.com Marketplace billing and standalone Web/Shopify Polar.sh plans.",
    activePath: "/pricing",
    bodyHtml: renderDualPricingBodyHtml(options?.polarCheckoutUrl),
    inlineScript: `
      document.querySelectorAll("[data-intent-source]").forEach((el) => {
        el.addEventListener("click", () => {
          const source = el.getAttribute("data-intent-source") || "pricing-page";
          const tier = el.getAttribute("data-intent-tier") || "pro";
          try {
            const p = fetch("/api/v1/intent", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "upgrade_click", tier, source }),
              keepalive: true,
            });
            if (p && typeof p.catch === "function") p.catch(() => {});
          } catch {}
        });
      });
    `,
  });
}

export function renderDemoVideoPage(): string {
  return renderPageLayout({
    title: "3-Step Animated Product Walkthrough — ClearSync",
    description:
      "Zero-login self-playing 3-step visual walkthrough of ClearSync's AI pipeline compiler, 5,000-row deterministic upsert diff, and Week-2 supplier header drift healing.",
    activePath: "/demo-video",
    bodyHtml: renderDemoVideoBodyHtml(),
  });
}
