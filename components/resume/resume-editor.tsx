"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Briefcase,
  CaretDown,
  CaretUp,
  Check,
  DotsSixVertical,
  Eye,
  EyeSlash,
  GraduationCap,
  ListBullets,
  PencilSimple,
  Plus,
  Sparkle,
  TextAlignCenter,
  TextAlignLeft,
  TextB,
  Trash,
  UploadSimple,
  User,
} from "@phosphor-icons/react";
import {
  applyMarkdownShortcut,
  type ExtraField,
  type Profile,
  type ResumeDocument,
  type ResumeSection,
  type SectionFieldLabels,
  type SectionType,
  type StyleConfig,
  type TimelineItem,
} from "@/lib/resume-studio-core";

const DEFAULT_LABELS: SectionFieldLabels = {
  org: "公司 / 组织名称",
  role: "职位 / 副标题",
  date: "起止时间",
  location: "所在城市（选填）",
  addBtn: "添加一段经历",
};

function compressImageToDataUrl(file: File, maxSize = 280): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(reader.result as string);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.88));
      };
      img.onerror = reject;
      img.src = reader.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function MarkdownTextarea({
  value,
  onChange,
  placeholder,
  minRows = 4,
  label,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  minRows?: number;
  label?: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  const commitWithCursor = (next: string, start: number, end?: number) => {
    onChange(next);
    requestAnimationFrame(() => {
      if (ref.current) {
        ref.current.focus();
        ref.current.setSelectionRange(start, end ?? start);
      }
    });
  };

  const toggleBold = () => {
    const el = ref.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = value.slice(start, end);
    const before = value.slice(0, start);
    const after = value.slice(end);
    if (selected.startsWith("**") && selected.endsWith("**") && selected.length >= 4) {
      const unwrapped = selected.slice(2, -2);
      commitWithCursor(before + unwrapped + after, start, start + unwrapped.length);
    } else if (selected.length > 0) {
      commitWithCursor(`${before}**${selected}**${after}`, start + 2, end + 2);
    } else {
      commitWithCursor(`${before}**重点内容**${after}`, start + 2, start + 6);
    }
  };

  const toggleBulletOnLine = () => {
    const el = ref.current;
    if (!el) return;
    const start = el.selectionStart;
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = value.indexOf("\n", start);
    const line = value.slice(lineStart, lineEnd === -1 ? value.length : lineEnd);

    if (/^\s*[-*]\s+/.test(line)) {
      const stripped = line.replace(/^(\s*)[-*]\s+/, "$1");
      const diff = line.length - stripped.length;
      const next = value.slice(0, lineStart) + stripped + value.slice(lineEnd === -1 ? value.length : lineEnd);
      commitWithCursor(next, Math.max(lineStart, start - diff));
    } else {
      commitWithCursor(value.slice(0, lineStart) + "- " + value.slice(lineStart), start + 2);
    }
  };

  const rows = Math.max(minRows, Math.min(14, value.split("\n").length + 1));

  return (
    <div>
      <div className="rs-field-label">
        <span>{label || ""}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <span className="rs-hide-md" style={{ fontSize: 11, color: "var(--rs-text-dim)", marginRight: 4 }}>
            - 圆点 · 纯文本无圆点 · **加粗**
          </span>
          <button
            type="button"
            className="rs-icon-act"
            style={{ width: 22, height: 22 }}
            onClick={toggleBulletOnLine}
            title="切换当前行圆点 (- )"
          >
            <ListBullets size={14} />
          </button>
          <button
            type="button"
            className="rs-icon-act"
            style={{ width: 22, height: 22 }}
            onClick={toggleBold}
            title="加粗选中文字 (Cmd/Ctrl + B)"
          >
            <TextB size={14} />
          </button>
        </div>
      </div>
      <textarea
        ref={ref}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => applyMarkdownShortcut(e, value, commitWithCursor)}
        placeholder={placeholder}
        className="rs-textarea"
      />
    </div>
  );
}

