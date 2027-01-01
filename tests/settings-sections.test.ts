// Unified single-owner Settings registry (lib/settings-sections.ts):
// sections, legacy redirects, search and component wiring.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  LEGACY_SECTIONS,
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  findSection,
  matchesQuery,
  parseSettingsHash,
  redirectedSettingsHash,
  settingsHash,
} from "../lib/settings-sections";

test("section ids are unique and belong to a defined group", () => {
  const ids = SETTINGS_SECTIONS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate section id");
  for (const id of ids) assert.match(id, /^[a-z][a-z0-9-]*$/, `${id} is not a plain address`);
  for (const s of SETTINGS_SECTIONS)
    assert.ok(SETTINGS_GROUPS.some((g) => g.id === s.group && g.area === s.area), `${s.area}/${s.id}: unknown group ${s.group}`);
  for (const g of SETTINGS_GROUPS)
    assert.ok(SETTINGS_SECTIONS.some((s) => s.group === g.id && s.area === g.area), `empty group ${g.id}`);
  assert.equal(SETTINGS_SECTIONS.length, 9);
});

test("addresses: landing page, section, anchor and legacy redirects", () => {
  assert.deepEqual(parseSettingsHash("#settings"), { area: "settings", section: null, anchor: null, redirected: false });
  assert.deepEqual(parseSettingsHash("#settings/account"), { area: "settings", section: "account", anchor: null, redirected: false });
  assert.deepEqual(parseSettingsHash("#settings/account/two-factor"), { area: "settings", section: "account", anchor: "two-factor", redirected: false });
  assert.equal(parseSettingsHash("#home"), null);
  assert.equal(parseSettingsHash("#page=abc"), null);
  assert.deepEqual(parseSettingsHash("#settings/nope"), { area: "settings", section: null, anchor: null, redirected: true });
  for (const s of SETTINGS_SECTIONS)
    assert.equal(parseSettingsHash(settingsHash({ area: "settings", section: s.id }))?.section, s.id);
  assert.equal(settingsHash({ area: "settings" }), "#settings");
  assert.equal(settingsHash({ area: "settings", section: "storage", anchor: "backup" }), "#settings/storage/backup");
});

test("legacy #settings/instance/*, #admin/* and old personal hashes redirect cleanly", () => {
  assert.equal(redirectedSettingsHash("#admin"), "#settings");
  assert.equal(redirectedSettingsHash("#settings/instance"), "#settings");
  assert.equal(redirectedSettingsHash("#settings/instance/storage"), "#settings/storage");
  assert.equal(redirectedSettingsHash("#settings/instance/storage/backup"), "#settings/storage/backup");
  assert.equal(redirectedSettingsHash("#settings/instance/mail"), "#settings/mail");
  assert.equal(redirectedSettingsHash("#settings/instance/push"), "#settings/notifications");
  assert.equal(redirectedSettingsHash("#settings/instance/ai/ai-provider"), "#settings/ai/ai-provider");
  assert.equal(redirectedSettingsHash("#settings/instance/export"), "#settings/data");
  assert.equal(redirectedSettingsHash("#settings/security/shared"), "#settings/account/shared");
  assert.equal(redirectedSettingsHash("#settings/api"), "#settings/devices");
  assert.equal(redirectedSettingsHash("#settings/tags"), "#settings/data");
  assert.equal(redirectedSettingsHash("#settings/account"), null);
  assert.equal(redirectedSettingsHash("#home"), null);
  assert.equal(findSection("settings", "instance"), null);
});

test("every legacy section target exists", () => {
  for (const [area, map] of Object.entries(LEGACY_SECTIONS) as ["settings" | "admin", Record<string, string>][])
    for (const [old, now] of Object.entries(map)) {
      assert.ok(findSection("settings", now), `${area}/${old} -> ${now} does not exist`);
    }
});

test("search: every word in any language, accents ignored", () => {
  assert.ok(matchesQuery(["Konto & Sicherheit", "Account & security", "passwort password"], "pass"));
  assert.ok(matchesQuery(["Benachrichtigungen", "Notifications"], "notif"));
  assert.ok(matchesQuery(["Paramètres de sécurité"], "securite"));
  assert.ok(!matchesQuery(["Konto"], "konto passwort"));
  assert.ok(!matchesQuery(["Konto"], "   "));
});

test("every section is wired to a component in registry.tsx", () => {
  const registry = readFileSync("components/settings/registry.tsx", "utf8");
  const block = registry.slice(registry.indexOf("const COMPONENTS"));
  for (const s of SETTINGS_SECTIONS) {
    assert.match(block, new RegExp(`\\b${s.id}:`), `${s.id} has no component`);
  }
});
