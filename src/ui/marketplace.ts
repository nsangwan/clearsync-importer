import { priceFeedback } from "./feedback";
/**
 * monday.com Marketplace Native Pricing (/monday-pricing), Dual Shopify/Web vs monday Pricing (/pricing),
 * Self-Playing HTML5/CSS 3-Step Demo Walkthrough (/demo-video), and Crawler/LLM Discovery Routes
 * for ClearSync (monday.com App ID 13051721).
 */

import { escapeHtml } from "./layout";

export const CLEARSYNC_BASE_URL = "https://clearsync.pistacks.com";
export const CLEARSYNC_APP_ID = "13051721";
export const CLEARSYNC_INDEXNOW_KEY = "c1ea4517c13051721f4c704e9a1b2c3e";
export const CLEARSYNC_POLAR_CHECKOUT_URL =
  "https://buy.polar.sh/polar_cl_2PccnLS0X1AW8d6YNxXfngaRg2EQoUz1FCln132JtFh";
export const SUPPORT_EMAIL = "hello@pistacks.com";

export interface ClearSyncProUpgradeInfo {
  plan: string;
  priceMonthlyUsd: number;
  upgradeUrl: string;
  pricingUrl: string;
  mondayPricingUrl: string;
  wiseB2bInvoiceUrl: string;
  wiseB2bInvoiceEndpoint: string;
  mcpEndpoint: string;
  deliverables: string[];
}

export function buildProUpgradeInfo(
  origin = CLEARSYNC_BASE_URL,
  polarCheckoutUrl = CLEARSYNC_BASE_URL + "/checkout/pro"
): ClearSyncProUpgradeInfo {
  const cleanOrigin = origin.replace(/\/+$/, "");
  return {
    plan: "ClearSync Pro",
    priceMonthlyUsd: 39,
    upgradeUrl: polarCheckoutUrl,
    pricingUrl: `${cleanOrigin}/pricing`,
    mondayPricingUrl: `${cleanOrigin}/monday-pricing`,
    wiseB2bInvoiceUrl: `${cleanOrigin}/pricing#wise-invoice`,
    wiseB2bInvoiceEndpoint: `${cleanOrigin}/api/v1/lead`,
    mcpEndpoint: `${cleanOrigin}/mcp`,
    deliverables: [
      "5,000-row batch upsert & quarantined-row CSV download/replay",
      "Scheduled recurring supplier-feed sync & drift alerts",
      `Hosted Streamable HTTP MCP endpoint (${cleanOrigin}/mcp) for automated ERP/AI workflows`,
    ],
  };
}

