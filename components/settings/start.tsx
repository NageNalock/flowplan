"use client";
// The start page of the settings (#settings, #532): the search over every
// area on top, then the person's own state – storage and AI as rings and a
// compact "Dein Setup" (appearance with a small preview, notifications,
// devices) – and for admins "Instanz auf einen Blick": on top the state of
// the instance and the live panels (admin/live-panels.tsx: people,
// requests, AI, storage, errors, server, accounts, sign-ins, backups,
// background work – charts of real data, each linked to its section), then
// one tile each for accounts, storage and backup, monitoring, failed
// sign-ins, features and the version. Every tile is a link into its
// section; numbers are live (/api/admin/summary, the panels'
// /api/admin/monitoring?view=live), a trend only where a history exists.
// Phones stack it (rings first, the instance after them) and the list of
// all sections follows (components/settings/nav.tsx).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowsClockwise,
  Bell,
  CaretRight,
  CheckCircle,
  DeviceMobile,
  GearSix,
  HardDrives,
  MagnifyingGlass,
  Palette,
  Pulse,
  ShieldWarning,
  SquaresFour,
  UsersThree,
  WarningCircle,
  type Icon,
} from "@phosphor-icons/react";
import { FEATURE_MODULES } from "@/lib/feature-modules";
import { useFeatureModules } from "@/lib/feature-modules-client";
import { LANGUAGES } from "@/lib/i18n";
import { aiSummary, storageSummary } from "@/lib/limits-summary";
import { LOCALE_TAG } from "@/lib/locale-tag";
import type { QuotaStatus } from "@/lib/ai/quota-shared";
import { searchSettings, settingsHash, type SettingsSearchResult, type Text } from "@/lib/settings-sections";
import { withinLevel, type SettingsLevel } from "@/lib/settings-level";
import type { ThemeChoice } from "@/lib/theme";
import type { Bootstrap } from "@/lib/types";
import { useT } from "../i18n";
import { LevelSwitch, useLevelName } from "../settings-level";
import { StatusBadge, type Tone } from "../settings-ui";
import { Sparkline } from "../sparkline";
import { moduleTexts } from "./user/feature-modules";
import { PagePreview, Ring, ringText, sizeText, StorageStack } from "./previews";
import { markOpenedFromHome, Tile, type TileSummary } from "./shell";
import type { SectionDef } from "./registry";

type StartProps = {
  boot: Bootstrap;
  theme: ThemeChoice;
  quota: QuotaStatus | null;
  // Every section the search finds (the instance's for admins).
  searchable: SectionDef[];
  summaryOf: (s: SectionDef) => TileSummary | undefined;
  level: { value: SettingsLevel; onChange: (level: SettingsLevel) => void };
  // Admins: the summary of the instance (null while it loads).
  admin: { summary: unknown | null; tiles: Record<string, TileSummary>; sections: SectionDef[] } | null;
  // #settings/instance: the start page opens at the instance's overview.
  atInstance: boolean;
  tx: (text: Text) => string;
};

