"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowsClockwise,
  ArrowsOutSimple,
  CaretDown,
  CaretUp,
  DownloadSimple,
  Eye,
  Image as ImageIcon,
  PaperPlaneTilt,
  Plus,
  PushPin,
  Queue,
  SidebarSimple,
  SlidersHorizontal,
  Sparkle,
  Star,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import {
  ASPECT_RATIOS,
  ARCH_LABELS,
  formatDuration,
  loraCompatibleWithArch,
  studioFetchJson,
  type MemoryBlobPool,
  type StudioCollection,
  type StudioDraftItem,
  type StudioJob,
  type StudioLoraRef,
  type StudioModel,
} from "./studio-types";

export interface RefItem {
  refId: string;
  pinned: boolean;
}

export function MemoryImg({
  pool,
  workspaceId,
  privacyToken,
  kind,
  idOrName,
  alt,
  className,
  style,
}: {
  pool: MemoryBlobPool;
  workspaceId: string;
  privacyToken: string;
  kind: "thumb" | "image" | "ref";
  idOrName: string;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const key = `${kind}:${idOrName}`;
  const [url, setUrl] = useState<string | null>(() => pool.get(key) || null);

  useEffect(() => {
    let alive = true;
    const hit = pool.get(key);
    if (hit) {
      setUrl(hit);
      return;
    }
    void pool.load(key, workspaceId, privacyToken, kind, idOrName).then((u) => {
      if (alive) setUrl(u);
    });
    return () => {
      alive = false;
    };
  }, [pool, key, workspaceId, privacyToken, kind, idOrName]);

  if (!url) {
    return (
      <div
        className={className}
        style={{
          ...style,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--ps-muted)",
          fontSize: 11,
          minHeight: 40,
        }}
      >
        …
      </div>
    );
  }
  return <img src={url} alt={alt} className={className} style={style} draggable={false} />;
}

