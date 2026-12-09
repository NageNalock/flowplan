import { parseDocument, DomUtils } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";

export type DailyCategoryCounts = { total: number; done: number };

export type DailyReviewItem = {
  text: string;
  path: string[];
  category: string;
  checked: boolean;
  hasSubtasks: boolean;
  rowId: string;
  /** Cross-day lineage ID if stamped on the task node. */
  taskUid?: string;
  /** First calendar date (YYYY-MM-DD) this task appeared on. */
  originDate: string;
  /** Calendar date (YYYY-MM-DD) this task was completed on, if checked. */
  completedDate: string | null;
  /** Inclusive calendar day span (1 = same day / 当天). */
  durationDays: number;
  /** Number of distinct calendar days this task appeared on up to this day. */
  activeDays: number;
  /** Whether this node was a leaf task (no nested subtasks) on this day. */
  isLeaf: boolean;
};

export type DailyReviewDay = {
  date: string;
  rowIds: string[];
  total: number;
  done: number;
  byCategory: Record<string, DailyCategoryCounts>;
  completedItems: DailyReviewItem[];
  openItems: DailyReviewItem[];
};

export type DailyProjectActivityPoint = {
  date: string;
  doneDelta: number;
  addedDelta: number;
  doneTotal: number;
  leafTotal: number;
};

export type DailyProjectNode = {
  id: string;
  taskUid: string | null;
  text: string;
  originDate: string;
  completedDate: string | null;
  lastSeenDate: string;
  durationDays: number;
  activeDays: number;
  isLeaf: boolean;
  checked: boolean;
  addedAfterStart: boolean;
  subDone: number;
  subTotal: number;
  children: DailyProjectNode[];
};

export type DailyReviewProject = {
  id: string;
  taskUid: string | null;
  title: string;
  category: string;
  /** True when the top-level task has/had subtasks; false for standalone single-leaf tasks. */
  isProject: boolean;
  status: "completed" | "active";
  startDate: string;
  /** Completion date when completed; otherwise latest active/reference date. */
  endDate: string;
  lastActiveDate: string;
  startedBeforeRange: boolean;
  /** Inclusive calendar day span (1 = same day). */
  durationDays: number;
  activeDays: number;
  /** Days elapsed since last completion (or startDate if no completion yet) for active projects. */
  stalledDays: number;
  /** Leaf-only progress (containers automatically delegate progress to their leaf descendants). */
  leafDone: number;
  leafTotal: number;
  /** Number of visible leaves that existed on startDate. */
  initialLeafCount: number;
  /** Number of visible leaves decomposed/added strictly after startDate. */
  addedAfterStart: number;
  /** Leaf completions occurring inside the requested [from, to] review window. */
  inRangeDone: number;
  /** Chronological activity snapshots (for Mini Lifespan Bar). */
  dailyActivity: DailyProjectActivityPoint[];
  /** Merged cross-day subtree (empty for standalone single-leaf tasks). */
  children: DailyProjectNode[];
};

export type DailyProjectTotals = {
  projectCount: number;
  completedProjectCount: number;
  activeProjectCount: number;
  standaloneCount: number;
  completedStandaloneCount: number;
  uniqueDoneLeaves: number;
  uniqueTotalLeaves: number;
  medianDurationDays: number | null;
  longestItem: { id: string; title: string; durationDays: number; status: "completed" | "active"; isProject: boolean } | null;
};

export type DailyDayHtmlInput = {
  date: string;
  rowId: string;
  html: string;
};

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const isEl = (node: ChildNode): node is Element => node.type === "tag";

/** Inclusive calendar days between two YYYY-MM-DD dates (same day => 1). */
export function inclusiveCalendarDays(fromDate: string, toDate: string): number {
  if (!ISO_DAY_RE.test(fromDate) || !ISO_DAY_RE.test(toDate)) return 1;
  if (toDate <= fromDate) return 1;
  const a = Date.parse(`${fromDate}T00:00:00Z`);
  const b = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
}

/** Calendar day difference (same day => 0). */
export function diffCalendarDays(fromDate: string, toDate: string): number {
  if (!ISO_DAY_RE.test(fromDate) || !ISO_DAY_RE.test(toDate)) return 0;
  if (toDate <= fromDate) return 0;
  const a = Date.parse(`${fromDate}T00:00:00Z`);
  const b = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}

function maxDate(a: string, b: string): string {
  return a >= b ? a : b;
}

