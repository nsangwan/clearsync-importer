import { entryPlans, priceFeedback } from "./feedback";
import { proofStrip } from "./proof";
import { escapeHtml, renderPageLayout } from "./layout";
import { buildProUpgradeInfo, CLEARSYNC_POLAR_CHECKOUT_URL } from "./marketplace";

export function renderWorkbenchPage(options?: {
  mondayEmbedded?: boolean;
  checkoutCanceled?: boolean;
  skipBeacon?: boolean;
  polarCheckoutUrl?: string | null;
}): string {
  const isMonday = options?.mondayEmbedded ?? false;
  const proInfo = buildProUpgradeInfo();
  const checkoutUrl =
    options?.polarCheckoutUrl === undefined ? CLEARSYNC_POLAR_CHECKOUT_URL : options.polarCheckoutUrl;

  const proActionsHtml = isMonday
    ? `<a id="pro-upgrade-cta" href="/monday-pricing" class="btn btn-primary">
        <span>Upgrade Workspace in monday.com Marketplace ($19&ndash;$79/mo)</span>
        <span class="btn-sub">Native monday.com seat plans for scheduled drift alerts &amp; 1M+ rows/mo</span>
      </a>
      ${priceFeedback("monday")}`
    : `<div style="display:flex;flex-wrap:wrap;gap:0.55rem;align-items:center;width:100%;">
        <a id="clean-pack-cta" href="/checkout/pack15" target="_blank" rel="noopener noreferrer" class="btn btn-primary">
          <span>$15 One-Time Clean-Pack (10K rows)</span>
        </a>
        <a id="starter-upgrade-cta" href="/checkout/starter" target="_blank" rel="noopener noreferrer" class="btn">
          <span>Starter · $19/mo</span>
        </a>
        ${
          checkoutUrl
            ? `<a id="pro-upgrade-cta" href="/checkout/pro" target="_blank" rel="noopener noreferrer" class="btn">
          <span>Pro · $${proInfo.priceMonthlyUsd}/mo</span>
        </a>`
            : ""
        }
      </div>
      ${priceFeedback("clean-pack")}
      <div style="display:flex;flex-wrap:wrap;gap:0.65rem;align-items:center;">
        <button type="button" id="btn-open-wise-invoice" class="btn" aria-expanded="false" aria-controls="wise-invoice-form-wrap">
          <span>Request a Wise B2B invoice</span>
        </button>
        <a id="pro-pricing-link" href="/pricing">Compare plans</a>
      </div>`;

  const wiseInvoiceFormHtml = isMonday
    ? ""
    : `<div id="wise-invoice-form-wrap" class="wise-invoice-wrap" hidden>
        <p class="pro-panel-context" style="margin-block-end:0.45rem;">
          <strong>Multi-Currency Wise B2B Invoice Request</strong> — Enter your billing details and preferred currency (USD, EUR, GBP, or CAD).
        </p>
        <form id="wise-invoice-form" novalidate>
          <div class="hp-field" aria-hidden="true">
            <label for="wise-website">Website</label>
            <input type="text" id="wise-website" name="website" tabindex="-1" autocomplete="off">
          </div>
          <div class="wise-invoice-grid">
            <div class="field-group">
              <label for="wise-email">Work email for invoice delivery</label>
              <input type="email" id="wise-email" name="email" required maxlength="254" autocomplete="email" placeholder="ops@company.com">
            </div>
            <div class="field-group">
              <label for="wise-company">Company or store name</label>
              <input type="text" id="wise-company" name="company" required maxlength="120" autocomplete="organization" placeholder="Northwind Retail Ltd">
            </div>
            <div class="field-group">
              <label for="wise-plan">Plan to invoice</label>
              <select id="wise-plan" name="plan">
                <option value="pro">ClearSync Pro — $39/mo (500k rows/mo)</option>
                <option value="business">ClearSync Business — 5M rows/mo</option>
              </select>
            </div>
            <div class="field-group">
              <label for="wise-currency">Invoice currency (Wise B2B)</label>
              <select id="wise-currency" name="currency">
                <option value="USD">USD — US Dollar</option>
                <option value="EUR">EUR — Euro</option>
                <option value="GBP">GBP — British Pound</option>
                <option value="CAD">CAD — Canadian Dollar</option>
              </select>
            </div>
          </div>
          <div class="field-group" style="margin-block-end:0.65rem;">
            <label for="wise-notes">PO number, VAT/tax ID, or billing notes (optional)</label>
            <textarea id="wise-notes" name="notes" rows="2" maxlength="1000" placeholder="Annual/monthly preference, PO number, or VAT ID."></textarea>
          </div>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.6rem;">
            <button type="submit" id="btn-submit-wise-invoice" class="btn btn-primary">
              <span>Send Wise B2B Invoice Request</span>
              <span class="btn-sub">Sends your billing details directly to nitin@pistacks.com</span>
            </button>
          </div>
          <div id="wise-invoice-status" class="wise-invoice-status" role="status" aria-live="polite"></div>
        </form>
      </div>`;

  const checkoutSuccessBannerHtml = isMonday
    ? ""
    : `<section id="checkout-success-banner" class="checkout-success-banner" role="status" aria-live="polite" hidden aria-labelledby="checkout-success-heading">
        <div>
          <h2 id="checkout-success-heading">Confirming your purchase</h2>
          <div id="purchase-status" role="status"></div>
          <p>
            <strong>Clean-Pack ($15 once)</strong> and <strong>Starter ($19/mo)</strong> activate automatically on this workspace once Polar confirms payment.
            Only <strong>Pro ($39/mo)</strong> uses a <code>CSYN-...</code> license key in <strong>Activate Polar License Key</strong> below.
            <a id="checkout-help" href="mailto:nitin@pistacks.com" hidden>Need help? Email support with your checkout reference.</a>
          </p>
        </div>
        <button type="button" id="btn-dismiss-checkout-banner" class="chip-btn">Dismiss notice</button>
      </section>`;

  const mondayBanner = isMonday
    ? `<section class="card" style="margin-block-end: 1rem; border-color: #6366f1; background: #eef2ff;" aria-labelledby="monday-embed-heading">
        <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem;">
          <div>
            <h2 id="monday-embed-heading" class="card-title" style="color: #1e1b4b;">monday.com Embedded Board View (monday-sdk-js Active)</h2>
            <p class="card-desc" style="margin: 0; color: #312e81;" id="monday-sdk-status">
              Connecting to your active monday.com board columns so updates land in the right place.
            </p>
          </div>
          <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
            <button type="button" class="btn btn-primary" id="btn-monday-push">
              <span>Push new and updated items to monday.com</span>
              <span class="btn-sub">Skips unchanged items and quarantined rows</span>
            </button>
          </div>
        </div>
      </section>`
    : "";

  const bodyHtml = `
    ${mondayBanner}
    ${checkoutSuccessBannerHtml}

    <section class="preset-banner" aria-labelledby="studio-headline">
      <div class="preset-intro">
        <div>
          <span class="eyebrow-pill">Supplier Feed Sanitizer · Shopify &amp; monday.com</span>
          <h1 id="studio-headline">Catch bad vendor rows and renamed headers before they overwrite your live catalog</h1>
          <p>Vendor drops arrive with semicolon Euro prices, slash-merged sizes, negative credit-memo rows, and silently renamed columns. ClearSync matches Week-2 headers, blocks corrupt rows by line number, and protects manual product copy.</p>
        </div>

        <button type="button" class="drop-zone" id="csv-drop">
          <span class="drop-zone-copy">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>
            <span>
              <strong>Drop your supplier CSV or Excel file here</strong>
              <small>.csv, .tsv, .json, or multi-tab .xlsx · checks every row and blocks bad lines</small>
            </span>
          </span>
          <span class="btn btn-primary">Choose file</span>
        </button>
        <input type="file" hidden id="csv-picker" accept=".csv,.tsv,.txt,.json,.jsonl,.xlsx,text/csv">

        <div class="preset-actions">
          <button type="button" class="btn" id="btn-preset-shopify">Try 520-row Shopify sample</button>
          <button type="button" class="btn" id="btn-preset-monday">Try 525-row monday.com sample</button>
          <button type="button" class="chip-btn" id="btn-simulate-drift">Test Week-2 renamed columns</button>
        </div>
      </div>

      <aside class="sync-specimen" aria-label="Caught Week-2 supplier feed diff and quarantine specimen">
        <div class="sync-specimen-head">
          <span class="sync-specimen-vendor">Atelier Nord GmbH · Week-2 Apparel Drop</span>
          <span class="sync-specimen-tag">520 rows · 188 existing SKUs</span>
        </div>
        <div class="sync-specimen-body">
          <div class="sync-specimen-row">
            <div class="sync-row-top">
              <span class="sync-row-title">1. Renamed Vendor Headers Matched</span>
              <span class="sync-pill">4 REMAPPED · 1 IGNORED</span>
            </div>
            <p class="sync-row-detail"><code>Item_SKU → Supplier_Ref_No</code> · <code>Unit_Cost_EUR → WholesalePrice (€)</code> · <code>On_Hand_Qty → Available_Stock</code> (ignored <code>EU_Tariff_HS_Code</code>).</p>
          </div>
          <div class="sync-specimen-row is-protect">
            <div class="sync-row-top">
              <span class="sync-row-title">2. AN00101NVYS · Merino Ribbed Crewneck</span>
              <span class="sync-pill is-green">COPY PROTECTED</span>
            </div>
            <p class="sync-row-detail">Updated <code>€ 48,50 → $76.99</code> &amp; <code>12 oz → 340 g</code>; kept curated <code>Body (HTML)</code> editorial copy intact.</p>
          </div>
          <div class="sync-specimen-row is-quarantine">
            <div class="sync-row-top">
              <span class="sync-row-title">3. Quarantined Before Live Import</span>
              <span class="sync-pill is-red">6 ROWS BLOCKED</span>
            </div>
            <p class="sync-row-detail"><code>Line 516</code> Orphan Sample Jacket (missing SKU) · <code>Line 519</code> <code>AN-ERR-NEGQTY</code> (<code>-14</code> stock).</p>
          </div>
        </div>
      </aside>
    </section>

    <div id="csv-preview" aria-live="polite"></div>
    ${isMonday ? "" : `<details id="export-options" style="margin:1rem 0"><summary style="cursor:pointer">Full exports · $15 One-Time Clean-Pack or $19/mo Starter · $39/mo Pro for API and MCP</summary>${entryPlans({ showFeedback: false })}<a href="/pricing">Compare all plans</a></details>`}
    <div id="live-status" class="status-banner" role="status" aria-live="polite">
      <span id="live-status-text">Load a 520-row sample above or drop a supplier file to inspect row diffs.</span>
      <div style="display:flex;gap:0.45rem;flex-wrap:wrap;align-items:center;">
        <button type="button" class="btn btn-primary" id="btn-open-import-chat" style="min-block-size:36px;padding:0.35rem 0.75rem;font-size:0.78rem;">
          Ask Import Engineer
        </button>
        <button type="button" class="chip-btn" id="btn-open-profiles-dialog">
          Saved profiles &amp; usage
        </button>
      </div>
    </div>

    <div id="sheet-switcher" class="sheet-bar" hidden>
      <strong>Excel worksheet:</strong>
      <div id="sheet-buttons" style="display:flex;gap:0.35rem;flex-wrap:wrap;"></div>
    </div>

    <aside id="import-chat-drawer" class="chat-drawer" hidden aria-label="Import Engineer Chat">
      <div id="import-chat-mount" style="height:100%;"></div>
    </aside>

    ${isMonday ? "" : `<details id="license-panel" hidden style="margin-block-end:1rem">
      <summary style="cursor:pointer;font-weight:600">Activate Polar License Key</summary>
      <form id="license-form" style="display:flex;align-items:center;flex-wrap:wrap;gap:.75rem;margin-block-start:.75rem">
        <label for="license-key">ClearSync Pro key</label>
        <input id="license-key" type="password" placeholder="CSYN-..." autocomplete="off" required maxlength="255"
          style="padding:.65rem;border:1px solid #94a3b8;border-radius:.5rem;min-width:0;max-width:100%">
        <button type="submit" class="btn btn-primary">Activate Pro</button>
        <span role="status" id="license-status"></span>
      </form>
    </details>`}

    <div id="drift-banner" class="drift-alert" hidden role="region" aria-label="Renamed Supplier Columns Report"></div>

    <div class="studio-columns">
      <div>
        <section class="card" aria-labelledby="input-section-heading">
          <h2 id="input-section-heading" class="card-title">1. Source Feed &amp; Import Destination</h2>
          <p class="card-desc">Choose Shopify or monday.com and run a full snapshot diff.</p>

          <form id="compile-form" method="POST" action="/api/v1/compile-pipeline">
            <fieldset class="platform-radios">
              <legend class="fieldset-legend">Import destination</legend>
              <div class="radio-option">
                <input type="radio" id="target-shopify" name="targetPlatform" value="shopify" ${isMonday ? "" : "checked"}>
                <label for="target-shopify">
                  <strong>Shopify Products &amp; Variants</strong> — Groups parent handles, splits variants, and protects Body (HTML)
                </label>
              </div>
              <div class="radio-option">
                <input type="radio" id="target-monday" name="targetPlatform" value="monday" ${isMonday ? "checked" : ""}>
                <label for="target-monday">
                  <strong>monday.com Ops &amp; Inventory Board</strong> — Normalizes status labels, dates, and buyer notes
                </label>
              </div>
            </fieldset>

            <div class="field-group">
              <label for="file-upload" class="btn" style="display:inline-flex;align-items:center;cursor:pointer;width:fit-content;">Upload .csv, .tsv, .json, or .xlsx</label>
              <input type="file" id="file-upload" name="supplierFile" hidden accept=".csv,.tsv,.txt,.json,.jsonl,.xlsx" aria-describedby="file-upload-hint">
              <span id="file-upload-hint" class="field-hint">Handles European semicolon CSVs, JSON arrays, and Excel workbooks.</span>
            </div>

            <details style="margin-block-end:0.85rem;">
              <summary style="cursor:pointer;font-weight:600;font-size:0.84rem;">Optional: Paste raw rows or add custom markup &amp; stock rules</summary>
              <div style="margin-block-start:0.75rem;">
            <div class="field-group">
              <label for="raw-feed-textarea">Paste or edit supplier rows</label>
              <textarea id="raw-feed-textarea" name="rawFeed" rows="7" spellcheck="false" aria-describedby="raw-feed-hint"></textarea>
              <span id="raw-feed-hint" class="field-hint">Active feed (<span id="raw-line-counter">0</span> lines).</span>
            </div>

            <div class="field-group">
              <label for="steering-input">Plain-English rules (optional)</label>
              <div class="chip-list" role="group" aria-label="One-click rule recipes">
                <button type="button" class="chip-btn" data-recipe="Add 35% retail markup rounded to .99">+35% markup to .99</button>
                <button type="button" class="chip-btn" data-recipe="Ignore rows with stock < 2">Skip stock &lt; 2</button>
                <button type="button" class="chip-btn" data-recipe="Protect existing Description and Title">Protect Title &amp; Description</button>
                <button type="button" class="chip-btn" data-recipe="Strip leading zeros from SKU and archive missing items">Strip SKU zeros &amp; archive missing</button>
              </div>
              <textarea id="steering-input" name="userInstruction" rows="3" aria-describedby="steering-hint"></textarea>
              <span id="steering-hint" class="field-hint">Ctrl+Enter (or Cmd+Enter) re-runs with these rules.</span>
            </div>
              </div>
            </details>

            <div style="display: flex; flex-wrap: wrap; gap: 0.55rem;">
              <button type="submit" class="btn btn-primary" id="btn-compile-run" style="flex: 1 1 200px;">
                <span>Check full file</span>
                <span class="btn-sub">Runs all rows against active rules</span>
              </button>
              <button type="button" class="btn" id="btn-save-profile" style="flex: 1 1 170px;">
                <span>Save supplier profile</span>
                <span class="btn-sub">Reuses column map on next drop</span>
              </button>
            </div>
          </form>
        </section>

        <section class="card" aria-labelledby="spec-inspector-heading">
          <h2 id="spec-inspector-heading" class="card-title">2. Active Import Rules</h2>
          <p class="card-desc">Column mappings, price markups, and protected fields.</p>
          <div id="spec-badges" class="chip-list"></div>
          <details style="margin-block-start:0.65rem;">
            <summary style="cursor:pointer;font-size:0.82rem;color:var(--ink-muted);">Inspect JSON rules</summary>
            <pre id="spec-json-preview" class="code-box" tabindex="0" aria-label="Import rules JSON">{ "status": "Load a sample or upload a file to inspect its import rules." }</pre>
          </details>
        </section>
      </div>

      <div>
        <section class="card" aria-labelledby="telemetry-heading">
          <h2 id="telemetry-heading" class="card-title">3. Catalog Diff &amp; Quarantine Summary</h2>
          <p class="card-desc">Compares normalized rows against your catalog snapshot so unchanged items skip API calls and manual copy stays intact.</p>

          <div class="metrics-grid" id="metrics-strip">
            <div class="metric-box">
              <div class="metric-val" id="m-total">0</div>
              <div class="metric-title">Rows Checked</div>
              <div class="metric-why" id="m-speed">Ready for supplier feed</div>
            </div>
            <div class="metric-box is-create">
              <div class="metric-val" id="m-create">0</div>
              <div class="metric-title">New items</div>
              <div class="metric-why">Ready to create</div>
            </div>
            <div class="metric-box is-update">
              <div class="metric-val" id="m-update">0</div>
              <div class="metric-title">Updated items</div>
              <div class="metric-why" id="m-protected">0 manual fields protected</div>
            </div>
            <div class="metric-box is-skip">
              <div class="metric-val" id="m-unchanged">0</div>
              <div class="metric-title">Unchanged (skipped)</div>
              <div class="metric-why" id="m-saved">0 redundant calls saved</div>
            </div>
            <div class="metric-box is-archive">
              <div class="metric-val" id="m-archive">0</div>
              <div class="metric-title">Archive missing</div>
              <div class="metric-why">Absent from vendor drop</div>
            </div>
            <div class="metric-box is-error">
              <div class="metric-val" id="m-quarantine">0</div>
              <div class="metric-title">Needs review</div>
              <div class="metric-why">Blocked with line &amp; reason</div>
            </div>
          </div>

          ${isMonday ? "" : `<form id="audit-email" class="feedback-row" hidden>
            <input name="email" type="email" autocomplete="email" placeholder="you@company.com"
              aria-label="Email address for audit" aria-describedby="audit-help" maxlength="254" required>
            <button type="submit" class="chip-btn">Email me this import audit</button>
            <small id="audit-help">Optional. Emails summary counts only (never raw rows).</small>
            <span role="status"></span>
          </form>`}

          <article id="pro-deliverables-panel" class="pro-panel" hidden aria-labelledby="pro-deliverables-heading">
            <header class="pro-panel-header">
              <span id="pro-deliverables-badge" class="badge badge-UPDATE">Export Clean File</span>
              <h3 id="pro-deliverables-heading">Download Clean CSV, Fix Report &amp; Ready-to-Import Files</h3>
            </header>
            <p id="pro-deliverables-context" class="pro-panel-context">
              Export this checked run with a $15 one-time Clean-Pack (10K rows), $19/mo Starter (100K rows/mo), or $39/mo Pro for automation and API access.
            </p>
            <details>
              <summary>Plan comparison</summary>
              <ul class="pro-panel-list">
                <li><strong>One-Time Clean-Pack ($15 once):</strong> Export up to 10,000 rows that never expire — clean CSV, quarantine report, and schema JSON.</li>
                <li><strong>Starter ($19/mo):</strong> Clean up to 100,000 rows/mo for regular supplier drops.</li>
                <li><strong>Pro ($39/mo):</strong> Up to 500,000 rows/mo, renamed-column alerts, and API / MCP access (<code>${escapeHtml(proInfo.mcpEndpoint)}</code>).</li>
              </ul>
            </details>
            <footer class="pro-panel-actions">
              ${proActionsHtml}
            </footer>
            ${wiseInvoiceFormHtml}
          </article>

          <div class="tabs">
            <div class="tablist-scroller" role="tablist" focusgroup="tablist nomemory" aria-label="Import Results and Exports">
              <button type="button" role="tab" id="tab-diff" aria-selected="true" focusgroupstart>
                Catalog Diff (<span id="count-tab-diff">0</span>)
              </button>
              <button type="button" role="tab" id="tab-quarantine" aria-selected="false">
                Quarantined Rows (<span id="count-tab-quarantine">0</span>)
              </button>
              <button type="button" role="tab" id="tab-variants" aria-selected="false">
                Shopify Variants (<span id="count-tab-variants">0</span>)
              </button>
              <button type="button" role="tab" id="tab-exports" aria-selected="false">
                Exports &amp; Payloads
              </button>
            </div>

            <div role="tabpanel" id="panel-diff" aria-labelledby="tab-diff">
              <div class="tabpanel-inner">
                <search aria-label="Filter planned rows by status or SKU">
                  <form id="diff-filter-form" class="filter-toolbar">
                    <div class="field-group" style="margin: 0; flex: 1 1 220px;">
                      <label for="filter-sku-search">Search SKU, title, or changed field</label>
                      <input type="search" id="filter-sku-search" name="q" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search">
                    </div>
                    <div class="field-group" style="margin: 0; flex: 0 1 220px;">
                      <label for="filter-action-select">Status filter</label>
                      <select id="filter-action-select" name="classification">
                        <option value="ALL">All statuses</option>
                        <option value="CREATE">New items only</option>
                        <option value="UPDATE">Updates only</option>
                        <option value="PROTECTED">Protected updates</option>
                        <option value="UNCHANGED">Unchanged only</option>
                        <option value="ARCHIVE_MISSING">Archive missing only</option>
                      </select>
                    </div>
                  </form>
                </search>

                <p class="table-caption" id="diff-table-caption">Normalized records and field-level before/after diffs (first 150 matching rows shown).</p>
                <div tabindex="0" role="region" aria-labelledby="diff-table-caption" class="table-wrapper">
                  <table class="data-table" aria-labelledby="diff-table-caption">
                    <thead>
                      <tr>
                        <th scope="col">SKU</th>
                        <th scope="col">Action</th>
                        <th scope="col">Title / Item</th>
                        <th scope="col">Cost &rarr; Retail</th>
                        <th scope="col">Stock &amp; Weight</th>
                        <th scope="col">Field Diffs &amp; Protected Copy</th>
                      </tr>
                    </thead>
                    <tbody id="diff-tbody">
                      <tr>
                        <td colspan="6">
                          <div class="empty-state">
                            <strong>No rows loaded yet</strong> — Click a sample preset above or drop a supplier file to inspect new, updated, unchanged, and protected items.
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div role="tabpanel" id="panel-quarantine" aria-labelledby="tab-quarantine" hidden="until-found">
              <div class="tabpanel-inner">
                <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.6rem; margin-block-end: 0.75rem;">
                  <p style="margin: 0; font-size: 0.82rem; color: var(--ink-muted);">
                    Quarantined rows are held back before import so negative prices, missing SKUs, or bad dates never corrupt live listings.
                  </p>
                  <button type="button" class="btn" id="btn-download-quarantine-csv">
                    <span>Download Quarantine Fix Report (.csv)</span>
                    <span class="btn-sub">Exact line numbers &amp; reasons to send your supplier</span>
                  </button>
                </div>

                <p class="table-caption" id="quarantine-table-caption">Source CSV line numbers and validation errors blocking unsafe rows.</p>
                <div tabindex="0" role="region" aria-labelledby="quarantine-table-caption" class="table-wrapper">
                  <table class="data-table" aria-labelledby="quarantine-table-caption">
                    <thead>
                      <tr>
                        <th scope="col">CSV Line</th>
                        <th scope="col">SKU</th>
                        <th scope="col">Validation Errors</th>
                        <th scope="col">Raw Row Snapshot</th>
                      </tr>
                    </thead>
                    <tbody id="quarantine-tbody">
                      <tr>
                        <td colspan="4">
                          <div class="empty-state">
                            <strong>Zero quarantined rows</strong> — Check a supplier file to list any missing SKU, negative stock, or malformed price by exact line number.
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div role="tabpanel" id="panel-variants" aria-labelledby="tab-variants" hidden="until-found">
              <div class="tabpanel-inner">
                <p class="table-caption" id="variants-table-caption">Parent Shopify handles grouped from flat supplier rows with Option1/Option2 axes.</p>
                <div tabindex="0" role="region" aria-labelledby="variants-table-caption" class="table-wrapper">
                  <table class="data-table" aria-labelledby="variants-table-caption">
                    <thead>
                      <tr>
                        <th scope="col">Parent Handle</th>
                        <th scope="col">Product Title</th>
                        <th scope="col">Option Axes</th>
                        <th scope="col">Variants</th>
                        <th scope="col">Total Stock</th>
                        <th scope="col">Sample SKUs</th>
                      </tr>
                    </thead>
                    <tbody id="variants-tbody">
                      <tr>
                        <td colspan="6">
                          <div class="empty-state">
                            <strong>No Shopify variant groups active</strong> — Choose <em>Shopify Products &amp; Variants</em> and run a feed to group color/size rows.
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div role="tabpanel" id="panel-exports" aria-labelledby="tab-exports" hidden="until-found">
              <div class="tabpanel-inner">
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 0.65rem; margin-block-end: 1rem;">
                  <button type="button" class="btn btn-primary" id="btn-dl-shopify-csv">
                    <span>Download Shopify Product CSV</span>
                    <span class="btn-sub">Handles, Option1/Option2, Grams &amp; .99 Price</span>
                  </button>
                  <button type="button" class="btn btn-primary" id="btn-dl-shopify-jsonl">
                    <span>Download Shopify Bulk JSONL</span>
                    <span class="btn-sub">Ready for Shopify bulk product import</span>
                  </button>
                  <button type="button" class="btn btn-primary" id="btn-dl-monday-gql">
                    <span>Download monday.com Import File</span>
                    <span class="btn-sub">Batched item updates for your board</span>
                  </button>
                  <button type="button" class="btn" id="btn-dl-clean-csv">
                    <span>Download Clean Audit CSV</span>
                    <span class="btn-sub">Deduplicated rows with action &amp; protected flags</span>
                  </button>
                  <button type="button" class="btn btn-primary" id="btn-dl-audit-xlsx">
                    <span>Download Import Audit Workbook (.xlsx)</span>
                    <span class="btn-sub">5-tab Excel workbook with live margin &amp; readiness formulas</span>
                  </button>
                  <button type="button" class="btn" id="btn-dl-signoff-html">
                    <span>Download Pre-Import Sign-Off (.html)</span>
                    <span class="btn-sub">Printable approval report with rules &amp; blocked lines</span>
                  </button>
                </div>

                <h3 class="card-title" id="export-preview-title">Live Export Payload Preview</h3>
                <pre id="export-payload-preview" class="code-box" tabindex="0" aria-labelledby="export-preview-title"># Check a supplier file first to generate target export payloads.</pre>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    ${isMonday ? "" : proofStrip}

    <dialog id="profiles-dialog" class="modal-dialog" closedby="any" aria-labelledby="profiles-dialog-title">
      <form method="dialog">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; margin-block-end: 0.75rem;">
          <div>
            <h2 id="profiles-dialog-title" style="margin: 0; font-size: 1.1rem;">Saved Profiles &amp; Monthly Usage</h2>
            <p style="margin: 0.2rem 0 0; font-size: 0.81rem; color: var(--ink-muted);">
              Saved for this workspace. Click outside or press Esc to close.
            </p>
          </div>
          <button type="submit" class="chip-btn">Close</button>
        </div>
      </form>
      <div id="entitlement-box" class="card" style="background: var(--surface-subtle); margin-block-end: 0.85rem; font-size: 0.82rem;">
        Loading workspace plan and monthly usage...
      </div>
      <h3 style="font-size: 0.9rem; margin: 0 0 0.45rem;">Saved Supplier Profiles</h3>
      <div id="saved-profiles-list" style="display: flex; flex-direction: column; gap: 0.5rem; font-size: 0.82rem;">
        <div class="empty-state">No saved supplier profiles yet. Save an active mapping so next week's renamed columns match automatically.</div>
      </div>
    </dialog>
  `;

  const inlineScript = `
    const IS_MONDAY_EMBED = ${isMonday ? "true" : "false"};

    const state = {
      workspaceId: localStorage.getItem("clearsync_ws_id") || crypto.randomUUID(),
      workspaceToken: localStorage.getItem("clearsync_ws_token") || "",
      revision: Number(localStorage.getItem("clearsync_ws_rev") || "0") || 0,
      isBuiltInSample: false,
      rawFeed: "",
      filename: "supplier-feed.csv",
      formatHint: "auto",
      sheetNames: [],
      activeSheet: "",
      existingSnapshot: [],
      driftedWeek2Csv: "",
      previousHeaders: [],
      currentSpec: null,
      lastRun: null,
      lastExports: null,
      lastDriftReport: null,
      mondayBoardId: "1840295100",
      mondaySdk: null,
      chatLoaded: false,
      chatMountFn: null,
    };
    localStorage.setItem("clearsync_ws_id", state.workspaceId);

    ${isMonday ? "" : `if (window.self === window.top) {
      document.getElementById("license-panel").hidden = false;
      document.getElementById("license-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        const button = event.currentTarget.querySelector("button");
        const input = document.getElementById("license-key");
        const status = document.getElementById("license-status");
        button.disabled = true;
        status.textContent = "Checking key…";
        try {
          const response = await fetch("/api/v1/billing/activate-license", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Workspace-Id": state.workspaceId },
            body: JSON.stringify({ licenseKey: input.value.trim() }),
          });
          const result = await response.json();
          if (!response.ok || !result.ok) {
            status.textContent = result.error || "Could not activate this key.";
            return;
          }
          input.value = "";
          status.textContent = "ClearSync Pro is active for this workspace.";
          await refreshProfilesAndQuota();
        } catch {
          status.textContent = "Could not reach ClearSync. Please try again.";
        } finally {
          button.disabled = false;
        }
      });
    }`}

    ${
      isMonday
        ? ""
        : `(() => {
      try {
        const params = new URLSearchParams(location.search || "");
        if (params.get("checkout") === "success") {
          const banner = document.getElementById("checkout-success-banner");
          if (banner) banner.hidden = false;
          const checkoutId = params.get("checkout_id");
          const help = document.getElementById("checkout-help");
          if (help && checkoutId && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(checkoutId)) {
            help.href = "mailto:nitin@pistacks.com?subject=ClearSync%20checkout%20" + checkoutId;
            help.hidden = false;
            const status = document.getElementById("purchase-status");
            const claim = async remaining => {
              status.textContent = "Confirming your Clean-Pack or Starter purchase…";
              try {
                const response = await fetch("/api/v1/billing/claim", {
                  method:"POST", headers:{"Content-Type":"application/json","X-Workspace-Id":state.workspaceId},
                  body:JSON.stringify({ checkoutId })
                });
                const result = await response.json();
                if (result.plan) {
                  status.textContent = (result.plan === "starter" ? "Starter" : "Clean-Pack") + " is active on this workspace. Choose your file to export it.";
                  window.history.replaceState(null, "", "/");
                  return;
                }
                if (remaining && result.plan === null) return setTimeout(() => claim(remaining - 1), 2000);
              } catch {}
              status.textContent = "Still waiting for payment confirmation. Refresh in a moment, or email support with your checkout reference if you bought Clean-Pack or Starter.";
            };
            claim(4);
          }
          const licensePanel = document.getElementById("license-panel");
          if (licensePanel) {
            banner?.after?.(licensePanel);
            licensePanel.hidden = false;
          }
        }
      } catch {}

      const dismissCheckoutBtn = document.getElementById("btn-dismiss-checkout-banner");
      if (dismissCheckoutBtn) {
        dismissCheckoutBtn.addEventListener("click", () => {
          const banner = document.getElementById("checkout-success-banner");
          if (banner) banner.hidden = true;
        });
      }

      const openWiseBtn = document.getElementById("btn-open-wise-invoice");
      const wiseWrap = document.getElementById("wise-invoice-form-wrap");
      const wiseForm = document.getElementById("wise-invoice-form");
      const wiseStatus = document.getElementById("wise-invoice-status");
      const wiseCurrency = document.getElementById("wise-currency");
      const wisePlan = document.getElementById("wise-plan");

      if (openWiseBtn && wiseWrap) {
        openWiseBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          const willOpen = wiseWrap.hidden;
          wiseWrap.hidden = !willOpen;
          openWiseBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
          if (willOpen) {
            const emailInput = document.getElementById("wise-email");
            if (emailInput && typeof emailInput.focus === "function") emailInput.focus();
          }
        });
      }

      if (wiseForm && wiseStatus) {
        wiseForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const submitBtn = document.getElementById("btn-submit-wise-invoice");
          const emailVal = (document.getElementById("wise-email")?.value || "").trim();
          const companyVal = (document.getElementById("wise-company")?.value || "").trim();
          const planVal = (wisePlan?.value || "pro").trim();
          const currencyVal = (wiseCurrency?.value || "USD").trim();
          const notesVal = (document.getElementById("wise-notes")?.value || "").trim();
          const websiteVal = (document.getElementById("wise-website")?.value || "").trim();

          wiseStatus.classList.remove("is-error", "is-success");
          if (!emailVal || !companyVal) {
            wiseStatus.classList.add("is-error");
            wiseStatus.textContent = "Enter both your work email and company name to request an invoice.";
            return;
          }

          if (submitBtn) submitBtn.disabled = true;
          wiseStatus.textContent = "Sending Wise B2B invoice request...";
          try {
            const res = await fetch("/api/v1/lead", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                email: emailVal,
                company: companyVal,
                plan: planVal,
                currency: currencyVal,
                notes: notesVal || undefined,
                website: websiteVal,
                source: "studio-wise-form",
              }),
            });
            const data = await res.json();
            if (!res.ok) {
              wiseStatus.classList.add("is-error");
              wiseStatus.textContent = data.error || "Could not send your invoice request. Check your details and try again.";
              return;
            }
            wiseStatus.classList.add("is-success");
            if (data.delivered === false && data.mailtoHref) {
              wiseStatus.innerHTML =
                escapeClientHtml(data.nextSteps || "Use the link below to finish sending your invoice request.") +
                ' <a href="' + escapeClientHtml(data.mailtoHref) + '">Open pre-filled email to nitin@pistacks.com</a>';
            } else {
              wiseStatus.textContent = data.nextSteps || "Invoice request sent. Watch your inbox for a Wise invoice.";
              if (typeof wiseForm.reset === "function") wiseForm.reset();
            }
          } catch {
            wiseStatus.classList.add("is-error");
            wiseStatus.textContent = "Could not reach ClearSync. Email nitin@pistacks.com directly with your company name and preferred currency.";
          } finally {
            if (submitBtn) submitBtn.disabled = false;
          }
        });
      }
    })();`
    }

    const statusBanner = document.getElementById("live-status");
    const statusText = document.getElementById("live-status-text");
    const driftBanner = document.getElementById("drift-banner");
    const rawTextarea = document.getElementById("raw-feed-textarea");
    const lineCounter = document.getElementById("raw-line-counter");
    const steeringInput = document.getElementById("steering-input");
    const specJsonPreview = document.getElementById("spec-json-preview");
    const specBadges = document.getElementById("spec-badges");

    function setStatus(msg, isError = false) {
      statusText.textContent = msg;
      statusBanner.classList.toggle("is-alert", isError);
    }

    function escapeClientHtml(val) {
      return String(val ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    const CLASSIFICATION_LABELS = {
      CREATE: "New item",
      UPDATE: "Update",
      UNCHANGED: "No change",
      ARCHIVE_MISSING: "Archive missing",
      QUARANTINED_ERROR: "Needs review",
      PROTECTED: "Protected update",
    };

    const ERROR_CODE_LABELS = {
      REQUIRED_FIELD_MISSING: "Required field missing",
      MISSING_PRIMARY_KEY: "Missing SKU",
      NON_POSITIVE_NUMBER: "Must be positive",
      PRICE_BELOW_COST: "Price below cost",
      INVALID_NUMBER: "Invalid number",
      INVALID_CURRENCY: "Invalid price",
      INVALID_WEIGHT: "Invalid weight",
      INVALID_DATE: "Invalid date",
      DUPLICATE_KEY: "Duplicate SKU",
      NEGATIVE_STOCK: "Negative stock",
      NEGATIVE_INVENTORY: "Negative stock",
      INVALID_INTEGER: "Must be a whole number",
      MALFORMED_ROW: "Malformed row",
    };

    const DEDUP_LABELS = {
      merge_non_empty_sum_inventory: "Merge duplicates & sum stock",
      keep_first: "Keep first row",
      keep_last: "Keep last row",
    };

    function labelClassification(code) {
      return CLASSIFICATION_LABELS[code] || String(code || "").toLowerCase().replace(/_/g, " ").replace(/^\\w/, (c) => c.toUpperCase());
    }

    function labelErrorCode(code) {
      return ERROR_CODE_LABELS[code] || String(code || "").toLowerCase().replace(/_/g, " ").replace(/^\\w/, (c) => c.toUpperCase());
    }

    function labelDedupStrategy(strategy) {
      return DEDUP_LABELS[strategy] || String(strategy || "merge").replace(/_/g, " ");
    }

    function getSelectedPlatform() {
      const checked = document.querySelector('input[name="targetPlatform"]:checked');
      return checked ? checked.value : "shopify";
    }

    function setSelectedPlatform(platform) {
      const radio = document.querySelector('input[name="targetPlatform"][value="' + platform + '"]');
      if (radio) radio.checked = true;
    }

    function updateLineCount() {
      const text = rawTextarea.value;
      const count = text ? text.split(/\\r?\\n/).filter((l) => l.trim() !== "").length : 0;
      lineCounter.textContent = String(count);
    }

    rawTextarea.addEventListener("input", () => {
      state.isBuiltInSample = false;
      state.driftedWeek2Csv = "";
      state.rawFeed = rawTextarea.value;
      state.formatHint = "auto";
      updateLineCount();
    });

    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    const panels = tabs.map((t) => document.getElementById(t.id.replace("tab-", "panel-")));

    function selectTab(selectedTab, moveFocus = false) {
      tabs.forEach((tab, i) => {
        const isSelected = tab === selectedTab;
        tab.setAttribute("aria-selected", isSelected ? "true" : "false");
        tab.toggleAttribute("focusgroupstart", isSelected);
        const panel = panels[i];
        if (panel) {
          if (isSelected) {
            panel.removeAttribute("hidden");
          } else {
            panel.setAttribute("hidden", "until-found");
          }
        }
      });
      if (moveFocus) selectedTab.focus();
      selectedTab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    tabs.forEach((tab, idx) => {
      tab.addEventListener("click", () => selectTab(tab, false));
      tab.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const dir = e.key === "ArrowRight" ? 1 : -1;
          const next = tabs[(idx + dir + tabs.length) % tabs.length];
          selectTab(next, true);
        }
      });
      const panel = panels[idx];
      if (panel) {
        panel.addEventListener("beforematch", () => selectTab(tab, false));
      }
    });

    const profilesDialog = document.getElementById("profiles-dialog");
    if (profilesDialog && !("closedBy" in HTMLDialogElement.prototype)) {
      profilesDialog.addEventListener("click", (event) => {
        if (event.target !== profilesDialog) return;
        const rect = profilesDialog.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) profilesDialog.close();
      });
    }

    document.getElementById("btn-open-profiles-dialog").addEventListener("click", async () => {
      profilesDialog.showModal();
      await refreshProfilesAndQuota();
    });

    document.querySelectorAll("[data-recipe]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const recipe = btn.getAttribute("data-recipe") || "";
        const cur = steeringInput.value.trim();
        if (!cur) {
          steeringInput.value = recipe + ".";
        } else if (!cur.toLowerCase().includes(recipe.toLowerCase())) {
          steeringInput.value = cur.replace(/\\.?$/, ". ") + recipe + ".";
        }
        steeringInput.focus();
      });
    });

    steeringInput.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        document.getElementById("compile-form").requestSubmit();
      }
    });

    const drop = document.getElementById("csv-drop");
    const picker = document.getElementById("csv-picker");
    const preview = document.getElementById("csv-preview");

    async function checkCsv(file, full = false) {
      if (!file || drop.disabled) return;

      drop.disabled = true;
      preview.textContent = "Checking " + file.name + "…";
      try {
        if (file.size > 11500000) throw new Error("Choose a CSV smaller than 11 MB.");
        const rawInput = await file.text();
        const headers = { "Content-Type":"application/json", "X-Workspace-Id":state.workspaceId };
        if (new URLSearchParams(location.search).get("internal") === "1") headers["X-PiStack-Internal"] = "1";
        const response = await fetch("/api/v1/run-pipeline", { method:"POST", headers,
          body:JSON.stringify({ rawInput, preview:!full, fullExport:full, targetPlatform:getSelectedPlatform() }) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Check the CSV header and try again.");

        const result = data.result;
        const errors = new Map(result.quarantinedRows.map(row => [row.sourceRowNumber, row.errors[0].message]));
        const lines = new Map();
        for (const row of result.plannedRows) for (const n of row.sourceRowNumbers) lines.set(n, row.record.title || row.record.item_name || row.normalizedKey);
        const n = result.summary.totalInputRows;
        preview.textContent = file.name + " · " + (n-errors.size-result.skippedRows.length) + " clean · " + errors.size + " quarantined · " + n + " of " + data.totalRows + " checked";
        if (result.warnings?.length) {
          const warning = document.createElement("p");
          warning.textContent = result.warnings.join(" ");
          preview.append(warning);
        }
        const list = document.createElement("ol");
        const previewLines = [];
        for (const row of result.plannedRows) {
          for (const ln of row.sourceRowNumbers || []) {
            previewLines.push({ line: ln, text: "Line " + ln + ": Clean — " + (row.record.title || row.record.item_name || row.normalizedKey) });
          }
        }
        for (const row of result.quarantinedRows) {
          previewLines.push({ line: row.sourceRowNumber, text: "Line " + row.sourceRowNumber + ": Quarantined — " + row.errors[0].message });
        }
        for (const row of result.skippedRows || []) {
          previewLines.push({ line: row.sourceRowNumber, text: "Line " + row.sourceRowNumber + ": Skipped — " + row.reason });
        }
        previewLines.sort((a, b) => a.line - b.line);
        for (const entry of previewLines.slice(0, 10)) {
          const item = document.createElement("li");
          item.textContent = entry.text;
          list.append(item);
        }
        preview.append(list);
        const action = (label, run) => {
          const button = document.createElement("button");
          button.className = "btn";
          button.textContent = label;
          button.onclick = run;
          preview.append(button);
        };
        if (full) {
          action("Clean CSV", () => triggerDownload("clean.csv", data.exports.cleanNormalizedCsv));
          action("Quarantine report", () => triggerDownload("quarantine.csv", data.exports.quarantineCsv));
          action("JSON schema", () => triggerDownload("schema.json", data.exports.schemaJson, "application/json"));
        } else if (!IS_MONDAY_EMBED) {
          const plans = document.getElementById("export-options");
          plans.open = true;
          action("Use my plan to export " + data.totalRows + " rows", () => checkCsv(file,true));
        }
      } catch (error) {
        preview.textContent = "";
        const message = document.createElement("div");
        message.setAttribute("role","alert");
        message.textContent = error.message || "Choose a CSV file and try again.";
        preview.append(message);
      } finally {
        drop.disabled = false;
        preview.scrollIntoView({ block: "center" });
      }
    }
    async function loadFileIntoUnifiedWorkspace(file) {
      if (!file) return;
      if (file.size > 11500000) {
        setStatus("Choose a file smaller than 11 MB.", true);
        return;
      }
      state.isBuiltInSample = false;
      state.driftedWeek2Csv = "";
      state.filename = file.name;
      state.existingSnapshot = [];
      state.lastDriftReport = null;
      driftBanner.hidden = true;
      if (preview) preview.textContent = "";

      if (file.name.toLowerCase().endsWith(".xlsx")) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        state.rawFeed = btoa(binary);
        state.formatHint = "xlsx_base64";
        rawTextarea.value = "[Binary Excel .xlsx Workbook Loaded: " + file.name + " (" + bytes.length + " bytes)]";
        lineCounter.textContent = "XLSX";
      } else {
        const text = await file.text();
        state.rawFeed = text;
        state.formatHint = "auto";
        rawTextarea.value = text;
        updateLineCount();
      }
      state.currentSpec = null;
      await compileAndRunPipeline({ recompile: true });
    }

    drop.onclick = () => picker.click();
    picker.onchange = () => {
      const files = Array.from(picker.files || []);
      picker.value = "";
      if (files[0]) loadFileIntoUnifiedWorkspace(files[0]);
    };
    drop.ondragover = event => { event.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = event => {
      event.preventDefault();
      drop.classList.remove("over");
      const files = Array.from(event.dataTransfer?.files || []);
      if (files[0]) loadFileIntoUnifiedWorkspace(files[0]);
    };

    document.getElementById("file-upload").addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      if (files[0]) await loadFileIntoUnifiedWorkspace(files[0]);
    });

    async function loadPreset(presetId, compileOnly = false) {
      try {
        setStatus("Loading 500+ row supplier dataset and existing catalog snapshot...");
        state.lastDriftReport = null;
        driftBanner.hidden = true;
        const res = await fetch("/api/v1/presets/" + encodeURIComponent(presetId));
        if (!res.ok) throw new Error("Preset load HTTP " + res.status);
        const preset = await res.json();

        state.isBuiltInSample = true;
        state.rawFeed = preset.rawCsv;
        state.driftedWeek2Csv = preset.driftedWeek2Csv;
        state.existingSnapshot = preset.existingSnapshot || [];
        state.formatHint = "csv";
        state.filename = preset.id + ".csv";
        state.currentSpec = null;

        setSelectedPlatform(preset.targetPlatform);
        rawTextarea.value = preset.rawCsv;
        steeringInput.value = preset.defaultInstruction;
        updateLineCount();

        await compileAndRunPipeline({ recompile: true, compileOnly });
      } catch (err) {
        setStatus("Failed to load sample dataset: " + (err instanceof Error ? err.message : String(err)), true);
      }
    }

    async function compileAndRunPipeline({ recompile = true, compileOnly = false } = {}) {
      const btn = document.getElementById("btn-compile-run");
      btn.disabled = true;
      try {
        const targetPlatform = getSelectedPlatform();
        const isSample = state.isBuiltInSample;
        const payloadText = state.formatHint === "xlsx_base64" ? state.rawFeed : rawTextarea.value;
        if (!payloadText || !payloadText.trim()) {
          setStatus("No supplier rows loaded yet — choose a sample preset above or upload a file first.", true);
          return;
        }
        // Invalidate previous deliverables immediately before compilation so failed runs never serve stale exports
        state.lastRun = null;
        state.lastExports = null;

        if (recompile || !state.currentSpec || state.currentSpec.targetPlatform !== targetPlatform) {
          setStatus("Reading column headers and building import rules…");
          const compileRes = await fetch("/api/v1/compile-pipeline", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Workspace-Id": state.workspaceId,
            },
            body: JSON.stringify({
              rawInput: payloadText,
              isSample,
              formatHint: state.formatHint,
              filename: state.filename,
              targetPlatform,
              userInstruction: steeringInput.value.trim(),
            }),
          });
          const compileData = await compileRes.json();
          if (!compileRes.ok) {
            throw new Error(compileData.error || "Could not build import rules");
          }
          state.currentSpec = compileData.spec;
          state.previousHeaders = compileData.headers || [];
        }

        renderSpecInspector(state.currentSpec);
        if (compileOnly) return;

        setStatus("Checking rows against your catalog snapshot…");
        // Clear previous deliverables immediately so failed syncs can never serve stale artifacts
        state.lastRun = null;
        state.lastExports = null;
        const internal = new URLSearchParams(location.search).get("internal") === "1";
        const loadHeaders = {
          ...(internal && { "X-PiStack-Internal": "1" }),
          "Content-Type": "application/json",
          "X-Workspace-Id": state.workspaceId,
        };
        if (state.workspaceToken) loadHeaders["X-Workspace-Token"] = state.workspaceToken;

        const buildLoadBody = (includeRev) => JSON.stringify({
          workspaceId: state.workspaceId,
          ...(includeRev && state.workspaceToken ? { expectedRevision: state.revision } : {}),
          rawInput: payloadText,
          formatHint: state.formatHint,
          filename: state.filename,
          targetPlatform,
          userInstruction: steeringInput.value.trim(),
          existingSnapshot: state.existingSnapshot,
          spec: state.currentSpec,
          driftReport: state.lastDriftReport,
          mondayBoardId: state.mondayBoardId,
        });

        let runRes = await fetch("/api/v1/workspace/" + encodeURIComponent(state.workspaceId) + "/load", {
          method: "POST",
          headers: loadHeaders,
          body: buildLoadBody(true),
        });
        if (runRes.status === 401 || runRes.status === 403 || runRes.status === 409) {
          // Rotate to a fresh workspace ID if local token expired or revision drifted in another tab
          state.workspaceId = crypto.randomUUID();
          state.workspaceToken = "";
          state.revision = 0;
          localStorage.setItem("clearsync_ws_id", state.workspaceId);
          localStorage.removeItem("clearsync_ws_token");
          localStorage.removeItem("clearsync_ws_rev");
          runRes = await fetch("/api/v1/workspace/" + encodeURIComponent(state.workspaceId) + "/load", {
            method: "POST",
            headers: {
              ...(internal && { "X-PiStack-Internal": "1" }),
              "Content-Type": "application/json",
              "X-Workspace-Id": state.workspaceId,
            },
            body: buildLoadBody(false),
          });
        }
        const runData = await runRes.json();
        if (!runRes.ok) {
          throw new Error(runData.error || "Could not check this file");
        }

        if (runData.workspaceToken) {
          state.workspaceToken = runData.workspaceToken;
          localStorage.setItem("clearsync_ws_token", runData.workspaceToken);
        }
        if (typeof runData.revision === "number") {
          state.revision = runData.revision;
          localStorage.setItem("clearsync_ws_rev", String(runData.revision));
        }
        if (Array.isArray(runData.sheetNames)) state.sheetNames = runData.sheetNames;
        if (typeof runData.activeSheet === "string") state.activeSheet = runData.activeSheet;
        if (runData.spec) {
          state.currentSpec = runData.spec;
          renderSpecInspector(runData.spec);
        }

        state.lastRun = runData.result;
        state.lastExports = runData.exports;
        renderRunResults(runData.result, runData.exports, runData);
        renderSheetSwitcher();
        mountOrRefreshChatDrawer(false);
        document.getElementById("pro-deliverables-panel").scrollIntoView({ block: "center" });

        const s = runData.result.summary;
        const missingKey = runData.result.quarantinedRows
          .find(row => row.errors.some(e => e.code === "MISSING_PRIMARY_KEY"))
          ?.errors.find(e => e.code === "MISSING_PRIMARY_KEY");
        setStatus(
          "Checked " + s.totalInputRows + " rows in " + s.durationMs + " ms (" +
          s.throughputRowsPerSec.toLocaleString() + " rows/sec) — " +
          s.createCount + " new, " + s.updateCount + " updated (" + s.protectedFieldsPreservedCount + " protected), " +
          s.unchangedCount + " unchanged skipped, " + s.quarantinedErrorCount + " need review." +
          (missingKey ? " " + missingKey.message : "")
        );
      } catch (err) {
        setStatus("Import check error: " + (err instanceof Error ? err.message : String(err)), true);
      } finally {
        btn.disabled = false;
      }
    }

    async function simulateDriftAndHeal() {
      if (!state.currentSpec || !state.driftedWeek2Csv) {
        await loadPreset("european-apparel-shopify", true);
      }
      if (!state.currentSpec || !state.driftedWeek2Csv) return;

      try {
        setStatus("Testing Week-2 renamed supplier columns and remapping fields...");
        rawTextarea.value = state.driftedWeek2Csv;
        state.rawFeed = state.driftedWeek2Csv;
        state.formatHint = "csv";
        updateLineCount();

        const healRes = await fetch("/api/v1/heal-drift", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Workspace-Id": state.workspaceId,
          },
          body: JSON.stringify({
            spec: state.currentSpec,
            previousHeaders: state.previousHeaders,
            rawInput: state.driftedWeek2Csv,
            isSample: true,
            formatHint: "csv",
          }),
        });
        const report = await healRes.json();
        if (!healRes.ok) throw new Error(report.error || "Column rematching failed");

        state.currentSpec = report.healedSpec;
        state.lastDriftReport = report;
        state.previousHeaders = report.unchangedHeaders.concat(report.addedHeaders);

        const remapHtml = report.remappedColumns
          .map(
            (r) =>
              "<li><code>" + escapeClientHtml(r.oldHeader) + "</code> &rarr; <code>" +
              escapeClientHtml(r.newHeader) + "</code> (<strong>" + Math.round(r.confidence * 100) +
              "% match</strong> — " + escapeClientHtml(r.reason) + ")</li>"
          )
          .join("");

        const ignoredInfo = report.addedIgnoredColumns.length
          ? "<div>Safely ignored unmapped vendor column(s): <code>" +
            escapeClientHtml(report.addedIgnoredColumns.join(", ")) + "</code></div>"
          : "";

        driftBanner.innerHTML =
          "<strong>Renamed Supplier Columns Matched — Verified " +
          (report.sampleVerification.verifiedZeroUnexpectedQuarantines ? "0 Unexpected Quarantines" : "Sample Rows") +
          " across " + report.sampleVerification.testedRows + " Sample Rows:</strong>" +
          "<ul style='margin: 0.35rem 0;'>" + remapHtml + "</ul>" + ignoredInfo;
        driftBanner.hidden = false;

        await compileAndRunPipeline({ recompile: false });
      } catch (err) {
        setStatus("Column rematching error: " + (err instanceof Error ? err.message : String(err)), true);
      }
    }

    function renderSpecInspector(spec) {
      if (!spec) return;
      const modeLabel = String(spec.compiledBy || "").includes("ai") ? "Smart mapping" : "Standard rules";
      const filterCount = Array.isArray(spec.rowFilters) ? spec.rowFilters.length : 0;
      const protectedList = Array.isArray(spec.upsertPolicy?.protectedFields) ? spec.upsertPolicy.protectedFields : [];
      specBadges.innerHTML = [
        '<span class="badge badge-UPDATE">Mode: ' + escapeClientHtml(modeLabel) + "</span>",
        '<span class="badge badge-CREATE">Duplicates: ' + escapeClientHtml(labelDedupStrategy(spec.dedupStrategy)) + "</span>",
        '<span class="badge badge-protected">Protected: ' +
          escapeClientHtml(protectedList.join(", ") || "none") + "</span>",
        '<span class="badge badge-UNCHANGED">Filters: ' + escapeClientHtml(String(filterCount)) + "</span>",
      ].join("");
      specJsonPreview.textContent = JSON.stringify(spec, null, 2);
    }

    function renderRunResults(result, exportsBundle, meta) {
      const s = result.summary;
      document.getElementById("m-total").textContent = s.totalInputRows.toLocaleString() + " rows";
      document.getElementById("m-speed").textContent =
        s.durationMs + " ms (" + s.duplicatesMergedCount + " duplicate SKUs merged, " + s.skippedByFilterCount + " filtered)";
      document.getElementById("m-create").textContent = s.createCount.toLocaleString();
      document.getElementById("m-update").textContent = s.updateCount.toLocaleString();
      document.getElementById("m-protected").textContent =
        s.protectedFieldsPreservedCount + " manual descriptions protected from overwrite";
      document.getElementById("m-unchanged").textContent = s.unchangedCount.toLocaleString();
      document.getElementById("m-saved").textContent =
        s.apiCallsSavedCount.toLocaleString() + " redundant API calls avoided";
      document.getElementById("m-archive").textContent = s.archiveMissingCount.toLocaleString();
      document.getElementById("m-quarantine").textContent = s.quarantinedErrorCount.toLocaleString();

      const totalPlanned = typeof meta?.totalPlannedCount === "number" ? meta.totalPlannedCount : result.plannedRows.length;
      const totalQuarantined = typeof meta?.totalQuarantinedCount === "number" ? meta.totalQuarantinedCount : result.quarantinedRows.length;
      document.getElementById("count-tab-diff").textContent = String(totalPlanned);
      document.getElementById("count-tab-quarantine").textContent = String(totalQuarantined);
      document.getElementById("count-tab-variants").textContent = String(result.variantGroups.length);

      renderDiffTableRows();
      renderQuarantineTable(result.quarantinedRows);
      renderVariantGroupsTable(result.variantGroups);
      const audit = document.getElementById("audit-email");
      if (audit) {
        audit.hidden = false;
        const button = audit.querySelector("button");
        const status = audit.querySelector("[role=status]");
        status.textContent = "";
        button.disabled = false;
        audit.onsubmit = async event => {
          event.preventDefault();
          if (button.disabled) return;
          button.disabled = true;
          status.textContent = "Sending request…";
          try {
            const response = await fetch("/api/v1/audit-email", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                email: audit.elements.email.value.trim(), totalInputRows: s.totalInputRows,
                createCount: s.createCount, updateCount: s.updateCount, unchangedCount: s.unchangedCount,
                archiveMissingCount: s.archiveMissingCount, quarantinedErrorCount: s.quarantinedErrorCount
              })
            });
            if (!response.ok || !(await response.json()).delivered) throw new Error();
            if (state.lastRun === result) status.textContent = "Request sent to the ClearSync team.";
          } catch {
            if (state.lastRun !== result) return;
            status.textContent = "Couldn’t send the request. Retry or download your free audit below.";
            button.disabled = false;
          }
        };
      }
      renderProDeliverablesPanel(result, state.lastDriftReport);

      if (exportsBundle) {
        const preview =
          result.targetPlatform === "shopify"
            ? "=== Shopify Bulk Import JSONL (First 3 Parent Products) ===\\n" +
              (exportsBundle.shopifyProductSetJsonl || "").split("\\n").slice(0, 3).join("\\n") +
              "\\n\\n=== Official Shopify Product CSV (First 8 Lines) ===\\n" +
              (exportsBundle.shopifyCsv || "").split(/\\r?\\n/).slice(0, 8).join("\\n")
            : exportsBundle.mondayPreviewGraphql || "";
        document.getElementById("export-payload-preview").textContent = preview;
      }
    }

    function renderProDeliverablesPanel(result, driftReport) {
      const panel = document.getElementById("pro-deliverables-panel");
      const badge = document.getElementById("pro-deliverables-badge");
      const heading = document.getElementById("pro-deliverables-heading");
      const contextEl = document.getElementById("pro-deliverables-context");
      if (!panel || !badge || !heading || !contextEl || !result) return;

      const s = result.summary;
      const quarantinedRows = result.quarantinedRows || [];
      const errorCodes = Array.from(
        new Set(
          quarantinedRows.flatMap((q) => (q.errors || []).map((err) => err.code)).filter(Boolean)
        )
      );
      const codeSummary = errorCodes.slice(0, 3).map(labelErrorCode).join(", ");
      const hasQuarantines = s.quarantinedErrorCount > 0;
      const hasHealedDrift = Boolean(driftReport && driftReport.driftDetected);

      panel.classList.remove("is-quarantine", "is-drift");

      if (hasQuarantines && hasHealedDrift) {
        panel.classList.add("is-quarantine");
        badge.className = "badge badge-ARCHIVE_MISSING";
        badge.textContent = "Renamed Columns Matched · Ready to Export";
        heading.textContent =
          "Matched " +
          driftReport.remappedColumns.length +
          " Renamed Column(s) & Flagged " +
          s.quarantinedErrorCount +
          " Row(s) to Fix";
        contextEl.textContent =
          "Flagged rows needing review (" +
          (codeSummary || "validation issues") +
          ") after matching renamed supplier headers. Export your clean CSV and fix report with a $15 one-time Clean-Pack, $19/mo Starter, or $39/mo Pro.";
      } else if (hasQuarantines) {
        panel.classList.add("is-quarantine");
        badge.className = "badge badge-ARCHIVE_MISSING";
        badge.textContent = "Import Guard · Ready to Export";
        heading.textContent =
          s.quarantinedErrorCount +
          " Row(s) Flagged Before Import" +
          (codeSummary ? " (" + codeSummary + ")" : "");
        contextEl.textContent =
          "ClearSync set aside " +
          s.quarantinedErrorCount +
          " row(s) with issues so your live listings stay clean. Download the clean CSV and fix report with a $15 one-time Clean-Pack (10K rows), $19/mo Starter, or $39/mo Pro.";
      } else if (hasHealedDrift) {
        panel.classList.add("is-drift");
        badge.className = "badge badge-CREATE";
        badge.textContent = "Renamed Columns Matched · Ready to Export";
        heading.textContent =
          "Matched " +
          driftReport.remappedColumns.length +
          " Renamed Supplier Column(s) Cleanly";
        contextEl.textContent =
          "Renamed vendor headers were mapped cleanly before import. Export now with a $15 one-time Clean-Pack, $19/mo Starter, or $39/mo Pro.";
      } else {
        badge.className = "badge badge-UPDATE";
        badge.textContent = "Export Clean File";
        heading.textContent =
          "Checked " +
          s.totalInputRows.toLocaleString() +
          " Rows in " +
          s.durationMs +
          " ms — Ready to Export";
        contextEl.textContent =
          "Saved " +
          s.apiCallsSavedCount.toLocaleString() +
          " redundant updates in this run. Download your clean files with a $15 one-time Clean-Pack (10K rows), $19/mo Starter, or $39/mo Pro.";
      }

      panel.hidden = false;
    }

    function renderDiffTableRows() {
      const tbody = document.getElementById("diff-tbody");
      if (!state.lastRun) return;
      const q = document.getElementById("filter-sku-search").value.trim().toLowerCase();
      const bucket = document.getElementById("filter-action-select").value;

      const filtered = state.lastRun.plannedRows.filter((row) => {
        if (bucket === "PROTECTED") {
          if (!row.protectedFieldsPreserved || row.protectedFieldsPreserved.length === 0) return false;
        } else if (bucket !== "ALL" && row.classification !== bucket) {
          return false;
        }
        if (!q) return true;
        const titleStr = String(row.record.title || row.record.item_name || "").toLowerCase();
        const diffStr = row.fieldDiffs.map((d) => d.field).join(" ").toLowerCase();
        return (
          row.normalizedKey.toLowerCase().includes(q) ||
          titleStr.includes(q) ||
          diffStr.includes(q)
        );
      });

      if (filtered.length === 0) {
        tbody.innerHTML =
          '<tr><td colspan="6"><div class="empty-state"><strong>No rows match your current filter</strong> — Clear the search box or switch the status filter back to All statuses (' +
          state.lastRun.plannedRows.length + ' normalized rows loaded).</div></td></tr>';
        return;
      }

      const slice = filtered.slice(0, 150);
      tbody.innerHTML = slice
        .map((r) => {
          const rec = r.record;
          const title = rec.title || rec.item_name || r.normalizedKey;
          const subOpt =
            rec.option1_value
              ? '<div style="font-size:0.73rem;color:var(--ink-muted);">Variant: ' +
                escapeClientHtml(rec.option1_value) +
                (rec.option2_value ? " / " + escapeClientHtml(rec.option2_value) : "") +
                (r.parentHandle ? " &bull; Handle: <code>" + escapeClientHtml(r.parentHandle) + "</code>" : "") +
                "</div>"
              : rec.restock_date
                ? '<div style="font-size:0.73rem;color:var(--ink-muted);">ETA: ' +
                  escapeClientHtml(rec.restock_date) + " &bull; Status: " + escapeClientHtml(rec.status) + "</div>"
                : "";

          const cost = rec.cost_per_item ?? rec.wholesale_cost;
          const retail = rec.price ?? rec.retail_price;
          const moneyHtml =
            (cost !== null && cost !== undefined ? "$" + Number(cost).toFixed(2) : "—") +
            " &rarr; <strong>" +
            (retail !== null && retail !== undefined ? "$" + Number(retail).toFixed(2) : "—") +
            "</strong>";

          const qty = rec.inventory_qty ?? rec.stock_qty ?? 0;
          const wt = rec.weight_grams ? rec.weight_grams + " g" : "—";
          const dupBadge =
            r.mergedDuplicateCount > 0
              ? ' <span class="badge badge-UPDATE" title="Merged duplicate supplier rows and summed inventory">+' +
                r.mergedDuplicateCount + " merged</span>"
              : "";

          const protectedBadges = (r.protectedFieldsPreserved || [])
            .map(
              (pf) =>
                '<span class="badge badge-protected">Protected existing ' + escapeClientHtml(pf) + "</span> "
            )
            .join("");

          const diffsHtml =
            r.fieldDiffs && r.fieldDiffs.length > 0
              ? r.fieldDiffs
                  .slice(0, 4)
                  .map(
                    (d) =>
                      '<div class="diff-item"><strong>' +
                      escapeClientHtml(d.field) +
                      ':</strong> <span class="diff-before">' +
                      escapeClientHtml(d.before ?? "empty") +
                      '</span> &rarr; <span class="diff-after">' +
                      escapeClientHtml(d.after ?? "empty") +
                      "</span></div>"
                  )
                  .join("")
              : r.classification === "CREATE"
                ? '<span style="font-size:0.75rem;color:var(--create-ink);">New SKU — full normalized record will be created</span>'
                : '<span style="font-size:0.75rem;color:var(--ink-muted);">Identical to catalog snapshot — update skipped</span>';

          return (
            "<tr>" +
            '<th scope="row">' + escapeClientHtml(r.normalizedKey) + dupBadge + "</th>" +
            '<td data-col-label="Status"><span class="badge badge-' + r.classification + '">' + escapeClientHtml(labelClassification(r.classification)) + "</span></td>" +
            '<td data-col-label="Title / Item">' + escapeClientHtml(title) + subOpt + "</td>" +
            '<td data-col-label="Cost to Retail">' + moneyHtml + "</td>" +
            '<td data-col-label="Stock & Weight">' + escapeClientHtml(qty) + " units &bull; " + escapeClientHtml(wt) + "</td>" +
            '<td data-col-label="Field Diffs">' + protectedBadges + diffsHtml + "</td>" +
            "</tr>"
          );
        })
        .join("");
    }

    document.getElementById("filter-sku-search").addEventListener("input", renderDiffTableRows);
    document.getElementById("filter-action-select").addEventListener("change", renderDiffTableRows);
    document.getElementById("diff-filter-form").addEventListener("submit", (e) => {
      e.preventDefault();
      renderDiffTableRows();
    });

    function renderQuarantineTable(quarantinedRows) {
      const tbody = document.getElementById("quarantine-tbody");
      if (!quarantinedRows || quarantinedRows.length === 0) {
        tbody.innerHTML =
          '<tr><td colspan="4"><div class="empty-state"><strong>Zero quarantined supplier rows</strong> — Every parsed row passed SKU, positive price, whole-number stock, and date checks.</div></td></tr>';
        return;
      }

      tbody.innerHTML = quarantinedRows
        .map((q) => {
          const errs = q.errors
            .map(
              (e) =>
                '<div><span class="badge badge-QUARANTINED_ERROR">' +
                escapeClientHtml(labelErrorCode(e.code)) +
                "</span> <strong>" +
                escapeClientHtml(e.field) +
                ":</strong> " +
                escapeClientHtml(e.message) +
                "</div>"
            )
            .join("");
          const rawPreview = Object.entries(q.rawRow)
            .filter(([, v]) => String(v).trim() !== "")
            .slice(0, 5)
            .map(([k, v]) => "<code>" + escapeClientHtml(k) + "=" + escapeClientHtml(v) + "</code>")
            .join(" ");

          return (
            "<tr>" +
            '<th scope="row">Line ' + q.sourceRowNumber + "</th>" +
            '<td data-col-label="SKU">' + escapeClientHtml(q.normalizedKey || "(missing SKU)") + "</td>" +
            '<td data-col-label="Validation Errors">' + errs + "</td>" +
            '<td data-col-label="Raw Row">' + rawPreview + "</td>" +
            "</tr>"
          );
        })
        .join("");
    }

    function renderVariantGroupsTable(groups) {
      const tbody = document.getElementById("variants-tbody");
      if (!groups || groups.length === 0) {
        tbody.innerHTML =
          '<tr><td colspan="6"><div class="empty-state"><strong>No Shopify variant groups in current mode</strong> — Select <em>Shopify Products &amp; Variants</em> and run a feed to group color/size SKUs.</div></td></tr>';
        return;
      }

      tbody.innerHTML = groups
        .slice(0, 100)
        .map(
          (g) =>
            "<tr>" +
            '<th scope="row">' + escapeClientHtml(g.handle) + "</th>" +
            '<td data-col-label="Product Title">' + escapeClientHtml(g.title) + "</td>" +
            '<td data-col-label="Option Axes">' + escapeClientHtml(g.optionNames.join(" / ")) + "</td>" +
            '<td data-col-label="Variants">' + g.variantCount + " variants</td>" +
            '<td data-col-label="Total Stock">' + g.totalInventory + " units</td>" +
            '<td data-col-label="Sample SKUs"><code>' + escapeClientHtml(g.variantSkus.slice(0, 3).join(", ")) +
            (g.variantSkus.length > 3 ? " +" + (g.variantSkus.length - 3) + " more" : "") + "</code></td>" +
            "</tr>"
        )
        .join("");
    }

    function triggerDownload(filename, content, mimeType = "text/csv;charset=utf-8") {
      if (!content) {
        setStatus("Check a supplier file first so ClearSync can prepare your export file.", true);
        return;
      }
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      const panel = document.getElementById("pro-deliverables-panel");
      const contextEl = document.getElementById("pro-deliverables-context");
      if (panel) panel.hidden = false;
      if (contextEl && !IS_MONDAY_EMBED) {
        contextEl.textContent =
          "Export downloaded (" + filename + "). Need more rows? Grab a $15 one-time Clean-Pack (10K rows), $19/mo Starter, or $39/mo Pro.";
      }
    }

    document.getElementById("btn-dl-shopify-csv").addEventListener("click", () => {
      triggerDownload("clearsync-shopify-products.csv", state.lastExports?.shopifyCsv);
    });
    document.getElementById("btn-dl-shopify-jsonl").addEventListener("click", () => {
      triggerDownload("clearsync-shopify-productSet.jsonl", state.lastExports?.shopifyProductSetJsonl, "application/jsonl;charset=utf-8");
    });
    document.getElementById("btn-dl-monday-gql").addEventListener("click", () => {
      triggerDownload("clearsync-monday-batch-upserts.graphql", state.lastExports?.mondayPreviewGraphql, "text/plain;charset=utf-8");
    });
    document.getElementById("btn-dl-clean-csv").addEventListener("click", () => {
      triggerDownload("clearsync-normalized-audit.csv", state.lastExports?.cleanNormalizedCsv);
    });
    document.getElementById("btn-dl-audit-xlsx").addEventListener("click", () => {
      downloadWorkspaceDeliverable("audit-xlsx", "clearsync-import-audit.xlsx");
    });
    document.getElementById("btn-dl-signoff-html").addEventListener("click", () => {
      downloadWorkspaceDeliverable("signoff-html", "clearsync-pre-import-signoff.html");
    });
    document.getElementById("btn-download-quarantine-csv").addEventListener("click", () => {
      triggerDownload("clearsync-quarantine-errors.csv", state.lastExports?.quarantineCsv);
    });

    function buildChatSnapshot() {
      const s = state.lastRun?.summary;
      return {
        workspaceId: state.workspaceId,
        workspaceToken: state.workspaceToken,
        revision: state.revision,
        filename: state.filename || "supplier-feed.csv",
        targetPlatform: getSelectedPlatform(),
        readyToImportCount: s ? (s.createCount + s.updateCount) : 0,
        blockedCount: s ? s.quarantinedErrorCount : 0,
        totalRows: s ? s.totalInputRows : 0,
        sheetNames: state.sheetNames || [],
        activeSheet: state.activeSheet || "",
      };
    }

    function renderSheetSwitcher() {
      const bar = document.getElementById("sheet-switcher");
      const wrap = document.getElementById("sheet-buttons");
      if (!bar || !wrap) return;
      if (!state.sheetNames || state.sheetNames.length <= 1) {
        bar.hidden = true;
        return;
      }
      bar.hidden = false;
      wrap.innerHTML = state.sheetNames
        .map((name) => {
          const active = name === state.activeSheet;
          return (
            '<button type="button" class="chip-btn" data-sheet-name="' +
            escapeClientHtml(name) +
            '" style="' +
            (active ? "background:var(--accent);color:#fff;border-color:var(--accent);" : "") +
            '">' +
            escapeClientHtml(name) +
            "</button>"
          );
        })
        .join("");
      wrap.querySelectorAll("[data-sheet-name]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const nextSheet = btn.getAttribute("data-sheet-name");
          if (!nextSheet || nextSheet === state.activeSheet || !state.workspaceToken) return;
          setStatus("Switching Excel worksheet to " + nextSheet + "…");
          const res = await fetch("/api/v1/workspace/" + encodeURIComponent(state.workspaceId) + "/mutate", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Workspace-Id": state.workspaceId,
              "X-Workspace-Token": state.workspaceToken,
            },
            body: JSON.stringify({
              workspaceId: state.workspaceId,
              expectedRevision: state.revision,
              mutation: { kind: "switch_sheet", sheetName: nextSheet },
            }),
          });
          if (res.ok) {
            applyWorkspacePayload(await res.json());
          }
        });
      });
    }

    function applyWorkspacePayload(data) {
      if (!data) return;
      if (data.workspaceToken) {
        state.workspaceToken = data.workspaceToken;
        localStorage.setItem("clearsync_ws_token", data.workspaceToken);
      }
      if (typeof data.revision === "number") {
        state.revision = data.revision;
        localStorage.setItem("clearsync_ws_rev", String(data.revision));
      }
      if (Array.isArray(data.sheetNames)) state.sheetNames = data.sheetNames;
      if (typeof data.activeSheet === "string") state.activeSheet = data.activeSheet;
      if (data.spec) {
        state.currentSpec = data.spec;
        renderSpecInspector(data.spec);
      }
      if (data.result) {
        state.lastRun = data.result;
        if (data.exports) state.lastExports = data.exports;
        renderRunResults(data.result, state.lastExports, data);
        const s = data.result.summary;
        setStatus(
          "Workspace r" + state.revision + " — " + (s.createCount + s.updateCount) + " ready to import, " +
          s.quarantinedErrorCount + " blocked."
        );
      }
      renderSheetSwitcher();
      mountOrRefreshChatDrawer(false);
    }

    function resetWorkspaceUiAfterClear(newRevision) {
      state.lastRun = null;
      state.lastExports = null;
      state.currentSpec = null;
      state.existingSnapshot = [];
      state.lastDriftReport = null;
      state.rawFeed = "";
      state.filename = "";
      state.sheetNames = [];
      state.activeSheet = "";
      state.revision = typeof newRevision === "number" ? newRevision : state.revision + 1;
      localStorage.setItem("clearsync_ws_rev", String(state.revision));
      if (rawTextarea) rawTextarea.value = "";
      if (driftBanner) driftBanner.hidden = true;
      const proPanel = document.getElementById("pro-deliverables-panel");
      if (proPanel) proPanel.hidden = true;
      if (specBadges) specBadges.innerHTML = "";
      if (specJsonPreview) specJsonPreview.textContent = '{ "status": "Workspace cleared. Load a sample or upload a file." }';
      updateLineCount();
      renderSheetSwitcher();
      ["m-total", "m-create", "m-update", "m-unchanged", "m-archive", "m-quarantine", "count-tab-diff", "count-tab-quarantine", "count-tab-variants"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.textContent = "0";
      });
      const diffTbody = document.getElementById("diff-tbody");
      if (diffTbody) diffTbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><strong>Workspace cleared</strong> — Load a sample or upload a new supplier file.</div></td></tr>';
      const qTbody = document.getElementById("quarantine-tbody");
      if (qTbody) qTbody.innerHTML = '<tr><td colspan="4"><div class="empty-state"><strong>Zero quarantined rows</strong></div></td></tr>';
      const vTbody = document.getElementById("variants-tbody");
      if (vTbody) vTbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><strong>No Shopify variant groups active</strong></div></td></tr>';
      setStatus("Workspace and chat history cleared (r" + state.revision + ").");
    }

    async function syncWorkspaceSession(rawInput, targetPlatform) {
      try {
        const headers = {
          "Content-Type": "application/json",
          "X-Workspace-Id": state.workspaceId,
        };
        if (state.workspaceToken) headers["X-Workspace-Token"] = state.workspaceToken;
        let res = await fetch("/api/v1/workspace/" + encodeURIComponent(state.workspaceId) + "/load", {
          method: "POST",
          headers,
          body: JSON.stringify({
            workspaceId: state.workspaceId,
            rawInput,
            formatHint: state.formatHint,
            filename: state.filename,
            targetPlatform,
            userInstruction: steeringInput.value.trim(),
            existingSnapshot: state.existingSnapshot,
            spec: state.currentSpec,
            driftReport: state.lastDriftReport,
          }),
        });
        if (res.status === 401 || res.status === 403) {
          // Rotate to a fresh workspace ID if local token expired or collided
          state.workspaceId = crypto.randomUUID();
          state.workspaceToken = "";
          state.revision = 0;
          localStorage.setItem("clearsync_ws_id", state.workspaceId);
          localStorage.removeItem("clearsync_ws_token");
          res = await fetch("/api/v1/workspace/" + encodeURIComponent(state.workspaceId) + "/load", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Workspace-Id": state.workspaceId },
            body: JSON.stringify({
              workspaceId: state.workspaceId,
              rawInput,
              formatHint: state.formatHint,
              filename: state.filename,
              targetPlatform,
              userInstruction: steeringInput.value.trim(),
              existingSnapshot: state.existingSnapshot,
              spec: state.currentSpec,
              driftReport: state.lastDriftReport,
            }),
          });
        }
        if (res.ok) {
          const data = await res.json();
          if (data.workspaceToken) {
            state.workspaceToken = data.workspaceToken;
            localStorage.setItem("clearsync_ws_token", data.workspaceToken);
          }
          if (typeof data.revision === "number") {
            state.revision = data.revision;
            localStorage.setItem("clearsync_ws_rev", String(data.revision));
          }
          if (Array.isArray(data.sheetNames)) state.sheetNames = data.sheetNames;
          if (typeof data.activeSheet === "string") state.activeSheet = data.activeSheet;
          renderSheetSwitcher();
          mountOrRefreshChatDrawer(false);
        }
      } catch {}
    }

    async function downloadWorkspaceDeliverable(kind, fallbackFilename) {
      if (!state.workspaceToken || !state.lastRun) {
        setStatus("Check a supplier file or sample first so ClearSync can generate this deliverable.", true);
        return;
      }
      try {
        const url =
          "/api/v1/workspace/" +
          encodeURIComponent(state.workspaceId) +
          "/deliverables/" +
          encodeURIComponent(kind);
        const res = await fetch(url, {
          headers: {
            "X-Workspace-Id": state.workspaceId,
            "X-Workspace-Token": state.workspaceToken,
          },
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          if (res.status === 402) {
            const panel = document.getElementById("pro-deliverables-panel");
            if (panel) {
              panel.hidden = false;
              panel.scrollIntoView({ behavior: "smooth", block: "center" });
            }
          }
          setStatus(err.error || "Could not generate deliverable.", true);
          return;
        }
        const blob = await res.blob();
        const disp = res.headers.get("Content-Disposition") || "";
        const match = /filename="([^"]+)"/.exec(disp);
        const filename = match ? match[1] : fallbackFilename;
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(objUrl);
      } catch {
        setStatus("Could not download deliverable right now.", true);
      }
    }

    const chatDrawer = document.getElementById("import-chat-drawer");
    const chatMount = document.getElementById("import-chat-mount");

    async function mountOrRefreshChatDrawer(openDrawer = true) {
      if (!chatDrawer || !chatMount) return;
      if (openDrawer) {
        if (!state.workspaceToken) {
          setStatus("Load a sample or upload a file first to start Import Engineer chat.");
          await loadPreset("european-apparel-shopify");
        }
        chatDrawer.hidden = false;
      }
      if (chatDrawer.hidden) return;
      if (!state.chatMountFn) {
        const mod = await import("/assets/import-chat.js?v=2027.2.0");
        state.chatMountFn = mod.mountImportChat;
      }
      state.chatMountFn(chatMount, {
        snapshot: buildChatSnapshot(),
        onWorkspaceUpdated: (updated) => applyWorkspacePayload(updated),
        onWorkspaceCleared: (newRevision) => resetWorkspaceUiAfterClear(newRevision),
        onClose: () => {
          chatDrawer.hidden = true;
        },
      });
    }

    document.getElementById("btn-open-import-chat").addEventListener("click", () => {
      mountOrRefreshChatDrawer(true);
    });

    if (typeof document.addEventListener === "function") {
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && chatDrawer && !chatDrawer.hidden) {
          chatDrawer.hidden = true;
        }
      });
    }

    // Hydrate existing durable workspace session on page reload (strictly only when a real 64-hex capability token exists)
    if (/^[a-f0-9]{64}$/i.test(state.workspaceToken) && state.workspaceId && typeof fetch === "function") {
      Promise.resolve(
        fetch("/api/v1/workspace/" + encodeURIComponent(state.workspaceId) + "/state?exports=1", {
          headers: {
            "X-Workspace-Id": state.workspaceId,
            "X-Workspace-Token": state.workspaceToken,
          },
        })
      )
        .then((r) => (r && r.ok ? r.json() : null))
        .then((data) => {
          if (data && !data.empty && data.result) {
            state.filename = data.filename || state.filename;
            if (data.targetPlatform) setSelectedPlatform(data.targetPlatform);
            applyWorkspacePayload(data);
          }
        })
        .catch(() => {});
    }

    document.getElementById("btn-preset-shopify").addEventListener("click", () => loadPreset("european-apparel-shopify"));
    document.getElementById("btn-preset-monday").addEventListener("click", () => loadPreset("vendor-inventory-monday"));
    document.getElementById("btn-simulate-drift").addEventListener("click", () => simulateDriftAndHeal());

    document.getElementById("compile-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      state.lastDriftReport = null;
      driftBanner.hidden = true;
      await compileAndRunPipeline({ recompile: true });
    });

    document.getElementById("btn-save-profile").addEventListener("click", async () => {
      if (!state.currentSpec) {
        setStatus("Check a supplier file first before saving a reusable workspace profile.", true);
        return;
      }
      try {
        const res = await fetch("/api/v1/profiles", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Workspace-Id": state.workspaceId,
          },
          body: JSON.stringify({
            name: state.currentSpec.name + " (" + new Date().toLocaleTimeString() + ")",
            targetPlatform: state.currentSpec.targetPlatform,
            headers: state.previousHeaders,
            spec: state.currentSpec,
          }),
        });
        const saved = await res.json();
        if (!res.ok) throw new Error(saved.error || "Failed to save profile");
        setStatus('Saved supplier profile "' + saved.profile.name + '" to your workspace.');
      } catch (err) {
        setStatus("Could not save profile: " + (err instanceof Error ? err.message : String(err)), true);
      }
    });

    async function refreshProfilesAndQuota() {
      const entBox = document.getElementById("entitlement-box");
      const listBox = document.getElementById("saved-profiles-list");
      try {
        const [entRes, profRes] = await Promise.all([
          fetch("/api/v1/entitlement", { headers: { "X-Workspace-Id": state.workspaceId } }),
          fetch("/api/v1/profiles", { headers: { "X-Workspace-Id": state.workspaceId } }),
        ]);
        const ent = await entRes.json();
        const profData = await profRes.json();

        entBox.innerHTML =
          "<strong>Workspace ID:</strong> <code>" + escapeClientHtml(ent.workspaceId) + "</code> &bull; " +
          "<strong>Plan:</strong> <code>" + escapeClientHtml(ent.tier.toUpperCase()) + "</code><br>" +
          "<strong>Smart mapping usage:</strong> " + ent.aiTokensUsed.toLocaleString() + " / " + ent.aiTokensCap.toLocaleString() +
          " (" + ent.monthKey + ")<br>" +
          "<strong>Rows checked this month:</strong> " + ent.rowsSyncedThisMonth.toLocaleString() + " / " + ent.rowsCap.toLocaleString() + " rows";

        const profiles = profData.profiles || [];
        if (profiles.length === 0) {
          listBox.innerHTML =
            '<div class="empty-state">No saved supplier profiles in this workspace yet. Save an active mapping to reuse your rules next time.</div>';
        } else {
          listBox.innerHTML = profiles
            .map(
              (p) =>
                '<div class="card" style="padding:0.65rem 0.8rem;display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">' +
                "<div><strong>" + escapeClientHtml(p.name) + "</strong><div style='font-size:0.75rem;color:var(--ink-muted);'>Target: " +
                escapeClientHtml(p.targetPlatform) + " &bull; " + p.headers.length + " mapped headers</div></div>" +
                '<button type="button" class="chip-btn" data-load-profile="' + escapeClientHtml(p.id) + '">Activate Profile Rules</button>' +
                "</div>"
            )
            .join("");

          listBox.querySelectorAll("[data-load-profile]").forEach((b) => {
            b.addEventListener("click", async () => {
              const pid = b.getAttribute("data-load-profile");
              const found = profiles.find((x) => x.id === pid);
              if (found) {
                state.currentSpec = found.spec;
                state.previousHeaders = found.headers;
                setSelectedPlatform(found.targetPlatform);
                renderSpecInspector(found.spec);
                profilesDialog.close();
                await compileAndRunPipeline({ recompile: false });
              }
            });
          });
        }
      } catch (err) {
        entBox.textContent = "Could not load workspace profiles: " + (err instanceof Error ? err.message : String(err));
      }
    }

    if (IS_MONDAY_EMBED) {
      const sdkStatusEl = document.getElementById("monday-sdk-status");
      const pushBtn = document.getElementById("btn-monday-push");

      (async () => {
        try {
          const mod = await import("https://cdn.jsdelivr.net/npm/monday-sdk-js@0.5.6/+esm");
          const monday = mod.default ? mod.default() : null;
          if (monday) {
            state.mondaySdk = monday;
            monday.listen("context", (res) => {
              if (res && res.data && res.data.boardId) {
                state.mondayBoardId = String(res.data.boardId);
                sdkStatusEl.textContent =
                  "Connected to live monday.com Board ID " + state.mondayBoardId +
                  " — batch updates will target this board directly.";
              }
            });
          }
        } catch {
          sdkStatusEl.textContent =
            "Standalone Preview Mode (opened outside monday.com iframe) — prepares monday.com API v2 batch updates ready to inspect or run.";
        }
      })();

      if (pushBtn) {
        pushBtn.addEventListener("click", async () => {
          if (!state.lastExports || !state.lastExports.mondayBatches) {
            setStatus("Load or upload a vendor drop first so ClearSync can plan your new and updated item batches.", true);
            return;
          }
          const batches = state.lastExports.mondayBatches;
          if (window.parent !== window && state.mondaySdk) {
            setStatus("Pushing " + batches.length + " update batch(es) via monday.api()...");
            let completed = 0;
            for (const b of batches) {
              await state.mondaySdk.api(b.query, { variables: b.variables });
              completed += b.operationCount;
            }
            setStatus("Completed monday.com board sync: " + completed + " items updated, " + state.lastRun.summary.unchangedCount + " unchanged items skipped.");
          } else {
            selectTab(document.getElementById("tab-exports"), false);
            setStatus(
              "Preview ready: prepared " + batches.length +
              " batch queries (" + state.lastExports.mondayTotalMutations +
              " item updates, skipping " + state.lastRun.summary.unchangedCount +
              " unchanged items). Open /monday-view inside a monday.com Board View to push directly."
            );
          }
        });
      }
    }
  `;

  return renderPageLayout({
    title: isMonday
      ? "ClearSync monday.com Board View — Clean & Sync Vendor Feeds"
      : "ClearSync — Clean Supplier Spreadsheets Before Importing to Shopify & monday.com",
    description:
      "Catch bad vendor rows, negative stock, missing SKUs, and renamed Week-2 columns before importing supplier CSV, TSV, JSON, or Excel drops to Shopify or monday.com.",
    activePath: isMonday ? "/monday-view" : "/",
    embeddedMode: isMonday,
    bodyHtml,
    inlineScript,
    skipBeacon: options?.skipBeacon,
    checkoutCanceled: options?.checkoutCanceled,
  });
}
