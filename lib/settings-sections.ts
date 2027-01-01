// Unified single-owner Settings & Control Center metadata.
// Plain data (no React) so routing, search and tests can import it directly.
// Every legacy #settings/<old>, #settings/instance/<old>, and #admin/<old>
// address transparently redirects to the unified #settings/<section> route.
import { entryLevel, sectionMinLevel, type SettingsLevel } from "./settings-level";

export type SettingsArea = "settings" | "admin";
export type Text = { de: string; en: string };

export type SettingsEntry = { title: Text; keywords?: Text; anchor?: string; level?: SettingsLevel };

export type SectionMeta = {
  id: string;
  area: SettingsArea;
  group: string;
  icon: string;
  title: Text;
  description: Text;
  keywords: Text;
  entries?: SettingsEntry[];
  level?: SettingsLevel;
};

export type GroupMeta = { id: string; area: SettingsArea; title: Text };

export const SETTINGS_GROUPS: GroupMeta[] = [
  { id: "general", area: "settings", title: { de: "Allgemein", en: "General" } },
  { id: "services", area: "settings", title: { de: "Dienste & Speicher", en: "Services & storage" } },
  { id: "content", area: "settings", title: { de: "Daten & System", en: "Data & system" } },
];

export const SETTINGS_SECTIONS: SectionMeta[] = [
  // ---------------------------------------------------------------- general
  {
    id: "account",
    area: "settings",
    group: "general",
    icon: "UserCircle",
    title: { de: "Konto & Sicherheit", en: "Account & security" },
    description: {
      de: "Profil, Passwort, Zwei-Faktor, Desktop-Token, Sitzungen und öffentliche Freigaben.",
      en: "Profile, password, two-factor, desktop token, sessions and public shares.",
    },
    keywords: {
      de: "profil name avatar passwort zwei-faktor 2fa authenticator desktop token sitzungen geräte sicherheit freigaben freigabelinks öffentliche seiten aktivität html skripte",
      en: "profile name avatar password two-factor 2fa authenticator desktop token sessions devices security shared links public pages activity html scripts",
    },
    entries: [
      { title: { de: "Profil & Avatar", en: "Profile & picture" }, keywords: { de: "name bild profil", en: "name avatar profile" }, anchor: "profile" },
      { title: { de: "Passwort ändern", en: "Change password" }, anchor: "password" },
      { title: { de: "Zwei-Faktor-Anmeldung", en: "Two-factor sign-in" }, keywords: { de: "2fa authenticator code", en: "2fa authenticator code" }, anchor: "two-factor" },
      { title: { de: "Desktop-Token", en: "Desktop token" }, keywords: { de: "desktop app token anmelden", en: "desktop app token login" }, anchor: "desktop-token" },
      { title: { de: "Angemeldete Geräte", en: "Signed-in devices" }, keywords: { de: "sitzungen abmelden", en: "sessions sign out" }, anchor: "sessions" },
      { title: { de: "Öffentliche Freigaben", en: "Public shares & links" }, keywords: { de: "freigabelinks öffentlich veröffentlichen teilen", en: "share links public publish sharing" }, anchor: "shared" },
      { title: { de: "Anmeldungen & Aktivität", en: "Sign-ins & activity" }, anchor: "activity" },
    ],
  },
  {
    id: "appearance",
    area: "settings",
    group: "general",
    icon: "PaintBrush",
    title: { de: "Aussehen & Arbeitsbereich", en: "Appearance & workspace" },
    description: {
      de: "Sprache, Hell/Dunkel, Schriftart, Editor, Arbeitsbereich-Name und Bereiche.",
      en: "Language, light/dark, font, editor options, workspace name and spaces.",
    },
    keywords: {
      de: "sprache design hell dunkel dark mode schriftart editor symbolleiste toolbar breite kommentare arbeitsbereich name symbol akzentfarbe bereiche spaces seitenleiste",
      en: "language theme light dark mode font editor formatting toolbar width comments workspace name icon accent colour spaces sidebar",
    },
    entries: [
      { title: { de: "Sprache", en: "Language" }, keywords: { de: "deutsch englisch chinesisch", en: "german english chinese" }, anchor: "ui-language" },
      { title: { de: "Hell / Dunkel", en: "Light / dark theme" }, keywords: { de: "dark mode design", en: "dark mode theme" }, anchor: "color-theme" },
      { title: { de: "Schriftart", en: "Font" }, anchor: "font" },
      { title: { de: "Editor & Symbolleiste", en: "Editor & toolbar" }, keywords: { de: "formatierungsleiste toolbar zeilennummern breite", en: "formatting toolbar line numbers width" }, anchor: "editor" },
      { title: { de: "Arbeitsbereich & Farben", en: "Workspace & colours" }, keywords: { de: "name symbol akzentfarbe", en: "name icon accent colour" }, anchor: "identity" },
      { title: { de: "Bereiche verwalten", en: "Manage spaces" }, keywords: { de: "spaces ordner reihenfolge", en: "spaces folders order" }, anchor: "spaces" },
    ],
  },
  {
    id: "notifications",
    area: "settings",
    group: "general",
    icon: "BellSimple",
    title: { de: "Benachrichtigungen & Push", en: "Notifications & push" },
    description: {
      de: "Hinweise, Ton, Browser-Web-Push und Push-Zustellung.",
      en: "Notification rules, sound, browser Web Push and push delivery status.",
    },
    keywords: {
      de: "benachrichtigungen push web push vapid relay ton sound klingeln testbenachrichtigung erinnerungen",
      en: "notifications push web push vapid relay sound audio test notification reminders",
    },
    entries: [
      { title: { de: "Benachrichtigungsarten", en: "Notification kinds" }, anchor: "notification-kinds" },
      { title: { de: "Web Push (Browser)", en: "Web Push (browser)" }, keywords: { de: "browser push test vapid", en: "browser push test vapid" }, anchor: "push" },
      { title: { de: "Push-Relay & Zustellungen", en: "Push relay & deliveries" }, anchor: "relay" },
    ],
  },

  // --------------------------------------------------------------- services
  {
    id: "ai",
    area: "settings",
    group: "services",
    icon: "Sparkle",
    title: { de: "KI-Konfiguration", en: "AI configuration" },
    description: {
      de: "KI-Anbieter, API-Schlüssel, Modelle, Funktionen und persönliche Einstellungen.",
      en: "AI provider, API key, models, features and personal AI preferences.",
    },
    keywords: {
      de: "ki ai anbieter openai anthropic gemini ollama modell modelle api schlüssel einbettung suche zusammenfassung",
      en: "ai provider openai anthropic gemini ollama model models api key embedding search summary",
    },
    entries: [
      { title: { de: "KI-Anbieter & Modelle", en: "AI provider & models" }, anchor: "ai-provider" },
      { title: { de: "Persönliche KI-Optionen", en: "Personal AI options" }, anchor: "ai-personal" },
    ],
  },
  {
    id: "storage",
    area: "settings",
    group: "services",
    icon: "HardDrives",
    title: { de: "Speicher & Sicherungen", en: "Storage & backups" },
    description: {
      de: "Objektspeicher (S3/COS), lokaler Datei-Cache, geplante SQLite-Sicherungen und Wiederherstellung.",
      en: "Object storage (S3/COS), local file cache, scheduled SQLite backups and restore.",
    },
    keywords: {
      de: "speicher s3 cos bucket cache limit sicherung backup sqlite wiederherstellen restore verschlüsselung schlüssel",
      en: "storage s3 cos bucket cache limit backup sqlite restore encryption key",
    },
    entries: [
      { title: { de: "S3 / COS & Geplante Sicherung", en: "S3 / COS & scheduled backup" }, anchor: "backup" },
      { title: { de: "Lokaler Datei-Cache", en: "Local file cache" }, anchor: "upload-cache" },
      { title: { de: "Gesamtsicherung herunterladen", en: "Download full backup" }, anchor: "instance-backup" },
      { title: { de: "Aus Sicherung wiederherstellen", en: "Restore from backup" }, anchor: "restore" },
    ],
  },
  {
    id: "mail",
    area: "settings",
    group: "services",
    icon: "EnvelopeSimple",
    title: { de: "E-Mail (SMTP)", en: "E-mail (SMTP)" },
    description: {
      de: "SMTP-Server, Versandwarteschlange und Test-E-Mail (auch für Pulse-Mail-Alerts).",
      en: "SMTP server, delivery queue and test e-mail (also used by Pulse mail alerts).",
    },
    keywords: {
      de: "mail email e-mail smtp server port test absender pulse alert",
      en: "mail email smtp server port test sender pulse alert",
    },
    entries: [
      { title: { de: "SMTP-Status", en: "SMTP status" }, anchor: "smtp" },
      { title: { de: "Test-E-Mail senden", en: "Send test e-mail" }, anchor: "test" },
    ],
  },
  {
    id: "devices",
    area: "settings",
    group: "services",
    icon: "PlugsConnected",
    title: { de: "API, MCP & Offline", en: "API, MCP & offline" },
    description: {
      de: "API-Tokens, MCP-Verbindung für KI-Assistenten, Offline-Kopie und Desktop-App.",
      en: "API tokens, MCP setup for AI assistants, offline copy and desktop app.",
    },
    keywords: {
      de: "api token mcp claude codex desktop app client download releases ki assistent offline pwa cache gerät",
      en: "api token mcp claude codex desktop app client download releases ai assistant offline pwa cache device",
    },
    entries: [
      { title: { de: "API-Tokens & MCP", en: "API tokens & MCP" }, anchor: "tokens" },
      { title: { de: "Offline-Kopie", en: "Offline copy" }, anchor: "offline" },
      { title: { de: "Desktop-App & Mobil", en: "Desktop & mobile" }, keywords: { de: "app desktop client download electron pwa", en: "app desktop client download electron pwa" }, anchor: "apps" },
    ],
  },

  // ---------------------------------------------------------------- content
  {
    id: "data",
    area: "settings",
    group: "content",
    icon: "Database",
    title: { de: "Daten, Export & Werkzeuge", en: "Data, export & tools" },
    description: {
      de: "Import/Export (Markdown, ZIP, JSON), automatischer Markdown-Export, Drucken/PDF, Tags und Auto-Links.",
      en: "Import/export (Markdown, ZIP, JSON), scheduled Markdown export, print/PDF, tags and auto-links.",
    },
    keywords: {
      de: "import export zip json markdown notion obsidian papierkorb drucken pdf vorlagen tags schlagwörter auto-links",
      en: "import export zip json markdown notion obsidian trash print pdf presets tags properties auto-links",
    },
    entries: [
      { title: { de: "Import", en: "Import" }, anchor: "import" },
      { title: { de: "Export (ZIP / JSON / Markdown)", en: "Export (ZIP / JSON / Markdown)" }, anchor: "export" },
      { title: { de: "Archiv wiederherstellen", en: "Restore archive" }, anchor: "backups" },
      { title: { de: "Papierkorb", en: "Trash" }, anchor: "trash" },
      { title: { de: "Drucken & PDF", en: "Print & PDF" }, anchor: "print" },
      { title: { de: "Tags & Eigenschaften", en: "Tags & properties" }, anchor: "tags" },
      { title: { de: "Automatische Links", en: "Auto-link rules" }, anchor: "link-rules" },
    ],
  },
  {
    id: "about",
    area: "settings",
    group: "content",
    icon: "Info",
    title: { de: "Über & Diagnose", en: "About & diagnostics" },
    description: {
      de: "Laufende Version, Commit, Diagnosezeile, Fork-Repositories und Lizenz.",
      en: "Running version, commit, diagnostics line, fork repositories and licence.",
    },
    keywords: {
      de: "über version commit diagnose bug report lizenz agpl quellcode fork repository desktop",
      en: "about version commit diagnostics bug report licence license agpl source fork repository desktop",
    },
    entries: [
      { title: { de: "Version & Diagnose", en: "Version & diagnostics" }, anchor: "version" },
      { title: { de: "Code-Repositories & Lizenz", en: "Repositories & licence" }, keywords: { de: "quellcode github desktop lizenz agpl", en: "source github desktop licence license agpl" }, anchor: "licence" },
    ],
  },
];

