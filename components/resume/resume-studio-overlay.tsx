"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "@/app/resume-studio.css";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowsOutSimple,
  Broom,
  CaretDown,
  Check,
  Copy,
  DotsSixVertical,
  DotsThree,
  DownloadSimple,
  FileCode,
  FilePlus,
  FolderOpen,
  FrameCorners,
  Layout,
  MagicWand,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Moon,
  Palette,
  Plus,
  Rows,
  Stack,
  Sun,
  TextAlignJustify,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import {
  A4_HEIGHT_PX,
  A4_WIDTH_PX,
  buildAtomicBlocks,
  buildCompressionSteps,
  buildExpansionSteps,
  cloneDoc,
  createBlankResume,
  createSampleResume,
  DEFAULT_STYLE,
  FONT_OPTIONS,
  getStyleCssVars,
  TEMPLATE_OPTIONS,
  THEME_COLORS,
  uid,
  type AtomicBlock,
  type ExtraField,
  type LayoutMetrics,
  type Profile,
  type ResumeDocument,
  type ResumeSection,
  type SectionType,
  type StyleConfig,
  type TemplateId,
  type TimelineItem,
} from "@/lib/resume-studio-core";
import {
  downloadTextFile,
  loadLocalActiveId,
  loadLocalResumes,
  normalizeResume,
  parseImportedBackup,
  resumeToMarkdownArchive,
  saveLocalResumes,
  wipeLocalResumeStorage,
} from "@/lib/resume-studio-storage";
import { api } from "@/components/ui";
import { RenderAtomicBlock, SingleColumnPage, TwoColumnSheet } from "./resume-sheet";
import { ResumeEditor } from "./resume-editor";

type PopoverKey =
  | null
  | "resumes"
  | "font"
  | "size"
  | "lineHeight"
  | "spacing"
  | "margin"
  | "color"
  | "template"
  | "modules"
  | "more";

const MAX_HISTORY = 50;

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function packPages(
  blocks: AtomicBlock[],
  heights: number[],
  usableHeight: number,
): { pages: AtomicBlock[][]; totalContinuousHeight: number } {
  if (blocks.length === 0) return { pages: [[]], totalContinuousHeight: 0 };

  let totalContinuousHeight = 0;
  blocks.forEach((b, i) => {
    totalContinuousHeight += (i === 0 ? 0 : b.spacingTop) + (heights[i] || 0);
  });

  const pages: AtomicBlock[][] = [];
  let current: AtomicBlock[] = [];
  let curH = 0;

  blocks.forEach((b, i) => {
    const h = heights[i] || 0;
    const pad = current.length === 0 ? 0 : b.spacingTop;
    if (current.length > 0 && curH + pad + h > usableHeight + 0.5) {
      pages.push(current);
      current = [b];
      curH = h;
    } else {
      current.push(b);
      curH += pad + h;
    }
  });

  if (current.length > 0) pages.push(current);
  return { pages, totalContinuousHeight };
}

type VaultPayload = {
  resumes?: ResumeDocument[];
  activeId?: string;
};

