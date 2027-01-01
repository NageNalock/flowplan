// Summary lines for the unified single-owner Settings tiles.
import { LANGUAGES } from "@/lib/i18n";
import { kindsFor, notificationDefaults } from "@/lib/notification-kinds";
import type { Bootstrap } from "@/lib/types";
import type { ThemeChoice } from "@/lib/theme";
import type { TileSummary } from "../shell";

type T = (de: string, en: string) => string;

export function userTiles(boot: Bootstrap, theme: ThemeChoice, t: T): Record<string, TileSummary> {
  const prefs = boot.notificationPrefs;
  const custom = prefs
    ? kindsFor(!!boot.user.isAdmin).filter((k) => prefs[k] && (["inbox", "push", "email"] as const).some((c) => prefs[k][c] !== notificationDefaults[k][c])).length
    : 0;
  return {
    account: {
      line: boot.user.email || boot.user.name,
    },
    appearance: {
      line: [
        boot.language ? LANGUAGES[boot.language].name : t("Sprache automatisch", "Language automatic"),
        theme === "dark" ? t("Dunkel", "Dark") : theme === "light" ? t("Hell", "Light") : t("Hell/Dunkel automatisch", "Light/dark automatic"),
        boot.workspace.name,
      ].join(" · "),
    },
    notifications: {
      line: custom
        ? custom === 1
          ? t("1 Art angepasst · Web Push", "1 kind customised · Web Push")
          : t(`${custom} Arten angepasst · Web Push`, `${custom} kinds customised · Web Push`)
        : t("Standard · Web Push", "Defaults · Web Push"),
    },
    ai: {
      line: boot.ai?.enabled ? t("Aktiv", "Active") : t("Aus", "Off"),
    },
    storage: {
      line: t("S3 / COS, Cache, SQLite-Sicherungen", "S3 / COS, cache, SQLite backups"),
    },
    mail: {
      line: t("SMTP-Versand & Pulse-Mail-Alerts", "SMTP delivery & Pulse mail alerts"),
    },
    devices: {
      line: t("API-Tokens, MCP, Offline & Desktop-App", "API tokens, MCP, offline & desktop app"),
    },
    data: {
      line: t("Import, Export, Drucken, Tags, Auto-Links", "Import, export, print, tags, auto-links"),
    },
    about: {
      line: [
        boot.instance?.about?.version ? `NekoDeck ${boot.instance.about.version}` : "NekoDeck",
        boot.instance?.about?.commit ? boot.instance.about.commit.slice(0, 7) : "",
        t("Persönlicher Fork", "Personal fork"),
      ].filter(Boolean).join(" · "),
    },
  };
}
