import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseQuantLabHash, quantLabHashUrl } from "../lib/quant-lab-shared";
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

test("quant-lab hash parser and serializer", () => {
  assert.deepEqual(parseQuantLabHash("quant-lab"), {});
  assert.deepEqual(parseQuantLabHash("#quant-lab?tab=datasets"), { tab: "datasets" });
  assert.deepEqual(parseQuantLabHash("quant-lab?tab=backtests&run=v7210-4yr"), { tab: "backtests", run: "v7210-4yr" });
  assert.equal(parseQuantLabHash("quant-labx"), null);
  assert.equal(parseQuantLabHash("schwab"), null);
  assert.equal(quantLabHashUrl({}), "quant-lab");
  assert.equal(quantLabHashUrl({ tab: "config" }), "quant-lab?tab=config");
  assert.equal(quantLabHashUrl({ tab: "backtests", run: "r1" }), "quant-lab?tab=backtests&run=r1");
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
