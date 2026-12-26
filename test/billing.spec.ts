import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { POLAR_PRODUCT } from "../src/billing";

const webhook = "/api/webhooks/polar";
const activate = "/api/v1/billing/activate-license";
const secret = "whsec_" + btoa("decoded-test-key");
const bindings = Object.create(env, Object.getOwnPropertyDescriptors({
  POLAR_WEBHOOK_SECRET: secret, BILLING_WEBHOOK_SECRET: "fallback",
}));
const organization_id = "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab";
const benefit_id = "c0cbc815-623e-4088-95a0-182cfb268f76";
afterEach(() => { vi.restoreAllMocks(); });

async function post(path: string, body: string, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(
    "https://clearsync.example" + path, { method: "POST", headers, body }
  ), bindings, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

async function sign(value: string, key: string) {
  const enc = new TextEncoder();
  const hmac = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", hmac, enc.encode(value)));
}

async function standard(raw: string, key = secret, age = 0) {
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const mac = await sign("event." + timestamp + "." + raw, key);
  return {
    "webhook-id": "event", "webhook-timestamp": timestamp,
    "webhook-signature": "v1,bad v1," + btoa(String.fromCharCode(...mac)),
  };
}

it.each(["decoded-test-key", secret])("accepts Standard Webhooks with key material %s", async key => {
  const raw = JSON.stringify({ type: "order.paid", data: { id: crypto.randomUUID(), product_id: POLAR_PRODUCT } }, null, 2);
  const headers = await standard(raw, key);
  const response = await post(webhook, raw, headers);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect((await post(webhook, raw + " ", headers)).status).toBe(401);
  expect((await post(webhook, raw, await standard(raw, key, 600))).status).toBe(401);
});

it("authenticates before ignoring unrelated products", async () => {
  const raw = JSON.stringify({ type: "order.paid", data: { product_id: "other" } });
  expect((await post(webhook, raw)).status).toBe(401);
  const response = await post(webhook, raw, await standard(raw));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
});

it("rejects direct signatures and shared credentials on the Polar endpoint", async () => {
  const raw = JSON.stringify({ type: "order.paid", data: { product_id: POLAR_PRODUCT, id: crypto.randomUUID() } });
  const hex = Array.from(await sign(raw, secret), b => b.toString(16).padStart(2, "0")).join("");
  for (const path of [webhook, "/api/v1/webhooks/billing"]) {
    expect((await post(path, raw, { "x-webhook-signature": "sha256=" + hex })).status).toBe(401);
    expect((await post(path, raw, { "x-webhook-secret": secret })).status).toBe(401);
  }
});

it("validates the scoped key and persists Pro only for the standalone workspace", async () => {
  const key = "CSYN-test";
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    status: "granted", organization_id, benefit_id, customer_id: crypto.randomUUID(), key,
  }));
  const id = crypto.randomUUID();
  const response = await post(activate, JSON.stringify({ licenseKey: key }), { "X-Workspace-Id": id });
  expect(fetchMock).toHaveBeenCalledWith("https://api.polar.sh/v1/customer-portal/license-keys/validate",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ key, organization_id, benefit_id }) }));
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain(key);
  expect(await env.SYNC_PROFILES.getByName(id).getEntitlement(id)).toMatchObject({ tier: "pro", billingProvider: "polar" });
});

it.each([{ status: "revoked" }, { benefit_id: "other" }, { expires_at: "2020-01-01" }])("rejects ineligible keys %j", async overrides => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ status: "granted", organization_id, benefit_id, customer_id: crypto.randomUUID(), ...overrides }));
  const workspaceId = crypto.randomUUID();
  const response = await post(activate, JSON.stringify({ workspaceId, licenseKey: "CSYN-invalid" }));
  expect(response.status).toBe(403);
  expect((await env.SYNC_PROFILES.getByName(workspaceId).getEntitlement(workspaceId)).tier).toBe("free");
});

it("requires a private workspace and leaves the plan unchanged on a Polar outage", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const body = { licenseKey: "CSYN-test" };
  expect((await post(activate, JSON.stringify(body))).status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
  const workspaceId = crypto.randomUUID();
  expect((await post(activate, JSON.stringify({ ...body, workspaceId }))).status).toBe(503);
  expect((await env.SYNC_PROFILES.getByName(workspaceId).getEntitlement(workspaceId)).tier).toBe("free");
});

