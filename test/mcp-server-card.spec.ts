import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import registry from "../server.json";
import { BILLING_CURRENCIES, type ConversionBindings } from "../src/conversion";
import worker from "../src/index";

const trackedPack = "https://clearsync.pistacks.com/checkout/pack15";
const trackedPro = "https://clearsync.pistacks.com/checkout/pro";
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

function makeBindings(overrides: Partial<ConversionBindings> = {}): ConversionBindings {
  return Object.create(env, Object.getOwnPropertyDescriptors(overrides)) as ConversionBindings;
}

async function callWorker(
  path: string,
  init: RequestInit = {},
  bindings: ConversionBindings = makeBindings()
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new IncomingRequest(`https://clearsync.pistacks.com${path}`, init),
    bindings,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return res;
}

describe("GET & HEAD /.well-known/mcp/server-card.json", () => {
  it("serves HTTP 200 application/json; charset=utf-8 with Cache-Control, zero Set-Cookie, tools, Polar checkout URL, and Wise B2B info", async () => {
    const getRes = await callWorker("/.well-known/mcp/server-card.json", { method: "GET" });
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(getRes.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(getRes.headers.get("Set-Cookie")).toBeNull();
    expect(getRes.headers.get("Access-Control-Allow-Origin")).toBe("*");

    const card = (await getRes.json()) as {
      serverInfo: {
        name: string;
        title: string;
        version: string;
        description: string;
        websiteUrl: string;
        icons: Array<{ src: string; mimeType: string; sizes: string[] }>;
      };
      mcpEndpoint: string;
      transport: { type: string; endpoint: string };
      capabilities: { tools: { listChanged: boolean } };
      authentication: { type: string; documentation: string };
      discovery: { mcpManifest: string; serverCard: string; llmsTxt: string };
      pricing: {
        freeTier: string;
        proPlan: string;
        checkoutUrl: string;
        pricingUrl: string;
        mondayPricingUrl: string;
        wiseB2bInvoiceUrl: string;
        wiseB2bInvoiceEndpoint: string;
        currencies: string[];
      };
      tools: Array<{ name: string; description: string }>;
    };

    expect(card.serverInfo).toEqual({
      name: registry.name,
      title: registry.title,
      version: registry.version,
      description: registry.description,
      websiteUrl: "https://clearsync.pistacks.com",
      icons: registry.icons,
    });
    expect(card.mcpEndpoint).toBe("https://clearsync.pistacks.com/mcp");
    expect(card.transport).toEqual({
      type: "streamable-http",
      endpoint: "https://clearsync.pistacks.com/mcp",
    });
    expect(card.capabilities).toEqual({ tools: { listChanged: false } });
    expect(card.authentication).toEqual({
      type: "none",
      documentation: "https://clearsync.pistacks.com/llms.txt",
    });
    expect(card.discovery).toEqual({
      mcpManifest: "https://clearsync.pistacks.com/.well-known/mcp.json",
      serverCard: "https://clearsync.pistacks.com/.well-known/mcp/server-card.json",
      llmsTxt: "https://clearsync.pistacks.com/llms.txt",
    });
    expect(card.pricing).toMatchObject({
      proPlan: "ClearSync Pro ($39/mo)",
      checkoutUrl: trackedPack,
      cleanPack: { priceOnceUsd: 15, rows: 10000, checkoutUrl: trackedPack },
      starter: { priceMonthlyUsd: 19 },
      proCheckoutUrl: trackedPro,
      pricingUrl: "https://clearsync.pistacks.com/pricing",
      mondayPricingUrl: "https://clearsync.pistacks.com/monday-pricing",
      wiseB2bInvoiceUrl: "https://clearsync.pistacks.com/pricing#wise-invoice",
      wiseB2bInvoiceEndpoint: "https://clearsync.pistacks.com/api/v1/lead",
      currencies: [...BILLING_CURRENCIES],
    });
    expect(card.tools.map((t) => t.name)).toEqual([
      "normalize_supplier_catalog_csv",
      "audit_csv_schema_drift",
    ]);

    for (const { description } of card.tools) {
      expect(description).toMatch(/\$15 One-Time Clean-Pack.*\$19\/mo Starter.*\$39\/mo ClearSync Pro/s);
      expect(description).toContain(card.pricing.wiseB2bInvoiceUrl);
      expect(description).toContain(card.pricing.wiseB2bInvoiceEndpoint);
      expect(description).toContain("b2b_invoice");
    }

    const headRes = await callWorker("/.well-known/mcp/server-card.json", { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(headRes.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(headRes.headers.get("Set-Cookie")).toBeNull();
    expect(headRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(headRes.body).toBeNull();
    expect(await headRes.text()).toBe("");
  });

  it("honors valid POLAR_CHECKOUT_PRO_URL override and falls back to /pricing on invalid override", async () => {
    const customPolar = "https://buy.polar.sh/polar_cl_custom_card_999";
    const okRes = await callWorker(
      "/.well-known/mcp/server-card.json",
      { method: "GET" },
      makeBindings({ POLAR_CHECKOUT_PRO_URL: customPolar })
    );
    const okCard = (await okRes.json()) as { pricing: { checkoutUrl: string; proCheckoutUrl: string } };
    expect(okCard.pricing.proCheckoutUrl).toBe(trackedPro);

    const badRes = await callWorker(
      "/.well-known/mcp/server-card.json",
      { method: "GET" },
      makeBindings({ POLAR_CHECKOUT_PRO_URL: "https://evil.example/fake" })
    );
    const badCard = (await badRes.json()) as { pricing: { checkoutUrl: string; proCheckoutUrl: string } };
    expect(badCard.pricing.proCheckoutUrl).toBe("https://clearsync.pistacks.com/pricing");
  });
});

describe("GET /llms.txt discovery & billing links", () => {
  it("surfaces tracked Pro checkout URL, pricing, Wise B2B option, and /.well-known/mcp/server-card.json link", async () => {
    const res = await callWorker("/llms.txt", { method: "GET" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Set-Cookie")).toBeNull();
    const text = await res.text();
    expect(text).toContain("https://clearsync.pistacks.com/.well-known/mcp/server-card.json");
    expect(text).toContain("https://clearsync.pistacks.com/mcp");
    expect(text).toContain(trackedPack);
    expect(text.indexOf(trackedPack)).toBeLessThan(text.indexOf("/checkout/starter"));
    expect(text.indexOf("/checkout/starter")).toBeLessThan(text.indexOf(trackedPro));
    expect(text).toContain(trackedPro);
    expect(text).not.toContain("buy.polar.sh");
    expect(text).toContain("$39/mo");
    expect(text).toContain("Wise B2B");
    expect(text).toContain("https://clearsync.pistacks.com/api/v1/lead");
  });
});

describe("POST /mcp tool error hints surface tracked Clean-Pack checkout URL", () => {
  it("includes tracked Clean-Pack checkout URL and repair hint on normalize_supplier_catalog_csv and audit_csv_schema_drift -32602 errors", async () => {
    const normalizeErrRes = await callWorker("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: { name: "normalize_supplier_catalog_csv", arguments: {} },
      }),
    });
    expect(normalizeErrRes.status).toBe(200);
    const normalizeErr = (await normalizeErrRes.json()) as {
      error: {
        code: number;
        message: string;
        data: { isError: boolean; proUpgrade: { upgradeUrl: string; checkoutUrl: string } };
      };
    };
    expect(normalizeErr.error.code).toBe(-32602);
    expect(normalizeErr.error.message).toContain(trackedPack);
    expect(normalizeErr.error.data.isError).toBe(true);
    expect(normalizeErr.error.data.proUpgrade.checkoutUrl).toBe(trackedPack);
    expect(normalizeErr.error.data.proUpgrade.upgradeUrl).toBe(trackedPack);

    const driftErrRes = await callWorker("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: { name: "audit_csv_schema_drift", arguments: {} },
      }),
    });
    expect(driftErrRes.status).toBe(200);
    const driftErr = (await driftErrRes.json()) as {
      error: {
        code: number;
        message: string;
        data: { isError: boolean; proUpgrade: { upgradeUrl: string; checkoutUrl: string } };
      };
    };
    expect(driftErr.error.code).toBe(-32602);
    expect(driftErr.error.message).toContain(trackedPack);
    expect(driftErr.error.data.isError).toBe(true);
    expect(driftErr.error.data.proUpgrade.checkoutUrl).toBe(trackedPack);
  });
});
