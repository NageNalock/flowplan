"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  ArrowsClockwise,
  Check,
  CloudArrowDown,
  CaretDown,
  CaretRight,
  Key,
  MagnifyingGlass,
  PencilSimple,
  Star,
  Trash,
  UploadSimple,
} from "@phosphor-icons/react";
import {
  ARCH_LABELS,
  formatBytes,
  studioFetchJson,
  type StudioArch,
  type StudioClientConfig,
  type StudioModel,
  type StudioModelKind,
} from "./studio-types";

interface PresetModel {
  label: string;
  desc: string;
  url: string;
  filename: string;
  subdir: "checkpoints" | "diffusion_models" | "text_encoders" | "loras" | "vae" | "llm";
  kind: StudioModelKind;
  architecture: StudioArch;
  sizeBytes?: number;
  defaults?: Record<string, unknown>;
  triggerWords?: string[];
}

const RECOMMENDED_PRESETS: readonly PresetModel[] = [
  {
    label: "Qwen Image 2.1 Turbo (INT8 · 8步高速)",
    desc: "原生中英双语，支持文生图与精准图生图改图（~7.26 GB）",
    url: "https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/diffusion_models/qwen_image_2.1_turbo_int8_convrot.safetensors",
    filename: "qwen_image_2.1_turbo_int8_convrot.safetensors",
    subdir: "diffusion_models",
    kind: "checkpoint",
    architecture: "qwen21",
    sizeBytes: 7256787829,
    defaults: { steps: 8, cfg: 1.0, sampler: "euler", scheduler: "simple", width: 832, height: 1216 },
  },
  {
    label: "Qwen3-VL 8B W4A8 编码器 (Qwen 2.1 官方必装依赖)",
    desc: "Comfy-Org 官方 Qwen-Image 2.1 文本/视觉双模态单文件编码器（~6.31 GB）",
    url: "https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/text_encoders/qwen3vl_8b_w4a8.safetensors",
    filename: "qwen3vl_8b_w4a8.safetensors",
    subdir: "text_encoders",
    kind: "component",
    architecture: "qwen21",
    sizeBytes: 6312105364,
  },
  {
    label: "Qwen 2.1 VAE (Qwen 2.1 必装依赖)",
    desc: "Qwen-Image 2.1 专用图像编解码器（~675 MB）",
    url: "https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors",
    filename: "qwen_image_2.1_vae_bf16.safetensors",
    subdir: "vae",
    kind: "vae",
    architecture: "qwen21",
    sizeBytes: 675509688,
  },
  {
    label: "Qwen 2.1 社区增强 LoRA (TheseAlpacas V2)",
    desc: "Qwen-Image 2.1 开源社区 LoRA（~80 MB，拉完即挂）",
    url: "https://huggingface.co/Kutches/Qwen/resolve/main/NSFW-Qwen-by-TheseAlpacas-V2.safetensors",
    filename: "NSFW-Qwen-by-TheseAlpacas-V2.safetensors",
    subdir: "loras",
    kind: "lora",
    architecture: "qwen21",
    sizeBytes: 79744352,
    defaults: { weight: 0.8 },
  },
  {
    label: "RealVisXL V5.0 (SDXL 写实摄影底模)",
    desc: "SDXL 写实/电影质感主力底模，L4 约 6-10s/张（~6.94 GB）",
    url: "https://huggingface.co/SG161222/RealVisXL_V5.0/resolve/main/RealVisXL_V5.0_fp16.safetensors",
    filename: "RealVisXL_V5.0_fp16.safetensors",
    subdir: "checkpoints",
    kind: "checkpoint",
    architecture: "sdxl",
    sizeBytes: 6938065488,
    defaults: { steps: 24, cfg: 5.5, sampler: "dpmpp_2m", scheduler: "karras", width: 832, height: 1216 },
  },
  {
    label: "Illustrious-XL v0.1 (SDXL 高自由度风格底模)",
    desc: "二次元/插画/高自由度生态底模，兼容海量 Illustrious LoRA（~6.94 GB）",
    url: "https://huggingface.co/OnomaAIResearch/Illustrious-xl-early-release-v0/resolve/main/Illustrious-XL-v0.1.safetensors",
    filename: "Illustrious-XL-v0.1.safetensors",
    subdir: "checkpoints",
    kind: "checkpoint",
    architecture: "sdxl",
    sizeBytes: 6938040760,
    defaults: { steps: 24, cfg: 6.0, sampler: "euler_ancestral", scheduler: "normal", width: 832, height: 1216 },
  },
  {
    label: "Qwen3-4B-Abliterated Q4 (云端提示词翻译/润色 LLM)",
    desc: "无拒答量化小模型，纯 CPU 跑一键转英文生图词与中文画面润色（~2.50 GB）",
    url: "https://huggingface.co/mradermacher/Qwen3-4B-abliterated-GGUF/resolve/main/Qwen3-4B-abliterated.Q4_K_M.gguf",
    filename: "Qwen3-4B-abliterated.Q4_K_M.gguf",
    subdir: "llm",
    kind: "llm",
    architecture: "llm",
    sizeBytes: 2497281120,
  },
];

