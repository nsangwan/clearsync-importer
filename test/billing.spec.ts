import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/index";
import { POLAR_PRODUCT } from "../src/billing";

const webhook = "/api/v1/webhooks/billing";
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
  const raw = JSON.stringify({ type: "order.paid", data: { product_id: POLAR_PRODUCT } }, null, 2);
  const headers = await standard(raw, key);
  const response = await post(webhook, raw, headers);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, mode: "license_key_activation" });
  expect((await post(webhook, raw + " ", headers)).status).toBe(401);
  expect((await post(webhook, raw, await standard(raw, key, 600))).status).toBe(401);
});

it("authenticates before ignoring unrelated products", async () => {
  const raw = JSON.stringify({ type: "order.paid", data: { product_id: "other" } });
  expect((await post(webhook, raw)).status).toBe(401);
  const response = await post(webhook, raw, await standard(raw));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, ignored: "other_product" });
});

it("supports direct HMAC and uses signed workspace metadata", async () => {
  const raw = JSON.stringify({ type: "order.paid", data: { product_id: POLAR_PRODUCT, metadata: { workspace_id: "signed-ws" } } });
  const hex = Array.from(await sign(raw, secret), b => b.toString(16).padStart(2, "0")).join("");
  const response = await post(webhook, raw, { "x-webhook-signature": "sha256=" + hex, "X-Workspace-Id": "other" });
  expect(await response.json()).toMatchObject({ entitlement: { workspaceId: "signed-ws", tier: "pro" } });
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