// Legacy section ids mapped to the unified single-owner sections.
export const LEGACY_SECTIONS: Record<SettingsArea, Record<string, string>> = {
  settings: {
    account: "account",
    security: "account",
    appearance: "appearance",
    workspace: "appearance",
    look: "appearance",
    spaces: "appearance",
    notifications: "notifications",
    ai: "ai",
    usage: "storage",
    storage: "storage",
    mail: "mail",
    devices: "devices",
    api: "devices",
    integrations: "devices",
    data: "data",
    export: "data",
    tags: "data",
    autolinks: "data",
    print: "data",
    printpresets: "data",
    about: "about",
  },
  admin: {
    storage: "storage",
    security: "storage",
    mail: "mail",
    push: "notifications",
    ai: "ai",
    export: "data",
    general: "about",
    instance: "about",
  },
};

export const LEGACY_ANCHORS: Record<SettingsArea, Record<string, { section: string; anchor: string | null }>> = {
  settings: {
    "account/limits": { section: "storage", anchor: "backup" },
    "ai/quota": { section: "ai", anchor: null },
    "security/shared": { section: "account", anchor: "shared" },
    "security/activity": { section: "account", anchor: "activity" },
    "security/checks": { section: "account", anchor: "checks" },
    "security/html-scripts": { section: "account", anchor: "html-scripts" },
  },
  admin: {
    "storage/backup": { section: "storage", anchor: "backup" },
    "ai/ai-provider": { section: "ai", anchor: "ai-provider" },
  },
};

