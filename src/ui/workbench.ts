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
        <span class="btn-sub">Opens native monday.com seat plans for scheduled drift alerts, 1M+ rows/mo &amp; 0 AI credits</span>
      </a>
      ${priceFeedback("monday")}`
    : `<div style="display:flex;flex-wrap:wrap;gap:0.55rem;align-items:center;width:100%;">
        <a id="clean-pack-cta" href="/checkout/clean-pack" target="_blank" rel="noopener noreferrer" class="btn btn-primary">
          <span>One-Time Clean-Pack · $15 (10K rows)</span>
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
      ${priceFeedback("pro")}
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
          <strong>Multi-Currency Wise B2B Invoice Request</strong> — Enter your billing details and preferred currency. We send a Wise invoice with local bank details for USD, EUR, GBP, or CAD.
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
            <textarea id="wise-notes" name="notes" rows="2" maxlength="1000" placeholder="Include annual/monthly preference, PO number, or VAT ID if needed on the invoice."></textarea>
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
          <h2 id="checkout-success-heading">Check your purchase</h2>
          <div id="purchase-status" role="status"></div>
          <p>
            For Pro, copy the <code>CSYN-...</code> license key from your Polar confirmation email and paste it into <strong>Activate Polar License Key</strong> below to unlock 500,000 rows/month on this workspace.
            <a id="checkout-help" href="mailto:nitin@pistacks.com" hidden>Missing your key? Email support with your checkout reference.</a>
          </p>
        </div>
        <button type="button" id="btn-dismiss-checkout-banner" class="chip-btn">Dismiss notice</button>
      </section>`;

  const mondayBanner = isMonday
    ? `<section class="card" style="margin-block-end: 1rem; border-color: #6366f1; background: #eef2ff;" aria-labelledby="monday-embed-heading">
        <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem;">
          <div>
            <h2 id="monday-embed-heading" class="card-title" style="color: #1e1b4b;">monday.com Embedded Board View Mode (monday-sdk-js Active)</h2>
            <p class="card-desc" style="margin: 0; color: #312e81;" id="monday-sdk-status">
              Connecting to your active monday.com board columns so updates go straight to the right place.
            </p>
          </div>
          <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
            <button type="button" class="btn btn-primary" id="btn-monday-push">
              <span>Push new and updated items to monday.com</span>
              <span class="btn-sub">Skips unchanged items and rows that need review</span>
            </button>
          </div>
        </div>
      </section>`
    : "";

  const bodyHtml = `
    ${mondayBanner}
    ${checkoutSuccessBannerHtml}

    <section class="preset-banner" aria-labelledby="workbench-headline">
      <div class="preset-intro">
        <h1 id="workbench-headline">Clean your CSV before you import it</h1>
        <p>Drop a supplier file to see which rows are ready for import and which need a fix.</p>
        <div class="preset-actions">
          <button type="button" class="btn" id="btn-preset-shopify">Try sample · Shopify</button>
          <button type="button" class="btn" id="btn-preset-monday">Try monday.com sample</button>
          <button type="button" class="chip-btn" id="btn-simulate-drift">Test renamed columns</button>
        </div>
      </div>
      <button type="button" class="drop-zone" id="csv-drop">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>
        <strong>Drop your CSV here</strong>
        <span class="btn btn-primary">Choose a CSV file</span>
        <small>Preview the first 10 rows free</small>
      </button>
      <input type="file" hidden id="csv-picker" accept=".csv,.tsv,text/csv">
    </section>
    <div id="csv-preview" aria-live="polite"></div>
    ${isMonday ? "" : `<details id="export-options" style="margin:1rem 0"><summary style="cursor:pointer">Full exports · $15 One-Time Clean-Pack or $19/mo Starter · $39/mo Pro for API and MCP</summary>${entryPlans({ showFeedback: false })}<a href="/pricing">Compare all plans</a></details>`}
    <div id="live-status" class="status-banner" role="status" aria-live="polite">
      <span id="live-status-text">Advanced import settings and sample results</span>
      <button type="button" class="chip-btn" id="btn-open-profiles-dialog">
        Saved profiles &amp; usage
      </button>
    </div>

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

    <div id="drift-banner" class="drift-alert" hidden role="region" aria-label="Self-Healing Schema Drift Report"></div>

    <div class="workbench-grid">
      <!-- LEFT PANE: Feed Input, Target Schema, Plain-English Steering & Compiled Spec -->
      <div>
        <section class="card" aria-labelledby="input-section-heading">
          <h2 id="input-section-heading" class="card-title">1. Supplier Feed Source &amp; Target Destination</h2>
          <p class="card-desc">Set import rules for a full Shopify or monday.com sync.</p>

          <form id="compile-form" method="POST" action="/api/v1/compile-pipeline">
            <fieldset class="platform-radios">
              <legend class="fieldset-legend">Import destination</legend>
              <div class="radio-option">
                <input type="radio" id="target-shopify" name="targetPlatform" value="shopify" ${isMonday ? "" : "checked"}>
                <label for="target-shopify">
                  <strong>Shopify Products &amp; Variants</strong> — Groups parent products, splits variants, and exports ready-to-import Shopify files
                </label>
              </div>
              <div class="radio-option">
                <input type="radio" id="target-monday" name="targetPlatform" value="monday" ${isMonday ? "checked" : ""}>
                <label for="target-monday">
                  <strong>monday.com Ops &amp; Inventory Board</strong> — Cleans status labels, dates, and exports ready-to-import monday.com updates
                </label>
              </div>
            </fieldset>

            <div class="field-group">
              <label for="file-upload" class="btn" style="display:inline-flex;align-items:center;cursor:pointer;width:fit-content;">Upload another format (.csv, .tsv, .json, .xlsx)</label>
              <input type="file" id="file-upload" name="supplierFile" hidden accept=".csv,.tsv,.txt,.json,.jsonl,.xlsx" aria-describedby="file-upload-hint">
              <span id="file-upload-hint" class="field-hint">Supports European semicolon CSVs, UTF-8 exports, JSON arrays, and Excel .xlsx workbooks.</span>
            </div>

            <details style="margin-block-end:0.85rem;">
              <summary style="cursor:pointer;font-weight:600;font-size:0.84rem;">Optional: Paste raw rows or add custom price &amp; stock rules</summary>
              <div style="margin-block-start:0.75rem;">
            <div class="field-group">
              <label for="raw-feed-textarea">Paste or edit supplier rows</label>
              <textarea id="raw-feed-textarea" name="rawFeed" rows="7" spellcheck="false" aria-describedby="raw-feed-hint"></textarea>
              <span id="raw-feed-hint" class="field-hint">Showing active feed text (<span id="raw-line-counter">0</span> lines loaded).</span>
            </div>

            <div class="field-group">
              <label for="steering-input">Plain-English rules (optional)</label>
              <div class="chip-list" role="group" aria-label="One-click plain-English rule recipes">
                <button type="button" class="chip-btn" data-recipe="Add 35% retail markup rounded to .99">Apply +35% retail markup rounded to .99</button>
                <button type="button" class="chip-btn" data-recipe="Ignore rows with stock < 2">Skip low-stock rows (&lt; 2 units)</button>
                <button type="button" class="chip-btn" data-recipe="Protect existing Description and Title">Protect existing manual Title &amp; Description</button>
                <button type="button" class="chip-btn" data-recipe="Strip leading zeros from SKU and archive missing items">Strip SKU leading zeros &amp; archive missing items</button>
              </div>
              <textarea id="steering-input" name="userInstruction" rows="3" aria-describedby="steering-hint"></textarea>
              <span id="steering-hint" class="field-hint">Press Ctrl+Enter (or Cmd+Enter) to apply these rules and refresh your results.</span>
            </div>
              </div>
            </details>

            <div style="display: flex; flex-wrap: wrap; gap: 0.55rem;">
              <button type="submit" class="btn btn-primary" id="btn-compile-run" style="flex: 1 1 220px;">
                <span>Check the full file</span>
                <span class="btn-sub">Re-runs all rows with your current rules</span>
              </button>
              <button type="button" class="btn" id="btn-save-profile" style="flex: 1 1 180px;">
                <span>Save Supplier Profile to Workspace</span>
                <span class="btn-sub">Reuses this column mapping next time your supplier sends a file</span>
              </button>
            </div>
          </form>
        </section>

        <section class="card" aria-labelledby="spec-inspector-heading">
          <h2 id="spec-inspector-heading" class="card-title">2. Import rules</h2>
          <p class="card-desc">Column mappings, price rules, checks, and protected fields applied to your file.</p>
          <div id="spec-badges" class="chip-list"></div>
          <details style="margin-block-start:0.65rem;">
            <summary style="cursor:pointer;font-size:0.82rem;color:var(--ink-muted);">Developer details (JSON)</summary>
            <pre id="spec-json-preview" class="code-box" tabindex="0" aria-label="Import rules JSON">{ "status": "Load a sample or upload a file to inspect its import rules." }</pre>
          </details>
        </section>
      </div>

      <!-- RIGHT PANE: Telemetry Strip, Diff Table, Quarantine Diagnostics, Variant Groups & Exports -->
      <div>
        <section class="card" aria-labelledby="telemetry-heading">
          <h2 id="telemetry-heading" class="card-title">3. Import summary</h2>
          <p class="card-desc">Compares normalized &amp; deduplicated rows against your existing catalog snapshot so unchanged items waste zero API quota and manual copy stays intact.</p>

          <div class="metrics-grid" id="metrics-strip">
            <div class="metric-box">
              <div class="metric-val" id="m-total">0</div>
              <div class="metric-title">Input Rows &amp; Engine Time</div>
              <div class="metric-why" id="m-speed">Waiting for supplier feed execution</div>
            </div>
            <div class="metric-box is-create">
              <div class="metric-val" id="m-create">0</div>
              <div class="metric-title">New items</div>
              <div class="metric-why">Net-new items ready to insert into catalog</div>
            </div>
            <div class="metric-box is-update">
              <div class="metric-val" id="m-update">0</div>
              <div class="metric-title">Updated items</div>
              <div class="metric-why" id="m-protected">0 protected manual descriptions preserved</div>
            </div>
            <div class="metric-box is-skip">
              <div class="metric-val" id="m-unchanged">0</div>
              <div class="metric-title">Unchanged (skipped)</div>
              <div class="metric-why" id="m-saved">0 redundant API updates saved</div>
            </div>
            <div class="metric-box is-archive">
              <div class="metric-val" id="m-archive">0</div>
              <div class="metric-title">Archive missing</div>
              <div class="metric-why">Existing catalog SKUs absent from supplier drop</div>
            </div>
            <div class="metric-box is-error">
              <div class="metric-val" id="m-quarantine">0</div>
              <div class="metric-title">Needs review</div>
              <div class="metric-why">Blocked bad rows with exact CSV line &amp; reason</div>
            </div>
          </div>

          ${isMonday ? "" : `<form id="audit-email" class="feedback-row" hidden>
            <input name="email" type="email" autocomplete="email" placeholder="you@company.com"
              aria-label="Email address for audit" aria-describedby="audit-help" maxlength="254" required>
            <button type="submit" class="chip-btn">Email me this import audit</button>
            <small id="audit-help">Optional. Our team will email you the summary counts. Your free preview is ready below.</small>
            <span role="status"></span>
          </form>`}

          <article id="pro-deliverables-panel" class="pro-panel" hidden aria-labelledby="pro-deliverables-heading">
            <header class="pro-panel-header">
              <span id="pro-deliverables-badge" class="badge badge-UPDATE">Export Your Clean File</span>
              <h3 id="pro-deliverables-heading">Download Clean CSV, Fix Report &amp; Ready-to-Import Files</h3>
            </header>
            <p id="pro-deliverables-context" class="pro-panel-context">
              Export this checked run with a $15 one-time Clean-Pack (10K rows), $19/mo Starter (100K rows/mo), or $39/mo Pro for automation and API access.
            </p>
            <details>
              <summary>What’s included in each plan?</summary>
              <ul class="pro-panel-list">
                <li><strong>One-Time Clean-Pack ($15 once):</strong> Export up to 10,000 rows that never expire — clean CSV, fix report, and schema JSON.</li>
                <li><strong>Starter ($19/mo):</strong> Clean up to 100,000 rows per month with the same exports for regular supplier drops.</li>
                <li><strong>Pro ($39/mo):</strong> Up to 500,000 rows/mo, scheduled recurring syncs, renamed-column alerts, and API / MCP access (<code>${escapeHtml(proInfo.mcpEndpoint)}</code>).</li>
              </ul>
            </details>
            <footer class="pro-panel-actions">
              ${proActionsHtml}
            </footer>
            ${wiseInvoiceFormHtml}
          </article>

          <div class="tabs">
            <div class="tablist-scroller" role="tablist" focusgroup="tablist nomemory" aria-label="Pipeline Output Inspection and Multi-Target Exports">
              <button type="button" role="tab" id="tab-diff" aria-selected="true" focusgroupstart>
                Upsert Diff Table (<span id="count-tab-diff">0</span>)
              </button>
              <button type="button" role="tab" id="tab-quarantine" aria-selected="false">
                Quarantined Row Errors (<span id="count-tab-quarantine">0</span>)
              </button>
              <button type="button" role="tab" id="tab-variants" aria-selected="false">
                Shopify Variant Groups (<span id="count-tab-variants">0</span>)
              </button>
              <button type="button" role="tab" id="tab-exports" aria-selected="false">
                Download CSV &amp; GraphQL Payloads
              </button>
            </div>

            <!-- TAB PANEL 1: UPSERT DIFF TABLE -->
            <div role="tabpanel" id="panel-diff" aria-labelledby="tab-diff">
              <div class="tabpanel-inner">
                <search aria-label="Filter planned upsert rows by classification or SKU">
                  <form id="diff-filter-form" class="filter-toolbar">
                    <div class="field-group" style="margin: 0; flex: 1 1 220px;">
                      <label for="filter-sku-search">Filter Planned Rows by SKU, Title, or Changed Field</label>
                      <input type="search" id="filter-sku-search" name="q" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search">
                    </div>
                    <div class="field-group" style="margin: 0; flex: 0 1 230px;">
                      <label for="filter-action-select">Show Upsert Classification Bucket</label>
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

                <div tabindex="0" role="region" aria-labelledby="diff-table-caption" class="table-wrapper">
                  <table class="data-table">
                    <caption id="diff-table-caption">Showing normalized upsert records and field-level before/after diffs (first 150 matching rows displayed for instant DOM responsiveness).</caption>
                    <thead>
                      <tr>
                        <th scope="col">Normalized SKU</th>
                        <th scope="col">Upsert Action</th>
                        <th scope="col">Title / Item Name</th>
                        <th scope="col">Cost &rarr; Retail (USD)</th>
                        <th scope="col">Stock &amp; Weight</th>
                        <th scope="col">Field-Level Diffs &amp; Protected Copy</th>
                      </tr>
                    </thead>
                    <tbody id="diff-tbody">
                      <tr>
                        <td colspan="6">
                          <div class="empty-state">
                            <strong>No results yet</strong> — Try a sample above or upload a spreadsheet to see new, updated, unchanged, and protected items.
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <!-- TAB PANEL 2: QUARANTINED ERRORS -->
            <div role="tabpanel" id="panel-quarantine" aria-labelledby="tab-quarantine" hidden="until-found">
              <div class="tabpanel-inner">
                <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.6rem; margin-block-end: 0.75rem;">
                  <p style="margin: 0; font-size: 0.82rem; color: var(--ink-muted);">
                    Quarantined rows are isolated before API mutation so negative prices, missing SKUs, or impossible dates never corrupt your live catalog.
                  </p>
                  <button type="button" class="btn" id="btn-download-quarantine-csv">
                    <span>Download Supplier Quarantine Error Report (.csv)</span>
                    <span class="btn-sub">Includes exact CSV line numbers &amp; validator messages to send back to vendor</span>
                  </button>
                </div>

                <div tabindex="0" role="region" aria-labelledby="quarantine-table-caption" class="table-wrapper">
                  <table class="data-table">
                    <caption id="quarantine-table-caption">Exact source spreadsheet line numbers and validation failures blocking unsafe rows.</caption>
                    <thead>
                      <tr>
                        <th scope="col">Source CSV Line</th>
                        <th scope="col">Normalized SKU</th>
                        <th scope="col">Failing Validator Codes &amp; Explanations</th>
                        <th scope="col">Raw Supplier Row Snapshot</th>
                      </tr>
                    </thead>
                    <tbody id="quarantine-tbody">
                      <tr>
                        <td colspan="4">
                          <div class="empty-state">
                            <strong>Zero Quarantined Rows Pending Review</strong> — Run a supplier feed to verify row-level validators; any malformed money, weight, calendar date, or missing SKU will appear here with its exact CSV line number.
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <!-- TAB PANEL 3: SHOPIFY VARIANT GROUPS -->
            <div role="tabpanel" id="panel-variants" aria-labelledby="tab-variants" hidden="until-found">
              <div class="tabpanel-inner">
                <div tabindex="0" role="region" aria-labelledby="variants-table-caption" class="table-wrapper">
                  <table class="data-table">
                    <caption id="variants-table-caption">Parent product handles automatically grouped from flat supplier rows with split Option1/Option2 matrices.</caption>
                    <thead>
                      <tr>
                        <th scope="col">Parent Shopify Handle</th>
                        <th scope="col">Cleaned Product Title</th>
                        <th scope="col">Option Axes</th>
                        <th scope="col">Grouped Variants</th>
                        <th scope="col">Aggregated Stock</th>
                        <th scope="col">Sample Variant SKUs</th>
                      </tr>
                    </thead>
                    <tbody id="variants-tbody">
                      <tr>
                        <td colspan="6">
                          <div class="empty-state">
                            <strong>No Shopify Parent-Variant Groups Active</strong> — Select <em>Shopify Products &amp; Variants</em> target mode and run a supplier feed to see flat rows grouped into multi-option parent handles.
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <!-- TAB PANEL 4: MULTI-TARGET EXPORTS -->
            <div role="tabpanel" id="panel-exports" aria-labelledby="tab-exports" hidden="until-found">
              <div class="tabpanel-inner">
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 0.65rem; margin-block-end: 1rem;">
                  <button type="button" class="btn btn-primary" id="btn-dl-shopify-csv">
                    <span>Download Official Shopify Product CSV</span>
                    <span class="btn-sub">Contiguous Handle rows with Option1/Option2, Grams &amp; .99 Variant Price</span>
                  </button>
                  <button type="button" class="btn btn-primary" id="btn-dl-shopify-jsonl">
                    <span>Download Shopify Bulk JSONL</span>
                    <span class="btn-sub">Ready for Shopify bulk product imports</span>
                  </button>
                  <button type="button" class="btn btn-primary" id="btn-dl-monday-gql">
                    <span>Download monday.com Import File</span>
                    <span class="btn-sub">Batched item updates for your board</span>
                  </button>
                  <button type="button" class="btn" id="btn-dl-clean-csv">
                    <span>Download Clean Normalized Audit CSV</span>
                    <span class="btn-sub">All deduplicated rows annotated with Upsert Action &amp; Protected Fields</span>
                  </button>
                </div>

                <h3 class="card-title" id="export-preview-title">Live Payload Preview (First Lines of Active Target Export)</h3>
                <p class="card-desc">Verify exact GraphQL mutation variables, JSONL inputs, or Shopify CSV headers before executing against production.</p>
                <pre id="export-payload-preview" class="code-box" tabindex="0" aria-labelledby="export-preview-title"># Run a pipeline first to generate target export payloads.</pre>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    ${isMonday ? "" : proofStrip}

    <!-- Modern Web Guidance: Light-dismiss modal dialog with closedby="any" + Safari fallback -->
    <dialog id="profiles-dialog" class="modal-dialog" closedby="any" aria-labelledby="profiles-dialog-title">
      <form method="dialog">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; margin-block-end: 0.75rem;">
          <div>
            <h2 id="profiles-dialog-title" style="margin: 0; font-size: 1.1rem;">Saved Profiles &amp; Monthly Usage</h2>
            <p style="margin: 0.2rem 0 0; font-size: 0.81rem; color: var(--ink-muted);">
              Saved securely for this workspace. Click outside or press Esc to close.
            </p>
          </div>
          <button type="submit" class="chip-btn">Close Profile &amp; Quota Inspector</button>
        </div>
      </form>
      <div id="entitlement-box" class="card" style="background: var(--surface-subtle); margin-block-end: 0.85rem; font-size: 0.82rem;">
        Loading workspace plan and monthly usage...
      </div>
      <h3 style="font-size: 0.9rem; margin: 0 0 0.45rem;">Saved Supplier Pipeline Profiles</h3>
      <div id="saved-profiles-list" style="display: flex; flex-direction: column; gap: 0.5rem; font-size: 0.82rem;">
        <div class="empty-state">No saved supplier profiles in this workspace yet. Save an active mapping so next week's renamed columns can be matched automatically.</div>
      </div>
    </dialog>
  `;

  const inlineScript = `
    const IS_MONDAY_EMBED = ${isMonday ? "true" : "false"};

    const state = {
      workspaceId: localStorage.getItem("clearsync_ws_id") || crypto.randomUUID(),
      isBuiltInSample: false,
      rawFeed: "",
      filename: "supplier-feed.csv",
      formatHint: "auto",
      existingSnapshot: [],
      driftedWeek2Csv: "",
      previousHeaders: [],
      currentSpec: null,
      lastRun: null,
      lastExports: null,
      lastDriftReport: null,
      mondayBoardId: "1840295100",
      mondaySdk: null,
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
            help.href = "mailto:nitin@pistacks.com?subject=ClearSync%20Pro%20checkout%20" + checkoutId;
            help.hidden = false;
            const status = document.getElementById("purchase-status");
            const claim = async remaining => {
              status.textContent = "Checking for Clean-Pack or Starter…";
              try {
                const response = await fetch("/api/v1/billing/claim", {
                  method:"POST", headers:{"Content-Type":"application/json","X-Workspace-Id":state.workspaceId},
                  body:JSON.stringify({ checkoutId })
                });
                const result = await response.json();
                if (result.plan) {
                  status.textContent = (result.plan === "starter" ? "Starter" : "Clean-Pack") + " is ready. Choose your file to export it.";
                  window.history.replaceState(null, "", "/");
                  return;
                }
                if (remaining && result.plan === null) return setTimeout(() => claim(remaining - 1), 2000);
              } catch {}
              status.textContent = "If you bought Clean-Pack or Starter, refresh to check again.";
            };
            claim(4);
          }
          const licensePanel = document.getElementById("license-panel");
          if (licensePanel) {
            banner?.after?.(licensePanel);
            licensePanel.hidden = false;
            licensePanel.open = true;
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
                source: "workbench-wise-form",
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

    // Accessible Tabs (Modern Web Guidance: aria-selected + focusgroupstart + hidden="until-found" + beforematch)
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

    // Light-dismiss dialog + mandatory Safari fallback for browsers without native closedBy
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

    // Recipe chips append or set steering instruction cleanly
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

    // IME-safe Ctrl+Enter / Cmd+Enter submit on steering textarea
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
        for (let i = 2; i < Math.min(n,10)+2; i++) {
          const item = document.createElement("li");
          item.textContent = errors.has(i) ? "Quarantined — " + errors.get(i) : lines.has(i) ? "Clean — " + lines.get(i) : "Skipped";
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
      } finally { drop.disabled = false; }
    }
    drop.onclick = () => picker.click();
    picker.onchange = () => { checkCsv(picker.files[0]); picker.value = ""; };
    drop.ondragover = event => { event.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = event => { event.preventDefault(); drop.classList.remove("over"); checkCsv(event.dataTransfer.files[0]); };

    // File upload (.csv, .tsv, .json, .jsonl, .xlsx)
    document.getElementById("file-upload").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      state.isBuiltInSample = false;
      state.driftedWeek2Csv = "";
      state.filename = file.name;
      state.existingSnapshot = [];
      state.lastDriftReport = null;
      driftBanner.hidden = true;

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
    });

    async function loadPreset(presetId, compileOnly = false) {
      try {
        setStatus("Loading realistic 500+ row dirty supplier dataset and existing target snapshot...");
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
        setStatus("Failed to load preset dataset: " + (err instanceof Error ? err.message : String(err)), true);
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
          setStatus("No supplier feed rows entered yet — load a 500+ row dirty preset above or paste/upload a spreadsheet first.", true);
          return;
        }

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
            throw new Error(compileData.error || "Pipeline compilation failed");
          }
          state.currentSpec = compileData.spec;
          state.previousHeaders = compileData.headers || [];
        }

        renderSpecInspector(state.currentSpec);
        if (compileOnly) return;

        setStatus("Checking rows against your current products…");
        const internal = new URLSearchParams(location.search).get("internal") === "1";
        const runRes = await fetch("/api/v1/run-pipeline", {
          method: "POST",
          headers: {
            ...(internal && { "X-PiStack-Internal": "1" }),
            "Content-Type": "application/json",
            "X-Workspace-Id": state.workspaceId,
          },
          body: JSON.stringify({
            rawInput: payloadText,
            isSample,
            formatHint: state.formatHint,
            filename: state.filename,
            spec: state.currentSpec,
            existingSnapshot: state.existingSnapshot,
            mondayBoardId: state.mondayBoardId,
          }),
        });
        const runData = await runRes.json();
        if (!runRes.ok) {
          throw new Error(runData.error || "Could not check this file");
        }

        state.lastRun = runData.result;
        state.lastExports = runData.exports;
        renderRunResults(runData.result, runData.exports);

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
        setStatus("Pipeline execution error: " + (err instanceof Error ? err.message : String(err)), true);
      } finally {
        btn.disabled = false;
      }
    }

    async function simulateDriftAndHeal() {
      if (!state.currentSpec || !state.driftedWeek2Csv) {
        // Prepare the drift baseline without running or counting a second sample.
        await loadPreset("european-apparel-shopify", true);
      }
      if (!state.currentSpec || !state.driftedWeek2Csv) return;

      try {
        setStatus("Simulating Week-2 supplier CSV header drift and running Self-Healing Schema Remapper...");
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
        if (!healRes.ok) throw new Error(report.error || "Drift healing failed");

        state.currentSpec = report.healedSpec;
        state.lastDriftReport = report;
        state.previousHeaders = report.unchangedHeaders.concat(report.addedHeaders);

        const remapHtml = report.remappedColumns
          .map(
            (r) =>
              "<li><code>" + escapeClientHtml(r.oldHeader) + "</code> &rarr; <code>" +
              escapeClientHtml(r.newHeader) + "</code> (<strong>" + Math.round(r.confidence * 100) +
              "% confidence</strong> — " + escapeClientHtml(r.reason) + ")</li>"
          )
          .join("");

        const ignoredInfo = report.addedIgnoredColumns.length
          ? "<div>Safely ignored newly added unmapped vendor column(s): <code>" +
            escapeClientHtml(report.addedIgnoredColumns.join(", ")) + "</code></div>"
          : "";

        driftBanner.innerHTML =
          "<strong>Self-Healing Schema Drift Succeeded — Verified " +
          (report.sampleVerification.verifiedZeroUnexpectedQuarantines ? "0 Unexpected Schema Quarantines" : "Sample Rows") +
          " on " + report.sampleVerification.testedRows + " Sample Rows:</strong>" +
          "<ul style='margin: 0.35rem 0;'>" + remapHtml + "</ul>" + ignoredInfo;
        driftBanner.hidden = false;

        await compileAndRunPipeline({ recompile: false });
      } catch (err) {
        setStatus("Drift healing error: " + (err instanceof Error ? err.message : String(err)), true);
      }
    }

    function renderSpecInspector(spec) {
      if (!spec) return;
      const modeLabel = spec.compiledBy === "workers_ai" ? "Smart mapping" : "Standard rules";
      specBadges.innerHTML = [
        '<span class="badge badge-UPDATE">Mode: ' + escapeClientHtml(modeLabel) + "</span>",
        '<span class="badge badge-CREATE">Duplicates: ' + escapeClientHtml(labelDedupStrategy(spec.dedupStrategy)) + "</span>",
        '<span class="badge badge-protected">Protected: ' +
          escapeClientHtml(spec.upsertPolicy.protectedFields.join(", ") || "none") + "</span>",
        '<span class="badge badge-UNCHANGED">Filters: ' + spec.rowFilters.length + "</span>",
      ].join("");
      specJsonPreview.textContent = JSON.stringify(spec, null, 2);
    }

    function renderRunResults(result, exportsBundle) {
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

      document.getElementById("count-tab-diff").textContent = String(result.plannedRows.length);
      document.getElementById("count-tab-quarantine").textContent = String(result.quarantinedRows.length);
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
          ") after matching renamed supplier headers. Export your clean CSV and fix report with a $15 one-time Clean-Pack, $19/mo Starter, or $39/mo Pro for automated alerts.";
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
          "Renamed vendor headers were mapped cleanly before import. Export now with a $15 one-time Clean-Pack, $19/mo Starter, or upgrade to $39/mo Pro for scheduled checks and alerts.";
      } else {
        badge.className = "badge badge-UPDATE";
        badge.textContent = "Export Your Clean File";
        heading.textContent =
          "Checked " +
          s.totalInputRows.toLocaleString() +
          " Rows in " +
          s.durationMs +
          " ms — Ready to Export";
        contextEl.textContent =
          "Saved " +
          s.apiCallsSavedCount.toLocaleString() +
          " redundant updates in this run. Download your clean files with a $15 one-time Clean-Pack (10K rows), $19/mo Starter, or $39/mo Pro for recurring syncs and API access.";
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
          '<tr><td colspan="6"><div class="empty-state"><strong>No Planned Rows Match Your Current Filter</strong> — Clear the SKU search query or switch the classification dropdown back to All Classifications to inspect the remaining ' +
          state.lastRun.plannedRows.length + ' normalized rows.</div></td></tr>';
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
                : '<span style="font-size:0.75rem;color:var(--ink-muted);">Identical to catalog snapshot — API mutation skipped</span>';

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
          '<tr><td colspan="4"><div class="empty-state"><strong>Zero Quarantined Supplier Rows</strong> — Every parsed row satisfied required primary keys, positive money bounds, integer quantities, and ISO date validators, so your entire feed is safe to upsert.</div></td></tr>';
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
            '<td data-col-label="Normalized SKU">' + escapeClientHtml(q.normalizedKey || "(missing SKU)") + "</td>" +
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
          '<tr><td colspan="6"><div class="empty-state"><strong>No Shopify Variant Groups in Current Mode</strong> — Switch Target Upsert Schema to <em>Shopify Products &amp; Variants</em> and run a feed to group sibling color/size SKUs under unified parent handles.</div></td></tr>';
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
        setStatus("Run a supplier feed first so ClearSync can compile and verify the export payload.", true);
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
          "Export downloaded (" + filename + "). Need more rows? Grab a $15 one-time Clean-Pack (10K rows), $19/mo Starter, or $39/mo Pro for scheduled checks and alerts.";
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
    document.getElementById("btn-download-quarantine-csv").addEventListener("click", () => {
      triggerDownload("clearsync-quarantine-errors.csv", state.lastExports?.quarantineCsv);
    });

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
        setStatus("Compile a supplier feed first before saving a reusable workspace profile.", true);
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

    // Embedded monday.com Board View SDK wiring (/monday-view)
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
                  " — GraphQL batch mutations will target this board directly.";
              }
            });
          }
        } catch {
          sdkStatusEl.textContent =
            "Standalone Preview Mode (opened outside monday.com iframe) — compiles real monday.com API v2 GraphQL upsert batches ready to inspect or run.";
        }
      })();

      if (pushBtn) {
        pushBtn.addEventListener("click", async () => {
          if (!state.lastExports || !state.lastExports.mondayBatches) {
            setStatus("Load or upload a vendor drop first so ClearSync can plan your CREATE and UPDATE batches.", true);
            return;
          }
          const batches = state.lastExports.mondayBatches;
          if (window.parent !== window && state.mondaySdk) {
            setStatus("Executing " + batches.length + " GraphQL upsert batch(es) via monday.api()...");
            let completed = 0;
            for (const b of batches) {
              await state.mondaySdk.api(b.query, { variables: b.variables });
              completed += b.operationCount;
            }
            setStatus("Completed monday.com board sync: " + completed + " items upserted, " + state.lastRun.summary.unchangedCount + " unchanged items skipped.");
          } else {
            selectTab(document.getElementById("tab-exports"), false);
            setStatus(
              "Standalone sandbox preview: prepared " + batches.length +
              " GraphQL batch queries (" + state.lastExports.mondayTotalMutations +
              " mutations, skipping " + state.lastRun.summary.unchangedCount +
              " unchanged items). Embed /monday-view inside a monday.com Board View to execute via monday.api()."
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
      "Clean messy supplier CSV, TSV, JSON, and Excel files before importing into Shopify or monday.com. Flag bad rows, protect manual descriptions, and handle renamed vendor columns.",
    activePath: isMonday ? "/monday-view" : "/",
    bodyHtml,
    inlineScript,
    skipBeacon: options?.skipBeacon,
    checkoutCanceled: options?.checkoutCanceled,
  });
}
