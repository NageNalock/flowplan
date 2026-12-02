// Who may read an uploaded file (GET /api/files/<id>): whoever may read its
// page, with a journal behind a PIN unlocked, unless only a record hidden
// from them uses it. The download and the HTML preview (#398) both ask here.
import { one } from "./db";
import { HttpError } from "./auth";
import { requireMember, requirePage } from "./permissions";
import { requireUnlocked } from "./journal-extras";
import { hiddenFileIds } from "./row-files";
import type { Identity } from "./types";

export type StoredFile = { id: string; page_id: string | null; name: string; mime: string; size?: number };

export async function readableFile(user: Identity, fileId: string): Promise<StoredFile> {
  const file = await one<StoredFile>("SELECT * FROM files WHERE id=?", fileId);
  if (!file) throw new HttpError(404, "Datei fehlt.");
  if (!file.page_id) {
    const drive = await one<{ workspace_id: string; deleted_at: string | null }>(
      "SELECT workspace_id, deleted_at FROM drive_items WHERE file_id=? LIMIT 1",
      file.id,
    );
    if (drive) {
      await requireMember(user, drive.workspace_id);
      return file;
    }
    const agentAtt = await one<{ workspace_id: string; owner_id: string }>(
      "SELECT workspace_id, owner_id FROM agent_attachments WHERE file_id=? LIMIT 1",
      file.id,
    );
    if (!agentAtt || agentAtt.owner_id !== user.id) throw new HttpError(404, "Datei fehlt.");
    await requireMember(user, agentAtt.workspace_id);
    return file;
  }
  const owner = await requirePage(user, file.page_id);
  await requireUnlocked(user, owner);
  // A file used only by a record hidden from this person stays hidden.
  if ((await hiddenFileIds(user, owner)).has(file.id)) throw new HttpError(404, "Datei fehlt.");
  return file;
}
