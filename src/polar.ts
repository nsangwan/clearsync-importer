import { sendPolarPayment, shouldSkipTelemetryInLocalTests } from "./telemetry";
import { POLAR_PRODUCT, verifyBillingSignature } from "./billing";

// The colon cannot occur in a user-selected workspace name.
export const BILLING_LEDGER = "internal:polar";
const MAX_BYTES = 256 * 1024;
const events = new Set([
  "order.paid", "order.refunded", "subscription.active", "subscription.updated",
  "subscription.revoked", "subscription.canceled",
]);

type Bindings = Pick<Env, "POLAR_ENTITLEMENTS" | "SYNC_PROFILES"> & {
  POLAR_WEBHOOK_SECRET?: string;
  POLAR_PRODUCT_ID?: string;
};
type State = {
  plan?: "starter" | "clean-pack" | "pro";
  at: number;
  status: "active" | "revoked" | "refunded" | "canceled";
  until?: number;
};
export type Change = State & {
  totalAmountCents?: number;
  checkout?: string;
  order?: string;
  subscription?: string;
  customer?: string;
};

export function active(state: State | null | undefined) {
  return state?.status === "active" && (state.until === undefined || state.until > Date.now());
}

function identifier(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

function reply(status: number) {
  return Response.json({ ok: status === 200 }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function readWebhook(request: Request): Promise<string | Response> {
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return reply(413);
  const reader = request.body?.getReader();
  if (!reader) return "";
  const bytes = new Uint8Array(MAX_BYTES);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > MAX_BYTES) {
        void reader.cancel().catch(() => {});
        return reply(413);
      }
      bytes.set(value, size);
      size += value.length;
    }
    // Preserve a BOM and reject malformed UTF-8 so verification covers the exact bytes.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size));
  } catch {
    return reply(400);
  } finally {
    reader.releaseLock();
  }
}

type Payload = Record<string, unknown> & {
  type: string;
  timestamp?: string;
  data?: Record<string, unknown> & {
    id?: string;
    product_id?: string;
    product?: { id?: string; metadata?: unknown };
    discount?: { type?: string; basis_points?: number };
    checkout_id?: string;
    subscription_id?: string;
    subscription?: { id?: string };
    customer_id?: string;
    customer?: { id?: string; metadata?: unknown };
    status?: string;
    cancel_at_period_end?: boolean;
    current_period_end?: string;
    ends_at?: string;
  };
};

function validPayment(order: unknown, cents: unknown): cents is number {
  return typeof order === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(order)
    && typeof cents === "number" && Number.isSafeInteger(cents) && cents > 0;
}

function productionFields(fields: unknown): boolean {
  if (fields == null) return true;
  if (typeof fields !== "object" || Array.isArray(fields)) return false;
  for (const [name, value] of Object.entries(fields)) {
    const key = name.replaceAll("_", "").toLowerCase();
    if (/^(is)?(sandbox|test|synthetic|internal|testmode)$/.test(key) &&
        ![false, 0, "0", "false"].includes(value)) return false;
    if (["live", "livemode", "islive", "paid"].includes(key) &&
        ![true, 1, "1", "true"].includes(value)) return false;
    if (["environment", "env", "mode"].includes(key) &&
        !/^(production|prod|live)$/i.test(String(value))) return false;
    if (key === "source" && /(?:^|[^a-z0-9])(sandbox|test|testing|qa|synthetic|internal|smoke|mock|staging|local|dev)(?:$|[^a-z0-9])/i.test(String(value))) return false;
  }
  return true;
}

// The production host, webhook signature and product allowlist are checked separately.
// Polar does not require an explicit livemode flag on order.paid.
function paidAmount(event: Payload, data: NonNullable<Payload["data"]>) {
  if (event.type !== "order.paid" || data.paid !== true || data.status !== "paid" ||
      !validPayment(data.id, data.total_amount)) return;
  if (![event, event.metadata, data, data.metadata, data.customer, data.customer?.metadata,
        data.product, data.product?.metadata].every(productionFields)) return;
  if (typeof data.subtotal_amount === "number" && typeof data.discount_amount === "number" &&
      data.discount_amount >= data.subtotal_amount) return;
  if (data.net_amount === 0 || (data.discount?.type === "percentage" && data.discount.basis_points === 10000)) return;
  return data.total_amount;
}

