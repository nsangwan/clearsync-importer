import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { reportUnhandledWorkerError } from "../src/telemetry";
import { CLEARSYNC_INDEXNOW_KEY } from "../src/ui/marketplace";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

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
      protocolVersion: string;
      transport: { type: string; url: string };
      tools: Array<{ name: string }>;
    };
    expect(manifest.registryName).toBe("io.github.nsangwan/clearsync");
    expect(manifest.protocolVersion).toBe("2025-03-26");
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
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initJson.result.protocolVersion).toBe("2025-03-26");
    expect(initJson.result.serverInfo.name).toBe("clearsync-importer");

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
      result: { tools: Array<{ name: string }> };
    };
    expect(listJson.result.tools).toHaveLength(2);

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
});

describe("PiStack Ops Telemetry, Beacon CSP & IndexNow Routes", () => {
  it("injects ops.preps.in/beacon.js on HTML pages, whitelists ops.preps.in in CSP script-src & connect-src, and serves IndexNow key", async () => {
    const ctx1 = createExecutionContext();
    const homeRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/"),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(homeRes.status).toBe(200);

    const csp = homeRes.headers.get("Content-Security-Policy") || "";
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://ops.preps.in");
    expect(csp).toContain("connect-src 'self' https://api.monday.com https://ops.preps.in");

    const html = await homeRes.text();
    expect(html).toContain(
      '<script defer src="https://ops.preps.in/beacon.js" data-app="clearsync-importer"></script>'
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

  it("emits funnel, friction (verifier_fail), and error telemetry to https://ops.preps.in/v1/ingest and Sentry envelope endpoint", async () => {
    const capturedEvents: Array<Record<string, unknown>> = [];
    const capturedSentryItems: Array<Record<string, unknown>> = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === "https://ops.preps.in/v1/ingest" && init?.body) {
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
      const req = new IncomingRequest("https://clearsync.preps.in/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ops-telemetry-test": "1",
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
