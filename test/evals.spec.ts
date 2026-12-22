import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/index";

const origin = "https://clearsync.pistacks.com";
const price = "/api/price-feedback";
const run = "/api/v1/run-pipeline";
const ops = "https://ops.pistacks.com/v1/evals/";
const rows = [{ SKU: "A12", Title: "Hat", Price: "23" }];
const mcp = (args: object) => ({
  jsonrpc: "2.0", id: 1, method: "tools/call",
  params: { name: "normalize_supplier_catalog_csv", arguments: args },
});

async function post(path: string, body: object, headers = {}, host = origin) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(host + path, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  }), env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

afterEach(() => { vi.restoreAllMocks(); });

it("validates feedback locally and forwards only the feedback contract without upgrade intent", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 202 }));
  for (const email of ["", "bad", "x..y@example.org", 123]) {
    expect((await post(price, { email })).status).toBe(422);
  }
  expect(spy).not.toHaveBeenCalled();
  const fields = { email: "a@example.org", targetPrice: "$12", note: "$12 per month", plan: "pro" };
  expect((await post(price, { ...fields, app: "spoof" })).status).toBe(200);
  expect(spy).toHaveBeenCalledTimes(1);
  const [url, init] = spy.mock.calls[0];
  expect(url).toBe(ops + "price-feedback");
  expect(new Headers(init?.headers).get("X-PiStack-Internal")).toBe("1");
  expect(JSON.parse(String(init?.body))).toEqual({ ...fields, app: "clearsync-importer", timestamp: expect.any(String) });
});

it("reports feedback transport failure without claiming success", async () => {
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  expect((await post(price, { email: "a@example.org" })).status).toBe(502);
});

it.each([run, "/mcp"])("captures scrubbed bounded real inputs and outputs on %s", async path => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const input = { rows: Array.from({ length: 100 }, (_, i) => ({
    SKU: "A" + i, Title: "Hat 4111-1111-1111-1111 Bearer private123 " + "帽".repeat(450),
    api_key: "sensitive", CVV: "hidden", password: "secretvalue", Price: "23",
  })) };
  expect((await post(path, path === run ? input : mcp(input))).status).toBe(200);
  const calls = spy.mock.calls.filter(([url]) => url === ops + "real-runs");
  expect(calls).toHaveLength(1);
  const init = calls[0][1];
  expect(new Headers(init?.headers).get("X-PiStack-Internal")).toBe("1");
  const raw = String(init?.body);

  const data = JSON.parse(raw);
  expect(data).toMatchObject({ app: "clearsync-importer", route: path, isSample: false, isInternal: false,
    runId: expect.any(String), durationMs: expect.any(Number), ts: expect.any(String) });
  for (const payload of [data.inputPayload, data.outputPayload]) {
    expect(JSON.stringify(payload.rows)).not.toMatch(/4111|private123|sensitive|hidden|secretvalue/);
    expect(JSON.stringify(payload.rows[0])).toContain("A0");
    expect(new TextEncoder().encode(JSON.stringify(payload)).length).toBeLessThan(65536);
  }
});

it("excludes explicit samples, built-in data, internal requests and QA traffic", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
  const preset = { rows: [{ ...rows[0], Item_SKU: "AN 00101 NVY S", EAN_Barcode: "4006381100014" }] };
  for (const path of [run, "/mcp"]) {
    const send = (args: object, headers = {}, host = origin) => post(path, path === run ? args : mcp(args), headers, host);
    await send({ rows, isSample: true });
    await send({ rows, stage: "sample_run" });
    await send(preset);
    await send({ rows }, { "X-PiStack-Internal": "1" });
    await send({ rows }, { Referer: origin + "/?internal=1" });
    await send({ rows }, { "User-Agent": "QA-probe" });
    await send({ rows }, {}, "http://localhost:5101");
    await post(path + "?qa=1", path === run ? { rows } : mcp({ rows }));
  }
  expect(spy.mock.calls.some(([url]) => url === ops + "real-runs")).toBe(false);
});

it("swallows failed background delivery", async () => {
  const spy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  expect((await post(run, { rows })).status).toBe(200);
  expect(spy).toHaveBeenCalledWith(ops + "real-runs", expect.anything());
});

it("returns the import before delivery and captures quarantines without raw error values", async () => {
  const pending = Promise.withResolvers<Response>();
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
    url === ops + "real-runs" ? pending.promise : new Response());
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request<unknown, IncomingRequestCfProperties>(origin + run, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ csv: "SKU,Title,Price\n,Hat,12" }),
  }), env, ctx);
  expect(response.status).toBe(200);
  pending.resolve(new Response(null, { status: 503 }));
  await waitOnExecutionContext(ctx);
  const call = spy.mock.calls.find(([url]) => url === ops + "real-runs");
  expect(JSON.parse(String(call?.[1]?.body)).errors).toEqual([{ row: expect.any(Number), code: expect.any(String) }]);
});
