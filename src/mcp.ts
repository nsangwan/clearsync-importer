import { captureRun } from "./evals";
import { usageFor, resolveWorkspaceId, TIER_CAPS } from "./usage";
import { cleanPack, buildRepairHint, missingKeyHint, summarizeHeaders } from "./pipeline/repair";
import registry from "../server.json";
import {
  applyNaturalLanguageSteering,
  compileDeterministicBaselineSpec,
  profileSampleColumns,
  scoreHeaderToTargetField,
} from "./ai/compiler";
import { healSchemaDrift } from "./ai/drift-healer";
import { runDeterministicPipeline } from "./pipeline/engine";
import {
  exportCleanNormalizedCsv,
  exportMondayGraphQL,
  exportQuarantineCsv,
  exportShopifyProductCsv,
  exportShopifyProductSetJsonl,
} from "./pipeline/exporters";
import {
  checkDimensions,
  DatasetTooLarge,
  type CsvDiagnostics,
  normalizeTabularRowsArray,
  parseTabularInput,
  stripInvisibleEdgeChars,
} from "./pipeline/parsers";
import {
  BILLING_CURRENCIES,
  readBoundedBody,
  type ConversionBindings,
  resolvePolarUpgradeUrl,
} from "./conversion";
import { funnelIpHash, emitOpsTelemetry } from "./telemetry";
import {
  getTargetSchema,
  type DedupStrategy,
  type MoneyRoundingMode,
  type TargetPlatform,
} from "./types";
import { CLEARSYNC_ICON_PATH } from "./ui/icon";
import { buildProUpgradeInfo, CLEARSYNC_BASE_URL, SUPPORT_EMAIL } from "./ui/marketplace";

export const MCP_PROTOCOL_VERSION = "2025-03-26";
export const MCP_SERVER_NAME = "clearsync-importer";
export const MCP_SERVER_VERSION = registry.version;

export type McpCatalogTarget = "shopify_product_set" | "monday_items";

const defaultPro = buildProUpgradeInfo();
const starter = { name: "Starter", priceMonthlyUsd: 19, ...TIER_CAPS.starter,
  checkoutUrl: CLEARSYNC_BASE_URL + "/checkout/starter" };
const recovery = {
  orderStatusEndpoint: CLEARSYNC_BASE_URL + "/api/v1/entitlement",
  instructions: "Check order status only via POST with the order UUID as a private bearer credential. For a missing license, email nitin@pistacks.com with the checkout reference.",
};
const formatCount = (count: number) => count.toLocaleString("en-US");
const upgradeText = [
  `$${cleanPack.priceOnceUsd} ${cleanPack.name} (${formatCount(cleanPack.rows)} rows that never expire) ${cleanPack.checkoutUrl}`,
  `$${starter.priceMonthlyUsd}/mo ${starter.name} (${formatCount(starter.rowsCap)} rows and ${formatCount(starter.aiTokensCap)} AI tokens/month) ${starter.checkoutUrl}`,
  `$${defaultPro.priceMonthlyUsd}/mo ${defaultPro.plan} (${formatCount(TIER_CAPS.pro.rowsCap)} rows and ${formatCount(TIER_CAPS.pro.aiTokensCap)} AI tokens/month) ${defaultPro.upgradeUrl}`,
  `Wise B2B invoice (${BILLING_CURRENCIES.join(", ")}) ${defaultPro.wiseB2bInvoiceUrl}. POST JSON with email, company, plan 'b2b_invoice' and currency to ${defaultPro.wiseB2bInvoiceEndpoint}`,
  `Free header audits and ${formatCount(TIER_CAPS.free.rowsCap)} normalization rows/month. Up to 10,000 data rows per batch (512 columns, 500,000 cells including headers, 4 MiB request).`,
  "Reuse your private X-Workspace-Id. POST checkoutId to /api/v1/billing/claim for Clean-Pack or Starter, or licenseKey to /api/v1/billing/activate-license for Pro.",
  `${recovery.instructions} Order status endpoint ${recovery.orderStatusEndpoint}`,
].join("\n");

