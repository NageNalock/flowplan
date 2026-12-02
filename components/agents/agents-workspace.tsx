"use client";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowClockwise,
  ArrowSquareOut,
  CheckCircle,
  Clock,
  Code,
  Desktop,
  DownloadSimple,
  FilePlus,
  FolderSimple,
  Image as ImageIcon,
  Lightning,
  MagnifyingGlass,
  PaintBrush,
  PaperPlaneTilt,
  Plus,
  Robot,
  ShieldWarning,
  SpinnerGap,
  StopCircle,
  Terminal,
  Trash,
  UploadSimple,
  WarningCircle,
  X,
  XCircle,
} from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import { ImageViewer } from "../image-viewer";
import { AgentMarkdown } from "./agent-markdown";
import {
  AGENT_EFFORTS,
  type AgentAttachment,
  type AgentCliCapability,
  type AgentEffort,
  type AgentKind,
  type AgentNodeSummary,
  type AgentOverviewPayload,
  type AgentScene,
  type AgentTaskDetailPayload,
  type AgentTaskStatus,
  type AgentTaskSummary,
  type AgentTurn,
} from "@/lib/agents-shared";

const PREFS_KEY = "flowplan:agents:prefs:v1";

type SavedPrefs = {
  nodeId?: string;
  agentKind?: AgentKind;
  scene?: AgentScene;
  model?: string;
  effort?: AgentEffort;
  workdir?: string;
  timeoutSec?: number;
};

function loadPrefs(): SavedPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as SavedPrefs) : {};
  } catch {
    return {};
  }
}

function savePrefs(patch: SavedPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...patch }));
  } catch {}
}

