import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../lib/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-daily-todos-"));
const { id, one, run } = await import("../lib/db");
const { bootstrap, command } = await import("../lib/api");
const { createWorkspace } = await import("../lib/seed");
const { markdownToHtml } = await import("../lib/markdown-import");
const { replaceRowDocument } = await import("../lib/row-documents");
const {
  setupDailyTodos,
  dailyTodoMonth,
  dailyTodoReview,
  rollDailyTodoToday,
  createDailyTodoDay,
  quickAddDailyTodo,
  carryOverDailyTodos,
  saveDailyTodoTemplate,
  saveDailyCategories,
  summarizeDailyHtml,
} = await import("../lib/daily-todos");
const { parseCategoryTagPrefix, DEFAULT_DAILY_CATEGORIES_ZH } = await import("../lib/daily-categories");
const { reconcileParentTasks } = await import("../lib/daily-outline");
const { rewriteSchema } = await import("../lib/document-rewrite");
const { EditorState } = await import("@tiptap/pm/state");

async function makeUser(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" } as Identity;
}

test("server-side lazy rollover skips empty weekends, preserves nesting & history, is idempotent, and never resurrects deleted days", async () => {
  const user = await makeUser("daily-owner");
  const wid = await createWorkspace(user.id, "Daily Space");
  const boot = await bootstrap(user, wid);
  const sid = boot.spaces[0].id;

  const { databaseId } = await setupDailyTodos(user, { workspaceId: wid, spaceId: sid, title: "每日待办" });

  // Friday 2026-11-27 has nested open & completed tasks
  const friday = await createDailyTodoDay(user, { pageId: databaseId, date: "2026-11-27", mode: "blank" });
  const fridayHtml = markdownToHtml(
    [
      "- [x] 周五已完成",
      "- [ ] 重构模块 A",
      "  - [x] 子任务已完成",
      "  - [ ] 子任务未完成",
      "- [ ] 整理季度计划",
    ].join("\n"),
  );
  await replaceRowDocument(friday.rowId, fridayHtml, user.id);

  // Skip Saturday (11-28) & Sunday (11-29) completely; open on Monday (2026-11-30)
  const rolled = await rollDailyTodoToday(user, { pageId: databaseId, date: "2026-11-30" });
  assert.equal(rolled.rolled, true);
  assert.equal(rolled.fromDate, "2026-11-27");
  assert.equal(rolled.openCount, 3);

  // Monday keeps open hierarchy & drops completed items; Friday stays untouched
  const monDoc = await one<{ html: string }>("SELECT html FROM row_documents WHERE row_id=?", rolled.rowId);
  assert.ok(monDoc?.html.includes("重构模块 A"));
  assert.ok(monDoc?.html.includes("子任务未完成"));
  assert.ok(monDoc?.html.includes("整理季度计划"));
  assert.ok(!monDoc?.html.includes("周五已完成"));
  assert.ok(!monDoc?.html.includes("子任务已完成"));

  const friDoc = await one<{ html: string }>("SELECT html FROM row_documents WHERE row_id=?", friday.rowId);
  assert.ok(friDoc?.html.includes("周五已完成"));

  // Second rollover call on Monday is a no-op (idempotent across devices)
  const second = await rollDailyTodoToday(user, { pageId: databaseId, date: "2026-11-30" });
  assert.equal(second.rolled, false);
  assert.equal(second.reason, "exists");

  // Manual carry-over into Monday deduplicates existing tasks
  const dedup = await carryOverDailyTodos(user, { pageId: databaseId, rowId: rolled.rowId, date: "2026-11-30" });
  assert.equal(dedup.added, 0);

  // Intentionally deleting Monday does NOT resurrect it on next load
  await command(user, { action: "row.delete", pageId: databaseId, rowId: rolled.rowId });
  const afterDelete = await rollDailyTodoToday(user, { pageId: databaseId, date: "2026-11-30" });
  assert.equal(afterDelete.rolled, false);
  assert.equal(afterDelete.reason, "already-rolled");

  // Month query reflects Friday cleanly and sees latestPriorDay = Friday
  const month = await dailyTodoMonth(user, { pageId: databaseId, month: "2026-11", today: "2026-12-01" });
  assert.equal(month.entries.length, 1);
  assert.equal(month.latestPriorDay?.date, "2026-11-27");
  assert.equal(month.latestPriorDay?.openCount, 3);

  // Quick-add creates today automatically and adds item
  const added = await quickAddDailyTodo(user, { pageId: databaseId, date: "2026-12-01", text: "测试今日任务" });
  assert.equal(added.summary.total, 1);
  assert.equal(added.summary.done, 0);

  // Template saves unchecked checkboxes cleanly
  const tpl = await saveDailyTodoTemplate(user, { pageId: databaseId, rowId: friday.rowId, name: "每日模板" });
  assert.ok(tpl.templateId);
  const fromTpl = await createDailyTodoDay(user, { pageId: databaseId, date: "2026-12-02", mode: "template" });
  const tplDoc = await one<{ html: string }>("SELECT html FROM row_documents WHERE row_id=?", fromTpl.rowId);
  const tplSummary = summarizeDailyHtml(tplDoc?.html || "");
  assert.equal(tplSummary.total, 5);
  assert.equal(tplSummary.done, 0);
});

