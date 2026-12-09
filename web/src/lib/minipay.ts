import { useWallet } from "./wallet";

// MiniPay's own screen for topping up. It takes these three dollars and nothing else.
const ADD_CASH = (import.meta.env.VITE_MINIPAY_ADD_CASH as string | undefined) ?? "https://link.minipay.xyz/add_cash";
const SHOWN: Record<string, string> = { USDT: "USDT", USDC: "USDC", USDm: "USDM" };

export const addCashLink = (code: string) => (SHOWN[code] ? `${ADD_CASH}?tokens=${SHOWN[code]}` : null);

/** MiniPay lists only its three dollars, so anything else a person receives there is out of sight. */
export const shownInMiniPay = (code: string) => code in SHOWN;

/** MiniPay has no tabs: a link there opens in the same view. Everywhere else it opens beside the page. */
export function useOutLink(): { target?: "_blank"; rel?: string } {
  return useWallet().isMiniPay ? {} : { target: "_blank", rel: "noopener noreferrer" };
}
