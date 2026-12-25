import { createHash } from "node:crypto";
import { CLEARSYNC_APP_SLUG, funnelIpHash, emitOpsTelemetry } from "./telemetry";
import { CLEARSYNC_BASE_URL, CLEARSYNC_POLAR_CHECKOUT_URL } from "./ui/marketplace";

export const BILLING_CURRENCIES = ["USD", "EUR", "GBP", "CAD"] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

const INTENT_TIERS = new Set(["pro", "business", "team", "enterprise"]);
const LEAD_PLANS = new Set(["pro", "business", "team", "enterprise", "b2b_invoice"]);
const CURRENCY_SET = new Set<string>(BILLING_CURRENCIES);
const SOURCE_RE = /^[a-zA-Z0-9._:/-]{1,64}$/;
const SINGLE_LINE_RE = /^[^\p{Cc}\p{Zl}\p{Zp}]+$/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NOTES_RE = /^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/;

const MAX_INTENT_BYTES = 4 * 1024;
const MAX_LEAD_BYTES = 16 * 1024;

const BASE_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, X-Workspace-Id, Authorization, X-API-Key, Mcp-Session-Id, X-Webhook-Secret",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface SendEmailBinding {
  send(message: {
    from: string;
    to: string;
    replyTo?: string;
    subject: string;
    text: string;
  }): Promise<void>;
}

export type ConversionBindings = Omit<Env, "INTAKE_EMAIL" | "INTAKE_LIMIT" | "INTENT_LIMIT"> & {
  INTAKE_EMAIL?: SendEmailBinding;
  INTAKE_LIMIT?: RateLimitBinding;
  INTENT_LIMIT?: RateLimitBinding;
  INTAKE_TO_EMAIL?: string;
  POLAR_CHECKOUT_CLEAN_PACK_URL?: string;
  POLAR_CHECKOUT_STARTER_URL?: string;
  POLAR_CHECKOUT_PRO_URL?: string;
  POLAR_CHECKOUT_BUSINESS_URL?: string;
  POLAR_CHECKOUT_URL?: string;
};

export interface CheckoutConfigResponse {
  checkout: {
    "clean-pack"?: string | null;
    starter?: string | null;
    pro: string | null;
    business: string | null;
  };
  currencies: BillingCurrency[];
}

export function validatePolarCheckoutUrl(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname !== "buy.polar.sh" ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      parsed.pathname.length <= 1
    ) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function resolveCheckoutConfig(env: ConversionBindings): CheckoutConfigResponse {
  const proOverride = env.POLAR_CHECKOUT_PRO_URL ?? env.POLAR_CHECKOUT_URL;
  const pro =
    proOverride !== undefined
      ? validatePolarCheckoutUrl(proOverride)
      : validatePolarCheckoutUrl(CLEARSYNC_POLAR_CHECKOUT_URL);
  const business =
    env.POLAR_CHECKOUT_BUSINESS_URL !== undefined
      ? validatePolarCheckoutUrl(env.POLAR_CHECKOUT_BUSINESS_URL)
      : null;

  return {
    checkout: { pro, business,
      "clean-pack": validatePolarCheckoutUrl(env.POLAR_CHECKOUT_CLEAN_PACK_URL),
      starter: validatePolarCheckoutUrl(env.POLAR_CHECKOUT_STARTER_URL),
    },
    currencies: [...BILLING_CURRENCIES],
  };
}

export function resolvePolarUpgradeUrl(
  env?: ConversionBindings,
  origin = CLEARSYNC_BASE_URL
): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const resolved = env
    ? resolveCheckoutConfig(env).checkout.pro
    : validatePolarCheckoutUrl(CLEARSYNC_POLAR_CHECKOUT_URL);
  return resolved ? `${cleanOrigin}/checkout/pro` : `${cleanOrigin}/pricing`;
}

function respondJson(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: BASE_HEADERS });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Bound request stream even when Content-Length is missing or spoofed.
export async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return null;
  }
  let buffer = new Uint8Array(Math.min(maxBytes, 8192));
  let offset = 0;
  const reader = request.body?.getReader();
  if (reader) {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > maxBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      if (offset + value.length > buffer.length) {
        const next = new Uint8Array(Math.min(maxBytes, Math.max(buffer.length * 2, offset + value.length)));
        next.set(buffer);
        buffer = next;
      }
      buffer.set(value, offset);
      offset += value.length;
    }
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
    buffer.subarray(0, offset)
  );
}

function rateLimitKey(request: Request, env: ConversionBindings): string {
  const ip = request.headers.get("CF-Connecting-IP")?.trim() || "unknown";
  return funnelIpHash(request, env) ?? createHash("sha256").update(ip).digest("hex");
}

