// Infinite-depth Daily TODO Outliner extension for Flowplan's TipTap editor.
// Provides:
// - Grouped category headers (Decoration.widget) & instant category filtering
// - Per-branch collapse / expand with localStorage persistence (default: all expanded)
// - Workflowy-style infinite-depth Zoom / Hoist with breadcrumbs
// - Live subtree progress pills & hover micro-actions (+ subtask, zoom, category)
// - Bottom-up auto-check parent when all subtasks finish (atomic with Undo/Yjs)
// - Keyboard shortcuts: Mod-Shift-Enter (add subtask), Alt-ArrowUp/Down (move subtree),
//   Mod-. (toggle fold), Mod-Shift-ArrowRight / Left (zoom in / out)
import { Extension } from "@tiptap/core";
import { Fragment, Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { AttrStep, Mapping, ReplaceAroundStep } from "@tiptap/pm/transform";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { categoryColorVars, type DailyCategory } from "./daily-categories";

export type DailyOutlineLabels = {
  uncategorized: string;
  addSubtask: string;
  zoomIn: string;
  setCategory: string;
  fold: string;
  unfold: string;
  addInCategory: string;
};

export type DailyOutlineSnapshot = {
  zoomPos: number | null;
  zoomTitle: string | null;
  zoomCategory: string | null;
  breadcrumbs: { pos: number | null; label: string }[];
  zoomCounts: { total: number; done: number } | null;
  categoryCounts: Record<string, { total: number; done: number }>;
  totalCounts: { total: number; done: number };
  hasAnyCategorized: boolean;
  hasCollapsible: boolean;
  allCollapsed: boolean;
};

export type DailyOutlineCategoryTarget = {
  pos: number;
  currentCategory: string | null;
  anchor: DOMRect;
};

export type DailyOutlineConfig = {
  rowId: string;
  dayDate?: string; // YYYY-MM-DD of the day record (used to stamp originDate on newly created tasks)
  rootLabel: string;
  categories: DailyCategory[];
  activeCategory: string | null; // null = all, "__none__" = uncategorized, or category.id
  hideCompleted: boolean;
  editable: boolean;
  labels: DailyOutlineLabels;
  onStateChange?: (snapshot: DailyOutlineSnapshot) => void;
  onRequestCategoryMenu?: (target: DailyOutlineCategoryTarget) => void;
};

export type DailyOutlineOptions = {
  getConfig: () => DailyOutlineConfig | null;
};

type OutlineMeta =
  | { type: "toggleFold"; pos: number }
  | { type: "unfold"; pos: number }
  | { type: "collapseAll" }
  | { type: "expandAll" }
  | { type: "setZoom"; pos: number | null }
  | { type: "syncConfig" };

type OutlinePluginState = {
  collapsed: Set<number>;
  zoomPos: number | null;
  configRevision: number;
};

type TaskInfo = {
  pos: number;
  node: PMNode;
  depth: number; // 0 = top-level taskItem, 1 = child, 2 = grandchild...
  parentTaskPos: number | null;
  effectiveCategory: string; // "" for uncategorized
  ownText: string;
  checked: boolean;
  hasChildren: boolean;
  subTotal: number;
  subDone: number;
  firstParaEndPos: number | null;
  fingerprint: string;
};

export const dailyOutlineKey = new PluginKey<OutlinePluginState>("dailyOutline");
const FOLD_STORAGE_PREFIX = "flowplan:daily-fold:";
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Generates a compact, collision-resistant cross-day task lineage ID. */
export function makeTaskUid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `t_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }
  return `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function taskOwnText(node: PMNode): string {
  const first = node.firstChild;
  if (first && first.type.name === "paragraph") {
    return first.textContent.replace(/\s+/g, " ").trim();
  }
  return node.textContent.replace(/\s+/g, " ").trim();
}

function taskIsChecked(node: PMNode): boolean {
  return !!node.attrs.checked || node.attrs.status === "cancelled";
}

function taskHasChildren(node: PMNode): boolean {
  if (node.childCount > 1) return true;
  for (let i = 0; i < node.childCount; i++) {
    const t = node.child(i).type.name;
    if (t === "taskList" || t === "bulletList" || t === "orderedList") return true;
  }
  return false;
}

function readStoredFolds(rowId: string): Set<string> {
  if (typeof window === "undefined" || !rowId) return new Set();
  try {
    const raw = window.localStorage.getItem(`${FOLD_STORAGE_PREFIX}${rowId}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function writeStoredFolds(rowId: string, fingerprints: string[]) {
  if (typeof window === "undefined" || !rowId) return;
  try {
    if (!fingerprints.length) window.localStorage.removeItem(`${FOLD_STORAGE_PREFIX}${rowId}`);
    else window.localStorage.setItem(`${FOLD_STORAGE_PREFIX}${rowId}`, JSON.stringify(fingerprints.slice(0, 200)));
  } catch {
    // Ignore storage quota errors
  }
}

function analyzeDoc(doc: PMNode): {
  tasks: TaskInfo[];
  byPos: Map<number, TaskInfo>;
  categoryCounts: Record<string, { total: number; done: number }>;
  totalCounts: { total: number; done: number };
  hasAnyCategorized: boolean;
} {
  const tasks: TaskInfo[] = [];
  const byPos = new Map<number, TaskInfo>();
  const categoryCounts: Record<string, { total: number; done: number }> = {};
  const totalCounts = { total: 0, done: 0 };
  let hasAnyCategorized = false;

  const visit = (
    node: PMNode,
    pos: number,
    taskDepth: number,
    parentTaskPos: number | null,
    inheritedCategory: string | null,
    pathPrefix: string,
  ): { total: number; done: number } => {
    let subTotal = 0;
    let subDone = 0;

    if (node.type.name === "taskItem") {
      const ownCat = typeof node.attrs.category === "string" && node.attrs.category.trim() ? node.attrs.category.trim() : "";
      const effectiveCategory = inheritedCategory !== null ? inheritedCategory : ownCat;
      if (inheritedCategory === null && ownCat) hasAnyCategorized = true;

      const ownText = taskOwnText(node);
      const checked = taskIsChecked(node);
      const hasChildren = taskHasChildren(node);
      const firstChild = node.firstChild;
      const firstParaEndPos =
        firstChild && firstChild.type.name === "paragraph" ? pos + firstChild.nodeSize : null;
      const fingerprint = pathPrefix ? `${pathPrefix} > ${ownText || `#${pos}`}` : ownText || `#${pos}`;

      const info: TaskInfo = {
        pos,
        node,
        depth: taskDepth,
        parentTaskPos,
        effectiveCategory,
        ownText,
        checked,
        hasChildren,
        subTotal: 0,
        subDone: 0,
        firstParaEndPos,
        fingerprint,
      };
      tasks.push(info);
      byPos.set(pos, info);

      if (ownText) {
        totalCounts.total++;
        if (checked) totalCounts.done++;
        const bucket = (categoryCounts[effectiveCategory] ??= { total: 0, done: 0 });
        bucket.total++;
        if (checked) bucket.done++;
      }

      let childOffset = pos + 1;
      for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        const res = visit(child, childOffset, taskDepth + 1, pos, effectiveCategory, fingerprint);
        subTotal += res.total;
        subDone += res.done;
        childOffset += child.nodeSize;
      }

      info.subTotal = subTotal;
      info.subDone = subDone;

      return {
        total: subTotal + (ownText ? 1 : 0),
        done: subDone + (ownText && checked ? 1 : 0),
      };
    }

    let childOffset = pos === -1 ? 0 : pos + 1;
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      const res = visit(child, childOffset, taskDepth, parentTaskPos, inheritedCategory, pathPrefix);
      subTotal += res.total;
      subDone += res.done;
      childOffset += child.nodeSize;
    }
    return { total: subTotal, done: subDone };
  };

  visit(doc, -1, 0, null, null, "");
  return { tasks, byPos, categoryCounts, totalCounts, hasAnyCategorized };
}

