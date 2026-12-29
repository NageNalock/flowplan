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

const {
  actOnPulsePortfolioWatch,
  deletePulsePortfolioReview,
  deletePulsePortfolioTrade,
  getPulsePortfolioReviewDetail,
  getPulsePortfolioSnapshot,
  initPulsePortfolio,
  listPulsePortfolioReviews,
  recordPulsePortfolioTrade,
  shanghaiDateString,
  syncPulsePortfolioQuotes,
  updatePulsePortfolioAccount,
  updatePulsePortfolioPosition,
  upsertPulsePortfolioReview,
  upsertPulsePortfolioWatches,
} = await import("../lib/pulse-portfolio");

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

test("Pulse Email Push: per-track external recipients, Markdown-to-HTML table/callout rendering, XSS escaping, mode filtering, alert dedupe, ack suppression, and test send", async () => {
  const { setMailSender, flushMailQueue } = await import("../lib/mail");
  const { renderPulseMarkdownHtml } = await import("../lib/pulse-mail");
  const { sendPulseTrackTestEmail } = await import("../lib/pulse");

  // 1. Markdown-to-HTML renderer preserves GFM tables, callouts, details, and escapes XSS
  const rendered = renderPulseMarkdownHtml(
    [
      "> [!IMPORTANT]",
      "> **2026-12-17 收盘指令**",
      "",
      "| 动作 | 标的 | 挂单 |",
      "| --- | --- | ---: |",
      "| 🟢 **买入** | **国电南瑞** `600406` | `24.60-25.15` |",
      "",
      "<details>",
      "<summary>🚫 红队拉黑名单</summary>",
      "",
      "- <script>alert(1)</script> [bad](javascript:alert(1)) [ok](https://example.test)",
      "</details>",
    ].join("\n"),
  );
  assert.equal(rendered.truncated, false);
  assert.ok(rendered.html.includes("<table"));
  assert.ok(rendered.html.includes("国电南瑞"));
  assert.ok(rendered.html.includes("红队拉黑名单"));
  assert.ok(!rendered.html.includes("<script>"));
  assert.ok(rendered.html.includes("&lt;script&gt;"));
  assert.ok(!rendered.html.includes('href="javascript:'));
  assert.ok(rendered.html.includes('href="https://example.test"'));

  // 2. End-to-end Pulse ingest -> mail_queue -> mocked SMTP delivery
  const prevSmtpHost = process.env.SMTP_HOST;
  const prevSmtpFrom = process.env.SMTP_FROM;
  process.env.SMTP_HOST = "smtp.test.local";
  process.env.SMTP_FROM = "Flowplan <pulse@example.test>";

  const sent: Array<{ to: string; subject: string; text: string; html: string; from?: unknown }> = [];
  setMailSender(async (msg) => {
    sent.push(msg);
  });

  try {
    const owner = await makeUser("pulse-mail-owner");
    const wid = await createWorkspace(owner.id, "Mail Pulse Workspace");
    const { token } = await createPulseToken(owner, { workspaceId: wid, name: "stock-ic", days: 90 });
    const pulseAuth = (await authenticatePulseToken(`Bearer ${token}`))!;

    // First ingest creates the track (email disabled by default -> 0 emails)
    const r0 = await ingestPulseReport(
      { kind: "pulse_token", auth: pulseAuth },
      {
        slug: "a-share-ic",
        name: "A股轮动投委会",
        shortName: "A股投委会",
        status: "attention",
        headline: "[20:30] 买1 · 卖1",
        primaryMetric: { key: "summary", label: "投委会", value: "买1 · 卖1", delta: "仓位≤50%", tone: "ok" },
        reportMarkdown: "## 🛒 怎么操作\n\n| 动作 | 标的 |\n| --- | --- |\n| 🟢 买入 | 国电南瑞 `600406` |",
      },
    );
    await flushMailQueue();
    assert.equal(sent.length, 0);

    // Invalid recipient email is rejected
    await assert.rejects(() =>
      updatePulseTrack(owner, {
        workspaceId: wid,
        trackId: r0.track.id,
        email: { enabled: true, recipients: ["not-an-email"] },
      }),
    );

    // Enable every_change mode to an external personal mailbox
    const upd1 = await updatePulseTrack(owner, {
      workspaceId: wid,
      trackId: r0.track.id,
      email: {
        enabled: true,
        recipients: ["Trader@Gmail.com", "trader@gmail.com"],
        mode: "every_change",
        minSeverity: "action",
        cooldownSec: 0,
        includeReport: true,
      },
    });
    assert.equal(upd1.track?.email.enabled, true);
    assert.deepEqual(upd1.track?.email.recipients, ["trader@gmail.com"]);

    // Strategy update with buy/sell alerts queues & sends ONE unified rich HTML email
    await ingestPulseReport(
      { kind: "pulse_token", auth: pulseAuth },
      {
        slug: "a-share-ic",
        status: "attention",
        headline: "[20:30 投委会] 🟢买 国电南瑞(24.60-25.15/15%)",
        primaryMetric: { key: "summary", label: "投委会", value: "买1 · 卖1", delta: "仓位≤50%", tone: "ok" },
        alerts: [
          {
            key: "ic:buy:2026-12-17:600406",
            severity: "action",
            title: "🟢 20:30 建议买入：国电南瑞 (600406)",
            detail: "挂单 24.60-25.15｜仓位 15%｜止损 23.50",
            fingerprint: "2026-12-17:buy:600406",
          },
        ],
        reportMarkdown: "## 🛒 怎么操作\n\n| 动作 | 标的 |\n| --- | --- |\n| 🟢 买入 | 国电南瑞 `600406` |",
        changed: true,
      },
    );
    await flushMailQueue();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "trader@gmail.com");
    assert.ok(sent[0].subject.includes("A股投委会"));
    assert.ok(sent[0].html.includes("国电南瑞"));
    assert.ok(sent[0].html.includes("<table"));

    // Identical replay is deduped (0 new emails)
    await ingestPulseReport(
      { kind: "pulse_token", auth: pulseAuth },
      {
        slug: "a-share-ic",
        status: "attention",
        headline: "[20:30 投委会] 🟢买 国电南瑞(24.60-25.15/15%)",
        primaryMetric: { key: "summary", label: "投委会", value: "买1 · 卖1", delta: "仓位≤50%", tone: "ok" },
        alerts: [
          {
            key: "ic:buy:2026-12-17:600406",
            severity: "action",
            title: "🟢 20:30 建议买入：国电南瑞 (600406)",
            detail: "挂单 24.60-25.15｜仓位 15%｜止损 23.50",
            fingerprint: "2026-12-17:buy:600406",
          },
        ],
        reportMarkdown: "## 🛒 怎么操作\n\n| 动作 | 标的 |\n| --- | --- |\n| 🟢 买入 | 国电南瑞 `600406` |",
        changed: true,
      },
    );
    await flushMailQueue();
    assert.equal(sent.length, 1);

    // Switch to alerts_only: quiet update with no alerts sends nothing
    await updatePulseTrack(owner, {
      workspaceId: wid,
      trackId: r0.track.id,
      email: { mode: "alerts_only", minSeverity: "action" },
    });
    await ingestPulseReport(
      { kind: "pulse_token", auth: pulseAuth },
      {
        slug: "a-share-ic",
        status: "ok",
        headline: "[13:15 盘中] 继续持有，暂无新动作",
        alerts: [{ key: "ic:info", severity: "info", title: "Market flat", fingerprint: "f-info" }],
        reportMarkdown: "Hold steady.",
        changed: true,
      },
    );
    await flushMailQueue();
    assert.equal(sent.length, 1);

    // New action alert in alerts_only mode fires immediately
    await ingestPulseReport(
      { kind: "pulse_token", auth: pulseAuth },
      {
        slug: "a-share-ic",
        status: "warn",
        headline: "[13:15 盘中] 止损卖出 512070",
        alerts: [
          {
            key: "ic:sell:2026-12-18:512070",
            severity: "action",
            title: "🔴 13:15 触发止损卖出：证券保险ETF (512070)",
            detail: "跌破 0.720 止损线",
            fingerprint: "2026-12-18:stop:512070",
          },
        ],
        reportMarkdown: "Sell 512070.",
        changed: true,
      },
    );
    await flushMailQueue();
    assert.equal(sent.length, 2);
    assert.ok(sent[1].subject.includes("512070"));

    // Muted track suppresses outbound emails even on new alerts
    await updatePulseTrack(owner, { workspaceId: wid, trackId: r0.track.id, muted: true });
    await ingestPulseReport(
      { kind: "pulse_token", auth: pulseAuth },
      {
        slug: "a-share-ic",
        status: "warn",
        headline: "[13:15 盘中] 止损卖出 159928",
        alerts: [
          {
            key: "ic:sell:2026-12-18:159928",
            severity: "action",
            title: "🔴 13:15 触发止损卖出：消费ETF (159928)",
            detail: "跌破 0.710 止损线",
            fingerprint: "2026-12-18:stop:159928",
          },
        ],
        reportMarkdown: "Sell 159928.",
        changed: true,
      },
    );
    await flushMailQueue();
    assert.equal(sent.length, 2);
    await updatePulseTrack(owner, { workspaceId: wid, trackId: r0.track.id, muted: false });

    // Direct test e-mail endpoint sends immediately and updates emailLastSentAt
    const testRes = await sendPulseTrackTestEmail(owner, {
      workspaceId: wid,
      trackId: r0.track.id,
      recipients: ["preview@example.test"],
      includeReport: true,
    });
    assert.equal(testRes.ok, true);
    assert.equal(testRes.sent, 1);
    assert.equal(sent.length, 3);
    assert.equal(sent[2].to, "preview@example.test");
    assert.ok(sent[2].subject.startsWith("[Test]"));

    const detail = await getPulseTrackDetail(owner, { workspaceId: wid, trackId: r0.track.id });
    assert.equal(detail.mailConfigured, true);
    assert.ok(detail.track.emailLastSentAt > 0);
  } finally {
    setMailSender(undefined);
    if (prevSmtpHost === undefined) delete process.env.SMTP_HOST;
    else process.env.SMTP_HOST = prevSmtpHost;
    if (prevSmtpFrom === undefined) delete process.env.SMTP_FROM;
    else process.env.SMTP_FROM = prevSmtpFrom;
  }
});

