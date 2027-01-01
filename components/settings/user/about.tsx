"use client";
// Settings → About & diagnostics: running build, diagnostics copy, personal
// fork repositories (server + desktop client) and AGPL-3.0 upstream notice.
import type { ReactNode } from "react";
import { ArrowSquareOut } from "@phosphor-icons/react";
import { DESKTOP_RELEASES_URL, DESKTOP_REPO_URL, GITHUB_URL, LICENSE_URL, UPSTREAM_URL } from "@/lib/about";
import { LOCALE_TAG } from "@/lib/locale-tag";
import { useT } from "../../i18n";
import { SettingGroup, SettingRow, StatusBadge } from "../../settings-ui";
import { useUserSettings } from "../user-context";
import { DiagnosticsCopy } from "../diagnostics-copy";

function External({ href, children, label }: { href: string; children: ReactNode; label?: string }) {
  const t = useT();
  return (
    <a className="about-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={label ? `${label} (${t("öffnet in neuem Tab", "opens in a new tab")})` : undefined}>
      <span>{children}</span>
      <ArrowSquareOut size={14} aria-hidden />
    </a>
  );
}

// "https://github.com/a/b" → "github.com/a/b"
const shortUrl = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export default function AboutSection() {
  const t = useT();
  const { boot } = useUserSettings();
  const about = boot.instance?.about;
  const source = about?.sourceUrl || GITHUB_URL;
  const channel = about?.channel === "beta" ? t("Beta", "Beta") : about?.channel === "release" ? t("Release", "Release") : "";
  return (
    <>
      <SettingGroup id="version" title={t("Version & Diagnose", "Version & diagnostics")}>
        <SettingRow
          label={t("Laufende Version", "Running version")}
          description={about?.builtAt ? t(`Gebaut am ${new Date(about.builtAt).toLocaleString(LOCALE_TAG)}`, `Built on ${new Date(about.builtAt).toLocaleString(LOCALE_TAG)}`) : undefined}
        >
          <span className="about-version">
            <strong>{about?.version ? `NekoDeck ${about.version}` : t("Version unbekannt", "Version unknown")}</strong>
            {channel && (
              <StatusBadge tone={about?.channel === "beta" ? "warn" : "ok"} title={about?.channel === "beta" ? t("Vorabversion", "Pre-release") : t("Veröffentlichte Version", "Published release")}>
                {channel}
              </StatusBadge>
            )}
            {about?.commit &&
              (about.commitUrl ? (
                <a href={about.commitUrl} target="_blank" rel="noopener noreferrer" title={t(`Commit ${about.commit} auf GitHub ansehen`, `View commit ${about.commit} on GitHub`)}>
                  <code>{about.commit.slice(0, 7)}</code>
                </a>
              ) : (
                <code title={t(`Commit ${about.commit}`, `Commit ${about.commit}`)}>{about.commit.slice(0, 7)}</code>
              ))}
          </span>
        </SettingRow>
        <SettingRow
          label={t("Betriebsmodus", "Instance mode")}
          description={t(
            "Schlanke Einzelbenutzer-Instanz für persönliche Notizen, Cloud Drive, Pulse und Remote Agents auf SQLite.",
            "Lean single-owner instance for personal notes, Cloud Drive, Pulse and Remote Agents on SQLite.",
          )}
        >
          <StatusBadge tone="ok">{t("NekoDeck · Persönlicher Fork", "NekoDeck · Personal fork")}</StatusBadge>
        </SettingRow>
        <DiagnosticsCopy anchor="bug-report" backend={about?.diagnostics} />
      </SettingGroup>

      <SettingGroup id="licence" title={t("Code-Repositories & Lizenz", "Repositories & licence")}>
        <SettingRow
          anchor="source"
          label={t("Server & Web", "Server & web")}
          description={
            about?.customSource
              ? t("Der Quellcode des Codes, der auf dieser Instanz läuft.", "The source of the code running on this instance.")
              : t("Persönlicher Fork für Notizen und Control Center.", "Personal fork for notes and control center.")
          }
        >
          <External href={source} label={t("Server & Web", "Server & web")}>
            <span className="about-url">{shortUrl(source)}</span>
          </External>
        </SettingRow>
        <SettingRow
          anchor="desktop"
          label={t("Desktop-App", "Desktop app")}
          description={t(
            "Eigener Electron-Client mit Schnellerfassung, lokalem MCP-Server und Remote-Agents-Runner.",
            "Custom Electron client with Quick Capture, local MCP server and Remote Agents runner.",
          )}
        >
          <External href={DESKTOP_RELEASES_URL} label={t("Desktop-App Releases", "Desktop app releases")}>
            <span className="about-url">{shortUrl(DESKTOP_REPO_URL)}</span>
          </External>
        </SettingRow>
        <SettingRow
          label={t("Lizenz (GNU AGPL‑3.0)", "Licence (GNU AGPL‑3.0)")}
          description={t(
            "Abgeleitet vom Open-Source-Projekt Flowplan unter der GNU AGPL‑3.0.",
            "Forked from the open-source Flowplan project under the GNU AGPL‑3.0 licence.",
          )}
        >
          <External href={LICENSE_URL} label={t("Lizenztext", "Licence text")}>
            {t("Lizenztext", "Licence text")}
          </External>
        </SettingRow>
        <p className="about-copyright">
          {t("Basiert ursprünglich auf ", "Originally based on ")}
          <a href={UPSTREAM_URL} target="_blank" rel="noopener noreferrer">
            yannicschuller/flowplan
          </a>
          {t(" (© Yannic Schuller und Mitwirkende, GNU AGPL‑3.0).", " (© Yannic Schuller and contributors, GNU AGPL‑3.0).")}
        </p>
      </SettingGroup>
    </>
  );
}
