"use client";

import React, { useMemo, useState } from "react";
import { CheckSquare, DownloadSimple, FolderPlus, MagnifyingGlass, Star, Trash } from "@phosphor-icons/react";
import type { MemoryBlobPool, StudioCollection, StudioJob } from "./studio-types";
import { MemoryImg } from "./studio-canvas";

export function StudioGalleryView({
  workspaceId,
  privacyToken,
  pool,
  loading = false,
  collections,
  activeCollectionId,
  jobs,
  onSelectCollection,
  onCreateCollection,
  onOpenInCanvas,
  onOpenLightbox,
  onToggleStar,
  onBatchDelete,
  onBatchMove,
  onExportImage,
}: {
  workspaceId: string;
  privacyToken: string;
  pool: MemoryBlobPool;
  loading?: boolean;
  collections: StudioCollection[];
  activeCollectionId: string;
  jobs: StudioJob[];
  onSelectCollection: (id: string) => void;
  onCreateCollection: (name: string) => Promise<void>;
  onOpenInCanvas: (jobId: string) => void;
  onOpenLightbox: (job: StudioJob) => void;
  onToggleStar: (job: StudioJob) => Promise<void>;
  onBatchDelete: (ids: string[]) => Promise<void>;
  onBatchMove: (ids: string[], collectionId: string) => Promise<void>;
  onExportImage: (job: StudioJob) => Promise<void>;
}) {
  const [starredOnly, setStarredOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);

  const doneJobs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs.filter((j) => {
      if (j.status !== "done" || !j.hasThumb) return false;
      if (activeCollectionId !== "all" && j.collectionId !== activeCollectionId) return false;
      if (starredOnly && !j.starred) return false;
      if (q && !j.prompt.toLowerCase().includes(q) && !j.modelName.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [jobs, activeCollectionId, starredOnly, query]);

  const togglePick = (id: string) => {
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleNewCollection = async () => {
    const name = window.prompt("新建图集名称（如：分镜 Ep01、风格测试）");
    if (name && name.trim()) {
      await onCreateCollection(name.trim());
    }
  };

  return (
    <div className="ps-view">
      <div className="ps-view-header">
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`ps-btn sm${activeCollectionId === "all" ? " active" : ""}`}
            onClick={() => onSelectCollection("all")}
          >
            全部 ({jobs.filter((j) => j.status === "done").length})
          </button>
          {collections.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`ps-btn sm${activeCollectionId === c.id ? " active" : ""}`}
              onClick={() => onSelectCollection(c.id)}
            >
              {c.name} ({c.itemCount})
            </button>
          ))}
          <button type="button" className="ps-btn ghost sm" onClick={() => void handleNewCollection()}>
            <FolderPlus size={14} />
            <span>新建图集</span>
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
            <MagnifyingGlass
              size={13}
              style={{ position: "absolute", left: 8, color: "var(--ps-muted)", pointerEvents: "none" }}
            />
            <input
              className="ps-input"
              style={{ height: 28, paddingLeft: 26, width: 180 }}
              placeholder="搜提示词或模型…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <button
            type="button"
            className={`ps-btn sm${starredOnly ? " active" : ""}`}
            onClick={() => setStarredOnly((v) => !v)}
          >
            <Star size={13} weight={starredOnly ? "fill" : "regular"} />
            <span>仅收藏</span>
          </button>

          <button
            type="button"
            className={`ps-btn sm${selecting ? " active" : ""}`}
            onClick={() => {
              setSelecting((v) => !v);
              setPicked([]);
            }}
          >
            <CheckSquare size={13} />
            <span>{selecting ? `退出批量 (${picked.length})` : "批量管理"}</span>
          </button>

          {selecting && picked.length > 0 && (
            <>
              <select
                className="ps-select"
                style={{ height: 26, fontSize: 12 }}
                value=""
                onChange={(e) => {
                  if (!e.target.value) return;
                  void onBatchMove(picked, e.target.value).then(() => {
                    setPicked([]);
                    setSelecting(false);
                  });
                }}
              >
                <option value="">移入图集…</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="ps-btn sm danger"
                onClick={() => {
                  if (window.confirm(`彻底删除已选中的 ${picked.length} 张作品？`)) {
                    void onBatchDelete(picked).then(() => {
                      setPicked([]);
                      setSelecting(false);
                    });
                  }
                }}
              >
                <Trash size={13} />
                <span>删除 ({picked.length})</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="ps-view-scroll">
        {loading && doneJobs.length === 0 ? (
          <div className="ps-empty-stage" style={{ margin: "48px auto" }}>
            <span className="ps-spinner lg" />
            <div>正在加载画廊作品…</div>
          </div>
        ) : doneJobs.length === 0 ? (
          <div className="ps-empty-stage" style={{ margin: "48px auto" }}>
            <div>该筛选下暂无成品图。</div>
          </div>
        ) : (
          <div className="ps-gallery-grid">
            {doneJobs.map((j) => {
              const isPicked = picked.includes(j.id);
              return (
                <div
                  key={j.id}
                  className={`ps-gallery-card ps-reveal-hover${isPicked ? " picked" : ""}`}
                  onClick={() => {
                    if (selecting) togglePick(j.id);
                    else onOpenLightbox(j);
                  }}
                >
                  <div className="ps-gallery-media">
                    <MemoryImg
                      pool={pool}
                      workspaceId={workspaceId}
                      privacyToken={privacyToken}
                      kind="thumb"
                      idOrName={j.id}
                      alt={j.prompt.slice(0, 40)}
                    />
                    {j.starred && (
                      <span className="ps-thumb-star">
                        <Star size={11} weight="fill" />
                      </span>
                    )}
                  </div>
                  <div className="ps-gallery-meta" onClick={(e) => e.stopPropagation()}>
                    <div className="ps-line-clamp">{j.prompt}</div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 4 }}>
                      <span style={{ fontSize: 11, color: "var(--ps-muted)" }}>{j.modelName}</span>
                      <div style={{ display: "flex", gap: 3 }}>
                        <button
                          type="button"
                          className="ps-btn ghost icon-only sm"
                          onClick={() => onOpenInCanvas(j.id)}
                          title="在画布中打开/续画"
                        >
                          画布
                        </button>
                        <button
                          type="button"
                          className="ps-btn ghost icon-only sm"
                          onClick={() => void onToggleStar(j)}
                          title="收藏"
                        >
                          <Star size={13} weight={j.starred ? "fill" : "regular"} />
                        </button>
                        <button
                          type="button"
                          className="ps-btn ghost icon-only sm"
                          onClick={() => void onExportImage(j)}
                          title="导出原图"
                        >
                          <DownloadSimple size={13} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