/**
 * Pure appendTransaction helper (exported for unit tests):
 * 1. Strips redundant `category` attrs on nested taskItems (only top-level tasks hold category).
 * 2. Bottom-up auto-check parent: when all direct child taskItems of a parent are checked,
 *    automatically checks the parent (cascading upward). When any direct child is open
 *    under a checked parent (and the parent wasn't just explicitly checked for downward cascade),
 *    automatically unchecks the parent.
 */
export function reconcileParentTasks(
  transactions: readonly Transaction[],
  oldState: EditorState,
  newState: EditorState,
  dayDate?: string,
): Transaction | null {
  const own = transactions.filter((tr) => tr.docChanged && !tr.getMeta(ySyncPluginKey));
  if (!own.length) return null;

  const validDay = dayDate && ISO_DAY_RE.test(dayDate) ? dayDate : null;

  const mapping = new Mapping();
  for (const tr of transactions) mapping.appendMapping(tr.mapping);

  // Map old taskItem states to new positions so we know which items explicitly changed.
  // Use `mapping.map(pos)` because `setNodeMarkup` emits a ReplaceAroundStep whose
  // `mapResult(pos).deleted` is true even when the node was updated in-place.
  const oldCheckedAtNewPos = new Map<number, boolean>();
  let oldTaskCount = 0;
  oldState.doc.descendants((node, pos) => {
    if (node.type.name === "taskItem") {
      oldTaskCount++;
      const mapped = mapping.map(pos);
      if (newState.doc.nodeAt(mapped)?.type.name === "taskItem") {
        oldCheckedAtNewPos.set(mapped, taskIsChecked(node));
      }
    }
    return true;
  });

  const justChecked = new Set<number>();
  const justUnchecked = new Set<number>();
  let newTaskCount = 0;
  const postOrder: { pos: number; node: PMNode; depth: number; directChildPositions: number[] }[] = [];

  const collect = (node: PMNode, pos: number, taskDepth: number) => {
    if (node.type.name === "taskItem") {
      newTaskCount++;
      const nowChecked = taskIsChecked(node);
      const prevChecked = oldCheckedAtNewPos.get(pos);
      if (prevChecked === false && nowChecked) justChecked.add(pos);
      if (prevChecked === true && !nowChecked) justUnchecked.add(pos);

      const directChildPositions: number[] = [];
      let childOffset = pos + 1;
      for (let i = 0; i < node.childCount; i++) {
        const child = node.child(i);
        if (child.type.name === "taskList") {
          let itemOffset = childOffset + 1;
          for (let j = 0; j < child.childCount; j++) {
            const sub = child.child(j);
            if (sub.type.name === "taskItem") {
              directChildPositions.push(itemOffset);
              collect(sub, itemOffset, taskDepth + 1);
            }
            itemOffset += sub.nodeSize;
          }
        } else {
          collect(child, childOffset, taskDepth + 1);
        }
        childOffset += child.nodeSize;
      }
      postOrder.push({ pos, node, depth: taskDepth, directChildPositions });
      return;
    }

    let childOffset = pos === -1 ? 0 : pos + 1;
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      collect(child, childOffset, taskDepth);
      childOffset += child.nodeSize;
    }
  };
  collect(newState.doc, -1, 0);

  const structureChanged =
    newTaskCount !== oldTaskCount ||
    own.some((tr) => tr.steps.some((s) => !(s instanceof AttrStep || s instanceof ReplaceAroundStep)));
  const tr = newState.tr;
  const effectiveChecked = new Map<number, boolean>();
  for (const entry of postOrder) {
    effectiveChecked.set(entry.pos, taskIsChecked(entry.node));
  }

  const seenUids = new Set<string>();
  const hasUidAttr = !!newState.schema.nodes.taskItem?.spec.attrs?.taskUid;
  const hasOriginAttr = !!newState.schema.nodes.taskItem?.spec.attrs?.originDate;

  for (const entry of postOrder) {
    const { pos, node, depth, directChildPositions } = entry;
    let nextAttrs = node.attrs;
    let changed = false;

    // 1. Nested tasks inherit category from their top-level ancestor.
    if (depth > 0 && nextAttrs.category) {
      nextAttrs = { ...nextAttrs, category: null };
      changed = true;
    }

    // 1b. Stamp invisible cross-day lineage (`taskUid` + `originDate`) on tasks
    //     edited inside a Daily TODO day record, and disambiguate pasted duplicates.
    if (validDay && hasUidAttr && hasOriginAttr) {
      const ownText = taskOwnText(node);
      const existingUid = typeof nextAttrs.taskUid === "string" && nextAttrs.taskUid ? nextAttrs.taskUid : null;
      const existingOrigin =
        typeof nextAttrs.originDate === "string" && ISO_DAY_RE.test(nextAttrs.originDate)
          ? nextAttrs.originDate
          : null;

      if (existingUid && seenUids.has(existingUid)) {
        // Duplicate UID (e.g. copy-pasted task within the same day) -> mint fresh lineage.
        const freshUid = makeTaskUid();
        seenUids.add(freshUid);
        nextAttrs = { ...nextAttrs, taskUid: freshUid, originDate: validDay };
        changed = true;
      } else if (existingUid) {
        seenUids.add(existingUid);
        if (!existingOrigin) {
          nextAttrs = { ...nextAttrs, originDate: validDay };
          changed = true;
        }
      } else if (ownText || directChildPositions.length > 0) {
        const freshUid = makeTaskUid();
        seenUids.add(freshUid);
        nextAttrs = { ...nextAttrs, taskUid: freshUid, originDate: existingOrigin || validDay };
        changed = true;
      }
    }

    // 2. Bottom-up parent <-> child completion synchronization.
    if (directChildPositions.length > 0) {
      const curChecked = effectiveChecked.get(pos) === true;
      const allChildrenDone = directChildPositions.every((cPos) => effectiveChecked.get(cPos) === true);
      const anyChildOpen = directChildPositions.some((cPos) => effectiveChecked.get(cPos) === false);

      if (!curChecked && allChildrenDone && !justUnchecked.has(pos) && (justChecked.size > 0 || structureChanged)) {
        nextAttrs = { ...nextAttrs, checked: true, status: null, symbol: null };
        effectiveChecked.set(pos, true);
        changed = true;
      } else if (curChecked && anyChildOpen && !justChecked.has(pos)) {
        nextAttrs = { ...nextAttrs, checked: false, status: null, symbol: null };
        effectiveChecked.set(pos, false);
        changed = true;
      }
    }

    if (changed) {
      tr.setNodeMarkup(pos, undefined, nextAttrs);
    }
  }

  return tr.docChanged ? tr : null;
}

