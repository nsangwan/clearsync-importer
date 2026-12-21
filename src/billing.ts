export const POLAR_PRODUCT = "b479eac0-8db7-4b0d-852c-3d135ced6427";
const organization_id = "2ac2e0b7-0186-4cc8-bf1c-108d1e3171ab";
const benefit_id = "c0cbc815-623e-4088-95a0-182cfb268f76";
const encoder = new TextEncoder();

function decode(value: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    return Uint8Array.from(atob(value), c => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

export async function verifyBillingSignature(headers: Headers, raw: string, secret: string) {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const standard = headers.get("webhook-signature");
  const keys = [encoder.encode(secret)];
  let message = raw;
  let signatures: string[];

  if (standard || id || timestamp) {
    if (!id || id.length > 256 || !timestamp || !standard || standard.length > 1024 || !/^\d+$/.test(timestamp) ||
        Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
    message = `${id}.${timestamp}.${raw}`;
    signatures = standard.split(/\s+/).filter(s => s.startsWith("v1,")).map(s => s.slice(3));
    if (secret.startsWith("whsec_")) {
      const decoded = decode(secret.slice(6));
      if (decoded?.length) keys.push(decoded);
    }
  } else {
    const direct = headers.get("x-webhook-signature") || headers.get("x-polar-signature") ||
      headers.get("x-billing-signature") || headers.get("x-hub-signature-256") || headers.get("x-signature");
    if (!direct) {
      const provided = headers.get("x-webhook-secret");
      if (!provided) return false;
      const digest = (s: string) => crypto.subtle.digest("SHA-256", encoder.encode(s));
      return crypto.subtle.timingSafeEqual(await digest(provided), await digest(secret));
    }
    signatures = [direct.replace(/^sha256=/i, "")];
  }

  const data = encoder.encode(message);
  let valid = false;
  for (const bytes of keys) {
    const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    for (const signature of signatures) {
      const mac = !standard && /^[a-f0-9]{64}$/i.test(signature)
        ? Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16))
        : decode(signature);
      // Check every candidate regardless of which key or signature matched.
      if (mac?.length === 32 && await crypto.subtle.verify("HMAC", key, mac, data)) valid = true;
    }
  }
  return valid;
}

export async function validatePolarLicense(key: string): Promise<{ customer: string; expires?: number } | "invalid" | "unavailable"> {
  try {
    const response = await fetch("https://api.polar.sh/v1/customer-portal/license-keys/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, organization_id, benefit_id }),
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return [400, 403, 404, 422].includes(response.status) ? "invalid" : "unavailable";
    const license = await response.json<{
      customer_id?: string; status: string; organization_id: string; benefit_id: string; expires_at?: string | null;
    }>();
    return typeof license.customer_id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(license.customer_id) &&
      license.status === "granted" && license.organization_id === organization_id &&
      license.benefit_id === benefit_id && (license.expires_at == null || Date.parse(license.expires_at) > Date.now())
      ? { customer: license.customer_id, expires: license.expires_at ? Date.parse(license.expires_at) : undefined } : "invalid";
  } catch {
    return "unavailable";
  }
}
