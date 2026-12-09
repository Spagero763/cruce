// Reference rates: what a unit of each currency is worth against the dollar off-chain. Two
// layers: the official rate from public feeds, and the street rate (blue, parallel, cripto) that
// people in Argentina and Nigeria actually transact at, read from the boards through buy.
import type { Buy } from "./buy.js";
import type { Store } from "./db.js";

export interface FiatRef {
  official: number | null;
  street: number | null;
  at: number;
}

export interface Reference {
  /** Units of each currency per dollar, using the street rate where there is one. */
  perUsd: Record<string, number>;
  fiats: Record<string, FiatRef>;
  at: number;
}

const OFFICIAL_TTL = 10 * 60_000;
const STREET_TTL = 60 * 60_000;
const FIATS = ["ARS", "BRL", "COP", "MXN", "CLP", "PEN", "NGN", "IDR"];

/** Boards read through a rented browser. Each is a public page with one headline rate. */
const BOARDS: { fiat: string; url: string; ask: string }[] = [
  { fiat: "ARS", url: "https://dolarhoy.com/cotizaciondolarblue", ask: "the dólar blue selling price (venta) in pesos per dollar" },
  { fiat: "BRL", url: "https://dolarhoje.com/dolar-turismo/", ask: "the dólar turismo price in reais per dollar (the sentence 'A cotação do dolar turismo hoje é R$ …')" },
];

export const EXTRACT_PROMPT =
  "You read a currency exchange page and answer with one number only. If the page has several values, pick the one asked for. If you cannot find it, answer 0.";