test("Pulse real portfolio ledger: init, T+1 enforcement, fee calculation, calibration, undo replay, watch preservation, and quote sync", async () => {
  const owner = await makeUser("pf-owner");
  const wid = await createWorkspace(owner.id, "Portfolio Workspace");
  const { token } = await createPulseToken(owner, { workspaceId: wid, name: "stock-watch" });
  const pulseAuth = (await authenticatePulseToken(`Bearer ${token}`))!;
  const todayCST = shanghaiDateString();

  // Ingest with structured actionOrders auto-enables portfolioEnabled
  const ing = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      name: "A股投委会",
      status: "attention",
      headline: "回踩低吸国电南瑞",
      actionOrders: [
        {
          key: `${todayCST}:600406:buy`,
          action: "买入",
          side: "buy",
          symbol: "600406",
          name: "国电南瑞",
          vehicle: "主板个股",
          sector: "电力电网",
          currentPrice: 25.0,
          suggestedPrice: 24.9,
          suggestedQty: 600,
          stopLoss: 23.5,
          takeProfit: 28.5,
          plainReason: "低位承接稳健",
        },
      ],
      reportMarkdown: "## 操作单\n买国电南瑞",
    },
  );
  assert.equal(ing.track.portfolioEnabled, true);
  assert.equal(ing.track.actionOrders.length, 1);

  const trackId = ing.track.id;

  // 1. Batch initialize real cash + existing holding (1000 shares held prior, 0 bought today)
  const initSnap = await initPulsePortfolio(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId,
      cashBalance: 50000,
      holdings: [
        {
          symbol: "600406",
          name: "国电南瑞",
          sector: "电力电网",
          quantity: 1000,
          avgCost: 24.5,
          stopLoss: 23.2,
          takeProfit: 28.0,
        },
      ],
    },
  );
  assert.equal(initSnap.account.cashBalance, 50000);
  assert.equal(initSnap.positions.length, 1);
  assert.equal(initSnap.positions[0].totalQty, 1000);
  assert.equal(initSnap.positions[0].sellableQty, 1000);
  assert.equal(initSnap.positions[0].todayBoughtQty, 0);
  assert.equal(initSnap.positions[0].stopLoss, 23.2);

  // 2. Same-day buy adds 500 shares locked by T+1 and deducts cash + auto fee
  const buyRes = await recordPulsePortfolioTrade(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId,
      side: "buy",
      symbol: "600406",
      name: "国电南瑞",
      quantity: 500,
      price: 25.0,
      signalKey: `${todayCST}:600406:buy`,
    },
  );
  assert.equal(buyRes.snapshot.positions[0].totalQty, 1500);
  assert.equal(buyRes.snapshot.positions[0].todayBoughtQty, 500);
  assert.equal(buyRes.snapshot.positions[0].sellableQty, 1000);
  assert.ok(buyRes.trade.fee >= 5); // min commission ¥5 for A-share stock
  assert.equal(buyRes.snapshot.account.cashBalance, Number((50000 - 12500 - buyRes.trade.fee).toFixed(2)));
  assert.ok(buyRes.snapshot.executedSignalKeysToday.includes(`${todayCST}:600406:buy`));

  // 3. T+1 guard blocks selling 1200 shares today (only 1000 sellable)
  await assert.rejects(
    recordPulsePortfolioTrade(
      { kind: "user", user: owner },
      { workspaceId: wid, trackId, side: "sell", symbol: "600406", quantity: 1200, price: 25.5 },
    ),
    /T\+1/,
  );

  // Selling 600 shares succeeds; remaining 900 has 500 T+1 locked -> 400 sellable
  const sellRes = await recordPulsePortfolioTrade(
    { kind: "user", user: owner },
    { workspaceId: wid, trackId, side: "sell", symbol: "600406", quantity: 600, price: 26.0 },
  );
  assert.equal(sellRes.snapshot.positions[0].totalQty, 900);
  assert.equal(sellRes.snapshot.positions[0].todayBoughtQty, 500);
  assert.equal(sellRes.snapshot.positions[0].sellableQty, 400);
  assert.ok(sellRes.snapshot.summary.realizedPnl > 0);

  // 4. Undo the sell trade cleanly restores 1500 total / 1000 sellable
  const afterUndo = await deletePulsePortfolioTrade(
    { kind: "user", user: owner },
    { workspaceId: wid, trackId, tradeId: sellRes.trade.id },
  );
  assert.equal(afterUndo.positions[0].totalQty, 1500);
  assert.equal(afterUndo.positions[0].sellableQty, 1000);

  // 5. User-owned controls (locked + stopLoss) survive quote sync and high-water tracking
  await updatePulsePortfolioPosition(
    { kind: "user", user: owner },
    { workspaceId: wid, trackId, symbol: "600406", locked: true, stopLoss: 23.8 },
  );
  const qRes = await syncPulsePortfolioQuotes(
    { kind: "pulse_token", auth: pulseAuth },
    { slug: "a-share-ic", quotes: [{ symbol: "600406", lastPrice: 27.0, changePct: 4.2, highPrice: 27.5 }] },
  );
  assert.equal(qRes.updated, 1);

  const tokenSnap = await getPulsePortfolioSnapshot({ kind: "pulse_token", auth: pulseAuth }, { slug: "a-share-ic" });
  assert.equal(tokenSnap.positions[0].locked, true);
  assert.equal(tokenSnap.positions[0].stopLoss, 23.8);
  assert.equal(tokenSnap.positions[0].lastPrice, 27.0);
  assert.equal(tokenSnap.positions[0].highWaterPrice, 27.5);

  // 6. IC watch sync respects user ignore_today and never overwrites manual watch rules
  await upsertPulsePortfolioWatches(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      replaceIcList: true,
      watches: [
        { symbol: "512400", name: "有色金属ETF", kind: "buy_dip", source: "ic", buyLow: 1.29, buyHigh: 1.33, stopLoss: 1.23, targetPositionPct: 15 },
      ],
    },
  );
  await actOnPulsePortfolioWatch(
    { kind: "user", user: owner },
    { workspaceId: wid, trackId, symbol: "512400", action: "ignore_today" },
  );
  // Subsequent IC upsert preserves ignored_today for the same day
  const afterResync = await upsertPulsePortfolioWatches(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      watches: [
        { symbol: "512400", name: "有色金属ETF", kind: "buy_dip", source: "ic", buyLow: 1.28, buyHigh: 1.32, stopLoss: 1.23, targetPositionPct: 15 },
      ],
    },
  );
  const w512 = afterResync.watches.find((w) => w.symbol === "512400")!;
  assert.equal(w512.status, "ignored_today");

  // Account risk settings update cleanly
  const accUpdated = await updatePulsePortfolioAccount(
    { kind: "user", user: owner },
    { workspaceId: wid, trackId, rotationMinHoldDays: 5, maxSectorPct: 30 },
  );
  assert.equal(accUpdated.account.rotationMinHoldDays, 5);
  assert.equal(accUpdated.account.maxSectorPct, 30);
});


