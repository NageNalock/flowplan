import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseQuantLabHash, quantLabHashUrl, resolveQuantLabMode } from "../lib/quant-lab-shared";
import {
  getPaperCurvesBatch,
  getPaperLogin,
  getPaperMonitor,
  getPaperOverview,
  getPaperStrategy,
  triggerPaperLoginAction,
} from "../lib/quant-lab-paper";
import {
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
} from "../lib/quant-lab";

const WID = "11111111-2222-4333-8444-555555555555";

test("quant-lab hash parser, serializer, and dual-mode resolver", () => {
  assert.deepEqual(parseQuantLabHash("quant-lab"), {});
  assert.deepEqual(parseQuantLabHash("#quant-lab?tab=datasets"), { tab: "datasets" });
  assert.deepEqual(parseQuantLabHash("quant-lab?tab=backtests&run=v7210-4yr"), { tab: "backtests", run: "v7210-4yr" });
  assert.deepEqual(parseQuantLabHash("quant-lab?mode=paper&strategy=v7832"), { mode: "paper", strategy: "V7832" });
  assert.deepEqual(parseQuantLabHash("quant-lab?mode=paper&paper=compare"), { mode: "paper", paperTab: "compare" });
  assert.deepEqual(parseQuantLabHash("quant-lab?mode=paper&paper=login"), { mode: "paper", paperTab: "monitor" });
  assert.equal(parseQuantLabHash("quant-labx"), null);
  assert.equal(parseQuantLabHash("schwab"), null);
  assert.equal(quantLabHashUrl({}), "quant-lab");
  assert.equal(quantLabHashUrl({ tab: "config" }), "quant-lab?tab=config");
  assert.equal(quantLabHashUrl({ tab: "backtests", run: "r1" }), "quant-lab?tab=backtests&run=r1");
  assert.equal(quantLabHashUrl({ mode: "paper", strategy: "V7832" }), "quant-lab?mode=paper&strategy=V7832");
  assert.equal(quantLabHashUrl({ mode: "paper", paperTab: "monitor" }), "quant-lab?mode=paper&paper=monitor");
  assert.equal(quantLabHashUrl({ mode: "backtest" }), "quant-lab?mode=backtest");

  // Default mode is paper; legacy backtest hashes route cleanly to backtest
  assert.equal(resolveQuantLabMode(null), "paper");
  assert.equal(resolveQuantLabMode({}), "paper");
  assert.equal(resolveQuantLabMode({ strategy: "V7832" }), "paper");
  assert.equal(resolveQuantLabMode({ tab: "datasets" }), "backtest");
  assert.equal(resolveQuantLabMode({ run: "v7210-4yr" }), "backtest");
  assert.equal(resolveQuantLabMode({ mode: "backtest" }), "backtest");
});

