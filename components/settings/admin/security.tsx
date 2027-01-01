"use client";
import { useT } from "../../i18n";
import { useAdminData } from "../admin-context";
import { AdminLoading } from "../shell";
import { AdminStatus, type StatusItem } from "./parts";

export default function SecuritySection() {
  const t = useT();
  const { data } = useAdminData();
  if (!data) return <AdminLoading />;
  const e = data.encryption;
  const items: StatusItem[] = [
    e?.problem
      ? { tone: "error", label: t("Schlüssel nicht lesbar", "Key not readable") }
      : e?.enabled
        ? { tone: "ok", label: t("Verschlüsselung an", "Encryption on") }
        : { tone: "off", label: t("Kein Schlüssel", "No key") },
  ];
  return (
    <AdminStatus items={items}>
      {e?.enabled
        ? t("Was den Server verlässt, ist verschlüsselt.", "What leaves the server is encrypted.")
        : t("Sicherungen und Dateien im Bucket verlassen den Server unverschlüsselt.", "Backups and files in the bucket leave the server unencrypted.")}
    </AdminStatus>
  );
}
