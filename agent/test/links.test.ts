import { randomBytes } from "node:crypto";
import { toHex, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import type { Availability } from "../src/availability.js";
import { Reverted } from "../src/chain.js";
import { CURRENCIES } from "../src/currencies.js";
import { createEngine } from "../src/engine.js";
import { createLinks, hashSecret, previewPage, TRANSFER_TYPES } from "../src/links.js";
import type { Rates } from "../src/rates.js";
import { AGENT, cfg, fakes, FRIEND, units } from "./fakes.js";
import { memoryStore } from "./memory.js";

const quiet = { error: () => {}, warn: () => {}, log: () => {} } as unknown as Console;
const sender = privateKeyToAccount(generatePrivateKey());
const SECRET = "s3cret-s3cret-s3cret-s3";
const orderId = () => toHex(randomBytes(32));

async function signed(amount: string, opts: { token?: "USDT" | "USDC"; seconds?: number; signFor?: string } = {}) {
  const token = opts.token ?? "USDT";
  const c = CURRENCIES[token];
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + (opts.seconds ?? 3 * 86_400));
  const nonce = toHex(randomBytes(32));
  const signature = await sender.signTypedData({
    domain: { name: c.domain.name, version: c.domain.version, chainId: cfg.chain.id, verifyingContract: c.address },
    types: TRANSFER_TYPES,
    primaryType: "TransferWithAuthorization",
    message: { from: sender.address, to: AGENT, value: units(token, opts.signFor ?? amount), validAfter: 0n, validBefore, nonce },
  });
  return { token, from: sender.address, value: units(token, amount).toString(), validBefore: validBefore.toString(), nonce, signature, secretHash: hashSecret(SECRET) };
}

async function setup(opts: { holds?: bigint; reverts?: boolean } = {}) {
  const store = await memoryStore();
  const f = fakes();
  const moved: { from: string; value: bigint; hash: Hex }[] = [];
  let n = 0;
  Object.assign(f.chain, {
    balance: async () => opts.holds ?? units("USDT", "1000"),
    authorizationUsed: async () => false,
    transferWithAuthorization: async (_code: string, a: { from: string; value: bigint }, _sig: Hex, onHash?: (h: Hex) => Promise<void>) => {
      const hash = `0x${(0xa000 + ++n).toString(16).padStart(64, "0")}` as Hex;
      if (onHash) await onHash(hash);
      if (opts.reverts) throw new Reverted(hash, "transferWithAuthorization");
      moved.push({ from: a.from, value: a.value, hash });
      return { hash, receipt: { transactionHash: hash, status: "success", logs: [] } };
    },
  });
  const engine = createEngine(cfg, store, f.chain, f.venues, quiet);
  const rates = { reference: async () => null } as unknown as Rates;
  const availability = { enabled: async () => true } as unknown as Availability;
  return { store, f, moved, links: createLinks(cfg, store, f.chain, f.venues, rates, engine, availability) };
}

describe("the preview a chat app draws", () => {
  const page = '<title>Cruce</title><meta name="description" content="x" /><meta property="og:title" content="Cruce" /><meta property="og:url" content="https://usecruce.xyz/" />';

  it("names the sender and the amount, and can't be used to plant a tag", () => {
    const out = previewPage(page, { name: 'A"><script>x</script>', display: "20", state: "open" }, "https://usecruce.xyz/l/abc");
    expect(out).toContain("<title>A&quot;&gt;&lt;script&gt;x&lt;/script&gt; sent you $20</title>");
    expect(out).toContain('property="og:title" content="A&quot;&gt;&lt;script&gt;x&lt;/script&gt; sent you $20"');
    expect(out).toContain('content="https://usecruce.xyz/l/abc"');
    expect(out).not.toContain("<script>");
    expect(previewPage(page, { name: null, display: "5.5", state: "open" }, "u")).toContain("<title>Someone sent you $5.5</title>");
  });

  it("is left as the plain page once the note can't be collected", () => {
    expect(previewPage(page, { name: "Ada", display: "20", state: "claimed" }, "u")).toBe(page);
  });
});

