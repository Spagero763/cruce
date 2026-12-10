import { lazy, StrictMode, Suspense, useEffect } from "react";
import { inject } from "@vercel/analytics";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { Footer, Nav } from "./components/Chrome";
import { TransitionProvider } from "./components/Transition";
import { I18nProvider } from "./lib/i18n";
import { ScrollTrigger, startSmoothScroll } from "./lib/motion";
import { WalletProvider } from "./lib/wallet";
import { cashOutTitle } from "./lib/titles";
import { Landing } from "./pages/Landing";
import { NotFound } from "./pages/NotFound";
import "./styles/base.css";
import "./styles/minipay.css";

const Order = lazy(() => import("./pages/Order").then((m) => ({ default: m.Order })));
const Me = lazy(() => import("./pages/Me").then((m) => ({ default: m.Me })));
const Developers = lazy(() => import("./pages/Developers").then((m) => ({ default: m.Developers })));
const CashOut = lazy(() => import("./pages/CashOut").then((m) => ({ default: m.CashOut })));
const Send = lazy(() => import("./pages/Send").then((m) => ({ default: m.Send })));
const Claim = lazy(() => import("./pages/Claim").then((m) => ({ default: m.Claim })));
const Help = lazy(() => import("./pages/Docs").then((m) => ({ default: m.Help })));
const Privacy = lazy(() => import("./pages/Docs").then((m) => ({ default: m.Privacy })));
const Terms = lazy(() => import("./pages/Docs").then((m) => ({ default: m.Terms })));

const TITLES: Record<string, string> = {
  "/": "Cruce · change pesos, reais, naira and dollars on Celo in seconds",
  "/developers": "Cruce for developers · one call quotes, one payment settles, a third of the fee is yours",
  "/me": "Your money · Cruce",
  "/send": "Send money as a link · Cruce",
  "/help": "Help · Cruce",
  "/privacy": "Privacy · Cruce",
  "/terms": "Terms · Cruce",
};
const WITH_FOOTER = ["/", "/help", "/privacy", "/terms"];
const CASH = "/cash-out";
const LINK = "/l/";

function Shell() {
  const { pathname, hash } = useLocation();

  useEffect(() => {
    startSmoothScroll();
  }, []);

  useEffect(() => {
    requestAnimationFrame(() => ScrollTrigger.refresh());
    document.title = TITLES[pathname] ?? (pathname.startsWith(CASH) ? cashOutTitle(pathname.split("/")[2]) : pathname.startsWith("/o/") ? "Your conversion · Cruce" : pathname.startsWith(LINK) ? "Money for you · Cruce" : "Cruce");
    // After the # of a money link sits its secret, not a section of the page.
    if (!hash || pathname.startsWith(LINK)) return;
    // A page that loads on demand isn't drawn yet when the address changes, so the section is looked for until it is.
    let tries = 0;
    let timer = 0;
    const seek = () => {
      const el = document.querySelector(hash);
      if (el) el.scrollIntoView();
      else if (tries++ < 60) timer = window.setTimeout(seek, 50);
    };
    seek();
    return () => clearTimeout(timer);
  }, [pathname, hash]);

  return (
    <>
      <Nav />
      <main>
        <Suspense fallback={<div className="page" />}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/o/:id" element={<Order />} />
            <Route path="/me" element={<Me />} />
            <Route path="/send" element={<Send />} />
            <Route path="/l/:id" element={<Claim />} />
            <Route path="/developers" element={<Developers />} />
            <Route path="/cash-out/:country?" element={<CashOut />} />
            <Route path="/help" element={<Help />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </main>
      {(WITH_FOOTER.includes(pathname) || pathname.startsWith(CASH)) && <Footer />}
      <div className="grain" aria-hidden />
    </>
  );
}

// A money link carries its secret after the #, and its id is one person's: neither belongs in page counts.
inject({ beforeSend: (e) => (e.url.includes("/l/") ? { ...e, url: e.url.split("#")[0].replace(/\/l\/[^/?]+/, "/l/note") } : e) });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <I18nProvider>
        <WalletProvider>
          <TransitionProvider>
            <Shell />
          </TransitionProvider>
        </WalletProvider>
      </I18nProvider>
    </BrowserRouter>
  </StrictMode>,
);
