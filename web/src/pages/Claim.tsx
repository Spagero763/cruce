import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { parseUnits } from "viem";
import { CurrencyMark } from "../components/CurrencyMark";
import { Arrow, Magnetic } from "../components/Magnetic";
import { Note, type NoteTone } from "../components/Note";
import { Rail, type Stop } from "../components/Rail";
import { TLink } from "../components/Transition";
import { api, ApiError, type AppConfig, type CashOutCountry, type Currency, type MoneyLink, type Order, type Quote } from "../lib/api";
import { explain } from "../lib/explain";
import { money, shortAddress } from "../lib/format";
import { useI18n, type Key } from "../lib/i18n";
import { guessCountry, LOCAL_OF, random32, serial, SLUG_OF } from "../lib/links";
import { shownInMiniPay } from "../lib/minipay";
import { Flip, gsap, prefersReducedMotion, useGSAP } from "../lib/motion";
import { useWallet } from "../lib/wallet";
import { NotFound } from "./NotFound";
import "./app.css";
import "./Link.css";

const LOCALS = ["cNGN", "wARS", "wBRL", "wCOP"];
const DOLLARS = ["USDT", "USDC"];
const SECRET = /^[A-Za-z0-9_-]{16,64}$/;
const ENDED = new Set(["done", "refunded", "attention"]);

