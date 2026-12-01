"use client";
import { createPortal } from "react-dom";
import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  Clock,
  Copy,
  File as FileIcon,
  Folder,
  LinkSimple,
  LockKey,
  Shuffle,
  X,
} from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api } from "../ui";
import { localeTag } from "@/lib/i18n";
import type { DriveShareEntry } from "@/lib/drive-shared";

const EXPIRY_PRESETS = [
  { key: "24", hours: 24, de: "1 Tag", en: "1 day" },
  { key: "72", hours: 72, de: "3 Tage", en: "3 days" },
  { key: "168", hours: 168, de: "7 Tage", en: "7 days" },
  { key: "720", hours: 720, de: "30 Tage", en: "30 days" },
  { key: "custom", hours: 0, de: "Benutzerdefiniert", en: "Custom" },
] as const;

function randomPasscode(): string {
  const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let out = "";
  const arr = new Uint8Array(6);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  }
  for (let i = 0; i < 4; i++) {
    out += chars[arr[i] % chars.length];
  }
  return out;
}

function defaultCustomDate(): string {
  const d = new Date(Date.now() + 7 * 24 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function DriveShareModal({
  open,
  workspaceId,
  target,
  onClose,
  onCreated,
  notify,
  notifyError,
}: {
  open: boolean;
  workspaceId: string;
  target: { kind: "file" | "folder"; id: string; name: string } | null;
  onClose: () => void;
  onCreated?: (share: DriveShareEntry) => void;
  notify: (msg: string) => void;
  notifyError: (e: unknown) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const tag = localeTag(locale);

  const [preset, setPreset] = useState<(typeof EXPIRY_PRESETS)[number]["key"]>("168");
  const [customDate, setCustomDate] = useState(defaultCustomDate);
  const [usePasscode, setUsePasscode] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ share: DriveShareEntry; passcode: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setPreset("168");
      setCustomDate(defaultCustomDate());
      setUsePasscode(false);
      setPasscode("");
      setCreated(null);
      setCopied(false);
    }
  }, [open, target?.id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !target || typeof document === "undefined") return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    let payload: Record<string, unknown> = {
      workspaceId,
      targetKind: target.kind,
      targetId: target.id,
    };
    if (preset === "custom") {
      const parsed = new Date(customDate).getTime();
      if (!Number.isFinite(parsed) || parsed <= Date.now() + 5 * 60_000) {
        notifyError(new Error(t("Bitte ein gültiges zukünftiges Ablaufdatum wählen.", "Please choose a valid future expiration time.")));
        return;
      }
      payload.expiresAt = parsed;
    } else {
      payload.expiresInHours = Number(preset);
    }
    const cleanPass = usePasscode ? passcode.trim() : "";
    if (usePasscode && (cleanPass.length < 4 || cleanPass.length > 16)) {
      notifyError(new Error(t("Zugangscode muss 4 bis 16 Zeichen lang sein.", "Passcode must be between 4 and 16 characters.")));
      return;
    }
    if (cleanPass) payload.passcode = cleanPass;

    setBusy(true);
    try {
      const res = await api<{ share: DriveShareEntry }>("/api/drive/share", payload);
      setCreated({ share: res.share, passcode: cleanPass });
      onCreated?.(res.share);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const fullUrl = created ? `${window.location.origin}${created.share.url}` : "";

  const copyShare = async () => {
    if (!created) return;
    const text = created.passcode
      ? `${target.name}\n${fullUrl}\n${t("Zugangscode", "Passcode")}: ${created.passcode}`
      : fullUrl;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      notify(t("Freigabelink kopiert.", "Share link copied."));
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notifyError(new Error(t("Kopieren fehlgeschlagen.", "Failed to copy.")));
    }
  };

  return createPortal(
    <div
      className="daily-drawer-backdrop mode-center"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drive-modal" role="dialog" aria-modal="true" aria-label={t("Freigabelink erstellen", "Create share link")}>
        <header className="drive-modal-head">
          <div className="drive-modal-title">
            <LinkSimple size={17} />
            <h2>{t("Freigabelink erstellen", "Create share link")}</h2>
          </div>
          <button type="button" className="qm-icon-btn" onClick={onClose} aria-label={t("Schließen", "Close")}>
            <X size={16} />
          </button>
        </header>

        <div className="drive-modal-target">
          {target.kind === "folder" ? <Folder size={17} weight="duotone" /> : <FileIcon size={17} weight="duotone" />}
          <span>{target.name}</span>
        </div>

        {created ? (
          <div className="drive-share-result">
            <div className="drive-share-link-box">
              <input type="text" readOnly value={fullUrl} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="button primary compact" onClick={() => void copyShare()}>
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>{copied ? t("Kopiert", "Copied") : t("Kopieren", "Copy")}</span>
              </button>
            </div>

            <div className="drive-share-summary">
              <div>
                <Clock size={14} />
                <span>
                  {t("Läuft ab am {0}", "Expires on {0}").replace(
                    "{0}",
                    new Intl.DateTimeFormat(tag, {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    }).format(new Date(created.share.expiresAt)),
                  )}
                </span>
              </div>
              {created.passcode && (
                <div>
                  <LockKey size={14} />
                  <span>
                    {t("Zugangscode", "Passcode")}: <strong>{created.passcode}</strong>
                  </span>
                </div>
              )}
            </div>

            <div className="drive-modal-foot">
              <button type="button" className="button" onClick={onClose}>
                {t("Fertig", "Done")}
              </button>
            </div>
          </div>
        ) : (
          <form className="drive-share-form" onSubmit={(e) => void submit(e)}>
            <div className="drive-share-field">
              <div className="drive-share-label">
                <span>{t("Gültigkeitsdauer (erforderlich)", "Expiration (required)")}</span>
              </div>
              <div className="drive-preset-row">
                {EXPIRY_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    className={`drive-preset-pill${preset === p.key ? " active" : ""}`}
                    onClick={() => setPreset(p.key)}
                  >
                    {t(p.de, p.en)}
                  </button>
                ))}
              </div>
              {preset === "custom" && (
                <input
                  type="datetime-local"
                  className="drive-datetime-input"
                  value={customDate}
                  onChange={(e) => setCustomDate(e.target.value)}
                  required
                />
              )}
            </div>

            <div className="drive-share-field">
              <label className="drive-check-toggle">
                <input
                  type="checkbox"
                  checked={usePasscode}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setUsePasscode(checked);
                    if (checked && !passcode) setPasscode(randomPasscode());
                  }}
                />
                <span>{t("Zugangscode festlegen (optional)", "Require access code (optional)")}</span>
              </label>

              {usePasscode && (
                <div className="drive-passcode-row">
                  <input
                    type="text"
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder={t("4–16 Zeichen …", "4–16 characters …")}
                    minLength={4}
                    maxLength={16}
                    required
                  />
                  <button
                    type="button"
                    className="button compact"
                    onClick={() => setPasscode(randomPasscode())}
                    title={t("Zufällig erzeugen", "Generate random code")}
                  >
                    <Shuffle size={14} />
                    <span>{t("Zufällig", "Random")}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="drive-modal-foot">
              <button type="button" className="button" onClick={onClose}>
                {t("Abbrechen", "Cancel")}
              </button>
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? t("Wird erstellt …", "Creating …") : t("Link erstellen", "Create link")}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}
