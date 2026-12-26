import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import registry from "../server.json";
import worker from "../src/index";
import { buildEuropeanApparelShopifyPreset, buildVendorInventoryMondayPreset } from "../src/datasets/presets";
import { OPS_INGEST_URL, reportUnhandledWorkerError } from "../src/telemetry";
import {
  CLEARSYNC_INDEXNOW_KEY,
} from "../src/ui/marketplace";

const trackedPack = "https://clearsync.pistacks.com/checkout/pack15";
const trackedPro = "https://clearsync.pistacks.com/checkout/pro";
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe("Pipeline run telemetry", () => {
  async function captureEvents(exercise: (post: (route: string, body: object) => Promise<Response>) => Promise<void>) {
    const events: Array<{ stage?: string; category?: string; route: string }> = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) events.push(JSON.parse(String(init?.body)));
      return new Response();
    });
    try {
      await exercise(async (route, body) => {
        const ctx = createExecutionContext();
        const response = await worker.fetch(new IncomingRequest("https://clearsync.pistacks.com/api/v1/" + route, {
          method: "POST",
          headers: { "Content-Type": "application/json", Referer: "https://clearsync.pistacks.com/?checkout_id=private" },
          body: JSON.stringify({ preferDeterministic: true, ...body }),
        }), env, ctx);
        await waitOnExecutionContext(ctx);
        expect(response.status, route).toBe(200);
        return response;
      });
      return events;
    } finally {
      spy.mockRestore();
    }
  }

  it.each(["id", "part_number", "variant_sku", "order_id", "email"])(
    "reports own-data success for %s through both compile and direct run", async (key) => {
      const input = { rawInput: `${key},Title,Price\n${key === "email" ? "a@example.org" : "101"},Hat,15` };
      const events = await captureEvents(async post => {
        const { spec } = await (await post("compile-pipeline", input)).json<{ spec: object }>();
        for (const payload of [input, { ...input, spec }]) {
          const run = await post("run-pipeline", payload);
          expect(await run.json()).toMatchObject({
            result: { summary: { createCount: 1, quarantinedErrorCount: 0 }, quarantinedRows: [] },
          });
        }
      });
      expect(events.map(e => e.stage ?? e.category)).toEqual([
        "real_run", "own_data_success", "real_run", "own_data_success",
      ]);
    }
  );

  it("identifies the blank explicit source and spreadsheet line even with populated SKUs", async () => {
    const input = { strictMode: true, primaryKeyField: "Ticket", rawInput: "SKU,Ticket,Title\nA,001,Hat\nB, ,Top" };
    const events = await captureEvents(async post => {
      const { spec } = await (await post("compile-pipeline", input)).json<{ spec: object }>();
      for (const payload of [input, { rawInput: input.rawInput, spec }]) {
        const run = await post("run-pipeline", payload);
        expect(await run.json()).toMatchObject({
          result: {
            summary: { createCount: 1, quarantinedErrorCount: 1 },
            quarantinedRows: [{
              sourceRowNumber: 3,
              errors: expect.arrayContaining([expect.objectContaining({
                code: "MISSING_PRIMARY_KEY",
                message: expect.stringMatching(/Fill in .*"Ticket".*primaryKeyField.*SKU, Ticket, Title/),
              })]),
            }],
          },
        });
      }
    });
    expect(events.map(e => e.stage ?? e.category)).toEqual([
      "real_run", "verifier_fail", "real_run", "verifier_fail",
    ]);
  });

  it("counts an explicitly marked clean alias run only as a sample", async () => {
    const events = await captureEvents(async post => {
      await post("run-pipeline", { rows: [{ id: "123", Title: "Hat" }], isSample: true });
    });
    expect(events.map(e => e.stage ?? e.category)).toEqual(["sample_run"]);
  });

  it.each([buildEuropeanApparelShopifyPreset, buildVendorInventoryMondayPreset])(
    "recognizes unflagged replays of just the broken rows from %s", async buildPreset => {
      const { rawCsv, targetPlatform } = buildPreset();
      const lines = rawCsv.split("\n");
      const count = targetPlatform === "shopify" ? 6 : 7;
      const rawInput = [lines[0], ...lines.slice(-count)].join("\n");
      const events = await captureEvents(async post => {
        const run = await post("run-pipeline", { rawInput, targetPlatform, strictMode: true });
        const { result } = await run.json<{ result: {
          summary: { quarantinedErrorCount: number };
          quarantinedRows: { errors: { code: string }[] }[];
        } }>();
        expect(result.summary.quarantinedErrorCount).toBe(count);
        expect(result.quarantinedRows[0].errors[0].code).toBe("MISSING_PRIMARY_KEY");
      });
      expect(events.map(e => e.stage ?? e.category)).toEqual(["sample_run"]);
    }
  );

  it.each([buildEuropeanApparelShopifyPreset, buildVendorInventoryMondayPreset])(
    "recognizes both weeks of %s without trusting client flags",
    async (buildPreset) => {
      const { rawCsv, driftedWeek2Csv, targetPlatform } = buildPreset();
      const events = await captureEvents(async (post) => {
        const input = { rawInput: rawCsv, targetPlatform };
        const compiled = await post("compile-pipeline", input);
        const { spec, headers } = await compiled.json<{ spec: object; headers: string[] }>();
        const run = await post("run-pipeline", { ...input, spec });
        expect(await run.json()).toMatchObject({
          result: { summary: { quarantinedErrorCount: targetPlatform === "shopify" ? 6 : 7 } },
        });
        const drift = { rawInput: driftedWeek2Csv, isSample: false };
        const healed = await post("heal-drift", { ...drift, spec, previousHeaders: headers });
        const { healedSpec } = await healed.json<{ healedSpec: object }>();
        await post("run-pipeline", { ...drift, spec: healedSpec });
      });
      expect(events.map(e => e.stage ?? e.category)).toEqual(["sample_run", "sample_run"]);
      expect(events.every(e => e.route === "/api/v1/run-pipeline")).toBe(true);
    }
  );

  it.each([
    { sku: "SKU-1", isSample: false, expected: ["real_run", "own_data_success"] },
    { sku: "", isSample: false, expected: ["real_run", "verifier_fail"] },
    { sku: "", isSample: true, expected: ["sample_run"] },
  ])("counts compile plus run once for $expected", async ({ sku, isSample, expected }) => {
    const input = { strictPrimaryKey: true, rawInput: `SKU,Title,Price\n${sku},Shirt,39`, isSample };
    const events = await captureEvents(async (post) => {
      const compiled = await post("compile-pipeline", input);
      const { spec } = await compiled.json<{ spec: object }>();
      const run = await post("run-pipeline", { ...input, spec });
      if (expected.includes("own_data_success")) {
        expect(await run.json()).toMatchObject({
          proUpgrade: { checkoutRedirectUrl: trackedPack, priceOnceUsd: 15 },
        });
      }
    });
    expect(events.map(e => e.stage ?? e.category)).toEqual(expected);
    expect(events[0]).toMatchObject({ referrer: "https://clearsync.pistacks.com" });
    expect(JSON.stringify(events)).not.toContain("private");
    if (expected.includes("verifier_fail")) {
      expect(events[1]).toMatchObject({ rule: "csv_quarantine:MISSING_PRIMARY_KEY" });
    }
  });
});

