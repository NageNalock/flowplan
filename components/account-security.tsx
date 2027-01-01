"use client";
// Settings → Konto & Sicherheit: the display name, the e-mail address, the
// password and the passkeys of an account with e-mail and password, as rows of the settings
// cards (components/settings-ui.tsx). The authenticator app is in
// components/two-factor.tsx; SSO accounts are managed by their provider.
import { serverMessage } from "@/lib/server-message";
import { useEffect, useState, type FormEvent } from "react";
import { useT } from "./i18n";
import { CONTROL, SaveState, SettingRow, useSaveState } from "./settings-ui";
import { PasswordInput } from "./password-input";

async function post<T = { ok: true }>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/auth/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(serverMessage((data as { error?: string }).error) || response.statusText);
  return data as T;
}

// A short note next to a control: what just happened or what went wrong.
function Note({ text, error }: { text: string; error?: boolean }) {
  if (!text) return null;
  return error ? (
    <span role="alert" className="save-state error">
      {text}
    </span>
  ) : (
    <span role="status" className="save-state saved">
      {text}
    </span>
  );
}

// The display name: saved when the field is left or with Enter.
export function ProfileNameRow({ name, onRenamed }: { name: string; onRenamed: () => unknown }) {
  const t = useT();
  const [value, setValue] = useState(name);
  const [status, run] = useSaveState();
  useEffect(() => setValue(name), [name]);
  const save = () => {
    const next = value.trim();
    if (!next || next === name) return;
    void run(async () => {
      await post("profile", { name: next });
      await onRenamed();
    });
  };
  return (
    <SettingRow label={t("Anzeigename", "Display name")} id="profile-name" description={t("Erscheint bei Kommentaren, Erwähnungen und in der Mitgliederliste.", "Shown with comments, mentions and in the member list.")}>
      <input
        id="profile-name"
        className={CONTROL.lg}
        value={value}
        required
        maxLength={80}
        autoComplete="name"
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            save();
          }
        }}
      />
      <SaveState status={status} />
    </SettingRow>
  );
}

// The password: a button that opens the form under the row.
export function PasswordRow() {
  const t = useT();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [done, setDone] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setError("");
    if (data.get("next") !== data.get("repeat")) return setError(t("Die beiden neuen Passwörter sind nicht gleich.", "The two new passwords differ."));
    setBusy(true);
    try {
      await post("password-change", { next: data.get("next") });
      form.reset();
      setOpen(false);
      setDone(t("Passwort geändert", "Password changed"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SettingRow anchor="password" label={t("Passwort", "Password")} description={t("Mindestens 10 Zeichen.", "At least 10 characters.")}>
        <Note text={done} />
        {!open && (
          <button
            type="button"
            className="button"
            aria-expanded={false}
            aria-controls="password-form"
            onClick={() => {
              setDone("");
              setError("");
              setOpen(true);
            }}
          >
            {t("Passwort ändern …", "Change password …")}
          </button>
        )}
      </SettingRow>
      {open && (
        <form method="post" action="/api/auth/no-script" id="password-form" className="setting-row wide account-form" onSubmit={submit}>
          <label>
            {t("Neues Passwort", "New password")}
            <PasswordInput className={CONTROL.lg} name="next" autoComplete="new-password" required minLength={10} maxLength={200} autoFocus />
          </label>
          <label>
            {t("Neues Passwort wiederholen", "Repeat new password")}
            <PasswordInput className={CONTROL.lg} name="repeat" autoComplete="new-password" required minLength={10} maxLength={200} />
          </label>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="account-form-actions">
            <button className="button primary" disabled={busy}>
              {t("Passwort ändern", "Change password")}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => setOpen(false)}>
              {t("Abbrechen", "Cancel")}
            </button>
          </div>
        </form>
      )}
    </>
  );
}

export function PasskeysRow() {
  return null;
}

export function EmailChangeRow() {
  return null;
}
