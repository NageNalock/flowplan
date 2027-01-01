"use client";
import type { Database, Page, User } from "@/lib/types";
import type { ToolPanel } from "./database-tools";

export default function DatabaseToolPanels(_props: {
  panel: ToolPanel | null;
  setPanel: (panel: ToolPanel | null) => void;
  page: Page;
  database: Database;
  members: Pick<User, "id" | "name">[];
  editable: boolean;
  act: (b: Record<string, unknown>) => Promise<unknown>;
  templates?: { id: string; name: string; is_default?: number }[];
  databases?: { id: string; title: string }[];
}) {
  return null;
}
