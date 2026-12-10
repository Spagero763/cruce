// Where a token on Celo becomes money in a bank account or on a phone, country by country.
// Cruce pays nobody out itself: every route ends on a licensed provider's own page, and that
// provider checks the person's ID. A country is listed only once its link was opened and seen
// to land on the right token, network and country; `checked` is the day that was done and
// `reached` is how far into the provider's own flow anyone got.
import type { CurrencyCode } from "./currencies.js";

export type Method = "bank" | "mobile_money" | "mercado_pago" | "pix" | "airtime" | "spei" | "bre_b";

/** `docs` is the provider's documentation, `stated` is what its people have said in public, `seen` is something a person watched happen, `unknown` is none of these yet. */
export interface Answer {
  code: string;
  basis: "docs" | "stated" | "seen" | "unknown";
  text: string;
}

const UNKNOWN: Answer = { code: "unknown", basis: "unknown", text: "Not checked yet." };

export interface CashOutRoute {
  provider: "Fonbnk" | "Ripio" | "Cop By";
  url: string;
  /** What the provider takes on Celo. Anything else has to be changed into the first of these. */
  accepts: CurrencyCode[];
  methods: Method[];
  /** The provider's own per-order limits in local money, where it publishes them. */
  limits: { min: number; max: number } | null;
  docs: string;
  checked: string;
  reached: "landing" | "menu" | "first_screen" | "identity_check";
  /** What people ask a wallet's support desk: the ID check, a payout that fails, and how long one takes. */
  answers: { id: Answer; failed: Answer; time: Answer };
}

export interface CashOutCountry {
  code: string;
  name: string;
  currency: string;
  routes: CashOutRoute[];
  /** Local money per dollar from a public source, for comparison. The provider shows its own before the person confirms. */
  reference: { perDollar: number; source: string; at: number } | null;
}

const fonbnk = (country: string, methods: Method[], limits: CashOutRoute["limits"], page: string): CashOutRoute => ({
  provider: "Fonbnk",
  url: `https://pay.fonbnk.com/offramp?${new URLSearchParams({ network: "CELO", asset: "USDT", countryIsoCode: country })}`,
  accepts: ["USDT", "USDC", "USDm"],
  methods,
  limits,
  docs: `https://docs.fonbnk.com/countries/${page}`,
  checked: "2026-12-09",
  reached: "landing",
  answers: {
    id: { code: "fonbnk_id", basis: "docs", text: "Email and a one-time code. Fonbnk's docs say cashing out here needs no ID document. It is a switch Fonbnk sets per country, so it can change." },
    failed: { code: "fonbnk_failed", basis: "docs", text: "Fonbnk's order states include a retry, then a refund. Its docs do not say in which token the refund arrives." },
    time: { code: "fonbnk_time", basis: "docs", text: "Minutes, by Fonbnk's docs for bank transfer and airtime." },
  },
});

const ripio = (country: string, token: CurrencyCode, methods: Method[], checked: string, reached: CashOutRoute["reached"]): CashOutRoute => ({
  provider: "Ripio",
  url: `https://ramp.ripio.com/off-ramp?${new URLSearchParams({ country, chain: "42220", token: token.toUpperCase() })}`,
  accepts: [token],
  methods,
  limits: null,
  docs: "https://ramp.ripio.com",
  checked,
  reached,
  answers: {
    id: reached === "identity_check" ? { code: "ripio_id", basis: "seen", text: "Ripio's identity check comes before the first sale." } : UNKNOWN,
    failed: UNKNOWN,
    time: UNKNOWN,
  },
});

// Cop By is an app, not a link that lands on a country: the payment is picked on its first screen.
const copBy = (methods: Method[], time: Answer): CashOutRoute => ({
  provider: "Cop By",
  url: "https://copby.money",
  accepts: ["USDC", "USDT"],
  methods,
  limits: null,
  docs: "https://forum.celo.org/t/14384",
  checked: "2026-12-10",
  reached: "menu",
  answers: {
    id: UNKNOWN,
    failed: { code: "copby_failed", basis: "stated", text: "Cop By's developer says a transfer the bank rejects is marked failed or refunded, and the dollars return to the same wallet." },
    time,
  },
});

const COUNTRIES: Omit<CashOutCountry, "reference">[] = [
  { code: "NG", name: "Nigeria", currency: "NGN", routes: [fonbnk("NG", ["bank", "airtime"], { min: 5_000, max: 657_618 }, "nigeria")] },
  { code: "KE", name: "Kenya", currency: "KES", routes: [fonbnk("KE", ["mobile_money", "bank", "airtime"], { min: 109, max: 61_772 }, "kenya")] },
  { code: "GH", name: "Ghana", currency: "GHS", routes: [fonbnk("GH", ["mobile_money", "airtime"], null, "ghana")] },
  { code: "AR", name: "Argentina", currency: "ARS", routes: [ripio("AR", "wARS", ["mercado_pago", "bank"], "2026-12-03", "first_screen")] },
  { code: "BR", name: "Brazil", currency: "BRL", routes: [ripio("BR", "wBRL", ["pix"], "2026-12-10", "identity_check")] },
  { code: "MX", name: "Mexico", currency: "MXN", routes: [copBy(["spei"], UNKNOWN)] },
  { code: "CO", name: "Colombia", currency: "COP", routes: [copBy(["bre_b"], { code: "copby_breb_time", basis: "stated", text: "Usually a few minutes, by Cop By's own app." })] },
];

/** Paycrest publishes what its network pays per dollar on Celo. No key, so it is read as is. */
const PAYCREST = "https://api.paycrest.io/v1/rates/USDT/100";
const REFERENCE = new Set(["NGN", "KES", "GHS"]);
const TTL = 5 * 60_000;

export function createCashOut(fetchFn: typeof fetch = fetch) {
  const cache = new Map<string, { value: CashOutCountry["reference"]; until: number }>();

  async function reference(currency: string): Promise<CashOutCountry["reference"]> {
    if (!REFERENCE.has(currency)) return null;
    const hit = cache.get(currency);
    if (hit && hit.until > Date.now()) return hit.value;
    let value: CashOutCountry["reference"] = hit?.value ?? null;
    try {
      const res = await fetchFn(`${PAYCREST}/${currency}?network=celo`, { signal: AbortSignal.timeout(4_000) });
      const perDollar = Number(((await res.json()) as { data?: string }).data);
      if (res.ok && Number.isFinite(perDollar) && perDollar > 0) value = { perDollar, source: "Paycrest", at: Date.now() };
    } catch {
      // A missing comparison is shown as missing; the last good one is kept until a fresh read works.
    }
    cache.set(currency, { value, until: Date.now() + TTL });
    return value;
  }

  return {
    async countries(): Promise<CashOutCountry[]> {
      return Promise.all(COUNTRIES.map(async (c) => ({ ...c, reference: await reference(c.currency) })));
    },
  };
}