test("categories persist, group tasks, inherit through nested trees, and survive auto-rollover", async () => {
  const user = await makeUser("cat-owner");
  const wid = await createWorkspace(user.id, "Category Space");
  const boot = await bootstrap(user, wid);
  const sid = boot.spaces[0].id;
  const { databaseId } = await setupDailyTodos(user, { workspaceId: wid, spaceId: sid, title: "每日待办" });

  // Custom categories save and return via dailyTodoMonth
  const customCats = [
    { id: "work", name: "工作", color: "blue" as const },
    { id: "life", name: "生活", color: "amber" as const },
    { id: "fitness", name: "运动", color: "green" as const },
  ];
  await saveDailyCategories(user, { pageId: databaseId, categories: customCats });

  // #tag prefix parser
  assert.deepEqual(parseCategoryTagPrefix("#工作 写周报", DEFAULT_DAILY_CATEGORIES_ZH), {
    categoryId: "work",
    cleanText: "写周报",
  });
  assert.deepEqual(parseCategoryTagPrefix("#生活 买牛奶", DEFAULT_DAILY_CATEGORIES_ZH), {
    categoryId: "life",
    cleanText: "买牛奶",
  });
  assert.deepEqual(parseCategoryTagPrefix("普通任务", DEFAULT_DAILY_CATEGORIES_ZH), {
    categoryId: null,
    cleanText: "普通任务",
  });

  // Quick-add into categories maintains grouped order
  const d1 = await quickAddDailyTodo(user, { pageId: databaseId, date: "2026-11-28", text: "买菜", category: "life" });
  await quickAddDailyTodo(user, { pageId: databaseId, rowId: d1.rowId, text: "修 Bug", category: "work" });
  const d1Final = await quickAddDailyTodo(user, { pageId: databaseId, rowId: d1.rowId, text: "写设计文档", category: "work" });
  assert.deepEqual(d1Final.summary.byCategory, {
    work: { total: 2, done: 0 },
    life: { total: 1, done: 0 },
  });

  // Deep nested HTML inherits top-level category across all levels
  const nestedHtml = `
    <ul data-type="taskList">
      <li data-type="taskItem" data-checked="false" data-category="work">
        <p>重构模块 A</p>
        <ul data-type="taskList">
          <li data-type="taskItem" data-checked="true"><p>步骤一</p></li>
          <li data-type="taskItem" data-checked="false">
            <p>步骤二</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false"><p>子步骤 2.1</p></li>
            </ul>
          </li>
        </ul>
      </li>
      <li data-type="taskItem" data-checked="false" data-category="life"><p>看牙医</p></li>
    </ul>
  `;
  const sum = summarizeDailyHtml(nestedHtml);
  assert.equal(sum.total, 5);
  assert.equal(sum.done, 1);
  assert.deepEqual(sum.byCategory, {
    work: { total: 4, done: 1 },
    life: { total: 1, done: 0 },
  });

  await replaceRowDocument(d1.rowId, nestedHtml, user.id);

  // Auto-rollover preserves top-level categories while pruning completed leaves
  const rolled = await rollDailyTodoToday(user, { pageId: databaseId, date: "2026-11-29" });
  assert.equal(rolled.rolled, true);
  const rolledDoc = await one<{ html: string }>("SELECT html FROM row_documents WHERE row_id=?", rolled.rowId);
  const rolledSum = summarizeDailyHtml(rolledDoc?.html || "");
  assert.deepEqual(rolledSum.byCategory, {
    work: { total: 3, done: 0 },
    life: { total: 1, done: 0 },
  });

  const month = await dailyTodoMonth(user, { pageId: databaseId, month: "2026-11", today: "2026-11-29" });
  assert.equal(month.database.categories?.length, 3);
  assert.equal(month.database.categories?.[2].name, "运动");
  const entry29 = month.entries.find((e) => e.date === "2026-11-29");
  assert.deepEqual(entry29?.byCategory, {
    work: { total: 3, done: 0 },
    life: { total: 1, done: 0 },
  });
});

