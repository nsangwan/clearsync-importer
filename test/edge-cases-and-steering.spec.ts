import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  applyNaturalLanguageSteering,
  compileDeterministicBaselineSpec,
} from "../src/ai/compiler";
import { healSchemaDrift } from "../src/ai/drift-healer";
import { buildVendorInventoryMondayPreset } from "../src/datasets/presets";
import worker from "../src/index";
import { runDeterministicPipeline } from "../src/pipeline/engine";
import { parseDelimitedText } from "../src/pipeline/parsers";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe("Plain-English Exception Steering, monday.com Preset Drift, Snapshot DO & Security Contracts", () => {
  const baseCsv =
    "SKU,Title,Cost,Stock,Description\n" +
    "0042,Canvas Backpack,$40.00,5,Vendor raw copy A\n" +
    "42,Canvas Backpack Dup,$44.00,7,Vendor raw copy B\n";

  it("steers +35% percentage markup with nearest .99 psychological rounding", () => {
    const parsed = parseDelimitedText("SKU,Title,Cost,Stock\nS-1,Pack,$100.00,5\n");
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(
      spec,
      "Add 35% retail markup rounded to nearest .99",
      parsed.headers
    );
    const res = runDeterministicPipeline(parsed.rows, spec, []);
    // 100 * 1.35 = 135.00 -> nearest .99 = 134.99
    expect(res.plannedRows[0].record.price).toBe(134.99);
  });

  it("steers explicit multiplier markup on named column with .95 rounding", () => {
    const parsed = parseDelimitedText("SKU,Title,Wholesale Cost,Stock\nS-2,Pack,$20.00,5\n");
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(
      spec,
      "Apply 1.4x markup to `Wholesale Cost` rounded to .95",
      parsed.headers
    );
    const res = runDeterministicPipeline(parsed.rows, spec, []);
    // 20 * 1.4 = 28.00 -> ceil_95 = 28.95
    expect(res.plannedRows[0].record.price).toBe(28.95);
  });

  it("steers strip leading zeros from SKU and keep_last duplicate resolution", () => {
    const parsed = parseDelimitedText(baseCsv);
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(
      spec,
      "Strip leading zeros from SKU and keep last duplicate",
      parsed.headers
    );
    const res = runDeterministicPipeline(parsed.rows, spec, []);
    expect(res.plannedRows).toHaveLength(1);
    expect(res.plannedRows[0].normalizedKey).toBe("42");
    expect(res.plannedRows[0].record.cost_per_item).toBe(44);
    expect(res.plannedRows[0].record.inventory_qty).toBe(7);
  });

  it("steers keep_first duplicate resolution without summing inventory", () => {
    const parsed = parseDelimitedText(baseCsv);
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(
      spec,
      "Strip leading zeros from SKU and keep first duplicate",
      parsed.headers
    );
    const res = runDeterministicPipeline(parsed.rows, spec, []);
    expect(res.plannedRows).toHaveLength(1);
    expect(res.plannedRows[0].record.cost_per_item).toBe(40);
    expect(res.plannedRows[0].record.inventory_qty).toBe(5);
  });

  it("steers do not archive missing items so absent catalog items are left untouched", () => {
    const parsed = parseDelimitedText("SKU,Title,Cost,Stock\nS-1,Active Tee,$15.00,10\n");
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(spec, "Do not archive missing items", parsed.headers);

    const existing = [
      { sku: "S999", title: "Seasonal Tee", cost_per_item: 15, price: 24.99, inventory_qty: 2, status: "active" },
    ];
    const res = runDeterministicPipeline(parsed.rows, spec, existing);
    expect(res.summary.archiveMissingCount).toBe(0);
  });

  it("protects multiple existing fields (Title and Description) simultaneously on UPDATE", () => {
    const parsed = parseDelimitedText(
      "SKU,Title,Cost,Stock,Description\nS-10,Raw Vendor Ugly Title 10,$25.00,30,Raw vendor blurb\n"
    );
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(
      spec,
      "Protect existing Title and Description",
      parsed.headers
    );

    const existing = [
      {
        sku: "S10",
        handle: "signature-linen-shirt",
        title: "Signature Linen Shirt",
        body_html: "<p>Editorial Copy</p>",
        cost_per_item: 20,
        price: 34.99,
        inventory_qty: 10,
        status: "active",
      },
    ];
    const res = runDeterministicPipeline(parsed.rows, spec, existing);
    expect(res.plannedRows[0].classification).toBe("UPDATE");
    expect(res.plannedRows[0].record.title).toBe("Signature Linen Shirt");
    expect(res.plannedRows[0].record.body_html).toBe("<p>Editorial Copy</p>");
    expect(res.plannedRows[0].protectedFieldsPreserved).toEqual(
      expect.arrayContaining(["title", "body_html"])
    );
  });

  it("scopes protect clause strictly so 'apply 1.45x retail markup ... and protect existing Description' never freezes price updates", () => {
    const parsed = parseDelimitedText(
      "SKU,Title,Cost,Stock,Description\nS-11,Merino Crew,$50.00,10,Vendor copy\n"
    );
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(
      spec,
      "Apply 1.45x retail markup rounded to .99, and protect existing Description",
      parsed.headers
    );
    expect(spec.upsertPolicy.protectedFields).toContain("body_html");
    expect(spec.upsertPolicy.protectedFields).not.toContain("price");
  });

  it("treats numeric values within numericTolerance (42 vs 42.00) as UNCHANGED to save API calls", () => {
    const parsed = parseDelimitedText("SKU,Title,Cost,Price,Stock\nN-1,Tee,$20.00,$42.00,10\n");
    const spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec.shopifyVariantGrouping = { enabled: false, option1Name: "Title" };

    const existing = [
      {
        sku: "N1",
        title: "Tee",
        cost_per_item: 20,
        price: 42.001,
        inventory_qty: 10,
        status: "active",
      },
    ];
    const res = runDeterministicPipeline(parsed.rows, spec, existing);
    expect(res.summary.unchangedCount).toBe(1);
    expect(res.summary.updateCount).toBe(0);
  });

  it("supports quarantine row filter mode (quarantine rows where stock < 5)", () => {
    const parsed = parseDelimitedText(
      "SKU,Title,Cost,Stock\nQ-1,Healthy,$10.00,12\nQ-2,TooLow,$10.00,3\n"
    );
    let spec = compileDeterministicBaselineSpec(parsed.headers, parsed.rows, "shopify");
    spec = applyNaturalLanguageSteering(spec, "Quarantine rows where stock < 5", parsed.headers);
    const res = runDeterministicPipeline(parsed.rows, spec, []);
    expect(res.summary.createCount).toBe(1);
    expect(res.summary.quarantinedErrorCount).toBe(1);
    expect(res.quarantinedRows[0].normalizedKey).toBe("Q2");
    expect(res.quarantinedRows[0].errors[0].code).toBe("FILTER_QUARANTINE");
  });

  it("normalizes 525-row monday.com vendor preset and self-heals Week-2 MPN_Reference / Net_Unit_Cost drift", async () => {
    const preset = buildVendorInventoryMondayPreset();
    const p1 = parseDelimitedText(preset.rawCsv);
    expect(p1.rows).toHaveLength(525);

    let spec = compileDeterministicBaselineSpec(p1.headers, p1.rows.slice(0, 25), "monday");
    spec = applyNaturalLanguageSteering(spec, preset.defaultInstruction, p1.headers);

    const run1 = runDeterministicPipeline(p1.rows, spec, preset.existingSnapshot);
    expect(run1.summary.createCount).toBeGreaterThan(250);
    expect(run1.summary.updateCount).toBeGreaterThan(90);
    expect(run1.summary.unchangedCount).toBeGreaterThan(50);
    expect(run1.summary.archiveMissingCount).toBe(6);
    expect(run1.summary.quarantinedErrorCount).toBe(7);

    const p2 = parseDelimitedText(preset.driftedWeek2Csv);
    const driftReport = await healSchemaDrift({
      spec,
      previousHeaders: p1.headers,
      newHeaders: p2.headers,
      sampleRows: p2.rows.slice(0, 25),
      allowAi: false,
    });
    expect(driftReport.driftDetected).toBe(true);
    expect(driftReport.addedIgnoredColumns).toContain("Customs_Origin");
    expect(driftReport.sampleVerification.verifiedZeroUnexpectedQuarantines).toBe(true);
  });

  it("persists target snapshot in SyncProfileDO and diffs subsequent runs with useStoredSnapshot=true", async () => {
    const ws = crypto.randomUUID();
    const csv1 = "SKU,Title,Cost,Price,Stock\nSNAP-1,Snap Jacket,$30.00,$59.99,10\n";

    // Run 1: persistAsNewSnapshot = true -> CREATE 1
    const ctx1 = createExecutionContext();
    const res1 = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/run-pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace-Id": ws },
        body: JSON.stringify({
          rawInput: csv1,
          targetPlatform: "shopify",
          persistAsNewSnapshot: true,
        }),
      }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    const json1 = (await res1.json()) as { result: { summary: { createCount: number } } };
    expect(json1.result.summary.createCount).toBe(1);

    // Run 2: same CSV with useStoredSnapshot = true -> UNCHANGED 1!
    const ctx2 = createExecutionContext();
    const res2 = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/run-pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace-Id": ws },
        body: JSON.stringify({
          rawInput: csv1,
          targetPlatform: "shopify",
          useStoredSnapshot: true,
        }),
      }),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    const json2 = (await res2.json()) as { result: { summary: { unchangedCount: number; createCount: number } } };
    expect(json2.result.summary.unchangedCount).toBe(1);
    expect(json2.result.summary.createCount).toBe(0);
  });

  it("records sync run telemetry and returns profile + run history on GET /api/v1/profiles", async () => {
    const ws = crypto.randomUUID();
    const ctx1 = createExecutionContext();
    await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/run-pipeline", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workspace-Id": ws },
        body: JSON.stringify({
          rawInput: "SKU,Title,Cost,Stock\nAUD-1,Audit Item,$15.00,4\n",
          targetPlatform: "shopify",
        }),
      }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);

    const ctx2 = createExecutionContext();
    const profRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/profiles", {
        headers: { "X-Workspace-Id": ws },
      }),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    const data = (await profRes.json()) as { recentRuns: Array<{ totalInputRows: number }> };
    expect(data.recentRuns.length).toBeGreaterThanOrEqual(1);
    expect(data.recentRuns[0].totalInputRows).toBe(1);
  });

  it("handles Dodo Payments & monday.com Marketplace entitlement upgrades via POST /api/v1/webhooks/billing", async () => {
    const ws = "dodo-upgrade-ws";
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/webhooks/billing", {
        method: "POST",
        headers: { "X-Webhook-Secret": "dodo-test", "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: ws,
          provider: "dodo",
          tier: "business",
        }),
      }),
      Object.assign(Object.create(env), { BILLING_WEBHOOK_SECRET: "dodo-test" }),
      ctx
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entitlement: { tier: string; rowsCap: number } };
    expect(body.entitlement.tier).toBe("business");
    expect(body.entitlement.rowsCap).toBe(5_000_000);
  });

  it("returns structured 400 and 404 JSON errors on invalid inputs and unknown presets", async () => {
    const ctx1 = createExecutionContext();
    const badJsonRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/compile-pipeline", {
        method: "POST",
        body: "{not-valid-json",
      }),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(badJsonRes.status).toBe(400);

    const ctx2 = createExecutionContext();
    const missingPresetRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/api/v1/presets/does-not-exist"),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    expect(missingPresetRes.status).toBe(404);
  });

  it.each(["/health", "/api/v1/health"])("exposes GET %s and sets iframe CSP frame-ancestors for monday.com & Shopify Admin", async path => {
    const ctx1 = createExecutionContext();
    const healthRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example" + path),
      env,
      ctx1
    );
    await waitOnExecutionContext(ctx1);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; service: string };
    expect(health.ok).toBe(true);
    expect(health.service).toBe("ClearSync");

    const ctx2 = createExecutionContext();
    const viewRes = await worker.fetch(
      new IncomingRequest("https://clearsync.example/monday-view"),
      env,
      ctx2
    );
    await waitOnExecutionContext(ctx2);
    const csp = viewRes.headers.get("Content-Security-Policy") || "";
    expect(csp).toContain("https://*.monday.com");
    expect(csp).toContain("https://admin.shopify.com");
    expect(viewRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
