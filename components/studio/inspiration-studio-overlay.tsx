"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "@/app/privacy-studio.css";
import {
  ArrowLeft,
  Cube,
  Eye,
  EyeSlash,
  Images,
  LockKey,
  Moon,
  PaintBrush,
  Queue,
  Sun,
  X,
} from "@phosphor-icons/react";
import {
  MemoryBlobPool,
  StudioApiError,
  studioFetchJson,
  type StudioClientConfig,
  type StudioCollection,
  type StudioDraftItem,
  type StudioJob,
  type StudioModel,
  type StudioQuotaSummary,
  type StudioTab,
} from "./studio-types";
import { MemoryImg, StudioCanvasView } from "./studio-canvas";
import { StudioBatchView, type BatchCommonDefaults } from "./studio-batch";
import { StudioGalleryView } from "./studio-gallery";
import { StudioModelsView } from "./studio-models";
import { StudioQuotaPopover } from "./studio-quota-popover";

const DEFAULT_CONFIG: StudioClientConfig = {
  hasHfToken: false,
  hasCivitaiKey: false,
  monthlyBudgetUsd: 40,
  hardStopBudgetUsd: 0,
  gcpCreditSnapshotUsd: null,
  gcpWelcomeCreditUsd: 300,
  gcpCreditNote: "",
  gcpCreditSyncedAt: null,
  autoLockMinutes: 10,
  blurByDefault: false,
  batchCommon: {},
};

function clearDesktopWebCacheBestEffort() {
  try {
    const bridge = (window as unknown as { FlowplanDesktop?: { clearCache?: () => Promise<unknown> } })
      .FlowplanDesktop;
    if (bridge?.clearCache) void bridge.clearCache().catch(() => {});
  } catch {}
}

