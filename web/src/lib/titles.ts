const PLACES: Record<string, string> = { nigeria: "Nigeria", kenya: "Kenya", ghana: "Ghana", argentina: "Argentina", brazil: "Brazil", mexico: "Mexico", colombia: "Colombia" };

export const cashOutTitle = (slug?: string) =>
  slug && PLACES[slug] ? `Cash out stablecoins on Celo in ${PLACES[slug]} · Cruce` : "Cash out to a bank or phone wallet · Cruce";