it("preserves native monday billing even with a granted Polar key", async () => {
  const workspaceId = crypto.randomUUID();
  const stub = env.SYNC_PROFILES.getByName(workspaceId);
  await stub.applyBillingWebhook({ workspaceId, provider: "monday_marketplace", tier: "pro" });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ status: "granted", organization_id, benefit_id, customer_id: crypto.randomUUID() }));
  const response = await post(activate, JSON.stringify({ workspaceId, licenseKey: "CSYN-test" }));
  expect(response.status).toBe(409);
  expect((await stub.getEntitlement(workspaceId)).billingProvider).toBe("monday_marketplace");
});

it("handles Polar's missing-key response without following redirects", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
  const response = await post(activate, JSON.stringify({ workspaceId: crypto.randomUUID(), licenseKey: "CSYN-missing" }));
  expect(response.status).toBe(403);
  expect(fetchMock.mock.calls[0][1]?.redirect).toBe("manual");
});

it.each(["GET", "HEAD"])("rejects %s and advertises POST", async method => {
  const response = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(
    "https://example.org" + webhook, { method }
  ), bindings, createExecutionContext());
  expect(response.status).toBe(405);
  expect(response.headers.get("allow")).toBe("POST");
});

it("bounds streamed bytes without a Content-Length", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(256 * 1024));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  });
  const request = new Request<unknown, IncomingRequestCfProperties>("https://example.org" + webhook, { method: "POST", body });
  expect(request.headers.has("content-length")).toBe(false);
  expect((await worker.fetch(request, bindings, createExecutionContext())).status).toBe(413);
});

async function deliver(type: string, data: Record<string, unknown>, offset = 0, path = webhook) {
  const raw = JSON.stringify({ type, timestamp: new Date(Date.now() + offset).toISOString(), data: { product_id: POLAR_PRODUCT, ...data } });
  const res = await post(path, raw, await standard(raw));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
}

async function status(id: string, active: boolean) {
  const res = await post("/api/billing/status", "", { Authorization: "Bearer " + id });
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ active });
}

it("requires an opaque order and ignores missing or unrelated products", async () => {
  const id = crypto.randomUUID();
  expect((await post("/api/billing/status", id)).status).toBe(401);
  for (const product_id of [undefined, "other"]) {
    await deliver("order.paid", { id, product_id });
    await status(id, false);
  }
});

it("fulfills a paid order and keeps it refunded across delayed delivery", async () => {
  const id = crypto.randomUUID();
  await deliver("order.paid", { id });
  await status(id, true);
  await deliver("order.refunded", { id }, 2000);
  await deliver("order.paid", { id }, -1000);
  await status(id, false);
});

it("links renewals and handles a refund without a subscription ID", async () => {
  const id = crypto.randomUUID();
  const subscription_id = crypto.randomUUID();
  await deliver("order.paid", { id, subscription_id }, 0, "/api/v1/webhooks/billing");
  await status(id, true);
  await deliver("order.refunded", { id }, 1000);
  await deliver("subscription.updated", { id: subscription_id, status: "active" }, 2000);
  await status(id, false);
  expect(await env.POLAR_ENTITLEMENTS.get("sub:" + subscription_id, "json")).toMatchObject({ status: "refunded" });
});

it.each(["subscription.revoked", "subscription.canceled"])("removes workspace Pro on %s", async type => {
  const customer_id = crypto.randomUUID();
  const id = crypto.randomUUID();
  const workspaceId = crypto.randomUUID();
  const workspace = env.SYNC_PROFILES.getByName(workspaceId);
  await deliver("subscription.active", { id, customer_id });
  expect(await env.POLAR_ENTITLEMENTS.get("sub:" + id, "json")).toMatchObject({ status: "active" });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
    status: "granted", organization_id, benefit_id, customer_id,
  }));
  const raw = JSON.stringify({ workspaceId, licenseKey: "CSYN-test" });
  expect((await post(activate, raw)).status).toBe(200);
  expect((await workspace.getEntitlement(workspaceId)).tier).toBe("pro");
  await deliver(type, { id }, 1000);
  expect((await workspace.getEntitlement(workspaceId)).tier).toBe("free");
  expect((await workspace.consumeAiTokens(workspaceId, 50001)).allowed).toBe(false);
  expect((await post(activate, raw)).status).toBe(403);
});

it("honors scheduled cancellation only through the paid period", async () => {
  const id = crypto.randomUUID();
  const order = crypto.randomUUID();
  await deliver("order.paid", { id: order, subscription_id: id });
  const data = { id, status: "active", cancel_at_period_end: true };
  await deliver("subscription.updated", { ...data, current_period_end: new Date(Date.now() + 86400000) }, 1000);
  await status(order, true);
  await deliver("subscription.updated", { ...data, current_period_end: new Date(Date.now() - 1000) }, 2000);
  await status(order, false);
});

