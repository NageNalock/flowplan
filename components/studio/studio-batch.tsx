"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  ArrowsClockwise,
  Copy,
  GitBranch,
  Image as ImageIcon,
  ListPlus,
  Plus,
  PushPin,
  RocketLaunch,
  SlidersHorizontal,
  Sparkle,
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
import { MemoryImg } from "./studio-canvas";

export interface BatchCommonDefaults {
  collectionId: string;
  modelId: string;
  ratio: string;
  count: number;
  loras: StudioLoraRef[];
  sharedRefId: string | null;
  negativePrompt: string;
}

export function StudioBatchView({
  workspaceId,
  privacyToken,
  pool,
  loading = false,
  collections,
  models,
  jobs,
  drafts,
  common,
  onChangeCommon,
  onChangeDrafts,
  onLaunched,
  onOpenJobInCanvas,
  onToast,
}: {
  workspaceId: string;
  privacyToken: string;
  pool: MemoryBlobPool;
  loading?: boolean;
  collections: StudioCollection[];
  models: StudioModel[];
  jobs: StudioJob[];
  drafts: StudioDraftItem[];
  common: BatchCommonDefaults;
  onChangeCommon: (next: BatchCommonDefaults) => void;
  onChangeDrafts: (next: StudioDraftItem[]) => void;
  onLaunched: (created: StudioJob[]) => void;
  onOpenJobInCanvas: (jobId: string) => void;
  onToast: (msg: string) => void;
}) {
  const checkpoints = useMemo(
    () => models.filter((m) => m.kind === "checkpoint" && m.status === "ready"),
    [models],
  );
  const allLoras = useMemo(() => models.filter((m) => m.kind === "lora" && m.status === "ready"), [models]);

  const activeCommonModel = useMemo(
    () => checkpoints.find((m) => m.id === common.modelId) || checkpoints.find((m) => m.isDefault) || checkpoints[0] || null,
    [checkpoints, common.modelId],
  );
  const compatibleLoras = useMemo(
    () => (activeCommonModel ? allLoras.filter((l) => loraCompatibleWithArch(l.architecture, activeCommonModel.architecture)) : allLoras),
    [allLoras, activeCommonModel],
  );

  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [multiImgPrompt, setMultiImgPrompt] = useState("");
  const [multiImgOpen, setMultiImgOpen] = useState(false);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [fissionDraft, setFissionDraft] = useState<StudioDraftItem | null>(null);
  const [fissionModelIds, setFissionModelIds] = useState<string[]>([]);
  const [launching, setLaunching] = useState(false);
  const [translatingId, setTranslatingId] = useState<string | null>(null);
  const [uploadingForId, setUploadingForId] = useState<string | null>(null);

  const sharedRefInputRef = useRef<HTMLInputElement | null>(null);
  const multiImgInputRef = useRef<HTMLInputElement | null>(null);
  const cardRefInputRef = useRef<HTMLInputElement | null>(null);
  const pendingCardRefTarget = useRef<string | null>(null);

  const uploadSingleRef = async (file: File): Promise<string> => {
    const form = new FormData();
    form.append("file", file);
    const qs = new URLSearchParams({ workspaceId });
    const res = await studioFetchJson<{ refId: string }>(`/refs/upload?${qs}`, privacyToken, {
      method: "POST",
      body: form,
    });
    return res.refId;
  };

  const addSingleDraft = (mode: "t2i" | "i2i") => {
    const id = `draft_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    onChangeDrafts([
      ...drafts,
      {
        id,
        mode,
        prompt: "",
        refFiles: mode === "i2i" && common.sharedRefId ? [common.sharedRefId] : [],
      },
    ]);
  };

  const handleBulkPaste = () => {
    const lines = pasteText
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return;
    const created: StudioDraftItem[] = lines.map((line, i) => {
      // Optional inline syntax: "prompt | 9:16 | x2"
      const parts = line.split("|").map((s) => s.trim());
      const promptText = parts[0] || line;
      let ratioOverride: string | undefined;
      let countOverride: number | undefined;
      for (const tok of parts.slice(1)) {
        if (ASPECT_RATIOS.some((r) => r.value === tok)) ratioOverride = tok;
        const mCount = /^[x×](\d)$/i.exec(tok);
        if (mCount) countOverride = Math.min(8, Math.max(1, Number(mCount[1])));
      }
      return {
        id: `draft_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
        mode: common.sharedRefId ? "i2i" : "t2i",
        prompt: promptText,
        refFiles: common.sharedRefId ? [common.sharedRefId] : [],
        count: countOverride,
        overrides: ratioOverride ? { ratio: ratioOverride } : undefined,
      };
    });
    onChangeDrafts([...drafts, ...created]);
    setPasteText("");
    setPasteModalOpen(false);
    onToast(`已批量拆分 ${created.length} 条待发任务`);
  };

  const handleMultiImageUpload = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/")).slice(0, 30);
    if (!list.length) return;
    setUploadingForId("__multi__");
    try {
      const created: StudioDraftItem[] = [];
      for (let i = 0; i < list.length; i++) {
        const refId = await uploadSingleRef(list[i]);
        created.push({
          id: `draft_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
          mode: "i2i",
          prompt: multiImgPrompt.trim(),
          refFiles: [refId],
        });
      }
      onChangeDrafts([...drafts, ...created]);
      setMultiImgOpen(false);
      onToast(`已根据 ${created.length} 张参考图批量创建图生图任务`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "多图上传失败");
    } finally {
      setUploadingForId(null);
    }
  };

  const handleTranslateDraft = async (d: StudioDraftItem) => {
    if (!d.prompt.trim() || translatingId) return;
    setTranslatingId(d.id);
    try {
      const model =
        checkpoints.find((m) => m.id === (d.overrides?.modelId || activeCommonModel?.id)) || activeCommonModel;
      const arch = model?.architecture || "qwen21";
      const res = await studioFetchJson<{ prompt: string; negativePrompt: string }>("/translate", privacyToken, {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          prompt: d.prompt.trim(),
          architecture: arch,
          forceEnglish: arch !== "qwen21",
        }),
      });
      onChangeDrafts(
        drafts.map((x) =>
          x.id === d.id
            ? { ...x, prompt: res.prompt, negativePrompt: x.negativePrompt || res.negativePrompt || undefined }
            : x,
        ),
      );
      onToast("已转换该条提示词");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "转换失败");
    } finally {
      setTranslatingId(null);
    }
  };

  const handleFissionConfirm = () => {
    if (!fissionDraft || fissionModelIds.length === 0) return;
    const clones: StudioDraftItem[] = fissionModelIds.map((mid, i) => ({
      ...fissionDraft,
      id: `draft_${Date.now()}_f${i}_${Math.random().toString(36).slice(2, 5)}`,
      overrides: { ...(fissionDraft.overrides || {}), modelId: mid },
    }));
    const idx = drafts.findIndex((d) => d.id === fissionDraft.id);
    const next = [...drafts];
    next.splice(idx + 1, 0, ...clones);
    onChangeDrafts(next);
    setFissionDraft(null);
    setFissionModelIds([]);
    onToast(`已裂变出 ${clones.length} 张不同底模对比任务`);
  };

  // Summary calculation
  const readyDrafts = useMemo(() => drafts.filter((d) => d.prompt.trim().length > 0), [drafts]);
  const summary = useMemo(() => {
    let t2i = 0;
    let i2i = 0;
    let totalImages = 0;
    const modelSet = new Set<string>();
    for (const d of readyDrafts) {
      const refs = d.refFiles.length ? d.refFiles : d.mode === "i2i" && common.sharedRefId ? [common.sharedRefId] : [];
      if (refs.length > 0) i2i++;
      else t2i++;
      totalImages += d.count || common.count || 1;
      modelSet.add(d.overrides?.modelId || activeCommonModel?.id || "default");
    }
    // Rough estimate: 1 cold wake (45s) + ~14s/img + ~18s per model switch
    const estSec = totalImages > 0 ? 45 + totalImages * 14 + Math.max(0, modelSet.size - 1) * 18 : 0;
    const estUsd = estSec * 0.000325;
    return { t2i, i2i, totalImages, modelGroups: modelSet.size, estMin: (estSec / 60).toFixed(1), estUsd };
  }, [readyDrafts, common, activeCommonModel]);

  const activeWaveJobs = useMemo(
    () =>
      jobs
        .filter((j) => j.status === "queued" || j.status === "running" || j.status === "error" || Boolean(j.batchId))
        .slice(0, 40),
    [jobs],
  );
  const failedCount = useMemo(() => jobs.filter((j) => j.status === "error").length, [jobs]);

  const handleLaunchWave = async () => {
    if (!readyDrafts.length || launching) return;
    if (!activeCommonModel && readyDrafts.some((d) => !d.overrides?.modelId)) {
      onToast("请先在顶部选一个默认底模（或去模型管理拉取底模）");
      return;
    }
    setLaunching(true);
    try {
      const payloadJobs = readyDrafts.map((d) => {
        const chosenModel =
          checkpoints.find((m) => m.id === (d.overrides?.modelId || activeCommonModel?.id)) || activeCommonModel!;
        const ratioStr = d.overrides?.ratio || common.ratio || "3:4";
        const ar = ASPECT_RATIOS.find((r) => r.value === ratioStr) || ASPECT_RATIOS[0];
        const refs =
          d.refFiles.length > 0 ? d.refFiles : d.mode === "i2i" && common.sharedRefId ? [common.sharedRefId] : [];
        const loras = (d.overrides?.loras || common.loras || []).filter((l) => {
          const lm = allLoras.find((x) => x.filename === l.name);
          return !lm || loraCompatibleWithArch(lm.architecture, chosenModel.architecture);
        });
        return {
          collectionId: common.collectionId || collections[0]?.id,
          mode: refs.length > 0 ? ("i2i" as const) : ("t2i" as const),
          modelId: chosenModel.id,
          architecture: chosenModel.architecture,
          prompt: d.prompt.trim(),
          negativePrompt: (d.negativePrompt ?? common.negativePrompt ?? "").trim(),
          width: ar.width,
          height: ar.height,
          steps: d.overrides?.steps,
          cfg: d.overrides?.cfg,
          seed: d.overrides?.seed ?? -1,
          denoise: refs.length > 0 ? d.overrides?.denoise : undefined,
          loras,
          refFiles: refs,
          count: d.count || common.count || 1,
        };
      });

      const res = await studioFetchJson<{ jobs: StudioJob[]; count: number }>("/jobs/enqueue", privacyToken, {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          batch: true,
          jobs: payloadJobs,
        }),
      });
      // Keep only incomplete empty drafts if any, clear launched ones
      onChangeDrafts(drafts.filter((d) => !d.prompt.trim()));
      onLaunched(res.jobs);
      onToast(`🚀 已一波发出 ${res.count} 张任务！后端按底模自动聚类执行，现在锁屏也会继续跑完`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "批量发射失败");
    } finally {
      setLaunching(false);
    }
  };

  const handleRetryFailed = async () => {
    await studioFetchJson("/jobs/retry", privacyToken, {
      method: "POST",
      body: JSON.stringify({ workspaceId }),
    });
    onLaunched([]);
    onToast("已重新排队全部失败项");
  };

  const handleCancelQueued = async (jobId: string) => {
    await studioFetchJson(`/jobs/cancel/${jobId}`, privacyToken, {
      method: "POST",
      body: JSON.stringify({ workspaceId }),
    });
    onLaunched([]);
  };

  return (
    <div
      className="ps-view"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length > 0) {
          void handleMultiImageUpload(e.dataTransfer.files);
        }
      }}
    >
      {/* Hidden file inputs */}
      <input
        ref={sharedRefInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void uploadSingleRef(f).then((refId) => {
              onChangeCommon({ ...common, sharedRefId: refId });
              onToast("已钉住本波公共参考图");
            });
          }
          e.target.value = "";
        }}
      />
      <input
        ref={cardRefInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          const tid = pendingCardRefTarget.current;
          if (f && tid) {
            setUploadingForId(tid);
            void uploadSingleRef(f)
              .then((refId) => {
                onChangeDrafts(
                  drafts.map((d) =>
                    d.id === tid ? { ...d, mode: "i2i", refFiles: [...d.refFiles.slice(0, 2), refId] } : d,
                  ),
                );
              })
              .finally(() => setUploadingForId(null));
          }
          e.target.value = "";
        }}
      />

      {/* Common Defaults Header */}
      <div className="ps-view-header">
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ps-secondary)" }}>本波公共默认：</span>
          <select
            className="ps-select"
            value={common.collectionId || collections[0]?.id || ""}
            onChange={(e) => onChangeCommon({ ...common, collectionId: e.target.value })}
            title="目标图集"
          >
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                图集：{c.name}
              </option>
            ))}
          </select>

          <select
            className="ps-select ps-select-model"
            disabled={loading}
            value={loading ? "" : activeCommonModel?.id || ""}
            onChange={(e) => onChangeCommon({ ...common, modelId: e.target.value })}
            title="默认底模"
          >
            {loading ? (
              <option value="">加载底模中…</option>
            ) : checkpoints.length === 0 ? (
              <option value="">（未安装底模）</option>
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
                const lm = compatibleLoras.find((l) => l.filename === fname);
                if (common.loras.some((x) => x.name === fname)) return;
                onChangeCommon({
                  ...common,
                  loras: [...common.loras, { name: fname, strength: Number(lm?.defaults?.weight ?? 0.8) }],
                });
              }}
            >
              <option value="">+ 公共 LoRA ({common.loras.length})</option>
              {compatibleLoras.map((l) => (
                <option key={l.id} value={l.filename}>
                  {l.displayName}
                </option>
              ))}
            </select>
          )}

          <select
            className="ps-select"
            value={common.ratio}
            onChange={(e) => onChangeCommon({ ...common, ratio: e.target.value })}
          >
            {ASPECT_RATIOS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>

          <select
            className="ps-select ps-tabular"
            value={common.count}
            onChange={(e) => onChangeCommon({ ...common, count: Number(e.target.value) })}
          >
            <option value={1}>每条 ×1</option>
            <option value={2}>每条 ×2</option>
            <option value={4}>每条 ×4</option>
          </select>

          {common.sharedRefId ? (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <div className="ps-ref-chip pinned ps-reveal-hover" style={{ width: 30, height: 30 }}>
                <MemoryImg
                  pool={pool}
                  workspaceId={workspaceId}
                  privacyToken={privacyToken}
                  kind="ref"
                  idOrName={common.sharedRefId}
                  alt="公共参考图"
                />
              </div>
              <button
                type="button"
                className="ps-btn ghost sm"
                onClick={() => onChangeCommon({ ...common, sharedRefId: null })}
                title="移除公共参考图"
              >
                <X size={13} />
              </button>
            </div>
          ) : (
            <button type="button" className="ps-btn sm" onClick={() => sharedRefInputRef.current?.click()}>
              <PushPin size={13} />
              <span>钉住公共参考图</span>
            </button>
          )}
        </div>

        {/* 4 Rapid Preparation Actions */}
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button type="button" className="ps-btn sm" onClick={() => addSingleDraft("t2i")}>
            <Plus size={13} />
            <span>单条文生图</span>
          </button>
          <button type="button" className="ps-btn sm" onClick={() => addSingleDraft("i2i")}>
            <ImageIcon size={13} />
            <span>单条图生图</span>
          </button>
          <button type="button" className="ps-btn sm" onClick={() => setPasteModalOpen(true)}>
            <ListPlus size={13} />
            <span>粘贴多行批量建卡</span>
          </button>
          <button type="button" className="ps-btn sm" onClick={() => setMultiImgOpen(true)}>
            <UploadSimple size={13} />
            <span>多图批量建卡</span>
          </button>
        </div>
      </div>

      {/* Main List */}
      <div className="ps-view-scroll">
        <div className="ps-batch-list">
          {/* Active Common LoRAs chips */}
          {common.loras.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ fontSize: 11.5, color: "var(--ps-muted)" }}>公共 LoRA：</span>
              {common.loras.map((l) => (
                <span key={l.name} className="ps-chip">
                  {l.name} ({l.strength})
                  <X
                    size={11}
                    onClick={() =>
                      onChangeCommon({ ...common, loras: common.loras.filter((x) => x.name !== l.name) })
                    }
                  />
                </span>
              ))}
            </div>
          )}

          {/* Unsent Draft Cards */}
          <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ps-secondary)", marginTop: 2 }}>
            待发备料队列（{drafts.length} 条 · 草稿已加密存服务端，不落本机磁盘）
          </div>

          {drafts.length === 0 ? (
            <div
              style={{
                padding: "28px 18px",
                borderRadius: 11,
                border: "1px dashed var(--ps-border-strong)",
                textAlign: "center",
                color: "var(--ps-muted)",
              }}
            >
              当前待发队列为空。点上方「单条文生图 / 粘贴多行批量建卡 / 多图批量建卡」，或把多张参考图直接拖进此区域。
            </div>
          ) : (
            drafts.map((d, idx) => {
              const overrideModel = d.overrides?.modelId
                ? checkpoints.find((m) => m.id === d.overrides?.modelId)
                : null;
              const overrideBadges: string[] = [];
              if (overrideModel) overrideBadges.push(overrideModel.displayName);
              if (d.overrides?.ratio) overrideBadges.push(d.overrides.ratio);
              if (d.count && d.count !== common.count) overrideBadges.push(`×${d.count}`);
              if (d.overrides?.seed !== undefined && d.overrides.seed >= 0) overrideBadges.push(`Seed ${d.overrides.seed}`);
              const isOpen = editingDraftId === d.id;

              return (
                <div key={d.id} className="ps-batch-card" style={{ flexDirection: "column" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 10, width: "100%" }}>
                    <span
                      style={{ fontSize: 12, fontWeight: 600, color: "var(--ps-muted)", minWidth: 24, paddingTop: 6 }}
                      className="ps-tabular"
                    >
                      #{idx + 1}
                    </span>

                    <button
                      type="button"
                      className={`ps-tag${d.mode === "i2i" || d.refFiles.length ? " accent" : ""}`}
                      style={{ marginTop: 4, cursor: "pointer" }}
                      onClick={() =>
                        onChangeDrafts(
                          drafts.map((x) => (x.id === d.id ? { ...x, mode: x.mode === "i2i" ? "t2i" : "i2i" } : x)),
                        )
                      }
                      title="点击切换文生图 / 图生图"
                    >
                      {d.refFiles.length > 0 || d.mode === "i2i" ? "图生图" : "文生图"}
                    </button>

                    {/* Per-card refs */}
                    {(d.refFiles.length > 0 || d.mode === "i2i") && (
                      <div style={{ display: "flex", gap: 4, alignItems: "center", flexShrink: 0 }}>
                        {d.refFiles.map((rf) => (
                          <div key={rf} className="ps-ref-chip ps-reveal-hover" style={{ width: 40, height: 40 }}>
                            <MemoryImg
                              pool={pool}
                              workspaceId={workspaceId}
                              privacyToken={privacyToken}
                              kind="ref"
                              idOrName={rf}
                              alt="垫图"
                            />
                            <button
                              type="button"
                              className="ps-ref-del"
                              onClick={() =>
                                onChangeDrafts(
                                  drafts.map((x) =>
                                    x.id === d.id ? { ...x, refFiles: x.refFiles.filter((f) => f !== rf) } : x,
                                  ),
                                )
                              }
                            >
                              <X size={9} />
                            </button>
                          </div>
                        ))}
                        {d.refFiles.length < 3 && (
                          <button
                            type="button"
                            className="ps-btn sm icon-only"
                            style={{ width: 40, height: 40 }}
                            disabled={uploadingForId === d.id}
                            onClick={() => {
                              pendingCardRefTarget.current = d.id;
                              cardRefInputRef.current?.click();
                            }}
                            title="给此任务加参考图"
                          >
                            <Plus size={14} />
                          </button>
                        )}
                      </div>
                    )}

                    <textarea
                      rows={2}
                      className="ps-textarea"
                      style={{ flex: 1, minHeight: 44 }}
                      value={d.prompt}
                      onChange={(e) =>
                        onChangeDrafts(drafts.map((x) => (x.id === d.id ? { ...x, prompt: e.target.value } : x)))
                      }
                      placeholder="输入该任务的画面描述..."
                    />

                    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6, flexShrink: 0 }}>
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          type="button"
                          className="ps-btn ghost sm icon-only"
                          disabled={translatingId === d.id || !d.prompt.trim()}
                          onClick={() => void handleTranslateDraft(d)}
                          title="云端量化翻译/润色此条提示词"
                        >
                          <Sparkle size={14} />
                        </button>
                        <button
                          type="button"
                          className={`ps-btn ghost sm icon-only${isOpen ? " active" : ""}`}
                          onClick={() => setEditingDraftId(isOpen ? null : d.id)}
                          title="单卡覆写模型/比例/张数/负向词"
                        >
                          <SlidersHorizontal size={14} />
                        </button>
                        <button
                          type="button"
                          className="ps-btn ghost sm icon-only"
                          onClick={() => {
                            const copy: StudioDraftItem = {
                              ...d,
                              id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                              refFiles: [...d.refFiles],
                              overrides: d.overrides ? { ...d.overrides } : undefined,
                            };
                            const next = [...drafts];
                            next.splice(idx + 1, 0, copy);
                            onChangeDrafts(next);
                          }}
                          title="复制此卡"
                        >
                          <Copy size={14} />
                        </button>
                        <button
                          type="button"
                          className="ps-btn ghost sm icon-only"
                          onClick={() => {
                            setFissionDraft(d);
                            setFissionModelIds(checkpoints.slice(0, 3).map((m) => m.id));
                          }}
                          title="按多底模裂变对比"
                        >
                          <GitBranch size={14} />
                        </button>
                        <button
                          type="button"
                          className="ps-btn danger sm icon-only"
                          onClick={() => onChangeDrafts(drafts.filter((x) => x.id !== d.id))}
                          title="删除"
                        >
                          <Trash size={14} />
                        </button>
                      </div>
                      <span className={`ps-tag${overrideBadges.length ? " accent" : ""}`}>
                        {overrideBadges.length ? `覆盖: ${overrideBadges.join(" · ")}` : "跟随公共"}
                      </span>
                    </div>
                  </div>

                  {/* Per-card override controls */}
                  {isOpen && (
                    <div
                      style={{
                        width: "100%",
                        paddingTop: 8,
                        borderTop: "1px solid var(--ps-border)",
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                        gap: 8,
                      }}
                    >
                      <div className="ps-field">
                        <label>覆写底模</label>
                        <select
                          className="ps-select"
                          value={d.overrides?.modelId || ""}
                          onChange={(e) =>
                            onChangeDrafts(
                              drafts.map((x) =>
                                x.id === d.id
                                  ? { ...x, overrides: { ...(x.overrides || {}), modelId: e.target.value || undefined } }
                                  : x,
                              ),
                            )
                          }
                        >
                          <option value="">跟随公共默认</option>
                          {checkpoints.map((m) => (
                            <option key={m.id} value={m.id}>
                              [{ARCH_LABELS[m.architecture]}] {m.displayName}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="ps-field">
                        <label>覆写画幅</label>
                        <select
                          className="ps-select"
                          value={d.overrides?.ratio || ""}
                          onChange={(e) =>
                            onChangeDrafts(
                              drafts.map((x) =>
                                x.id === d.id
                                  ? { ...x, overrides: { ...(x.overrides || {}), ratio: e.target.value || undefined } }
                                  : x,
                              ),
                            )
                          }
                        >
                          <option value="">跟随公共默认</option>
                          {ASPECT_RATIOS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="ps-field">
                        <label>覆写张数</label>
                        <select
                          className="ps-select"
                          value={d.count ?? ""}
                          onChange={(e) =>
                            onChangeDrafts(
                              drafts.map((x) =>
                                x.id === d.id
                                  ? { ...x, count: e.target.value ? Number(e.target.value) : undefined }
                                  : x,
                              ),
                            )
                          }
                        >
                          <option value="">跟随公共 (×{common.count})</option>
                          <option value={1}>×1</option>
                          <option value={2}>×2</option>
                          <option value={4}>×4</option>
                        </select>
                      </div>
                      <div className="ps-field">
                        <label>覆写 Seed</label>
                        <input
                          type="number"
                          className="ps-input ps-tabular"
                          placeholder="-1 随机"
                          value={d.overrides?.seed ?? ""}
                          onChange={(e) =>
                            onChangeDrafts(
                              drafts.map((x) =>
                                x.id === d.id
                                  ? {
                                      ...x,
                                      overrides: {
                                        ...(x.overrides || {}),
                                        seed: e.target.value === "" ? undefined : Number(e.target.value),
                                      },
                                    }
                                  : x,
                              ),
                            )
                          }
                        />
                      </div>
                      <div className="ps-field" style={{ gridColumn: "1 / -1" }}>
                        <label>负向词（可选）</label>
                        <input
                          className="ps-input"
                          value={d.negativePrompt || ""}
                          onChange={(e) =>
                            onChangeDrafts(
                              drafts.map((x) => (x.id === d.id ? { ...x, negativePrompt: e.target.value } : x)),
                            )
                          }
                          placeholder="留空跟随公共负向词"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}

          {/* Live / Recent Wave Execution Monitor */}
          {activeWaveJobs.length > 0 && (
            <>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--ps-secondary)", marginTop: 14 }}>
                服务端执行队列与近期波次（{activeWaveJobs.length} 条）
              </div>
              {activeWaveJobs.map((j) => (
                <div
                  key={j.id}
                  className={`ps-batch-card${j.status === "running" ? " running" : j.status === "error" ? " error" : ""}`}
                >
                  <div
                    className="ps-ref-chip ps-reveal-hover"
                    style={{ width: 48, height: 48, cursor: j.hasThumb ? "pointer" : "default" }}
                    onClick={() => j.hasThumb && onOpenJobInCanvas(j.id)}
                  >
                    {j.status === "done" && j.hasThumb ? (
                      <MemoryImg
                        pool={pool}
                        workspaceId={workspaceId}
                        privacyToken={privacyToken}
                        kind="thumb"
                        idOrName={j.id}
                        alt="成图"
                      />
                    ) : (
                      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "var(--ps-muted)" }}>
                        {j.status === "error" ? "!" : `${j.progressPct}%`}
                      </div>
                    )}
                  </div>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span className="ps-tag">{j.modelName}</span>
                      <span className={`ps-tag${j.status === "done" ? " ok" : j.status === "error" ? " danger" : " accent"}`}>
                        {j.status === "done"
                          ? `完成 · ${formatDuration(j.elapsedMs)}`
                          : j.status === "error"
                            ? "失败"
                            : j.progressMsg || j.status}
                      </span>
                    </div>
                    <div className="ps-line-clamp" style={{ marginTop: 4 }}>
                      {j.prompt}
                    </div>
                    {(j.status === "running" || j.status === "queued") && (
                      <div className="ps-progress-bar" style={{ marginTop: 6 }}>
                        <div className="ps-progress-fill" style={{ width: `${Math.max(4, j.progressPct)}%` }} />
                      </div>
                    )}
                    {j.errorMsg && (
                      <div style={{ fontSize: 11.5, color: "var(--danger)", marginTop: 4 }}>{j.errorMsg}</div>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                    {j.status === "done" && (
                      <button type="button" className="ps-btn sm" onClick={() => onOpenJobInCanvas(j.id)}>
                        查看
                      </button>
                    )}
                    {j.status === "queued" && (
                      <button type="button" className="ps-btn sm danger" onClick={() => void handleCancelQueued(j.id)}>
                        取消
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </div>

      {/* Bottom Launch Bar */}
      <div className="ps-batch-footer">
        <div style={{ fontSize: 12.5, color: "var(--ps-secondary)" }} className="ps-tabular">
          共 <strong>{readyDrafts.length}</strong> 条就绪（文生图 {summary.t2i} · 图生图 {summary.i2i} · 预计{" "}
          <strong>{summary.totalImages}</strong> 张 · 自动聚为 {summary.modelGroups} 组底模）
          {summary.totalImages > 0 && (
            <>
              {" "}
              · 预计 L4 ~{summary.estMin} 分钟（≈ US${summary.estUsd.toFixed(2)} 赠金）
            </>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {drafts.length > 0 && (
            <button
              type="button"
              className="ps-btn sm danger"
              onClick={() => {
                if (window.confirm("清空全部未发出的待发草稿？")) onChangeDrafts([]);
              }}
            >
              清空草稿
            </button>
          )}
          {failedCount > 0 && (
            <button type="button" className="ps-btn sm" onClick={() => void handleRetryFailed()}>
              <ArrowsClockwise size={13} />
              <span>仅重试失败 ({failedCount})</span>
            </button>
          )}
          <button
            type="button"
            className="ps-btn primary"
            disabled={launching || readyDrafts.length === 0}
            onClick={() => void handleLaunchWave()}
          >
            <RocketLaunch size={15} weight="fill" />
            <span>{launching ? "发射中…" : `一波发出 (${summary.totalImages} 张)`}</span>
          </button>
        </div>
      </div>

      {/* Bulk Paste Modal */}
      {pasteModalOpen && (
        <div className="ps-modal-backdrop" onClick={() => setPasteModalOpen(false)}>
          <div className="ps-modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>粘贴多行 Prompt 批量建卡</div>
            <div style={{ fontSize: 12, color: "var(--ps-secondary)" }}>
              每行一条描述。可选行内覆写：<code>画面描述 | 9:16 | x2</code>
            </div>
            <textarea
              rows={9}
              className="ps-textarea"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={"雨夜霓虹街角，胶片电影光影\n特写镜头，光影从百叶窗斜射进暗室 | 16:9 | x2\n..."}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="ps-btn" onClick={() => setPasteModalOpen(false)}>
                取消
              </button>
              <button type="button" className="ps-btn primary" onClick={handleBulkPaste}>
                拆分为待发任务
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Multi-image Batch Modal */}
      {multiImgOpen && (
        <div className="ps-modal-backdrop" onClick={() => setMultiImgOpen(false)}>
          <div className="ps-modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>多图批量创建图生图任务</div>
            <div className="ps-field">
              <label>公共修改指令（建卡后仍可逐张微调）</label>
              <input
                className="ps-input"
                value={multiImgPrompt}
                onChange={(e) => setMultiImgPrompt(e.target.value)}
                placeholder="如：保持人物面容和姿势，整体转为电影暗黑光影风格"
              />
            </div>
            <input
              ref={multiImgInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                if (e.target.files?.length) void handleMultiImageUpload(e.target.files);
                e.target.value = "";
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="ps-btn" onClick={() => setMultiImgOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="ps-btn primary"
                disabled={uploadingForId === "__multi__"}
                onClick={() => multiImgInputRef.current?.click()}
              >
                <UploadSimple size={14} />
                <span>{uploadingForId === "__multi__" ? "上传中…" : "选择多张参考图（最多 30 张）"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fission Modal */}
      {fissionDraft && (
        <div className="ps-modal-backdrop" onClick={() => setFissionDraft(null)}>
          <div className="ps-modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>按底模裂变对比</div>
            <div style={{ fontSize: 12, color: "var(--ps-secondary)" }}>
              勾选多个底模，自动克隆该任务分别跑不同底模横向对比：
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {checkpoints.map((m) => {
                const checked = fissionModelIds.includes(m.id);
                return (
                  <label
                    key={m.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "6px 10px",
                      borderRadius: 8,
                      background: "var(--ps-pane)",
                      cursor: "pointer",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setFissionModelIds((prev) =>
                          checked ? prev.filter((id) => id !== m.id) : [...prev, m.id],
                        )
                      }
                    />
                    <span>
                      [{ARCH_LABELS[m.architecture]}] {m.displayName}
                    </span>
                  </label>
                );
              })}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="ps-btn" onClick={() => setFissionDraft(null)}>
                取消
              </button>
              <button
                type="button"
                className="ps-btn primary"
                disabled={fissionModelIds.length === 0}
                onClick={handleFissionConfirm}
              >
                裂变 {fissionModelIds.length} 张任务
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
