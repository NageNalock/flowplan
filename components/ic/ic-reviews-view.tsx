"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpenText,
  CalendarBlank,
  CaretLeft,
  CaretRight,
  MagnifyingGlass,
  Sparkle,
  Trash,
} from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import { AgentMarkdown } from "../agents/agent-markdown";
import type {
  PulseReviewDetail,
  PulseReviewKind,
  PulseReviewListResponse,
  PulseReviewSummary,
  PulseReviewTriggerStatus,
} from "@/lib/pulse-shared";

type DailyTradeReview = {
  symbol?: string;
  name?: string;
  side?: string;
  price?: string;
  rating?: string;
  comment?: string;
};

type DailyHoldingHealth = {
  symbol?: string;
  name?: string;
  closeStatus?: string;
  comment?: string;
  nextDayWatch?: string;
};

type WeeklyPickNote = {
  date?: string;
  symbol?: string;
  name?: string;
  sector?: string;
  returnPct?: number;
  lesson?: string;
};

function toneClass(tone: string): string {
  const s = (tone || "").trim();
  if (s.includes("强") || s.includes("精准")) return "is-ok";
  if (s.includes("弱") || s.includes("避险") || s.includes("优先处理") || s.includes("改进")) return "is-warn";
  if (s.includes("急") || s.includes("犹豫")) return "is-accent";
  return "is-neutral";
}

function fmtUpdatedTime(tsMs: number): string {
  if (!tsMs) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(tsMs));
  } catch {
    return new Date(tsMs).toISOString().slice(5, 16).replace("T", " ");
  }
}