it("keeps a refund received before its paid event when the subscription link arrives", async () => {
  const id = crypto.randomUUID();
  const subscription_id = crypto.randomUUID();
  await deliver("order.refunded", { id }, 2000);
  await deliver("order.paid", { id, subscription_id });
  await deliver("subscription.active", { id: subscription_id }, 1000);
  await status(id, false);
  expect(await env.POLAR_ENTITLEMENTS.get("sub:" + subscription_id, "json")).toMatchObject({ status: "refunded" });
});

it("does not accept the legacy billing secret for Standard Webhooks", async () => {
  const raw = JSON.stringify({ type: "order.paid", data: { id: crypto.randomUUID(), product_id: POLAR_PRODUCT } });
  const headers = await standard(raw, bindings.BILLING_WEBHOOK_SECRET);
  expect((await post(webhook, raw, headers)).status).toBe(401);
  const req = new Request<unknown, IncomingRequestCfProperties>("https://example.org" + webhook, {
    method: "POST", headers, body: raw,
  });
  const noSecret = Object.create(env, Object.getOwnPropertyDescriptors({ POLAR_WEBHOOK_SECRET: undefined, BILLING_WEBHOOK_SECRET: bindings.BILLING_WEBHOOK_SECRET }));
  expect((await worker.fetch(req, noSecret, createExecutionContext())).status).toBe(503);
});

it("does not publish workspace billing metadata or a default entitlement", async () => {
  const get = (headers: Record<string, string>) => worker.fetch(new Request<unknown, IncomingRequestCfProperties>(
    "https://example.org/api/v1/entitlement", { headers }
  ), bindings, createExecutionContext());
  expect((await get({})).status).toBe(401);
  const response = await get({ "X-Workspace-Id": crypto.randomUUID() });
  const summary = await response.json();
  expect(summary).toMatchObject({ tier: "free" });
  expect(summary).not.toHaveProperty("billingProvider");
  expect(summary).not.toHaveProperty("updatedAt");
});

it.each(["order.refunded", "subscription.revoked"])("shares paid quota across API and MCP until %s", async type => {
  const workspaceId = crypto.randomUUID();
  const customer_id = crypto.randomUUID();
  const id = crypto.randomUUID();
  const subscription_id = crypto.randomUUID();
  const headers = { "X-Workspace-Id": workspaceId };
  const stub = env.SYNC_PROFILES.getByName(workspaceId);
  const api = () => post("/api/v1/run-pipeline", JSON.stringify({ csv: "SKU,Title\nX,Hat" }), headers);
  const mcp = async () => (await post("/mcp", JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "normalize_supplier_catalog_csv", arguments: { csv: "SKU,Title\nX,Hat" } },
  }), headers)).json();
  expect(await stub.consumeRows(workspaceId, 24999)).toBe(true);
  const last = await Promise.all([api(), api()]);
  expect(last.map(r => r.status).sort()).toEqual([200, 429]);
  const upgrade = { checkoutUrl: "https://clearsync.pistacks.com/checkout/pack15" };
  expect(await last.find(r => r.status === 429)!.json()).toMatchObject({ proUpgrade: upgrade });
  expect(await mcp()).toMatchObject({ result: { isError: true, _meta: { upgrade } } });
  await deliver("order.paid", { id, subscription_id, customer_id });
  const lookup = async () => (await post("/api/v1/entitlement", "", { Authorization: "Bearer " + id })).json();
  expect(await lookup()).toEqual({ active: true });
  expect((await post("/api/v1/entitlement", JSON.stringify({ customer_id }), headers)).status).toBe(401);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
    status: "granted", organization_id, benefit_id, customer_id,
  }));
  expect((await post(activate, JSON.stringify({ licenseKey: "CSYN-test" }), headers)).status).toBe(200);
  expect((await api()).status).toBe(200);
  expect(await mcp()).toMatchObject({ result: { isError: false } });
  expect((await stub.getEntitlement(workspaceId)).rowsSyncedThisMonth).toBe(25002);
  await deliver(type, { id: type === "order.refunded" ? id : subscription_id }, 2000);
  expect(await lookup()).toEqual({ active: false });
  expect((await api()).status).toBe(429);
  expect(await mcp()).toMatchObject({ result: { isError: true } });
  expect((await stub.getEntitlement(workspaceId)).rowsSyncedThisMonth).toBe(25002);
});