describe("ClearSync Streamable HTTP MCP Server (/mcp & /.well-known/mcp.json)", () => {
  it("serves GET /.well-known/mcp.json, GET /mcp, and OPTIONS /mcp with CORS *", async () => {
    const ctx1 = createExecutionContext();
    const optRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", { method: "OPTIONS" }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const ctx2 = createExecutionContext();
    const wkRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/.well-known/mcp.json"),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    expect(wkRes.status).toBe(200);
    expect(wkRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const manifest = (await wkRes.json()) as {
      registryName: string;
      version: string;
      protocolVersion: string;
      icons: Array<{ src: string; mimeType: string; sizes: string[] }>;
      transport: { type: string; url: string };
      tools: Array<{ name: string }>;
    };
    expect(manifest.registryName).toBe("io.github.nsangwan/clearsync");
    expect(manifest.protocolVersion).toBe("2025-03-26");
    expect(manifest.version).toBe("1.0.2");
    expect(manifest.icons).toEqual([
      {
        src: "https://clearsync.pistacks.com/icon.svg",
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ]);
    expect(manifest.transport.url).toBe("https://clearsync.pistacks.com/mcp");
    expect(manifest.transport.type).toBe("streamable-http");
    expect(manifest.tools.map((t) => t.name)).toEqual([
      "normalize_supplier_catalog_csv",
      "audit_csv_schema_drift",
    ]);

    const ctx3 = createExecutionContext();
    const getRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp"),
      env,
      ctx3
    );
    await waitOnExecutionContext(ctx3);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("serves brand SVG icon at GET /icon.svg and matches server.json v1.0.2 registry schema", async () => {
    expect(registry.version).toBe("1.0.2");
    expect(registry.description.length).toBeLessThanOrEqual(100);
    expect(registry.icons).toEqual([
      {
        src: "https://clearsync.pistacks.com/icon.svg",
        mimeType: "image/svg+xml",
        sizes: ["any"],
      },
    ]);

    const ctx = createExecutionContext();
    const iconRes = await worker.fetch(new IncomingRequest("https://clearsync.example/icon.svg"), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(iconRes.status).toBe(200);
    expect(iconRes.headers.get("Content-Type")).toBe("image/svg+xml; charset=utf-8");
    expect(iconRes.headers.get("Cache-Control")).toBe("public, max-age=86400");
    expect(iconRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const svgBody = await iconRes.text();
    expect(svgBody).toContain("<svg");
    expect(svgBody).toContain("</svg>");
  });

  it("handles JSON-RPC 2.0 initialize, notifications/initialized, ping, tools/list, and parse errors", async () => {
    const ctx1 = createExecutionContext();
    const initRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
        }),
      }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(initRes.status).toBe(200);
    expect(initRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string; version: string } };
    };
    expect(initJson.result.protocolVersion).toBe("2025-03-26");
    expect(initJson.result.serverInfo.name).toBe("clearsync-importer");
    expect(initJson.result.serverInfo.version).toBe("1.0.2");

    const ctx2 = createExecutionContext();
    const listRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    const listJson = (await listRes.json()) as {
      result: {
        tools: Array<{
          name: string;
          description: string;
          title?: string;
          annotations?: {
            title?: string;
            readOnlyHint?: boolean;
            destructiveHint?: boolean;
            idempotentHint?: boolean;
            openWorldHint?: boolean;
          };
          inputSchema: {
            properties: Record<string, Record<string, unknown>>;
          };
        }>;
      };
    };
    expect(listJson.result.tools).toHaveLength(2);
    expect(listJson.result.tools.map((t) => t.name)).toEqual([
      "normalize_supplier_catalog_csv",
      "audit_csv_schema_drift",
    ]);

    for (const tool of listJson.result.tools) {
      const offers = [
        "$15 One-Time Clean-Pack (10,000 rows that never expire) https://clearsync.pistacks.com/checkout/pack15",
        "$19/mo Starter (100,000 rows and 250,000 AI tokens/month) https://clearsync.pistacks.com/checkout/starter",
        "$39/mo ClearSync Pro (500,000 rows and 1,000,000 AI tokens/month) https://clearsync.pistacks.com/checkout/pro",
      ];
      expect(tool.description.split("\n").slice(1, 4)).toEqual(offers);
      for (const detail of [
        "Wise B2B invoice (USD, EUR, GBP, CAD) https://clearsync.pistacks.com/pricing#wise-invoice",
        "25,000 normalization rows/month", "10,000 data rows per batch", "X-Workspace-Id",
        "/api/v1/billing/claim", "/api/v1/billing/activate-license", "/api/v1/entitlement",
        "order UUID", "nitin@pistacks.com",
      ]) expect(tool.description, tool.name).toContain(detail);
      expect(typeof tool.title, `${tool.name}.title`).toBe("string");
      expect(tool.title!.trim().length, `${tool.name}.title`).toBeGreaterThan(0);
      expect(tool.annotations).toEqual({
        title: tool.title,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      for (const [arg, schema] of Object.entries(tool.inputSchema.properties)) {
        expect(typeof schema.description, `${tool.name}.${arg}`).toBe("string");
        expect(String(schema.description).trim().length, `${tool.name}.${arg}`).toBeGreaterThan(0);
      }
    }

    const ctx3 = createExecutionContext();
    const badRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{broken",
      }),
      env,
      ctx3
    );
    await waitOnExecutionContext(ctx3);
    expect(badRes.status).toBe(400);
    const badJson = (await badRes.json()) as { error: { code: number } };
    expect(badJson.error.code).toBe(-32700);
  });

  it("executes tools/call normalize_supplier_catalog_csv for shopify_product_set and monday_items in <50ms", async () => {
    const dirtyCsv = [
      "Item_SKU;Product_Title;Color / Size;Unit_Cost_USD;On_Hand_Qty;Description",
      'an-100-nvy-s;"Merino Crew";"Navy / S";$40.00;12;"Raw supplier blurb"',
      'AN 100 NVY S;"Merino Crew";"Navy / S";$40.00;8;"Raw supplier blurb"',
      'AN-200-BLK-M;"Alpine Jacket";"Black / M";$100.00;5;"Waterproof shell"',
    ].join("\n");

    const ctx1 = createExecutionContext();
    const shopifyRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: {
            name: "normalize_supplier_catalog_csv",
            arguments: {
              csv: dirtyCsv,
              target: "shopify_product_set",
              markupPercentage: 50,
              existingSnapshot: [
                {
                  sku: "AN100NVYS",
                  handle: "merino-crew",
                  title: "Merino Crew",
                  body_html: "<p>Curated Storefront SEO Copy</p>",
                  cost_per_item: 40,
                  price: 55,
                  inventory_qty: 10,
                  status: "active",
                },
              ],
            },
          },
        }),
      }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(shopifyRes.status).toBe(200);

    const shopifyRpc = (await shopifyRes.json()) as {
      result: {
        isError: boolean;
        structuredContent: {
          target: string;
          diffSummary: {
            totalInputRows: number;
            duplicatesMergedCount: number;
            createCount: number;
            updateCount: number;
            durationMs: number;
          };
          normalizedRecords: Array<{
            sku: string;
            classification: string;
            record: Record<string, unknown>;
            protectedFieldsPreserved: string[];
          }>;
          readyToImport: {
            format: string;
            productCount: number;
            productSetInputs: Array<Record<string, unknown>>;
          };
        };
      };
    };

    const sc = shopifyRpc.result.structuredContent;
    expect(sc.target).toBe("shopify_product_set");
    expect(sc.diffSummary.totalInputRows).toBe(3);
    expect(sc.diffSummary.duplicatesMergedCount).toBe(1);
    expect(sc.diffSummary.updateCount).toBe(1);
    expect(sc.diffSummary.createCount).toBe(1);
    expect(sc.diffSummary.durationMs).toBeLessThan(50);

    const updatedRow = sc.normalizedRecords.find((r) => r.sku === "AN100NVYS")!;
    expect(updatedRow.classification).toBe("UPDATE");
    expect(updatedRow.record.inventory_qty).toBe(20); // 12 + 8 summed across duplicate warehouse bins
    expect(updatedRow.record.price).toBe(60); // $40 + 50% markup
    expect(updatedRow.record.body_html).toBe("<p>Curated Storefront SEO Copy</p>");
    expect(updatedRow.protectedFieldsPreserved).toContain("body_html");
    expect(sc.readyToImport.format).toBe("shopify_product_set");
    expect(sc.readyToImport.productSetInputs.length).toBe(2);

    // Test monday_items target with object rows + negative price quarantine
    const ctx2 = createExecutionContext();
    const mondayRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: {
            name: "normalize_supplier_catalog_csv",
            arguments: {
              target: "monday_items",
              markupPercentage: 25,
              rows: [
                { Part_No: "hw-01", Item_Name: "Industrial Valve", Unit_Cost: "$80.00", Qty: "15" },
                { Part_No: "hw-bad", Item_Name: "Credit Memo", Unit_Cost: "-$10.00", Qty: "0" },
              ],
            },
          },
        }),
      }),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    const mondayRpc = (await mondayRes.json()) as {
      result: {
        structuredContent: {
          target: string;
          diffSummary: { createCount: number; quarantinedErrorCount: number };
          normalizedRecords: Array<{ sku: string; record: Record<string, unknown> }>;
          readyToImport: { format: string; totalMutations: number };
        };
      };
    };
    expect(mondayRpc.result.structuredContent.target).toBe("monday_items");
    expect(mondayRpc.result.structuredContent.diffSummary.createCount).toBe(1);
    expect(mondayRpc.result.structuredContent.diffSummary.quarantinedErrorCount).toBe(1);
    expect(mondayRpc.result.structuredContent.normalizedRecords[0]!.record.retail_price).toBe(100);
    expect(mondayRpc.result.structuredContent.readyToImport.totalMutations).toBe(1);
  });

  it("executes tools/call audit_csv_schema_drift to flag drifted, missing, and duplicate columns", async () => {
    const driftedWeek2Csv = [
      "Supplier_Ref_No,Product_Title,WholesalePrice (€),Available_Stock,Description,Customs_HS_Code",
      "AN-101,Merino Crew,€ 48.50,14,Vendor raw description,6110.20",
    ].join("\n");

    const ctx1 = createExecutionContext();
    const driftRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 20,
          method: "tools/call",
          params: {
            name: "audit_csv_schema_drift",
            arguments: {
              target: "shopify_product_set",
              expectedHeaders: ["Item_SKU", "Product_Title", "Unit_Cost_EUR", "On_Hand_Qty"],
              protectedColumns: ["Body (HTML)"],
              incomingCsv: driftedWeek2Csv,
            },
          },
        }),
      }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    const driftRpc = (await driftRes.json()) as {
      result: {
        structuredContent: {
          driftDetected: boolean;
          severity: string;
          driftedRemaps: Array<{ oldHeader: string; newHeader: string }>;
          unresolvedMissingColumns: string[];
          protectedColumnAudit: Array<{
            protectedColumn: string;
            overwriteRiskIfUnprotected: boolean;
          }>;
        };
      };
    };
    expect(driftRpc.result.structuredContent.driftDetected).toBe(true);
    expect(driftRpc.result.structuredContent.severity).toBe("warning_auto_healable");
    expect(driftRpc.result.structuredContent.unresolvedMissingColumns).toHaveLength(0);
    expect(driftRpc.result.structuredContent.driftedRemaps.length).toBeGreaterThanOrEqual(3);
    expect(driftRpc.result.structuredContent.protectedColumnAudit[0]!.overwriteRiskIfUnprotected).toBe(
      true
    );

    // Duplicate + missing required columns -> blocking_schema_error
    const ctx2 = createExecutionContext();
    const dupRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 21,
          method: "tools/call",
          params: {
            name: "audit_csv_schema_drift",
            arguments: {
              target: "shopify_product_set",
              expectedHeaders: ["SKU", "Title", "Cost", "Stock"],
              incomingCsv: "SKU,Title,SKU\nA-1,Test Tee,A-1\n",
            },
          },
        }),
      }),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    const dupRpc = (await dupRes.json()) as {
      result: {
        structuredContent: {
          passed: boolean;
          severity: string;
          duplicateColumns: Array<{ header: string; occurrences: number }>;
          unresolvedMissingColumns: string[];
        };
      };
    };
    expect(dupRpc.result.structuredContent.passed).toBe(false);
    expect(dupRpc.result.structuredContent.severity).toBe("blocking_schema_error");
    expect(dupRpc.result.structuredContent.duplicateColumns[0]!.header).toBe("SKU");
    expect(dupRpc.result.structuredContent.duplicateColumns[0]!.occurrences).toBe(2);
    expect(dupRpc.result.structuredContent.unresolvedMissingColumns).toEqual(["Cost", "Stock"]);
  });

  it("handles stringified JSON arguments, wrapper objects, primaryKeyField, and numeric rows on /mcp and /api/v1/run-pipeline", async () => {
    // 1. /mcp with stringified JSON + wrapper object + custom primaryKeyField + trailing blank row
    const ctx1 = createExecutionContext();
    const mcpRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 31,
          method: "tools/call",
          params: {
            name: "normalize_supplier_catalog_csv",
            arguments: JSON.stringify({
              input: {
                csv: "\n\uFEFFCustom_Ref;Title;Price\nREF-1;Alpine Hat;29.00\n ; ; \n",
                primary_key_field: "Custom_Ref",
                target: "shopify_product_set",
              },
            }),
          },
        }),
      }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as {
      result: { structuredContent: { diffSummary: { createCount: number; quarantinedErrorCount: number } } };
    };
    expect(mcpJson.result.structuredContent.diffSummary).toMatchObject({
      createCount: 1,
      quarantinedErrorCount: 0,
    });

    // 2. /api/v1/run-pipeline with numeric id + trailing empty object row + genuine missing-PK row
    const ctx2 = createExecutionContext();
    const apiRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/run-pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rows: [
            { id: 101, Title: "Valid Hat", Price: 19.99 },
            { id: "", Title: "Orphan Hat", Price: 19.99 },
            { id: "", Title: "", Price: "" },
          ],
        }),
      }),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    expect(apiRes.status).toBe(200);
    const apiJson = (await apiRes.json()) as {
      result: {
        summary: { totalInputRows: number; createCount: number; quarantinedErrorCount: number };
        quarantinedRows: Array<{ errors: Array<{ code: string }> }>;
      };
    };
    expect(apiJson.result.summary).toMatchObject({
      totalInputRows: 2,
      createCount: 1,
      quarantinedErrorCount: 1,
    });
    expect(apiJson.result.quarantinedRows[0]?.errors[0]?.code).toBe("REQUIRED_FIELD_MISSING");

    // 3. /mcp with sibling top-level target + wrapped input, and JSON-string catalog in `data`
    const ctx3 = createExecutionContext();
    const siblingWrapRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 32,
          method: "tools/call",
          params: {
            name: "normalize_supplier_catalog_csv",
            arguments: {
              target: "shopify_product_set",
              input: { csv: "SKU,Title,Price\nA-9,Trail Vest,49.00\n" },
            },
          },
        }),
      }),
      env,
      ctx3
    );
    await waitOnExecutionContext(ctx3);
    expect(siblingWrapRes.status).toBe(200);
    const siblingWrapJson = (await siblingWrapRes.json()) as {
      result: { structuredContent: { diffSummary: { createCount: number; quarantinedErrorCount: number } } };
    };
    expect(siblingWrapJson.result.structuredContent.diffSummary).toMatchObject({
      createCount: 1,
      quarantinedErrorCount: 0,
    });

    const ctx4 = createExecutionContext();
    const jsonDataRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 33,
          method: "tools/call",
          params: {
            name: "normalize_supplier_catalog_csv",
            arguments: {
              data: '{"sku":"A-10","title":"Single Json Row","price":22}',
            },
          },
        }),
      }),
      env,
      ctx4
    );
    await waitOnExecutionContext(ctx4);
    expect(jsonDataRes.status).toBe(200);
    const jsonDataRpc = (await jsonDataRes.json()) as {
      result: { structuredContent: { diffSummary: { createCount: number; quarantinedErrorCount: number } } };
    };
    expect(jsonDataRpc.result.structuredContent.diffSummary).toMatchObject({
      createCount: 1,
      quarantinedErrorCount: 0,
    });

    // 4. audit_csv_schema_drift with leading blank line + BOM + quoted header containing delimiter
    const ctx5 = createExecutionContext();
    const bomDriftRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 34,
          method: "tools/call",
          params: {
            name: "audit_csv_schema_drift",
            arguments: {
              expectedHeaders: ["SKU, Primary", "Title", "Price", "Stock"],
              incomingCsv: '\n\uFEFF"SKU, Primary",Title,Price,Stock\nA-1,Hat,15.00,10\n',
            },
          },
        }),
      }),
      env,
      ctx5
    );
    await waitOnExecutionContext(ctx5);
    expect(bomDriftRes.status).toBe(200);
    const bomDriftRpc = (await bomDriftRes.json()) as {
      result: { structuredContent: { passed: boolean; severity: string; unchangedColumns: string[] } };
    };
    expect(bomDriftRpc.result.structuredContent).toMatchObject({
      passed: true,
      severity: "healthy",
      unchangedColumns: ["SKU, Primary", "Title", "Price", "Stock"],
    });
  });

  it("does not emit verifier_fail friction for auto-healable drift and respects X-PiStack-Internal: 1", async () => {
    const capturedEvents: Array<Record<string, unknown>> = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === OPS_INGEST_URL && init?.body) {
        capturedEvents.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      }
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    });

    try {
      // Auto-healable drift should emit mcp_call funnel event, NOT verifier_fail friction
      const ctx1 = createExecutionContext();
      const res1 = await worker.fetch(
        new IncomingRequest("https://clearsync.pistacks.com/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 41,
            method: "tools/call",
            params: {
              name: "audit_csv_schema_drift",
              arguments: {
                incomingCsv: "Supplier_Ref_No,Product_Title,WholesalePrice (€),Available_Stock\nAN-1,Merino Crew,€ 48.50,14\n",
              },
            },
          }),
        }),
        env,
        ctx1
      );
      await waitOnExecutionContext(ctx1);
      expect(res1.status).toBe(200);
      const rpc1 = (await res1.json()) as {
        result: { structuredContent: { severity: string; unresolvedMissingColumns: string[] } };
      };
      expect(rpc1.result.structuredContent.severity).toBe("warning_auto_healable");
      expect(rpc1.result.structuredContent.unresolvedMissingColumns).toEqual([]);
      expect(capturedEvents.some((e) => e.stage === "mcp_call")).toBe(true);
      expect(capturedEvents.some((e) => e.kind === "friction")).toBe(false);

      // X-PiStack-Internal: 1 should suppress telemetry completely
      capturedEvents.length = 0;
      const ctx2 = createExecutionContext();
      const res2 = await worker.fetch(
        new IncomingRequest("https://clearsync.pistacks.com/api/v1/run-pipeline", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-PiStack-Internal": "1" },
          body: JSON.stringify({ rawInput: "SKU,Title,Price\nA-1,Hat,15.00" }),
        }),
        env,
        ctx2
      );
      await waitOnExecutionContext(ctx2);
      expect(res2.status).toBe(200);
      expect(capturedEvents).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("PiStack Ops Telemetry, Beacon CSP & IndexNow Routes", () => {
  it("injects ops.pistacks.com/beacon.js on HTML pages, whitelists ops.pistacks.com in CSP script-src & connect-src, and serves IndexNow key", async () => {
    const ctx1 = createExecutionContext();
    const homeRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/"),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(homeRes.status).toBe(200);

    const csp = homeRes.headers.get("Content-Security-Policy") || "";
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://ops.pistacks.com");
    expect(csp).toContain("connect-src 'self' https://api.monday.com https://ops.pistacks.com");

    const html = await homeRes.text();
    expect(html).toContain(
      '<script defer src="https://ops.pistacks.com/beacon.js" data-app="clearsync-importer"></script>'
    );

    const ctx2 = createExecutionContext();
    const keyRes = await worker.fetch(
      new IncomingRequest(`https://clearsync.example/${CLEARSYNC_INDEXNOW_KEY}.txt`),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    expect(keyRes.status).toBe(200);
    expect(await keyRes.text()).toBe(CLEARSYNC_INDEXNOW_KEY);
  });

  it("emits funnel, friction (verifier_fail), and error telemetry to https://ops.pistacks.com/v1/ingest and Sentry envelope endpoint", async () => {
    const capturedEvents: Array<Record<string, unknown>> = [];
    const capturedSentryItems: Array<Record<string, unknown>> = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === "https://ops.pistacks.com/v1/ingest" && init?.body) {
        capturedEvents.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      }
      if (
        urlStr.startsWith(
          "https://o4511750465650688.ingest.de.sentry.io/api/4512593907089488/envelope/"
        ) &&
        init?.body
      ) {
        const lines = String(init.body).trim().split("\n");
        if (lines[2]) {
          capturedSentryItems.push(JSON.parse(lines[2]) as Record<string, unknown>);
        }
        return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
      }
      return new Response("not mocked", { status: 500 });
    });

    try {
      const ctx = createExecutionContext();
      const req = new IncomingRequest("https://clearsync.pistacks.com/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 77,
          method: "tools/call",
          params: {
            name: "audit_csv_schema_drift",
            arguments: {
              expectedHeaders: ["SKU", "Title", "Cost", "Stock"],
              incomingHeaders: ["SKU", "Title", "SKU"],
            },
          },
        }),
      });

      const res = await worker.fetch(req, env, ctx);
      expect(res.status).toBe(200);

      reportUnhandledWorkerError(req, ctx, new Error("Simulated ClearSync crash"), "unit_test");
      await waitOnExecutionContext(ctx);

      expect(
        capturedEvents.some(
          (e) => e.app === "clearsync-importer" && e.kind === "funnel" && e.stage === "mcp_call"
        )
      ).toBe(true);
      expect(
        capturedEvents.some(
          (e) =>
            e.app === "clearsync-importer" &&
            e.kind === "friction" &&
            e.category === "verifier_fail" &&
            e.rule === "csv_duplicate_headers"
        )
      ).toBe(true);
      expect(
        capturedEvents.some(
          (e) => e.app === "clearsync-importer" && e.kind === "error"
        )
      ).toBe(true);

      expect(capturedSentryItems).toHaveLength(2);
      const frictionSentry = capturedSentryItems.find((i) => i.level === "warning") as {
        tags: Record<string, string>;
      };
      expect(frictionSentry.tags.app).toBe("clearsync-importer");
      expect(frictionSentry.tags.route).toBe("/mcp");
      expect(frictionSentry.tags.rule).toBe("csv_duplicate_headers");

      const errorSentry = capturedSentryItems.find((i) => i.level === "error") as {
        tags: Record<string, string>;
      };
      expect(errorSentry.tags.app).toBe("clearsync-importer");
      expect(errorSentry.tags.route).toBe("/mcp");
      expect(errorSentry.tags.rule).toBe("unhandled:Error");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("Conversion Upgrades: Post-Run Pro Deliverables Panel, Upgrade CTA Beacon & MCP proUpgrade", () => {
  it("appends non-breaking proUpgrade metadata to both normalize_supplier_catalog_csv and audit_csv_schema_drift MCP responses", async () => {
    const csvWithMissingKey = [
      "Item_SKU,Product_Title,Unit_Cost,On_Hand_Qty",
      ",Orphan Jacket,$45.00,10",
      "AN-101,Merino Crew,$40.00,5",
    ].join("\n");

    const ctx1 = createExecutionContext();
    const normRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 91,
          method: "tools/call",
          params: {
            name: "normalize_supplier_catalog_csv",
            arguments: { csv: csvWithMissingKey, target: "shopify_product_set" },
          },
        }),
      }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(normRes.status).toBe(200);

    const normRpc = (await normRes.json()) as {
      result: {
        content: Array<{ type: string; text: string }>;
        structuredContent: {
          diffSummary: { quarantinedErrorCount: number };
          proUpgrade: {
            plan: string;
            summary: string;
            priceOnceUsd: number;
            pro: { capabilities: string[] };
            upgradeUrl: string;
            pricingUrl: string;
            mcpEndpoint: string;
            capabilities: string[];
          };
        };
      };
    };

    const normTextJson = JSON.parse(normRpc.result.content[0]!.text) as typeof normRpc.result.structuredContent;
    for (const payload of [normRpc.result.structuredContent, normTextJson]) {
      expect(payload.diffSummary.quarantinedErrorCount).toBe(1);
      expect(payload.proUpgrade).toBeDefined();
      expect(payload.proUpgrade.plan).toBe("One-Time Clean-Pack");
      expect(payload.proUpgrade.priceOnceUsd).toBe(15);
      expect(payload.proUpgrade.upgradeUrl).toBe(trackedPack);
      expect(payload.proUpgrade.pricingUrl).toBe("https://clearsync.pistacks.com/pricing");
      expect(payload.proUpgrade.mcpEndpoint).toBe("https://clearsync.pistacks.com/mcp");
      expect(payload.proUpgrade.summary).toContain("1 row(s) quarantined");
      expect(payload.proUpgrade.capabilities.join(" ")).toContain("10,000-row batch");
      expect(payload.proUpgrade.pro.capabilities.join(" ")).toContain("drift alerts");
    }

    const ctx2 = createExecutionContext();
    const driftRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 92,
          method: "tools/call",
          params: {
            name: "audit_csv_schema_drift",
            arguments: {
              expectedHeaders: ["Item_SKU", "Product_Title", "Unit_Cost_EUR", "On_Hand_Qty"],
              incomingCsv:
                "Supplier_Ref_No,Product_Title,WholesalePrice (€),Available_Stock\nAN-1,Merino Crew,€ 48.50,12\n",
            },
          },
        }),
      }),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    expect(driftRes.status).toBe(200);

    const driftRpc = (await driftRes.json()) as {
      result: {
        content: Array<{ type: string; text: string }>;
        structuredContent: {
          driftDetected: boolean;
          proUpgrade: {
            plan: string;
            summary: string;
            priceOnceUsd: number;
            pro: { capabilities: string[] };
            upgradeUrl: string;
            pricingUrl: string;
            mcpEndpoint: string;
            capabilities: string[];
          };
        };
      };
    };

    const driftTextJson = JSON.parse(driftRpc.result.content[0]!.text) as typeof driftRpc.result.structuredContent;
    for (const payload of [driftRpc.result.structuredContent, driftTextJson]) {
      expect(payload.driftDetected).toBe(true);
      expect(payload.proUpgrade).toBeDefined();
      expect(payload.proUpgrade.priceOnceUsd).toBe(15);
      expect(payload.proUpgrade.upgradeUrl).toBe(trackedPack);
      expect(payload.proUpgrade.mcpEndpoint).toBe("https://clearsync.pistacks.com/mcp");
      expect(payload.proUpgrade.summary).toContain("Schema drift detected");
      expect(payload.proUpgrade.pro.capabilities.join(" ")).toContain("Scheduled recurring");
      expect(payload.proUpgrade.capabilities.join(" ")).toContain("10,000-row batch");
    }
  });

  it("renders contextual post-run Pro deliverables panel and upgrade CTA markup on / and /monday-view, and wires /pricing Polar CTA", async () => {
    const ctxHome = createExecutionContext();
    const homeRes = await worker.fetch(new IncomingRequest("https://clearsync.example/"), env, ctxHome);
    await waitOnExecutionContext(ctxHome);
    expect(homeRes.status).toBe(200);
    const homeHtml = await homeRes.text();

    expect(homeHtml).toContain('id="pro-deliverables-panel"');
    expect(homeHtml).toContain("One-Time Clean-Pack ($15 once)");
    expect(homeHtml).toContain("Starter ($19/mo)");
    expect(homeHtml).toContain("https://clearsync.pistacks.com/mcp");
    expect(homeHtml).toContain(`href="/checkout/pack15"`);
    expect(homeHtml).toContain(`href="/checkout/starter"`);
    expect(homeHtml).toContain(`href="/checkout/pro"`);
    expect(homeHtml).toContain("Pro · $39/mo");
    expect(homeHtml).toContain('id="pro-pricing-link" href="/pricing"');
    expect(homeHtml).not.toMatch(/<a [^>]*data-ops-upgrade/);
    expect(homeHtml).not.toContain("buy.polar.sh");
    expect(homeHtml).not.toContain("/api/v1/intent");
    expect(homeHtml).not.toContain("upgrade_click");
    expect(homeHtml).toContain("clearsync-importer");

    const ctxMonday = createExecutionContext();
    const mondayRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/monday-view"),
      env,
      ctxMonday
    );
    await waitOnExecutionContext(ctxMonday);
    expect(mondayRes.status).toBe(200);
    const mondayHtml = await mondayRes.text();

    expect(mondayHtml).toContain('id="pro-deliverables-panel"');
    expect(mondayHtml).toContain('id="pro-upgrade-cta" href="/monday-pricing"');
    expect(mondayHtml).not.toMatch(/data-ops-upgrade|upgrade_click/);
    expect(mondayHtml.toLowerCase()).not.toContain("buy.polar.sh");

    const ctxPricing = createExecutionContext();
    const pricingRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/pricing"),
      env,
      ctxPricing
    );
    await waitOnExecutionContext(ctxPricing);
    expect(pricingRes.status).toBe(200);
    const pricingHtml = await pricingRes.text();
    expect(pricingHtml).toContain(`href="/checkout/pro"`);
    expect(pricingHtml).toContain("Pro for high-volume API and MCP automation");
    expect(pricingHtml).toContain("Pro · $39/mo");
    expect(pricingHtml).not.toContain("$79/mo via Polar");
  });

  it("executes valid inline workbench JS that contextualizes quarantines/drift without upgrade beacons", async () => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new IncomingRequest("https://clearsync.example/"), env, ctx);
    await waitOnExecutionContext(ctx);
    const html = await res.text();

    const scriptMatch = html.match(/<script type="module">\n([\s\S]*?)\n<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;

    // Verify zero JS syntax errors in the generated module script
    expect(() => new Function(scriptBody)).not.toThrow();

    // Exercise the extracted renderProDeliverablesPanel logic with DOM mocks
    const beaconCalls: Array<{ url: string; payload: Record<string, unknown> }> = [];
    const elMap = new Map<string, Record<string, unknown>>();
    const makeEl = (id: string) => {
      const classes = new Set<string>();
      const listeners = new Map<string, Array<(e: unknown) => void>>();
      const el = {
        id,
        hidden: true,
        textContent: "",
        innerHTML: "",
        value: "",
        disabled: false,
        className: "",
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, force?: boolean) => {
            if (force === undefined ? !classes.has(c) : force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c: string) => classes.has(c),
        },
        setAttribute: () => {},
        getAttribute: () => "",
        toggleAttribute: () => {},
        scrollIntoView: () => {},
        focus: () => {},
        close: () => {},
        showModal: () => {},
        addEventListener: (ev: string, fn: (e: unknown) => void) => {
          const list = listeners.get(ev) || [];
          list.push(fn);
          listeners.set(ev, list);
        },
        _listeners: listeners,
      };
      elMap.set(id, el);
      return el;
    };

    const ctaEl = makeEl("pro-upgrade-cta");
    const panelEl = makeEl("pro-deliverables-panel");
    const badgeEl = makeEl("pro-deliverables-badge");
    const headingEl = makeEl("pro-deliverables-heading");
    const contextEl = makeEl("pro-deliverables-context");

    const mockDocument = {
      getElementById: (id: string) => elMap.get(id) ?? makeEl(id),
      querySelector: () => null,
      querySelectorAll: (sel: string) => (sel === '[data-ops-upgrade="post-run-result"]' ? [ctaEl] : []),
    };

    const fn = new Function(
      "document",
      "window",
      "location",
      "navigator",
      "localStorage",
      "fetch",
      "Blob",
      "HTMLDialogElement",
      scriptBody + "\nreturn { renderProDeliverablesPanel };"
    );

    const mockWin: Record<string, unknown> = {};
    const startupFetch = vi.fn();
    const { renderProDeliverablesPanel } = fn(
      mockDocument,
      mockWin,
      { pathname: "/" },
      {
        sendBeacon: (url: string, blob: { text: () => Promise<string>; _raw?: string }) => {
          beaconCalls.push({ url, payload: JSON.parse(blob._raw || "{}") });
          return true;
        },
      },
      { getItem: () => "test-ws", setItem: () => {} },
      startupFetch,
      class MockBlob {
        _raw: string;
        constructor(parts: string[]) {
          this._raw = parts.join("");
        }
      },
      function MockDialog() {}
    ) as { renderProDeliverablesPanel: (res: unknown, drift: unknown) => void };

    expect(startupFetch).not.toHaveBeenCalled();

    expect((ctaEl._listeners as Map<string, unknown>).has("click")).toBe(false);
    expect(beaconCalls).toHaveLength(0);

    renderProDeliverablesPanel(
      {
        summary: {
          totalInputRows: 520,
          durationMs: 12,
          apiCallsSavedCount: 41,
          quarantinedErrorCount: 6,
        },
        quarantinedRows: [{ errors: [{ code: "MISSING_PRIMARY_KEY" }] }],
      },
      { driftDetected: true, remappedColumns: [{ oldHeader: "Unit_Cost_EUR", newHeader: "WholesalePrice (€)" }] }
    );

    expect(panelEl.hidden).toBe(false);
    expect((panelEl.classList as { contains: (c: string) => boolean }).contains("is-quarantine")).toBe(true);
    expect(String(headingEl.textContent)).toContain("Matched 1 Renamed Column(s)");
    expect(String(contextEl.textContent)).toContain("Missing SKU");
    expect(String(contextEl.textContent)).not.toContain("MISSING_PRIMARY_KEY");
  });
});

