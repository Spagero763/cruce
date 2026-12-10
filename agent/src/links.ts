// Money sent as a link. The sender signs a permission to move a set amount from their wallet to
// the agent and shares a link that carries a secret. Whoever opens it picks a currency and a
// wallet; only then is the permission used, the money converted and the result sent to them.
// Until that moment the money stays in the sender's wallet: Cruce holds nothing in between.
import { createHash, randomBytes } from "node:crypto";
import { formatUnits, getAddress, isAddress, verifyTypedData, type Address, type Hex } from "viem";
import { z } from "zod";
import type { Availability } from "./availability.js";
import { NotSent, Reverted, type Chain } from "./chain.js";
import type { Config } from "./config.js";
import { CURRENCIES, isCurrency, type CurrencyCode } from "./currencies.js";
import type { Link, Order, Store } from "./db.js";
import type { Engine } from "./engine.js";
import { HttpError } from "./http.js";
import { applyPayment } from "./payments.js";
import type { Rates } from "./rates.js";
import { price, type Venues } from "./router.js";

const HASH = /^[0-9a-f]{64}$/;
const SECRET = /^[A-Za-z0-9_-]{16,64}$/;
const STALE_CLAIM_MS = 3 * 60_000;
/** The permission outlives the link by this much, so a link collected in its last minute still settles. */
const SETTLE_MARGIN_S = 15 * 60;

export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

export const newLink = z.object({
  token: z.string(),
  from: z.string().refine(isAddress),
  value: z.string().regex(/^\d+$/),
  validBefore: z.string().regex(/^\d+$/),
  nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
  secretHash: z.string().regex(HASH),
  name: z.string().trim().max(24).optional(),
  note: z.string().trim().max(90).optional(),
});

export const claimBody = z.object({
  secret: z.string().regex(SECRET),
  to: z.string(),
  recipient: z.string().refine(isAddress),
  orderId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
});

export const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export type LinkState = Link["status"] | "expired";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

/**
 * The site's own page with the note's title on it, for the chat apps that fetch a link to draw
 * its preview. The name is the sender's own words, so it is escaped before it goes into a tag.
 */