async function firePaymentAlarm() {
  const ledger = env.SYNC_PROFILES.getByName("internal:polar");
  await runInDurableObject(ledger, async (_, { storage }) => {
    const due = await storage.getAlarm();
    expect(due).not.toBeNull();
    storage.sql.exec("UPDATE polar_outbox SET due = 0 WHERE due = ?", due);
  });
  expect(await runDurableObjectAlarm(ledger)).toBe(true);
}

const paid = { product_id: POLAR_PRODUCT, status: "paid", paid: true, total_amount: 1500 };

it("does not queue unqualified signed orders on the production route", async () => {
  const ledger = env.SYNC_PROFILES.getByName("internal:polar");
  for (const invalid of [
    { id: "customer-name" }, { status: "pending" }, { paid: false }, { paid: undefined },
    ...[0, -1, 1.5, "1500", undefined, Number.MAX_SAFE_INTEGER + 1].map(total_amount => ({ total_amount })),
    { subtotal_amount: 1500, discount_amount: 1500 }, { discount: { type: "percentage", basis_points: 10000 } },
    { metadata: { is_internal: true } }, { sandbox: true }, { livemode: false },
    { customer: { metadata: { source: "internal-qa" } } }, { environment: "sandbox" }, { test: true },
  ]) {
    const raw = JSON.stringify({ type: "order.paid", data: { ...paid, id: crypto.randomUUID(), ...invalid } });
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(
      "https://clearsync.pistacks.com" + webhook, { method: "POST", headers: await standard(raw), body: raw }
    ), bindings, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    await runInDurableObject(ledger, async (_, { storage }) => expect(await storage.getAlarm()).toBeNull());
  }
});

it("retires legacy alarms without sending or marking payments counted", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const ledger = env.SYNC_PROFILES.getByName("internal:polar");
  const id = crypto.randomUUID();
  await runInDurableObject(ledger, async (_, { storage }) => {
    storage.sql.exec("CREATE TABLE polar_outbox (order_id TEXT PRIMARY KEY, attempts INTEGER DEFAULT 0, due INTEGER)");
    storage.sql.exec("INSERT INTO polar_outbox (order_id, due) VALUES (?, 0)", id);
    await storage.setAlarm(Date.now() + 10000);
  });
  await firePaymentAlarm();
  expect(spy).not.toHaveBeenCalled();
  await runInDurableObject(ledger, async (_, { storage }) => {
    expect(await storage.getAlarm()).toBeNull();
    expect(storage.kv.get("counted:order:" + id)).toBeUndefined();
  });
});

it("counts one payment across signed retries on both routes", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const raw = JSON.stringify({ type: "order.paid", data: { ...paid, id: crypto.randomUUID(), product_id: "965b04f0-c499-4ff1-8cf4-4a76e844f4a8" } });
  await Promise.all([webhook, "/api/v1/webhooks/billing", webhook].map(async path => {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(
      "https://clearsync.pistacks.com" + path, {
        method: "POST", headers: { ...await standard(raw), "User-Agent": "Googlebot" }, body: raw,
      }
    ), bindings, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
  }));
  expect(spy).not.toHaveBeenCalled();
  await firePaymentAlarm();
  expect(spy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    expect.objectContaining({ stage: "checkout_paid", context: "polar:clean-pack", isBot: false, totalAmountCents: 1500, order_id: expect.stringMatching(/^.{43}=$/) }),
  ]);
});

it("does not count legacy tier changes as paid orders", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(
    "https://clearsync.pistacks.com/api/v1/webhooks/billing", {
      method: "POST", headers: { "X-Webhook-Secret": "fallback" },
      body: JSON.stringify({ workspaceId: crypto.randomUUID(), provider: "dodo", tier: "pro" }),
    }
  ), bindings, ctx);
  await waitOnExecutionContext(ctx);
  expect(res.status).toBe(200);
  expect(spy).not.toHaveBeenCalled();
});