export function renderMondayPricingBodyHtml(): string {
  return `
    <article class="doc-prose" style="max-inline-size:1060px;">
      <span class="badge badge-CREATE">100% Native monday.com Marketplace Monetization • App ID ${CLEARSYNC_APP_ID}</span>
      <h1 style="margin-block-top:0.55rem;">ClearSync Pricing for monday.com Workspaces</h1>
      <p>
        For monday.com workspaces, ClearSync is billed exclusively through <strong>native monday.com Marketplace monetization</strong>.
        Plan selection, seat upgrades, free trials, and billing invoices are handled natively inside monday.com
        (<strong>Admin &rarr; Billing &rarr; Apps</strong>) — with zero external checkout forms and <strong>0 monday.com AI credits consumed</strong>.
      </p>

      <div class="drift-alert" style="margin-block:1rem 1.25rem;">
        <strong>Zero Full-Sheet LLM Guarantee:</strong> ClearSync compiles typed zero-<code>eval()</code> pipeline rules from headers + at most 25 sample rows via included Cloudflare Workers AI, then normalizes and diffs 5,000+ rows deterministically in under 200ms.
      </div>

      <div tabindex="0" role="region" aria-labelledby="cs-monday-pricing-caption" class="table-wrapper" style="margin-block-end:14px;">
        <table class="data-table">
          <caption id="cs-monday-pricing-caption">Native monday.com Marketplace seat-tier pricing plans for ClearSync</caption>
          <thead>
            <tr>
              <th scope="col">monday.com Plan Tier</th>
              <th scope="col">Seat Allowance</th>
              <th scope="col">Monthly Price (USD)</th>
              <th scope="col">Included Row &amp; AI Quotas</th>
              <th scope="col">What Happens on Use &amp; Why It Matters</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Free</th>
              <td data-col-label="Seat Allowance">Up to 3 users</td>
              <td data-col-label="Monthly Price"><strong>$0/mo</strong></td>
              <td data-col-label="Quotas">25,000 rows/mo &bull; 50k AI tokens (0 monday credits)</td>
              <td data-col-label="Included">CSV/TSV/JSON/XLSX normalization, duplicate SKU bin summing, protected non-empty buyer notes, CREATE/UPDATE/UNCHANGED diff preview, and line-numbered Quarantine CSV export.</td>
            </tr>
            <tr>
              <th scope="row">Team</th>
              <td data-col-label="Seat Allowance">Up to 15 users</td>
              <td data-col-label="Monthly Price"><strong>$19/mo</strong></td>
              <td data-col-label="Quotas">200,000 rows/mo &bull; 300k AI tokens (0 monday credits)</td>
              <td data-col-label="Included">Saved supplier profiles in <code>SyncProfileDO</code>, plain-English exception steering, and batched rate-limit-safe monday.com GraphQL upserts.</td>
            </tr>
            <tr>
              <th scope="row">Pro</th>
              <td data-col-label="Seat Allowance">Up to 50 users</td>
              <td data-col-label="Monthly Price"><strong>$39/mo</strong></td>
              <td data-col-label="Quotas">1,000,000 rows/mo &bull; 1M AI tokens (0 monday credits)</td>
              <td data-col-label="Included">Self-healing Week-2 supplier header drift remapping (<code>/api/v1/heal-drift</code>), Dashboard Drift Monitor widget, and priority 1-business-day support.</td>
            </tr>
            <tr>
              <th scope="row">Enterprise</th>
              <td data-col-label="Seat Allowance">Unlimited users</td>
              <td data-col-label="Monthly Price"><strong>$79/mo</strong></td>
              <td data-col-label="Quotas">5,000,000 rows/mo &bull; 5M AI tokens (0 monday credits)</td>
              <td data-col-label="Included">Unlimited users across all monday.com supply-chain and merchandising boards, multi-board GraphQL batch orchestration, and priority 4-business-hour engineering SLA.</td>
            </tr>
          </tbody>
        </table>
      </div>

      ${priceFeedback("monday")}
      <h2>How Native monday.com Billing Works</h2>
      <ul>
        <li><strong>Consolidated monday.com Invoicing:</strong> Manage your ClearSync tier directly inside monday.com without any external payment account.</li>
        <li><strong>Zero-Halt Deterministic Fallback:</strong> If a workspace reaches its monthly AI compiler token cap, ClearSync automatically falls back to its built-in deterministic header &amp; value-signature compiler so recurring vendor imports never halt.</li>
        <li><strong>Support &amp; Procurement Contact:</strong> Reach PiStack engineering at <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</li>
      </ul>

      <div style="display:flex;flex-wrap:wrap;gap:0.65rem;margin-block-start:1.35rem;">
        <a href="/demo-video" class="btn btn-primary" style="text-decoration:none;">
          <span>Watch 3-Step Animated Product Walkthrough</span>
          <span class="btn-sub">Zero-login visual demo of AI compile, 5,000-row diff &amp; drift healing</span>
        </a>
        <a href="/how-to-use" class="btn" style="text-decoration:none;">
          <span>Read Reviewer Setup &amp; API Guide</span>
          <span class="btn-sub">Step-by-step monday.com verification checklist</span>
        </a>
      </div>
    </article>
  `;
}