function enclosingTaskPos(state: EditorState, pos: number): number | null {
  if (pos < 0 || pos > state.doc.content.size) return null;
  const $pos = state.doc.resolve(pos);
  for (let d = $pos.depth; d >= 1; d--) {
    if ($pos.node(d).type.name === "taskItem") return $pos.before(d);
  }
  return null;
}

function categoryOrderRank(cat: string, order: readonly string[]): number {
  if (!cat) return order.length + 1;
  const idx = order.indexOf(cat);
  return idx >= 0 ? idx : order.length;
}

/**
 * Inserts a new top-level taskItem into the appropriate category group inside
 * the live editor (instant 0ms feedback + atomic Undo).
 */
export function insertTopLevelTask(
  view: EditorView,
  text: string,
  categoryId: string | null,
  categoryOrder: readonly string[],
  focusNew = false,
): boolean {
  const { state } = view;
  const { doc, schema } = state;
  const taskListType = schema.nodes.taskList;
  const taskItemType = schema.nodes.taskItem;
  const paraType = schema.nodes.paragraph;
  if (!taskListType || !taskItemType || !paraType) return false;

  const cleanCat = categoryId && categoryId !== "__none__" ? categoryId : null;
  const para = paraType.create(null, text ? schema.text(text) : null);
  const newItem = taskItemType.create({ checked: false, category: cleanCat }, [para]);

  // Find first top-level taskList.
  let listPos = -1;
  let listNode: PMNode | null = null;
  let offset = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    if (child.type.name === "taskList") {
      listPos = offset;
      listNode = child;
      break;
    }
    offset += child.nodeSize;
  }

  const tr = state.tr;
  let insertedItemPos = 0;

  if (!listNode || listPos < 0) {
    const isEmpty = doc.textContent.trim().length === 0 && doc.childCount === 1 && doc.firstChild?.type.name === "paragraph";
    const freshList = taskListType.create(null, [newItem]);
    if (isEmpty) {
      tr.replaceWith(0, doc.content.size, freshList);
      insertedItemPos = 1;
    } else {
      const end = doc.content.size;
      tr.insert(end, freshList);
      insertedItemPos = end + 1;
    }
  } else {
    const items: PMNode[] = [];
    listNode.forEach((c) => items.push(c));
    const targetCat = cleanCat || "";
    const targetRank = categoryOrderRank(targetCat, categoryOrder);

    let insertIdx = items.length;
    let lastSame = -1;
    for (let i = 0; i < items.length; i++) {
      const c = typeof items[i].attrs.category === "string" && items[i].attrs.category ? (items[i].attrs.category as string) : "";
      if (c === targetCat) lastSame = i;
    }
    if (lastSame >= 0) {
      insertIdx = lastSame + 1;
    } else {
      const firstAfter = items.findIndex((item) => {
        const c = typeof item.attrs.category === "string" && item.attrs.category ? (item.attrs.category as string) : "";
        return categoryOrderRank(c, categoryOrder) > targetRank;
      });
      insertIdx = firstAfter >= 0 ? firstAfter : items.length;
    }

    // Compute exact document offset inside listNode where insertIdx falls.
    let insertPos = listPos + 1;
    for (let i = 0; i < insertIdx; i++) insertPos += items[i].nodeSize;
    tr.insert(insertPos, newItem);
    insertedItemPos = insertPos;
  }

  if (focusNew) {
    const caretPos = insertedItemPos + 2 + text.length;
    tr.setSelection(TextSelection.create(tr.doc, Math.min(caretPos, tr.doc.content.size)));
    tr.scrollIntoView();
  }
  view.dispatch(tr);
  if (focusNew) view.focus();
  return true;
}

/**
 * Inserts a new unchecked child subtask inside `parentPos`'s nested taskList,
 * automatically unfolding `parentPos` and optionally focusing the new subtask.
 */
