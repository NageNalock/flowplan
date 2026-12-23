import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatFunnelStepDetail,
  formatPutGateLabel,
  isPutDisabledByWeight,
  parseSchwabHash,
  schwabHashUrl,
} from "../lib/schwab-shared";

test("parseSchwabHash & schwabHashUrl round-trip standalone #schwab routes", () => {
  assert.deepEqual(parseSchwabHash("#schwab"), {});
  assert.deepEqual(parseSchwabHash("schwab"), {});
  assert.deepEqual(parseSchwabHash("#schwab?tab=orders"), { tab: "orders" });
  assert.deepEqual(parseSchwabHash("#schwab?tab=reviews"), { tab: "reviews" });
  assert.deepEqual(parseSchwabHash("#schwab?tab=system"), { tab: "system" });
  assert.deepEqual(parseSchwabHash("#schwab?tab=events"), { tab: "system" });
  assert.deepEqual(parseSchwabHash("#schwab?tab=unknown"), {});
  assert.equal(parseSchwabHash("#ic"), null);
  assert.equal(parseSchwabHash("#schwabx"), null);

  assert.equal(schwabHashUrl(), "schwab");
  assert.equal(schwabHashUrl({ tab: "desk" }), "schwab");
  assert.equal(schwabHashUrl({ tab: "orders" }), "schwab?tab=orders");
  assert.equal(schwabHashUrl({ tab: "reviews" }), "schwab?tab=reviews");
  assert.equal(schwabHashUrl({ tab: "system" }), "schwab?tab=system");
});

test("Put weight gate labels clearly distinguish disabled (<10) vs active (>=10)", () => {
  assert.equal(isPutDisabledByWeight({ or_locked: false, weight_step: 5 }), false);
  assert.equal(isPutDisabledByWeight({ or_locked: true, weight_step: 5 }), true);
  assert.equal(isPutDisabledByWeight({ or_locked: true, weight_step: 10 }), false);

  assert.equal(formatPutGateLabel({ or_locked: false, weight_step: null, put_weight_pct: null }), "待锁定");
  assert.equal(formatPutGateLabel({ or_locked: true, weight_step: 5, put_weight_pct: 75 }), "Put 已停用 (档位 5 < 10)");
  assert.equal(formatPutGateLabel({ or_locked: true, weight_step: 15, put_weight_pct: 75 }), "75% (档位 15/20)");
  assert.equal(formatPutGateLabel({ or_locked: true, weight_step: 20, put_weight_pct: 100 }), "100% (档位 20/20)");

  assert.equal(
    formatFunnelStepDetail(
      { id: "opening_range", label: "09:30–10:00 开盘区间", status: "pass", detail: "OR [726.94, 731.57] · VWAP 729.81 · Put 权重 75%" },
      { or_locked: true, weight_step: 5 },
    ),
    "OR [726.94, 731.57] · VWAP 729.81 · Put 已停用 (档位 5 < 10)",
  );
  assert.equal(
    formatFunnelStepDetail(
      { id: "sizing", label: "V7218 全比例仓位 + 1张保底", status: "pass", detail: "基础预算 $276 · Put $207 · 保底上限 $530" },
      { or_locked: true, weight_step: 5 },
    ),
    "基础预算 $276 · Put 已停用 (档位 5 < 10) · 保底上限 $530",
  );
  assert.equal(
    formatFunnelStepDetail(
      { id: "opening_range", label: "09:30–10:00 开盘区间", status: "pass", detail: "OR [726.94, 731.57] · VWAP 729.81 · Put 权重 75%" },
      { or_locked: true, weight_step: 15 },
    ),
    "OR [726.94, 731.57] · VWAP 729.81 · Put 权重 75%",
  );
});
