import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CurrencyMark } from "../components/CurrencyMark";
import { TLink } from "../components/Transition";
import { api, type AppConfig, type CashOutCountry, type CashOutMethod } from "../lib/api";
import { useI18n, type Key } from "../lib/i18n";
import { useOutLink } from "../lib/minipay";
import "./app.css";
import "./CashOut.css";

// The address names the country, so a link to one country can be shared and found by search.
const SLUGS: Record<string, string> = { NG: "nigeria", KE: "kenya", GH: "ghana", AR: "argentina", BR: "brazil", MX: "mexico", CO: "colombia" };
const FLAG: Record<string, string> = { NG: "cNGN", KE: "KES", GH: "GHS", AR: "wARS", BR: "wBRL", MX: "wMXN", CO: "wCOP" };
const METHOD: Record<CashOutMethod, Key> = {
  bank: "cash.method.bank",
  mobile_money: "cash.method.mobile_money",
  mercado_pago: "cash.method.mercado_pago",
  pix: "cash.method.pix",
  airtime: "cash.method.airtime",
  spei: "cash.method.spei",
  bre_b: "cash.method.bre_b",
};

const ANSWER: Record<string, Key> = {
  fonbnk_id: "cash.ans.fonbnk_id",
  fonbnk_failed: "cash.ans.fonbnk_failed",
  fonbnk_time: "cash.ans.fonbnk_time",
  ripio_id: "cash.ans.ripio_id",
  copby_failed: "cash.ans.copby_failed",
  copby_breb_time: "cash.ans.copby_breb_time",
  unknown: "cash.ans.unknown",
};
const ASKED = [
  ["id", "cash.ask.id"],
  ["failed", "cash.ask.failed"],
  ["time", "cash.ask.time"],
] as const;
const BASIS: Record<string, Key> = { docs: "cash.basis.docs", stated: "cash.basis.stated", seen: "cash.basis.seen" };
const CHECKED: Record<string, Key> = { menu: "cash.checked.menu", first_screen: "cash.checked.firstScreen", identity_check: "cash.checked.identity" };