export function addSubtaskAt(
  view: EditorView,
  parentPos: number,
  initialText = "",
  focusNew = true,
): boolean {
  const { state } = view;
  const parentNode = state.doc.nodeAt(parentPos);
  if (!parentNode || parentNode.type.name !== "taskItem") return false;
  const { schema } = state;
  const taskListType = schema.nodes.taskList;
  const taskItemType = schema.nodes.taskItem;
  const paraType = schema.nodes.paragraph;
  if (!taskListType || !taskItemType || !paraType) return false;

  const para = paraType.create(null, initialText ? schema.text(initialText) : null);
  const newItem = taskItemType.create({ checked: false, category: null }, [para]);

  // Look for an existing direct child taskList inside parentNode.
  let existingListPos = -1;
  let existingListNode: PMNode | null = null;
  let offset = parentPos + 1;
  for (let i = 0; i < parentNode.childCount; i++) {
    const child = parentNode.child(i);
    if (child.type.name === "taskList") {
      existingListPos = offset;
      existingListNode = child;
    }
    offset += child.nodeSize;
  }

  const tr = state.tr;
  let insertedItemPos = 0;

  if (existingListNode && existingListPos >= 0) {
    const insertPos = existingListPos + existingListNode.nodeSize - 1;
    tr.insert(insertPos, newItem);
    insertedItemPos = insertPos;
  } else {
    const insertPos = parentPos + parentNode.nodeSize - 1;
    const nestedList = taskListType.create(null, [newItem]);
    tr.insert(insertPos, nestedList);
    insertedItemPos = insertPos + 1;
  }

  tr.setMeta(dailyOutlineKey, { type: "unfold", pos: parentPos } satisfies OutlineMeta);
  if (focusNew) {
    const caretPos = insertedItemPos + 2 + initialText.length;
    tr.setSelection(TextSelection.create(tr.doc, Math.min(caretPos, tr.doc.content.size)));
    tr.scrollIntoView();
  }
  view.dispatch(tr);
  if (focusNew) view.focus();
  return true;
}

/**
 * Sets a top-level task's category AND smoothly relocates it (along with its
 * entire nested subtree) into that category's contiguous group in one atomic tx.
 */
export function setTaskCategoryAndGroup(
  view: EditorView,
  topTaskPos: number,
  nextCategory: string | null,
  categoryOrder: readonly string[],
): boolean {
  const { state } = view;
  const { doc } = state;
  const node = doc.nodeAt(topTaskPos);
  if (!node || node.type.name !== "taskItem") return false;

  const $pos = doc.resolve(topTaskPos);
  if ($pos.depth !== 1 || $pos.parent.type.name !== "taskList") {
    // Fallback: just update markup if somehow not directly in root taskList.
    view.dispatch(state.tr.setNodeMarkup(topTaskPos, undefined, { ...node.attrs, category: nextCategory }));
    return true;
  }

  const listPos = $pos.before(1);
  const listNode = $pos.parent;
  const targetCat = nextCategory || "";
  const updatedNode = node.type.create({ ...node.attrs, category: nextCategory }, node.content, node.marks);

  const items: PMNode[] = [];
  let sourceIdx = -1;
  let offset = listPos + 1;
  for (let i = 0; i < listNode.childCount; i++) {
    const child = listNode.child(i);
    if (offset === topTaskPos) sourceIdx = i;
    items.push(child);
    offset += child.nodeSize;
  }
  if (sourceIdx < 0) return false;

  const currentCat = typeof node.attrs.category === "string" && node.attrs.category ? node.attrs.category : "";
  if (currentCat === targetCat) return true;

  items.splice(sourceIdx, 1);
  const targetRank = categoryOrderRank(targetCat, categoryOrder);

  let insertIdx = items.length;
  let lastSame = -1;
  for (let i = 0; i < items.length; i++) {
    const c = typeof items[i].attrs.category === "string" && items[i].attrs.category ? (items[i].attrs.category as string) : "";
    if (c === targetCat) lastSame = i;
  }
  if (lastSame >= 0) {
    insertIdx = lastSame + 1;
  } else {
    const firstAfter = items.findIndex((item) => {
      const c = typeof item.attrs.category === "string" && item.attrs.category ? (item.attrs.category as string) : "";
      return categoryOrderRank(c, categoryOrder) > targetRank;
    });
    insertIdx = firstAfter >= 0 ? firstAfter : items.length;
  }

  items.splice(insertIdx, 0, updatedNode);
  const nextList = listNode.type.create(listNode.attrs, Fragment.fromArray(items), listNode.marks);
  const tr = state.tr.replaceWith(listPos, listPos + listNode.nodeSize, nextList);
  view.dispatch(tr);
  return true;
}

/**
 * Moves the current taskItem (along with its entire nested subtree) up or down
 * among its siblings (`Alt+ArrowUp` / `Alt+ArrowDown`). At top-level, stays
 * within the same category group so grouped sections stay clean.
 */
export function moveTaskSibling(view: EditorView, direction: -1 | 1): boolean {
  const { state } = view;
  const { $from } = state.selection;
  let itemDepth = -1;
  for (let d = $from.depth; d >= 1; d--) {
    if ($from.node(d).type.name === "taskItem") {
      itemDepth = d;
      break;
    }
  }
  if (itemDepth < 2) return false;

  const listDepth = itemDepth - 1;
  const listNode = $from.node(listDepth);
  if (listNode.type.name !== "taskList") return false;

  const idx = $from.index(listDepth);
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= listNode.childCount) return false;

  const currentItem = listNode.child(idx);
  const neighborItem = listNode.child(targetIdx);

  // At top-level, don't cross into a different category group during Alt+Arrow reorder.
  if (listDepth === 1) {
    const curCat = currentItem.attrs.category || "";
    const nbrCat = neighborItem.attrs.category || "";
    if (curCat !== nbrCat) return false;
  }

  const listPos = $from.before(listDepth);
  const relOffset = $from.pos - $from.before(itemDepth);

  const items: PMNode[] = [];
  listNode.forEach((c) => items.push(c));
  items[idx] = neighborItem;
  items[targetIdx] = currentItem;

  const nextList = listNode.type.create(listNode.attrs, Fragment.fromArray(items), listNode.marks);
  const tr = state.tr.replaceWith(listPos, listPos + listNode.nodeSize, nextList);

  let newItemPos = listPos + 1;
  for (let i = 0; i < targetIdx; i++) newItemPos += items[i].nodeSize;
  const nextCaret = Math.min(newItemPos + relOffset, tr.doc.content.size);
  tr.setSelection(TextSelection.create(tr.doc, nextCaret));
  tr.scrollIntoView();
  view.dispatch(tr);
  return true;
}