describe("money sent as a link", () => {
  it("makes a link without moving anything", async () => {
    const { links, moved } = await setup();
    const link = await links.create({ ...(await signed("10")), name: "Ada", note: "for the cake" });
    const seen = await links.view(link.id);
    expect(seen.mark).toMatch(/^[0-9a-f]{16}$/);
    expect(seen).toMatchObject({ state: "open", token: "USDT", display: "10", name: "Ada", note: "for the cake", funded: true, collected: null });
    expect(JSON.stringify(seen)).not.toContain(hashSecret(SECRET));
    expect(moved).toHaveLength(0);
  });

  it("refuses a link the wallet didn't sign for, can't cover, or that is out of bounds", async () => {
    const { links } = await setup();
    await expect(links.create(await signed("10", { signFor: "9" }))).rejects.toThrow("signature");
    await expect(links.create(await signed("1"))).rejects.toThrow("at least");
    await expect(links.create(await signed("500"))).rejects.toThrow("at most");
    await expect(links.create(await signed("10", { seconds: 60 }))).rejects.toThrow("lasts between");
    const poor = await setup({ holds: units("USDT", "3") });
    await expect(poor.links.create(await signed("10"))).rejects.toThrow("holds less");
  });

  it("pays whoever opens it, in the currency they pick, once", async () => {
    const { links, moved, f, store } = await setup();
    const link = await links.create(await signed("10"));
    await expect(links.claim(link.id, { secret: "not-the-secret-not-the", to: "cNGN", recipient: FRIEND, orderId: orderId() })).rejects.toMatchObject({ status: 403 });
    expect(moved).toHaveLength(0);

    const order = await links.claim(link.id, { secret: SECRET, to: "cNGN", recipient: FRIEND, orderId: orderId() });
    expect(order).toMatchObject({ status: "done", from: "USDT", to: "cNGN", payer: sender.address.toLowerCase(), recipient: FRIEND.toLowerCase() });
    expect(moved).toEqual([expect.objectContaining({ from: sender.address, value: units("USDT", "10") })]);
    expect(f.transfers.at(-1)).toMatchObject({ code: "cNGN", to: FRIEND });
    expect(f.transfers.at(-1)!.amount).toBeGreaterThanOrEqual(BigInt(order.minOut));

    await expect(links.claim(link.id, { secret: SECRET, to: "wBRL", recipient: FRIEND, orderId: orderId() })).rejects.toMatchObject({ status: 409 });
    expect(moved).toHaveLength(1);
    const seen = await links.view(link.id);
    expect(seen).toMatchObject({ state: "claimed", collected: { to: "cNGN", status: "done" } });
    expect((await store.link(link.id))!.orderId).toBe(order.id);
  });

  it("stays open when the sender's wallet won't release the money", async () => {
    const { links, store } = await setup({ reverts: true });
    const link = await links.create(await signed("10"));
    const id = orderId();
    await expect(links.claim(link.id, { secret: SECRET, to: "cNGN", recipient: FRIEND, orderId: id })).rejects.toMatchObject({ status: 409 });
    expect((await links.view(link.id)).state).toBe("open");
    expect((await store.order(id))!.status).toBe("awaiting_payment");
  });

  it("can't be collected in the currency it already carries, after it is cancelled, or once it has run out", async () => {
    const { links, moved, store } = await setup();
    const link = await links.create(await signed("10"));
    await expect(links.claim(link.id, { secret: SECRET, to: "USDT", recipient: FRIEND, orderId: orderId() })).rejects.toThrow("currencies we change");
    await expect(links.cancel(link.id, "someone-else-someone-el")).rejects.toMatchObject({ status: 403 });
    await links.cancel(link.id, SECRET);
    expect((await store.link(link.id))!.auth).toBeNull();
    await expect(links.claim(link.id, { secret: SECRET, to: "cNGN", recipient: FRIEND, orderId: orderId() })).rejects.toMatchObject({ status: 410 });

    const late = await links.create(await signed("10", { seconds: 2 * 3600 }));
    await (store as unknown as { db: { query(q: string, p: unknown[]): Promise<unknown> } }).db.query("update links set expires_at = $2 where id = $1", [late.id, Date.now() - 1000]);
    expect((await links.view(late.id)).state).toBe("expired");
    await expect(links.claim(late.id, { secret: SECRET, to: "cNGN", recipient: FRIEND, orderId: orderId() })).rejects.toMatchObject({ status: 410 });
    expect(moved).toHaveLength(0);
  });
});
