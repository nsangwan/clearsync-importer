import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { POLAR_PRODUCT } from "../src/billing";

const webhook = "/api/webhooks/polar";
const activate = "/api/v1/billing/activate-license";
const secret = "whsec_" + btoa("decoded-test-key");
const bindings = Object.assign(Object.create(env), {
  POLAR_WEBHOOK_SECRET: secret, BILLING_WEBHOOK_SECRET: "fallback",
});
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
    status: "granted", organization_id, benefit_id, key,
  }));
  const id = "standalone-test";
  const response = await post(activate, JSON.stringify({ licenseKey: key }), { "X-Workspace-Id": id });
  expect(fetchMock).toHaveBeenCalledWith("https://api.polar.sh/v1/customer-portal/license-keys/validate",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ key, organization_id, benefit_id }) }));
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain(key);
  expect(await env.SYNC_PROFILES.getByName(id).getEntitlement(id)).toMatchObject({ tier: "pro", billingProvider: "polar" });
});

it.each([{ status: "revoked" }, { benefit_id: "other" }, { expires_at: "2020-01-01" }])("rejects ineligible keys %j", async overrides => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ status: "granted", organization_id, benefit_id, ...overrides }));
  const workspaceId = "invalid-key";
  const response = await post(activate, JSON.stringify({ workspaceId, licenseKey: "CSYN-invalid" }));
  expect(response.status).toBe(403);
  expect((await env.SYNC_PROFILES.getByName(workspaceId).getEntitlement(workspaceId)).tier).toBe("free");
});

it("requires a private workspace and leaves the plan unchanged on a Polar outage", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const body = { licenseKey: "CSYN-test" };
  expect((await post(activate, JSON.stringify(body))).status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
  const workspaceId = "outage-test";
  expect((await post(activate, JSON.stringify({ ...body, workspaceId }))).status).toBe(503);
  expect((await env.SYNC_PROFILES.getByName(workspaceId).getEntitlement(workspaceId)).tier).toBe("free");
});

it("preserves native monday billing even with a granted Polar key", async () => {
  const workspaceId = "native-plan";
  const stub = env.SYNC_PROFILES.getByName(workspaceId);
  await stub.applyBillingWebhook({ workspaceId, provider: "monday_marketplace", tier: "pro" });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ status: "granted", organization_id, benefit_id }));
  const response = await post(activate, JSON.stringify({ workspaceId, licenseKey: "CSYN-test" }));
  expect(response.status).toBe(409);
  expect((await stub.getEntitlement(workspaceId)).billingProvider).toBe("monday_marketplace");
});

it("handles Polar's missing-key response without following redirects", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
  const response = await post(activate, JSON.stringify({ workspaceId: "missing-key", licenseKey: "CSYN-missing" }));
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
  const noSecret = Object.assign(Object.create(env), { POLAR_WEBHOOK_SECRET: undefined, BILLING_WEBHOOK_SECRET: bindings.BILLING_WEBHOOK_SECRET });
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
