export type IcTab = "desk" | "performance" | "reviews" | "briefings" | "news" | "settings";

export const IC_TABS: readonly IcTab[] = ["desk", "performance", "reviews", "briefings", "news", "settings"] as const;

export type IcPlace = {
  track?: string;
  tab?: IcTab;
  symbol?: string;
  review?: string;
};

export function parseIcHash(fragment: string): IcPlace | null {
  const clean = (fragment || "").replace(/^#/, "");
  if (clean === "ic") return {};
  if (!clean.startsWith("ic?")) return null;
  const params = new URLSearchParams(clean.slice("ic?".length));
  const track = params.get("track")?.trim().toLowerCase() || undefined;
  const rawTab = params.get("tab")?.trim().toLowerCase() || "";
  const tab: IcTab | undefined =
    rawTab === "desk" ||
    rawTab === "performance" ||
    rawTab === "reviews" ||
    rawTab === "briefings" ||
    rawTab === "news" ||
    rawTab === "settings"
      ? rawTab
      : rawTab === "portfolio"
        ? "desk"
        : rawTab === "curve" || rawTab === "returns" || rawTab === "equity" || rawTab === "pnl"
          ? "performance"
          : rawTab === "review"
            ? "reviews"
            : rawTab === "history"
              ? "briefings"
              : undefined;
  const symbol = params.get("symbol")?.trim() || undefined;
  const review = params.get("review")?.trim() || undefined;
  return review ? { track, tab, symbol, review } : { track, tab, symbol };
}

export function icHashUrl(place?: IcPlace): string {
  if (!place) return "ic";
  const params = new URLSearchParams();
  if (place.track) params.set("track", place.track);
  if (place.tab && place.tab !== "desk") params.set("tab", place.tab);
  if (place.symbol) params.set("symbol", place.symbol);
  if (place.review) params.set("review", place.review);
  const qs = params.toString();
  return qs ? `ic?${qs}` : "ic";
}
