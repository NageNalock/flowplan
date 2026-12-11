import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../lib/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-pulse-test-"));
const { id, run } = await import("../lib/db");
const { createWorkspace } = await import("../lib/seed");
const { identityFromApiToken } = await import("../lib/api-tokens");
const {
  actOnPulseAlert,
  authenticatePulseToken,
  bindPulseStripToHome,
  createPulseToken,
  getPulseOverview,
  getPulseTrackDetail,
  ingestPulseReport,
  listPulseTokens,
  revokePulseToken,
  updatePulseTrack,
} = await import("../lib/pulse");

async function makeUser(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" } as Identity;
}

test("Pulse Strip lifecycle: narrow fpp_ token isolation, ingest upsert, Ack/Snooze/reopen/auto-resolve, nextAction dueAt, stale heartbeat, sparklines, and home binding", async () => {
  const owner = await makeUser("pulse-owner");
  const viewer = await makeUser("pulse-viewer");
  const outsider = await makeUser("pulse-outsider");
  const wid = await createWorkspace(owner.id, "Pulse Workspace");
  const otherWid = await createWorkspace(outsider.id, "Other Workspace");
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,'viewer')", wid, viewer.id);

  // 1. Narrow-scope pulse token creation and strict isolation
  await assert.rejects(() => createPulseToken(viewer, { workspaceId: wid, name: "forbidden" }));
  const { token, record } = await createPulseToken(owner, { workspaceId: wid, name: "prod-cron", days: 90 });
  assert.ok(token.startsWith("fpp_"));
  assert.equal(record.name, "prod-cron");

  // fpp_ token MUST NEVER authenticate as a regular FlowPlan API token!
  assert.equal(await identityFromApiToken(`Bearer ${token}`), null);

  const pulseAuth = await authenticatePulseToken(`Bearer ${token}`);
  assert.ok(pulseAuth);
  assert.equal(pulseAuth.workspaceId, wid);

  // Token cannot ingest into a different workspace
  await assert.rejects(() =>
    ingestPulseReport(
      { kind: "pulse_token", auth: pulseAuth },
      { workspaceId: otherWid, slug: "evil", status: "ok", headline: "nope" },
    ),
  );

  // 2. First ingest auto-creates track and records sparkline points
  const r1 = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "nightly-sync",
      name: "Nightly Sync",
      shortName: "Sync",
      group: "Automation",
      status: "ok",
      expectedIntervalSec: 93600,
      headline: "8/8 healthy, 45 items synced (+0)",
      primaryMetric: { key: "items", label: "Items", value: "45", delta: "+0", numeric: 45 },
      metrics: [
        { key: "healthy", label: "Healthy", value: "8/8", tone: "ok" },
        { key: "items", label: "Items", value: "45", delta: "+0", numeric: 45, sparkline: true },
      ],
      nextAction: {
        key: "sync:release-window",
        title: "Scheduled release window",
        detail: "Artifacts verified and staged",
        dueAt: new Date(Date.now() - 60_000).toISOString(),
      },
      alerts: [
        { key: "sync:issue-1", severity: "warn", title: "Open Issue #1", detail: "Retry spike detected", fingerprint: "v1" },
      ],
      links: [{ label: "Dashboard", url: "https://status.example.test/jobs" }],
      reportMarkdown: "# Report 1\n\n| Job | Count |\n| --- | ---: |\n| Worker A | 15 |",
    },
  );
  assert.equal(r1.created, true);
  assert.equal(r1.hasChanges, true);
  assert.equal(r1.track.effectiveStatus, "warn");
  assert.equal(r1.track.activeAlerts.length, 2);

  // 3. Second ingest updates numeric metrics for sparkline
  const r2 = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "nightly-sync",
      status: "ok",
      headline: "8/8 healthy, 57 items synced (+12)",
      primaryMetric: { key: "items", label: "Items", value: "57", delta: "+12", numeric: 57 },
      metrics: [
        { key: "healthy", label: "Healthy", value: "8/8", tone: "ok" },
        { key: "items", label: "Items", value: "57", delta: "+12", numeric: 57, sparkline: true },
      ],
      nextAction: {
        key: "sync:release-window",
        title: "Scheduled release window",
        detail: "Artifacts verified and staged",
        dueAt: new Date(Date.now() - 60_000).toISOString(),
      },
      alerts: [
        { key: "sync:issue-1", severity: "warn", title: "Open Issue #1", detail: "Retry spike detected", fingerprint: "v1" },
      ],
      reportMarkdown: "# Report 2",
    },
  );
  assert.equal(r2.created, false);
  assert.equal(r2.hasChanges, true);

  // 4. Ack alert + Snooze nextAction -> calms down to ok
  const ackRes = await actOnPulseAlert(owner, {
    workspaceId: wid,
    trackId: r1.track.id,
    alertKey: "sync:issue-1",
    action: "ack",
  });
  assert.equal(ackRes.track.activeAlerts.length, 1);
  assert.equal(ackRes.track.mutedAlertsCount, 1);
  assert.equal(ackRes.track.effectiveStatus, "attention");

  const snoozeRes = await actOnPulseAlert(owner, {
    workspaceId: wid,
    trackId: r1.track.id,
    alertKey: "sync:release-window",
    action: "snooze",
    snoozeHours: 12,
  });
  assert.equal(snoozeRes.track.activeAlerts.length, 0);
  assert.equal(snoozeRes.track.mutedAlertsCount, 2);
  assert.equal(snoozeRes.track.effectiveStatus, "ok");

  // 5. Same alert key with NEW fingerprint re-opens automatically
  const r3 = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "nightly-sync",
      status: "ok",
      headline: "8/8 healthy, 60 items synced (+3)",
      primaryMetric: { key: "items", label: "Items", value: "60", delta: "+3", numeric: 60 },
      metrics: [{ key: "items", label: "Items", value: "60", delta: "+3", numeric: 60, sparkline: true }],
      alerts: [
        { key: "sync:issue-1", severity: "warn", title: "Open Issue #1 (updated)", detail: "New failure log", fingerprint: "v2" },
      ],
      reportMarkdown: "# Report 3",
    },
  );
  assert.equal(r3.track.activeAlerts.length, 1);
  assert.equal(r3.track.activeAlerts[0].key, "sync:issue-1");
  assert.equal(r3.track.activeAlerts[0].state, "active");

  // 6. Auto-resolve once alert disappears from report
  await actOnPulseAlert(owner, { workspaceId: wid, trackId: r1.track.id, alertKey: "sync:issue-1", action: "ack" });
  const r4 = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "nightly-sync",
      status: "ok",
      headline: "All clear",
      primaryMetric: { key: "items", label: "Items", value: "61", delta: "+1", numeric: 61 },
      metrics: [{ key: "items", label: "Items", value: "61", delta: "+1", numeric: 61, sparkline: true }],
      alerts: [],
    },
  );
  assert.equal(r4.track.activeAlerts.length, 0);
  assert.equal(r4.track.mutedAlertsCount, 0);

  // 7. Detail query returns sparklines and history
  const detail = await getPulseTrackDetail(viewer, { workspaceId: wid, trackId: r1.track.id });
  assert.equal(detail.runs.length, 4);
  assert.ok(detail.sparklines.length >= 1);
  assert.equal(detail.sparklines[0].points.length, 4);

  // 8. Stale heartbeat detection when last_run_at exceeds expected_interval_sec
  await run("UPDATE pulse_tracks SET last_run_at=? WHERE id=?", Date.now() - 100_000 * 1000, r1.track.id);
  const staleOverview = await getPulseOverview(viewer, { workspaceId: wid });
  assert.equal(staleOverview.tracks.length, 1);
  assert.equal(staleOverview.tracks[0].stale, true);
  assert.equal(staleOverview.tracks[0].effectiveStatus, "error");
  assert.equal(staleOverview.counts.stale, 1);

  // 9. Track settings update preserves custom name across future ingests
  await updatePulseTrack(owner, { workspaceId: wid, trackId: r1.track.id, name: "Custom Sync", pinned: true });
  const r5 = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    { slug: "nightly-sync", name: "Ignored Script Name", status: "ok", headline: "Recovered" },
  );
  assert.equal(r5.track.name, "Custom Sync");
  assert.equal(r5.track.pinned, true);
  assert.equal(r5.track.stale, false);

  // 10. Home binding inserts pulseStrip cleanly
  const bound = await bindPulseStripToHome(owner, { workspaceId: wid });
  assert.equal(bound.added, true);
  assert.ok(bound.home.layout.widgets.some((w) => w.kind === "pulseStrip"));
  const boundAgain = await bindPulseStripToHome(owner, { workspaceId: wid });
  assert.equal(boundAgain.added, false);

  // 11. Token revocation immediately invalidates fpp_ token
  const listed = await listPulseTokens(owner, wid);
  assert.equal(listed.tokens.length, 1);
  await revokePulseToken(owner, { workspaceId: wid, tokenId: record.id });
  assert.equal(await authenticatePulseToken(`Bearer ${token}`), null);
});