export interface ResumeEditorProps {
  resume: ResumeDocument;
  expandedItemId: string | null;
  profileCollapsed: boolean;
  collapsedSections: Record<string, boolean>;
  highlightTarget: { sectionId: string; itemId?: string; nonce: number } | null;
  onToggleProfileCollapsed: () => void;
  onUpdateProfile: (patch: Partial<Profile>) => void;
  onAddExtraField: () => void;
  onUpdateExtraField: (id: string, patch: Partial<ExtraField>) => void;
  onRemoveExtraField: (id: string) => void;
  onUpdateStyle: (patch: Partial<StyleConfig>, recordHistory?: boolean) => void;
  onToggleSectionCollapsed: (sectionId: string) => void;
  onUpdateSection: (sectionId: string, patch: Partial<ResumeSection>) => void;
  onDeleteSection: (sectionId: string) => void;
  onToggleSectionVisibility: (sectionId: string) => void;
  onAddSection: (title: string, type: SectionType) => void;
  onToggleAccordionItem: (itemId: string) => void;
  onAddTimelineItem: (sectionId: string) => string;
  onUpdateTimelineItem: (sectionId: string, itemId: string, patch: Partial<TimelineItem>) => void;
  onDeleteTimelineItem: (sectionId: string, itemId: string) => void;
  onToggleTimelineItemVisibility: (sectionId: string, itemId: string) => void;
  onReorderTimelineItems: (sectionId: string, fromId: string, toId: string) => void;
}