export function toggleFoldAt(view: EditorView, pos: number) {
  view.dispatch(view.state.tr.setMeta(dailyOutlineKey, { type: "toggleFold", pos } satisfies OutlineMeta));
}

export function collapseAllTasks(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(dailyOutlineKey, { type: "collapseAll" } satisfies OutlineMeta));
}

export function expandAllTasks(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(dailyOutlineKey, { type: "expandAll" } satisfies OutlineMeta));
}

export function setZoomPos(view: EditorView, pos: number | null) {
  view.dispatch(view.state.tr.setMeta(dailyOutlineKey, { type: "setZoom", pos } satisfies OutlineMeta));
}

export function zoomOutOneLevel(view: EditorView): boolean {
  const pluginState = dailyOutlineKey.getState(view.state);
  if (!pluginState || pluginState.zoomPos === null) return false;
  const { byPos } = analyzeDoc(view.state.doc);
  const cur = byPos.get(pluginState.zoomPos);
  setZoomPos(view, cur?.parentTaskPos ?? null);
  return true;
}

export function syncDailyOutline(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(dailyOutlineKey, { type: "syncConfig" } satisfies OutlineMeta));
}

function buildSnapshot(
  doc: PMNode,
  pluginState: OutlinePluginState,
  config: DailyOutlineConfig,
): DailyOutlineSnapshot {
  const { tasks, byPos, categoryCounts, totalCounts, hasAnyCategorized } = analyzeDoc(doc);
  const collapsible = tasks.filter((t) => t.hasChildren);
  const allCollapsed =
    collapsible.length > 0 && collapsible.every((t) => pluginState.collapsed.has(t.pos));

  let zoomPos = pluginState.zoomPos;
  let zoomTitle: string | null = null;
  let zoomCategory: string | null = null;
  let zoomCounts: { total: number; done: number } | null = null;
  const breadcrumbs: { pos: number | null; label: string }[] = [{ pos: null, label: config.rootLabel }];

  if (zoomPos !== null) {
    const target = byPos.get(zoomPos);
    if (!target) {
      zoomPos = null;
    } else {
      zoomTitle = target.ownText || "…";
      zoomCategory = target.effectiveCategory || null;
      zoomCounts = {
        total: target.subTotal > 0 ? target.subTotal : target.ownText ? 1 : 0,
        done: target.subTotal > 0 ? target.subDone : target.ownText && target.checked ? 1 : 0,
      };
      const chain: TaskInfo[] = [];
      let cursor: TaskInfo | undefined = target;
      while (cursor) {
        chain.unshift(cursor);
        cursor = cursor.parentTaskPos !== null ? byPos.get(cursor.parentTaskPos) : undefined;
      }
      for (const item of chain) {
        breadcrumbs.push({ pos: item.pos, label: item.ownText || "…" });
      }
    }
  }

  return {
    zoomPos,
    zoomTitle,
    zoomCategory,
    breadcrumbs,
    zoomCounts,
    categoryCounts,
    totalCounts,
    hasAnyCategorized,
    hasCollapsible: collapsible.length > 0,
    allCollapsed,
  };
}

