"use client";
// Unified single-owner Settings & Control Center.
// One flat sidebar with 9 sections — no "Personal vs Instance Admin" split
// and no Beginner/Normal/Expert level gate.
import { useCallback, useEffect, useRef } from "react";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { type GroupMeta, type Text } from "@/lib/settings-sections";
import { useT } from "./i18n";
import { SettingsDetail, useSettingsRoute } from "./settings/shell";
import { groupsOf, sectionDefs, type SectionDef } from "./settings/registry";
import { UserSettingsProvider, type UserSettingsProps } from "./settings/user-context";
import { AdminProvider, useAdmin } from "./settings/admin-context";
import { userTiles } from "./settings/user/tiles";
import { SettingsNav } from "./settings/nav";
import { SettingsStart } from "./settings/start";

const ALL_SECTIONS = sectionDefs("settings");
const ALL_GROUPS = groupsOf("settings");
const ADMIN_ONLY_SECTIONS = new Set(["storage", "mail"]);
const ADMIN_REFRESH_SECTIONS = new Set(["ai", "mail", "data"]);

export default function Settings(props: UserSettingsProps) {
  const admin = !!props.boot.user.isAdmin;
  return (
    <UserSettingsProvider {...props}>
      {admin ? (
        <AdminProvider mutate={props.mutate} onError={props.onError}>
          <SettingsScreen {...props} />
        </AdminProvider>
      ) : (
        <SettingsScreen {...props} />
      )}
    </UserSettingsProvider>
  );
}

function AdminRefresh() {
  const t = useT();
  const { data, load } = useAdmin();
  return (
    <button
      type="button"
      className="button compact settings-refresh"
      aria-label={t("Aktualisieren", "Refresh")}
      title={t("Aktualisieren", "Refresh")}
      onClick={() => {
        if (data) void load();
      }}
    >
      <ArrowCounterClockwise size={16} aria-hidden="true" />
    </button>
  );
}

function SettingsScreen(props: UserSettingsProps) {
  const { boot } = props;
  const t = useT();
  const tx = useCallback((text: Text) => t(text.de, text.en), [t]);
  const admin = !!boot.user.isAdmin;
  const route = useSettingsRoute();
  const sections = admin ? ALL_SECTIONS : ALL_SECTIONS.filter((s) => !ADMIN_ONLY_SECTIONS.has(s.id));
  const found: SectionDef | null = route.section ? sections.find((s) => s.id === route.section) || null : null;
  const onHome = !found;
  const summaries = userTiles(boot, props.theme, t);
  const summaryOf = useCallback((s: SectionDef) => summaries[s.id], [summaries]);
  const groupName = (g: GroupMeta) => tx(g.title);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!route.anchor) root.current?.scrollIntoView({ block: "start" });
  }, [route.section, route.anchor]);
  const group = found ? ALL_GROUPS.find((g) => g.id === found.group) : undefined;
  const crumb = group ? groupName(group) : "";
  return (
    <div ref={root} className="utility-content settings-shell settings-page sv" data-area="settings">
      <div className="sv-layout" data-home={onHome ? "true" : "false"}>
        <SettingsNav
          sections={sections}
          searchable={sections}
          groups={ALL_GROUPS}
          groupName={groupName}
          current={found}
          home={onHome}
          summaryOf={summaryOf}
          tx={tx}
          searchOn={!onHome}
        />
        <div className="sv-main">
          {found ? (
            <SettingsDetail
              key={found.id}
              area="settings"
              title={t("Einstellungen", "Settings")}
              groupName={crumb}
              section={found}
              anchor={route.anchor}
              describePlace={props.describePlace}
              detailActions={admin && ADMIN_REFRESH_SECTIONS.has(found.id) ? <AdminRefresh /> : undefined}
            />
          ) : (
            <SettingsStart
              boot={boot}
              theme={props.theme}
              sections={sections}
              groups={ALL_GROUPS}
              summaryOf={summaryOf}
              tx={tx}
            />
          )}
        </div>
      </div>
    </div>
  );
}
