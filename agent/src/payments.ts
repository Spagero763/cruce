// Paying for a conversion over x402. The payer signs one authorisation for the exact input,
// Celo's facilitator settles it to the agent's wallet, and the agent runs the order from there.
import { HTTPFacilitatorClient, type HTTPRequestContext, type RoutesConfig } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { declareEip2612GasSponsoringExtension } from "@x402/extensions";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { BUILDER_CODE, declareBuilderCodeExtension } from "@x402/extensions/builder-code";
import { x402ResourceServer } from "@x402/hono";
import { isAddress, keccak256, parseUnits, toHex, type Hex } from "viem";
import type { Chain } from "./chain.js";
import type { Config } from "./config.js";
import { byAddress, CURRENCIES, isCurrency, type CurrencyCode } from "./currencies.js";
import type { Order, Store } from "./db.js";
import type { Engine } from "./engine.js";

export const PAY_ROUTE = "/x402/orders/:id/pay";
const ORDER_IN_PATH = /^\/x402\/orders\/(0x[0-9a-fA-F]{64})\/pay$/;

export function orderIdFromPath(path: string): Hex | null {
  return (path.match(ORDER_IN_PATH)?.[1] as Hex | undefined) ?? null;
}

// One call that prices, takes the payment and converts: the trade is written in the query, so an
// agent that has never spoken to Cruce can pay it from the 402 alone.
export const CONVERT_ROUTE = "/x402/convert";
const CONVERT_DEFAULT = { from: "USDT", to: "cNGN", amount: "5" };
const DECIMAL = /^\d+(\.\d{1,18})?$/;

export interface ConvertAsk {
  from: CurrencyCode;
  to: CurrencyCode;
  amountIn: bigint;
  recipient: string | null;
  minOut: bigint | null;
  partner: string | null;
}

/** Reads a conversion from the query. A bare request is the smallest example, so it can be priced. */
export function parseConvert(q: Record<string, string | string[] | undefined>): ConvertAsk {
  const one = (k: string) => {
    const v = q[k];
    return Array.isArray(v) ? v[0] : v;
  };
  const from = one("from") ?? CONVERT_DEFAULT.from;
  const to = one("to") ?? CONVERT_DEFAULT.to;
  const amount = one("amount") ?? CONVERT_DEFAULT.amount;
  if (!isCurrency(from) || !isCurrency(to) || from === to) throw new Error("from and to must be two different currencies Cruce changes");
  if (!CURRENCIES[from].payIn) throw new Error(`${CURRENCIES[from].label} can't be paid over x402, pay with another currency`);
  if (!DECIMAL.test(amount)) throw new Error("amount must be a number, in the currency you pay with");
  const amountIn = parseUnits(amount, CURRENCIES[from].decimals);
  if (amountIn === 0n) throw new Error("amount must be more than zero");
  const recipient = one("recipient");
  if (recipient !== undefined && !isAddress(recipient)) throw new Error("recipient must be a wallet address");
  const minOut = one("minOut");
  if (minOut !== undefined && !DECIMAL.test(minOut)) throw new Error("minOut must be a number, in the currency you receive");
  return { from, to, amountIn, recipient: recipient ?? null, minOut: minOut === undefined ? null : parseUnits(minOut, CURRENCIES[to].decimals), partner: one("partner") ?? null };
}

/**
 * A one-call conversion has no order until its payment is verified, so the order takes its id from
 * the signed payment. The handler that opens the order and the settlement that pays it both hold
 * that header, and nothing else has to pass between them.
 */
export const convertOrderId = (paymentHeader: string): Hex => keccak256(toHex(paymentHeader));

// A set menu for agents that must not pick an amount or a recipient: each route has one price in
// dollars, and what it buys goes back to the wallet that paid, never anywhere else.
export const FIXED_TO = ["wBRL", "wARS", "wCOP"] as const satisfies readonly CurrencyCode[];
export type FixedTo = (typeof FIXED_TO)[number];
export const FIXED_PAY = ["USDT", "USDC"] as const satisfies readonly CurrencyCode[];
const FIXED_PREFIX = "/x402/to/";
export const FIXED_ROUTE = `${FIXED_PREFIX}:code`;
const FIXED_NAMES: Record<FixedTo, string> = { wBRL: "Brazilian reais", wARS: "Argentine pesos", wCOP: "Colombian pesos" };
export const fixedRoute = (code: FixedTo) => `${FIXED_PREFIX}${code}`;

export function fixedTo(path: string): FixedTo | null {
  if (!path.startsWith(FIXED_PREFIX)) return null;
  const code = path.slice(FIXED_PREFIX.length);
  return (FIXED_TO as readonly string[]).includes(code) ? (code as FixedTo) : null;
}

