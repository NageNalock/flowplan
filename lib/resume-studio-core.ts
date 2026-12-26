import type React from "react";

export type TemplateId = "classic" | "executive" | "modern" | "two-column";
export type HeaderAlign = "center" | "left";
export type SectionType = "timeline" | "bullets";

export interface StyleConfig {
  template: TemplateId;
  themeColor: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  sectionGap: number;
  itemGap: number;
  marginY: number;
  marginX: number;
  headerAlign: HeaderAlign;
}

export interface ExtraField {
  id: string;
  label: string;
  value: string;
}

export interface Profile {
  name: string;
  jobTitle: string;
  phone: string;
  email: string;
  location: string;
  extras: ExtraField[];
  avatar: string;
  showAvatar: boolean;
  avatarShape: "circle" | "rect";
}

export interface TimelineItem {
  id: string;
  visible: boolean;
  org: string;
  role: string;
  date: string;
  location: string;
  content: string;
}

export interface SectionFieldLabels {
  org: string;
  role: string;
  date: string;
  location: string;
  addBtn: string;
}

export interface ResumeSection {
  id: string;
  title: string;
  visible: boolean;
  type: SectionType;
  items?: TimelineItem[];
  content?: string;
  fieldLabels?: SectionFieldLabels;
}

export interface ResumeDocument {
  id: string;
  title: string;
  updatedAt: number;
  profile: Profile;
  sections: ResumeSection[];
  style: StyleConfig;
}

export interface LayoutMetrics {
  pageCount: number;
  fillRatio: number;
  overflowLines: number;
  totalContentHeight: number;
  usablePageHeight: number;
}

export const A4_WIDTH_PX = 794;
export const A4_HEIGHT_PX = 1123;

export const DEFAULT_STYLE: StyleConfig = {
  template: "classic",
  themeColor: "#2B6CB0",
  fontFamily: '"PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", "Noto Sans SC", sans-serif',
  fontSize: 13.5,
  lineHeight: 1.52,
  sectionGap: 14,
  itemGap: 8,
  marginY: 32,
  marginX: 38,
  headerAlign: "center",
};

