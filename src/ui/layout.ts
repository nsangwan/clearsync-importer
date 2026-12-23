import { feedbackStyles, privacyNotice } from "./feedback";
import { CLEARSYNC_BASE_URL, SUPPORT_EMAIL } from "./marketplace";

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface PageLayoutOptions {
  title: string;
  description: string;
  activePath: string;
  embeddedMode?: boolean;
  bodyHtml: string;
  inlineScript?: string;
  skipBeacon?: boolean;
  checkoutCanceled?: boolean;
}

export function renderPageLayout(opts: PageLayoutOptions): string {
  const navItems = [
    { href: "/", label: "Clean CSV" },
    { href: "/pricing", label: "Pricing" },
    { href: "/how-to-use", label: "API docs" },
    { href: "/support", label: "Help" },
  ];

  const navHtml = opts.embeddedMode
    ? ""
    : `<header class="topbar">
        <div class="topbar-inner">
          <a href="/" class="brand" aria-label="ClearSync Home — CSV cleaner">
            <span class="brand-mark" aria-hidden="true">CS</span>
            <span class="brand-copy">
              <strong>ClearSync</strong>
              <span class="brand-tag">Supplier imports for Shopify &amp; monday.com</span>
            </span>
          </a>
          <nav class="topnav" aria-label="ClearSync Workspace Sections">
            ${navItems
              .map(
                (item) =>
                  `<a href="${item.href}" class="nav-link${opts.activePath === item.href ? " is-active" : ""}"${
                    opts.activePath === item.href ? ' aria-current="page"' : ""
                  }>${escapeHtml(item.label)}</a>`
              )
              .join("")}
          </nav>
        </div>
      </header>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(opts.title)}</title>
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <meta name="description" content="${escapeHtml(opts.description)}">
  <link rel="canonical" href="${CLEARSYNC_BASE_URL}${escapeHtml(opts.activePath)}">
  <style>
    :root {
      color-scheme: light;
      --bg: #f6f7f9;
      --surface: #ffffff;
      --surface-subtle: #f0f2f5;
      --ink: #0f172a;
      --ink-muted: #475569;
      --border: #cbd5e1;
      --border-strong: #64748b;
      --accent: #0f52ba;
      --accent-hover: #0a3d8f;
      --accent-soft: #e8f0fe;
      --create-bg: #ecfdf5;
      --create-ink: #065f46;
      --create-border: #6ee7b7;
      --update-bg: #eff6ff;
      --update-ink: #1e40af;
      --update-border: #93c5fd;
      --skip-bg: #f1f5f9;
      --skip-ink: #334155;
      --skip-border: #cbd5e1;
      --archive-bg: #fffbeb;
      --archive-ink: #92400e;
      --archive-border: #fcd34d;
      --error-bg: #fef2f2;
      --error-ink: #991b1b;
      --error-border: #fca5a5;
      --radius: 10px;
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: var(--font-sans);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
      font-variant-numeric: tabular-nums;
    }

    :focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }

    .visually-hidden {
      position: absolute;
      clip-path: inset(50%);
      overflow: hidden;
      width: 1px;
      height: 1px;
      margin: -1px;
      padding: 0;
      border: 0;
      white-space: nowrap;
    }

    .topbar {
      background: var(--surface);
      border-block-end: 1px solid var(--border);
      position: sticky;
      inset-block-start: 0;
      z-index: 30;
    }

    @media (max-width: 767px) {
      .topbar { position: static; }
    }

    .topbar-inner {
      max-inline-size: 1520px;
      margin-inline: auto;
      padding: 0.7rem 1.25rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem 1.25rem;
    }

    .brand {
      display: inline-flex;
      align-items: center;
      gap: 0.65rem;
      text-decoration: none;
      color: var(--ink);
    }

    .brand-mark {
      inline-size: 2.15rem;
      block-size: 2.15rem;
      border-radius: 8px;
      background: var(--ink);
      color: #ffffff;
      font-weight: 700;
      font-size: 0.88rem;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      letter-spacing: 0.04em;
    }

    .brand-copy {
      display: flex;
      flex-direction: column;
      line-height: 1.2;
    }

    .brand-copy strong {
      font-size: 1.02rem;
      letter-spacing: -0.01em;
    }

    .brand-tag {
      font-size: 0.75rem;
      color: var(--ink-muted);
    }

    .topnav {
      display: flex;
      flex-wrap: wrap;
      gap: 0.35rem;
    }

    .nav-link {
      text-decoration: none;
      color: var(--ink-muted);
      font-size: 0.83rem;
      font-weight: 500;
      padding: 0.42rem 0.68rem;
      border-radius: 7px;
      border: 1px solid transparent;
    }

    .nav-link:hover {
      background: var(--surface-subtle);
      color: var(--ink);
    }

    .nav-link.is-active {
      background: var(--accent-soft);
      color: var(--accent);
      border-color: #bfdbfe;
      font-weight: 600;
    }

    .shell {
      max-inline-size: 1520px;
      margin-inline: auto;
      padding: 1rem 1.25rem 2.5rem;
    }

    .preset-banner {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 0.9rem 1rem;
      margin-block-end: 1rem;
      display: grid;
      grid-template-columns: 1fr;
      gap: 0.85rem;
    }

    @media (min-width: 1080px) {
      .preset-banner {
        grid-template-columns: 1.2fr 2fr;
        align-items: center;
      }
    }

    .preset-intro h1 {
      margin: 0 0 0.2rem;
      font-size: 1.15rem;
      letter-spacing: -0.015em;
    }

    .preset-intro p {
      margin: 0;
      font-size: 0.84rem;
      color: var(--ink-muted);
    }

    .preset-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.55rem;
      justify-content: flex-start;
    }

    @media (min-width: 1080px) {
      .preset-actions {
        justify-content: flex-end;
      }
    }

    .btn {
      font: inherit;
      font-size: 0.84rem;
      font-weight: 600;
      min-block-size: 44px;
      padding: 0.55rem 0.9rem;
      border-radius: 8px;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--ink);
      text-decoration: none;
      cursor: pointer;
      display: inline-flex;
      flex-direction: column;
      align-items: flex-start;
      justify-content: center;
      text-align: left;
      line-height: 1.25;
      transition: background 0.12s ease, border-color 0.12s ease;
    }

    .btn:hover:not(:disabled) {
      background: var(--surface-subtle);
    }

    .btn:disabled {
      opacity: 0.58;
      cursor: not-allowed;
    }

    .btn-sub {
      font-size: 0.72rem;
      font-weight: 400;
      color: var(--ink-muted);
      margin-block-start: 0.12rem;
    }

    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }

    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }

    .btn-primary .btn-sub {
      color: #dbeafe;
    }

    .btn-drift {
      background: #fffbeb;
      border-color: #d97706;
      color: #78350f;
    }

    .btn-drift:hover:not(:disabled) {
      background: #fef3c7;
    }

    .btn-drift .btn-sub {
      color: #92400e;
    }

    .workbench-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 1rem;
      align-items: start;
    }

    @media (min-width: 1120px) {
      .workbench-grid {
        grid-template-columns: minmax(390px, 440px) minmax(0, 1fr);
      }
    }

    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1rem;
    }

    .card + .card {
      margin-block-start: 0.85rem;
    }

    .card-title {
      margin: 0 0 0.25rem;
      font-size: 0.96rem;
      font-weight: 700;
    }

    .card-desc {
      margin: 0 0 0.8rem;
      font-size: 0.81rem;
      color: var(--ink-muted);
    }

    .field-group {
      display: flex;
      flex-direction: column;
      gap: 0.28rem;
      margin-block-end: 0.9rem;
    }

    .field-group label, .fieldset-legend {
      font-size: 0.83rem;
      font-weight: 600;
      color: var(--ink);
    }

    .field-hint {
      font-size: 0.76rem;
      color: var(--ink-muted);
    }

    input[type="text"],
    input[type="search"],
    select,
    textarea {
      font: inherit;
      font-size: max(1rem, 0.9rem);
      padding: 0.58rem 0.72rem;
      min-block-size: 44px;
      border: 1px solid #64748b;
      border-radius: 8px;
      background: var(--surface);
      color: var(--ink);
      inline-size: 100%;
    }

    textarea {
      font-family: var(--font-mono);
      font-size: 0.8rem;
      line-height: 1.45;
      resize: vertical;
    }

    fieldset.platform-radios {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.65rem 0.75rem;
      margin: 0 0 0.9rem;
    }

    .radio-option {
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
      padding-block: 0.3rem;
    }

    .radio-option input[type="radio"] {
      margin-block-start: 0.22rem;
      accent-color: var(--accent);
      inline-size: 1.05rem;
      block-size: 1.05rem;
      flex: none;
    }

    .chip-list {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
      margin-block-end: 0.75rem;
    }

    .chip-btn {
      font: inherit;
      font-size: 0.75rem;
      padding: 0.35rem 0.6rem;
      min-block-size: 36px;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: var(--surface-subtle);
      color: var(--ink);
      cursor: pointer;
    }

    .chip-btn:hover {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--accent);
    }

    .metrics-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(155px, 1fr));
      gap: 0.6rem;
      margin-block-end: 0.85rem;
    }

    .metric-box {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.65rem 0.75rem;
      background: var(--surface);
    }

    .metric-box.is-create { background: var(--create-bg); border-color: var(--create-border); color: var(--create-ink); }
    .metric-box.is-update { background: var(--update-bg); border-color: var(--update-border); color: var(--update-ink); }
    .metric-box.is-skip { background: var(--skip-bg); border-color: var(--skip-border); color: var(--skip-ink); }
    .metric-box.is-archive { background: var(--archive-bg); border-color: var(--archive-border); color: var(--archive-ink); }
    .metric-box.is-error { background: var(--error-bg); border-color: var(--error-border); color: var(--error-ink); }

    .metric-val {
      font-size: 1.35rem;
      font-weight: 800;
      line-height: 1.15;
      font-variant-numeric: tabular-nums;
    }

    .metric-title {
      font-size: 0.76rem;
      font-weight: 700;
      margin-block-start: 0.15rem;
    }

    .metric-why {
      font-size: 0.7rem;
      opacity: 0.88;
      margin-block-start: 0.12rem;
    }

    .drift-alert {
      background: #ecfdf5;
      border: 1px solid #34d399;
      color: #064e3b;
      border-radius: 8px;
      padding: 0.75rem 0.9rem;
      margin-block-end: 0.85rem;
      font-size: 0.82rem;
    }

    .pro-panel {
      container-type: inline-size;
      background: var(--update-bg);
      border: 1px solid var(--update-border);
      border-inline-start: 4px solid var(--accent);
      border-radius: 9px;
      padding: 0.9rem 1rem;
      margin-block-end: 0.95rem;
      display: grid;
      gap: 0.65rem;
    }

    .pro-panel[hidden] { display: none; }
    .pro-panel summary { cursor: pointer; }

    .pro-panel.is-quarantine {
      background: var(--archive-bg);
      border-color: var(--archive-border);
      border-inline-start-color: #d97706;
    }

    .pro-panel.is-drift {
      background: var(--create-bg);
      border-color: var(--create-border);
      border-inline-start-color: #059669;
    }

    .pro-panel-header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.45rem 0.65rem;
    }

    .pro-panel-header h3 {
      margin: 0;
      font-size: 0.94rem;
      font-weight: 700;
      color: var(--ink);
    }

    .pro-panel-context {
      margin: 0;
      font-size: 0.82rem;
      color: var(--ink);
    }

    .pro-panel-list {
      margin: 0;
      padding-inline-start: 1.2rem;
      font-size: 0.8rem;
      color: var(--ink);
      display: grid;
      gap: 0.28rem;
    }

    .pro-panel-list code {
      background: rgba(15, 23, 42, 0.08);
      padding: 0.1rem 0.32rem;
      border-radius: 4px;
      font-family: var(--font-mono);
      font-size: 0.76rem;
    }

    .pro-panel-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      align-items: center;
    }

    @container (width >= 640px) {
      .pro-panel-actions > .btn {
        flex: 0 1 auto;
      }
    }

    .proof-strip, .feedback-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: .65rem 1.15rem;
      margin-block: 1rem;
      color: var(--ink-muted);
      font-size: .85rem;
    }
    .proof-strip {
      border-top: 1px solid #dbe3ed;
      padding-top: 1rem;
    }
    .feedback-row[hidden] { display: none; }
    .feedback-row input {
      min-width: 0;
      max-width: 100%;
      padding: .6rem;
      border: 1px solid #94a3b8;
      border-radius: .5rem;
      font: inherit;
    }
    .feedback-row small { flex-basis: 100%; font-size: .8rem; }

    .checkout-success-banner {
      background: var(--create-bg);
      border: 1px solid var(--create-border);
      border-inline-start: 4px solid #059669;
      color: var(--create-ink);
      border-radius: 9px;
      padding: 0.85rem 1rem;
      margin-block-end: 0.9rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      font-size: 0.85rem;
    }

    .checkout-success-banner[hidden] {
      display: none;
    }

    .checkout-success-banner h2 {
      margin: 0 0 0.2rem;
      font-size: 0.95rem;
      font-weight: 700;
      color: var(--create-ink);
    }

    .checkout-success-banner p {
      margin: 0;
      color: var(--ink);
    }

    .wise-invoice-wrap {
      border-block-start: 1px solid var(--border);
      padding-block-start: 0.85rem;
      margin-block-start: 0.25rem;
    }

    .wise-invoice-wrap[hidden] {
      display: none;
    }

    .wise-invoice-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 0.6rem;
      margin-block: 0.6rem;
    }

    .wise-invoice-grid .field-group {
      margin-block-end: 0;
    }

    .wise-invoice-status {
      font-size: 0.82rem;
      margin-block-start: 0.55rem;
      color: var(--ink);
    }

    .wise-invoice-status.is-error {
      color: var(--error-ink);
    }

    .wise-invoice-status.is-success {
      color: var(--create-ink);
    }

    .hp-field {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    .status-banner {
      background: var(--surface-subtle);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0.6rem 0.85rem;
      margin-block-end: 0.85rem;
      font-size: 0.82rem;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .status-banner.is-alert {
      background: var(--error-bg);
      border-color: var(--error-border);
      color: var(--error-ink);
    }

    /* Modern Web Guidance: Accessible Tabs with ::after underline (forced-colors safe) */
    .tablist-scroller {
      display: flex;
      overflow-x: auto;
      border-block-end: 1px solid var(--border);
      gap: 0.25rem;
      scroll-snap-type: inline proximity;
    }

    .tablist-scroller [role="tab"] {
      flex: none;
      scroll-snap-align: start;
      position: relative;
      font: inherit;
      font-size: 0.83rem;
      font-weight: 600;
      background: transparent;
      border: 0;
      padding: 0.68rem 0.85rem;
      min-block-size: 44px;
      color: var(--ink-muted);
      cursor: pointer;
    }

    .tablist-scroller [role="tab"][aria-selected="true"] {
      color: var(--accent);
    }

    .tablist-scroller [role="tab"][aria-selected="true"]::after {
      content: "";
      position: absolute;
      inset: auto 0 0;
      border-block-end: 3px solid var(--accent);
    }

    .tabpanel-inner {
      padding-block-start: 0.9rem;
    }

    /* Modern Web Guidance: Responsive Data Table with sticky headers & @container */
    .table-wrapper {
      overflow: auto;
      max-inline-size: 100%;
      max-block-size: min(560px, 72vh);
      container-type: inline-size;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
    }

    table.data-table {
      inline-size: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 0.81rem;
    }

    table.data-table caption {
      text-align: left;
      padding: 0.55rem 0.75rem;
      font-size: 0.78rem;
      font-weight: 600;
      color: var(--ink-muted);
      background: var(--surface-subtle);
      border-block-end: 1px solid var(--border);
    }

    table.data-table thead {
      position: sticky;
      inset-block-start: 0;
      z-index: 2;
    }

    table.data-table thead th {
      background: #f8fafc;
      color: var(--ink);
      font-weight: 700;
      text-align: left;
      padding: 0.58rem 0.7rem;
      border-block-end: 1px solid var(--border);
      white-space: nowrap;
    }

    table.data-table tbody th,
    table.data-table tbody td {
      padding: 0.52rem 0.7rem;
      border-block-end: 1px solid #e2e8f0;
      vertical-align: top;
      text-align: left;
    }

    table.data-table tbody th {
      position: sticky;
      inset-inline-start: 0;
      z-index: 1;
      background: var(--surface);
      font-family: var(--font-mono);
      font-size: 0.78rem;
      white-space: nowrap;
    }

    @container (width < 600px) {
      table.data-table,
      table.data-table thead,
      table.data-table tbody,
      table.data-table tr,
      table.data-table th,
      table.data-table td {
        display: block;
      }
      table.data-table thead {
        display: none;
      }
      table.data-table tr {
        margin: 0.65rem;
        border: 1px solid var(--border);
        border-radius: 8px;
      }
      table.data-table tbody th {
        position: static;
        background: var(--surface-subtle);
      }
      table.data-table td::before {
        content: attr(data-col-label) ": ";
        font-weight: 700;
        color: var(--ink-muted);
      }
    }

    .badge {
      display: inline-block;
      padding: 0.16rem 0.46rem;
      border-radius: 6px;
      font-size: 0.72rem;
      font-weight: 700;
      letter-spacing: 0.02em;
      white-space: nowrap;
    }

    .doc-prose .badge { white-space: normal; }

    .badge-CREATE { background: var(--create-bg); color: var(--create-ink); border: 1px solid var(--create-border); }
    .badge-UPDATE { background: var(--update-bg); color: var(--update-ink); border: 1px solid var(--update-border); }
    .badge-UNCHANGED { background: var(--skip-bg); color: var(--skip-ink); border: 1px solid var(--skip-border); }
    .badge-ARCHIVE_MISSING { background: var(--archive-bg); color: var(--archive-ink); border: 1px solid var(--archive-border); }
    .badge-QUARANTINED_ERROR { background: var(--error-bg); color: var(--error-ink); border: 1px solid var(--error-border); }
    .badge-protected { background: #fae8ff; color: #701a75; border: 1px solid #e879f9; }

    .diff-item {
      font-family: var(--font-mono);
      font-size: 0.75rem;
      margin-block-end: 0.2rem;
    }

    .diff-before {
      color: #991b1b;
      text-decoration: line-through;
    }

    .diff-after {
      color: #065f46;
      font-weight: 600;
    }

    .code-box {
      background: #0f172a;
      color: #e2e8f0;
      font-family: var(--font-mono);
      font-size: 0.78rem;
      padding: 0.85rem;
      border-radius: 8px;
      overflow-x: auto;
      max-block-size: 420px;
      margin: 0.5rem 0 0;
      white-space: pre;
    }

    .filter-toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 0.55rem;
      align-items: flex-end;
      margin-block-end: 0.75rem;
    }

    .empty-state {
      border: 1px dashed var(--border-strong);
      border-radius: 8px;
      padding: 1.25rem;
      background: var(--surface-subtle);
      color: var(--ink);
      font-size: 0.85rem;
    }

    dialog.modal-dialog {
      border: 1px solid var(--border-strong);
      border-radius: 12px;
      padding: 1.25rem;
      max-inline-size: 680px;
      inline-size: calc(100% - 2rem);
      background: var(--surface);
      color: var(--ink);
    }

    dialog.modal-dialog::backdrop {
      background-color: rgba(15, 23, 42, 0.52);
      backdrop-filter: blur(2px);
    }

    .doc-prose {
      max-inline-size: 920px;
      margin-inline: auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 1.75rem 2rem;
    }

    .doc-prose h1 { margin-top: 0; font-size: 1.65rem; }
    .doc-prose h2 { margin-top: 1.6rem; font-size: 1.2rem; border-block-end: 1px solid var(--border); padding-block-end: 0.35rem; }
    .doc-prose code { background: var(--surface-subtle); padding: 0.12rem 0.35rem; border-radius: 4px; font-family: var(--font-mono); font-size: 0.86em; }
    .doc-prose pre { background: #0f172a; color: #f8fafc; padding: 1rem; border-radius: 8px; overflow-x: auto; }
    .doc-prose pre code { background: transparent; padding: 0; color: inherit; }

    ${feedbackStyles}
    .site-footer {
      max-inline-size: 1520px;
      margin-inline: auto;
      padding: 1.25rem;
      border-block-start: 1px solid var(--border);
      font-size: 0.79rem;
      color: var(--ink-muted);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.75rem;
    }

    .site-footer a {
      color: var(--accent);
      text-decoration: none;
      margin-inline-end: 0.9rem;
    }
    .entry-plans { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr)); gap:20px; font-variant-numeric:tabular-nums }
    .entry-plans section { min-width:0; display:flex; flex-direction:column; align-items:flex-start; padding:22px; border:1px solid var(--border); border-radius:14px; background:white }
    .entry-plans section h2 { margin:0; font-size:1.18rem }
    .entry-plans section p { flex:1; margin:.6rem 0 1rem; color:var(--ink-muted) }
    .entry-plans .price-feedback { margin-top:14px }
    .price-feedback > button.btn { background:none; border:none; padding:0; min-height:0; min-block-size:0; color:var(--accent); font-weight:500; text-decoration:underline; text-underline-offset:3px }
    .preset-banner { padding:clamp(18px,4vw,58px); gap:28px; border-radius:16px; grid-template-columns:1fr }
    .preset-intro h1 { font-size:2.5rem; line-height:1.1; letter-spacing:-.035em; max-width:19ch; text-wrap:balance }
    .preset-intro p { font-size:1rem; margin:14px 0 20px; max-width:50ch }
    .preset-actions { justify-content:start }
    .drop-zone { width:100%; display:grid; gap:10px; justify-items:center; align-content:center; background:#f3f7ff; color:var(--accent); font:inherit; border:2px dashed #829dd7; border-radius:14px; min-height:220px; padding:20px; cursor:pointer }
    .drop-zone:hover,.drop-zone.over { background:#e5efff; border-color:var(--accent) }
    .drop-zone strong { font-size:1.2rem }
    .drop-zone small { color:var(--ink-muted) }
    #csv-preview:not(:empty) { background:white; padding:20px; border-radius:12px; margin-bottom:1rem; overflow-wrap:anywhere }
    #csv-preview li { margin:.25rem 0; font-variant-numeric:tabular-nums }
    #csv-preview button { margin:5px }
    #exit-question { background:#eef6ff; padding:18px; margin:0 auto 16px; max-width:1060px; border-radius:12px }
    @media(min-width:880px) { .preset-banner {grid-template-columns:1fr 1fr} }
    @media(max-width:650px) {
      .brand-tag {display:none}
      .topbar-inner {padding:10px 16px; gap:6px}
      .shell {padding:12px}
      .preset-intro h1 {font-size:1.85rem}
      .preset-banner {gap:16px}
      .drop-zone {min-height:170px}
      .nav-link {padding:6px}
    }
  </style>
</head>
<body>
  ${navHtml}
  <main class="shell">
    ${opts.checkoutCanceled ? `
    <section id="exit-question" class="feedback-row" aria-label="Checkout feedback">
      <strong>Checkout canceled. What stopped you?</strong>
      <button class="chip-btn">Too expensive</button>
      <button class="chip-btn">Need one-time pack</button>
      <button class="chip-btn">Missing format</button>
      <span role="status"></span>
    </section>
    <script type="module">
      const question = document.getElementById("exit-question");
      question.addEventListener("click", async event => {
        const choice = event.target.closest("button");
        if (!choice || choice.disabled) return;
        const buttons = question.querySelectorAll("button");
        const status = question.querySelector("[role=status]");
        buttons.forEach(button => button.disabled = true);
        try {
          const response = await fetch("/api/price-feedback", {
            method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason: choice.textContent })
          });
          if (!response.ok) throw new Error();
          question.querySelector("strong").hidden = true;
          buttons.forEach(button => button.remove());
          status.textContent = "Thanks for the feedback.";
        } catch {
          status.textContent = "Couldn’t send feedback. Try again.";
          buttons.forEach(button => button.disabled = false);
        }
      });
    </script>` : ""}
    ${opts.bodyHtml}
  </main>
  <footer class="site-footer">
    <div style="flex-basis:100%">${privacyNotice}</div>
    <div>
      <strong>ClearSync</strong> checks supplier files before import.
    </div>
    <div>
      <a href="/monday-pricing">monday.com Pricing</a>
      <a href="/pricing">Dual Platform Pricing</a>
      <a href="/demo-video">3-Step Demo Video</a>
      <a href="/how-to-use">How ClearSync Works &amp; API Reference</a>
      <a href="/shopify-guide">Shopify Variant &amp; Bulk Import Guide</a>
      <a href="/privacy">Privacy &amp; Data Protection Policy</a>
      <a href="/terms">Terms &amp; Plan Quotas</a>
      <a href="/support">Quarantine Troubleshooting &amp; Support</a>
      <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>
      ${!opts.embeddedMode && opts.activePath !== "/monday-pricing" ? '<a href="https://hub.pistacks.com">by PiStack</a>' : ""}
    </div>
  </footer>
  ${opts.inlineScript ? `<script type="module">\n${opts.inlineScript}\n</script>` : ""}
  ${opts.skipBeacon ? "" : '<script defer src="https://ops.pistacks.com/beacon.js" data-app="clearsync-importer"></script>'}
</body>
</html>`;
}
