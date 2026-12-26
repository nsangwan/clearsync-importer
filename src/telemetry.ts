import { createHmac } from "node:crypto";

export const OPS_INGEST_URL = "https://ops.pistacks.com/v1/ingest";
export const OPS_BEACON_URL = "https://ops.pistacks.com/v1/beacon";
export const CLEARSYNC_APP_SLUG = "clearsync-importer";
export const DEFAULT_SENTRY_DSN =
  "https://b3fd1dcd26cddf9f902c90889f5a3044@o4511750465650688.ingest.de.sentry.io/4512593907089488";

export const OPS_HEADERS = { "Content-Type": "application/json", "User-Agent": "clearsync-importer-worker/1.0" } as const;

const CRAWLER_UA_RE =
  /googlebot|bingbot|slurp|duckduckbot|baiduspider|yandexbot|claudebot|gptbot|oai-searchbot|perplexitybot|facebookexternalhit|twitterbot|linkedinbot/i;

const AUTOMATION_UA_RE = /bot|spider|crawl|preview|headless|lighthouse|playwright|puppeteer|selenium|phantomjs|webdriver|mcpclient|python|httpx|aiohttp|wget|curl|libwww|go-http-client|okhttp|axios|node-fetch|undici|postman|insomnia|httpie|monitor|uptime|probe|scanner|slack|discord|whatsapp|chatgpt-user|claude-user/i;

export function funnelIpHash(request: Request, env: Pick<Env, "OPS_EVAL_INGEST_TOKEN">): string | undefined {
  const ip = request.headers.get("CF-Connecting-IP")?.trim();
  const key = env.OPS_EVAL_INGEST_TOKEN;
  if (!ip || !key) return;
  return createHmac("sha256", key).update("clearsync:funnel:v1:" + ip).digest("hex").slice(0, 16);
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_RE = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/-]+=*/gi;
const SECRET_RE = /\b(sk|pk|polar|whsec|ghp|apify_api)_[A-Za-z0-9_-]{8,}\b/gi;
const IBAN_RE = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g;
const LONG_DIGITS_RE = /\b\d{7,}\b/g;

export function scrubTelemetryText(input: string | undefined, maxLen = 500): string {
  if (!input) return "";
  return input
    .replace(BEARER_RE, "$1 [REDACTED_TOKEN]")
    .replace(SECRET_RE, "[REDACTED_KEY]")
    .replace(EMAIL_RE, "[REDACTED_EMAIL]")
    .replace(IBAN_RE, "[REDACTED_IBAN]")
    .replace(LONG_DIGITS_RE, "[REDACTED_NUM]")
    .slice(0, maxLen);
}

export interface OpsTelemetryEvent {
  kind: "error" | "friction" | "funnel";
  route?: string;
  stage?: "email_capture" | "sample_run" | "real_run" | "own_data_success" | "mcp_call" | "upgrade_click" | "lead_intent";
  rule?: string;
  category?: "verifier_fail" | string;
  errorName?: string;
  message?: string;
  stack?: string;
  context?: string;
  referrer?: string;
  isBot?: boolean;
  ipHash?: string;
  toolName?: string;
  clientInfo?: { name: string };
}

export function buildSentryEnvelopeUrl(dsn = DEFAULT_SENTRY_DSN): string | null {
  try {
    const u = new URL(dsn);
    const publicKey = u.username;
    const projectId = u.pathname.replace(/^\/+|\/+$/g, "");
    if (!publicKey || !projectId) return null;
    return `${u.protocol}//${u.host}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(publicKey)}&sentry_version=7&sentry_client=pistack-worker%2F1.0`;
  } catch {
    return null;
  }
}