function buildDecorations(
  state: EditorState,
  pluginState: OutlinePluginState,
  config: DailyOutlineConfig,
): DecorationSet {
  const { doc } = state;
  const { tasks, byPos, hasAnyCategorized } = analyzeDoc(doc);
  const decorations: Decoration[] = [];

  const catMap = new Map<string, DailyCategory>();
  for (const c of config.categories) catMap.set(c.id, c);

  // Determine zoom ancestor chain if zoomed in.
  const zoomTarget = pluginState.zoomPos !== null ? byPos.get(pluginState.zoomPos) ?? null : null;
  const zoomPos = zoomTarget ? zoomTarget.pos : null;
  const zoomTaskAncestors = new Set<number>();
  const zoomListAncestors = new Set<number>();
  if (zoomTarget) {
    const $z = doc.resolve(zoomTarget.pos);
    for (let d = 1; d <= $z.depth; d++) {
      const n = $z.node(d);
      const p = $z.before(d);
      if (n.type.name === "taskItem") zoomTaskAncestors.add(p);
      if (n.type.name === "taskList") zoomListAncestors.add(p);
    }
  }

  // 1. Zoom hiding for top-level blocks and non-ancestor siblings along the zoom path.
  if (zoomTarget && zoomPos !== null) {
    let offset = 0;
    for (let i = 0; i < doc.childCount; i++) {
      const child = doc.child(i);
      if (child.type.name === "taskList" && zoomListAncestors.has(offset)) {
        decorations.push(Decoration.node(offset, offset + child.nodeSize, { class: "is-zoom-ancestor" }));
      } else {
        decorations.push(Decoration.node(offset, offset + child.nodeSize, { class: "is-zoom-hidden" }));
      }
      offset += child.nodeSize;
    }

    // Mark nested ancestor taskLists and hide sibling taskItems along the zoom path.
    doc.descendants((node, pos) => {
      if (node.type.name === "taskList" && zoomListAncestors.has(pos)) {
        if (pos > 0) decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "is-zoom-ancestor" }));
        let itemPos = pos + 1;
        for (let i = 0; i < node.childCount; i++) {
          const item = node.child(i);
          if (itemPos === zoomPos) {
            decorations.push(Decoration.node(itemPos, itemPos + item.nodeSize, { class: "is-zoom-root" }));
          } else if (zoomTaskAncestors.has(itemPos)) {
            decorations.push(Decoration.node(itemPos, itemPos + item.nodeSize, { class: "is-zoom-ancestor" }));
          } else {
            decorations.push(Decoration.node(itemPos, itemPos + item.nodeSize, { class: "is-zoom-hidden" }));
          }
          itemPos += item.nodeSize;
        }
      }
      return true;
    });
  }

  // 2. Grouped View headers at root (when not zoomed).
  if (zoomPos === null) {
    const showGroupHeaders = hasAnyCategorized || config.activeCategory !== null;
    let blockOffset = 0;
    for (let i = 0; i < doc.childCount; i++) {
      const child = doc.child(i);
      if (child.type.name === "taskList") {
        // Compute contiguous runs of top-level taskItems by category.
        type Run = { catId: string; firstPos: number; total: number; done: number; open: number };
        const runs: Run[] = [];
        let itemPos = blockOffset + 1;
        for (let j = 0; j < child.childCount; j++) {
          const item = child.child(j);
          const info = byPos.get(itemPos);
          if (info) {
            const catId = info.effectiveCategory;
            const itemTotal = (info.ownText ? 1 : 0) + info.subTotal;
            const itemDone = (info.ownText && info.checked ? 1 : 0) + info.subDone;
            const prev = runs[runs.length - 1];
            if (prev && prev.catId === catId) {
              prev.total += itemTotal;
              prev.done += itemDone;
              prev.open += itemTotal - itemDone;
            } else {
              runs.push({
                catId,
                firstPos: itemPos,
                total: itemTotal,
                done: itemDone,
                open: itemTotal - itemDone,
              });
            }
          }
          itemPos += item.nodeSize;
        }

        if (showGroupHeaders) {
          for (const run of runs) {
            const matchesFilter =
              config.activeCategory === null ||
              (config.activeCategory === "__none__" ? run.catId === "" : run.catId === config.activeCategory);
            if (!matchesFilter) continue;
            if (config.hideCompleted && run.total > 0 && run.open === 0) continue;

            const cat = run.catId ? catMap.get(run.catId) : null;
            const catName = cat ? cat.name : config.labels.uncategorized;
            const colors = categoryColorVars(cat?.color ?? "gray");
            const catOrder = config.categories.map((c) => c.id);

            decorations.push(
              Decoration.widget(
                run.firstPos,
                (view) => {
                  const li = document.createElement("li");
                  li.className = "daily-cat-group-header";
                  li.setAttribute("contenteditable", "false");
                  li.setAttribute("data-cat-header", run.catId || "__none__");
                  li.style.setProperty("--cat-fg", colors.fg);
                  li.style.setProperty("--cat-bg", colors.bg);

                  const left = document.createElement("span");
                  left.className = "daily-cat-group-label";

                  const dot = document.createElement("span");
                  dot.className = "daily-cat-dot";
                  left.appendChild(dot);

                  const title = document.createElement("span");
                  title.className = "daily-cat-group-name";
                  title.textContent = catName;
                  left.appendChild(title);

                  if (run.total > 0) {
                    const count = document.createElement("span");
                    count.className = "daily-cat-group-count";
                    count.textContent = `${run.done}/${run.total}`;
                    if (run.done === run.total) count.classList.add("is-done");
                    left.appendChild(count);
                  }
                  li.appendChild(left);

                  if (config.editable) {
                    const addBtn = document.createElement("button");
                    addBtn.type = "button";
                    addBtn.className = "daily-cat-group-add";
                    addBtn.title = config.labels.addInCategory.replace("{0}", catName);
                    addBtn.setAttribute("aria-label", addBtn.title);
                    addBtn.textContent = "+";
                    addBtn.addEventListener("mousedown", (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    });
                    addBtn.addEventListener("click", (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      insertTopLevelTask(view, "", run.catId || null, catOrder, true);
                    });
                    li.appendChild(addBtn);
                  }
                  return li;
                },
                {
                  side: -1,
                  key: `cat-hdr:${run.catId || "__none__"}:${run.firstPos}:${run.done}/${run.total}:${config.hideCompleted ? 1 : 0}`,
                },
              ),
            );
          }
        }
      } else if (config.activeCategory !== null) {
        // Hide standalone non-task blocks when filtered to a specific category.
        decorations.push(Decoration.node(blockOffset, blockOffset + child.nodeSize, { class: "is-cat-filtered-out" }));
      }
      blockOffset += child.nodeSize;
    }
  }

  // 3. Per-taskItem decorations (fold toggle, progress pill, hover micro-actions, filtering).
  for (const info of tasks) {
    const { pos, node, depth, effectiveCategory, hasChildren, subTotal, subDone, firstParaEndPos } = info;
    const isZoomAncestor = zoomTaskAncestors.has(pos);
    const isZoomRoot = zoomPos === pos;
    const isCollapsed = hasChildren && !isZoomAncestor && !isZoomRoot && pluginState.collapsed.has(pos);
    const isPartial = !info.checked && subTotal > 0 && subDone > 0 && subDone < subTotal;

    const filteredOut =
      zoomPos === null &&
      depth === 0 &&
      config.activeCategory !== null &&
      (config.activeCategory === "__none__" ? effectiveCategory !== "" : effectiveCategory !== config.activeCategory);

    const classes: string[] = [];
    if (depth === 0) classes.push("is-top-level");
    if (hasChildren) classes.push("has-children");
    if (isCollapsed) classes.push("is-collapsed");
    if (isPartial) classes.push("is-partial");
    if (filteredOut) classes.push("is-cat-filtered-out");

    const cat = effectiveCategory ? catMap.get(effectiveCategory) : null;
    const catColors = cat ? categoryColorVars(cat.color) : null;
    const attrs: Record<string, string> = {};
    if (classes.length) attrs.class = classes.join(" ");
    const styleParts: string[] = [];
    if (depth === 0 && catColors) {
      styleParts.push(`--cat-fg: ${catColors.fg}; --cat-bg: ${catColors.bg};`);
    }
    if (isPartial && subTotal > 0) {
      const pct = Math.max(18, Math.min(92, Math.round((subDone / subTotal) * 100)));
      styleParts.push(`--task-progress: ${pct}%;`);
    }
    if (styleParts.length) {
      attrs.style = styleParts.join(" ");
    }
    if (Object.keys(attrs).length) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, attrs));
    }

    // Skip inner widgets on zoom ancestors or filtered-out tasks.
    if (isZoomAncestor || filteredOut) continue;

    // 3a. Fold / unfold chevron in the left gutter for any task with children.
    if (hasChildren && !isZoomRoot) {
      decorations.push(
        Decoration.widget(
          pos + 1,
          (view, getPos) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `daily-fold-btn${isCollapsed ? " is-collapsed" : ""}`;
            btn.setAttribute("contenteditable", "false");
            btn.setAttribute("aria-expanded", String(!isCollapsed));
            btn.title = isCollapsed ? config.labels.unfold : config.labels.fold;
            btn.setAttribute("aria-label", btn.title);
            btn.innerHTML =
              '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M4.2 2.6L7.8 6L4.2 9.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
            btn.addEventListener("mousedown", (e) => {
              e.preventDefault();
              e.stopPropagation();
            });
            btn.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              const cur = typeof getPos === "function" ? getPos() : undefined;
              const taskPos = typeof cur === "number" ? enclosingTaskPos(view.state, cur) : pos;
              if (taskPos !== null) toggleFoldAt(view, taskPos);
            });
            return btn;
          },
          { side: -1, key: `fold:${pos}:${isCollapsed ? 1 : 0}` },
        ),
      );
    }

    // 3b. Trailing subtree progress pill + hover micro-action buttons inside first paragraph.
    if (firstParaEndPos !== null) {
      const showSubPill = subTotal > 0;
      const showCatBtn = config.editable && depth === 0 && zoomPos === null && !!config.onRequestCategoryMenu;
      const showAddSub = config.editable;
      const showZoomBtn = !isZoomRoot;

      if (showSubPill || showCatBtn || showAddSub || showZoomBtn) {
        decorations.push(
          Decoration.widget(
            firstParaEndPos,
            (view, getPos) => {
              const tail = document.createElement("span");
              tail.className = "daily-task-tail";
              tail.setAttribute("contenteditable", "false");

              if (showSubPill) {
                const pill = document.createElement("button");
                pill.type = "button";
                pill.className = `daily-sub-pill${subDone === subTotal ? " is-done" : ""}${isCollapsed ? " is-collapsed" : ""}`;
                pill.textContent = subDone === subTotal ? `✓ ${subDone}/${subTotal}` : `${subDone}/${subTotal}`;
                pill.title = isCollapsed ? config.labels.unfold : config.labels.fold;
                pill.addEventListener("mousedown", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                });
                pill.addEventListener("click", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const cur = typeof getPos === "function" ? getPos() : undefined;
                  const taskPos = typeof cur === "number" ? enclosingTaskPos(view.state, cur) : pos;
                  if (taskPos !== null) toggleFoldAt(view, taskPos);
                });
                tail.appendChild(pill);
              }

              const actions = document.createElement("span");
              actions.className = "daily-task-actions";

              if (showAddSub) {
                const addBtn = document.createElement("button");
                addBtn.type = "button";
                addBtn.className = "daily-task-act";
                addBtn.title = `${config.labels.addSubtask} (⌘⇧↵)`;
                addBtn.setAttribute("aria-label", config.labels.addSubtask);
                addBtn.innerHTML =
                  '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 2.3V9.7M2.3 6H9.7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
                addBtn.addEventListener("mousedown", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                });
                addBtn.addEventListener("click", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const cur = typeof getPos === "function" ? getPos() : undefined;
                  const taskPos = typeof cur === "number" ? enclosingTaskPos(view.state, cur) : pos;
                  if (taskPos !== null) addSubtaskAt(view, taskPos, "", true);
                });
                actions.appendChild(addBtn);
              }

              if (showZoomBtn) {
                const zoomBtn = document.createElement("button");
                zoomBtn.type = "button";
                zoomBtn.className = "daily-task-act";
                zoomBtn.title = `${config.labels.zoomIn} (⌘⇧→)`;
                zoomBtn.setAttribute("aria-label", config.labels.zoomIn);
                zoomBtn.innerHTML =
                  '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M3.5 8.5L8.5 3.5M8.5 3.5H4.5M8.5 3.5V7.5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>';
                zoomBtn.addEventListener("mousedown", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                });
                zoomBtn.addEventListener("click", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const cur = typeof getPos === "function" ? getPos() : undefined;
                  const taskPos = typeof cur === "number" ? enclosingTaskPos(view.state, cur) : pos;
                  if (taskPos !== null) setZoomPos(view, taskPos);
                });
                actions.appendChild(zoomBtn);
              }

              if (showCatBtn) {
                const catBtn = document.createElement("button");
                catBtn.type = "button";
                catBtn.className = `daily-task-act daily-task-cat-btn${cat ? " has-cat" : ""}`;
                catBtn.title = cat ? `${config.labels.setCategory}: ${cat.name}` : config.labels.setCategory;
                catBtn.setAttribute("aria-label", catBtn.title);
                const dot = document.createElement("span");
                dot.className = "daily-task-cat-dot";
                if (catColors) dot.style.background = catColors.fg;
                catBtn.appendChild(dot);
                catBtn.addEventListener("mousedown", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                });
                catBtn.addEventListener("click", (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const cur = typeof getPos === "function" ? getPos() : undefined;
                  const taskPos = typeof cur === "number" ? enclosingTaskPos(view.state, cur) : pos;
                  if (taskPos !== null) {
                    const liveNode = view.state.doc.nodeAt(taskPos);
                    config.onRequestCategoryMenu?.({
                      pos: taskPos,
                      currentCategory: (liveNode?.attrs.category as string | null) ?? null,
                      anchor: catBtn.getBoundingClientRect(),
                    });
                  }
                });
                actions.appendChild(catBtn);
              }

              tail.appendChild(actions);
              return tail;
            },
            {
              side: 1,
              key: `tail:${pos}:${subDone}/${subTotal}:${isCollapsed ? 1 : 0}:${effectiveCategory}:${isZoomRoot ? 1 : 0}`,
            },
          ),
        );
      }
    }
  }

  return DecorationSet.create(doc, decorations);
}