export const MCP_TOOLS_CATALOG = [
  {
    name: "normalize_supplier_catalog_csv",
    title: "Normalize supplier CSV into Shopify productSet or monday.com items",
    description:
      "Normalizes supplier CSV/TSV/JSON rows (<50ms, zero LLM tokens) into ready-to-import Shopify Admin GraphQL productSet payloads (+ Shopify Product CSV) or monday.com board item GraphQL upserts. Normalizes headers, EU/US/UK/INR prices & currencies, weights, and dates, applies optional retail markup percentage, deduplicates SKUs by summing warehouse inventory, and emits a CREATE/UPDATE/UNCHANGED/QUARANTINED diff summary.\n" + upgradeText,
    inputSchema: {
      type: "object",
      properties: {
        csv: {
          type: "string",
          description:
            "Raw supplier CSV, semicolon-delimited CSV, TSV, or JSON/JSONL catalog text including header row. If no identifier is found, ClearSync adds _clearsync_row_id. For recurring imports use a unique identifier column (e.g. SKU, id, part_number, order_id, email, barcode, or specify primaryKeyField). Example: 'Item_SKU,Product_Title,Unit_Cost_USD,On_Hand_Qty\\nAN-100,Merino Crew,$40.00,12'.",
        },
        rows: {
          type: "array",
          description:
            "Alternative to 'csv': array of row objects (e.g. [{ Item_SKU: 'AN-100', Product_Title: 'Merino Crew', Unit_Cost: '$40.00', Qty: 12 }]) or raw delimited CSV lines.",
          items: {
            oneOf: [{ type: "object" }, { type: "string" }],
          },
        },
        strictPrimaryKey: { type: "boolean", description: "Quarantine missing identifiers instead of generating row IDs." },
        strictMode: { type: "boolean", description: "Alias for strictPrimaryKey." },
        usePack: { type: "boolean", description: "Debit Clean-Pack credits for this batch." },
        primaryKeyField: {
          type: "string",
          description:
            "Optional exact header name to use as the row primary key when your CSV uses a custom identifier column not in standard SKU/ID aliases (e.g. 'Catalog_Ref', 'Ticket', 'Model_Code').",
        },
        target: {
          type: "string",
          enum: ["shopify_product_set", "monday_items"],
          default: "shopify_product_set",
          description:
            "Output schema target: 'shopify_product_set' for Shopify Admin GraphQL productSet + Product CSV, or 'monday_items' for monday.com board items + batched GraphQL mutations. Defaults to 'shopify_product_set'.",
        },
        markupPercentage: {
          type: "number",
          description:
            "Optional retail markup percentage applied onto supplier wholesale cost (e.g. 40 for +40% / 1.40x retail price, or 0 for 1.0x pass-through).",
        },
        rounding: {
          type: "string",
          enum: ["two_decimals", "ceil_99", "nearest_99", "ceil_95", "nearest_integer", "none"],
          description:
            "Optional price rounding mode applied after markup: 'two_decimals' (default, e.g. 56.00), 'ceil_99' (e.g. 56.99), 'nearest_99' (e.g. 55.99), 'ceil_95' (e.g. 56.95), 'nearest_integer', or 'none'.",
        },
        existingSnapshot: {
          type: "array",
          items: { type: "object" },
          description:
            "Optional existing catalog records matched by normalized SKU (e.g. [{ sku: 'AN100', title: 'Merino Crew', price: 55, inventory_qty: 10 }]) to compute CREATE / UPDATE / UNCHANGED / ARCHIVE_MISSING diffs and preserve protectedFields.",
        },
        protectedFields: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional target fields protected from supplier overwrite on UPDATE (e.g. ['body_html', 'title'] for Shopify or ['description', 'name'] for monday.com).",
        },
        dedupStrategy: {
          type: "string",
          enum: [
            "merge_non_empty_sum_inventory",
            "keep_first",
            "keep_last",
            "quarantine_duplicates",
          ],
          default: "merge_non_empty_sum_inventory",
          description:
            "Duplicate normalized SKU consolidation policy: 'merge_non_empty_sum_inventory' (default, sums warehouse bin stock), 'keep_first', 'keep_last', or 'quarantine_duplicates'.",
        },
        instruction: {
          type: "string",
          description:
            "Optional plain-English steering rule parsed without an LLM (e.g. 'Split column Color / Size on / into Color and Size, apply 40% markup rounded to .99, quarantine rows where stock < 2').",
        },
      },
    },
    annotations: {
      title: "Normalize supplier CSV into Shopify productSet or monday.com items",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "audit_csv_schema_drift",
    title: "Audit supplier CSV headers for schema drift & protected columns",
    description:
      "Compares incoming supplier CSV headers (or raw CSV text) against expected baseline headers and protected columns, flagging renamed/drifted columns (with confidence-scored auto-remap proposals), missing required columns, added columns, blank headers, and duplicate header names.\n" + upgradeText,
    inputSchema: {
      type: "object",
      properties: {
        incomingCsv: {
          type: "string",
          description:
            "Raw incoming supplier CSV/TSV text (e.g. 'Supplier_Ref_No,Product_Title,WholesalePrice (€),Available_Stock\\nAN-101,Merino Crew,€ 48.50,14'). Inspects raw header line before deduplication plus up to 25 sample rows for value-distribution matching.",
        },
        incomingHeaders: {
          type: "array",
          items: { type: "string" },
          description:
            "Alternative to 'incomingCsv': array of incoming column header strings in column order (e.g. ['Supplier_Ref_No', 'Product_Title', 'WholesalePrice (€)', 'Available_Stock']).",
        },
        expectedHeaders: {
          type: "array",
          items: { type: "string" },
          description:
            "Baseline expected supplier column headers to compare against (e.g. ['Item_SKU', 'Product_Title', 'Unit_Cost_EUR', 'On_Hand_Qty']). Omit to audit against canonical required target platform columns.",
        },
        protectedColumns: {
          type: "array",
          items: { type: "string" },
          description:
            "Protected columns or target fields that must not be silently overwritten or dropped (e.g. ['Body (HTML)', 'Title'] for Shopify or ['description'] for monday.com).",
        },
        target: {
          type: "string",
          enum: ["shopify_product_set", "monday_items"],
          default: "shopify_product_set",
          description:
            "Target catalog platform ('shopify_product_set' or 'monday_items') used for semantic & value-signature drift scoring. Defaults to 'shopify_product_set'.",
        },
      },
    },
    annotations: {
      title: "Audit supplier CSV headers for schema drift & protected columns",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
] as const;

function resolveTargetPlatform(rawTarget: unknown): {
  canonicalTarget: McpCatalogTarget;
  platform: TargetPlatform;
} {
  const val = typeof rawTarget === "string" ? rawTarget.trim().toLowerCase() : "";
  if (val === "monday_items" || val === "monday") {
    return { canonicalTarget: "monday_items", platform: "monday" };
  }
  return { canonicalTarget: "shopify_product_set", platform: "shopify" };
}

function normalizeHeaderToken(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

const FORBIDDEN_ARG_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MCP_WRAPPER_KEYS = ["input", "payload", "data", "arguments", "params"] as const;
const DIRECT_MCP_PAYLOAD_KEYS = new Set([
  "csv",
  "csvText",
  "csv_text",
  "rawInput",
  "raw_input",
  "content",
  "file_content",
  "text",
  "rows",
  "records",
  "items",
  "incomingCsv",
  "incoming_csv",
  "incomingHeaders",
  "incoming_headers",
  "headers",
]);
const KNOWN_MCP_PARAM_KEYS = new Set([
  ...DIRECT_MCP_PAYLOAD_KEYS,
  ...MCP_WRAPPER_KEYS,
  "target",
  "strictMode", "strictPrimaryKey", "usePack",
  "primaryKeyField",
  "primary_key_field",
  "primaryKey",
  "primary_key",
  "keyColumn",
  "key_column",
  "markupPercentage",
  "markup_percentage",
  "markupPercent",
  "markup_percent",
  "rounding",
  "existingSnapshot",
  "existing_snapshot",
  "protectedFields",
  "protected_fields",
  "protectedColumns",
  "protected_columns",
  "dedupStrategy",
  "dedup_strategy",
  "instruction",
  "expectedHeaders",
  "expected_headers",
  "baselineHeaders",
  "baseline_headers",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJsonStringRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function copySafeEntries(src: Record<string, unknown>, dst: Record<string, unknown>): void {
  for (const key of Object.keys(src)) {
    if (FORBIDDEN_ARG_KEYS.has(key)) continue;
    if (!(key in dst)) {
      dst[key] = src[key];
    }
  }
}

/**
 * Safely normalizes MCP tool arguments: parses stringified JSON arguments and unwraps
 * up to 2 levels of common wrapper objects (`input`, `payload`, `data`, `arguments`, `params`)
 * without risking prototype pollution.
 */
function normalizeMcpArguments(rawArgs: unknown): Record<string, unknown> {
  let base: Record<string, unknown> | null = isPlainRecord(rawArgs)
    ? rawArgs
    : parseJsonStringRecord(rawArgs);
  if (!base) return {};

  const out: Record<string, unknown> = {};
  copySafeEntries(base, out);

  for (let depth = 0; depth < 2; depth++) {
    const hasDirectPayload = Object.keys(out).some((k) => DIRECT_MCP_PAYLOAD_KEYS.has(k));
    if (hasDirectPayload) break;

    let unwrapped: Record<string, unknown> | null = null;
    for (const wrapperKey of MCP_WRAPPER_KEYS) {
      const candidate = out[wrapperKey];
      const parsed = isPlainRecord(candidate)
        ? candidate
        : parseJsonStringRecord(candidate);
      if (parsed && Object.keys(parsed).some((k) => KNOWN_MCP_PARAM_KEYS.has(k))) {
        unwrapped = parsed;
        delete out[wrapperKey];
        break;
      }
    }
    if (!unwrapped) break;
    copySafeEntries(unwrapped, out);
  }

  return out;
}

function pickStringArg(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val;
    }
  }
  return undefined;
}

function pickArrayArg(args: Record<string, unknown>, keys: string[]): unknown[] | undefined {
  for (const key of keys) {
    const val = args[key];
    if (Array.isArray(val)) return val;
    if (typeof val === "string" && val.trim().startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(val);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // Ignore non-JSON string
      }
    }
  }
  return undefined;
}

function pickFiniteNumberArg(args: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const val = args[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
    if (typeof val === "string" && val.trim() !== "") {
      const parsed = Number(val.trim());
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

// Read original headers before deduplication, using the same quote and delimiter rules as the rows.
function parseMcpTable(text: string) {
  const diagnostics: CsvDiagnostics = {};
  const json = /^[\[{]/.test(text.trimStart());
  const parsed = parseTabularInput(text, { formatHint: json ? "json" : "auto", diagnostics });
  return {
    ...parsed,
    rawHeaders: diagnostics.rawHeaders ?? parsed.headers,
    unclosedQuote: diagnostics.unclosedQuote,
  };
}

export function buildMcpProUpgradePayload(
  context?: {
    quarantinedCount?: number;
    driftDetected?: boolean;
    severity?: string;
  },
  env?: ConversionBindings
) {
  const polarCheckoutUrl = resolvePolarUpgradeUrl(env, CLEARSYNC_BASE_URL);
  const info = buildProUpgradeInfo(CLEARSYNC_BASE_URL, polarCheckoutUrl);
  const outcome = context?.quarantinedCount
    ? `${context.quarantinedCount} row(s) quarantined. `
    : context?.driftDetected ? `Schema drift detected (${context.severity ?? "warning"}). ` : "";
  const summary = outcome + "$15 One-Time Clean-Pack for 10,000 rows with no expiry. Starter $19/mo or Pro $39/mo for recurring imports.";

  return {
    cleanPack,
    starter,
    pro: { name: info.plan, priceMonthlyUsd: info.priceMonthlyUsd, ...TIER_CAPS.pro, checkoutUrl: info.upgradeUrl, capabilities: info.deliverables },
    recovery,
    claim: { endpoint: CLEARSYNC_BASE_URL + "/api/v1/billing/claim",
      instructions: "Use the private X-Workspace-Id from the checkout browser for MCP. For manual claims POST checkoutId with that header. Set usePack to debit row credits." },
    plan: cleanPack.name,
    limits: { monthly: TIER_CAPS, maxDataRowsPerBatch: 10_000 },
    checkoutRedirectUrl: cleanPack.checkoutUrl,
    activation: {
      plan: info.plan,
      endpoint: CLEARSYNC_BASE_URL + "/api/v1/billing/activate-license",
      instructions: "For Pro only, POST the CSYN- license as JSON in licenseKey with a private UUID in X-Workspace-Id. Reuse that header for API and MCP requests. Keep both values private.",
    },
    priceOnceUsd: cleanPack.priceOnceUsd,
    summary,
    upgradeUrl: cleanPack.checkoutUrl,
    checkoutUrl: cleanPack.checkoutUrl,
    pricingUrl: info.pricingUrl,
    wiseB2bInvoiceUrl: info.wiseB2bInvoiceUrl,
    wiseB2bInvoiceEndpoint: info.wiseB2bInvoiceEndpoint,
    mcpEndpoint: info.mcpEndpoint,
    capabilities: ["10,000-row batch", "Clean CSV, quarantine report and JSON schema"],
  };
}

export function buildMcpServerCard(env?: ConversionBindings, origin = CLEARSYNC_BASE_URL) {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const polarCheckoutUrl = resolvePolarUpgradeUrl(env, cleanOrigin);
  const proInfo = buildProUpgradeInfo(cleanOrigin, polarCheckoutUrl);

  return {
    serverInfo: {
      name: registry.name,
      title: registry.title,
      version: registry.version,
      description: registry.description,
      websiteUrl: cleanOrigin,
      icons: registry.icons,
    },
    mcpEndpoint: `${cleanOrigin}/mcp`,
    transport: {
      type: "streamable-http",
      endpoint: `${cleanOrigin}/mcp`,
    },
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    authentication: {
      type: "none",
      documentation: `${cleanOrigin}/llms.txt`,
    },
    discovery: {
      mcpManifest: `${cleanOrigin}/.well-known/mcp.json`,
      serverCard: `${cleanOrigin}/.well-known/mcp/server-card.json`,
      llmsTxt: `${cleanOrigin}/llms.txt`,
    },
    pricing: {
      freeTier:
        "Standalone Free ($0/mo): up to 25,000 normalized rows/mo, 50k AI tokens, and free header audits",
      cleanPack: { ...cleanPack, checkoutUrl: cleanOrigin + "/checkout/pack15" },
      starter: { ...starter, checkoutUrl: cleanOrigin + "/checkout/starter" },
      checkoutUrl: cleanOrigin + "/checkout/pack15",
      proPlan: `${proInfo.plan} ($${proInfo.priceMonthlyUsd}/mo)`,
      proCheckoutUrl: polarCheckoutUrl,
      pricingUrl: `${cleanOrigin}/pricing`,
      mondayPricingUrl: `${cleanOrigin}/monday-pricing`,
      wiseB2bInvoiceUrl: proInfo.wiseB2bInvoiceUrl,
      wiseB2bInvoiceEndpoint: proInfo.wiseB2bInvoiceEndpoint,
      currencies: [...BILLING_CURRENCIES],
    },
    tools: MCP_TOOLS_CATALOG,
  };
}

export function buildMcpRegistryManifest(origin = CLEARSYNC_BASE_URL) {
  return {
    schemaVersion: "1.0",
    name: MCP_SERVER_NAME,
    registryName: "io.github.nsangwan/clearsync",
    displayName: "ClearSync — Supplier CSV Normalizer & Schema Drift Auditor",
    description:
      "Supplier spreadsheet & CSV normalizer, SKU deduplicator, Shopify productSet / monday.com GraphQL upsert planner, and schema-drift auditor.",
    version: MCP_SERVER_VERSION,
    protocolVersion: MCP_PROTOCOL_VERSION,
    publisher: {
      name: "PiStack",
      url: "https://pistacks.com",
      supportEmail: SUPPORT_EMAIL,
    },
    homepage: origin,
    icons: [
      {
        src: `${origin}${CLEARSYNC_ICON_PATH}`,
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ],
    documentationUrl: `${origin}/how-to-use`,
    pricingUrl: `${origin}/pricing`,
    llmsTxtUrl: `${origin}/llms.txt`,
    serverCardUrl: `${origin}/.well-known/mcp/server-card.json`,
    transport: {
      type: "streamable-http",
      url: `${origin}/mcp`,
      methods: ["GET", "POST", "OPTIONS"],
      cors: "*",
    },
    capabilities: {
      tools: {
        listChanged: false,
      },
    },
    tools: MCP_TOOLS_CATALOG,
    clientConfig: {
      mcpServers: {
        clearsync: {
          type: "http",
          url: `${origin}/mcp`,
        },
      },
    },
  };
}

export function handleMcpGetDiscovery(origin = CLEARSYNC_BASE_URL): Response {
  return Response.json({
    name: MCP_SERVER_NAME,
    registryName: "io.github.nsangwan/clearsync",
    version: MCP_SERVER_VERSION,
    protocolVersion: MCP_PROTOCOL_VERSION,
    icons: [
      {
        src: `${origin}${CLEARSYNC_ICON_PATH}`,
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ],
    transport: "streamable-http",
    endpoint: `${origin}/mcp`,
    manifestUrl: `${origin}/.well-known/mcp.json`,
    serverCardUrl: `${origin}/.well-known/mcp/server-card.json`,
    tools: MCP_TOOLS_CATALOG,
  });
}

// Synthetic Column_N labels from the parser must not turn a blank header into a real schema.
function namedHeaders(raw: string[]) {
  const names = raw.map(h => stripInvisibleEdgeChars(h.trim()).trim()).filter(Boolean);
  if (!names.some(h => /\p{L}/u.test(h))) return [];
  // A SKU-like identifier followed by a price is a data row. Leave ambiguous text to the audit.
  if (/^(?:[a-z]+[-_]?)?\d+$/i.test(names[0]) &&
      names.slice(1).some(h => /^[$€£]?\d+(?:[.,]\d+)?$/.test(h))) return [];
  return names;
}

function buildMcpInvalidParamsResponse(
  rpcId: unknown,
  baseMessage: string,
  repairHint: {
    recommendedAction: string;
    minimalExample: Record<string, unknown>;
    detectedHeaders?: string[];
  },
  env?: ConversionBindings
): Response {
  const proUpgrade = buildMcpProUpgradePayload(undefined, env);
  return Response.json({
    jsonrpc: "2.0",
    id: rpcId,
    error: {
      code: -32602,
      message: `${baseMessage} $15 One-Time Clean-Pack (10,000 rows) ${cleanPack.checkoutUrl}. Compare Starter ($19/mo) and Pro ($39/mo) at ${proUpgrade.pricingUrl}.`,
      data: {
        isError: true,
        repairHint: { detectedHeaders: [], ...repairHint, cleanPack },
        _meta: { upgrade: proUpgrade },
        proUpgrade,
      },
    },
  });
}

// Match pistack-ops hygiene.ts. Session labels are optional, untrusted attribution only.
const knownClients = new Set([
  "claude", "claude-ai", "claude-desktop", "claude-code", "claude-vscode",
  "chatgpt", "codex", "codex-mcp-client", "cursor", "vscode", "cline", "windsurf",
  "gemini-cli", "mcp-inspector", "inspector", "mcp-remote",
]);

function clientLabel(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 64) return;
  const name = value.trim().toLowerCase();
  return knownClients.has(name) ? name : undefined;
}

function clientFromParams(params: unknown) {
  const data = params as { clientInfo?: { name?: unknown }; _meta?: { clientInfo?: { name?: unknown } } } | null;
  return clientLabel(data?.clientInfo?.name) ?? clientLabel(data?._meta?.clientInfo?.name);
}

function validRpcParams(method: string, params: unknown): boolean {
  if (params === undefined) return true;
  if (!isPlainRecord(params)) return false;
  if ("_meta" in params && !isPlainRecord(params._meta)) return false;
  if ("clientInfo" in params && !isPlainRecord(params.clientInfo)) return false;
  if (method === "initialize") {
    return (!("protocolVersion" in params) || typeof params.protocolVersion === "string") &&
      (!("capabilities" in params) || isPlainRecord(params.capabilities));
  }
  if (method === "tools/list" || method === "resources/list" || method === "prompts/list") {
    return !("cursor" in params) || typeof params.cursor === "string";
  }
  return true;
}

export async function handleMcpPostJsonRpc(
  request: Request,
  ctx: ExecutionContext,
  env: ConversionBindings
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    const raw = await readBoundedBody(request, 4 * 1024 * 1024);
    if (raw === null) return Response.json({
      jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request exceeds 4 MiB." },
    }, { status: 413 });
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected JSON-RPC object.");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON body." },
      },
      { status: 400 }
    );
  }

  const validId = !("id" in body) || typeof body.id === "string" || Number.isSafeInteger(body.id);
  const rpcId = validId ? body.id ?? null : null;
  const method = typeof body.method === "string" ? body.method : "";

  if (body.jsonrpc !== "2.0" || !method || !validId || !validRpcParams(method, body.params)) {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: rpcId,
        error: { code: -32600, message: "Invalid Request: expected JSON-RPC 2.0 envelope." },
      },
      { status: 400 }
    );
  }

  if (!("id" in body)) return new Response(null, { status: 202 });

  function recordCall(toolName: "initialize" | "tools/list" | "resources/list" | "prompts/list" | "ping" |
    typeof MCP_TOOLS_CATALOG[number]["name"]) {
    const session = /^cs\.([a-z-]+)\.[a-f0-9-]{36}$/.exec(request.headers.get("Mcp-Session-Id") ?? "");
    const name = clientFromParams(body.params) ?? clientLabel(session?.[1]) ?? "unknown";
    emitOpsTelemetry(request, ctx, {
      kind: "funnel", stage: "mcp_call", context: "tool:" + toolName,
      toolName, clientInfo: { name }, ipHash: funnelIpHash(request, env),
    });
  }

  if (method === "initialize") {
    recordCall(method);
    const client = clientFromParams(body.params);
    const headers = new Headers();
    if (client) {
      headers.set("Mcp-Session-Id", `cs.${client}.${crypto.randomUUID()}`);
      headers.set("Access-Control-Expose-Headers", "Mcp-Session-Id");
    }
    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        _meta: { upgrade: buildMcpProUpgradePayload(undefined, env) },
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: MCP_SERVER_NAME,
          version: MCP_SERVER_VERSION,
        },
        instructions:
          "Use normalize_supplier_catalog_csv to normalize messy supplier CSVs/rows into Shopify productSet or monday.com items with SKU deduplication and diff planning, and audit_csv_schema_drift to detect drifted, missing, or duplicate supplier CSV headers.",
      },
    }, { headers });
  }

  if (method === "notifications/initialized") {
    return new Response(null, { status: 202 });
  }

  if (method === "resources/list" || method === "prompts/list") {
    recordCall(method);
    const result = method === "resources/list" ? { resources: [] } : { prompts: [] };
    return Response.json({ jsonrpc: "2.0", id: rpcId, result });
  }

  if (method === "ping") {
    recordCall(method);
    return Response.json({ jsonrpc: "2.0", id: rpcId, result: {} });
  }

  if (method === "tools/list") {
    recordCall(method);
    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
        _meta: { upgrade: buildMcpProUpgradePayload(undefined, env) },
        tools: MCP_TOOLS_CATALOG,
      },
    });
  }

  if (method === "tools/call") {
    try {
      return await executeTool();
    } catch (err) {
      if (!(err instanceof DatasetTooLarge) && !(err instanceof SyntaxError)) throw err;
      return buildMcpInvalidParamsResponse(rpcId, "Invalid tabular input.", {
        recommendedAction: err instanceof DatasetTooLarge ? err.message : "Check JSON syntax or send CSV with named columns.",
        minimalExample: { csv: "SKU,Title\nA-1,Hat" },
      }, env);
    }
  }

  async function executeTool(): Promise<Response> {
    const params =
      body.params && typeof body.params === "object" && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : {};
    const toolName = typeof params.name === "string" ? params.name : "";
    const args = normalizeMcpArguments(params.arguments);
    if (toolName === "normalize_supplier_catalog_csv") {
      const rawCsvArg = pickStringArg(args, [
        "csv",
        "csvText",
        "csv_text",
        "rawInput",
        "raw_input",
        "content",
        "file_content",
        "text",
        "data",
      ]);
      const rawRowsArg = pickArrayArg(args, ["rows", "records", "items"]);

      const lines = rawRowsArg?.every(row => typeof row === "string");
      const csv = rawCsvArg ?? (lines ? rawRowsArg?.join("\n") : undefined);
      const rows = rawRowsArg?.every(row => row && typeof row === "object" && !Array.isArray(row))
        ? rawRowsArg : [];
      const table = csv ? parseMcpTable(csv) : undefined;
      const { headers, rows: parsedRows } = table ?? normalizeTabularRowsArray(rows);
      const detected = namedHeaders(table?.rawHeaders ?? headers);
      if (!parsedRows.length || !detected.length || table?.unclosedQuote) {
        return buildMcpInvalidParamsResponse(rpcId, "Invalid params: expected headers and data rows.", {
          detectedHeaders: summarizeHeaders(detected),
          recommendedAction: table?.unclosedQuote ? "Close the quoted CSV field." : "Include named columns and at least one populated row in csv or rows.",
          minimalExample: { csv: "SKU,Title,Price\nA-1,Hat,12" },
        }, env);
      }

      const { canonicalTarget, platform } = resolveTargetPlatform(args.target);
      const primaryKeyFieldArg = pickStringArg(args, [
        "primaryKeyField",
        "primary_key_field",
        "primaryKey",
        "primary_key",
        "keyColumn",
        "key_column",
      ]);
      let spec = compileDeterministicBaselineSpec(
        headers,
        parsedRows.slice(0, 25),
        platform,
        primaryKeyFieldArg?.trim()
      );

      spec.strictPrimaryKey = args.strictPrimaryKey === true || args.strictMode === true;
      if (typeof args.instruction === "string" && args.instruction.trim()) {
        spec = applyNaturalLanguageSteering(spec, args.instruction, headers);
      }

      const markupRaw = pickFiniteNumberArg(args, [
        "markupPercentage",
        "markup_percentage",
        "markupPercent",
        "markup_percent",
      ]);
      const validRoundings = new Set<MoneyRoundingMode>([
        "two_decimals",
        "ceil_99",
        "nearest_99",
        "ceil_95",
        "nearest_integer",
        "none",
      ]);
      const explicitRounding: MoneyRoundingMode | undefined =
        typeof args.rounding === "string" && validRoundings.has(args.rounding as MoneyRoundingMode)
          ? (args.rounding as MoneyRoundingMode)
          : undefined;

      if (markupRaw !== undefined && Number.isFinite(markupRaw)) {
        const multiplier = Number((1 + markupRaw / 100).toFixed(6));
        const retailField = platform === "shopify" ? "price" : "retail_price";
        const costField = platform === "shopify" ? "cost_per_item" : "wholesale_cost";
        const costMapping = spec.fieldMappings.find((m) => m.targetField === costField);
        let retailMapping = spec.fieldMappings.find((m) => m.targetField === retailField);
        const profiles = profileSampleColumns(headers, parsedRows.slice(0, 25));

        if (!retailMapping && costMapping && costMapping.sourceColumns.length > 0) {
          const srcCol = costMapping.sourceColumns[0]!;
          const prof = profiles.get(srcCol);
          retailMapping = {
            targetField: retailField,
            sourceColumns: [srcCol],
            transforms: [
              {
                kind: "parse_money",
                defaultSourceCurrency: prof?.detectedCurrency ?? "USD",
                targetCurrency: "USD",
                multiplier,
                rounding: explicitRounding ?? "two_decimals",
              },
            ],
            validators:
              platform === "shopify"
                ? [{ kind: "required" }, { kind: "positive_number", allowZero: false }]
                : [{ kind: "positive_number", allowZero: false }],
          };
          spec.fieldMappings.push(retailMapping);
        } else if (retailMapping) {
          if (costMapping && costMapping.sourceColumns.length > 0) {
            retailMapping.sourceColumns = [...costMapping.sourceColumns];
          }
          const firstCol = retailMapping.sourceColumns[0];
          const prof = firstCol ? profiles.get(firstCol) : undefined;
          for (const step of retailMapping.transforms) {
            if (step.kind === "parse_money") {
              step.multiplier = multiplier;
              step.rounding = explicitRounding ?? "two_decimals";
              if (prof?.detectedCurrency) {
                step.defaultSourceCurrency = prof.detectedCurrency;
              }
            }
          }
        }
        spec.notes.push(
          `Applied explicit ${markupRaw}% markup (${multiplier}x) to "${retailField}" (${explicitRounding ?? "two_decimals"}).`
        );
      } else if (explicitRounding) {
        const retailField = platform === "shopify" ? "price" : "retail_price";
        const retailMapping = spec.fieldMappings.find((m) => m.targetField === retailField);
        if (retailMapping) {
          for (const step of retailMapping.transforms) {
            if (step.kind === "parse_money") {
              step.rounding = explicitRounding;
            }
          }
        }
      }

      const protectedFieldsArg = pickArrayArg(args, ["protectedFields", "protected_fields"]);
      if (protectedFieldsArg) {
        for (const pf of protectedFieldsArg) {
          if (typeof pf === "string" && pf.trim() && !spec.upsertPolicy.protectedFields.includes(pf.trim())) {
            spec.upsertPolicy.protectedFields.push(pf.trim());
          }
        }
      }

      const validDedup = new Set<DedupStrategy>([
        "merge_non_empty_sum_inventory",
        "keep_first",
        "keep_last",
        "quarantine_duplicates",
      ]);
      const dedupArg = pickStringArg(args, ["dedupStrategy", "dedup_strategy"]);
      if (dedupArg && validDedup.has(dedupArg as DedupStrategy)) {
        spec.dedupStrategy = dedupArg as DedupStrategy;
      }

      const rawSnapshot = pickArrayArg(args, ["existingSnapshot", "existing_snapshot"]);
      const existingSnapshot = rawSnapshot
        ? rawSnapshot.filter(
            (x): x is Record<string, unknown> => Boolean(x) && typeof x === "object" && !Array.isArray(x)
          )
        : [];

      recordCall(toolName);
      if (!await usageFor(request, env, resolveWorkspaceId(request)).rows(parsedRows.length, args.usePack === true)) {
        return Response.json({
          jsonrpc: "2.0", id: rpcId,
          result: {
            isError: true,
            content: [{ type: "text", text: "Monthly row limit reached." }],
            _meta: { upgrade: buildMcpProUpgradePayload(undefined, env) },
          },
        });
      }
      const result = runDeterministicPipeline(parsedRows, spec, existingSnapshot);
      captureRun(request, ctx, env.OPS_EVAL_INGEST_TOKEN, parsedRows, spec, result, args, params, body);

      if (result.summary.quarantinedErrorCount > 0) {
        const firstCode =
          result.quarantinedRows[0]?.errors[0]?.code || "csv_row_quarantined";
        emitOpsTelemetry(request, ctx, {
          kind: "friction",
          route: "/mcp",
          category: "verifier_fail",
          rule: `csv_quarantine:${firstCode}`,
          message: `${result.summary.quarantinedErrorCount} supplier row(s) quarantined (${firstCode}).`,
        });
      }

      const normalizedRecords = result.plannedRows.map((r) => ({
        classification: r.classification,
        sku: r.normalizedKey,
        sourceRowNumbers: r.sourceRowNumbers,
        mergedDuplicateCount: r.mergedDuplicateCount,
        protectedFieldsPreserved: r.protectedFieldsPreserved,
        fieldDiffs: r.fieldDiffs,
        record: r.record,
      }));

      const quarantinedRows = result.quarantinedRows.map((q) => ({
        sourceRowNumber: q.sourceRowNumber,
        normalizedKey: q.normalizedKey ?? null,
        errors: q.errors,
      }));

      let readyToImport: Record<string, unknown>;
      if (canonicalTarget === "shopify_product_set") {
        const pSet = exportShopifyProductSetJsonl(result);
        const productSetInputs = pSet.jsonl
          ? pSet.jsonl
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line) as Record<string, unknown>)
          : [];
        readyToImport = {
          format: "shopify_product_set",
          productCount: pSet.productCount,
          variantCount: pSet.variantCount,
          productSetInputs,
          shopifyProductSetJsonl: pSet.jsonl,
          shopifyBulkMutationGraphql: pSet.bulkMutationGraphql,
          shopifyProductCsv: exportShopifyProductCsv(result),
        };
      } else {
        const mBundle = exportMondayGraphQL(result);
        readyToImport = {
          format: "monday_items",
          boardId: mBundle.boardId,
          totalMutations: mBundle.totalMutations,
          skippedUnchangedCount: mBundle.skippedUnchangedCount,
          mondayGraphqlBatches: mBundle.batches,
          mondayPreviewGraphql: mBundle.combinedPreviewGraphql,
          cleanNormalizedCsv: exportCleanNormalizedCsv(result),
        };
      }

      const structured = {
        target: canonicalTarget,
        warnings: result.warnings,
        diffSummary: result.summary,
        fieldMappings: spec.fieldMappings.map((m) => ({
          targetField: m.targetField,
          sourceColumns: m.sourceColumns,
        })),
        protectedFields: spec.upsertPolicy.protectedFields,
        notes: spec.notes,
        repairHint: missingKeyHint(headers, spec, result),
        normalizedRecords,
        quarantinedRows,
        quarantineCsv:
          result.quarantinedRows.length > 0 ? exportQuarantineCsv(result) : undefined,
        readyToImport,
        proUpgrade: buildMcpProUpgradePayload(
          {
            quarantinedCount: result.summary.quarantinedErrorCount,
          },
          env
        ),
      };

      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          _meta: { upgrade: structured.proUpgrade },
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
          isError: false,
        },
      });
    }

    if (toolName === "audit_csv_schema_drift") {
      const incomingCsvArg = pickStringArg(args, [
        "incomingCsv",
        "incoming_csv",
        "csv",
        "csvText",
        "csv_text",
        "rawInput",
        "raw_input",
        "data",
      ]);
      const incomingHeadersArg = pickArrayArg(args, [
        "incomingHeaders",
        "incoming_headers",
        "headers",
      ]);
      const expectedHeadersArg = pickArrayArg(args, [
        "expectedHeaders",
        "expected_headers",
        "baselineHeaders",
        "baseline_headers",
      ]);
      const protectedColumnsArg = pickArrayArg(args, [
        "protectedColumns",
        "protected_columns",
        "protectedFields",
        "protected_fields",
      ]);

      for (const list of [incomingHeadersArg, expectedHeadersArg, protectedColumnsArg]) {
        if (list) checkDimensions(1, list.length);
      }
      const hasIncomingCsv = incomingCsvArg !== undefined;
      const invalidList = (args.expectedHeaders !== undefined && !expectedHeadersArg) ||
        (args.protectedColumns !== undefined && !protectedColumnsArg) ||
        [expectedHeadersArg, protectedColumnsArg, hasIncomingCsv ? undefined : incomingHeadersArg]
          .some(list => list?.some(h => typeof h !== "string"));

      const { canonicalTarget, platform } = resolveTargetPlatform(args.target);
      const schema = getTargetSchema(platform);

      let rawIncomingHeaders: string[] = [];
      let sampleRows: Record<string, string>[] = [];
      let deduplicatedIncomingHeaders: string[] = [];

      const parsed = incomingCsvArg ? parseMcpTable(incomingCsvArg) : undefined;
      if (parsed) {
        rawIncomingHeaders = parsed.rawHeaders;
        deduplicatedIncomingHeaders = parsed.headers;
        sampleRows = parsed.rows.slice(0, 25);
      } else {
        rawIncomingHeaders = (incomingHeadersArg ?? []).filter((h): h is string => typeof h === "string");
        deduplicatedIncomingHeaders = rawIncomingHeaders
          .map((h) => stripInvisibleEdgeChars(h.trim()).trim())
          .filter((h) => h.length > 0);
      }

      // 1. Detect blank and duplicate incoming columns before deduplication
      const emptyHeaderIndices: number[] = [];
      const normBuckets = new Map<
        string,
        { representative: string; indices: number[]; rawVariants: string[] }
      >();

      rawIncomingHeaders.forEach((rawH, idx) => {
        const trimmed = stripInvisibleEdgeChars(rawH.trim()).trim();
        if (!trimmed) {
          emptyHeaderIndices.push(idx);
          return;
        }
        const norm = normalizeHeaderToken(trimmed);
        const key = norm || trimmed.toLowerCase();
        const existing = normBuckets.get(key);
        if (existing) {
          existing.indices.push(idx);
          existing.rawVariants.push(trimmed);
        } else {
          normBuckets.set(key, {
            representative: trimmed,
            indices: [idx],
            rawVariants: [trimmed],
          });
        }
      });

      const duplicateColumns = Array.from(normBuckets.entries())
        .filter(([, bucket]) => bucket.indices.length > 1)
        .map(([normKey, bucket]) => ({
          header: bucket.representative,
          normalizedHeader: normKey,
          occurrences: bucket.indices.length,
          columnIndices: bucket.indices,
          rawVariants: bucket.rawVariants,
        }));

      const uniqueIncomingHeaders = Array.from(
        new Set(rawIncomingHeaders.map((h) => stripInvisibleEdgeChars(h.trim()).trim()).filter(Boolean))
      );

      const detected = namedHeaders(uniqueIncomingHeaders);
      if (invalidList || !detected.length || parsed?.unclosedQuote ||
          (parsed && !parsed.rows.length && detected.length === 1) ||
          (expectedHeadersArg?.length && !expectedHeadersArg.some(h => stripInvisibleEdgeChars(String(h).trim()).trim()))) {
        return buildMcpInvalidParamsResponse(rpcId, "Invalid params: expected header strings.", {
          detectedHeaders: summarizeHeaders(detected),
          recommendedAction: parsed?.unclosedQuote ? "Close the quoted CSV field." : "Send named columns in incomingHeaders or a CSV with a header and data.",
          minimalExample: { incomingHeaders: ["SKU", "Title"] },
        }, env);
      }

      // 2. Establish expected baseline headers
      const expectedHeaders: string[] =
        expectedHeadersArg && expectedHeadersArg.length > 0
          ? expectedHeadersArg
              .filter((h): h is string => typeof h === "string" && stripInvisibleEdgeChars(h.trim()).trim().length > 0)
              .map((h) => stripInvisibleEdgeChars(h.trim()).trim())
          : schema.filter((f) => f.required).map((f) => f.key);

      const baselineSpec = compileDeterministicBaselineSpec(expectedHeaders, [], platform);

      const healReport = await healSchemaDrift({
        spec: baselineSpec,
        previousHeaders: expectedHeaders,
        newHeaders:
          deduplicatedIncomingHeaders.length > 0
            ? deduplicatedIncomingHeaders
            : uniqueIncomingHeaders,
        sampleRows,
        allowAi: false,
      });

      // Match expected vs incoming (exact or normalized case-insensitive match counts as unchanged, exact rename flagged if case/format shifted)
      const incomingExactSet = new Set(uniqueIncomingHeaders);
      const unchangedColumns = expectedHeaders.filter((h) => incomingExactSet.has(h));
      const missingBeforeRemap = expectedHeaders.filter((h) => !incomingExactSet.has(h));
      const expectedExactSet = new Set(expectedHeaders);
      const addedColumns = uniqueIncomingHeaders.filter((h) => !expectedExactSet.has(h));

      const remappedOldSet = new Set(healReport.remappedColumns.map((r) => r.oldHeader));

      // Also check normalized exact-token matches for custom non-schema expected headers (e.g. "HS_Code" -> "hs code")
      const extraHeuristicRemaps: Array<{
        oldHeader: string;
        newHeader: string;
        targetFields: string[];
        confidence: number;
        reason: string;
      }> = [];
      const usedNewHeaders = new Set(healReport.remappedColumns.map((r) => r.newHeader));

      for (const missingH of missingBeforeRemap) {
        if (remappedOldSet.has(missingH)) continue;
        const missingNorm = normalizeHeaderToken(missingH);
        const match = addedColumns.find(
          (cand) => !usedNewHeaders.has(cand) && normalizeHeaderToken(cand) === missingNorm
        );
        if (match) {
          remappedOldSet.add(missingH);
          usedNewHeaders.add(match);
          extraHeuristicRemaps.push({
            oldHeader: missingH,
            newHeader: match,
            targetFields: [],
            confidence: 0.94,
            reason: "Normalized Punctuation/Case Header Match",
          });
        }
      }

      const driftedRemaps = [...healReport.remappedColumns, ...extraHeuristicRemaps];
      const hasExplicitExpectedHeaders = Boolean(expectedHeadersArg && expectedHeadersArg.length > 0);
      const unresolvedMissingColumns = missingBeforeRemap.filter((h) => !remappedOldSet.has(h));

      // 3. Verify required target schema coverage on incoming headers
      const incomingProfiles = profileSampleColumns(uniqueIncomingHeaders, sampleRows);
      const unmappedRequiredTargetFields: string[] = [];
      for (const reqField of schema.filter((f) => f.required)) {
        // Price on Shopify can be derived from cost_per_item
        const coveredByHealed = healReport.healedSpec.fieldMappings.some(
          (m) =>
            m.targetField === reqField.key &&
            m.sourceColumns.some((sc) => incomingExactSet.has(sc))
        );
        const directScore = uniqueIncomingHeaders.some(
          (h) => scoreHeaderToTargetField(h, incomingProfiles.get(h), reqField) >= 38
        );
        const derivedPriceFromCost =
          reqField.key === "price" &&
          platform === "shopify" &&
          uniqueIncomingHeaders.some((h) => {
            const costSpec = schema.find((f) => f.key === "cost_per_item")!;
            return scoreHeaderToTargetField(h, incomingProfiles.get(h), costSpec) >= 38;
          });

        if (!coveredByHealed && !directScore && !derivedPriceFromCost) {
          unmappedRequiredTargetFields.push(reqField.key);
        } else if (!hasExplicitExpectedHeaders && derivedPriceFromCost && reqField.key === "price") {
          const idx = unresolvedMissingColumns.indexOf("price");
          if (idx !== -1) {
            unresolvedMissingColumns.splice(idx, 1);
          }
        }
      }

      // 4. Audit protected columns
      const requestedProtected =
        protectedColumnsArg && protectedColumnsArg.length > 0
          ? protectedColumnsArg
              .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
              .map((c) => c.trim())
          : schema.filter((f) => f.defaultProtected).map((f) => f.key);

      const protectedColumnAudit = requestedProtected.map((protCol) => {
        const protNorm = normalizeHeaderToken(protCol);
        const schemaField = schema.find(
          (f) =>
            normalizeHeaderToken(f.key) === protNorm ||
            normalizeHeaderToken(f.label) === protNorm ||
            f.synonyms.some((s) => normalizeHeaderToken(s) === protNorm)
        );
        const matchingIncoming = uniqueIncomingHeaders.find((incH) => {
          if (normalizeHeaderToken(incH) === protNorm) return true;
          if (schemaField) {
            return scoreHeaderToTargetField(incH, incomingProfiles.get(incH), schemaField) >= 60;
          }
          return false;
        });

        return {
          protectedColumn: protCol,
          mappedTargetField: schemaField?.key ?? null,
          incomingSupplierColumn: matchingIncoming ?? null,
          overwriteRiskIfUnprotected: Boolean(matchingIncoming),
          status: matchingIncoming
            ? "protected_guard_required"
            : "absent_in_feed_safe",
        };
      });

      const driftDetected =
        missingBeforeRemap.length > 0 ||
        addedColumns.length > 0 ||
        duplicateColumns.length > 0 ||
        emptyHeaderIndices.length > 0;

      // A matching supplier baseline can still lack required destination fields.
      const blockers: { rule: string; action: string }[] = [];
      if (duplicateColumns.length) {
        blockers.push({ rule: "csv_duplicate_headers", action: "Rename duplicate headers." });
      }
      if (emptyHeaderIndices.length) {
        blockers.push({ rule: "csv_empty_header", action: "Name blank columns." });
      }
      if (unresolvedMissingColumns.length) {
        blockers.push({ rule: "csv_missing_columns", action: "Restore unresolved baseline headers." });
      }
      if (unmappedRequiredTargetFields.length) {
        blockers.push({
          rule: "csv_unmapped_required_fields",
          action: `Add or rename columns for required ${canonicalTarget} fields: ${unmappedRequiredTargetFields.join(", ")}.`,
        });
      }

      const rule = blockers[0]?.rule;
      const severity = rule ? "blocking_schema_error" : driftDetected ? "warning_auto_healable" : "healthy";
      const passed = severity === "healthy";
      const message = rule
        ? `CSV schema audit severity=${severity} target=${canonicalTarget}: ` +
          `unresolvedMissing=${unresolvedMissingColumns.length}, unmappedRequired=${unmappedRequiredTargetFields.length}, ` +
          `emptyHeaders=${emptyHeaderIndices.length}, duplicates=${duplicateColumns.length}, ` +
          `missingBeforeRemap=${missingBeforeRemap.length}, remapped=${driftedRemaps.length}.`
        : undefined;
      if (rule) {
        emitOpsTelemetry(request, ctx, {
          kind: "friction", route: "/mcp", category: "verifier_fail", rule, message,
        });
      }

      const actions = blockers.map(issue => issue.action);
      if (driftedRemaps.length) actions.push("Verify suggested remaps before importing.");
      if (addedColumns.length) actions.push("Review added columns.");
      const requiredHeaders = schema.filter(field => field.required).map(field => field.key);
      const structured = {
        passed,
        rule,
        message,
        repairHint: passed ? undefined : {
          ...buildRepairHint(uniqueIncomingHeaders, baselineSpec, "csv_schema_drift", unresolvedMissingColumns),
          reason: rule ?? "csv_schema_drift",
          unmappedRequiredTargetFields,
          recommendedAction: actions.join(" "),
          minimalExample: { target: canonicalTarget, incomingHeaders: requiredHeaders, expectedHeaders: requiredHeaders },
        },
        driftDetected,
        severity,
        target: canonicalTarget,
        unchangedColumns,
        missingColumns: missingBeforeRemap,
        addedColumns,
        driftedRemaps,
        unresolvedMissingColumns,
        unmappedRequiredTargetFields,
        duplicateColumns,
        emptyHeaderIndices,
        protectedColumnAudit,
        proUpgrade: buildMcpProUpgradePayload(
          {
            driftDetected,
            severity,
          },
          env
        ),
      };

      recordCall(toolName);
      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          _meta: { upgrade: structured.proUpgrade },
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
          isError: false,
        },
      });
    }

    return buildMcpInvalidParamsResponse(rpcId, "Invalid params: unknown or missing tool name.", {
      recommendedAction: "Use tools/list and set params.name to a listed tool. Supply its inputs in params.arguments.",
      minimalExample: { name: "normalize_supplier_catalog_csv", arguments: { csv: "SKU,Title\nA-1,Hat" } },
    }, env);
  }

  return Response.json({
    jsonrpc: "2.0",
    id: rpcId,
    error: { code: -32601, message: `Method '${method}' not found.` },
  });
}
