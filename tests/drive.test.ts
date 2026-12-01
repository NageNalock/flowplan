import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../lib/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-drive-test-"));
const { id, one, run } = await import("../lib/db");
const { createWorkspace } = await import("../lib/seed");
const { readableFile } = await import("../lib/file-access");
const { extractMemoPreviewFromHtml } = await import("../lib/quick-memos");
const {
  createDriveFolder,
  createDriveShare,
  downloadDriveZip,
  getPublicDriveShare,
  listDrive,
  locateDriveItem,
  moveDriveEntries,
  purgeDriveEntries,
  renameDriveEntry,
  resolvePublicDriveShareFile,
  restoreDriveEntries,
  revokeDriveShare,
  starDriveEntry,
  storeDriveUpload,
  streamPublicDriveShareZip,
  trashDriveEntries,
  unlockPublicDriveShare,
} = await import("../lib/drive");

async function makeUser(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" } as Identity;
}

test("Drive folders, nested relative-path upload, duplicate disambiguation, OCR search, locate, move cycle guard, trash/restore/purge", async () => {
  const owner = await makeUser("drive-owner");
  const stranger = await makeUser("drive-stranger");
  const wid = await createWorkspace(owner.id, "Drive Space");

  // Upload nested relative path auto-creates nested folders cleanly
  const f1 = await storeDriveUpload(owner, {
    workspaceId: wid,
    relativePath: "项目资料/2026/预算表.xlsx",
    file: {
      name: "预算表.xlsx",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content: Buffer.from("fake-xlsx-content"),
    },
  });
  assert.equal(f1.name, "预算表.xlsx");
  assert.equal(f1.kind, "sheet");
  assert.ok(f1.folderId);

  // Duplicate filename in same folder auto-disambiguates cleanly
  const f2 = await storeDriveUpload(owner, {
    workspaceId: wid,
    folderId: f1.folderId,
    file: {
      name: "预算表.xlsx",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content: Buffer.from("second-copy"),
    },
  });
  assert.equal(f2.name, "预算表 (2).xlsx");

  // readableFile authorizes workspace member for Drive file (page_id IS NULL) and rejects stranger
  const okRead = await readableFile(owner, f1.fileId);
  assert.equal(okRead.id, f1.fileId);
  await assert.rejects(() => readableFile(stranger, f1.fileId));

  // Locate deep-link resolves full ancestor breadcrumb path
  const located = await locateDriveItem(owner, wid, f1.id);
  assert.deepEqual(
    located.ancestors.map((a) => a.name),
    ["项目资料", "2026"],
  );
  assert.equal(located.item.referenceUrl, `/#drive?file=${f1.id}`);

  // Quick Memos HTML parser picks up Drive reference links cleanly
  const memoPreview = extractMemoPreviewFromHtml(`<p>参考这份表格 <a href="${f1.referenceUrl}">${f1.name}</a></p>`);
  assert.equal(memoPreview.driveRefs.length, 1);
  assert.equal(memoPreview.driveRefs[0].id, f1.id);

  // Full-text search matches extracted file_texts (PDF/Office/OCR)
  await run("INSERT INTO file_texts(file_id,text,status) VALUES(?,?,?)", f1.fileId, "第三季度营收分析关键指标", "ok");
  const ocrSearch = await listDrive(owner, { workspaceId: wid, q: "第三季度营收" });
  assert.equal(ocrSearch.items.length, 1);
  assert.equal(ocrSearch.items[0].id, f1.id);

  // Rename file updates both drive_items and files.name
  const renamed = await renameDriveEntry(owner, { workspaceId: wid, kind: "file", id: f2.id, name: "终版预算.xlsx" });
  assert.equal(renamed.item?.name, "终版预算.xlsx");
  const fileRow = await one<{ name: string }>("SELECT name FROM files WHERE id=?", f2.fileId);
  assert.equal(fileRow?.name, "终版预算.xlsx");

  // Cycle guard refuses moving parent folder into its own child
  const rootFolderId = located.ancestors[0].id;
  const childFolderId = located.ancestors[1].id;
  await assert.rejects(
    () => moveDriveEntries(owner, { workspaceId: wid, folderIds: [rootFolderId], targetFolderId: childFolderId }),
    /folder|ordner/i,
  );

  // Star, ZIP download, Trash -> Restore -> Purge
  await starDriveEntry(owner, { workspaceId: wid, kind: "file", id: f1.id, starred: true });
  const starred = await listDrive(owner, { workspaceId: wid, view: "starred" });
  assert.equal(starred.items.length, 1);

  const zipResp = await downloadDriveZip(owner, { workspaceId: wid, folderIds: [rootFolderId] });
  assert.equal(zipResp.status, 200);
  const zipBytes = Buffer.from(await zipResp.arrayBuffer());
  assert.equal(zipBytes.subarray(0, 2).toString(), "PK");

  await trashDriveEntries(owner, { workspaceId: wid, itemIds: [f2.id] });
  const trashList = await listDrive(owner, { workspaceId: wid, view: "trash" });
  assert.equal(trashList.items.length, 1);

  await restoreDriveEntries(owner, { workspaceId: wid, itemIds: [f2.id] });
  const trashAfterRestore = await listDrive(owner, { workspaceId: wid, view: "trash" });
  assert.equal(trashAfterRestore.items.length, 0);

  await trashDriveEntries(owner, { workspaceId: wid, itemIds: [f2.id] });
  await purgeDriveEntries(owner, { workspaceId: wid, emptyTrash: true });
  const goneFile = await one("SELECT 1 FROM files WHERE id=?", f2.fileId);
  assert.equal(goneFile, undefined);
});