export async function polarWebhook(request: Request, env: Bindings) {
  const raw = await readWebhook(request);
  if (raw instanceof Response) return raw;
  const headers = request.headers;
  const signature = headers.get("webhook-signature") ?? "";
  if (!headers.get("webhook-id") || !headers.get("webhook-timestamp") ||
      signature.length > 1024 || !/(?:^|\s)v1,[A-Za-z0-9+/]{43}=(?:\s|$)/.test(signature)) {
    return reply(401);
  }
  if (!env.POLAR_WEBHOOK_SECRET) return reply(503);
  if (!await verifyBillingSignature(headers, raw, env.POLAR_WEBHOOK_SECRET)) return reply(401);

  let event: Payload;
  try {
    event = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return reply(400);
  }
  if (typeof event?.type !== "string") return reply(400);
  if (!events.has(event.type)) return reply(200);
  const data = event.data;
  const product = data?.product_id ?? data?.product?.id;
  if (!data || !product || (data.product?.id != null && data.product.id !== product)) return reply(200);
  const plan = product === "965b04f0-c499-4ff1-8cf4-4a76e844f4a8" ? "clean-pack"
    : product === "8c9eca20-054b-44b6-a78c-89f2cbaa47bf" ? "starter"
    : product === (env.POLAR_PRODUCT_ID || POLAR_PRODUCT) ? "pro" : null;
  if (!plan) return reply(200);

  const id = identifier(data.id);
  const isOrder = event.type.startsWith("order.");
  const sub = data.subscription_id ?? data.subscription?.id;
  const at = event.timestamp == null ? Number(headers.get("webhook-timestamp")) * 1000 : Date.parse(event.timestamp);
  if (!id || !Number.isFinite(at) || (sub != null && !identifier(sub))) return reply(400);
  if (plan === "clean-pack" && (!isOrder || sub)) return reply(200);
  if (plan === "starter" && event.type === "order.paid" && !sub) return reply(400);
  const change: Change = {
    totalAmountCents: paidAmount(event, data),
    plan, checkout: event.type === "order.paid" ? identifier(data.checkout_id)?.toLowerCase() : undefined,
    at, status: "active", order: isOrder ? id : undefined,
    subscription: isOrder ? identifier(sub) : id,
    customer: identifier(data.customer_id ?? data.customer?.id),
  };
  if (event.type === "order.refunded") change.status = "refunded";
  else if (event.type === "subscription.revoked") change.status = "revoked";
  else if (!isOrder) {
    if (data.cancel_at_period_end === true) {
      change.until = Date.parse(data.ends_at ?? data.current_period_end ?? "");
      if (!Number.isFinite(change.until) || (data.status && !["active", "canceled"].includes(data.status))) {
        change.status = "canceled";
      }
    } else if (event.type === "subscription.canceled" ||
        (event.type === "subscription.updated" && data.status !== "active")) {
      change.status = "canceled";
    }
  }
  try {
    const ledger = env.SYNC_PROFILES.getByName(BILLING_LEDGER);
    await ledger.recordPolar(change, !shouldSkipTelemetryInLocalTests(request));
    return reply(200);
  } catch {
    // Let Polar retry, including after a partial index write.
    return reply(503);
  }
}