export function handleConfigGet(env: ConversionBindings): Response {
  const { checkout, currencies } = resolveCheckoutConfig(env);
  return respondJson({
    checkout: {
      ...(checkout["clean-pack"] && { "clean-pack": CLEARSYNC_BASE_URL + "/checkout/clean-pack" }),
      ...(checkout.starter && { starter: CLEARSYNC_BASE_URL + "/checkout/starter" }),
      pro: checkout.pro && CLEARSYNC_BASE_URL + "/checkout/pro",
      business: checkout.business && CLEARSYNC_BASE_URL + "/checkout/business",
    },
    currencies,
  }, 200);
}

export async function handleIntentPost(
  request: Request,
  env: ConversionBindings
): Promise<Response> {
  if (request.method !== "POST") {
    return respondJson({ error: "Use POST to record upgrade intent." }, 405);
  }
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return respondJson({ error: "Send a JSON request." }, 415);
  }

  const limiter = env.INTENT_LIMIT ?? env.INTAKE_LIMIT;
  if (!limiter) {
    return respondJson({ error: "Intent tracking is temporarily unavailable." }, 503);
  }
  const { success } = await limiter.limit({ key: `intent:${rateLimitKey(request, env)}` });
  if (!success) {
    return respondJson({ error: "Too many requests. Wait one minute before retrying." }, 429);
  }

  let input: unknown;
  try {
    const raw = await readBoundedBody(request, MAX_INTENT_BYTES);
    if (raw === null) {
      return respondJson({ error: "Request body exceeds 4 KB limit." }, 413);
    }
    input = JSON.parse(raw);
  } catch {
    return respondJson({ error: "Send valid JSON." }, 400);
  }

  if (!isPlainObject(input)) {
    return respondJson({ error: "Send a JSON object payload." }, 422);
  }

  const allowedKeys = new Set(["action", "tier", "source", "currency"]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      return respondJson({ error: `Unsupported field: ${key}.` }, 422);
    }
  }

  if (input.action !== "upgrade_click") {
    return respondJson({ error: 'Field "action" must be "upgrade_click".' }, 422);
  }

  if (input.tier !== undefined) {
    if (typeof input.tier !== "string" || !INTENT_TIERS.has(input.tier.trim().toLowerCase())) {
      return respondJson({ error: "Invalid plan tier." }, 422);
    }
  }

  if (input.source !== undefined) {
    if (typeof input.source !== "string" || !SOURCE_RE.test(input.source.trim())) {
      return respondJson({ error: "Invalid source identifier." }, 422);
    }
  }

  if (input.currency !== undefined) {
    if (typeof input.currency !== "string" || !CURRENCY_SET.has(input.currency.trim().toUpperCase())) {
      return respondJson({ error: "Currency must be USD, EUR, GBP, or CAD." }, 422);
    }
  }

  // Cached workbenches may still send beacons. Only the checkout redirect
  // can establish a user-activated navigation and set the dedup cookie.
  return respondJson({ ok: true, recorded: false });
}

