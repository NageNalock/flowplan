"use client";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  BellSlash,
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  Clock,
  Copy,
  CornersOut,
  EnvelopeSimple,
  Key,
  MagnifyingGlass,
  PaperPlaneTilt,
  Plus,
  Pulse,
  PushPin,
  SidebarSimple,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api } from "../ui";
import { AgentMarkdown } from "../agents/agent-markdown";
import { localeTag } from "@/lib/i18n";
import type {
  PulseActionOrder,
  PulseAlertSeverity,
  PulseAlertView,
  PulseEmailMode,
  PulseOverviewPayload,
  PulsePortfolioSnapshot,
  PulseRefreshResult,
  PulseSourceMode,
  PulseSparklineSeries,
  PulseStatus,
  PulseTokenSummary,
  PulseTrackDetailPayload,
  PulseTrackSummary,
} from "@/lib/pulse-shared";
import { PulsePortfolioPanel } from "./pulse-portfolio-panel";
import { PulseTradeModal, presetFromActionOrder, type TradeModalPreset } from "./pulse-trade-modal";

export type PulseDrawerView = "all" | "detail" | "tokens" | "create";
export type PulseDetailTab = "overview" | "portfolio" | "history" | "settings";

function formatRelative(tsMs: number, nowMs: number, t: (de: string, en: string) => string): string {
  if (!tsMs) return t("Nie", "Never");
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 30) return t("Gerade eben", "Just now");
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return t("vor {0} Min.", "{0}m ago").replace("{0}", String(mins));
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return t("vor {0} Std.", "{0}h ago").replace("{0}", String(hrs));
  const days = Math.floor(hrs / 24);
  return t("vor {0} Tg.", "{0}d ago").replace("{0}", String(days));
}