// Serialize updates in the existing SQLite DO. KV reads can lag writes, so they
// cannot safely decide which delivery wins or whether a workspace still has Pro.
export async function recordPolar(storage: DurableObjectStorage, kv: KVNamespace, change: Change, track: boolean) {
  const store = storage.kv;
  const alias = change.order && "order:" + change.order;
  const linked = alias && store.get<string>(alias);
  const key = change.subscription ? "sub:" + change.subscription : linked || "paid:" + change.order;
  const previous = store.get<State>(key);
  // A retry without a payload timestamp gets a fresh signature timestamp.
  // It must not turn an old payment into a renewal after a later refund.
  if (alias && change.status === "active") {
    const first = store.get<number>("first:" + alias);
    if (first === undefined) store.put("first:" + alias, change.at);
    else change.at = first;
  }
  const refund = alias && "refund:" + change.order;
  if (refund && change.status === "refunded") {
    store.put(refund, Math.max(change.at, store.get<number>(refund) ?? 0));
  }
  // A late subscription link supersedes the standalone customer index entry.
  if (linked && linked !== key) {
    if (!linked.startsWith("paid:")) throw new Error("Conflicting Polar subscription link");
    store.delete(linked);
  }

  // A refund can arrive before the corresponding order supplies its subscription ID.
  const refundedAt = refund ? store.get<number>(refund) : undefined;
  let state: State = refundedAt !== undefined
    ? { at: refundedAt, status: "refunded" }
    : { at: change.at, status: change.status, until: change.until };
  // Subscription updates cannot outrank a refund. Only a distinct, newer
  // payment restores access. Keep payment time separate from lifecycle time.
  const paymentKey = "payment:" + key;
  let payment = store.get<{ at: number; order: string }>(paymentKey);
  if (change.order && change.status === "active" && refundedAt === undefined && (!payment || change.at > payment.at)) {
    payment = { at: change.at, order: change.order };
    store.put(paymentKey, payment);
  }
  if (previous) {
    const stale = previous.at > state.at || (previous.at === state.at && previous.status !== "active");
    if (previous.status === "revoked" || change.status === "revoked") {
      state = previous.status === "revoked" ? previous : state;
    } else if (state.status === "refunded") {
      if (payment && payment.order !== change.order && payment.at > state.at) state = previous;
      else if (previous.status === "refunded" && stale) state = previous;
    } else if (stale || (previous.status === "refunded" && !change.order)) {
      state = previous;
    } else if (change.order && state.status === "active") {
      state.until = previous.until;
    }
  }
  if (change.plan !== "pro" && change.plan) state.plan = change.plan;
  store.put(key, state);
  if (change.checkout && change.plan !== "pro") store.put("checkout:" + change.checkout, key);
  if (change.plan === "clean-pack" && active(state) && store.get("balance:" + key) === undefined) {
    store.put("balance:" + key, 10_000);
  }
  if (alias) store.put(alias, key);
  if (change.customer && !state.plan) store.put("customer:" + change.customer + ":" + key, key);

  // Commit the outbox alongside entitlement state, before any external I/O.
  if (track && alias && change.plan && validPayment(change.order, change.totalAmountCents) &&
      change.status === "active" && refundedAt === undefined &&
      active(state) && !store.get("counted:" + alias)) {
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS polar_outbox (
      order_id TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL
    )`);
    // Keep proof beside the existing outbox so pre-upgrade rows fail closed.
    const proof = "paidEvidence:" + alias;
    if (!store.get(proof)) store.put(proof, { cents: change.totalAmountCents, plan: change.plan });
    storage.sql.exec("INSERT OR IGNORE INTO polar_outbox (order_id, due) VALUES (?, ?)", change.order, Date.now() + 1000);
    await schedulePayments(storage);
  }

  // Acknowledge retries only after both writes succeeded. Avoid rewriting the
  // same KV key for duplicate deliveries or an unchanged order link.
  const encoded = JSON.stringify(state);
  if (store.get("published:" + key) !== encoded) {
    await kv.put(key, encoded);
    store.put("published:" + key, encoded);
  }
  if (alias && store.get("published:" + alias) !== key) {
    await kv.put(alias, key);
    store.put("published:" + alias, key);
  }
}

type Payment = { order_id: string; attempts: number; due: number };

function schedulePayments(storage: DurableObjectStorage) {
  const next = storage.sql.exec<{ due: number }>(
    "SELECT due FROM polar_outbox ORDER BY due LIMIT 1"
  ).toArray()[0];
  return next ? storage.setAlarm(next.due) : storage.deleteAlarm();
}

export async function deliverPayments(storage: DurableObjectStorage) {
  const batch = storage.sql.exec<Payment>(
    "SELECT * FROM polar_outbox WHERE due <= ? ORDER BY due LIMIT 10", Date.now()
  ).toArray();
  // Arm recovery before network I/O, including a crash after Ops accepts a request.
  for (const row of batch) {
    const delay = Math.min(3600, 10 * 2 ** row.attempts);
    storage.sql.exec("UPDATE polar_outbox SET attempts = attempts + 1, due = ? WHERE order_id = ?",
      Date.now() + delay * 1000, row.order_id);
  }
  await schedulePayments(storage);
  await Promise.all(batch.map(async ({ order_id }) => {
    const proof = "paidEvidence:order:" + order_id;
    const evidence = storage.kv.get<{ cents: number; plan: NonNullable<State["plan"]> }>(proof);
    const eligible = evidence && validPayment(order_id, evidence.cents) &&
      storage.kv.get("refund:" + order_id) === undefined;
    if (!eligible || await sendPolarPayment(order_id, evidence.cents, evidence.plan).catch(() => false)) {
      if (eligible) storage.kv.put("counted:order:" + order_id, true);
      storage.kv.delete(proof);
      storage.sql.exec("DELETE FROM polar_outbox WHERE order_id = ?", order_id);
    }
  }));
  await schedulePayments(storage);
}

export async function orderStatus(request: Request, env: Bindings) {
  const match = /^Bearer ([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(request.headers.get("Authorization") ?? "");
  if (!match) return reply(401);
  try {
    const active = await env.SYNC_PROFILES.getByName(BILLING_LEDGER).orderActive(match[1].toLowerCase());
    return Response.json({ active }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return reply(503);
  }
}
