// Settings → About & diagnostics (lib/about.ts): fork repository defaults,
// FLOWPLAN_SOURCE_URL override, release channel, and settings search entry.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DESKTOP_RELEASES_URL,
  DESKTOP_REPO_URL,
  GITHUB_URL,
  UPSTREAM_URL,
  aboutInfo,
  hideSponsorInPage,
  nativeAppAgent,
  releaseChannel,
  sourceUrl,
  sponsorVisible,
} from "../lib/about";
import { SETTINGS_SECTIONS, findSection, matchesQuery } from "../lib/settings-sections";

const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const DESKTOP = `${BROWSER} FlowplanDesktop/1.2.0 Electron/38.0.0`;
const IOS_APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 FlowplanMobile/1.3.0";
const ANDROID_APP = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36 FlowplanMobile/1.3.0";

test("fork repository links point to NageNalock repos with upstream attribution", () => {
  assert.equal(GITHUB_URL, "https://github.com/NageNalock/flowplan");
  assert.equal(DESKTOP_REPO_URL, "https://github.com/NageNalock/flowplan-desktop");
  assert.equal(DESKTOP_RELEASES_URL, "https://github.com/NageNalock/flowplan-desktop/releases");
  assert.equal(UPSTREAM_URL, "https://github.com/yannicschuller/flowplan");
});

test("sponsor visibility helpers remain well-behaved", () => {
  assert.equal(sponsorVisible({}, BROWSER), true);
  assert.equal(sponsorVisible({}, DESKTOP), true);
  assert.equal(sponsorVisible({}, undefined), true);
  for (const value of ["true", "TRUE", "1", "yes", "on", " true "]) assert.equal(sponsorVisible({ FLOWPLAN_HIDE_SPONSOR: value }, BROWSER), false, value);
  for (const value of ["", "false", "0", "no", "off"]) assert.equal(sponsorVisible({ FLOWPLAN_HIDE_SPONSOR: value }, BROWSER), true, value);
  assert.equal(nativeAppAgent(IOS_APP), true);
  assert.equal(nativeAppAgent(ANDROID_APP), true);
  assert.equal(nativeAppAgent(DESKTOP), false);
  assert.equal(nativeAppAgent(null), false);
  assert.equal(sponsorVisible({}, IOS_APP), false);
  assert.equal(sponsorVisible({}, ANDROID_APP), false);
  assert.equal(aboutInfo(ANDROID_APP, {}).sponsor, false);
  assert.equal(hideSponsorInPage({ FlowplanApp: { platform: "ios", version: "1.3.0" } }), true);
  assert.equal(hideSponsorInPage({}), false);
  assert.equal(hideSponsorInPage(undefined), false);
});

test("the source link: personal fork repository unless FLOWPLAN_SOURCE_URL names another", () => {
  assert.equal(sourceUrl({}), "https://github.com/NageNalock/flowplan");
  assert.equal(aboutInfo(BROWSER, {}).customSource, false);
  const custom = aboutInfo(BROWSER, { FLOWPLAN_SOURCE_URL: " https://git.example.org/team/flowplan-fork/ " });
  assert.equal(custom.sourceUrl, "https://git.example.org/team/flowplan-fork");
  assert.equal(custom.customSource, true);
  assert.equal(custom.commitUrl, "");
  for (const bad of ["javascript:alert(1)", "git@example.org:a/b.git", "ftp://example.org", "https://exa mple.org", "https://example.org/\"onmouseover"])
    assert.equal(sourceUrl({ FLOWPLAN_SOURCE_URL: bad }), GITHUB_URL, bad);
});

test("the release channel of the image", () => {
  assert.equal(releaseChannel("beta"), "beta");
  assert.equal(releaseChannel(" Release "), "release");
  assert.equal(releaseChannel(""), "");
  assert.equal(releaseChannel(undefined), "");
  assert.equal(releaseChannel("nightly"), "");
  assert.equal(aboutInfo(BROWSER, { FLOWPLAN_CHANNEL: "beta" }).channel, "beta");
});

test("settings search finds About & diagnostics", () => {
  const about = findSection("settings", "about");
  assert.ok(about, "settings/about exists");
  assert.equal(about.group, "content");
  const texts = [about.title.de, about.title.en, about.description.de, about.description.en, about.keywords.de, about.keywords.en];
  for (const query of ["Über", "uber", "About", "Version", "Diagnose", "Diagnostics", "Lizenz", "Licence", "Quellcode", "Source", "AGPL", "Fork", "Desktop"])
    assert.ok(matchesQuery(texts, query), query);
  const anchors = (about.entries || []).map((e) => e.anchor);
  for (const anchor of ["version", "licence"]) assert.ok(anchors.includes(anchor), anchor);
  assert.equal(SETTINGS_SECTIONS.filter((s) => s.id === "about").length, 1);
});
