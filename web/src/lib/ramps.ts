// Ripio's ramp turns wARS and wBRL on Celo into pesos and reais at a local account, and back.
// Ripio checks the person's ID and needs an account in that country, so each link names it.
// Only the parameters Ripio's page is known to read are passed: an amount breaks it.

const RAMP = "https://ramp.ripio.com";

interface Ramp {
  country: "AR" | "BR";
  token: string;
}

const RAMPS: Record<string, Ramp> = {
  wARS: { country: "AR", token: "WARS" },
  wBRL: { country: "BR", token: "WBRL" },
};

export const hasRamp = (code: string) => code in RAMPS;

/** Sell the token for local money. Ripio asks for the wallet itself, so none is passed. */
export function cashOutLink(code: string): string | null {
  const r = RAMPS[code];
  return r ? `${RAMP}/off-ramp?${new URLSearchParams({ country: r.country, chain: "42220", token: r.token })}` : null;
}

/** Buy the token with local money, delivered straight to `address`. */
export function addMoneyLink(code: string, address?: string | null): string | null {
  const r = RAMPS[code];
  return r ? `${RAMP}/?${new URLSearchParams({ country: r.country, chain: "42220", token: r.token, ...(address ? { address } : {}) })}` : null;
}

export const rampCountry = (code: string) => RAMPS[code]?.country ?? null;