export const FONT_OPTIONS: { label: string; value: string }[] = [
  {
    label: "微软雅黑 / 苹方",
    value: '"PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", "Noto Sans SC", sans-serif',
  },
  {
    label: "系统无衬线",
    value: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
  {
    label: "思源 / 宋体衬线",
    value: '"Songti SC", "Noto Serif SC", "SimSun", Georgia, serif',
  },
  {
    label: "楷体优雅风",
    value: '"Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", serif',
  },
  {
    label: "等宽极客风",
    value: '"SF Mono", "JetBrains Mono", "PingFang SC", "Microsoft YaHei", monospace',
  },
];

export const THEME_COLORS: { name: string; value: string }[] = [
  { name: "经典蓝", value: "#2B6CB0" },
  { name: "深海蓝", value: "#1E40AF" },
  { name: "商务黑", value: "#18181B" },
  { name: "石墨灰", value: "#334155" },
  { name: "墨玉绿", value: "#0F766E" },
  { name: "松柏绿", value: "#166534" },
  { name: "沉稳红", value: "#9F1239" },
  { name: "琥珀棕", value: "#92400E" },
];

export const TEMPLATE_OPTIONS: { id: TemplateId; name: string; desc: string }[] = [
  { id: "classic", name: "经典蓝线单栏", desc: "高密度单栏蓝线，HR 接受度最高" },
  { id: "executive", name: "黑白极简投行", desc: "经典居中黑白极细分割线" },
  { id: "modern", name: "现代极客竖条", desc: "左对齐页眉 + 左侧强调竖条标题" },
  { id: "two-column", name: "紧凑双栏布局", desc: "左栏教育与技能，右栏工作与项目" },
];

export function uid(prefix = "rs"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36).slice(-4)}`;
}

export function cloneDoc(doc: ResumeDocument): ResumeDocument {
  return JSON.parse(JSON.stringify(doc)) as ResumeDocument;
}

export function createSampleResume(): ResumeDocument {
  return {
    id: uid("res"),
    title: "林晓风-后端架构研发简历",
    updatedAt: Date.now(),
    profile: {
      name: "林晓风",
      jobTitle: "",
      phone: "13800138000",
      email: "xiaofeng.lin@example.com",
      location: "现居上海",
      extras: [],
      avatar: "",
      showAvatar: false,
      avatarShape: "circle",
    },
    sections: [
      {
        id: "sec_edu",
        title: "教育经历",
        visible: true,
        type: "timeline",
        fieldLabels: {
          org: "学校名称",
          role: "专业与学历",
          date: "在校时间",
          location: "所在城市",
          addBtn: "添加一段教育经历",
        },
        items: [
          {
            id: "edu_1",
            visible: true,
            org: "浙江大学",
            role: "软件工程 硕士",
            date: "2018年09月 - 2021年07月",
            location: "",
            content: "",
          },
          {
            id: "edu_2",
            visible: true,
            org: "华中科技大学",
            role: "计算机科学与技术 本科",
            date: "2014年09月 - 2018年07月",
            location: "",
            content: "",
          },
        ],
      },
      {
        id: "sec_work",
        title: "工作经历",
        visible: true,
        type: "timeline",
        fieldLabels: {
          org: "公司名称",
          role: "职位与部门",
          date: "在职时间",
          location: "所在城市",
          addBtn: "添加一段工作经历",
        },
        items: [
          {
            id: "work_1",
            visible: true,
            org: "星辰科技有限公司",
            role: "数据库架构研发工程师 基础架构-关系型数据库",
            date: "2023年05月 - 至今",
            location: "上海",
            content: [
              "- 负责云原生 MySQL 高可用模块设计与开发，担任数据面稳定性负责人，保障公有云核心集群 **99.995% 可用性** 与全年零数据面故障。",
              "- 主导 Serverless 存储计算分离架构的分支与快照能力研发，将实例冷启动与克隆耗时降低 **65%**，支撑商业化客户规模增长。",
            ].join("\n"),
          },
          {
            id: "work_2",
            visible: true,
            org: "极光云计算",
            role: "后台开发工程师 云架构平台部",
            date: "2021年07月 - 2023年04月",
            location: "深圳",
            content: [
              "- 参与分布式文档数据库内核及管控平台研发，落地多副本跨区容灾与分布式事务备份，重构管控调用链路使元数据同步延迟降至 **秒级**。",
              "- 参与高性能 C++ RPC 框架核心模块与压测工具链优化，重构单 Reactor 模型后在 CPU 密集型场景下吞吐性能提升 **40%**。",
            ].join("\n"),
          },
        ],
      },
      {
        id: "sec_skills",
        title: "专业技能",
        visible: true,
        type: "bullets",
        content: [
          "- 深入理解 **MySQL、PostgreSQL、MongoDB** 等主流数据库的存储引擎、事务与高可用原理。",
          "- 熟悉分布式系统关于一致性协议（Raft/Paxos）、容灾切换、负载均衡、高并发等架构设计与实践。",
          "- 精通 **C++ / Go** 服务端开发，熟悉 Linux 内核网络编程与高性能 RPC 框架设计原理。",
          "- 熟悉基于 **Kubernetes** 的云原生服务编排、Operator 开发及可观测性体系建设。",
          "- 熟悉 Redis、ETCD、Kafka 等核心中间件的使用场景与底层原理。",
        ].join("\n"),
      },
      {
        id: "sec_intern",
        title: "实习经历",
        visible: true,
        type: "timeline",
        fieldLabels: {
          org: "公司名称",
          role: "实习职位与部门",
          date: "实习时间",
          location: "所在城市",
          addBtn: "添加一段实习经历",
        },
        items: [
          {
            id: "intern_1",
            visible: true,
            org: "星辰科技有限公司",
            role: "研发实习生 基础架构部",
            date: "2020年05月 - 2020年11月",
            location: "上海",
            content: "",
          },
          {
            id: "intern_2",
            visible: true,
            org: "云帆网络",
            role: "研发实习生 工程效率部",
            date: "2019年09月 - 2020年04月",
            location: "北京",
            content: "",
          },
          {
            id: "intern_3",
            visible: true,
            org: "NorthStar Cloud",
            role: "助理解决方案架构师",
            date: "2019年06月 - 2019年08月",
            location: "上海",
            content: "",
          },
        ],
      },
    ],
    style: { ...DEFAULT_STYLE },
  };
}

export function createBlankResume(title = "未命名简历"): ResumeDocument {
  return {
    id: uid("res"),
    title,
    updatedAt: Date.now(),
    profile: {
      name: "你的姓名",
      jobTitle: "",
      phone: "13800138000",
      email: "name@example.com",
      location: "现居城市",
      extras: [],
      avatar: "",
      showAvatar: false,
      avatarShape: "circle",
    },
    sections: [
      {
        id: uid("sec"),
        title: "教育经历",
        visible: true,
        type: "timeline",
        fieldLabels: {
          org: "学校名称",
          role: "专业与学历",
          date: "在校时间",
          location: "所在城市",
          addBtn: "添加一段教育经历",
        },
        items: [
          {
            id: uid("item"),
            visible: true,
            org: "毕业院校",
            role: "专业 学历",
            date: "2018年09月 - 2022年06月",
            location: "",
            content: "",
          },
        ],
      },
      {
        id: uid("sec"),
        title: "工作经历",
        visible: true,
        type: "timeline",
        fieldLabels: {
          org: "公司名称",
          role: "职位与部门",
          date: "在职时间",
          location: "所在城市",
          addBtn: "添加一段工作经历",
        },
        items: [
          {
            id: uid("item"),
            visible: true,
            org: "公司名称",
            role: "职位名称 所属部门",
            date: "2022年07月 - 至今",
            location: "上海",
            content: "- 写下你的核心职责与可量化成果，支持 **重点加粗**。\n直接写普通文本（不加 `- `）会显示为无圆点段落。",
          },
        ],
      },
      {
        id: uid("sec"),
        title: "专业技能",
        visible: true,
        type: "bullets",
        content: "- 在这里用 `- ` 列出你的核心技能，回车自动续写圆点。",
      },
    ],
    style: { ...DEFAULT_STYLE },
  };
}

// =========================================================
// Restrained Lightweight Markdown Parser & Editor Shortcuts
// =========================================================
export type InlineToken =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; url: string };

export type MarkdownBlock =
  | { type: "bullet"; level: 0 | 1; tokens: InlineToken[]; raw: string }
  | { type: "paragraph"; tokens: InlineToken[]; raw: string };

function isSafeUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim().toLowerCase();
  return trimmed.startsWith("http://") || trimmed.startsWith("https://") || trimmed.startsWith("mailto:");
}

export function parseInlineMarkdown(input: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(\*\*([^*]+?)\*\*|`([^`]+?)`|\[([^\]]+?)\]\(([^)\s]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "text", text: input.slice(lastIndex, match.index) });
    }
    if (match[2] !== undefined) {
      tokens.push({ type: "bold", text: match[2] });
    } else if (match[3] !== undefined) {
      tokens.push({ type: "code", text: match[3] });
    } else if (match[4] !== undefined && match[5] !== undefined) {
      if (isSafeUrl(match[5])) {
        tokens.push({ type: "link", text: match[4], url: match[5] });
      } else {
        tokens.push({ type: "text", text: match[0] });
      }
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({ type: "text", text: input.slice(lastIndex) });
  }
  return tokens.length > 0 ? tokens : [{ type: "text", text: input }];
}

