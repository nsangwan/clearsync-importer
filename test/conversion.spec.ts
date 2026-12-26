import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BILLING_CURRENCIES,
  type ConversionBindings,
  validatePolarCheckoutUrl,
} from "../src/conversion";
import worker from "../src/index";
import { OPS_INGEST_URL } from "../src/telemetry";
import { CLEARSYNC_POLAR_CHECKOUT_URL } from "../src/ui/marketplace";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

afterEach(() => {
  vi.restoreAllMocks();
});

function makeBindings(overrides: Partial<ConversionBindings> = {}): ConversionBindings {
  return Object.create(env, Object.getOwnPropertyDescriptors({
    INTAKE_LIMIT: { limit: vi.fn().mockResolvedValue({ success: true }) },
    INTENT_LIMIT: { limit: vi.fn().mockResolvedValue({ success: true }) },
    INTAKE_EMAIL: { send: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  }));
}

async function callWorker(
  path: string,
  init: RequestInit = {},
  bindings: ConversionBindings = makeBindings()
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new IncomingRequest("https://clearsync.pistacks.com" + path, init),
    bindings,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return res;
}

describe("GET /api/v1/config", () => {
  it("returns tracked Pro checkout URL and billing currencies", async () => {
    const res = await callWorker("/api/v1/config", { method: "GET" });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      checkout: {
        pro: "https://clearsync.pistacks.com/checkout/pro",
        business: null,
      },
      currencies: [...BILLING_CURRENCIES],
    });
  });

  it("accepts valid https://buy.polar.sh/... env overrides", async () => {
    const proUrl = "https://buy.polar.sh/polar_cl_custom_pro_123";
    const bizUrl = "https://buy.polar.sh/polar_cl_custom_biz_456";
    const bindings = makeBindings({
      POLAR_CHECKOUT_PRO_URL: proUrl,
      POLAR_CHECKOUT_BUSINESS_URL: bizUrl,
    });
    const res = await callWorker("/api/v1/config", { method: "GET" }, bindings);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      checkout: {
        pro: "https://clearsync.pistacks.com/checkout/pro",
        business: "https://clearsync.pistacks.com/checkout/business",
      },
      currencies: ["USD", "EUR", "GBP", "CAD"],
    });
  });

  it.each([
    "http://buy.polar.sh/polar_cl_insecure",
    "https://polar.sh/checkout/not-buy-host",
    "https://evil.example/buy.polar.sh",
    "https://buy.polar.sh/",
    "https://user:pass@buy.polar.sh/polar_cl_123",
    "https://buy.polar.sh:8443/polar_cl_123",
    "javascript:alert(1)",
    "",
  ])("rejects invalid checkout URL override %j (fails closed to null)", async (badUrl) => {
    expect(validatePolarCheckoutUrl(badUrl)).toBeNull();
    const bindings = makeBindings({ POLAR_CHECKOUT_PRO_URL: badUrl });
    const res = await callWorker("/api/v1/config", { method: "GET" }, bindings);
    expect(res.status).toBe(200);
    const body = await res.json<{ checkout: { pro: string | null } }>();
    expect(body.checkout.pro).toBeNull();
  });
});

describe("POST /api/v1/intent", () => {
  it("accepts legacy beacons without recording checkout navigations", async () => {
    const opsEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) {
        opsEvents.push(JSON.parse(String(init?.body)));
      }
      return new Response(null, { status: 204 });
    });

    const res = await callWorker("/api/v1/intent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "203.0.113.10",
      },
      body: JSON.stringify({
        action: "upgrade_click",
        tier: "pro",
        source: "post-run-result",
        currency: "EUR",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, recorded: false });
    expect(opsEvents).toHaveLength(0);
  });

  it("enforces method, content-type, schema validation, and per-IP rate limiting", async () => {
    expect((await callWorker("/api/v1/intent", { method: "GET" })).status).toBe(405);
    expect(
      (
        await callWorker("/api/v1/intent", {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: "{}",
        })
      ).status
    ).toBe(415);

    expect(
      (
        await callWorker("/api/v1/intent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "other_action" }),
        })
      ).status
    ).toBe(422);

    expect(
      (
        await callWorker("/api/v1/intent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "upgrade_click", currency: "JPY" }),
        })
      ).status
    ).toBe(422);

    expect(
      (
        await callWorker("/api/v1/intent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "upgrade_click", extraField: "nope" }),
        })
      ).status
    ).toBe(422);

    const limitedBindings = makeBindings({
      INTENT_LIMIT: { limit: vi.fn().mockResolvedValue({ success: false }) },
    });
    const limited = await callWorker(
      "/api/v1/intent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.7",
        },
        body: JSON.stringify({ action: "upgrade_click" }),
      },
      limitedBindings
    );
    expect(limited.status).toBe(429);
  });
});