function normalizeTitle(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function extractOwnLine(li: Element): string {
  const parts: string[] = [];
  for (const child of li.children) {
    if (isEl(child)) {
      if (child.name === "ul" || child.name === "ol" || child.name === "label" || child.name === "input") continue;
      if (child.name === "div") {
        for (const inner of child.children) {
          if (isEl(inner) && (inner.name === "ul" || inner.name === "ol")) continue;
          const t = DomUtils.textContent(inner).replace(/\s+/g, " ").trim();
          if (t) {
            parts.push(t);
            break;
          }
        }
        continue;
      }
      const t = DomUtils.textContent(child).replace(/\s+/g, " ").trim();
      if (t) {
        parts.push(t);
        break;
      }
    } else if (child.type === "text") {
      const t = (child as unknown as { data: string }).data.replace(/\s+/g, " ").trim();
      if (t) parts.push(t);
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

type ParsedTaskNode = {
  uid: string | null;
  originDate: string | null;
  text: string;
  norm: string;
  category: string;
  checked: boolean;
  rowId: string;
  children: ParsedTaskNode[];
};

function parseDayTaskTrees(html: string, rowId: string): ParsedTaskNode[] {
  if (!html || html === "<p></p>") return [];
  const doc = parseDocument(html, { decodeEntities: true });

  const extractList = (nodes: ChildNode[], inheritedCategory: string | null): ParsedTaskNode[] => {
    const out: ParsedTaskNode[] = [];
    for (const node of nodes) {
      if (!isEl(node)) continue;
      if (node.name === "li" && node.attribs["data-type"] === "taskItem") {
        const ownCat = node.attribs["data-category"]?.trim() || null;
        const effectiveCat = inheritedCategory !== null ? inheritedCategory : ownCat || "";
        const text = extractOwnLine(node);
        const status = node.attribs["data-status"];
        const checked = node.attribs["data-checked"] === "true" || status === "cancelled";
        const rawUid = node.attribs["data-task-uid"]?.trim() || null;
        const rawOrigin = node.attribs["data-origin-date"]?.trim() || node.attribs["data-journal-since"]?.trim() || null;
        const originDate = rawOrigin && ISO_DAY_RE.test(rawOrigin) ? rawOrigin : null;
        const children = extractList(node.children, effectiveCat);
        if (text || children.length > 0) {
          out.push({
            uid: rawUid,
            originDate,
            text,
            norm: normalizeTitle(text),
            category: effectiveCat,
            checked,
            rowId,
            children,
          });
        }
        continue;
      }
      out.push(...extractList(node.children, inheritedCategory));
    }
    return out;
  };

  return extractList(doc.children, null);
}

type TrackedNode = {
  id: string;
  uid: string | null;
  text: string;
  norm: string;
  parentId: string | null; // null = root of project
  originDate: string;
  completedDate: string | null;
  lastSeenDate: string;
  activeDates: Set<string>;
  removed: boolean;
  hadChildrenDetached: boolean;
  order: number;
};

type TrackedProject = {
  id: string;
  rootId: string;
  category: string;
  nodes: Map<string, TrackedNode>;
  uidIndex: Map<string, string>; // taskUid -> node.id
  seenDates: Set<string>;
  dailyActivityMap: Map<string, DailyProjectActivityPoint>;
  nextOrder: number;
  extractedChildren: boolean;
  keptAfterExtract: boolean;
  dissolved: boolean;
};

function createTrackedProject(idSeq: () => string, root: ParsedTaskNode, dayDate: string): TrackedProject {
  const projId = idSeq();
  const rootNodeId = idSeq();
  const start = root.originDate ? minDate(root.originDate, dayDate) : dayDate;
  const rootNode: TrackedNode = {
    id: rootNodeId,
    uid: root.uid,
    text: root.text,
    norm: root.norm,
    parentId: null,
    originDate: start,
    completedDate: root.checked ? dayDate : null,
    lastSeenDate: dayDate,
    activeDates: new Set([dayDate]),
    removed: false,
    hadChildrenDetached: false,
    order: 0,
  };
  const nodes = new Map<string, TrackedNode>([[rootNodeId, rootNode]]);
  const uidIndex = new Map<string, string>();
  if (root.uid) uidIndex.set(root.uid, rootNodeId);
  return {
    id: projId,
    rootId: rootNodeId,
    category: root.category,
    nodes,
    uidIndex,
    seenDates: new Set([dayDate]),
    dailyActivityMap: new Map(),
    nextOrder: 1,
    extractedChildren: false,
    keptAfterExtract: false,
    dissolved: false,
  };
}

function collectSubtreeIds(proj: TrackedProject, rootId: string): string[] {
  const childrenByParent = new Map<string, TrackedNode[]>();
  for (const n of proj.nodes.values()) {
    if (n.parentId === null) continue;
    const list = childrenByParent.get(n.parentId) ?? [];
    list.push(n);
    childrenByParent.set(n.parentId, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.order - b.order);
  }

  const out: string[] = [];
  const walk = (id: string) => {
    if (!proj.nodes.has(id)) return;
    out.push(id);
    for (const ch of childrenByParent.get(id) ?? []) {
      walk(ch.id);
    }
  };
  walk(rootId);
  return out;
}

function cleanupEmptyDetachedAncestors(
  proj: TrackedProject,
  startParentId: string | null,
  matchedNodeIdsToday: Set<string>,
) {
  let curId = startParentId;
  while (curId && curId !== proj.rootId) {
    const parent = proj.nodes.get(curId);
    if (!parent) break;
    parent.hadChildrenDetached = true;
    if (
      !matchedNodeIdsToday.has(parent.id) &&
      parent.completedDate === null &&
      getActiveChildren(proj, parent.id).length === 0
    ) {
      parent.removed = true;
      curId = parent.parentId;
    } else {
      break;
    }
  }
}

function rebuildProjectDailyActivity(proj: TrackedProject, cutoffDate: string, inclusive: boolean) {
  proj.dailyActivityMap.clear();
  const root = proj.nodes.get(proj.rootId);
  if (!root) return;
  if (
    proj.extractedChildren &&
    !proj.keptAfterExtract &&
    getActiveChildren(proj, proj.rootId).length === 0 &&
    root.completedDate === null
  ) {
    return;
  }

  const visible = countVisibleLeaves(proj);
  if (visible.leafIds.size === 0) return;

  let startDate = root.originDate;
  const findEarliest = (nodeId: string) => {
    const node = proj.nodes.get(nodeId);
    if (!node) return;
    if (node.originDate < startDate) startDate = node.originDate;
    for (const ch of getActiveChildren(proj, nodeId)) findEarliest(ch.id);
  };
  findEarliest(root.id);

  const visibleLeaves = [...visible.leafIds].map((lid) => proj.nodes.get(lid)!);
  const dates = [...proj.seenDates]
    .filter((d) => (inclusive ? d <= cutoffDate : d < cutoffDate))
    .sort((a, b) => a.localeCompare(b));

  for (const d of dates) {
    let doneDelta = 0;
    let addedDelta = 0;
    let doneTotal = 0;
    let leafTotal = 0;
    for (const leaf of visibleLeaves) {
      if (leaf.originDate <= d) leafTotal++;
      if (leaf.completedDate !== null && leaf.completedDate <= d) doneTotal++;
      if (leaf.completedDate === d) doneDelta++;
      if (d > startDate && leaf.originDate === d) addedDelta++;
    }
    proj.dailyActivityMap.set(d, {
      date: d,
      doneDelta,
      addedDelta,
      doneTotal,
      leafTotal,
    });
  }
}

function getActiveChildren(proj: TrackedProject, parentId: string): TrackedNode[] {
  const res: TrackedNode[] = [];
  for (const n of proj.nodes.values()) {
    if (n.parentId !== parentId) continue;
    if (n.removed && !hasAnyCompletedDescendant(proj, n.id)) continue;
    res.push(n);
  }
  res.sort((a, b) => a.order - b.order);
  return res;
}

function hasAnyCompletedDescendant(proj: TrackedProject, nodeId: string): boolean {
  for (const n of proj.nodes.values()) {
    if (n.parentId !== nodeId) continue;
    if (n.completedDate !== null) return true;
    if (hasAnyCompletedDescendant(proj, n.id)) return true;
  }
  return false;
}

function isProjectCurrentlyCompleted(proj: TrackedProject): boolean {
  const root = proj.nodes.get(proj.rootId)!;
  const counts = computeLeafCounts(proj, root.id);
  if (counts.total === 0) return root.completedDate !== null;
  return counts.done === counts.total;
}

function computeLeafCounts(proj: TrackedProject, nodeId: string): { done: number; total: number } {
  const children = getActiveChildren(proj, nodeId);
  if (children.length === 0) {
    const node = proj.nodes.get(nodeId)!;
    if (node.removed) return { done: 0, total: 0 };
    return { done: node.completedDate !== null ? 1 : 0, total: 1 };
  }
  let done = 0;
  let total = 0;
  for (const ch of children) {
    const sub = computeLeafCounts(proj, ch.id);
    done += sub.done;
    total += sub.total;
  }
  return { done, total };
}

function hasEverHadSubtasks(proj: TrackedProject): boolean {
  return getActiveChildren(proj, proj.rootId).length > 0;
}

function countVisibleLeaves(proj: TrackedProject): { done: number; total: number; leafIds: Set<string> } {
  const leafIds = new Set<string>();
  const walk = (nodeId: string): { done: number; total: number } => {
    const children = getActiveChildren(proj, nodeId);
    if (children.length === 0) {
      const node = proj.nodes.get(nodeId)!;
      if (node.removed) return { done: 0, total: 0 };
      leafIds.add(node.id);
      return { done: node.completedDate !== null ? 1 : 0, total: 1 };
    }
    let done = 0;
    let total = 0;
    for (const ch of children) {
      const sub = walk(ch.id);
      done += sub.done;
      total += sub.total;
    }
    return { done, total };
  };
  const { done, total } = walk(proj.rootId);
  return { done, total, leafIds };
}

export function buildDailyReviewAnalytics(
  dayDocs: DailyDayHtmlInput[],
  range: { from: string; to: string },
  asOfDate: string,
): {
  days: DailyReviewDay[];
  projects: DailyReviewProject[];
  projectTotals: DailyProjectTotals;
} {
  // Group multiple row records that share the same calendar date while keeping chronological order.
  const docsByDate = new Map<string, DailyDayHtmlInput[]>();
  for (const d of dayDocs) {
    if (!ISO_DAY_RE.test(d.date) || d.date > range.to) continue;
    const list = docsByDate.get(d.date) ?? [];
    list.push(d);
    docsByDate.set(d.date, list);
  }
  const sortedDates = [...docsByDate.keys()].sort((a, b) => a.localeCompare(b));

  let seq = 0;
  const nextId = () => `dp_${++seq}`;

  const allProjects: TrackedProject[] = [];
  const rootUidToProject = new Map<string, TrackedProject>();
  const globalUidIndex = new Map<string, { proj: TrackedProject; nodeId: string }>();

  const reviewDaysByDate = new Map<string, DailyReviewDay>();

  const registerNodeUid = (proj: TrackedProject, node: TrackedNode) => {
    if (!node.uid) return;
    proj.uidIndex.set(node.uid, node.id);
    globalUidIndex.set(node.uid, { proj, nodeId: node.id });
    if (node.id === proj.rootId) {
      rootUidToProject.set(node.uid, proj);
    }
  };

  const unregisterNodeUid = (proj: TrackedProject, node: TrackedNode) => {
    if (!node.uid) return;
    if (proj.uidIndex.get(node.uid) === node.id) {
      proj.uidIndex.delete(node.uid);
    }
    const existingGlobal = globalUidIndex.get(node.uid);
    if (existingGlobal && existingGlobal.proj === proj && existingGlobal.nodeId === node.id) {
      globalUidIndex.delete(node.uid);
    }
    if (node.id === proj.rootId && rootUidToProject.get(node.uid) === proj) {
      rootUidToProject.delete(node.uid);
    }
  };

  for (const dayDate of sortedDates) {
    const entries = docsByDate.get(dayDate)!;
    const usedProjectsToday = new Set<string>();
    const matchedNodeIdsToday = new Set<string>();
    const inWindow = dayDate >= range.from && dayDate <= range.to;

    const isSubtreeUntouchedToday = (proj: TrackedProject, nodeId: string): boolean => {
      for (const id of collectSubtreeIds(proj, nodeId)) {
        if (matchedNodeIdsToday.has(id)) return false;
      }
      return true;
    };

    const promoteSubtreeToProject = (
      sourceProj: TrackedProject,
      sourceNodeId: string,
      targetCategory: string,
    ): TrackedProject => {
      const subtreeIds = collectSubtreeIds(sourceProj, sourceNodeId);
      const sourceNode = sourceProj.nodes.get(sourceNodeId)!;
      const oldParentId = sourceNode.parentId;

      const newProj: TrackedProject = {
        id: nextId(),
        rootId: sourceNodeId,
        category: targetCategory || sourceProj.category,
        nodes: new Map(),
        uidIndex: new Map(),
        seenDates: new Set(),
        dailyActivityMap: new Map(),
        nextOrder: 0,
        extractedChildren: false,
        keptAfterExtract: false,
        dissolved: false,
      };

      for (const nid of subtreeIds) {
        const node = sourceProj.nodes.get(nid)!;
        unregisterNodeUid(sourceProj, node);
        sourceProj.nodes.delete(nid);
        if (nid === sourceNodeId) {
          node.parentId = null;
        }
        node.order = newProj.nextOrder++;
        newProj.nodes.set(nid, node);
        registerNodeUid(newProj, node);
        if (nid === sourceNodeId || !node.removed || node.completedDate !== null) {
          for (const d of node.activeDates) newProj.seenDates.add(d);
        }
      }

      allProjects.push(newProj);
      rebuildProjectDailyActivity(newProj, dayDate, false);

      sourceProj.extractedChildren = true;
      sourceProj.keptAfterExtract = matchedNodeIdsToday.has(sourceProj.rootId);
      cleanupEmptyDetachedAncestors(sourceProj, oldParentId, matchedNodeIdsToday);
      rebuildProjectDailyActivity(sourceProj, dayDate, usedProjectsToday.has(sourceProj.id));

      return newProj;
    };

    const transplantSubtree = (
      sourceProj: TrackedProject,
      sourceNodeId: string,
      targetProj: TrackedProject,
      targetParentId: string,
    ): TrackedNode => {
      const subtreeIds = collectSubtreeIds(sourceProj, sourceNodeId);
      const sourceNode = sourceProj.nodes.get(sourceNodeId)!;
      const isMovingWholeProject = sourceNodeId === sourceProj.rootId;
      const oldParentId = sourceNode.parentId;

      for (const nid of subtreeIds) {
        const node = sourceProj.nodes.get(nid)!;
        unregisterNodeUid(sourceProj, node);
        sourceProj.nodes.delete(nid);
        if (nid === sourceNodeId) {
          node.parentId = targetParentId;
        }
        node.order = targetProj.nextOrder++;
        targetProj.nodes.set(nid, node);
        registerNodeUid(targetProj, node);
      }

      if (isMovingWholeProject) {
        sourceProj.dissolved = true;
        sourceProj.dailyActivityMap.clear();
      } else {
        sourceProj.extractedChildren = true;
        sourceProj.keptAfterExtract = matchedNodeIdsToday.has(sourceProj.rootId);
        cleanupEmptyDetachedAncestors(sourceProj, oldParentId, matchedNodeIdsToday);
        rebuildProjectDailyActivity(sourceProj, dayDate, usedProjectsToday.has(sourceProj.id));
      }

      return sourceNode;
    };

    // Helper to match a top-level root task on `dayDate` to an existing tracked project.
    const matchRootProject = (root: ParsedTaskNode, usedToday: Set<string>): TrackedProject | null => {
      // 1. Exact taskUid match against existing top-level projects (handles renaming, reopening, and multi-day gaps)
      if (root.uid) {
        const byUid = rootUidToProject.get(root.uid);
        if (byUid && !byUid.dissolved && !usedToday.has(byUid.id)) return byUid;

        // 1b. Subtree promotion: a previously nested task with this taskUid was outdented to top-level.
        //     Detach its full historical subtree from its former container so lineage stays intact with no double-counting.
        const loc = globalUidIndex.get(root.uid);
        if (
          loc &&
          !loc.proj.dissolved &&
          loc.nodeId !== loc.proj.rootId &&
          isSubtreeUntouchedToday(loc.proj, loc.nodeId)
        ) {
          return promoteSubtreeToProject(loc.proj, loc.nodeId, root.category);
        }
      }
      if (!root.norm) return null;

      // 2. Fallback normalized title match for legacy nodes (without uid) or first rollover after stamping uid.
      //    Prefer the most recently active UNFINISHED project with the same title.
      //    Never merge a brand-new unchecked single-leaf task into an already-completed single-leaf habit!
      for (let i = allProjects.length - 1; i >= 0; i--) {
        const candidate = allProjects[i];
        if (candidate.dissolved || usedToday.has(candidate.id)) continue;
        const candRoot = candidate.nodes.get(candidate.rootId);
        if (!candRoot || candRoot.norm !== root.norm) continue;
        // Skip emptied wrapper containers whose children were all promoted elsewhere.
        if (
          candidate.extractedChildren &&
          !candidate.keptAfterExtract &&
          getActiveChildren(candidate, candidate.rootId).length === 0 &&
          candRoot.completedDate === null
        ) {
          continue;
        }
        // If both have explicit DIFFERENT taskUids, they are distinct tasks even with the same text.
        if (root.uid && candRoot.uid && root.uid !== candRoot.uid) continue;

        const candDone = isProjectCurrentlyCompleted(candidate);
        const candHasSub = hasEverHadSubtasks(candidate);
        const rootHasSub = root.children.length > 0;

        // Active unfinished project or active unfinished single task -> definitely continuation.
        if (!candDone) return candidate;

        // If candidate was a multi-step project and today's root also carries subtasks (or explicit originDate <= candStart),
        // treat as reopening/continuing the same project.
        if (candHasSub && rootHasSub) return candidate;

        // Otherwise candidate was a completed single-leaf task (e.g. daily repeating habit):
        // only link if today's node explicitly declares an originDate pointing back to candidate's startDate.
        if (root.originDate && root.originDate <= candRoot.originDate) return candidate;
      }
      return null;
    };

    let reviewDay: DailyReviewDay | null = null;
    if (inWindow) {
      reviewDay = {
        date: dayDate,
        rowIds: entries.map((e) => e.rowId),
        total: 0,
        done: 0,
        byCategory: {},
        completedItems: [],
        openItems: [],
      };
    }

    for (const entry of entries) {
      const parsedRoots = parseDayTaskTrees(entry.html, entry.rowId);

      for (const root of parsedRoots) {
        let proj = matchRootProject(root, usedProjectsToday);
        const isBrandNewProj = !proj;
        if (!proj) {
          proj = createTrackedProject(nextId, root, dayDate);
          allProjects.push(proj);
          registerNodeUid(proj, proj.nodes.get(proj.rootId)!);
        }
        usedProjectsToday.add(proj.id);

        const beforeLeafState = isBrandNewProj
          ? { done: 0, total: 0, leafIds: new Set<string>() }
          : countVisibleLeaves(proj);
        const beforeCompletedIds = new Set<string>();
        for (const n of proj.nodes.values()) {
          if (n.completedDate !== null) beforeCompletedIds.add(n.id);
        }

        const matchedToday = new Set<string>();
        const newlyCreatedToday = new Set<string>();

        // Update root node
        const rootNode = proj.nodes.get(proj.rootId)!;
        matchedToday.add(rootNode.id);
        matchedNodeIdsToday.add(rootNode.id);
        if (root.text) {
          rootNode.text = root.text;
          rootNode.norm = root.norm;
        }
        if (root.category) proj.category = root.category;
        if (root.uid && !rootNode.uid) {
          rootNode.uid = root.uid;
          registerNodeUid(proj, rootNode);
        }
        if (root.originDate) {
          rootNode.originDate = minDate(rootNode.originDate, root.originDate);
        }
        rootNode.lastSeenDate = dayDate;
        rootNode.activeDates.add(dayDate);
        rootNode.removed = false;
        if (proj.extractedChildren) {
          proj.keptAfterExtract = true;
        }
        if (root.checked) {
          if (!rootNode.completedDate) rootNode.completedDate = dayDate;
        } else {
          rootNode.completedDate = null;
        }
        proj.seenDates.add(dayDate);

        // Emit root item into day timeline if in review range
        const emitTimelineItem = (parsed: ParsedTaskNode, tracked: TrackedNode, ancestorPath: string[]) => {
          if (!reviewDay || !parsed.text) return;
          const cat = proj!.category;
          reviewDay.total++;
          if (parsed.checked) reviewDay.done++;
          const bucket = (reviewDay.byCategory[cat] ??= { total: 0, done: 0 });
          bucket.total++;
          if (parsed.checked) bucket.done++;

          const endRef = parsed.checked ? tracked.completedDate || dayDate : dayDate;
          const item: DailyReviewItem = {
            text: parsed.text,
            path: ancestorPath,
            category: cat,
            checked: parsed.checked,
            hasSubtasks: parsed.children.length > 0,
            rowId: parsed.rowId,
            ...(tracked.uid ? { taskUid: tracked.uid } : {}),
            originDate: tracked.originDate,
            completedDate: parsed.checked ? tracked.completedDate || dayDate : null,
            durationDays: inclusiveCalendarDays(tracked.originDate, endRef),
            activeDays: tracked.activeDates.size,
            isLeaf: parsed.children.length === 0,
          };
          if (parsed.checked) reviewDay.completedItems.push(item);
          else reviewDay.openItems.push(item);
        };

        emitTimelineItem(root, rootNode, []);

        // Recursively match & merge descendant subtasks into `proj`
        const syncChildren = (parsedChildren: ParsedTaskNode[], parentTracked: TrackedNode, ancestorPath: string[]) => {
          for (const child of parsedChildren) {
            let matched: TrackedNode | null = null;

            // 1. Exact taskUid match anywhere inside this project (handles rename & re-parenting)
            if (child.uid) {
              const existingId = proj!.uidIndex.get(child.uid);
              if (existingId && !matchedToday.has(existingId)) {
                matched = proj!.nodes.get(existingId) ?? null;
              }
            }

            // 1b. Cross-project reparent / demotion by exact taskUid:
            //     A task (or entire former top-level project) moved from another project into this parent.
            if (!matched && child.uid) {
              const loc = globalUidIndex.get(child.uid);
              if (
                loc &&
                loc.proj !== proj &&
                !loc.proj.dissolved &&
                isSubtreeUntouchedToday(loc.proj, loc.nodeId)
              ) {
                matched = transplantSubtree(loc.proj, loc.nodeId, proj!, parentTracked.id);
              }
            }

            // 2. Fallback: normalized title match under the same parent (prefer active/unchecked first)
            if (!matched && child.norm) {
              let sameParentMatch: TrackedNode | null = null;
              let anywhereOpenMatch: TrackedNode | null = null;
              for (const cand of proj!.nodes.values()) {
                if (cand.id === proj!.rootId || matchedToday.has(cand.id)) continue;
                if (cand.norm !== child.norm) continue;
                if (child.uid && cand.uid && child.uid !== cand.uid) continue;
                // Don't merge a brand-new unchecked task into a previously completed leaf unless uid matches
                if (!child.checked && cand.completedDate !== null && !child.uid) continue;
                if (cand.parentId === parentTracked.id) {
                  sameParentMatch = cand;
                  break;
                }
                if (!anywhereOpenMatch && cand.completedDate === null) {
                  anywhereOpenMatch = cand;
                }
              }
              matched = sameParentMatch ?? anywhereOpenMatch;
            }

            if (matched) {
              matchedToday.add(matched.id);
              matchedNodeIdsToday.add(matched.id);
              if (child.text) {
                matched.text = child.text;
                matched.norm = child.norm;
              }
              matched.parentId = parentTracked.id;
              if (child.uid && !matched.uid) {
                matched.uid = child.uid;
                registerNodeUid(proj!, matched);
              }
              if (child.originDate) {
                matched.originDate = minDate(matched.originDate, child.originDate);
              }
              matched.lastSeenDate = dayDate;
              matched.activeDates.add(dayDate);
              matched.removed = false;
              if (child.checked) {
                if (!matched.completedDate) matched.completedDate = dayDate;
              } else {
                matched.completedDate = null;
              }
            } else {
              const newId = nextId();
              const childStart = child.originDate ? minDate(child.originDate, dayDate) : dayDate;
              matched = {
                id: newId,
                uid: child.uid,
                text: child.text,
                norm: child.norm,
                parentId: parentTracked.id,
                originDate: childStart,
                completedDate: child.checked ? dayDate : null,
                lastSeenDate: dayDate,
                activeDates: new Set([dayDate]),
                removed: false,
                hadChildrenDetached: false,
                order: proj!.nextOrder++,
              };
              proj!.nodes.set(newId, matched);
              registerNodeUid(proj!, matched);
              matchedToday.add(newId);
              matchedNodeIdsToday.add(newId);
              newlyCreatedToday.add(newId);
            }

            emitTimelineItem(child, matched, ancestorPath);
            if (child.children.length > 0) {
              syncChildren(child.children, matched, child.text ? [...ancestorPath, child.text] : ancestorPath);
            }
          }
        };

        if (root.children.length > 0) {
          syncChildren(root.children, rootNode, root.text ? [root.text] : []);
        }

        // Any previously UNCHECKED node inside this project that did NOT appear today
        // was deleted/replaced by the user — mark `removed = true` so it doesn't inflate open count.
        // Previously COMPLETED nodes are NEVER removed (rollover intentionally drops them!).
        if (!isBrandNewProj) {
          for (const node of proj.nodes.values()) {
            if (node.id === proj.rootId) continue;
            if (matchedToday.has(node.id)) continue;
            if (node.completedDate === null) {
              node.removed = true;
            }
          }
        }

        // Compute per-day activity point for Mini Lifespan Bar
        const afterLeafState = countVisibleLeaves(proj);
        let doneDelta = 0;
        let addedDelta = 0;
        for (const lid of afterLeafState.leafIds) {
          const ln = proj.nodes.get(lid)!;
          if (ln.completedDate === dayDate && !beforeCompletedIds.has(lid)) {
            doneDelta++;
          }
          if (!isBrandNewProj && newlyCreatedToday.has(lid)) {
            addedDelta++;
          }
        }
        const prevPt = proj.dailyActivityMap.get(dayDate);
        proj.dailyActivityMap.set(dayDate, {
          date: dayDate,
          doneDelta: (prevPt?.doneDelta ?? 0) + doneDelta,
          addedDelta: (prevPt?.addedDelta ?? 0) + addedDelta,
          doneTotal: afterLeafState.done,
          leafTotal: afterLeafState.total,
        });
      }
    }

    if (reviewDay && (reviewDay.total > 0 || reviewDay.completedItems.length > 0 || reviewDay.openItems.length > 0)) {
      reviewDaysByDate.set(dayDate, reviewDay);
    }
  }

  // Build final DailyReviewProject list for projects touched in [range.from, range.to]
  const effectiveAsOf = minDate(asOfDate, range.to);
  const projects: DailyReviewProject[] = [];

  for (const proj of allProjects) {
    if (proj.dissolved) continue;
    const root = proj.nodes.get(proj.rootId);
    if (!root) continue;
    // Skip emptied wrapper containers whose active children were all promoted/moved elsewhere.
    if (
      proj.extractedChildren &&
      !proj.keptAfterExtract &&
      getActiveChildren(proj, proj.rootId).length === 0 &&
      root.completedDate === null
    ) {
      continue;
    }
    const isProject = hasEverHadSubtasks(proj);

    // Determine true startDate (earliest originDate across root and active descendants)
    let startDate = root.originDate;
    let lastActiveDate = root.lastSeenDate;
    let latestDoneDate: string | null = null;
    let inRangeDone = 0;
    let touchedInRange = false;

    for (const d of proj.seenDates) {
      if (d >= range.from && d <= range.to) touchedInRange = true;
      if (d > lastActiveDate) lastActiveDate = d;
    }

    // Build merged tree & compute leaf metrics recursively
    let leafDone = 0;
    let leafTotal = 0;
    let initialLeafCount = 0;
    let addedAfterStart = 0;

    // First pass: find earliest startDate across visible nodes so addedAfterStart is accurate
    const findEarliest = (nodeId: string) => {
      const node = proj.nodes.get(nodeId)!;
      if (node.originDate < startDate) startDate = node.originDate;
      for (const ch of getActiveChildren(proj, nodeId)) findEarliest(ch.id);
    };
    findEarliest(root.id);

    const buildNode = (nodeId: string): DailyProjectNode => {
      const node = proj.nodes.get(nodeId)!;
      const activeChildren = getActiveChildren(proj, nodeId);
      const children = activeChildren.map((ch) => buildNode(ch.id));
      const isLeaf = children.length === 0;

      let subDone = 0;
      let subTotal = 0;
      let nodeCompletedDate = node.completedDate;

      if (isLeaf) {
        leafTotal++;
        const isDone = node.completedDate !== null;
        if (isDone) {
          leafDone++;
          if (!latestDoneDate || node.completedDate! > latestDoneDate) latestDoneDate = node.completedDate!;
          if (node.completedDate! >= range.from && node.completedDate! <= range.to) {
            inRangeDone++;
            touchedInRange = true;
          }
        }
        if (node.originDate > startDate) addedAfterStart++;
        else initialLeafCount++;
        if (node.originDate >= range.from && node.originDate <= range.to) touchedInRange = true;
      } else {
        for (const ch of children) {
          subDone += ch.isLeaf ? (ch.checked ? 1 : 0) : ch.subDone;
          subTotal += ch.isLeaf ? 1 : ch.subTotal;
        }
        // Container completion date = latest completion among descendants when all done
        if (subTotal > 0 && subDone === subTotal) {
          let maxChildDone: string | null = nodeCompletedDate;
          for (const ch of children) {
            if (ch.completedDate && (!maxChildDone || ch.completedDate > maxChildDone)) {
              maxChildDone = ch.completedDate;
            }
          }
          nodeCompletedDate = maxChildDone;
        } else {
          nodeCompletedDate = null;
        }
      }

      const endRef = nodeCompletedDate ?? maxDate(node.lastSeenDate, effectiveAsOf);
      return {
        id: node.id,
        taskUid: node.uid,
        text: node.text,
        originDate: node.originDate,
        completedDate: nodeCompletedDate,
        lastSeenDate: node.lastSeenDate,
        durationDays: inclusiveCalendarDays(node.originDate, endRef),
        activeDays: node.activeDates.size,
        isLeaf,
        checked: nodeCompletedDate !== null,
        addedAfterStart: node.originDate > startDate,
        subDone,
        subTotal,
        children,
      };
    };

    const builtRoot = buildNode(root.id);
    if (!touchedInRange || leafTotal === 0) continue;

    const completed = leafDone === leafTotal;
    const endDate = completed
      ? latestDoneDate || builtRoot.completedDate || lastActiveDate
      : maxDate(lastActiveDate, effectiveAsOf);
    const durationDays = inclusiveCalendarDays(startDate, endDate);
    const lastProgressRef = latestDoneDate || startDate;
    const stalledDays = completed ? 0 : diffCalendarDays(lastProgressRef, maxDate(lastActiveDate, effectiveAsOf));

    const dailyActivity = [...proj.dailyActivityMap.values()].sort((a, b) => a.date.localeCompare(b.date));

    projects.push({
      id: proj.id,
      taskUid: root.uid,
      title: root.text,
      category: proj.category,
      isProject,
      status: completed ? "completed" : "active",
      startDate,
      endDate,
      lastActiveDate,
      startedBeforeRange: startDate < range.from,
      durationDays,
      activeDays: proj.seenDates.size,
      stalledDays,
      leafDone,
      leafTotal,
      initialLeafCount,
      addedAfterStart,
      inRangeDone,
      dailyActivity,
      children: builtRoot.children,
    });
  }

  // Default order: most recently active first, then active projects ahead of completed on ties
  projects.sort((a, b) => {
    const byDate = b.lastActiveDate.localeCompare(a.lastActiveDate);
    if (byDate !== 0) return byDate;
    if (a.status !== b.status) return a.status === "active" ? -1 : 1;
    return b.durationDays - a.durationDays;
  });

  // Compute aggregate project totals (unfiltered)
  const completedDurations: number[] = [];
  let projectCount = 0;
  let completedProjectCount = 0;
  let activeProjectCount = 0;
  let standaloneCount = 0;
  let completedStandaloneCount = 0;
  let uniqueDoneLeaves = 0;
  let uniqueTotalLeaves = 0;
  let longestItem: DailyProjectTotals["longestItem"] = null;

  for (const p of projects) {
    uniqueDoneLeaves += p.leafDone;
    uniqueTotalLeaves += p.leafTotal;
    if (p.isProject) {
      projectCount++;
      if (p.status === "completed") completedProjectCount++;
      else activeProjectCount++;
    } else {
      standaloneCount++;
      if (p.status === "completed") completedStandaloneCount++;
    }
    if (p.status === "completed") {
      completedDurations.push(p.durationDays);
    }
    if (!longestItem || p.durationDays > longestItem.durationDays) {
      longestItem = {
        id: p.id,
        title: p.title,
        durationDays: p.durationDays,
        status: p.status,
        isProject: p.isProject,
      };
    }
  }

  let medianDurationDays: number | null = null;
  if (completedDurations.length > 0) {
    completedDurations.sort((a, b) => a - b);
    const mid = Math.floor(completedDurations.length / 2);
    medianDurationDays =
      completedDurations.length % 2 === 1
        ? completedDurations[mid]
        : Math.round(((completedDurations[mid - 1] + completedDurations[mid]) / 2) * 10) / 10;
  }

  const days = [...reviewDaysByDate.values()].sort((a, b) => b.date.localeCompare(a.date));

  return {
    days,
    projects,
    projectTotals: {
      projectCount,
      completedProjectCount,
      activeProjectCount,
      standaloneCount,
      completedStandaloneCount,
      uniqueDoneLeaves,
      uniqueTotalLeaves,
      medianDurationDays,
      longestItem,
    },
  };
}