export function IcReviewsView({
  workspaceId,
  trackId,
  canEdit,
  initialReviewId,
  refreshNonce,
  onReviewSelect,
  onInspectSymbol,
  notify,
  notifyError,
}: {
  workspaceId: string;
  trackId: string;
  canEdit: boolean;
  initialReviewId?: string;
  refreshNonce?: number;
  onReviewSelect?: (reviewId: string | undefined) => void;
  onInspectSymbol?: (symbol: string) => void;
  notify: (msg: string) => void;
  notifyError: (e: unknown) => void;
}) {
  const t = useT();
  const [kindFilter, setKindFilter] = useState<"all" | PulseReviewKind>("all");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [items, setItems] = useState<PulseReviewSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(initialReviewId || null);
  const [detail, setDetail] = useState<PulseReviewDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [triggerStatus, setTriggerStatus] = useState<PulseReviewTriggerStatus | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadList = useCallback(
    async (opts?: { kind?: "all" | PulseReviewKind; q?: string }) => {
      const k = opts?.kind ?? kindFilter;
      const q = opts?.q !== undefined ? opts.q : appliedQuery;
      setLoading(true);
      try {
        const params = new URLSearchParams({ workspaceId, trackId, limit: "120" });
        if (k !== "all") params.set("kind", k);
        if (q.trim()) params.set("q", q.trim());
        const res = await api<PulseReviewListResponse>(`/api/pulse/portfolio/reviews?${params.toString()}`);
        setItems(res.items || []);
        setTotal(res.total || 0);
      } catch (err) {
        notifyError(err);
      } finally {
        setLoading(false);
      }
    },
    [workspaceId, trackId, kindFilter, appliedQuery, notifyError],
  );

  const loadDetail = useCallback(
    async (reviewId: string) => {
      setDetailLoading(true);
      try {
        const res = await api<PulseReviewDetail>(
          `/api/pulse/portfolio/review?workspaceId=${encodeURIComponent(workspaceId)}&reviewId=${encodeURIComponent(reviewId)}`,
        );
        setDetail(res);
      } catch (err) {
        notifyError(err);
      } finally {
        setDetailLoading(false);
      }
    },
    [workspaceId, notifyError],
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!refreshNonce) return;
    void loadList();
    if (selectedId) void loadDetail(selectedId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  useEffect(() => {
    if (initialReviewId && initialReviewId !== selectedId) {
      setSelectedId(initialReviewId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialReviewId]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  // Escape key returns to historical archive list
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectedId(null);
        onReviewSelect?.(undefined);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, onReviewSelect]);

  // Poll review generation status while running
  useEffect(() => {
    if (!triggerStatus?.running) return;
    let alive = true;
    const timer = window.setInterval(async () => {
      try {
        const st = await api<PulseReviewTriggerStatus>(
          `/api/pulse/portfolio/review-status?workspaceId=${encodeURIComponent(workspaceId)}`,
        );
        if (!alive) return;
        setTriggerStatus(st);
        if (!st.running) {
          if (st.lastError) {
            notifyError(new Error(st.lastError));
          } else {
            notify(t("Tagesrückblick abgeschlossen.", "Daily closing review generated."));
            void loadList();
          }
        }
      } catch {
        // Keep polling transiently
      }
    }, 4000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [triggerStatus?.running, workspaceId, loadList, notify, notifyError, t]);

  const openReview = (id: string) => {
    setSelectedId(id);
    onReviewSelect?.(id);
  };

  const closeReview = () => {
    setSelectedId(null);
    onReviewSelect?.(undefined);
  };

  const handleTriggerReview = async () => {
    setBusyKey("review:trigger");
    try {
      const res = await api<PulseReviewTriggerStatus>("/api/pulse/portfolio/review-trigger", {
        workspaceId,
        reason: "用户在 Flowplan 复盘中心手动生成今日收盘复盘",
      });
      if (!res.available) {
        notifyError(new Error(res.reason || "Control API unavailable"));
        return;
      }
      setTriggerStatus(res);
      notify(
        res.started
          ? t(
              "Tagesrückblick gestartet – neuer Eintrag erscheint in ca. 1–2 Min.",
              "Daily closing review started — new review will appear in ~1–2 min.",
            )
          : t("Tagesrückblick läuft bereits.", "Daily closing review is already running."),
      );
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteReview = async (reviewId: string) => {
    if (!window.confirm(t("Diesen Rückblick wirklich löschen?", "Delete this archived review?"))) return;
    setBusyKey(`review:del:${reviewId}`);
    try {
      await api("/api/pulse/portfolio/reviews/delete", { workspaceId, reviewId });
      notify(t("Rückblick gelöscht.", "Review deleted."));
      if (selectedId === reviewId) closeReview();
      await loadList();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const selectedIndex = useMemo(() => {
    if (!selectedId) return -1;
    return items.findIndex((it) => it.id === selectedId);
  }, [items, selectedId]);

  const newerReview = selectedIndex > 0 ? items[selectedIndex - 1] : null;
  const olderReview = selectedIndex >= 0 && selectedIndex < items.length - 1 ? items[selectedIndex + 1] : null;

  // Detail Sub-View (only shown after clicking a historical review card)
  if (selectedId) {
    const det = detail;
    const dObj = (det?.details || {}) as Record<string, unknown>;
    const marketWrap = typeof dObj.marketWrap === "string" ? dObj.marketWrap : "";
    const rotationNotes = typeof dObj.rotationNotes === "string" ? dObj.rotationNotes : "";
    const tradeReviews = Array.isArray(dObj.tradeReviews) ? (dObj.tradeReviews as DailyTradeReview[]) : [];
    const holdingHealth = Array.isArray(dObj.holdingHealth) ? (dObj.holdingHealth as DailyHoldingHealth[]) : [];
    const tomorrowFocus = Array.isArray(dObj.tomorrowFocus) ? (dObj.tomorrowFocus as string[]) : [];
    const lessons = Array.isArray(dObj.lessons) ? (dObj.lessons as string[]) : [];

    // Weekly fields
    const bestPicks = Array.isArray(dObj.bestPicks) ? (dObj.bestPicks as WeeklyPickNote[]) : [];
    const worstPicks = Array.isArray(dObj.worstPicks) ? (dObj.worstPicks as WeeklyPickNote[]) : [];
    const ruleAdjustments = Array.isArray(dObj.ruleAdjustments) ? (dObj.ruleAdjustments as string[]) : [];
    const nextWeekFocus = Array.isArray(dObj.nextWeekFocus) ? (dObj.nextWeekFocus as string[]) : [];
    const hasStructuredDaily =
      Boolean(marketWrap || rotationNotes) || tradeReviews.length > 0 || holdingHealth.length > 0;
    const hasStructuredWeekly =
      det?.kind === "weekly" &&
      (bestPicks.length > 0 || worstPicks.length > 0 || ruleAdjustments.length > 0 || nextWeekFocus.length > 0);

    return (
      <div className="ic-reviews-wrap">
        <div className="ic-review-detail-nav">
          <button type="button" className="ic-btn-ghost" onClick={closeReview}>
            <ArrowLeft size={15} />
            <span>{t("Zurück zur Rückblick-Historie", "Back to Review History")}</span>
          </button>
          <div className="ic-review-detail-nav-right">
            <button
              type="button"
              className="ic-btn-ghost"
              disabled={!newerReview}
              onClick={() => newerReview && openReview(newerReview.id)}
              title={newerReview ? `${newerReview.reviewDate} · ${newerReview.title}` : ""}
            >
              <CaretLeft size={14} />
              <span>{t("Neuer", "Newer")}</span>
            </button>
            <button
              type="button"
              className="ic-btn-ghost"
              disabled={!olderReview}
              onClick={() => olderReview && openReview(olderReview.id)}
              title={olderReview ? `${olderReview.reviewDate} · ${olderReview.title}` : ""}
            >
              <span>{t("Älter", "Older")}</span>
              <CaretRight size={14} />
            </button>
            {canEdit && det && (
              <button
                type="button"
                className="ic-icon-btn"
                disabled={busyKey === `review:del:${det.id}`}
                onClick={() => void handleDeleteReview(det.id)}
                title={t("Löschen", "Delete")}
              >
                <Trash size={14} />
              </button>
            )}
          </div>
        </div>

        {detailLoading && !det ? (
          <div className="ic-panel">
            <div className="ic-panel-empty">
              <p>{t("Lade Rückblick-Details…", "Loading review details…")}</p>
            </div>
          </div>
        ) : !det ? (
          <div className="ic-panel">
            <div className="ic-panel-empty">
              <p>{t("Rückblick nicht gefunden.", "Review not found.")}</p>
            </div>
          </div>
        ) : (
          <div className="ic-review-detail-body">
            {/* Hero Summary Header */}
            <section className="ic-panel ic-review-hero">
              <div className="ic-review-card-top">
                <span className={`ic-review-kind-pill is-${det.kind}`}>
                  {det.kind === "weekly" ? t("Wochenrückblick", "Weekly Review") : t("Tagesrückblick", "Daily Close Review")}
                </span>
                <span className="ic-review-date">
                  <CalendarBlank size={13} /> {det.period || det.reviewDate}
                </span>
                {det.marketTone && <span className={`ic-review-tone-pill ${toneClass(det.marketTone)}`}>{det.marketTone}</span>}
                {det.executionScore !== null && det.executionScore !== undefined && (
                  <span className={`ic-review-score-pill ${det.executionScore >= 8 ? "is-ok" : det.executionScore <= 5 ? "is-warn" : "is-neutral"}`}>
                    {t("Ausführung", "Execution")} {det.executionScore}/10
                  </span>
                )}
                <span className="ic-muted ic-review-updated">{fmtUpdatedTime(det.updatedAt)}</span>
              </div>

              <h2 className="ic-review-hero-title">{det.title}</h2>
              {det.summary && <p className="ic-review-hero-summary">{det.summary}</p>}

              {det.metrics.length > 0 && (
                <div className="ic-review-kpi-strip">
                  {det.metrics.map((m, idx) => (
                    <div key={m.key || idx} className="ic-review-kpi-box">
                      <span>{m.label}</span>
                      <strong className={m.tone === "ok" ? "is-up" : m.tone === "warn" || m.tone === "error" ? "is-down" : ""}>
                        {m.value}
                      </strong>
                    </div>
                  ))}
                </div>
              )}

              {det.tags.length > 0 && (
                <div className="ic-news-tags">
                  {det.tags.map((tg) => (
                    <span key={tg} className="ic-tag">
                      {tg}
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* Structured Daily Review Cards */}
            {hasStructuredDaily && (
              <>
                {(marketWrap || rotationNotes) && (
                  <section className="ic-panel">
                    <div className="ic-panel-head">
                      <h2>{t("Marktlage & Sektor-Rotation", "Market Wrap & Sector Rotation")}</h2>
                    </div>
                    <div className="ic-review-prose-grid">
                      {marketWrap && (
                        <div className="ic-review-prose-card">
                          <h3>{t("Marktrhythmus", "Market Tape")}</h3>
                          <p>{marketWrap}</p>
                        </div>
                      )}
                      {rotationNotes && (
                        <div className="ic-review-prose-card">
                          <h3>{t("Sektor-Rotation & Kapitalfluss", "Rotation & Capital Flow")}</h3>
                          <p>{rotationNotes}</p>
                        </div>
                      )}
                    </div>
                  </section>
                )}

                {tradeReviews.length > 0 && (
                  <section className="ic-panel">
                    <div className="ic-panel-head">
                      <h2>{t("Heutige Trades & Ausführung", "Today's Trades & Execution")}</h2>
                      <span className="ic-muted">{tradeReviews.length}</span>
                    </div>
                    <div className="ic-table-wrap">
                      <table className="ic-table">
                        <thead>
                          <tr>
                            <th>{t("Titel", "Instrument")}</th>
                            <th>{t("Typ", "Side")}</th>
                            <th className="num">{t("Preis", "Price")}</th>
                            <th>{t("Bewertung", "Rating")}</th>
                            <th>{t("Kommentar", "Review Note")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {tradeReviews.map((tr, i) => (
                            <tr key={`${tr.symbol || "row"}-${i}`}>
                              <td>
                                {tr.symbol && /^\d{6}$/.test(tr.symbol) && onInspectSymbol ? (
                                  <button type="button" className="ic-sym-link" onClick={() => onInspectSymbol(tr.symbol!)}>
                                    <strong>{tr.name || tr.symbol}</strong>
                                    <span>{tr.symbol}</span>
                                  </button>
                                ) : (
                                  <strong>{tr.name || tr.symbol || "—"}</strong>
                                )}
                              </td>
                              <td>
                                <span className="ic-tag">{tr.side || "—"}</span>
                              </td>
                              <td className="num">{tr.price || "—"}</td>
                              <td>
                                <span className={`ic-review-tone-pill ${toneClass(tr.rating || "")}`}>{tr.rating || "—"}</span>
                              </td>
                              <td>{tr.comment || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {holdingHealth.length > 0 && (
                  <section className="ic-panel">
                    <div className="ic-panel-head">
                      <h2>{t("Bestands-Check zum Börsenschluss", "Post-Close Holdings Health Check")}</h2>
                      <span className="ic-muted">{holdingHealth.length}</span>
                    </div>
                    <div className="ic-review-holdings-grid">
                      {holdingHealth.map((h, i) => (
                        <div key={`${h.symbol || "h"}-${i}`} className="ic-review-holding-card">
                          <div className="ic-review-holding-head">
                            {h.symbol && /^\d{6}$/.test(h.symbol) && onInspectSymbol ? (
                              <button type="button" className="ic-sym-link" onClick={() => onInspectSymbol(h.symbol!)}>
                                <strong>{h.name || h.symbol}</strong>
                                <span>{h.symbol}</span>
                              </button>
                            ) : (
                              <strong>
                                {h.name || h.symbol} {h.symbol}
                              </strong>
                            )}
                            <span className={`ic-review-tone-pill ${toneClass(h.closeStatus || "")}`}>
                              {h.closeStatus || "—"}
                            </span>
                          </div>
                          {h.comment && <p className="ic-review-holding-comment">{h.comment}</p>}
                          {h.nextDayWatch && (
                            <div className="ic-review-next-watch">
                              <strong>{t("Morgen beobachten", "Next-day watch")}:</strong> {h.nextDayWatch}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {(tomorrowFocus.length > 0 || lessons.length > 0) && (
                  <div className="ic-review-two-col">
                    {tomorrowFocus.length > 0 && (
                      <section className="ic-panel">
                        <div className="ic-panel-head">
                          <h2>{t("Fokus für morgen 07:45", "Tomorrow 07:45 IC Focus")}</h2>
                        </div>
                        <ol className="ic-review-list">
                          {tomorrowFocus.map((f, i) => (
                            <li key={i}>{f}</li>
                          ))}
                        </ol>
                      </section>
                    )}
                    {lessons.length > 0 && (
                      <section className="ic-panel">
                        <div className="ic-panel-head">
                          <h2>{t("Erkenntnisse & Disziplin", "Lessons & Adjustments")}</h2>
                        </div>
                        <ul className="ic-review-list">
                          {lessons.map((l, i) => (
                            <li key={i}>{l}</li>
                          ))}
                        </ul>
                      </section>
                    )}
                  </div>
                )}
              </>
            )}

            {/* Structured Weekly Review Cards */}
            {hasStructuredWeekly && (
              <div className="ic-review-two-col">
                {(ruleAdjustments.length > 0 || nextWeekFocus.length > 0) && (
                  <section className="ic-panel">
                    <div className="ic-panel-head">
                      <h2>{t("Anpassungen & Fokus nächste Woche", "Adjustments & Next Week Focus")}</h2>
                    </div>
                    {ruleAdjustments.length > 0 && (
                      <ol className="ic-review-list">
                        {ruleAdjustments.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ol>
                    )}
                    {nextWeekFocus.length > 0 && (
                      <ul className="ic-review-list">
                        {nextWeekFocus.map((f, i) => (
                          <li key={i}>{f}</li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
                {(bestPicks.length > 0 || worstPicks.length > 0) && (
                  <section className="ic-panel">
                    <div className="ic-panel-head">
                      <h2>{t("Top- & Flop-Trades", "Best & Worst Picks")}</h2>
                    </div>
                    <ul className="ic-review-list">
                      {bestPicks.map((p, i) => (
                        <li key={`b-${i}`}>
                          <strong>
                            {p.name} ({p.symbol})
                          </strong>{" "}
                          {typeof p.returnPct === "number" ? `(${p.returnPct >= 0 ? "+" : ""}${p.returnPct.toFixed(2)}%) ` : ""}
                          {p.lesson}
                        </li>
                      ))}
                      {worstPicks.map((p, i) => (
                        <li key={`w-${i}`}>
                          <strong>
                            {p.name} ({p.symbol})
                          </strong>{" "}
                          {typeof p.returnPct === "number" ? `(${p.returnPct >= 0 ? "+" : ""}${p.returnPct.toFixed(2)}%) ` : ""}
                          {p.lesson}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            )}

            {/* Full Markdown Report (collapsible if structured cards already shown, expanded otherwise) */}
            {det.reportMarkdown &&
              (hasStructuredDaily || hasStructuredWeekly ? (
                <details className="ic-panel ic-review-raw-details">
                  <summary>{t("Vollständigen Markdown-Bericht anzeigen", "View full Markdown review report")}</summary>
                  <div className="ic-review-raw-body">
                    <AgentMarkdown text={det.reportMarkdown} />
                  </div>
                </details>
              ) : (
                <article className="ic-report-pane">
                  <AgentMarkdown text={det.reportMarkdown} />
                </article>
              ))}
          </div>
        )}
      </div>
    );
  }

  // Default Archive List View — compact collapsed cards, click to inspect details
  return (
    <div className="ic-reviews-wrap">
      <div className="ic-reviews-toolbar">
        <div className="ic-window-pills">
          {(
            [
              { k: "all", label: t("Alle", "All") },
              { k: "daily", label: t("Tagesrückblick", "Daily Close Review") },
              { k: "weekly", label: t("Wochenrückblick", "Weekly Review") },
            ] as const
          ).map((opt) => (
            <button
              key={opt.k}
              type="button"
              className={kindFilter === opt.k ? "is-active" : ""}
              onClick={() => {
                setKindFilter(opt.k);
                void loadList({ kind: opt.k });
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <form
          className="ic-reviews-search"
          onSubmit={(e) => {
            e.preventDefault();
            setAppliedQuery(query);
            void loadList({ q: query });
          }}
        >
          <MagnifyingGlass size={15} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(
              "Historie durchsuchen (Datum, Sektor, Code, Stichwort)…",
              "Search review archive (date, sector, code, keyword)…",
            )}
          />
          {appliedQuery && (
            <button
              type="button"
              className="ic-btn-ghost"
              onClick={() => {
                setQuery("");
                setAppliedQuery("");
                void loadList({ q: "" });
              }}
            >
              ×
            </button>
          )}
        </form>

        <div className="ic-reviews-toolbar-right">
          <span className="ic-muted">
            {total} {t("Einträge", "reviews")}
          </span>
          {canEdit && (
            <button
              type="button"
              className="ic-btn-primary"
              disabled={busyKey === "review:trigger" || Boolean(triggerStatus?.running)}
              onClick={() => void handleTriggerReview()}
            >
              <Sparkle size={14} weight={triggerStatus?.running ? "fill" : "regular"} className={triggerStatus?.running ? "spin" : ""} />
              <span>
                {triggerStatus?.running
                  ? t("Erstelle Rückblick…", "Generating review…")
                  : t("Tagesrückblick erstellen", "Generate Today's Review")}
              </span>
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="ic-panel">
          <div className="ic-panel-empty">
            <p>{t("Lade Rückblick-Historie…", "Loading review history…")}</p>
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="ic-panel">
          <div className="ic-panel-empty">
            <BookOpenText size={28} />
            <p>
              {t(
                "Noch keine Rückblicke archiviert. Täglich um 15:35 Uhr nach Börsenschluss wird automatisch ein Rückblick erstellt – oder starte jetzt manuell einen.",
                "No archived reviews yet. Daily closing reviews run automatically at 15:35 CST on trading days — or click 'Generate Today's Review' above.",
              )}
            </p>
          </div>
        </div>
      ) : (
        <div className="ic-reviews-list">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="ic-review-card"
              onClick={() => openReview(item.id)}
            >
              <div className="ic-review-card-top">
                <span className={`ic-review-kind-pill is-${item.kind}`}>
                  {item.kind === "weekly" ? t("Wochenrückblick", "Weekly Review") : t("Tagesrückblick", "Daily Close Review")}
                </span>
                <span className="ic-review-date">
                  <CalendarBlank size={13} /> {item.period || item.reviewDate}
                </span>
                {item.marketTone && (
                  <span className={`ic-review-tone-pill ${toneClass(item.marketTone)}`}>{item.marketTone}</span>
                )}
                {item.executionScore !== null && item.executionScore !== undefined && (
                  <span className={`ic-review-score-pill ${item.executionScore >= 8 ? "is-ok" : item.executionScore <= 5 ? "is-warn" : "is-neutral"}`}>
                    {t("Ausführung", "Execution")} {item.executionScore}/10
                  </span>
                )}
                <span className="ic-review-open-hint">
                  {t("Details ansehen", "View details")} <ArrowRight size={13} />
                </span>
              </div>

              <div className="ic-review-card-title">{item.title}</div>
              {item.summary && <div className="ic-review-card-summary">{item.summary}</div>}

              <div className="ic-review-card-foot">
                {item.metrics.slice(0, 4).map((m, idx) => (
                  <span key={m.key || idx} className="ic-review-metric-chip">
                    <span className="ic-muted">{m.label}</span> <strong>{m.value}</strong>
                  </span>
                ))}
                {item.tags.slice(0, 4).map((tg) => (
                  <span key={tg} className="ic-tag">
                    {tg}
                  </span>
                ))}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