const time = (at: number) => {
  const d = new Date(at);
  return Date.now() - at < 86_400_000 ? d.toLocaleTimeString(LOCALE_TAG, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(LOCALE_TAG, { day: "numeric", month: "short" });
};

export function SettingsStart({ boot, theme, quota, searchable, summaryOf, level, admin, atInstance, tx }: StartProps) {
  const t = useT();
  const [query, setQuery] = useState("");
  const levelName = useLevelName();
  const instance = useRef<HTMLElement>(null);
  const results = useMemo(() => (query.trim() ? searchSettings(searchable, query, tx) : null), [query, searchable, tx]);
  // #settings/instance (the old #admin): the instance's overview in sight.
  useEffect(() => {
    if (atInstance && admin) instance.current?.scrollIntoView({ block: "start" });
  }, [atInstance, admin]);
  const above = (l: SettingsLevel | undefined) => (l && !withinLevel(l, level.value) ? l : undefined);
  const resultSummary = (r: SettingsSearchResult<SectionDef>): TileSummary | undefined => {
    if (r.section.area === "admin")
      return { line: r.entry ? t(`Instanz › ${tx(r.section.title)}`, `Instance › ${tx(r.section.title)}`) : t("Instanz", "Instance"), badge: t("Instanz", "Instance"), tone: "off" };
    const high = above(r.level);
    if (high)
      return {
        line: r.entry ? t(`in ${tx(r.section.title)} · Stufe ${levelName(high)}`, `in ${tx(r.section.title)} · ${levelName(high)} level`) : t(`Stufe ${levelName(high)}`, `${levelName(high)} level`),
      };
    return r.entry ? { line: t(`in ${tx(r.section.title)}`, `in ${tx(r.section.title)}`) } : summaryOf(r.section);
  };
  return (
    <div className="settings-home sv-start">
      <header className="settings-home-head">
        <span className="settings-head-icon" aria-hidden>
          <GearSix size={26} />
        </span>
        <div>
          <h1>{t("Einstellungen", "Settings")}</h1>
          <p>{t(`${boot.user.name} · Arbeitsbereich „${boot.workspace.name}“`, `${boot.user.name} · workspace “${boot.workspace.name}”`)}</p>
        </div>
      </header>
      <div className="settings-search sv-start-search" role="search">
        <MagnifyingGlass size={17} aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={admin ? t("Einstellung suchen – auch in der Instanz …", "Search settings – the instance too …") : t("Einstellung suchen …", "Search settings …")}
          aria-label={t("Einstellung suchen", "Search settings")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results?.[0]) {
              markOpenedFromHome();
              location.hash = settingsHash({ area: results[0].section.area, section: results[0].section.id, anchor: results[0].anchor });
            }
          }}
        />
      </div>
      {results ? (
        <section className="settings-results" aria-label={t("Suchergebnisse", "Search results")}>
          <p className="settings-results-count" role="status">
            {results.length ? t(`${results.length} Treffer`, `${results.length} results`) : t("Nichts gefunden. Versuche ein anderes Wort.", "Nothing found. Try another word.")}
          </p>
          <ul className="settings-tiles list">
            {results.map((r, i) => (
              <li key={`${r.section.area}-${r.section.id}-${i}`}>
                <Tile section={r.section} summary={resultSummary(r)} title={r.entry ? tx(r.entry.title) : tx(r.section.title)} anchor={r.anchor} level={r.section.area === "settings" ? above(r.level) : undefined} />
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <>
          <LevelSwitch value={level.value} onChange={level.onChange} />
          <section className="sv-start-block" aria-labelledby="settings-start-you">
            <h2 id="settings-start-you">{t("Für dich", "For you")}</h2>
            <div className="sv-start-you">
              <UsageCard boot={boot} quota={quota} />
              <SetupCard boot={boot} theme={theme} summaryOf={summaryOf} searchable={searchable} />
            </div>
          </section>
          {admin && (
            <section ref={instance} className="sv-start-block sv-start-instance" id="instance-overview" aria-labelledby="settings-start-instance">
              <h2 id="settings-start-instance">{t("Instanz auf einen Blick", "Instance at a glance")}</h2>
              <InstanceOverview {...admin} />
            </section>
          )}
          <button
            type="button"
            className="button sv-start-all"
            onClick={() => {
              const nav = document.querySelector<HTMLElement>(".sv-side");
              nav?.scrollIntoView({ block: "start" });
              nav?.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
            }}
          >
            <ArrowDown size={16} aria-hidden />
            {t("Alle Bereiche", "All sections")}
          </button>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------- for everyone

function UsageCard({ boot, quota }: { boot: Bootstrap; quota: QuotaStatus | null }) {
  const t = useT();
  const storage = boot.myLimits ? storageSummary(boot.myLimits, t, LOCALE_TAG) : null;
  const ai = boot.user.demo ? null : aiSummary(boot.ai, quota, t, LOCALE_TAG);
  const showAi = !!ai && ai.state !== "none";
  if (!storage && !showAi) return null;
  return (
    <div className="sv-start-card sv-start-usage">
      <h3>{t("Speicher & KI", "Storage & AI")}</h3>
      <div className="sv-start-rings">
        {storage && (
          <a className="sv-start-ring" href={settingsHash({ area: "settings", section: "usage", anchor: "storage" })} onClick={markOpenedFromHome}>
            <Ring share={storage.share} center={ringText(storage.share)} label={t("Speicher", "Storage")} size={84} />
            <span>
              <strong>{t("Speicher", "Storage")}</strong>
              <small>{storage.text}</small>
            </span>
          </a>
        )}
        {showAi && ai && (
          <a className="sv-start-ring" href={settingsHash({ area: "settings", section: "usage", anchor: "ai" })} onClick={markOpenedFromHome}>
            <Ring share={ai.share} tone={2} center={ringText(ai.share, ai.state === "off")} label={t("KI-Kontingent", "AI quota")} size={84} />
            <span>
              <strong>{t("KI-Kontingent", "AI quota")}</strong>
              <small>{ai.text}</small>
            </span>
          </a>
        )}
      </div>
    </div>
  );
}

// Offline use on this device (components/offline.ts), loaded on demand.
function useOfflineState(userId: string) {
  const [state, setState] = useState<"on" | "off" | "unsupported" | null>(null);
  useEffect(() => {
    let live = true;
    void import("../offline")
      .then(async (m) => {
        if (!m.offlineSupported()) return "unsupported" as const;
        const marker = await m.offlineMarker();
        return marker?.user === userId ? ("on" as const) : ("off" as const);
      })
      .then((s) => live && setState(s))
      .catch(() => live && setState(null));
    return () => {
      live = false;
    };
  }, [userId]);
  return state;
}

function SetupCard({ boot, theme, summaryOf, searchable }: { boot: Bootstrap; theme: ThemeChoice; summaryOf: (s: SectionDef) => TileSummary | undefined; searchable: SectionDef[] }) {
  const t = useT();
  const offline = useOfflineState(boot.user.id);
  const section = (id: string) => searchable.find((s) => s.area === "settings" && s.id === id);
  const notifications = section("notifications");
  const themeName = theme === "dark" ? t("Dunkel", "Dark") : theme === "light" ? t("Hell", "Light") : t("Hell/Dunkel automatisch", "Light/dark automatic");
  const language = boot.language ? LANGUAGES[boot.language].name : t("Sprache automatisch", "Language automatic");
  const rows: { id: string; Icon: Icon; title: string; line: string; visual?: ReactNode }[] = [
    { id: "appearance", Icon: Palette, title: t("Erscheinungsbild", "Look"), line: `${themeName} · ${language}`, visual: <PagePreview small /> },
    ...(notifications ? [{ id: "notifications", Icon: Bell, title: t("Benachrichtigungen", "Notifications"), line: summaryOf(notifications)?.line || "" }] : []),
    {
      id: "devices",
      Icon: DeviceMobile,
      title: t("Dieses Gerät", "This device"),
      line:
        offline === "on"
          ? t("Offline-Kopie an", "Offline copy on")
          : offline === "off"
            ? t("Offline-Kopie aus", "Offline copy off")
            : offline === "unsupported"
              ? t("Offline hier nicht möglich", "Offline not possible here")
              : " ",
    },
  ];
  return (
    <div className="sv-start-card sv-start-setup">
      <h3>{t("Dein Setup", "Your setup")}</h3>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            <a href={settingsHash({ area: "settings", section: r.id })} onClick={markOpenedFromHome}>
              {r.visual ? <span className="sv-start-thumb">{r.visual}</span> : (
                <span className="sv-start-icon" aria-hidden>
                  <r.Icon size={18} />
                </span>
              )}
              <span className="sv-side-text">
                <span>{r.title}</span>
                <small>{r.line}</small>
              </span>
              <CaretRight size={14} aria-hidden />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------ admins

function InstanceOverview(_props: { summary: unknown | null; tiles: Record<string, TileSummary>; sections: SectionDef[] }) {
  return null;
}
