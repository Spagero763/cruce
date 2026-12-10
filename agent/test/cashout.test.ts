import { describe, expect, it } from "vitest";
import { createCashOut } from "../src/cashout.js";

const answering = (data: unknown, ok = true) => (async () => ({ ok, json: async () => ({ data }) })) as unknown as typeof fetch;

describe("the cash-out map", () => {
  it("lists every country with a provider link on Celo and reads a comparison rate where one is published", async () => {
    const countries = await createCashOut(answering("1470.5")).countries();
    expect(countries.map((c) => c.code)).toEqual(["NG", "KE", "GH", "AR", "BR", "MX", "CO"]);
    const ng = countries[0];
    expect(ng.routes[0].url).toBe("https://pay.fonbnk.com/offramp?network=CELO&asset=USDT&countryIsoCode=NG");
    expect(ng.reference?.perDollar).toBe(1470.5);
    const ar = countries[3];
    expect(ar.routes[0].url).toBe("https://ramp.ripio.com/off-ramp?country=AR&chain=42220&token=WARS");
    expect(ar.routes[0].accepts).toEqual(["wARS"]);
    expect(ar.reference).toBeNull();
    expect(ar.routes[0].reached).toBe("first_screen");
    expect(countries[4].routes[0]).toMatchObject({ checked: "2026-12-10", reached: "identity_check" });
  });

  it("answers the ID, failed payout and timing questions only as far as they are known", async () => {
    const countries = await createCashOut(answering("1470.5")).countries();
    const [ng, , , ar, br] = countries.map((c) => c.routes[0].answers);
    expect(Object.values(ng).map((a) => a.basis)).toEqual(["docs", "docs", "docs"]);
    expect(br.id.basis).toBe("seen");
    expect([ar.id, ar.failed, ar.time, br.failed, br.time].map((a) => a.basis)).toEqual(Array(5).fill("unknown"));
    const mx = countries[5].routes[0];
    expect(mx).toMatchObject({ provider: "Cop By", reached: "menu", accepts: ["USDC", "USDT"], methods: ["spei"] });
    expect([mx.answers.id.basis, mx.answers.failed.basis, mx.answers.time.basis]).toEqual(["unknown", "stated", "unknown"]);
  });

  it("shows no comparison rather than a wrong one when the source fails", async () => {
    const failing = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    expect((await createCashOut(failing).countries())[0].reference).toBeNull();
    expect((await createCashOut(answering("nonsense")).countries())[0].reference).toBeNull();
  });
});