export function renderDualPricingBodyHtml(polarCheckoutUrl?: string | null): string {
  const proPrice = `$${buildProUpgradeInfo().priceMonthlyUsd}/mo`;
  const checkoutHref = polarCheckoutUrl === undefined ? CLEARSYNC_POLAR_CHECKOUT_URL : polarCheckoutUrl;
  const polarCtaHtml = checkoutHref
    ? `<a href="/checkout/pro" class="btn btn-primary" target="_blank" rel="noopener noreferrer">
          <span>Upgrade to ClearSync Pro (${proPrice} via Polar.sh)</span>
          <span class="btn-sub">Unlocks 500k+ rows/mo, scheduled drift alerts, quarantine CSV replay &amp; hosted MCP</span>
        </a>`
    : "";
  return `
    <article class="doc-prose" style="max-inline-size:1060px;">
      <span class="badge badge-UPDATE">Dual Platform Pricing • monday.com Native Billing vs Standalone Web / Shopify</span>
      <h1 style="margin-block-top:0.55rem;">ClearSync Pricing — monday.com Workspaces &amp; Standalone Web / Shopify</h1>
      <p>
        ClearSync powers deterministic 5,000-row supplier feed normalization for both <strong>monday.com boards</strong> and <strong>standalone Web / Shopify merchandising teams</strong>:
      </p>

      <h2>Option A — monday.com Workspaces (100% Native monday.com Marketplace Billing)</h2>
      <p>
        Teams running ClearSync inside monday.com Board Views and Dashboard Widgets subscribe natively through monday.com Marketplace monetization
        (<strong>Free: up to 3 users &middot; $0/mo</strong>, <strong>Team: up to 15 users &middot; $19/mo</strong>,
        <strong>Pro: up to 50 users &middot; $39/mo</strong>, <strong>Enterprise: unlimited users &middot; $79/mo</strong>) — billed directly on your monday.com invoice with 0 monday.com AI credits consumed.
      </p>
      <div style="display:grid;justify-items:start;gap:14px;">
        <a href="/monday-pricing" class="btn btn-primary" style="text-decoration:none;">
          <span>View Pure Native monday.com Seat-Tier Pricing (/monday-pricing)</span>
          <span class="btn-sub">Official monday.com Marketplace billing table with zero external checkout links</span>
        </a>
        ${priceFeedback("monday")}
      </div>

      <h2>Option B — Standalone Web &amp; Shopify Bulk Merchandising (Billed via Polar.sh)</h2>
      <p>
        E-commerce and operations teams using the standalone ClearSync Workbench at <code>/</code> for Shopify Product CSV and Admin GraphQL <code>productSet</code> JSONL generation subscribe via <strong>Polar.sh</strong> (Merchant of Record):
      </p>
      <ul>
        <li><strong>Standalone Free Starter ($0/mo):</strong> Up to 25,000 normalized rows/month &amp; 50,000 Workers AI compiler tokens/month.</li>
        <li><strong>Standalone Pro Merchandising (${proPrice} via Polar.sh):</strong> Up to 500,000 rows/month, 1,000,000 AI compiler tokens/month, quarantined-row CSV replay, scheduled recurring supplier-feed sync &amp; drift alerts, protected SEO <code>Body (HTML)</code> preservation, and unlimited saved Self-Healing Supplier Profiles.</li>
        <li><strong>Standalone Business Supply Chain:</strong> Up to 5,000,000 rows/month &amp; priority engineering support. <a id="wise-invoice" href="mailto:nitin@pistacks.com?subject=ClearSync%20Wise%20B2B%20invoice">Request a Wise B2B invoice</a> by email. Include your company, plan and preferred currency (USD, EUR, GBP or CAD).</li>
      </ul>
      <div style="display:flex;flex-wrap:wrap;align-items:flex-start;gap:14px;margin-block:1rem 0.5rem;">
        ${polarCtaHtml}
        ${priceFeedback("pro")}
        <a href="/" class="btn">
          <span>Open Live ClearSync Workbench</span>
          <span class="btn-sub">Test 520-row supplier normalization &amp; Week-2 drift healing right now</span>
        </a>
      </div>
    </article>
  `;
}

