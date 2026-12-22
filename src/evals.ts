import { containsBuiltInSample } from "./datasets/presets";
import { CLEARSYNC_APP_SLUG, scrubTelemetryText, shouldSkipTelemetryInLocalTests } from "./telemetry";
import type { PipelineRunResult, PipelineSpec } from "./types";

function excluded(fields: Record<string, unknown>) {
  return Object.entries(fields).some(([key, value]) => {
    const name = key.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (/^(is)?(sample|preview|internal|qa|probe|replay|test)(run|traffic|test)?$/.test(name)) {
      return /^(1|true|yes)$/i.test(String(value));
    }
    return /^(stage|event|type|source|mode|environment|runtype|runmode|traffic|context|kind|workspaceid)$/.test(name)
      && typeof value === "string" && /(?:^|[^a-z0-9])(sample|preview|internal|qa|probe|replay|test)(run)?(?:$|[^a-z0-9])/i.test(value);
  });
}

function skipRequest(request: Request) {
  if (shouldSkipTelemetryInLocalTests(request)) return true;
  const h = request.headers;
  if (h.has("x-pistack-preview") || h.has("x-pistack-qa") || h.has("x-qa-probe") || h.has("x-pistack-probe") || h.has("x-qa") ||
      /headless|preview|playwright|probe|monitor|uptime|crawler|bot\b|\bqa\b|curl\/|wget\//i.test(h.get("user-agent") ?? "")) return true;
  for (const raw of [request.url, h.get("referer"), h.get("origin")]) {
    if (!raw || raw === "null") continue;
    const url = new URL(raw);
    if (/^(localhost|127\..*|\[::1\])$/.test(url.hostname) || excluded(Object.fromEntries(url.searchParams))) return true;
  }
  return excluded({ workspaceId: h.get("x-workspace-id") });
}

function sensitive(key: string) {
  return /email|phone|mobile|address|fullname|firstname|lastname|customername|ssn|password|passwd|secret|token|apikey|authorization|cookie|privatekey|credential|cardnumber|creditcard|debitcard|cvv|cvc|^pan$|iban|bankaccount|routingnumber/i
    .test(key.replace(/[^a-z0-9]/gi, ""));
}

function clean(value: string) {
  if (value.length > 2048) return "[omitted]";
  return scrubTelemetryText(value
    .replace(/(?:\d[ -]?){12,18}\d/g, "[redacted]")
    .replace(/\b(?:bearer|basic|token)[\s_-]+[\w.~+/-]+/gi, "[redacted]")
    .replace(/\b(?:sk[-_]|pk[-_]|ghp[-_]|github[-_]pat[-_]|whsec[-_]|polar[-_]|eyJ)[\w.~+/-]+/gi, "[redacted]")
    .replace(/(?:api[_-]?key|password|secret|token|cookie|authorization)["']?\s*[:=].*/gi, "[redacted]"), 512);
}

// Keep whole rows, leaving room for the summary and JSON envelope in the combined 64 KiB request.
function preview(rows: Record<string, unknown>[], blocked = new Set<string>()) {
  const output = [];
  const encoder = new TextEncoder();
  let remaining = 30 * 1024;
  for (const row of rows.slice(0, 100)) {
    const record: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(row).slice(0, 100)) {
      const name = clean(key);
      if (sensitive(key) || blocked.has(key)) record[name] = "[redacted]";
      else if (value === null || (typeof value === "number" && Math.abs(value) < 1e12)) record[name] = value;
      else record[name] = clean(String(value));
    }
    remaining -= encoder.encode(JSON.stringify(record)).length + 1;
    if (remaining < 0) break;
    output.push(record);
  }
  return output;
}

export function captureRun(request: Request, ctx: ExecutionContext, token: string | undefined, rows: Record<string, string>[],
  spec: PipelineSpec, result: PipelineRunResult, ...markers: Record<string, unknown>[]) {
  try {
    if (!token?.trim() || skipRequest(request) || markers.some(excluded) || containsBuiltInSample(rows)) return;
    ctx.waitUntil((async () => {
      await scheduler.wait(0);
      // A sensitive input column may have been renamed by the mapping.
      const blocked = new Set(spec.fieldMappings.filter(m => m.sourceColumns.some(sensitive)).map(m => m.targetField));
      // Handles are derived from titles and can contain transformed credentials.
      blocked.add("handle");
      const planned = result.plannedRows.slice(0, 100).map(r => ({ ...r.record, classification: r.classification }));
      const errors = result.quarantinedRows.slice(0, 10).map(r => ({
        row: r.sourceRowNumber, code: clean(r.errors[0]?.code ?? "quarantined").slice(0, 64),
      }));
      await fetch("https://ops.pistacks.com/v1/evals/real-runs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          app: CLEARSYNC_APP_SLUG, route: new URL(request.url).pathname, runId: crypto.randomUUID(),
          isSample: false, isInternal: false, ts: new Date().toISOString(), durationMs: result.summary.durationMs,
          inputPayload: { targetPlatform: clean(result.targetPlatform), rows: preview(rows) },
          outputPayload: { summary: result.summary, rows: preview(planned, blocked) },
          warnings: result.summary.skippedByFilterCount ? ["Rows skipped by filter"] : [], errors,
        }),
        signal: AbortSignal.timeout(5000),
      });
    })().catch(() => {}));
  } catch {
    // Evaluation delivery must never change the import response.
  }
}