it.each([true, false])("keeps receipt and customer access consistent when refund arrives last=%s", async late => {
  const id = crypto.randomUUID();
  const subscription_id = crypto.randomUUID();
  const customer_id = crypto.randomUUID();
  const ledger = env.SYNC_PROFILES.getByName("internal:polar");
  await deliver("order.paid", { id, subscription_id, customer_id });
  const update = () => deliver("subscription.updated", { id: subscription_id, status: "active" }, 3000);
  if (late) await update();
  await deliver("order.refunded", { id }, 2000);
  if (!late) await update();
  await status(id, false);
  expect(await ledger.polarAccess(customer_id)).toBe(false);
  const renewal = crypto.randomUUID();
  await deliver("order.paid", { id: renewal, subscription_id, customer_id }, 4000);
  await deliver("order.refunded", { id }, 2000);
  await status(id, false);
  await status(renewal, true);
  expect(await ledger.polarAccess(customer_id)).toBe(true);
});

it("rejects guessable activation IDs and anonymous storage access", async () => {
  expect((await post(activate, JSON.stringify({ workspaceId: "shop", licenseKey: "CSYN-test" }))).status).toBe(400);
  expect((await post("/api/v1/run-pipeline", JSON.stringify({ csv: "SKU\nA", useStoredSnapshot: true }))).status).toBe(401);
  for (const path of ["profiles", "entitlement"]) {
    const response = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(
      "https://clearsync.example/api/v1/" + path, { headers: { "X-Workspace-Id": "internal:polar" } }
    ), bindings, createExecutionContext());
    expect(response.status).toBe(401);
  }
});

it("acks before Ops, backs off durably and reuses one key after a lost response", async () => {
  const ledger = env.SYNC_PROFILES.getByName("internal:polar");
  const id = crypto.randomUUID();
  const raw = JSON.stringify({ type: "order.paid", api_version: "2026-10",
    data: { ...paid, product_id: undefined, id, product: { id: POLAR_PRODUCT } } });
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockRejectedValueOnce(new Error("lost response")).mockResolvedValue(new Response(null, { status: 202 }));
  async function replay() {
    const ctx = createExecutionContext();
    const res = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(
      "https://clearsync.pistacks.com" + webhook, {
        method: "POST", headers: await standard(raw), body: raw,
      }
    ), bindings, ctx);
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    await status(id, true);
  }
  await replay();
  expect(spy).not.toHaveBeenCalled();
  for (const delay of [10000, 20000]) {
    const start = Date.now();
    await firePaymentAlarm();
    await status(id, true);
    await replay();
    await runInDurableObject(ledger, async (_, { storage }) => {
      const due = await storage.getAlarm();
      expect(due).toBeGreaterThanOrEqual(start + delay);
      expect(due).toBeLessThanOrEqual(Date.now() + delay);
    });
  }
  await firePaymentAlarm();
  await replay();
  expect(await runDurableObjectAlarm(ledger)).toBe(false);
  expect(spy).toHaveBeenCalledTimes(3);
  const keys = spy.mock.calls.map(([url, init]) => {
    expect(url).toBe("https://ops.pistacks.com/v1/ingest");
    expect(JSON.parse(String(init?.body))).toMatchObject({ stage: "checkout_paid", isBot: false, totalAmountCents: 1500, order_id: expect.stringMatching(/^.{43}=$/) });
    expect(init?.body).not.toContain(id);
    return new Headers(init?.headers).get("Idempotency-Key");
  });
  expect(keys[0]).toMatch(/^polar:checkout_paid:[A-Za-z0-9+/]{43}=$/);
  expect(new Set(keys).size).toBe(1);
});

it("authenticates the BOM, checks all signatures and enforces both timestamp boundaries", async () => {
  const raw = "\uFEFF" + JSON.stringify({ type: "unhandled.event" });
  vi.spyOn(Date, "now").mockReturnValue(1800000000999);
  for (const age of [-301, -300, 300, 301]) {
    const headers = await standard(raw, secret, age);
    headers["webhook-signature"] += " v1," + btoa("x".repeat(32));
    expect((await post(webhook, raw, headers)).status).toBe(Math.abs(age) > 300 ? 401 : 200);
    expect((await post(webhook, raw.slice(1), headers)).status).toBe(401);
  }
});

it("ignores conflicting product IDs in either direction and accepts nested-only IDs", async () => {
  const id = crypto.randomUUID();
  for (const [product_id, nested] of [[POLAR_PRODUCT, "other"], ["other", POLAR_PRODUCT]]) {
    await deliver("order.paid", { id, product_id, product: { id: nested } });
    await status(id, false);
  }
  await deliver("order.paid", { id, product_id: undefined, product: { id: POLAR_PRODUCT } });
  await status(id, true);
});

