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
import { detectCsvDelimiter, parseTabularInput } from "./pipeline/parsers";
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
            "Raw supplier CSV, semicolon-delimited CSV, TSV, or JSON/JSONL catalog text including header row (e.g. 'Item_SKU,Product_Title,Unit_Cost_USD,On_Hand_Qty\\nAN-100,Merino Crew,$40.00,12').",
        },
        rows: {
          type: "array",
          description:
            "Alternative to 'csv': array of row objects (e.g. [{ Item_SKU: 'AN-100', Product_Title: 'Merino Crew', Unit_Cost: '$40.00', Qty: 12 }]) or raw delimited CSV lines.",
          items: {
            oneOf: [{ type: "object" }, { type: "string" }],
          },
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

/**
 * Extracts raw first-row headers from CSV/TSV/semicolon-CSV text WITHOUT deduplicating
 * so duplicate or blank supplier headers are caught deterministically.
 */
export function extractRawHeaderRow(rawCsv: string): string[] {
  const cleaned = rawCsv.charCodeAt(0) === 0xfeff ? rawCsv.slice(1) : rawCsv;
  const trimmed = cleaned.trimStart();
  if (!trimmed) return [];

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = parseTabularInput(trimmed, { formatHint: "json" });
    return parsed.headers;
  }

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

export function buildMcpProUpgradePayload(context?: {
  quarantinedCount?: number;
  driftDetected?: boolean;
  severity?: string;
}) {
  const info = buildProUpgradeInfo(CLEARSYNC_BASE_URL);
  let summary =
    "Automate 5,000-row batch pipelines, scheduled recurring supplier-feed syncs, and proactive schema drift alerts.";

  if (context?.quarantinedCount && context.quarantinedCount > 0) {
    summary = `${context.quarantinedCount} row(s) quarantined in this batch — upgrade for quarantined-row CSV replay, scheduled recurring supplier-feed syncs, and drift alerts.`;
  } else if (context?.driftDetected) {
    summary = `Schema drift detected (${context.severity ?? "warning_auto_healable"}) — upgrade for scheduled recurring supplier-feed syncs, proactive drift alerts, and 5,000-row batch pipelines.`;
  }

  return {
    plan: info.plan,
    priceMonthlyUsd: info.priceMonthlyUsd,
    summary,
    upgradeUrl: info.upgradeUrl,
    pricingUrl: info.pricingUrl,
    mcpEndpoint: info.mcpEndpoint,
    capabilities: info.deliverables,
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
    tools: MCP_TOOLS_CATALOG,
  });
}

