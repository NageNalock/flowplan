import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../lib/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-quick-memos-"));
const { id, one, run } = await import("../lib/db");
const { bootstrap } = await import("../lib/api");
const { createWorkspace } = await import("../lib/seed");
const { replaceRowDocument } = await import("../lib/row-documents");
const { setupDailyTodos, dailyTodoMonth } = await import("../lib/daily-todos");
const {
  buildMemoHtml,
  convertMemoToDailyTodo,
  createQuickMemo,
  deleteQuickMemo,
  extractMemoPreviewFromHtml,
  extractTagsFromText,
  listQuickMemos,
  promoteMemoToPage,
  setupQuickMemos,
  updateQuickMemo,
} = await import("../lib/quick-memos");

async function makeUser(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" } as Identity;
}

test("extractTagsFromText and buildMemoHtml parse #tags cleanly while skipping headings, URLs, hex colors, and code", () => {
  const tags = extractTagsFromText(
    [
      "# 标题不应成为标签",
      "记录一条 #灵感 和 #工作/复盘 还有重复 #灵感",
      "参考链接 https://example.com/#section 颜色 #faf9f5 #fff 编号 #123",
    ].join("\n"),
  );
  assert.deepEqual(tags, ["灵感", "工作/复盘"]);

  const validImg = `/api/files/${id()}`;
  const html = buildMemoHtml("第一行想法 #阅读\n第二行补充 `code #ignored`", [
    { url: validImg, alt: "screenshot" },
    { url: "https://evil.example/x.png", alt: "blocked" },
  ]);
  assert.ok(html.includes(validImg));
  assert.ok(!html.includes("evil.example"));

  const preview = extractMemoPreviewFromHtml(html);
  assert.deepEqual(preview.tags, ["阅读"]);
  assert.equal(preview.imageCount, 1);
  assert.equal(preview.images[0].src, validImg);
  assert.ok(preview.excerpt.includes("第一行想法"));
  assert.ok(preview.excerpt.includes("第二行补充"));
  assert.equal(preview.todoText, "第一行想法");
});

test("Quick Memos setup places widget below Daily TODOs, supports create/pin/search/tag/archive/resync/delete", async () => {
  const user = await makeUser("memo-owner");
  const wid = await createWorkspace(user.id, "Memo Space");
  const boot = await bootstrap(user, wid);
  const sid = boot.spaces[0].id;

  const daily = await setupDailyTodos(user, { workspaceId: wid, spaceId: sid, title: "每日待办" });
  const setup = await setupQuickMemos(user, { workspaceId: wid, title: "随手记" });

  // quickMemos is placed right below dailyTodos and full-width
  const kinds = setup.home.layout.widgets.map((w) => w.kind);
  const dailyIdx = kinds.indexOf("dailyTodos");
  const memoIdx = kinds.indexOf("quickMemos");
  assert.ok(dailyIdx >= 0);
  assert.equal(memoIdx, dailyIdx + 1);
  assert.equal(setup.home.layout.widgets[memoIdx].size, "full");

  const imgUrl = `/api/files/${id()}`;
  const m1 = await createQuickMemo(user, {
    pageId: setup.databaseId,
    text: "#灵感 周末整理书单\n把最近读完的两本书写个短评",
    images: [{ url: imgUrl, alt: "cover" }],
  });
  const m2 = await createQuickMemo(user, {
    pageId: setup.databaseId,
    text: "#临时 路由器管理后台地址记一下",
    pinned: true,
  });

  // Active list puts pinned memo first and aggregates tag stats
  const listed = await listQuickMemos(user, { pageId: setup.databaseId });
  assert.equal(listed.dailyTodoDatabaseId, daily.databaseId);
  assert.equal(listed.counts.active, 2);
  assert.equal(listed.counts.pinned, 1);
  assert.equal(listed.memos[0].id, m2.memo.id);
  assert.equal(listed.memos[1].id, m1.memo.id);
  assert.equal(listed.memos[1].imageCount, 1);
  assert.deepEqual(
    listed.tags.map((t) => t.tag).sort(),
    ["临时", "灵感"],
  );

  // Tag filter & keyword search
  const byTag = await listQuickMemos(user, { pageId: setup.databaseId, tag: "灵感" });
  assert.equal(byTag.memos.length, 1);
  assert.equal(byTag.memos[0].id, m1.memo.id);

  const byQuery = await listQuickMemos(user, { pageId: setup.databaseId, q: "路由器" });
  assert.equal(byQuery.memos.length, 1);
  assert.equal(byQuery.memos[0].id, m2.memo.id);

  // Editing row document + resyncFromDoc updates tags & excerpt
  await replaceRowDocument(m1.memo.id, "<p>#读书 周末整理书单并补充笔记</p>", user.id);
  const synced = await updateQuickMemo(user, { pageId: setup.databaseId, rowId: m1.memo.id, resyncFromDoc: true });
  assert.deepEqual(synced.memo.tags, ["读书"]);
  assert.equal(synced.memo.title, "周末整理书单并补充笔记");

  // Archiving unpins and moves to archived tab
  const archived = await updateQuickMemo(user, { pageId: setup.databaseId, rowId: m2.memo.id, archived: true });
  assert.equal(archived.memo.archived, true);
  assert.equal(archived.memo.pinned, false);

  const activeAfter = await listQuickMemos(user, { pageId: setup.databaseId, archived: false });
  assert.equal(activeAfter.counts.active, 1);
  assert.equal(activeAfter.counts.archived, 1);

  const archivedList = await listQuickMemos(user, { pageId: setup.databaseId, archived: true });
  assert.equal(archivedList.memos.length, 1);
  assert.equal(archivedList.memos[0].id, m2.memo.id);

  // Delete removes memo cleanly
  await deleteQuickMemo(user, { pageId: setup.databaseId, rowId: m2.memo.id });
  const afterDelete = await listQuickMemos(user, { pageId: setup.databaseId, archived: true });
  assert.equal(afterDelete.memos.length, 0);
});