test("IC Desk v1.0.24: sectorHeat ingest & preservation, #ic hash routing, and local control API proxy", async () => {
  const { icHashUrl, parseIcHash } = await import("../lib/ic-shared");
  const {
    getPulseNewsStats,
    inspectPulseStock,
    refreshPulsePortfolioQuotesLive,
    searchPulseNews,
  } = await import("../lib/pulse-portfolio");
  const { createServer } = await import("node:http");

  // 1. #ic hash parser & serializer
  assert.deepEqual(parseIcHash("#ic"), {});
  assert.deepEqual(parseIcHash("#ic?track=a-share-ic&tab=news&symbol=600406"), {
    track: "a-share-ic",
    tab: "news",
    symbol: "600406",
  });
  assert.deepEqual(parseIcHash("#ic?tab=portfolio"), { track: undefined, tab: "desk", symbol: undefined });
  assert.equal(parseIcHash("#agents"), null);
  assert.equal(icHashUrl({ track: "a-share-ic", tab: "briefings" }), "ic?track=a-share-ic&tab=briefings");
  assert.equal(icHashUrl({ track: "a-share-ic", tab: "desk" }), "ic?track=a-share-ic");

  // 2. sectorHeat ingest + preservation when subsequent watch/intraday ingest omits sectorHeat
  const owner = await makeUser("ic-desk-owner");
  const wid = await createWorkspace(owner.id, "IC Desk Workspace");
  const { token } = await createPulseToken(owner, { workspaceId: wid, name: "ic-desk", days: 90 });
  const pulseAuth = (await authenticatePulseToken(`Bearer ${token}`))!;

  const r1 = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      name: "A股轮动投委会",
      status: "attention",
      headline: "20:30 主推电力电网",
      portfolioEnabled: true,
      sectorHeat: [
        { sector: "电力电网", signal: "主攻", driver: "特高压中标提速", representativeEtf: "159611" },
        { sector: "红利周期", signal: "关注", driver: "铜价高位震荡", representativeEtf: "512400" },
      ],
    },
  );
  assert.equal(r1.track.sectorHeat.length, 2);
  assert.equal(r1.track.sectorHeat[0].signal, "主攻");

  // Intraday watch ingest omits sectorHeat -> previous sectorHeat must be preserved!
  const r2 = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      status: "warn",
      headline: "10:15 盘中盯盘触发",
    },
  );
  assert.equal(r2.track.sectorHeat.length, 2);
  assert.equal(r2.track.sectorHeat[0].sector, "电力电网");

  const det = await getPulseTrackDetail(owner, { workspaceId: wid, trackId: r1.track.id });
  assert.equal(det.sectorHeat.length, 2);

  // 3. Control API proxy graceful degradation when unconfigured
  const prevUrl = process.env.PHANTOM_STOCK_CONTROL_URL;
  const prevTok = process.env.PHANTOM_STOCK_CONTROL_TOKEN;
  delete process.env.PHANTOM_STOCK_CONTROL_URL;
  delete process.env.PHANTOM_STOCK_CONTROL_TOKEN;
  try {
    const unconf = await inspectPulseStock(owner, { workspaceId: wid, symbol: "600406", days: 90 });
    assert.equal(unconf.available, false);
    const unconfNews = await searchPulseNews(owner, { workspaceId: wid, q: "特高压" });
    assert.equal(unconfNews.available, false);
  } finally {
    if (prevUrl !== undefined) process.env.PHANTOM_STOCK_CONTROL_URL = prevUrl;
    if (prevTok !== undefined) process.env.PHANTOM_STOCK_CONTROL_TOKEN = prevTok;
  }

  // 4. Control API proxy live round-trip against mock loopback daemon with Bearer auth
  const mockServer = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer test-control-secret") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url?.startsWith("/api/internal/inspect")) {
      res.end(JSON.stringify({ symbol: "600406", name: "国电南瑞", suggestedStopLoss: 23.8 }));
    } else if (req.url?.startsWith("/api/internal/news/search")) {
      res.end(JSON.stringify({ query: "特高压", days: 90, sort: "relevance", vectorUsed: true, totalHits: 1, items: [] }));
    } else if (req.url?.startsWith("/api/internal/news/stats")) {
      res.end(JSON.stringify({ totalItems: 420, canonicalClusters: 310, vectorCount: 280, embeddingEnabled: true }));
    } else if (req.url === "/api/internal/refresh-quotes" && req.method === "POST") {
      res.end(JSON.stringify({ updated: 2, positions: 2 }));
    } else if (req.url === "/api/internal/reeval" && req.method === "POST") {
      res.end(JSON.stringify({ started: true, status: { running: true, trigger: "manual", reason: "test" } }));
    } else if (req.url === "/api/internal/reeval/status" && req.method === "GET") {
      res.end(JSON.stringify({ running: false, trigger: "manual", autoCountToday: 0 }));
    } else {
      res.end(JSON.stringify({ ok: true }));
    }
  });
  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const addr = mockServer.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  process.env.PHANTOM_STOCK_CONTROL_URL = `http://127.0.0.1:${port}`;
  process.env.PHANTOM_STOCK_CONTROL_TOKEN = "test-control-secret";
  try {
    const insp = await inspectPulseStock(owner, { workspaceId: wid, symbol: "sh600406", days: 90 });
    assert.equal(insp.available, true);
    assert.equal(insp.symbol, "600406");
    assert.equal(insp.suggestedStopLoss, 23.8);

    const news = await searchPulseNews(owner, { workspaceId: wid, q: "特高压", days: 90 });
    assert.equal(news.available, true);
    assert.equal(news.vectorUsed, true);

    const stats = await getPulseNewsStats(owner, { workspaceId: wid });
    assert.equal(stats.available, true);
    assert.equal(stats.vectorCount, 280);

    const ref = await refreshPulsePortfolioQuotesLive(owner, { workspaceId: wid });
    assert.equal(ref.available, true);
    assert.equal(ref.updated, 2);

    const { triggerPulseIntradayReeval, getPulseIntradayReevalStatus } = await import("../lib/pulse-portfolio");
    const rv = await triggerPulseIntradayReeval(owner, { workspaceId: wid, reason: "test" });
    assert.equal(rv.available, true);
    assert.equal(rv.started, true);
    assert.equal(rv.running, true);

    const st = await getPulseIntradayReevalStatus(owner, { workspaceId: wid });
    assert.equal(st.available, true);
    assert.equal(st.running, false);
  } finally {
    mockServer.close();
    if (prevUrl === undefined) delete process.env.PHANTOM_STOCK_CONTROL_URL;
    else process.env.PHANTOM_STOCK_CONTROL_URL = prevUrl;
    if (prevTok === undefined) delete process.env.PHANTOM_STOCK_CONTROL_TOKEN;
    else process.env.PHANTOM_STOCK_CONTROL_TOKEN = prevTok;
  }
});
test("Minimal 3-field portfolio init auto-enriches name/sector/live quote without injecting SL/TP, and sell_timing watches persist timingConfig", async () => {
  const { initPulsePortfolio, lookupPulseSymbols, upsertPulsePortfolioWatches } = await import("../lib/pulse-portfolio");
  const { createServer } = await import("node:http");

  const owner = await makeUser("ic-autofill-owner");
  const wid = await createWorkspace(owner.id, "IC Autofill Workspace");
  const { token } = await createPulseToken(owner, { workspaceId: wid, name: "ic-auto", days: 90 });
  const pulseAuth = (await authenticatePulseToken(`Bearer ${token}`))!;
  const r = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    { slug: "a-share-ic", name: "A股轮动投委会", status: "ok", headline: "ready", portfolioEnabled: true },
  );

  const mockServer = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer auto-secret") {
      res.writeHead(401);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url?.startsWith("/api/internal/lookup")) {
      res.end(
        JSON.stringify({
          items: [
            {
              symbol: "603799",
              name: "华友钴业",
              vehicle: "主板个股",
              sector: "红利周期",
              lastPrice: 33.5,
              changePct: -2.25,
              highPrice: 34.66,
              vwap: 33.82,
              volumeRatio: 1.15,
              found: true,
            },
          ],
        }),
      );
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const port = (mockServer.address() as { port: number }).port;
  const prevUrl = process.env.PHANTOM_STOCK_CONTROL_URL;
  const prevTok = process.env.PHANTOM_STOCK_CONTROL_TOKEN;
  process.env.PHANTOM_STOCK_CONTROL_URL = `http://127.0.0.1:${port}`;
  process.env.PHANTOM_STOCK_CONTROL_TOKEN = "auto-secret";
  try {
    const lk = await lookupPulseSymbols(owner, { workspaceId: wid, symbols: "603799" });
    assert.equal(lk.available, true);
    assert.equal(lk.items[0].name, "华友钴业");
    assert.equal(lk.items[0].sector, "红利周期");
    assert.equal(lk.items[0].vwap, 33.82);

    // User submits ONLY cashBalance + symbol/quantity/avgCost; SL/TP must stay null by default!
    const snap = await initPulsePortfolio(
      { kind: "user", user: owner },
      {
        workspaceId: wid,
        trackId: r.track.id,
        cashBalance: 5277,
        holdings: [{ symbol: "603799", quantity: 500, avgCost: 32.5 }],
      },
    );
    assert.equal(snap.account.cashBalance, 5277);
    assert.equal(snap.positions.length, 1);
    assert.equal(snap.positions[0].name, "华友钴业");
    assert.equal(snap.positions[0].sector, "红利周期");
    assert.equal(snap.positions[0].lastPrice, 33.5);
    assert.equal(snap.positions[0].stopLoss, null);
    assert.equal(snap.positions[0].takeProfit, null);

    // Upsert AI sell_timing watch with structured timingConfig and verify round-trip persistence
    const afterWatch = await upsertPulsePortfolioWatches(
      { kind: "pulse_token", auth: pulseAuth },
      {
        slug: "a-share-ic",
        replaceIcList: true,
        watches: [
          {
            symbol: "603799",
            name: "华友钴业",
            kind: "sell_timing",
            source: "ic",
            buyLow: 34.5,
            buyHigh: 35.8,
            maxGapUpPct: 0,
            timingConfig: {
              watchKind: "sell_timing",
              triggerLow: 34.5,
              triggerHigh: 35.8,
              confirmMode: "reversal",
              confirmPct: 0.8,
              requireVwap: "below",
              notBeforeTime: "10:15",
              fallbackTime: "10:20",
              sellRatioPct: 100,
              note: "反抽34.5以上回落0.8%卖，10:20仍弱于均价离场",
            },
            reason: "反抽卖点",
          },
        ],
      },
    );
    assert.equal(afterWatch.watches.length, 1);
    assert.equal(afterWatch.watches[0].kind, "sell_timing");
    assert.equal(afterWatch.watches[0].maxGapUpPct, 0);
    assert.equal(afterWatch.watches[0].timingConfig?.confirmMode, "reversal");
    assert.equal(afterWatch.watches[0].timingConfig?.confirmPct, 0.8);
    assert.equal(afterWatch.watches[0].timingConfig?.notBeforeTime, "10:15");
    assert.equal(afterWatch.watches[0].timingConfig?.fallbackTime, "10:20");
  } finally {
    mockServer.close();
    if (prevUrl === undefined) delete process.env.PHANTOM_STOCK_CONTROL_URL;
    else process.env.PHANTOM_STOCK_CONTROL_URL = prevUrl;
    if (prevTok === undefined) delete process.env.PHANTOM_STOCK_CONTROL_TOKEN;
    else process.env.PHANTOM_STOCK_CONTROL_TOKEN = prevTok;
  }
});