export function parseResumeMarkdown(content: string): MarkdownBlock[] {
  if (!content || !content.trim()) return [];
  const lines = content.split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const bulletMatch = rawLine.match(/^(\s*)([-*•])\s+(.*)$/);
    if (bulletMatch) {
      const leadingSpaces = bulletMatch[1].replace(/\t/g, "  ").length;
      const body = bulletMatch[3].trim();
      if (!body) continue;
      blocks.push({
        type: "bullet",
        level: leadingSpaces >= 2 ? 1 : 0,
        tokens: parseInlineMarkdown(body),
        raw: rawLine,
      });
    } else {
      blocks.push({
        type: "paragraph",
        tokens: parseInlineMarkdown(rawLine.trim()),
        raw: rawLine,
      });
    }
  }
  return blocks;
}

export function applyMarkdownShortcut(
  e: React.KeyboardEvent<HTMLTextAreaElement>,
  value: string,
  onChange: (next: string, nextCursorStart: number, nextCursorEnd?: number) => void,
): boolean {
  const el = e.currentTarget;
  const start = el.selectionStart;
  const end = el.selectionEnd;

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
    e.preventDefault();
    const selected = value.slice(start, end);
    const before = value.slice(0, start);
    const after = value.slice(end);
    if (selected.startsWith("**") && selected.endsWith("**") && selected.length >= 4) {
      const unwrapped = selected.slice(2, -2);
      onChange(before + unwrapped + after, start, start + unwrapped.length);
    } else if (before.endsWith("**") && after.startsWith("**")) {
      onChange(before.slice(0, -2) + selected + after.slice(2), start - 2, end - 2);
    } else if (selected.length > 0) {
      onChange(`${before}**${selected}**${after}`, start + 2, end + 2);
    } else {
      onChange(`${before}****${after}`, start + 2, start + 2);
    }
    return true;
  }

  if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing) {
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineUpToCursor = value.slice(lineStart, start);
    const bulletPrefix = lineUpToCursor.match(/^(\s*[-*]\s+)/);
    if (bulletPrefix) {
      const prefix = bulletPrefix[1];
      const restBefore = lineUpToCursor.slice(prefix.length);
      const lineEndIdx = value.indexOf("\n", end);
      const restAfter = lineEndIdx === -1 ? value.slice(end) : value.slice(end, lineEndIdx);

      if (!restBefore.trim() && !restAfter.trim()) {
        e.preventDefault();
        onChange(value.slice(0, lineStart) + value.slice(end), lineStart, lineStart);
        return true;
      }

      e.preventDefault();
      const insert = `\n${prefix}`;
      const nextPos = start + insert.length;
      onChange(value.slice(0, start) + insert + value.slice(end), nextPos, nextPos);
      return true;
    }
  }

  if (e.key === "Tab") {
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = value.indexOf("\n", start);
    const currentLine = value.slice(lineStart, lineEnd === -1 ? value.length : lineEnd);
    if (/^\s*[-*]\s+/.test(currentLine)) {
      e.preventDefault();
      if (e.shiftKey) {
        if (currentLine.startsWith("  ")) {
          onChange(
            value.slice(0, lineStart) + value.slice(lineStart + 2),
            Math.max(lineStart, start - 2),
            Math.max(lineStart, end - 2),
          );
        }
      } else if (!currentLine.startsWith("  ")) {
        onChange(value.slice(0, lineStart) + "  " + value.slice(lineStart), start + 2, end + 2);
      }
      return true;
    }
  }

  return false;
}

