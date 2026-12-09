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
const { buildDailyReviewAnalytics } = await import("../lib/daily-review-projects");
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
  assert.equal(nestedDone.durationDays, 1);
  assert.equal(nestedDone.originDate, "2026-11-28");
});

test("buildDailyReviewAnalytics handles dynamic decomposition, pure leaf progress, historical preservation, renames, deletions, and daily habits", () => {
  const analytics = buildDailyReviewAnalytics(
    [
      {
        date: "2026-11-28",
        rowId: "r-nov28",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false" data-category="work" data-task-uid="p_alpha" data-origin-date="2026-11-28">
            <p>项目 Alpha</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false" data-task-uid="s_impl" data-origin-date="2026-11-28"><p>实现核心逻辑</p></li>
              <li data-type="taskItem" data-checked="false" data-task-uid="s_docs" data-origin-date="2026-11-28"><p>补充说明文档</p></li>
              <li data-type="taskItem" data-checked="false" data-task-uid="s_drop" data-origin-date="2026-11-28"><p>待放弃的草稿项</p></li>
            </ul>
          </li>
          <li data-type="taskItem" data-checked="true" data-category="study"><p>每日阅读 30 分钟</p></li>
        </ul>`,
      },
      {
        date: "2026-12-01",
        rowId: "r-dec01",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false" data-category="work" data-task-uid="p_alpha" data-origin-date="2026-11-28">
            <p>项目 Alpha</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false" data-task-uid="s_impl" data-origin-date="2026-11-28">
                <p>实现核心逻辑</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="true" data-task-uid="s_sub1" data-origin-date="2026-12-01"><p>拆解步骤 1</p></li>
                  <li data-type="taskItem" data-checked="false" data-task-uid="s_sub2" data-origin-date="2026-12-01"><p>拆解步骤 2</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false" data-task-uid="s_docs" data-origin-date="2026-11-28"><p>补充说明文档（改名后）</p></li>
            </ul>
          </li>
          <li data-type="taskItem" data-checked="true" data-category="study"><p>每日阅读 30 分钟</p></li>
        </ul>`,
      },
      {
        date: "2026-12-03",
        rowId: "r-dec03",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false" data-category="work" data-task-uid="p_alpha" data-origin-date="2026-11-28">
            <p>项目 Alpha</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="true" data-task-uid="s_impl" data-origin-date="2026-11-28">
                <p>实现核心逻辑</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="true" data-task-uid="s_sub2" data-origin-date="2026-12-01"><p>拆解步骤 2</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false" data-task-uid="s_docs" data-origin-date="2026-11-28"><p>补充说明文档（改名后）</p></li>
            </ul>
          </li>
        </ul>`,
      },
    ],
    { from: "2026-12-01", to: "2026-12-07" },
    "2026-12-03",
  );

  // Project Alpha started before range (2026-11-28) and is still active on 2026-12-03 (6 calendar days)
  const alpha = analytics.projects.find((p) => p.title === "项目 Alpha");
  assert.ok(alpha);
  assert.equal(alpha.isProject, true);
  assert.equal(alpha.status, "active");
  assert.equal(alpha.startDate, "2026-11-28");
  assert.equal(alpha.startedBeforeRange, true);
  assert.equal(alpha.endDate, "2026-12-03");
  assert.equal(alpha.durationDays, 6);
  assert.equal(alpha.activeDays, 3);

  // Pure leaf progress: s_sub1 (done 12/01) + s_sub2 (done 12/03) + s_docs (open); s_drop was deleted unchecked -> excluded!
  assert.equal(alpha.leafDone, 2);
  assert.equal(alpha.leafTotal, 3);
  assert.equal(alpha.initialLeafCount, 1); // s_docs
  assert.equal(alpha.addedAfterStart, 2); // s_sub1 + s_sub2 decomposed on 12/01

  // Stage node "实现核心逻辑" upgraded from leaf to container without splitting, and preserved s_sub1 from 12/01!
  const implStage = alpha.children.find((c) => c.text === "实现核心逻辑");
  assert.ok(implStage);
  assert.equal(implStage.isLeaf, false);
  assert.equal(implStage.subDone, 2);
  assert.equal(implStage.subTotal, 2);
  assert.equal(implStage.completedDate, "2026-12-03");
  assert.equal(implStage.durationDays, 6); // 11/28 -> 12/03

  const sub1 = implStage.children.find((c) => c.text === "拆解步骤 1");
  const sub2 = implStage.children.find((c) => c.text === "拆解步骤 2");
  assert.ok(sub1 && sub2);
  assert.equal(sub1.completedDate, "2026-12-01");
  assert.equal(sub1.durationDays, 1); // same day
  assert.equal(sub1.addedAfterStart, true);
  assert.equal(sub2.completedDate, "2026-12-03");
  assert.equal(sub2.durationDays, 3); // 12/01 -> 12/03

  // Renamed leaf kept lineage via taskUid (originDate remains 2026-11-28)
  const docsLeaf = alpha.children.find((c) => c.taskUid === "s_docs");
  assert.ok(docsLeaf);
  assert.equal(docsLeaf.text, "补充说明文档（改名后）");
  assert.equal(docsLeaf.originDate, "2026-11-28");
  assert.equal(docsLeaf.durationDays, 6);

  // Repeating completed daily habit on 12/01 is NOT merged with 11/28's completed habit
  const habitInDec = analytics.projects.find((p) => p.title === "每日阅读 30 分钟");
  assert.ok(habitInDec);
  assert.equal(habitInDec.isProject, false);
  assert.equal(habitInDec.startDate, "2026-12-01");
  assert.equal(habitInDec.durationDays, 1);

  // Timeline items inside [12/01, 12/07] carry accurate cross-day durations
  const dec03 = analytics.days.find((d) => d.date === "2026-12-03");
  assert.ok(dec03);
  const sub2Timeline = dec03.completedItems.find((i) => i.text === "拆解步骤 2");
  assert.ok(sub2Timeline);
  assert.equal(sub2Timeline.originDate, "2026-12-01");
  assert.equal(sub2Timeline.durationDays, 3);
});

test("rollDailyTodoToday preserves taskUid and originDate lineage and dailyTodoReview computes cross-day project duration", async () => {
  const user = await makeUser("lineage-owner");
  const wid = await createWorkspace(user.id, "Lineage Space");
  const boot = await bootstrap(user, wid);
  const sid = boot.spaces[0].id;
  const { databaseId } = await setupDailyTodos(user, { workspaceId: wid, spaceId: sid, title: "每日待办" });

  // Day 1: create task via quickAdd (automatically stamps taskUid + originDate)
  await quickAddDailyTodo(user, {
    pageId: databaseId,
    date: "2026-12-01",
    text: "季度复盘",
    category: "work",
  });

  // Roll over to Day 2 (2026-12-03) -> preserves taskUid and originDate="2026-12-01"
  const rolled = await rollDailyTodoToday(user, { pageId: databaseId, date: "2026-12-03" });
  assert.equal(rolled.rolled, true);
  if (!rolled.rolled) return;

  const day2Doc = await one<{ html: string }>("SELECT html FROM row_documents WHERE row_id=?", rolled.rowId);
  assert.ok(day2Doc?.html.includes('data-origin-date="2026-12-01"'));
  assert.ok(/data-task-uid="t_[a-z0-9_-]+"/i.test(day2Doc?.html || ""));

  // Mark it completed on Day 2
  await replaceRowDocument(
    rolled.rowId,
    day2Doc!.html.replace('data-checked="false"', 'data-checked="true"'),
    user.id,
  );

  // Review [2026-12-02 .. 2026-12-04] still traces back to 2026-12-01 -> durationDays = 3!
  const review = await dailyTodoReview(user, {
    pageId: databaseId,
    from: "2026-12-02",
    to: "2026-12-04",
    today: "2026-12-03",
  });
  assert.equal(review.days.length, 1);
  assert.equal(review.days[0].completedItems[0].originDate, "2026-12-01");
  assert.equal(review.days[0].completedItems[0].durationDays, 3);
  assert.equal(review.projects.length, 1);
  assert.equal(review.projects[0].status, "completed");
  assert.equal(review.projects[0].startDate, "2026-12-01");
  assert.equal(review.projects[0].endDate, "2026-12-03");
  assert.equal(review.projects[0].durationDays, 3);
  assert.equal(review.projectTotals.medianDurationDays, 3);
});

test("buildDailyReviewAnalytics preserves lineage without double-counting when nested subtasks are promoted to top-level or moved across projects", () => {
  const analytics = buildDailyReviewAnalytics(
    [
      // Day 1 (legacy pre-UID): all study items nested under a single wrapper root "学习"
      {
        date: "2026-10-26",
        rowId: "r-oct26",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false">
            <p>学习</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false">
                <p>业务</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="false"><p>历史已完成项</p></li>
                  <li data-type="taskItem" data-checked="false"><p>广告飞轮</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false">
                <p>中间件</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="false"><p>Flink failover</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false"><p>专题 A</p></li>
              <li data-type="taskItem" data-checked="false"><p>待合并子项</p></li>
            </ul>
          </li>
        </ul>`,
      },
      // Day 2: one leaf completed inside 业务 before UIDs existed
      {
        date: "2026-11-05",
        rowId: "r-nov05",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false">
            <p>学习</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false">
                <p>业务</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="true"><p>历史已完成项</p></li>
                  <li data-type="taskItem" data-checked="false"><p>广告飞轮</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false">
                <p>中间件</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="false"><p>Flink failover</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false"><p>专题 A</p></li>
              <li data-type="taskItem" data-checked="false"><p>待合并子项</p></li>
            </ul>
          </li>
        </ul>`,
      },
      // Day 3: UIDs + category stamped, plus a temporary child added & later deleted
      {
        date: "2026-12-06",
        rowId: "r-dec06",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false" data-category="study" data-task-uid="u_study_wrap" data-origin-date="2026-12-03">
            <p>学习</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false" data-task-uid="u_biz" data-origin-date="2026-12-03">
                <p>业务</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="false" data-task-uid="u_flywheel" data-origin-date="2026-12-03"><p>广告飞轮</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false" data-task-uid="u_mw" data-origin-date="2026-12-03">
                <p>中间件</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="false" data-task-uid="u_flink" data-origin-date="2026-12-03"><p>Flink failover</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false" data-task-uid="u_topic" data-origin-date="2026-12-03"><p>专题 A</p></li>
              <li data-type="taskItem" data-checked="false" data-task-uid="u_pr" data-origin-date="2026-12-03"><p>待合并子项</p></li>
              <li data-type="taskItem" data-checked="false" data-task-uid="u_temp" data-origin-date="2026-12-06"><p>临时草稿</p></li>
            </ul>
          </li>
        </ul>`,
      },
      // Day 4: temporary draft deleted while still under wrapper
      {
        date: "2026-12-07",
        rowId: "r-dec07",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false" data-category="study" data-task-uid="u_study_wrap" data-origin-date="2026-12-03">
            <p>学习</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false" data-task-uid="u_biz" data-origin-date="2026-12-03">
                <p>业务</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="false" data-task-uid="u_flywheel" data-origin-date="2026-12-03"><p>广告飞轮</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false" data-task-uid="u_mw" data-origin-date="2026-12-03">
                <p>中间件</p>
                <ul data-type="taskList">
                  <li data-type="taskItem" data-checked="false" data-task-uid="u_flink" data-origin-date="2026-12-03"><p>Flink failover</p></li>
                </ul>
              </li>
              <li data-type="taskItem" data-checked="false" data-task-uid="u_topic" data-origin-date="2026-12-03"><p>专题 A</p></li>
              <li data-type="taskItem" data-checked="false" data-task-uid="u_pr" data-origin-date="2026-12-03"><p>待合并子项</p></li>
            </ul>
          </li>
        </ul>`,
      },
      // Day 5: wrapper "学习" removed; children promoted to top-level study projects,
      // "业务" renamed to "业务学习", and "待合并子项" moved under "专题 A" & checked off
      {
        date: "2026-12-09",
        rowId: "r-dec09",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false" data-category="study" data-task-uid="u_biz" data-origin-date="2026-12-03">
            <p>业务学习</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false" data-task-uid="u_flywheel" data-origin-date="2026-12-03"><p>广告飞轮</p></li>
            </ul>
          </li>
          <li data-type="taskItem" data-checked="false" data-category="study" data-task-uid="u_mw" data-origin-date="2026-12-03">
            <p>中间件</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="true" data-task-uid="u_flink" data-origin-date="2026-12-03"><p>Flink failover</p></li>
            </ul>
          </li>
          <li data-type="taskItem" data-checked="false" data-category="study" data-task-uid="u_topic" data-origin-date="2026-12-03">
            <p>专题 A</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="true" data-task-uid="u_pr" data-origin-date="2026-12-03"><p>待合并子项</p></li>
            </ul>
          </li>
        </ul>`,
      },
    ],
    { from: "2026-12-01", to: "2026-12-31" },
    "2026-12-09",
  );

  // Emptied wrapper "学习" and deleted draft "临时草稿" must NOT appear as zombie projects
  assert.equal(analytics.projects.find((p) => p.title === "学习"), undefined);
  assert.equal(analytics.projects.find((p) => p.title === "临时草稿"), undefined);
  assert.equal(analytics.projects.length, 3);

  // Total unique leaves: 2 (业务学习: 1 done + 1 open) + 1 (中间件: 1 done) + 1 (专题 A: 1 done) = 3/4
  assert.equal(analytics.projectTotals.uniqueDoneLeaves, 3);
  assert.equal(analytics.projectTotals.uniqueTotalLeaves, 4);

  // Promoted "业务学习" keeps pre-UID startDate (2026-10-26), 5 activeDays, and historical 11/05 completed leaf
  const biz = analytics.projects.find((p) => p.title === "业务学习");
  assert.ok(biz);
  assert.equal(biz.category, "study");
  assert.equal(biz.startDate, "2026-10-26");
  assert.equal(biz.activeDays, 5);
  assert.equal(biz.leafDone, 1);
  assert.equal(biz.leafTotal, 2);
  assert.ok(biz.children.some((c) => c.text === "历史已完成项" && c.completedDate === "2026-11-05"));
  assert.ok(biz.dailyActivity.some((pt) => pt.date === "2026-11-05" && pt.doneDelta === 1));

  // Promoted "中间件" completed on 12/09 with full duration from 10/26
  const mw = analytics.projects.find((p) => p.title === "中间件");
  assert.ok(mw);
  assert.equal(mw.status, "completed");
  assert.equal(mw.startDate, "2026-10-26");
  assert.equal(mw.endDate, "2026-12-09");
  assert.equal(mw.leafDone, 1);
  assert.equal(mw.leafTotal, 1);

  // Cross-project reparented "待合并子项" absorbed into "专题 A" without duplicating it
  const topic = analytics.projects.find((p) => p.title === "专题 A");
  assert.ok(topic);
  assert.equal(topic.status, "completed");
  assert.equal(topic.leafDone, 1);
  assert.equal(topic.leafTotal, 1);
  assert.equal(topic.children[0].text, "待合并子项");
  assert.equal(topic.children[0].originDate, "2026-10-26");
  assert.equal(topic.children[0].completedDate, "2026-12-09");
});