export const DailyOutline = Extension.create<DailyOutlineOptions>({
  name: "dailyOutline",

  addOptions() {
    return {
      getConfig: () => null,
    };
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Shift-Enter": () => {
        const cfg = this.options.getConfig();
        if (!cfg || !cfg.editable) return false;
        const taskPos = enclosingTaskPos(this.editor.state, this.editor.state.selection.from);
        if (taskPos === null) return false;
        return addSubtaskAt(this.editor.view, taskPos, "", true);
      },
      "Alt-ArrowUp": () => {
        const cfg = this.options.getConfig();
        if (!cfg || !cfg.editable) return false;
        return moveTaskSibling(this.editor.view, -1);
      },
      "Alt-ArrowDown": () => {
        const cfg = this.options.getConfig();
        if (!cfg || !cfg.editable) return false;
        return moveTaskSibling(this.editor.view, 1);
      },
      "Mod-.": () => {
        const cfg = this.options.getConfig();
        if (!cfg) return false;
        const taskPos = enclosingTaskPos(this.editor.state, this.editor.state.selection.from);
        if (taskPos === null) return false;
        const node = this.editor.state.doc.nodeAt(taskPos);
        if (!node || !taskHasChildren(node)) return false;
        toggleFoldAt(this.editor.view, taskPos);
        return true;
      },
      "Mod-Shift-ArrowRight": () => {
        const cfg = this.options.getConfig();
        if (!cfg) return false;
        const taskPos = enclosingTaskPos(this.editor.state, this.editor.state.selection.from);
        if (taskPos === null) return false;
        setZoomPos(this.editor.view, taskPos);
        return true;
      },
      "Mod-Shift-ArrowLeft": () => {
        const cfg = this.options.getConfig();
        if (!cfg) return false;
        return zoomOutOneLevel(this.editor.view);
      },
    };
  },

  addProseMirrorPlugins() {
    const getConfig = this.options.getConfig;
    let lastSig = "";

    const emitSnapshot = (state: EditorState, pluginState: OutlinePluginState) => {
      const cfg = getConfig();
      if (!cfg?.onStateChange) return;
      const snap = buildSnapshot(state.doc, pluginState, cfg);
      const sig = JSON.stringify(snap);
      if (sig === lastSig) return;
      lastSig = sig;
      // Schedule microtask so React never updates mid-ProseMirror-apply.
      queueMicrotask(() => cfg.onStateChange?.(snap));
    };

    return [
      new Plugin<OutlinePluginState>({
        key: dailyOutlineKey,
        state: {
          init(_config, instance) {
            const cfg = getConfig();
            const collapsed = new Set<number>();
            if (cfg?.rowId) {
              const stored = readStoredFolds(cfg.rowId);
              if (stored.size > 0) {
                const { tasks } = analyzeDoc(instance.doc);
                for (const t of tasks) {
                  if (t.hasChildren && stored.has(t.fingerprint)) collapsed.add(t.pos);
                }
              }
            }
            return { collapsed, zoomPos: null, configRevision: 0 };
          },
          apply(tr, prev, _oldState, newState) {
            const cfg = getConfig();
            let collapsed = prev.collapsed;
            let zoomPos = prev.zoomPos;
            let configRevision = prev.configRevision;

            if (tr.docChanged) {
              const mapTaskPos = (oldPos: number): number | null => {
                // Map `oldPos + 1` (inside the taskItem) so in-place setNodeMarkup
                // ReplaceAroundSteps don't falsely report the node as deleted.
                const mapped = tr.mapping.mapResult(oldPos + 1);
                if (mapped.deleted) return null;
                const candidate = mapped.pos - 1;
                if (candidate < 0) return null;
                const n = newState.doc.nodeAt(candidate);
                return n && n.type.name === "taskItem" ? candidate : null;
              };

              const nextCollapsed = new Set<number>();
              for (const pos of collapsed) {
                const nextPos = mapTaskPos(pos);
                if (nextPos !== null) {
                  const n = newState.doc.nodeAt(nextPos);
                  if (n && taskHasChildren(n)) nextCollapsed.add(nextPos);
                }
              }
              collapsed = nextCollapsed;

              if (zoomPos !== null) {
                zoomPos = mapTaskPos(zoomPos);
              }
            }

            const meta = tr.getMeta(dailyOutlineKey) as OutlineMeta | undefined;
            if (meta) {
              if (meta.type === "toggleFold") {
                const next = new Set(collapsed);
                if (next.has(meta.pos)) next.delete(meta.pos);
                else next.add(meta.pos);
                collapsed = next;
              } else if (meta.type === "unfold") {
                if (collapsed.has(meta.pos)) {
                  const next = new Set(collapsed);
                  next.delete(meta.pos);
                  collapsed = next;
                }
              } else if (meta.type === "collapseAll") {
                const next = new Set<number>();
                const { tasks } = analyzeDoc(newState.doc);
                for (const t of tasks) {
                  if (t.hasChildren && t.pos !== zoomPos) next.add(t.pos);
                }
                collapsed = next;
              } else if (meta.type === "expandAll") {
                collapsed = new Set();
              } else if (meta.type === "setZoom") {
                zoomPos = meta.pos;
                if (zoomPos !== null && collapsed.has(zoomPos)) {
                  const next = new Set(collapsed);
                  next.delete(zoomPos);
                  collapsed = next;
                }
              } else if (meta.type === "syncConfig") {
                configRevision++;
              }

              if (cfg?.rowId && (meta.type === "toggleFold" || meta.type === "unfold" || meta.type === "collapseAll" || meta.type === "expandAll")) {
                const { byPos } = analyzeDoc(newState.doc);
                const fps: string[] = [];
                for (const p of collapsed) {
                  const info = byPos.get(p);
                  if (info) fps.push(info.fingerprint);
                }
                writeStoredFolds(cfg.rowId, fps);
              }
            }

            const nextState =
              collapsed === prev.collapsed && zoomPos === prev.zoomPos && configRevision === prev.configRevision
                ? prev
                : { collapsed, zoomPos, configRevision };
            return nextState;
          },
        },
        appendTransaction(transactions, oldState, newState) {
          const cfg = getConfig();
          if (!cfg) return null;
          return reconcileParentTasks(transactions, oldState, newState, cfg.dayDate);
        },
        view(editorView) {
          const pluginState = dailyOutlineKey.getState(editorView.state);
          if (pluginState) emitSnapshot(editorView.state, pluginState);
          return {
            update(view) {
              const ps = dailyOutlineKey.getState(view.state);
              if (ps) emitSnapshot(view.state, ps);
            },
          };
        },
        props: {
          decorations(state) {
            const cfg = getConfig();
            if (!cfg) return null;
            const ps = dailyOutlineKey.getState(state);
            if (!ps) return null;
            return buildDecorations(state, ps, cfg);
          },
        },
      }),
    ];
  },
});