/** The conversion a fixed route stands for, paid in the asset the payment chose. */
export function fixedAsk(usd: number, to: FixedTo, asset: string): ConvertAsk {
  const from = byAddress(asset);
  if (!from || !(FIXED_PAY as readonly string[]).includes(from)) throw new Error("pay with USDT or USDC");
  return { from, to, amountIn: parseUnits(String(usd), CURRENCIES[from].decimals), recipient: null, minOut: null, partner: null };
}

/** The order a settled payment belongs to: named in the path, or derived from the payment. */
export function orderIdOf(request: { path?: string; paymentHeader?: string } | undefined): Hex | null {
  const path = request?.path ?? "";
  if (path === CONVERT_ROUTE || fixedTo(path)) return request?.paymentHeader ? convertOrderId(request.paymentHeader) : null;
  return orderIdFromPath(path);
}

interface Settled {
  payer: string;
  currency: CurrencyCode;
  amount: string;
  tx: string | null;
}

export type Applied = "applied" | "duplicate" | "no_order" | "mismatch" | "already_paid";

/**
 * Applies one settled payment to its order. Shared by the settlement hook and the worker, which
 * confirms payments the facilitator broadcast but couldn't report back. Anything but "applied"
 * or "duplicate" is money the caller has to send back.
 */
export async function applyPayment(store: Store, order: Order | null, s: Settled): Promise<Applied> {
  if (!order) return "no_order";
  if (order.from !== s.currency || BigInt(order.amountIn) !== BigInt(s.amount)) return "mismatch";
  // Claimed in one step, so two settlements for the same order can't both proceed.
  if (!(await store.claimPayment(order.id, s.payer, s.tx))) {
    // The same tx reported twice is one payment, not an extra one.
    return s.tx && (await store.order(order.id))?.paidTx === s.tx ? "duplicate" : "already_paid";
  }
  await store.addEvent(order.id, "paid", { payer: s.payer, currency: s.currency, amount: order.amountIn }, s.tx);
  return "applied";
}

type Refusal = { stage: "verify" | "settle"; orderId: Hex | null; payer: string | null; reason: string; details: string | null };

/**
 * The facilitator answers a refused payment with a one-word reason; the sentence that says what
 * actually reverted rides in a field the client library drops. A refusal is asked about once more,
 * raw, so the order keeps the full answer. Verifying moves no money, so asking twice is safe.
 */
class ExplainedFacilitator extends HTTPFacilitatorClient {
  constructor(
    private cfg: Config,
    private note: (r: Refusal) => Promise<void>,
  ) {
    super({
      url: cfg.facilitatorUrl,
      createAuthHeaders: async () => {
        const h: Record<string, string> = cfg.x402ApiKey ? { "X-API-Key": cfg.x402ApiKey } : {};
        return { verify: h, settle: h, supported: h };
      },
    });
  }

  private who(payload: { resource?: { url?: string }; payload?: unknown }) {
    const p = payload.payload as { authorization?: { from?: string }; permit2Authorization?: { from?: string } } | undefined;
    let orderId: Hex | null = null;
    try {
      orderId = orderIdFromPath(new URL(payload.resource?.url ?? "").pathname);
    } catch {
      // no resource on the payload
    }
    return { orderId, payer: p?.authorization?.from ?? p?.permit2Authorization?.from ?? null };
  }

