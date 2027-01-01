"use client";
// Administration → Markdown- & Git-Export: the readable copy outside
// Flowplan. Chosen pages and databases go as Markdown ZIPs next to the
// backups; space owners can push their space into a Git repository; the
// instance-wide Git export (EXPORT_GIT_*) is deprecated.
import { useEffect, useMemo, useState } from "react";
import { FileText, MagnifyingGlass } from "@phosphor-icons/react";
import { serverMessage } from "@/lib/server-message";
import { LOCALE_TAG } from "@/lib/locale-tag";
import { useT } from "./i18n";
import { api } from "./ui";
import { EmptyState, SettingGroup, SettingRow, StatusBadge } from "./settings-ui";

export type MarkdownExportStatus = {
  pages: { id: string; title: string | null }[];
  owner: string | null;
  runs: {
    pageId: string;
    name: string;
    at: number;
    bytes: number;
    error: string | null;
  }[];
  git: {
    configured: boolean;
    url: string | null;
    branch: string | null;
    importChanges: boolean;
    problem: string | null;
    last: {
      at: number;
      commit: string | null;
      pushed: boolean;
      imported: number;
      error: string | null;
    } | null;
  };
};
// Git export of spaces (lib/space-git-export.ts): without addresses or content.
export type SpaceGitOverview = {
  enabled: boolean;
  allowedHosts: string[];
  allowPrivate: boolean;
  spaces: number;
  failing: { at: number; error: string; workspace: string; owner: string }[];
};
type Choice = {
  id: string;
  title: string;
  kind: string;
  workspace: string;
  parent: string;
};

const when = (at: number) =>
  new Date(at).toLocaleString(LOCALE_TAG, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const size = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function MarkdownExportSettings({
  status,
  spaceGit,
  onChange,
  onError,
}: {
  status: MarkdownExportStatus;
  spaceGit: SpaceGitOverview;
  onChange: () => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const [choices, setChoices] = useState<Choice[] | null>(null);
  // Only pages that still exist can be ticked, so "Save N" matches the list.
  const existing = (pages: typeof status.pages) => pages.filter((p) => p.title !== null && p.title !== undefined).map((p) => p.id);
  const [chosen, setChosen] = useState<string[]>(existing(status.pages));
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setChosen(existing(status.pages)), [status.pages]);
  const open = () =>
    api<{ pages: Choice[] }>("/api/admin/export-pages")
      .then((r) => setChoices(r.pages))
      .catch((e) => onError((e as Error).message));
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(LOCALE_TAG);
    return (choices || []).filter((c) => !needle || `${c.title} ${c.workspace} ${c.parent}`.toLocaleLowerCase(LOCALE_TAG).includes(needle)).slice(0, 200);
  }, [choices, query]);
  return (
    <div className="markdown-export-settings">
      <SettingGroup
        id="markdown"
        title={t("Markdown-Export", "Markdown export")}
        description={
          <>
            {t(
              "Die gewählten Seiten und Datenbanken (mit Unterseiten, Kommentaren und Versionen) kommen bei jeder Sicherung als Markdown-ZIP in den Ordner",
              "The chosen pages and databases (with sub-pages, comments and versions) go as a Markdown ZIP into the folder",
            )}{" "}
            <code>exports/</code> {t("– so viele wie Sicherungen. Exportiert wird mit den Leserechten von", "with every backup – as many as backups. They are exported with the read access of")}{" "}
            <strong>{status.owner || t("dir (beim Speichern)", "you (when saving)")}</strong>.
          </>
        }
        actions={
          !choices &&
          status.pages.length > 0 && (
            <button type="button" className="button" onClick={() => void open()}>
              {t("Auswahl ändern", "Change selection")}
            </button>
          )
        }
      >
        {status.pages.length > 0 ? (
          <ul className="markdown-export-pages">
            {status.pages.map((p) => {
              const last = status.runs.find((r) => r.pageId === p.id);
              return (
                <li key={p.id} className="setting-row">
                  <div className="setting-text">
                    <span className="setting-label">{p.title ?? t("(gelöscht)", "(deleted)")}</span>
                    {last && <small>{`${when(last.at)}: ${last.error ? serverMessage(last.error) : `${last.name} (${size(last.bytes)})`}`}</small>}
                  </div>
                  <div className="setting-control">
                    {p.title === null || p.title === undefined ? (
                      <StatusBadge tone="warn">{t("Gelöscht", "Deleted")}</StatusBadge>
                    ) : last ? (
                      <StatusBadge tone={last.error ? "error" : "ok"}>{last.error ? t("Fehlgeschlagen", "Failed") : t("Exportiert", "Exported")}</StatusBadge>
                    ) : (
                      <StatusBadge tone="off">{t("Noch nicht exportiert", "Not exported yet")}</StatusBadge>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          // Nothing chosen yet: a plain empty state in the card, with the
          // button to choose right next to it (design review: a dashed box
          // inside the card, the button far away in the header).
          !choices && (
            <div className="setting-row wide markdown-export-empty">
              <EmptyState
                icon={<FileText size={18} />}
                title={t("Keine Seiten gewählt", "No pages chosen")}
                action={
                  <button type="button" className="button" onClick={() => void open()}>
                    {t("Seiten wählen", "Choose pages")}
                  </button>
                }
              >
                {t("Ohne Auswahl entsteht kein Markdown-Export.", "Without a selection there is no Markdown export.")}
              </EmptyState>
            </div>
          )
        )}
        {choices && (
          <form
            className="setting-row wide markdown-export-picker"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await api("/api/admin/markdown-export", { pageIds: chosen });
                setChoices(null);
                onChange();
              } catch (error) {
                onError((error as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <span className="admin-search">
              <MagnifyingGlass size={16} aria-hidden />
              <input type="search" placeholder={t("Seite suchen …", "Search page …")} aria-label={t("Seite suchen", "Search page")} value={query} onChange={(e) => setQuery(e.target.value)} />
            </span>
            <div className="markdown-export-choices">
              {shown.map((c) => (
                <label key={c.id} className="checkbox-label">
                  <input type="checkbox" checked={chosen.includes(c.id)} onChange={(e) => setChosen((list) => (e.target.checked ? [...list, c.id] : list.filter((x) => x !== c.id)))} />
                  <span>
                    {c.title || t("Ohne Titel", "Untitled")}
                    <small>
                      {c.workspace}
                      {c.parent ? ` · ${c.parent}` : ""} · {c.kind === "database" ? t("Datenbank", "Database") : c.kind === "journal" ? "Journal" : t("Seite", "Page")}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            <div className="modal-actions">
              {chosen.length > 50 && <small className="error">{t("Höchstens 50 Seiten.", "At most 50 pages.")}</small>}
              <button type="button" className="button" onClick={() => setChoices(null)}>
                {t("Abbrechen", "Cancel")}
              </button>
              <button className="button primary" disabled={busy || chosen.length > 50}>
                {t(`${chosen.length} speichern`, `Save ${chosen.length}`)}
              </button>
            </div>
          </form>
        )}
      </SettingGroup>
    </div>
  );
}
