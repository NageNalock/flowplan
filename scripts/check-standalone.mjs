// db-dialect-scan: sqlite-only file – writes into the checked build's SQLite file.
// Runs the production standalone build and checks health, readiness, security
// defaults, uploads, PDF text search, exports, persistence across restarts,
// and whole-instance backup/restore. Usage: npm run build && npm run check:standalone
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { samplePdf } from "../tests/helpers/pdf.ts";

const root = process.cwd();
if (!existsSync(join(root, ".next/standalone/server.js"))) {
  console.error("No standalone build found. Run `npm run build` first.");
  process.exit(1);
}
const work = mkdtempSync(join(tmpdir(), "flowplan-standalone-"));
const app = join(work, "app");
cpSync(join(root, ".next/standalone"), app, { recursive: true });
cpSync(join(root, ".next/static"), join(app, ".next/static"), {
  recursive: true,
});
cpSync(join(root, "public"), join(app, "public"), { recursive: true });

const port = 3200 + Math.floor(Math.random() * 500);
const origin = `http://127.0.0.1:${port}`;
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "✔" : "✖"} ${name}${detail ? ` – ${detail}` : ""}`);
  if (!ok) failures++;
};

async function start(dataDir) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: app,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      HOSTNAME: "127.0.0.1",
      FLOWPLAN_DATA_DIR: dataDir,
      APP_URL: origin,
      NEXT_TELEMETRY_DISABLED: "1",
      FLOWPLAN_E2E_BUILD: "1",
      FLOWPLAN_E2E_DEMO: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => ((log += d), (child.log = log)));
  child.stderr.on("data", (d) => ((log += d), (child.log = log)));
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${origin}/api/health/ready`);
      if (r.ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  throw new Error(`Server failed to start:\n${log}`);
}

const stop = (child) =>
  new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.kill("SIGTERM");
  });

function session(dataDir, groups = []) {
  const db = new DatabaseSync(join(dataDir, "flowplan.sqlite"));
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  const uid = randomUUID();
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)").run(
    uid,
    `standalone-check:${uid}`,
    "Standalone Check",
    `${uid}@example.test`,
  );
  db.prepare(
    "INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)",
  ).run(
    createHash("sha256").update(token).digest("hex"),
    uid,
    JSON.stringify(groups),
    Date.now() + 600000,
  );
  db.close();
  return { cookie: `flowplan_session=${token}` };
}

