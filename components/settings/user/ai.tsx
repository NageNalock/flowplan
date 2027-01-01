"use client";
// Settings → KI: one's AI features, an own provider and what the AI may
// read. The AI quota (#382) lives under Speicher & KI; here a line with
// what is left and the link.
import { LOCALE_TAG } from "@/lib/locale-tag";
import { UserAiSettings } from "../../ai-settings";
import { useUserSettings } from "../user-context";

export default function AiSection() {
  const { boot, onError, onRefresh } = useUserSettings();
  return <UserAiSettings boot={boot} onError={onError} onRefresh={onRefresh} />;
}
