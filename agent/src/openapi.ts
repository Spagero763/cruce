// The API as directories and agent tools read it. The 402 on each paid route is still the price
// that counts; this only describes it.
import type { Config } from "./config.js";
import { CURRENCIES } from "./currencies.js";
import { CONVERT_ROUTE, FIXED_PAY, FIXED_TO, fixedRoute } from "./payments.js";

const PAYABLE = ["USDT", "USDC", "USAT", "wARS", "wBRL", "wCOP", "cNGN"];
const RECEIVABLE = [...PAYABLE, "USDm"];

const orderAnswer = {
  description: "Paid. The order is open and runs on its own; follow it at status.",
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: {
          order: { type: "object", properties: { id: { type: "string" }, status: { type: "string" }, from: { type: "string" }, to: { type: "string" } } },
          status: { type: "string", format: "uri" },
        },
      },
    },
  },
};
const paymentRequired = { description: "x402 v2 payment request; the PAYMENT-REQUIRED header carries the offers" };

export function openapi(cfg: Config, payTo: string) {
  const fixed = Object.fromEntries(
    FIXED_TO.map((to) => [
      fixedRoute(to),
      {
        get: {
          operationId: `buy${to}`,
          summary: `${cfg.fixedUsd} dollars of ${CURRENCIES[to].fiat}, back to the payer`,
          description: `Pay ${cfg.fixedUsd} USDT or USDC. The ${to} goes to the wallet that paid, with a guaranteed minimum or a full refund. Takes no input.`,
          "x-x402": {
            network: cfg.caip2,
            payTo,
            accepts: FIXED_PAY.map((code) => ({ asset: CURRENCIES[code].address, symbol: code, amount: String(cfg.fixedUsd) })),
          },
          responses: { "200": orderAnswer, "402": paymentRequired },
        },
      },
    ]),
  );
  const q = (name: string, description: string, required = false, schema: object = { type: "string" }) => ({ name, in: "query", required, description, schema });

  return {
    openapi: "3.1.0",
    info: {
      title: "Cruce",
      version: "1",
      description: "Currency exchange on Celo for people and agents: dollars, pesos and reais, at the best price across Celo's venues, settled over x402.",
      contact: { url: cfg.webOrigin },
    },
    servers: [{ url: cfg.publicUrl }],
    paths: {
      ...fixed,
      [CONVERT_ROUTE]: {
        get: {
          operationId: "convert",
          summary: "Convert any amount in one paid call",
          description: "The 402 asks for exactly the amount to convert, in the currency you pay with. The result goes to recipient, or back to the payer.",
          "x-x402": { network: cfg.caip2, payTo, accepts: "amount of from" },
          parameters: [
            q("from", "Currency you pay with", true, { type: "string", enum: PAYABLE }),
            q("to", "Currency to receive", true, { type: "string", enum: RECEIVABLE }),
            q("amount", "How much of from, as a decimal", true),
            q("recipient", "Wallet that receives; defaults to the payer"),
            q("minOut", "Refuse unless at least this much of to is guaranteed"),
          ],
          responses: { "200": orderAnswer, "402": paymentRequired, "409": { description: "The price is below minOut; nothing was taken" } },
        },
      },
      "/api/quote": {
        get: {
          operationId: "quote",
          summary: "Price a conversion without paying",
          parameters: [q("from", "Currency you pay with", true), q("to", "Currency to receive", true), q("amount", "How much of from", true)],
          responses: { "200": { description: "Estimate, guaranteed minimum, fee and route, held for a short time" } },
        },
      },
      "/api/orders/{id}": {
        get: {
          operationId: "order",
          summary: "Follow an order",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Status, each leg with its transaction, payout or refund" } },
        },
      },
      "/api/rates": {
        get: { operationId: "rates", summary: "Official and street reference rates", responses: { "200": { description: "Rates per US dollar" } } },
      },
    },
  };
}