const data = join(work, "data");
try {
  let server = await start(data);
  const health = await (await fetch(`${origin}/api/health`)).json();
  check("Health endpoint", health.status === "ok" && health.service === "flowplan", JSON.stringify(health));
  const ready = await (await fetch(`${origin}/api/health/ready`)).json();
  check("Readiness endpoint", ready.status === "ok" && ready.service === "flowplan", JSON.stringify(ready));

  const home = await fetch(`${origin}/`);
  const homeHtml = await home.text();
  check("Home page rendered", home.ok && homeHtml.includes("<html"));
  const script = /\/_next\/static\/[^"']+\.js/.exec(homeHtml)?.[0];
  check("Static assets served", !!script && (await fetch(`${origin}${script}`)).ok, script);

  const manifest = await fetch(`${origin}/manifest.webmanifest`);
  const manifestJson = manifest.ok ? await manifest.json() : null;
  check("Web manifest served", manifest.ok && manifestJson?.name === "NekoDeck", manifestJson?.name || String(manifest.status));

  const demo = await fetch(`${origin}/api/auth/demo`, { method: "POST", headers: { origin } });
  check("No demo login in production", demo.status === 403 || demo.status === 404, String(demo.status));

  const serverFiles = JSON.parse(readFileSync(join(root, ".next/required-server-files.json"), "utf8"));
  check("Production build (no E2E flag)", serverFiles.config?.env?.FLOWPLAN_E2E_BUILD === "", JSON.stringify(serverFiles.config?.env?.FLOWPLAN_E2E_BUILD));

  const anonymous = await fetch(`${origin}/api/bootstrap`);
  check("API requires authentication", anonymous.status === 401);

  const { cookie } = session(data);
  const headers = { origin, cookie, "content-type": "application/json" };
  const workspace = await (
    await fetch(`${origin}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "workspace.create", name: "Standalone" }),
    })
  ).json();
  const boot = await (
    await fetch(`${origin}/api/bootstrap?workspace=${workspace.id}`, { headers })
  ).json();
  check("Workspace created", boot.workspace?.id === workspace.id);

  const created = await (
    await fetch(`${origin}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "page.create",
        workspaceId: boot.workspace.id,
        spaceId: boot.spaces[0].id,
        title: "Standalone-Persistenz",
      }),
    })
  ).json();
  const form = new FormData();
  form.set("pageId", created.id);
  form.set("file", new Blob(["Inhalt"], { type: "text/plain" }), "notiz.txt");
  const upload = await fetch(`${origin}/api/upload`, {
    method: "POST",
    headers: { origin, cookie },
    body: form,
  });
  const file = await upload.json();
  check("Upload stored", upload.ok && !!file.url);

  const pdfForm = new FormData();
  pdfForm.set("pageId", created.id);
  pdfForm.set(
    "file",
    new Blob([samplePdf(["Kaeltemittelpruefung Standalone"])], { type: "application/pdf" }),
    "pruefung.pdf",
  );
  const pdfUpload = await fetch(`${origin}/api/upload`, {
    method: "POST",
    headers: { origin, cookie },
    body: pdfForm,
  });
  let pdfFound = false;
  for (let i = 0; pdfUpload.ok && i < 40 && !pdfFound; i++) {
    const hits = await (
      await fetch(`${origin}/api/search?workspace=${boot.workspace.id}&q=Kaeltemittelpruefung&kind=file`, { headers })
    ).json();
    pdfFound = Array.isArray(hits) && hits.some((h) => h.title === "pruefung.pdf");
    if (!pdfFound) await new Promise((r) => setTimeout(r, 500));
  }
  check("PDF text extraction searchable", pdfFound);

  const word = await fetch(`${origin}/api/export/docx?page=${created.id}`, { headers });
  const wordBytes = Buffer.from(await word.arrayBuffer());
  check("DOCX export", word.ok && wordBytes.subarray(0, 2).toString() === "PK", `${word.status}, ${wordBytes.length} B`);

  const markdown = await fetch(`${origin}/api/markdown-export`, {
    method: "POST",
    headers,
    body: JSON.stringify({ spaceId: boot.spaces[0].id, format: "zip", includeSubpages: true }),
  });
  const markdownBytes = Buffer.from(await markdown.arrayBuffer());
  check("Markdown ZIP export", markdown.ok && markdownBytes.subarray(0, 2).toString() === "PK", `${markdown.status}, ${markdownBytes.length} B`);

  await stop(server);
  server = await start(data);
  const again = await fetch(`${origin}/api/pages/${created.id}`, { headers });
  check("Data persists across restart", again.ok);
  const stored = await fetch(`${origin}${file.url}`, { headers });
  check("Upload readable after restart", stored.ok && (await stored.text()) === "Inhalt");

  const admin = session(data, ["flowplan-admins"]);
  const adminHeaders = { origin, cookie: admin.cookie };
  const download = await fetch(`${origin}/api/admin/instance-backup`, { headers: adminHeaders });
  const instanceBackup = Buffer.from(await download.arrayBuffer());
  check("Whole-instance backup downloaded", download.ok && instanceBackup.length > 1000, `${Math.round(instanceBackup.length / 1024)} KB`);

  const later = await (
    await fetch(`${origin}/api/command`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "page.create",
        workspaceId: boot.workspace.id,
        spaceId: boot.spaces[0].id,
        title: "After-Backup",
      }),
    })
  ).json();
  const staged = await fetch(`${origin}/api/admin/instance-backup`, {
    method: "POST",
    headers: { ...adminHeaders, "content-type": "application/zip" },
    body: instanceBackup,
  });
  const summary = await staged.json();
  check("Whole-instance backup staged for restore", staged.ok && summary.pages >= 1 && summary.files >= 1, JSON.stringify(summary));

  await stop(server);
  server = await start(data);
  const afterRestore = await fetch(`${origin}/api/pages/${created.id}`, { headers });
  const removed = await fetch(`${origin}/api/pages/${later.id}`, { headers });
  check(
    "Instance restored on restart",
    afterRestore.ok && removed.status === 404 && readdirSync(data).some((name) => name.startsWith("pre-restore-")),
  );
  await stop(server);

  const backup = join(work, "backup");
  mkdirSync(backup);
  const db = new DatabaseSync(join(data, "flowplan.sqlite"));
  db.exec(`VACUUM INTO '${join(backup, "flowplan.sqlite").replaceAll("'", "''")}'`);
  db.close();
  cpSync(join(data, "uploads"), join(backup, "uploads"), { recursive: true });
  server = await start(backup);
  const restored = await fetch(`${origin}/api/pages/${created.id}`, { headers });
  const page = restored.ok ? await restored.json() : null;
  check("SQLite VACUUM INTO backup restores cleanly", page?.page?.title === "Standalone-Persistenz");
  const restoredFile = await fetch(`${origin}${file.url}`, { headers });
  check("Uploads present in SQLite backup", restoredFile.ok);
  await stop(server);
} catch (error) {
  console.error(error);
  failures++;
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `${failures} check(s) failed.` : "All standalone checks passed.");
process.exit(failures ? 1 : 0);
