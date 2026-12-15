import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, parseUnits } from "viem";
import { CurrencyMark } from "../components/CurrencyMark";
import { Arrow, Magnetic } from "../components/Magnetic";
import { Code } from "../components/Code";
import { Note } from "../components/Note";
import { api, type AppConfig, type Currency, type MoneyLink, type Quote } from "../lib/api";
import { explain } from "../lib/explain";
import { money } from "../lib/format";
import { useI18n, type Key, type Lang } from "../lib/i18n";
import { hashSecret, linkUrl, newSecret, random32, rememberLink, sentLinks, serial, type SentLink } from "../lib/links";
import { gsap, prefersReducedMotion, useGSAP } from "../lib/motion";
import { useWallet } from "../lib/wallet";
import "./app.css";
import "./Link.css";

const FUND = ["USDT", "USDC"];
const SHOW = ["cNGN", "wARS", "wBRL", "wCOP"];
const HOME: Record<Lang, string> = { en: "cNGN", es: "wARS", pt: "wBRL" };
const PICKS = ["5", "10", "20", "50"];
const NAME_KEY = "cruce.name";

const TRANSFER = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const saved = (key: string) => {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
};

export function Send() {
  const { t, locale, lang } = useI18n();
  const wallet = useWallet();
  const root = useRef<HTMLDivElement>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [secret, setSecret] = useState(newSecret);
  const [hash, setHash] = useState("");
  const [amount, setAmount] = useState("20");
  const [token, setToken] = useState("USDT");
  const [show, setShow] = useState(HOME[lang]);
  const [name, setName] = useState(() => saved(NAME_KEY));
  const [words, setWords] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [held, setHeld] = useState<Record<string, bigint | null> | null>(null);
  const [busy, setBusy] = useState<"sign" | "seal" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<MoneyLink | null>(null);
  const [sealed, setSealed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [code, setCode] = useState<{ url: string; amount: string } | null>(null);
  const [sent, setSent] = useState<SentLink[]>(sentLinks);
  const [views, setViews] = useState<Record<string, MoneyLink | null>>({});

  useEffect(() => {
    void api.config().then(setConfig).catch(() => {});
  }, []);

  useEffect(() => {
    void hashSecret(secret).then(setHash);
  }, [secret]);

  const cur = useCallback((code: string) => config?.currencies.find((c) => c.code === code) ?? null, [config]);
  const fundable = useMemo(() => FUND.map(cur).filter((c): c is Currency => Boolean(c?.enabled)), [cur]);
  const tok = cur(token) ?? fundable[0] ?? null;
  const dollar = fundable.find((c) => c.code !== token)?.code ?? null;
  const options = useMemo(() => [...SHOW.filter((c) => cur(c)?.enabled), ...(dollar ? [dollar] : [])], [cur, dollar]);
  const shown = cur(options.includes(show) ? show : (options[0] ?? ""));

  const value = useMemo(() => {
    try {
      return tok ? parseUnits(amount || "0", tok.decimals) : 0n;
    } catch {
      return 0n;
    }
  }, [amount, tok]);
  const usd = Number(amount || 0);
  const min = config?.limits.minUsd ?? 2;
  const max = config?.limits.linkMaxUsd ?? 50;
  const days = config?.limits.linkDays ?? 7;
  const inRange = usd >= min && usd <= max;
  const have = held && tok ? (held[tok.code] ?? null) : null;
  const short = have !== null && value > have;

  // What the wallet holds of each dollar it could send, read once it is known.
  useEffect(() => {
    if (!wallet.address || fundable.length === 0) {
      setHeld(null);
      return;
    }
    let live = true;
    void wallet
      .clients()
      .then(({ pub, address }) => pub.multicall({ contracts: fundable.map((c) => ({ address: c.address, abi: erc20Abi, functionName: "balanceOf" as const, args: [address] })) }))
      .then((res) => {
        if (!live) return;
        // A balance that couldn't be read is unknown, not zero: it mustn't block a wallet that has the money.
        const next: Record<string, bigint | null> = {};
        fundable.forEach((c, i) => (next[c.code] = res[i].status === "success" ? (res[i].result as bigint) : null));
        setHeld(next);
        setToken((now) => (next[now] !== 0n ? now : (fundable.find((c) => (next[c.code] ?? 0n) > 0n)?.code ?? now)));
      })
      .catch(() => live && setHeld(null));
    return () => {
      live = false;
    };
  }, [wallet, wallet.address, fundable, made]);

  // The note reads in the receiver's money while the amount is typed.
  useEffect(() => {
    if (!tok || !shown || !inRange || made) {
      if (!made) setQuote(null);
      return;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => {
      api
        .quote(tok.code, shown.code, amount, null, ac.signal)
        .then((q) => !ac.signal.aborted && setQuote(q.quote))
        .catch(() => !ac.signal.aborted && setQuote(null));
    }, 280);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [tok, shown, amount, inRange, made]);

  const refresh = useCallback(() => {
    for (const l of sentLinks().slice(0, 8)) {
      void api
        .link(l.id)
        .then(({ link }) => setViews((v) => ({ ...v, [l.id]: link })))
        .catch(() => setViews((v) => ({ ...v, [l.id]: null })));
    }
  }, []);

  useEffect(refresh, [refresh]);

  // The signature is seen being written before the note turns over.
  useEffect(() => {
    if (!made) return setSealed(false);
    const timer = setTimeout(() => setSealed(true), prefersReducedMotion() ? 0 : 1100);
    return () => clearTimeout(timer);
  }, [made]);

  useGSAP(
    () => {
      if (!config || prefersReducedMotion()) return;
      gsap.fromTo(".l-reveal", { y: 26, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.9, ease: "hold", stagger: 0.07 });
    },
    { scope: root, dependencies: [!!config] },
  );

  useGSAP(
    () => {
      if (!made || prefersReducedMotion()) return;
      gsap.fromTo(".l-sealed > *", { y: 22, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.8, ease: "hold", stagger: 0.08, delay: 1.5 });
    },
    { scope: root, dependencies: [made?.id] },
  );

  async function sign() {
    if (!config || !tok) return;
    setError(null);
    setBusy("sign");
    try {
      const { wallet: w, address } = await wallet.clients();
      const validBefore = Math.floor(Date.now() / 1000) + days * 86_400;
      const nonce = random32();
      const signature = await w.signTypedData({
        account: address,
        domain: { name: tok.domain.name, version: tok.domain.version, chainId: config.chainId, verifyingContract: tok.address },
        types: TRANSFER,
        primaryType: "TransferWithAuthorization",
        message: { from: address, to: config.agent, value, validAfter: 0n, validBefore: BigInt(validBefore), nonce },
      });
      setBusy("seal");
      const from = name.trim();
      const { link } = await api.createLink({
        token: tok.code,
        from: address,
        value: value.toString(),
        validBefore: String(validBefore),
        nonce,
        signature,
        secretHash: hash,
        ...(from ? { name: from } : {}),
        ...(words.trim() ? { note: words.trim() } : {}),
      });
      rememberLink({ id: link.id, secret, token: link.token, amount: link.amount, name: link.name, at: link.createdAt });
      try {
        localStorage.setItem(NAME_KEY, from);
      } catch {
        // storage blocked
      }
      setSent(sentLinks());
      setViews((v) => ({ ...v, [link.id]: link }));
      setMade(link);
    } catch (e) {
      setError(explain(e, t, wallet.isMiniPay));
    } finally {
      setBusy(null);
    }
  }

  const another = () => {
    setMade(null);
    setWords("");
    setSecret(newSecret());
  };

  const copy = (id: string, key: string) => {
    void navigator.clipboard?.writeText(linkUrl(id, key)).then(() => {
      setCopied(id);
      setTimeout(() => setCopied(null), 1600);
    });
  };

  async function cancel(l: SentLink) {
    try {
      const { link } = await api.cancelLink(l.id, l.secret);
      setViews((v) => ({ ...v, [l.id]: link }));
    } catch (e) {
      setError(explain(e, t));
      refresh();
    }
  }

  if (!config || !tok || !shown) return <div className="page wrap" />;

  const fiatName = (c: Currency) => new Intl.DisplayNames(locale, { type: "currency" }).of(c.fiat) ?? c.label;
  const date = (ms: number) => new Date(ms).toLocaleDateString(locale, { day: "numeric", month: "short" });
  const sending = money(value, tok);
  // The note changes currency when the new price is in, so the engraving and the number turn together.
  const struck = (quote && cur(quote.to)) || shown;
  const url = made ? linkUrl(made.id, secret) : "";
  const text = `${t("send.text", { amount: sending })} ${url}`;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const ready = inRange && !short && Boolean(hash) && !busy;

  const stateOf = (v: MoneyLink): string => {
    if (v.state === "open") return v.funded === false ? t("send.state.short") : t("send.state.open", { date: date(v.expiresAt) });
    if (v.state === "claimed" && v.collected) {
      const c = cur(v.collected.to);
      if (v.collected.status === "done" && c && v.collected.out) return t("send.state.claimed", { amount: money(parseUnits(v.collected.out, c.decimals), c) });
      if (v.collected.status === "refunded" || v.collected.status === "refunding") return t("send.state.returned");
      return t("send.state.claiming");
    }
    return t(`send.state.${v.state}` as Key);
  };

  return (
    <div ref={root} className="page wrap send">
      <div className="send-visual">
        <h1 className="display page-title l-reveal" dangerouslySetInnerHTML={{ __html: t("send.title") }} />
        <p className="lead l-reveal">{t("send.lead")}</p>
        <div className="l-reveal">
          <Note
            seed={made?.mark ?? hash.slice(0, 16)}
            code={struck.code}
            amount={quote ? money(quote.estOut, struck) : ""}
            label={t("send.note.label")}
            denom={fiatName(struck)}
            serial={serial(made?.mark ?? hash)}
            name={name.trim() || null}
            signedLabel={t("note.signed")}
            signed={Boolean(made)}
            until={t("note.until", { date: date(made?.expiresAt ?? Date.now() + days * 86_400_000) })}
            face={sealed ? "back" : "front"}
            back={{
              eyebrow: t("back.sender"),
              title: name.trim() ? t("back.title.named", { name: name.trim() }) : t("back.title.anon"),
              words: (made?.note ?? words.trim()) || null,
              hint: t("back.hint"),
            }}
          />
        </div>
        {!made && (
          <div className="l-reveal l-show">
            <span className="l-cap">{t("send.preview")}</span>
            <div className="chips" role="radiogroup">
              {options.map((code) => (
                <button type="button" key={code} role="radio" aria-checked={code === shown.code} className={`chip ${code === shown.code ? "is-on" : ""}`} onClick={() => setShow(code)}>
                  <CurrencyMark code={code} /> {cur(code)!.fiat}
                </button>
              ))}
            </div>
            <p className="note">{t("send.note.sub", { amount: sending })}</p>
          </div>
        )}
      </div>

      <div className="card send-side l-reveal">
        {!made ? (
          <form
            className="l-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready) void sign();
            }}
          >
            <div className="l-amount">
              <label htmlFor="l-amount" className="l-cap">
                {t("send.amount")}
              </label>
              <div className="l-amount-row">
                <span className="display l-amount-sign" aria-hidden>
                  $
                </span>
                <input
                  id="l-amount"
                  className="display"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(",", ".").replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1").slice(0, 7))}
                  placeholder="0"
                />
                <div className="l-tokens" role="radiogroup" aria-label={t("send.from")}>
                  {fundable.map((c) => (
                    <button type="button" key={c.code} role="radio" aria-checked={c.code === tok.code} className={`chip ${c.code === tok.code ? "is-on" : ""}`} onClick={() => setToken(c.code)}>
                      <CurrencyMark code={c.code} /> {c.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="l-picks">
                {PICKS.filter((p) => Number(p) >= min && Number(p) <= max).map((p) => (
                  <button type="button" key={p} className={`l-pick mono ${amount === p ? "is-on" : ""}`} onClick={() => setAmount(p)}>
                    ${p}
                  </button>
                ))}
                {have !== null && !short && <span className="l-have mono">{t("cv.balance", { amount: money(have, tok) })}</span>}
              </div>
              {amount !== "" && !inRange && <p className="form-error">{t("send.range", { min: `$${min}`, max: `$${max}` })}</p>}
              {inRange && short && <p className="form-error">{t("send.short", { have: money(have!, tok), token: tok.label })}</p>}
            </div>

            <label className="field">
              <span>{t("send.name")}</span>
              <input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} placeholder={t("send.name.hint")} autoComplete="given-name" />
            </label>
            <label className="field">
              <span>{t("send.words")}</span>
              <input value={words} maxLength={90} onChange={(e) => setWords(e.target.value)} placeholder={t("send.words.hint")} />
            </label>

            <Magnetic type="submit" disabled={!ready || !wallet.canConnect}>
              {busy === "sign" ? t("send.signing") : busy === "seal" ? t("send.sealing") : wallet.address || wallet.isMiniPay ? t("send.cta") : t("send.cta.connect")}
              {!busy && <Arrow />}
            </Magnetic>
            {error && <p className="form-error">{error}</p>}

            <ul className="l-fine">
              <li>{t("send.fine.stays")}</li>
              <li>{t("send.fine.days", { days })}</li>
              <li>{t("send.fine.fee", { fee: config.limits.feeBps / 100 })}</li>
            </ul>
          </form>
        ) : (
          <div className="l-sealed">
            <h2 className="display l-h2">{t("send.sealed.title")}</h2>
            <p className="note">{t("send.sealed.body", { amount: sending })}</p>
            <button type="button" className="link-box mono l-link" onClick={() => copy(made.id, secret)}>
              {url.replace(/^https?:\/\//, "")}
            </button>
            <div className="row">
              <Magnetic onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener")}>{t("send.whatsapp")}</Magnetic>
              <Magnetic variant="ghost" onClick={() => copy(made.id, secret)}>
                {copied === made.id ? t("send.copied") : t("send.copy")}
              </Magnetic>
            </div>
            <button type="button" className="text-btn" onClick={() => setCode({ url, amount: sending })}>
              {t("send.code")}
            </button>
            {canShare && (
              <button type="button" className="text-btn" onClick={() => void navigator.share({ text }).catch(() => {})}>
                {t("send.share")}
              </button>
            )}
            <p className="order-note">{t("send.care")}</p>
            <button type="button" className="text-btn" onClick={another}>
              {t("send.again")}
            </button>
          </div>
        )}
      </div>

      {sent.length > 0 && (
        <section className="card l-list l-reveal">
          <h2 className="l-cap">{t("send.list")}</h2>
          <ul>
            {sent.slice(0, 8).map((l) => {
              const v = views[l.id];
              const c = cur(l.token);
              if (!c) return null;
              const open = v?.state === "open";
              return (
                <li key={l.id} className="l-row">
                  <span className={`me-dot ${v?.state === "claimed" && v.collected?.status === "done" ? "me-dot--done" : open ? "l-dot--open" : ""}`} />
                  <span className="l-row-main">
                    <span className="display l-row-amount">{money(l.amount, c)}</span>
                    <span className="note">{v ? stateOf(v) : v === null ? t("send.state.gone") : "…"}</span>
                  </span>
                  {open && (
                    <span className="l-row-acts">
                      <button type="button" className="text-btn" onClick={() => copy(l.id, l.secret)}>
                        {copied === l.id ? t("send.copied") : t("send.copy")}
                      </button>
                      <button type="button" className="text-btn" onClick={() => setCode({ url: linkUrl(l.id, l.secret), amount: money(l.amount, c) })}>
                        {t("send.code.short")}
                      </button>
                      <button type="button" className="text-btn" onClick={() => void cancel(l)}>
                        {t("send.cancel")}
                      </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {code && <Code url={code.url} title={t("send.code.title", { amount: code.amount })} body={t("send.code.body")} close={t("send.code.close")} onClose={() => setCode(null)} />}
    </div>
  );
}
