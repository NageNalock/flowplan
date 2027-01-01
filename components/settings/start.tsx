"use client";
// Unified single-owner Settings overview page (#settings).
import { useMemo, useState } from "react";
import { GearSix, MagnifyingGlass } from "@phosphor-icons/react";
import { searchSettings, settingsHash, type GroupMeta, type SettingsSearchResult, type Text } from "@/lib/settings-sections";
import type { ThemeChoice } from "@/lib/theme";
import type { Bootstrap } from "@/lib/types";
import { useT } from "../i18n";
import { markOpenedFromHome, Tile, type TileSummary } from "./shell";
import type { SectionDef } from "./registry";

type StartProps = {
  boot: Bootstrap;
  theme: ThemeChoice;
  sections: SectionDef[];
  groups: GroupMeta[];
  summaryOf: (s: SectionDef) => TileSummary | undefined;
  tx: (text: Text) => string;
};

export function SettingsStart({ boot, sections, groups, summaryOf, tx }: StartProps) {
  const t = useT();
  const [query, setQuery] = useState("");
  const results = useMemo(() => (query.trim() ? searchSettings(sections, query, tx) : null), [query, sections, tx]);
  const resultSummary = (r: SettingsSearchResult<SectionDef>): TileSummary | undefined =>
    r.entry ? { line: t(`in ${tx(r.section.title)}`, `in ${tx(r.section.title)}`) } : summaryOf(r.section);
  return (
    <div className="settings-home sv-start">
      <header className="settings-home-head">
        <span className="settings-head-icon" aria-hidden>
          <GearSix size={26} />
        </span>
        <div>
          <h1>{t("Einstellungen", "Settings")}</h1>
          <p>{`${boot.user.name} · ${boot.workspace.name}`}</p>
        </div>
      </header>
      <div className="settings-search sv-start-search" role="search">
        <MagnifyingGlass size={17} aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("Einstellung suchen …", "Search settings …")}
          aria-label={t("Einstellung suchen", "Search settings")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results?.[0]) {
              markOpenedFromHome();
              location.hash = settingsHash({ area: "settings", section: results[0].section.id, anchor: results[0].anchor });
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
              <li key={`${r.section.id}-${i}`}>
                <Tile section={r.section} summary={resultSummary(r)} title={r.entry ? tx(r.entry.title) : tx(r.section.title)} anchor={r.anchor} />
              </li>
            ))}
          </ul>
        </section>
      ) : (
        groups.map((g) => {
          const items = sections.filter((s) => s.group === g.id);
          if (!items.length) return null;
          return (
            <section key={g.id} className="sv-start-block" aria-labelledby={`settings-group-${g.id}`}>
              <h2 id={`settings-group-${g.id}`}>{tx(g.title)}</h2>
              <ul className="settings-tiles">
                {items.map((s) => (
                  <li key={s.id}>
                    <Tile section={s} summary={summaryOf(s)} title={tx(s.title)} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