export const ResumeEditor: React.FC<ResumeEditorProps> = ({
  resume,
  expandedItemId,
  profileCollapsed,
  collapsedSections,
  highlightTarget,
  onToggleProfileCollapsed,
  onUpdateProfile,
  onAddExtraField,
  onUpdateExtraField,
  onRemoveExtraField,
  onUpdateStyle,
  onToggleSectionCollapsed,
  onUpdateSection,
  onDeleteSection,
  onToggleSectionVisibility,
  onAddSection,
  onToggleAccordionItem,
  onAddTimelineItem,
  onUpdateTimelineItem,
  onDeleteTimelineItem,
  onToggleTimelineItemVisibility,
  onReorderTimelineItems,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const orgInputMapRef = useRef<Record<string, HTMLInputElement | null>>({});

  const [activeHighlight, setActiveHighlight] = useState<{ sectionId: string; itemId?: string } | null>(null);
  const [editingSecId, setEditingSecId] = useState<string | null>(null);
  const [secTitleDraft, setSecTitleDraft] = useState("");
  const [newlyAddedId, setNewlyAddedId] = useState<string | null>(null);

  const [dragState, setDragState] = useState<{ sectionId: string; itemId: string } | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const [addingModule, setAddingModule] = useState(false);
  const [newModTitle, setNewModTitle] = useState("");
  const [newModType, setNewModType] = useState<SectionType>("timeline");

  useEffect(() => {
    if (!highlightTarget) return;
    setActiveHighlight({ sectionId: highlightTarget.sectionId, itemId: highlightTarget.itemId });
    const raf = requestAnimationFrame(() => {
      const root = containerRef.current;
      if (!root) return;
      const selector = highlightTarget.itemId
        ? `[data-rs-item="${highlightTarget.itemId}"]`
        : `[data-rs-sec="${highlightTarget.sectionId}"]`;
      const el = root.querySelector(selector);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    const timer = setTimeout(() => setActiveHighlight(null), 1600);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [highlightTarget]);

  useEffect(() => {
    if (!newlyAddedId) return;
    const raf = requestAnimationFrame(() => {
      const input = orgInputMapRef.current[newlyAddedId];
      if (input) input.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [newlyAddedId, expandedItemId]);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      onUpdateProfile({ avatar: dataUrl, showAvatar: true });
    } catch {
      // ignore invalid image
    } finally {
      e.target.value = "";
    }
  };

  const commitSecTitle = (sec: ResumeSection) => {
    const clean = secTitleDraft.trim();
    if (clean && clean !== sec.title) onUpdateSection(sec.id, { title: clean });
    setEditingSecId(null);
  };

  const handleCreateModule = () => {
    const title = newModTitle.trim() || (newModType === "timeline" ? "项目经历" : "荣誉奖项");
    onAddSection(title, newModType);
    setNewModTitle("");
    setAddingModule(false);
  };

  const { profile, style } = resume;

  return (
    <div ref={containerRef} className="rs-editor-scroll">
      {/* 1. Profile Card */}
      <section
        data-rs-sec="__profile__"
        className={`rs-sec-card ${activeHighlight?.sectionId === "__profile__" ? "rs-highlighted" : ""}`}
      >
        <div
          className="rs-sec-head"
          style={{ cursor: "pointer" }}
          onClick={onToggleProfileCollapsed}
        >
          <div className="rs-sec-head-left">
            <div className="rs-sec-badge">
              <User size={14} weight="bold" />
            </div>
            <span className="rs-sec-title-btn">基本信息</span>
            {profileCollapsed && profile.name && (
              <span style={{ fontSize: 12, color: "var(--rs-text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                · {profile.name}
                {profile.phone ? ` / ${profile.phone}` : ""}
              </span>
            )}
          </div>
          {profileCollapsed ? <CaretDown size={15} color="var(--rs-text-dim)" /> : <CaretUp size={15} color="var(--rs-text-dim)" />}
        </div>

        {!profileCollapsed && (
          <div className="rs-sec-body">
            <div className="rs-grid-2">
              <div>
                <div className="rs-field-label">姓名</div>
                <input
                  type="text"
                  className="rs-input"
                  value={profile.name}
                  onChange={(e) => onUpdateProfile({ name: e.target.value })}
                  placeholder="你的姓名"
                />
              </div>
              <div>
                <div className="rs-field-label">求职意向（选填）</div>
                <input
                  type="text"
                  className="rs-input"
                  value={profile.jobTitle}
                  onChange={(e) => onUpdateProfile({ jobTitle: e.target.value })}
                  placeholder="不填则自动隐藏"
                />
              </div>
              <div>
                <div className="rs-field-label">手机号</div>
                <input
                  type="text"
                  className="rs-input"
                  value={profile.phone}
                  onChange={(e) => onUpdateProfile({ phone: e.target.value })}
                  placeholder="13800138000"
                />
              </div>
              <div>
                <div className="rs-field-label">邮箱</div>
                <input
                  type="text"
                  className="rs-input"
                  value={profile.email}
                  onChange={(e) => onUpdateProfile({ email: e.target.value })}
                  placeholder="name@example.com"
                />
              </div>
              <div>
                <div className="rs-field-label">所在城市 / 现居地</div>
                <input
                  type="text"
                  className="rs-input"
                  value={profile.location}
                  onChange={(e) => onUpdateProfile({ location: e.target.value })}
                  placeholder="例如：现居上海"
                />
              </div>
              <div>
                <div className="rs-field-label">页眉对齐</div>
                <div className="rs-seg">
                  <button
                    type="button"
                    className={`rs-seg-btn ${style.headerAlign === "center" ? "rs-active" : ""}`}
                    onClick={() => onUpdateStyle({ headerAlign: "center" })}
                  >
                    <TextAlignCenter size={13} />
                    居中
                  </button>
                  <button
                    type="button"
                    className={`rs-seg-btn ${style.headerAlign === "left" ? "rs-active" : ""}`}
                    onClick={() => onUpdateStyle({ headerAlign: "left" })}
                  >
                    <TextAlignLeft size={13} />
                    左对齐
                  </button>
                </div>
              </div>
            </div>

            {profile.extras.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="rs-field-label">自定义补充项（自动用 | 拼接）</div>
                {profile.extras.map((ext) => (
                  <div key={ext.id} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <input
                      type="text"
                      className="rs-input"
                      style={{ width: "38%" }}
                      value={ext.label}
                      onChange={(e) => onUpdateExtraField(ext.id, { label: e.target.value })}
                      placeholder="标签（如 GitHub）"
                    />
                    <input
                      type="text"
                      className="rs-input"
                      style={{ flex: 1 }}
                      value={ext.value}
                      onChange={(e) => onUpdateExtraField(ext.id, { value: e.target.value })}
                      placeholder="内容"
                    />
                    <button
                      type="button"
                      className="rs-icon-act rs-act-danger"
                      onClick={() => onRemoveExtraField(ext.id)}
                      title="移除"
                    >
                      <Trash size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <button
                type="button"
                className="rs-btn"
                style={{ color: "#60a5fa", height: 26, padding: "0 8px" }}
                onClick={onAddExtraField}
              >
                <Plus size={13} />
                添加链接 / 补充项
              </button>

              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  onChange={handleAvatarUpload}
                />
                {profile.avatar ? (
                  <>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, color: "var(--rs-text-muted)", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={profile.showAvatar}
                        onChange={(e) => onUpdateProfile({ showAvatar: e.target.checked })}
                      />
                      显示头像
                    </label>
                    <button
                      type="button"
                      className="rs-preset-btn"
                      onClick={() =>
                        onUpdateProfile({ avatarShape: profile.avatarShape === "circle" ? "rect" : "circle" })
                      }
                    >
                      {profile.avatarShape === "circle" ? "圆形" : "证件照"}
                    </button>
                    <button type="button" className="rs-link-btn" onClick={() => avatarInputRef.current?.click()}>
                      更换
                    </button>
                    <button
                      type="button"
                      className="rs-icon-act rs-act-danger"
                      onClick={() => onUpdateProfile({ avatar: "", showAvatar: false })}
                      title="移除头像"
                    >
                      <Trash size={14} />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="rs-preset-btn"
                    style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                    onClick={() => avatarInputRef.current?.click()}
                  >
                    <UploadSimple size={12} />
                    上传头像（选填）
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 2. Dynamic Sections */}
      {resume.sections.map((section) => {
        const isCollapsed = Boolean(collapsedSections[section.id]);
        const isSecHighlighted = activeHighlight?.sectionId === section.id && !activeHighlight.itemId;
        const labels = section.fieldLabels || DEFAULT_LABELS;
        const isEdu = /教育|学历|edu/i.test(section.title);

        return (
          <section
            key={section.id}
            data-rs-sec={section.id}
            className={`rs-sec-card ${isSecHighlighted ? "rs-highlighted" : ""} ${!section.visible ? "rs-dimmed" : ""}`}
          >
            {/* Section Header */}
            <div className="rs-sec-head">
              <div className="rs-sec-head-left">
                <div className="rs-sec-badge">
                  {section.type === "bullets" ? (
                    <Sparkle size={14} weight="bold" />
                  ) : isEdu ? (
                    <GraduationCap size={14} weight="bold" />
                  ) : (
                    <Briefcase size={14} weight="bold" />
                  )}
                </div>

                {editingSecId === section.id ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 4, flex: 1, maxWidth: 200 }}>
                    <input
                      type="text"
                      className="rs-input"
                      style={{ height: 26, padding: "2px 8px", fontWeight: 600 }}
                      autoFocus
                      value={secTitleDraft}
                      onChange={(e) => setSecTitleDraft(e.target.value)}
                      onBlur={() => commitSecTitle(section)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitSecTitle(section);
                        if (e.key === "Escape") setEditingSecId(null);
                      }}
                    />
                    <button
                      type="button"
                      className="rs-icon-act"
                      style={{ color: "#60a5fa" }}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        commitSecTitle(section);
                      }}
                    >
                      <Check size={14} />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="rs-sec-title-btn"
                      onClick={() => onToggleSectionCollapsed(section.id)}
                    >
                      {section.title}
                    </button>
                    <button
                      type="button"
                      className="rs-icon-act"
                      style={{ width: 22, height: 22 }}
                      onClick={() => {
                        setSecTitleDraft(section.title);
                        setEditingSecId(section.id);
                      }}
                      title="重命名模块"
                    >
                      <PencilSimple size={12} />
                    </button>
                    {!section.visible && <span className="rs-tag-hidden">已隐藏</span>}
                  </>
                )}
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                <button
                  type="button"
                  className={`rs-icon-act ${!section.visible ? "rs-act-warn" : ""}`}
                  onClick={() => onToggleSectionVisibility(section.id)}
                  title={section.visible ? "隐藏整个模块" : "显示整个模块"}
                >
                  {section.visible ? <Eye size={14} /> : <EyeSlash size={14} />}
                </button>
                <button
                  type="button"
                  className="rs-icon-act rs-act-danger"
                  onClick={() => onDeleteSection(section.id)}
                  title="删除模块（可撤销）"
                >
                  <Trash size={14} />
                </button>
                <button
                  type="button"
                  className="rs-icon-act"
                  onClick={() => onToggleSectionCollapsed(section.id)}
                  title={isCollapsed ? "展开模块" : "折叠模块"}
                >
                  {isCollapsed ? <CaretDown size={15} /> : <CaretUp size={15} />}
                </button>
              </div>
            </div>

            {/* Section Content */}
            {!isCollapsed && (
              <div className="rs-sec-body">
                {section.type === "timeline" ? (
                  <>
                    {(section.items || []).map((item) => {
                      const isExpanded = expandedItemId === item.id;
                      const isItemHi =
                        activeHighlight?.sectionId === section.id && activeHighlight.itemId === item.id;
                      const summaryParts = [item.role.trim(), item.date.trim()].filter(Boolean).join(" | ");

                      return (
                        <div
                          key={item.id}
                          data-rs-item={item.id}
                          data-rs-sec={section.id}
                          draggable
                          onDragStart={(e) => {
                            setDragState({ sectionId: section.id, itemId: item.id });
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          onDragOver={(e) => {
                            if (dragState && dragState.sectionId === section.id && dragState.itemId !== item.id) {
                              e.preventDefault();
                              setDragOverId(item.id);
                            }
                          }}
                          onDragLeave={() => {
                            if (dragOverId === item.id) setDragOverId(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (dragState && dragState.sectionId === section.id && dragState.itemId !== item.id) {
                              onReorderTimelineItems(section.id, dragState.itemId, item.id);
                            }
                            setDragState(null);
                            setDragOverId(null);
                          }}
                          onDragEnd={() => {
                            setDragState(null);
                            setDragOverId(null);
                          }}
                          className={`rs-item-card ${isExpanded ? "rs-expanded" : ""} ${isItemHi ? "rs-highlighted" : ""} ${!item.visible ? "rs-dimmed" : ""} ${dragOverId === item.id ? "rs-drag-over" : ""}`}
                        >
                          {/* Accordion Summary Header */}
                          <div
                            className="rs-item-head"
                            onClick={() => {
                              if (newlyAddedId === item.id) setNewlyAddedId(null);
                              onToggleAccordionItem(item.id);
                            }}
                          >
                            <span
                              className="rs-drag-handle"
                              title="拖动调整顺序"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <DotsSixVertical size={15} weight="bold" />
                            </span>

                            <div className="rs-item-summary">
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <span
                                  className="rs-item-org"
                                  style={
                                    !item.org.trim()
                                      ? { color: "var(--rs-text-dim)", fontStyle: "italic", fontWeight: 400 }
                                      : undefined
                                  }
                                >
                                  {item.org.trim() || `未填写${labels.org}`}
                                </span>
                                {!item.visible && <span className="rs-tag-hidden">已隐藏</span>}
                              </div>
                              {summaryParts && <div className="rs-item-sub">{summaryParts}</div>}
                            </div>

                            <div
                              style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className={`rs-icon-act ${!item.visible ? "rs-act-warn" : ""}`}
                                onClick={() => onToggleTimelineItemVisibility(section.id, item.id)}
                                title={item.visible ? "隐藏该条（保留内容）" : "在简历中显示"}
                              >
                                {item.visible ? <Eye size={14} /> : <EyeSlash size={14} />}
                              </button>
                              <button
                                type="button"
                                className="rs-icon-act rs-act-danger"
                                onClick={() => onDeleteTimelineItem(section.id, item.id)}
                                title="删除该条经历"
                              >
                                <Trash size={14} />
                              </button>
                              <button
                                type="button"
                                className="rs-icon-act"
                                onClick={() => onToggleAccordionItem(item.id)}
                                title={isExpanded ? "收起" : "展开编辑"}
                              >
                                {isExpanded ? <CaretUp size={15} /> : <CaretDown size={15} />}
                              </button>
                            </div>
                          </div>

                          {/* Accordion Expanded Form */}
                          {isExpanded && (
                            <div className="rs-item-body">
                              <div className="rs-grid-5">
                                <div className="rs-span-3">
                                  <div className="rs-field-label">{labels.org}</div>
                                  <input
                                    ref={(el) => {
                                      orgInputMapRef.current[item.id] = el;
                                    }}
                                    type="text"
                                    className="rs-input"
                                    value={item.org}
                                    onChange={(e) => onUpdateTimelineItem(section.id, item.id, { org: e.target.value })}
                                    placeholder={`输入${labels.org}`}
                                  />
                                </div>
                                <div className="rs-span-2">
                                  <div className="rs-field-label">
                                    <span>{labels.date}</span>
                                    {!item.date.includes("至今") && (
                                      <button
                                        type="button"
                                        className="rs-link-btn"
                                        style={{ fontSize: 10 }}
                                        onClick={() => {
                                          const trimmed = item.date.trim();
                                          if (!trimmed) {
                                            onUpdateTimelineItem(section.id, item.id, { date: "2024年01月 - 至今" });
                                          } else if (trimmed.includes("-")) {
                                            const [start] = trimmed.split("-");
                                            onUpdateTimelineItem(section.id, item.id, { date: `${start.trim()} - 至今` });
                                          } else {
                                            onUpdateTimelineItem(section.id, item.id, { date: `${trimmed} - 至今` });
                                          }
                                        }}
                                      >
                                        + 至今
                                      </button>
                                    )}
                                  </div>
                                  <input
                                    type="text"
                                    className="rs-input"
                                    value={item.date}
                                    onChange={(e) => onUpdateTimelineItem(section.id, item.id, { date: e.target.value })}
                                    placeholder="2022年05月 - 至今"
                                  />
                                </div>
                                <div className="rs-span-3">
                                  <div className="rs-field-label">{labels.role}</div>
                                  <input
                                    type="text"
                                    className="rs-input"
                                    value={item.role}
                                    onChange={(e) => onUpdateTimelineItem(section.id, item.id, { role: e.target.value })}
                                    placeholder={`输入${labels.role}`}
                                  />
                                </div>
                                <div className="rs-span-2">
                                  <div className="rs-field-label">{labels.location}</div>
                                  <input
                                    type="text"
                                    className="rs-input"
                                    value={item.location}
                                    onChange={(e) => onUpdateTimelineItem(section.id, item.id, { location: e.target.value })}
                                    placeholder="上海（选填）"
                                  />
                                </div>
                              </div>

                              <MarkdownTextarea
                                label="详细描述（留空自动紧凑排版）"
                                value={item.content}
                                onChange={(content) => onUpdateTimelineItem(section.id, item.id, { content })}
                                placeholder={'- 用 "- " 开头自动生成圆点要点，支持 **重点加粗**\n不加 "- " 直接写字则为无圆点纯段落'}
                                minRows={3}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}

                    <button
                      type="button"
                      className="rs-add-item-btn"
                      onClick={() => {
                        const createdId = onAddTimelineItem(section.id);
                        setNewlyAddedId(createdId);
                      }}
                    >
                      <Plus size={14} weight="bold" />
                      {labels.addBtn || `添加一段${section.title}`}
                    </button>
                  </>
                ) : (
                  <MarkdownTextarea
                    value={section.content || ""}
                    onChange={(content) => onUpdateSection(section.id, { content })}
                    placeholder={'- 行首加 "- " 生成圆点列表，回车自动续写\n直接写文字不加 "- " 则呈现无圆点段落，支持 **加粗**'}
                    minRows={5}
                  />
                )}
              </div>
            )}
          </section>
        );
      })}

      {/* 3. Add Custom Module */}
      {addingModule ? (
        <div className="rs-sec-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>添加自定义模块</div>
          <input
            type="text"
            className="rs-input"
            autoFocus
            value={newModTitle}
            onChange={(e) => setNewModTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateModule();
              if (e.key === "Escape") setAddingModule(false);
            }}
            placeholder="模块名称（例如：项目经历、开源贡献、荣誉奖项）"
          />
          <div className="rs-grid-2">
            <button
              type="button"
              className={`rs-tpl-card ${newModType === "timeline" ? "rs-selected" : ""}`}
              onClick={() => setNewModType("timeline")}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 12 }}>
                <Briefcase size={14} /> 经历列表型
              </div>
              <div style={{ fontSize: 11, color: "var(--rs-text-dim)", marginTop: 2 }}>抬头 + 时间 + 详情</div>
            </button>
            <button
              type="button"
              className={`rs-tpl-card ${newModType === "bullets" ? "rs-selected" : ""}`}
              onClick={() => setNewModType("bullets")}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 12 }}>
                <ListBullets size={14} /> 要点文本型
              </div>
              <div style={{ fontSize: 11, color: "var(--rs-text-dim)", marginTop: 2 }}>如专业技能 / 评价</div>
            </button>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="rs-btn" onClick={() => setAddingModule(false)}>
              取消
            </button>
            <button
              type="button"
              className="rs-btn"
              style={{ background: "#2563eb", color: "#fff", padding: "0 14px" }}
              onClick={handleCreateModule}
            >
              确认添加
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="rs-add-mod-btn" onClick={() => setAddingModule(true)}>
          <Plus size={14} />
          添加自定义模块
        </button>
      )}
    </div>
  );
};