test("Pulse Portfolio Reviews archive: idempotent upsert by date+kind, compact list, click-to-load detail, filter/search, and delete", async () => {
  const owner = await makeUser("reviews-owner");
  const wid = await createWorkspace(owner.id, "Reviews Workspace");
  const { token } = await createPulseToken(owner, { workspaceId: wid, name: "reviews-bot", days: 30 });
  const pulseAuth = (await authenticatePulseToken(`Bearer ${token}`))!;

  const r = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    { slug: "a-share-ic", name: "A股投委会", status: "ok", headline: "早盘策略", portfolioEnabled: true },
  );

  // 1. Create daily review via fpp_ token
  const daily1 = await upsertPulsePortfolioReview(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      kind: "daily",
      reviewDate: "2026-12-21",
      period: "2026-12-21 收盘",
      title: "震荡调仓见效",
      summary: "清理弱势旧仓，留足现金待通信与芯片低吸。",
      marketTone: "震荡",
      executionScore: 8,
      totalEquity: 33591.63,
      dayPnl: -812.0,
      positionPct: 44.7,
      tags: ["科技芯片", "航运能源"],
      metrics: [{ key: "equity", label: "收盘净值", value: "¥33592", tone: "neutral" }],
      details: { marketWrap: "三大指数窄幅震荡", tomorrowFocus: ["盯紧通信ETF低吸"] },
      reportMarkdown: "# 2026-12-21 收盘复盘\n详细内容",
    },
  );
  assert.equal(daily1.kind, "daily");
  assert.equal(daily1.executionScore, 8);
  assert.equal(daily1.reportMarkdown.includes("详细内容"), true);

  // 2. Idempotent update on same (track, kind, reviewDate) updates in place
  const daily1Updated = await upsertPulsePortfolioReview(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      kind: "daily",
      reviewDate: "2026-12-21",
      period: "2026-12-21 收盘",
      title: "震荡调仓见效（修正）",
      summary: "更新后的收盘摘要。",
      marketTone: "偏强",
      executionScore: 9,
      totalEquity: 33650.0,
      dayPnl: -750.0,
      positionPct: 45.0,
      tags: ["科技芯片", "通信"],
      reportMarkdown: "# 更新后的全文",
    },
  );
  assert.equal(daily1Updated.id, daily1.id);
  assert.equal(daily1Updated.executionScore, 9);

  // 3. Add a weekly review on 2026-12-20
  const weekly = await upsertPulsePortfolioReview(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      kind: "weekly",
      reviewDate: "2026-12-20",
      period: "2026-W51",
      title: "本周胜率与归因复盘",
      summary: "轮动底仓叠加高弹龙头表现稳健。",
      tags: ["周度复盘"],
      reportMarkdown: "# 周度复盘全文",
    },
  );
  assert.equal(weekly.kind, "weekly");

  // 4. List returns newest-first compact items + supports kind & keyword filtering
  const allList = await listPulsePortfolioReviews(owner, { workspaceId: wid, trackId: r.track.id });
  assert.equal(allList.total, 2);
  assert.equal(allList.items[0].id, daily1.id);
  assert.equal(allList.items[1].id, weekly.id);

  const weeklyOnly = await listPulsePortfolioReviews(owner, { workspaceId: wid, trackId: r.track.id, kind: "weekly" });
  assert.equal(weeklyOnly.total, 1);
  assert.equal(weeklyOnly.items[0].id, weekly.id);

  const searchRes = await listPulsePortfolioReviews(owner, { workspaceId: wid, trackId: r.track.id, q: "通信" });
  assert.equal(searchRes.total, 1);
  assert.equal(searchRes.items[0].id, daily1.id);

  // 5. Click-to-load detail returns full structured details + Markdown
  const loadedDetail = await getPulsePortfolioReviewDetail(owner, { workspaceId: wid, reviewId: daily1.id });
  assert.equal(loadedDetail.title, "震荡调仓见效（修正）");
  assert.equal(loadedDetail.reportMarkdown, "# 更新后的全文");

  // 6. Delete works cleanly
  await deletePulsePortfolioReview({ kind: "user", user: owner }, { workspaceId: wid, reviewId: weekly.id });
  const afterDel = await listPulsePortfolioReviews(owner, { workspaceId: wid, trackId: r.track.id });
  assert.equal(afterDel.total, 1);
});