describe("POST /api/v1/lead", () => {
  it("delivers Wise B2B invoice email and emits lead_intent ONLY after confirmed delivery", async () => {
    const opsEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) {
        opsEvents.push(JSON.parse(String(init?.body)));
      }
      return new Response(null, { status: 204 });
    });

    const sendMock = vi.fn().mockResolvedValue(undefined);
    const bindings = makeBindings({ INTAKE_EMAIL: { send: sendMock } });

    const res = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.42",
        },
        body: JSON.stringify({
          email: "buyer@northwind.eu",
          company: "Northwind Retail GmbH",
          plan: "business",
          currency: "EUR",
          notes: "Need annual VAT invoice, PO-2026-99",
          website: "",
        }),
      },
      bindings
    );

    expect(res.status).toBe(200);
    const body = await res.json<{
      ok: boolean;
      referenceId: string;
      delivered: boolean;
      mailtoHref: string;
      nextSteps: string;
    }>();
    expect(body.ok).toBe(true);
    expect(body.delivered).toBe(true);
    expect(body.referenceId).toMatch(/^ref_[a-f0-9]{24}$/);
    expect(body.mailtoHref).toContain("mailto:nitin@pistacks.com?");

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "intake@pistacks.com",
        replyTo: "buyer@northwind.eu",
        subject: expect.stringContaining(body.referenceId),
      })
    );
    expect(sendMock.mock.calls[0]![0].text).toContain("Invoice currency (Wise B2B): EUR");
    expect(sendMock.mock.calls[0]![0].text).toContain("Northwind Retail GmbH");

    expect(opsEvents).toHaveLength(1);
    expect(opsEvents[0]).toMatchObject({
      app: "clearsync-importer",
      kind: "funnel",
      route: "/api/v1/lead",
      stage: "lead_intent",
      context: "business:EUR",
    });
  });

  it("silently returns 200 without sending email or emitting lead_intent when honeypot is filled", async () => {
    const opsEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) {
        opsEvents.push(JSON.parse(String(init?.body)));
      }
      return new Response(null, { status: 204 });
    });

    const sendMock = vi.fn().mockResolvedValue(undefined);
    const bindings = makeBindings({ INTAKE_EMAIL: { send: sendMock } });

    const res = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "spammer@bot.example",
          company: "Spam Bot LLC",
          plan: "pro",
          currency: "USD",
          website: "https://spam.example",
        }),
      },
      bindings
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, delivered: false });
    expect(sendMock).not.toHaveBeenCalled();
    expect(opsEvents).toHaveLength(0);
  });

  it("does NOT emit lead_intent and alerts ops when email delivery fails", async () => {
    const opsEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (url === OPS_INGEST_URL) {
        opsEvents.push(JSON.parse(String(init?.body)));
      }
      return new Response(null, { status: 204 });
    });

    const sendMock = vi.fn().mockRejectedValue(new Error("SMTP upstream failure"));
    const bindings = makeBindings({ INTAKE_EMAIL: { send: sendMock } });

    const res = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "ops@acme.co.uk",
          company: "Acme UK Ltd",
          tier: "pro",
          currency: "GBP",
        }),
      },
      bindings
    );

    expect(res.status).toBe(200);
    const body = await res.json<{ ok: boolean; delivered: boolean; mailtoHref: string }>();
    expect(body.ok).toBe(true);
    expect(body.delivered).toBe(false);
    expect(body.mailtoHref).toContain("mailto:nitin@pistacks.com?");

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(opsEvents.filter((e) => e.stage === "lead_intent")).toHaveLength(0);
    expect(opsEvents).toContainEqual(
      expect.objectContaining({
        app: "clearsync-importer",
        kind: "error",
        route: "/api/v1/lead",
        rule: "lead_email_delivery_failed",
        errorName: "LeadEmailDeliveryError",
      })
    );
  });

  it("enforces per-IP rate limiting and strict field validation on /api/v1/lead", async () => {
    const limitedBindings = makeBindings({
      INTAKE_LIMIT: { limit: vi.fn().mockResolvedValue({ success: false }) },
    });
    const limited = await callWorker(
      "/api/v1/lead",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "198.51.100.99",
        },
        body: JSON.stringify({
          email: "buyer@example.com",
          company: "Example Co",
          plan: "pro",
          currency: "CAD",
        }),
      },
      limitedBindings
    );
    expect(limited.status).toBe(429);

    const badCurrency = await callWorker("/api/v1/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "buyer@example.com",
        company: "Example Co",
        plan: "pro",
        currency: "CHF",
      }),
    });
    expect(badCurrency.status).toBe(422);

    const badEmail = await callWorker("/api/v1/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "not-an-email",
        company: "Example Co",
        plan: "pro",
        currency: "USD",
      }),
    });
    expect(badEmail.status).toBe(422);
  });
});

