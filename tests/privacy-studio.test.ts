import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PRIVATE_CAPABILITIES } from "../lib/privacy-capabilities";
import { loraCompatibleWithArch } from "../components/studio/studio-types";

test("Inspiration Studio is registered as an owner-only private capability", () => {
  const studio = PRIVATE_CAPABILITIES.find((c) => c.id === "studio");
  assert.ok(studio, "studio capability missing");
  assert.equal(studio.label, "灵感画室");
  assert.equal(studio.icon, "studio");
});

test("Service Worker explicitly bypasses /api/privacy/ routes so private images never touch Cache Storage", () => {
  const sw = readFileSync("public/sw.js", "utf8");
  assert.match(sw, /url\.pathname\.startsWith\(["']\/api\/privacy\/["']\)\)\s*return null;/);
});

test("Inspiration Studio frontend contains zero localStorage/sessionStorage/IndexedDB persistence", () => {
  const files = [
    "components/studio/studio-types.ts",
    "components/studio/studio-canvas.tsx",
    "components/studio/studio-batch.tsx",
    "components/studio/studio-gallery.tsx",
    "components/studio/studio-models.tsx",
    "components/studio/studio-quota-popover.tsx",
    "components/studio/inspiration-studio-overlay.tsx",
  ];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /\blocalStorage\b/, `${f} must not use localStorage`);
    assert.doesNotMatch(src, /\bsessionStorage\b/, `${f} must not use sessionStorage`);
    assert.doesNotMatch(src, /\bindexedDB\b/, `${f} must not use indexedDB`);
    assert.doesNotMatch(src, /<img[^>]+src=["']\/api\/privacy/, `${f} must render private media via in-memory Blob URLs only`);
  }
});

test("LoRA architecture compatibility guard prevents cross-architecture mismatches", () => {
  assert.equal(loraCompatibleWithArch("qwen21", "qwen21"), true);
  assert.equal(loraCompatibleWithArch("sdxl", "qwen21"), false);
  assert.equal(loraCompatibleWithArch("sdxl", "sdxl"), true);
  assert.equal(loraCompatibleWithArch("flux", "flux_kontext"), true);
  assert.equal(loraCompatibleWithArch("flux", "chroma"), true);
  assert.equal(loraCompatibleWithArch("qwen21", "sdxl"), false);
});