function parseV8StackFrames(stack: string | undefined): Array<{
  filename: string;
  function: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}> {
  if (!stack) return [];
  const frames: Array<{
    filename: string;
    function: string;
    lineno?: number;
    colno?: number;
    in_app: boolean;
  }> = [];
  for (const rawLine of stack.split("\n")) {
    const m = /^at\s+(?:(.+?)\s+\()?(.+?):(\d+):(\d+)\)?$/.exec(rawLine.trim());
    if (!m) continue;
    const lineno = Number.parseInt(m[3]!, 10);
    const colno = Number.parseInt(m[4]!, 10);
    const filename = m[2]!.trim();
    frames.push({
      filename,
      function: (m[1] || "<anonymous>").trim(),
      lineno: Number.isFinite(lineno) ? lineno : undefined,
      colno: Number.isFinite(colno) ? colno : undefined,
      in_app: !filename.includes("node_modules"),
    });
  }
  return frames.slice(0, 25).reverse();
}

function buildSentryEnvelopeBody(params: {
  dsn: string;
  app: string;
  kind: "error" | "friction";
  route: string;
  rule: string;
  category?: string;
  errorName?: string;
  message?: string;
  stack?: string;
  context?: string;
}): string {
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const nowIso = new Date().toISOString();
  const scrubbedMsg = scrubTelemetryText(
    params.message || (params.kind === "error" ? "Unhandled Worker error" : params.rule),
    400
  );
  const scrubbedContext = scrubTelemetryText(params.context, 400);

  const tags: Record<string, string> = {
    app: params.app,
    route: params.route,
    rule: params.rule,
    kind: params.kind,
  };
  if (params.category) {
    tags.category = params.category;
  }

  let eventItem: Record<string, unknown>;
  if (params.kind === "error") {
    const frames = parseV8StackFrames(params.stack);
    eventItem = {
      event_id: eventId,
      timestamp: nowIso,
      platform: "javascript",
      level: "error",
      environment: "production",
      server_name: params.app,
      logger: params.app,
      transaction: params.route,
      tags,
      exception: {
        values: [
          {
            type: params.errorName || "Error",
            value: scrubbedMsg || "Unhandled Worker exception",
            ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
          },
        ],
      },
      ...(scrubbedContext ? { extra: { context: scrubbedContext } } : {}),
    };
  } else {
    eventItem = {
      event_id: eventId,
      timestamp: nowIso,
      platform: "javascript",
      level: "warning",
      environment: "production",
      server_name: params.app,
      logger: params.app,
      transaction: params.route,
      fingerprint: [params.app, "friction", params.rule],
      tags,
      message: {
        formatted: `[${params.app}] ${params.rule}: ${scrubbedMsg}`,
      },
      ...(scrubbedContext ? { extra: { context: scrubbedContext } } : {}),
    };
  }

  const envelopeHeader = JSON.stringify({
    event_id: eventId,
    sent_at: nowIso,
    dsn: params.dsn,
  });
  const itemHeader = JSON.stringify({ type: "event" });
  return `${envelopeHeader}\n${itemHeader}\n${JSON.stringify(eventItem)}\n`;
}

export function shouldSkipTelemetryInLocalTests(request: Request): boolean {
  if (request.headers.get("X-PiStack-Internal") === "1" || request.headers.has("x-ops-telemetry-test")) return true;
  const host = new URL(request.url).hostname;
  return host !== "clearsync.pistacks.com" && host !== "clearsync.preps.in";
}

// Discovery clients can follow public checkout links without a buyer present.
export function isCheckoutNavigation(request: Request): boolean {
  const h = request.headers;
  const ua = h.get("User-Agent")?.trim();
  return request.method === "GET" &&
    h.get("Sec-Fetch-Site") === "same-origin" &&
    h.get("Sec-Fetch-User") === "?1" &&
    h.get("Sec-Fetch-Mode") === "navigate" &&
    h.get("Sec-Fetch-Dest") === "document" &&
    !!ua && /^Mozilla\/5\.0\b/i.test(ua) && !CRAWLER_UA_RE.test(ua) &&
    !AUTOMATION_UA_RE.test(ua) &&
    !["Purpose", "Sec-Purpose", "X-Purpose", "X-Moz"].some(
      name => /prefetch|prerender/i.test(h.get(name) ?? "")
    ) &&
    !/(?:^|;\s*)__Host-clearsync-upgrade=1(?:;|$)/.test(h.get("Cookie") ?? "") &&
    !shouldSkipTelemetryInLocalTests(request);
}

