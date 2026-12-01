import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { Readable } from "node:stream";
import { ZipFile } from "yazl";
import { z } from "zod";
import { all, audit, id, nowText, one, onTransactionRollback, run, transaction } from "./db";
import { HttpError } from "./auth";
import { memberRole, requireMember } from "./permissions";
import { enforceQuota } from "./instance-ops";
import { enforceUserStorage } from "./user-limits";
import { localUpload, publishUpload, unpublishUpload, uploadPath, uploadsDir } from "./storage";
import { signValue, validSignature } from "./secret-box";
import { ct } from "./content-locale";
import {
  driveKindOf,
  driveReferenceUrl,
  type DriveAncestor,
  type DriveFileKind,
  type DriveFolder,
  type DriveItem,
  type DriveListPayload,
  type DriveLocatePayload,
  type DriveShareEntry,
  type DriveViewMode,
  type PublicDriveSharePayload,
} from "./drive-shared";
import type { Identity } from "./types";

const uuid = z.uuid();
const MAX_EXPIRY_MS = 365 * 24 * 60 * 60 * 1000;
const MIN_EXPIRY_MS = 5 * 60 * 1000;
const MAX_ZIP_FILES = 500;
const MAX_ZIP_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GiB per ZIP archive

export function driveMaxUploadMb(): number {
  const env = Number(process.env.FLOWPLAN_DRIVE_MAX_MB || "");
  if (Number.isFinite(env) && env >= 10 && env <= 10_240) return Math.floor(env);
  return 500;
}

export function sanitizeDriveName(raw: string, fallback = "untitled"): string {
  const cleaned = (raw || "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]+/g, "_")
    .replace(/^\.+$/, "")
    .trim()
    .slice(0, 160);
  return cleaned || fallback;
}

function splitNameExt(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1 || name.length - dot > 14) {
    return { stem: name, ext: "" };
  }
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

type FolderRow = {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  name: string;
  starred: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by: string | null;
};

type ItemRow = {
  id: string;
  workspace_id: string;
  folder_id: string | null;
  file_id: string;
  name: string;
  mime: string;
  size: number;
  starred: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_by: string | null;
  folder_name?: string | null;
};

type ShareRow = {
  id: string;
  token: string;
  workspace_id: string;
  target_kind: "file" | "folder";
  target_id: string;
  passcode_hash: string | null;
  expires_at: number;
  views: number;
  downloads: number;
  revoked_at: string | null;
  created_by: string | null;
  created_at: string;
};

function toFolder(r: FolderRow, childCount?: number): DriveFolder {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    parentId: r.parent_id,
    name: r.name,
    starred: !!r.starred,
    ...(childCount !== undefined ? { childCount } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
  };
}

function toItem(r: ItemRow): DriveItem {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    folderId: r.folder_id,
    fileId: r.file_id,
    name: r.name,
    mime: r.mime || "application/octet-stream",
    size: Number(r.size || 0),
    kind: driveKindOf(r.mime || "", r.name),
    starred: !!r.starred,
    url: `/api/files/${r.file_id}`,
    downloadUrl: `/api/files/${r.file_id}?download=1`,
    referenceUrl: driveReferenceUrl(r.id),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at,
    ...(r.folder_name !== undefined ? { folderName: r.folder_name } : {}),
  };
}

async function folderAncestors(workspaceId: string, folderId: string | null): Promise<DriveAncestor[]> {
  if (!folderId) return [];
  const allFolders = await all<Pick<FolderRow, "id" | "parent_id" | "name" | "deleted_at">>(
    "SELECT id, parent_id, name, deleted_at FROM drive_folders WHERE workspace_id=?",
    workspaceId,
  );
  const byId = new Map(allFolders.map((f) => [f.id, f]));
  const chain: DriveAncestor[] = [];
  const seen = new Set<string>();
  let cur: string | null = folderId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const f = byId.get(cur);
    if (!f || f.deleted_at) break;
    chain.push({ id: f.id, name: f.name });
    cur = f.parent_id;
  }
  return chain.reverse();
}

