"use client";
// Flat unified sidebar for the single-owner Control Center settings.
import { useEffect, useMemo, useRef, useState } from "react";
import { CaretRight, MagnifyingGlass, SquaresFour } from "@phosphor-icons/react";
import { searchSettings, settingsHash, type GroupMeta, type Text } from "@/lib/settings-sections";
import { useT } from "../i18n";
import type { TileSummary } from "./shell";
import type { SectionDef } from "./registry";

export function SettingsNav({
  sections,
  searchable,
  groups,
  groupName,
  current,
  home,
  summaryOf,
  tx,
  searchOn,
}: {
  sections: SectionDef[];
  searchable: SectionDef[];
  groups: GroupMeta[];
  groupName: (g: GroupMeta) => string;
  current: SectionDef | null;
  home: boolean;
  summaryOf: (s: SectionDef) => TileSummary | undefined;
  tx: (text: Text) => string;
  searchOn: boolean;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const results = useMemo(() => (searchOn && query.trim() ? searchSettings(searchable, query, tx) : null), [searchOn, query, searchable, tx]);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !nav.current || nav.current.scrollHeight <= nav.current.clientHeight) return;
    const box = nav.current.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < box.top || r.bottom > box.bottom) nav.current.scrollTop += r.top - box.top - box.height / 3;
  }, [current?.id]);
  const shown = groups.filter((g) => sections.some((s) => s.group === g.id));
  return (
    <nav ref={nav} className="sv-side" aria-label={t("Bereiche der Einstellungen", "Settings sections")} data-search={searchOn ? "true" : "false"}>
      {searchOn && (
        <div className="settings-search sv-side-search" role="search">
          <MagnifyingGlass size={16} aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Suchen …", "Search …")} aria-label={t("Einstellung suchen", "Search settings")} />
        </div>
      )}
      {results ? (
        <ul className="sv-side-list">
          {results.length === 0 && <li className="sv-side-empty">{t("Nichts gefunden.", "Nothing found.")}</li>}
          {results.map((r, i) => (
            <li key={`${r.section.id}-${i}`}>
              <a href={settingsHash({ area: "settings", section: r.section.id, anchor: r.anchor })} onClick={() => setQuery("")}>
                <r.section.Icon size={17} aria-hidden />
                <span className="sv-side-text">
                  <span>{r.entry ? tx(r.entry.title) : tx(r.section.title)}</span>
                  <small className="sv-side-place">{r.entry ? tx(r.section.title) : tx(r.section.description)}</small>
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <ul className="sv-side-list sv-side-home">
            <li>
              <a href={settingsHash({ area: "settings" })} aria-current={home ? "page" : undefined}>
                <SquaresFour size={17} aria-hidden />
                <span className="sv-side-text">
                  <span>{t("Übersicht", "Overview")}</span>
                </span>
              </a>
            </li>
          </ul>
          {shown.map((g) => {
            const items = sections.filter((s) => s.group === g.id);
            return (
              <div key={g.id} className="sv-side-group" data-area="settings" data-open="true">
                <h3 id={`settings-nav-${g.id}`} className="sv-side-heading">
                  <span>{groupName(g)}</span>
                </h3>
                <ul id={`settings-nav-list-${g.id}`} className="sv-side-list" aria-labelledby={`settings-nav-${g.id}`}>
                  {items.map((s) => {
                    const summary = summaryOf(s);
                    return (
                      <li key={s.id}>
                        <a href={settingsHash({ area: "settings", section: s.id })} data-section={s.id} data-area="settings" aria-current={current && current.id === s.id ? "page" : undefined}>
                          <s.Icon size={17} aria-hidden />
                          <span className="sv-side-text">
                            <span>{tx(s.title)}</span>
                            <small>{summary?.line || tx(s.description)}</small>
                          </span>
                          <CaretRight size={14} className="sv-side-caret" aria-hidden />
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </>
      )}
    </nav>
  );
}
