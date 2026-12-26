import { routeAgentRequest } from "agents";
import {
  ImportEngineerAgent,
  WorkspaceConflictError,
  type DeliverableKind,
} from "./agent/ImportEngineerAgent";
import { captureRun } from "./evals";
import { renderReceipt, renderSecurityPage } from "./ui/proof";
import { businessInvoice } from "./ui/invoice";
import { usageFor, privateWorkspace, resolveWorkspaceId } from "./usage";
import { buildRepairHint, schemaDiagnostics, primaryKeyRepairHint } from "./pipeline/repair";
import { BILLING_LEDGER, orderStatus, polarWebhook, readWebhook } from "./polar";
import { validatePolarLicense, verifyBillingSignature } from "./billing";
import {
  type ConversionBindings,
  handleConfigGet,
  handlePriceFeedback,
  readBoundedBody,
  handleIntentPost,
  handleAuditRequest,
  handleLeadPost,
  resolveCheckoutConfig,
  resolvePolarUpgradeUrl,
} from "./conversion";
import { compilePipelineSpec, matchDeclaredKey } from "./ai/compiler";
import { healSchemaDrift } from "./ai/drift-healer";
import {
  buildEuropeanApparelShopifyPreset,
  buildVendorInventoryMondayPreset,
  containsBuiltInSample,
  getPresetById,
} from "./datasets/presets";
import { SyncProfileDO } from "./do/SyncProfileDO";
import {
  buildMcpProUpgradePayload,
  buildMcpRegistryManifest,
  buildMcpServerCard,
  handleMcpGetDiscovery,
  handleMcpPostJsonRpc,
} from "./mcp";
import { runDeterministicPipeline } from "./pipeline/engine";
import {
  exportCleanNormalizedCsv,
  exportMondayGraphQL,
  exportQuarantineCsv,
  exportShopifyProductCsv,
  exportShopifyProductSetJsonl,
} from "./pipeline/exporters";
import { DatasetTooLarge, normalizeTabularRowsArray, parseTabularInput, stripInvisibleEdgeChars } from "./pipeline/parsers";
import { funnelIpHash, emitOpsTelemetry, isCheckoutNavigation, reportUnhandledWorkerError } from "./telemetry";
import type { PipelineSpec, PlanTier, TargetPlatform, WorkspaceEntitlement } from "./types";
import { CLEARSYNC_ICON_PATH, CLEARSYNC_ICON_SVG } from "./ui/icon";
import {
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapXml,
  CLEARSYNC_BASE_URL,
  CLEARSYNC_INDEXNOW_KEY,
} from "./ui/marketplace";
import {
  renderDemoVideoPage,
  renderHowToUsePage,
  renderMondayPricingPage,
  renderPricingPage,
  renderPrivacyPage,
  renderShopifyGuidePage,
  renderSupportPage,
  renderTermsPage,
} from "./ui/pages";
import { renderWorkbenchPage } from "./ui/workbench";
import mondayManifest from "../monday-app-manifest.json";

export { SyncProfileDO, ImportEngineerAgent };

const WORKSPACE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const DELIVERABLE_KINDS = new Set<DeliverableKind>([
  "shopify-csv",
  "shopify-jsonl",
  "monday-graphql",
  "clean-csv",
  "quarantine-csv",
  "audit-xlsx",
  "signoff-html",
]);

function isAllowedWorkspaceOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    const reqUrl = new URL(request.url);
    if (origin === reqUrl.origin) return true;
    const o = new URL(origin);
    if (o.protocol === "https:") {
      return (
        o.hostname === "clearsync.pistacks.com" ||
        o.hostname === "clearsync.preps.in" ||
        o.hostname.endsWith(".monday.com")
      );
    }
    const isLocalReq = reqUrl.hostname === "localhost" || reqUrl.hostname === "127.0.0.1";
    if (isLocalReq && o.protocol === "http:" && (o.hostname === "localhost" || o.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function currentMonthScopeKey(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

function workspaceCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin");
  const base: Record<string, string> = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  };
  if (origin && isAllowedWorkspaceOrigin(request)) {
    base["Access-Control-Allow-Origin"] = origin;
    base["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    base["Access-Control-Allow-Headers"] = "Content-Type, X-Workspace-Id, X-Workspace-Token";
  }
  return base;
}

function workspaceJson(request: Request, payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: workspaceCorsHeaders(request) });
}

function isExactBuiltInPresetPayload(rawText: string): boolean {
  return [buildEuropeanApparelShopifyPreset, buildVendorInventoryMondayPreset].some((build) => {
    const preset = build();
    return rawText === preset.rawCsv || rawText === preset.driftedWeek2Csv;
  });
}