async function uniqueItemName(workspaceId: string, folderId: string | null, desired: string, excludeId?: string): Promise<string> {
  const base = sanitizeDriveName(desired, "file");
  const rows = folderId
    ? await all<{ id: string; name: string }>(
        "SELECT id, name FROM drive_items WHERE workspace_id=? AND folder_id=? AND deleted_at IS NULL",
        workspaceId,
        folderId,
      )
    : await all<{ id: string; name: string }>(
        "SELECT id, name FROM drive_items WHERE workspace_id=? AND folder_id IS NULL AND deleted_at IS NULL",
        workspaceId,
      );
  const used = new Set(rows.filter((r) => r.id !== excludeId).map((r) => r.name.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  const { stem, ext } = splitNameExt(base);
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem}-${id().slice(0, 6)}${ext}`;
}

async function ensureFolderPath(
  user: Identity,
  workspaceId: string,
  baseFolderId: string | null,
  relativeDirSegments: string[],
): Promise<string | null> {
  let parentId = baseFolderId;
  for (const rawSeg of relativeDirSegments) {
    const seg = sanitizeDriveName(rawSeg, "");
    if (!seg || seg === "." || seg === "..") continue;
    const existing = parentId
      ? await one<{ id: string }>(
          "SELECT id FROM drive_folders WHERE workspace_id=? AND parent_id=? AND lower(name)=lower(?) AND deleted_at IS NULL LIMIT 1",
          workspaceId,
          parentId,
          seg,
        )
      : await one<{ id: string }>(
          "SELECT id FROM drive_folders WHERE workspace_id=? AND parent_id IS NULL AND lower(name)=lower(?) AND deleted_at IS NULL LIMIT 1",
          workspaceId,
          seg,
        );
    if (existing) {
      parentId = existing.id;
      continue;
    }
    const newId = id();
    const now = nowText();
    await run(
      "INSERT INTO drive_folders(id,workspace_id,parent_id,name,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
      newId,
      workspaceId,
      parentId,
      seg,
      user.id,
      now,
      now,
    );
    parentId = newId;
  }
  return parentId;
}

async function computeStats(workspaceId: string) {
  const [fRow, dRow, sRow, tfRow, tdRow] = await Promise.all([
    one<{ n: number; bytes: number }>(
      "SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM drive_items WHERE workspace_id=? AND deleted_at IS NULL",
      workspaceId,
    ),
    one<{ n: number }>(
      "SELECT COUNT(*) n FROM drive_folders WHERE workspace_id=? AND deleted_at IS NULL",
      workspaceId,
    ),
    one<{ n: number }>(
      "SELECT COUNT(*) n FROM drive_shares WHERE workspace_id=? AND revoked_at IS NULL AND expires_at>?",
      workspaceId,
      Date.now(),
    ),
    one<{ n: number }>(
      "SELECT COUNT(*) n FROM drive_items WHERE workspace_id=? AND deleted_at IS NOT NULL",
      workspaceId,
    ),
    one<{ n: number }>(
      "SELECT COUNT(*) n FROM drive_folders WHERE workspace_id=? AND deleted_at IS NOT NULL",
      workspaceId,
    ),
  ]);
  return {
    totalFiles: Number(fRow?.n || 0),
    totalFolders: Number(dRow?.n || 0),
    totalBytes: Number(fRow?.bytes || 0),
    activeShares: Number(sRow?.n || 0),
    trashedCount: Number(tfRow?.n || 0) + Number(tdRow?.n || 0),
  };
}

export async function listDrive(
  user: Identity,
  input: {
    workspaceId: string;
    view?: DriveViewMode;
    folderId?: string | null;
    kind?: DriveFileKind | "all";
    q?: string;
    sort?: "name" | "size" | "updated" | "created";
    dir?: "asc" | "desc";
  },
): Promise<DriveListPayload> {
  const workspaceId = uuid.parse(input.workspaceId);
  await requireMember(user, workspaceId);
  const role = await memberRole(user, workspaceId);
  const editable = role === "editor" || role === "owner";

  const view: DriveViewMode = input.view || "browse";
  const folderId = input.folderId ? uuid.parse(input.folderId) : null;
  const query = (input.q || "").trim().toLowerCase();
  const filterKind = input.kind && input.kind !== "all" ? input.kind : null;
  const sort = input.sort || "updated";
  const dir = input.dir === "asc" ? "asc" : "desc";

  const stats = await computeStats(workspaceId);

  if (view === "shares") {
    const shares = await listDriveShares(user, workspaceId);
    return { workspaceId, view, folder: null, ancestors: [], folders: [], items: [], shares, stats, editable };
  }

  let currentFolder: DriveFolder | null = null;
  let ancestors: DriveAncestor[] = [];

  if (view === "browse" && folderId) {
    const f = await one<FolderRow>(
      "SELECT * FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      folderId,
      workspaceId,
    );
    if (!f) throw new HttpError(404, ct("Ordner nicht gefunden.", "Folder not found."));
    currentFolder = toFolder(f);
    ancestors = await folderAncestors(workspaceId, folderId);
  }

  let folderRows: FolderRow[] = [];
  let itemRows: ItemRow[] = [];

  if (view === "trash") {
    folderRows = await all<FolderRow>(
      "SELECT * FROM drive_folders WHERE workspace_id=? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC",
      workspaceId,
    );
    // Only list trashed folders whose parent isn't also trashed, or show all top-level trashed entries cleanly.
    const trashedFolderIds = new Set(folderRows.map((f) => f.id));
    folderRows = folderRows.filter((f) => !f.parent_id || !trashedFolderIds.has(f.parent_id));
    itemRows = await all<ItemRow>(
      `SELECT i.*, f.name AS folder_name
       FROM drive_items i
       LEFT JOIN drive_folders f ON f.id = i.folder_id
       WHERE i.workspace_id=? AND i.deleted_at IS NOT NULL
       ORDER BY i.deleted_at DESC`,
      workspaceId,
    );
    itemRows = itemRows.filter((i) => !i.folder_id || !trashedFolderIds.has(i.folder_id));
  } else if (view === "starred") {
    folderRows = await all<FolderRow>(
      "SELECT * FROM drive_folders WHERE workspace_id=? AND deleted_at IS NULL AND starred=1 ORDER BY lower(name) ASC",
      workspaceId,
    );
    itemRows = await all<ItemRow>(
      `SELECT i.*, f.name AS folder_name
       FROM drive_items i
       LEFT JOIN drive_folders f ON f.id = i.folder_id
       WHERE i.workspace_id=? AND i.deleted_at IS NULL AND i.starred=1`,
      workspaceId,
    );
  } else if (view === "category" || query) {
    if (query) {
      folderRows = await all<FolderRow>(
        "SELECT * FROM drive_folders WHERE workspace_id=? AND deleted_at IS NULL AND lower(name) LIKE ? ORDER BY lower(name) ASC",
        workspaceId,
        `%${query}%`,
      );
      itemRows = await all<ItemRow>(
        `SELECT i.*, f.name AS folder_name
         FROM drive_items i
         LEFT JOIN drive_folders f ON f.id = i.folder_id
         LEFT JOIN file_texts ft ON ft.file_id = i.file_id
         WHERE i.workspace_id=? AND i.deleted_at IS NULL
           AND (lower(i.name) LIKE ? OR lower(COALESCE(ft.text, '')) LIKE ?)`,
        workspaceId,
        `%${query}%`,
        `%${query}%`,
      );
    } else {
      itemRows = await all<ItemRow>(
        `SELECT i.*, f.name AS folder_name
         FROM drive_items i
         LEFT JOIN drive_folders f ON f.id = i.folder_id
         WHERE i.workspace_id=? AND i.deleted_at IS NULL`,
        workspaceId,
      );
    }
  } else {
    folderRows = folderId
      ? await all<FolderRow>(
          "SELECT * FROM drive_folders WHERE workspace_id=? AND parent_id=? AND deleted_at IS NULL",
          workspaceId,
          folderId,
        )
      : await all<FolderRow>(
          "SELECT * FROM drive_folders WHERE workspace_id=? AND parent_id IS NULL AND deleted_at IS NULL",
          workspaceId,
        );
    itemRows = folderId
      ? await all<ItemRow>(
          `SELECT i.*, f.name AS folder_name
           FROM drive_items i
           LEFT JOIN drive_folders f ON f.id = i.folder_id
           WHERE i.workspace_id=? AND i.folder_id=? AND i.deleted_at IS NULL`,
          workspaceId,
          folderId,
        )
      : await all<ItemRow>(
          `SELECT i.*, NULL AS folder_name
           FROM drive_items i
           WHERE i.workspace_id=? AND i.folder_id IS NULL AND i.deleted_at IS NULL`,
          workspaceId,
        );
  }

  // Compute direct child counts for visible folders
  const childCounts = new Map<string, number>();
  if (folderRows.length && view !== "trash") {
    const fids = folderRows.map((f) => f.id);
    const ph = fids.map(() => "?").join(",");
    const [subF, subI] = await Promise.all([
      all<{ pid: string; n: number }>(
        `SELECT parent_id pid, COUNT(*) n FROM drive_folders WHERE parent_id IN (${ph}) AND deleted_at IS NULL GROUP BY parent_id`,
        ...fids,
      ),
      all<{ fid: string; n: number }>(
        `SELECT folder_id fid, COUNT(*) n FROM drive_items WHERE folder_id IN (${ph}) AND deleted_at IS NULL GROUP BY folder_id`,
        ...fids,
      ),
    ]);
    for (const r of subF) childCounts.set(r.pid, (childCounts.get(r.pid) || 0) + Number(r.n));
    for (const r of subI) childCounts.set(r.fid, (childCounts.get(r.fid) || 0) + Number(r.n));
  }

  let items = itemRows.map(toItem);
  if (filterKind) {
    items = items.filter((item) => item.kind === filterKind);
  }

  const mult = dir === "asc" ? 1 : -1;
  const folders = folderRows
    .map((r) => toFolder(r, childCounts.get(r.id) ?? 0))
    .sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name, undefined, { numeric: true }) * mult;
      if (sort === "created") return a.createdAt.localeCompare(b.createdAt) * mult;
      return a.updatedAt.localeCompare(b.updatedAt) * mult;
    });

  items.sort((a, b) => {
    if (sort === "name") return a.name.localeCompare(b.name, undefined, { numeric: true }) * mult;
    if (sort === "size") return (a.size - b.size) * mult;
    if (sort === "created") return a.createdAt.localeCompare(b.createdAt) * mult;
    return a.updatedAt.localeCompare(b.updatedAt) * mult;
  });

  return {
    workspaceId,
    view,
    folder: currentFolder,
    ancestors,
    folders: filterKind ? [] : folders,
    items,
    stats,
    editable,
  };
}

export async function locateDriveItem(user: Identity, workspaceId: string, itemId: string): Promise<DriveLocatePayload> {
  const wid = uuid.parse(workspaceId);
  const iid = uuid.parse(itemId);
  await requireMember(user, wid);
  const row = await one<ItemRow>(
    `SELECT i.*, f.name AS folder_name
     FROM drive_items i
     LEFT JOIN drive_folders f ON f.id = i.folder_id
     WHERE i.id=? AND i.workspace_id=?`,
    iid,
    wid,
  );
  if (!row) throw new HttpError(404, ct("Datei im Drive nicht gefunden.", "Drive file not found."));
  const ancestors = row.deleted_at ? [] : await folderAncestors(wid, row.folder_id);
  return { item: toItem(row), ancestors };
}

export async function listDriveFoldersTree(user: Identity, workspaceId: string): Promise<DriveFolder[]> {
  const wid = uuid.parse(workspaceId);
  await requireMember(user, wid);
  const rows = await all<FolderRow>(
    "SELECT * FROM drive_folders WHERE workspace_id=? AND deleted_at IS NULL ORDER BY lower(name) ASC",
    wid,
  );
  return rows.map((r) => toFolder(r));
}

export async function createDriveFolder(
  user: Identity,
  input: { workspaceId: string; parentId?: string | null; name: string },
): Promise<DriveFolder> {
  const workspaceId = uuid.parse(input.workspaceId);
  const parentId = input.parentId ? uuid.parse(input.parentId) : null;
  await requireMember(user, workspaceId, "editor");
  const name = sanitizeDriveName(input.name, "");
  if (!name) throw new HttpError(400, ct("Ordnername darf nicht leer sein.", "Folder name cannot be empty."));

  if (parentId) {
    const parent = await one<{ id: string }>(
      "SELECT id FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      parentId,
      workspaceId,
    );
    if (!parent) throw new HttpError(404, ct("Übergeordneter Ordner nicht gefunden.", "Parent folder not found."));
  }

  const dup = parentId
    ? await one<{ id: string }>(
        "SELECT id FROM drive_folders WHERE workspace_id=? AND parent_id=? AND lower(name)=lower(?) AND deleted_at IS NULL",
        workspaceId,
        parentId,
        name,
      )
    : await one<{ id: string }>(
        "SELECT id FROM drive_folders WHERE workspace_id=? AND parent_id IS NULL AND lower(name)=lower(?) AND deleted_at IS NULL",
        workspaceId,
        name,
      );
  if (dup) throw new HttpError(409, ct("Ein Ordner mit diesem Namen existiert hier bereits.", "A folder with this name already exists here."));

  const fid = id();
  const now = nowText();
  await run(
    "INSERT INTO drive_folders(id,workspace_id,parent_id,name,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
    fid,
    workspaceId,
    parentId,
    name,
    user.id,
    now,
    now,
  );
  await audit(user.id, "drive.folder.create", fid, name);
  return {
    id: fid,
    workspaceId,
    parentId,
    name,
    starred: false,
    childCount: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

export async function storeDriveUpload(
  user: Identity,
  input: {
    workspaceId: string;
    folderId?: string | null;
    relativePath?: string | null;
    file: { id?: string; name: string; mime: string } & ({ path: string; size: number } | { content: Buffer });
  },
): Promise<DriveItem> {
  const workspaceId = uuid.parse(input.workspaceId);
  let targetFolderId = input.folderId ? uuid.parse(input.folderId) : null;
  await requireMember(user, workspaceId, "editor");

  const size = "content" in input.file ? input.file.content.length : input.file.size;
  const maxBytes = driveMaxUploadMb() * 1024 * 1024;
  if (size > maxBytes) {
    throw new HttpError(
      413,
      ct(`Datei überschreitet das Limit von ${driveMaxUploadMb()} MB.`, `File exceeds the ${driveMaxUploadMb()} MB limit.`),
    );
  }

  if (targetFolderId) {
    const folder = await one<{ id: string }>(
      "SELECT id FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      targetFolderId,
      workspaceId,
    );
    if (!folder) throw new HttpError(404, ct("Zielordner nicht gefunden.", "Target folder not found."));
  }

  // Support uploading entire folders via webkitRelativePath (e.g. "Docs/2026/report.pdf")
  const rel = (input.relativePath || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
  const relSegments = rel ? rel.split("/").filter(Boolean) : [];
  if (relSegments.length > 1) {
    targetFolderId = await ensureFolderPath(user, workspaceId, targetFolderId, relSegments.slice(0, -1));
  }

  const desiredName = relSegments.length ? relSegments[relSegments.length - 1] : input.file.name;
  const finalName = await uniqueItemName(workspaceId, targetFolderId, desiredName);
  const fileId = input.file.id || id();
  const itemId = id();
  const mime = (input.file.mime || "application/octet-stream").slice(0, 120);
  const targetDiskPath = uploadPath(fileId);

  mkdirSync(uploadsDir(), { recursive: true });
  if ("content" in input.file) {
    writeFileSync(targetDiskPath, input.file.content, { flag: "wx" });
  } else {
    linkSync(input.file.path, targetDiskPath);
    rmSync(input.file.path, { force: true });
  }

  async function discard() {
    rmSync(targetDiskPath, { force: true });
    await unpublishUpload(fileId).catch(() => {});
  }

  const now = nowText();
  try {
    await publishUpload(fileId);
    await transaction(async () => {
      await enforceQuota(workspaceId, size);
      await enforceUserStorage(user, size);
      await run(
        "INSERT INTO files(id,page_id,name,mime,size,created_by,created_at) VALUES(?,NULL,?,?,?,?,?)",
        fileId,
        finalName,
        mime,
        size,
        user.id,
        now,
      );
      await run(
        "INSERT INTO drive_items(id,workspace_id,folder_id,file_id,name,mime,size,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
        itemId,
        workspaceId,
        targetFolderId,
        fileId,
        finalName,
        mime,
        size,
        user.id,
        now,
        now,
      );
      await audit(user.id, "drive.upload", itemId, finalName);
      onTransactionRollback(() => {
        void discard().catch(() => {});
      });
    }, user);
  } catch (err) {
    await discard();
    throw err;
  }

  return toItem({
    id: itemId,
    workspace_id: workspaceId,
    folder_id: targetFolderId,
    file_id: fileId,
    name: finalName,
    mime,
    size,
    starred: 0,
    created_by: user.id,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    deleted_by: null,
  });
}

export async function renameDriveEntry(
  user: Identity,
  input: { workspaceId: string; kind: "file" | "folder"; id: string; name: string },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const entryId = uuid.parse(input.id);
  await requireMember(user, workspaceId, "editor");
  const clean = sanitizeDriveName(input.name, "");
  if (!clean) throw new HttpError(400, ct("Name darf nicht leer sein.", "Name cannot be empty."));
  const now = nowText();

  if (input.kind === "folder") {
    const folder = await one<FolderRow>(
      "SELECT * FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      entryId,
      workspaceId,
    );
    if (!folder) throw new HttpError(404, ct("Ordner nicht gefunden.", "Folder not found."));
    const dup = folder.parent_id
      ? await one<{ id: string }>(
          "SELECT id FROM drive_folders WHERE workspace_id=? AND parent_id=? AND lower(name)=lower(?) AND id<>? AND deleted_at IS NULL",
          workspaceId,
          folder.parent_id,
          clean,
          entryId,
        )
      : await one<{ id: string }>(
          "SELECT id FROM drive_folders WHERE workspace_id=? AND parent_id IS NULL AND lower(name)=lower(?) AND id<>? AND deleted_at IS NULL",
          workspaceId,
          clean,
          entryId,
        );
    if (dup) throw new HttpError(409, ct("Ein Ordner mit diesem Namen existiert hier bereits.", "A folder with this name already exists here."));
    await run("UPDATE drive_folders SET name=?, updated_at=? WHERE id=?", clean, now, entryId);
    return { folder: toFolder({ ...folder, name: clean, updated_at: now }) };
  }

  const item = await one<ItemRow>(
    "SELECT * FROM drive_items WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
    entryId,
    workspaceId,
  );
  if (!item) throw new HttpError(404, ct("Datei nicht gefunden.", "File not found."));
  const finalName = await uniqueItemName(workspaceId, item.folder_id, clean, entryId);
  await transaction(async () => {
    await run("UPDATE drive_items SET name=?, updated_at=? WHERE id=?", finalName, now, entryId);
    await run("UPDATE files SET name=? WHERE id=?", finalName, item.file_id);
  }, user);
  return { item: toItem({ ...item, name: finalName, updated_at: now }) };
}

async function collectSubtreeFolderIds(workspaceId: string, rootIds: string[]): Promise<string[]> {
  if (!rootIds.length) return [];
  const allFolders = await all<Pick<FolderRow, "id" | "parent_id">>(
    "SELECT id, parent_id FROM drive_folders WHERE workspace_id=?",
    workspaceId,
  );
  const children = new Map<string, string[]>();
  for (const f of allFolders) {
    if (!f.parent_id) continue;
    const list = children.get(f.parent_id);
    if (list) list.push(f.id);
    else children.set(f.parent_id, [f.id]);
  }
  const visited = new Set<string>();
  const stack = [...rootIds];
  while (stack.length) {
    const cur = stack.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const c of children.get(cur) || []) stack.push(c);
  }
  return [...visited];
}

export async function moveDriveEntries(
  user: Identity,
  input: { workspaceId: string; folderIds?: string[]; itemIds?: string[]; targetFolderId: string | null },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const targetFolderId = input.targetFolderId ? uuid.parse(input.targetFolderId) : null;
  const folderIds = (input.folderIds || []).map((x) => uuid.parse(x));
  const itemIds = (input.itemIds || []).map((x) => uuid.parse(x));
  await requireMember(user, workspaceId, "editor");

  if (targetFolderId) {
    const target = await one<{ id: string }>(
      "SELECT id FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      targetFolderId,
      workspaceId,
    );
    if (!target) throw new HttpError(404, ct("Zielordner nicht gefunden.", "Target folder not found."));
    // Cycle guard: cannot move a folder into itself or any of its descendants.
    if (folderIds.length) {
      const subtree = new Set(await collectSubtreeFolderIds(workspaceId, folderIds));
      if (subtree.has(targetFolderId)) {
        throw new HttpError(400, ct("Ein Ordner kann nicht in sich selbst verschoben werden.", "Cannot move a folder into itself or its subfolder."));
      }
    }
  }

  const now = nowText();
  for (const fid of folderIds) {
    const folder = await one<FolderRow>(
      "SELECT * FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      fid,
      workspaceId,
    );
    if (!folder) continue;
    await run("UPDATE drive_folders SET parent_id=?, updated_at=? WHERE id=?", targetFolderId, now, fid);
  }
  for (const iid of itemIds) {
    const item = await one<ItemRow>(
      "SELECT * FROM drive_items WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      iid,
      workspaceId,
    );
    if (!item) continue;
    const finalName = await uniqueItemName(workspaceId, targetFolderId, item.name, iid);
    await run("UPDATE drive_items SET folder_id=?, name=?, updated_at=? WHERE id=?", targetFolderId, finalName, now, iid);
    if (finalName !== item.name) await run("UPDATE files SET name=? WHERE id=?", finalName, item.file_id);
  }
  return { ok: true, movedFolders: folderIds.length, movedItems: itemIds.length };
}

export async function starDriveEntry(
  user: Identity,
  input: { workspaceId: string; kind: "file" | "folder"; id: string; starred: boolean },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const entryId = uuid.parse(input.id);
  await requireMember(user, workspaceId, "editor");
  const table = input.kind === "folder" ? "drive_folders" : "drive_items";
  await run(`UPDATE ${table} SET starred=? WHERE id=? AND workspace_id=? AND deleted_at IS NULL`, input.starred ? 1 : 0, entryId, workspaceId);
  return { ok: true, starred: !!input.starred };
}

export async function trashDriveEntries(
  user: Identity,
  input: { workspaceId: string; folderIds?: string[]; itemIds?: string[] },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const folderIds = (input.folderIds || []).map((x) => uuid.parse(x));
  const itemIds = (input.itemIds || []).map((x) => uuid.parse(x));
  await requireMember(user, workspaceId, "editor");

  const allFolderIds = await collectSubtreeFolderIds(workspaceId, folderIds);
  const now = nowText();

  await transaction(async () => {
    if (allFolderIds.length) {
      const ph = allFolderIds.map(() => "?").join(",");
      await run(
        `UPDATE drive_folders SET deleted_at=?, deleted_by=?, starred=0 WHERE workspace_id=? AND id IN (${ph}) AND deleted_at IS NULL`,
        now,
        user.id,
        workspaceId,
        ...allFolderIds,
      );
      const nestedFiles = await all<{ id: string; file_id: string }>(
        `SELECT id, file_id FROM drive_items WHERE workspace_id=? AND folder_id IN (${ph}) AND deleted_at IS NULL`,
        workspaceId,
        ...allFolderIds,
      );
      if (nestedFiles.length) {
        const iph = nestedFiles.map(() => "?").join(",");
        await run(
          `UPDATE drive_items SET deleted_at=?, deleted_by=?, starred=0 WHERE id IN (${iph})`,
          now,
          user.id,
          ...nestedFiles.map((x) => x.id),
        );
        await run(
          `UPDATE files SET deleted_at=?, deleted_by=? WHERE id IN (${iph})`,
          now,
          user.id,
          ...nestedFiles.map((x) => x.file_id),
        );
      }
    }

    if (itemIds.length) {
      const ph = itemIds.map(() => "?").join(",");
      const direct = await all<{ id: string; file_id: string }>(
        `SELECT id, file_id FROM drive_items WHERE workspace_id=? AND id IN (${ph}) AND deleted_at IS NULL`,
        workspaceId,
        ...itemIds,
      );
      if (direct.length) {
        const iph = direct.map(() => "?").join(",");
        await run(
          `UPDATE drive_items SET deleted_at=?, deleted_by=?, starred=0 WHERE id IN (${iph})`,
          now,
          user.id,
          ...direct.map((x) => x.id),
        );
        await run(
          `UPDATE files SET deleted_at=?, deleted_by=? WHERE id IN (${iph})`,
          now,
          user.id,
          ...direct.map((x) => x.file_id),
        );
      }
    }
  }, user);

  return { ok: true };
}

export async function restoreDriveEntries(
  user: Identity,
  input: { workspaceId: string; folderIds?: string[]; itemIds?: string[] },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const folderIds = (input.folderIds || []).map((x) => uuid.parse(x));
  const itemIds = (input.itemIds || []).map((x) => uuid.parse(x));
  await requireMember(user, workspaceId, "editor");

  const allFolderIds = await collectSubtreeFolderIds(workspaceId, folderIds);
  const allFolderSet = new Set(allFolderIds);
  const now = nowText();

  await transaction(async () => {
    for (const fid of folderIds) {
      const f = await one<FolderRow>("SELECT * FROM drive_folders WHERE id=? AND workspace_id=?", fid, workspaceId);
      if (!f) continue;
      let parentId = f.parent_id;
      if (parentId && !allFolderSet.has(parentId)) {
        const p = await one<{ deleted_at: string | null }>("SELECT deleted_at FROM drive_folders WHERE id=?", parentId);
        if (!p || p.deleted_at) parentId = null;
      }
      await run("UPDATE drive_folders SET parent_id=?, deleted_at=NULL, deleted_by=NULL, updated_at=? WHERE id=?", parentId, now, fid);
    }

    if (allFolderIds.length) {
      const ph = allFolderIds.map(() => "?").join(",");
      await run(
        `UPDATE drive_folders SET deleted_at=NULL, deleted_by=NULL, updated_at=? WHERE workspace_id=? AND id IN (${ph})`,
        now,
        workspaceId,
        ...allFolderIds,
      );
      const nested = await all<{ id: string; file_id: string }>(
        `SELECT id, file_id FROM drive_items WHERE workspace_id=? AND folder_id IN (${ph}) AND deleted_at IS NOT NULL`,
        workspaceId,
        ...allFolderIds,
      );
      if (nested.length) {
        const iph = nested.map(() => "?").join(",");
        await run(`UPDATE drive_items SET deleted_at=NULL, deleted_by=NULL, updated_at=? WHERE id IN (${iph})`, now, ...nested.map((x) => x.id));
        await run(`UPDATE files SET deleted_at=NULL, deleted_by=NULL WHERE id IN (${iph})`, ...nested.map((x) => x.file_id));
      }
    }

    for (const iid of itemIds) {
      const item = await one<ItemRow>("SELECT * FROM drive_items WHERE id=? AND workspace_id=?", iid, workspaceId);
      if (!item) continue;
      let folderId = item.folder_id;
      if (folderId) {
        const p = await one<{ deleted_at: string | null }>("SELECT deleted_at FROM drive_folders WHERE id=?", folderId);
        if (!p || p.deleted_at) folderId = null;
      }
      await run("UPDATE drive_items SET folder_id=?, deleted_at=NULL, deleted_by=NULL, updated_at=? WHERE id=?", folderId, now, iid);
      await run("UPDATE files SET deleted_at=NULL, deleted_by=NULL WHERE id=?", item.file_id);
    }
  }, user);

  return { ok: true };
}

export async function purgeDriveEntries(
  user: Identity,
  input: { workspaceId: string; folderIds?: string[]; itemIds?: string[]; emptyTrash?: boolean },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  await requireMember(user, workspaceId, "editor");

  let folderIds: string[] = [];
  let itemIds: string[] = [];

  if (input.emptyTrash) {
    folderIds = (
      await all<{ id: string }>("SELECT id FROM drive_folders WHERE workspace_id=? AND deleted_at IS NOT NULL", workspaceId)
    ).map((r) => r.id);
    itemIds = (
      await all<{ id: string }>("SELECT id FROM drive_items WHERE workspace_id=? AND deleted_at IS NOT NULL", workspaceId)
    ).map((r) => r.id);
  } else {
    folderIds = await collectSubtreeFolderIds(
      workspaceId,
      (input.folderIds || []).map((x) => uuid.parse(x)),
    );
    itemIds = (input.itemIds || []).map((x) => uuid.parse(x));
  }

  const fileIdsToDelete = new Set<string>();
  await transaction(async () => {
    if (folderIds.length) {
      const ph = folderIds.map(() => "?").join(",");
      const nested = await all<{ file_id: string }>(
        `SELECT file_id FROM drive_items WHERE workspace_id=? AND folder_id IN (${ph})`,
        workspaceId,
        ...folderIds,
      );
      for (const n of nested) fileIdsToDelete.add(n.file_id);
    }
    if (itemIds.length) {
      const ph = itemIds.map(() => "?").join(",");
      const direct = await all<{ file_id: string }>(
        `SELECT file_id FROM drive_items WHERE workspace_id=? AND id IN (${ph})`,
        workspaceId,
        ...itemIds,
      );
      for (const d of direct) fileIdsToDelete.add(d.file_id);
    }

    // Revoke shares pointing to purged targets
    if (folderIds.length) {
      const ph = folderIds.map(() => "?").join(",");
      await run(`DELETE FROM drive_shares WHERE workspace_id=? AND target_kind='folder' AND target_id IN (${ph})`, workspaceId, ...folderIds);
    }
    if (itemIds.length) {
      const ph = itemIds.map(() => "?").join(",");
      await run(`DELETE FROM drive_shares WHERE workspace_id=? AND target_kind='file' AND target_id IN (${ph})`, workspaceId, ...itemIds);
    }

    // Deleting files rows automatically cascades to drive_items AND triggers storage_file_delete (COS cleanup)!
    const fids = [...fileIdsToDelete];
    if (fids.length) {
      const ph = fids.map(() => "?").join(",");
      await run(`DELETE FROM files WHERE id IN (${ph})`, ...fids);
    }
    if (folderIds.length) {
      const ph = folderIds.map(() => "?").join(",");
      await run(`DELETE FROM drive_folders WHERE workspace_id=? AND id IN (${ph})`, workspaceId, ...folderIds);
    }
  }, user);

  return { ok: true, purgedFiles: fileIdsToDelete.size, purgedFolders: folderIds.length };
}

// ---- Recursive file collector & ZIP streaming ----

type ZipCandidate = { itemId: string; fileId: string; relativePath: string; name: string; mime: string; size: number };

async function collectFolderFilesRecursive(workspaceId: string, rootFolderId: string, prefix = ""): Promise<ZipCandidate[]> {
  const [folders, items] = await Promise.all([
    all<FolderRow>("SELECT * FROM drive_folders WHERE workspace_id=? AND deleted_at IS NULL", workspaceId),
    all<ItemRow>("SELECT * FROM drive_items WHERE workspace_id=? AND deleted_at IS NULL", workspaceId),
  ]);
  const foldersByParent = new Map<string, FolderRow[]>();
  for (const f of folders) {
    if (!f.parent_id) continue;
    const list = foldersByParent.get(f.parent_id);
    if (list) list.push(f);
    else foldersByParent.set(f.parent_id, [f]);
  }
  const itemsByFolder = new Map<string, ItemRow[]>();
  for (const it of items) {
    if (!it.folder_id) continue;
    const list = itemsByFolder.get(it.folder_id);
    if (list) list.push(it);
    else itemsByFolder.set(it.folder_id, [it]);
  }

  const out: ZipCandidate[] = [];
  const seen = new Set<string>();
  const walk = (fid: string, curPrefix: string) => {
    if (seen.has(fid)) return;
    seen.add(fid);
    for (const it of itemsByFolder.get(fid) || []) {
      const rel = curPrefix ? `${curPrefix}/${it.name}` : it.name;
      out.push({ itemId: it.id, fileId: it.file_id, relativePath: rel, name: it.name, mime: it.mime, size: Number(it.size || 0) });
    }
    for (const sub of foldersByParent.get(fid) || []) {
      const nextPrefix = curPrefix ? `${curPrefix}/${sub.name}` : sub.name;
      walk(sub.id, nextPrefix);
    }
  };
  walk(rootFolderId, prefix);
  return out;
}

async function buildZipStreamResponse(candidates: ZipCandidate[], archiveFilename: string): Promise<Response> {
  if (!candidates.length) {
    throw new HttpError(400, ct("Keine Dateien zum Herunterladen ausgewählt.", "No files to download."));
  }
  if (candidates.length > MAX_ZIP_FILES) {
    throw new HttpError(400, ct(`Maximal ${MAX_ZIP_FILES} Dateien pro ZIP-Download.`, `At most ${MAX_ZIP_FILES} files per ZIP download.`));
  }
  const totalBytes = candidates.reduce((s, c) => s + c.size, 0);
  if (totalBytes > MAX_ZIP_TOTAL_BYTES) {
    throw new HttpError(413, ct("Ausgewählte Dateien überschreiten das ZIP-Limit (1 GB).", "Selected files exceed the 1 GB ZIP limit."));
  }

  const resolved: Array<{ diskPath: string; entryPath: string }> = [];
  const usedPaths = new Set<string>();
  for (const c of candidates) {
    const diskPath = (await localUpload(c.fileId)) ?? uploadPath(c.fileId);
    if (!existsSync(diskPath)) continue;
    let entry = c.relativePath.replace(/^\/+/, "").replace(/\.\./g, "_");
    if (usedPaths.has(entry.toLowerCase())) {
      const slash = entry.lastIndexOf("/");
      const dir = slash >= 0 ? entry.slice(0, slash + 1) : "";
      const base = slash >= 0 ? entry.slice(slash + 1) : entry;
      const { stem, ext } = splitNameExt(base);
      for (let n = 2; n < 10_000; n++) {
        const cand = `${dir}${stem} (${n})${ext}`;
        if (!usedPaths.has(cand.toLowerCase())) {
          entry = cand;
          break;
        }
      }
    }
    usedPaths.add(entry.toLowerCase());
    resolved.push({ diskPath, entryPath: entry });
  }
  if (!resolved.length) throw new HttpError(404, ct("Dateien nicht gefunden.", "Files not found."));

  const zip = new ZipFile();
  for (const r of resolved) {
    zip.addFile(r.diskPath, r.entryPath, { compress: false });
  }
  zip.end();

  const safeZipName = sanitizeDriveName(archiveFilename, "drive-files").replace(/\.zip$/i, "") + ".zip";
  return new Response(Readable.toWeb(zip.outputStream as Readable) as ReadableStream<Uint8Array>, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeZipName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function downloadDriveZip(
  user: Identity,
  input: { workspaceId: string; itemIds?: string[]; folderIds?: string[]; name?: string },
): Promise<Response> {
  const workspaceId = uuid.parse(input.workspaceId);
  await requireMember(user, workspaceId);
  const itemIds = (input.itemIds || []).filter(Boolean).map((x) => uuid.parse(x));
  const folderIds = (input.folderIds || []).filter(Boolean).map((x) => uuid.parse(x));

  const candidates: ZipCandidate[] = [];
  if (itemIds.length) {
    const ph = itemIds.map(() => "?").join(",");
    const rows = await all<ItemRow>(
      `SELECT * FROM drive_items WHERE workspace_id=? AND id IN (${ph}) AND deleted_at IS NULL`,
      workspaceId,
      ...itemIds,
    );
    for (const r of rows) {
      candidates.push({ itemId: r.id, fileId: r.file_id, relativePath: r.name, name: r.name, mime: r.mime, size: Number(r.size || 0) });
    }
  }
  for (const fid of folderIds) {
    const f = await one<FolderRow>("SELECT * FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL", fid, workspaceId);
    if (!f) continue;
    candidates.push(...(await collectFolderFilesRecursive(workspaceId, f.id, f.name)));
  }

  const defaultName = folderIds.length === 1 && !itemIds.length ? candidates[0]?.relativePath.split("/")[0] || "folder" : "flowplan-drive";
  return await buildZipStreamResponse(candidates, input.name || defaultName);
}

// ---- External Share Links (MANDATORY Expiry + Optional Passcode) ----

function hashPasscode(passcode: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(passcode, salt, 32).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPasscodeHash(passcode: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(passcode, salt, 32);
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function driveShareCookieName(token: string): string {
  return `fp_ds_${token.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12)}`;
}

function makeUnlockCookieValue(token: string, expMs: number): string {
  const payload = `${token}.${expMs}`;
  return `${expMs}.${signValue("drive-share-unlock", payload)}`;
}

function readCookieValue(req: Request, name: string): string | null {
  const header = req.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function isShareUnlocked(req: Request, share: ShareRow): boolean {
  if (!share.passcode_hash) return true;
  const raw = readCookieValue(req, driveShareCookieName(share.token));
  if (!raw) return false;
  const dot = raw.indexOf(".");
  if (dot <= 0) return false;
  const expMs = Number(raw.slice(0, dot));
  const sig = raw.slice(dot + 1);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) return false;
  return validSignature("drive-share-unlock", `${share.token}.${expMs}`, sig);
}

// Simple in-memory brute-force guard for passcode unlock attempts
const unlockAttempts = new Map<string, { count: number; resetAt: number }>();

function checkUnlockRateLimit(key: string) {
  const now = Date.now();
  const cur = unlockAttempts.get(key);
  if (cur && cur.resetAt > now && cur.count >= 10) {
    throw new HttpError(429, ct("Zu viele Fehlversuche. Bitte kurz warten.", "Too many attempts. Please try again later."));
  }
}

function noteUnlockFailure(key: string) {
  const now = Date.now();
  const cur = unlockAttempts.get(key);
  if (!cur || cur.resetAt <= now) {
    unlockAttempts.set(key, { count: 1, resetAt: now + 10 * 60_000 });
  } else {
    cur.count++;
  }
  if (unlockAttempts.size > 2000) {
    for (const [k, v] of unlockAttempts) if (v.resetAt <= now) unlockAttempts.delete(k);
  }
}

export async function createDriveShare(
  user: Identity,
  input: {
    workspaceId: string;
    targetKind: "file" | "folder";
    targetId: string;
    expiresInHours?: number;
    expiresAt?: number;
    passcode?: string;
  },
): Promise<DriveShareEntry> {
  const workspaceId = uuid.parse(input.workspaceId);
  const targetId = uuid.parse(input.targetId);
  await requireMember(user, workspaceId, "editor");

  // MANDATORY expiry validation!
  const now = Date.now();
  let expiresAt: number | null = null;
  if (typeof input.expiresAt === "number" && Number.isFinite(input.expiresAt)) {
    expiresAt = Math.floor(input.expiresAt);
  } else if (typeof input.expiresInHours === "number" && Number.isFinite(input.expiresInHours)) {
    expiresAt = Math.floor(now + input.expiresInHours * 3600_000);
  }
  if (expiresAt === null) {
    throw new HttpError(400, ct("Ein Ablaufdatum ist für jede Freigabe erforderlich.", "An expiration time is required for every share link."));
  }
  if (expiresAt < now + MIN_EXPIRY_MS || expiresAt > now + MAX_EXPIRY_MS) {
    throw new HttpError(
      400,
      ct("Die Gültigkeit muss zwischen 5 Minuten und 365 Tagen liegen.", "Expiration must be between 5 minutes and 365 days from now."),
    );
  }

  let passcodeHash: string | null = null;
  const rawPass = (input.passcode || "").trim();
  if (rawPass) {
    if (rawPass.length < 4 || rawPass.length > 16) {
      throw new HttpError(400, ct("Zugangscode muss 4 bis 16 Zeichen lang sein.", "Passcode must be between 4 and 16 characters."));
    }
    passcodeHash = hashPasscode(rawPass);
  }

  let targetName = "";
  let targetMime: string | null = null;
  let targetSize: number | null = null;

  if (input.targetKind === "file") {
    const item = await one<ItemRow>(
      "SELECT * FROM drive_items WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      targetId,
      workspaceId,
    );
    if (!item) throw new HttpError(404, ct("Datei nicht gefunden.", "File not found."));
    targetName = item.name;
    targetMime = item.mime;
    targetSize = Number(item.size || 0);
  } else {
    const folder = await one<FolderRow>(
      "SELECT * FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      targetId,
      workspaceId,
    );
    if (!folder) throw new HttpError(404, ct("Ordner nicht gefunden.", "Folder not found."));
    targetName = folder.name;
  }

  const shareId = id();
  const token = randomBytes(24).toString("base64url");
  const createdAt = nowText();
  await run(
    "INSERT INTO drive_shares(id,token,workspace_id,target_kind,target_id,passcode_hash,expires_at,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
    shareId,
    token,
    workspaceId,
    input.targetKind,
    targetId,
    passcodeHash,
    expiresAt,
    user.id,
    createdAt,
  );
  await audit(user.id, "drive.share.create", shareId, `${input.targetKind}:${targetName}`);

  return {
    id: shareId,
    token,
    workspaceId,
    targetKind: input.targetKind,
    targetId,
    targetName,
    targetMime,
    targetSize,
    targetDeleted: false,
    hasPasscode: !!passcodeHash,
    expiresAt,
    expired: false,
    revokedAt: null,
    views: 0,
    downloads: 0,
    createdAt,
    url: `/drive-share/${token}`,
  };
}

export async function listDriveShares(user: Identity, workspaceId: string): Promise<DriveShareEntry[]> {
  const wid = uuid.parse(workspaceId);
  await requireMember(user, wid);
  const rows = await all<ShareRow>(
    "SELECT * FROM drive_shares WHERE workspace_id=? ORDER BY created_at DESC LIMIT 200",
    wid,
  );
  if (!rows.length) return [];

  const fileIds = rows.filter((r) => r.target_kind === "file").map((r) => r.target_id);
  const folderIds = rows.filter((r) => r.target_kind === "folder").map((r) => r.target_id);

  const [files, folders] = await Promise.all([
    fileIds.length
      ? all<Pick<ItemRow, "id" | "name" | "mime" | "size" | "deleted_at">>(
          `SELECT id, name, mime, size, deleted_at FROM drive_items WHERE id IN (${fileIds.map(() => "?").join(",")})`,
          ...fileIds,
        )
      : Promise.resolve([]),
    folderIds.length
      ? all<Pick<FolderRow, "id" | "name" | "deleted_at">>(
          `SELECT id, name, deleted_at FROM drive_folders WHERE id IN (${folderIds.map(() => "?").join(",")})`,
          ...folderIds,
        )
      : Promise.resolve([]),
  ]);
  const fileMap = new Map(files.map((f) => [f.id, f]));
  const folderMap = new Map(folders.map((f) => [f.id, f]));
  const now = Date.now();

  return rows.map((r) => {
    if (r.target_kind === "file") {
      const f = fileMap.get(r.target_id);
      return {
        id: r.id,
        token: r.token,
        workspaceId: r.workspace_id,
        targetKind: "file",
        targetId: r.target_id,
        targetName: f?.name || ct("Gelöschte Datei", "Deleted file"),
        targetMime: f?.mime || null,
        targetSize: f ? Number(f.size || 0) : null,
        targetDeleted: !f || !!f.deleted_at,
        hasPasscode: !!r.passcode_hash,
        expiresAt: Number(r.expires_at),
        expired: Number(r.expires_at) <= now,
        revokedAt: r.revoked_at,
        views: Number(r.views || 0),
        downloads: Number(r.downloads || 0),
        createdAt: r.created_at,
        url: `/drive-share/${r.token}`,
      };
    }
    const d = folderMap.get(r.target_id);
    return {
      id: r.id,
      token: r.token,
      workspaceId: r.workspace_id,
      targetKind: "folder",
      targetId: r.target_id,
      targetName: d?.name || ct("Gelöschter Ordner", "Deleted folder"),
      targetMime: null,
      targetSize: null,
      targetDeleted: !d || !!d.deleted_at,
      hasPasscode: !!r.passcode_hash,
      expiresAt: Number(r.expires_at),
      expired: Number(r.expires_at) <= now,
      revokedAt: r.revoked_at,
      views: Number(r.views || 0),
      downloads: Number(r.downloads || 0),
      createdAt: r.created_at,
      url: `/drive-share/${r.token}`,
    };
  });
}

export async function revokeDriveShare(user: Identity, input: { workspaceId: string; shareId: string }) {
  const workspaceId = uuid.parse(input.workspaceId);
  const shareId = uuid.parse(input.shareId);
  await requireMember(user, workspaceId, "editor");
  const now = nowText();
  await run("UPDATE drive_shares SET revoked_at=? WHERE id=? AND workspace_id=? AND revoked_at IS NULL", now, shareId, workspaceId);
  await audit(user.id, "drive.share.revoke", shareId, "");
  return { ok: true };
}

async function requireActiveShare(token: string): Promise<ShareRow> {
  if (!token || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) {
    throw new HttpError(404, ct("Freigabelink ungültig.", "Share link not found."));
  }
  const share = await one<ShareRow>("SELECT * FROM drive_shares WHERE token=?", token);
  if (!share) throw new HttpError(404, ct("Freigabelink nicht gefunden.", "Share link not found."));
  if (share.revoked_at) throw new HttpError(410, ct("Dieser Freigabelink wurde widerrufen.", "This share link has been revoked."));
  if (Number(share.expires_at) <= Date.now()) {
    throw new HttpError(410, ct("Dieser Freigabelink ist abgelaufen.", "This share link has expired."));
  }
  return share;
}

export async function getPublicDriveShare(req: Request, token: string): Promise<PublicDriveSharePayload> {
  const share = await requireActiveShare(token);

  if (share.target_kind === "file") {
    const item = await one<ItemRow>(
      "SELECT * FROM drive_items WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      share.target_id,
      share.workspace_id,
    );
    if (!item) throw new HttpError(404, ct("Diese Datei ist nicht mehr verfügbar.", "This file is no longer available."));
    if (!isShareUnlocked(req, share)) {
      return {
        status: "locked",
        token: share.token,
        targetKind: "file",
        targetName: item.name,
        expiresAt: Number(share.expires_at),
      };
    }
    await run("UPDATE drive_shares SET views=views+1 WHERE id=?", share.id);
    const previewUrl = `/api/drive-share/${share.token}/files/${item.id}`;
    return {
      status: "ok",
      token: share.token,
      targetKind: "file",
      expiresAt: Number(share.expires_at),
      hasPasscode: !!share.passcode_hash,
      file: {
        id: item.id,
        name: item.name,
        mime: item.mime || "application/octet-stream",
        size: Number(item.size || 0),
        kind: driveKindOf(item.mime || "", item.name),
        previewUrl,
        downloadUrl: `${previewUrl}?download=1`,
      },
    };
  }

  const folder = await one<FolderRow>(
    "SELECT * FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
    share.target_id,
    share.workspace_id,
  );
  if (!folder) throw new HttpError(404, ct("Dieser Ordner ist nicht mehr verfügbar.", "This folder is no longer available."));
  if (!isShareUnlocked(req, share)) {
    return {
      status: "locked",
      token: share.token,
      targetKind: "folder",
      targetName: folder.name,
      expiresAt: Number(share.expires_at),
    };
  }
  await run("UPDATE drive_shares SET views=views+1 WHERE id=?", share.id);
  const files = await collectFolderFilesRecursive(share.workspace_id, folder.id);
  return {
    status: "ok",
    token: share.token,
    targetKind: "folder",
    expiresAt: Number(share.expires_at),
    hasPasscode: !!share.passcode_hash,
    folderName: folder.name,
    zipUrl: `/api/drive-share/${share.token}/zip`,
    files: files.map((f) => ({
      id: f.itemId,
      relativePath: f.relativePath,
      name: f.name,
      mime: f.mime,
      size: f.size,
      kind: driveKindOf(f.mime, f.name),
      previewUrl: `/api/drive-share/${share.token}/files/${encodeURIComponent(f.itemId)}`,
      downloadUrl: `/api/drive-share/${share.token}/files/${encodeURIComponent(f.itemId)}?download=1`,
    })),
  };
}

export async function unlockPublicDriveShare(
  req: Request,
  token: string,
  passcode: string,
): Promise<{ cookieHeader: string }> {
  const share = await requireActiveShare(token);
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const rateKey = `${share.token}:${ip}`;
  checkUnlockRateLimit(rateKey);

  if (share.passcode_hash && !verifyPasscodeHash((passcode || "").trim(), share.passcode_hash)) {
    noteUnlockFailure(rateKey);
    throw new HttpError(403, ct("Zugangscode ist falsch.", "Incorrect passcode."));
  }
  unlockAttempts.delete(rateKey);

  const expMs = Math.min(Number(share.expires_at), Date.now() + 24 * 3600_000);
  const maxAge = Math.max(60, Math.floor((expMs - Date.now()) / 1000));
  const value = makeUnlockCookieValue(share.token, expMs);
  const secure = req.url.startsWith("https://") || req.headers.get("x-forwarded-proto") === "https";
  const cookieHeader = `${driveShareCookieName(share.token)}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  return { cookieHeader };
}

