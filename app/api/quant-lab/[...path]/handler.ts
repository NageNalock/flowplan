import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { checkOrigin, HttpError, requireUser } from "@/lib/auth";
import {
  authorizeQuantLabOwner,
  deleteQuantLabRun,
  getQuantLabManifest,
  getQuantLabOverview,
  getQuantLabRun,
  getQuantLabSyncBundle,
  openQuantLabDatasetFile,
  patchQuantLabRun,
  rotateQuantLabSyncToken,
  saveQuantLabRun,
  updateQuantLabConfig,
  verifyQuantLabSyncToken,
} from "@/lib/quant-lab";
import {
  getPaperCurvesBatch,
  getPaperLogin,
  getPaperMonitor,
  getPaperOverview,
  getPaperStrategy,
  triggerPaperLoginAction,
} from "@/lib/quant-lab-paper";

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
  console.error("[quant-lab] error:", err);
  return NextResponse.json(
    { error: err instanceof Error ? err.message : "服务内部错误" },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

async function authorizeInteractiveOrToken(req: NextRequest, workspaceId: string): Promise<{ wid: string; viaToken: boolean }> {
  const token = req.headers.get("x-quant-lab-token");
  if (token) {
    const wid = verifyQuantLabSyncToken(workspaceId, token);
    if (!wid) throw new HttpError(401, "Quant Lab Sync Token 无效或已失效。");
    return { wid, viaToken: true };
  }
  const user = await requireUser();
  const wid = await authorizeQuantLabOwner(user, workspaceId);
  return { wid, viaToken: false };
}

type Ctx = { params: Promise<{ path?: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { path = [] } = await ctx.params;
    const url = req.nextUrl;
    const workspaceId = url.searchParams.get("workspaceId") || "";

    if (path.length === 1 && path[0] === "overview") {
      const user = await requireUser();
      const wid = await authorizeQuantLabOwner(user, workspaceId);
      return NextResponse.json(getQuantLabOverview(wid), { headers: NO_STORE_HEADERS });
    }

    if (path.length === 2 && path[0] === "paper") {
      const user = await requireUser();
      await authorizeQuantLabOwner(user, workspaceId);
      if (path[1] === "overview") {
        return NextResponse.json(await getPaperOverview(), { headers: NO_STORE_HEADERS });
      }
      if (path[1] === "strategy") {
        const sid = url.searchParams.get("strategy") || "";
        return NextResponse.json(await getPaperStrategy(sid), { headers: NO_STORE_HEADERS });
      }
      if (path[1] === "curves") {
        const ids = url.searchParams.get("ids") || "";
        return NextResponse.json(await getPaperCurvesBatch(ids), { headers: NO_STORE_HEADERS });
      }
      if (path[1] === "monitor") {
        return NextResponse.json(
          await getPaperMonitor({
            window: url.searchParams.get("window") || undefined,
            kind: url.searchParams.get("kind") || undefined,
            outcome: url.searchParams.get("outcome") || undefined,
            source: url.searchParams.get("source") || undefined,
            page: url.searchParams.get("page") || undefined,
          }),
          { headers: NO_STORE_HEADERS },
        );
      }
      if (path[1] === "login") {
        return NextResponse.json(await getPaperLogin(), { headers: NO_STORE_HEADERS });
      }
    }

    if (path.length === 2 && path[0] === "runs") {
      const user = await requireUser();
      const wid = await authorizeQuantLabOwner(user, workspaceId);
      return NextResponse.json(getQuantLabRun(wid, path[1]), { headers: NO_STORE_HEADERS });
    }

    if (path.length === 1 && path[0] === "manifest") {
      await authorizeInteractiveOrToken(req, workspaceId);
      return NextResponse.json(getQuantLabManifest(), { headers: NO_STORE_HEADERS });
    }

    if (path.length === 1 && path[0] === "dataset-file") {
      await authorizeInteractiveOrToken(req, workspaceId);
      const relPath = url.searchParams.get("path") || "";
      const file = openQuantLabDatasetFile(relPath);
      const webStream = Readable.toWeb(file.stream) as ReadableStream<Uint8Array>;
      return new NextResponse(webStream, {
        status: 200,
        headers: {
          ...NO_STORE_HEADERS,
          "Content-Type": "application/octet-stream",
          "Content-Length": String(file.bytes),
          ETag: `"${file.sha256}"`,
          "Content-Disposition": `attachment; filename="${file.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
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
    const { path = [] } = await ctx.params;
    const url = req.nextUrl;

    if (path.length === 1 && path[0] === "sync-bundle") {
      const workspaceId = url.searchParams.get("workspaceId") || "";
      const hasToken = Boolean(req.headers.get("x-quant-lab-token"));
      if (!hasToken) checkOrigin(req);
      const { wid } = await authorizeInteractiveOrToken(req, workspaceId);
      return NextResponse.json(getQuantLabSyncBundle(wid), { headers: NO_STORE_HEADERS });
    }

    if (path.length === 1 && path[0] === "runs") {
      const workspaceId = url.searchParams.get("workspaceId") || "";
      const hasToken = Boolean(req.headers.get("x-quant-lab-token"));
      if (!hasToken) checkOrigin(req);
      const { wid } = await authorizeInteractiveOrToken(req, workspaceId);
      const body = await req.json();
      const saved = saveQuantLabRun(wid, body);
      return NextResponse.json(saved, { status: 201, headers: NO_STORE_HEADERS });
    }

    checkOrigin(req);
    const user = await requireUser();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const workspaceId = String(body.workspaceId || url.searchParams.get("workspaceId") || "");
    const wid = await authorizeQuantLabOwner(user, workspaceId);

    if (path.length === 1 && path[0] === "config") {
      const res = updateQuantLabConfig(wid, body);
      return NextResponse.json({ ok: true, ...res }, { headers: NO_STORE_HEADERS });
    }

    if (path.length === 1 && path[0] === "sync-token") {
      const res = rotateQuantLabSyncToken(wid, body.revoke === true);
      return NextResponse.json({ ok: true, ...res }, { headers: NO_STORE_HEADERS });
    }

    if (path.length === 2 && path[0] === "paper" && path[1] === "login-action") {
      const res = await triggerPaperLoginAction(String(body.action || ""));
      return NextResponse.json(res, { headers: NO_STORE_HEADERS });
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
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const workspaceId = String(body.workspaceId || req.nextUrl.searchParams.get("workspaceId") || "");
    const wid = await authorizeQuantLabOwner(user, workspaceId);

    if (path.length === 2 && path[0] === "runs") {
      const updated = patchQuantLabRun(wid, path[1], body);
      return NextResponse.json(updated, { headers: NO_STORE_HEADERS });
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
    const workspaceId = req.nextUrl.searchParams.get("workspaceId") || "";
    const wid = await authorizeQuantLabOwner(user, workspaceId);

    if (path.length === 2 && path[0] === "runs") {
      const deleted = deleteQuantLabRun(wid, path[1]);
      return NextResponse.json(deleted, { headers: NO_STORE_HEADERS });
    }

    throw new HttpError(404, "Not found");
  } catch (err) {
    return handleError(err);
  }
}