describe("Conversion UI markup and inline JS wiring", () => {
  it("renders ?checkout=success banner and Wise B2B invoice form on / and keeps /monday-view isolated", async () => {
    const homeRes = await callWorker("/", { method: "GET" });
    expect(homeRes.status).toBe(200);
    const homeHtml = await homeRes.text();
    expect(homeHtml).toContain('id="checkout-success-banner"');
    expect(homeHtml).toContain('id="btn-open-wise-invoice"');
    expect(homeHtml).toContain('id="wise-invoice-form"');
    expect(homeHtml).toContain('name="website"');
    expect(homeHtml).not.toContain("/api/v1/intent");
    expect(homeHtml).toContain("/api/v1/lead");

    // Verify inline JS handles ?checkout=success
    const scriptMatch = homeHtml.match(/<script type="module">\n([\s\S]*?)\n<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;

    const elMap = new Map<string, Record<string, unknown>>();
    const makeEl = (id: string) => {
      const listeners = new Map<string, Array<(e: unknown) => void>>();
      const el: Record<string, unknown> = {
        id,
        hidden: true,
        open: false,
        value: id === "wise-currency" ? "EUR" : id === "wise-plan" ? "pro" : "",
        textContent: "",
        innerHTML: "",
        disabled: false,
        classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
        setAttribute: () => {},
        getAttribute: () => (id === "pro-upgrade-cta" ? "pro" : ""),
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

    const checkoutBanner = makeEl("checkout-success-banner");
    const licensePanel = makeEl("license-panel");
    const openWiseBtn = makeEl("btn-open-wise-invoice");
    const wiseWrap = makeEl("wise-invoice-form-wrap");
    makeEl("wise-currency");
    makeEl("wise-plan");
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

    const mockDoc = {
      getElementById: (id: string) => elMap.get(id) ?? makeEl(id),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const mockWin: Record<string, unknown> = {};
    mockWin.self = mockWin;
    mockWin.top = mockWin;

    const runner = new Function(
      "document",
      "window",
      "location",
      "navigator",
      "localStorage",
      "fetch",
      "Blob",
      "HTMLDialogElement",
      scriptBody
    );
    runner(
      mockDoc,
      mockWin,
      { pathname: "/", search: "?checkout=success&checkout_id=00000000-0000-4000-8000-000000000001" },
      { sendBeacon: () => true },
      { getItem: () => "ws-test", setItem: () => {} },
      (url: string, init?: RequestInit) => {
        fetchCalls.push({ url, init });
        return Promise.resolve(new Response(JSON.stringify({ ok: true })));
      },
      class MockBlob {
        constructor() {}
      },
      function MockDialog() {}
    );

    // ?checkout=success reveals banner and license panel without forcing Pro key entry for Clean-Pack/Starter
    expect(checkoutBanner.hidden).toBe(false);
    expect(licensePanel.hidden).toBe(false);
    expect(Boolean(licensePanel.open)).toBe(false);
    expect(elMap.get("checkout-help")?.href).toContain("00000000-0000-4000-8000-000000000001");
    expect(fetchCalls.map(call => call.url)).toEqual(["/api/v1/billing/claim"]);

    // Opening Wise is not a Polar checkout navigation
    const wiseClick = (openWiseBtn._listeners as Map<string, Array<(e: unknown) => void>>).get("click")!;
    wiseClick[0]!({ stopPropagation: () => {} });
    expect(wiseWrap.hidden).toBe(false);
    expect(fetchCalls.map(call => call.url)).toEqual(["/api/v1/billing/claim"]);

    // monday-view must stay 100% native (no Polar/Wise checkout markup)
    const mondayRes = await callWorker("/monday-view", { method: "GET" });
    const mondayHtml = await mondayRes.text();
    expect(mondayHtml).not.toContain('id="wise-invoice-form"');
    expect(mondayHtml).not.toContain('id="checkout-success-banner"');
  });
});

it.each(["/checkout/pro", "/api/checkout/pro"])("tracks a single GET on %s and never forwards POST", async path => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const navigation = {
    "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "192.0.2.123",
    "User-Agent": "Mozilla/5.0", "Sec-Fetch-User": "?1",
    "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document",
    Referer: "https://clearsync.pistacks.com/?checkout_id=private",
  };
  const res = await callWorker(path + "?next=https://evil.example", { headers: navigation }, makeBindings({ OPS_EVAL_INGEST_TOKEN: crypto.randomUUID() }));
  expect(res.status).toBe(307);
  const firstLocation = new URL(res.headers.get("Location")!);
  const firstRef = firstLocation.searchParams.get("reference_id");
  expect(firstRef).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
  firstLocation.searchParams.delete("reference_id");
  expect(firstLocation.toString()).toBe(CLEARSYNC_POLAR_CHECKOUT_URL);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(res.headers.get("Set-Cookie")).toBe("__Host-clearsync-upgrade=1; Max-Age=30; Path=/; Secure; HttpOnly; SameSite=Lax");
  const alias = path.startsWith("/api") ? "/checkout/pro/" : "/api/checkout/pro/";
  const suppressed: RequestInit[] = [
    {}, { method: "HEAD", headers: navigation },
    ...[
      { "Sec-Fetch-Site": "none" }, { "Sec-Fetch-Site": "same-site" }, { "Sec-Fetch-Site": "cross-site" },
      { "User-Agent": "Mozilla/5.0 Playwright" }, { "User-Agent": "Go-http-client/2.0" },
      { Purpose: "prefetch" }, { "Sec-Purpose": "prerender" }, { "X-Purpose": "prefetch" },
      { "X-Moz": "prefetch" }, { "Sec-Fetch-User": "?0" }, { "Sec-Fetch-Dest": "iframe" },
      { "Sec-Fetch-Mode": "cors" }, { "User-Agent": "" }, { "User-Agent": "curl/8" },
      { "User-Agent": "HeadlessChrome" }, { "User-Agent": "MCPClient" },
      { "X-PiStack-Internal": "1" }, { "x-ops-telemetry-test": "1" },
      { Cookie: "other=2; __Host-clearsync-upgrade=1; last=3" },
    ].map(extra => ({ headers: { ...navigation, ...extra } })),
  ];
  const seenRefs = new Set([firstRef]);
  for (const init of suppressed) {
    const response = await callWorker(alias, init);
    expect(response.status).toBe(307);
    const nextLocation = new URL(response.headers.get("Location")!);
    const nextRef = nextLocation.searchParams.get("reference_id");
    expect(nextRef).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
    expect(seenRefs.has(nextRef)).toBe(false);
    seenRefs.add(nextRef);
    nextLocation.searchParams.delete("reference_id");
    expect(nextLocation.toString()).toBe(CLEARSYNC_POLAR_CHECKOUT_URL);
    expect(response.headers.has("Set-Cookie")).toBe(false);
  }
  expect(spy.mock.calls[0]?.[1]?.body).not.toContain("private");
  expect(spy.mock.calls[0]?.[1]?.body).not.toContain("192.0.2.123");
  expect(JSON.parse(String(spy.mock.calls[0]?.[1]?.body))).toMatchObject({
    route: "/checkout/pro", ipHash: expect.stringMatching(/^[0-9a-f]{16}$/),
  });
  expect((await callWorker(path, { method: "POST" })).status).toBe(405);
  expect((await callWorker(path, { headers: { "X-PiStack-Internal": "1" } })).status).toBe(307);
  expect((await callWorker(path, {}, makeBindings({ POLAR_CHECKOUT_URL: "https://evil.example" }))).status).toBe(503);
  expect(spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).stage)).toEqual(["upgrade_click"]);
});

it("links the Wise pricing anchor to the Business invoice mailbox", async () => {
  const html = await (await callWorker("/pricing")).text();
  expect(html).toContain('href="mailto:nitin@pistacks.com?subject=ClearSync');
  expect(html).not.toMatch(/data-ops-upgrade|upgrade_click/);
});

it.each(["/checkout/business", "/api/checkout/business"])("offers Wise on %s until card checkout is configured", async path => {
  const headers = { Accept: "text/html,application/xhtml+xml" };
  const res = await callWorker(path, { headers });
  expect(res.status).toBe(200);
  expect(res.headers.get("Vary")).toBe("Accept");
  const html = await res.text();
  expect(html).toContain("mailto:nitin@pistacks.com");
  expect(html).toContain('href="/pricing"');
  expect(await (await callWorker(path, { method: "HEAD", headers })).text()).toBe("");
  const api = await callWorker(path, { headers: { Accept: "application/json" } });
  expect(api.status).toBe(503);
  expect(await api.json()).toMatchObject({ invoiceEndpoint: "/api/v1/lead" });
  expect((await callWorker(path, { method: "POST" })).status).toBe(405);
  const configured = makeBindings({ POLAR_CHECKOUT_BUSINESS_URL: "https://buy.polar.sh/business" });
  expect((await callWorker(path, { headers }, configured)).status).toBe(307);
});

describe("Optional import audit and checkout feedback", () => {
  const audit = {
    email: "buyer@example.org", totalInputRows: 10, createCount: 3, updateCount: 4,
    unchangedCount: 2, archiveMissingCount: 0, quarantinedErrorCount: 1,
  };
  const submit = (data: unknown, bindings: ConversionBindings) => callWorker("/api/v1/audit-email", {
    method: "POST", headers: { "Content-Type": "application/json", Referer: "https://example.org/?private=1" },
    body: JSON.stringify(data),
  }, bindings);

  it("routes only summary counts to intake and records a private-data-free event", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));
    const bindings = makeBindings();
    expect((await submit({ ...audit, rows: ["sensitive"] }, bindings)).status).toBe(200);
    expect(bindings.INTAKE_EMAIL!.send).toHaveBeenCalledWith(expect.objectContaining({
      replyTo: audit.email, text: expect.stringContaining("Rows reviewed: 10"),
    }));
    expect(JSON.stringify(vi.mocked(bindings.INTAKE_EMAIL!.send).mock.calls)).not.toContain("sensitive");
    expect(fetchSpy).toHaveBeenCalledWith("https://ops.pistacks.com/v1/event", expect.objectContaining({
      body: expect.stringContaining('"stage":"email_capture"'),
    }));
    expect(JSON.stringify(fetchSpy.mock.calls)).not.toMatch(/buyer@|private=|sensitive|totalInputRows/);
  });

  it("rejects invalid requests and does not count failed delivery", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const send = vi.fn().mockRejectedValue(new Error("offline"));
    const bindings = makeBindings({ INTAKE_EMAIL: { send } });
    expect((await submit({ ...audit, email: "bad" }, bindings)).status).toBe(422);
    expect((await submit({ ...audit, createCount: -1 }, bindings)).status).toBe(422);
    expect((await submit(audit, bindings)).status).toBe(503);
    expect(send).toHaveBeenCalledOnce();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps the audit before Pro and the proof below the workbench", async () => {
    const home = await (await callWorker("/")).text();
    expect(home).toContain("Email me this import audit");
    expect(home.indexOf('id="audit-email"')).toBeLessThan(home.indexOf('id="pro-deliverables-panel"'));
    expect(home.indexOf('class="proof-strip"')).toBeGreaterThan(home.indexOf('id="export-payload-preview"'));
    expect(home).toContain("14-day 1-click refund");
    expect(home).not.toContain("What stopped you?");
    const receipts = [...home.matchAll(/href="(\/receipts\/[^"]+)"/g)];
    expect(receipts).toHaveLength(2);
    for (const [i, match] of receipts.entries()) {
      expect(await (await callWorker(match[1]!)).text()).toContain([520, 525][i] + " rows reviewed");
    }
    expect(await (await callWorker("/security")).text()).toContain("W-8BEN-E");
    expect(await (await callWorker("/monday-view")).text()).not.toContain("Email me this import audit");
  });

  it.each(["/", "/pricing"])("offers three choices on canceled checkout at %s", async path => {
    const html = await (await callWorker(path + "?checkout=canceled")).text();
    for (const label of ["What stopped you?", "Too expensive", "Need one-time pack", "Missing format"]) {
      expect(html).toContain(label);
    }
    expect(html).toContain('fetch("/api/price-feedback"');
  });
});

