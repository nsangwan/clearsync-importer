import { usageFor, resolveWorkspaceId, TIER_CAPS } from "./usage";
import { buildRepairHint, missingKeyHint } from "./pipeline/repair";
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
  detectCsvDelimiter,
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
import { emitOpsTelemetry } from "./telemetry";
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

export const MCP_TOOLS_CATALOG = [
  {
    name: "normalize_supplier_catalog_csv",
    title: "Normalize supplier CSV into Shopify productSet or monday.com items",
    description:
      "Deterministically normalizes supplier CSV/TSV/JSON rows (<50ms, zero LLM tokens) into ready-to-import Shopify Admin GraphQL productSet payloads (+ Shopify Product CSV) or monday.com board item GraphQL upserts. Normalizes headers, EU/US/UK/INR prices & currencies, weights, and dates, applies optional retail markup percentage, deduplicates SKUs by summing warehouse inventory, and emits a CREATE/UPDATE/UNCHANGED/QUARANTINED diff summary.",
    inputSchema: {
      type: "object",
      properties: {
        csv: {
          type: "string",
          description:
            "Raw supplier CSV, semicolon-delimited CSV, TSV, or JSON/JSONL catalog text including header row. Must include a unique identifier column (e.g. SKU, id, part_number, order_id, email, barcode, or specify primaryKeyField). Example: 'Item_SKU,Product_Title,Unit_Cost_USD,On_Hand_Qty\\nAN-100,Merino Crew,$40.00,12'.",
        },
        rows: {
          type: "array",
          description:
            "Alternative to 'csv': array of row objects (e.g. [{ Item_SKU: 'AN-100', Product_Title: 'Merino Crew', Unit_Cost: '$40.00', Qty: 12 }]) or raw delimited CSV lines.",
          items: {
            oneOf: [{ type: "object" }, { type: "string" }],
          },
        },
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
            "Optional plain-English deterministic steering rule parsed without an LLM (e.g. 'Split column Color / Size on / into Color and Size, apply 40% markup rounded to .99, quarantine rows where stock < 2').",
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
      "Deterministically compares incoming supplier CSV headers (or raw CSV text) against expected baseline headers and protected columns, flagging renamed/drifted columns (with confidence-scored auto-remap proposals), missing required columns, added columns, blank headers, and duplicate header names.",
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

/**
 * Extracts raw first-row headers from CSV/TSV/semicolon-CSV text WITHOUT deduplicating
 * so duplicate or blank supplier headers are caught deterministically.
 */
export function extractRawHeaderRow(rawCsv: string): string[] {
  let cleaned = rawCsv.charCodeAt(0) === 0xfeff ? rawCsv.slice(1) : rawCsv;
  const trimmed = cleaned.trimStart();
  if (!trimmed) return [];

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = parseTabularInput(trimmed, { formatHint: "json" });
    return parsed.headers;
  }

  if (!cleaned.includes("\n") && !cleaned.includes("\r") && cleaned.includes("\\n")) {
    cleaned = cleaned.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n");
    if (!cleaned.includes(",") && !cleaned.includes(";") && cleaned.includes("\\t")) {
      cleaned = cleaned.replace(/\\t/g, "\t");
    }
  }

  // Skip leading blank lines before reading header line
  let startOffset = 0;
  while (startOffset < cleaned.length) {
    let lineEnd = startOffset;
    let hasVisible = false;
    while (lineEnd < cleaned.length) {
      const ch = cleaned.charCodeAt(lineEnd);
      if (ch === 10 || ch === 13) break;
      if (ch !== 32 && ch !== 9 && ch !== 0xfeff && (ch < 0x200b || ch > 0x200d)) {
        hasVisible = true;
      }
      lineEnd++;
    }
    if (hasVisible) break;
    if (lineEnd >= cleaned.length) return [];
    startOffset =
      cleaned.charCodeAt(lineEnd) === 13 &&
      lineEnd + 1 < cleaned.length &&
      cleaned.charCodeAt(lineEnd + 1) === 10
        ? lineEnd + 2
        : lineEnd + 1;
  }
  cleaned = cleaned.slice(startOffset);

  const delimiter = detectCsvDelimiter(cleaned);
  const delimCode = delimiter.charCodeAt(0);
  const headers: string[] = [];

  let fieldStart = 0;
  let inQuotes = false;
  let quotedBuffer: string | null = null;
  let i = 0;
  const len = cleaned.length;

  while (i < len) {
    const code = cleaned.charCodeAt(i);
    if (inQuotes) {
      if (code === 34) {
        if (i + 1 < len && cleaned.charCodeAt(i + 1) === 34) {
          quotedBuffer += cleaned.slice(fieldStart, i) + '"';
          i += 2;
          fieldStart = i;
        } else {
          quotedBuffer += cleaned.slice(fieldStart, i);
          inQuotes = false;
          i++;
          while (i < len) {
            const next = cleaned.charCodeAt(i);
            if (next === delimCode || next === 10 || next === 13) break;
            i++;
          }
          fieldStart = i;
        }
      } else {
        i++;
      }
      continue;
    }

    if ((code === 0xfeff || (code >= 0x200b && code <= 0x200d)) && i === fieldStart) {
      i++;
      fieldStart = i;
      continue;
    }

    if (code === 34 && i === fieldStart) {
      inQuotes = true;
      quotedBuffer = "";
      i++;
      fieldStart = i;
      continue;
    }

    if (code === delimCode) {
      const val = quotedBuffer !== null ? quotedBuffer : cleaned.slice(fieldStart, i);
      headers.push(val);
      quotedBuffer = null;
      i++;
      fieldStart = i;
      continue;
    }

    if (code === 10 || code === 13) {
      const val = quotedBuffer !== null ? quotedBuffer : cleaned.slice(fieldStart, i);
      headers.push(val);
      return headers;
    }

    i++;
  }

  if (inQuotes && quotedBuffer !== null) {
    quotedBuffer += cleaned.slice(fieldStart);
  }
  if (fieldStart < len || quotedBuffer !== null || headers.length > 0) {
    const val = quotedBuffer !== null ? quotedBuffer : cleaned.slice(fieldStart);
    headers.push(val);
  }
  return headers;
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
  let summary =
    "Automate 5,000-row batch pipelines, scheduled recurring supplier-feed syncs, and proactive schema drift alerts.";

  if (context?.quarantinedCount && context.quarantinedCount > 0) {
    summary = `${context.quarantinedCount} row(s) quarantined in this batch — upgrade for quarantined-row CSV replay, scheduled recurring supplier-feed syncs, and drift alerts.`;
  } else if (context?.driftDetected) {
    summary = `Schema drift detected (${context.severity ?? "warning_auto_healable"}) — upgrade for scheduled recurring supplier-feed syncs, proactive drift alerts, and 5,000-row batch pipelines.`;
  }

  return {
    plan: info.plan,
    limits: { monthly: TIER_CAPS },
    checkoutRedirectUrl: CLEARSYNC_BASE_URL + "/checkout/pro",
    priceMonthlyUsd: info.priceMonthlyUsd,
    summary,
    upgradeUrl: info.upgradeUrl,
    checkoutUrl: info.upgradeUrl,
    pricingUrl: info.pricingUrl,
    wiseB2bInvoiceUrl: info.wiseB2bInvoiceUrl,
    wiseB2bInvoiceEndpoint: info.wiseB2bInvoiceEndpoint,
    mcpEndpoint: info.mcpEndpoint,
    capabilities: info.deliverables,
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
        "Standalone Free Starter ($0/mo): up to 25,000 normalized rows/mo, 50k AI tokens, and free deterministic MCP tool invocations",
      proPlan: `${proInfo.plan} ($${proInfo.priceMonthlyUsd}/mo)`,
      checkoutUrl: polarCheckoutUrl,
      pricingUrl: `${cleanOrigin}/pricing`,
      mondayPricingUrl: `${cleanOrigin}/monday-pricing`,
      wiseB2bInvoiceUrl: `${cleanOrigin}/pricing`,
      wiseB2bInvoiceEndpoint: `${cleanOrigin}/api/v1/lead`,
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
    displayName: "ClearSync — Deterministic Supplier CSV Normalizer & Schema Drift Auditor",
    description:
      "Sub-50ms deterministic supplier spreadsheet & CSV normalizer, SKU deduplicator, Shopify productSet / monday.com GraphQL upsert planner, and schema-drift auditor.",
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

function buildMcpInvalidParamsResponse(
  rpcId: unknown,
  baseMessage: string,
  repairHint: {
    recommendedAction: string;
    minimalExample: Record<string, unknown>;
  },
  env?: ConversionBindings
): Response {
  const proUpgrade = buildMcpProUpgradePayload(undefined, env);
  return Response.json({
    jsonrpc: "2.0",
    id: rpcId,
    error: {
      code: -32602,
      message: `${baseMessage} Upgrade to ${proUpgrade.plan} ($${proUpgrade.priceMonthlyUsd}/mo): ${proUpgrade.checkoutUrl}.`,
      data: {
        isError: true,
        repairHint,
        proUpgrade,
      },
    },
  });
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

  const validId = body.id == null || typeof body.id === "string" || Number.isFinite(body.id);
  const rpcId = validId ? body.id ?? null : null;
  const method = typeof body.method === "string" ? body.method : "";

  if (body.jsonrpc !== "2.0" || !method || !validId) {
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

  if (method === "initialize") {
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
          "Use normalize_supplier_catalog_csv to deterministically normalize messy supplier CSVs/rows into Shopify productSet or monday.com items with SKU deduplication and diff planning, and audit_csv_schema_drift to detect drifted, missing, or duplicate supplier CSV headers.",
      },
    });
  }

  if (method === "notifications/initialized") {
    return new Response(null, { status: 202 });
  }

  if (method === "ping") {
    return Response.json({ jsonrpc: "2.0", id: rpcId, result: {} });
  }

  if (method === "tools/list") {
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
      if (!(err instanceof DatasetTooLarge)) throw err;
      return Response.json({ jsonrpc: "2.0", id: rpcId, error: { code: -32602, message: err.message } });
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

      let headers: string[] = [];
      let parsedRows: Record<string, string>[] = [];

      if (rawCsvArg !== undefined) {
        const parsed = parseTabularInput(rawCsvArg);
        headers = parsed.headers;
        parsedRows = parsed.rows;
      } else if (rawRowsArg && rawRowsArg.length > 0) {
        const parsed = normalizeTabularRowsArray(rawRowsArg);
        headers = parsed.headers;
        parsedRows = parsed.rows;
      } else {
        return buildMcpInvalidParamsResponse(
          rpcId,
          "Invalid params: provide 'csv' string or non-empty 'rows' array.",
          {
            recommendedAction:
              "Pass a CSV/TSV/JSON string in 'csv' (with a header row and at least one data row) or a non-empty array of row objects in 'rows'.",
            minimalExample: {
              csv: "Item_SKU,Product_Title,Unit_Cost_USD,On_Hand_Qty\nAN-100,Merino Crew,$40.00,12",
              target: "shopify_product_set",
            },
          },
          env
        );
      }

      if (headers.length === 0 || parsedRows.length === 0) {
        return buildMcpInvalidParamsResponse(
          rpcId,
          "Invalid params: CSV input contained zero data rows.",
          {
            recommendedAction:
              "Include a header row followed by at least one non-empty data row in 'csv' or pass row objects in 'rows'.",
            minimalExample: {
              csv: "Item_SKU,Product_Title,Unit_Cost_USD,On_Hand_Qty\nAN-100,Merino Crew,$40.00,12",
              target: "shopify_product_set",
            },
          },
          env
        );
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

      if (!await usageFor(request, env, resolveWorkspaceId(request)).rows(parsedRows.length)) {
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

      emitOpsTelemetry(request, ctx, { kind: "funnel", stage: "mcp_call", context: "tool:" + toolName });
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
      if (incomingCsvArg === undefined && incomingHeadersArg?.some(h => typeof h !== "string")) {
        return buildMcpInvalidParamsResponse(rpcId, "Invalid params: expected header strings.", {
          recommendedAction: "Provide CSV column names as strings.",
          minimalExample: { incomingHeaders: ["SKU", "Title"] },
        }, env);
      }
      const hasIncomingCsv = incomingCsvArg !== undefined;
      const hasIncomingHeaders = Boolean(incomingHeadersArg && incomingHeadersArg.length > 0);

      if (!hasIncomingCsv && !hasIncomingHeaders) {
        return buildMcpInvalidParamsResponse(
          rpcId,
          "Invalid params: provide 'incomingCsv' string or 'incomingHeaders' array to audit.",
          {
            recommendedAction:
              "Pass raw CSV text in 'incomingCsv' or an array of column header strings in 'incomingHeaders'.",
            minimalExample: {
              incomingHeaders: ["Supplier_Ref_No", "Product_Title", "WholesalePrice (€)", "Available_Stock"],
              expectedHeaders: ["Item_SKU", "Product_Title", "Unit_Cost_EUR", "On_Hand_Qty"],
              target: "shopify_product_set",
            },
          },
          env
        );
      }

      const { canonicalTarget, platform } = resolveTargetPlatform(args.target);
      const schema = getTargetSchema(platform);

      let rawIncomingHeaders: string[] = [];
      let sampleRows: Record<string, string>[] = [];
      let deduplicatedIncomingHeaders: string[] = [];

      if (hasIncomingCsv) {
        rawIncomingHeaders = extractRawHeaderRow(incomingCsvArg!);
        const parsed = parseTabularInput(incomingCsvArg!);
        deduplicatedIncomingHeaders = parsed.headers;
        sampleRows = parsed.rows.slice(0, 25);
      } else {
        rawIncomingHeaders = incomingHeadersArg!.map((h) =>
          typeof h === "string" ? h : String(h ?? "")
        );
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

      if (!uniqueIncomingHeaders.length) {
        return buildMcpInvalidParamsResponse(rpcId, "Invalid params: no named headers.", {
          recommendedAction: "Provide non-empty CSV column names.",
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

      const hasBlockingIssues =
        duplicateColumns.length > 0 ||
        emptyHeaderIndices.length > 0 ||
        unresolvedMissingColumns.length > 0 ||
        unmappedRequiredTargetFields.length > 0;

      const severity: "healthy" | "warning_auto_healable" | "blocking_schema_error" =
        hasBlockingIssues
          ? "blocking_schema_error"
          : driftDetected
            ? "warning_auto_healable"
            : "healthy";

      const passed = severity === "healthy";

      // Only emit verifier_fail friction on blocking schema errors (duplicate/empty/unresolved missing columns).
      // Auto-healable drift (warning_auto_healable) is a successful self-healing audit, not a tool failure.
      if (hasBlockingIssues) {
        const frictionRule =
          duplicateColumns.length > 0
            ? "csv_duplicate_headers"
            : emptyHeaderIndices.length > 0
              ? "csv_empty_header"
              : "csv_missing_columns";
        emitOpsTelemetry(request, ctx, {
          kind: "friction",
          route: "/mcp",
          category: "verifier_fail",
          rule: frictionRule,
          message: `CSV schema audit severity=${severity}: missing=${missingBeforeRemap.length}, remapped=${driftedRemaps.length}, duplicates=${duplicateColumns.length}.`,
        });
      }

      const structured = {
        passed,
        repairHint: !passed ? buildRepairHint(uniqueIncomingHeaders, baselineSpec, "csv_schema_drift", missingBeforeRemap) : undefined,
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

      emitOpsTelemetry(request, ctx, { kind: "funnel", stage: "mcp_call", context: "tool:" + toolName });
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

    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      error: { code: -32601, message: `Unknown MCP tool '${toolName}'.` },
    });
  }

  return Response.json({
    jsonrpc: "2.0",
    id: rpcId,
    error: { code: -32601, message: `Method '${method}' not found.` },
  });
}
