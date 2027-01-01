import type { NextRequest } from "next/server";
import { existsSync } from "node:fs";
import { apiRoutes, matchApiRoute, routeMethod, type RouteModule } from "@/lib/api-routes";
import { blockedRequest } from "@/lib/security-events";
import * as general from "./handler";
import * as adminInstanceBackup from "../admin/instance-backup/handler";
import * as adminPush from "../admin/push/handler";
import * as aiPath from "../ai/[...path]/handler";
import * as authAction from "../auth/[action]/handler";
import * as backup from "../backup/handler";
import * as exportDocx from "../export/docx/handler";
import * as exportPdf from "../export/pdf/handler";
import * as filesIdHtml from "../files/[id]/html/handler";
import * as filesIdOffice from "../files/[id]/office/handler";
import * as filesIdOfficeImage from "../files/[id]/office/image/handler";
import * as filesIdSheet from "../files/[id]/sheet/handler";
import * as healthLive from "../health/live/handler";
import * as healthReady from "../health/ready/handler";
import * as health from "../health/handler";
import * as markdownExport from "../markdown-export/handler";
import * as mcp from "../mcp/handler";
import * as desktopMcp from "../mcp/desktop/handler";
import * as mobileAction from "../mobile/[action]/handler";
import * as mobileCaptureAction from "../mobile/capture/[action]/handler";
import * as mobileIntentsAction from "../mobile/intents/[action]/handler";
import * as mobileNotifications from "../mobile/notifications/handler";
import * as mobileWidgetsAction from "../mobile/widgets/[action]/handler";
import * as printToken from "../print/[token]/handler";
import * as print from "../print/handler";
import * as privacyStudio from "../privacy/studio/[...path]/handler";
import * as quantLab from "../quant-lab/[...path]/handler";
import * as related from "../related/handler";
import * as shareTokenFilesFileIdHtml from "../share/[token]/files/[fileId]/html/handler";
import * as shareTokenFilesFileIdOffice from "../share/[token]/files/[fileId]/office/handler";
import * as shareTokenFilesFileIdOfficeImage from "../share/[token]/files/[fileId]/office/image/handler";
import * as shareTokenFilesFileIdSheet from "../share/[token]/files/[fileId]/sheet/handler";
import * as shareTokenFilesFileId from "../share/[token]/files/[fileId]/handler";
import * as shareTokenFiles from "../share/[token]/files/handler";
import * as shareTokenFontsFontId from "../share/[token]/fonts/[fontId]/handler";
import * as shareTokenLive from "../share/[token]/live/handler";
import * as shareToken from "../share/[token]/handler";
import * as shareTokenUnlock from "../share/[token]/unlock/handler";
import * as siteInfo from "../site-info/handler";
import * as transcribePath from "../transcribe/[...path]/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const routes = apiRoutes([
  ["admin/instance-backup", adminInstanceBackup],
  ["admin/push", adminPush],
  ["ai/[...path]", aiPath],
  ["auth/[action]", authAction],
  ["backup", backup],
  ["export/docx", exportDocx],
  ["export/pdf", exportPdf],
  ["files/[id]/html", filesIdHtml],
  ["files/[id]/office", filesIdOffice],
  ["files/[id]/office/image", filesIdOfficeImage],
  ["files/[id]/sheet", filesIdSheet],
  ["health/live", healthLive],
  ["health/ready", healthReady],
  ["health", health],
  ["markdown-export", markdownExport],
  ["mcp", mcp],
  ["mcp/desktop", desktopMcp],
  ["mobile/[action]", mobileAction],
  ["mobile/capture/[action]", mobileCaptureAction],
  ["mobile/intents/[action]", mobileIntentsAction],
  ["mobile/notifications", mobileNotifications],
  ["mobile/widgets/[action]", mobileWidgetsAction],
  ["print/[token]", printToken],
  ["print", print],
  ["privacy/studio/[...path]", privacyStudio],
  ["quant-lab/[...path]", quantLab],
  ["related", related],
  ["share/[token]/files/[fileId]/html", shareTokenFilesFileIdHtml],
  ["share/[token]/files/[fileId]/office", shareTokenFilesFileIdOffice],
  ["share/[token]/files/[fileId]/office/image", shareTokenFilesFileIdOfficeImage],
  ["share/[token]/files/[fileId]/sheet", shareTokenFilesFileIdSheet],
  ["share/[token]/files/[fileId]", shareTokenFilesFileId],
  ["share/[token]/files", shareTokenFiles],
  ["share/[token]/fonts/[fontId]", shareTokenFontsFontId],
  ["share/[token]/live", shareTokenLive],
  ["share/[token]", shareToken],
  ["share/[token]/unlock", shareTokenUnlock],
  ["site-info", siteInfo],
  ["transcribe/[...path]", transcribePath],
] as [string, RouteModule][]);

type Context = { params: Promise<{ path: string[] }> };
async function dispatch(request: NextRequest, context: Context) {
  const maintenanceFile = process.env.FLOWPLAN_MAINTENANCE_FILE;
  if (maintenanceFile && request.nextUrl.pathname !== "/api/health/ready" && existsSync(maintenanceFile))
    return Response.json({ error: "Flowplan is updating. Try again shortly." }, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "30" } });
  if (await blockedRequest(request.headers))
    return new Response("Forbidden", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  const { path } = await context.params;
  const hit = matchApiRoute(routes, path);
  if (!hit) return routeMethod(general as RouteModule, request.method)(request, context);
  return routeMethod(hit.route.module, request.method)(request, { params: Promise.resolve(hit.params) });
}
export const GET = dispatch;
export const HEAD = dispatch;
export const OPTIONS = dispatch;
export const POST = dispatch;
export const PUT = dispatch;
export const DELETE = dispatch;
export const PATCH = dispatch;