export function previewPage(html: string, note: { name: string | null; display: string; state: LinkState }, url: string): string {
  if (note.state !== "open") return html;
  const title = escape(`${note.name ?? "Someone"} sent you $${Number(note.display)}`);
  const body = "Open it to collect in naira, pesos, reais or dollars. Nothing to install.";
  const meta = (page: string, key: string, value: string) => page.replace(new RegExp(`(<meta (?:property|name)="${key}" content=")[^"]*(")`), (_all, head: string, tail: string) => head + value + tail);
  let page = html.replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`);
  for (const key of ["og:title", "twitter:title"]) page = meta(page, key, title);
  for (const key of ["description", "og:description", "twitter:description"]) page = meta(page, key, body);
  return meta(page, "og:url", escape(url));
}

export function createLinks(cfg: Config, store: Store, chain: Chain, venues: Venues, rates: Rates, engine: Engine, availability: Availability) {
  const fundable = (code: string): code is CurrencyCode => isCurrency(code) && CURRENCIES[code].kind === "dollar" && CURRENCIES[code].method === "eip3009" && CURRENCIES[code].payIn;
  const stateOf = (l: Link): LinkState => (l.status === "open" && Date.now() > l.expiresAt ? "expired" : l.status);

  /** A claim that died halfway is settled one way or the other the next time anyone looks. */
  async function settleStale(l: Link): Promise<Link> {
    if (l.status !== "claiming" || Date.now() - l.updatedAt < STALE_CLAIM_MS) return l;
    const order = l.orderId ? await store.order(l.orderId) : null;
    if (order && order.status !== "awaiting_payment") await store.moveLink(l.id, "claiming", "claimed");
    else if (l.auth && (await chain.authorizationUsed(l.token, getAddress(l.sender), l.auth.nonce as Hex)) === false) await store.moveLink(l.id, "claiming", "open", null);
    return (await store.link(l.id)) ?? l;
  }

  return {
    async create(body: z.infer<typeof newLink>): Promise<Link> {
      if (!fundable(body.token) || !(await availability.enabled(body.token))) throw new Error("a link can carry USD₮ or USDC");
      const c = CURRENCIES[body.token];
      const value = BigInt(body.value);
      const usd = Number(formatUnits(value, c.decimals));
      if (usd < cfg.minOrderUsd) throw new Error(`a link carries at least ${cfg.minOrderUsd} dollars`);
      if (usd > cfg.linkMaxUsd) throw new Error(`a link carries at most ${cfg.linkMaxUsd} dollars for now`);
      const now = Math.floor(Date.now() / 1000);
      const validBefore = Number(body.validBefore);
      if (validBefore < now + 3600 || validBefore > now + cfg.linkDays * 86_400 + 3600) throw new Error(`a link lasts between an hour and ${cfg.linkDays} days`);
      const from = getAddress(body.from);
      if (from.toLowerCase() === chain.address.toLowerCase()) throw new Error("that is the agent's own address");
      const signed = await verifyTypedData({
        address: from,
        domain: { name: c.domain.name, version: c.domain.version, chainId: cfg.chain.id, verifyingContract: c.address },
        types: TRANSFER_TYPES,
        primaryType: "TransferWithAuthorization",
        message: { from, to: chain.address, value, validAfter: 0n, validBefore: BigInt(validBefore), nonce: body.nonce as Hex },
        signature: body.signature as Hex,
      }).catch(() => false);
      if (!signed) throw new Error("that signature doesn't match the wallet and amount, sign again");
      if ((await chain.balance(body.token, from)) < value) throw new Error(`that wallet holds less than the link would carry`);
      if ((await store.openLinks(from)) >= 20) throw new Error("you have 20 links waiting, cancel one or let one be collected first");
      return store.createLink({
        id: randomBytes(8).toString("base64url"),
        secretHash: body.secretHash,
        token: body.token,
        amount: value.toString(),
        sender: from,
        name: body.name || null,
        note: body.note || null,
        auth: { validAfter: "0", validBefore: String(validBefore), nonce: body.nonce, signature: body.signature },
        expiresAt: (validBefore - SETTLE_MARGIN_S) * 1000,
      });
    },

    /** What anyone holding the link's address may know. The secret is never needed to read it. */
    async view(id: string) {
      const found = await store.link(id);
      if (!found) throw new HttpError(404, "that link doesn't exist");
      const l = await settleStale(found);
      const state = stateOf(l);
      const c = CURRENCIES[l.token];
      const order = state === "claimed" && l.orderId ? await store.order(l.orderId) : null;
      const funded = state === "open" ? (await chain.balance(l.token, getAddress(l.sender)).catch(() => null)) : null;
      return {
        id: l.id,
        // Seeds the engraving, so sender and receiver see the same note. Too short to guess the secret from.
        mark: l.secretHash.slice(0, 16),
        state,
        token: l.token,
        amount: l.amount,
        display: formatUnits(BigInt(l.amount), c.decimals),
        sender: l.sender,
        name: l.name,
        note: l.note,
        createdAt: l.createdAt,
        expiresAt: l.expiresAt,
        // Null when the chain couldn't be asked; the page then says nothing either way.
        funded: funded === null ? null : funded >= BigInt(l.amount),
        collected: order
          ? { to: order.to, status: order.status, out: order.outAmount ? formatUnits(BigInt(order.outAmount), CURRENCIES[order.to].decimals) : null, payoutTx: order.payoutTx, refundTx: order.refundTx }
          : null,
      };
    },

    /**
     * Collects a link. The link is taken first, so a second person gets a clear no; then the
     * conversion is priced, and only when that holds is the sender's money moved.
     */
    async claim(id: string, body: z.infer<typeof claimBody>): Promise<Order> {
      const found = await store.link(id);
      if (!found) throw new HttpError(404, "that link doesn't exist");
      if (hashSecret(body.secret) !== found.secretHash) throw new HttpError(403, "this link is incomplete, open it again from the message it came in");
      const l = await settleStale(found);
      const state = stateOf(l);
      if (state === "claimed") throw new HttpError(409, "this money was already collected");
      if (state === "cancelled") throw new HttpError(410, "the sender cancelled this link");
      if (state === "expired") throw new HttpError(410, "this link ran out of time, ask for a new one");
      if (state === "claiming" || !l.auth) throw new HttpError(409, "this link is being collected right now");
      if (!isCurrency(body.to) || body.to === l.token || !(await availability.enabled(body.to))) throw new Error("pick one of the currencies we change today");
      const recipient = getAddress(body.recipient);
      if (recipient.toLowerCase() === chain.address.toLowerCase()) throw new Error("that is the agent's own address");
      if (await store.order(body.orderId)) throw new HttpError(409, "try once more");
      const sender = getAddress(l.sender);
      const amount = BigInt(l.amount);
      if ((await chain.balance(l.token, sender)) < amount) throw new HttpError(409, "the sender's wallet no longer holds this money, ask them for a new link");

      if (!(await store.moveLink(id, "open", "claiming", body.orderId))) throw new HttpError(409, "this link is being collected right now");
      const reopen = () => store.moveLink(id, "claiming", "open", null);

      let order: Order;
      try {
        const ref = await rates.reference().catch(() => null);
        const priced = await price(cfg, venues, l.token, body.to, amount, ref);
        const quote = await store.createQuote({
          id: randomBytes(9).toString("base64url"),
          from: l.token,
          to: body.to,
          amountIn: priced.amountIn.toString(),
          estOut: priced.estOut.toString(),
          minOut: priced.minOut.toString(),
          fee: priced.fee.toString(),
          usd: priced.usd,
          route: priced.route,
          partner: null,
          target: null,
          expiresAt: Date.now() + cfg.quoteTtlMs,
        });
        order = await store.createOrder(quote, body.orderId, recipient);
      } catch (err) {
        await reopen();
        throw err;
      }

      let broadcast: Hex | null = null;
      let paid: Hex;
      try {
        const sent = await chain.transferWithAuthorization(
          l.token,
          { from: sender, to: chain.address as Address, value: amount, validAfter: BigInt(l.auth.validAfter), validBefore: BigInt(l.auth.validBefore), nonce: l.auth.nonce as Hex },
          l.auth.signature as Hex,
          // Written down the moment the network has it: if this run dies, the worker finishes the order.
          async (hash) => {
            broadcast = hash;
            await store.addOrphan({ orderId: order.id, payer: sender, currency: l.token, amount: l.amount, tx: hash, reason: "link_claim" }, "unconfirmed");
          },
        );
        paid = sent.hash;
      } catch (err) {
        if (err instanceof Reverted) {
          await reopen();
          throw new HttpError(409, "the sender's wallet wouldn't release this money, ask them for a new link");
        }
        // Not broadcast means nothing moved, so the link is free again. Broadcast and unknown is
        // left as it is: the worker reads the receipt and the next look at the link settles it.
        if (err instanceof NotSent || !broadcast) await reopen();
        if (err instanceof NotSent) throw new HttpError(503, "we're busy for a moment, try again");
        throw err;
      }

      const outcome = await applyPayment(store, order, { payer: sender, currency: l.token, amount: l.amount, tx: paid });
      await store.moveLink(id, "claiming", "claimed");
      const after = outcome === "applied" ? await engine.run(order.id) : null;
      return after ?? (await store.order(order.id)) ?? order;
    },

    /** Anyone holding the whole link may call it off. Cruce forgets the permission; nothing had moved. */
    async cancel(id: string, secret: string): Promise<void> {
      const l = await store.link(id);
      if (!l) throw new HttpError(404, "that link doesn't exist");
      if (hashSecret(secret) !== l.secretHash) throw new HttpError(403, "only someone with the whole link can cancel it");
      if (l.status === "cancelled") return;
      if (!(await store.moveLink(id, "open", "cancelled"))) throw new HttpError(409, l.status === "claimed" ? "this money was already collected" : "this link is being collected right now");
    },
  };
}

export type Links = ReturnType<typeof createLinks>;