describe("Repair responses", () => {
  async function post(body: unknown, name?: string) {
    const ctx = createExecutionContext();
    const path = name ? "/mcp" : "/api/v1/run-pipeline";
    const response = await worker.fetch(new IncomingRequest("https://clearsync.pistacks.com" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(name ? {
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: body },
      } : body),
    }), env, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  }

  const normalize = "normalize_supplier_catalog_csv";
  const audit = "audit_csv_schema_drift";
  const proUpgrade = {
    cleanPack: { priceOnceUsd: 15, checkoutUrl: "https://clearsync.pistacks.com/checkout/pack15" },
    starter: { priceMonthlyUsd: 19, checkoutUrl: "https://clearsync.pistacks.com/checkout/starter" },
    checkoutUrl: trackedPack, priceOnceUsd: 15,
    wiseB2bInvoiceUrl: expect.stringContaining("/pricing"),
  };

  it("returns the requested key even when absent on both transports", async () => {
    const body = { strictPrimaryKey: true, primaryKeyField: "record_id", csv: "SKU,Title\nA,Hat", isSample: true };
    const expected = {
      proUpgrade,
      repairHint: {
        cleanPack: { priceOnceUsd: 15, checkoutUrl: trackedPack },
        reason: "MISSING_PRIMARY_KEY", recommendedAction: expect.stringContaining("primaryKeyField"), detectedHeaders: ["SKU", "Title"],
        expectedKeyColumns: ["record_id"], minimalExample: { csv: expect.any(String) },
      },
    };
    expect(await (await post(body)).json()).toMatchObject(expected);
    expect(await (await post(body, normalize)).json()).toMatchObject({ result: { _meta: { upgrade: proUpgrade }, structuredContent: expected } });
  });

  it("resolves a saved key once across the file and never borrows SKU", async () => {
    const { spec } = await (await post({ csv: "record_id,Title\n1,Hat", isSample: true })).json<{ spec: object }>();
    const run = await post({ spec, strictMode: true, csv: "\uFEFF  ReCord ID ,Title,SKU\n2,Cap,X\n,Hat,Y", isSample: true });
    expect(await run.json()).toMatchObject({
      result: { summary: { createCount: 1, quarantinedErrorCount: 1 } },
      repairHint: { expectedKeyColumns: ["ReCord ID"] },
    });
  });

  const billing = {
    cleanPack: { name: "One-Time Clean-Pack", priceOnceUsd: 15, checkoutUrl: trackedPack },
    wiseB2bInvoiceUrl: "https://clearsync.pistacks.com/pricing#wise-invoice",
    wiseB2bInvoiceEndpoint: "https://clearsync.pistacks.com/api/v1/lead",
  };

  it.each([{ strictMode: true }, { dedupStrategy: "quarantine_duplicates" }])("reports collisions without exposing key values %o", async policy => {
    const csv = "SKU,Title,Price,Stock\nprivate42,Hat,10,2\nPRIVATE42,Cap,11,3\nprivate42,Top,12,4";
    for (const tool of [undefined, normalize]) {
      const response = await post({ csv, ...policy }, tool);
      const body = await response.json<any>();
      const content = tool ? body.result.structuredContent : body;
      expect(content.repairHint).toMatchObject({
        ...billing, reason: "DUPLICATE_PRIMARY_KEY", keyColumnNumbers: [1], duplicateCount: 2,
        collisions: [{ sourceRowNumber: 3, conflictsWithRow: 2 }, { sourceRowNumber: 4, conflictsWithRow: 2 }],
      });
      expect(JSON.stringify(content.repairHint)).not.toMatch(/private42/i);
      expect(tool ? content.diffSummary : content.result.summary).toMatchObject({
        createCount: 1, quarantinedErrorCount: 2, duplicatesMergedCount: 0,
      });
    }
  });

  it("separates one missing supplier column from two missing Shopify fields", async () => {
    const response = await post({ expectedHeaders: ["SKU", "Name", "Stock"], incomingHeaders: ["SKU", "Name"] }, audit);
    const body = await response.json<any>();
    expect(JSON.stringify(body.result.structuredContent.repairHint)).not.toMatch(/workbench|deterministic|co-pilot|Workers AI/i);
    expect(body).toMatchObject({ result: { structuredContent: {
      severity: "blocking_schema_error",
      message: expect.stringContaining("unresolvedMissing=1, unmappedRequired=2, emptyHeaders=0, duplicates=0, missingBeforeRemap=1, remapped=0"),
      repairHint: { ...billing, reason: "csv_missing_columns", missingColumns: ["Stock"],
        unmappedRequiredTargetFields: ["price", "inventory_qty"], suggestedRenameMap: { Name: "title" } },
    } } });
  });

  it.each([
    ["\uFEFF Variant_SKU ", " Product TITLE ", "VariantPrice", "Variant Inventory Qty"],
    ["SKU, Primary", "Name", "Regular_price", "Stock"],
    ["VARIANTSKU", "Title", "Variant Price", "Inventory Quantity"],
  ])("maps Shopify aliases from %s without inventing values", async (...incomingHeaders) => {
    const response = await post({ incomingHeaders }, audit);
    expect(await response.json()).toMatchObject({ result: { structuredContent: {
      severity: "warning_auto_healable", unresolvedMissingColumns: [], unmappedRequiredTargetFields: [],
      repairHint: { suggestedRenameMap: { [incomingHeaders[0].trim()]: "sku", [incomingHeaders[3]]: "inventory_qty" } },
    } } });
  });

  it("rejects comparison prices, dates, stock flags and tracking policies", async () => {
    const incomingHeaders = ["SKU", "Name", "Variant Compare At Price", "Date_sale_price_starts",
      "In_stock?", "Variant Inventory Tracker", "Variant Inventory Policy", "__proto__", "constructor"];
    const response = await post({ incomingHeaders, expectedHeaders: incomingHeaders }, audit);
    expect(await response.json()).toMatchObject({ result: { structuredContent: {
      severity: "blocking_schema_error", repairHint: { ...billing, reason: "csv_unmapped_required_fields",
        missingColumns: [], unmappedRequiredTargetFields: ["price", "inventory_qty"] },
    } } });
  });

  it.each([true, false])("returns REST mapping advice with missing baseline = %s", async missing => {
    const { spec } = await (await post({ csv: missing ? "SKU,Name,Stock\n1,Hat,3" : "SKU,Name\n1,Hat", isSample: true })).json<{ spec: object }>();
    const ctx = createExecutionContext();
    const response = await worker.fetch(new IncomingRequest("https://clearsync.pistacks.com/api/v1/heal-drift", {
      method: "POST", headers: { "Content-Type": "application/json", "X-PiStack-Internal": "1" },
      body: JSON.stringify({ spec, newHeaders: ["SKU", "Name"], isSample: true }),
    }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await response.json()).toMatchObject({ repairHint: {
      ...billing, reason: missing ? "csv_missing_columns" : "csv_unmapped_required_fields",
      missingColumns: missing ? ["Stock"] : [], unmappedRequiredTargetFields: ["price", "inventory_qty"],
      suggestedRenameMap: { Name: "title" },
    } });
  });

  it("describes drift against the expected key", async () => {
    const res = await post({ incomingHeaders: ["Name"], expectedHeaders: ["invoice_id", "Name"] }, audit);
    expect(await res.json()).toMatchObject({ result: { _meta: { upgrade: proUpgrade }, structuredContent: {
      proUpgrade, repairHint: {
        cleanPack: { priceOnceUsd: 15, checkoutUrl: trackedPack },
        reason: "csv_missing_columns", recommendedAction: expect.stringContaining("Restore"), detectedHeaders: ["Name"], expectedKeyColumns: ["invoice_id"],
        missingColumns: ["invoice_id"], minimalExample: expect.any(Object),
      },
    } } });
  });

  it.each([
    [normalize, { csv: "SKU,Title" }, ["SKU", "Title"]],
    [normalize, { csv: ",,\nX,Hat,1" }, []],
    [normalize, { csv: "1,2\n3,4" }, []],
    [normalize, { rows: [{ SKU: " " }] }, ["SKU"]],
    [normalize, { rows: [{ SKU: "X" }, false] }, []],
    [normalize, { csv: 'SKU,Title\nA,"Hat' }, ["SKU", "Title"]],
    [audit, { incomingCsv: "{broken" }, []],
    [audit, { incomingCsv: "not a csv" }, ["not a csv"]],
    [audit, { incomingHeaders: ["SKU"], expectedHeaders: "bad" }, ["SKU"]],
    [normalize, { csv: "A-1,Hat,12.50\nB-2,Cap,15" }, []],
    [audit, { incomingHeaders: ["SKU", null] }, ["SKU"]],
    [audit, { incomingCsv: ",,\n1,2,3" }, []],
    [audit, { incomingHeaders: ["SKU"], expectedHeaders: [" "] }, ["SKU"]],
  ] as const)("rejects invalid %s input before telemetry (%j)", async (tool, input, detectedHeaders) => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      expect(await (await post(input, tool)).json()).toMatchObject({
        error: { code: -32602, data: {
          repairHint: { detectedHeaders, recommendedAction: expect.any(String), minimalExample: expect.any(Object) },
          _meta: { upgrade: proUpgrade },
        } },
      });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects empty probes without friction events", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
    try {
      expect((await post(null)).status).toBe(400);
      expect((await post({ csv: "SKU,Title" })).status).toBe(400);
      for (const response of [await post({ csv: "SKU,Title" }, normalize), await post({ headers: [" "] }, audit)]) {
        expect(await response.json()).toMatchObject({ error: { code: -32602 } });
      }
      expect(spy.mock.calls.some(([, init]) => String(init?.body).includes('"kind":"friction"'))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

it("counts discovery and successful tool executions and attaches upgrade metadata inside the result", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  async function rpc(method: string, params?: object, headers?: Record<string, string>) {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new IncomingRequest("https://clearsync.pistacks.com/mcp", {
      method: "POST", headers, body: method ? JSON.stringify({ jsonrpc: "2.0", id: 0, method, params }) : "{",
    }), { ...env, OPS_EVAL_INGEST_TOKEN: crypto.randomUUID() }, ctx);
    await waitOnExecutionContext(ctx);
    return response.json();
  }
  try {
    const normalize = { name: "normalize_supplier_catalog_csv", arguments: { csv: "SKU,Title\nX,Hat" } };
    const audit = { name: "audit_csv_schema_drift", arguments: { incomingCsv: "Supplier_Ref_No,Product_Title,WholesalePrice (€),Available_Stock\nAN-1,Merino Crew,€ 48.50,14\n" } };
    const meta = { jsonrpc: "2.0", id: 0, result: { _meta: { upgrade: {
      priceOnceUsd: 15, checkoutUrl: trackedPack,
      cleanPack: { name: "One-Time Clean-Pack", priceOnceUsd: 15, rows: 10000, expires: false,
        checkoutUrl: "https://clearsync.pistacks.com/checkout/pack15" },
      starter: { name: "Starter", priceMonthlyUsd: 19, rowsCap: 100000, aiTokensCap: 250000,
        checkoutUrl: "https://clearsync.pistacks.com/checkout/starter" },
      pro: { name: "ClearSync Pro", priceMonthlyUsd: 39, rowsCap: 500000, aiTokensCap: 1000000, checkoutUrl: trackedPro },
      recovery: { orderStatusEndpoint: "https://clearsync.pistacks.com/api/v1/entitlement" },
      activation: { instructions: expect.stringContaining("X-Workspace-Id") },
      wiseB2bInvoiceUrl: "https://clearsync.pistacks.com/pricing#wise-invoice",
      limits: { maxDataRowsPerBatch: 10000, monthly: { free: { rowsCap: 25000 }, pro: { rowsCap: 500000 } } },
      wiseB2bInvoiceEndpoint: "https://clearsync.pistacks.com/api/v1/lead",
    } } } };
    for (const method of ["initialize", "tools/list"]) expect(await rpc(method)).toMatchObject(meta);
    expect(spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).toolName)).toEqual(["initialize", "tools/list"]);
    spy.mockClear();
    expect(await rpc("")).toMatchObject({ error: { code: -32700 } });
    for (const { name } of [normalize, audit]) {
      expect(await rpc("tools/call", { name, arguments: {} })).toMatchObject({ error: { code: -32602 } });
    }
    expect(await rpc("tools/call", {})).toMatchObject({ error: { code: -32602, data: {
      repairHint: { recommendedAction: expect.stringContaining("tools/list") },
    } } });
    await rpc("tools/call", normalize, { "x-ops-telemetry-test": "1" });
    await rpc("tools/call", audit, { "X-PiStack-Internal": "1" });
    expect(spy).not.toHaveBeenCalled();
    expect(await rpc("tools/call", { ...normalize, clientInfo: { name: "Cursor" } })).toMatchObject(meta);
    expect(await rpc("tools/call", { ...audit, clientInfo: { name: "secret@example.com" } })).toMatchObject(meta);
    const funnel = spy.mock.calls.filter(([url]) => url === OPS_INGEST_URL);
    expect(funnel.map(([, init]) => JSON.parse(String(init?.body)))).toMatchObject([
      { toolName: normalize.name, clientInfo: { name: "cursor" } },
      { toolName: audit.name, clientInfo: { name: "unknown" } },
    ]);
    expect(JSON.stringify(funnel)).not.toContain("secret@example.com");
    expect(funnel.map(([, init]) => JSON.parse(String(init?.body)).stage)).toEqual(["mcp_call", "mcp_call"]);
    expect(spy.mock.calls.filter(([url]) => url === "https://ops.pistacks.com/v1/evals/real-runs")).toHaveLength(1);
    spy.mockClear();
    expect(await rpc("tools/call", { ...normalize, arguments: { ...normalize.arguments, usePack: true },
      _meta: { clientInfo: { name: "codex-mcp-client" } } })).toMatchObject({ result: { isError: true } });
    expect(spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toMatchObject([
      { stage: "mcp_call", toolName: normalize.name, clientInfo: { name: "codex-mcp-client" } },
    ]);
  } finally {
    spy.mockRestore();
  }
});

it("bounds streamed MCP requests without Content-Length", async () => {
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(4 * 1024 * 1024));
    controller.enqueue(new Uint8Array(1));
    controller.close();
  } });
  const response = await worker.fetch(new IncomingRequest("https://clearsync.example/mcp", { method: "POST", body }), env, createExecutionContext());
  expect(response.status).toBe(413);
});