  private async why(payload: unknown, requirements: unknown): Promise<string | null> {
    try {
      const res = await fetch(`${this.cfg.facilitatorUrl}/verify`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.cfg.x402ApiKey ? { "X-API-Key": this.cfg.x402ApiKey } : {}) },
        body: JSON.stringify({ x402Version: (payload as { x402Version?: number }).x402Version ?? 2, paymentPayload: payload, paymentRequirements: requirements }),
        signal: AbortSignal.timeout(10_000),
      });
      return (await res.text()).slice(0, 1200);
    } catch {
      return null;
    }
  }

  // A fresh instance asks the facilitator what it settles before it can price anything. One
  // dropped connection there would turn a paid route into a 500, so it is asked again.
  override async getSupported(...args: Parameters<HTTPFacilitatorClient["getSupported"]>) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await super.getSupported(...args);
      } catch (err) {
        if (attempt >= 4) throw err;
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
  }

  override async verify(...args: Parameters<HTTPFacilitatorClient["verify"]>) {
    const [payload, requirements] = args;
    const refused = async (reason: string) => this.note({ stage: "verify", ...this.who(payload as never), reason, details: await this.why(payload, requirements) }).catch(() => {});
    try {
      const res = await super.verify(...args);
      if (!res.isValid) await refused(res.invalidReason ?? "invalid");
      return res;
    } catch (err) {
      await refused(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  override async settle(...args: Parameters<HTTPFacilitatorClient["settle"]>) {
    const [payload] = args;
    const refused = (reason: string, details: string | null) => this.note({ stage: "settle", ...this.who(payload as never), reason, details }).catch(() => {});
    try {
      const res = await super.settle(...args);
      if (!res.success) await refused(res.errorReason ?? "failed", res.errorMessage ?? null);
      return res;
    } catch (err) {
      const e = err as { errorReason?: string; errorMessage?: string; transaction?: string; message?: string };
      await refused(e.errorReason ?? e.message ?? String(err), [e.errorMessage, e.transaction].filter(Boolean).join(" ") || null);
      throw err;
    }
  }
}

export function createPayments(cfg: Config, store: Store, chain: Chain, engine: Engine) {
  const facilitator = new ExplainedFacilitator(cfg, async (r) => {
    console.error("[x402] payment refused", JSON.stringify(r));
    if (r.orderId && (await store.order(r.orderId))) await store.addEvent(r.orderId, "payment_refused", { stage: r.stage, payer: r.payer, reason: r.reason, details: r.details });
  });

  const server = new x402ResourceServer(facilitator).register(cfg.caip2, new ExactEvmScheme());

  const price = async (ctx: HTTPRequestContext) => {
    const id = orderIdFromPath(ctx.path);
    const order = id ? await store.order(id) : null;
    if (!order || order.status !== "awaiting_payment") throw new Error("order is not awaiting payment");
    const c = CURRENCIES[order.from];
    return { amount: order.amountIn, asset: c.address, extra: { ...c.domain, assetTransferMethod: c.method } };
  };

  const convertPrice = async (ctx: HTTPRequestContext) => {
    const ask = parseConvert(ctx.adapter.getQueryParams?.() ?? {});
    const c = CURRENCIES[ask.from];
    return { amount: ask.amountIn.toString(), asset: c.address, extra: { ...c.domain, assetTransferMethod: c.method } };
  };

  // The facilitator sponsors the wFIAT permit to Permit2 only when the 402 body declares this.
  const extensions = {
    ...declareEip2612GasSponsoringExtension(),
    ...(cfg.attributionTag ? { [BUILDER_CODE]: declareBuilderCodeExtension(cfg.attributionTag) } : {}),
  };

  const convert = (method: "GET" | "POST") => ({
    accepts: { scheme: "exact", network: cfg.caip2, payTo: chain.address, price: convertPrice, maxTimeoutSeconds: 300 },
    description:
      "Change one currency into another on Celo: dollars (USDT, USDC, USAT), pesos (wARS, wCOP), reais (wBRL) and naira (cNGN). The amount you pay is the amount converted; the result goes to recipient, or back to the payer.",
    mimeType: "application/json",
    extensions:
      method === "GET"
        ? {
            ...extensions,
            ...declareDiscoveryExtension({
              input: { ...CONVERT_DEFAULT },
              inputSchema: {
                properties: {
                  from: { type: "string", description: "Currency you pay with: USDT, USDC, USAT, wARS, wBRL, wCOP or cNGN" },
                  to: { type: "string", description: "Currency to receive: any of those, or USDm" },
                  amount: { type: "string", description: "How much of from to convert, as a decimal" },
                  recipient: { type: "string", description: "Wallet that receives. Defaults to the payer" },
                  minOut: { type: "string", description: "Refuse the payment unless at least this much of to is guaranteed" },
                },
                required: ["from", "to", "amount"],
              },
              output: { example: { order: { id: "0x…", status: "awaiting_payment", from: "USDT", to: "cNGN" }, status: "https://usecruce.xyz/api/orders/0x…" } },
            }),
          }
        : extensions,
  });

  const routes: RoutesConfig = {
    [`POST ${PAY_ROUTE}`]: {
      accepts: { scheme: "exact", network: cfg.caip2, payTo: chain.address, price, maxTimeoutSeconds: 300 },
      description: "Pay for a Cruce conversion. The agent changes it and sends the result to the recipient.",
      mimeType: "application/json",
      extensions,
    },
    [`GET ${CONVERT_ROUTE}`]: convert("GET"),
    [`POST ${CONVERT_ROUTE}`]: convert("POST"),
  };
  for (const to of FIXED_TO) {
    const c = CURRENCIES[to];
    const accepts = FIXED_PAY.map((code) => {
      const p = CURRENCIES[code];
      return {
        scheme: "exact",
        network: cfg.caip2,
        payTo: chain.address,
        price: { amount: parseUnits(String(cfg.fixedUsd), p.decimals).toString(), asset: p.address, extra: { ...p.domain, assetTransferMethod: p.method } },
        maxTimeoutSeconds: 300,
      };
    });
    const description = `${cfg.fixedUsd} dollars of ${FIXED_NAMES[to]} on Celo. Pay ${cfg.fixedUsd} USDT or USDC; the ${c.label} goes back to the wallet that paid, at the best price across Celo's venues, with a guaranteed minimum or a full refund.`;
    for (const method of ["GET", "POST"] as const)
      routes[`${method} ${fixedRoute(to)}`] = {
        accepts,
        description,
        mimeType: "application/json",
        extensions:
          method === "GET"
            ? {
                ...extensions,
                ...declareDiscoveryExtension({
                  input: {},
                  inputSchema: { properties: {} },
                  output: { example: { order: { id: "0x…", status: "awaiting_payment", from: "USDT", to }, status: "https://usecruce.xyz/api/orders/0x…" } },
                }),
              }
            : extensions,
      };
  }

  // The order comes from the request that was priced, never from the payload: the client writes
  // the payload's resource field, so trusting it would let one payment run another order.
  const orderOf = (ctx: { transportContext?: unknown }) => orderIdOf((ctx.transportContext as { request?: { path?: string; paymentHeader?: string } } | undefined)?.request);

  const signerOf = (payload: { payload?: unknown }) => {
    const p = payload.payload as { authorization?: { from?: string }; permit2Authorization?: { from?: string } } | undefined;
    return p?.authorization?.from ?? p?.permit2Authorization?.from ?? null;
  };

  server.onAfterSettle(async (ctx) => {
    const { requirements: req, result } = ctx;
    const payer = result.payer;
    const tx = result.transaction || null;
    const record = { payer, asset: req.asset, amount: req.amount, payTo: req.payTo, tx };
    try {
      if (!payer || req.payTo.toLowerCase() !== chain.address.toLowerCase()) throw new Error("settled somewhere else");
      const currency = byAddress(req.asset);
      if (!currency) throw new Error("unknown asset");
      const id = orderOf(ctx);
      const order = id ? await store.order(id) : null;
      const outcome = await applyPayment(store, order, { payer, currency, amount: req.amount, tx });
      if (outcome === "applied") {
        await engine.run(order!.id);
        return;
      }
      if (outcome === "duplicate") return;
      const recorded = await store.addOrphan({ orderId: order?.id ?? null, payer, currency, amount: req.amount, tx, reason: outcome });
      if (recorded && order) await store.addEvent(order.id, "extra_payment", null, tx);
    } catch (err) {
      // The library swallows hook errors, so this line is the record of money that arrived.
      console.error("[settle] payment not applied", JSON.stringify(record), err);
    }
  });

  // A settlement the facilitator broadcast but couldn't confirm in time still moves the money.
  // It is written down now and the worker applies it once the receipt is in.
  server.onSettleFailure(async (ctx) => {
    const { requirements: req, error } = ctx;
    const tx = (error as { transaction?: string }).transaction || null;
    const payer = signerOf(ctx.paymentPayload as { payload?: unknown });
    const currency = byAddress(req.asset);
    if (!tx || !payer || !currency || req.payTo.toLowerCase() !== chain.address.toLowerCase()) return;
    const id = orderOf(ctx);
    await store.addOrphan({ orderId: id, payer, currency, amount: req.amount, tx, reason: "unconfirmed_settlement" }, "unconfirmed");
  });

  return { server, routes };
}

export type Direct =
  | { state: "pending" }
  | { state: "invalid"; reason: string }
  | { state: "short"; payer: string; amount: string }
  | { state: "paid"; payer: string; amount: string };

/**
 * Checks a plain token transfer to the agent as payment for an order. It counts only when the
 * transaction's calldata ends with the order id, so a transfer made for one order can never be
 * claimed by another, whoever submits its hash.
 */
export async function checkDirect(chain: Pick<Chain, "pub" | "received">, order: Order, hash: Hex): Promise<Direct> {
  const tx = await chain.pub.getTransaction({ hash }).catch(() => null);
  if (!tx) return { state: "pending" };
  const token = CURRENCIES[order.from].address.toLowerCase();
  if (tx.to?.toLowerCase() !== token) return { state: "invalid", reason: "that transaction isn't a transfer of the currency this order is paid in" };
  if (!tx.input.toLowerCase().endsWith(order.id.slice(2).toLowerCase())) return { state: "invalid", reason: "that transfer wasn't made for this order" };
  const receipt = await chain.pub.getTransactionReceipt({ hash }).catch(() => null);
  if (!receipt) return { state: "pending" };
  if (receipt.status !== "success") return { state: "invalid", reason: "that transfer failed on-chain" };
  const got = chain.received(receipt, order.from);
  const payer = tx.from.toLowerCase();
  if (got.amount < BigInt(order.amountIn)) return { state: "short", payer, amount: got.amount.toString() };
  return { state: "paid", payer, amount: got.amount.toString() };
}
