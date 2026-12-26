import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAtomicBlocks,
  buildCompressionSteps,
  createSampleResume,
  DEFAULT_STYLE,
  parseResumeMarkdown,
} from "../lib/resume-studio-core";
import { PRIVATE_CAPABILITIES } from "../lib/privacy-capabilities";
import { issuePrivacyToken, validatePrivacyToken, verifyPrivacyAccess } from "../lib/privacy-auth";
import type { Identity } from "../lib/types";

test("parseResumeMarkdown supports mixed paragraphs, bullets, bold, code, and safe links", () => {
  const input = [
    "核心负责分布式数据库架构设计与落地。",
    "- 保障集群 **99.995% 可用性** 与 `Raft` 一致性。",
    "  - 子要点详见 [项目文档](https://example.com/doc) 与 [非法协议](javascript:alert(1))。",
  ].join("\n");

  const blocks = parseResumeMarkdown(input);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].type, "paragraph");
  assert.equal(blocks[1].type, "bullet");
  assert.equal(blocks[1].level, 0);
  assert.deepEqual(
    blocks[1].tokens.map((t) => t.type),
    ["text", "bold", "text", "code", "text"],
  );
  assert.equal(blocks[2].type, "bullet");
  assert.equal(blocks[2].level, 1);
  assert.equal(
    blocks[2].tokens.some((t) => t.type === "link" && t.url === "https://example.com/doc"),
    true,
  );
  // Unsafe javascript: protocol must degrade to plain text
  assert.equal(
    blocks[2].tokens.some((t) => t.type === "link" && t.url.includes("javascript")),
    false,
  );
});

test("buildAtomicBlocks omits hidden sections/items and bundles section titles with first entry", () => {
  const doc = createSampleResume();
  doc.sections[0].visible = false; // hide 教育经历
  const blocks = buildAtomicBlocks(doc);
  assert.equal(blocks[0].kind, "header");
  assert.equal(
    blocks.some((b) => b.sectionId === doc.sections[0].id),
    false,
  );
  assert.equal(blocks[1].kind, "section-timeline-first");
  assert.equal(blocks[1].sectionTitle, "工作经历");
});

test("buildCompressionSteps compresses gaps before margins, lineHeight, and fontSize floor", () => {
  const steps = buildCompressionSteps({ ...DEFAULT_STYLE, fontSize: 14, lineHeight: 1.52 });
  assert.ok(steps.length > 5);
  assert.ok(steps[0].sectionGap < DEFAULT_STYLE.sectionGap);
  assert.equal(steps[0].fontSize, 14);
  const last = steps[steps.length - 1];
  assert.ok(last.fontSize >= 11.5);
  assert.ok(last.lineHeight >= 1.24);
});

test("PRIVATE_CAPABILITIES exposes resume capability with unique ids", () => {
  const ids = PRIVATE_CAPABILITIES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes("resume"));
});

test("verifyPrivacyAccess blocks demo users and API token callers", async () => {
  const validWid = "11111111-1111-4111-8111-111111111111";
  const demoUser = { id: "u1", name: "Demo", email: "d@example.com", demo: true } as unknown as Identity;
  await assert.rejects(
    () => verifyPrivacyAccess(demoUser, { workspaceId: validWid, password: "secret" }),
    /演示账户/,
  );

  const tokenUser = { id: "u2", name: "Bot", email: "b@example.com", apiScope: "write" } as unknown as Identity;
  await assert.rejects(
    () => verifyPrivacyAccess(tokenUser, { workspaceId: validWid, password: "secret" }),
    /API Token/,
  );
});

test("issuePrivacyToken and validatePrivacyToken enforce userId and workspaceId binding", () => {
  const uid = "user-owner-1";
  const wid = "11111111-1111-4111-8111-111111111111";
  const { token } = issuePrivacyToken(uid, wid);
  assert.equal(validatePrivacyToken(token, uid, wid), true);
  assert.equal(validatePrivacyToken(token, "other-user", wid), false);
  assert.equal(validatePrivacyToken(token, uid, "22222222-2222-4222-8222-222222222222"), false);
  assert.equal(validatePrivacyToken(`${token}tampered`, uid, wid), false);
});