export async function handleMcpPostJsonRpc(
  request: Request,
  ctx?: ExecutionContext
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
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

  const rpcId = body.id ?? null;
  const method = typeof body.method === "string" ? body.method : "";

  if (body.jsonrpc !== "2.0" || !method) {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: rpcId,
        error: { code: -32600, message: "Invalid Request: expected JSON-RPC 2.0 envelope." },
      },
      { status: 400 }
    );
  }

  if (method === "initialize") {
    return Response.json({
      jsonrpc: "2.0",
      id: rpcId,
      result: {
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
        tools: MCP_TOOLS_CATALOG,
      },
    });
  }

  if (method === "tools/call") {
    const params =
      body.params && typeof body.params === "object" && !Array.isArray(body.params)
        ? (body.params as Record<string, unknown>)
        : {};
    const toolName = typeof params.name === "string" ? params.name : "";
    const args =
      params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    if (toolName === "normalize_supplier_catalog_csv") {
      emitOpsTelemetry(request, ctx, {
        kind: "funnel",
        route: "/mcp",
        stage: "mcp_call",
        context: "tool:normalize_supplier_catalog_csv",
        isBot: false,
      });

      const rawCsvArg =
        typeof args.csv === "string"
          ? args.csv
          : typeof args.csvText === "string"
            ? args.csvText
            : typeof args.rawInput === "string"
              ? args.rawInput
              : undefined;

      let headers: string[] = [];
      let parsedRows: Record<string, string>[] = [];

      if (rawCsvArg !== undefined && rawCsvArg.trim().length > 0) {
        const parsed = parseTabularInput(rawCsvArg);
        headers = parsed.headers;
        parsedRows = parsed.rows;
      } else if (Array.isArray(args.rows) && args.rows.length > 0) {
        if (typeof args.rows[0] === "string") {
          const parsed = parseTabularInput((args.rows as string[]).join("\n"));
          headers = parsed.headers;
          parsedRows = parsed.rows;
        } else {
          const objRows = (args.rows as unknown[]).filter(
            (r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r)
          );
          const headerSet = new Set<string>();
          for (const obj of objRows) {
            for (const k of Object.keys(obj)) {
              headerSet.add(k);
            }
          }
          headers = Array.from(headerSet);
          parsedRows = objRows.map((obj) => {
            const out: Record<string, string> = {};
            for (const h of headers) {
              const v = obj[h];
              out[h] = v === null || v === undefined ? "" : String(v);
            }
            return out;
          });
        }
      } else {
        return Response.json({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32602,
            message: "Invalid params: provide 'csv' string or non-empty 'rows' array.",
          },
        });
      }

      if (headers.length === 0 || parsedRows.length === 0) {
        emitOpsTelemetry(request, ctx, {
          kind: "friction",
          route: "/mcp",
          category: "verifier_fail",
          rule: "csv_empty_rows",
          message: "No tabular header or data rows detected in supplier CSV payload.",
        });
        return Response.json({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32602,
            message: "Invalid params: CSV input contained zero data rows.",
          },
        });
      }

      const { canonicalTarget, platform } = resolveTargetPlatform(args.target);
      let spec = compileDeterministicBaselineSpec(headers, parsedRows.slice(0, 25), platform);

      if (typeof args.instruction === "string" && args.instruction.trim()) {
        spec = applyNaturalLanguageSteering(spec, args.instruction, headers);
      }

      const markupRaw =
        typeof args.markupPercentage === "number"
          ? args.markupPercentage
          : typeof args.markupPercent === "number"
            ? args.markupPercent
            : undefined;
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

      if (Array.isArray(args.protectedFields)) {
        for (const pf of args.protectedFields) {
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
      if (typeof args.dedupStrategy === "string" && validDedup.has(args.dedupStrategy as DedupStrategy)) {
        spec.dedupStrategy = args.dedupStrategy as DedupStrategy;
      }

      const existingSnapshot = Array.isArray(args.existingSnapshot)
        ? (args.existingSnapshot.filter(
            (x): x is Record<string, unknown> => Boolean(x) && typeof x === "object" && !Array.isArray(x)
          ))
        : [];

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
        normalizedRecords,
        quarantinedRows,
        quarantineCsv:
          result.quarantinedRows.length > 0 ? exportQuarantineCsv(result) : undefined,
        readyToImport,
        proUpgrade: buildMcpProUpgradePayload({
          quarantinedCount: result.summary.quarantinedErrorCount,
        }),
      };

      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: {
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
          isError: false,
        },
      });
    }

    if (toolName === "audit_csv_schema_drift") {
      emitOpsTelemetry(request, ctx, {
        kind: "funnel",
        route: "/mcp",
        stage: "mcp_call",
        context: "tool:audit_csv_schema_drift",
        isBot: false,
      });

      const hasIncomingCsv =
        typeof args.incomingCsv === "string" && args.incomingCsv.trim().length > 0;
      const hasIncomingHeaders =
        Array.isArray(args.incomingHeaders) && args.incomingHeaders.length > 0;

      if (!hasIncomingCsv && !hasIncomingHeaders) {
        return Response.json({
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32602,
            message:
              "Invalid params: provide 'incomingCsv' string or 'incomingHeaders' array to audit.",
          },
        });
      }

      const { canonicalTarget, platform } = resolveTargetPlatform(args.target);
      const schema = getTargetSchema(platform);

      let rawIncomingHeaders: string[] = [];
      let sampleRows: Record<string, string>[] = [];
      let deduplicatedIncomingHeaders: string[] = [];

      if (hasIncomingCsv) {
        const csvStr = String(args.incomingCsv);
        rawIncomingHeaders = extractRawHeaderRow(csvStr);
        const parsed = parseTabularInput(csvStr);
        deduplicatedIncomingHeaders = parsed.headers;
        sampleRows = parsed.rows.slice(0, 25);
      } else {
        rawIncomingHeaders = (args.incomingHeaders as unknown[]).map((h) =>
          typeof h === "string" ? h : String(h ?? "")
        );
        deduplicatedIncomingHeaders = rawIncomingHeaders
          .map((h) => h.trim())
          .filter((h) => h.length > 0);
      }

      // 1. Detect blank and duplicate incoming columns before deduplication
      const emptyHeaderIndices: number[] = [];
      const normBuckets = new Map<
        string,
        { representative: string; indices: number[]; rawVariants: string[] }
      >();

      rawIncomingHeaders.forEach((rawH, idx) => {
        const trimmed = rawH.trim();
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
        new Set(rawIncomingHeaders.map((h) => h.trim()).filter(Boolean))
      );

      // 2. Establish expected baseline headers
      const expectedHeaders: string[] =
        Array.isArray(args.expectedHeaders) && args.expectedHeaders.length > 0
          ? (args.expectedHeaders as unknown[])
              .filter((h): h is string => typeof h === "string" && h.trim().length > 0)
              .map((h) => h.trim())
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
        }
      }

      // 4. Audit protected columns
      const requestedProtected =
        Array.isArray(args.protectedColumns) && args.protectedColumns.length > 0
          ? (args.protectedColumns as unknown[])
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

      if (!passed) {
        const frictionRule =
          duplicateColumns.length > 0
            ? "csv_duplicate_headers"
            : emptyHeaderIndices.length > 0
              ? "csv_empty_header"
              : unresolvedMissingColumns.length > 0 || unmappedRequiredTargetFields.length > 0
                ? "csv_missing_columns"
                : "csv_schema_drift";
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
        proUpgrade: buildMcpProUpgradePayload({
          driftDetected,
          severity,
        }),
      };

      return Response.json({
        jsonrpc: "2.0",
        id: rpcId,
        result: {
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
