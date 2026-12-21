import { emitOpsTelemetry } from "./telemetry";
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
  at: number;
  status: "active" | "revoked" | "refunded" | "canceled";
  until?: number;
};
export type Change = State & {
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

type Payload = {
  type: string;
  timestamp?: string;
  data?: {
    id?: string;
    product_id?: string;
    product?: { id?: string };
    subscription_id?: string;
    subscription?: { id?: string };
    customer_id?: string;
    customer?: { id?: string };
    status?: string;
    cancel_at_period_end?: boolean;
    current_period_end?: string;
    ends_at?: string;
  };
};

export async function polarWebhook(request: Request, env: Bindings, ctx: ExecutionContext) {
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
    event = JSON.parse(raw);
  } catch {
    return reply(400);
  }
  if (typeof event?.type !== "string") return reply(400);
  if (!events.has(event.type)) return reply(200);
  const data = event.data;
  const product = env.POLAR_PRODUCT_ID || POLAR_PRODUCT;
  if (!data || (data.product_id ?? data.product?.id) !== product ||
      (data.product?.id != null && data.product.id !== product)) return reply(200);

  const id = identifier(data.id);
  const isOrder = event.type.startsWith("order.");
  const sub = data.subscription_id ?? data.subscription?.id;
  const at = event.timestamp == null ? Number(headers.get("webhook-timestamp")) * 1000 : Date.parse(event.timestamp);
  if (!id || !Number.isFinite(at) || (sub != null && !identifier(sub))) return reply(400);
  const change: Change = {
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
    const claim = await ledger.recordPolar(change);
    if (claim && change.order) {
      const delivered = await emitOpsTelemetry(request, ctx, {
        kind: "funnel", stage: "checkout_paid", context: "polar:pro", isBot: false,
      });
      await ledger.finishPolarPayment(change.order, claim, delivered === true);
      if (delivered === false) return reply(503);
    }
    return reply(200);
  } catch {
    // Let Polar retry, including after a partial index write.
    return reply(503);
  }
}

// Serialize updates in the existing SQLite DO. KV reads can lag writes, so they
// cannot safely decide which delivery wins or whether a workspace still has Pro.
export async function recordPolar(store: SyncKvStorage, kv: KVNamespace, change: Change) {
  const alias = change.order && "order:" + change.order;
  const linked = alias && store.get<string>(alias);
  const key = change.subscription ? "sub:" + change.subscription : linked || "paid:" + change.order;
  const previous = store.get<State>(key);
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
  const refundedAt = refund && store.get<number>(refund);
  let state: State = refundedAt
    ? { at: refundedAt, status: "refunded" }
    : { at: change.at, status: change.status, until: change.until };
  // Subscription updates cannot outrank a refund. Only a distinct, newer
  // payment restores access. Keep payment time separate from lifecycle time.
  const paymentKey = "payment:" + key;
  let payment = store.get<{ at: number; order: string }>(paymentKey);
  if (change.order && change.status === "active" && !refundedAt && (!payment || change.at > payment.at)) {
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
  store.put(key, state);
  if (alias) store.put(alias, key);
  if (change.customer) store.put("customer:" + change.customer + ":" + key, key);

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
  // Serialize claims with the ledger update. A failed send is retryable even
  // when the order alias was already published. Expire abandoned claims.
  if (!alias || change.status !== "active" || refundedAt || !active(state) ||
      store.get("counted:" + alias)) return;
  const pending = "pending:" + alias;
  const now = Date.now();
  if ((store.get<number>(pending) ?? 0) > now) return;
  const claim = now + 30_000;
  store.put(pending, claim);
  return claim;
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