export function StudioModelsView({
  workspaceId,
  privacyToken,
  loading = false,
  models,
  config,
  gcsGb,
  gcsMonthlyUsd,
  onReload,
  onSaveConfig,
  onToast,
}: {
  workspaceId: string;
  privacyToken: string;
  loading?: boolean;
  models: StudioModel[];
  config: StudioClientConfig;
  gcsGb: number;
  gcsMonthlyUsd: number;
  onReload: () => Promise<void>;
  onSaveConfig: (patch: Record<string, unknown>) => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<"checkpoints" | "loras" | "pull">("checkpoints");
  const [syncing, setSyncing] = useState(false);
  const [showCreds, setShowCreds] = useState(false);
  const [showComponents, setShowComponents] = useState(false);
  const [hfTokenInput, setHfTokenInput] = useState("");
  const [civitaiKeyInput, setCivitaiKeyInput] = useState("");
  const [savingCreds, setSavingCreds] = useState(false);

  // Pull form state
  const [pullUrl, setPullUrl] = useState("");
  const [probing, setProbing] = useState(false);
  const [pullForm, setPullForm] = useState<{
    downloadUrl: string;
    filename: string;
    displayName: string;
    subdir: string;
    kind: StudioModelKind;
    architecture: StudioArch;
    sizeBytes: number;
    sha256: string;
    triggerWordsText: string;
  }>({
    downloadUrl: "",
    filename: "",
    displayName: "",
    subdir: "checkpoints",
    kind: "checkpoint",
    architecture: "sdxl",
    sizeBytes: 0,
    sha256: "",
    triggerWordsText: "",
  });
  const [pulling, setPulling] = useState(false);

  // Local upload
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadArch, setUploadArch] = useState<StudioArch>("qwen21");
  const [uploadKind, setUploadKind] = useState<StudioModelKind>("lora");
  const [uploading, setUploading] = useState(false);

  // Edit modal
  const [editing, setEditing] = useState<StudioModel | null>(null);
  const [editName, setEditName] = useState("");
  const [editArch, setEditArch] = useState<StudioArch>("sdxl");
  const [editTriggers, setEditTriggers] = useState("");
  const [editSteps, setEditSteps] = useState("");
  const [editCfg, setEditCfg] = useState("");
  const [editWeight, setEditWeight] = useState("");

  const checkpoints = useMemo(() => models.filter((m) => m.kind === "checkpoint"), [models]);
  const loras = useMemo(() => models.filter((m) => m.kind === "lora"), [models]);
  const components = useMemo(
    () => models.filter((m) => m.kind === "component" || m.kind === "vae" || m.kind === "llm"),
    [models],
  );
  const installedFiles = useMemo(() => new Set(models.map((m) => `${m.subdir}/${m.filename}`)), [models]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await studioFetchJson<{ synced: number; totalGb: number }>("/models/sync", privacyToken, {
        method: "POST",
        body: JSON.stringify({ workspaceId }),
      });
      await onReload();
      onToast(`已同步私有 GCS（新增 ${res.synced} 项，总计 ${res.totalGb} GB）`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "同步失败");
    } finally {
      setSyncing(false);
    }
  };

  const handleProbe = async () => {
    if (!pullUrl.trim()) return;
    setProbing(true);
    try {
      const res = await studioFetchJson<{
        filename: string;
        downloadUrl: string;
        sizeBytes: number;
        sha256?: string | null;
        suggestedKind: StudioModelKind;
        suggestedSubdir: string;
        suggestedArch: StudioArch;
        triggerWords?: string[];
        suggestedName?: string;
      }>("/models/probe", privacyToken, {
        method: "POST",
        body: JSON.stringify({ workspaceId, url: pullUrl.trim() }),
      });
      setPullForm({
        downloadUrl: res.downloadUrl,
        filename: res.filename,
        displayName: res.suggestedName || res.filename,
        subdir: res.suggestedSubdir,
        kind: res.suggestedKind,
        architecture: res.suggestedArch,
        sizeBytes: res.sizeBytes || 0,
        sha256: res.sha256 || "",
        triggerWordsText: (res.triggerWords || []).join(", "),
      });
      onToast(`解析成功：${res.filename}（${formatBytes(res.sizeBytes || 0)}）`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "链接解析失败");
    } finally {
      setProbing(false);
    }
  };

  const triggerPull = async (payload: {
    downloadUrl: string;
    filename: string;
    subdir: string;
    kind: StudioModelKind;
    architecture: StudioArch;
    displayName: string;
    sourceUrl?: string;
    expectedSha256?: string | null;
    sizeBytes?: number;
    triggerWords?: string[];
    defaults?: Record<string, unknown>;
  }) => {
    setPulling(true);
    try {
      await studioFetchJson("/models/pull", privacyToken, {
        method: "POST",
        body: JSON.stringify({ workspaceId, ...payload }),
      });
      await onReload();
      onToast(`已启动云端直拉：${payload.displayName}（不经本机磁盘）`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "拉取启动失败");
    } finally {
      setPulling(false);
    }
  };

  const handleStartPull = async () => {
    if (!pullForm.downloadUrl || !pullForm.filename) {
      onToast("请先粘贴模型链接并点击解析，或填好下载地址与文件名");
      return;
    }
    const triggers = pullForm.triggerWordsText
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    await triggerPull({
      downloadUrl: pullForm.downloadUrl,
      filename: pullForm.filename,
      subdir: pullForm.subdir,
      kind: pullForm.kind,
      architecture: pullForm.architecture,
      displayName: pullForm.displayName || pullForm.filename,
      sourceUrl: pullUrl.trim() || pullForm.downloadUrl,
      expectedSha256: pullForm.sha256 || null,
      sizeBytes: pullForm.sizeBytes,
      triggerWords: triggers,
    });
    setSubTab(pullForm.kind === "lora" ? "loras" : "checkpoints");
  };

  const handleLocalUpload = async (file: File) => {
    setUploading(true);
    try {
      const subdir =
        uploadKind === "lora"
          ? "loras"
          : uploadKind === "vae"
            ? "vae"
            : uploadKind === "llm"
              ? "llm"
              : uploadArch === "sdxl"
                ? "checkpoints"
                : "diffusion_models";
      const form = new FormData();
      form.append("file", file);
      form.append("filename", file.name);
      form.append("subdir", subdir);
      form.append("kind", uploadKind);
      form.append("architecture", uploadArch);
      form.append("displayName", file.name.replace(/\.(safetensors|gguf|ckpt)$/i, ""));
      const qs = new URLSearchParams({ workspaceId });
      await studioFetchJson(`/models/upload?${qs}`, privacyToken, { method: "POST", body: form });
      await onReload();
      onToast(`已上传至私有 GCS：${file.name}`);
      setSubTab(uploadKind === "lora" ? "loras" : "checkpoints");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "上传失败");
    } finally {
      setUploading(false);
    }
  };

  const openEdit = (m: StudioModel) => {
    setEditing(m);
    setEditName(m.displayName);
    setEditArch(m.architecture);
    setEditTriggers((m.triggerWords || []).join(", "));
    setEditSteps(m.defaults?.steps !== undefined ? String(m.defaults.steps) : "");
    setEditCfg(m.defaults?.cfg !== undefined ? String(m.defaults.cfg) : "");
    setEditWeight(m.defaults?.weight !== undefined ? String(m.defaults.weight) : "0.8");
  };

  const saveEdit = async () => {
    if (!editing) return;
    const nextDefaults = { ...(editing.defaults || {}) };
    if (editSteps.trim()) nextDefaults.steps = Number(editSteps);
    if (editCfg.trim()) nextDefaults.cfg = Number(editCfg);
    if (editing.kind === "lora" && editWeight.trim()) nextDefaults.weight = Number(editWeight);
    try {
      await studioFetchJson(`/models/${editing.id}`, privacyToken, {
        method: "PATCH",
        body: JSON.stringify({
          workspaceId,
          displayName: editName.trim() || editing.displayName,
          architecture: editArch,
          triggerWords: editTriggers
            .split(/[,，\n]/)
            .map((s) => s.trim())
            .filter(Boolean),
          defaults: nextDefaults,
        }),
      });
      setEditing(null);
      await onReload();
      onToast("模型预设已更新");
    } catch (e) {
      onToast(e instanceof Error ? e.message : "更新失败");
    }
  };

  const setAsDefault = async (m: StudioModel) => {
    await studioFetchJson(`/models/${m.id}`, privacyToken, {
      method: "PATCH",
      body: JSON.stringify({ workspaceId, isDefault: true }),
    });
    await onReload();
    onToast(`已将 ${m.displayName} 设为默认底模`);
  };

  const deleteModel = async (m: StudioModel) => {
    if (!window.confirm(`确认从私有 GCS 永久删除「${m.displayName}」（${formatBytes(m.sizeBytes)}）吗？`)) return;
    const qs = new URLSearchParams({ workspaceId, deleteFromGcs: "1" });
    await studioFetchJson(`/models/${m.id}?${qs}`, privacyToken, { method: "DELETE" });
    await onReload();
    onToast(`已删除 ${m.displayName} 并释放 GCS 空间`);
  };

  const saveCreds = async () => {
    setSavingCreds(true);
    try {
      const patch: Record<string, unknown> = {};
      if (hfTokenInput.trim()) patch.hfToken = hfTokenInput.trim();
      if (civitaiKeyInput.trim()) patch.civitaiApiKey = civitaiKeyInput.trim();
      await onSaveConfig(patch);
      setHfTokenInput("");
      setCivitaiKeyInput("");
      setShowCreds(false);
      onToast("源站凭证已加密存入服务端隐私库");
    } finally {
      setSavingCreds(false);
    }
  };

  const renderModelCard = (m: StudioModel) => (
    <div key={m.id} className="ps-model-card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 13.5, wordBreak: "break-word" }}>{m.displayName}</div>
          <div style={{ fontSize: 11.5, color: "var(--ps-muted)", marginTop: 2, wordBreak: "break-all" }}>
            {m.subdir}/{m.filename}
          </div>
        </div>
        <div style={{ display: "flex", gap: 4, flexShrink: 0, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <span className="ps-tag accent">{ARCH_LABELS[m.architecture] || m.architecture}</span>
          {m.isDefault && <span className="ps-tag ok">默认</span>}
          {m.status === "ready" && <span className="ps-tag ok">就绪</span>}
          {m.status === "error" && <span className="ps-tag danger">失败</span>}
        </div>
      </div>

      {m.status === "pulling" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--ps-secondary)" }} className="ps-tabular">
            <span>{m.pullMessage || "云端拉取中..."}</span>
            <span>{m.pullProgress}%</span>
          </div>
          <div className="ps-progress-bar">
            <div className="ps-progress-fill" style={{ width: `${m.pullProgress}%` }} />
          </div>
        </div>
      )}

      {m.pullError && (
        <div style={{ fontSize: 11.5, color: "var(--danger)", wordBreak: "break-word" }}>{m.pullError}</div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 12, color: "var(--ps-secondary)" }} className="ps-tabular">
        <span>{formatBytes(m.sizeBytes)}</span>
        <span>≈ US${((m.sizeBytes / 1024 ** 3) * 0.02).toFixed(2)}/月</span>
        {m.defaults?.steps !== undefined && <span>{String(m.defaults.steps)} 步</span>}
        {m.defaults?.cfg !== undefined && <span>CFG {String(m.defaults.cfg)}</span>}
        {m.kind === "lora" && m.defaults?.weight !== undefined && <span>权重 {String(m.defaults.weight)}</span>}
      </div>

      {m.triggerWords.length > 0 && (
        <div className="ps-trigger-chips">
          {m.triggerWords.slice(0, 6).map((w) => (
            <span key={w} className="ps-chip">
              {w}
            </span>
          ))}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: "auto" }}>
        {m.kind === "checkpoint" && !m.isDefault && m.status === "ready" && (
          <button type="button" className="ps-btn sm" onClick={() => void setAsDefault(m)}>
            <Star size={13} />
            <span>设为默认</span>
          </button>
        )}
        <button type="button" className="ps-btn sm" onClick={() => openEdit(m)}>
          <PencilSimple size={13} />
          <span>预设</span>
        </button>
        <button type="button" className="ps-btn sm danger" onClick={() => void deleteModel(m)}>
          <Trash size={13} />
          <span>删除</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="ps-view">
      <div className="ps-view-header">
        <div className="ps-nav-tabs">
          <button
            type="button"
            className={`ps-tab${subTab === "checkpoints" ? " active" : ""}`}
            onClick={() => setSubTab("checkpoints")}
          >
            底模 ({checkpoints.length})
          </button>
          <button
            type="button"
            className={`ps-tab${subTab === "loras" ? " active" : ""}`}
            onClick={() => setSubTab("loras")}
          >
            LoRA ({loras.length})
          </button>
          <button
            type="button"
            className={`ps-tab${subTab === "pull" ? " active" : ""}`}
            onClick={() => setSubTab("pull")}
          >
            <CloudArrowDown size={14} />
            <span>云端拉取 / 上传</span>
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, color: "var(--ps-secondary)" }} className="ps-tabular">
            GCS 已用 {gcsGb} GB（≈ US${gcsMonthlyUsd.toFixed(2)}/月）
          </span>
          <button
            type="button"
            className={`ps-btn sm${showCreds ? " active" : ""}`}
            onClick={() => setShowCreds((v) => !v)}
          >
            <Key size={13} />
            <span>源站凭证</span>
          </button>
          <button type="button" className="ps-btn sm" disabled={syncing} onClick={() => void handleSync()}>
            <ArrowsClockwise size={13} />
            <span>{syncing ? "同步中…" : "同步 GCS"}</span>
          </button>
        </div>
      </div>

      <div className="ps-view-scroll">
        {showCreds && (
          <div
            style={{
              maxWidth: 1180,
              margin: "0 auto 14px",
              padding: 14,
              borderRadius: 11,
              background: "var(--ps-card)",
              border: "1px solid var(--ps-border-strong)",
              display: "grid",
              gridTemplateColumns: "1fr 1fr auto",
              gap: 10,
              alignItems: "end",
            }}
          >
            <div className="ps-field">
              <label>Hugging Face Token（{config.hasHfToken ? "已配置，留空保持不变" : "未配置"}）</label>
              <input
                type="password"
                className="ps-input"
                placeholder="hf_..."
                value={hfTokenInput}
                onChange={(e) => setHfTokenInput(e.target.value)}
              />
            </div>
            <div className="ps-field">
              <label>Civitai API Key（{config.hasCivitaiKey ? "已配置，留空保持不变" : "未配置"}）</label>
              <input
                type="password"
                className="ps-input"
                placeholder="用于拉取需登录的 Civitai 底模/LoRA"
                value={civitaiKeyInput}
                onChange={(e) => setCivitaiKeyInput(e.target.value)}
              />
            </div>
            <button type="button" className="ps-btn primary" disabled={savingCreds} onClick={() => void saveCreds()}>
              <Check size={14} />
              <span>加密保存</span>
            </button>
          </div>
        )}

        {subTab === "checkpoints" && (
          <>
            {loading && checkpoints.length === 0 ? (
              <div className="ps-empty-stage" style={{ margin: "40px auto" }}>
                <span className="ps-spinner lg" />
                <div>正在同步私有 GCS 模型列表…</div>
              </div>
            ) : checkpoints.length === 0 ? (
              <div className="ps-empty-stage" style={{ margin: "40px auto" }}>
                <div>尚未安装底模。切换到「云端拉取 / 上传」一键从云端拉取 Qwen 2.1 / SDXL / FLUX 权重，或点右上角「同步 GCS」。</div>
                <button type="button" className="ps-btn primary" onClick={() => setSubTab("pull")}>
                  前往云端拉取模型
                </button>
              </div>
            ) : (
              <div className="ps-model-grid">{checkpoints.map(renderModelCard)}</div>
            )}

            {/* Collapsible underlying components */}
            <div style={{ maxWidth: 1180, margin: "20px auto 0" }}>
              <button
                type="button"
                className="ps-btn ghost sm"
                onClick={() => setShowComponents((v) => !v)}
              >
                {showComponents ? <CaretDown size={13} /> : <CaretRight size={13} />}
                <span>底层公共依赖（VAE / 编码器 / 提示词翻译 LLM：{components.length} 项）</span>
              </button>
              {showComponents && (
                <div className="ps-model-grid" style={{ marginTop: 10 }}>
                  {components.map(renderModelCard)}
                </div>
              )}
            </div>
          </>
        )}

        {subTab === "loras" && (
          <>
            {loading && loras.length === 0 ? (
              <div className="ps-empty-stage" style={{ margin: "40px auto" }}>
                <span className="ps-spinner lg" />
                <div>正在同步 LoRA 列表…</div>
              </div>
            ) : loras.length === 0 ? (
              <div className="ps-empty-stage" style={{ margin: "40px auto" }}>
                <div>暂无 LoRA。可在「云端拉取 / 上传」贴入 Civitai / Hugging Face 链接直接拉进私有 GCS，或拖拽本机私有 `.safetensors` 上传。</div>
                <button type="button" className="ps-btn primary" onClick={() => setSubTab("pull")}>
                  添加 LoRA
                </button>
              </div>
            ) : (
              <div className="ps-model-grid">{loras.map(renderModelCard)}</div>
            )}
          </>
        )}

        {subTab === "pull" && (
          <div style={{ maxWidth: 940, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
            {/* Cloud URL puller */}
            <div className="ps-model-card">
              <div style={{ fontWeight: 600, fontSize: 14 }}>☁ 粘贴 Hugging Face / Civitai 链接云端直拉（0 占用本机硬盘）</div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  type="url"
                  className="ps-input"
                  style={{ flex: 1 }}
                  placeholder="https://civitai.com/models/... 或 https://huggingface.co/.../resolve/main/xxx.safetensors"
                  value={pullUrl}
                  onChange={(e) => setPullUrl(e.target.value)}
                />
                <button type="button" className="ps-btn" disabled={probing || !pullUrl.trim()} onClick={() => void handleProbe()}>
                  <MagnifyingGlass size={14} />
                  <span>{probing ? "解析中…" : "解析链接"}</span>
                </button>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
                <div className="ps-field">
                  <label>展示别名</label>
                  <input
                    className="ps-input"
                    value={pullForm.displayName}
                    onChange={(e) => setPullForm((f) => ({ ...f, displayName: e.target.value }))}
                    placeholder="方便记忆的名称"
                  />
                </div>
                <div className="ps-field">
                  <label>文件名</label>
                  <input
                    className="ps-input"
                    value={pullForm.filename}
                    onChange={(e) => setPullForm((f) => ({ ...f, filename: e.target.value }))}
                    placeholder="model.safetensors"
                  />
                </div>
                <div className="ps-field">
                  <label>类型</label>
                  <select
                    className="ps-select"
                    value={pullForm.kind}
                    onChange={(e) => {
                      const kind = e.target.value as StudioModelKind;
                      const subdir =
                        kind === "lora"
                          ? "loras"
                          : kind === "vae"
                            ? "vae"
                            : kind === "component"
                              ? "text_encoders"
                              : kind === "llm"
                                ? "llm"
                                : pullForm.architecture === "sdxl"
                                  ? "checkpoints"
                                  : "diffusion_models";
                      setPullForm((f) => ({ ...f, kind, subdir }));
                    }}
                  >
                    <option value="checkpoint">底模 (Checkpoint)</option>
                    <option value="lora">LoRA</option>
                    <option value="vae">VAE</option>
                    <option value="component">Text Encoder 编码器</option>
                    <option value="llm">提示词翻译 LLM (GGUF)</option>
                  </select>
                </div>
                <div className="ps-field">
                  <label>架构族（用于防呆过滤 LoRA）</label>
                  <select
                    className="ps-select"
                    value={pullForm.architecture}
                    onChange={(e) => {
                      const arch = e.target.value as StudioArch;
                      setPullForm((f) => ({
                        ...f,
                        architecture: arch,
                        subdir:
                          f.kind === "checkpoint"
                            ? arch === "sdxl"
                              ? "checkpoints"
                              : "diffusion_models"
                            : f.subdir,
                      }));
                    }}
                  >
                    <option value="qwen21">Qwen-Image 2.1</option>
                    <option value="sdxl">SDXL / Pony / Illustrious</option>
                    <option value="flux">FLUX</option>
                    <option value="flux_kontext">FLUX Kontext</option>
                    <option value="chroma">Chroma</option>
                    <option value="llm">提示词 LLM</option>
                  </select>
                </div>
              </div>

              <div className="ps-field">
                <label>触发词（逗号分隔，Civitai 解析时会自动填入）</label>
                <input
                  className="ps-input"
                  value={pullForm.triggerWordsText}
                  onChange={(e) => setPullForm((f) => ({ ...f, triggerWordsText: e.target.value }))}
                  placeholder="可选，如: cinematic lighting, anime style"
                />
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12, color: "var(--ps-secondary)" }} className="ps-tabular">
                  {pullForm.sizeBytes > 0
                    ? `预计体积 ${formatBytes(pullForm.sizeBytes)} · GCS 月费 ≈ US$${((pullForm.sizeBytes / 1024 ** 3) * 0.02).toFixed(2)}`
                    : "同架构底模与 LoRA 拉完即热生效，无需重建 GPU 镜像"}
                </span>
                <button
                  type="button"
                  className="ps-btn primary"
                  disabled={pulling || !pullForm.downloadUrl}
                  onClick={() => void handleStartPull()}
                >
                  <CloudArrowDown size={15} />
                  <span>{pulling ? "提交中…" : "云端直拉进私有 GCS"}</span>
                </button>
              </div>
            </div>

            {/* One-click starter pack */}
            <div className="ps-model-card">
              <div style={{ fontWeight: 600, fontSize: 14 }}>一键补齐常用开源权重与组件</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {RECOMMENDED_PRESETS.map((p) => {
                  const installed = installedFiles.has(`${p.subdir}/${p.filename}`);
                  return (
                    <div
                      key={p.filename}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "8px 10px",
                        borderRadius: 8,
                        background: "var(--ps-pane)",
                        border: "1px solid var(--ps-border)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 500, fontSize: 12.5 }}>{p.label}</div>
                        <div style={{ fontSize: 11.5, color: "var(--ps-muted)" }}>{p.desc}</div>
                      </div>
                      <button
                        type="button"
                        className={`ps-btn sm${installed ? "" : " primary"}`}
                        disabled={installed || pulling}
                        onClick={() =>
                          void triggerPull({
                            downloadUrl: p.url,
                            filename: p.filename,
                            subdir: p.subdir,
                            kind: p.kind,
                            architecture: p.architecture,
                            displayName: p.label,
                            sizeBytes: p.sizeBytes,
                            defaults: p.defaults,
                            triggerWords: p.triggerWords,
                          })
                        }
                      >
                        {installed ? "已安装" : "一键云拉"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Local private file upload */}
            <div className="ps-model-card">
              <div style={{ fontWeight: 600, fontSize: 14 }}>上传本机私有权重（如自训 LoRA `.safetensors`）</div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <select
                  className="ps-select"
                  value={uploadKind}
                  onChange={(e) => setUploadKind(e.target.value as StudioModelKind)}
                >
                  <option value="lora">LoRA</option>
                  <option value="checkpoint">底模</option>
                  <option value="vae">VAE</option>
                </select>
                <select
                  className="ps-select"
                  value={uploadArch}
                  onChange={(e) => setUploadArch(e.target.value as StudioArch)}
                >
                  <option value="qwen21">Qwen-Image 2.1</option>
                  <option value="sdxl">SDXL / Pony / Illustrious</option>
                  <option value="flux">FLUX</option>
                  <option value="chroma">Chroma</option>
                </select>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".safetensors,.gguf,.ckpt,.pt"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleLocalUpload(f);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  className="ps-btn"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <UploadSimple size={14} />
                  <span>{uploading ? "上传中…" : "选择文件上传至 GCS"}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Edit Preset Modal */}
      {editing && (
        <div className="ps-modal-backdrop" onClick={() => setEditing(null)}>
          <div className="ps-modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontWeight: 600, fontSize: 15 }}>编辑模型预设：{editing.filename}</div>
            <div className="ps-field">
              <label>展示别名</label>
              <input className="ps-input" value={editName} onChange={(e) => setEditName(e.target.value)} />
            </div>
            <div className="ps-field">
              <label>架构族</label>
              <select className="ps-select" value={editArch} onChange={(e) => setEditArch(e.target.value as StudioArch)}>
                <option value="qwen21">Qwen-Image 2.1</option>
                <option value="sdxl">SDXL / Pony / Illustrious</option>
                <option value="flux">FLUX</option>
                <option value="flux_kontext">FLUX Kontext</option>
                <option value="chroma">Chroma</option>
                <option value="llm">提示词 LLM</option>
              </select>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {editing.kind === "lora" ? (
                <div className="ps-field">
                  <label>默认 LoRA 权重</label>
                  <input
                    type="number"
                    step="0.05"
                    className="ps-input"
                    value={editWeight}
                    onChange={(e) => setEditWeight(e.target.value)}
                  />
                </div>
              ) : (
                <>
                  <div className="ps-field">
                    <label>默认步数 Steps</label>
                    <input
                      type="number"
                      className="ps-input"
                      value={editSteps}
                      onChange={(e) => setEditSteps(e.target.value)}
                    />
                  </div>
                  <div className="ps-field">
                    <label>默认 CFG</label>
                    <input
                      type="number"
                      step="0.5"
                      className="ps-input"
                      value={editCfg}
                      onChange={(e) => setEditCfg(e.target.value)}
                    />
                  </div>
                </>
              )}
            </div>
            <div className="ps-field">
              <label>触发词（逗号分隔）</label>
              <input className="ps-input" value={editTriggers} onChange={(e) => setEditTriggers(e.target.value)} />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="ps-btn" onClick={() => setEditing(null)}>
                取消
              </button>
              <button type="button" className="ps-btn primary" onClick={() => void saveEdit()}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