export function InspirationStudioOverlay({
  workspaceId,
  privacyToken,
  onClose,
  onLockVault,
  onSessionExpired,
}: {
  workspaceId: string;
  privacyToken: string;
  onClose: () => void;
  onLockVault: () => void;
  onSessionExpired?: () => void;
}) {
  const poolRef = useRef<MemoryBlobPool | null>(null);
  if (!poolRef.current) poolRef.current = new MemoryBlobPool();
  const pool = poolRef.current;

  const [tab, setTab] = useState<StudioTab>("canvas");
  const [lightTheme, setLightTheme] = useState(false);
  const [blurred, setBlurred] = useState(false);
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [lightboxJob, setLightboxJob] = useState<StudioJob | null>(null);
  const [comparing, setComparing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [collections, setCollections] = useState<StudioCollection[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<string>("all");
  const [models, setModels] = useState<StudioModel[]>([]);
  const [jobs, setJobs] = useState<StudioJob[]>([]);
  const [drafts, setDrafts] = useState<StudioDraftItem[]>([]);
  const [quota, setQuota] = useState<StudioQuotaSummary | null>(null);
  const [config, setConfig] = useState<StudioClientConfig>(DEFAULT_CONFIG);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [common, setCommon] = useState<BatchCommonDefaults>({
    collectionId: "",
    modelId: "",
    ratio: "3:4",
    count: 1,
    loras: [],
    sharedRefId: null,
    negativePrompt: "",
  });

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastActivityRef = useRef<number>(Date.now());

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof StudioApiError && err.status === 403 && onSessionExpired) {
        pool.revokeAll();
        clearDesktopWebCacheBestEffort();
        onSessionExpired();
        return;
      }
      showToast(err instanceof Error ? err.message : "操作失败");
    },
    [onSessionExpired, pool, showToast],
  );

  // Instant panic lock: revoke all memory Blob URLs, clear Electron cache, lock privacy vault!
  const performHardLock = useCallback(() => {
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
    pool.revokeAll();
    clearDesktopWebCacheBestEffort();
    onLockVault();
  }, [pool, onLockVault]);

  const performCloseToNotes = useCallback(() => {
    pool.revokeAll();
    clearDesktopWebCacheBestEffort();
    onClose();
  }, [pool, onClose]);

  // Revoke all memory blobs unconditionally on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
      pool.revokeAll();
      clearDesktopWebCacheBestEffort();
    };
  }, [pool]);

  const loadBootstrap = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ workspaceId });
      const data = await studioFetchJson<{
        collections: StudioCollection[];
        models: StudioModel[];
        jobs: StudioJob[];
        drafts: StudioDraftItem[];
        quota: StudioQuotaSummary;
        config: StudioClientConfig;
      }>(`/bootstrap?${qs}`, privacyToken);
      setCollections(data.collections);
      setModels(data.models);
      setJobs(data.jobs);
      setDrafts(data.drafts || []);
      setQuota(data.quota);
      setConfig(data.config);
      if (data.config.blurByDefault) setBlurred(true);
      setCommon((prev) => ({
        ...prev,
        ...(data.config.batchCommon as Partial<BatchCommonDefaults>),
        collectionId:
          prev.collectionId ||
          String((data.config.batchCommon as { collectionId?: string })?.collectionId || "") ||
          data.collections[0]?.id ||
          "",
      }));
      setSelectedJobId((cur) => cur || data.jobs[0]?.id || null);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBootstrapping(false);
    }
  }, [workspaceId, privacyToken, handleApiError]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Poll jobs & model pulls when anything is actively running/queued/pulling
  const hasActiveWork = useMemo(
    () =>
      jobs.some((j) => j.status === "queued" || j.status === "running") ||
      models.some((m) => m.status === "pulling"),
    [jobs, models],
  );

  const pollStatus = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ workspaceId });
      const [jobsRes, modelsRes] = await Promise.all([
        studioFetchJson<{ jobs: StudioJob[]; quota: StudioQuotaSummary }>(`/jobs?${qs}`, privacyToken),
        models.some((m) => m.status === "pulling")
          ? studioFetchJson<{ models: StudioModel[] }>(`/models?${qs}`, privacyToken)
          : Promise.resolve(null),
      ]);
      setJobs(jobsRes.jobs);
      setQuota(jobsRes.quota);
      if (modelsRes) setModels(modelsRes.models);
    } catch (err) {
      if (err instanceof StudioApiError && err.status === 403 && onSessionExpired) {
        pool.revokeAll();
        onSessionExpired();
      }
    }
  }, [workspaceId, privacyToken, models, onSessionExpired, pool]);

  useEffect(() => {
    if (!hasActiveWork) return;
    const iv = setInterval(() => void pollStatus(), 2000);
    return () => clearInterval(iv);
  }, [hasActiveWork, pollStatus]);

  // Idle auto-lock timer (default 10 minutes; 0 disables)
  useEffect(() => {
    const mins = config.autoLockMinutes ?? 10;
    if (!mins || mins <= 0) return;
    const touch = () => {
      lastActivityRef.current = Date.now();
    };
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const ev of events) window.addEventListener(ev, touch, { passive: true });
    const iv = setInterval(() => {
      if (Date.now() - lastActivityRef.current >= mins * 60_000) {
        performHardLock();
      }
    }, 15_000);
    return () => {
      for (const ev of events) window.removeEventListener(ev, touch);
      clearInterval(iv);
    };
  }, [config.autoLockMinutes, performHardLock]);

  // Keyboard shortcuts (Cmd+Shift+L hard lock, B blur, ←/→ navigate, Space compare, F lightbox, Esc close)
  const doneJobIds = useMemo(
    () =>
      jobs
        .filter((j) => j.status === "done" && (activeCollectionId === "all" || j.collectionId === activeCollectionId))
        .map((j) => j.id),
    [jobs, activeCollectionId],
  );

  useEffect(() => {
    const isTypingTarget = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Boss key: Cmd+Shift+L / Ctrl+Shift+L works even while typing!
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        performHardLock();
        return;
      }

      if (e.key === "Escape") {
        if (lightboxJob) {
          e.preventDefault();
          setLightboxJob(null);
        } else if (quotaOpen) {
          e.preventDefault();
          setQuotaOpen(false);
        }
        return;
      }

      if (isTypingTarget(e.target)) return;

      if (e.key.toLowerCase() === "b" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setBlurred((v) => !v);
        return;
      }

      if (e.key.toLowerCase() === "f" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        if (lightboxJob) {
          setLightboxJob(null);
        } else {
          const cur = jobs.find((j) => j.id === selectedJobId && j.status === "done");
          if (cur) setLightboxJob(cur);
        }
        return;
      }

      if (e.code === "Space" && tab === "canvas" && !e.repeat) {
        e.preventDefault();
        setComparing(true);
        return;
      }

      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && doneJobIds.length > 0) {
        e.preventDefault();
        const curId = lightboxJob?.id || selectedJobId;
        const idx = curId ? doneJobIds.indexOf(curId) : -1;
        const nextIdx =
          e.key === "ArrowRight"
            ? (idx + 1) % doneJobIds.length
            : (idx - 1 + doneJobIds.length) % doneJobIds.length;
        const nextId = doneJobIds[nextIdx];
        setSelectedJobId(nextId);
        if (lightboxJob) {
          const found = jobs.find((j) => j.id === nextId);
          if (found) setLightboxJob(found);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setComparing(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [performHardLock, lightboxJob, quotaOpen, tab, doneJobIds, selectedJobId, jobs]);

  // Debounced server-side encrypted draft sync (ZERO client disk!)
  const updateDrafts = useCallback(
    (next: StudioDraftItem[]) => {
      setDrafts(next);
      if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = setTimeout(() => {
        void studioFetchJson("/drafts", privacyToken, {
          method: "POST",
          body: JSON.stringify({ workspaceId, drafts: next }),
        }).catch(() => {});
      }, 700);
    },
    [workspaceId, privacyToken],
  );

  const handleSaveConfig = useCallback(
    async (patch: Record<string, unknown>) => {
      try {
        const res = await studioFetchJson<{ config: StudioClientConfig }>("/config", privacyToken, {
          method: "POST",
          body: JSON.stringify({ workspaceId, ...patch }),
        });
        setConfig(res.config);
        const q = await studioFetchJson<StudioQuotaSummary>(
          `/quota?${new URLSearchParams({ workspaceId })}`,
          privacyToken,
        );
        setQuota(q);
        showToast("配置已加密保存");
      } catch (err) {
        handleApiError(err);
      }
    },
    [workspaceId, privacyToken, handleApiError, showToast],
  );

  const handleToggleStar = async (job: StudioJob) => {
    try {
      const updated = await studioFetchJson<StudioJob>(`/jobs/${job.id}`, privacyToken, {
        method: "PATCH",
        body: JSON.stringify({ workspaceId, starred: !job.starred }),
      });
      setJobs((prev) => prev.map((j) => (j.id === job.id ? updated : j)));
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleMoveCollection = async (job: StudioJob, collectionId: string) => {
    try {
      const updated = await studioFetchJson<StudioJob>(`/jobs/${job.id}`, privacyToken, {
        method: "PATCH",
        body: JSON.stringify({ workspaceId, collectionId }),
      });
      setJobs((prev) => prev.map((j) => (j.id === job.id ? updated : j)));
      showToast("已移入图集");
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleDeleteJobs = async (ids: string[]) => {
    try {
      await studioFetchJson("/jobs/delete", privacyToken, {
        method: "POST",
        body: JSON.stringify({ workspaceId, jobIds: ids }),
      });
      for (const id of ids) {
        pool.revoke(`image:${id}`);
        pool.revoke(`thumb:${id}`);
      }
      setJobs((prev) => prev.filter((j) => !ids.includes(j.id)));
      if (selectedJobId && ids.includes(selectedJobId)) setSelectedJobId(null);
      showToast(`已删除 ${ids.length} 条记录`);
    } catch (err) {
      handleApiError(err);
    }
  };

  const handleExportImage = async (job: StudioJob) => {
    const url = await pool.load(`image:${job.id}`, workspaceId, privacyToken, "image", job.id);
    if (!url) {
      showToast("读取原图失败");
      return;
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = `studio-${job.id.slice(0, 8)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  if (typeof document === "undefined") return null;

  const statusText =
    quota?.worker.status === "busy"
      ? `L4 渲染中 (${quota.queue.queued + quota.queue.running})`
      : quota?.worker.status === "waking"
        ? "L4 唤醒中…"
        : quota?.worker.status === "warm"
          ? "L4 热机就绪"
          : "L4 休眠 · ¥0";

  return createPortal(
    <div
      className={`ps-root${lightTheme ? " ps-light" : ""}${blurred ? " ps-blurred" : ""}`}
      onClick={() => quotaOpen && setQuotaOpen(false)}
    >
      {/* Top Bar */}
      <header className="ps-topbar">
        <div className="ps-topbar-left">
          <button
            type="button"
            className="ps-btn ghost sm"
            onClick={performCloseToNotes}
            title="返回 NekoDeck 笔记（自动清空内存图片）"
          >
            <ArrowLeft size={15} />
            <span>返回</span>
          </button>

          <div className="ps-nav-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "canvas"}
              className={`ps-tab${tab === "canvas" ? " active" : ""}`}
              onClick={() => setTab("canvas")}
            >
              <PaintBrush size={14} />
              <span>创作画布</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "batch"}
              className={`ps-tab${tab === "batch" ? " active" : ""}`}
              onClick={() => setTab("batch")}
            >
              <Queue size={14} />
              <span>批量工作台</span>
              {drafts.length > 0 && <span className="ps-badge">{drafts.length}</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "gallery"}
              className={`ps-tab${tab === "gallery" ? " active" : ""}`}
              onClick={() => setTab("gallery")}
            >
              <Images size={14} />
              <span>画廊墙</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "models"}
              className={`ps-tab${tab === "models" ? " active" : ""}`}
              onClick={() => setTab("models")}
            >
              <Cube size={14} />
              <span>模型管理</span>
            </button>
          </div>
        </div>

        <div className="ps-topbar-right">
          {/* GPU & Quota Status Pill */}
          <button
            type="button"
            className="ps-status-pill"
            disabled={bootstrapping}
            onClick={(e) => {
              e.stopPropagation();
              setQuotaOpen((v) => !v);
            }}
            title="点击查看实时算力、本月估算费用与赠金预算"
          >
            {bootstrapping ? (
              <>
                <span className="ps-spinner" />
                <span>同步画室数据…</span>
              </>
            ) : (
              <>
                <span className={`ps-dot ${quota?.worker.status || "sleeping"}`} />
                <span>{statusText}</span>
                <span style={{ color: "var(--ps-muted)" }}>|</span>
                <span>本月 ≈${(quota?.month.totalEstUsd ?? 0).toFixed(2)}</span>
              </>
            )}
          </button>

          <button
            type="button"
            className={`ps-btn sm${blurred ? " active" : " ghost"}`}
            onClick={() => setBlurred((v) => !v)}
            title="一键模糊防窥遮罩 (快捷键 B)，悬停单图清晰"
          >
            {blurred ? <EyeSlash size={15} /> : <Eye size={15} />}
            <span>{blurred ? "已模糊" : "模糊"}</span>
          </button>

          <button
            type="button"
            className="ps-btn ghost icon-only sm"
            onClick={() => setLightTheme((v) => !v)}
            title="切换暗房 / 亮色主题"
          >
            {lightTheme ? <Moon size={15} /> : <Sun size={15} />}
          </button>

          <button
            type="button"
            className="ps-btn sm danger"
            onClick={performHardLock}
            title="一键秒锁：清内存缓存并锁死隐私能力 (Cmd+Shift+L)"
          >
            <LockKey size={14} weight="fill" />
            <span>锁定</span>
          </button>
        </div>
      </header>

      {/* Active View */}
      {tab === "canvas" && (
        <StudioCanvasView
          workspaceId={workspaceId}
          privacyToken={privacyToken}
          pool={pool}
          loading={bootstrapping}
          collections={collections}
          activeCollectionId={activeCollectionId}
          models={models}
          jobs={jobs}
          selectedJobId={selectedJobId}
          comparing={comparing}
          onSelectJob={(id) => setSelectedJobId(id)}
          onOpenLightbox={(job) => setLightboxJob(job)}
          onEnqueueSuccess={(created) => {
            if (created.length) {
              setJobs((prev) => [...created, ...prev]);
              setSelectedJobId(created[0].id);
            }
            void pollStatus();
          }}
          onAddToBatchDraft={(d) => updateDrafts([...drafts, d])}
          onToggleStar={handleToggleStar}
          onMoveCollection={handleMoveCollection}
          onDeleteJob={async (job) => {
            if (window.confirm("彻底删除这张生成记录？")) await handleDeleteJobs([job.id]);
          }}
          onExportImage={handleExportImage}
          onToast={showToast}
        />
      )}

      {tab === "batch" && (
        <StudioBatchView
          workspaceId={workspaceId}
          privacyToken={privacyToken}
          pool={pool}
          loading={bootstrapping}
          collections={collections}
          models={models}
          jobs={jobs}
          drafts={drafts}
          common={common}
          onChangeCommon={(next) => {
            setCommon(next);
            void studioFetchJson("/config", privacyToken, {
              method: "POST",
              body: JSON.stringify({ workspaceId, batchCommon: next }),
            }).catch(() => {});
          }}
          onChangeDrafts={updateDrafts}
          onLaunched={(created) => {
            if (created.length) setJobs((prev) => [...created, ...prev]);
            void pollStatus();
          }}
          onOpenJobInCanvas={(jobId) => {
            setSelectedJobId(jobId);
            setTab("canvas");
          }}
          onToast={showToast}
        />
      )}

      {tab === "gallery" && (
        <StudioGalleryView
          workspaceId={workspaceId}
          privacyToken={privacyToken}
          pool={pool}
          loading={bootstrapping}
          collections={collections}
          activeCollectionId={activeCollectionId}
          jobs={jobs}
          onSelectCollection={setActiveCollectionId}
          onCreateCollection={async (name) => {
            try {
              const col = await studioFetchJson<StudioCollection>("/collections", privacyToken, {
                method: "POST",
                body: JSON.stringify({ workspaceId, name }),
              });
              setCollections((prev) => [...prev, col]);
              setActiveCollectionId(col.id);
              showToast(`已创建图集「${col.name}」`);
            } catch (err) {
              handleApiError(err);
            }
          }}
          onOpenInCanvas={(jobId) => {
            setSelectedJobId(jobId);
            setTab("canvas");
          }}
          onOpenLightbox={(job) => setLightboxJob(job)}
          onToggleStar={handleToggleStar}
          onBatchDelete={handleDeleteJobs}
          onBatchMove={async (ids, collectionId) => {
            for (const id of ids) {
              const j = jobs.find((x) => x.id === id);
              if (j) await handleMoveCollection(j, collectionId);
            }
          }}
          onExportImage={handleExportImage}
        />
      )}

      {tab === "models" && (
        <StudioModelsView
          workspaceId={workspaceId}
          privacyToken={privacyToken}
          loading={bootstrapping}
          models={models}
          config={config}
          gcsGb={quota?.month.gcsGb ?? 0}
          gcsMonthlyUsd={quota?.month.gcsMonthlyUsd ?? 0}
          onReload={async () => {
            const qs = new URLSearchParams({ workspaceId });
            const [mRes, qRes] = await Promise.all([
              studioFetchJson<{ models: StudioModel[] }>(`/models?${qs}`, privacyToken),
              studioFetchJson<StudioQuotaSummary>(`/quota?${qs}`, privacyToken),
            ]);
            setModels(mRes.models);
            setQuota(qRes);
          }}
          onSaveConfig={handleSaveConfig}
          onToast={showToast}
        />
      )}

      {/* Quota & Cost Popover */}
      {quotaOpen && (
        <StudioQuotaPopover
          quota={quota}
          config={config}
          onClose={() => setQuotaOpen(false)}
          onRefresh={pollStatus}
          onSaveConfig={handleSaveConfig}
        />
      )}

      {/* Fullscreen Lightbox */}
      {lightboxJob && (
        <div className="ps-lightbox ps-reveal-hover" onClick={() => setLightboxJob(null)}>
          <MemoryImg
            pool={pool}
            workspaceId={workspaceId}
            privacyToken={privacyToken}
            kind="image"
            idOrName={lightboxJob.id}
            alt={lightboxJob.prompt}
          />
          <button
            type="button"
            className="ps-btn icon-only"
            style={{ position: "fixed", top: 18, right: 20, background: "rgba(0,0,0,0.65)", color: "#fff" }}
            onClick={() => setLightboxJob(null)}
            title="关闭 (Esc)"
          >
            <X size={18} />
          </button>
        </div>
      )}

      {toast && <div className="ps-toast">{toast}</div>}
    </div>,
    document.body,
  );
}