export function ResumeStudioOverlay({
  workspaceId,
  privacyToken,
  onClose,
  onSessionExpired,
}: {
  workspaceId: string;
  privacyToken: string;
  onClose: () => void;
  onSessionExpired?: () => void;
}) {
  const initialDoc = useMemo(() => createSampleResume(), []);

  const [resumes, setResumes] = useState<ResumeDocument[]>([initialDoc]);
  const [activeId, setActiveId] = useState<string>(initialDoc.id);
  const [syncState, setSyncState] = useState<"loading" | "idle" | "saving" | "synced" | "error">("loading");
  const [lastSyncedAt, setLastSyncedAt] = useState<number>(0);

  const [past, setPast] = useState<ResumeDocument[]>([]);
  const [future, setFuture] = useState<ResumeDocument[]>([]);

  const [expandedItemId, setExpandedItemId] = useState<string | null>("work_1");
  const [profileCollapsed, setProfileCollapsed] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [highlightTarget, setHighlightTarget] = useState<{
    sectionId: string;
    itemId?: string;
    nonce: number;
  } | null>(null);

  const [uiTheme, setUiTheme] = useState<"dark" | "light">("dark");
  const [leftPct, setLeftPct] = useState(43);
  const [mobileTab, setMobileTab] = useState<"edit" | "preview">("edit");
  const [openPop, setOpenPop] = useState<PopoverKey>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(initialDoc.title);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [newModName, setNewModName] = useState("");
  const [newModType, setNewModType] = useState<SectionType>("timeline");
  const [dragModId, setDragModId] = useState<string | null>(null);
  const [orphanGuardOpen, setOrphanGuardOpen] = useState(false);
  const [toast, setToast] = useState<{ id: number; message: string; canUndo?: boolean } | null>(null);

  // Preview & pagination state
  const [fitMode, setFitMode] = useState<"auto" | "manual">("auto");
  const [manualScale, setManualScale] = useState(0.85);
  const [autoScale, setAutoScale] = useState(0.85);
  const [pages, setPages] = useState<AtomicBlock[][]>([[]]);
  const [fontReadyTick, setFontReadyTick] = useState(0);
  const [layoutMetrics, setLayoutMetrics] = useState<LayoutMetrics>({
    pageCount: 1,
    fillRatio: 0.8,
    overflowLines: 0,
    totalContentHeight: 850,
    usablePageHeight: 1059,
  });

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<{ resumes: ResumeDocument[]; activeId: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const resume = useMemo(
    () => resumes.find((r) => r.id === activeId) || resumes[0],
    [resumes, activeId],
  );
  const isTwoCol = resume.style.template === "two-column";
  const blocks = useMemo(() => buildAtomicBlocks(resume), [resume]);

  const showToast = useCallback((message: string, canUndo = false) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    const id = Date.now();
    setToast({ id, message, canUndo });
    toastTimerRef.current = setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, 4500);
  }, []);

  const pushToCloud = useCallback(
    async (nextResumes: ResumeDocument[], nextActiveId: string) => {
      pendingSaveRef.current = null;
      setSyncState("saving");
      try {
        const res = await api<{ ok: true; revision: number; updatedAt: number }>(
          "/api/privacy/vault",
          {
            workspaceId,
            capability: "resume",
            payload: { resumes: nextResumes, activeId: nextActiveId },
          },
          { "X-Privacy-Token": privacyToken },
        );
        setLastSyncedAt(res.updatedAt || Date.now());
        setSyncState("synced");
        void saveLocalResumes(nextResumes, nextActiveId);
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 403 && onSessionExpired) {
          onSessionExpired();
          return;
        }
        setSyncState("error");
        void saveLocalResumes(nextResumes, nextActiveId);
        showToast("云端同步失败，已暂存本机，可点击状态重试");
      }
    },
    [workspaceId, privacyToken, onSessionExpired, showToast],
  );

  const scheduleSave = useCallback(
    (nextResumes: ResumeDocument[], nextActiveId: string) => {
      pendingSaveRef.current = { resumes: nextResumes, activeId: nextActiveId };
      setSyncState("saving");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        void pushToCloud(nextResumes, nextActiveId);
      }, 500);
    },
    [pushToCloud],
  );

  const handleCloseSafely = useCallback(() => {
    if (pendingSaveRef.current) {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      const pending = pendingSaveRef.current;
      pendingSaveRef.current = null;
      void api(
        "/api/privacy/vault",
        { workspaceId, capability: "resume", payload: pending },
        { "X-Privacy-Token": privacyToken },
      ).catch(() => {});
      void saveLocalResumes(pending.resumes, pending.activeId);
    }
    onClose();
  }, [workspaceId, privacyToken, onClose]);

  const pullFromCloud = useCallback(
    async (allowLocalMigration: boolean, silent = true) => {
      setSyncState("loading");
      try {
        const qs = new URLSearchParams({ workspaceId, capability: "resume" }).toString();
        const remote = await api<{
          exists: boolean;
          payload: VaultPayload | null;
          revision: number;
          updatedAt: number;
        }>(`/api/privacy/vault?${qs}`, undefined, { "X-Privacy-Token": privacyToken });

        if (remote.exists && Array.isArray(remote.payload?.resumes) && remote.payload.resumes.length > 0) {
          const normalized = remote.payload.resumes.map((r) => normalizeResume(r));
          const target =
            normalized.find((r) => r.id === remote.payload?.activeId) || normalized[0];
          const firstItem =
            target.sections.find((s) => s.type === "timeline" && s.items?.length)?.items?.[0]?.id ?? null;
          setResumes(normalized);
          setActiveId(target.id);
          setTitleDraft(target.title);
          setExpandedItemId(firstItem);
          setLastSyncedAt(remote.updatedAt || target.updatedAt);
          setSyncState("synced");
          if (!silent) showToast("已拉取最新云端简历");
          return;
        }

        if (allowLocalMigration) {
          const localLoaded = await loadLocalResumes();
          if (localLoaded.length > 0) {
            const savedActive = loadLocalActiveId();
            const target = localLoaded.find((r) => r.id === savedActive) || localLoaded[0];
            const firstItem =
              target.sections.find((s) => s.type === "timeline" && s.items?.length)?.items?.[0]?.id ?? null;
            setResumes(localLoaded);
            setActiveId(target.id);
            setTitleDraft(target.title);
            setExpandedItemId(firstItem);
            void pushToCloud(localLoaded, target.id);
            showToast("已将本机草稿自动同步至你的服务器");
            return;
          }
        }

        setSyncState("idle");
        if (!silent) showToast("云端暂无保存的简历，修改后将自动同步");
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 403 && onSessionExpired) {
          onSessionExpired();
          return;
        }
        setSyncState("error");
        if (!silent) showToast("拉取云端数据失败，请检查网络连接");
      }
    },
    [workspaceId, privacyToken, onSessionExpired, pushToCloud, showToast],
  );

  // 1. Load encrypted resume data from owner's private server on open
  useEffect(() => {
    void pullFromCloud(true, true);
  }, [pullFromCloud]);

  // 2. Mount isolated print lifecycle (body.rs-active + dynamic @page margin:0) ONLY while open!
  useEffect(() => {
    document.body.classList.add("rs-active");
    const styleEl = document.createElement("style");
    styleEl.id = "rs-print-page-style";
    styleEl.textContent = "@page { size: A4 portrait; margin: 0 !important; }";
    document.head.appendChild(styleEl);

    return () => {
      document.body.classList.remove("rs-active");
      styleEl.remove();
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Sync titleDraft on resume switch
  useEffect(() => {
    setTitleDraft(resume.title);
  }, [resume.id, resume.title]);

  // Web font ready tick
  useEffect(() => {
    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => setFontReadyTick((t) => t + 1));
    }
  }, []);

  // Close popovers on outside click / Escape
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setOpenPop(null);
        setConfirmDeleteId(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  // Resizable split drag
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingSplitRef.current || !splitRef.current) return;
      const rect = splitRef.current.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setLeftPct(Math.min(62, Math.max(28, pct)));
    };
    const onUp = () => {
      if (draggingSplitRef.current) {
        draggingSplitRef.current = false;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  // Track preview viewport width for auto-fit scale
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const avail = el.clientWidth - 48;
      if (avail > 0) {
        setAutoScale(Number(Math.min(1.08, Math.max(0.42, avail / A4_WIDTH_PX)).toFixed(3)));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const mutateActive = useCallback(
    (updater: (doc: ResumeDocument) => ResumeDocument, recordHistory = true) => {
      setResumes((prev) => {
        const cur = prev.find((r) => r.id === activeId) || prev[0];
        if (!cur) return prev;
        if (recordHistory) {
          setPast((p) => [...p, cloneDoc(cur)].slice(-MAX_HISTORY));
          setFuture([]);
        }
        const updated = { ...updater(cloneDoc(cur)), updatedAt: Date.now() };
        const next = prev.map((r) => (r.id === cur.id ? updated : r));
        scheduleSave(next, cur.id);
        return next;
      });
    },
    [activeId, scheduleSave],
  );

  const undo = useCallback(() => {
    setPast((p) => {
      if (p.length === 0) return p;
      const prevDoc = p[p.length - 1];
      setResumes((curList) => {
        const curDoc = curList.find((r) => r.id === activeId);
        if (curDoc) setFuture((f) => [cloneDoc(curDoc), ...f].slice(0, MAX_HISTORY));
        const next = curList.map((r) => (r.id === activeId ? prevDoc : r));
        scheduleSave(next, activeId);
        return next;
      });
      setToast(null);
      return p.slice(0, -1);
    });
  }, [activeId, scheduleSave]);

  const redo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f;
      const nextDoc = f[0];
      setResumes((curList) => {
        const curDoc = curList.find((r) => r.id === activeId);
        if (curDoc) setPast((p) => [...p, cloneDoc(curDoc)].slice(-MAX_HISTORY));
        const next = curList.map((r) => (r.id === activeId ? nextDoc : r));
        scheduleSave(next, activeId);
        return next;
      });
      return f.slice(1);
    });
  }, [activeId, scheduleSave]);

  const executePrint = useCallback(() => {
    const prevTitle = document.title;
    document.title = resume.title.trim() || "我的简历";
    const restoreTitle = () => {
      document.title = prevTitle;
      window.removeEventListener("afterprint", restoreTitle);
    };
    window.addEventListener("afterprint", restoreTitle);
    window.print();
    setTimeout(restoreTitle, 1000);
  }, [resume.title]);

  const handleDownloadPdf = useCallback(() => {
    if (
      layoutMetrics.pageCount > 1 &&
      layoutMetrics.overflowLines > 0 &&
      layoutMetrics.overflowLines <= 6
    ) {
      setOrphanGuardOpen(true);
      return;
    }
    executePrint();
  }, [layoutMetrics, executePrint]);

  // Overlay keyboard shortcuts: Esc closes popovers/modal; Cmd/Ctrl+Z undo/redo; Cmd/Ctrl+P print PDF
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isText =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);

      if (e.key === "Escape") {
        if (orphanGuardOpen) {
          setOrphanGuardOpen(false);
          e.preventDefault();
          return;
        }
        if (openPop) {
          setOpenPop(null);
          setConfirmDeleteId(null);
          e.preventDefault();
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        e.stopPropagation();
        handleDownloadPdf();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !isText) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openPop, orphanGuardOpen, undo, redo, handleDownloadPdf]);

  // Measure & paginate A4 blocks
  const runMeasureAndPaginate = useCallback(() => {
    const host = measureRef.current;
    if (!host) return;
    const usableHeight = A4_HEIGHT_PX - resume.style.marginY * 2;

    if (isTwoCol) {
      const h = host.getBoundingClientRect().height;
      const fillRatio = usableHeight > 0 ? h / usableHeight : 1;
      const overflowPx = Math.max(0, h - usableHeight);
      const linePx = Math.max(14, resume.style.fontSize * resume.style.lineHeight);
      setLayoutMetrics({
        pageCount: overflowPx > 2 ? Math.ceil(h / usableHeight) : 1,
        fillRatio,
        overflowLines: overflowPx > 2 ? Math.ceil(overflowPx / linePx) : 0,
        totalContentHeight: h,
        usablePageHeight: usableHeight,
      });
      return;
    }

    const nodes = host.querySelectorAll<HTMLElement>("[data-rs-measure]");
    const heights: number[] = [];
    nodes.forEach((n) => heights.push(n.getBoundingClientRect().height));

    const { pages: packed, totalContinuousHeight } = packPages(blocks, heights, usableHeight);
    setPages(packed);

    const fillRatio = usableHeight > 0 ? totalContinuousHeight / usableHeight : 1;
    const overflowPx = Math.max(0, totalContinuousHeight - usableHeight);
    const linePx = Math.max(14, resume.style.fontSize * resume.style.lineHeight);
    setLayoutMetrics({
      pageCount: packed.length,
      fillRatio,
      overflowLines: packed.length > 1 ? Math.max(1, Math.ceil(overflowPx / linePx)) : 0,
      totalContentHeight: totalContinuousHeight,
      usablePageHeight: usableHeight,
    });
  }, [blocks, isTwoCol, resume.style.fontSize, resume.style.lineHeight, resume.style.marginY]);

  useLayoutEffect(() => {
    runMeasureAndPaginate();
  }, [runMeasureAndPaginate, resume.style, fontReadyTick]);

  // Smart 1-Page synchronous CSS-var solver
  const runSmartOnePage = useCallback(() => {
    const host = measureRef.current;
    if (!host) return;
    const baseStyle = resume.style;

    const measureCandidate = (cand: StyleConfig): { totalH: number; usableH: number } => {
      host.style.setProperty("--r-font-size", `${cand.fontSize}px`);
      host.style.setProperty("--r-line-height", `${cand.lineHeight}`);
      host.style.setProperty("--r-margin-x", `${cand.marginX}px`);
      host.style.setProperty("--r-section-gap", `${cand.sectionGap}px`);
      host.style.setProperty("--r-item-gap", `${cand.itemGap}px`);

      const usableH = A4_HEIGHT_PX - cand.marginY * 2;
      if (isTwoCol) return { totalH: host.getBoundingClientRect().height, usableH };

      const nodes = host.querySelectorAll<HTMLElement>("[data-rs-measure]");
      let total = 0;
      blocks.forEach((b, i) => {
        const h = nodes[i]?.getBoundingClientRect().height || 0;
        let gap = 0;
        if (i > 0) {
          if (b.kind === "section-timeline-first" || b.kind === "section-bullets-first") {
            gap = cand.sectionGap;
          } else if (b.kind === "timeline-item-head") {
            const wasTight = b.spacingTop < baseStyle.itemGap;
            gap = wasTight ? Math.max(4, Math.round(cand.itemGap * 0.65)) : cand.itemGap;
          } else if (b.kind === "md-block") {
            gap = 2.5;
          }
        }
        total += gap + h;
      });
      return { totalH: total, usableH };
    };

    const restoreHost = () => {
      Object.entries(getStyleCssVars(baseStyle)).forEach(([k, v]) => host.style.setProperty(k, v));
    };

    const cur = measureCandidate(baseStyle);
    const ratio = cur.totalH / cur.usableH;

    if (ratio > 1.001) {
      const steps = buildCompressionSteps(baseStyle);
      let fitted: StyleConfig | null = null;
      let lastCand = baseStyle;
      let lastOverflow = 1;

      for (const cand of steps) {
        const { totalH, usableH } = measureCandidate(cand);
        lastCand = cand;
        if (totalH <= usableH - 2) {
          fitted = cand;
          break;
        }
        const linePx = Math.max(14, cand.fontSize * cand.lineHeight);
        lastOverflow = Math.max(1, Math.ceil((totalH - usableH) / linePx));
      }
      restoreHost();
      if (fitted) {
        mutateActive((doc) => ({ ...doc, style: fitted! }));
        showToast("已自动微调间距并精准压进一页", true);
      } else {
        mutateActive((doc) => ({ ...doc, style: lastCand }));
        showToast(`已压缩至可读底线（仍超约 ${lastOverflow} 行），建议精简或隐藏次要经历`, true);
      }
    } else if (ratio < 0.78) {
      const steps = buildExpansionSteps(baseStyle);
      let best = baseStyle;
      for (const cand of steps) {
        const { totalH, usableH } = measureCandidate(cand);
        if (totalH / usableH <= 0.94) best = cand;
        else break;
      }
      restoreHost();
      if (best !== baseStyle) {
        mutateActive((doc) => ({ ...doc, style: best }));
        showToast("已适度舒展间距，让一页版面更饱满", true);
      } else {
        showToast("当前版面已处于舒适一页范围");
      }
    } else {
      restoreHost();
      showToast(`当前已是理想一页（饱满度 ${Math.round(ratio * 100)}%）`);
    }
  }, [blocks, isTwoCol, mutateActive, resume.style, showToast]);

  // CRUD helpers passed to Editor
  const updateStyle = (patch: Partial<StyleConfig>, recordHistory = true) =>
    mutateActive((doc) => ({ ...doc, style: { ...doc.style, ...patch } }), recordHistory);

  const updateProfile = (patch: Partial<Profile>) =>
    mutateActive((doc) => ({ ...doc, profile: { ...doc.profile, ...patch } }));

  const addExtraField = () =>
    mutateActive((doc) => ({
      ...doc,
      profile: { ...doc.profile, extras: [...doc.profile.extras, { id: uid("ext"), label: "", value: "" }] },
    }));

  const updateExtraField = (id: string, patch: Partial<ExtraField>) =>
    mutateActive((doc) => ({
      ...doc,
      profile: {
        ...doc.profile,
        extras: doc.profile.extras.map((e) => (e.id === id ? { ...e, ...patch } : e)),
      },
    }));

  const removeExtraField = (id: string) =>
    mutateActive((doc) => ({
      ...doc,
      profile: { ...doc.profile, extras: doc.profile.extras.filter((e) => e.id !== id) },
    }));

  const addSection = (title: string, type: SectionType) => {
    const newSecId = uid("sec");
    const firstItemId = uid("item");
    const sec: ResumeSection =
      type === "timeline"
        ? {
            id: newSecId,
            title,
            visible: true,
            type: "timeline",
            fieldLabels: {
              org: "名称 / 组织",
              role: "角色 / 副标题",
              date: "起止时间",
              location: "城市 / 补充",
              addBtn: `添加一段${title}`,
            },
            items: [{ id: firstItemId, visible: true, org: "", role: "", date: "", location: "", content: "- " }],
          }
        : { id: newSecId, title, visible: true, type: "bullets", content: "- " };

    mutateActive((doc) => ({ ...doc, sections: [...doc.sections, sec] }));
    if (type === "timeline") setExpandedItemId(firstItemId);
    setHighlightTarget({ sectionId: newSecId, itemId: type === "timeline" ? firstItemId : undefined, nonce: Date.now() });
    showToast(`已添加「${title}」模块`);
  };

  const updateSection = (sectionId: string, patch: Partial<ResumeSection>) =>
    mutateActive((doc) => ({
      ...doc,
      sections: doc.sections.map((s) => (s.id === sectionId ? { ...s, ...patch } : s)),
    }));

  const deleteSection = (sectionId: string) => {
    const target = resume.sections.find((s) => s.id === sectionId);
    mutateActive((doc) => ({ ...doc, sections: doc.sections.filter((s) => s.id !== sectionId) }));
    if (target) showToast(`已删除「${target.title}」模块`, true);
  };

  const toggleSectionVisibility = (sectionId: string) =>
    mutateActive((doc) => ({
      ...doc,
      sections: doc.sections.map((s) => (s.id === sectionId ? { ...s, visible: !s.visible } : s)),
    }));

  const reorderSections = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    mutateActive((doc) => {
      const a = doc.sections.findIndex((s) => s.id === fromId);
      const b = doc.sections.findIndex((s) => s.id === toId);
      if (a === -1 || b === -1) return doc;
      const copy = [...doc.sections];
      const [moved] = copy.splice(a, 1);
      copy.splice(b, 0, moved);
      return { ...doc, sections: copy };
    });
  };

  const addTimelineItem = (sectionId: string) => {
    const newId = uid("item");
    mutateActive((doc) => ({
      ...doc,
      sections: doc.sections.map((sec) =>
        sec.id === sectionId && sec.type === "timeline"
          ? {
              ...sec,
              items: [
                ...(sec.items || []),
                { id: newId, visible: true, org: "", role: "", date: "", location: "", content: "" },
              ],
            }
          : sec,
      ),
    }));
    setExpandedItemId(newId);
    setCollapsedSections((prev) => ({ ...prev, [sectionId]: false }));
    return newId;
  };

  const updateTimelineItem = (sectionId: string, itemId: string, patch: Partial<TimelineItem>) =>
    mutateActive((doc) => ({
      ...doc,
      sections: doc.sections.map((sec) =>
        sec.id === sectionId && sec.items
          ? { ...sec, items: sec.items.map((it) => (it.id === itemId ? { ...it, ...patch } : it)) }
          : sec,
      ),
    }));

  const deleteTimelineItem = (sectionId: string, itemId: string) => {
    const sec = resume.sections.find((s) => s.id === sectionId);
    const target = sec?.items?.find((it) => it.id === itemId);
    mutateActive((doc) => ({
      ...doc,
      sections: doc.sections.map((s) =>
        s.id === sectionId && s.items ? { ...s, items: s.items.filter((it) => it.id !== itemId) } : s,
      ),
    }));
    if (expandedItemId === itemId) setExpandedItemId(null);
    showToast(`已删除「${target?.org || "未命名经历"}」`, true);
  };

  const toggleTimelineItemVisibility = (sectionId: string, itemId: string) =>
    mutateActive((doc) => ({
      ...doc,
      sections: doc.sections.map((sec) =>
        sec.id === sectionId && sec.items
          ? { ...sec, items: sec.items.map((it) => (it.id === itemId ? { ...it, visible: !it.visible } : it)) }
          : sec,
      ),
    }));

  const reorderTimelineItems = (sectionId: string, fromId: string, toId: string) => {
    if (fromId === toId) return;
    mutateActive((doc) => ({
      ...doc,
      sections: doc.sections.map((sec) => {
        if (sec.id !== sectionId || !sec.items) return sec;
        const a = sec.items.findIndex((i) => i.id === fromId);
        const b = sec.items.findIndex((i) => i.id === toId);
        if (a === -1 || b === -1) return sec;
        const copy = [...sec.items];
        const [moved] = copy.splice(a, 1);
        copy.splice(b, 0, moved);
        return { ...sec, items: copy };
      }),
    }));
  };

  const focusFromPreview = useCallback((sectionId: string, itemId?: string) => {
    if (sectionId === "__profile__") {
      setProfileCollapsed(false);
      setHighlightTarget({ sectionId, nonce: Date.now() });
      return;
    }
    setCollapsedSections((prev) => ({ ...prev, [sectionId]: false }));
    if (itemId) setExpandedItemId(itemId);
    setHighlightTarget({ sectionId, itemId, nonce: Date.now() });
  }, []);

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = parseImportedBackup(await file.text());
      if (parsed) {
        const next = [parsed, ...resumes];
        setResumes(next);
        setActiveId(parsed.id);
        setPast([]);
        setFuture([]);
        setExpandedItemId(null);
        scheduleSave(next, parsed.id);
        showToast(`已导入「${parsed.title}」`);
        setOpenPop(null);
      } else {
        showToast("文件格式不正确，请选择本工具导出的 JSON 备份");
      }
    } catch {
      showToast("读取备份文件失败");
    } finally {
      e.target.value = "";
    }
  };

  const handleWipeAllData = async () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    try {
      await api<{ ok: true }>(
        "/api/privacy/vault/clear",
        { workspaceId, capability: "resume" },
        { "X-Privacy-Token": privacyToken },
      );
    } catch {
      // still clear local cache
    }
    await wipeLocalResumeStorage();
    const fresh = createSampleResume();
    setResumes([fresh]);
    setActiveId(fresh.id);
    setPast([]);
    setFuture([]);
    setExpandedItemId("work_1");
    setLastSyncedAt(0);
    setSyncState("idle");
    setOpenPop(null);
    showToast("已彻底清除服务器与本机简历数据");
  };

  const togglePop = (key: PopoverKey) => {
    setOpenPop((prev) => (prev === key ? null : key));
    setConfirmDeleteId(null);
  };

  const { style } = resume;
  const scale = fitMode === "auto" ? autoScale : manualScale;
  const fillPct = Math.round(layoutMetrics.fillRatio * 100);
  const isOverflow = layoutMetrics.pageCount > 1;
  const currentFontLabel =
    FONT_OPTIONS.find((f) => f.value === style.fontFamily)?.label.split(" ")[0] || "微软雅黑";
  const measureVars = getStyleCssVars(style) as React.CSSProperties;

  return (
    <>
      <div className={`rs-root ${uiTheme === "light" ? "rs-light" : ""}`} role="dialog" aria-label="简历排版工作台">
        {/* Top Toolbar */}
        <header ref={toolbarRef} className="rs-topbar">
          {/* Left Group */}
          <div className="rs-topbar-group">
            <button
              type="button"
              className="rs-btn"
              onClick={handleCloseSafely}
              title="返回 Flowplan"
            >
              <ArrowLeft size={15} />
              <span className="rs-hide-md">返回</span>
            </button>

            <div className="rs-divider-v" />

            {/* Resume List Switcher */}
            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn ${openPop === "resumes" ? "rs-active" : ""}`}
                onClick={() => togglePop("resumes")}
              >
                <FolderOpen size={15} color="#fb923c" />
                <span className="rs-hide-lg">我的简历</span>
                <CaretDown size={11} />
              </button>

              {openPop === "resumes" && (
                <div className="rs-popover rs-pop-left" style={{ width: 280, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>本机简历 ({resumes.length})</span>
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        className="rs-btn"
                        style={{ height: 24, padding: "0 8px", background: "#2563eb", color: "#fff", fontSize: 11 }}
                        onClick={() => {
                          const doc = createBlankResume();
                          const next = [doc, ...resumes];
                          setResumes(next);
                          setActiveId(doc.id);
                          setPast([]);
                          setFuture([]);
                          setExpandedItemId(doc.sections[1]?.items?.[0]?.id ?? null);
                          scheduleSave(next, doc.id);
                          setOpenPop(null);
                          showToast("已新建空白简历");
                        }}
                      >
                        <FilePlus size={12} /> 新建
                      </button>
                      <button
                        type="button"
                        className="rs-preset-btn"
                        style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
                        onClick={() => {
                          const copy: ResumeDocument = {
                            ...cloneDoc(resume),
                            id: uid("res"),
                            title: `${resume.title} - 副本`,
                            updatedAt: Date.now(),
                          };
                          const next = [copy, ...resumes];
                          setResumes(next);
                          setActiveId(copy.id);
                          setPast([]);
                          setFuture([]);
                          scheduleSave(next, copy.id);
                          setOpenPop(null);
                          showToast(`已派生「${copy.title}」`);
                        }}
                      >
                        <Copy size={12} /> 派生
                      </button>
                    </div>
                  </div>

                  <div style={{ maxHeight: 220, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
                    {resumes.map((r) => {
                      const isCur = r.id === resume.id;
                      return (
                        <div
                          key={r.id}
                          onClick={() => {
                            setActiveId(r.id);
                            setPast([]);
                            setFuture([]);
                            setOpenPop(null);
                          }}
                          className={`rs-menu-item ${isCur ? "rs-selected" : ""}`}
                          style={{ padding: "6px 8px" }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                              {isCur && <Check size={12} />}
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {r.title}
                              </span>
                            </div>
                            <div style={{ fontSize: 10, color: "var(--rs-text-dim)", marginTop: 2 }}>
                              更新于 {formatTime(r.updatedAt)}
                            </div>
                          </div>

                          {resumes.length > 1 && (
                            <div onClick={(e) => e.stopPropagation()}>
                              {confirmDeleteId === r.id ? (
                                <button
                                  type="button"
                                  className="rs-btn"
                                  style={{ height: 22, padding: "0 6px", background: "#dc2626", color: "#fff", fontSize: 10 }}
                                  onClick={() => {
                                    const next = resumes.filter((x) => x.id !== r.id);
                                    const nextAct = activeId === r.id ? next[0].id : activeId;
                                    setResumes(next);
                                    setActiveId(nextAct);
                                    scheduleSave(next, nextAct);
                                    setConfirmDeleteId(null);
                                    showToast(`已删除「${r.title}」`);
                                  }}
                                >
                                  确认
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="rs-icon-act rs-act-danger"
                                  onClick={() => setConfirmDeleteId(r.id)}
                                  title="删除"
                                >
                                  <Trash size={13} />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {editingTitle ? (
              <input
                type="text"
                autoFocus
                className="rs-title-input"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => {
                  const clean = titleDraft.trim() || "未命名简历";
                  mutateActive((doc) => ({ ...doc, title: clean }), false);
                  setEditingTitle(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const clean = titleDraft.trim() || "未命名简历";
                    mutateActive((doc) => ({ ...doc, title: clean }), false);
                    setEditingTitle(false);
                  }
                  if (e.key === "Escape") {
                    setTitleDraft(resume.title);
                    setEditingTitle(false);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="rs-btn rs-title-btn"
                onClick={() => setEditingTitle(true)}
                title="点击重命名简历（导出 PDF 时作为文件名）"
              >
                {resume.title}
              </button>
            )}

            <button
              type="button"
              className="rs-saved-tag rs-hide-lg"
              style={{
                border: 0,
                background: "transparent",
                cursor: "pointer",
                padding: "2px 4px",
                color:
                  syncState === "error"
                    ? "#f87171"
                    : syncState === "synced"
                      ? "#34d399"
                      : undefined,
              }}
              onClick={() => {
                if (syncState === "error") {
                  void pushToCloud(resumes, activeId);
                } else {
                  void pullFromCloud(false, false);
                }
              }}
              title={
                syncState === "error"
                  ? "点击重试同步到服务器"
                  : "已开启加密在线同步，点击从服务器刷新最新版本"
              }
            >
              {syncState === "loading"
                ? "拉取云端…"
                : syncState === "saving"
                  ? "同步中…"
                  : syncState === "synced"
                    ? `已同步 ${formatTime(lastSyncedAt || resume.updatedAt)}`
                    : syncState === "error"
                      ? "同步失败 · 点此重试"
                      : "未修改"}
            </button>

            <button
              type="button"
              className="rs-btn rs-btn-icon rs-hide-md"
              disabled={past.length === 0}
              onClick={undo}
              title="撤销 (Cmd/Ctrl + Z)"
            >
              <ArrowCounterClockwise size={14} />
            </button>
            <button
              type="button"
              className="rs-btn rs-btn-icon rs-hide-md"
              disabled={future.length === 0}
              onClick={redo}
              title="重做 (Cmd/Ctrl + Shift + Z)"
            >
              <ArrowClockwise size={14} />
            </button>
          </div>

          {/* Center Formatting Group */}
          <div className="rs-topbar-center">
            <button
              type="button"
              className={`rs-btn rs-btn-smart ${isOverflow ? "rs-overflow" : ""}`}
              onClick={runSmartOnePage}
              title="一键自动微调间距压进一页"
            >
              <MagicWand size={14} />
              <span className="rs-hide-md">智能一页</span>
              <span className="rs-pill-badge">
                {isOverflow ? `超${layoutMetrics.overflowLines}行` : `${fillPct}%`}
              </span>
            </button>

            <div className="rs-divider-v rs-hide-lg" />

            {/* Font */}
            <div className="rs-pop-anchor rs-hide-lg">
              <button
                type="button"
                className={`rs-btn ${openPop === "font" ? "rs-active" : ""}`}
                onClick={() => togglePop("font")}
              >
                <span>{currentFontLabel}</span>
                <CaretDown size={11} />
              </button>
              {openPop === "font" && (
                <div className="rs-popover rs-pop-left" style={{ width: 175, padding: 6 }}>
                  {FONT_OPTIONS.map((f) => (
                    <button
                      key={f.label}
                      type="button"
                      style={{ fontFamily: f.value }}
                      className={`rs-menu-item ${style.fontFamily === f.value ? "rs-selected" : ""}`}
                      onClick={() => {
                        updateStyle({ fontFamily: f.value });
                        setOpenPop(null);
                      }}
                    >
                      <span>{f.label}</span>
                      {style.fontFamily === f.value && <Check size={13} />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Font Size */}
            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn ${openPop === "size" ? "rs-active" : ""}`}
                onClick={() => togglePop("size")}
                title="正文字号"
              >
                <span style={{ fontVariantNumeric: "tabular-nums" }}>{style.fontSize}</span>
                <CaretDown size={11} />
              </button>
              {openPop === "size" && (
                <div className="rs-popover rs-pop-left" style={{ width: 112, minWidth: 112, padding: 6 }}>
                  {[11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 16].map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      className={`rs-menu-item ${style.fontSize === sz ? "rs-selected" : ""}`}
                      onClick={() => {
                        updateStyle({ fontSize: sz });
                        setOpenPop(null);
                      }}
                    >
                      <span>{sz} px</span>
                      {style.fontSize === sz && <Check size={12} />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Line Height */}
            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn ${openPop === "lineHeight" ? "rs-active" : ""}`}
                onClick={() => togglePop("lineHeight")}
                title="行距"
              >
                <TextAlignJustify size={15} />
                <span className="rs-hide-lg">行距</span>
              </button>
              {openPop === "lineHeight" && (
                <div className="rs-popover rs-pop-center" style={{ width: 220, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="rs-slider-row">
                    <div className="rs-slider-head">
                      <span>正文行距</span>
                      <span className="rs-slider-val">{style.lineHeight}</span>
                    </div>
                    <input
                      type="range"
                      className="rs-range"
                      min={1.2}
                      max={1.85}
                      step={0.02}
                      value={style.lineHeight}
                      onChange={(e) => updateStyle({ lineHeight: Number(e.target.value) }, false)}
                    />
                  </div>
                  <div className="rs-preset-grid">
                    {[
                      { label: "紧凑", val: 1.34 },
                      { label: "标准", val: 1.52 },
                      { label: "宽松", val: 1.68 },
                    ].map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        className={`rs-preset-btn ${Math.abs(style.lineHeight - p.val) < 0.03 ? "rs-selected" : ""}`}
                        onClick={() => updateStyle({ lineHeight: p.val })}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Spacing */}
            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn ${openPop === "spacing" ? "rs-active" : ""}`}
                onClick={() => togglePop("spacing")}
                title="模块间距与经历间距"
              >
                <Rows size={15} />
                <span className="rs-hide-lg">间距</span>
              </button>
              {openPop === "spacing" && (
                <div className="rs-popover rs-pop-center" style={{ width: 230, display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="rs-slider-row">
                    <div className="rs-slider-head">
                      <span>模块间距</span>
                      <span className="rs-slider-val">{style.sectionGap}px</span>
                    </div>
                    <input
                      type="range"
                      className="rs-range"
                      min={6}
                      max={26}
                      step={1}
                      value={style.sectionGap}
                      onChange={(e) => updateStyle({ sectionGap: Number(e.target.value) }, false)}
                    />
                  </div>
                  <div className="rs-slider-row">
                    <div className="rs-slider-head">
                      <span>经历条间距</span>
                      <span className="rs-slider-val">{style.itemGap}px</span>
                    </div>
                    <input
                      type="range"
                      className="rs-range"
                      min={2}
                      max={18}
                      step={1}
                      value={style.itemGap}
                      onChange={(e) => updateStyle({ itemGap: Number(e.target.value) }, false)}
                    />
                  </div>
                  <button
                    type="button"
                    className="rs-preset-btn"
                    onClick={() => {
                      mutateActive((doc) => ({
                        ...doc,
                        style: { ...DEFAULT_STYLE, template: doc.style.template, themeColor: doc.style.themeColor },
                      }));
                      showToast("已恢复默认排版参数", true);
                    }}
                  >
                    恢复默认间距与字号
                  </button>
                </div>
              )}
            </div>

            {/* Margin */}
            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn ${openPop === "margin" ? "rs-active" : ""}`}
                onClick={() => togglePop("margin")}
                title="页边距"
              >
                <FrameCorners size={15} />
                <span className="rs-hide-lg">边距</span>
              </button>
              {openPop === "margin" && (
                <div className="rs-popover rs-pop-center" style={{ width: 230, display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="rs-preset-grid">
                    {[
                      { label: "窄边距", y: 22, x: 28 },
                      { label: "标准", y: 32, x: 38 },
                      { label: "宽留白", y: 44, x: 48 },
                    ].map((m) => (
                      <button
                        key={m.label}
                        type="button"
                        className={`rs-preset-btn ${style.marginY === m.y && style.marginX === m.x ? "rs-selected" : ""}`}
                        onClick={() => updateStyle({ marginY: m.y, marginX: m.x })}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <div className="rs-slider-row">
                    <div className="rs-slider-head">
                      <span>上下边距</span>
                      <span className="rs-slider-val">{style.marginY}px</span>
                    </div>
                    <input
                      type="range"
                      className="rs-range"
                      min={18}
                      max={56}
                      step={1}
                      value={style.marginY}
                      onChange={(e) => updateStyle({ marginY: Number(e.target.value) }, false)}
                    />
                  </div>
                  <div className="rs-slider-row">
                    <div className="rs-slider-head">
                      <span>左右边距</span>
                      <span className="rs-slider-val">{style.marginX}px</span>
                    </div>
                    <input
                      type="range"
                      className="rs-range"
                      min={22}
                      max={60}
                      step={1}
                      value={style.marginX}
                      onChange={(e) => updateStyle({ marginX: Number(e.target.value) }, false)}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Theme Color */}
            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn ${openPop === "color" ? "rs-active" : ""}`}
                onClick={() => togglePop("color")}
                title="主题色"
              >
                <span className="rs-color-dot" style={{ backgroundColor: style.themeColor }} />
                <CaretDown size={11} />
              </button>
              {openPop === "color" && (
                <div className="rs-popover rs-pop-right" style={{ width: 226, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600 }}>
                    <Palette size={14} /> 主题强调色
                  </div>
                  <div className="rs-swatch-grid">
                    {THEME_COLORS.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        className={`rs-swatch-btn ${style.themeColor.toLowerCase() === c.value.toLowerCase() ? "rs-selected" : ""}`}
                        onClick={() => updateStyle({ themeColor: c.value })}
                      >
                        <span
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: 999,
                            backgroundColor: c.value,
                            border: "1px solid rgba(0,0,0,0.18)",
                          }}
                        />
                        <span>{c.name}</span>
                      </button>
                    ))}
                  </div>
                  <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12 }}>
                    <span style={{ color: "var(--rs-text-muted)" }}>自定义色值</span>
                    <input
                      type="color"
                      value={style.themeColor}
                      onChange={(e) => updateStyle({ themeColor: e.target.value })}
                      style={{ width: 32, height: 22, border: 0, background: "transparent", cursor: "pointer" }}
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Templates */}
            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn ${openPop === "template" ? "rs-active" : ""}`}
                onClick={() => togglePop("template")}
                title="模板样式"
              >
                <Layout size={15} />
                <span className="rs-hide-lg">模板样式</span>
                <CaretDown size={11} className="rs-hide-lg" />
              </button>
              {openPop === "template" && (
                <div className="rs-popover rs-pop-right" style={{ width: 288, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>切换版式（已填内容 100% 保留）</div>
                  <div className="rs-tpl-grid">
                    {TEMPLATE_OPTIONS.map((tpl) => {
                      const sel = style.template === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          className={`rs-tpl-card ${sel ? "rs-selected" : ""}`}
                          onClick={() => {
                            const patch: Partial<StyleConfig> = { template: tpl.id as TemplateId };
                            if (tpl.id === "executive") patch.themeColor = "#18181B";
                            if (tpl.id === "classic" && style.themeColor === "#18181B") patch.themeColor = "#2B6CB0";
                            updateStyle(patch);
                          }}
                        >
                          <div
                            style={{
                              height: 52,
                              width: "100%",
                              borderRadius: 5,
                              background: "#fff",
                              padding: 6,
                              marginBottom: 6,
                              border: "1px solid #e4e4e7",
                              display: "flex",
                              flexDirection: "column",
                              gap: 4,
                            }}
                          >
                            <div
                              style={{
                                height: 5,
                                width: 30,
                                borderRadius: 2,
                                background: "#18181b",
                                margin: tpl.id === "modern" ? "0" : "0 auto",
                              }}
                            />
                            {tpl.id === "two-column" ? (
                              <div style={{ flex: 1, display: "grid", gridTemplateColumns: "1fr 2fr", gap: 5 }}>
                                <div style={{ borderRight: "1px solid #e5e7eb", paddingRight: 4, display: "flex", flexDirection: "column", gap: 3 }}>
                                  <div style={{ height: 3, background: style.themeColor }} />
                                  <div style={{ height: 2, width: "80%", background: "#d4d4d8" }} />
                                  <div style={{ height: 2, width: "65%", background: "#d4d4d8" }} />
                                </div>
                                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                                  <div style={{ height: 3, width: 34, background: style.themeColor }} />
                                  <div style={{ height: 2, background: "#d4d4d8" }} />
                                  <div style={{ height: 2, width: "85%", background: "#d4d4d8" }} />
                                </div>
                              </div>
                            ) : (
                              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                                <div
                                  style={{
                                    height: 4,
                                    background: tpl.id === "executive" ? "#18181b" : style.themeColor,
                                    opacity: tpl.id === "modern" ? 0.35 : 0.85,
                                    borderLeft: tpl.id === "modern" ? `3px solid ${style.themeColor}` : undefined,
                                  }}
                                />
                                <div style={{ height: 2, background: "#d4d4d8" }} />
                                <div style={{ height: 2, width: "80%", background: "#d4d4d8" }} />
                                <div style={{ height: 2, width: "88%", background: "#d4d4d8" }} />
                              </div>
                            )}
                          </div>
                          <div style={{ fontSize: 12, fontWeight: 600, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span>{tpl.name}</span>
                            {sel && <Check size={13} color="#60a5fa" />}
                          </div>
                          <div style={{ fontSize: 10, color: "var(--rs-text-dim)", marginTop: 2 }}>{tpl.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Module Manager */}
            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn ${openPop === "modules" ? "rs-active" : ""}`}
                onClick={() => togglePop("modules")}
                title="模块管理"
              >
                <Stack size={15} />
                <span className="rs-hide-lg">模块管理</span>
                <CaretDown size={11} className="rs-hide-lg" />
              </button>
              {openPop === "modules" && (
                <div className="rs-popover rs-pop-right" style={{ width: 280, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 600 }}>模块排序与显隐</div>
                    <div style={{ fontSize: 10, color: "var(--rs-text-dim)", marginTop: 2 }}>
                      拖动调整整份简历的模块顺序
                    </div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
                    {resume.sections.map((sec) => (
                      <div
                        key={sec.id}
                        draggable
                        onDragStart={() => setDragModId(sec.id)}
                        onDragOver={(e) => {
                          if (dragModId && dragModId !== sec.id) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragModId && dragModId !== sec.id) reorderSections(dragModId, sec.id);
                          setDragModId(null);
                        }}
                        onDragEnd={() => setDragModId(null)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "7px 9px",
                          borderRadius: 8,
                          border: "1px solid var(--rs-border-soft)",
                          background: "var(--rs-card-sub)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span className="rs-drag-handle">
                            <DotsSixVertical size={14} weight="bold" />
                          </span>
                          <span style={{ fontSize: 12, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {sec.title}
                          </span>
                          <span style={{ fontSize: 10, color: "var(--rs-text-dim)" }}>
                            {sec.type === "timeline" ? "经历" : "要点"}
                          </span>
                        </div>
                        <button
                          type="button"
                          className={`rs-switch ${sec.visible ? "rs-on" : ""}`}
                          onClick={() => toggleSectionVisibility(sec.id)}
                          aria-label={sec.visible ? "隐藏模块" : "显示模块"}
                        />
                      </div>
                    ))}
                  </div>
                  <div style={{ borderTop: "1px solid var(--rs-border-soft)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ fontSize: 11, color: "var(--rs-text-muted)" }}>添加新模块</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        type="text"
                        className="rs-input"
                        style={{ flex: 1, height: 28, fontSize: 12 }}
                        value={newModName}
                        onChange={(e) => setNewModName(e.target.value)}
                        placeholder="如：项目经历 / 荣誉奖项"
                      />
                      <select
                        className="rs-select"
                        style={{ width: 76, height: 28, fontSize: 12, padding: "0 6px" }}
                        value={newModType}
                        onChange={(e) => setNewModType(e.target.value as SectionType)}
                      >
                        <option value="timeline">经历型</option>
                        <option value="bullets">要点型</option>
                      </select>
                    </div>
                    <button
                      type="button"
                      className="rs-btn"
                      style={{ width: "100%", background: "#2563eb", color: "#fff" }}
                      onClick={() => {
                        const name = newModName.trim() || (newModType === "timeline" ? "项目经历" : "荣誉奖项");
                        addSection(name, newModType);
                        setNewModName("");
                      }}
                    >
                      <Plus size={13} /> 添加到简历
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Group: More + Download PDF */}
          <div className="rs-topbar-group">
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={handleImportJson}
            />

            <div className="rs-pop-anchor">
              <button
                type="button"
                className={`rs-btn rs-btn-icon ${openPop === "more" ? "rs-active" : ""}`}
                onClick={() => togglePop("more")}
                title="备份、导入与缓存管理"
              >
                <DotsThree size={18} weight="bold" />
              </button>
              {openPop === "more" && (
                <div className="rs-popover rs-pop-right" style={{ width: 215, padding: 6 }}>
                  <button
                    type="button"
                    className="rs-menu-item"
                    onClick={() => {
                      downloadTextFile(`${resume.title || "resume"}.json`, JSON.stringify(resume, null, 2));
                      showToast("已导出本地 JSON 备份");
                      setOpenPop(null);
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <DownloadSimple size={14} color="#60a5fa" /> 导出备份 (.json)
                    </span>
                  </button>
                  <button
                    type="button"
                    className="rs-menu-item"
                    onClick={() => importInputRef.current?.click()}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <UploadSimple size={14} color="#34d399" /> 导入备份还原 (.json)
                    </span>
                  </button>
                  <button
                    type="button"
                    className="rs-menu-item"
                    onClick={() => {
                      downloadTextFile(
                        `${resume.title || "resume"}.md`,
                        resumeToMarkdownArchive(resume),
                        "text/markdown",
                      );
                      showToast("已导出纯文本 Markdown 留档");
                      setOpenPop(null);
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <FileCode size={14} color="#c084fc" /> 导出纯文本 (.md)
                    </span>
                  </button>

                  <div className="rs-menu-sep" />

                  <button
                    type="button"
                    className="rs-menu-item"
                    onClick={() => {
                      setUiTheme((t) => (t === "dark" ? "light" : "dark"));
                      setOpenPop(null);
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      {uiTheme === "dark" ? <Sun size={14} color="#fbbf24" /> : <Moon size={14} color="#6366f1" />}
                      切换为{uiTheme === "dark" ? "浅色" : "深色"}工作台
                    </span>
                  </button>
                  <button
                    type="button"
                    className="rs-menu-item"
                    onClick={() => {
                      const sample = createSampleResume();
                      mutateActive((doc) => ({ ...sample, id: doc.id, title: doc.title }));
                      setExpandedItemId("work_1");
                      setOpenPop(null);
                      showToast("已载入示例简历内容", true);
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <ArrowCounterClockwise size={14} /> 载入示例内容
                    </span>
                  </button>
                  <button
                    type="button"
                    className="rs-menu-item"
                    onClick={() => {
                      const blank = createBlankResume();
                      mutateActive((doc) => ({ ...blank, id: doc.id, title: doc.title, style: doc.style }));
                      setExpandedItemId(null);
                      setOpenPop(null);
                      showToast("已清空当前简历内容", true);
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <Trash size={14} /> 清空当前简历
                    </span>
                  </button>

                  <button
                    type="button"
                    className="rs-menu-item"
                    onClick={() => {
                      setOpenPop(null);
                      void pullFromCloud(false, false);
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <ArrowClockwise size={14} color="#34d399" /> 立即从云端刷新
                    </span>
                  </button>

                  <div className="rs-menu-sep" />

                  <button
                    type="button"
                    className="rs-menu-item rs-danger"
                    onClick={() => void handleWipeAllData()}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <Broom size={14} /> 清除云端与本机数据
                    </span>
                  </button>
                </div>
              )}
            </div>

            <button type="button" className="rs-btn rs-btn-primary" onClick={handleDownloadPdf}>
              <DownloadSimple size={15} weight="bold" />
              下载 PDF
            </button>
          </div>
        </header>

        {/* Narrow-Screen Tabs */}
        <div className="rs-mobile-tabs">
          <button
            type="button"
            className={`rs-mobile-tab ${mobileTab === "edit" ? "rs-active" : ""}`}
            onClick={() => setMobileTab("edit")}
          >
            填写内容
          </button>
          <button
            type="button"
            className={`rs-mobile-tab ${mobileTab === "preview" ? "rs-active" : ""}`}
            onClick={() => setMobileTab("preview")}
          >
            A4 预览 ({layoutMetrics.pageCount} 页)
          </button>
        </div>

        {/* Main Split Workbench */}
        <div
          ref={splitRef}
          className="rs-main"
          style={{ "--rs-left-pct": `${leftPct}%` } as React.CSSProperties}
        >
          {/* Left Column: Structured Accordion Slot Editor */}
          <div className={`rs-left-col ${mobileTab === "preview" ? "rs-pane-hidden-mobile" : ""}`}>
            <ResumeEditor
              resume={resume}
              expandedItemId={expandedItemId}
              profileCollapsed={profileCollapsed}
              collapsedSections={collapsedSections}
              highlightTarget={highlightTarget}
              onToggleProfileCollapsed={() => setProfileCollapsed((v) => !v)}
              onUpdateProfile={updateProfile}
              onAddExtraField={addExtraField}
              onUpdateExtraField={updateExtraField}
              onRemoveExtraField={removeExtraField}
              onUpdateStyle={updateStyle}
              onToggleSectionCollapsed={(id) =>
                setCollapsedSections((prev) => ({ ...prev, [id]: !prev[id] }))
              }
              onUpdateSection={updateSection}
              onDeleteSection={deleteSection}
              onToggleSectionVisibility={toggleSectionVisibility}
              onAddSection={addSection}
              onToggleAccordionItem={(id) => setExpandedItemId((cur) => (cur === id ? null : id))}
              onAddTimelineItem={addTimelineItem}
              onUpdateTimelineItem={updateTimelineItem}
              onDeleteTimelineItem={deleteTimelineItem}
              onToggleTimelineItemVisibility={toggleTimelineItemVisibility}
              onReorderTimelineItems={reorderTimelineItems}
            />
          </div>

          {/* Drag Resizer */}
          <div
            className="rs-resizer"
            onMouseDown={() => {
              draggingSplitRef.current = true;
              document.body.style.cursor = "col-resize";
              document.body.style.userSelect = "none";
            }}
            onDoubleClick={() => setLeftPct(43)}
            title="拖动调整左右宽度，双击恢复默认比例"
          />

          {/* Right Column: Live A4 Preview + Dedicated Bottom Bar */}
          <div className={`rs-right-col ${mobileTab === "edit" ? "rs-pane-hidden-mobile" : ""}`}>
            <div ref={viewportRef} className="rs-preview-scroll">
              <div className="rs-pages-stack">
                {isTwoCol ? (
                  <div
                    style={{
                      width: `${A4_WIDTH_PX * scale}px`,
                      height: `${Math.max(A4_HEIGHT_PX, layoutMetrics.totalContentHeight + style.marginY * 2) * scale}px`,
                      position: "relative",
                    }}
                  >
                    <div
                      className="rs-sheet-shadow"
                      style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}
                    >
                      <TwoColumnSheet doc={resume} interactive onFocus={focusFromPreview} />
                    </div>
                  </div>
                ) : (
                  pages.map((pageBlocks, pageIdx) => (
                    <div key={pageIdx}>
                      {pages.length > 1 && (
                        <div className="rs-page-label">
                          第 {pageIdx + 1} / {pages.length} 页
                        </div>
                      )}
                      <div
                        style={{
                          width: `${A4_WIDTH_PX * scale}px`,
                          height: `${A4_HEIGHT_PX * scale}px`,
                          position: "relative",
                        }}
                      >
                        <div
                          className="rs-sheet-shadow"
                          style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}
                        >
                          <SingleColumnPage
                            blocks={pageBlocks}
                            doc={resume}
                            interactive
                            onFocus={focusFromPreview}
                          />
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Dedicated Non-Overlapping Bottom Status & Zoom Bar */}
            <div className="rs-bottom-bar">
              <span className="rs-hide-md" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                单击纸张任意模块或经历，左侧自动展开定位 · 加密在线同步至你的 Flowplan 私人服务器
              </span>

              <div className="rs-bottom-controls">
                {isOverflow && (
                  <button
                    type="button"
                    className="rs-btn"
                    style={{ height: 24, padding: "0 9px", borderRadius: 999, background: "#f59e0b", color: "#18181b", fontSize: 11, fontWeight: 600 }}
                    onClick={runSmartOnePage}
                  >
                    <MagicWand size={12} /> 超出 {layoutMetrics.overflowLines} 行 · 智能一页
                  </button>
                )}

                <button
                  type="button"
                  className="rs-icon-act"
                  onClick={() => {
                    setFitMode("manual");
                    setManualScale((s) => Math.max(0.45, Number((s - 0.1).toFixed(2))));
                  }}
                  title="缩小"
                >
                  <MagnifyingGlassMinus size={14} />
                </button>
                <span style={{ width: 38, textAlign: "center", fontFamily: "ui-monospace, monospace", fontVariantNumeric: "tabular-nums" }}>
                  {Math.round(scale * 100)}%
                </span>
                <button
                  type="button"
                  className="rs-icon-act"
                  onClick={() => {
                    setFitMode("manual");
                    setManualScale((s) => Math.min(1.4, Number((s + 0.1).toFixed(2))));
                  }}
                  title="放大"
                >
                  <MagnifyingGlassPlus size={14} />
                </button>

                <div className="rs-divider-v" />

                <button
                  type="button"
                  className="rs-btn"
                  style={{ height: 24, padding: "0 6px", fontSize: 11, color: fitMode === "auto" ? "#60a5fa" : undefined }}
                  onClick={() => setFitMode("auto")}
                >
                  <ArrowsOutSimple size={12} /> 适应宽度
                </button>

                <div className="rs-divider-v" />

                <span
                  style={{
                    fontVariantNumeric: "tabular-nums",
                    color: isOverflow ? "#fbbf24" : fillPct >= 80 ? "#34d399" : "#38bdf8",
                  }}
                >
                  {isOverflow ? `共 ${layoutMetrics.pageCount} 页` : `第 1/1 页 · ${fillPct}%`}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Off-Screen Exact Measurement Host */}
        <div ref={measureRef} className="rs-measure-host" style={measureVars} aria-hidden="true">
          {isTwoCol ? (
            <TwoColumnSheet doc={resume} measureMode />
          ) : (
            <div className={`rs-tpl-${style.template}`}>
              {blocks.map((block) => (
                <div key={block.id} data-rs-measure={block.id}>
                  <RenderAtomicBlock block={block} doc={resume} isFirstOnPage />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Toast Notification */}
        {toast && (
          <div className="rs-toast">
            <span>{toast.message}</span>
            {toast.canUndo && (
              <button
                type="button"
                className="rs-btn"
                style={{ height: 22, padding: "0 8px", borderRadius: 999, background: "#2563eb", color: "#fff", fontSize: 11 }}
                onClick={undo}
              >
                <ArrowCounterClockwise size={12} /> 撤销
              </button>
            )}
            <button type="button" className="rs-icon-act" style={{ color: "#a1a1aa" }} onClick={() => setToast(null)}>
              <X size={13} />
            </button>
          </div>
        )}

        {/* Orphan Lines Guard Dialog */}
        {orphanGuardOpen && (
          <div className="rs-modal-backdrop" onClick={() => setOrphanGuardOpen(false)}>
            <div className="rs-modal-card" onClick={(e) => e.stopPropagation()}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>
                检测到第 2 页仅剩约 {layoutMetrics.overflowLines} 行
              </div>
              <div style={{ fontSize: 12, color: "var(--rs-text-muted)", lineHeight: 1.6 }}>
                当前简历刚好超出一页一点点。推荐先使用「智能一页」自动微调间距压成一页，再导出 PDF，观感会更紧凑专业。
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button
                  type="button"
                  className="rs-preset-btn"
                  style={{ padding: "6px 12px", fontSize: 12 }}
                  onClick={() => {
                    setOrphanGuardOpen(false);
                    executePrint();
                  }}
                >
                  直接下载两页
                </button>
                <button
                  type="button"
                  className="rs-btn rs-btn-primary"
                  onClick={() => {
                    setOrphanGuardOpen(false);
                    runSmartOnePage();
                  }}
                >
                  <MagicWand size={14} /> 先一键智能一页
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Dedicated Vector Print Portal directly on document.body */}
      {typeof document !== "undefined" &&
        createPortal(
          <div className="rs-print-portal" aria-hidden="true">
            {isTwoCol ? (
              <TwoColumnSheet doc={resume} />
            ) : (
              pages.map((pageBlocks, idx) => (
                <SingleColumnPage key={idx} blocks={pageBlocks} doc={resume} />
              ))
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