test("Pulse Pull engine: http_json extraction with sealed headers, admin-only local collector execution, pull error self-healing, and due scheduler", async () => {
  const { createServer } = await import("node:http");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { createPulseTrack } = await import("../lib/pulse");
  const { listPulseCollectors, pollDuePulseTracks, pulseCollectorsDir, refreshPulseTracks } = await import("../lib/pulse-pull");

  const admin = await makeUser("pulse-admin");
  admin.isAdmin = true;
  const editor = await makeUser("pulse-editor");
  const wid = await createWorkspace(admin.id, "Pull Workspace");
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,'editor')", wid, editor.id);

  // Local test HTTP server serving JSON with header auth check
  let seenAuth = "";
  let failNext = false;
  const server = createServer((req, res) => {
    seenAuth = String(req.headers["authorization"] || "");
    if (failNext) {
      res.writeHead(503, { "Content-Type": "text/plain" });
      res.end("upstream down");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "healthy", stats: { active: 128, queue: 4 } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as { port: number };
  const url = `http://127.0.0.1:${addr.port}/metrics`;

  try {
    // 1. Editor can create http_json pull track with sealed Authorization header
    const createdHttp = await createPulseTrack(editor, {
      workspaceId: wid,
      slug: "api-health",
      name: "API Health",
      shortName: "API",
      group: "Infra",
      source: {
        mode: "http_json",
        intervalSec: 900,
        url,
        method: "GET",
        extract: {
          primaryPath: "stats.active",
          primaryLabel: "Active",
          headlineTemplate: "Status {{status}} · Active {{stats.active}} · Queue {{stats.queue}}",
          metrics: [
            { key: "active", label: "Active", path: "stats.active", sparkline: true },
            { key: "queue", label: "Queue", path: "stats.queue" },
          ],
        },
        setSecrets: { Authorization: "Bearer secret-header-123" },
      },
    });
    assert.equal(createdHttp.track.source.mode, "http_json");
    assert.deepEqual(createdHttp.track.source.secretKeys, ["Authorization"]);

    // Non-admin editor MUST NOT bind local collector scripts
    await assert.rejects(() =>
      createPulseTrack(editor, {
        workspaceId: wid,
        slug: "bad-collector",
        name: "Blocked",
        source: { mode: "collector", collector: "demo.mjs", intervalSec: 900 },
      }),
    );

    // 2. Live refresh fetches HTTP JSON with unsealed secret header and extracts metrics
    const ref1 = await refreshPulseTracks(editor, { workspaceId: wid, trackId: createdHttp.track.id, force: true }, { allowPrivateHttp: true });
    assert.equal(ref1.refreshed, 1);
    assert.equal(ref1.failed, 0);
    assert.equal(seenAuth, "Bearer secret-header-123");
    const httpTrack = ref1.overview.tracks.find((t) => t.slug === "api-health")!;
    assert.equal(httpTrack.primaryMetric?.value, "128");
    assert.equal(httpTrack.headline, "Status healthy · Active 128 · Queue 4");

    // 3. Failure surfaces system:pull-error alert, and next success self-heals it
    failNext = true;
    const refFail = await refreshPulseTracks(editor, { workspaceId: wid, trackId: createdHttp.track.id, force: true }, { allowPrivateHttp: true });
    assert.equal(refFail.failed, 1);
    const failedTrack = refFail.overview.tracks.find((t) => t.slug === "api-health")!;
    assert.equal(failedTrack.effectiveStatus, "error");
    assert.ok(failedTrack.activeAlerts.some((a) => a.key === "system:pull-error"));

    failNext = false;
    const refRecover = await refreshPulseTracks(editor, { workspaceId: wid, trackId: createdHttp.track.id, force: true }, { allowPrivateHttp: true });
    assert.equal(refRecover.failed, 0);
    const recovered = refRecover.overview.tracks.find((t) => t.slug === "api-health")!;
    assert.equal(recovered.effectiveStatus, "ok");
    assert.equal(recovered.activeAlerts.length, 0);

    // 4. Local collector script execution + sealed env + dynamic params + due scheduler
    const cDir = pulseCollectorsDir();
    mkdirSync(cDir, { recursive: true });
    writeFileSync(
      join(cDir, "sample_collector.mjs"),
      `import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
const out = {
  slug: input.slug,
  status: "ok",
  headline: "Env=" + (process.env.DEMO_SECRET || "") + " Param=" + (input.params?.region || ""),
  primaryMetric: { key: "val", label: "Val", value: "99", numeric: 99 },
};
process.stdout.write(JSON.stringify(out));
`,
      "utf8",
    );

    assert.deepEqual(listPulseCollectors(editor).collectors, []);
    assert.ok(listPulseCollectors(admin).collectors.includes("sample_collector.mjs"));

    const colTrack = await createPulseTrack(admin, {
      workspaceId: wid,
      slug: "local-agg",
      name: "Local Aggregator",
      shortName: "Agg",
      group: "Infra",
      source: {
        mode: "collector",
        collector: "sample_collector.mjs",
        intervalSec: 900,
        params: { region: "eu-central" },
        setSecrets: { DEMO_SECRET: "ok-sealed" },
      },
    });
    // pollDuePulseTracks picks up never-pulled collector track automatically
    const polled = await pollDuePulseTracks();
    assert.ok(polled >= 1);
    const afterPoll = await getPulseOverview(admin, { workspaceId: wid });
    const agg = afterPoll.tracks.find((t) => t.id === colTrack.track.id)!;
    assert.equal(agg.headline, "Env=ok-sealed Param=eu-central");
    assert.equal(agg.primaryMetric?.value, "99");
  } finally {
    server.close();
  }
});
