import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBuy } from "../src/buy.js";
import { CURRENCIES } from "../src/currencies.js";
import { checkBeforePay } from "../src/vet402.js";
import { cfg } from "./fakes.js";
import { memoryStore } from "./memory.js";

delete process.env.VET402_API_KEY;

const USDT = CURRENCIES.USDT.address;
const PAY_TO = "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B" as const;
const TX = `0x${"ab".repeat(32)}`;
const RESOURCE_ID = "1888bce2f285".padEnd(64, "0");

let decision = "ALLOW";
const vetCalls: { url: string; auth?: string }[] = [];
let signed = 0;

function paid(req: IncomingMessage): boolean {
  return !!(req.headers["x-payment"] || req.headers["payment-signature"]);
}

function send402(res: ServerResponse) {
  const body = {
    x402Version: 1,
    accepts: [{
      scheme: "exact",
      network: "celo",
      asset: USDT,
      maxAmountRequired: "10000",
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
      extra: { name: "Tether USD", version: "1" },
    }],
  };
  res.writeHead(402, { "content-type": "application/json", date: new Date().toUTCString() });
  res.end(JSON.stringify(body));
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const u = req.url ?? "";
  if (u.startsWith("/api/v1/")) {
    vetCalls.push({ url: u, auth: req.headers.authorization });
    if (u.startsWith("/api/v1/resolve")) {
      const q = new URL(u, "http://x").searchParams.get("q") ?? "";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          q.includes("/v1/browser/sessions")
            ? { resource: { resource_id: RESOURCE_ID } }
            : { endpoints: [{ canonical_url: q, method: "GET", resource_id: RESOURCE_ID }] },
        ),
      );
      return;
    }
    if (decision === "DOWN") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ recommendation: decision }));
    return;
  }
  if (u === "/v1/browser/sessions") {
    if (!paid(req)) {
      send402(res);
      return;
    }
    signed++;
    res.writeHead(200, {
      "content-type": "application/json",
      "x-payment-response": Buffer.from(JSON.stringify({ transaction: TX })).toString("base64"),
    });
    res.end(JSON.stringify({
      browser: {
        sessionId: "s1",
        accessToken: "tok",
        status: "ready",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        statusUrl: "http://127.0.0.1/status",
        commandUrl: "http://127.0.0.1/cmd",
      },
    }));
    return;
  }
  if (u === "/cencori/v1/chat/completions") {
    if (!paid(req)) {
      send402(res);
      return;
    }
    signed++;
    res.writeHead(200, {
      "content-type": "application/json",
      "x-payment-response": Buffer.from(JSON.stringify({ transaction: TX })).toString("base64"),
    });
    res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
    return;
  }
  res.writeHead(404);
  res.end();
});

let base = "";
let browserUrl = "";
let buy: ReturnType<typeof createBuy>;

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browserUrl = `${base}/v1/browser/sessions`;
  process.env.VET402_API = `${base}/api/v1`;
  process.env.BUY_GATEWAY_URL = base;
  const store = await memoryStore();
  buy = createBuy({ ...cfg, buyGateway: base }, store);
});

afterAll(() => server.close());

const rent = () => buy.rentBrowser(1);

describe.sequential("optional vet402 gate on buy (x402) before the agent wallet signs", () => {
  it("without VET402_API_KEY, vet402 is never asked and the call is paid as before", async () => {
    delete process.env.VET402_API_KEY;
    const before = signed;
    vetCalls.length = 0;
    await rent();
    expect(signed).toBe(before + 1);
    expect(vetCalls.length).toBe(0);
  });

  it("vet402 BLOCK stops the call before anything is signed", async () => {
    process.env.VET402_API = `${base}/api/v1`;
    process.env.VET402_API_KEY = "test-key";
    decision = "BLOCK";
    const before = signed;
    vetCalls.length = 0;
    await expect(rent()).rejects.toThrow(/vet402 BLOCK/);
    expect(signed).toBe(before);
    expect(vetCalls.some((c) => c.url === `/api/v1/resolve?method=POST&q=${encodeURIComponent(browserUrl)}` && !c.auth)).toBe(true);
  });

  it("vet402 ALLOW lets the call through, asked with the key, for this URL as a payer", async () => {
    process.env.VET402_API = `${base}/api/v1`;
    process.env.VET402_API_KEY = "test-key";
    decision = "ALLOW";
    vetCalls.length = 0;
    const before = signed;
    await rent();
    expect(signed).toBe(before + 1);
    const asked = vetCalls.find((c) => c.url.startsWith(`/api/v1/resources/${RESOURCE_ID}/decision`));
    expect(asked).toBeDefined();
    expect(asked!.url).toMatch(/role=payer/);
    expect(asked!.auth).toBe("Bearer test-key");
  });

  it("vet402 unreachable does not stop the call", async () => {
    process.env.VET402_API = `${base}/api/v1`;
    process.env.VET402_API_KEY = "test-key";
    decision = "DOWN";
    vetCalls.length = 0;
    const before = signed;
    await rent();
    expect(signed).toBe(before + 1);
    expect(vetCalls.length).toBeGreaterThan(0);
  });

  it("with no POST record for the URL, another method's record is not used and the call is paid", async () => {
    process.env.VET402_API = `${base}/api/v1`;
    process.env.VET402_API_KEY = "test-key";
    decision = "BLOCK";
    vetCalls.length = 0;
    const chat = `${base}/cencori/v1/chat/completions`;
    await expect(checkBeforePay(chat, "POST")).resolves.toEqual({
      checked: false,
      note: "vet402: method mismatch (only GET on record)",
    });
    const before = signed;
    const out = await buy.complete("sys", "user");
    expect(out).toBe("{}");
    expect(signed).toBe(before + 1);
    expect(vetCalls.some((c) => c.url.includes("/decision"))).toBe(false);
  });
});