export async function handleLeadPost(
  request: Request,
  env: ConversionBindings,
  ctx: ExecutionContext
): Promise<Response> {
  if (request.method !== "POST") {
    return respondJson({ error: "Use POST to submit an invoice request." }, 405);
  }
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return respondJson({ error: "Send a JSON request." }, 415);
  }

  if (!env.INTAKE_LIMIT) {
    return respondJson(
      { error: "Invoice requests are temporarily unavailable. Email nitin@pistacks.com directly." },
      503
    );
  }
  const { success } = await env.INTAKE_LIMIT.limit({ key: `lead:${rateLimitKey(request, env)}` });
  if (!success) {
    return respondJson(
      { error: "Too many requests. Wait one minute or email nitin@pistacks.com." },
      429
    );
  }

  let input: unknown;
  try {
    const raw = await readBoundedBody(request, MAX_LEAD_BYTES);
    if (raw === null) {
      return respondJson({ error: "Shorten your request to 16 KB or less." }, 413);
    }
    input = JSON.parse(raw);
  } catch {
    return respondJson({ error: "Send valid JSON." }, 400);
  }

  if (!isPlainObject(input)) {
    return respondJson({ error: "Send a JSON object payload." }, 422);
  }

  // Hidden honeypot check: silently accept without sending email or emitting lead_intent.
  const honeypot =
    (typeof input.website === "string" && input.website.trim().length > 0) ||
    (typeof input.hp === "string" && input.hp.trim().length > 0);
  if (honeypot) {
    return respondJson(
      {
        ok: true,
        delivered: false,
        nextSteps: "Request received. Watch your inbox for a reply from the ClearSync team.",
      },
      200
    );
  }

  const allowedKeys = new Set(["email", "company", "plan", "tier", "currency", "notes", "website", "hp", "source"]);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      return respondJson({ error: `Unsupported field: ${key}.` }, 422);
    }
  }

  if (
    typeof input.email !== "string" ||
    !SINGLE_LINE_RE.test(input.email) ||
    input.email.trim().length > 254 ||
    !EMAIL_RE.test(input.email.trim())
  ) {
    return respondJson({ error: "Enter a valid work email address." }, 422);
  }
  const email = input.email.trim();

  if (
    typeof input.company !== "string" ||
    !SINGLE_LINE_RE.test(input.company) ||
    input.company.trim().length < 1 ||
    input.company.trim().length > 120
  ) {
    return respondJson({ error: "Enter a company name (up to 120 characters)." }, 422);
  }
  const company = input.company.trim();

  const rawPlan = input.plan ?? input.tier ?? "pro";
  if (typeof rawPlan !== "string" || !LEAD_PLANS.has(rawPlan.trim().toLowerCase())) {
    return respondJson(
      { error: "Select a valid plan (pro, business, team, enterprise, or b2b_invoice)." },
      422
    );
  }
  const plan = rawPlan.trim().toLowerCase();

  const rawCurrency = input.currency ?? "USD";
  if (typeof rawCurrency !== "string" || !CURRENCY_SET.has(rawCurrency.trim().toUpperCase())) {
    return respondJson({ error: "Select a billing currency: USD, EUR, GBP, or CAD." }, 422);
  }
  const currency = rawCurrency.trim().toUpperCase() as BillingCurrency;

  let notes = "";
  if (input.notes !== undefined) {
    if (
      typeof input.notes !== "string" ||
      input.notes.length > 1000 ||
      !NOTES_RE.test(input.notes)
    ) {
      return respondJson({ error: "Keep invoice notes to 1,000 characters or fewer." }, 422);
    }
    notes = input.notes.trim();
  }

  let source: string | undefined;
  if (input.source !== undefined) {
    if (typeof input.source !== "string" || !SOURCE_RE.test(input.source.trim())) {
      return respondJson({ error: "Invalid source identifier." }, 422);
    }
    source = input.source.trim();
  }

  const digest = createHash("sha256")
    .update(JSON.stringify([email, company, plan, currency, notes]))
    .digest("hex");
  const referenceId = "ref_" + digest.slice(0, 24);

  const planLabels: Record<string, string> = {
    pro: "ClearSync Pro ($39/mo)",
    business: "ClearSync Business (5M rows/mo)",
    team: "ClearSync Team",
    enterprise: "ClearSync Enterprise",
    b2b_invoice: "ClearSync Wise B2B Invoice",
  };
  const planLabel = planLabels[plan] ?? plan;
  const subject = `ClearSync ${planLabel} Wise B2B invoice request (${referenceId})`;
  const text = [
    subject,
    `Company: ${company}`,
    `Reply to: ${email}`,
    `Plan: ${planLabel}`,
    `Invoice currency (Wise B2B): ${currency}`,
    ...(source ? [`Source: ${source}`] : []),
    "",
    notes,
  ]
    .join("\r\n")
    .trimEnd();

  const query = new URLSearchParams({ subject, body: text })
    .toString()
    .replaceAll("+", "%20");
  const mailtoHref = "mailto:nitin@pistacks.com?" + query;

  let delivered = false;
  if (request.headers.get("X-PiStack-Internal") !== "1") {
    if (env.INTAKE_EMAIL) {
      try {
        await env.INTAKE_EMAIL.send({
          from: "intake@pistacks.com",
          to: env.INTAKE_TO_EMAIL || "nitin.sngwn@gmail.com",
          replyTo: email,
          subject,
          text,
        });
        delivered = true;
      } catch {
        delivered = false;
      }
    }

    if (delivered) {
      emitOpsTelemetry(request, ctx, {
        kind: "funnel", ipHash: funnelIpHash(request, env),
        route: "/api/v1/lead",
        stage: "lead_intent",
        context: [plan, currency, source].filter(Boolean).join(":"),
      });
    } else {
      emitOpsTelemetry(request, ctx, {
        kind: "error",
        route: "/api/v1/lead",
        rule: "lead_email_delivery_failed",
        errorName: "LeadEmailDeliveryError",
        message: `ClearSync lead email delivery failed (${referenceId})`,
        context: `${plan}:${currency}`,
        isBot: false,
      });
    }
  }

  const nextSteps = delivered
    ? `Invoice request sent (${referenceId}). Watch your inbox for a ${currency} Wise invoice from nitin@pistacks.com within 1 business day.`
    : `Delivery could not be confirmed (${referenceId}). Use the prepared email link to send your request to nitin@pistacks.com.`;

  return respondJson(
    {
      ok: true,
      referenceId,
      delivered,
      mailtoHref,
      nextSteps,
    },
    200
  );
}