export async function sendPolarPayment(order: string, totalAmountCents: number, plan: "pro" | "starter" | "clean-pack"): Promise<boolean> {
  // Order IDs double as bearer credentials. Never send them to Ops.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(order));
  const key = btoa(String.fromCharCode(...new Uint8Array(digest)));
  const response = await fetch(OPS_INGEST_URL, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    headers: { ...OPS_HEADERS, "Idempotency-Key": "polar:checkout_paid:" + key },
    body: JSON.stringify({
      app: CLEARSYNC_APP_SLUG, kind: "funnel", stage: "checkout_paid",
      order_id: key, totalAmountCents,
      route: "/api/webhooks/polar", context: "polar:" + plan, isBot: false,
    }),
  });
  return response.ok;
}

// Same-origin requests may carry a Polar checkout reference in the query.
function referrerOrigin(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function emitOpsTelemetry(
  request: Request,
  ctx: ExecutionContext | undefined,
  event: OpsTelemetryEvent
): Promise<boolean> | undefined {
  if (shouldSkipTelemetryInLocalTests(request)) {
    return;
  }

  let pathname = "/";
  try {
    pathname = new URL(request.url).pathname || "/";
  } catch {
    pathname = "/";
  }

  const route = event.route ?? pathname;
  const ua = request.headers.get("user-agent") || "";
  const isCrawler = CRAWLER_UA_RE.test(ua) || (event.stage !== "mcp_call" && AUTOMATION_UA_RE.test(ua));

  const payload = {
    app: CLEARSYNC_APP_SLUG,
    kind: event.kind,
    route,
    stage: event.stage,
    ipHash: event.ipHash,
    toolName: event.toolName,
    clientInfo: event.clientInfo,
    rule: event.rule,
    category: event.category,
    errorName: event.errorName,
    message: event.message,
    stack: event.stack,
    context: event.context,
    referrer: referrerOrigin(event.referrer ?? request.headers.get("referer")),
    isBot: typeof event.isBot === "boolean" ? event.isBot : isCrawler,
  };

  const endpoint = event.stage === "email_capture" ? "https://ops.pistacks.com/v1/event" : OPS_INGEST_URL;
  const opsPromise = fetch(endpoint, {
    method: "POST",
    headers: OPS_HEADERS,
    body: JSON.stringify(payload),
  })
    .then(response => {
      if (event.stage === "mcp_call" || event.stage === "upgrade_click") {
        console.info({ stage: event.stage, toolName: event.toolName, client: event.clientInfo?.name, opsStatus: response.status });
      }
      return response.ok;
    })
    .catch(() => false);

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(opsPromise);
  }

  if (event.kind === "error" || event.kind === "friction") {
    const sentryUrl = buildSentryEnvelopeUrl(DEFAULT_SENTRY_DSN);
    if (sentryUrl) {
      const ruleTag =
        event.rule ||
        (event.kind === "error" ? event.errorName || "unhandled_error" : event.category || "verifier_fail");
      const envelope = buildSentryEnvelopeBody({
        dsn: DEFAULT_SENTRY_DSN,
        app: CLEARSYNC_APP_SLUG,
        kind: event.kind,
        route,
        rule: ruleTag,
        category: event.category,
        errorName: event.errorName,
        message: event.message,
        stack: event.stack,
        context: event.context,
      });
      const sentryPromise = fetch(sentryUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-sentry-envelope" },
        body: envelope,
      })
        .then(() => undefined)
        .catch(() => undefined);

      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(sentryPromise);
      }
    }
  }
  return opsPromise;
}

export function reportUnhandledWorkerError(
  request: Request,
  ctx: ExecutionContext | undefined,
  err: unknown,
  contextNote?: string
): void {
  const errorName = err instanceof Error ? err.name || "Error" : "UnhandledException";
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack || "" : "";

  emitOpsTelemetry(request, ctx, {
    kind: "error",
    rule: `unhandled:${errorName}`,
    errorName,
    message,
    stack,
    context: contextNote,
  });
}