test("quant-lab encrypted secrets, sync token, dataset safety, and runs CRUD", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "ql-test-"));
  const dataDir = join(tmp, "fp-data");
  const dsDir = join(tmp, "datasets");
  mkdirSync(join(dsDir, "SPY", "equity_1m"), { recursive: true });
  const sampleFile = join(dsDir, "SPY", "equity_1m", "2026-12.parquet");
  writeFileSync(sampleFile, "PAR1-sample-data");
  writeFileSync(
    join(dsDir, "manifest.json"),
    JSON.stringify({
      schema_version: 1,
      updated_at_utc: "2027-01-01T16:00:00Z",
      total_bytes: 16,
      file_count: 1,
      symbols: {
        SPY: {
          symbol: "SPY",
          equity_1m: { months: 1, first_date: "2026-12-01", last_date: "2026-12-31", bytes: 16 },
          options_0dte_1m: { months: 1, first_date: "2026-12-01", last_date: "2026-12-31", bytes: 16 },
          databento_spend_usd: 5.22,
          downloaded_option_days: 22,
        },
      },
      files: [{ path: "SPY/equity_1m/2026-12.parquet", bytes: 16, sha256: "abc123", mtime_utc: "2027-01-01T16:00:00Z" }],
    }),
  );

  const prevData = process.env.FLOWPLAN_DATA_DIR;
  const prevDs = process.env.QUANT_LAB_DATA_DIR;
  process.env.FLOWPLAN_DATA_DIR = dataDir;
  process.env.QUANT_LAB_DATA_DIR = dsDir;

  try {
    // 1) Save secrets & ensure overview masks them while sync-bundle returns decrypted env
    updateQuantLabConfig(WID, {
      databento_api_key: "db-test-secret-key-9999",
      alpaca_api_key: "PK-TEST-KEY-1234",
      alpaca_api_secret: "SECRET-VALUE-5678",
      credit_budget_usd: 125,
    });
    const ov = getQuantLabOverview(WID);
    assert.equal(ov.secrets.databento_configured, true);
    assert.equal(ov.secrets.databento_hint, "...9999");
    assert.equal(ov.secrets.alpaca_configured, true);
    assert.equal(ov.secrets.alpaca_key_hint, "...1234");
    assert.equal(JSON.stringify(ov).includes("db-test-secret-key-9999"), false);
    assert.equal(JSON.stringify(ov).includes("SECRET-VALUE-5678"), false);

    const bundle = getQuantLabSyncBundle(WID);
    assert.equal(bundle.env.DATABENTO_API_KEY, "db-test-secret-key-9999");
    assert.equal(bundle.env.ALPACA_API_SECRET, "SECRET-VALUE-5678");

    // 2) Rotate & verify sync token
    const { token } = rotateQuantLabSyncToken(WID, false);
    assert.ok(token && token.startsWith("ql_"));
    assert.equal(verifyQuantLabSyncToken(WID, token), WID);
    assert.equal(verifyQuantLabSyncToken(WID, "ql_wrong_token_0000000000000"), null);
    rotateQuantLabSyncToken(WID, true);
    assert.equal(verifyQuantLabSyncToken(WID, token), null);

    // 3) Manifest & strict dataset path containment
    const manifest = getQuantLabManifest();
    assert.equal(manifest.file_count, 1);
    const opened = openQuantLabDatasetFile("SPY/equity_1m/2026-12.parquet");
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream) chunks.push(Buffer.from(chunk));
    assert.equal(Buffer.concat(chunks).toString("utf8"), "PAR1-sample-data");
    assert.equal(opened.bytes, 16);
    assert.throws(() => openQuantLabDatasetFile("../fp-data/secrets.key"));
    assert.throws(() => openQuantLabDatasetFile("/etc/passwd"));
    assert.throws(() => openQuantLabDatasetFile("SPY/equity_1m/not-in-manifest.parquet"));

    // 4) Runs CRUD
    const saved = saveQuantLabRun(WID, {
      id: "v7210-test",
      name: "V7210 Local 4yr",
      strategy_id: "V7210",
      summary: {
        initial_cash: 5000,
        final_equity: 50123.45,
        total_ret_pct: 902.47,
        cagr_pct: 78.9,
        max_dd_pct: 45.1,
        sharpe: 1.22,
        trades: 440,
        wins: 190,
        losses: 250,
        win_rate: 0.4318,
        net_pnl: 45123.45,
        profit_factor: 1.5,
        total_fees: 2100,
        sessions: 1003,
        traded_sessions: 440,
        start_date: "2023-01-03",
        end_date: "2026-12-31",
      },
      equity_curve: [
        { date: "2023-01-03", equity: 5000, pnl: 0 },
        { date: "2026-12-31", equity: 50123.45, pnl: 200 },
      ],
      trades: [],
    });
    assert.equal(saved.id, "v7210-test");
    const patched = patchQuantLabRun(WID, "v7210-test", { pinned: true, notes: "verified" });
    assert.equal(patched.pinned, true);
    const detail = getQuantLabRun(WID, "v7210-test");
    assert.equal(detail.notes, "verified");
    assert.equal(deleteQuantLabRun(WID, "v7210-test").deleted, true);
  } finally {
    if (prevData === undefined) delete process.env.FLOWPLAN_DATA_DIR;
    else process.env.FLOWPLAN_DATA_DIR = prevData;
    if (prevDs === undefined) delete process.env.QUANT_LAB_DATA_DIR;
    else process.env.QUANT_LAB_DATA_DIR = prevDs;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("quant-lab paper loopback proxy strips csrf, caps batch curves, enforces login allowlist, and falls back Origin", async () => {
  const seenOrigins: string[] = [];
  const seenMonitorUrls: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/v1/overview") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          paper_only: true,
          generated_at: "2027-01-02T11:00:00Z",
          global: { strategy_count: 14, running_count: 14, positions_strategies_count: 0, error_count: 0, today_fills_total: 0, total_fills_all: 0 },
          strategies: [{ id: "V7832" }],
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v1/strategy") {
      const sid = url.searchParams.get("strategy") || "";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          paper_only: true,
          strategy_id: sid,
          financial: { account_initial_cash: 5000, equity: 5120, cumulative_pnl: 120, cumulative_return_pct: 2.4, daily_pnl: 120 },
          performance: { max_drawdown_pct: 0, win_days: 1, loss_days: 0, flat_days: 0, total_fees: 3.51, total_fills: 4, sessions_count: 1 },
          equity_curve: [{ date_ny: "2027-01-04", initial_cash: 5000, equity: 5120, daily_pnl: 120, cumulative_pnl: 120, return_pct: 2.4, drawdown_pct: 0, fills_count: 4 }],
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v1/monitor") {
      seenMonitorUrls.push(url.pathname + url.search);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ at: 1798880000, window: url.searchParams.get("window"), summary: { total: 42 }, trend: [], breakdown: [], requests: [], page: 1, pages: 1, retention_days: 7, runtime: { state: "running" }, session: {}, labels: {} }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/v1/login") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          paper_only: true,
          mode: "server",
          csrf: "top-secret-csrf-token-xyz",
          snapshot: { saved: true, enabled: true },
          vnc_url: "/vnc/vnc.html",
          global: { strategy_count: 14 },
        }),
      );
      return;
    }
    if (req.method === "POST" && url.pathname === "/login/check") {
      const origin = String(req.headers.origin || "");
      seenOrigins.push(origin);
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        if (origin === "https://public.example:1126") {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "forbidden origin" }));
          return;
        }
        assert.equal(body, "csrf=top-secret-csrf-token-xyz");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, snapshot: { message: "checked" } }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const prevUrl = process.env.SCHWAB_PAPER_URL;
  const prevPub = process.env.SCHWAB_PAPER_PUBLIC_URL;
  process.env.SCHWAB_PAPER_URL = `http://127.0.0.1:${port}`;
  process.env.SCHWAB_PAPER_PUBLIC_URL = "https://public.example:1126";

  try {
    const ov = await getPaperOverview();
    assert.equal(ov.strategies.length, 1);

    const detail = await getPaperStrategy("v7832");
    assert.equal(detail.strategy_id, "V7832");
    await assert.rejects(() => getPaperStrategy("../bad"), /无效的模拟盘策略编号/);

    const batch = await getPaperCurvesBatch("v7832,V7218,V7832,V7210,V7116,V7115,V921,V2482");
    assert.equal(batch.curves.length, 6);
    assert.deepEqual(
      batch.curves.map((c) => c.id),
      ["V7832", "V7218", "V7210", "V7116", "V7115", "V921"],
    );

    const mon = await getPaperMonitor({ window: "24h", outcome: "failed", page: "2" });
    assert.equal(mon.summary.total, 42);
    assert.equal(seenMonitorUrls[0], "/api/v1/monitor?window=24h&outcome=failed&page=2");

    const login = await getPaperLogin();
    assert.equal(login.can_trigger, true);
    assert.equal(login.public_login_url, "https://public.example:1126/login");
    assert.equal(login.public_vnc_url, "https://public.example:1126/vnc/vnc.html");
    assert.equal(JSON.stringify(login).includes("top-secret-csrf-token-xyz"), false);

    // Lightweight login rejects non-allowlisted actions
    await assert.rejects(() => triggerPaperLoginAction("save"), /轻量登录模式仅支持触发/);
    await assert.rejects(() => triggerPaperLoginAction("delete"), /轻量登录模式仅支持触发/);

    // Allowlisted action fetches csrf server-side & retries with loopback origin if public origin gets 403
    const act = await triggerPaperLoginAction("check");
    assert.equal(act.ok, true);
    assert.equal(act.action, "check");
    assert.deepEqual(seenOrigins, ["https://public.example:1126", `http://127.0.0.1:${port}`]);
  } finally {
    if (prevUrl === undefined) delete process.env.SCHWAB_PAPER_URL;
    else process.env.SCHWAB_PAPER_URL = prevUrl;
    if (prevPub === undefined) delete process.env.SCHWAB_PAPER_PUBLIC_URL;
    else process.env.SCHWAB_PAPER_PUBLIC_URL = prevPub;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