export async function resolvePublicDriveShareFile(
  req: Request,
  token: string,
  itemId?: string | null,
  countDownload = false,
): Promise<{ id: string; name: string; mime: string; size: number }> {
  const share = await requireActiveShare(token);
  if (!isShareUnlocked(req, share)) {
    throw new HttpError(403, ct("Bitte zuerst den Zugangscode eingeben.", "Please enter the passcode first."));
  }

  let targetItem: ItemRow | undefined;
  if (share.target_kind === "file") {
    targetItem = await one<ItemRow>(
      "SELECT * FROM drive_items WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      share.target_id,
      share.workspace_id,
    );
  } else {
    if (!itemId) throw new HttpError(400, ct("Datei-ID fehlt.", "Missing itemId."));
    const iid = uuid.parse(itemId);
    const allowedFolders = new Set(await collectSubtreeFolderIds(share.workspace_id, [share.target_id]));
    const candidate = await one<ItemRow>(
      "SELECT * FROM drive_items WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
      iid,
      share.workspace_id,
    );
    if (candidate && candidate.folder_id && allowedFolders.has(candidate.folder_id)) {
      targetItem = candidate;
    }
  }
  if (!targetItem) throw new HttpError(404, ct("Datei nicht gefunden.", "File not found."));
  if (countDownload) {
    await run("UPDATE drive_shares SET downloads=downloads+1 WHERE id=?", share.id);
  }
  return {
    id: targetItem.file_id,
    name: targetItem.name,
    mime: targetItem.mime || "application/octet-stream",
    size: Number(targetItem.size || 0),
  };
}

export async function streamPublicDriveShareZip(req: Request, token: string): Promise<Response> {
  const share = await requireActiveShare(token);
  if (!isShareUnlocked(req, share)) {
    throw new HttpError(403, ct("Bitte zuerst den Zugangscode eingeben.", "Please enter the passcode first."));
  }
  if (share.target_kind !== "folder") {
    throw new HttpError(400, ct("Kein geteilter Ordner.", "Share target is not a folder."));
  }
  const folder = await one<FolderRow>(
    "SELECT * FROM drive_folders WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
    share.target_id,
    share.workspace_id,
  );
  if (!folder) throw new HttpError(404, ct("Ordner nicht gefunden.", "Folder not found."));
  await run("UPDATE drive_shares SET downloads=downloads+1 WHERE id=?", share.id);
  const files = await collectFolderFilesRecursive(share.workspace_id, folder.id);
  return await buildZipStreamResponse(files, folder.name);
}
