"use client";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowClockwise, CaretDown, Key, Pulse } from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import type { HomeWidget, WidgetConfig } from "@/lib/home-layout-schema";
import type { PulseOverviewPayload, PulseRefreshResult, PulseStatus, PulseTrackSummary } from "@/lib/pulse-shared";
import type { HomeEnv } from "./widgets";
import { PulseDrawer, type PulseDetailTab, type PulseDrawerView } from "./pulse-drawer";

function formatShortRelative(tsMs: number, nowMs: number, t: (de: string, en: string) => string): string {
  if (!tsMs) return "—";
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 45) return t("jetzt", "now");
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function dotClass(status: PulseStatus, stale?: boolean, muted?: boolean): string {
  if (muted) return "is-muted";
  if (stale || status === "error") return "is-error";
  if (status === "warn") return "is-warn";
  if (status === "attention") return "is-attention";
  if (status === "pending") return "is-pending";
  return "is-ok";
}

function pillValueText(track: PulseTrackSummary, t: (de: string, en: string) => string): { text: string; delta?: string; emphasis?: "error" | "warn" | "action" } {
  if (track.stale && track.staleForSec) {
    const h = track.staleForSec >= 3600 ? `${Math.round(track.staleForSec / 3600)}h` : `${Math.max(1, Math.round(track.staleForSec / 60))}m`;
    return { text: t(`Überfällig ${h}`, `Stale ${h}`), emphasis: "error" };
  }
  const topAlert = track.activeAlerts[0];
  if (topAlert) {
    if (topAlert.severity === "error") {
      return {
        text: track.activeAlerts.length > 1 ? t(`${track.activeAlerts.length} Fehler`, `${track.activeAlerts.length} errors`) : topAlert.title.slice(0, 22),
        emphasis: "error",
      };
    }
    if (topAlert.severity === "warn") {
      return {
        text: track.activeAlerts.length > 1 ? t(`${track.activeAlerts.length} Hinweise`, `${track.activeAlerts.length} alerts`) : topAlert.title.slice(0, 22),
        emphasis: "warn",
      };
    }
    if (topAlert.severity === "action") {
      return {
        text: topAlert.title.slice(0, 22),
        emphasis: "action",
      };
    }
  }
  if (track.primaryMetric) {
    return {
      text: track.primaryMetric.value,
      delta: track.primaryMetric.delta,
    };
  }
  if (track.effectiveStatus === "pending") return { text: t("Wartet", "Pending") };
  return { text: t("OK", "OK") };
}

type HoverPreview = {
  track: PulseTrackSummary;
  left: number;
  top: number;
};

