import { createHash } from "node:crypto";
import type { PlanTier } from "./types";

export const TIER_CAPS: Record<PlanTier, { aiTokensCap: number; rowsCap: number }> = {
  free: { aiTokensCap: 50_000, rowsCap: 25_000 },
  starter: { aiTokensCap: 250_000, rowsCap: 100_000 },
  pro: { aiTokensCap: 1_000_000, rowsCap: 500_000 },
  business: { aiTokensCap: 5_000_000, rowsCap: 5_000_000 },
};

export function resolveWorkspaceId(request: Request, bodyWorkspaceId?: unknown): string {
  const raw = request.headers.get("X-Workspace-Id") ?? bodyWorkspaceId;
  return typeof raw === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(raw) ? raw : "public-demo-workspace";
}

// Existing workbench installations generated ws-xxxxxxxx before UUIDs.
export function privateWorkspace(id: string) {
  return /^(?:ws-[a-z0-9]{8}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(id);
}

// A new caller-selected workspace must not reset the client’s free budget.
// Only trust Cloudflare's connecting address. The colon reserves this DO namespace.
export function usageFor(request: Request, env: Pick<Env, "SYNC_PROFILES">, workspace: string) {
  const ip = request.headers.get("CF-Connecting-IP");
  const client = ip ? env.SYNC_PROFILES.getByName("anonymous:" + createHash("sha256").update(ip).digest("hex")) : null;
  const anonymous = workspace === "public-demo-workspace";
  const stub = anonymous && client ? client : env.SYNC_PROFILES.getByName(workspace);
  return {
    entitlement: () => stub.getEntitlement(workspace),
    async rows(count: number, usePack = false, subscriptionRequired = false, idempotencyKey?: string) {
      if (usePack) return env.SYNC_PROFILES.getByName("internal:polar").redeemPack(workspace, count, idempotencyKey);
      if (idempotencyKey && await stub.hasDebit(idempotencyKey)) return true;
      let paidOnly = subscriptionRequired;
      if (client && !anonymous) {
        const ent = await stub.getEntitlement(workspace);
        if (subscriptionRequired && ent.tier === "free") return false;
        paidOnly = ent.tier !== "free";
        if (ent.rowsSyncedThisMonth + count > ent.rowsCap) return false;
        if (!paidOnly && !await client.consumeRows("anonymous", count, false, idempotencyKey)) return false;
      }
      return stub.consumeRows(workspace, count, paidOnly, idempotencyKey);
    },
    async ai(count: number) {
      let paidOnly = false;
      if (client && !anonymous) {
        const entitlement = await stub.getEntitlement(workspace);
        paidOnly = entitlement.tier !== "free";
        if (entitlement.aiTokensUsed + count > entitlement.aiTokensCap ||
            (!paidOnly && !(await client.consumeAiTokens("anonymous", count)).allowed)) {
          return { allowed: false, entitlement };
        }
      }
      return stub.consumeAiTokens(workspace, count, paidOnly);
    },
  };
}