// =========================================================
// Atomic Block Pagination & Smart 1-Page Auto-Fit
// =========================================================
export type AtomicBlock =
  | { id: string; kind: "header"; sectionId: "__profile__"; spacingTop: number }
  | {
      id: string;
      kind: "section-timeline-first";
      sectionId: string;
      sectionTitle: string;
      item: TimelineItem;
      firstBlock?: MarkdownBlock;
      spacingTop: number;
    }
  | {
      id: string;
      kind: "timeline-item-head";
      sectionId: string;
      item: TimelineItem;
      firstBlock?: MarkdownBlock;
      spacingTop: number;
    }
  | {
      id: string;
      kind: "section-bullets-first";
      sectionId: string;
      sectionTitle: string;
      firstBlock: MarkdownBlock;
      spacingTop: number;
    }
  | {
      id: string;
      kind: "md-block";
      sectionId: string;
      itemId?: string;
      block: MarkdownBlock;
      spacingTop: number;
    };

export function hasVisibleProfile(doc: ResumeDocument): boolean {
  const p = doc.profile;
  return Boolean(
    p.name.trim() ||
      p.jobTitle.trim() ||
      p.phone.trim() ||
      p.email.trim() ||
      p.location.trim() ||
      p.extras.some((e) => e.value.trim()) ||
      (p.showAvatar && p.avatar),
  );
}

export function getVisibleTimelineItems(sec: ResumeSection): TimelineItem[] {
  if (sec.type !== "timeline" || !sec.items) return [];
  return sec.items.filter(
    (it) =>
      it.visible &&
      (it.org.trim() || it.role.trim() || it.date.trim() || it.location.trim() || it.content.trim()),
  );
}