it.each(["pack15", "clean-pack", "starter", "pro"])("gates and redirects %s", async plan => {
  const url = "https://buy.polar.sh/test_" + plan;
  const bindings = makeBindings({ POLAR_CHECKOUT_CLEAN_PACK_URL: url, POLAR_CHECKOUT_STARTER_URL: url, POLAR_CHECKOUT_URL: url });
  const response = await callWorker("/checkout/" + plan, {}, bindings);
  const second = await callWorker("/checkout/" + plan, {}, bindings);
  expect(response.status).toBe(307);
  expect(second.status).toBe(307);
  const loc1 = new URL(response.headers.get("Location")!);
  const loc2 = new URL(second.headers.get("Location")!);
  const ref1 = loc1.searchParams.get("reference_id");
  const ref2 = loc2.searchParams.get("reference_id");
  expect(ref1).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
  expect(ref2).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
  expect(ref1).not.toBe(ref2);
  loc1.searchParams.delete("reference_id");
  loc2.searchParams.delete("reference_id");
  expect(loc1.toString()).toBe(url);
  expect(loc2.toString()).toBe(url);
  expect(response.headers.has("Set-Cookie")).toBe(false);
});

it("leads with Clean-Pack across the importer, pricing, and discovery pages", async () => {
  for (const path of ["/", "/pricing", "/monday-view", "/monday-pricing", "/demo-video", "/shopify-guide",
    "/how-to-use", "/privacy", "/terms", "/llms.txt", "/.well-known/mcp/server-card.json"]) {
    const res = await callWorker(path);
    expect(res.status, path).toBe(200);
    const html = await res.text();
    expect(html, path).not.toMatch(/workbench|deterministic|non-summing|socrata|strictly unbundled|evidence graph|discrepancy sheet|co-pilot|workers ai/i);
    if (path === "/" || path === "/pricing") {
      const links = html.match(/<a [^>]*href="\/checkout\/[^"]+"[^>]*>/g) ?? [];
      expect(links[0]).toContain("/checkout/pack15");
      expect(links.filter(link => link.includes("btn-primary")).every(link => link.includes("/checkout/pack15"))).toBe(true);
      expect(links.some(link => link.includes("/checkout/pack15") && link.includes("btn-primary"))).toBe(true);
    }
  }
});