export function renderDemoVideoBodyHtml(): string {
  return `
    <style>
      .cs-radio { position: absolute; opacity: 0; pointer-events: none; }
      .cs-controls { display: flex; flex-wrap: wrap; gap: 0.55rem; margin-block: 1rem 1.25rem; }
      .cs-lbl {
        display: inline-flex; align-items: center; padding: 0.55rem 0.95rem;
        border-radius: 999px; border: 1.5px solid var(--border-strong);
        background: var(--surface); color: var(--ink); font-size: 0.84rem; font-weight: 700; cursor: pointer;
      }
      #cs-auto:checked ~ .cs-controls label[for="cs-auto"],
      #cs-s1:checked ~ .cs-controls label[for="cs-s1"],
      #cs-s2:checked ~ .cs-controls label[for="cs-s2"],
      #cs-s3:checked ~ .cs-controls label[for="cs-s3"] {
        background: var(--accent); border-color: var(--accent); color: #fff;
      }
      .cs-stage {
        position: relative; background: #0f172a; color: #f8fafc;
        border-radius: 14px; border: 1px solid #334155; overflow: hidden; min-block-size: 475px;
      }
      .cs-head {
        display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem;
        padding: 0.85rem 1.25rem; background: #020617; border-block-end: 1px solid #1e293b; font-size: 0.82rem;
      }
      .cs-prog { block-size: 4px; background: #1e293b; overflow: hidden; }
      .cs-prog-bar {
        block-size: 100%; background: linear-gradient(90deg, #0f52ba, #10b981);
        transform-origin: left center; animation: csProg 18s linear infinite;
      }
      .cs-slide { padding: 1.45rem; display: none; }
      #cs-s1:checked ~ .cs-stage .cs-slide--1,
      #cs-s2:checked ~ .cs-stage .cs-slide--2,
      #cs-s3:checked ~ .cs-stage .cs-slide--3 { display: block; }
      #cs-s1:checked ~ .cs-stage .cs-prog-bar,
      #cs-s2:checked ~ .cs-stage .cs-prog-bar,
      #cs-s3:checked ~ .cs-stage .cs-prog-bar { animation: none; }
      #cs-auto:checked ~ .cs-stage .cs-slide {
        display: block; position: absolute; inset: 54px 0 0 0; opacity: 0; pointer-events: none;
      }
      #cs-auto:checked ~ .cs-stage .cs-slide--1 { animation: csS1 18s ease-in-out infinite; }
      #cs-auto:checked ~ .cs-stage .cs-slide--2 { animation: csS2 18s ease-in-out infinite; }
      #cs-auto:checked ~ .cs-stage .cs-slide--3 { animation: csS3 18s ease-in-out infinite; }
      @keyframes csProg { 0% { transform: scaleX(0); } 100% { transform: scaleX(1); } }
      @keyframes csS1 { 0%, 30% { opacity: 1; pointer-events: auto; } 33%, 100% { opacity: 0; } }
      @keyframes csS2 { 0%, 31% { opacity: 0; } 34%, 63% { opacity: 1; pointer-events: auto; } 66%, 100% { opacity: 0; } }
      @keyframes csS3 { 0%, 64% { opacity: 0; } 67%, 97% { opacity: 1; pointer-events: auto; } 100% { opacity: 0; } }
      @media (prefers-reduced-motion: reduce) {
        #cs-auto:checked ~ .cs-stage .cs-slide { position: static; opacity: 1; pointer-events: auto; animation: none !important; }
        .cs-prog-bar { animation: none !important; }
      }
      .cs-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 1.1rem; margin-block-start: 0.85rem; }
      .cs-panel { background: #1e293b; border: 1px solid #334155; border-radius: 10px; padding: 1rem; }
      .cs-panel h3 { margin: 0 0 0.45rem; font-size: 0.95rem; color: #38bdf8; }
      .cs-code { font-family: var(--font-mono); font-size: 0.79rem; background: #020617; color: #a7f3d0; padding: 0.8rem; border-radius: 8px; overflow-x: auto; line-height: 1.45; }
    </style>

    <article class="doc-prose" style="max-inline-size:1080px;">
      <span class="badge badge-CREATE">Zero-Login Shareable Reviewer Walkthrough • Self-Playing HTML5 / CSS Keyframe Playback</span>
      <h1 style="margin-block-top:0.55rem;">ClearSync for monday.com — 3-Step Animated Product Walkthrough</h1>
      <p>
        Watch the self-playing 18-second loop below—or pick any step to inspect how ClearSync compiles a typed zero-<code>eval()</code> <code>PipelineSpec</code> from headers + 25 sample rows, executes a 5,000-row deterministic upsert diff in under 200ms, and auto-heals Week-2 renamed vendor columns.
      </p>

      <input class="cs-radio" type="radio" name="cs-demo" id="cs-auto" checked />
      <input class="cs-radio" type="radio" name="cs-demo" id="cs-s1" />
      <input class="cs-radio" type="radio" name="cs-demo" id="cs-s2" />
      <input class="cs-radio" type="radio" name="cs-demo" id="cs-s3" />

      <div class="cs-controls" role="group" aria-label="ClearSync walkthrough step selector">
        <label class="cs-lbl" for="cs-auto">Auto-Play 3-Step Loop (18s)</label>
        <label class="cs-lbl" for="cs-s1">Step 1: Vendor Upload &amp; Plain-English Steering</label>
        <label class="cs-lbl" for="cs-s2">Step 2: Zero-Eval Spec &amp; &lt;200ms Upsert Diff</label>
        <label class="cs-lbl" for="cs-s3">Step 3: Self-Healing Drift &amp; Batched monday Sync</label>
      </div>

      <div class="cs-stage" role="region" aria-label="Animated 3-step ClearSync product walkthrough">
        <div class="cs-head">
          <span><strong>ClearSync Bulk Upserter</strong> &bull; monday.com App ID ${CLEARSYNC_APP_ID} &bull; <code>clearsync.pistacks.com</code></span>
          <span style="color:#34d399;font-weight:700;">0 monday AI Credits &bull; 0 Full Sheets Sent to AI</span>
        </div>
        <div class="cs-prog"><div class="cs-prog-bar"></div></div>

        <div class="cs-slide cs-slide--1">
          <span class="badge badge-UPDATE">STEP 1 OF 3 • MESSY SUPPLIER CSV/XLSX UPLOAD &amp; PLAIN-ENGLISH STEERING</span>
          <h2 style="color:#fff;border:0;margin:0.55rem 0 0.25rem;padding:0;">Drop Dirty Vendor Spreadsheets &amp; Steer Rules in Plain English</h2>
          <div class="cs-cols">
            <div class="cs-panel">
              <h3>Dirty Supplier Feed (Headers + &le;25 Sample Rows Inspected)</h3>
              <div class="cs-code">Item_SKU;Product_Title;Color / Size;Unit_Cost_EUR;On_Hand_Qty
an-00101-nvy-s;"Merino Crew";"Navy / S";€ 48,50;14
AN 00101 NVY S;"Merino Crew";"Navy / S";€ 48,50;9
AN-990-MEMO;"Credit Memo";"N/A";€ -15,00;0</div>
            </div>
            <div class="cs-panel">
              <h3>Plain-English Exception Steering Rule</h3>
              <div class="cs-code">"Split column Color / Size on / into Color and Size, apply 1.45x markup rounded to .99, merge duplicate bin SKUs by summing inventory, and protect existing buyer notes."</div>
            </div>
          </div>
        </div>

        <div class="cs-slide cs-slide--2">
          <span class="badge badge-ARCHIVE_MISSING">STEP 2 OF 3 • WORKERS AI COMPILER &amp; DETERMINISTIC BEFORE &rarr; AFTER UPSERT DIFF</span>
          <h2 style="color:#fff;border:0;margin:0.55rem 0 0.25rem;padding:0;">520 Rows Classified in 42ms with Exact Line-Number Quarantine</h2>
          <div class="cs-cols">
            <div class="cs-panel">
              <h3>Compiled Zero-Eval PipelineSpec JSON</h3>
              <div class="cs-code">{ "targetPlatform": "monday", "primaryKey": "sku",
  "dedupPolicy": "merge_sum_inventory",
  "protectedFields": ["buyer_notes"],
  "transforms": ["normalize_sku","parse_money_eu","markup_99"] }</div>
            </div>
            <div class="cs-panel">
              <h3>Before &rarr; After Upsert Diff Proof Table</h3>
              <div class="cs-code">AN00101NVYS : Qty 10 ($50) -&gt; UPDATE Qty 23 ($52.38 · Notes Kept)
AN00104OLVM : New Item     -&gt; CREATE ($89.99 Retail)
AN00109BLKL : Identical    -&gt; UNCHANGED (Skipped · 0 API Calls)
Line #142   : € -15,00     -&gt; QUARANTINED (NON_POSITIVE_NUMBER)</div>
            </div>
          </div>
        </div>

        <div class="cs-slide cs-slide--3">
          <span class="badge badge-CREATE">STEP 3 OF 3 • SELF-HEALING WEEK-2 DRIFT &amp; ZERO-TOKEN MONDAY.COM BATCH SYNC</span>
          <h2 style="color:#fff;border:0;margin:0.55rem 0 0.25rem;padding:0;">Auto-Remaps Renamed Vendor Headers &amp; Syncs Rate-Limit-Safe GraphQL Batches</h2>
          <div class="cs-cols">
            <div class="cs-panel">
              <h3>Week-2 Supplier Column Drift Auto-Healed</h3>
              <div class="cs-code">Item_SKU      -&gt; Supplier_Ref_No     (100% SKU signature)
Unit_Cost_EUR -&gt; WholesalePrice (€)  (EU money distribution)
On_Hand_Qty   -&gt; Available_Stock     (0 unexpected quarantines)</div>
            </div>
            <div class="cs-panel">
              <h3>Zero-Token monday.com Batched GraphQL Execution</h3>
              <div class="cs-code">CREATE + UPDATE : 406 rows batched via change_multiple_column_values
SKIPPED         : 108 unchanged rows (saves monday API complexity)
QUARANTINE CSV  : 6 bad vendor rows exported with line numbers</div>
            </div>
          </div>
        </div>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:0.65rem;margin-block-start:1.35rem;">
        <a href="/monday-view" class="btn btn-primary" style="text-decoration:none;">
          <span>Open monday.com Board View Workbench</span>
          <span class="btn-sub">Test live 520-row preset, upsert diff &amp; Week-2 drift healing</span>
        </a>
        <a href="/monday-pricing" class="btn" style="text-decoration:none;">
          <span>View Native monday.com Seat Pricing</span>
          <span class="btn-sub">$0 Free &bull; $19 Team &bull; $39 Pro &bull; $79 Enterprise</span>
        </a>
      </div>
    </article>
  `;
}