test("reconcileParentTasks auto-checks ancestors bottom-up, unchecks on child reopen, respects manual parent uncheck, and strips nested categories", () => {
  const schema = rewriteSchema();
  const makeDoc = (aDone: boolean, bDone: boolean, c1Done: boolean, c2Done: boolean, nestedCat: string | null = null) =>
    schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: aDone, category: "work" },
              content: [
                { type: "paragraph", content: [{ type: "text", text: "Root A" }] },
                {
                  type: "taskList",
                  content: [
                    {
                      type: "taskItem",
                      attrs: { checked: bDone, category: nestedCat },
                      content: [
                        { type: "paragraph", content: [{ type: "text", text: "Mid B" }] },
                        {
                          type: "taskList",
                          content: [
                            {
                              type: "taskItem",
                              attrs: { checked: c1Done },
                              content: [{ type: "paragraph", content: [{ type: "text", text: "Leaf 1" }] }],
                            },
                            {
                              type: "taskItem",
                              attrs: { checked: c2Done },
                              content: [{ type: "paragraph", content: [{ type: "text", text: "Leaf 2" }] }],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

  const findPos = (doc: typeof schema extends never ? never : ReturnType<typeof makeDoc>, text: string): number => {
    let found = -1;
    doc.descendants((node, pos) => {
      if (node.type.name === "taskItem" && node.firstChild?.textContent === text) found = pos;
      return true;
    });
    return found;
  };

  // 1. Checking the last leaf cascades upward to check BOTH Mid B and Root A, and strips stale nested category
  const s1 = EditorState.create({ doc: makeDoc(false, false, true, false, "life") });
  const leaf2Pos = findPos(s1.doc, "Leaf 2");
  const tr1 = s1.tr.setNodeMarkup(leaf2Pos, undefined, { ...s1.doc.nodeAt(leaf2Pos)!.attrs, checked: true });
  const s1After = s1.apply(tr1);
  const appended1 = reconcileParentTasks([tr1], s1, s1After);
  assert.ok(appended1);
  const s1Final = s1After.apply(appended1);
  assert.equal(s1Final.doc.nodeAt(findPos(s1Final.doc, "Mid B"))?.attrs.checked, true);
  assert.equal(s1Final.doc.nodeAt(findPos(s1Final.doc, "Mid B"))?.attrs.category, null);
  assert.equal(s1Final.doc.nodeAt(findPos(s1Final.doc, "Root A"))?.attrs.checked, true);
  assert.equal(s1Final.doc.nodeAt(findPos(s1Final.doc, "Root A"))?.attrs.category, "work");

  // 2. Unchecking a leaf unchecks BOTH Mid B and Root A
  const tr2 = s1Final.tr.setNodeMarkup(findPos(s1Final.doc, "Leaf 1"), undefined, {
    ...s1Final.doc.nodeAt(findPos(s1Final.doc, "Leaf 1"))!.attrs,
    checked: false,
  });
  const s2After = s1Final.apply(tr2);
  const appended2 = reconcileParentTasks([tr2], s1Final, s2After);
  assert.ok(appended2);
  const s2Final = s2After.apply(appended2);
  assert.equal(s2Final.doc.nodeAt(findPos(s2Final.doc, "Mid B"))?.attrs.checked, false);
  assert.equal(s2Final.doc.nodeAt(findPos(s2Final.doc, "Root A"))?.attrs.checked, false);

  // 3. Explicitly unchecking Mid B while its leaves are done does NOT fight the user
  const s3 = EditorState.create({ doc: makeDoc(true, true, true, true) });
  const midPos = findPos(s3.doc, "Mid B");
  const tr3 = s3.tr.setNodeMarkup(midPos, undefined, { ...s3.doc.nodeAt(midPos)!.attrs, checked: false });
  const s3After = s3.apply(tr3);
  const appended3 = reconcileParentTasks([tr3], s3, s3After);
  const s3Final = appended3 ? s3After.apply(appended3) : s3After;
  assert.equal(s3Final.doc.nodeAt(findPos(s3Final.doc, "Mid B"))?.attrs.checked, false);
  assert.equal(s3Final.doc.nodeAt(findPos(s3Final.doc, "Root A"))?.attrs.checked, false);
});

test("dailyTodoReview aggregates daily completed accomplishments with ancestor paths, categories, and summary metrics", async () => {
  const user = await makeUser("review-owner");
  const wid = await createWorkspace(user.id, "Review Space");
  const boot = await bootstrap(user, wid);
  const sid = boot.spaces[0].id;
  const { databaseId } = await setupDailyTodos(user, { workspaceId: wid, spaceId: sid, title: "每日待办" });

  const d1 = await createDailyTodoDay(user, { pageId: databaseId, date: "2026-11-28", mode: "blank" });
  await replaceRowDocument(
    d1.rowId,
    `<ul data-type="taskList">
      <li data-type="taskItem" data-checked="false" data-category="work">
        <p>重构模块 A</p>
        <ul data-type="taskList">
          <li data-type="taskItem" data-checked="true"><p>修复边界用例</p></li>
          <li data-type="taskItem" data-checked="false"><p>补充接口文档</p></li>
        </ul>
      </li>
      <li data-type="taskItem" data-checked="true" data-category="life"><p>买咖啡豆</p></li>
    </ul>`,
    user.id,
  );

  const d2 = await createDailyTodoDay(user, { pageId: databaseId, date: "2026-11-30", mode: "blank" });
  await replaceRowDocument(
    d2.rowId,
    `<ul data-type="taskList">
      <li data-type="taskItem" data-checked="true" data-category="work"><p>发周报</p></li>
    </ul>`,
    user.id,
  );

  const review = await dailyTodoReview(user, { pageId: databaseId, from: "2026-11-25", to: "2026-11-30" });
  assert.equal(review.days.length, 2);
  // Newest first
  assert.equal(review.days[0].date, "2026-11-30");
  assert.equal(review.days[1].date, "2026-11-28");
  assert.equal(review.totals.activeDays, 2);
  assert.equal(review.totals.daysWithDone, 2);
  assert.equal(review.totals.totalDone, 3);
  assert.equal(review.totals.avgDonePerActiveDay, 1.5);
  assert.deepEqual(review.totals.byCategory, {
    work: { total: 4, done: 2 },
    life: { total: 1, done: 1 },
  });

  // Nested completed item carries ancestor path & inherited top-level category
  const nestedDone = review.days[1].completedItems.find((i) => i.text === "修复边界用例");
  assert.ok(nestedDone);
  assert.deepEqual(nestedDone.path, ["重构模块 A"]);
  assert.equal(nestedDone.category, "work");
});