export async function handleAuditRequest(request: Request, env: ConversionBindings, ctx: ExecutionContext) {
  if (request.method !== "POST") return respondJson({ error: "Use POST." }, 405);
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/json") {
    return respondJson({ error: "Send JSON." }, 415);
  }
  if (!env.INTAKE_LIMIT || !env.INTAKE_EMAIL) return respondJson({ delivered: false }, 503);
  if (!(await env.INTAKE_LIMIT.limit({ key: "audit:" + rateLimitKey(request, env) })).success) {
    return respondJson({ delivered: false }, 429);
  }
  const input = await readBoundedBody(request, MAX_INTENT_BYTES)
    .then(raw => raw && JSON.parse(raw)).catch(() => null);
  const counts = ["totalInputRows", "createCount", "updateCount", "unchangedCount", "archiveMissingCount", "quarantinedErrorCount"];
  if (!isPlainObject(input) || typeof input.email !== "string" || input.email.length > 254 ||
      !SINGLE_LINE_RE.test(input.email) || !EMAIL_RE.test(input.email) ||
      counts.some(key => typeof input[key] !== "number" || !Number.isSafeInteger(input[key]) || input[key] < 0)) {
    return respondJson({ error: "Invalid audit request." }, 422);
  }
  if (request.headers.get("X-PiStack-Internal") === "1") return respondJson({ delivered: false });
  try {
    await env.INTAKE_EMAIL.send({
      from: "intake@pistacks.com",
      to: env.INTAKE_TO_EMAIL || "nitin.sngwn@gmail.com",
      replyTo: input.email,
      subject: "ClearSync import audit request",
      text: [
        "Reply to " + input.email + " with this import audit summary.",
        "",
        "Rows reviewed: " + input.totalInputRows,
        "To create: " + input.createCount,
        "To update: " + input.updateCount,
        "Unchanged: " + input.unchangedCount,
        "Missing from feed: " + input.archiveMissingCount,
        "Quarantined: " + input.quarantinedErrorCount,
      ].join("\r\n"),
    });
  } catch {
    return respondJson({ delivered: false }, 503);
  }
  emitOpsTelemetry(request, ctx, {
    kind: "funnel", ipHash: funnelIpHash(request, env), stage: "email_capture", route: "/", context: "import_audit", referrer: "",
  });
  return respondJson({ delivered: true });
}

export async function handlePriceFeedback(request: Request, env: ConversionBindings): Promise<Response> {
  if (request.method !== "POST") return respondJson({ error: "Use POST." }, 405);
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type") ?? "")) {
    return respondJson({ error: "Send JSON." }, 415);
  }
  let input: unknown;
  try {
    const raw = await readBoundedBody(request, MAX_INTENT_BYTES);
    if (raw === null) return respondJson({ error: "Feedback too long." }, 413);
    input = JSON.parse(raw);
  } catch {
    return respondJson({ error: "Invalid JSON." }, 400);
  }
  if (!isPlainObject(input)) return respondJson({ error: "Expected an object." }, 400);
  if (input.reason !== undefined) {
    if (typeof input.reason !== "string" || !["Too expensive", "Need one-time pack", "Missing format"].includes(input.reason)) {
      return respondJson({ error: "Choose a checkout reason." }, 422);
    }
    input = { email: "anonymous@example.invalid", plan: "checkout-canceled", note: input.reason };
  }
  if (!isPlainObject(input)) return respondJson({ error: "Expected an object." }, 400);
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[a-z0-9!#$%&'*+/=?^_\x60{|}~.-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)
      || email.startsWith(".") || email.includes("..") || email.includes(".@")) {
    return respondJson({ error: "Enter a valid email address." }, 422);
  }
  const { note = "", targetPrice = "", plan = "pro" } = input;
  if (typeof note !== "string" || note.length > 1000 || typeof targetPrice !== "string" ||
      targetPrice.length > 120 || typeof plan !== "string" || plan.length > 120) {
    return respondJson({ error: "Check your price and note." }, 422);
  }
  try {
    const limit = await env.INTAKE_LIMIT?.limit({ key: "price:" + rateLimitKey(request, env) });
    if (limit && !limit.success) return respondJson({ error: "Please try again in a minute." }, 429);
    const response = await fetch("https://ops.pistacks.com/v1/evals/price-feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-PiStack-Internal": "1",
        ...(env.OPS_EVAL_INGEST_TOKEN && { Authorization: "Bearer " + env.OPS_EVAL_INGEST_TOKEN }) },
      redirect: "error",
      body: JSON.stringify({
        app: CLEARSYNC_APP_SLUG, email, targetPrice, note, plan, timestamp: new Date().toISOString(),
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) return respondJson({ ok: true });
  } catch {
    // Keep upstream failure details private.
  }
  return respondJson({ error: "Could not send feedback. Please try again." }, 502);
}