function formatRelative(tsMs: number | string | null | undefined, nowMs: number, t: (de: string, en: string) => string): string {
  if (!tsMs) return t("Nie", "Never");
  const ms = typeof tsMs === "number" ? tsMs : Date.parse(tsMs.includes("T") ? tsMs : `${tsMs.replace(" ", "T")}Z`);
  if (!Number.isFinite(ms) || ms <= 0) return t("Unbekannt", "Unknown");
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 15) return t("Gerade eben", "Just now");
  if (diffSec < 60) return `${diffSec}s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function formatDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return "";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

function statusClass(status: AgentTaskStatus): string {
  switch (status) {
    case "running":
    case "cancelling":
      return "is-running";
    case "queued":
      return "is-queued";
    case "completed":
      return "is-done";
    case "failed":
      return "is-failed";
    case "cancelled":
      return "is-cancelled";
  }
}

const DEFAULT_AGENTS: { kind: AgentKind; label: string }[] = [
  { kind: "codex", label: "Codex" },
  { kind: "hakimi", label: "Hakimi (agy)" },
  { kind: "dsh", label: "DeepSeek Harness" },
];

export function AgentsWorkspace({
  workspaceId,
  initialTaskId,
  onSelectTaskHash,
  onOpenPage,
  notify,
  notifyError,
}: {
  workspaceId: string;
  initialTaskId?: string;
  onSelectTaskHash?: (taskId?: string) => void;
  onOpenPage?: (pageId: string) => void;
  notify: (msg: string) => void;
  notifyError: (err: unknown) => void;
}) {
  const t = useT();
  const [overview, setOverview] = useState<AgentOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState<"all" | "active" | "completed" | "failed">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId || null);
  const [creatingNew, setCreatingNew] = useState(!initialTaskId);
  const [detail, setDetail] = useState<AgentTaskDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

  // New task composer state
  const initPrefs = useMemo(() => loadPrefs(), []);
  const [nodeId, setNodeId] = useState<string>(initPrefs.nodeId || "");
  const [agentKind, setAgentKind] = useState<AgentKind>(initPrefs.agentKind || "codex");
  const [scene, setScene] = useState<AgentScene>(initPrefs.scene || "research");
  const [model, setModel] = useState<string>(initPrefs.model || "");
  const [customModelMode, setCustomModelMode] = useState(false);
  const [effort, setEffort] = useState<AgentEffort>(initPrefs.effort || "");
  const [workdir, setWorkdir] = useState<string>(initPrefs.workdir || "");
  const [timeoutSec, setTimeoutSec] = useState<number>(initPrefs.timeoutSec || 1200);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [draftUploads, setDraftUploads] = useState<AgentAttachment[]>([]);
  const [uploadingDraft, setUploadingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Follow-up composer state
  const [followPrompt, setFollowPrompt] = useState("");
  const [followAgent, setFollowAgent] = useState<AgentKind>("codex");
  const [followModel, setFollowModel] = useState("");
  const [followEffort, setFollowEffort] = useState<AgentEffort>("");
  const [followUploads, setFollowUploads] = useState<AgentAttachment[]>([]);
  const [uploadingFollow, setUploadingFollow] = useState(false);
  const [sendingFollow, setSendingFollow] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const draftFileInputRef = useRef<HTMLInputElement>(null);
  const followFileInputRef = useRef<HTMLInputElement>(null);

  const scenes = useMemo(
    () =>
      [
        {
          id: "research" as AgentScene,
          label: t("Recherche & Schreiben", "Research & Writing"),
          desc: t(
            "Nur-Lesen extern, Ergebnisse & Berichte in Flowplan.",
            "Read-only workspace + isolated output artifacts for reports & notes.",
          ),
          icon: MagnifyingGlass,
        },
        {
          id: "draw" as AgentScene,
          label: t("Zeichnen & Diagramme", "Draw & Visuals"),
          desc: t(
            "KI-Bilder, Charts, Mermaid/SVG – Bilder werden automatisch eingebettet.",
            "AI image generation, Python charts, Mermaid/SVG — auto-uploaded & embedded.",
          ),
          icon: PaintBrush,
        },
        {
          id: "code_review" as AgentScene,
          label: t("Code-Analyse (Nur Lesen)", "Code Review (Read-only)"),
          desc: t(
            "Strikter Nur-Lesen-Modus für Fehlersuche & Architektur-Prüfung.",
            "Strict read-only inspection for bug hunting and architecture review.",
          ),
          icon: Code,
        },
        {
          id: "code_edit" as AgentScene,
          label: t("Code ändern (Sicherer Branch)", "Code Edit (Safe Branch)"),
          desc: t(
            "Bearbeitung im eigenen Git-Worktree/Branch ohne Hauptbranch zu ändern.",
            "Edits code in an isolated Git worktree/branch without touching main.",
          ),
          icon: Lightning,
        },
        {
          id: "ops" as AgentScene,
          label: t("Hohe Rechte (Skripte)", "Elevated / Ops"),
          desc: t(
            "Volle lokale Skript-Ausführung mit Timeout-Watchdog.",
            "Unrestricted local scripts/tools protected by dual timeout watchdogs.",
          ),
          icon: ShieldWarning,
        },
      ] as const,
    [t],
  );

  const statusLabel = useCallback(
    (s: AgentTaskStatus) => {
      switch (s) {
        case "queued":
          return t("Warteschlange", "Queued");
        case "running":
          return t("Läuft", "Running");
        case "cancelling":
          return t("Wird abgebrochen…", "Cancelling…");
        case "completed":
          return t("Fertig", "Completed");
        case "failed":
          return t("Fehlgeschlagen", "Failed");
        case "cancelled":
          return t("Abgebrochen", "Cancelled");
      }
    },
    [t],
  );

  const sceneLabel = useCallback(
    (sc: AgentScene) => scenes.find((x) => x.id === sc)?.label || sc,
    [scenes],
  );

  const agentLabel = useCallback(
    (kind: AgentKind) => {
      if (kind === "hakimi") return t("Hakimi (agy)", "Hakimi (agy)");
      if (kind === "dsh") return "DeepSeek Harness";
      if (kind === "codex") return "Codex";
      return t("Benutzerdefiniert", "Custom");
    },
    [t],
  );

  // Sync external hash task change
  useEffect(() => {
    if (initialTaskId) {
      setSelectedTaskId(initialTaskId);
      setCreatingNew(false);
    }
  }, [initialTaskId]);

  const fetchOverview = useCallback(
    async (silent = false) => {
      try {
        const res = await api<AgentOverviewPayload>(
          `/api/agents/overview?workspaceId=${encodeURIComponent(workspaceId)}`,
        );
        setOverview(res);
        setNowTick(res.serverTime || Date.now());
        // Auto-select an online node if none chosen yet
        setNodeId((cur) => {
          if (cur && res.nodes.some((n) => n.id === cur)) return cur;
          const online = res.nodes.find((n) => n.online) || res.nodes[0];
          return online ? online.id : "";
        });
      } catch (err) {
        if (!silent) notifyError(err);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [workspaceId, notifyError],
  );

  const fetchDetail = useCallback(
    async (taskId: string, silent = false) => {
      if (!silent) setDetailLoading(true);
      try {
        const res = await api<AgentTaskDetailPayload>(
          `/api/agents/task?workspaceId=${encodeURIComponent(workspaceId)}&taskId=${encodeURIComponent(taskId)}`,
        );
        setDetail(res);
      } catch (err) {
        if (!silent) notifyError(err);
      } finally {
        if (!silent) setDetailLoading(false);
      }
    },
    [workspaceId, notifyError],
  );

  useEffect(() => {
    void fetchOverview(false);
  }, [fetchOverview]);

  useEffect(() => {
    if (!creatingNew && selectedTaskId) {
      void fetchDetail(selectedTaskId, false);
    }
  }, [creatingNew, selectedTaskId, fetchDetail]);

  // Keep follow-up controls aligned when switching tasks
  useEffect(() => {
    if (!detail?.task) return;
    setFollowAgent(detail.task.agentKind);
    setFollowModel(detail.task.model);
    setFollowEffort(detail.task.effort);
  }, [detail?.task.id, detail?.task.agentKind, detail?.task.model, detail?.task.effort]);

  const hasActiveTasks = useMemo(() => {
    if (detail?.task && ["queued", "running", "cancelling"].includes(detail.task.status)) return true;
    return !!overview?.tasks.some((x) => ["queued", "running", "cancelling"].includes(x.status));
  }, [overview, detail]);

  // Adaptive polling: fast (2.5s) while running/queued, gentle (15s) while idle
  useEffect(() => {
    const intervalMs = hasActiveTasks ? 2500 : 15000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void fetchOverview(true);
      if (!creatingNew && selectedTaskId) {
        void fetchDetail(selectedTaskId, true);
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [hasActiveTasks, creatingNew, selectedTaskId, fetchOverview, fetchDetail]);

  // Local 1-second clock tick when a task is running so elapsed time animates smoothly
  useEffect(() => {
    if (!hasActiveTasks) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveTasks]);

  const nodes = overview?.nodes || [];
  const selectedNode: AgentNodeSummary | null = useMemo(
    () => nodes.find((n) => n.id === nodeId) || nodes.find((n) => n.online) || nodes[0] || null,
    [nodes, nodeId],
  );

  const agentCapabilities: AgentCliCapability[] = useMemo(() => {
    const reported = selectedNode?.capabilities?.agents;
    if (Array.isArray(reported) && reported.length) return reported;
    return DEFAULT_AGENTS.map((a) => ({
      kind: a.kind,
      label: a.label,
      available: true,
      models: [],
      efforts: [...AGENT_EFFORTS],
      supportsImages: true,
      supportsResume: true,
    }));
  }, [selectedNode]);

  const activeAgentCap = useMemo(
    () => agentCapabilities.find((a) => a.kind === agentKind) || null,
    [agentCapabilities, agentKind],
  );

  const followAgentCap = useMemo(
    () => agentCapabilities.find((a) => a.kind === followAgent) || null,
    [agentCapabilities, followAgent],
  );

  const workspacePresets = useMemo(
    () => selectedNode?.capabilities?.workspaces || [],
    [selectedNode],
  );

  const filteredTasks = useMemo(() => {
    const list = overview?.tasks || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((item) => {
      if (filterStatus === "active" && !["queued", "running", "cancelling"].includes(item.status)) return false;
      if (filterStatus === "completed" && item.status !== "completed") return false;
      if (filterStatus === "failed" && !["failed", "cancelled"].includes(item.status)) return false;
      if (q) {
        const hay = `${item.title} ${item.lastPromptPreview} ${item.agentKind} ${item.model} ${item.workdir}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [overview, filterStatus, searchQuery]);

  const uploadImages = useCallback(
    async (files: File[], target: "draft" | "follow") => {
      if (!files.length) return;
      const setUploading = target === "draft" ? setUploadingDraft : setUploadingFollow;
      const setList = target === "draft" ? setDraftUploads : setFollowUploads;
      setUploading(true);
      try {
        for (const file of files) {
          const fd = new FormData();
          fd.set("workspaceId", workspaceId);
          fd.set("direction", "input");
          fd.set("file", file, file.name || `image-${Date.now()}.png`);
          const res = await fetch("/api/agents/upload", { method: "POST", body: fd });
          const data = await res.json().catch(() => null);
          if (!res.ok || !data?.attachment) {
            throw new Error(data?.error || t("Upload fehlgeschlagen.", "Upload failed."));
          }
          setList((prev) => [...prev, data.attachment as AgentAttachment]);
        }
      } catch (err) {
        notifyError(err);
      } finally {
        setUploading(false);
      }
    },
    [workspaceId, notifyError, t],
  );

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>, target: "draft" | "follow") => {
    const items = [...(e.clipboardData?.items || [])];
    const imgs: File[] = [];
    for (const item of items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) imgs.push(file);
      }
    }
    if (imgs.length) {
      e.preventDefault();
      void uploadImages(imgs, target);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>, target: "draft" | "follow") => {
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    void uploadImages(files, target);
  };

  const handleCreateTask = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      savePrefs({ nodeId, agentKind, scene, model, effort, workdir, timeoutSec });
      const res = await api<AgentTaskDetailPayload>("/api/agents/tasks", {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          nodeId: nodeId || null,
          title: title.trim() || undefined,
          prompt: trimmed,
          agentKind,
          scene,
          model: model.trim(),
          effort,
          workdir: workdir.trim(),
          timeoutSec,
          inputFileIds: draftUploads.map((f) => f.fileId),
        }),
      });
      setTitle("");
      setPrompt("");
      setDraftUploads([]);
      setDetail(res);
      setSelectedTaskId(res.task.id);
      setCreatingNew(false);
      onSelectTaskHash?.(res.task.id);
      notify(t("Aufgabe eingereiht.", "Task dispatched."));
      void fetchOverview(true);
    } catch (err) {
      notifyError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendFollowUp = async () => {
    if (!detail?.task || !followPrompt.trim() || sendingFollow) return;
    setSendingFollow(true);
    try {
      const res = await api<AgentTaskDetailPayload>("/api/agents/turns", {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          taskId: detail.task.id,
          prompt: followPrompt.trim(),
          agentKind: followAgent,
          model: followModel.trim(),
          effort: followEffort,
          inputFileIds: followUploads.map((f) => f.fileId),
        }),
      });
      setFollowPrompt("");
      setFollowUploads([]);
      setDetail(res);
      notify(t("Folgeauftrag gesendet.", "Follow-up dispatched."));
      void fetchOverview(true);
    } catch (err) {
      notifyError(err);
    } finally {
      setSendingFollow(false);
    }
  };

  const handleCancel = async (force = false) => {
    if (!detail?.task || busyAction) return;
    setBusyAction("cancel");
    try {
      const res = await api<AgentTaskDetailPayload>("/api/agents/cancel", {
        method: "POST",
        body: JSON.stringify({ workspaceId, taskId: detail.task.id, force }),
      });
      setDetail(res);
      notify(force ? t("Zwangsweise abgebrochen.", "Force cancelled.") : t("Abbruch angefordert.", "Cancellation requested."));
      void fetchOverview(true);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetry = async () => {
    if (!detail?.task || busyAction) return;
    setBusyAction("retry");
    try {
      const res = await api<AgentTaskDetailPayload>("/api/agents/retry", {
        method: "POST",
        body: JSON.stringify({ workspaceId, taskId: detail.task.id }),
      });
      setDetail(res);
      notify(t("Erneut eingereiht.", "Re-queued for retry."));
      void fetchOverview(true);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveAsNote = async () => {
    if (!detail?.task || busyAction) return;
    setBusyAction("save-note");
    try {
      const res = await api<{ pageId: string; title: string }>("/api/agents/save-note", {
        method: "POST",
        body: JSON.stringify({ workspaceId, taskId: detail.task.id }),
      });
      notify(t("Als Notiz gespeichert.", "Saved as note."));
      void fetchDetail(detail.task.id, true);
      void fetchOverview(true);
      if (res.pageId) onOpenPage?.(res.pageId);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteTask = async () => {
    if (!detail?.task || busyAction) return;
    if (!window.confirm(t("Diese Agent-Aufgabe wirklich löschen?", "Delete this agent task and its attachments?"))) return;
    setBusyAction("delete");
    try {
      await api("/api/agents/delete", {
        method: "POST",
        body: JSON.stringify({ workspaceId, taskId: detail.task.id }),
      });
      setDetail(null);
      setSelectedTaskId(null);
      setCreatingNew(true);
      onSelectTaskHash?.(undefined);
      notify(t("Aufgabe gelöscht.", "Task deleted."));
      void fetchOverview(true);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteNode = async (idToRemove: string) => {
    if (!window.confirm(t("Diesen Offline-Knoten aus der Liste entfernen?", "Remove this offline runner node from the list?"))) return;
    try {
      await api("/api/agents/node-delete", {
        method: "POST",
        body: JSON.stringify({ workspaceId, nodeId: idToRemove }),
      });
      void fetchOverview(true);
    } catch (err) {
      notifyError(err);
    }
  };

  const openTask = (task: AgentTaskSummary) => {
    setSelectedTaskId(task.id);
    setCreatingNew(false);
    onSelectTaskHash?.(task.id);
  };

  const openNewComposer = () => {
    setCreatingNew(true);
    setSelectedTaskId(null);
    onSelectTaskHash?.(undefined);
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>, action: () => void) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      action();
    }
  };

  const renderTurn = (turn: AgentTurn) => {
    const inputAtts = turn.attachments.filter((a) => a.direction === "input");
    const outputAtts = turn.attachments.filter((a) => a.direction === "output");
    const outputImgs = outputAtts.filter((a) => a.isImage);
    const outputFiles = outputAtts.filter((a) => !a.isImage);
    const isRunning = turn.status === "running" || turn.status === "cancelling";
    const elapsedMs = isRunning && turn.startedAt ? Math.max(0, nowTick - turn.startedAt) : turn.summary.durationMs;

    return (
      <article key={turn.id} className="agent-turn-card">
        <div className="agent-turn-user">
          <div className="agent-turn-user-head">
            <span className="agent-turn-seq">#{turn.seq}</span>
            <span className="agent-turn-meta">
              {turn.agentKind ? agentLabel(turn.agentKind) : ""}
              {turn.model ? ` · ${turn.model}` : ""}
              {turn.effort ? ` · ${turn.effort}` : ""}
            </span>
            <span className={`agent-pill ${statusClass(turn.status)}`}>{statusLabel(turn.status)}</span>
          </div>
          <div className="agent-turn-prompt">{turn.prompt}</div>
          {inputAtts.length > 0 && (
            <div className="agent-att-strip">
              {inputAtts.map((att) =>
                att.isImage ? (
                  <button
                    key={att.id}
                    type="button"
                    className="agent-att-thumb"
                    onClick={() => setLightbox({ src: att.url, alt: att.name })}
                    title={att.name}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={att.url} alt={att.name} loading="lazy" />
                  </button>
                ) : (
                  <a key={att.id} href={att.downloadUrl} className="agent-att-chip">
                    <DownloadSimple size={13} />
                    <span>{att.name}</span>
                  </a>
                ),
              )}
            </div>
          )}
        </div>

        {(turn.status === "queued" || isRunning) && (
          <div className="agent-turn-live">
            <div className="agent-turn-live-head">
              <SpinnerGap size={16} className="agent-spin" />
              <span>
                {turn.status === "queued"
                  ? t("Wartet auf den Desktop-Runner…", "Waiting for desktop runner to pick up…")
                  : turn.status === "cancelling"
                    ? t("Abbruchsignal gesendet…", "Cancellation requested…")
                    : t("Wird auf dem lokalen Rechner ausgeführt…", "Running on local desktop runner…")}
              </span>
              {elapsedMs ? <span className="agent-turn-elapsed">{formatDuration(elapsedMs)}</span> : null}
            </div>
            {turn.progressText && (
              <pre className="agent-turn-log">{turn.progressText}</pre>
            )}
          </div>
        )}

        {turn.responseMarkdown && (
          <div className="agent-turn-answer">
            <AgentMarkdown text={turn.responseMarkdown} onOpenImage={setLightbox} />
          </div>
        )}

        {outputImgs.length > 0 && (
          <div className="agent-gallery">
            <div className="agent-gallery-title">
              <ImageIcon size={15} />
              <span>{t("Erzeugte Bilder", "Generated Images")} ({outputImgs.length})</span>
            </div>
            <div className="agent-gallery-grid">
              {outputImgs.map((img) => (
                <div key={img.id} className="agent-gallery-card">
                  <button
                    type="button"
                    className="agent-gallery-preview"
                    onClick={() => setLightbox({ src: img.url, alt: img.name })}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.url} alt={img.name} loading="lazy" />
                  </button>
                  <div className="agent-gallery-foot">
                    <span title={img.name}>{img.name}</span>
                    <a href={img.downloadUrl} title={t("Herunterladen", "Download")} className="icon-button">
                      <DownloadSimple size={14} />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {outputFiles.length > 0 && (
          <div className="agent-att-strip">
            {outputFiles.map((att) => (
              <a key={att.id} href={att.downloadUrl} className="agent-att-chip">
                <DownloadSimple size={13} />
                <span>{att.name}</span>
              </a>
            ))}
          </div>
        )}

        {turn.error && (
          <div className="agent-turn-error">
            <WarningCircle size={16} />
            <pre>{turn.error}</pre>
          </div>
        )}

        {(turn.summary.durationMs || turn.summary.gitBranch || turn.summary.outputTokens || turn.summary.gitDiffStat) && (
          <div className="agent-turn-foot">
            {turn.summary.durationMs ? (
              <span>
                <Clock size={13} /> {formatDuration(turn.summary.durationMs)}
              </span>
            ) : null}
            {turn.summary.model ? <span>{turn.summary.model}</span> : null}
            {turn.summary.effort ? <span>effort: {turn.summary.effort}</span> : null}
            {turn.summary.outputTokens ? (
              <span>
                in {turn.summary.inputTokens || 0} / out {turn.summary.outputTokens} tok
              </span>
            ) : null}
            {turn.summary.gitBranch ? (
              <span className="agent-git-badge">branch: {turn.summary.gitBranch}</span>
            ) : null}
            {turn.summary.gitDiffStat ? (
              <details className="agent-diff-details">
                <summary>{t("Git-Änderungen", "Git diff stat")}</summary>
                <pre>{turn.summary.gitDiffStat}</pre>
              </details>
            ) : null}
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="agents-shell">
      <header className="agents-topbar">
        <div className="agents-topbar-title">
          <Robot size={22} weight="duotone" />
          <div>
            <h1>{t("Remote Agents", "Remote Agents")}</h1>
            <p>{t("Steuere lokale KI-Agenten (Codex, Hakimi, DSH) direkt über Flowplan.", "Dispatch tasks to local desktop AI agents (Codex, Hakimi, DSH) from anywhere.")}</p>
          </div>
        </div>

        <div className="agents-topbar-actions">
          <button type="button" className="ghost-btn" onClick={() => void fetchOverview(false)}>
            <ArrowClockwise size={15} />
            <span>{t("Aktualisieren", "Refresh")}</span>
          </button>
          <button type="button" className="primary-btn" onClick={openNewComposer}>
            <Plus size={15} weight="bold" />
            <span>{t("Neue Aufgabe", "New Dispatch")}</span>
          </button>
        </div>
      </header>

      <section className="agents-nodes-bar" aria-label={t("Runner-Knoten", "Runner Nodes")}>
        {nodes.length === 0 ? (
          <div className="agents-node-empty">
            <Desktop size={16} />
            <span>
              {t(
                "Noch kein Desktop-Runner verbunden. Aktiviere ihn in Flowplan Desktop unter Einstellungen → Remote Agent Runner. Du kannst Aufgaben trotzdem schon einreihen.",
                "No desktop runner connected yet. Enable Remote Agent Runner in Flowplan Desktop → Settings. You can still queue tasks now — they will run once your machine is online.",
              )}
            </span>
          </div>
        ) : (
          nodes.map((node) => {
            const availAgents = (node.capabilities?.agents || []).filter((a) => a.available);
            return (
              <div key={node.id} className={`agents-node-card ${node.online ? "is-online" : "is-offline"}`}>
                <span className={`agents-dot ${node.online ? (node.status === "busy" ? "busy" : "online") : "offline"}`} />
                <div className="agents-node-info">
                  <div className="agents-node-name">
                    <strong>{node.name}</strong>
                    <span className="agents-node-state">
                      {!node.online
                        ? t("Offline / Ruhezustand", "Offline / Sleeping")
                        : node.status === "busy"
                          ? t("Beschäftigt", "Busy")
                          : t("Online · Bereit", "Online · Ready")}
                    </span>
                    <span className="agents-node-hb" title={node.lastHeartbeatAt ? new Date(node.lastHeartbeatAt).toLocaleString() : ""}>
                      {t("Heartbeat", "Heartbeat")}: {formatRelative(node.lastHeartbeatAt, nowTick, t)}
                    </span>
                  </div>
                  <div className="agents-node-caps">
                    {availAgents.map((a) => (
                      <span key={a.kind} className="agents-cap-chip">
                        {a.label}
                      </span>
                    ))}
                    {node.capabilities?.proxy?.active && (
                      <span className="agents-cap-chip is-proxy">
                        Proxy: {node.capabilities.proxy.label || node.capabilities.proxy.mode}
                      </span>
                    )}
                    {node.online && node.activeTaskTitle && (
                      <span className="agents-cap-chip is-busy" title={node.activeTaskTitle}>
                        ▶ {node.activeTaskTitle.slice(0, 36)}
                      </span>
                    )}
                  </div>
                </div>
                {!node.online && (
                  <button
                    type="button"
                    className="icon-button agents-node-del"
                    title={t("Offline-Knoten entfernen", "Remove offline node")}
                    onClick={() => void handleDeleteNode(node.id)}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            );
          })
        )}
      </section>

      <div className="agents-body">
        <aside className="agents-rail">
          <div className="agents-rail-controls">
            <div className="agents-search">
              <MagnifyingGlass size={14} />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("Aufgaben suchen…", "Search tasks…")}
              />
            </div>
            <div className="agents-filter-tabs">
              {(
                [
                  ["all", t("Alle", "All")],
                  ["active", t("Aktiv", "Active")],
                  ["completed", t("Fertig", "Done")],
                  ["failed", t("Fehler", "Failed")],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={filterStatus === id ? "active" : ""}
                  onClick={() => setFilterStatus(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="agents-task-list">
            {loading && !overview ? (
              <div className="agents-list-empty">
                <SpinnerGap size={18} className="agent-spin" />
              </div>
            ) : filteredTasks.length === 0 ? (
              <div className="agents-list-empty">
                <Robot size={26} weight="duotone" />
                <p>{t("Noch keine Aufgaben.", "No tasks yet.")}</p>
              </div>
            ) : (
              filteredTasks.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`agents-task-item ${!creatingNew && selectedTaskId === item.id ? "selected" : ""}`}
                  onClick={() => openTask(item)}
                >
                  <div className="agents-task-item-top">
                    <span className={`agent-status-dot ${statusClass(item.status)}`} />
                    <span className="agents-task-item-title">{item.title}</span>
                    <span className="agents-task-item-time">{formatRelative(item.updatedAt, nowTick, t)}</span>
                  </div>
                  <div className="agents-task-item-meta">
                    <span className="agents-mini-tag">{agentLabel(item.agentKind)}</span>
                    <span className="agents-mini-tag">{sceneLabel(item.scene)}</span>
                    {item.model && <span className="agents-mini-tag is-muted">{item.model}</span>}
                    {item.effort && <span className="agents-mini-tag is-muted">{item.effort}</span>}
                    {item.outputImageCount > 0 && (
                      <span className="agents-mini-tag is-img">
                        <ImageIcon size={11} /> {item.outputImageCount}
                      </span>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>

        <main className="agents-main">
          {creatingNew || !selectedTaskId ? (
            <div
              className="agents-composer-pane"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => handleDrop(e, "draft")}
            >
              <div className="agents-composer-head">
                <h2>{t("Neue Remote-Aufgabe erstellen", "Create Remote Agent Dispatch")}</h2>
                <p>{t("Wähle Szene, Agent, Modell und Stärke – dein lokaler Desktop führt sie automatisch aus.", "Choose scene, agent, model, and effort — your desktop runner executes it non-interactively.")}</p>
              </div>

              <div className="agents-scene-grid">
                {scenes.map((sc) => {
                  const Icon = sc.icon;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      className={`agents-scene-card ${scene === sc.id ? "selected" : ""}`}
                      onClick={() => setScene(sc.id)}
                    >
                      <div className="agents-scene-card-head">
                        <Icon size={16} weight="duotone" />
                        <strong>{sc.label}</strong>
                      </div>
                      <span>{sc.desc}</span>
                    </button>
                  );
                })}
              </div>

              <div className="agents-form-grid">
                <label className="agents-field">
                  <span>{t("Ziel-Rechner", "Target Machine")}</span>
                  <select value={nodeId} onChange={(e) => setNodeId(e.target.value)}>
                    <option value="">{t("Beliebiger Online-Rechner", "Any online runner")}</option>
                    {nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.online ? "🟢" : "⚪"} {n.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="agents-field">
                  <span>Agent</span>
                  <select
                    value={agentKind}
                    onChange={(e) => {
                      const next = e.target.value as AgentKind;
                      setAgentKind(next);
                      setModel("");
                      setCustomModelMode(false);
                    }}
                  >
                    {agentCapabilities.map((cap) => (
                      <option key={cap.kind} value={cap.kind}>
                        {cap.available ? "✅ " : "⚠️ "}
                        {cap.label}
                        {!cap.available ? ` (${t("nicht gefunden", "not detected")})` : ""}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="agents-field">
                  <span>{t("Modell", "Model")}</span>
                  <div className="agents-model-input-row">
                    {!customModelMode && (activeAgentCap?.models?.length || 0) > 0 ? (
                      <select
                        value={model}
                        onChange={(e) => {
                          if (e.target.value === "__custom__") {
                            setCustomModelMode(true);
                            setModel("");
                          } else {
                            setModel(e.target.value);
                          }
                        }}
                      >
                        <option value="">
                          {t("Standard", "Default")}
                          {activeAgentCap?.defaultModel ? ` (${activeAgentCap.defaultModel})` : ""}
                        </option>
                        {activeAgentCap?.models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                        <option value="__custom__">{t("Benutzerdefinierte Modell-ID…", "Custom model ID…")}</option>
                      </select>
                    ) : (
                      <>
                        <input
                          type="text"
                          value={model}
                          onChange={(e) => setModel(e.target.value)}
                          placeholder={
                            activeAgentCap?.defaultModel
                              ? `${t("Standard", "Default")}: ${activeAgentCap.defaultModel}`
                              : t("Leer lassen für Standardmodell", "Leave blank for default model")
                          }
                        />
                        {(activeAgentCap?.models?.length || 0) > 0 && (
                          <button
                            type="button"
                            className="ghost-btn agent-mini-btn"
                            onClick={() => setCustomModelMode(false)}
                          >
                            {t("Liste", "List")}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </label>

                <label className="agents-field">
                  <span>{t("Denktiefe / Stärke", "Reasoning Effort")}</span>
                  <div className="agents-effort-group">
                    {AGENT_EFFORTS.map((lv) => (
                      <button
                        key={lv || "default"}
                        type="button"
                        className={effort === lv ? "selected" : ""}
                        onClick={() => setEffort(lv)}
                      >
                        {lv || t("Standard", "Default")}
                      </button>
                    ))}
                  </div>
                </label>

                <label className="agents-field agents-field-wide">
                  <span>
                    <FolderSimple size={13} /> {t("Arbeitsverzeichnis", "Working Directory")}
                  </span>
                  <div className="agents-workdir-row">
                    {workspacePresets.length > 0 && (
                      <select
                        value={workspacePresets.some((p) => p.path === workdir) ? workdir : ""}
                        onChange={(e) => {
                          if (e.target.value) setWorkdir(e.target.value);
                        }}
                      >
                        <option value="">{t("Vorlage wählen…", "Preset folder…")}</option>
                        {workspacePresets.map((p) => (
                          <option key={p.id} value={p.path}>
                            {p.label} ({p.path})
                          </option>
                        ))}
                      </select>
                    )}
                    <input
                      type="text"
                      value={workdir}
                      onChange={(e) => setWorkdir(e.target.value)}
                      placeholder={t("Leer = Standard-Arbeitsordner des Runners (z. B. ~/Documents/…)", "Blank = runner default folder (or enter a path like ~/Documents/…)")}
                    />
                  </div>
                </label>

                <label className="agents-field">
                  <span>{t("Timeout", "Timeout")}</span>
                  <select value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))}>
                    <option value={600}>10 min</option>
                    <option value={1200}>20 min</option>
                    <option value={2700}>45 min</option>
                    <option value={3600}>60 min</option>
                  </select>
                </label>

                <label className="agents-field agents-field-wide">
                  <span>{t("Aufgabentitel (optional)", "Task Title (optional)")}</span>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={t("Wird automatisch aus der ersten Zeile erzeugt", "Auto-derived from your prompt if left blank")}
                  />
                </label>
              </div>

              <div className="agents-prompt-box">
                <textarea
                  rows={7}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onPaste={(e) => handlePaste(e, "draft")}
                  onKeyDown={(e) => onComposerKeyDown(e, () => void handleCreateTask())}
                  placeholder={t(
                    "Beschreibe deine Aufgabe klar und konkret. Bilder können direkt mit ⌘V eingefügt oder hierher gezogen werden. ⌘Enter zum Absenden.",
                    "Describe your task clearly. Paste screenshots with ⌘V or drag images here. Press ⌘Enter to dispatch.",
                  )}
                />

                {draftUploads.length > 0 && (
                  <div className="agent-att-strip">
                    {draftUploads.map((att) => (
                      <div key={att.id} className="agent-draft-att">
                        {att.isImage ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={att.url} alt={att.name} />
                        ) : (
                          <span>{att.name}</span>
                        )}
                        <button
                          type="button"
                          className="agent-draft-att-rm"
                          onClick={() => setDraftUploads((prev) => prev.filter((x) => x.id !== att.id))}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="agents-prompt-foot">
                  <div className="agents-prompt-tools">
                    <input
                      ref={draftFileInputRef}
                      type="file"
                      accept="image/*,.pdf,.txt,.md,.json,.csv"
                      multiple
                      hidden
                      onChange={(e) => {
                        const list = [...(e.target.files || [])];
                        e.target.value = "";
                        void uploadImages(list, "draft");
                      }}
                    />
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={uploadingDraft}
                      onClick={() => draftFileInputRef.current?.click()}
                    >
                      <UploadSimple size={15} />
                      <span>
                        {uploadingDraft
                          ? t("Lädt hoch…", "Uploading…")
                          : t("Bild / Datei anhängen", "Attach image / file")}
                      </span>
                    </button>
                  </div>
                  <button
                    type="button"
                    className="primary-btn"
                    disabled={submitting || !prompt.trim()}
                    onClick={() => void handleCreateTask()}
                  >
                    {submitting ? <SpinnerGap size={15} className="agent-spin" /> : <PaperPlaneTilt size={15} weight="fill" />}
                    <span>{t("Aufgabe senden", "Dispatch Task")}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : detailLoading && !detail ? (
            <div className="agents-detail-loading">
              <SpinnerGap size={22} className="agent-spin" />
            </div>
          ) : detail ? (
            <div className="agents-detail-pane">
              <div className="agents-detail-head">
                <div className="agents-detail-title-wrap">
                  <div className="agents-detail-title-row">
                    <h2>{detail.task.title}</h2>
                    <span className={`agent-pill ${statusClass(detail.task.status)}`}>
                      {statusLabel(detail.task.status)}
                    </span>
                  </div>
                  <div className="agents-detail-badges">
                    <span>
                      <Robot size={13} /> {agentLabel(detail.task.agentKind)}
                    </span>
                    <span>{sceneLabel(detail.task.scene)}</span>
                    {detail.task.model && <span>{detail.task.model}</span>}
                    {detail.task.effort && <span>effort: {detail.task.effort}</span>}
                    {detail.task.nodeName && (
                      <span>
                        <Desktop size={13} /> {detail.task.nodeName}
                      </span>
                    )}
                    {detail.task.workdir && (
                      <span className="is-mono" title={detail.task.workdir}>
                        <Terminal size={13} /> {detail.task.workdir}
                      </span>
                    )}
                  </div>
                </div>

                <div className="agents-detail-actions">
                  {["queued", "running"].includes(detail.task.status) && (
                    <button
                      type="button"
                      className="ghost-btn is-danger"
                      disabled={busyAction !== null}
                      onClick={() => void handleCancel(false)}
                    >
                      <StopCircle size={15} />
                      <span>{t("Abbrechen", "Cancel")}</span>
                    </button>
                  )}
                  {detail.task.status === "cancelling" && (
                    <button
                      type="button"
                      className="ghost-btn is-danger"
                      disabled={busyAction !== null}
                      onClick={() => void handleCancel(true)}
                    >
                      <XCircle size={15} />
                      <span>{t("Erzwingen", "Force Cancel")}</span>
                    </button>
                  )}
                  {["failed", "cancelled"].includes(detail.task.status) && (
                    <button
                      type="button"
                      className="ghost-btn"
                      disabled={busyAction !== null}
                      onClick={() => void handleRetry()}
                    >
                      <ArrowClockwise size={15} />
                      <span>{t("Wiederholen", "Retry")}</span>
                    </button>
                  )}
                  {detail.task.savedPageId ? (
                    <button
                      type="button"
                      className="ghost-btn"
                      onClick={() => onOpenPage?.(detail.task.savedPageId!)}
                    >
                      <ArrowSquareOut size={15} />
                      <span>{t("Notiz öffnen", "Open Note")}</span>
                    </button>
                  ) : (
                    detail.task.status === "completed" && (
                      <button
                        type="button"
                        className="ghost-btn"
                        disabled={busyAction !== null}
                        onClick={() => void handleSaveAsNote()}
                      >
                        <FilePlus size={15} />
                        <span>{t("Als Notiz speichern", "Save as Note")}</span>
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    className="icon-button is-danger"
                    title={t("Aufgabe löschen", "Delete task")}
                    disabled={busyAction !== null}
                    onClick={() => void handleDeleteTask()}
                  >
                    <Trash size={15} />
                  </button>
                </div>
              </div>

              <div className="agents-turns-scroll">
                {detail.turns.map(renderTurn)}
              </div>

              {!["queued", "running", "cancelling"].includes(detail.task.status) && (
                <div
                  className="agents-followup-box"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => handleDrop(e, "follow")}
                >
                  <div className="agents-followup-bar">
                    <span className="agents-followup-label">
                      <CheckCircle size={14} />
                      {detail.task.sessionId
                        ? t("Folgeauftrag (Session wird fortgesetzt)", "Follow-up (resumes existing session)")
                        : t("Folgeauftrag senden", "Send follow-up")}
                    </span>
                    <div className="agents-followup-overrides">
                      <select
                        value={followAgent}
                        onChange={(e) => {
                          setFollowAgent(e.target.value as AgentKind);
                          setFollowModel("");
                        }}
                      >
                        {agentCapabilities.map((c) => (
                          <option key={c.kind} value={c.kind}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      {(followAgentCap?.models?.length || 0) > 0 ? (
                        <select value={followModel} onChange={(e) => setFollowModel(e.target.value)}>
                          <option value="">{t("Standardmodell", "Default model")}</option>
                          {followAgentCap?.models.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={followModel}
                          onChange={(e) => setFollowModel(e.target.value)}
                          placeholder={t("Modell (optional)", "Model (optional)")}
                        />
                      )}
                      <select value={followEffort} onChange={(e) => setFollowEffort(e.target.value as AgentEffort)}>
                        {AGENT_EFFORTS.map((lv) => (
                          <option key={lv || "def"} value={lv}>
                            {lv ? `effort: ${lv}` : t("Standard-Stärke", "Default effort")}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {followUploads.length > 0 && (
                    <div className="agent-att-strip">
                      {followUploads.map((att) => (
                        <div key={att.id} className="agent-draft-att">
                          {att.isImage ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={att.url} alt={att.name} />
                          ) : (
                            <span>{att.name}</span>
                          )}
                          <button
                            type="button"
                            className="agent-draft-att-rm"
                            onClick={() => setFollowUploads((prev) => prev.filter((x) => x.id !== att.id))}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="agents-followup-input-row">
                    <input
                      ref={followFileInputRef}
                      type="file"
                      accept="image/*,.pdf,.txt,.md,.json,.csv"
                      multiple
                      hidden
                      onChange={(e) => {
                        const list = [...(e.target.files || [])];
                        e.target.value = "";
                        void uploadImages(list, "follow");
                      }}
                    />
                    <button
                      type="button"
                      className="icon-button"
                      disabled={uploadingFollow}
                      title={t("Bild anhängen", "Attach image")}
                      onClick={() => followFileInputRef.current?.click()}
                    >
                      <UploadSimple size={16} />
                    </button>
                    <textarea
                      rows={2}
                      value={followPrompt}
                      onChange={(e) => setFollowPrompt(e.target.value)}
                      onPaste={(e) => handlePaste(e, "follow")}
                      onKeyDown={(e) => onComposerKeyDown(e, () => void handleSendFollowUp())}
                      placeholder={t("Nachfragen oder weiterarbeiten lassen… (⌘V für Bild, ⌘Enter zum Senden)", "Ask a follow-up… (⌘V to paste image, ⌘Enter to send)")}
                    />
                    <button
                      type="button"
                      className="primary-btn"
                      disabled={sendingFollow || !followPrompt.trim()}
                      onClick={() => void handleSendFollowUp()}
                    >
                      {sendingFollow ? <SpinnerGap size={15} className="agent-spin" /> : <PaperPlaneTilt size={15} weight="fill" />}
                      <span>{t("Senden", "Send")}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </main>
      </div>

      {lightbox && <ImageViewer image={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}