export function CashOut() {
  const { t, locale } = useI18n();
  const { country: slug } = useParams();
  const navigate = useNavigate();
  const out = useOutLink();
  const [countries, setCountries] = useState<CashOutCountry[] | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [hold, setHold] = useState("USDT");
  const [through, setThrough] = useState<number | null>(null);

  useEffect(() => {
    api.cashOut().then((r) => setCountries(r.countries)).catch(() => setFailed(true));
    void api.config().then(setConfig).catch(() => {});
  }, []);

  const country = useMemo(() => countries?.find((c) => SLUGS[c.code] === slug) ?? countries?.[0] ?? null, [countries, slug]);
  const route = country?.routes[0] ?? null;
  const takes = route?.accepts[0] ?? "USDT";
  const direct = Boolean(route?.accepts.includes(hold));
  const holdable = useMemo(() => (config?.currencies ?? []).filter((c) => c.enabled && c.payIn !== false), [config]);
  const label = (code: string) => config?.currencies.find((c) => c.code === code)?.label ?? code;
  const names = useMemo(() => new Intl.DisplayNames(locale, { type: "region" }), [locale]);
  const place = country ? (names.of(country.code) ?? country.name) : "";
  const money = (n: number, digits = n < 1000 ? 2 : 0) => (country ? new Intl.NumberFormat(locale, { style: "currency", currency: country.currency, maximumFractionDigits: digits }).format(n) : "");

  // Where the provider takes local money, what a dollar becomes on the way there is Cruce's own price.
  useEffect(() => {
    setThrough(null);
    if (!route || route.accepts.includes("USDT")) return;
    const stop = new AbortController();
    api
      .quote("USDT", takes, "100", null, stop.signal)
      .then(({ quote }) => setThrough(Number(quote.display.out) / 100))
      .catch(() => {});
    return () => stop.abort();
  }, [route, takes]);

  if (failed) {
    return (
      <div className="page wrap cash">
        <h1 className="display page-title">{t("cash.title")}</h1>
        <p className="lead">{t("cash.failed")}</p>
      </div>
    );
  }

  return (
    <div className="page wrap cash">
      <p className="eyebrow">{t("cash.eyebrow")}</p>
      <h1 className="display page-title">{t("cash.title")}</h1>
      <p className="lead">{t("cash.lead")}</p>

      <div className="chips" role="tablist" aria-label={t("cash.country")}>
        {(countries ?? []).map((c) => (
          <button key={c.code} type="button" role="tab" aria-selected={c.code === country?.code} className={`chip${c.code === country?.code ? " is-on" : ""}`} onClick={() => navigate(`/cash-out/${SLUGS[c.code]}`, { replace: true })}>
            <CurrencyMark code={FLAG[c.code]} />
            {names.of(c.code) ?? c.name}
          </button>
        ))}
      </div>

      {country && route && (
        <>
          <ol className={`cash-steps${direct ? " is-direct" : ""}`} key={`${country.code}:${hold}`}>
            <li className="cash-step">
              <span className="cash-n mono">1</span>
              <h2>{t("cash.hold")}</h2>
              <div className="cash-tokens">
                {holdable.map((c) => (
                  <button key={c.code} type="button" className={`chip chip--sm${c.code === hold ? " is-on" : ""}`} aria-pressed={c.code === hold} onClick={() => setHold(c.code)}>
                    <CurrencyMark code={c.code} />
                    {c.label}
                  </button>
                ))}
              </div>
            </li>

            <li className={`cash-step cash-step--cruce${direct ? " is-skipped" : ""}`}>
              <span className="cash-n mono">2</span>
              <h2>Cruce</h2>
              {direct ? (
                <p>{t("cash.cruce.none", { provider: route.provider, token: label(hold) })}</p>
              ) : (
                <>
                  <p>{t("cash.cruce.change", { from: label(hold), to: label(takes) })}</p>
                  <TLink to={`/?${new URLSearchParams({ from: hold, to: takes })}`} className="ramp-link">
                    {t("cash.cruce.cta", { from: label(hold), to: label(takes) })}
                  </TLink>
                </>
              )}
            </li>

            <li className="cash-step">
              <span className="cash-n mono">3</span>
              <h2>{t("cash.pays", { provider: route.provider })}</h2>
              <p>{route.methods.map((m) => t(METHOD[m])).join(", ")}</p>
              <a className="ramp-link" href={route.url} {...out}>
                {t("cash.open", { provider: route.provider })}
                <span aria-hidden>↗</span>
              </a>
            </li>
          </ol>

          <dl className="cash-facts">
            <div>
              <dt>{t("cash.fact.rate")}</dt>
              <dd>
                {country.reference ? (
                  <>
                    <strong className="mono">{money(country.reference.perDollar)}</strong>
                    <span>{t("cash.rate.ref", { source: country.reference.source, provider: route.provider })}</span>
                  </>
                ) : through ? (
                  <>
                    <strong className="mono">{money(through)}</strong>
                    <span>{t("cash.rate.cruce", { provider: route.provider })}</span>
                  </>
                ) : (
                  <span>{t("cash.rate.none", { provider: route.provider })}</span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t("cash.fact.limits")}</dt>
              <dd>
                {route.limits ? (
                  <>
                    <strong className="mono">
                      {new Intl.NumberFormat(locale).format(route.limits.min)} – {money(route.limits.max, 0)}
                    </strong>
                    <span>{t("cash.limits.body", { provider: route.provider })}</span>
                  </>
                ) : (
                  <span>{t("cash.limits.none", { provider: route.provider })}</span>
                )}
              </dd>
            </div>
            <div>
              <dt>{t("cash.fact.id")}</dt>
              <dd>
                <span>{t("cash.id.body", { provider: route.provider, country: place })}</span>
              </dd>
            </div>
            <div>
              <dt>{t("cash.fact.checked")}</dt>
              <dd>
                <strong className="mono">{new Date(`${route.checked}T00:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}</strong>
                <span>{t(CHECKED[route.reached ?? ""] ?? "cash.checked.body", { provider: route.provider })}</span>
              </dd>
            </div>
          </dl>

          {route.answers && (
            <dl className="cash-facts cash-asked">
              {ASKED.map(([part, title]) => {
                const answer = route.answers![part];
                return (
                  <div key={part}>
                    <dt>{t(title)}</dt>
                    <dd>
                      <span>{ANSWER[answer.code] ? t(ANSWER[answer.code], { provider: route.provider }) : answer.text}</span>
                      {BASIS[answer.basis] && <em className="cash-basis">{t(BASIS[answer.basis], { provider: route.provider })}</em>}
                    </dd>
                  </div>
                );
              })}
            </dl>
          )}

          <p className="note cash-note">{t("cash.note", { provider: route.provider })}</p>
        </>
      )}

      <section className="cash-dev">
        <h2 className="display">{t("cash.dev.title")}</h2>
        <p>{t("cash.dev.body")}</p>
        <a className="mono" href="/api/cashout">
          GET /api/cashout
        </a>
      </section>
    </div>
  );
}