test("buildDailyReviewAnalytics supports partial promotion, top-level demotion, and keeping an emptied parent explicitly", () => {
  const analytics = buildDailyReviewAnalytics(
    [
      {
        date: "2026-12-01",
        rowId: "r1",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false" data-category="work" data-task-uid="u_parent" data-origin-date="2026-12-01">
            <p>大容器</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false" data-task-uid="u_child_keep" data-origin-date="2026-12-01"><p>留在原地</p></li>
              <li data-type="taskItem" data-checked="false" data-task-uid="u_child_promote" data-origin-date="2026-12-01"><p>拆出独立</p></li>
            </ul>
          </li>
          <li data-type="taskItem" data-checked="false" data-category="work" data-task-uid="u_standalone" data-origin-date="2026-12-01"><p>原顶层任务</p></li>
          <li data-type="taskItem" data-checked="false" data-category="life" data-task-uid="u_kept_empty" data-origin-date="2026-12-01">
            <p>保留空父级</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false" data-task-uid="u_outdent_only" data-origin-date="2026-12-01"><p>唯一子项</p></li>
            </ul>
          </li>
        </ul>`,
      },
      {
        date: "2026-12-03",
        rowId: "r2",
        html: `<ul data-type="taskList">
          <li data-type="taskItem" data-checked="false" data-category="work" data-task-uid="u_parent" data-origin-date="2026-12-01">
            <p>大容器</p>
            <ul data-type="taskList">
              <li data-type="taskItem" data-checked="false" data-task-uid="u_child_keep" data-origin-date="2026-12-01"><p>留在原地</p></li>
              <li data-type="taskItem" data-checked="true" data-task-uid="u_standalone" data-origin-date="2026-12-01"><p>原顶层任务</p></li>
            </ul>
          </li>
          <li data-type="taskItem" data-checked="true" data-category="work" data-task-uid="u_child_promote" data-origin-date="2026-12-01"><p>拆出独立</p></li>
          <li data-type="taskItem" data-checked="false" data-category="life" data-task-uid="u_kept_empty" data-origin-date="2026-12-01"><p>保留空父级</p></li>
          <li data-type="taskItem" data-checked="false" data-category="life" data-task-uid="u_outdent_only" data-origin-date="2026-12-01"><p>唯一子项</p></li>
        </ul>`,
      },
    ],
    { from: "2026-12-01", to: "2026-12-05" },
    "2026-12-03",
  );

  // "原顶层任务" was demoted into "大容器" -> dissolved as top-level, counted once inside "大容器"
  assert.equal(analytics.projects.find((p) => p.title === "原顶层任务"), undefined);
  const parent = analytics.projects.find((p) => p.title === "大容器");
  assert.ok(parent);
  assert.equal(parent.leafDone, 1);
  assert.equal(parent.leafTotal, 2);

  // "拆出独立" was promoted out -> counted once as completed standalone with 3d duration
  const promoted = analytics.projects.find((p) => p.title === "拆出独立");
  assert.ok(promoted);
  assert.equal(promoted.status, "completed");
  assert.equal(promoted.startDate, "2026-12-01");
  assert.equal(promoted.durationDays, 3);
  assert.equal(promoted.leafDone, 1);
  assert.equal(promoted.leafTotal, 1);

  // "保留空父级" remained explicitly in Day 2's HTML after its only child was promoted -> stays visible!
  const keptEmpty = analytics.projects.find((p) => p.title === "保留空父级");
  assert.ok(keptEmpty);
  assert.equal(keptEmpty.status, "active");
  assert.equal(keptEmpty.leafDone, 0);
  assert.equal(keptEmpty.leafTotal, 1);

  const outdentOnly = analytics.projects.find((p) => p.title === "唯一子项");
  assert.ok(outdentOnly);
  assert.equal(outdentOnly.status, "active");
  assert.equal(outdentOnly.leafTotal, 1);

  // Total unique leaves: 2 (大容器) + 1 (拆出独立) + 1 (保留空父级) + 1 (唯一子项) = 5
  assert.equal(analytics.projectTotals.uniqueDoneLeaves, 2);
  assert.equal(analytics.projectTotals.uniqueTotalLeaves, 5);
});