test("Drive external shares strictly enforce mandatory expiration, optional passcode unlock, folder ZIP, and revocation", async () => {
  const owner = await makeUser("share-owner");
  const wid = await createWorkspace(owner.id, "Share Space");

  const folder = await createDriveFolder(owner, { workspaceId: wid, name: "公开资料" });
  const uploaded = await storeDriveUpload(owner, {
    workspaceId: wid,
    folderId: folder.id,
    file: { name: "手册.txt", mime: "text/plain", content: Buffer.from("Hello Drive Share!") },
  });

  // 1. Missing expiration is strictly rejected
  await assert.rejects(
    () => createDriveShare(owner, { workspaceId: wid, targetKind: "file", targetId: uploaded.id }),
    /expiration|ablaufdatum/i,
  );

  // 2. Past expiration is strictly rejected
  await assert.rejects(
    () =>
      createDriveShare(owner, {
        workspaceId: wid,
        targetKind: "file",
        targetId: uploaded.id,
        expiresAt: Date.now() - 60_000,
      }),
    /5 minutes|5 minuten/i,
  );

  // 3. Passcode-protected folder share stays locked until verified
  const folderShare = await createDriveShare(owner, {
    workspaceId: wid,
    targetKind: "folder",
    targetId: folder.id,
    expiresInHours: 24,
    passcode: "7K4M",
  });
  assert.equal(folderShare.hasPasscode, true);

  const reqNoCookie = new Request("https://notes.example.test/api/drive-share/" + folderShare.token);
  const locked = await getPublicDriveShare(reqNoCookie, folderShare.token);
  assert.equal(locked.status, "locked");
  assert.equal(locked.targetName, "公开资料");
  await assert.rejects(() => resolvePublicDriveShareFile(reqNoCookie, folderShare.token, uploaded.id));

  // Wrong passcode refused
  await assert.rejects(() => unlockPublicDriveShare(reqNoCookie, folderShare.token, "WRONG"));

  // Right passcode returns HttpOnly signed cookie; subsequent requests succeed
  const { cookieHeader } = await unlockPublicDriveShare(reqNoCookie, folderShare.token, "7K4M");
  assert.ok(cookieHeader.includes("HttpOnly"));
  const cookiePair = cookieHeader.split(";")[0];
  const reqUnlocked = new Request("https://notes.example.test/api/drive-share/" + folderShare.token, {
    headers: { cookie: cookiePair },
  });

  const unlocked = await getPublicDriveShare(reqUnlocked, folderShare.token);
  assert.equal(unlocked.status, "ok");
  assert.equal(unlocked.targetKind, "folder");
  assert.equal(unlocked.files.length, 1);
  assert.equal(unlocked.files[0].name, "手册.txt");

  const resolvedFile = await resolvePublicDriveShareFile(reqUnlocked, folderShare.token, uploaded.id, true);
  assert.equal(resolvedFile.id, uploaded.fileId);

  const shareZip = await streamPublicDriveShareZip(reqUnlocked, folderShare.token);
  assert.equal(shareZip.status, 200);
  assert.equal(Buffer.from(await shareZip.arrayBuffer()).subarray(0, 2).toString(), "PK");

  // 4. Revoking the share immediately blocks access with 410
  await revokeDriveShare(owner, { workspaceId: wid, shareId: folderShare.id });
  await assert.rejects(
    () => getPublicDriveShare(reqUnlocked, folderShare.token),
    (err: unknown) => (err as { status?: number })?.status === 410,
  );
});