export function parseNumber(text: string): number | null {
  const m = text.replace(/\s/g, "").match(/\d[\d.,]*/);
  if (!m) return null;
  let s = m[0];
  // 1.650,50 and 1,650.50 both read as 1650.5; 1650 stays 1650.
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** A street rate another agent sells over x402, bought on a schedule instead of read off a board. */
export interface PaidFeed {
  fiat: string;
  source: string;
  everyMs: number;
  read(): Promise<number | null>;
}

export function createRates(store: Store, buy: Buy, fetchFn: typeof fetch = fetch, log = console, feeds: PaidFeed[] = []) {
  async function official(): Promise<Record<string, number>> {
    const cached = await store.getRate<Record<string, number>>("official");
    if (cached && Date.now() - cached.at < OFFICIAL_TTL) return cached.value;
    try {
      const res = await fetchFn("https://open.er-api.com/v6/latest/USD", { signal: AbortSignal.timeout(8_000) });
      const body = (await res.json()) as { rates?: Record<string, number> };
      const rates = Object.fromEntries(FIATS.filter((f) => body.rates?.[f]).map((f) => [f, body.rates![f]]));
      // Argentina publishes its own ladder; the official there is the bank rate, the cripto rate is what wARS trades at.
      const ar = await fetchFn("https://dolarapi.com/v1/dolares", { signal: AbortSignal.timeout(8_000) }).then((r) => r.json()).catch(() => null);
      if (Array.isArray(ar)) {
        const pick = (casa: string) => (ar as { casa: string; venta: number }[]).find((d) => d.casa === casa)?.venta;
        const oficial = pick("oficial");
        if (oficial) rates.ARS = oficial;
        const street: Record<string, number> = {};
        const blue = pick("blue");
        const cripto = pick("cripto");
        if (cripto) street.ARS = cripto;
        else if (blue) street.ARS = blue;
        if (Object.keys(street).length) await store.setRate("street:ARS", { value: street.ARS, source: "dolarapi" });
      }
      // Brazil publishes the tourist dollar, the rate a person pays at a casa de câmbio, as a feed.
      const br = await fetchFn("https://economia.awesomeapi.com.br/json/last/USD-BRLT", { signal: AbortSignal.timeout(8_000) }).then((r) => r.json()).catch(() => null);
      const turismo = Number((br as { USDBRLT?: { ask?: string } } | null)?.USDBRLT?.ask);
      if (turismo > 0 && !(await store.getRate(`street:BRL`))) await store.setRate("street:BRL", { value: turismo, source: "awesomeapi" });
      // The official naira sits several percent under what a dollar fetches in Nigeria. Paycrest
      // publishes what its network pays into a bank account per USD₮ on Celo, which is that rate.
      // A number far from the official one is a broken feed, not a market, so it is left out.
      const ng = await fetchFn("https://api.paycrest.io/v1/rates/USDT/100/NGN?network=celo", { signal: AbortSignal.timeout(8_000) }).then((r) => r.json()).catch(() => null);
      const paid = Number((ng as { data?: string } | null)?.data);
      const held = await store.getRate<{ source?: string }>("street:NGN");
      if (rates.NGN && paid > rates.NGN * 0.8 && paid < rates.NGN * 1.25 && (!held || held.value.source === "paycrest")) {
        await store.setRate("street:NGN", { value: paid, source: "paycrest" });
      }
      if (Object.keys(rates).length) await store.setRate("official", rates);
      return rates;
    } catch (err) {
      log.error("[rates] official", err);
      return cached?.value ?? {};
    }
  }

  async function street(): Promise<Record<string, { value: number; at: number }>> {
    const out: Record<string, { value: number; at: number }> = {};
    for (const f of FIATS) {
      const r = await store.getRate<{ value: number }>(`street:${f}`);
      if (r && Date.now() - r.at < STREET_TTL * 6) out[f] = { value: r.value.value, at: r.at };
    }
    return out;
  }

  return {
    /** Street rate where known, official otherwise. Never throws; an empty reference just disables the drift check. */
    async reference(): Promise<Reference> {
      // In this order: reading the official feeds is also what refreshes some of the street rates.
      const off = await official();
      const st = await street();
      const fiats: Record<string, FiatRef> = {};
      const perUsd: Record<string, number> = { USD: 1 };
      for (const f of FIATS) {
        const o = off[f] ?? null;
        const s = st[f]?.value ?? null;
        if (o === null && s === null) continue;
        fiats[f] = { official: o, street: s, at: st[f]?.at ?? Date.now() };
        perUsd[f] = s ?? o!;
      }
      return { perUsd, fiats, at: Date.now() };
    },

    /** Buys the paid feeds that are due, then reads the boards. Both cost money, so neither runs often. */
    async refreshStreet(): Promise<number> {
      let read = 0;
      for (const f of feeds) {
        // A free reading under the same name doesn't count as this feed's own.
        const r = await store.getRate<{ source?: string }>(`street:${f.fiat}`);
        if (r && r.value.source === f.source && Date.now() - r.at < f.everyMs) continue;
        try {
          const value = await f.read();
          if (value && Number.isFinite(value) && value > 0) {
            await store.setRate(`street:${f.fiat}`, { value, source: f.source });
            read++;
          }
        } catch (err) {
          log.error("[rates] feed", f.fiat, String(err).slice(0, 200));
        }
      }
      const due = [];
      for (const b of BOARDS) {
        const r = await store.getRate<{ source?: string }>(`street:${b.fiat}`);
        if (!r || Date.now() - r.at > STREET_TTL) due.push(b);
      }
      if (!due.length) return read;
      const browser = await buy.rentBrowser(3);
      try {
        await browser.ready();
        for (const b of due) {
          try {
            await browser.open(b.url);
            await browser.command({ action: "wait", milliseconds: 2_500 });
            const text = (await browser.text()).slice(0, 5_000);
            const answer = await buy.complete(EXTRACT_PROMPT, `Question: ${b.ask}\n\nPage:\n${text}`);
            const value = parseNumber(answer);
            if (value) {
              await store.setRate(`street:${b.fiat}`, { value, source: new URL(b.url).hostname });
              read++;
            }
          } catch (err) {
            log.error("[rates] board", b.fiat, String(err).slice(0, 200));
          }
        }
      } finally {
        await browser.close();
      }
      return read;
    },
  };
}

export type Rates = ReturnType<typeof createRates>;
