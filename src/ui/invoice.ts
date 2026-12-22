import { feedbackStyles, priceFeedback, privacyNotice } from "./feedback";
export function businessInvoice(request: Request, headers: Record<string, string>) {
  const accept = request.headers.get("Accept") ?? "";
  const json = /(?:^|,)\s*application\/json\s*(?:[;,]|$)/i.test(accept);
  const html = !json && (/\btext\/html\b/i.test(accept) || !new URL(request.url).pathname.startsWith("/api/"));
  const subject = encodeURIComponent("ClearSync Business Wise B2B invoice");
  const body = encodeURIComponent("Please send a Wise invoice for ClearSync Business.\r\nCompany name: \r\nPreferred currency: ");
  const content = html ? `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Business billing · ClearSync</title><link rel="icon" href="data:,">
<style>
body { margin:0; background:#f6f8fc; color:#0f172a; font:1rem/1.55 system-ui,sans-serif }
main { max-width:30rem; margin:12vh auto; padding:0 1rem }
section { background:white; border:1px solid #dde3ed; border-radius:16px; padding:clamp(1.25rem,5vw,2.25rem); margin-top:1.5rem }
h1 { font-size:clamp(1.6rem,5vw,2rem); line-height:1.2; letter-spacing:-.03em; margin:0 }
p { color:#46546b; margin:1rem 0 1.5rem }
a { color:#0f52ba; text-underline-offset:3px }
a:focus-visible { outline:3px solid #0f52ba; outline-offset:4px }
.cta { display:block; background:#0f52ba; color:white; padding:.8rem; text-align:center; border-radius:9px; text-decoration:none; font-weight:600 }
.cta:hover { background:#103f8b }
small { display:block; text-align:center; margin-top:.75rem; color:#46546b }
${feedbackStyles}
.btn { font:inherit; background:white; color:#0f52ba; border:1px solid #94a3b8; border-radius:9px; padding:.55rem .9rem; cursor:pointer }
.price-feedback { justify-items:center; margin-top:14px }
</style></head><body><main>
<a href="/pricing">← Back to pricing</a>
<section><h1>ClearSync Business</h1>
<p>Pay by bank transfer through Wise. Email your company name and preferred currency (USD, EUR, GBP or CAD) to receive an invoice within one business day.</p>
<a class="cta" href="mailto:nitin@pistacks.com?subject=${subject}&amp;body=${body}">Request a Wise B2B invoice</a>
${priceFeedback("business")}
<small>Opens an email to nitin@pistacks.com</small>
</section><footer><small>${privacyNotice}</small></footer></main></body></html>` : JSON.stringify({
    error: "Business card checkout is unavailable. Request a Wise invoice.",
    invoiceEndpoint: "/api/v1/lead",
  });
  return new Response(request.method === "HEAD" ? null : content, {
    status: html ? 200 : 503,
    headers: { ...headers, Vary: "Accept", "Content-Type": (html ? "text/html" : "application/json") + "; charset=utf-8" },
  });
}