export function Claim() {
  const { id = "" } = useParams();
  const { t, locale } = useI18n();
  const wallet = useWallet();
  const root = useRef<HTMLDivElement>(null);
  const lifted = useRef<Flip.FlipState | null>(null);
  const secret = useMemo(() => location.hash.slice(1), []);
  const country = useMemo(guessCountry, []);
  const [link, setLink] = useState<MoneyLink | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [places, setPlaces] = useState<CashOutCountry[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [opened, setOpened] = useState(false);
  const [to, setTo] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [paste, setPaste] = useState(false);
  const [address, setAddress] = useState("");
  const [following, setFollowing] = useState<string | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => api.link(id).then(({ link: l }) => (setLink(l), l)), [id]);

  useEffect(() => {
    load().catch(() => setMissing(true));
    void api.config().then(setConfig).catch(() => {});
    void api.cashOut().then((r) => setPlaces(r.countries)).catch(() => setPlaces([]));
  }, [load]);

  const cur = useCallback((code: string) => config?.currencies.find((c) => c.code === code) ?? null, [config]);
  const place = places?.find((p) => p.code === country) ?? null;
  const routeFor = useCallback((code: string) => place?.routes.find((r) => r.accepts.includes(code)) ?? null, [place]);

  const options = useMemo(() => {
    if (!link || !config) return [];
    const dollar = DOLLARS.find((d) => d !== link.token && cur(d)?.enabled);
    return [...LOCALS, ...(dollar ? [dollar] : [])].filter((c) => c !== link.token && cur(c)?.enabled);
  }, [link, config, cur]);

  // Start on the money this person can do something with: what pays out where they are, else their own.
  useEffect(() => {
    if (to || options.length === 0 || !places) return;
    const local = country ? LOCAL_OF[country] : null;
    const dollar = options.find((c) => DOLLARS.includes(c)) ?? null;
    const first = [local, dollar].find((c) => c && options.includes(c) && routeFor(c)) ?? (local && options.includes(local) ? local : (dollar ?? options[0]));
    setTo(first);
  }, [options, to, country, routeFor, places]);

  // A phone buzzes once when the money has landed, where phones allow it.
  const landedNow = order?.status === "done";
  useEffect(() => {
    if (landedNow) navigator.vibrate?.(18);
  }, [landedNow]);

  const tc = to ? cur(to) : null;

  useEffect(() => {
    if (!link || !tc || link.state !== "open" || following) return;
    const ac = new AbortController();
    api
      .quote(link.token, tc.code, link.display, null, ac.signal)
      .then((q) => !ac.signal.aborted && setQuote(q.quote))
      .catch(() => !ac.signal.aborted && setQuote(null));
    return () => ac.abort();
  }, [link, tc, following]);

  // Once collecting has started the page follows the order, whether or not the first request survives.
  useEffect(() => {
    if (!following) return;
    let nudged = 0;
    let seen = false;
    const began = Date.now();
    const timer = setInterval(() => {
      api
        .order(following)
        .then(({ order: o }) => {
          seen = true;
          setOrder(o);
          if (ENDED.has(o.status)) {
            clearInterval(timer);
            setBusy(false);
            void load().catch(() => {});
          } else if (o.status !== "awaiting_payment" && Date.now() - o.updatedAt > 30_000 && Date.now() - nudged > 30_000) {
            nudged = Date.now();
            void api.resume(o.id).catch(() => {});
          }
        })
        .catch(() => {
          // Never created: the request didn't arrive, so the note is still there to collect.
          if (seen || Date.now() - began < 45_000) return;
          clearInterval(timer);
          setFollowing(null);
          setBusy(false);
          setError(t("err.offline"));
        });
    }, 2_000);
    return () => clearInterval(timer);
  }, [following, load, t]);

  useGSAP(
    () => {
      if (!link || prefersReducedMotion()) return;
      gsap.fromTo(".c-note", { y: 40, autoAlpha: 0, rotate: -3 }, { y: 0, autoAlpha: 1, rotate: 0, duration: 1.1, ease: "hold" });
    },
    { scope: root, dependencies: [!!link] },
  );

  // Sealed, the note sits in the middle of the screen. Opened, it travels up to make room for the choices.
  const open = () => {
    const note = root.current?.querySelector(".c-note");
    if (note && !prefersReducedMotion()) lifted.current = Flip.getState(note);
    setOpened(true);
  };

  useGSAP(
    () => {
      if (!lifted.current) return;
      Flip.from(lifted.current, { duration: 1, ease: "power3.inOut" });
      lifted.current = null;
    },
    { scope: root, dependencies: [opened] },
  );

  if (missing) return <NotFound />;
  if (!link || !config) return <div className="page wrap" />;

  const tok = cur(link.token)!;
  const from = link.name ?? t("claim.sender");
  const whole = SECRET.test(secret);
  const fiatName = (c: Currency) => new Intl.DisplayNames(locale, { type: "currency" }).of(c.fiat) ?? c.label;
  const placeName = country ? (new Intl.DisplayNames(locale, { type: "region" }).of(country) ?? country) : "";
  const date = (ms: number) => new Date(ms).toLocaleDateString(locale, { day: "numeric", month: "short" });

  const collected = order ?? null;
  const past = link.collected;
  const done = collected?.status === "done" || (past?.status === "done" && !following);
  const returned = ["refunded", "refunding"].includes(collected?.status ?? past?.status ?? "");
  const stuck = (collected?.status ?? past?.status) === "attention";
  const mine = Boolean(following);
  const sealed = link.state === "open" && whole && !opened && !mine && link.funded !== false;
  const choosing = link.state === "open" && whole && opened && !mine && link.funded !== false;

  // While choosing, the note changes currency when the new price is in, so engraving and number turn together.
  const struckIn = cur(collected?.to ?? past?.to ?? quote?.to ?? to ?? "") ?? tc ?? tok;
  const priced = Boolean(quote && tc && quote.to === tc.code);
  const landed = collected?.out ?? (past?.out ? parseUnits(past.out, struckIn.decimals).toString() : null);
  const amount = landed ? money(landed, struckIn) : mine && collected ? money(collected.estOut, struckIn) : choosing || sealed ? (quote && quote.to === struckIn.code ? money(quote.estOut, struckIn) : "") : money(link.amount, tok);
  const shownCur = landed || mine || choosing || sealed ? struckIn : tok;

  const tone: NoteTone = done ? "landed" : returned || stuck || link.state === "expired" || link.state === "cancelled" || link.funded === false ? "problem" : mine || link.state === "claiming" ? "moving" : "waiting";

  const stops: Stop[] = [];
  if (mine) {
    const o = collected;
    stops.push({ label: t("claim.rail.release", { name: from }), tx: o?.paidTx, state: o?.paidTx ? "done" : "active" });
    let active = false;
    for (const leg of o?.legs ?? []) {
      const ok = Boolean(leg.out);
      const now = !ok && !active && o?.status === "swapping";
      if (now) active = true;
      stops.push({ label: t("order.rail.leg", { from: cur(leg.from)!.label, to: cur(leg.to)!.label }), tx: leg.tx, state: ok ? "done" : now ? "active" : "pending" });
    }
    if (returned || stuck) stops.push({ label: t("order.rail.refund"), tx: o?.refundTx, state: o?.status === "refunded" ? "done" : stuck ? "problem" : "active" });
    else stops.push({ label: t("claim.rail.payout"), tx: o?.payoutTx, state: o?.payoutTx ? "done" : o?.status === "paying_out" ? "active" : "pending" });
  }
  const inked = mine ? (done ? 1 : Math.max(0.12, stops.filter((s) => s.state === "done").length / Math.max(1, stops.length))) : 1;

  const pasted = /^0x[0-9a-fA-F]{40}$/.test(address);
  const route = tc ? routeFor(tc.code) : null;
  const about = tc?.kind === "dollar" && place?.reference && quote && quote.to === tc.code ? new Intl.NumberFormat(locale, { style: "currency", currency: place.currency, currencyDisplay: "narrowSymbol", maximumFractionDigits: 0 }).format(Number(quote.display.out) * place.reference.perDollar) : null;

  async function collect() {
    if (!tc) return;
    setError(null);
    let recipient: string;
    try {
      recipient = paste ? address : (wallet.address ?? (await wallet.connect()));
    } catch (e) {
      setError(explain(e, t, wallet.isMiniPay));
      return;
    }
    const orderId = random32();
    setBusy(true);
    setFollowing(orderId);
    try {
      const { order: o } = await api.claimLink(id, { secret, to: tc.code, recipient, orderId });
      setOrder(o);
      if (ENDED.has(o.status)) {
        setBusy(false);
        void load().catch(() => {});
      }
    } catch (e) {
      // A refusal means nothing started. A dropped connection doesn't: the order may be running, so keep watching it.
      if (e instanceof ApiError) {
        setFollowing(null);
        setBusy(false);
        setOrder(null);
        setError(explain(e, t, wallet.isMiniPay));
        void load().catch(() => {});
      }
    }
  }

  const problem: Key | null = !whole
    ? "claim.state.incomplete"
    : returned
      ? "claim.state.returned"
      : stuck
        ? "claim.state.attention"
        : link.state === "expired"
          ? "claim.state.expired"
          : link.state === "cancelled"
            ? "claim.state.cancelled"
            : link.state === "claiming" && !mine
              ? "claim.state.claiming"
              : link.state === "claimed" && !mine && !returned
                ? "claim.state.claimed"
                : link.state === "open" && link.funded === false
                  ? "claim.state.unfunded"
                  : null;

  const explorer = config.explorer;
  const payoutTx = collected?.payoutTx ?? past?.payoutTx ?? null;

  return (
    <div ref={root} className="page wrap claim" data-opened={opened || undefined} data-sealed={sealed || undefined}>
      <h1 className="sr-only">{t("claim.h1")}</h1>

      <div className="c-note">
        <Note
          seed={link.mark}
          code={shownCur.code}
          amount={sealed ? amount.replace(/\d/g, "0") : amount}
          label={done ? t("claim.label.done") : link.state === "open" || mine ? t("claim.label") : t("claim.label.was")}
          denom={fiatName(shownCur)}
          sub={link.name ? null : t("claim.sub", { name: shortAddress(link.sender) })}
          serial={serial(link.mark)}
          name={link.name}
          signedLabel={t("note.signed")}
          until={link.state === "open" && !mine ? t("note.until", { date: date(link.expiresAt) }) : null}
          face={sealed ? "back" : "front"}
          tone={tone}
          inked={inked}
          stamp={done ? t("claim.stamp") : returned ? t("claim.stamp.returned") : null}
          back={{ eyebrow: t("back.eyebrow"), title: link.name ? t("back.title.named", { name: link.name }) : t("back.title.anon"), words: link.note, hint: t("back.hint") }}
          onOpen={open}
        />
      </div>

      {sealed && (
        <div className="c-open c-reveal">
          <Magnetic onClick={open}>
            {t("claim.open")} <Arrow />
          </Magnetic>
          <p className="order-fine">{t("claim.sealed.fine")}</p>
        </div>
      )}

      {choosing && tc && (
        <div className="card c-card c-reveal">
          <div>
            <span className="l-cap">{t("claim.take")}</span>
            <div className="chips c-chips" role="radiogroup">
              {options.map((code) => (
                <button type="button" key={code} role="radio" aria-checked={code === tc.code} className={`chip ${code === tc.code ? "is-on" : ""}`} onClick={() => setTo(code)} disabled={busy}>
                  <CurrencyMark code={code} /> {cur(code)!.kind === "dollar" ? cur(code)!.label : cur(code)!.fiat}
                </button>
              ))}
            </div>
            {about && <p className="note c-about">{t("claim.about", { amount: about, source: place!.reference!.source })}</p>}
            {route && <p className="note c-about">{t("claim.route", { provider: route.provider, country: placeName })}</p>}
            {wallet.isMiniPay && !paste && !shownInMiniPay(tc.code) && <p className="note c-about">{t("minipay.unseen", { token: tc.label })}</p>}
          </div>

          <div className="c-where">
            <span className="l-cap">{t("claim.where")}</span>
            {paste ? (
              <label className="field c-field">
                <input className="mono" value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder="0x…" spellCheck={false} autoComplete="off" aria-label={t("claim.address")} />
              </label>
            ) : (
              <p className="c-wallet">{wallet.address ? (wallet.isMiniPay ? t("claim.wallet.minipay") : t("claim.wallet.you", { address: shortAddress(wallet.address) })) : t("claim.signin.note")}</p>
            )}
            {!wallet.isMiniPay && (
              <button type="button" className="text-btn" onClick={() => setPaste((p) => !p)}>
                {paste ? t("claim.paste.back") : t("claim.paste")}
              </button>
            )}
          </div>

          <div className="order-action">
            <Magnetic onClick={() => void collect()} disabled={busy || !priced || (paste ? !pasted : !wallet.canConnect)}>
              {paste || wallet.address || wallet.isMiniPay ? t("claim.cta", { amount: priced ? money(quote!.estOut, tc) : tc.label }) : t("claim.cta.connect")}
            </Magnetic>
            <p className="order-fine">{t("claim.fine", { fee: config.limits.feeBps / 100 })}</p>
          </div>
          {error && <p className="form-error">{error}</p>}
        </div>
      )}

      {mine && (
        <div className="card c-card c-reveal">
          {done ? (
            <div>
              <h2 className="display l-h2">{t("claim.done.title")}</h2>
              <p className="note">{t("claim.done.body", { amount, token: struckIn.label })}</p>
            </div>
          ) : (
            !returned && !stuck && <h2 className="display l-h2">{t("claim.collecting")}</h2>
          )}
          <Rail stops={stops} explorer={explorer} viewLabel={t("order.view")} />
        </div>
      )}

      {problem && (!mine || returned || stuck) && (
        <div className="card c-card c-reveal">
          <p className="c-problem">{t(problem, { name: from })}</p>
          {payoutTx && (
            <a className="mono note" href={`${explorer}/tx/${payoutTx}`} target="_blank" rel="noopener noreferrer">
              {t("order.view")} ↗
            </a>
          )}
        </div>
      )}

      {done && mine && routeFor(struckIn.code) && country && (
        <div className="ramp c-reveal c-card">
          <div>
            <p className="ramp-title">{t("claim.next.bank.title")}</p>
            <p className="note">{t("claim.next.bank.body", { provider: routeFor(struckIn.code)!.provider, token: struckIn.label, country: placeName })}</p>
          </div>
          <TLink to={`/cash-out/${SLUG_OF[country]}`} className="ramp-link">
            {t("claim.next.bank.cta")} <Arrow />
          </TLink>
        </div>
      )}

      {(done || (problem && !sealed && !choosing)) && (
        <div className="row c-reveal c-row">
          <Magnetic to="/send" variant="ink">
            {t("claim.next.send")} <Arrow />
          </Magnetic>
          {mine && wallet.address && (
            <Magnetic to="/me" variant="ghost">
              {t("claim.next.me")}
            </Magnetic>
          )}
        </div>
      )}
    </div>
  );
}