export function buildAtomicBlocks(doc: ResumeDocument): AtomicBlock[] {
  const blocks: AtomicBlock[] = [];
  const { sectionGap, itemGap } = doc.style;

  if (hasVisibleProfile(doc)) {
    blocks.push({ id: "header", kind: "header", sectionId: "__profile__", spacingTop: 0 });
  }

  for (const sec of doc.sections) {
    if (!sec.visible) continue;
    if (sec.type === "timeline") {
      const items = getVisibleTimelineItems(sec);
      if (items.length === 0) continue;
      let prevHadBody = false;

      items.forEach((item, idx) => {
        const mdBlocks = parseResumeMarkdown(item.content);
        const firstBlock = mdBlocks[0];
        const restBlocks = mdBlocks.slice(1);

        if (idx === 0) {
          blocks.push({
            id: `${sec.id}_first_${item.id}`,
            kind: "section-timeline-first",
            sectionId: sec.id,
            sectionTitle: sec.title,
            item,
            firstBlock,
            spacingTop: blocks.length === 0 ? 0 : sectionGap,
          });
        } else {
          const gap = prevHadBody ? itemGap : Math.max(4, Math.round(itemGap * 0.65));
          blocks.push({
            id: `${sec.id}_head_${item.id}`,
            kind: "timeline-item-head",
            sectionId: sec.id,
            item,
            firstBlock,
            spacingTop: gap,
          });
        }

        restBlocks.forEach((b, bIdx) => {
          blocks.push({
            id: `${sec.id}_${item.id}_b_${bIdx + 1}`,
            kind: "md-block",
            sectionId: sec.id,
            itemId: item.id,
            block: b,
            spacingTop: 2.5,
          });
        });

        prevHadBody = mdBlocks.length > 0;
      });
    } else if (sec.type === "bullets") {
      const mdBlocks = parseResumeMarkdown(sec.content || "");
      if (mdBlocks.length === 0) continue;

      blocks.push({
        id: `${sec.id}_b_first`,
        kind: "section-bullets-first",
        sectionId: sec.id,
        sectionTitle: sec.title,
        firstBlock: mdBlocks[0],
        spacingTop: blocks.length === 0 ? 0 : sectionGap,
      });

      mdBlocks.slice(1).forEach((b, idx) => {
        blocks.push({
          id: `${sec.id}_b_${idx + 1}`,
          kind: "md-block",
          sectionId: sec.id,
          block: b,
          spacingTop: 2.5,
        });
      });
    }
  }
  return blocks;
}

export function getStyleCssVars(style: StyleConfig): Record<string, string> {
  return {
    "--r-theme-color": style.themeColor,
    "--r-font-family": style.fontFamily,
    "--r-font-size": `${style.fontSize}px`,
    "--r-line-height": `${style.lineHeight}`,
    "--r-section-gap": `${style.sectionGap}px`,
    "--r-item-gap": `${style.itemGap}px`,
    "--r-margin-y": `${style.marginY}px`,
    "--r-margin-x": `${style.marginX}px`,
  };
}

export function buildCompressionSteps(base: StyleConfig): StyleConfig[] {
  const candidates: StyleConfig[] = [];
  let cur: StyleConfig = { ...base };
  const push = (patch: Partial<StyleConfig>) => {
    cur = { ...cur, ...patch };
    candidates.push({ ...cur });
  };

  while (cur.sectionGap > 8 || cur.itemGap > 4) {
    push({ sectionGap: Math.max(8, cur.sectionGap - 2), itemGap: Math.max(4, cur.itemGap - 1) });
  }
  while (cur.marginY > 20 || cur.marginX > 26) {
    push({ marginY: Math.max(20, cur.marginY - 3), marginX: Math.max(26, cur.marginX - 2) });
  }
  while (cur.lineHeight > 1.28) {
    push({ lineHeight: Math.max(1.28, Number((cur.lineHeight - 0.04).toFixed(2))) });
  }
  while (cur.fontSize > 11.5) {
    push({ fontSize: Math.max(11.5, Number((cur.fontSize - 0.5).toFixed(1))) });
  }
  if (cur.sectionGap > 6 || cur.marginY > 18 || cur.lineHeight > 1.24) {
    push({ sectionGap: 6, itemGap: 3, marginY: 18, lineHeight: 1.24 });
  }
  return candidates;
}

export function buildExpansionSteps(base: StyleConfig): StyleConfig[] {
  const candidates: StyleConfig[] = [];
  let cur: StyleConfig = { ...base };
  const push = (patch: Partial<StyleConfig>) => {
    cur = { ...cur, ...patch };
    candidates.push({ ...cur });
  };

  while (cur.sectionGap < 20 || cur.itemGap < 12) {
    push({ sectionGap: Math.min(20, cur.sectionGap + 2), itemGap: Math.min(12, cur.itemGap + 1) });
  }
  while (cur.marginY < 42 || cur.lineHeight < 1.68) {
    push({
      marginY: Math.min(42, cur.marginY + 3),
      lineHeight: Math.min(1.68, Number((cur.lineHeight + 0.04).toFixed(2))),
    });
  }
  while (cur.fontSize < 14.5) {
    push({ fontSize: Math.min(14.5, Number((cur.fontSize + 0.5).toFixed(1))) });
  }
  return candidates;
}