it("carries an allowlisted initialize name to a stateless tool call", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  async function send(method: string, params: object, headers?: Record<string, string>) {
    const ctx = createExecutionContext();
    const response = await worker.fetch(new IncomingRequest("https://clearsync.pistacks.com/mcp", {
      method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }), env, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  }
  try {
    const init = await send("initialize", { clientInfo: { name: "Claude-Desktop", version: "1" } });
    const session = init.headers.get("Mcp-Session-Id");
    expect(session).toBeTruthy();
    const headers = { "Mcp-Session-Id": session! };
    await send("tools/list", {}, headers);
    expect(await (await send("resources/list", {}, headers)).json()).toMatchObject({ result: { resources: [] } });
    expect(await (await send("prompts/list", {}, headers)).json()).toMatchObject({ result: { prompts: [] } });
    await send("ping", {}, headers);
    await send("tools/call", { name: "audit_csv_schema_drift", arguments: { incomingHeaders: ["SKU", "Price"] } }, headers);
    const calls = spy.mock.calls.filter(([url]) => url === OPS_INGEST_URL)
      .map(([, init]) => JSON.parse(String(init?.body))).filter(e => e.stage === "mcp_call");
    expect(calls).toMatchObject(["initialize", "tools/list", "resources/list", "prompts/list", "ping", "audit_csv_schema_drift"].map(toolName => ({
      toolName, clientInfo: { name: "claude-desktop" },
    })));
    for (const [url, init] of spy.mock.calls) {
      if (url !== OPS_INGEST_URL) continue;
      expect(new Headers(init?.headers).get("User-Agent")).toBe("clearsync-importer-worker/1.0");
    }
    expect(JSON.stringify(calls)).not.toContain(session);
    expect((await send("initialize", { clientInfo: { name: "Private Customer" } })).headers.has("Mcp-Session-Id")).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

it("distinguishes missing target coverage from missing baseline headers in the audit and Ops detail", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  try {
    const ctx = createExecutionContext();
    const headers = ["sku", "title", "price"];
    const response = await worker.fetch(new IncomingRequest("https://clearsync.pistacks.com/mcp", {
      method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "audit_csv_schema_drift", arguments: { incomingHeaders: headers, expectedHeaders: headers },
      } }),
    }), env, ctx);
    await waitOnExecutionContext(ctx);
    const { result } = await response.json() as { result: { structuredContent: { message: string } } };
    const rule = "csv_unmapped_required_fields";
    expect(result.structuredContent).toMatchObject({
      rule, passed: false, driftDetected: false, severity: "blocking_schema_error",
      missingColumns: [], unresolvedMissingColumns: [], driftedRemaps: [], duplicateColumns: [], emptyHeaderIndices: [],
      unmappedRequiredTargetFields: ["inventory_qty"],
      repairHint: { reason: rule, missingColumns: [], recommendedAction: expect.stringContaining("inventory_qty") },
    });
    const { message } = result.structuredContent;
    expect(message).toContain("unresolvedMissing=0, unmappedRequired=1, emptyHeaders=0, duplicates=0, missingBeforeRemap=0, remapped=0");
    const friction = spy.mock.calls.filter(([url]) => url === OPS_INGEST_URL)
      .map(([, init]) => JSON.parse(String(init?.body))).filter(e => e.kind === "friction");
    expect(friction).toMatchObject([{ route: "/mcp", rule, message }]);
  } finally {
    spy.mockRestore();
  }
});

it("ignores notifications, malformed discovery and unsupported probes in Ops", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  try {
    for (const probe of [
      { method: "tools/list" }, { method: "notifications/initialized" },
      { id: null, method: "ping" }, { id: 1, method: "initialize", params: [] },
      { id: 2, method: "resources/list", params: "invalid" },
      { id: 2, method: "resources/list", params: { cursor: 42 } },
      { id: 2, method: "initialize", params: { capabilities: [] } },
      { id: 2, method: "tools/list", params: { _meta: "invalid" } },
      { id: 3, method: "private/probe" }, { id: 4, method: "tools/call", params: { name: "private" } },
    ]) {
      const ctx = createExecutionContext();
      await worker.fetch(new IncomingRequest("https://clearsync.pistacks.com/mcp", {
        method: "POST", body: JSON.stringify({ jsonrpc: "2.0", ...probe }),
      }), env, ctx);
      await waitOnExecutionContext(ctx);
    }
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