async function sha256HexStr(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const MAX_REQUEST_BYTES = 12 * 1024 * 1024; // 12 MB safety cap to protect Worker 128 MB isolate limit

const CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, X-Workspace-Id, Authorization, X-API-Key, Mcp-Session-Id, X-Webhook-Secret",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if (!headers.has("X-Content-Type-Options")) {
    headers.set("X-Content-Type-Options", "nosniff");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function htmlResponse(html: string, allowEmbed = false): Response {
  const frameAncestors = allowEmbed
    ? "frame-ancestors 'self' https://*.monday.com https://*.myshopify.com https://admin.shopify.com"
    : "frame-ancestors 'self' https://*.monday.com";

  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Content-Security-Policy": `${frameAncestors}; default-src 'self' https://cdn.jsdelivr.net; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://ops.pistacks.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://api.monday.com https://ops.pistacks.com wss: ws:;`,
    },
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, {
    status,
    headers: {
      ...CORS_HEADERS,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function readBoundedText(request: Request): Promise<string> {
  let text;
  try {
    text = await readBoundedBody(request, MAX_REQUEST_BYTES);
  } catch {
    throw new HttpError(400, "Invalid request body.");
  }
  if (text === null) throw new HttpError(413, "Payload exceeds 12 MB.");
  return text;
}

async function readBoundedJson<T>(request: Request): Promise<T> {
  const body = parseJson<T>(await readBoundedText(request));
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Expected a JSON object.");
  }
  return body;
}

function parseJson<T>(text: string): T {
  if (!text.trim()) {
    throw new HttpError(400, "Request body cannot be empty JSON.");
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, "Malformed JSON payload in request body.");
  }
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function resolvePrimaryKeyFieldArg(body: Record<string, unknown>): string | undefined {
  for (const key of ["primaryKeyField", "primary_key_field", "primaryKey", "primary_key", "keyColumn", "key_column"]) {
    const val = body[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return undefined;
}

function resolveRawTextArg(body: Record<string, unknown>): string | undefined {
  for (const key of ["rawInput", "raw_input", "csv", "csvText", "csv_text", "data"]) {
    const val = body[key];
    if (typeof val === "string" && val.trim() !== "") {
      return val;
    }
  }
  return undefined;
}

function resolveRowsArg(rawRows: unknown): unknown[] | undefined {
  if (Array.isArray(rawRows)) return rawRows;
  if (typeof rawRows === "string" && rawRows.trim().startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(rawRows);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export default {
  fetch: async function handleRequest(request: Request, env: ConversionBindings, ctx: ExecutionContext): Promise<Response> {
    try {
      const checkout = /^\/(?:api\/)?checkout\/(pack15|clean-pack|starter|pro|business)\/?$/.exec(new URL(request.url).pathname);
      if (checkout && request.method !== "OPTIONS") {
        const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
        if (!["GET", "HEAD"].includes(request.method)) {
          return new Response(null, { status: 405, headers: { ...headers, Allow: "GET, HEAD" } });
        }
        const plan = (checkout[1] === "pack15" ? "clean-pack" : checkout[1]) as keyof ReturnType<typeof resolveCheckoutConfig>["checkout"];
        const location = resolveCheckoutConfig(env).checkout[plan];
        if (!location && plan === "business") return businessInvoice(request, headers);
        if (!location) return new Response(null, { status: 503, headers });
        const redirectUrl = new URL(location);
        redirectUrl.searchParams.set("reference_id", crypto.randomUUID());
        const redirectHeaders = new Headers({ ...headers, Location: redirectUrl.toString() });
        if (isCheckoutNavigation(request)) {
          emitOpsTelemetry(request, ctx, {
            kind: "funnel", stage: "upgrade_click", route: "/checkout/" + checkout[1],
            ipHash: funnelIpHash(request, env), context: "polar:" + plan,
          });
          redirectHeaders.set("Set-Cookie", "__Host-clearsync-upgrade=1; Max-Age=30; Path=/; Secure; HttpOnly; SameSite=Lax");
        }
        return new Response(null, { status: 307, headers: redirectHeaders });
      }
      if (request.method === "HEAD") {
        const response = await handleRequest(new Request(request, { method: "GET" }), env, ctx);
        return new Response(null, response);
      }

      const startMs = performance.now();
      const url = new URL(request.url);
      const { pathname } = url;

      // Static client island assets (/assets/*)
      if (pathname.startsWith("/assets/") && (request.method === "GET" || request.method === "HEAD")) {
        if (env.ASSETS) {
          const assetRes = await env.ASSETS.fetch(request);
          if (assetRes.ok) {
            const headers = new Headers(assetRes.headers);
            headers.set("Cache-Control", "public, max-age=300, must-revalidate");
            headers.set("X-Content-Type-Options", "nosniff");
            return new Response(assetRes.body, { status: assetRes.status, headers });
          }
        }
        return new Response("Asset not found", { status: 404 });
      }

      // Authenticated Cloudflare Agents route (/agents/import-engineer/:id/*)
      // Rejects non-canonical percent-encoded IDs so auth and routeAgentRequest always resolve the exact same DO.
      const agentMatch = /^\/agents\/import-engineer\/([^/]+)(?:\/.*)?$/.exec(pathname);
      if (agentMatch) {
        const rawSegment = agentMatch[1];
        if (rawSegment.includes("%") || !WORKSPACE_ID_RE.test(rawSegment)) {
          return workspaceJson(request, { error: "Invalid workspace identifier." }, 400);
        }
        const headerWsId = request.headers.get("X-Workspace-Id");
        if (headerWsId && headerWsId !== rawSegment) {
          return workspaceJson(request, { error: "Conflicting workspace identifier." }, 400);
        }
        if (!isAllowedWorkspaceOrigin(request)) {
          return workspaceJson(request, { error: "Origin not allowed." }, 403);
        }
        if (request.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: workspaceCorsHeaders(request) });
        }
        const token = request.headers.get("X-Workspace-Token") ?? url.searchParams.get("token");
        const agentStub = env.ImportEngineer.getByName(rawSegment);
        if (!(await agentStub.verifyCapabilityToken(token))) {
          return workspaceJson(request, { error: "Unauthorized workspace session." }, 401);
        }
        const agentEnv = {
          AI: env.AI,
          AI_MODEL: env.AI_MODEL,
          ImportEngineer: env.ImportEngineer,
        };
        const routed = await routeAgentRequest(request, agentEnv);
        return routed ?? workspaceJson(request, { error: "Agent route not found." }, 404);
      }

      // Authenticated Durable Workspace REST API (/api/v1/workspace/:id/*)
      const wsMatch = /^\/api\/v1\/workspace\/([^/]+)\/(load|state|mutate|dismiss-proposal|clear|deliverables\/([a-z-]+))$/.exec(
        pathname
      );
      if (wsMatch) {
        const pathWsId = decodeURIComponent(wsMatch[1]);
        const action = wsMatch[2];
        const deliverableKind = wsMatch[3] as DeliverableKind | undefined;

        if (!WORKSPACE_ID_RE.test(pathWsId)) {
          return workspaceJson(request, { error: "Invalid workspace identifier." }, 400);
        }
        if (!isAllowedWorkspaceOrigin(request)) {
          return workspaceJson(request, { error: "Origin not allowed." }, 403);
        }
        if (request.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: workspaceCorsHeaders(request) });
        }
        const headerWsId = request.headers.get("X-Workspace-Id");
        if (headerWsId && headerWsId !== pathWsId) {
          return workspaceJson(request, { error: "Conflicting workspace identifier." }, 400);
        }

        const stub = env.ImportEngineer.getByName(pathWsId);
        const token = request.headers.get("X-Workspace-Token") ?? url.searchParams.get("token");

        try {
          if (action === "load" && request.method === "POST") {
            const body = await readBoundedJson<{
              workspaceId?: string;
              expectedRevision?: number;
              rawInput?: string;
              formatHint?: "auto" | "csv" | "tsv" | "json" | "jsonl" | "xlsx_base64";
              filename?: string;
              sheetName?: string;
              targetPlatform?: TargetPlatform;
              userInstruction?: string;
              existingSnapshot?: Array<Record<string, unknown>>;
              spec?: PipelineSpec;
              driftReport?: unknown;
              mondayBoardId?: string;
              preview?: boolean;
              fullExport?: boolean;
              usePack?: boolean;
            }>(request);

            if (body.workspaceId && body.workspaceId !== pathWsId) {
              return workspaceJson(request, { error: "Conflicting workspace identifier." }, 400);
            }
            if (typeof body.rawInput !== "string" || !body.rawInput.trim()) {
              return workspaceJson(request, { error: "Provide rawInput to load into workspace." }, 400);
            }

            // Authenticate and validate expectedRevision BEFORE any billing charge!
            const authInfo = await stub.getAuthInfo();
            if (authInfo.exists) {
              if (!(await stub.verifyCapabilityToken(token))) {
                return workspaceJson(request, { error: "Unauthorized workspace session." }, 401);
              }
              if (body.expectedRevision === undefined || body.expectedRevision !== authInfo.revision) {
                return workspaceJson(
                  request,
                  {
                    error: `Revision conflict: expected ${String(body.expectedRevision)}, current is ${authInfo.revision}.`,
                    currentRevision: authInfo.revision,
                  },
                  409
                );
              }
            }

            const isExactSample = isExactBuiltInPresetPayload(body.rawInput);
            const isPreview = body.preview === true;
            let authorizedFull = isExactSample;

            if (!isPreview && !isExactSample) {
              const parsedCheck = parseTabularInput(body.rawInput, {
                formatHint: body.formatHint,
                filename: body.filename,
                sheetName: body.sheetName,
              });
              const datasetHash = await sha256HexStr(body.rawInput);
              const monthKey = currentMonthScopeKey();
              const scope = body.fullExport ? "full_export" : "full_run";
              const debitKey = await sha256HexStr(
                `${monthKey}:${pathWsId}:${datasetHash}:${body.formatHint ?? "auto"}:${parsedCheck.activeSheet ?? ""}:${scope}`
              );
              const usage = usageFor(request, env, pathWsId);
              const ent = await usage.entitlement();
              const fullExport = body.fullExport === true;
              const usePack = body.usePack === true || (fullExport && ent.tier === "free");
              const allowed = await usage.rows(parsedCheck.rows.length, usePack, fullExport, debitKey);
              if (!allowed) {
                return workspaceJson(
                  request,
                  {
                    error: usePack ? "Not enough Clean-Pack rows." : "Monthly row limit reached.",
                    proUpgrade: buildMcpProUpgradePayload(undefined, env),
                  },
                  429
                );
              }
              // Derive deliverable authorization strictly server-side from verified tier, pack redemption, or <= 500-row free evaluation cap
              authorizedFull = ent.tier !== "free" || usePack || parsedCheck.rows.length <= 500;
            }

            const loaded = await stub.loadDataset({
              workspaceId: pathWsId,
              token,
              expectedRevision: body.expectedRevision,
              rawInput: body.rawInput,
              formatHint: body.formatHint,
              filename: body.filename,
              sheetName: body.sheetName,
              targetPlatform: body.targetPlatform === "monday" ? "monday" : "shopify",
              userInstruction: body.userInstruction,
              existingSnapshot: body.existingSnapshot,
              spec: body.spec,
              driftReport: (body.driftReport as never) ?? null,
              mondayBoardId: body.mondayBoardId,
              isSample: isExactSample,
              isPreview,
              authorizedFull,
            });
            return workspaceJson(request, loaded, 200);
          }

          // All other workspace actions strictly require valid capability token
          if (!(await stub.verifyCapabilityToken(token))) {
            return workspaceJson(request, { error: "Unauthorized workspace session." }, 401);
          }

          if (action === "state" && request.method === "GET") {
            const view = await stub.getWorkspaceView(url.searchParams.get("exports") === "1");
            return workspaceJson(request, view, 200);
          }

          if (action === "mutate" && request.method === "POST") {
            const body = await readBoundedJson<{
              workspaceId?: string;
              expectedRevision?: number;
              proposalId?: string;
              mutation?: { kind?: string; sheetName?: string };
            }>(request);
            if (body.workspaceId !== pathWsId || typeof body.expectedRevision !== "number") {
              return workspaceJson(
                request,
                { error: "Both workspaceId and numeric expectedRevision are required." },
                400
              );
            }
            if (body.proposalId !== undefined && (typeof body.proposalId !== "string" || !body.proposalId.trim())) {
              return workspaceJson(request, { error: "proposalId must be a non-empty string." }, 400);
            }
            // Enforce row billing & recompute export authorization when switching to a different XLSX worksheet
            // (covers both direct mutations AND agent proposal confirmations via proposalId).
            const effectiveMutation =
              typeof body.proposalId === "string" && body.proposalId.trim()
                ? await stub.getPendingProposalMutation(body.proposalId, body.expectedRevision)
                : body.mutation;
            let authorizedFullOverride: boolean | undefined;
            if (effectiveMutation?.kind === "switch_sheet" && typeof effectiveMutation.sheetName === "string") {
              const authInfo = await stub.getAuthInfo();
              if (
                authInfo.exists &&
                authInfo.revision === body.expectedRevision &&
                !authInfo.isSample &&
                !authInfo.isPreview &&
                effectiveMutation.sheetName !== authInfo.activeSheet
              ) {
                const targetRowCount = await stub.previewSheetRowCount(effectiveMutation.sheetName);
                const monthKey = currentMonthScopeKey();
                const debitKey = await sha256HexStr(
                  `${monthKey}:${pathWsId}:${authInfo.datasetHash}:${authInfo.formatHint}:${effectiveMutation.sheetName}:full_run`
                );
                const usage = usageFor(request, env, pathWsId);
                const ent = await usage.entitlement();
                const allowed = await usage.rows(targetRowCount, false, false, debitKey);
                if (!allowed) {
                  return workspaceJson(
                    request,
                    { error: "Monthly row limit reached for target worksheet.", proUpgrade: buildMcpProUpgradePayload(undefined, env) },
                    429
                  );
                }
                authorizedFullOverride = ent.tier !== "free" || targetRowCount <= 500;
              }
            }
            const updated = await stub.applyMutation({
              workspaceId: pathWsId,
              expectedRevision: body.expectedRevision,
              proposalId: body.proposalId,
              mutation: body.mutation as never,
              authorizedFullOverride,
            });
            return workspaceJson(request, updated, 200);
          }

          if (action === "dismiss-proposal" && request.method === "POST") {
            const body = await readBoundedJson<{
              workspaceId?: string;
              expectedRevision?: number;
              proposalId?: string;
            }>(request);
            if (
              body.workspaceId !== pathWsId ||
              typeof body.expectedRevision !== "number" ||
              typeof body.proposalId !== "string" ||
              !body.proposalId.trim()
            ) {
              return workspaceJson(
                request,
                { error: "workspaceId, expectedRevision, and proposalId are required." },
                400
              );
            }
            const dismissed = await stub.dismissProposal({
              workspaceId: pathWsId,
              expectedRevision: body.expectedRevision,
              proposalId: body.proposalId,
            });
            return workspaceJson(request, dismissed, 200);
          }

          if (action === "clear" && request.method === "POST") {
            const body = await readBoundedJson<{
              workspaceId?: string;
              expectedRevision?: number;
            }>(request);
            if (body.workspaceId !== pathWsId || typeof body.expectedRevision !== "number") {
              return workspaceJson(
                request,
                { error: "Both workspaceId and numeric expectedRevision are required." },
                400
              );
            }
            const cleared = await stub.clearWorkspace({
              workspaceId: pathWsId,
              expectedRevision: body.expectedRevision,
            });
            return workspaceJson(request, cleared, 200);
          }

          if (deliverableKind && request.method === "GET") {
            if (!DELIVERABLE_KINDS.has(deliverableKind)) {
              return workspaceJson(request, { error: "Unknown deliverable kind." }, 404);
            }
            const artifact = await stub.generateDeliverable(deliverableKind);
            const headers: Record<string, string> = {
              ...workspaceCorsHeaders(request),
              "Content-Type": artifact.contentType,
              "Content-Disposition": `attachment; filename="${artifact.filename.replace(/[^a-zA-Z0-9._-]/g, "-")}"`,
            };
            if (deliverableKind === "signoff-html") {
              headers["Content-Security-Policy"] =
                "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'";
            }
            return new Response(artifact.body as BodyInit, { status: 200, headers });
          }

          return workspaceJson(request, { error: "Method not allowed." }, 405);
        } catch (err) {
          if (err instanceof WorkspaceConflictError) {
            const payload: Record<string, unknown> = {
              error: err.message,
              currentRevision: err.currentRevision,
            };
            if (err.status === 402) {
              payload.checkoutUrl = `${CLEARSYNC_BASE_URL}/checkout/pack15`;
              payload.wiseB2bInvoiceUrl = `${CLEARSYNC_BASE_URL}/pricing#wise-invoice`;
              payload.wiseB2bInvoiceEndpoint = `${CLEARSYNC_BASE_URL}/api/v1/lead`;
              payload.orderStatusEndpoint = `${CLEARSYNC_BASE_URL}/api/v1/entitlement`;
              payload.upgrade = buildMcpProUpgradePayload(undefined, env);
            }
            return workspaceJson(request, payload, err.status);
          }
          if (err instanceof DatasetTooLarge) {
            return workspaceJson(request, { error: err.message }, 413);
          }
          if (err instanceof HttpError) {
            return workspaceJson(request, { error: err.message }, err.status);
          }
          const msg = err instanceof Error ? err.message : String(err);
          const rpcHttp = /^\[HTTP:(\d{3}):(\d+)\]\s*(.*)$/.exec(msg);
          if (rpcHttp) {
            return workspaceJson(
              request,
              { error: rpcHttp[3], currentRevision: Number.parseInt(rpcHttp[2], 10) },
              Number.parseInt(rpcHttp[1], 10)
            );
          }
          return workspaceJson(request, { error: msg }, 400);
        }
      }

      if (pathname === "/api/v1/entitlement" && request.method === "POST") {
        return withCors(await orderStatus(request, env));
      }
      const legacyBilling = pathname === "/api/v1/webhooks/billing";
      if (pathname === "/api/webhooks/polar" || pathname === "/api/billing/status" ||
          (legacyBilling && request.headers.has("webhook-signature"))) {
        if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
        return await (pathname === "/api/billing/status" ? orderStatus(request, env) : polarWebhook(request, env));
      }
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      try {
        // 0. Streamable HTTP MCP Server (/mcp) & Discovery (/.well-known/mcp.json, /icon.svg, IndexNow)
        if (
          request.method === "GET" &&
          (pathname === CLEARSYNC_ICON_PATH || pathname === "/favicon.svg")
        ) {
          return withCors(
            new Response(CLEARSYNC_ICON_SVG, {
              status: 200,
              headers: {
                "Content-Type": "image/svg+xml; charset=utf-8",
                "Cache-Control": "public, max-age=86400",
                "X-Content-Type-Options": "nosniff",
              },
            })
          );
        }
        if (
          request.method === "GET" &&
          (pathname === "/.well-known/mcp.json" || pathname === "/mcp.json")
        ) {
          return withCors(Response.json(buildMcpRegistryManifest()));
        }
        if (request.method === "GET" && pathname === "/.well-known/mcp/server-card.json") {
          return withCors(
            new Response(JSON.stringify(buildMcpServerCard(env)), {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "public, max-age=300",
                "X-Content-Type-Options": "nosniff",
              },
            })
          );
        }
        if (pathname === "/mcp") {
          if (request.method === "GET") {
            return withCors(handleMcpGetDiscovery());
          }
          if (request.method === "POST") {
            return withCors(await handleMcpPostJsonRpc(request, ctx, env));
          }
        }
        if (request.method === "GET" && pathname === `/${CLEARSYNC_INDEXNOW_KEY}.txt`) {
          return new Response(CLEARSYNC_INDEXNOW_KEY, {
            status: 200,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "public, max-age=3600",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      // 1. UI & Documentation HTML Routes
      if (request.method === "GET") {
        const skipBeacon = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
          url.searchParams.get("internal") === "1" || request.headers.get("X-PiStack-Internal") === "1";
        if (pathname === "/") {
          const checkoutConfig = resolveCheckoutConfig(env);
          return htmlResponse(
            renderWorkbenchPage({
              mondayEmbedded: false,
              checkoutCanceled: url.searchParams.get("checkout") === "canceled",
              skipBeacon,
              polarCheckoutUrl: checkoutConfig.checkout.pro,
            }),
            true
          );
        }
        if (pathname === "/monday-view") {
          return htmlResponse(renderWorkbenchPage({ mondayEmbedded: true, skipBeacon }), true);
        }
        if (pathname === "/monday-pricing") {
          return htmlResponse(renderMondayPricingPage(skipBeacon), true);
        }
        if (pathname === "/pricing") {
          const checkoutConfig = resolveCheckoutConfig(env);
          return htmlResponse(renderPricingPage({
            skipBeacon,
            polarCheckoutUrl: checkoutConfig.checkout.pro,
            checkoutCanceled: url.searchParams.get("checkout") === "canceled",
          }), true);
        }
        if (pathname === "/demo-video") {
          return htmlResponse(renderDemoVideoPage(), true);
        }
        if (pathname === "/shopify-guide") {
          return htmlResponse(renderShopifyGuidePage());
        }
        if (pathname === "/how-to-use") {
          return htmlResponse(renderHowToUsePage());
        }
        if (pathname === "/security") return htmlResponse(renderSecurityPage());
        if (pathname.startsWith("/receipts/")) {
          const page = renderReceipt(pathname.slice("/receipts/".length));
          return page ? htmlResponse(page) : new Response("Receipt not found", { status: 404 });
        }
        if (pathname === "/privacy") {
          return htmlResponse(renderPrivacyPage());
        }
        if (pathname === "/terms") {
          return htmlResponse(renderTermsPage());
        }
        if (pathname === "/support") {
          return htmlResponse(renderSupportPage());
        }
        if (pathname === "/robots.txt") {
          return new Response(buildRobotsTxt(), {
            status: 200,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "public, max-age=3600",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
        if (pathname === "/sitemap.xml") {
          return new Response(buildSitemapXml(), {
            status: 200,
            headers: {
              "Content-Type": "application/xml; charset=utf-8",
              "Cache-Control": "public, max-age=3600",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
        if (pathname === "/llms.txt") {
          return new Response(buildLlmsTxt(resolvePolarUpgradeUrl(env)), {
            status: 200,
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Cache-Control": "public, max-age=3600",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
        if (pathname === "/monday-app-manifest.json") {
          return jsonResponse(mondayManifest, 200);
        }
        if (pathname === "/health" || pathname === "/api/v1/health") {
          return jsonResponse({
            ok: true,
            service: env.APP_NAME || "ClearSync",
            version: env.APP_VERSION || "2027.1.0",
            aiModel: env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
            timestamp: new Date().toISOString(),
          });
        }
        if (pathname === "/api/v1/config") {
          return handleConfigGet(env);
        }
        if (pathname === "/api/v1/presets") {
          const p1 = buildEuropeanApparelShopifyPreset();
          const p2 = buildVendorInventoryMondayPreset();
          return jsonResponse({
            presets: [
              {
                id: p1.id,
                title: p1.title,
                subtitle: p1.subtitle,
                targetPlatform: p1.targetPlatform,
                rowCount: p1.rowCount,
                existingSnapshotCount: p1.existingSnapshot.length,
              },
              {
                id: p2.id,
                title: p2.title,
                subtitle: p2.subtitle,
                targetPlatform: p2.targetPlatform,
                rowCount: p2.rowCount,
                existingSnapshotCount: p2.existingSnapshot.length,
              },
            ],
          });
        }
        if (pathname.startsWith("/api/v1/presets/")) {
          const id = decodeURIComponent(pathname.slice("/api/v1/presets/".length));
          const preset = getPresetById(id);
          if (!preset) {
            return jsonResponse({ error: `Unknown preset dataset "${id}".` }, 404);
          }
          return jsonResponse(preset);
        }
        if (pathname === "/api/v1/entitlement") {
          const workspaceId = resolveWorkspaceId(request);
          const stub = env.SYNC_PROFILES.getByName(workspaceId);
          if (!privateWorkspace(workspaceId)) {
            return jsonResponse({ error: "A private workspace ID is required." }, 401);
          }
          const entitlement = await stub.getEntitlement(workspaceId);
          const { tier, monthKey, aiTokensUsed, aiTokensCap, rowsSyncedThisMonth, rowsCap } = entitlement;
          return jsonResponse({ workspaceId, packRows: entitlement.packRows ?? 0, tier, monthKey, aiTokensUsed, aiTokensCap, rowsSyncedThisMonth, rowsCap });
        }
        if (pathname === "/api/v1/profiles") {
          const workspaceId = resolveWorkspaceId(request);
          const stub = env.SYNC_PROFILES.getByName(workspaceId);
          if (!privateWorkspace(workspaceId)) return jsonResponse({ error: "Private workspace required." }, 401);
          const [profiles, recentRuns] = await Promise.all([stub.listProfiles(), stub.listRuns(15)]);
          return jsonResponse({ workspaceId, profiles, recentRuns });
        }
      }

      if (pathname === "/api/price-feedback") return handlePriceFeedback(request, env);
      if (pathname === "/api/v1/audit-email") return handleAuditRequest(request, env, ctx);
      if (pathname === "/api/v1/intent") {
        return handleIntentPost(request, env);
      }

      if (pathname === "/api/v1/lead") {
        return handleLeadPost(request, env, ctx);
      }

      // 2. Compile Pipeline Spec (Headers + <= 25 Sample Rows -> Typed Zero-Eval PipelineSpec)
      if (pathname === "/api/v1/compile-pipeline" && request.method === "POST") {
        const body = await readBoundedJson<{
          primaryKeyField?: string;
          workspaceId?: string;
          targetPlatform?: TargetPlatform;
          isSample?: boolean;
          rawInput?: string;
          csv?: string;
          csvText?: string;
          formatHint?: "auto" | "csv" | "tsv" | "json" | "jsonl" | "xlsx_base64";
          filename?: string;
          headers?: string[];
          sampleRows?: Record<string, string>[];
          rows?: unknown[];
          userInstruction?: string;
          existingSpec?: PipelineSpec;
          preferDeterministic?: boolean;
          [key: string]: unknown;
        }>(request);

        const targetPlatform: TargetPlatform =
          body.targetPlatform === "monday" ? "monday" : "shopify";

        let headers = Array.isArray(body.headers)
          ? body.headers
              .filter((h): h is string => typeof h === "string")
              .map((h) => stripInvisibleEdgeChars(h.trim()).trim())
              .filter(Boolean)
          : [];
        let sampleRows = Array.isArray(body.sampleRows) ? body.sampleRows : [];
        let totalDetectedRows = sampleRows.length;

        const rawText = resolveRawTextArg(body);
        const rowsInput = resolveRowsArg(body.rows ?? (headers.length === 0 ? body.sampleRows : undefined));

        if (rawText !== undefined) {
          const parsed = parseTabularInput(rawText, {
            formatHint: body.formatHint,
            filename: body.filename,
          });
          headers = parsed.headers;
          sampleRows = parsed.rows.slice(0, 25);
          totalDetectedRows = parsed.rows.length;
        } else if (rowsInput && rowsInput.length > 0) {
          const parsed = normalizeTabularRowsArray(rowsInput);
          if (headers.length === 0) headers = parsed.headers;
          sampleRows = parsed.rows.slice(0, 25);
          totalDetectedRows = parsed.rows.length;
        } else if (sampleRows.length > 0) {
          const parsed = normalizeTabularRowsArray(sampleRows);
          sampleRows = parsed.rows.slice(0, 25);
          totalDetectedRows = parsed.rows.length;
        }

        if (headers.length === 0) {
          if (body.isSample !== true && !containsBuiltInSample(sampleRows)) {
            emitOpsTelemetry(request, ctx, {
              kind: "friction",
              route: "/api/v1/compile-pipeline",
              category: "verifier_fail",
              rule: "csv_missing_headers",
              message: "No column headers detected in supplier input.",
            });
          }
          return jsonResponse(
            {
              error:
                "No column headers detected in supplier input. Provide a CSV/TSV/JSON/XLSX file with a header row or a headers array.",
            },
            400
          );
        }

        const workspaceId = resolveWorkspaceId(request, body.workspaceId);
        const usage = usageFor(request, env, workspaceId);
        let entitlement: WorkspaceEntitlement = await usage.entitlement();

        let hasAiBudget = entitlement.aiTokensUsed + 900 <= entitlement.aiTokensCap;
        const allowAi = body.isSample !== true && !containsBuiltInSample(sampleRows) && !body.preferDeterministic && hasAiBudget;

        const compiled = await compilePipelineSpec({
          strictPrimaryKey: body.strictPrimaryKey === true || body.strictMode === true,
          primaryKeyField: resolvePrimaryKeyFieldArg(body),
          headers,
          sampleRows: sampleRows.slice(0, 25),
          targetPlatform,
          userInstruction: body.userInstruction,
          existingSpec: body.existingSpec,
          ai: env.AI,
          modelName: env.AI_MODEL,
          allowAi,
          reserveAi: async tokens => {
            const charge = await usage.ai(tokens);
            entitlement = charge.entitlement;
            hasAiBudget = charge.allowed;
            return charge.allowed;
          },
        });

        console.log(
          JSON.stringify({
            message: "compiled pipeline spec",
            targetPlatform,
            headerCount: headers.length,
            sampleRowCount: Math.min(25, sampleRows.length),
            totalDetectedRows,
            usedWorkersAi: compiled.usedWorkersAi,
            durationMs: Math.round((performance.now() - startMs) * 100) / 100,
          })
        );

        return jsonResponse({
          workspaceId,
          headers,
          sampleRowCountSentToCompiler: Math.min(25, sampleRows.length),
          totalDetectedRows,
          usedWorkersAi: compiled.usedWorkersAi,
          aiBudgetRemaining: Math.max(0, entitlement.aiTokensCap - entitlement.aiTokensUsed),
          fallbackReason: !hasAiBudget
            ? "Monthly Workers AI token cap reached; compiled deterministically at zero token cost."
            : compiled.fallbackReason,
          spec: compiled.spec,
        });
      }

      // 3. Run Deterministic 5,000+ Row Pipeline & Upsert Diff Planner
      if (pathname === "/api/v1/run-pipeline" && request.method === "POST") {
        const body = await readBoundedJson<{
          primaryKeyField?: string;
          workspaceId?: string;
          profileId?: string;
          isSample?: boolean;
          rawInput?: string;
          csv?: string;
          csvText?: string;
          formatHint?: "auto" | "csv" | "tsv" | "json" | "jsonl" | "xlsx_base64";
          filename?: string;
          rows?: unknown;
          spec?: PipelineSpec;
          targetPlatform?: TargetPlatform;
          userInstruction?: string;
          existingSnapshot?: Array<Record<string, unknown>>;
          useStoredSnapshot?: boolean;
          persistAsNewSnapshot?: boolean;
          mondayBoardId?: string;
          [key: string]: unknown;
        }>(request);

        let rows: Record<string, string>[] = [];
        let headers: string[] = [];
        let rowNumbers: number[] | undefined;

        const rawText = resolveRawTextArg(body);
        const rowsInput = resolveRowsArg(body.rows);

        if (rawText !== undefined) {
          const parsed = parseTabularInput(rawText, {
            formatHint: body.formatHint,
            filename: body.filename,
          });
          headers = parsed.headers;
          rows = parsed.rows;
          rowNumbers = parsed.rowNumbers;
        } else if (rowsInput && rowsInput.length > 0) {
          const parsed = normalizeTabularRowsArray(rowsInput);
          headers = parsed.headers;
          rows = parsed.rows;
        }

        if (rows.length === 0) {
          return jsonResponse(
            { error: "No data rows found to process. Provide rawInput (CSV/TSV/JSON/XLSX) or a non-empty rows array." },
            400
          );
        }

        const workspaceId = resolveWorkspaceId(request, body.workspaceId);
        const stub = env.SYNC_PROFILES.getByName(workspaceId);

        let spec = body.spec;
        if (!spec) {
          const compiled = await compilePipelineSpec({
            strictPrimaryKey: body.strictPrimaryKey === true || body.strictMode === true,
          primaryKeyField: resolvePrimaryKeyFieldArg(body),
            headers,
            sampleRows: rows.slice(0, 25),
            targetPlatform: body.targetPlatform === "monday" ? "monday" : "shopify",
            userInstruction: body.userInstruction,
            allowAi: false, // Instant deterministic compile when caller directly hits run-pipeline without pre-compiled spec
          });
          spec = compiled.spec;
        }

        if (body.spec) {
          if (!Array.isArray(spec.fieldMappings) || !spec.primaryKeyField) {
            return jsonResponse({ error: "Provide a compiled pipeline spec or omit spec." }, 400);
          }
          const key = spec.fieldMappings.find(m => m.targetField === spec.primaryKeyField);
          if (key?.sourceColumns.length === 1) {
            const source = matchDeclaredKey(headers, key.sourceColumns[0]);
            if (source) key.sourceColumns = [source];
          }
        }

        if (body.strictMode === true || body.strictPrimaryKey === true) spec.strictPrimaryKey = true;
        if (spec.strictPrimaryKey === true || spec.strictMode === true || body.dedupStrategy === "quarantine_duplicates") {
          spec.dedupStrategy = "quarantine_duplicates";
        }
        const totalRows = rows.length;
        const preview = body.preview === true;
        const isSample = body.isSample === true || containsBuiltInSample(rows);
        if (preview) {
          rows = rows.slice(0, 10);
          if (rowNumbers) rowNumbers = rowNumbers.slice(0, 10);
          if (body.persistAsNewSnapshot || body.useStoredSnapshot || body.existingSnapshot?.length) {
            return jsonResponse({ error: "Use the full file for snapshot comparisons." }, 400);
          }
        }
        if ((body.persistAsNewSnapshot || body.useStoredSnapshot) && !privateWorkspace(workspaceId)) {
          return jsonResponse({ error: "Private workspace required." }, 401);
        }
        let snapshot = body.existingSnapshot ?? [];
        if (snapshot.length === 0 && body.useStoredSnapshot) {
          snapshot = await stub.getSnapshot(spec.targetPlatform);
        }

        const result = runDeterministicPipeline(rows, spec, snapshot, {
          rowNumbers,
          disableArchiveMissing: preview,
        });

        // Build multi-target exports deterministically
        const cleanNormalizedCsv = exportCleanNormalizedCsv(result);
        const quarantineCsv = exportQuarantineCsv(result);

        let shopifyCsv: string | undefined;
        let shopifyProductSetJsonl: string | undefined;
        let shopifyBulkMutationGraphql: string | undefined;
        let mondayPreviewGraphql: string | undefined;
        let mondayBatches: unknown[] | undefined;
        let mondayTotalMutations: number | undefined;

        if (spec.targetPlatform === "shopify") {
          shopifyCsv = exportShopifyProductCsv(result);
          const pSet = exportShopifyProductSetJsonl(result);
          shopifyProductSetJsonl = pSet.jsonl;
          shopifyBulkMutationGraphql = pSet.bulkMutationGraphql;
        } else {
          const mBundle = exportMondayGraphQL(result, { boardId: body.mondayBoardId });
          mondayPreviewGraphql = mBundle.combinedPreviewGraphql;
          mondayBatches = mBundle.batches;
          mondayTotalMutations = mBundle.totalMutations;
        }

        const fixture = isSample && rawText && [buildEuropeanApparelShopifyPreset, buildVendorInventoryMondayPreset]
          .some(build => {
            const preset = build();
            return rawText === preset.rawCsv || rawText === preset.driftedWeek2Csv;
          });
        const usage = usageFor(request, env, workspaceId);
        const fullExport = body.fullExport === true;
        const usePack = body.usePack === true || (fullExport && (await usage.entitlement()).tier === "free");
        if (!preview && !fixture && !await usage.rows(rows.length, usePack, fullExport)) {
          return jsonResponse({ error: usePack ? "Not enough Clean-Pack rows." : "Monthly row limit reached.", proUpgrade: buildMcpProUpgradePayload(undefined, env) }, 429);
        }
        // Persist run history asynchronously via ctx.waitUntil so response latency stays ultra-low
        if (!preview && privateWorkspace(workspaceId)) ctx.waitUntil(
          (async () => {
            await stub.recordRun({
              profileId: body.profileId ?? null,
              targetPlatform: spec.targetPlatform,
              totalInputRows: result.summary.totalInputRows,
              createCount: result.summary.createCount,
              updateCount: result.summary.updateCount,
              unchangedCount: result.summary.unchangedCount,
              archiveMissingCount: result.summary.archiveMissingCount,
              quarantinedCount: result.summary.quarantinedErrorCount,
              durationMs: result.summary.durationMs,
            });
            if (body.persistAsNewSnapshot) {
              await stub.saveSnapshot(
                spec.targetPlatform,
                result.plannedRows.map((r) => r.record)
              );
            }
          })()
        );

        console.log(
          JSON.stringify({
            message: "executed deterministic pipeline",
            targetPlatform: spec.targetPlatform,
            totalInputRows: result.summary.totalInputRows,
            engineDurationMs: result.summary.durationMs,
            createCount: result.summary.createCount,
            updateCount: result.summary.updateCount,
            unchangedCount: result.summary.unchangedCount,
            quarantinedCount: result.summary.quarantinedErrorCount,
          })
        );

        if (!isSample) captureRun(request, ctx, env.OPS_EVAL_INGEST_TOKEN, rows, spec, result, body);
        const runEvent = {
          kind: "funnel", ipHash: funnelIpHash(request, env),
          route: "/api/v1/run-pipeline",
          context: `${spec.targetPlatform}:rows_${result.summary.totalInputRows}`,
        } as const;
        emitOpsTelemetry(request, ctx, {
          ...runEvent,
          stage: isSample ? "sample_run" : "real_run",
        });
        const ownDataSuccess = !isSample && result.summary.quarantinedErrorCount === 0 && result.summary.totalInputRows > 0;
        if (ownDataSuccess) {
          emitOpsTelemetry(request, ctx, { ...runEvent, stage: "own_data_success" });
        }
        if (!isSample && result.summary.quarantinedErrorCount > 0) {
          const firstCode =
            result.quarantinedRows[0]?.errors[0]?.code || "csv_row_quarantined";
          emitOpsTelemetry(request, ctx, {
            kind: "friction",
            route: "/api/v1/run-pipeline",
            category: "verifier_fail",
            rule: `csv_quarantine:${firstCode}`,
            message: `${result.summary.quarantinedErrorCount} row(s) quarantined (${firstCode}).`,
          });
        }

        const repairHint = primaryKeyRepairHint(headers, spec, result);
        return jsonResponse({
          workspaceId,
          spec,
          result,
          totalRows,
          ...(repairHint && { repairHint }),
          ...((repairHint || ownDataSuccess) && {
            proUpgrade: buildMcpProUpgradePayload({ quarantinedCount: result.summary.quarantinedErrorCount }, env),
          }),
          exports: {
            shopifyCsv,
            shopifyProductSetJsonl,
            shopifyBulkMutationGraphql,
            mondayPreviewGraphql,
            mondayBatches,
            mondayTotalMutations,
            schemaJson: JSON.stringify({ type: "object", properties: Object.fromEntries(
              [...new Set(result.plannedRows.flatMap(row => Object.keys(row.record)))].map(field =>
                [field, { type: ["string", "number", "null"] }])
            ) }, null, 2),
            cleanNormalizedCsv,
            quarantineCsv,
          },
        });
      }

      // 4. Self-Healing Schema Drift Endpoint (/api/v1/heal-drift)
      if (pathname === "/api/v1/heal-drift" && request.method === "POST") {
        const body = await readBoundedJson<{
          workspaceId?: string;
          profileId?: string;
          spec?: PipelineSpec;
          previousHeaders?: string[];
          isSample?: boolean;
          rawInput?: string;
          formatHint?: "auto" | "csv" | "tsv" | "json" | "jsonl" | "xlsx_base64";
          filename?: string;
          newHeaders?: string[];
          sampleRows?: Record<string, string>[];
          preferDeterministic?: boolean;
        }>(request);

        const workspaceId = resolveWorkspaceId(request, body.workspaceId);
        const stub = env.SYNC_PROFILES.getByName(workspaceId);

        let spec = body.spec;
        let previousHeaders = body.previousHeaders;

        if (!spec && body.profileId) {
          if (!privateWorkspace(workspaceId)) return jsonResponse({ error: "Private workspace required." }, 401);
          const saved = await stub.getProfile(body.profileId);
          if (!saved) {
            return jsonResponse({ error: `Saved profile "${body.profileId}" not found.` }, 404);
          }
          spec = saved.spec;
          previousHeaders = saved.headers;
        }

        if (!spec) {
          return jsonResponse({ error: "Provide an existing PipelineSpec or profileId to heal against drifted headers." }, 400);
        }

        let newHeaders = body.newHeaders ?? [];
        let sampleRows = body.sampleRows ?? [];

        if (typeof body.rawInput === "string" && body.rawInput.trim() !== "") {
          const parsed = parseTabularInput(body.rawInput, {
            formatHint: body.formatHint,
            filename: body.filename,
          });
          newHeaders = parsed.headers;
          sampleRows = parsed.rows.slice(0, 25);
        }

        if (newHeaders.length === 0) {
          return jsonResponse({ error: "No headers found in drifted supplier feed." }, 400);
        }

        const usage = usageFor(request, env, workspaceId);
        const entitlement = await usage.entitlement();
        const allowAi = body.isSample !== true && !containsBuiltInSample(sampleRows) && !body.preferDeterministic && entitlement.aiTokensUsed + 600 <= entitlement.aiTokensCap;

        const report = await healSchemaDrift({
          spec,
          previousHeaders,
          newHeaders,
          sampleRows,
          ai: env.AI,
          modelName: env.AI_MODEL,
          allowAi,
          reserveAi: async tokens => (await usage.ai(tokens)).allowed,
        });

        console.log(
          JSON.stringify({
            message: "healed schema drift",
            driftDetected: report.driftDetected,
            remappedCount: report.remappedColumns.length,
            verifiedZeroUnexpectedQuarantines: report.sampleVerification.verifiedZeroUnexpectedQuarantines,
          })
        );

        if (report.driftDetected && body.isSample !== true && !containsBuiltInSample(sampleRows)) {
          emitOpsTelemetry(request, ctx, {
            kind: "friction",
            route: "/api/v1/heal-drift",
            category: "verifier_fail",
            rule:
              report.unmappedFields.length > 0
                ? "schema_drift_unmapped"
                : "schema_drift_detected",
            message: `Schema drift detected: remapped=${report.remappedColumns.length}, unmapped=${report.unmappedFields.length}.`,
          });
        }

        const diagnostics = schemaDiagnostics(newHeaders, report.healedSpec, report.missingHeaders, report.remappedColumns);
        const { missingColumns, unmappedRequiredTargetFields } = diagnostics;
        const reason = missingColumns.length ? "csv_missing_columns" :
          unmappedRequiredTargetFields.length ? "csv_unmapped_required_fields" : "csv_schema_drift";
        return jsonResponse(report.driftDetected || reason !== "csv_schema_drift" ? {
          ...report,
          repairHint: {
            ...buildRepairHint(newHeaders, spec, "csv_schema_drift"),
            ...diagnostics,
            reason,
            recommendedAction: [
              missingColumns.length && `Restore missing headers: ${missingColumns.join(", ")}.`,
              unmappedRequiredTargetFields.length && `Add or map required fields: ${unmappedRequiredTargetFields.join(", ")}.`,
              "Verify suggested remaps before importing.",
            ].filter(Boolean).join(" "),
          },
          proUpgrade: buildMcpProUpgradePayload({ driftDetected: report.driftDetected }, env),
        } : report);
      }

      // 5. Saved Supplier Profiles CRUD in SyncProfileDO
      if (pathname === "/api/v1/profiles" && request.method === "POST") {
        const body = await readBoundedJson<{
          workspaceId?: string;
          id?: string;
          name?: string;
          targetPlatform?: TargetPlatform;
          headers?: string[];
          spec?: PipelineSpec;
        }>(request);

        if (!body.name || !body.spec) {
          return jsonResponse({ error: "Both profile name and compiled PipelineSpec are required." }, 400);
        }

        const workspaceId = resolveWorkspaceId(request, body.workspaceId);
        const stub = env.SYNC_PROFILES.getByName(workspaceId);
        if (!privateWorkspace(workspaceId)) return jsonResponse({ error: "Private workspace required." }, 401);
        const profile = await stub.saveProfile({
          id: body.id,
          name: body.name,
          targetPlatform: body.targetPlatform ?? body.spec.targetPlatform,
          headers: body.headers ?? [],
          spec: body.spec,
        });

        return jsonResponse({ workspaceId, profile }, 201);
      }

      if (pathname.startsWith("/api/v1/profiles/") && request.method === "DELETE") {
        const profileId = decodeURIComponent(pathname.slice("/api/v1/profiles/".length));
        const workspaceId = resolveWorkspaceId(request);
        const stub = env.SYNC_PROFILES.getByName(workspaceId);
        if (!privateWorkspace(workspaceId)) return jsonResponse({ error: "Private workspace required." }, 401);
        const deleted = await stub.deleteProfile(profileId);
        if (!deleted) {
          return jsonResponse({ error: `Profile "${profileId}" not found.` }, 404);
        }
        return jsonResponse({ deleted: true, profileId });
      }

      if (pathname === "/api/v1/billing/claim" && request.method === "POST") {
        const workspace = resolveWorkspaceId(request);
        const { checkoutId } = await readBoundedJson<{ checkoutId?: string }>(request);
        if (!privateWorkspace(workspace) || typeof checkoutId !== "string" ||
            !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(checkoutId)) {
          return jsonResponse({ error: "Private workspace and checkout reference required." }, 400);
        }
        const plan = await env.SYNC_PROFILES.getByName(BILLING_LEDGER).claimPurchase(checkoutId.toLowerCase(), workspace);
        if (plan) await env.SYNC_PROFILES.getByName(workspace).linkPurchases();
        return jsonResponse({ plan });
      }

      if (pathname === "/api/v1/billing/activate-license" && request.method === "POST") {
        const body = await readBoundedJson<{ licenseKey?: unknown; workspaceId?: unknown }>(request);
        const key = typeof body?.licenseKey === "string" ? body.licenseKey.trim() : "";
        const workspaceId = resolveWorkspaceId(request, body?.workspaceId);
        if (!privateWorkspace(workspaceId) ||
            workspaceId !== (request.headers.get("X-Workspace-Id") || body?.workspaceId)) {
          return jsonResponse({ error: "A valid standalone workspace ID is required." }, 400);
        }
        if (!/^CSYN-\S{1,250}$/.test(key)) {
          return jsonResponse({ error: "Enter a ClearSync key beginning with CSYN-." }, 400);
        }
        const result = await validatePolarLicense(key);
        if (result === "unavailable") return jsonResponse({ error: "License validation unavailable. Try again shortly." }, 503);
        if (result === "invalid" || (result.customer &&
            !await env.SYNC_PROFILES.getByName(BILLING_LEDGER).polarAccess(result.customer))) {
          return jsonResponse({ error: "This key is invalid or no longer active." }, 403);
        }
        const stub = env.SYNC_PROFILES.getByName(workspaceId);
        const entitlement = await stub.activatePolarPro(workspaceId, result.customer, result.expires);
        if (!entitlement) return jsonResponse({ error: "This workspace already uses another paid plan." }, 409);
        return jsonResponse({ ok: true, tier: entitlement.tier });
      }

      if (pathname === "/api/v1/webhooks/billing" && request.method === "POST") {
        // Direct legacy credentials are only for the separate marketplace integrations.
        const secret = (env as { BILLING_WEBHOOK_SECRET?: string }).BILLING_WEBHOOK_SECRET;
        const raw = await readWebhook(request);
        if (raw instanceof Response) return raw;
        if (!secret || !await verifyBillingSignature(request.headers, raw, secret)) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        const body = parseJson<{
          workspaceId: string;
          provider: "dodo" | "monday_marketplace";
          tier: PlanTier;
        }>(raw);
        const { workspaceId: id, provider, tier } = body ?? {};
        if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) ||
            !["dodo", "monday_marketplace"].includes(provider) ||
            !["free", "pro", "business"].includes(tier)) {
          return jsonResponse({ error: "Invalid billing event." }, 400);
        }
        const workspaceId = id;

        const stub = env.SYNC_PROFILES.getByName(workspaceId);
        const entitlement = await stub.applyBillingWebhook({
          workspaceId,
          provider,
          tier,
        });

        // A legacy tier update carries no paid order or receipt.
        return jsonResponse({ updated: true, entitlement });
      }

      return jsonResponse({ error: `Route not found: ${request.method} ${pathname}` }, 404);
      } catch (err) {
        if (err instanceof DatasetTooLarge) return jsonResponse({ error: err.message }, 413);
        if (err instanceof HttpError) {
          if (err.status >= 500) {
            reportUnhandledWorkerError(request, ctx, err, `${request.method} ${pathname}`);
          }
          return jsonResponse({ error: err.message }, err.status);
        }
        reportUnhandledWorkerError(request, ctx, err, `${request.method} ${pathname}`);
        const message = err instanceof Error ? err.message : String(err);
        console.error(
          JSON.stringify({
            message: "unhandled request error",
            method: request.method,
            path: pathname,
            error: message,
          })
        );
        return jsonResponse({ error: "Internal server error while processing ClearSync request." }, 500);
      }
    } catch (fatalErr) {
      reportUnhandledWorkerError(request, ctx, fatalErr, "top_level_fetch");
      return jsonResponse({ error: "Internal server error while processing ClearSync request." }, 500);
    }
  },
} satisfies ExportedHandler<ConversionBindings>;
