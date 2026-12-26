import type {
  DriftHealReport,
  PipelineRunResult,
  PipelineSpec,
  WorkspaceAuditEntry,
} from "../types";

export interface SignOffReportOptions {
  workspaceId: string;
  filename: string;
  activeSheet?: string;
  revision: number;
  spec: PipelineSpec;
  result: PipelineRunResult;
  driftReport?: DriftHealReport | null;
  auditLog?: WorkspaceAuditEntry[];
  generatedAt?: string;
}

function esc(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates a standalone, printable Pre-Import Sign-Off Report (.html).
 * Zero scripts, zero external resources, strict offline + HTTP CSP (`default-src 'none'`).
 */
export function buildPreImportSignOffHtml(opts: SignOffReportOptions): string {
  const { result, spec, driftReport, auditLog = [] } = opts;
  const s = result.summary;
  const generatedAt = opts.generatedAt ?? new Date().toISOString();
  const platformLabel =
    result.targetPlatform === "shopify"
      ? "Shopify Products & Variants"
      : "monday.com Ops & Inventory Board";
  const actionableCount = s.createCount + s.updateCount;
  const verdictClass =
    s.quarantinedErrorCount > 0
      ? "blocked"
      : result.plannedRows.length === 0
        ? "blocked"
        : actionableCount === 0 && s.archiveMissingCount > 0
          ? "blocked"
          : "ready";
  const verdictText =
    s.quarantinedErrorCount > 0
      ? `ACTION REQUIRED — ${s.quarantinedErrorCount} row(s) blocked before import. Resolve or exclude blocked rows before pushing to ${esc(platformLabel)}.`
      : result.plannedRows.length === 0
        ? `NO VALID RECORDS — 0 rows ready to import (${s.skippedByFilterCount} skipped/excluded). Review source file before importing.`
        : actionableCount === 0 && s.archiveMissingCount > 0
          ? `ARCHIVE ONLY — 0 creates/updates and ${s.archiveMissingCount} existing item(s) marked for archival. Confirm destructive archival before pushing.`
          : `READY FOR IMPORT — ${actionableCount} actionable record(s) (${s.createCount} new, ${s.updateCount} updates), 0 blocked rows${s.archiveMissingCount > 0 ? ` (${s.archiveMissingCount} archive missing)` : ""}.`;

  const mappingRowsHtml = spec.fieldMappings
    .map(
      (m) => `<tr>
        <td><code>${esc(m.targetField)}</code></td>
        <td><code>${esc(m.sourceColumns.join(", ") || "(default)")}</code></td>
        <td>${esc(m.transforms.map((t) => t.kind).join(", ") || "none")}</td>
        <td>${esc(m.validators.map((v) => v.kind).join(", ") || "none")}</td>
      </tr>`
    )
    .join("");

  const driftHtml =
    driftReport && driftReport.remappedColumns.length > 0
      ? `<section class="card">
          <h2>Renamed Supplier Headers Remapped</h2>
          <table>
            <thead><tr><th>Previous Header</th><th>Incoming Header</th><th>Target Field(s)</th><th>Confidence</th></tr></thead>
            <tbody>
              ${driftReport.remappedColumns
                .map(
                  (r) => `<tr>
                    <td><code>${esc(r.oldHeader)}</code></td>
                    <td><code>${esc(r.newHeader)}</code></td>
                    <td>${esc(r.targetFields.join(", "))}</td>
                    <td>${Math.round(r.confidence * 100)}%</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </section>`
      : "";

  const quarantineHtml =
    result.quarantinedRows.length > 0
      ? `<section class="card">
          <h2>Blocked / Quarantined Rows (${result.quarantinedRows.length})</h2>
          <table>
            <thead><tr><th>Line</th><th>SKU</th><th>Issues Blocking Import</th></tr></thead>
            <tbody>
              ${result.quarantinedRows
                .slice(0, 100)
                .map(
                  (q) => `<tr>
                    <td>Line ${q.sourceRowNumber}</td>
                    <td><code>${esc(q.normalizedKey || "(missing)")}</code></td>
                    <td>${q.errors.map((e) => `<div><strong>${esc(e.field)}:</strong> ${esc(e.message)}</div>`).join("")}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
          ${result.quarantinedRows.length > 100 ? `<p class="muted">Showing first 100 of ${result.quarantinedRows.length} blocked rows. See Quarantined Exceptions CSV/XLSX for the complete list.</p>` : ""}
        </section>`
      : `<section class="card is-ok">
          <h2>Blocked / Quarantined Rows (0)</h2>
          <p>Zero rows blocked. Every validated record passed key, pricing, stock, and format checks.</p>
        </section>`;

  const auditHtml =
    auditLog.length > 0
      ? `<section class="card">
          <h2>Confirmed Rule &amp; Row Changes (${auditLog.length})</h2>
          <table>
            <thead><tr><th>Rev</th><th>Action</th><th>Summary</th><th>Blocked Delta</th><th>Timestamp</th></tr></thead>
            <tbody>
              ${auditLog
                .slice(0, 50)
                .map(
                  (a) => `<tr>
                    <td>r${a.revision}</td>
                    <td>${esc(a.actionType)}</td>
                    <td>${esc(a.summary)}</td>
                    <td>${a.before.quarantinedErrorCount} &rarr; ${a.after.quarantinedErrorCount}</td>
                    <td>${esc(a.createdAt)}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </section>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">
  <title>ClearSync Pre-Import Sign-Off — ${esc(opts.filename)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #f8fafc; line-height: 1.45; font-variant-numeric: tabular-nums; }
    .page { max-width: 960px; margin: 0 auto; }
    header { background: #181c32; color: #ffffff; padding: 20px 24px; border-radius: 10px; margin-bottom: 18px; }
    header h1 { margin: 0 0 6px; font-size: 20px; }
    header p { margin: 0; color: #cbd5e1; font-size: 13px; }
    .verdict { padding: 14px 18px; border-radius: 8px; margin-bottom: 18px; font-weight: 700; border: 1px solid; }
    .verdict.ready { background: #ecfdf5; border-color: #6ee7b7; color: #065f46; }
    .verdict.blocked { background: #fef2f2; border-color: #fca5a5; color: #991b1b; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin-bottom: 18px; }
    .kpi { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; }
    .kpi .v { font-size: 22px; font-weight: 800; color: #181c32; }
    .kpi .l { font-size: 12px; color: #475569; margin-top: 2px; }
    .card { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px 18px; margin-bottom: 16px; }
    .card.is-ok { background: #ecfdf5; border-color: #6ee7b7; }
    .card h2 { margin: 0 0 10px; font-size: 15px; color: #181c32; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    th { background: #f1f5f9; font-weight: 700; color: #334155; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; background: #f1f5f9; padding: 1px 4px; border-radius: 4px; }
    .muted { color: #475569; font-size: 12px; }
    .signoff-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 12px; }
    .sig-box { border-top: 1px solid #64748b; padding-top: 6px; font-size: 12px; color: #475569; }
    @media print {
      body { background: #ffffff; padding: 0; }
      header { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .card { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="page">
    <header>
      <h1>Pre-Import Sign-Off Report</h1>
      <p>Source: ${esc(opts.filename)}${opts.activeSheet ? ` · Sheet: ${esc(opts.activeSheet)}` : ""} · Target: ${esc(platformLabel)} · Revision r${opts.revision} · Generated ${esc(generatedAt)}</p>
    </header>

    <div class="verdict ${verdictClass}">
      ${verdictText}
    </div>

    <div class="kpis">
      <div class="kpi"><div class="v">${s.totalInputRows.toLocaleString()}</div><div class="l">Source Rows</div></div>
      <div class="kpi"><div class="v">${s.createCount.toLocaleString()}</div><div class="l">New Items</div></div>
      <div class="kpi"><div class="v">${s.updateCount.toLocaleString()}</div><div class="l">Updates</div></div>
      <div class="kpi"><div class="v">${s.unchangedCount.toLocaleString()}</div><div class="l">Unchanged Skipped</div></div>
      <div class="kpi"><div class="v">${s.protectedFieldsPreservedCount.toLocaleString()}</div><div class="l">Copy Protected</div></div>
      <div class="kpi"><div class="v">${s.archiveMissingCount.toLocaleString()}</div><div class="l">Archive Missing</div></div>
      <div class="kpi"><div class="v">${s.quarantinedErrorCount.toLocaleString()}</div><div class="l">Blocked Rows</div></div>
    </div>

    ${driftHtml}
    ${quarantineHtml}
    ${auditHtml}

    <section class="card">
      <h2>Active Column Mapping &amp; Protection Rules</h2>
      <p class="muted">Primary key: <code>${esc(spec.primaryKeyField)}</code> · Duplicate policy: <code>${esc(spec.dedupStrategy)}</code> · Protected fields: <code>${esc(spec.upsertPolicy.protectedFields.join(", ") || "none")}</code></p>
      <table>
        <thead><tr><th>Target Field</th><th>Source Column(s)</th><th>Transforms</th><th>Validators</th></tr></thead>
        <tbody>${mappingRowsHtml}</tbody>
      </table>
    </section>

    <section class="card">
      <h2>Operator Sign-Off</h2>
      <p class="muted">Workspace: <code>${esc(opts.workspaceId)}</code> · Revision: <code>r${opts.revision}</code></p>
      <div class="signoff-grid">
        <div class="sig-box">Prepared By / Date</div>
        <div class="sig-box">Catalog Owner Approval</div>
        <div class="sig-box">Import Batch Reference</div>
      </div>
    </section>
  </div>
</body>
</html>`;
}