export function buildRobotsTxt(): string {
  return [
    "User-agent: *",
    "Allow: /",
    `Sitemap: ${CLEARSYNC_BASE_URL}/sitemap.xml`,
    "",
  ].join("\n");
}

export function buildSitemapXml(): string {
  const paths = [
    "/",
    "/monday-view",
    "/monday-pricing",
    "/pricing",
    "/shopify-guide",
    "/how-to-use",
    "/demo-video",
    "/privacy",
    "/terms",
    "/support",
    "/llms.txt",
    "/.well-known/mcp.json",
    "/.well-known/mcp/server-card.json",
  ];
  const urls = paths
    .map(
      (p) =>
        `  <url>\n    <loc>${CLEARSYNC_BASE_URL}${p}</loc>\n    <changefreq>weekly</changefreq>\n  </url>`
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export function buildLlmsTxt(polarCheckoutUrl = CLEARSYNC_BASE_URL + "/checkout/pro"): string {
  return `# ClearSync — Self-Healing Spreadsheet & Vendor Feed Upserter (PiStack)

> AI-compiled 5,000-row deterministic CSV/TSV/JSON/XLSX normalizer, upsert diff planner, and self-healing supplier column-drift engine for monday.com boards and Shopify catalogs. Compiles auditable zero-eval PipelineSpec rules from headers + at most 25 sample rows without ever sending full spreadsheets to an LLM.

- **monday.com App ID:** ${CLEARSYNC_APP_ID}
- **Interactive Workbench:** ${CLEARSYNC_BASE_URL}/
- **Embedded monday.com Board View:** ${CLEARSYNC_BASE_URL}/monday-view
- **Native monday.com Marketplace Pricing:** ${CLEARSYNC_BASE_URL}/monday-pricing (Free $0/mo <=3 users, Team $19/mo <=15 users, Pro $39/mo <=50 users, Enterprise $79/mo unlimited users)
- **Dual Standalone/Shopify vs monday Pricing:** ${CLEARSYNC_BASE_URL}/pricing
- **Animated 3-Step Demo Walkthrough:** ${CLEARSYNC_BASE_URL}/demo-video
- **How to Use & API v1 Reference:** ${CLEARSYNC_BASE_URL}/how-to-use
- **Privacy Policy:** ${CLEARSYNC_BASE_URL}/privacy
- **Terms of Service:** ${CLEARSYNC_BASE_URL}/terms
- **Support Contact:** ${SUPPORT_EMAIL}

## Streamable HTTP MCP Server (Claude Desktop, Cursor, Windsurf, AI Agents)
- **MCP Endpoint:** ${CLEARSYNC_BASE_URL}/mcp (\`POST\` JSON-RPC 2.0 \`initialize\`, \`tools/list\`, \`tools/call\`; \`GET\` discovery; CORS \`*\`)
- **MCP Server Card:** ${CLEARSYNC_BASE_URL}/.well-known/mcp/server-card.json
- **MCP Registry Manifest:** ${CLEARSYNC_BASE_URL}/.well-known/mcp.json (Official MCP Registry: \`io.github.nsangwan/clearsync\`)
- **Tools Exposed:**
  1. \`normalize_supplier_catalog_csv\` — Deterministically normalizes CSV/TSV/JSON rows (<50ms) into \`shopify_product_set\` or \`monday_items\` with optional retail markup %, currency/weight/date normalization, SKU deduplication, and CREATE/UPDATE/UNCHANGED/QUARANTINED diff summary.
  2. \`audit_csv_schema_drift\` — Compares incoming supplier CSV headers against expected/protected columns and flags drifted, missing, or duplicate columns.

## Pricing & Upgrade (Polar Checkout & Wise B2B Invoice)
- **Standalone Free Starter ($0/mo):** Up to 25,000 normalized rows/mo, 50k Workers AI compiler tokens/mo, and free deterministic MCP tool invocations.
- **ClearSync Pro ($39/mo) Polar Checkout:** ${polarCheckoutUrl} (500k+ rows/mo, 1M AI tokens/mo, quarantined-row CSV replay, scheduled recurring supplier-feed sync & drift alerts, hosted MCP).
- **Standalone Business Supply Chain & Wise B2B Invoice (USD, EUR, GBP, CAD):** Request a multi-currency Wise B2B invoice via ${CLEARSYNC_BASE_URL}/pricing or \`POST ${CLEARSYNC_BASE_URL}/api/v1/lead\`.
- **Usage:** Send the same private X-Workspace-Id for API and MCP normalization. Check an order with POST /api/v1/entitlement and a bearer order UUID.
- **Live Pricing Config API:** \`GET ${CLEARSYNC_BASE_URL}/api/v1/config\`

## Architecture & Security Highlights
- **Headers + 25 Sample Rows Compiler:** Uses Cloudflare Workers AI (\`@cf/meta/llama-3.3-70b-instruct-fp8-fast\`, 0 monday.com AI credits consumed) + deterministic value-signature fallback to compile typed \`PipelineSpec\` JSON (zero \`eval()\`).
- **<200ms Ephemeral V8 Upsert Engine & Drift Healing:** Deduplicates warehouse bin SKUs, preserves protected non-empty buyer/SEO fields, skips unchanged items, isolates line-numbered \`QUARANTINED_ERROR\` rows, and auto-heals renamed Week-2 vendor headers inside isolated \`SyncProfileDO\` SQLite storage.
`;
}