test("Watch clear_history removes only executed/expired watches and calibrateQty=0 auto-executes sell_timing watches", async () => {
  const {
    initPulsePortfolio,
    upsertPulsePortfolioWatches,
    actOnPulsePortfolioWatch,
    updatePulsePortfolioPosition,
  } = await import("../lib/pulse-portfolio");

  const owner = await makeUser("watch-history-owner");
  const wid = await createWorkspace(owner.id, "Watch History Workspace");
  const { token } = await createPulseToken(owner, { workspaceId: wid, name: "watch-bot", days: 30 });
  const pulseAuth = (await authenticatePulseToken(`Bearer ${token}`))!;

  const r = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    { slug: "a-share-ic", name: "A股投委会", status: "ok", headline: "ready", portfolioEnabled: true },
  );

  await initPulsePortfolio(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId: r.track.id,
      cashBalance: 20000,
      holdings: [{ symbol: "600001", name: "样本股票A", quantity: 100, avgCost: 10 }],
    },
  );

  await upsertPulsePortfolioWatches(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      watches: [
        { symbol: "600001", name: "样本股票A", kind: "sell_timing", source: "ic", status: "watching", buyLow: 11, buyHigh: 12 },
        { symbol: "600002", name: "样本股票B", kind: "buy_dip", source: "ic", status: "watching", buyLow: 20, buyHigh: 21 },
        { symbol: "600003", name: "样本股票C", kind: "buy_dip", source: "ic", status: "expired", buyLow: 15, buyHigh: 16 },
        { symbol: "600004", name: "样本股票D", kind: "buy_dip", source: "manual", status: "paused", buyLow: 30, buyHigh: 31 },
      ],
    },
  );

  // Calibrating position to 0 shares auto-closes sell_timing watch as executed
  const afterCalZero = await updatePulsePortfolioPosition(
    { kind: "user", user: owner },
    { workspaceId: wid, trackId: r.track.id, symbol: "600001", calibrateQty: 0, calibrateAvgCost: 0 },
  );
  const closedSellWatch = afterCalZero.watches.find((w) => w.symbol === "600001" && w.kind === "sell_timing");
  assert.equal(closedSellWatch?.status, "executed");

  // clear_history deletes only executed + expired watches, keeping watching + paused intact
  const afterClear = await actOnPulsePortfolioWatch(
    { kind: "user", user: owner },
    { workspaceId: wid, trackId: r.track.id, action: "clear_history" },
  );
  assert.equal(afterClear.watches.length, 2);
  assert.deepEqual(
    afterClear.watches.map((w) => `${w.symbol}:${w.status}`).sort(),
    ["600002:watching", "600004:paused"],
  );
});