it("keeps revocation terminal across out-of-order payments and subscription updates", async () => {
  const subscription_id = crypto.randomUUID();
  const id = crypto.randomUUID();
  await deliver("subscription.revoked", { id: subscription_id });
  await deliver("order.paid", { id, subscription_id }, -1000);
  await deliver("subscription.active", { id: subscription_id }, 1000);
  await deliver("order.paid", { id, subscription_id }, 2000);
  await status(id, false);
});

it("uses literal UTF-8 bytes for an unprefixed Polar secret and preserves the raw body", async () => {
  const key = "test-only-π-" + crypto.randomUUID();
  const configured = Object.create(env, Object.getOwnPropertyDescriptors({ POLAR_WEBHOOK_SECRET: key }));
  const raw = JSON.stringify({ type: "order.paid", api_version: "2026-10",
    data: { id: crypto.randomUUID(), product_id: POLAR_PRODUCT, description: "Café" } }, null, 2);
  const headers = await standard(raw, key);
  for (const body of [raw, raw.trimEnd() + "\n"]) {
    const req = new Request<unknown, IncomingRequestCfProperties>("https://example.org" + webhook, {
      method: "POST", headers, body,
    });
    expect((await worker.fetch(req, configured, createExecutionContext())).status).toBe(body === raw ? 200 : 401);
  }
});


it("does not treat a replayed older order as a renewal after a refund", async () => {
  const subscription_id = crypto.randomUUID();
  const id = crypto.randomUUID();
  const renewal = crypto.randomUUID();
  await deliver("order.paid", { id, subscription_id });
  await deliver("order.paid", { id: renewal, subscription_id }, 1000);
  await deliver("order.refunded", { id: renewal }, 2000);
  await deliver("order.paid", { id, subscription_id }, 3000);
  await status(id, false);
});

const pack = "965b04f0-c499-4ff1-8cf4-4a76e844f4a8";
const starter = "8c9eca20-054b-44b6-a78c-89f2cbaa47bf";
async function deliverTier(type: string, data: object) {
  const body = JSON.stringify({ type, data });
  expect((await post(webhook, body, await standard(body))).status).toBe(200);
}

it("binds one signed checkout once and atomically debits only unrefunded pack rows", async () => {
  const workspace = crypto.randomUUID();
  const ledger = env.SYNC_PROFILES.getByName("internal:polar");
  const order = { id: crypto.randomUUID(), checkout_id: crypto.randomUUID(), product_id: pack };
  const claim = (id: string) => post("/api/v1/billing/claim", JSON.stringify({ checkoutId: order.checkout_id }), { "X-Workspace-Id": id });
  expect(await (await claim(workspace)).json()).toEqual({ plan: null });
  await deliverTier("order.paid", order);
  expect(await (await claim(workspace)).json()).toEqual({ plan: "clean-pack" });
  expect(await (await claim(crypto.randomUUID())).json()).toEqual({ plan: null });
  const debit = () => ledger.redeemPack(workspace, 6000);
  expect((await Promise.all([debit(), debit()])).sort()).toEqual([false, true]);
  await deliverTier("order.paid", order);
  expect((await ledger.purchases(workspace)).packRows).toBe(4000);
  const full = () => post("/api/v1/run-pipeline", JSON.stringify({ csv: "Title,Price\nCap,12", fullExport: true }), { "X-Workspace-Id": workspace });
  expect(await (await full()).json()).toMatchObject({ exports: { schemaJson: expect.stringContaining("_clearsync_row_id") } });
  expect((await ledger.purchases(workspace)).packRows).toBe(3999);
  await deliverTier("order.refunded", order);
  await deliverTier("order.paid", order);
  expect((await full()).status).toBe(429);
  expect(await ledger.redeemPack(workspace, 1)).toBe(false);
});

it.each(["subscription.revoked", "subscription.canceled"])("updates Starter access on %s", async type => {
  const workspace = crypto.randomUUID();
  const ledger = env.SYNC_PROFILES.getByName("internal:polar");
  const sub = { id: crypto.randomUUID(), product_id: starter };
  const order = { ...sub, id: crypto.randomUUID(), subscription_id: sub.id, checkout_id: crypto.randomUUID() };
  await deliverTier("subscription.active", sub);
  await deliverTier("order.paid", order);
  expect(await ledger.claimPurchase(order.checkout_id, workspace)).toBe("starter");
  const stub = env.SYNC_PROFILES.getByName(workspace);
  await stub.linkPurchases();
  expect(await stub.getEntitlement(workspace)).toMatchObject({ tier: "starter", rowsCap: 100000 });
  await deliverTier(type, sub);
  expect((await stub.getEntitlement(workspace)).tier).toBe("free");
});