function formatStamp(tsMs: number, tag: string): string {
  if (!tsMs) return "—";
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(tag, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function formatDueTime(iso: string, tag: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return formatStamp(ms, tag);
}

function formatInterval(sec: number | null, t: (de: string, en: string) => string): string {
  if (!sec) return t("Kein Zeitlimit", "No heartbeat check");
  if (sec < 3600) return t("alle {0} Min.", "every {0}m").replace("{0}", String(Math.round(sec / 60)));
  if (sec < 48 * 3600) {
    const h = sec / 3600;
    return t("alle {0} Std.", "every {0}h").replace("{0}", Number.isInteger(h) ? String(h) : h.toFixed(1));
  }
  return t("alle {0} Tage", "every {0}d").replace("{0}", String(Math.round(sec / 86_400)));
}

function nextMorning9amMs(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}

function statusDotClass(status: PulseStatus, stale?: boolean, muted?: boolean): string {
  if (muted) return "is-muted";
  if (stale || status === "error") return "is-error";
  if (status === "warn") return "is-warn";
  if (status === "attention") return "is-attention";
  if (status === "pending") return "is-pending";
  return "is-ok";
}

function PulseSparkline({ series }: { series: PulseSparklineSeries }) {
  const pts = series.points;
  if (pts.length < 2) return null;
  const w = 132;
  const h = 34;
  const pad = 3;
  const values = pts.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const coords = pts.map((p, idx) => {
    const x = pad + (idx / (pts.length - 1)) * (w - pad * 2);
    const y = h - pad - ((p.value - min) / span) * (h - pad * 2);
    return { x, y, v: p.value };
  });
  const linePath = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${h - pad} L${coords[0].x.toFixed(1)},${h - pad} Z`;
  const last = coords[coords.length - 1];
  const firstVal = values[0];
  const lastVal = values[values.length - 1];
  const diff = lastVal - firstVal;
  const diffStr = diff === 0 ? "0" : diff > 0 ? `+${Number(diff.toFixed(2))}` : `${Number(diff.toFixed(2))}`;

  return (
    <div className="pulse-spark-card">
      <div className="pulse-spark-head">
        <span className="pulse-spark-label">{series.label}</span>
        <span className={`pulse-spark-diff${diff > 0 ? " is-up" : diff < 0 ? " is-down" : ""}`}>{diffStr}</span>
      </div>
      <svg className="pulse-spark-svg" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
        <path className="pulse-spark-area" d={areaPath} />
        <path className="pulse-spark-line" d={linePath} />
        <circle className="pulse-spark-dot" cx={last.x} cy={last.y} r={2.5} />
      </svg>
      <div className="pulse-spark-foot">
        <span>{Number(min.toFixed(2))}</span>
        <span>{Number(max.toFixed(2))}</span>
      </div>
    </div>
  );
}

const INTERVAL_PRESETS: { value: string; sec: number | null; de: string; en: string }[] = [
  { value: "none", sec: null, de: "Keine Überwachung", en: "No heartbeat check" },
  { value: "3600", sec: 3600, de: "1 Stunde", en: "1 hour" },
  { value: "7200", sec: 7200, de: "2 Stunden", en: "2 hours" },
  { value: "10800", sec: 10800, de: "3 Stunden", en: "3 hours" },
  { value: "43200", sec: 43200, de: "12 Stunden", en: "12 hours" },
  { value: "93600", sec: 93600, de: "26 Stunden (täglich)", en: "26 hours (daily)" },
  { value: "648000", sec: 648000, de: "7,5 Tage (wöchentlich)", en: "7.5 days (weekly)" },
];

const PULL_INTERVAL_PRESETS: { value: string; sec: number | null; de: string; en: string }[] = [
  { value: "manual", sec: null, de: "Nur manuell", en: "Manual only" },
  { value: "900", sec: 900, de: "Alle 15 Minuten", en: "Every 15 min" },
  { value: "1800", sec: 1800, de: "Alle 30 Minuten", en: "Every 30 min" },
  { value: "3600", sec: 3600, de: "Stündlich", en: "Every 1 hour" },
  { value: "10800", sec: 10800, de: "Alle 3 Stunden", en: "Every 3 hours" },
  { value: "21600", sec: 21600, de: "Alle 6 Stunden", en: "Every 6 hours" },
  { value: "86400", sec: 86400, de: "Täglich", en: "Daily" },
];

const EMAIL_COOLDOWN_PRESETS: { value: string; sec: number; de: string; en: string }[] = [
  { value: "0", sec: 0, de: "Kein Cooldown", en: "No cooldown" },
  { value: "300", sec: 300, de: "5 Minuten", en: "5 minutes" },
  { value: "1800", sec: 1800, de: "30 Minuten", en: "30 minutes" },
  { value: "3600", sec: 3600, de: "1 Stunde", en: "1 hour" },
  { value: "21600", sec: 21600, de: "6 Stunden", en: "6 hours" },
  { value: "86400", sec: 86400, de: "24 Stunden", en: "24 hours" },
];

const EMAIL_ADDR_RE = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]+$/;

function parseRecipientInput(raw: string): { valid: string[]; invalid: string[] } {
  const parts = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    if (EMAIL_ADDR_RE.test(p)) {
      if (!seen.has(p)) {
        seen.add(p);
        valid.push(p);
      }
    } else {
      invalid.push(p);
    }
  }
  return { valid, invalid };
}

function slugifyTrack(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "")
    .slice(0, 64);
}

export function PulseDrawer({
  open,
  workspaceId,
  initialView,
  initialTrackId,
  initialTab,
  peekMode,
  overview,
  canEdit,
  isAdmin,
  onClose,
  onTogglePeekMode,
  onOverviewChanged,
  onOverviewUpdate,
  notify,
  notifyError,
}: {
  open: boolean;
  workspaceId: string;
  initialView: PulseDrawerView;
  initialTrackId: string | null;
  initialTab?: PulseDetailTab;
  peekMode: "side" | "center";
  overview: PulseOverviewPayload | null;
  canEdit: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onTogglePeekMode: () => void;
  onOverviewChanged: () => Promise<void> | void;
  onOverviewUpdate?: (overview: PulseOverviewPayload) => void;
  notify: (msg: string) => void;
  notifyError: (err: unknown) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const tag = localeTag(locale);

  const [view, setView] = useState<PulseDrawerView>(initialView);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(initialTrackId);
  const [detailTab, setDetailTab] = useState<PulseDetailTab>(initialTab || "overview");
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PulseTrackDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [portfolio, setPortfolio] = useState<PulsePortfolioSnapshot | null>(null);
  const [portfolioLoading, setPortfolioLoading] = useState(false);
  const [tradeModalOpen, setTradeModalOpen] = useState(false);
  const [tradeModalPreset, setTradeModalPreset] = useState<TradeModalPreset | null>(null);
  const [showMutedAlerts, setShowMutedAlerts] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // All-tracks filter state
  const [allFilter, setAllFilter] = useState<"all" | "attention" | "archived">("all");
  const [search, setSearch] = useState("");
  const [archivedTracks, setArchivedTracks] = useState<PulseTrackSummary[] | null>(null);

  // Settings form state
  const [editName, setEditName] = useState("");
  const [editShort, setEditShort] = useState("");
  const [editGroup, setEditGroup] = useState("");
  const [editInterval, setEditInterval] = useState<string>("none");
  const [editSourceMode, setEditSourceMode] = useState<PulseSourceMode>("push");
  const [editPullInterval, setEditPullInterval] = useState<string>("1800");
  const [editHttpUrl, setEditHttpUrl] = useState("");
  const [editHttpMethod, setEditHttpMethod] = useState<"GET" | "POST">("GET");
  const [editPrimaryPath, setEditPrimaryPath] = useState("");
  const [editPrimaryLabel, setEditPrimaryLabel] = useState("");
  const [editHeadlineTpl, setEditHeadlineTpl] = useState("");
  const [editCollector, setEditCollector] = useState("");
  const [editParamsJson, setEditParamsJson] = useState("{}");
  const [newSecretKey, setNewSecretKey] = useState("");
  const [newSecretVal, setNewSecretVal] = useState("");
  const [editEmailEnabled, setEditEmailEnabled] = useState(false);
  const [editEmailRecipients, setEditEmailRecipients] = useState("");
  const [editEmailMode, setEditEmailMode] = useState<PulseEmailMode>("every_change");
  const [editEmailMinSeverity, setEditEmailMinSeverity] = useState<PulseAlertSeverity>("action");
  const [editEmailCooldown, setEditEmailCooldown] = useState<string>("0");
  const [editEmailIncludeReport, setEditEmailIncludeReport] = useState(true);
  const [editPortfolioEnabled, setEditPortfolioEnabled] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Collectors list (admin only)
  const [collectors, setCollectors] = useState<string[]>([]);

  // Create new Pull track state
  const [createName, setCreateName] = useState("");
  const [createShort, setCreateShort] = useState("");
  const [createSlug, setCreateSlug] = useState("");
  const [createGroup, setCreateGroup] = useState("");
  const [createMode, setCreateMode] = useState<PulseSourceMode>("http_json");
  const [createPullInterval, setCreatePullInterval] = useState<string>("1800");
  const [createHttpUrl, setCreateHttpUrl] = useState("");
  const [createPrimaryPath, setCreatePrimaryPath] = useState("");
  const [createPrimaryLabel, setCreatePrimaryLabel] = useState("");
  const [createHeadlineTpl, setCreateHeadlineTpl] = useState("");
  const [createCollector, setCreateCollector] = useState("");
  const [createParamsJson, setCreateParamsJson] = useState("{}");
  const [createSecretKey, setCreateSecretKey] = useState("");
  const [createSecretVal, setCreateSecretVal] = useState("");

  // Token manager state
  const [tokens, setTokens] = useState<PulseTokenSummary[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [tokenDays, setTokenDays] = useState<string>("365");
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return;
    setView(initialView);
    setSelectedTrackId(initialTrackId);
    setDetailTab(initialTab || "overview");
    setSelectedRunId(null);
    setShowMutedAlerts(false);
    setConfirmDelete(false);
    setFreshToken(null);
    setTradeModalOpen(false);
    setNowMs(Date.now());
  }, [open, initialView, initialTrackId, initialTab]);

  const loadPortfolio = useCallback(
    async (tid: string) => {
      setPortfolioLoading(true);
      try {
        const qs = new URLSearchParams({ workspaceId, trackId: tid });
        const res = await api<PulsePortfolioSnapshot>(`/api/pulse/portfolio?${qs.toString()}`);
        setPortfolio(res);
      } catch {
        // Non-portfolio tracks or transient errors stay quiet
      } finally {
        setPortfolioLoading(false);
      }
    },
    [workspaceId],
  );

  const activeTracks = useMemo(() => overview?.tracks || [], [overview]);

  const loadDetail = useCallback(
    async (tid: string, changedOnly: boolean, runId: string | null) => {
      setDetailLoading(true);
      try {
        const qs = new URLSearchParams({ workspaceId, trackId: tid });
        if (changedOnly) qs.set("onlyChanged", "1");
        if (runId) qs.set("runId", runId);
        const res = await api<PulseTrackDetailPayload>(`/api/pulse/track?${qs.toString()}`);
        setDetail(res);
      } catch (e) {
        notifyError(e);
      } finally {
        setDetailLoading(false);
      }
    },
    [workspaceId, notifyError],
  );

  useEffect(() => {
    if (!open || view !== "detail" || !selectedTrackId) return;
    void loadDetail(selectedTrackId, onlyChanged, selectedRunId);
  }, [open, view, selectedTrackId, onlyChanged, selectedRunId, loadDetail]);

  useEffect(() => {
    if (!detail?.track) return;
    const tr = detail.track;
    setEditName(tr.name);
    setEditShort(tr.shortName);
    setEditGroup(tr.group);
    const sec = tr.expectedIntervalSec;
    const preset = INTERVAL_PRESETS.find((p) => p.sec === sec);
    setEditInterval(preset ? preset.value : sec ? String(sec) : "none");

    const src = tr.source;
    setEditSourceMode(src?.mode || "push");
    const psec = src?.intervalSec ?? null;
    const pPreset = PULL_INTERVAL_PRESETS.find((p) => p.sec === psec);
    setEditPullInterval(pPreset ? pPreset.value : psec ? String(psec) : "manual");
    setEditHttpUrl(src?.url || "");
    setEditHttpMethod(src?.method || "GET");
    setEditPrimaryPath(src?.extract?.primaryPath || "");
    setEditPrimaryLabel(src?.extract?.primaryLabel || "");
    setEditHeadlineTpl(src?.extract?.headlineTemplate || "");
    setEditCollector(src?.collector || "");
    setEditParamsJson(JSON.stringify(src?.params || {}, null, 2));
    setNewSecretKey("");
    setNewSecretVal("");
    const em = tr.email;
    setEditEmailEnabled(Boolean(em?.enabled));
    setEditEmailRecipients((em?.recipients || []).join(", "));
    setEditEmailMode(em?.mode || "every_change");
    setEditEmailMinSeverity(em?.minSeverity || "action");
    const csec = em?.cooldownSec ?? 0;
    const cPreset = EMAIL_COOLDOWN_PRESETS.find((p) => p.sec === csec);
    setEditEmailCooldown(cPreset ? cPreset.value : String(csec));
    setEditEmailIncludeReport(em?.includeReport ?? true);
    setEditPortfolioEnabled(Boolean(tr.portfolioEnabled));
  }, [
    detail?.track?.id,
    detail?.track?.name,
    detail?.track?.shortName,
    detail?.track?.group,
    detail?.track?.expectedIntervalSec,
    detail?.track?.source?.mode,
    detail?.track?.source?.intervalSec,
    detail?.track?.source?.url,
    detail?.track?.source?.collector,
    detail?.track?.email?.enabled,
    detail?.track?.email?.mode,
    detail?.track?.email?.minSeverity,
    detail?.track?.email?.cooldownSec,
    detail?.track?.email?.includeReport,
    detail?.track?.email?.recipients?.join(","),
    detail?.track?.portfolioEnabled,
  ]);

  useEffect(() => {
    if (!open || view !== "detail" || !selectedTrackId) {
      setPortfolio(null);
      return;
    }
    const tr = detail?.track || activeTracks.find((x) => x.id === selectedTrackId);
    if (detailTab === "portfolio" || tr?.portfolioEnabled || (tr?.actionOrders && tr.actionOrders.length > 0)) {
      void loadPortfolio(selectedTrackId);
    }
  }, [open, view, selectedTrackId, detailTab, detail?.track?.portfolioEnabled, detail?.track?.actionOrders?.length, activeTracks, loadPortfolio]);

  useEffect(() => {
    if (!open || !isAdmin || (view !== "create" && detailTab !== "settings")) return;
    void api<{ collectors: string[] }>("/api/pulse/collectors")
      .then((res) => setCollectors(res.collectors || []))
      .catch(() => {});
  }, [open, isAdmin, view, detailTab]);

  const loadArchived = useCallback(async () => {
    try {
      const res = await api<PulseOverviewPayload>(
        `/api/pulse/overview?workspaceId=${encodeURIComponent(workspaceId)}&includeArchived=1`,
      );
      setArchivedTracks(res.tracks.filter((tr) => tr.archived));
    } catch (e) {
      notifyError(e);
    }
  }, [workspaceId, notifyError]);

  useEffect(() => {
    if (open && view === "all" && allFilter === "archived") {
      void loadArchived();
    }
  }, [open, view, allFilter, loadArchived]);

  const loadTokens = useCallback(async () => {
    if (!canEdit) return;
    setTokensLoading(true);
    try {
      const res = await api<{ tokens: PulseTokenSummary[] }>(
        `/api/pulse/tokens?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      setTokens(res.tokens);
    } catch (e) {
      notifyError(e);
    } finally {
      setTokensLoading(false);
    }
  }, [workspaceId, canEdit, notifyError]);

  useEffect(() => {
    if (open && view === "tokens") void loadTokens();
  }, [open, view, loadTokens]);

  const currentTrackIndex = useMemo(
    () => (selectedTrackId ? activeTracks.findIndex((tr) => tr.id === selectedTrackId) : -1),
    [activeTracks, selectedTrackId],
  );

  const stepTrack = useCallback(
    (delta: number) => {
      if (activeTracks.length < 2 || currentTrackIndex < 0) return;
      const nextIdx = (currentTrackIndex + delta + activeTracks.length) % activeTracks.length;
      setSelectedTrackId(activeTracks[nextIdx].id);
      setSelectedRunId(null);
      setDetailTab("overview");
      setShowMutedAlerts(false);
      setConfirmDelete(false);
    },
    [activeTracks, currentTrackIndex],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (!inInput && view === "detail" && e.key === "ArrowLeft") {
        e.preventDefault();
        stepTrack(-1);
      } else if (!inInput && view === "detail" && e.key === "ArrowRight") {
        e.preventDefault();
        stepTrack(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, view, onClose, stepTrack]);

  const handleAlertAction = async (alert: PulseAlertView, action: "ack" | "unack" | "snooze") => {
    if (!detail?.track) return;
    setBusyKey(`alert:${alert.key}:${action}`);
    try {
      const res = await api<{ track: PulseTrackSummary; allAlerts: PulseAlertView[] }>("/api/pulse/alerts/action", {
        workspaceId,
        trackId: detail.track.id,
        alertKey: alert.key,
        action,
        fingerprint: alert.fingerprint,
        ...(action === "snooze" ? { snoozeUntil: nextMorning9amMs() } : {}),
      });
      setDetail((prev) => (prev ? { ...prev, track: res.track, allAlerts: res.allAlerts } : prev));
      await onOverviewChanged();
      if (action === "ack") notify(t("Hinweis bestätigt.", "Alert acknowledged."));
      else if (action === "snooze") notify(t("Bis morgen 09:00 zurückgestellt.", "Snoozed until tomorrow 09:00."));
      else notify(t("Hinweis wieder aktiviert.", "Alert restored."));
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateTrack = async (patch: Record<string, unknown>, message?: string) => {
    if (!detail?.track) return;
    setBusyKey("track:update");
    try {
      const res = await api<{ deleted?: boolean; track?: PulseTrackSummary }>("/api/pulse/track/update", {
        workspaceId,
        trackId: detail.track.id,
        ...patch,
      });
      await onOverviewChanged();
      if (res.deleted || patch.archived === true) {
        if (message) notify(message);
        setView("all");
        setSelectedTrackId(null);
        setDetail(null);
      } else if (res.track) {
        setDetail((prev) => (prev ? { ...prev, track: res.track! } : prev));
        if (message) notify(message);
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendTestEmail = async () => {
    if (!detail?.track) return;
    const parsed = parseRecipientInput(editEmailRecipients);
    if (parsed.invalid.length > 0) {
      notifyError(
        new Error(
          t("Ungültige E-Mail-Adresse: {0}", "Invalid e-mail address: {0}").replace("{0}", parsed.invalid[0]),
        ),
      );
      return;
    }
    if (parsed.valid.length === 0) {
      notifyError(new Error(t("Bitte mindestens eine Empfänger-E-Mail angeben.", "Please enter at least one recipient e-mail address.")));
      return;
    }
    setBusyKey("track:email-test");
    try {
      const res = await api<{ ok: true; sent: number; recipients: string[]; subject: string }>("/api/pulse/track/email-test", {
        workspaceId,
        trackId: detail.track.id,
        recipients: parsed.valid,
        includeReport: editEmailIncludeReport,
      });
      notify(
        t("Test-E-Mail an {0} Empfänger gesendet.", "Test e-mail sent to {0} recipient(s).").replace("{0}", String(res.sent)),
      );
      await loadDetail(detail.track.id, onlyChanged, selectedRunId);
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyKey(null);
    }
  };

  const handleLivePullTrack = async (trackId: string) => {
    setBusyKey("track:pull");
    try {
      const res = await api<PulseRefreshResult>("/api/pulse/refresh", {
        workspaceId,
        trackId,
        force: true,
      });
      if (onOverviewUpdate) onOverviewUpdate(res.overview);
      else await onOverviewChanged();
      await loadDetail(trackId, onlyChanged, null);
      setSelectedRunId(null);
      if (res.failed > 0) {
        notify(t("Abruf fehlgeschlagen – Details im Hinweis.", "Pull failed — check alert details."));
      } else {
        notify(t("Live aktualisiert.", "Live synced."));
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreatePullTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = createName.trim();
    const slug = (createSlug.trim() || slugifyTrack(name)).toLowerCase();
    if (!name || !slug) return;
    let params: Record<string, unknown> | undefined;
    if (createMode === "collector") {
      try {
        const parsed = JSON.parse(createParamsJson.trim() || "{}");
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Params must be a JSON object.");
        params = parsed as Record<string, unknown>;
      } catch (err) {
        notifyError(err);
        return;
      }
    }
    const intervalSec = createPullInterval === "manual" ? null : Number(createPullInterval) || 1800;
    const setSecrets =
      createSecretKey.trim() && createSecretVal.trim()
        ? { [createSecretKey.trim()]: createSecretVal.trim() }
        : undefined;

    setBusyKey("track:create");
    try {
      const res = await api<{ track: PulseTrackSummary; refreshed?: PulseRefreshResult }>("/api/pulse/track/create", {
        workspaceId,
        slug,
        name,
        shortName: createShort.trim() || name.slice(0, 20),
        group: createGroup.trim(),
        pullNow: createMode !== "push",
        source: {
          mode: createMode,
          intervalSec,
          ...(createMode === "http_json"
            ? {
                url: createHttpUrl.trim(),
                method: "GET",
                extract: {
                  ...(createPrimaryPath.trim() ? { primaryPath: createPrimaryPath.trim() } : {}),
                  ...(createPrimaryLabel.trim() ? { primaryLabel: createPrimaryLabel.trim() } : {}),
                  ...(createHeadlineTpl.trim() ? { headlineTemplate: createHeadlineTpl.trim() } : {}),
                },
              }
            : {}),
          ...(createMode === "collector"
            ? {
                collector: createCollector,
                params,
              }
            : {}),
          ...(setSecrets ? { setSecrets } : {}),
        },
      });
      if (res.refreshed && onOverviewUpdate) onOverviewUpdate(res.refreshed.overview);
      else await onOverviewChanged();
      setCreateName("");
      setCreateShort("");
      setCreateSlug("");
      setCreateHttpUrl("");
      setCreatePrimaryPath("");
      setCreatePrimaryLabel("");
      setCreateHeadlineTpl("");
      setCreateParamsJson("{}");
      setCreateSecretKey("");
      setCreateSecretVal("");
      setSelectedTrackId(res.track.id);
      setSelectedRunId(null);
      setDetailTab("overview");
      setView("detail");
      notify(t("Track erstellt und abgerufen.", "Track created and synced."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnarchiveTrack = async (trackId: string) => {
    setBusyKey(`unarchive:${trackId}`);
    try {
      await api("/api/pulse/track/update", { workspaceId, trackId, archived: false });
      await onOverviewChanged();
      await loadArchived();
      notify(t("Track wiederhergestellt.", "Track restored."));
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tokenName.trim();
    if (!clean) return;
    setBusyKey("token:create");
    try {
      const days = tokenDays === "never" ? null : Number(tokenDays) || 365;
      const res = await api<{ token: string; record: PulseTokenSummary }>("/api/pulse/tokens/create", {
        workspaceId,
        name: clean,
        days,
      });
      setFreshToken(res.token);
      setTokenName("");
      setTokens((prev) => [res.record, ...prev]);
      notify(t("Pulse-Token erstellt.", "Pulse token created."));
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    setBusyKey(`token:revoke:${tokenId}`);
    try {
      await api("/api/pulse/tokens/revoke", { workspaceId, tokenId });
      setTokens((prev) => prev.filter((tk) => tk.id !== tokenId));
      notify(t("Token widerrufen.", "Token revoked."));
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyKey(null);
    }
  };

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1600);
    });
  };

  // Grouped tracks for All view
  const groupedTracks = useMemo(() => {
    const source = allFilter === "archived" ? archivedTracks || [] : activeTracks;
    const q = search.trim().toLowerCase();
    const filtered = source.filter((tr) => {
      if (allFilter === "attention" && tr.activeAlerts.length === 0 && tr.effectiveStatus === "ok") return false;
      if (!q) return true;
      return (
        tr.name.toLowerCase().includes(q) ||
        tr.shortName.toLowerCase().includes(q) ||
        tr.slug.toLowerCase().includes(q) ||
        tr.group.toLowerCase().includes(q) ||
        tr.headline.toLowerCase().includes(q)
      );
    });
    const map = new Map<string, PulseTrackSummary[]>();
    for (const tr of filtered) {
      const g = tr.group || "";
      const list = map.get(g);
      if (list) list.push(tr);
      else map.set(g, [tr]);
    }
    return [...map.entries()].sort(([a], [b]) => {
      if (!a && b) return 1;
      if (a && !b) return -1;
      return a.localeCompare(b);
    });
  }, [activeTracks, archivedTracks, allFilter, search]);

  if (!open || typeof document === "undefined") return null;

  const track = detail?.track || null;
  const activeAlerts = (detail?.allAlerts || []).filter((a) => a.state === "active");
  const mutedAlerts = (detail?.allAlerts || []).filter((a) => a.state !== "active");
  const origin = typeof window !== "undefined" ? window.location.origin : "https://your-flowplan";
  const curlExample = `curl -sS -X POST "${origin}/api/pulse/ingest" \\
  -H "Authorization: Bearer ${freshToken || "fpp_YOUR_TOKEN"}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "slug": "my-job",
    "name": "Daily Job",
    "shortName": "Job",
    "group": "Automation",
    "status": "ok",
    "expectedIntervalSec": 93600,
    "headline": "Completed cleanly",
    "primaryMetric": {"label": "Total", "value": "42", "delta": "+3", "numeric": 42}
  }'`;

  return createPortal(
    <div
      className={`daily-drawer-backdrop pulse-drawer-backdrop mode-${peekMode}`}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className={`daily-drawer-panel pulse-drawer mode-${peekMode}`}
        role="dialog"
        aria-modal="true"
        aria-label={track ? track.name : t("Statusleiste", "Pulse")}
      >
        {/* ---- Top Navigation Header ---- */}
        <div className="daily-drawer-topbar pulse-drawer-topbar">
          <div className="pulse-drawer-nav">
            {view !== "all" ? (
              <button
                type="button"
                className="pulse-back-btn"
                onClick={() => {
                  setView("all");
                  setConfirmDelete(false);
                }}
              >
                <ArrowLeft size={14} aria-hidden />
                <span>{t("Alle", "All")} ({activeTracks.length})</span>
              </button>
            ) : (
              <div className="pulse-drawer-brand">
                <Pulse size={16} aria-hidden />
                <span>{t("Laufende Aufgaben", "Routine Pulse")}</span>
              </div>
            )}

            {view === "detail" && activeTracks.length > 1 && (
              <div className="pulse-step-btns">
                <button
                  type="button"
                  className="qm-icon-btn"
                  onClick={() => stepTrack(-1)}
                  title={t("Vorheriger Track (←)", "Previous track (←)")}
                  aria-label={t("Vorheriger Track", "Previous track")}
                >
                  <CaretLeft size={14} />
                </button>
                <button
                  type="button"
                  className="qm-icon-btn"
                  onClick={() => stepTrack(1)}
                  title={t("Nächster Track (→)", "Next track (→)")}
                  aria-label={t("Nächster Track", "Next track")}
                >
                  <CaretRight size={14} />
                </button>
              </div>
            )}
          </div>

          <div className="daily-drawer-controls">
            {view === "detail" && track && canEdit && (
              <button
                type="button"
                className={`qm-icon-btn${track.pinned ? " active" : ""}`}
                disabled={busyKey !== null}
                onClick={() =>
                  void handleUpdateTrack(
                    { pinned: !track.pinned },
                    track.pinned ? t("Von der Leiste gelöst.", "Unpinned from strip.") : t("Oben angeheftet.", "Pinned to strip."),
                  )
                }
                title={track.pinned ? t("Lösen", "Unpin") : t("In Leiste anheften", "Pin to strip")}
                aria-label={track.pinned ? t("Lösen", "Unpin") : t("In Leiste anheften", "Pin to strip")}
              >
                <PushPin size={15} weight={track.pinned ? "fill" : "regular"} />
              </button>
            )}

            {view === "detail" && track && (
              <button
                type="button"
                className="qm-icon-btn"
                disabled={detailLoading || busyKey === "track:pull"}
                onClick={() => {
                  if (canEdit && track.source && track.source.mode !== "push") {
                    void handleLivePullTrack(track.id);
                  } else {
                    void loadDetail(track.id, onlyChanged, selectedRunId);
                  }
                }}
                title={
                  canEdit && track.source && track.source.mode !== "push"
                    ? t("Jetzt live abrufen", "Pull live now")
                    : t("Aktualisieren", "Refresh")
                }
                aria-label={t("Aktualisieren", "Refresh")}
              >
                <ArrowClockwise size={15} className={detailLoading || busyKey === "track:pull" ? "pulse-spin" : ""} />
              </button>
            )}

            {canEdit && view !== "tokens" && (
              <button
                type="button"
                className="qm-icon-btn"
                onClick={() => setView("tokens")}
                title={t("Ingest-Tokens & API", "Ingest tokens & API")}
                aria-label={t("Ingest-Tokens & API", "Ingest tokens & API")}
              >
                <Key size={15} />
              </button>
            )}

            <button
              type="button"
              className="qm-icon-btn"
              onClick={onTogglePeekMode}
              title={peekMode === "side" ? t("Zentriert öffnen", "Center peek") : t("Seitlich öffnen", "Side peek")}
              aria-label={peekMode === "side" ? t("Zentriert öffnen", "Center peek") : t("Seitlich öffnen", "Side peek")}
            >
              {peekMode === "side" ? <CornersOut size={15} /> : <SidebarSimple size={15} />}
            </button>

            <button
              type="button"
              className="qm-icon-btn"
              onClick={onClose}
              title={t("Schließen (Esc)", "Close (Esc)")}
              aria-label={t("Schließen", "Close")}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* ---- VIEW 1: ALL TRACKS OVERVIEW ---- */}
        {view === "all" && (
          <div className="pulse-drawer-body">
            <div className="pulse-all-toolbar">
              <div className="pulse-seg" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={allFilter === "all"}
                  className={allFilter === "all" ? "active" : ""}
                  onClick={() => setAllFilter("all")}
                >
                  {t("Aktiv", "Active")} ({activeTracks.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={allFilter === "attention"}
                  className={allFilter === "attention" ? "active" : ""}
                  onClick={() => setAllFilter("attention")}
                >
                  {t("Achtung", "Attention")} ({activeTracks.filter((tr) => tr.activeAlerts.length > 0 || tr.effectiveStatus !== "ok").length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={allFilter === "archived"}
                  className={allFilter === "archived" ? "active" : ""}
                  onClick={() => setAllFilter("archived")}
                >
                  {t("Archiv", "Archived")}
                </button>
              </div>
              <div className="pulse-search-box">
                <MagnifyingGlass size={14} aria-hidden />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("Tracks durchsuchen…", "Search tracks…")}
                />
              </div>
              {canEdit && (
                <button
                  type="button"
                  className="button primary compact"
                  onClick={() => {
                    setCreateMode("http_json");
                    setView("create");
                  }}
                >
                  <Plus size={13} aria-hidden />
                  {t("Neu", "New track")}
                </button>
              )}
            </div>

            {groupedTracks.length === 0 ? (
              <div className="pulse-empty-panel">
                <Pulse size={28} aria-hidden />
                <p>
                  {allFilter === "archived"
                    ? t("Keine archivierten Tracks.", "No archived tracks.")
                    : allFilter === "attention"
                      ? t("Alles ruhig – aktuell keine offenen Hinweise.", "All clear — no active alerts right now.")
                      : t("Noch keine Routine-Berichte eingegangen.", "No routine status reports ingested yet.")}
                </p>
                {canEdit && allFilter === "all" && activeTracks.length === 0 && (
                  <button type="button" className="button primary compact" onClick={() => setView("tokens")}>
                    <Key size={14} aria-hidden />
                    {t("Ingest-Token erstellen", "Create ingest token")}
                  </button>
                )}
              </div>
            ) : (
              <div className="pulse-group-list">
                {groupedTracks.map(([groupName, tracks]) => (
                  <section key={groupName || "__ungrouped"} className="pulse-group-section">
                    <h3 className="pulse-group-heading">
                      {groupName || t("Ohne Gruppe", "Ungrouped")}
                      <span>{tracks.length}</span>
                    </h3>
                    <div className="pulse-track-list">
                      {tracks.map((tr) => (
                        <div
                          key={tr.id}
                          className={`pulse-track-row${tr.activeAlerts.length > 0 ? " has-alerts" : ""}${tr.muted ? " is-muted" : ""}`}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            if (tr.archived) return;
                            setSelectedTrackId(tr.id);
                            setSelectedRunId(null);
                            setDetailTab("overview");
                            setView("detail");
                          }}
                          onKeyDown={(e) => {
                            if ((e.key === "Enter" || e.key === " ") && !tr.archived) {
                              e.preventDefault();
                              setSelectedTrackId(tr.id);
                              setSelectedRunId(null);
                              setDetailTab("overview");
                              setView("detail");
                            }
                          }}
                        >
                          <div className="pulse-track-row-top">
                            <span className={`pulse-dot ${statusDotClass(tr.effectiveStatus, tr.stale, tr.muted)}`} aria-hidden />
                            <span className="pulse-track-row-name">{tr.name}</span>
                            {tr.pinned && <PushPin size={12} weight="fill" className="pulse-pin-mark" aria-hidden />}
                            {tr.muted && (
                              <span className="pulse-mini-badge is-muted">
                                <BellSlash size={11} aria-hidden />
                                {t("Pausiert", "Muted")}
                              </span>
                            )}
                            {tr.activeAlerts.length > 0 && (
                              <span className={`pulse-mini-badge is-${tr.effectiveStatus}`}>
                                {tr.activeAlerts.length}
                              </span>
                            )}
                            <span className="pulse-track-row-time">{formatRelative(tr.lastRunAt, nowMs, t)}</span>
                          </div>
                          {tr.headline && <p className="pulse-track-row-headline">{tr.headline}</p>}
                          <div className="pulse-track-row-bottom">
                            <div className="pulse-track-row-metrics">
                              {tr.metrics.slice(0, 3).map((m, idx) => (
                                <span key={m.key || idx} className="pulse-inline-kpi">
                                  <span className="pulse-inline-kpi-label">{m.label}</span>
                                  <span className="pulse-inline-kpi-val">{m.value}</span>
                                  {m.delta && <span className="pulse-inline-kpi-delta">{m.delta}</span>}
                                </span>
                              ))}
                            </div>
                            {tr.archived && canEdit ? (
                              <button
                                type="button"
                                className="button compact"
                                disabled={busyKey !== null}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleUnarchiveTrack(tr.id);
                                }}
                              >
                                {t("Wiederherstellen", "Restore")}
                              </button>
                            ) : (
                              <ArrowRight size={14} className="pulse-row-arrow" aria-hidden />
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ---- VIEW 2: SINGLE TRACK DETAIL ---- */}
        {view === "detail" && (
          <div className="pulse-drawer-body">
            {detailLoading && !track ? (
              <div className="pulse-empty-panel">
                <p>{t("Wird geladen…", "Loading…")}</p>
              </div>
            ) : !track ? (
              <div className="pulse-empty-panel">
                <p>{t("Track nicht gefunden.", "Track not found.")}</p>
              </div>
            ) : (
              <>
                <header className="pulse-detail-head">
                  <div className="pulse-detail-title-row">
                    <span className={`pulse-dot is-lg ${statusDotClass(track.effectiveStatus, track.stale, track.muted)}`} aria-hidden />
                    <h2>{track.name}</h2>
                    {track.group && <span className="pulse-group-chip">{track.group}</span>}
                  </div>
                  <div className="pulse-detail-meta">
                    <span>
                      <Clock size={12} aria-hidden />
                      {t("Zuletzt", "Last report")} {formatRelative(track.lastRunAt, nowMs, t)} ({formatStamp(track.lastRunAt, tag)})
                    </span>
                    <span>·</span>
                    <span>
                      {track.source?.mode === "push"
                        ? `${t("Push", "Push")} · ${formatInterval(track.expectedIntervalSec, t)}`
                        : `${track.source?.mode === "collector" ? t("Server-Collector", "Server collector") : t("HTTP-Abruf", "HTTP pull")} · ${
                            track.source?.intervalSec ? formatInterval(track.source.intervalSec, t) : t("manuell", "manual")
                          }`}
                    </span>
                    {track.email?.enabled && track.email.recipients.length > 0 && (
                      <>
                        <span>·</span>
                        <span className="pulse-email-meta">
                          <EnvelopeSimple size={12} aria-hidden />
                          {t("E-Mail an {0}", "E-mail to {0}").replace("{0}", String(track.email.recipients.length))}
                        </span>
                      </>
                    )}
                    {track.muted && (
                      <>
                        <span>·</span>
                        <span className="pulse-muted-flag">{t("Überwachung pausiert", "Monitoring muted")}</span>
                      </>
                    )}
                  </div>
                  {track.headline && <p className="pulse-detail-headline">{track.headline}</p>}
                </header>

                <div className="pulse-detail-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailTab === "overview"}
                    className={detailTab === "overview" ? "active" : ""}
                    onClick={() => setDetailTab("overview")}
                  >
                    {t("Aktueller Stand", "Latest report")}
                    {activeAlerts.length > 0 && <span className="pulse-tab-count">{activeAlerts.length}</span>}
                  </button>
                  {(track.portfolioEnabled || (detail?.actionOrders?.length || 0) > 0 || detailTab === "portfolio") && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={detailTab === "portfolio"}
                      className={detailTab === "portfolio" ? "active" : ""}
                      onClick={() => setDetailTab("portfolio")}
                    >
                      {t("Depot & Watch", "Portfolio")}
                      {portfolio && portfolio.positions.length > 0 && (
                        <span className="pulse-tab-count is-neutral">{portfolio.positions.length}</span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailTab === "history"}
                    className={detailTab === "history" ? "active" : ""}
                    onClick={() => setDetailTab("history")}
                  >
                    {t("Verlauf", "History")} ({detail?.runs.length ?? 0})
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={detailTab === "settings"}
                      className={detailTab === "settings" ? "active" : ""}
                      onClick={() => setDetailTab("settings")}
                    >
                      {t("Einstellungen", "Settings")}
                    </button>
                  )}
                </div>

                {/* --- DETAIL TAB 1: OVERVIEW --- */}
                {detailTab === "overview" && (
                  <div className="pulse-tab-content">
                    {(detail?.actionOrders?.length || 0) > 0 && (
                      <section className="pulse-orders-section">
                        <div className="pulse-orders-head">
                          <h3 className="pulse-section-label">
                            {t("Aktions-Orders (1-Klick verbuchen)", "Action orders (one-click fill)")}
                          </h3>
                          {canEdit && (
                            <button
                              type="button"
                              className="pulse-link-reset"
                              onClick={() => {
                                setTradeModalPreset({ side: "buy" });
                                setTradeModalOpen(true);
                              }}
                            >
                              + {t("Manuell buchen", "Log trade")}
                            </button>
                          )}
                        </div>
                        <div className="pulse-order-stack">
                          {(detail?.actionOrders || []).map((ord: PulseActionOrder) => {
                            const doneToday = Boolean(portfolio?.executedSignalKeysToday?.includes(ord.key));
                            const isRotate = ord.side === "rotate" || Boolean(ord.rotateFromSymbol);
                            const isSell =
                              ord.side === "sell" ||
                              ord.action.includes("卖") ||
                              ord.action.includes("止损") ||
                              ord.action.includes("止盈") ||
                              ord.action.includes("减仓");
                            const isBuy =
                              ord.side === "buy" || ord.action === "买入" || ord.action === "等回调买";
                            const canLog = canEdit && (isBuy || isSell || isRotate);
                            const tone = isRotate
                              ? "is-rotate"
                              : ord.action.includes("止损")
                                ? "is-stop"
                                : isSell
                                  ? "is-sell"
                                  : ord.action === "买入"
                                    ? "is-buy"
                                    : ord.action === "等回调买"
                                      ? "is-watch"
                                      : "is-hold";
                            return (
                              <div key={ord.key} className={`pulse-order-card ${tone}${ord.urgent ? " is-urgent" : ""}`}>
                                <div className="pulse-order-top">
                                  <div className="pulse-order-id">
                                    <span className={`pulse-order-badge ${tone}`}>{ord.action}</span>
                                    <strong>{ord.name}</strong>
                                    <code className="pulse-code">{ord.symbol}</code>
                                    {ord.sector && <span className="pulse-pf-tag">{ord.sector}</span>}
                                    {doneToday && <span className="pulse-pf-tag is-done">✓ {t("Heute verbucht", "Logged today")}</span>}
                                  </div>
                                  <div className="pulse-order-px">
                                    {ord.currentPrice ? (
                                      <code>{ord.currentPrice}</code>
                                    ) : null}
                                    {ord.changePct !== undefined && ord.changePct !== 0 && (
                                      <small className={ord.changePct >= 0 ? "is-pos" : "is-neg"}>
                                        {ord.changePct >= 0 ? "+" : ""}
                                        {ord.changePct.toFixed(1)}%
                                      </small>
                                    )}
                                  </div>
                                </div>

                                {isRotate && ord.rotateFromSymbol && (
                                  <div className="pulse-order-rotate-line">
                                    <span>
                                      {t("Schritt 1 verkaufen", "Step 1 sell")}:{" "}
                                      <strong>{ord.rotateFromName || ord.rotateFromSymbol}</strong>{" "}
                                      <code>{ord.rotateFromSymbol}</code>
                                      {ord.rotateFromQty ? ` × ${ord.rotateFromQty}` : ""}
                                    </span>
                                    <ArrowRight size={12} />
                                    <span>
                                      {t("Schritt 2 kaufen", "Step 2 buy")}: <strong>{ord.name}</strong>
                                    </span>
                                  </div>
                                )}

                                <div className="pulse-order-meta">
                                  {ord.orderPrice && <span>{ord.orderPrice}</span>}
                                  {ord.suggestedQty && ord.suggestedQty > 0 ? (
                                    <span>
                                      <strong>{ord.suggestedQty} {t("Stück", "sh")}</strong>
                                      {ord.suggestedAmount ? ` (≈ ¥${Math.round(ord.suggestedAmount).toLocaleString("zh-CN")})` : ""}
                                    </span>
                                  ) : ord.targetPositionPct ? (
                                    <span>{t("Ziel", "Target")} {ord.targetPositionPct}%</span>
                                  ) : null}
                                  {ord.sellableQty !== undefined && isSell && (
                                    <span className={ord.sellableQty > 0 ? "is-pos" : "is-warn"}>
                                      {t("Verkaufbar", "Sellable")}: {ord.sellableQty}
                                      {ord.todayLockedQty ? ` (T+1 锁 ${ord.todayLockedQty})` : ""}
                                    </span>
                                  )}
                                  {(ord.stopLoss || ord.takeProfit) && (
                                    <span>
                                      {ord.stopLoss ? `SL ${ord.stopLoss}` : ""}
                                      {ord.stopLoss && ord.takeProfit ? " / " : ""}
                                      {ord.takeProfit ? `TP ${ord.takeProfit}` : ""}
                                    </span>
                                  )}
                                </div>

                                {ord.plainReason && <p className="pulse-order-reason">{ord.plainReason}</p>}

                                {canLog && (
                                  <div className="pulse-order-actions">
                                    <button
                                      type="button"
                                      className="pulse-alert-btn is-ack"
                                      onClick={() => {
                                        setTradeModalPreset(presetFromActionOrder(ord, portfolio));
                                        setTradeModalOpen(true);
                                      }}
                                    >
                                      <Check size={12} aria-hidden />
                                      {isRotate ? t("Umschichtung buchen", "Log rotation") : t("Ausführung buchen", "Log fill")}
                                    </button>
                                    {(isBuy || isRotate) && (
                                      <button
                                        type="button"
                                        className="pulse-alert-btn"
                                        disabled={busyKey !== null}
                                        onClick={async () => {
                                          setBusyKey(`ord-ignore:${ord.key}`);
                                          try {
                                            const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/watches/action", {
                                              workspaceId,
                                              trackId: track.id,
                                              symbol: ord.symbol,
                                              action: "ignore_today",
                                            });
                                            setPortfolio(next);
                                            notify(t("{0} für heute ignoriert.", "Ignored {0} for today.").replace("{0}", ord.name));
                                          } catch (err) {
                                            notifyError(err);
                                          } finally {
                                            setBusyKey(null);
                                          }
                                        }}
                                      >
                                        {t("Heute ignorieren", "Ignore today")}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {activeAlerts.length > 0 && (
                      <section className="pulse-alerts-section">
                        <h3 className="pulse-section-label">
                          <WarningCircle size={14} aria-hidden />
                          {t("Offene Hinweise", "Needs attention")} ({activeAlerts.length})
                        </h3>
                        <div className="pulse-alert-stack">
                          {activeAlerts.map((a) => (
                            <div key={a.key} className={`pulse-alert-card sev-${a.severity}`}>
                              <div className="pulse-alert-main">
                                <div className="pulse-alert-title-row">
                                  <span className={`pulse-dot sev-${a.severity}`} aria-hidden />
                                  <span className="pulse-alert-title">{a.title}</span>
                                  {a.url && (
                                    <a
                                      href={a.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="pulse-alert-ext"
                                      title={t("Link öffnen", "Open link")}
                                    >
                                      <ArrowSquareOut size={13} />
                                    </a>
                                  )}
                                </div>
                                {a.detail && <p className="pulse-alert-detail">{a.detail}</p>}
                              </div>
                              {canEdit && (
                                <div className="pulse-alert-actions">
                                  <button
                                    type="button"
                                    className="pulse-alert-btn"
                                    disabled={busyKey !== null}
                                    onClick={() => void handleAlertAction(a, "snooze")}
                                  >
                                    {t("Morgen erneut", "Snooze")}
                                  </button>
                                  <button
                                    type="button"
                                    className="pulse-alert-btn is-ack"
                                    disabled={busyKey !== null}
                                    onClick={() => void handleAlertAction(a, "ack")}
                                  >
                                    <Check size={12} aria-hidden />
                                    {t("Bestätigen", "Ack")}
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </section>
                    )}

                    {/* Upcoming scheduled human window (not yet due) */}
                    {track.nextAction && !track.nextActionDue && (
                      <div className="pulse-upcoming-card">
                        <Clock size={14} aria-hidden />
                        <div className="pulse-upcoming-text">
                          <strong>{track.nextAction.title}</strong>
                          <span>
                            {t("Geplant ab", "Planned for")} {formatDueTime(track.nextAction.dueAt, tag)}
                            {track.nextAction.detail ? ` · ${track.nextAction.detail}` : ""}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Metrics grid + Sparklines */}
                    {(track.metrics.length > 0 || (detail?.sparklines.length || 0) > 0) && (
                      <section className="pulse-kpi-section">
                        {track.metrics.length > 0 && (
                          <div className="pulse-kpi-grid">
                            {track.metrics.map((m, idx) => (
                              <div key={m.key || idx} className={`pulse-kpi-card tone-${m.tone || "neutral"}`}>
                                <span className="pulse-kpi-label">{m.label}</span>
                                <div className="pulse-kpi-val-row">
                                  <span className="pulse-kpi-val">{m.value}</span>
                                  {m.delta && <span className="pulse-kpi-delta">{m.delta}</span>}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                        {detail && detail.sparklines.length > 0 && (
                          <div className="pulse-spark-grid">
                            {detail.sparklines.slice(0, 3).map((s) => (
                              <PulseSparkline key={s.key} series={s} />
                            ))}
                          </div>
                        )}
                      </section>
                    )}

                    {/* Quick external links */}
                    {track.links.length > 0 && (
                      <div className="pulse-links-row">
                        {track.links.map((lk, idx) => (
                          <a
                            key={idx}
                            href={lk.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="pulse-link-chip"
                          >
                            <span>{lk.label}</span>
                            <ArrowSquareOut size={12} aria-hidden />
                          </a>
                        ))}
                      </div>
                    )}

                    {/* Full Markdown Report */}
                    {detail?.reportMarkdown ? (
                      <section className="pulse-report-section">
                        <div className="pulse-report-head">
                          <span>{t("Vollständiger Bericht", "Full report")}</span>
                          {selectedRunId && selectedRunId !== track.lastRunId && (
                            <button
                              type="button"
                              className="pulse-link-reset"
                              onClick={() => setSelectedRunId(null)}
                            >
                              {t("Zurück zum neuesten", "Back to latest")}
                            </button>
                          )}
                        </div>
                        <div className="pulse-markdown-wrap">
                          <AgentMarkdown text={detail.reportMarkdown} />
                        </div>
                      </section>
                    ) : (
                      <p className="pulse-no-report">{t("Kein ausführlicher Markdown-Bericht angehängt.", "No detailed Markdown report attached.")}</p>
                    )}

                    {/* Muted / Acked historical alerts */}
                    {mutedAlerts.length > 0 && (
                      <section className="pulse-muted-section">
                        <button
                          type="button"
                          className="pulse-muted-toggle"
                          onClick={() => setShowMutedAlerts((v) => !v)}
                        >
                          {showMutedAlerts ? <CaretDown size={13} /> : <CaretRight size={13} />}
                          <span>
                            {t("Bestätigte / zurückgestellte Hinweise", "Acknowledged / snoozed alerts")} ({mutedAlerts.length})
                          </span>
                        </button>
                        {showMutedAlerts && (
                          <div className="pulse-muted-list">
                            {mutedAlerts.map((a) => (
                              <div key={a.key} className="pulse-muted-row">
                                <div className="pulse-muted-info">
                                  <span className="pulse-muted-title">{a.title}</span>
                                  <span className="pulse-muted-sub">
                                    {a.state === "snoozed" && a.ackUntil
                                      ? t("Zurückgestellt bis {0}", "Snoozed until {0}").replace("{0}", formatStamp(a.ackUntil, tag))
                                      : t("Bestätigt (stumm bis zur Änderung)", "Acknowledged (muted until changed)")}
                                  </span>
                                </div>
                                {canEdit && (
                                  <button
                                    type="button"
                                    className="pulse-alert-btn"
                                    disabled={busyKey !== null}
                                    onClick={() => void handleAlertAction(a, "unack")}
                                  >
                                    {t("Wiederherstellen", "Restore")}
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    )}
                  </div>
                )}

                {/* --- DETAIL TAB 1.5: REAL PORTFOLIO & WATCHLIST --- */}
                {detailTab === "portfolio" && (
                  <PulsePortfolioPanel
                    workspaceId={workspaceId}
                    trackId={track.id}
                    snapshot={portfolio}
                    loading={portfolioLoading}
                    canEdit={canEdit}
                    onSnapshotChange={(next) => setPortfolio(next)}
                    onOpenTradeModal={(preset) => {
                      setTradeModalPreset(preset);
                      setTradeModalOpen(true);
                    }}
                    notify={notify}
                  />
                )}

                {/* --- DETAIL TAB 2: HISTORY TIMELINE --- */}
                {detailTab === "history" && (
                  <div className="pulse-tab-content">
                    <div className="pulse-history-bar">
                      <label className="pulse-check-toggle">
                        <input
                          type="checkbox"
                          checked={onlyChanged}
                          onChange={(e) => setOnlyChanged(e.target.checked)}
                        />
                        <span>{t("Nur Läufe mit Änderungen zeigen", "Only show runs with changes")}</span>
                      </label>
                    </div>
                    {!detail || detail.runs.length === 0 ? (
                      <div className="pulse-empty-panel">
                        <p>
                          {onlyChanged
                            ? t("Keine geänderten Läufe vorhanden.", "No runs with changes recorded yet.")
                            : t("Noch keine Verlaufsdaten.", "No run history yet.")}
                        </p>
                      </div>
                    ) : (
                      <div className="pulse-timeline">
                        {detail.runs.map((r) => {
                          const isSelected = detail.selectedRunId === r.id;
                          return (
                            <div
                              key={r.id}
                              className={`pulse-run-item${isSelected ? " is-selected" : ""}${r.hasReport ? " is-clickable" : ""}`}
                              onClick={() => {
                                if (!r.hasReport) return;
                                setSelectedRunId(r.id);
                                setDetailTab("overview");
                              }}
                            >
                              <div className="pulse-run-top">
                                <span className={`pulse-dot ${statusDotClass(r.status)}`} aria-hidden />
                                <span className="pulse-run-time">{formatStamp(r.createdAt, tag)}</span>
                                {r.hasChanges && <span className="pulse-change-tag">{t("Änderung", "Changed")}</span>}
                                {r.primaryMetric && (
                                  <span className="pulse-run-metric">
                                    {r.primaryMetric.value}
                                    {r.primaryMetric.delta ? ` (${r.primaryMetric.delta})` : ""}
                                  </span>
                                )}
                              </div>
                              {r.headline && <p className="pulse-run-headline">{r.headline}</p>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* --- DETAIL TAB 3: TRACK SETTINGS --- */}
                {detailTab === "settings" && canEdit && (
                  <div className="pulse-tab-content">
                    <form
                      className="pulse-settings-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const sec =
                          editInterval === "none"
                            ? null
                            : Number(editInterval) >= 60
                              ? Math.round(Number(editInterval))
                              : null;
                        let parsedParams: Record<string, unknown> | undefined;
                        if (editSourceMode === "collector") {
                          try {
                            const p = JSON.parse(editParamsJson.trim() || "{}");
                            if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("Params must be a JSON object.");
                            parsedParams = p as Record<string, unknown>;
                          } catch (err) {
                            notifyError(err);
                            return;
                          }
                        }
                        const pullIntervalSec =
                          editSourceMode === "push" || editPullInterval === "manual"
                            ? null
                            : Number(editPullInterval) >= 60
                              ? Math.round(Number(editPullInterval))
                              : null;
                        const setSecrets =
                          newSecretKey.trim() && newSecretVal.trim()
                            ? { [newSecretKey.trim()]: newSecretVal.trim() }
                            : undefined;

                        const parsedEmails = parseRecipientInput(editEmailRecipients);
                        if (parsedEmails.invalid.length > 0) {
                          notifyError(
                            new Error(
                              t("Ungültige E-Mail-Adresse: {0}", "Invalid e-mail address: {0}").replace("{0}", parsedEmails.invalid[0]),
                            ),
                          );
                          return;
                        }
                        if (editEmailEnabled && parsedEmails.valid.length === 0) {
                          notifyError(
                            new Error(
                              t("Bitte mindestens eine Empfänger-E-Mail angeben.", "Please enter at least one recipient e-mail address."),
                            ),
                          );
                          return;
                        }
                        const emailCooldownSec = Math.max(0, Math.round(Number(editEmailCooldown) || 0));

                        void handleUpdateTrack(
                          {
                            name: editName.trim() || track.name,
                            shortName: editShort.trim(),
                            group: editGroup.trim(),
                            expectedIntervalSec: sec,
                            source: {
                              mode: editSourceMode,
                              intervalSec: pullIntervalSec,
                              ...(editSourceMode === "http_json"
                                ? {
                                    url: editHttpUrl.trim(),
                                    method: editHttpMethod,
                                    extract: {
                                      ...(editPrimaryPath.trim() ? { primaryPath: editPrimaryPath.trim() } : {}),
                                      ...(editPrimaryLabel.trim() ? { primaryLabel: editPrimaryLabel.trim() } : {}),
                                      ...(editHeadlineTpl.trim() ? { headlineTemplate: editHeadlineTpl.trim() } : {}),
                                    },
                                  }
                                : {}),
                              ...(editSourceMode === "collector"
                                ? {
                                    collector: editCollector,
                                    params: parsedParams,
                                  }
                                : {}),
                              ...(setSecrets ? { setSecrets } : {}),
                            },
                            email: {
                              enabled: editEmailEnabled,
                              recipients: parsedEmails.valid,
                              mode: editEmailMode,
                              minSeverity: editEmailMinSeverity,
                              cooldownSec: emailCooldownSec,
                              includeReport: editEmailIncludeReport,
                            },
                            portfolioEnabled: editPortfolioEnabled,
                          },
                          t("Einstellungen gespeichert.", "Track settings saved."),
                        ).then(() => {
                          setNewSecretKey("");
                          setNewSecretVal("");
                        });
                      }}
                    >
                      <label>
                        <span>{t("Anzeigename", "Display name")}</span>
                        <input value={editName} maxLength={80} onChange={(e) => setEditName(e.target.value)} />
                      </label>
                      <label>
                        <span>{t("Kurzname in der Statusleiste", "Short label in top strip")}</span>
                        <input value={editShort} maxLength={32} onChange={(e) => setEditShort(e.target.value)} />
                      </label>
                      <label>
                        <span>{t("Gruppe / Projekt", "Group / Project")}</span>
                        <input
                          value={editGroup}
                          maxLength={60}
                          placeholder={t("z. B. Nebenprojekte, Infrastruktur", "e.g. Side projects, Infra")}
                          onChange={(e) => setEditGroup(e.target.value)}
                        />
                      </label>

                      <div className="pulse-settings-divider" />
                      <h3 className="pulse-section-label">{t("Datenquelle & Synchronisation", "Data source & sync")}</h3>

                      <label>
                        <span>{t("Modus", "Source mode")}</span>
                        <select
                          value={editSourceMode}
                          onChange={(e) => setEditSourceMode(e.target.value as PulseSourceMode)}
                        >
                          <option value="push">{t("Externer Push (POST /api/pulse/ingest)", "External push (POST /api/pulse/ingest)")}</option>
                          <option value="http_json">{t("Server-Abruf: HTTP JSON API", "Server pull: HTTP JSON API")}</option>
                          {(isAdmin || editSourceMode === "collector") && (
                            <option value="collector">{t("Server-Abruf: Lokaler Collector", "Server pull: Local collector script")}</option>
                          )}
                        </select>
                      </label>

                      {editSourceMode !== "push" && (
                        <label>
                          <span>{t("Abruf-Intervall", "Auto-sync interval")}</span>
                          <select value={editPullInterval} onChange={(e) => setEditPullInterval(e.target.value)}>
                            {PULL_INTERVAL_PRESETS.map((p) => (
                              <option key={p.value} value={p.value}>
                                {t(p.de, p.en)}
                              </option>
                            ))}
                            {editPullInterval !== "manual" && !PULL_INTERVAL_PRESETS.some((p) => p.value === editPullInterval) && (
                              <option value={editPullInterval}>{formatInterval(Number(editPullInterval), t)}</option>
                            )}
                          </select>
                        </label>
                      )}

                      {editSourceMode === "http_json" && (
                        <>
                          <div className="pulse-inline-fields">
                            <label className="pulse-field-grow">
                              <span>URL</span>
                              <input
                                value={editHttpUrl}
                                placeholder="https://api.example.com/status"
                                onChange={(e) => setEditHttpUrl(e.target.value)}
                              />
                            </label>
                            <label className="pulse-field-sm">
                              <span>{t("Methode", "Method")}</span>
                              <select
                                value={editHttpMethod}
                                onChange={(e) => setEditHttpMethod(e.target.value as "GET" | "POST")}
                              >
                                <option value="GET">GET</option>
                                <option value="POST">POST</option>
                              </select>
                            </label>
                          </div>
                          <div className="pulse-inline-fields">
                            <label className="pulse-field-grow">
                              <span>{t("Primärwert-Pfad (JSON)", "Primary value path (JSON)")}</span>
                              <input
                                value={editPrimaryPath}
                                placeholder="data.total"
                                onChange={(e) => setEditPrimaryPath(e.target.value)}
                              />
                            </label>
                            <label className="pulse-field-sm">
                              <span>{t("Bezeichnung", "Label")}</span>
                              <input
                                value={editPrimaryLabel}
                                placeholder="Total"
                                onChange={(e) => setEditPrimaryLabel(e.target.value)}
                              />
                            </label>
                          </div>
                          <label>
                            <span>{t("Zusammenfassungs-Vorlage", "Headline template")}</span>
                            <input
                              value={editHeadlineTpl}
                              placeholder="Status {{status}} · Total {{data.total}}"
                              onChange={(e) => setEditHeadlineTpl(e.target.value)}
                            />
                          </label>
                        </>
                      )}

                      {editSourceMode === "collector" && (
                        <>
                          <label>
                            <span>{t("Collector-Skript", "Collector script")}</span>
                            <select value={editCollector} onChange={(e) => setEditCollector(e.target.value)}>
                              <option value="">{t("Bitte wählen…", "Select collector…")}</option>
                              {collectors.map((c) => (
                                <option key={c} value={c}>{c}</option>
                              ))}
                              {editCollector && !collectors.includes(editCollector) && (
                                <option value={editCollector}>{editCollector}</option>
                              )}
                            </select>
                          </label>
                          <label>
                            <span>{t("Dynamische Parameter (JSON)", "Dynamic parameters (JSON)")}</span>
                            <textarea
                              className="pulse-json-area"
                              rows={4}
                              value={editParamsJson}
                              onChange={(e) => setEditParamsJson(e.target.value)}
                            />
                          </label>
                        </>
                      )}

                      {editSourceMode !== "push" && (
                        <div className="pulse-secrets-box">
                          <span className="pulse-secrets-label">
                            {editSourceMode === "http_json"
                              ? t("Verschlüsselte HTTP-Header", "Encrypted HTTP headers")
                              : t("Verschlüsselte Umgebungsvariablen", "Encrypted environment secrets")}
                          </span>
                          {(track.source?.secretKeys || []).length > 0 && (
                            <div className="pulse-secret-chips">
                              {track.source.secretKeys.map((sk) => (
                                <span key={sk} className="pulse-secret-chip">
                                  <code>{sk}</code>
                                  <button
                                    type="button"
                                    aria-label={t("Entfernen", "Remove")}
                                    onClick={() =>
                                      void handleUpdateTrack(
                                        { source: { removeSecretKeys: [sk] } },
                                        t("Geheimnis entfernt.", "Secret removed."),
                                      )
                                    }
                                  >
                                    <X size={11} />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                          <div className="pulse-inline-fields">
                            <input
                              className="pulse-field-sm"
                              value={newSecretKey}
                              placeholder={editSourceMode === "http_json" ? "Authorization" : "API_TOKEN"}
                              onChange={(e) => setNewSecretKey(e.target.value)}
                            />
                            <input
                              className="pulse-field-grow"
                              type="password"
                              value={newSecretVal}
                              placeholder={t("Neuen Wert setzen (verschlüsselt gespeichert)", "Set new value (stored encrypted)")}
                              onChange={(e) => setNewSecretVal(e.target.value)}
                            />
                          </div>
                        </div>
                      )}

                      <label>
                        <span>{t("Heartbeat-Zeitlimit", "Stale heartbeat threshold")}</span>
                        <select value={editInterval} onChange={(e) => setEditInterval(e.target.value)}>
                          {INTERVAL_PRESETS.map((p) => (
                            <option key={p.value} value={p.value}>
                              {t(p.de, p.en)}
                            </option>
                          ))}
                          {editInterval !== "none" && !INTERVAL_PRESETS.some((p) => p.value === editInterval) && (
                            <option value={editInterval}>{formatInterval(Number(editInterval), t)}</option>
                          )}
                        </select>
                      </label>

                      <div className="pulse-settings-divider" />
                      <div className="pulse-email-head">
                        <h3 className="pulse-section-label">
                          <EnvelopeSimple size={14} aria-hidden />
                          {t("E-Mail-Push", "E-mail notifications")}
                        </h3>
                        {(detail?.mailConfigured ?? overview?.mailConfigured) ? (
                          <span className="pulse-smtp-badge is-ready">
                            {t("SMTP aktiv", "SMTP ready")}
                            {track.emailLastSentAt > 0
                              ? ` · ${t("Zuletzt", "Last")} ${formatRelative(track.emailLastSentAt, nowMs, t)}`
                              : ""}
                          </span>
                        ) : (
                          <span className="pulse-smtp-badge is-off">{t("SMTP nicht konfiguriert", "SMTP not configured")}</span>
                        )}
                      </div>

                      {!(detail?.mailConfigured ?? overview?.mailConfigured) && (
                        <p className="pulse-email-hint">
                          {t(
                            "Setze SMTP_HOST in der Instanz-Konfiguration, damit Flowplan E-Mails zustellen kann.",
                            "Configure SMTP_HOST on this Flowplan instance to enable outbound e-mail delivery.",
                          )}
                        </p>
                      )}

                      <div className="pulse-email-box">
                        <label className="pulse-check-toggle pulse-email-toggle">
                          <input
                            type="checkbox"
                            checked={editEmailEnabled}
                            onChange={(e) => setEditEmailEnabled(e.target.checked)}
                          />
                          <span>{t("E-Mail-Versand für diesen Track aktivieren", "Enable e-mail push for this track")}</span>
                        </label>

                        <label>
                          <span>{t("Empfänger-E-Mails (kommagetrennt, beliebige Adressen)", "Recipient e-mails (comma-separated, any external address)")}</span>
                          <input
                            value={editEmailRecipients}
                            placeholder="you@gmail.com, ops@example.com"
                            onChange={(e) => setEditEmailRecipients(e.target.value)}
                          />
                        </label>

                        <label>
                          <span>{t("Auslöser / Versandmodus", "Trigger mode")}</span>
                          <select value={editEmailMode} onChange={(e) => setEditEmailMode(e.target.value as PulseEmailMode)}>
                            <option value="every_change">
                              {t("Bei jeder Änderung & Aktion (empfohlen)", "On every change & alert (recommended)")}
                            </option>
                            <option value="alerts_only">
                              {t("Nur bei neuen Hinweisen / Aktionen", "Only on new alerts / actions")}
                            </option>
                            <option value="all_runs">
                              {t("Bei jedem Lauf (auch ohne Änderung)", "On every run (even without changes)")}
                            </option>
                          </select>
                        </label>

                        <div className="pulse-inline-fields">
                          <label className="pulse-field-grow">
                            <span>{t("Mindest-Stufe für Hinweise", "Minimum alert severity")}</span>
                            <select
                              value={editEmailMinSeverity}
                              onChange={(e) => setEditEmailMinSeverity(e.target.value as PulseAlertSeverity)}
                            >
                              <option value="action">{t("Aktion & höher (empfohlen)", "Action & higher (recommended)")}</option>
                              <option value="warn">{t("Warnung & Fehler", "Warning & error")}</option>
                              <option value="error">{t("Nur Fehler", "Errors only")}</option>
                              <option value="info">{t("Alle Hinweise (inkl. Info)", "All alerts (incl. info)")}</option>
                            </select>
                          </label>
                          <label className="pulse-field-grow">
                            <span>{t("Abkühlzeit (Cooldown)", "Cooldown")}</span>
                            <select value={editEmailCooldown} onChange={(e) => setEditEmailCooldown(e.target.value)}>
                              {EMAIL_COOLDOWN_PRESETS.map((p) => (
                                <option key={p.value} value={p.value}>
                                  {t(p.de, p.en)}
                                </option>
                              ))}
                              {!EMAIL_COOLDOWN_PRESETS.some((p) => p.value === editEmailCooldown) && (
                                <option value={editEmailCooldown}>{`${editEmailCooldown}s`}</option>
                              )}
                            </select>
                          </label>
                        </div>

                        <label className="pulse-check-toggle pulse-email-toggle">
                          <input
                            type="checkbox"
                            checked={editEmailIncludeReport}
                            onChange={(e) => setEditEmailIncludeReport(e.target.checked)}
                          />
                          <span>{t("Vollständigen Markdown-Bericht in E-Mail einbetten", "Include full Markdown report in e-mail")}</span>
                        </label>

                        <label className="pulse-check-toggle pulse-email-toggle">
                          <input
                            type="checkbox"
                            checked={editPortfolioEnabled}
                            onChange={(e) => setEditPortfolioEnabled(e.target.checked)}
                          />
                          <span>{t("Depot-Buchung & Live-Watchlist aktivieren", "Enable real portfolio ledger & live watchlist")}</span>
                        </label>

                        <div className="pulse-email-test-row">
                          <button
                            type="button"
                            className="button compact"
                            disabled={
                              busyKey !== null ||
                              !(detail?.mailConfigured ?? overview?.mailConfigured) ||
                              parseRecipientInput(editEmailRecipients).valid.length === 0
                            }
                            onClick={() => void handleSendTestEmail()}
                          >
                            <PaperPlaneTilt size={13} aria-hidden />
                            {busyKey === "track:email-test"
                              ? t("Wird gesendet…", "Sending…")
                              : t("Test-E-Mail senden", "Send test e-mail")}
                          </button>
                          <span className="pulse-email-test-note">
                            {t(
                              "Sendet den neuesten Bericht dieses Tracks sofort an die oben genannten Empfänger.",
                              "Sends this track's latest report immediately to the recipients above.",
                            )}
                          </span>
                        </div>
                      </div>

                      <div className="pulse-settings-actions">
                        {editSourceMode !== "push" && (
                          <button
                            type="button"
                            className="button compact"
                            disabled={busyKey !== null}
                            onClick={() => void handleLivePullTrack(track.id)}
                          >
                            <ArrowClockwise size={13} className={busyKey === "track:pull" ? "pulse-spin" : ""} aria-hidden />
                            {t("Jetzt abrufen", "Pull now")}
                          </button>
                        )}
                        <button type="submit" className="button primary compact" disabled={busyKey !== null}>
                          {t("Speichern", "Save changes")}
                        </button>
                      </div>
                    </form>

                    <div className="pulse-settings-divider" />

                    <div className="pulse-danger-zone">
                      <div className="pulse-danger-row">
                        <div>
                          <strong>{track.muted ? t("Überwachung fortsetzen", "Resume monitoring") : t("Überwachung pausieren", "Mute track")}</strong>
                          <p>{t("Pausierte Tracks lösen weder Warnungen noch Zeitüberschreitungen aus.", "Muted tracks stay quiet and suppress alerts and stale warnings.")}</p>
                        </div>
                        <button
                          type="button"
                          className="button compact"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void handleUpdateTrack(
                              { muted: !track.muted },
                              track.muted ? t("Überwachung aktiv.", "Track unmuted.") : t("Track pausiert.", "Track muted."),
                            )
                          }
                        >
                          <BellSlash size={14} aria-hidden />
                          {track.muted ? t("Aktivieren", "Unmute") : t("Pausieren", "Mute")}
                        </button>
                      </div>

                      <div className="pulse-danger-row">
                        <div>
                          <strong>{t("Track archivieren", "Archive track")}</strong>
                          <p>{t("Aus der Statusleiste ausblenden; Verlauf bleibt im Archiv erhalten.", "Hide from the top strip while keeping history in Archived.")}</p>
                        </div>
                        <button
                          type="button"
                          className="button compact"
                          disabled={busyKey !== null}
                          onClick={() => void handleUpdateTrack({ archived: true }, t("Track archiviert.", "Track archived."))}
                        >
                          <Archive size={14} aria-hidden />
                          {t("Archivieren", "Archive")}
                        </button>
                      </div>

                      <div className="pulse-danger-row">
                        <div>
                          <strong>{t("Endgültig löschen", "Delete permanently")}</strong>
                          <p>{t("Löscht den Track samt vollständigem Verlauf.", "Deletes this track and all of its run history.")}</p>
                        </div>
                        {!confirmDelete ? (
                          <button
                            type="button"
                            className="button compact danger"
                            onClick={() => setConfirmDelete(true)}
                          >
                            <Trash size={14} aria-hidden />
                            {t("Löschen", "Delete")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="button compact danger-solid"
                            disabled={busyKey !== null}
                            onClick={() => void handleUpdateTrack({ delete: true }, t("Track gelöscht.", "Track deleted."))}
                          >
                            {t("Wirklich löschen", "Confirm delete")}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ---- VIEW 4: CREATE NEW PULL TRACK ---- */}
        {view === "create" && canEdit && (
          <div className="pulse-drawer-body">
            <header className="pulse-detail-head">
              <div className="pulse-detail-title-row">
                <Plus size={18} aria-hidden />
                <h2>{t("Neuen dynamischen Track anlegen", "Create dynamic pull track")}</h2>
              </div>
              <p className="pulse-detail-headline">
                {t(
                  "Flowplan ruft die Datenquelle automatisch im gewählten Intervall sowie per Klick auf Aktualisieren ab.",
                  "Flowplan polls this source automatically on schedule and on demand when you click Refresh.",
                )}
              </p>
            </header>

            <form className="pulse-settings-form" onSubmit={handleCreatePullTrack}>
              <div className="pulse-inline-fields">
                <label className="pulse-field-grow">
                  <span>{t("Anzeigename", "Display name")}</span>
                  <input
                    required
                    value={createName}
                    maxLength={80}
                    placeholder={t("z. B. API-Status", "e.g. Service Status")}
                    onChange={(e) => {
                      const v = e.target.value;
                      setCreateName(v);
                      if (!createSlug) setCreateShort(v.slice(0, 16));
                    }}
                  />
                </label>
                <label className="pulse-field-sm">
                  <span>{t("Kurzname", "Short label")}</span>
                  <input
                    value={createShort}
                    maxLength={32}
                    placeholder="API"
                    onChange={(e) => setCreateShort(e.target.value)}
                  />
                </label>
              </div>

              <div className="pulse-inline-fields">
                <label className="pulse-field-grow">
                  <span>{t("Kennung (Slug)", "Slug")}</span>
                  <input
                    value={createSlug}
                    maxLength={64}
                    placeholder={slugifyTrack(createName) || "my-service"}
                    onChange={(e) => setCreateSlug(e.target.value)}
                  />
                </label>
                <label className="pulse-field-grow">
                  <span>{t("Gruppe / Projekt", "Group / Project")}</span>
                  <input
                    value={createGroup}
                    maxLength={60}
                    placeholder={t("z. B. Nebenprojekte, Infrastruktur", "e.g. Side projects, Infra")}
                    onChange={(e) => setCreateGroup(e.target.value)}
                  />
                </label>
              </div>

              <div className="pulse-inline-fields">
                <label className="pulse-field-grow">
                  <span>{t("Datenquelle", "Source mode")}</span>
                  <select value={createMode} onChange={(e) => setCreateMode(e.target.value as PulseSourceMode)}>
                    <option value="http_json">{t("HTTP JSON API", "HTTP JSON API")}</option>
                    {isAdmin && <option value="collector">{t("Lokaler Collector", "Local collector script")}</option>}
                  </select>
                </label>
                <label className="pulse-field-grow">
                  <span>{t("Abruf-Intervall", "Auto-sync interval")}</span>
                  <select value={createPullInterval} onChange={(e) => setCreatePullInterval(e.target.value)}>
                    {PULL_INTERVAL_PRESETS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {t(p.de, p.en)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {createMode === "http_json" && (
                <>
                  <label>
                    <span>URL</span>
                    <input
                      required
                      value={createHttpUrl}
                      placeholder="https://api.example.com/v1/summary"
                      onChange={(e) => setCreateHttpUrl(e.target.value)}
                    />
                  </label>
                  <div className="pulse-inline-fields">
                    <label className="pulse-field-grow">
                      <span>{t("Primärwert-Pfad (optional)", "Primary JSON path (optional)")}</span>
                      <input
                        value={createPrimaryPath}
                        placeholder="data.count"
                        onChange={(e) => setCreatePrimaryPath(e.target.value)}
                      />
                    </label>
                    <label className="pulse-field-sm">
                      <span>{t("Bezeichnung", "Label")}</span>
                      <input
                        value={createPrimaryLabel}
                        placeholder="Count"
                        onChange={(e) => setCreatePrimaryLabel(e.target.value)}
                      />
                    </label>
                  </div>
                  <label>
                    <span>{t("Zusammenfassungs-Vorlage (optional)", "Headline template (optional)")}</span>
                    <input
                      value={createHeadlineTpl}
                      placeholder="Active {{data.count}} · Status {{status}}"
                      onChange={(e) => setCreateHeadlineTpl(e.target.value)}
                    />
                  </label>
                </>
              )}

              {createMode === "collector" && (
                <>
                  <label>
                    <span>{t("Collector-Skript", "Collector script")}</span>
                    <select required value={createCollector} onChange={(e) => setCreateCollector(e.target.value)}>
                      <option value="">{t("Bitte wählen…", "Select collector…")}</option>
                      {collectors.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>{t("Dynamische Parameter (JSON)", "Dynamic parameters (JSON)")}</span>
                    <textarea
                      className="pulse-json-area"
                      rows={4}
                      value={createParamsJson}
                      onChange={(e) => setCreateParamsJson(e.target.value)}
                    />
                  </label>
                </>
              )}

              <div className="pulse-secrets-box">
                <span className="pulse-secrets-label">
                  {createMode === "http_json"
                    ? t("Optionaler verschlüsselter Header", "Optional encrypted HTTP header")
                    : t("Optionale verschlüsselte Umgebungsvariable", "Optional encrypted env secret")}
                </span>
                <div className="pulse-inline-fields">
                  <input
                    className="pulse-field-sm"
                    value={createSecretKey}
                    placeholder={createMode === "http_json" ? "Authorization" : "API_TOKEN"}
                    onChange={(e) => setCreateSecretKey(e.target.value)}
                  />
                  <input
                    className="pulse-field-grow"
                    type="password"
                    value={createSecretVal}
                    placeholder={t("Geheimwert (verschlüsselt)", "Secret value (encrypted)")}
                    onChange={(e) => setCreateSecretVal(e.target.value)}
                  />
                </div>
              </div>

              <div className="pulse-settings-actions">
                <button type="button" className="button compact" onClick={() => setView("all")}>
                  {t("Abbrechen", "Cancel")}
                </button>
                <button type="submit" className="button primary compact" disabled={busyKey !== null}>
                  {t("Anlegen & abrufen", "Create & pull now")}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* ---- VIEW 3: INGEST TOKENS & PROTOCOL ---- */}
        {view === "tokens" && (
          <div className="pulse-drawer-body">
            <header className="pulse-detail-head">
              <div className="pulse-detail-title-row">
                <Key size={18} aria-hidden />
                <h2>{t("Ingest-Tokens & API", "Ingest Tokens & API")}</h2>
              </div>
              <p className="pulse-detail-headline">
                {t(
                  "Schmale Schreib-Tokens (fpp_…) ausschließlich für Status-Uploads. Kein Zugriff auf Notizen, Dateien oder Aufgaben – ideal für Remote-Server und Cronjobs.",
                  "Narrow write-only tokens (fpp_…) scoped strictly to status ingestion. Zero access to notes, files, or tasks — safe for remote servers and cron jobs.",
                )}
              </p>
            </header>

            {canEdit && (
              <form className="pulse-token-form" onSubmit={handleCreateToken}>
                <input
                  value={tokenName}
                  maxLength={80}
                  placeholder={t("Name (z. B. prod-server, GitHub Actions)", "Name (e.g. prod-server, GitHub Actions)")}
                  onChange={(e) => setTokenName(e.target.value)}
                />
                <select value={tokenDays} onChange={(e) => setTokenDays(e.target.value)}>
                  <option value="90">{t("90 Tage", "90 days")}</option>
                  <option value="365">{t("1 Jahr", "1 year")}</option>
                  <option value="never">{t("Kein Ablauf", "No expiry")}</option>
                </select>
                <button type="submit" className="button primary compact" disabled={busyKey !== null || !tokenName.trim()}>
                  <Plus size={14} aria-hidden />
                  {t("Erstellen", "Create")}
                </button>
              </form>
            )}

            {freshToken && (
              <div className="pulse-fresh-token">
                <div className="pulse-fresh-token-head">
                  <strong>{t("Token jetzt kopieren – wird nur einmal angezeigt", "Copy token now — shown only once")}</strong>
                  <button
                    type="button"
                    className="button compact"
                    onClick={() => copyText("fresh-token", freshToken)}
                  >
                    {copiedKey === "fresh-token" ? <Check size={13} /> : <Copy size={13} />}
                    {copiedKey === "fresh-token" ? t("Kopiert", "Copied") : t("Kopieren", "Copy")}
                  </button>
                </div>
                <code>{freshToken}</code>
              </div>
            )}

            <section className="pulse-token-list-sec">
              <h3 className="pulse-section-label">{t("Aktive Pulse-Tokens", "Active Pulse tokens")} ({tokens.length})</h3>
              {tokensLoading ? (
                <p className="pulse-no-report">{t("Wird geladen…", "Loading…")}</p>
              ) : tokens.length === 0 ? (
                <p className="pulse-no-report">{t("Noch keine Pulse-Tokens angelegt.", "No pulse tokens created yet.")}</p>
              ) : (
                <div className="pulse-token-list">
                  {tokens.map((tk) => (
                    <div key={tk.id} className="pulse-token-row">
                      <div className="pulse-token-info">
                        <strong>{tk.name}</strong>
                        <span>
                          <code>{tk.prefix}…</code> · {t("Erstellt", "Created")} {formatStamp(tk.createdAt, tag)}
                          {tk.lastUsedAt ? ` · ${t("Zuletzt", "Used")} ${formatRelative(tk.lastUsedAt, nowMs, t)}` : ""}
                        </span>
                      </div>
                      {canEdit && (
                        <button
                          type="button"
                          className="button compact danger"
                          disabled={busyKey !== null}
                          onClick={() => void handleRevokeToken(tk.id)}
                        >
                          {t("Widerrufen", "Revoke")}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="pulse-snippet-sec">
              <div className="pulse-report-head">
                <span>{t("Push-Beispiel (POST /api/pulse/ingest)", "Push example (POST /api/pulse/ingest)")}</span>
                <button type="button" className="pulse-link-reset" onClick={() => copyText("curl", curlExample)}>
                  {copiedKey === "curl" ? t("Kopiert", "Copied") : t("Kopieren", "Copy")}
                </button>
              </div>
              <pre className="pulse-code-snippet">
                <code>{curlExample}</code>
              </pre>
            </section>
          </div>
        )}
      </aside>
      {selectedTrackId && (
        <PulseTradeModal
          open={tradeModalOpen}
          workspaceId={workspaceId}
          trackId={selectedTrackId}
          snapshot={portfolio}
          preset={tradeModalPreset}
          onClose={() => setTradeModalOpen(false)}
          onSaved={(next) => {
            setPortfolio(next);
            void onOverviewChanged();
          }}
          notify={notify}
        />
      )}
    </div>,
    document.body,
  );
}