test("Quick Memos one-click convert to Today's TODO auto-maps category and promote creates standalone page", async () => {
  const user = await makeUser("memo-linker");
  const wid = await createWorkspace(user.id, "Link Space");
  const boot = await bootstrap(user, wid);
  const sid = boot.spaces[0].id;

  const daily = await setupDailyTodos(user, { workspaceId: wid, spaceId: sid, title: "每日待办" });
  const memos = await setupQuickMemos(user, { workspaceId: wid, title: "随手记" });

  const created = await createQuickMemo(user, {
    pageId: memos.databaseId,
    text: "#生活 预约下周体检\n记得带上体检卡",
  });

  const converted = await convertMemoToDailyTodo(user, {
    pageId: memos.databaseId,
    rowId: created.memo.id,
    date: "2026-12-01",
  });
  assert.equal(converted.dailyPageId, daily.databaseId);
  assert.equal(converted.category, "life");
  assert.equal(converted.taskText, "预约下周体检");
  assert.equal(converted.memo.todoDate, "2026-12-01");

  const month = await dailyTodoMonth(user, { pageId: daily.databaseId, month: "2026-12", today: "2026-12-01" });
  const dec1 = month.entries.find((e) => e.date === "2026-12-01");
  assert.ok(dec1);
  assert.equal(dec1.total, 1);
  assert.deepEqual(dec1.byCategory, { life: { total: 1, done: 0 } });

  // Promote memo to standalone document page preserving HTML content
  const promoted = await promoteMemoToPage(user, {
    pageId: memos.databaseId,
    rowId: created.memo.id,
  });
  assert.ok(promoted.newPageId);
  assert.equal(promoted.title, "预约下周体检");
  const pageRow = await one<{ kind: string; title: string }>("SELECT kind, title FROM pages WHERE id=?", promoted.newPageId);
  assert.equal(pageRow?.kind, "document");
  assert.equal(pageRow?.title, "预约下周体检");
  const docRow = await one<{ html: string }>("SELECT html FROM documents WHERE page_id=?", promoted.newPageId);
  assert.ok(docRow?.html.includes("记得带上体检卡"));
});