export function StudioCanvasView({
  workspaceId,
  privacyToken,
  pool,
  loading = false,
  collections,
  activeCollectionId,
  models,
  jobs,
  selectedJobId,
  comparing,
  onSelectJob,
  onOpenLightbox,
  onEnqueueSuccess,
  onAddToBatchDraft,
  onToggleStar,
  onMoveCollection,
  onDeleteJob,
  onExportImage,
  onToast,
}: {
  workspaceId: string;
  privacyToken: string;
  pool: MemoryBlobPool;
  loading?: boolean;
  collections: StudioCollection[];
  activeCollectionId: string;
  models: StudioModel[];
  jobs: StudioJob[];
  selectedJobId: string | null;
  comparing: boolean;
  onSelectJob: (id: string) => void;
  onOpenLightbox: (job: StudioJob) => void;
  onEnqueueSuccess: (created: StudioJob[]) => void;
  onAddToBatchDraft: (draft: StudioDraftItem) => void;
  onToggleStar: (job: StudioJob) => Promise<void>;
  onMoveCollection: (job: StudioJob, collectionId: string) => Promise<void>;
  onDeleteJob: (job: StudioJob) => Promise<void>;
  onExportImage: (job: StudioJob) => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const checkpoints = useMemo(
    () => models.filter((m) => m.kind === "checkpoint" && m.status === "ready"),
    [models],
  );
  const allLoras = useMemo(() => models.filter((m) => m.kind === "lora" && m.status === "ready"), [models]);

  const [railOpen, setRailOpen] = useState(true);
  const [railFilter, setRailFilter] = useState<"all" | "starred">("all");
  const [zoom, setZoom] = useState(1);

  const defaultModel = useMemo(
    () => checkpoints.find((m) => m.isDefault) || checkpoints[0] || null,
    [checkpoints],
  );
  const [modelId, setModelId] = useState<string>(defaultModel?.id || "");
  useEffect(() => {
    if (!modelId && defaultModel) setModelId(defaultModel.id);
  }, [modelId, defaultModel]);

  const activeModel = useMemo(
    () => checkpoints.find((m) => m.id === modelId) || defaultModel,
    [checkpoints, modelId, defaultModel],
  );

  const compatibleLoras = useMemo(() => {
    if (!activeModel) return allLoras;
    return allLoras.filter((l) => loraCompatibleWithArch(l.architecture, activeModel.architecture));
  }, [allLoras, activeModel]);

  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [ratio, setRatio] = useState("3:4");
  const [count, setCount] = useState(1);
  const [selectedLoras, setSelectedLoras] = useState<StudioLoraRef[]>([]);
  const [refs, setRefs] = useState<RefItem[]>([]);
  const [showAdv, setShowAdv] = useState(false);
  const [steps, setSteps] = useState("");
  const [cfg, setCfg] = useState("");
  const [seed, setSeed] = useState("-1");
  const [denoise, setDenoise] = useState("0.75");
  const [submitting, setSubmitting] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [uploadingRef, setUploadingRef] = useState(false);

  const refInputRef = useRef<HTMLInputElement | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);

  const filteredJobs = useMemo(() => {
    return jobs.filter((j) => {
      if (railFilter === "starred" && !j.starred) return false;
      if (activeCollectionId !== "all" && j.collectionId !== activeCollectionId) return false;
      return true;
    });
  }, [jobs, railFilter, activeCollectionId]);

  const selectedJob = useMemo(
    () => jobs.find((j) => j.id === selectedJobId) || filteredJobs[0] || null,
    [jobs, selectedJobId, filteredJobs],
  );

  // Version/batch chain filmstrip for selected job
  const chainJobs = useMemo(() => {
    if (!selectedJob) return [];
    if (selectedJob.batchId) {
      return jobs
        .filter((j) => j.batchId === selectedJob.batchId && j.status === "done")
        .sort((a, b) => a.createdAt - b.createdAt);
    }
    const rootId = selectedJob.parentJobId || selectedJob.id;
    const related = jobs
      .filter((j) => (j.id === rootId || j.parentJobId === rootId) && j.status === "done")
      .sort((a, b) => a.createdAt - b.createdAt);
    return related.length > 1 ? related : [];
  }, [jobs, selectedJob]);

  // Reset zoom when switching images
  useEffect(() => {
    setZoom(1);
  }, [selectedJob?.id]);

  // Filter out incompatible LoRAs when switching checkpoint arch
  useEffect(() => {
    if (!activeModel) return;
    const validNames = new Set(compatibleLoras.map((l) => l.filename));
    setSelectedLoras((prev) => prev.filter((l) => validNames.has(l.name)));
  }, [activeModel?.id, compatibleLoras]);

  const uploadRefFile = async (file: File) => {
    if (refs.length >= 3) {
      onToast("最多挂载 3 张参考图");
      return;
    }
    setUploadingRef(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const qs = new URLSearchParams({ workspaceId });
      const res = await studioFetchJson<{ refId: string }>(`/refs/upload?${qs}`, privacyToken, {
        method: "POST",
        body: form,
      });
      setRefs((prev) => [...prev, { refId: res.refId, pinned: false }]);
      onToast("参考图已上传（仅存服务端私有区）");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "上传参考图失败");
    } finally {
      setUploadingRef(false);
    }
  };

  // Global Cmd+V image paste inside Canvas view
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of items) {
        if (it.type.startsWith("image/")) {
          const file = it.getAsFile();
          if (file) {
            e.preventDefault();
            void uploadRefFile(file);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [refs.length, workspaceId, privacyToken]);

  const buildCurrentSpec = (parentJobId?: string | null) => {
    const ar = ASPECT_RATIOS.find((r) => r.value === ratio) || ASPECT_RATIOS[0];
    const colId =
      activeCollectionId !== "all" ? activeCollectionId : collections[0]?.id;
    return {
      collectionId: colId,
      parentJobId: parentJobId || null,
      mode: refs.length > 0 ? ("i2i" as const) : ("t2i" as const),
      modelId: activeModel?.id || null,
      architecture: activeModel?.architecture || "qwen21",
      prompt: prompt.trim(),
      negativePrompt: negativePrompt.trim(),
      width: ar.width,
      height: ar.height,
      steps: steps.trim() ? Number(steps) : undefined,
      cfg: cfg.trim() ? Number(cfg) : undefined,
      seed: seed.trim() ? Number(seed) : -1,
      denoise: refs.length > 0 && denoise.trim() ? Number(denoise) : undefined,
      loras: selectedLoras,
      refFiles: refs.map((r) => r.refId),
      count,
    };
  };

  const handleSubmit = async (parentJobId?: string | null) => {
    if (!prompt.trim() || submitting) return;
    if (!activeModel) {
      onToast("尚未安装可用底模，请先前往「模型管理」拉取模型");
      return;
    }
    setSubmitting(true);
    try {
      const res = await studioFetchJson<{ jobs: StudioJob[] }>("/jobs/enqueue", privacyToken, {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          batch: count > 1,
          jobs: [buildCurrentSpec(parentJobId)],
        }),
      });
      onEnqueueSuccess(res.jobs);
      // Clear unpinned references after submission
      setRefs((prev) => prev.filter((r) => r.pinned));
      onToast(count > 1 ? `已提交 ${count} 张连抽至 L4 队列` : "已提交至 L4 队列，后台运行中");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendToBatch = () => {
    if (!prompt.trim()) {
      onToast("先输入画面描述再加入待发队列");
      return;
    }
    const draft: StudioDraftItem = {
      id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      mode: refs.length > 0 ? "i2i" : "t2i",
      prompt: prompt.trim(),
      negativePrompt: negativePrompt.trim() || undefined,
      refFiles: refs.map((r) => r.refId),
      count,
      overrides: {
        modelId: activeModel?.id,
        ratio,
        steps: steps.trim() ? Number(steps) : undefined,
        cfg: cfg.trim() ? Number(cfg) : undefined,
        seed: seed.trim() && Number(seed) >= 0 ? Number(seed) : undefined,
        denoise: refs.length > 0 && denoise.trim() ? Number(denoise) : undefined,
        loras: selectedLoras.length ? selectedLoras : undefined,
      },
    };
    onAddToBatchDraft(draft);
    setPrompt("");
    setRefs((prev) => prev.filter((r) => r.pinned));
    onToast("已加入「批量工作台」待发队列（未唤醒 GPU）");
  };

  const handleTranslate = async () => {
    if (!prompt.trim() || translating) return;
    setTranslating(true);
    try {
      const arch = activeModel?.architecture || "qwen21";
      const res = await studioFetchJson<{ prompt: string; negativePrompt: string; elapsedMs: number }>(
        "/translate",
        privacyToken,
        {
          method: "POST",
          body: JSON.stringify({
            workspaceId,
            prompt: prompt.trim(),
            architecture: arch,
            forceEnglish: arch !== "qwen21",
          }),
        },
      );
      setPrompt(res.prompt);
      if (res.negativePrompt && !negativePrompt.trim()) {
        setNegativePrompt(res.negativePrompt);
      }
      onToast(`已完成提示词转换（${(res.elapsedMs / 1000).toFixed(1)}s）`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "提示词转换失败");
    } finally {
      setTranslating(false);
    }
  };

  const handleUseAsRef = (job: StudioJob) => {
    if (!job.hasImage) return;
    const refFile = `${job.id}.png`;
    setRefs((prev) => {
      if (prev.some((r) => r.refId === refFile)) return prev;
      return [...prev.slice(0, 2), { refId: refFile, pinned: false }];
    });
    promptRef.current?.focus();
    onToast("已载入当前图作为垫图参考，输入修改要求即可续画");
  };

  const handleRefillParams = (job: StudioJob) => {
    setPrompt(job.prompt);
    setNegativePrompt(job.negativePrompt || "");
    if (job.modelId && checkpoints.some((m) => m.id === job.modelId)) {
      setModelId(job.modelId);
    }
    const matchedRatio = ASPECT_RATIOS.find(
      (r) => r.width === job.params?.width && r.height === job.params?.height,
    );
    if (matchedRatio) setRatio(matchedRatio.value);
    setSteps(job.params?.steps ? String(job.params.steps) : "");
    setCfg(job.params?.cfg !== undefined ? String(job.params.cfg) : "");
    setSeed(job.actualSeed !== null ? String(job.actualSeed) : "-1");
    setSelectedLoras(job.params?.loras || []);
    setRefs((job.refFiles || []).map((f) => ({ refId: f, pinned: false })));
    promptRef.current?.focus();
    onToast("已回填该图全部提示词、Seed 与模型参数");
  };

  const handleRerollSame = async (job: StudioJob) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await studioFetchJson<{ jobs: StudioJob[] }>("/jobs/enqueue", privacyToken, {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          batch: false,
          jobs: [
            {
              collectionId: job.collectionId,
              parentJobId: job.parentJobId || job.id,
              mode: job.mode,
              modelId: job.modelId,
              modelFilename: job.modelFilename,
              architecture: job.architecture,
              prompt: job.prompt,
              negativePrompt: job.negativePrompt,
              width: job.params?.width,
              height: job.params?.height,
              steps: job.params?.steps,
              cfg: job.params?.cfg,
              seed: -1,
              denoise: job.params?.denoise,
              loras: job.params?.loras || [],
              refFiles: job.refFiles || [],
              count: 1,
            },
          ],
        }),
      });
      onEnqueueSuccess(res.jobs);
      onToast("已按同参数换 Seed 提交重抽");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "重抽失败");
    } finally {
      setSubmitting(false);
    }
  };

  const activeTriggers = useMemo(() => {
    const out: string[] = [];
    if (activeModel?.triggerWords?.length) out.push(...activeModel.triggerWords);
    for (const sel of selectedLoras) {
      const m = allLoras.find((l) => l.filename === sel.name);
      if (m?.triggerWords?.length) out.push(...m.triggerWords);
    }
    return [...new Set(out)];
  }, [activeModel, selectedLoras, allLoras]);

  const translateBtnLabel =
    activeModel?.architecture === "qwen21"
      ? "中文润色"
      : activeModel?.architecture === "sdxl"
        ? "转英文 Tag"
        : "转英文描述";

  const compareSource = useMemo(() => {
    if (!selectedJob) return null;
    if (selectedJob.refFiles.length > 0) return { kind: "ref" as const, id: selectedJob.refFiles[0] };
    if (selectedJob.parentJobId) return { kind: "image" as const, id: selectedJob.parentJobId };
    return null;
  }, [selectedJob]);

  return (
    <div className="ps-body">
      {/* Left History Rail */}
      {railOpen && (
        <aside className="ps-rail">
          <div className="ps-rail-head">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ps-secondary)" }}>
                {loading ? "历史记录" : `历史记录 (${filteredJobs.length})`}
              </span>
              <button
                type="button"
                className="ps-btn ghost icon-only sm"
                onClick={() => setRailOpen(false)}
                title="收起历史栏"
              >
                <SidebarSimple size={14} />
              </button>
            </div>
            <div className="ps-rail-filters">
              <button
                type="button"
                className={`ps-btn sm${railFilter === "all" ? " active" : " ghost"}`}
                style={{ flex: 1 }}
                onClick={() => setRailFilter("all")}
              >
                全部
              </button>
              <button
                type="button"
                className={`ps-btn sm${railFilter === "starred" ? " active" : " ghost"}`}
                style={{ flex: 1 }}
                onClick={() => setRailFilter("starred")}
              >
                ★ 收藏
              </button>
            </div>
          </div>

          <div className="ps-rail-grid">
            {loading && filteredJobs.length === 0 ? (
              <>
                <div className="ps-skeleton-card" />
                <div className="ps-skeleton-card" />
                <div className="ps-skeleton-card" />
                <div className="ps-skeleton-card" />
              </>
            ) : (
              filteredJobs.map((j) => (
              <div
                key={j.id}
                className={`ps-thumb-card ps-reveal-hover${selectedJob?.id === j.id ? " selected" : ""}`}
                onClick={() => onSelectJob(j.id)}
                title={j.prompt}
              >
                {j.status === "done" && j.hasThumb ? (
                  <MemoryImg
                    pool={pool}
                    workspaceId={workspaceId}
                    privacyToken={privacyToken}
                    kind="thumb"
                    idOrName={j.id}
                    alt={j.prompt.slice(0, 30)}
                  />
                ) : (
                  <div className="ps-thumb-status">
                    <span style={{ fontSize: 11, color: j.status === "error" ? "var(--danger)" : "var(--ps-secondary)" }}>
                      {j.status === "error" ? "生成失败" : j.progressMsg || "排队中"}
                    </span>
                    {(j.status === "queued" || j.status === "running") && (
                      <div className="ps-progress-bar">
                        <div className="ps-progress-fill" style={{ width: `${Math.max(6, j.progressPct)}%` }} />
                      </div>
                    )}
                  </div>
                )}
                {j.starred && (
                  <span className="ps-thumb-star">
                    <Star size={11} weight="fill" />
                  </span>
                )}
              </div>
            )))}
          </div>
        </aside>
      )}

      {/* Main Stage + Creation Dock */}
      <div className="ps-main">
        {!railOpen && (
          <button
            type="button"
            className="ps-btn sm"
            style={{ position: "absolute", top: 12, left: 12, zIndex: 15, background: "var(--ps-bar)" }}
            onClick={() => setRailOpen(true)}
            title="展开历史栏"
          >
            <SidebarSimple size={14} />
            <span>历史</span>
          </button>
        )}

        <div
          className="ps-stage"
          onWheel={(e) => {
            if (!selectedJob?.hasImage) return;
            if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
              setZoom((z) => Math.min(3, Math.max(0.6, +(z - e.deltaY * 0.0015).toFixed(2))));
            }
          }}
        >
          {selectedJob ? (
            selectedJob.status === "done" && selectedJob.hasImage ? (
              <>
                <div className="ps-canvas-frame ps-reveal-hover">
                  {comparing && compareSource ? (
                    <>
                      <MemoryImg
                        pool={pool}
                        workspaceId={workspaceId}
                        privacyToken={privacyToken}
                        kind={compareSource.kind}
                        idOrName={compareSource.id}
                        alt="原图对比"
                        className="ps-canvas-img"
                        style={{ transform: `scale(${zoom})` }}
                      />
                      <span className="ps-compare-badge">正在对比原图（松开 Space 切回成品）</span>
                    </>
                  ) : (
                    <MemoryImg
                      pool={pool}
                      workspaceId={workspaceId}
                      privacyToken={privacyToken}
                      kind="image"
                      idOrName={selectedJob.id}
                      alt={selectedJob.prompt}
                      className="ps-canvas-img"
                      style={{ transform: `scale(${zoom})` }}
                    />
                  )}
                </div>

                {/* Action Bar */}
                <div className="ps-action-bar">
                  <button type="button" className="ps-btn sm" onClick={() => handleUseAsRef(selectedJob)}>
                    <ImageIcon size={13} />
                    <span>垫图续画</span>
                  </button>
                  <button
                    type="button"
                    className="ps-btn sm"
                    disabled={submitting}
                    onClick={() => void handleRerollSame(selectedJob)}
                  >
                    <ArrowsClockwise size={13} />
                    <span>同参重抽</span>
                  </button>
                  <button type="button" className="ps-btn sm" onClick={() => handleRefillParams(selectedJob)}>
                    <span>回填参数</span>
                  </button>
                  {compareSource && (
                    <span className="ps-tag" title="按住键盘空格键对比原图">
                      按住 Space 对比
                    </span>
                  )}
                  <button
                    type="button"
                    className={`ps-btn sm${selectedJob.starred ? " active" : ""}`}
                    onClick={() => void onToggleStar(selectedJob)}
                    title="收藏"
                  >
                    <Star size={13} weight={selectedJob.starred ? "fill" : "regular"} />
                  </button>
                  <select
                    className="ps-select"
                    style={{ height: 26, fontSize: 12 }}
                    value={selectedJob.collectionId}
                    onChange={(e) => void onMoveCollection(selectedJob, e.target.value)}
                    title="归入图集"
                  >
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="ps-btn sm"
                    onClick={() => onOpenLightbox(selectedJob)}
                    title="全屏灯箱 (F)"
                  >
                    <ArrowsOutSimple size={13} />
                  </button>
                  <button
                    type="button"
                    className="ps-btn sm"
                    onClick={() => void onExportImage(selectedJob)}
                    title="主动导出原图"
                  >
                    <DownloadSimple size={13} />
                  </button>
                  <button
                    type="button"
                    className="ps-btn sm danger"
                    onClick={() => void onDeleteJob(selectedJob)}
                    title="删除"
                  >
                    <Trash size={13} />
                  </button>
                  <span style={{ fontSize: 11, color: "var(--ps-muted)", paddingLeft: 4 }} className="ps-tabular">
                    {selectedJob.modelName} · {selectedJob.width}×{selectedJob.height} · Seed {selectedJob.actualSeed ?? "—"} · {formatDuration(selectedJob.elapsedMs)}
                  </span>
                </div>

                {/* Version / Batch Filmstrip */}
                {chainJobs.length > 1 && (
                  <div className="ps-filmstrip">
                    {chainJobs.map((cj) => (
                      <button
                        key={cj.id}
                        type="button"
                        className={`ps-film-chip ps-reveal-hover${cj.id === selectedJob.id ? " active" : ""}`}
                        onClick={() => onSelectJob(cj.id)}
                      >
                        <MemoryImg
                          pool={pool}
                          workspaceId={workspaceId}
                          privacyToken={privacyToken}
                          kind="thumb"
                          idOrName={cj.id}
                          alt="版本"
                        />
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="ps-empty-stage">
                <div style={{ fontSize: 14, fontWeight: 600, color: selectedJob.status === "error" ? "var(--danger)" : "var(--ps-text)" }}>
                  {selectedJob.status === "error" ? "本次生成未成功" : selectedJob.progressMsg || "正在排队渲染…"}
                </div>
                {selectedJob.errorMsg && (
                  <div style={{ fontSize: 12, color: "var(--danger)", wordBreak: "break-word" }}>
                    {selectedJob.errorMsg}
                  </div>
                )}
                {(selectedJob.status === "queued" || selectedJob.status === "running") && (
                  <div style={{ width: 280 }}>
                    <div className="ps-progress-bar" style={{ height: 6 }}>
                      <div className="ps-progress-fill" style={{ width: `${Math.max(5, selectedJob.progressPct)}%` }} />
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--ps-muted)", marginTop: 6 }} className="ps-tabular">
                      {selectedJob.progressPct}% · 你可以继续写下一条 Prompt，或直接锁屏让后台跑完
                    </div>
                  </div>
                )}
              </div>
            )
          ) : loading ? (
            <div className="ps-empty-stage">
              <span className="ps-spinner lg" />
              <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ps-text)" }}>正在加载灵感画室…</div>
              <div style={{ fontSize: 12.5 }}>
                正在同步私有云端模型列表与历史记录（零客户端落盘），请稍候。
              </div>
            </div>
          ) : (
            <div className="ps-empty-stage">
              <Eye size={32} style={{ opacity: 0.4 }} />
              <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ps-text)" }}>灵感画室已就绪（零客户端落盘）</div>
              <div style={{ fontSize: 12.5 }}>
                下方输入中文或英文描述直接出图，支持 <kbd>Cmd+V</kbd> 粘贴参考图、<kbd>Cmd+Enter</kbd> 发送；要一次攒多张请切顶部「批量工作台」。
              </div>
            </div>
          )}
        </div>

        {/* Bottom Dual-Layer Creation Dock */}
        <div
          className="ps-dock"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f && f.type.startsWith("image/")) void uploadRefFile(f);
          }}
        >
          <div className="ps-dock-inner">
            {showAdv && (
              <div className="ps-adv-drawer">
                <div className="ps-field" style={{ gridColumn: "1 / -1" }}>
                  <label>负向词 Negative Prompt（SDXL / Qwen 可选）</label>
                  <input
                    className="ps-input"
                    value={negativePrompt}
                    onChange={(e) => setNegativePrompt(e.target.value)}
                    placeholder="如: lowres, bad anatomy, blurry, watermark..."
                  />
                </div>
                <div className="ps-field">
                  <label>步数 Steps（留空用模型默认）</label>
                  <input
                    type="number"
                    className="ps-input ps-tabular"
                    value={steps}
                    onChange={(e) => setSteps(e.target.value)}
                    placeholder={String(activeModel?.defaults?.steps || "默认")}
                  />
                </div>
                <div className="ps-field">
                  <label>引导强度 CFG</label>
                  <input
                    type="number"
                    step="0.5"
                    className="ps-input ps-tabular"
                    value={cfg}
                    onChange={(e) => setCfg(e.target.value)}
                    placeholder={String(activeModel?.defaults?.cfg ?? "默认")}
                  />
                </div>
                <div className="ps-field">
                  <label>Seed（-1 为随机）</label>
                  <input
                    type="number"
                    className="ps-input ps-tabular"
                    value={seed}
                    onChange={(e) => setSeed(e.target.value)}
                  />
                </div>
                {refs.length > 0 && (
                  <div className="ps-field">
                    <label>图生图重绘幅度 Denoise</label>
                    <input
                      type="number"
                      step="0.05"
                      min="0.1"
                      max="1"
                      className="ps-input ps-tabular"
                      value={denoise}
                      onChange={(e) => setDenoise(e.target.value)}
                    />
                  </div>
                )}
                {selectedLoras.length > 0 && (
                  <div className="ps-field" style={{ gridColumn: "1 / -1" }}>
                    <label>已挂载 LoRA 权重</label>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {selectedLoras.map((l) => (
                        <div
                          key={l.name}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 6,
                            padding: "4px 8px",
                            borderRadius: 8,
                            background: "var(--ps-pane)",
                            border: "1px solid var(--ps-border)",
                          }}
                        >
                          <span style={{ fontSize: 12 }}>{l.name}</span>
                          <input
                            type="number"
                            step="0.05"
                            min="-1"
                            max="2"
                            style={{ width: 58, height: 24 }}
                            className="ps-input ps-tabular"
                            value={l.strength}
                            onChange={(e) =>
                              setSelectedLoras((prev) =>
                                prev.map((x) => (x.name === l.name ? { ...x, strength: Number(e.target.value) } : x)),
                              )
                            }
                          />
                          <button
                            type="button"
                            className="ps-btn ghost icon-only sm"
                            onClick={() => setSelectedLoras((prev) => prev.filter((x) => x.name !== l.name))}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {activeTriggers.length > 0 && (
                  <div className="ps-field" style={{ gridColumn: "1 / -1" }}>
                    <label>触发词（点击插入描述）</label>
                    <div className="ps-trigger-chips">
                      {activeTriggers.map((w) => (
                        <button
                          key={w}
                          type="button"
                          className="ps-chip"
                          onClick={() => setPrompt((p) => (p.includes(w) ? p : p ? `${p}, ${w}` : w))}
                        >
                          + {w}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Compact Control Strip — single aligned line */}
            <div className="ps-dock-row">
              <div className="ps-dock-controls">
                <select
                  className="ps-select ps-select-model"
                  disabled={loading}
                  value={loading ? "" : activeModel?.id || ""}
                  onChange={(e) => setModelId(e.target.value)}
                  title={activeModel ? `[${ARCH_LABELS[activeModel.architecture] || activeModel.architecture}] ${activeModel.displayName}` : "选择底模"}
                >
                  {loading ? (
                    <option value="">加载底模中…</option>
                  ) : checkpoints.length === 0 ? (
                    <option value="">（尚未安装底模）</option>
                  ) : (
                    checkpoints.map((m) => (
                      <option key={m.id} value={m.id}>
                        [{ARCH_LABELS[m.architecture] || m.architecture}] {m.displayName}
                      </option>
                    ))
                  )}
                </select>

                {!loading && compatibleLoras.length > 0 && (
                  <select
                    className="ps-select ps-select-lora"
                    value=""
                    onChange={(e) => {
                      const fname = e.target.value;
                      if (!fname) return;
                      const l = compatibleLoras.find((x) => x.filename === fname);
                      const defW = Number(l?.defaults?.weight ?? 0.8);
                      setSelectedLoras((prev) =>
                        prev.some((x) => x.name === fname) ? prev : [...prev, { name: fname, strength: defW }],
                      );
                      setShowAdv(true);
                    }}
                    title="挂载同架构 LoRA"
                  >
                    <option value="">
                      + LoRA ({selectedLoras.length}/{compatibleLoras.length})
                    </option>
                    {compatibleLoras.map((l) => (
                      <option key={l.id} value={l.filename}>
                        {l.displayName}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  className="ps-select ps-select-compact"
                  value={ratio}
                  onChange={(e) => setRatio(e.target.value)}
                  title="画幅比例"
                >
                  {ASPECT_RATIOS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </select>

                <select
                  className="ps-select ps-select-compact ps-tabular"
                  value={count}
                  onChange={(e) => setCount(Number(e.target.value))}
                  title="单次抽卡张数"
                >
                  <option value={1}>×1 张</option>
                  <option value={2}>×2 连抽</option>
                  <option value={4}>×4 连抽</option>
                </select>

                <button
                  type="button"
                  className={`ps-btn${showAdv ? " active" : ""}`}
                  disabled={loading}
                  onClick={() => setShowAdv((v) => !v)}
                >
                  <SlidersHorizontal size={13} />
                  <span>高级参数</span>
                  {showAdv ? <CaretDown size={12} /> : <CaretUp size={12} />}
                </button>

                <button
                  type="button"
                  className="ps-btn"
                  disabled={loading || translating || !prompt.trim()}
                  onClick={() => void handleTranslate()}
                  title="由云端私有量化小模型转换，不唤醒 L4 GPU"
                >
                  <Sparkle size={13} />
                  <span>{translating ? "转换中…" : translateBtnLabel}</span>
                </button>
              </div>

              <button
                type="button"
                className="ps-btn"
                disabled={loading || !prompt.trim()}
                onClick={handleSendToBatch}
                title="暂存到批量工作台，攒够一波再统一唤醒 L4"
              >
                <Queue size={13} />
                <span>加入待发队列</span>
              </button>
            </div>

            {/* Reference Strip */}
            {refs.length > 0 && (
              <div className="ps-ref-strip">
                {refs.map((r) => (
                  <div key={r.refId} className={`ps-ref-chip ps-reveal-hover${r.pinned ? " pinned" : ""}`}>
                    <MemoryImg
                      pool={pool}
                      workspaceId={workspaceId}
                      privacyToken={privacyToken}
                      kind="ref"
                      idOrName={r.refId}
                      alt="参考图"
                    />
                    <button
                      type="button"
                      className={`ps-ref-pin${r.pinned ? " on" : ""}`}
                      onClick={() =>
                        setRefs((prev) => prev.map((x) => (x.refId === r.refId ? { ...x, pinned: !x.pinned } : x)))
                      }
                      title={r.pinned ? "已钉住：连续出图保留此参考图" : "点击钉住参考图（锁角色）"}
                    >
                      <PushPin size={10} weight={r.pinned ? "fill" : "regular"} />
                    </button>
                    <button
                      type="button"
                      className="ps-ref-del"
                      onClick={() => setRefs((prev) => prev.filter((x) => x.refId !== r.refId))}
                      title="移除参考图"
                    >
                      <X size={10} />
                    </button>
                  </div>
                ))}
                <span style={{ fontSize: 11.5, color: "var(--ps-muted)" }}>
                  图生图模式 · 点图钉📌可在连续出图时锁定角色/画风参考
                </span>
              </div>
            )}

            {/* Main Composer Capsule */}
            <div className="ps-composer">
              <input
                ref={refInputRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadRefFile(f);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="ps-btn ghost icon-only"
                disabled={uploadingRef || refs.length >= 3}
                onClick={() => refInputRef.current?.click()}
                title="上传参考图（也可直接拖入或 Cmd+V 粘贴）"
              >
                {uploadingRef ? <UploadSimple size={16} /> : <Plus size={17} />}
              </button>

              <textarea
                ref={promptRef}
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmit(null);
                  }
                }}
                placeholder={
                  refs.length > 0
                    ? "描述基于参考图的修改要求（Cmd+Enter 发送）..."
                    : "描述想生成的画面，中文直接写即可（Cmd+V 贴参考图 · Cmd+Enter 生成）..."
                }
              />

              <button
                type="button"
                className="ps-btn primary"
                disabled={loading || submitting || !prompt.trim()}
                onClick={() => void handleSubmit(null)}
              >
                <PaperPlaneTilt size={15} weight="fill" />
                <span>{submitting ? "提交中" : "生成"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
