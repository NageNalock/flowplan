// The desktop's sync endpoint. This uses the current Flowplan session and
// the same origin check as the editor. /api/mcp still uses API tokens.
import { after } from "next/server";
import { z } from "zod";
import { appUrl, checkOrigin, HttpError } from "@/lib/auth";
import { withRequestLocale } from "@/lib/content-locale";
import { transaction } from "@/lib/db";
import { callDesktopTool, checkDesktopPageScope, desktopAccount, desktopFile, desktopScope, desktopTool, desktopTools } from "@/lib/desktop-mcp";
import { fileResponse } from "@/lib/file-response";
import { idempotencyHook, withIdempotency } from "@/lib/idempotency";
import { dispatchPush } from "@/lib/push";
import { POST as upload } from "../../[...path]/handler";
import { readMcpBody } from "../handler";

const toolRequest = z.object({
  name: z.string().max(100).optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  accountId: z.uuid().optional(),
  scope: desktopScope.optional(),
});
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
function error(cause: unknown) {
  if (cause instanceof HttpError) return json({ error: cause.message }, cause.status);
  if (cause instanceof z.ZodError) return json({ error: cause.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ") }, 400);
  if (cause instanceof SyntaxError) return json({ error: "Invalid JSON." }, 400);
  console.error("Desktop MCP request failed", cause);
  return json({ error: "Desktop MCP request failed." }, 500);
}
function origin(req: Request) {
  if (req.headers.get("origin") !== new URL(appUrl()).origin) throw new HttpError(403, "Invalid request origin.");
}

async function post(req: Request) {
  try {
    origin(req);
    const query = new URL(req.url).searchParams;
    const attachment = query.get("upload");
    if (attachment) {
      const pageId = z.uuid().parse(attachment);
      const scope = desktopScope.parse({ workspaceId: query.get("workspaceId") ?? undefined, spaceId: query.get("spaceId") ?? undefined });
      await desktopAccount(req, z.uuid().parse(query.get("accountId")));
      await checkDesktopPageScope(scope, pageId);
      // The desktop builds the multipart form with the same page ID as here.
      // Reuse the streaming upload's authorization, quotas and stable file IDs.
      return await upload(req, { params: Promise.resolve({ path: ["upload"] }) });
    }
    if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
      return json({ error: "Use application/json." }, 415);
    const body = toolRequest.parse(JSON.parse(await readMcpBody(req.clone())));
    const user = await desktopAccount(req, body.accountId);
    if (!body.name) return json({ account: { id: user.id, name: user.name }, tools: await desktopTools() });
    const tool = desktopTool(body.name);
    if (!tool) return json({ error: "Unknown Flowplan desktop tool." }, 404);
    const run = () => callDesktopTool(user, body.scope ?? {}, tool, body.arguments);
    if (!tool.write) return json(await run());
    await checkOrigin(req);
    // The same transaction records the write and its reply. A lost response
    // can be retried with the same key, including for appends and copies.
    const apply = withIdempotency(async () => {
      const hook = idempotencyHook();
      const result = await transaction(async () => {
        await hook?.begin("desktop-mcp");
        const result = await run();
        await hook?.end(result, "desktop-mcp");
        return result;
      }, user);
      after(dispatchPush);
      return json(result);
    }, { atomic: () => true });
    return await apply(req);
  } catch (cause) {
    return error(cause);
  }
}

async function get(req: Request) {
  try {
    const query = new URL(req.url).searchParams;
    const user = await desktopAccount(req, z.uuid().parse(query.get("accountId")));
    const scope = desktopScope.parse({ workspaceId: query.get("workspaceId") ?? undefined, spaceId: query.get("spaceId") ?? undefined });
    const file = await desktopFile(user, scope, z.uuid().parse(query.get("file")));
    return await fileResponse(req, file);
  } catch (cause) {
    return error(cause);
  }
}
export const POST = withRequestLocale(post);
export const GET = withRequestLocale(get);
