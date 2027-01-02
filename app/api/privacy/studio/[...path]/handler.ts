import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { checkOrigin, HttpError, requireUser } from "@/lib/auth";
import {
  cancelStudioJob,
  createCollection,
  deleteCollection,
  deleteStudioJobs,
  deleteStudioModel,
  enqueueStudioJobs,
  getStudioQuotaSummary,
  kickStudioWorker,
  listCollections,
  listStudioDrafts,
  listStudioJobs,
  listStudioModels,
  loadStudioConfig,
  maskConfigForClient,
  patchStudioJob,
  probeModelUrl,
  readStudioMedia,
  renameCollection,
  replaceStudioDrafts,
  retryFailedJobs,
  saveStudioConfig,
  startModelPull,
  syncModelsFromGcs,
  translateStudioPrompt,
  updateStudioModel,
  uploadLocalModelToGcs,
  uploadStudioRefImage,
  type StudioArch,
  type StudioModelKind,
} from "@/lib/privacy-studio";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  Expires: "0",
  "X-Content-Type-Options": "nosniff",
};

function handleError(err: unknown) {
  if (err instanceof HttpError) {
    return NextResponse.json({ error: err.message }, { status: err.status, headers: NO_STORE_HEADERS });
  }
  if (err instanceof z.ZodError) {
    return NextResponse.json(
      { error: err.issues[0]?.message || "参数校验失败" },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  console.error("[privacy-studio] error:", err);
  return NextResponse.json(
    { error: err instanceof Error ? err.message : "服务内部错误" },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

type Ctx = { params: Promise<{ path?: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const user = await requireUser();
    const { path = [] } = await ctx.params;
    const url = req.nextUrl;
    const workspaceId = url.searchParams.get("workspaceId") || "";
    const token = req.headers.get("x-privacy-token");

    if (path[0] === "bootstrap") {
      // Resume any pending queued jobs if server restarted
      kickStudioWorker();
      let models = await listStudioModels(user, workspaceId, token);
      if (models.length === 0) {
        const synced = await syncModelsFromGcs(user, workspaceId, token).catch((err) => {
          console.error("[privacy-studio] auto-sync GCS failed:", err);
          return null;
        });
        if (synced?.models) models = synced.models;
      }
      const [collections, jobs, drafts, quota, config] = await Promise.all([
        listCollections(user, workspaceId, token),
        listStudioJobs(user, workspaceId, token, {
          collectionId: url.searchParams.get("collectionId") || undefined,
          limit: 120,
        }),
        listStudioDrafts(user, workspaceId, token),
        getStudioQuotaSummary(user, workspaceId, token),
        loadStudioConfig(user, workspaceId, token),
      ]);
      return NextResponse.json(
        {
          collections,
          models,
          jobs,
          drafts,
          quota,
          config: maskConfigForClient(config),
        },
        { headers: NO_STORE_HEADERS },
      );
    }

    if (path[0] === "jobs") {
      const jobs = await listStudioJobs(user, workspaceId, token, {
        collectionId: url.searchParams.get("collectionId") || undefined,
        starred: url.searchParams.get("starred") === "1",
        batchId: url.searchParams.get("batchId") || undefined,
        limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 120,
      });
      const quota = await getStudioQuotaSummary(user, workspaceId, token);
      return NextResponse.json({ jobs, quota }, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "models") {
      const models = await listStudioModels(user, workspaceId, token);
      return NextResponse.json({ models }, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "quota") {
      const quota = await getStudioQuotaSummary(user, workspaceId, token);
      return NextResponse.json(quota, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "media" && path.length >= 3) {
      const kind = path[1] as "image" | "thumb" | "ref";
      if (!["image", "thumb", "ref"].includes(kind)) {
        throw new HttpError(400, "无效的媒体类型");
      }
      const media = await readStudioMedia(user, workspaceId, token, kind, path[2]);
      return new NextResponse(new Uint8Array(media.data), {
        status: 200,
        headers: {
          ...NO_STORE_HEADERS,
          "Content-Type": media.mime,
          "Content-Disposition": `inline; filename="${media.filename}"`,
        },
      });
    }

    throw new HttpError(404, "Not found");
  } catch (err) {
    return handleError(err);
  }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    checkOrigin(req);
    const user = await requireUser();
    const { path = [] } = await ctx.params;
    const token = req.headers.get("x-privacy-token");

    // Multipart reference image upload
    if (path[0] === "refs" && path[1] === "upload") {
      const workspaceId = req.nextUrl.searchParams.get("workspaceId") || "";
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new HttpError(400, "缺少上传文件");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await uploadStudioRefImage(user, workspaceId, token, bytes);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    // Multipart local model upload directly to GCS
    if (path[0] === "models" && path[1] === "upload") {
      const workspaceId = req.nextUrl.searchParams.get("workspaceId") || "";
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) throw new HttpError(400, "缺少模型文件");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await uploadLocalModelToGcs(user, workspaceId, token, {
        filename: String(form.get("filename") || file.name),
        subdir: String(form.get("subdir") || "loras"),
        kind: String(form.get("kind") || "lora") as StudioModelKind,
        architecture: String(form.get("architecture") || "sdxl") as StudioArch,
        displayName: String(form.get("displayName") || file.name),
        triggerWords: form.get("triggerWords")
          ? JSON.parse(String(form.get("triggerWords")))
          : [],
        defaults: form.get("defaults") ? JSON.parse(String(form.get("defaults"))) : {},
        data: bytes,
      });
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const workspaceId = String(body.workspaceId || req.nextUrl.searchParams.get("workspaceId") || "");

    if (path[0] === "collections") {
      const col = await createCollection(user, workspaceId, token, String(body.name || ""));
      return NextResponse.json(col, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "jobs" && path[1] === "enqueue") {
      const res = await enqueueStudioJobs(user, workspaceId, token, body);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "jobs" && path[1] === "retry") {
      const ids = Array.isArray(body.jobIds) ? body.jobIds.map(String) : undefined;
      const res = await retryFailedJobs(user, workspaceId, token, ids);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "jobs" && path[1] === "cancel" && path[2]) {
      const res = await cancelStudioJob(user, workspaceId, token, path[2]);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "jobs" && path[1] === "delete") {
      const ids = Array.isArray(body.jobIds) ? body.jobIds.map(String) : [];
      const res = await deleteStudioJobs(user, workspaceId, token, ids);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "drafts") {
      const items = Array.isArray(body.drafts) ? (body.drafts as Array<Record<string, unknown>>) : [];
      const res = await replaceStudioDrafts(user, workspaceId, token, items);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "models" && path[1] === "sync") {
      const res = await syncModelsFromGcs(user, workspaceId, token);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "models" && path[1] === "probe") {
      const res = await probeModelUrl(user, workspaceId, token, String(body.url || ""));
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "models" && path[1] === "pull") {
      const res = await startModelPull(user, workspaceId, token, body);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "translate") {
      const res = await translateStudioPrompt(user, workspaceId, token, {
        prompt: String(body.prompt || ""),
        architecture: String(body.architecture || "sdxl"),
        forceEnglish: Boolean(body.forceEnglish),
      });
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "config") {
      const saved = await saveStudioConfig(user, workspaceId, token, body as Record<string, never>);
      return NextResponse.json({ ok: true, config: maskConfigForClient(saved) }, { headers: NO_STORE_HEADERS });
    }

    throw new HttpError(404, "Not found");
  } catch (err) {
    return handleError(err);
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    checkOrigin(req);
    const user = await requireUser();
    const { path = [] } = await ctx.params;
    const token = req.headers.get("x-privacy-token");
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const workspaceId = String(body.workspaceId || req.nextUrl.searchParams.get("workspaceId") || "");

    if (path[0] === "collections" && path[1]) {
      const res = await renameCollection(user, workspaceId, token, path[1], String(body.name || ""));
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "jobs" && path[1]) {
      const res = await patchStudioJob(user, workspaceId, token, path[1], {
        starred: typeof body.starred === "boolean" ? body.starred : undefined,
        collectionId: typeof body.collectionId === "string" ? body.collectionId : undefined,
      });
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "models" && path[1]) {
      const res = await updateStudioModel(user, workspaceId, token, path[1], {
        displayName: typeof body.displayName === "string" ? body.displayName : undefined,
        architecture: typeof body.architecture === "string" ? (body.architecture as StudioArch) : undefined,
        triggerWords: Array.isArray(body.triggerWords) ? body.triggerWords.map(String) : undefined,
        defaults: body.defaults && typeof body.defaults === "object" ? (body.defaults as Record<string, unknown>) : undefined,
        isDefault: typeof body.isDefault === "boolean" ? body.isDefault : undefined,
      });
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    throw new HttpError(404, "Not found");
  } catch (err) {
    return handleError(err);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    checkOrigin(req);
    const user = await requireUser();
    const { path = [] } = await ctx.params;
    const token = req.headers.get("x-privacy-token");
    const workspaceId = req.nextUrl.searchParams.get("workspaceId") || "";

    if (path[0] === "collections" && path[1]) {
      const res = await deleteCollection(user, workspaceId, token, path[1]);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    if (path[0] === "models" && path[1]) {
      const deleteFromGcs = req.nextUrl.searchParams.get("deleteFromGcs") !== "0";
      const res = await deleteStudioModel(user, workspaceId, token, path[1], deleteFromGcs);
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
    }

    throw new HttpError(404, "Not found");
  } catch (err) {
    return handleError(err);
  }
}