test("IC Performance sub-page (#ic?tab=performance): hash aliases, TWR curve, benchmarks, live tail & legacy split", async () => {
  const { icHashUrl, parseIcHash } = await import("../lib/ic-shared");
  const {
    getPulsePortfolioPerformance,
    initPulsePortfolio,
    recordPulsePortfolioTrade,
    syncPulsePortfolioQuotes,
    upsertPulsePortfolioReview,
  } = await import("../lib/pulse-portfolio");

  // 1. Hash parsing & aliases for performance sub-page
  assert.deepEqual(parseIcHash("#ic?tab=performance"), { track: undefined, tab: "performance", symbol: undefined });
  assert.deepEqual(parseIcHash("#ic?track=a-share-ic&tab=curve"), {
    track: "a-share-ic",
    tab: "performance",
    symbol: undefined,
  });
  assert.deepEqual(parseIcHash("#ic?tab=returns"), { track: undefined, tab: "performance", symbol: undefined });
  assert.equal(icHashUrl({ track: "a-share-ic", tab: "performance" }), "ic?track=a-share-ic&tab=performance");

  // 2. Setup real portfolio with 1 legacy calibrated holding + new strategy trades + deposit
  const owner = await makeUser("ic-perf-owner");
  const wid = await createWorkspace(owner.id, "IC Performance Workspace");
  const { token } = await createPulseToken(owner, { workspaceId: wid, name: "perf-bot", days: 30 });
  const pulseAuth = (await authenticatePulseToken(`Bearer ${token}`))!;

  const r = await ingestPulseReport(
    { kind: "pulse_token", auth: pulseAuth },
    { slug: "a-share-ic", name: "A股轮动投委会", status: "ok", headline: "ready", portfolioEnabled: true },
  );

  await initPulsePortfolio(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId: r.track.id,
      cashBalance: 10000,
      holdings: [{ symbol: "588940", name: "旧仓ETF", vehicle: "行业ETF", sector: "科技芯片", quantity: 10000, avgCost: 1.0 }],
    },
  );
  const baseTs = Date.now() + 1000;

  // Clear legacy holding at a loss on 2026-01-05
  await recordPulsePortfolioTrade(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId: r.track.id,
      side: "sell",
      symbol: "588940",
      name: "旧仓ETF",
      quantity: 10000,
      price: 0.9,
      fee: 2,
      tradeDate: "2026-01-05",
      executedAt: baseTs + 1000,
    },
  );

  // New strategy round-trip winner (600406) + open position (512690)
  await recordPulsePortfolioTrade(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId: r.track.id,
      side: "buy",
      symbol: "600406",
      name: "国电南瑞",
      sector: "电力电网",
      quantity: 200,
      price: 20,
      fee: 5,
      tradeDate: "2026-01-05",
      executedAt: baseTs + 2000,
    },
  );
  await recordPulsePortfolioTrade(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId: r.track.id,
      side: "sell",
      symbol: "600406",
      name: "国电南瑞",
      sector: "电力电网",
      quantity: 200,
      price: 21,
      fee: 7,
      tradeDate: "2026-01-06",
      executedAt: baseTs + 3000,
    },
  );

  // Deposit ¥5,000 on 2026-01-07 (must not distort TWR return)
  await recordPulsePortfolioTrade(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId: r.track.id,
      side: "deposit",
      amount: 5000,
      tradeDate: "2026-01-07",
      executedAt: baseTs + 4000,
    },
  );

  await recordPulsePortfolioTrade(
    { kind: "user", user: owner },
    {
      workspaceId: wid,
      trackId: r.track.id,
      side: "buy",
      symbol: "512690",
      name: "酒ETF",
      vehicle: "行业ETF",
      sector: "内需消费",
      quantity: 5000,
      price: 0.5,
      fee: 1,
      tradeDate: "2026-01-07",
      executedAt: baseTs + 5000,
    },
  );

  // Sync a higher live quote so today's live equity (21685 + 3500 = 25185) exceeds the 2026-01-07 review (25090)
  await syncPulsePortfolioQuotes(
    { kind: "pulse_token", auth: pulseAuth },
    { slug: "a-share-ic", quotes: [{ symbol: "512690", lastPrice: 0.7, changePct: 8 }] },
  );

  // 3. Seed 3 historical daily close reviews with benchmark closes
  await upsertPulsePortfolioReview(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      kind: "daily",
      reviewDate: "2026-01-05",
      title: "首日调仓",
      totalEquity: 20000,
      dayPnl: 0,
      positionPct: 20,
      details: {
        benchmarks: [
          { symbol: "000300", name: "沪深300", close: 4000, ret1Pct: 0 },
          { symbol: "000688", name: "科创50", close: 1000, ret1Pct: 0 },
        ],
      },
    },
  );
  await upsertPulsePortfolioReview(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      kind: "daily",
      reviewDate: "2026-01-06",
      title: "回撤测试日",
      totalEquity: 19600,
      dayPnl: -400,
      positionPct: 10,
      details: {
        benchmarks: [
          { symbol: "000300", name: "沪深300", close: 3920, ret1Pct: -2 },
          { symbol: "000688", name: "科创50", close: 950, ret1Pct: -5 },
        ],
      },
    },
  );
  await upsertPulsePortfolioReview(
    { kind: "pulse_token", auth: pulseAuth },
    {
      slug: "a-share-ic",
      kind: "daily",
      reviewDate: "2026-01-07",
      title: "入金并反弹",
      // Prev 19600 + 5000 deposit + 490 profit = 25090 -> TWR day return = 490 / (19600 + 5000) = +1.99%
      totalEquity: 25090,
      dayPnl: 490,
      positionPct: 10,
      details: {
        benchmarks: [
          { symbol: "000300", name: "沪深300", close: 3960, ret1Pct: 1.02 },
          { symbol: "000688", name: "科创50", close: 960, ret1Pct: 1.05 },
        ],
      },
    },
  );

  const perf = await getPulsePortfolioPerformance(owner, { workspaceId: wid, trackId: r.track.id });

  // 3 daily reviews + 1 live tail point (since today > 2026-01-07 and quotes updated)
  assert.equal(perf.points.length, 4);
  assert.equal(perf.points[0].date, "2026-01-05");
  assert.equal(perf.points[0].cumReturnPct, 0);
  assert.equal(perf.points[1].dayPnl, -400);
  assert.equal(perf.points[1].dayReturnPct, -2);
  assert.equal(perf.points[1].drawdownPct, -2);
  assert.equal(perf.points[2].netFlow, 5000);
  assert.equal(perf.points[2].dayPnl, 490);
  assert.equal(perf.points[2].dayReturnPct, 1.99);
  assert.equal(perf.points[3].isLive, true);

  // Max drawdown captured from 2026-01-05 -> 2026-01-06
  assert.equal(perf.maxDrawdownPct, -2);
  assert.equal(perf.maxDrawdownStart, "2026-01-05");
  assert.equal(perf.maxDrawdownEnd, "2026-01-06");

  // Benchmarks apples-to-apples on 2026-01-07 (hs300 -1.00%, portfolio on 2026-01-07 = -0.05% -> excess +0.95%)
  const hs300 = perf.benchmarks.find((b) => b.key === "hs300");
  assert.ok(hs300);
  assert.equal(hs300.latestDate, "2026-01-07");
  assert.equal(hs300.cumReturnPct, -1);
  assert.equal(hs300.excessReturnPct, 0.95);

  // Legacy vs active strategy separation
  const legacySym = perf.symbols.find((s) => s.symbol === "588940");
  const winnerSym = perf.symbols.find((s) => s.symbol === "600406");
  const openSym = perf.symbols.find((s) => s.symbol === "512690");
  assert.equal(legacySym?.isLegacy, true);
  assert.equal(winnerSym?.isLegacy, false);
  assert.equal(winnerSym?.isOpen, false);
  assert.equal(openSym?.isLegacy, false);
  assert.equal(openSym?.isOpen, true);
  assert.equal(perf.legacyRealizedPnl, -1002);
  assert.equal(perf.strategyRealizedPnl, 188);
  assert.equal(perf.strategyClosedWins, 1);
  assert.equal(perf.strategyClosedLosses, 0);
  assert.equal(perf.totalFees, 15);
});