export type SettingsRoute = { area: SettingsArea; section: string | null; anchor: string | null };

export const findSection = (area: SettingsArea, id: string | null | undefined) =>
  id ? SETTINGS_SECTIONS.find((s) => s.area === area && s.id === id) || null : null;

export const INSTANCE_SEGMENT = "instance";
export type ParsedSettingsHash = SettingsRoute & { redirected: boolean; tail?: string };

export function parseSettingsHash(hash: string): ParsedSettingsHash | null {
  const parts = hash.replace(/^#/, "").split("/");
  let fromAdmin = false;
  let rest: string[];
  if (parts[0] === "settings" && parts[1] === INSTANCE_SEGMENT) {
    fromAdmin = true;
    rest = parts.slice(2);
  } else if (parts[0] === "settings") {
    rest = parts.slice(1);
  } else if (parts[0] === "admin") {
    fromAdmin = true;
    rest = parts.slice(1);
  } else return null;

  const raw = decodeURIComponent(rest[0] || "");
  const anchor = rest[1] ? decodeURIComponent(rest[1]) : null;
  const tail = rest.length > 2 ? rest.slice(2).join("/") : undefined;
  const route = (section: string | null, a: string | null, moved: boolean): ParsedSettingsHash => ({
    area: "settings",
    section,
    anchor: a,
    redirected: fromAdmin || moved,
    ...(tail && section && a ? { tail } : {}),
  });

  if (!raw) return route(null, null, fromAdmin);
  const sourceArea: SettingsArea = fromAdmin ? "admin" : "settings";
  const moved = anchor ? LEGACY_ANCHORS[sourceArea][`${raw}/${anchor}`] : undefined;
  if (moved && findSection("settings", moved.section)) return route(moved.section, moved.anchor, true);
  if (!fromAdmin && findSection("settings", raw)) return route(raw, anchor, false);
  const legacy = LEGACY_SECTIONS[sourceArea][raw] || LEGACY_SECTIONS.settings[raw];
  if (legacy && findSection("settings", legacy)) return route(legacy, anchor, true);
  return route(null, null, true);
}

export function settingsHash(route: { area?: SettingsArea; section?: string | null; anchor?: string | null; tail?: string }) {
  const base = "#settings";
  if (!route.section) return base;
  const anchor = route.anchor ? `/${encodeURIComponent(route.anchor)}${route.tail ? `/${route.tail}` : ""}` : "";
  return `${base}/${encodeURIComponent(route.section)}${anchor}`;
}

export function redirectedSettingsHash(hash: string): string | null {
  const parsed = parseSettingsHash(hash);
  return parsed?.redirected ? settingsHash(parsed) : null;
}

export function matchesQuery(haystack: string[], query: string) {
  const fold = (s: string) => s.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const text = fold(haystack.join(" "));
  const words = fold(query).split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => text.includes(w));
}

export type SettingsSearchResult<S extends SectionMeta = SectionMeta> = { section: S; entry?: SettingsEntry; anchor?: string; level?: SettingsLevel };
export function searchSettings<S extends SectionMeta>(sections: S[], query: string, pick: (text: Text) => string): SettingsSearchResult<S>[] {
  const out: SettingsSearchResult<S>[] = [];
  if (!query.trim()) return out;
  for (const s of sections) {
    const own = [pick(s.title), s.title.de, s.title.en, pick(s.description), s.keywords.de, s.keywords.en, pick(s.keywords)];
    if (matchesQuery(own, query)) out.push({ section: s, level: sectionMinLevel(s) });
    for (const e of s.entries || []) {
      const texts = [pick(e.title), e.title.de, e.title.en, ...(e.keywords ? [e.keywords.de, e.keywords.en, pick(e.keywords)] : [])];
      if (matchesQuery(texts, query)) out.push({ section: s, entry: e, anchor: e.anchor, level: entryLevel(s, e) });
    }
  }
  return out;
}
