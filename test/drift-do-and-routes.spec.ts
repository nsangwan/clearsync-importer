import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { compilePipelineSpec } from "../src/ai/compiler";
import { healSchemaDrift } from "../src/ai/drift-healer";
import worker from "../src/index";
import { parseDelimitedText } from "../src/pipeline/parsers";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe("Self-Healing Schema Drift, Workers AI Compiler, SyncProfileDO SQLite & HTTP Routes", () => {
  it("detects Week-2 renamed supplier columns, auto-remaps PipelineSpec, and verifies 0 unexpected quarantines", async () => {
    const week1Csv = [
      "Item_SKU;Product_Title;Color / Size;Unit_Cost_EUR;On_Hand_Qty;Gross_Weight",
      'AN-101-NVY-S;"Merino Crew (Navy / S)";"Navy / S";€ 48,50;14;12 oz',
      'AN-101-NVY-M;"Merino Crew (Navy / M)";"Navy / M";€ 48,50;9;12 oz',
    ].join("\n");

    const p1 = parseDelimitedText(week1Csv);
    const compiled = await compilePipelineSpec({
      headers: p1.headers,
      sampleRows: p1.rows,
      targetPlatform: "shopify",
      userInstruction: "Split column Color / Size on / into Color and Size, apply 1.45x retail markup rounded to .99",
      allowAi: false,
    });

    // Week-2 supplier CSV renames 4 columns and inserts EU_Tariff_HS_Code!
    const week2Csv = [
      "Supplier_Ref_No;Product_Title;Variant_Options;WholesalePrice (€);Available_Stock;EU_Tariff_HS_Code;Gross_Weight",
      'AN-101-NVY-S;"Merino Crew (Navy / S)";"Navy / S";€ 51,00;22;6110.20.91;12 oz',
      'AN-101-NVY-M;"Merino Crew (Navy / M)";"Navy / M";€ 51,00;11;6110.20.91;12 oz',
    ].join("\n");

    const p2 = parseDelimitedText(week2Csv);
    const report = await healSchemaDrift({
      spec: compiled.spec,
      previousHeaders: p1.headers,
      newHeaders: p2.headers,
      sampleRows: p2.rows,
      allowAi: false,
    });

    expect(report.driftDetected).toBe(true);
    expect(report.addedIgnoredColumns).toContain("EU_Tariff_HS_Code");
    expect(report.unmappedFields).toHaveLength(0);
    expect(report.sampleVerification.verifiedZeroUnexpectedQuarantines).toBe(true);
    expect(report.sampleVerification.validRows).toBe(2);

    const remapMap = new Map(report.remappedColumns.map((r) => [r.oldHeader, r.newHeader]));
    expect(remapMap.get("Unit_Cost_EUR")).toBe("WholesalePrice (€)");
    expect(remapMap.get("On_Hand_Qty")).toBe("Available_Stock");
    expect(remapMap.get("Item_SKU")).toBe("Supplier_Ref_No");
    expect(remapMap.get("Color / Size")).toBe("Variant_Options");
  });

  it("merges valid Workers AI Llama-3.3-70B JSON suggestions while sanitizing nonexistent columns", async () => {
    const mockAi = {
      run: async () => ({
        response: JSON.stringify({
          name: "AI-Compiled Milan Knitwear Drop",
          columnMap: {
            sku: "Art_Nr",
            title: "Designation",
            cost_per_item: "Netto_EUR",
            inventory_qty: "Lager_Bestand",
            hallucinated_field: "Fake_Header_Not_In_CSV",
          },
          protectedFields: ["body_html"],
          rationale: "Mapped German/Italian apparel headers to Shopify schema.",
        }),
      }),
    } as unknown as Ai;

    const csv =
      "Art_Nr;Designation;Netto_EUR;Lager_Bestand\n" +
      "MK-01;Cashmere Polo;€ 75,00;19\n";
    const parsed = parseDelimitedText(csv);

    const out = await compilePipelineSpec({
      headers: parsed.headers,
      sampleRows: parsed.rows,
      targetPlatform: "shopify",
      userInstruction: "Add 40% retail markup rounded to .99",
      ai: mockAi,
      allowAi: true,
    });

    expect(out.usedWorkersAi).toBe(true);
    expect(out.spec.compiledBy).toBe("workers_ai_llama_3_3_70b");
    expect(out.spec.name).toBe("AI-Compiled Milan Knitwear Drop");
    const skuRule = out.spec.fieldMappings.find((m) => m.targetField === "sku");
    expect(skuRule?.sourceColumns).toEqual(["Art_Nr"]);
    const priceRule = out.spec.fieldMappings.find((m) => m.targetField === "price");
    expect(priceRule?.sourceColumns).toEqual(["Netto_EUR"]);
  });

  it("falls back cleanly to deterministic compiler when Workers AI throws or times out", async () => {
    const failingAi = {
      run: async () => {
        throw new Error("Simulated Workers AI timeout");
      },
    } as unknown as Ai;

    const parsed = parseDelimitedText("SKU,Title,Cost,Qty\nS-1,Test Tee,$12.00,8\n");
    const out = await compilePipelineSpec({
      headers: parsed.headers,
      sampleRows: parsed.rows,
      targetPlatform: "shopify",
      ai: failingAi,
      allowAi: true,
    });

    expect(out.usedWorkersAi).toBe(false);
    expect(out.fallbackReason).toContain("Simulated Workers AI timeout");
    expect(out.spec.fieldMappings.find((m) => m.targetField === "sku")?.sourceColumns).toEqual(["SKU"]);
  });

  it("persists profiles, isolates workspaces, and enforces hard monthly AI token caps in SyncProfileDO SQLite", async () => {
    const stubA = env.SYNC_PROFILES.getByName("test-tenant-alpha");
    const stubB = env.SYNC_PROFILES.getByName("test-tenant-beta");

    const parsed = parseDelimitedText("SKU,Title,Cost,Qty\nA-1,Alpha Shirt,$20.00,10\n");
    const compiled = await compilePipelineSpec({
      headers: parsed.headers,
      sampleRows: parsed.rows,
      targetPlatform: "shopify",
      allowAi: false,
    });

    const saved = await stubA.saveProfile({
      name: "Alpha Weekly Drop",
      targetPlatform: "shopify",
      headers: parsed.headers,
      spec: compiled.spec,
    });

    expect(saved.id).toBeTruthy();
    expect(await stubA.listProfiles()).toHaveLength(1);
    expect(await stubB.listProfiles()).toHaveLength(0); // Tenant isolation verified!

    // Enforce hard monthly AI token cap (50,000 free tokens)
    const c1 = await stubA.consumeAiTokens("test-tenant-alpha", 48_000);
    expect(c1.allowed).toBe(true);
    const c2 = await stubA.consumeAiTokens("test-tenant-alpha", 5_000);
    expect(c2.allowed).toBe(false); // Exceeds 50,000 cap!

    // Upgrade via marketplace webhook entitlement to Pro (1,000,000 AI tokens/mo)
    const upgraded = await stubA.applyBillingWebhook({
      workspaceId: "test-tenant-alpha",
      provider: "monday_marketplace",
      tier: "pro",
    });
    expect(upgraded.tier).toBe("pro");
    expect(upgraded.aiTokensCap).toBe(1_000_000);

    const c3 = await stubA.consumeAiTokens("test-tenant-alpha", 5_000);
    expect(c3.allowed).toBe(true);

    expect(await stubA.deleteProfile(saved.id)).toBe(true);
    expect(await stubA.listProfiles()).toHaveLength(0);
  });

  it.each(["https://clearsync.pistacks.com", "https://clearsync.preps.in"])(
    "serves monday embeds and processes POST bodies directly on %s",
    async (origin) => {
      const telemetry = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response());
      async function request(path: string, payload?: object) {
        const ctx = createExecutionContext();
        const init = payload && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        };
        const res = await worker.fetch(new IncomingRequest(origin + path, init), env, ctx);
        await waitOnExecutionContext(ctx);
        expect(res.status, path).toBe(200);
        return res;
      }

      try {
        for (const path of ["/monday-view", "/monday-pricing"]) {
          const res = await request(path);
          expect(res.headers.get("Content-Security-Policy")).toContain("https://*.monday.com");
          const html = await res.text();
          expect(html).toContain(`<link rel="canonical" href="https://clearsync.pistacks.com${path}">`);
          expect(html).not.toMatch(/polar/i);
        }
        const ping = await request("/mcp", { jsonrpc: "2.0", method: "ping", id: 42 });
        expect(await ping.json()).toMatchObject({ id: 42, result: {} });
        const compile = await request("/api/v1/compile-pipeline", {
          targetPlatform: "shopify",
          rawInput: "SKU,Title,Price\nA1,Shirt,39",
          userInstruction: "Map SKU, title and price",
          preferDeterministic: true,
        });
        expect(await compile.json()).toMatchObject({ sampleRowCountSentToCompiler: 1 });
      } finally {
        telemetry.mockRestore();
      }
    }
  );

  it("serves public GET routes and matching bodyless HEAD responses", async () => {
    const routes = [
      { path: "/", mustContain: "ClearSync" },
      { path: "/monday-view", mustContain: "monday-sdk-js" },
      { path: "/monday-pricing", mustContain: "native monday.com Marketplace monetization" },
      { path: "/pricing", mustContain: "Polar.sh" },
      { path: "/demo-video", mustContain: "STEP 1 OF 3" },
      { path: "/shopify-guide", mustContain: "productSet" },
      { path: "/how-to-use", mustContain: "/api/v1/compile-pipeline" },
      { path: "/privacy", mustContain: "Zero Full-Spreadsheet LLM Exfiltration" },
      { path: "/terms", mustContain: "Hard Monthly AI Token Caps" },
      { path: "/support", mustContain: "MISSING_PRIMARY_KEY" },
      { path: "/monday-app-manifest.json", mustContain: "BoardView" },
      { path: "/llms.txt", mustContain: "13051721" },
      { path: "/sitemap.xml", mustContain: "https://clearsync.pistacks.com/monday-pricing" },
      { path: "/.well-known/mcp.json", mustContain: "clearsync" },
      { path: "/icon.svg", mustContain: "<svg" },
      { path: "/robots.txt", mustContain: "Sitemap: https://clearsync.pistacks.com/sitemap.xml" },
    ];

    for (const r of routes) {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new IncomingRequest(`https://clearsync.example${r.path}`), env, ctx);
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain(r.mustContain);

      const headCtx = createExecutionContext();
      const head = await worker.fetch(
        new IncomingRequest(`https://clearsync.example${r.path}`, { method: "HEAD" }),
        env,
        headCtx
      );
      await waitOnExecutionContext(headCtx);
      expect(head.status, r.path).toBe(200);
      expect([...head.headers], r.path).toEqual([...res.headers]);
      expect(head.body, r.path).toBeNull();

      if (r.path === "/monday-pricing" || r.path === "/monday-view") {
        expect(body).not.toMatch(/polar|dodo/i);
        expect(body).not.toMatch(/<a\b[^>]*\bhref=["'](?:https?:)?\/\//i);
      }
      if (r.path === "/monday-pricing") {
        expect(body).toContain("Up to 3 users");
        expect(body).toContain("$0/mo");
        expect(body).toContain("Up to 15 users");
        expect(body).toContain("$19/mo");
        expect(body).toContain("Up to 50 users");
        expect(body).toContain("$39/mo");
        expect(body).toContain("Unlimited users");
        expect(body).toContain("$79/mo");
      }
      if (r.path === "/how-to-use") {
        expect(body).toContain("hello@pistacks.com");
      }
    }
  });

  it("executes end-to-end HTTP /api/v1/presets -> /api/v1/compile-pipeline -> /api/v1/run-pipeline -> /api/v1/heal-drift", async () => {
    // 1. Fetch 520-row European apparel preset
    const ctx1 = createExecutionContext();
    const presetRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/presets/european-apparel-shopify"),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(presetRes.status).toBe(200);
    const preset = (await presetRes.json()) as {
      rawCsv: string;
      driftedWeek2Csv: string;
      defaultInstruction: string;
      existingSnapshot: Array<Record<string, unknown>>;
    };
    expect(preset.existingSnapshot.length).toBeGreaterThan(180);

    // 2. Compile PipelineSpec
    const ctx2 = createExecutionContext();
    const compileRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/compile-pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace-Id": "e2e-http-ws" },
        body: JSON.stringify({
          targetPlatform: "shopify",
          rawInput: preset.rawCsv,
          userInstruction: preset.defaultInstruction,
          preferDeterministic: true,
        }),
      }),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    expect(compileRes.status).toBe(200);
    const compileJson = (await compileRes.json()) as {
      sampleRowCountSentToCompiler: number;
      totalDetectedRows: number;
      headers: string[];
      spec: unknown;
    };
    expect(compileJson.sampleRowCountSentToCompiler).toBe(25);
    expect(compileJson.totalDetectedRows).toBe(520);

    // 3. Run deterministic pipeline across all 520 rows
    const ctx3 = createExecutionContext();
    const runRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/run-pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace-Id": "e2e-http-ws" },
        body: JSON.stringify({
          rawInput: preset.rawCsv,
          spec: compileJson.spec,
          existingSnapshot: preset.existingSnapshot,
        }),
      }),
      env,
      ctx3
    );
    await waitOnExecutionContext(ctx3);
    expect(runRes.status).toBe(200);
    const runJson = (await runRes.json()) as {
      result: {
        summary: {
          totalInputRows: number;
          createCount: number;
          updateCount: number;
          unchangedCount: number;
          archiveMissingCount: number;
          quarantinedErrorCount: number;
          protectedFieldsPreservedCount: number;
          durationMs: number;
        };
      };
      exports: { shopifyCsv: string; shopifyProductSetJsonl: string };
    };
    expect(runJson.result.summary.totalInputRows).toBe(520);
    expect(runJson.result.summary.createCount).toBeGreaterThan(250);
    expect(runJson.result.summary.updateCount).toBeGreaterThan(80);
    expect(runJson.result.summary.unchangedCount).toBeGreaterThan(40);
    expect(runJson.result.summary.archiveMissingCount).toBe(8);
    expect(runJson.result.summary.quarantinedErrorCount).toBe(6);
    expect(runJson.result.summary.protectedFieldsPreservedCount).toBeGreaterThan(40);
    expect(runJson.result.summary.durationMs).toBeLessThan(200);
    expect(runJson.exports.shopifyCsv).toContain("Handle,Title,Body (HTML)");
    expect(runJson.exports.shopifyProductSetJsonl).toContain('"input":');

    // 4. Heal Week-2 drifted CSV
    const ctx4 = createExecutionContext();
    const healRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/heal-drift", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace-Id": "e2e-http-ws" },
        body: JSON.stringify({
          spec: compileJson.spec,
          previousHeaders: compileJson.headers,
          rawInput: preset.driftedWeek2Csv,
          preferDeterministic: true,
        }),
      }),
      env,
      ctx4
    );
    await waitOnExecutionContext(ctx4);
    expect(healRes.status).toBe(200);
    const healJson = (await healRes.json()) as {
      driftDetected: boolean;
      remappedColumns: Array<{ oldHeader: string; newHeader: string }>;
      sampleVerification: { verifiedZeroUnexpectedQuarantines: boolean };
    };
    expect(healJson.driftDetected).toBe(true);
    expect(healJson.remappedColumns.length).toBeGreaterThanOrEqual(4);
    expect(healJson.sampleVerification.verifiedZeroUnexpectedQuarantines).toBe(true);
  });
});
