import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { usageFor } from "../src/usage";

it("shares the free client ceiling across workspace IDs and exempts paid usage", async () => {
  const request = new Request("https://clearsync.example", { headers: { "CF-Connecting-IP": "192.0.2.20" } });
  const first = usageFor(request, env, crypto.randomUUID());
  const secondId = crypto.randomUUID();
  const second = usageFor(request, env, secondId);
  expect(await first.rows(25000)).toBe(true);
  expect((await first.ai(50000)).allowed).toBe(true);
  expect(await second.rows(1)).toBe(false);
  expect((await second.ai(1)).allowed).toBe(false);
  expect(await usageFor(request, env, "public-demo-workspace").rows(1)).toBe(false);
  await env.SYNC_PROFILES.getByName(secondId).applyBillingWebhook({
    workspaceId: secondId, tier: "pro", provider: "dodo",
  });
  expect(await second.rows(1)).toBe(true);
  expect((await second.ai(1)).allowed).toBe(true);
});

it("requires a customer link for Polar and honors license expiry", async () => {
  const workspaceId = crypto.randomUUID();
  const stub = env.SYNC_PROFILES.getByName(workspaceId);
  await stub.applyBillingWebhook({ workspaceId, tier: "pro", provider: "polar" });
  expect((await stub.getEntitlement(workspaceId)).tier).toBe("free");
  await stub.activatePolarPro(workspaceId, crypto.randomUUID(), Date.now() - 1);
  expect((await stub.getEntitlement(workspaceId)).tier).toBe("free");
});
