import { TIER_CAPS } from "../usage";
import { active, BILLING_LEDGER, recordPolar, type Change } from "../polar";
import { DurableObject } from "cloudflare:workers";
import type {
  PipelineSpec,
  PlanTier,
  SyncProfileRecord,
  SyncRunLogRecord,
  TargetPlatform,
  WorkspaceEntitlement,
} from "../types";

function currentMonthKey(): string {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export class SyncProfileDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS sync_profiles (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          target_platform TEXT NOT NULL,
          headers_json TEXT NOT NULL,
          spec_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sync_runs (
          id TEXT PRIMARY KEY,
          profile_id TEXT,
          target_platform TEXT NOT NULL,
          total_input_rows INTEGER NOT NULL,
          create_count INTEGER NOT NULL,
          update_count INTEGER NOT NULL,
          unchanged_count INTEGER NOT NULL,
          archive_missing_count INTEGER NOT NULL,
          quarantined_count INTEGER NOT NULL,
          duration_ms REAL NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS target_snapshots (
          target_platform TEXT PRIMARY KEY,
          records_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workspace_entitlements (
          month_key TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          tier TEXT NOT NULL,
          billing_provider TEXT NOT NULL,
          ai_tokens_used INTEGER NOT NULL DEFAULT 0,
          ai_tokens_cap INTEGER NOT NULL,
          rows_synced INTEGER NOT NULL DEFAULT 0,
          rows_cap INTEGER NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    });
  }

  private ensureMonthRow(workspaceId: string): WorkspaceEntitlement {
    const monthKey = currentMonthKey();
    const existing = this.ctx.storage.sql
      .exec<{
        month_key: string;
        workspace_id: string;
        tier: PlanTier;
        billing_provider: WorkspaceEntitlement["billingProvider"];
        ai_tokens_used: number;
        ai_tokens_cap: number;
        rows_synced: number;
        rows_cap: number;
        updated_at: string;
      }>("SELECT * FROM workspace_entitlements WHERE month_key = ?", monthKey)
      .toArray();

    if (existing.length > 0) {
      const r = existing[0];
      return {
        workspaceId: r.workspace_id,
        tier: r.tier,
        billingProvider: r.billing_provider,
        monthKey: r.month_key,
        aiTokensUsed: Number(r.ai_tokens_used),
        aiTokensCap: Number(r.ai_tokens_cap),
        rowsSyncedThisMonth: Number(r.rows_synced),
        rowsCap: Number(r.rows_cap),
        updatedAt: r.updated_at,
      };
    }

    // Inherit active tier from most recent month if workspace previously upgraded
    const prev = this.ctx.storage.sql
      .exec<{ tier: PlanTier; billing_provider: WorkspaceEntitlement["billingProvider"] }>(
        "SELECT tier, billing_provider FROM workspace_entitlements ORDER BY month_key DESC LIMIT 1"
      )
      .toArray();

    const tier: PlanTier = prev[0]?.tier ?? "free";
    const provider = prev[0]?.billing_provider ?? "none";
    const defaultFreeCap = Number.parseInt(this.env.DEFAULT_FREE_MONTHLY_TOKENS || "50000", 10);
    const aiTokensCap =
      tier === "free" && Number.isFinite(defaultFreeCap)
        ? defaultFreeCap
        : TIER_CAPS[tier].aiTokensCap;
    const rowsCap = TIER_CAPS[tier].rowsCap;
    const nowIso = new Date().toISOString();

    this.ctx.storage.sql.exec(
      `INSERT INTO workspace_entitlements
        (month_key, workspace_id, tier, billing_provider, ai_tokens_used, ai_tokens_cap, rows_synced, rows_cap, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, 0, ?, ?)`,
      monthKey,
      workspaceId,
      tier,
      provider,
      aiTokensCap,
      rowsCap,
      nowIso
    );

    return {
      workspaceId,
      tier,
      billingProvider: provider,
      monthKey,
      aiTokensUsed: 0,
      aiTokensCap,
      rowsSyncedThisMonth: 0,
      rowsCap,
      updatedAt: nowIso,
    };
  }

  async recordPolar(change: Change) {
    return this.ctx.blockConcurrencyWhile(() => recordPolar(this.ctx.storage.kv, this.env.POLAR_ENTITLEMENTS, change));
  }

  async finishPolarPayment(order: string, claim: number, delivered: boolean) {
    const store = this.ctx.storage.kv;
    const pending = "pending:order:" + order;
    if (store.get<number>(pending) !== claim) return;
    if (delivered) store.put("counted:order:" + order, true);
    store.delete(pending);
  }

  async orderActive(order: string) {
    const store = this.ctx.storage.kv;
    const key = store.get<string>("order:" + order);
    return !!key && store.get("refund:" + order) === undefined && active(store.get(key));
  }

  async polarAccess(customer: string) {
    const store = this.ctx.storage.kv;
    let known = false;
    for (const [, key] of store.list<string>({ prefix: "customer:" + customer + ":" })) {
      known = true;
      if (active(store.get(key))) return true;
    }
    return !known;
  }

  private async checkPolarAccess() {
    const expires = this.ctx.storage.kv.get<number>("polarExpires");
    if (expires !== undefined && expires <= Date.now()) return false;
    const customer = this.ctx.storage.kv.get<string>("polarCustomer");
    // Only a validated, linked license may grant Polar Pro. Recheck the
    // binding after RPC in case another activation replaced it in flight.
    if (!customer) return false;
    const allowed = await this.env.SYNC_PROFILES.getByName(BILLING_LEDGER).polarAccess(customer);
    return allowed && customer === this.ctx.storage.kv.get("polarCustomer");
  }

  async getEntitlement(workspaceId: string): Promise<WorkspaceEntitlement> {
    return this.effectivePlan(workspaceId, await this.checkPolarAccess());
  }

  private effectivePlan(workspaceId: string, allowed: boolean): WorkspaceEntitlement {
    const ent = this.ensureMonthRow(workspaceId);
    return !allowed && ent.billingProvider === "polar" && ent.tier === "pro"
      ? { ...ent, tier: "free", ...TIER_CAPS.free }
      : ent;
  }

  async consumeAiTokens(
    workspaceId: string,
    tokensToConsume: number,
    paidOnly = false
  ): Promise<{ allowed: boolean; entitlement: WorkspaceEntitlement }> {
    const ent = this.effectivePlan(workspaceId, await this.checkPolarAccess());
    const amount = Math.max(0, Math.ceil(tokensToConsume));
    if ((paidOnly && ent.tier === "free") || ent.aiTokensUsed + amount > ent.aiTokensCap) {
      return { allowed: false, entitlement: ent };
    }

    const nowIso = new Date().toISOString();
    this.ctx.storage.sql.exec(
      `UPDATE workspace_entitlements
       SET ai_tokens_used = ai_tokens_used + ?, updated_at = ?
       WHERE month_key = ?`,
      amount,
      nowIso,
      ent.monthKey
    );

    return {
      allowed: true,
      entitlement: {
        ...ent,
        aiTokensUsed: ent.aiTokensUsed + amount,
        updatedAt: nowIso,
      },
    };
  }

  async consumeRows(workspaceId: string, rowCount: number, paidOnly = false) {
    const ent = this.effectivePlan(workspaceId, await this.checkPolarAccess());
    // No awaits between the SQL read, limit check and increment.
    const amount = Math.max(0, Math.trunc(rowCount));
    if ((paidOnly && ent.tier === "free") || ent.rowsSyncedThisMonth + amount > ent.rowsCap) return false;
    const nowIso = new Date().toISOString();

    this.ctx.storage.sql.exec(
      `UPDATE workspace_entitlements
       SET rows_synced = rows_synced + ?, updated_at = ?
       WHERE month_key = ?`,
      amount,
      nowIso,
      ent.monthKey
    );

    return true;
  }

  async activatePolarPro(workspaceId: string, customer: string, expires?: number): Promise<WorkspaceEntitlement | null> {
    const current = this.ensureMonthRow(workspaceId);
    if (current.tier === "business" || current.billingProvider === "monday_marketplace" ||
        (current.tier === "pro" && current.billingProvider !== "polar")) return null;
    this.ctx.storage.kv.put("polarCustomer", customer);
    if (expires !== undefined) this.ctx.storage.kv.put("polarExpires", expires);
    else this.ctx.storage.kv.delete("polarExpires");
    return this.applyBillingWebhook({ workspaceId, provider: "polar", tier: "pro" });
  }

  async applyBillingWebhook(input: {
    workspaceId: string;
    provider: "polar" | "dodo" | "monday_marketplace";
    tier: PlanTier;
  }): Promise<WorkspaceEntitlement> {
    if (input.provider !== "polar") {
      this.ctx.storage.kv.delete("polarCustomer");
      this.ctx.storage.kv.delete("polarExpires");
    }
    const ent = this.ensureMonthRow(input.workspaceId);
    const caps = TIER_CAPS[input.tier];
    const nowIso = new Date().toISOString();

    this.ctx.storage.sql.exec(
      `UPDATE workspace_entitlements
       SET tier = ?, billing_provider = ?, ai_tokens_cap = ?, rows_cap = ?, updated_at = ?
       WHERE month_key = ?`,
      input.tier,
      input.provider,
      caps.aiTokensCap,
      caps.rowsCap,
      nowIso,
      ent.monthKey
    );

    return {
      ...ent,
      tier: input.tier,
      billingProvider: input.provider,
      aiTokensCap: caps.aiTokensCap,
      rowsCap: caps.rowsCap,
      updatedAt: nowIso,
    };
  }

  async saveProfile(input: {
    id?: string;
    name: string;
    targetPlatform: TargetPlatform;
    headers: string[];
    spec: PipelineSpec;
  }): Promise<SyncProfileRecord> {
    const id = input.id?.trim() || crypto.randomUUID();
    const nowIso = new Date().toISOString();

    const existing = this.ctx.storage.sql
      .exec<{ created_at: string }>("SELECT created_at FROM sync_profiles WHERE id = ?", id)
      .toArray();
    const createdAt = existing[0]?.created_at ?? nowIso;

    this.ctx.storage.sql.exec(
      `INSERT INTO sync_profiles (id, name, target_platform, headers_json, spec_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         target_platform = excluded.target_platform,
         headers_json = excluded.headers_json,
         spec_json = excluded.spec_json,
         updated_at = excluded.updated_at`,
      id,
      input.name.trim(),
      input.targetPlatform,
      JSON.stringify(input.headers),
      JSON.stringify(input.spec),
      createdAt,
      nowIso
    );

    return {
      id,
      name: input.name.trim(),
      targetPlatform: input.targetPlatform,
      headers: input.headers,
      spec: input.spec,
      createdAt,
      updatedAt: nowIso,
    };
  }

  async listProfiles(): Promise<SyncProfileRecord[]> {
    const rows = this.ctx.storage.sql
      .exec<{
        id: string;
        name: string;
        target_platform: TargetPlatform;
        headers_json: string;
        spec_json: string;
        created_at: string;
        updated_at: string;
      }>("SELECT * FROM sync_profiles ORDER BY updated_at DESC LIMIT 100")
      .toArray();

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      targetPlatform: r.target_platform,
      headers: JSON.parse(r.headers_json) as string[],
      spec: JSON.parse(r.spec_json) as PipelineSpec,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  async getProfile(profileId: string): Promise<SyncProfileRecord | null> {
    const rows = this.ctx.storage.sql
      .exec<{
        id: string;
        name: string;
        target_platform: TargetPlatform;
        headers_json: string;
        spec_json: string;
        created_at: string;
        updated_at: string;
      }>("SELECT * FROM sync_profiles WHERE id = ?", profileId)
      .toArray();

    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      name: r.name,
      targetPlatform: r.target_platform,
      headers: JSON.parse(r.headers_json) as string[],
      spec: JSON.parse(r.spec_json) as PipelineSpec,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  async deleteProfile(profileId: string): Promise<boolean> {
    const existing = this.ctx.storage.sql
      .exec<{ id: string }>("SELECT id FROM sync_profiles WHERE id = ?", profileId)
      .toArray();
    if (existing.length === 0) return false;
    this.ctx.storage.sql.exec("DELETE FROM sync_profiles WHERE id = ?", profileId);
    return true;
  }

  async recordRun(input: {
    profileId?: string | null;
    targetPlatform: TargetPlatform;
    totalInputRows: number;
    createCount: number;
    updateCount: number;
    unchangedCount: number;
    archiveMissingCount: number;
    quarantinedCount: number;
    durationMs: number;
  }): Promise<SyncRunLogRecord> {
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    this.ctx.storage.sql.exec(
      `INSERT INTO sync_runs
        (id, profile_id, target_platform, total_input_rows, create_count, update_count, unchanged_count, archive_missing_count, quarantined_count, duration_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.profileId ?? null,
      input.targetPlatform,
      input.totalInputRows,
      input.createCount,
      input.updateCount,
      input.unchangedCount,
      input.archiveMissingCount,
      input.quarantinedCount,
      input.durationMs,
      createdAt
    );

    return {
      id,
      profileId: input.profileId ?? null,
      targetPlatform: input.targetPlatform,
      totalInputRows: input.totalInputRows,
      createCount: input.createCount,
      updateCount: input.updateCount,
      unchangedCount: input.unchangedCount,
      archiveMissingCount: input.archiveMissingCount,
      quarantinedCount: input.quarantinedCount,
      durationMs: input.durationMs,
      createdAt,
    };
  }

  async listRuns(limit = 25): Promise<SyncRunLogRecord[]> {
    const capped = Math.max(1, Math.min(100, limit));
    const rows = this.ctx.storage.sql
      .exec<{
        id: string;
        profile_id: string | null;
        target_platform: TargetPlatform;
        total_input_rows: number;
        create_count: number;
        update_count: number;
        unchanged_count: number;
        archive_missing_count: number;
        quarantined_count: number;
        duration_ms: number;
        created_at: string;
      }>("SELECT * FROM sync_runs ORDER BY created_at DESC LIMIT ?", capped)
      .toArray();

    return rows.map((r) => ({
      id: r.id,
      profileId: r.profile_id,
      targetPlatform: r.target_platform,
      totalInputRows: Number(r.total_input_rows),
      createCount: Number(r.create_count),
      updateCount: Number(r.update_count),
      unchangedCount: Number(r.unchanged_count),
      archiveMissingCount: Number(r.archive_missing_count),
      quarantinedCount: Number(r.quarantined_count),
      durationMs: Number(r.duration_ms),
      createdAt: r.created_at,
    }));
  }

  async saveSnapshot(
    targetPlatform: TargetPlatform,
    records: Array<Record<string, unknown>>
  ): Promise<{ savedCount: number; updatedAt: string }> {
    const updatedAt = new Date().toISOString();
    this.ctx.storage.sql.exec(
      `INSERT INTO target_snapshots (target_platform, records_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(target_platform) DO UPDATE SET
         records_json = excluded.records_json,
         updated_at = excluded.updated_at`,
      targetPlatform,
      JSON.stringify(records),
      updatedAt
    );
    return { savedCount: records.length, updatedAt };
  }

  async getSnapshot(targetPlatform: TargetPlatform): Promise<Array<Record<string, unknown>>> {
    const rows = this.ctx.storage.sql
      .exec<{ records_json: string }>(
        "SELECT records_json FROM target_snapshots WHERE target_platform = ?",
        targetPlatform
      )
      .toArray();
    if (rows.length === 0) return [];
    return JSON.parse(rows[0].records_json) as Array<Record<string, unknown>>;
  }
}