export function PulseStripWidget({
  widget,
  config,
  env,
}: {
  widget: HomeWidget;
  config: WidgetConfig<"pulseStrip">;
  env: HomeEnv;
}) {
  const t = useT();
  const workspaceId = env.boot.workspace.id;
  const peekMode = config.peekMode || "side";
  const maxPills = config.maxPills ?? 4;
  const groupFilter = (config.group || "").trim();

  const [overview, setOverview] = useState<PulseOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshingLive, setRefreshingLive] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerView, setDrawerView] = useState<PulseDrawerView>("all");
  const [drawerTrackId, setDrawerTrackId] = useState<string | null>(null);
  const [drawerInitialTab, setDrawerInitialTab] = useState<PulseDetailTab>("overview");
  const deepLinkHandledRef = useRef(false);
  const [hoverPreview, setHoverPreview] = useState<HoverPreview | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hoverTimerRef = useRef<number | null>(null);
  const lastLoadRef = useRef(0);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<PulseOverviewPayload>(
        `/api/pulse/overview?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      lastLoadRef.current = Date.now();
      setOverview(res);
      setNowMs(Date.now());
    } catch {
      // Offline or transient error: preserve last shown strip quietly.
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  // Support deep links from Pulse e-mails: /?pulse=<slug>&tab=portfolio#home
  useEffect(() => {
    if (deepLinkHandledRef.current || !overview || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const slugParam = (params.get("pulse") || "").trim().toLowerCase();
    if (!slugParam) return;
    const matched = overview.tracks.find((tr) => tr.slug === slugParam);
    if (!matched) return;
    deepLinkHandledRef.current = true;
    const tabParam = (params.get("tab") || "").trim().toLowerCase();
    const tab: PulseDetailTab =
      tabParam === "portfolio" || tabParam === "history" || tabParam === "settings" ? tabParam : "overview";
    setDrawerView("detail");
    setDrawerTrackId(matched.id);
    setDrawerInitialTab(tab);
    setDrawerOpen(true);
    params.delete("pulse");
    params.delete("tab");
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", nextUrl);
  }, [overview]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastLoadRef.current > 25_000) {
        void loadOverview();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadOverview();
    }, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(interval);
    };
  }, [loadOverview]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const tracks = useMemo(() => {
    const all = overview?.tracks || [];
    if (!groupFilter) return all;
    return all.filter((tr) => tr.group === groupFilter);
  }, [overview, groupFilter]);

  const hasPullTracks = useMemo(
    () => tracks.some((tr) => !tr.muted && tr.source && tr.source.mode !== "push"),
    [tracks],
  );

  const handleStripRefresh = useCallback(async () => {
    if (env.canCreate && hasPullTracks) {
      setRefreshingLive(true);
      try {
        const res = await api<PulseRefreshResult>("/api/pulse/refresh", { workspaceId });
        lastLoadRef.current = Date.now();
        setOverview(res.overview);
        setNowMs(Date.now());
        if (res.failed > 0) {
          env.notify(
            t("{0} aktualisiert · {1} fehlgeschlagen", "{0} synced · {1} failed")
              .replace("{0}", String(res.refreshed))
              .replace("{1}", String(res.failed)),
          );
        } else if (res.refreshed > 0) {
          env.notify(t("{0} Tracks live aktualisiert.", "Live synced {0} tracks.").replace("{0}", String(res.refreshed)));
        } else {
          env.notify(t("Bereits aktuell.", "Already up to date."));
        }
      } catch (e) {
        env.notifyError(e);
      } finally {
        setRefreshingLive(false);
      }
      return;
    }
    await loadOverview();
  }, [env, hasPullTracks, workspaceId, loadOverview, t]);

  const visibleTracks = useMemo(() => tracks.slice(0, maxPills), [tracks, maxPills]);
  const hiddenTracks = useMemo(() => tracks.slice(maxPills), [tracks, maxPills]);
  const hiddenHasAlert = useMemo(
    () => hiddenTracks.some((tr) => tr.activeAlerts.length > 0 || tr.stale || tr.effectiveStatus === "error" || tr.effectiveStatus === "warn"),
    [hiddenTracks],
  );

  const summaryInfo = useMemo(() => {
    let errors = 0;
    let warns = 0;
    let actions = 0;
    for (const tr of tracks) {
      if (tr.muted) continue;
      if (tr.stale || tr.effectiveStatus === "error") errors += 1;
      else if (tr.effectiveStatus === "warn") warns += 1;
      else if (tr.effectiveStatus === "attention") actions += 1;
    }
    const alertCount = errors + warns;
    if (errors > 0) {
      return {
        tone: "is-error",
        text:
          actions > 0
            ? t(`${alertCount} Störung · ${actions} fällig`, `${alertCount} alert · ${actions} due`)
            : t(`${alertCount} Störung`, `${alertCount} alert`),
      };
    }
    if (warns > 0) {
      return {
        tone: "is-warn",
        text:
          actions > 0
            ? t(`${warns} Hinweis · ${actions} fällig`, `${warns} warn · ${actions} due`)
            : t(`${warns} Hinweis`, `${warns} warn`),
      };
    }
    if (actions > 0) {
      return {
        tone: "is-attention",
        text: t(`${actions} fällig`, `${actions} due`),
      };
    }
    return {
      tone: "is-ok",
      text: t(`${tracks.length} aktiv`, `${tracks.length} ok`),
    };
  }, [tracks, t]);

  const openDrawer = (v: PulseDrawerView, trackId: string | null = null) => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    setHoverPreview(null);
    setDrawerView(v);
    setDrawerTrackId(trackId);
    setDrawerInitialTab("overview");
    setDrawerOpen(true);
  };

  const startHover = (track: PulseTrackSummary, el: HTMLElement) => {
    if (env.editing || drawerOpen) return;
    if (typeof window !== "undefined" && !window.matchMedia("(hover: hover)").matches) return;
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = el.getBoundingClientRect();
      const popWidth = 312;
      const clampedLeft = Math.max(12, Math.min(window.innerWidth - popWidth - 12, rect.left));
      const top = Math.min(window.innerHeight - 180, rect.bottom + 8);
      setHoverPreview({ track, left: clampedLeft, top });
    }, 220);
  };

  const clearHover = () => {
    if (hoverTimerRef.current) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverPreview(null);
  };

  const togglePeekMode = () => {
    const next = peekMode === "side" ? "center" : "side";
    env.saveConfig(widget.id, { peekMode: next });
  };

  if (config.hideWhenEmpty && !env.editing && overview && tracks.length === 0) {
    return null;
  }

  return (
    <div className="pulse-strip-shell" aria-label={config.title || t("Statusleiste", "Pulse strip")}>
      {tracks.length === 0 ? (
        <div className="pulse-strip-bar is-empty">
          <button type="button" className="pulse-summary-chip is-muted" onClick={() => openDrawer("all")}>
            <Pulse size={14} aria-hidden />
            <span>{config.title || t("Laufende Aufgaben", "Routine Pulse")}</span>
            <span className="pulse-empty-hint">{t("Noch keine Status-Updates", "No reports yet")}</span>
          </button>
          <div className="pulse-strip-right">
            {env.canCreate && (
              <button type="button" className="pulse-setup-btn" onClick={() => openDrawer("tokens")}>
                <Key size={13} aria-hidden />
                <span>{t("Ingest-Token einrichten", "Set up ingest token")}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="pulse-strip-bar">
          <button
            type="button"
            className={`pulse-summary-chip ${summaryInfo.tone}`}
            onClick={() => openDrawer("all")}
            title={t("Alle laufenden Aufgaben anzeigen", "Show all routine tracks")}
          >
            <span className={`pulse-dot ${summaryInfo.tone}`} aria-hidden />
            <span>{summaryInfo.text}</span>
          </button>

          <span className="pulse-strip-sep" aria-hidden />

          <div className="pulse-pills-scroll" role="list">
            {visibleTracks.map((tr) => {
              const val = pillValueText(tr, t);
              const pillTone =
                val.emphasis === "error"
                  ? "tone-error"
                  : val.emphasis === "warn"
                    ? "tone-warn"
                    : val.emphasis === "action"
                      ? "tone-action"
                      : tr.muted
                        ? "tone-muted"
                        : "";
              return (
                <button
                  key={tr.id}
                  type="button"
                  role="listitem"
                  className={`pulse-pill ${pillTone}`}
                  onClick={() => {
                    if (tr.portfolioEnabled && typeof window !== "undefined") {
                      clearHover();
                      window.location.hash = `#ic?track=${encodeURIComponent(tr.slug)}`;
                      return;
                    }
                    openDrawer("detail", tr.id);
                  }}
                  onMouseEnter={(e) => startHover(tr, e.currentTarget)}
                  onMouseLeave={clearHover}
                >
                  <span className={`pulse-dot ${dotClass(tr.effectiveStatus, tr.stale, tr.muted)}`} aria-hidden />
                  <span className="pulse-pill-name">{tr.shortName}</span>
                  <span className="pulse-pill-val">
                    {val.text}
                    {val.delta && <span className="pulse-pill-delta">{val.delta}</span>}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="pulse-strip-right">
            {hiddenTracks.length > 0 && (
              <button
                type="button"
                className={`pulse-more-btn${hiddenHasAlert ? " has-alert" : ""}`}
                onClick={() => openDrawer("all")}
                title={t("Weitere Tracks anzeigen", "Show more tracks")}
              >
                {hiddenHasAlert && <span className="pulse-dot is-warn" aria-hidden />}
                <span>+{hiddenTracks.length}</span>
                <CaretDown size={11} aria-hidden />
              </button>
            )}
            <button
              type="button"
              className="pulse-ghost-icon"
              disabled={loading || refreshingLive}
              onClick={() => void handleStripRefresh()}
              title={
                env.canCreate && hasPullTracks
                  ? t("Live neu abrufen", "Live refresh from sources")
                  : t("Status aktualisieren", "Refresh status")
              }
              aria-label={t("Status aktualisieren", "Refresh status")}
            >
              <ArrowClockwise size={13} className={loading || refreshingLive ? "pulse-spin" : ""} />
            </button>
            {env.canCreate && (
              <button
                type="button"
                className="pulse-ghost-icon pulse-token-shortcut"
                onClick={() => openDrawer("tokens")}
                title={t("Ingest-Tokens & API", "Ingest tokens & API")}
                aria-label={t("Ingest-Tokens & API", "Ingest tokens & API")}
              >
                <Key size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Desktop Hover Quick-Peek Popover */}
      {hoverPreview &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="pulse-hover-pop"
            style={{ left: `${hoverPreview.left}px`, top: `${hoverPreview.top}px` }}
            role="tooltip"
          >
            <div className="pulse-hover-head">
              <span className={`pulse-dot ${dotClass(hoverPreview.track.effectiveStatus, hoverPreview.track.stale, hoverPreview.track.muted)}`} />
              <strong>{hoverPreview.track.name}</strong>
              <span className="pulse-hover-time">{formatShortRelative(hoverPreview.track.lastRunAt, nowMs, t)}</span>
            </div>
            {hoverPreview.track.group && <div className="pulse-hover-group">{hoverPreview.track.group}</div>}
            {hoverPreview.track.metrics.length > 0 && (
              <div className="pulse-hover-kpis">
                {hoverPreview.track.metrics.slice(0, 3).map((m, idx) => (
                  <span key={m.key || idx} className="pulse-hover-kpi">
                    <em>{m.label}</em>
                    <b>
                      {m.value}
                      {m.delta ? ` (${m.delta})` : ""}
                    </b>
                  </span>
                ))}
              </div>
            )}
            {hoverPreview.track.activeAlerts[0] ? (
              <div className={`pulse-hover-alert sev-${hoverPreview.track.activeAlerts[0].severity}`}>
                {hoverPreview.track.activeAlerts[0].title}
              </div>
            ) : (
              hoverPreview.track.headline && <p className="pulse-hover-headline">{hoverPreview.track.headline}</p>
            )}
            <div className="pulse-hover-foot">{t("Klicken für Bericht & Verlauf ↗", "Click for full report & history ↗")}</div>
          </div>,
          document.body,
        )}

      <PulseDrawer
        open={drawerOpen}
        workspaceId={workspaceId}
        initialView={drawerView}
        initialTrackId={drawerTrackId}
        initialTab={drawerInitialTab}
        peekMode={peekMode}
        overview={overview}
        canEdit={env.canCreate}
        isAdmin={env.boot.user.isAdmin}
        onClose={() => setDrawerOpen(false)}
        onTogglePeekMode={togglePeekMode}
        onOverviewChanged={loadOverview}
        onOverviewUpdate={(next) => {
          lastLoadRef.current = Date.now();
          setOverview(next);
          setNowMs(Date.now());
        }}
        notify={env.notify}
        notifyError={env.notifyError}
      />
    </div>
  );
}
