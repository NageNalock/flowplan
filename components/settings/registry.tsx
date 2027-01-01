"use client";
// Unified single-owner Settings sections registry.
import type { ComponentType } from "react";
import {
  BellSimple,
  Database,
  EnvelopeSimple,
  HardDrives,
  Info,
  PaintBrush,
  PlugsConnected,
  SlidersHorizontal,
  Sparkle,
  UserCircle,
  type Icon,
} from "@phosphor-icons/react";
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, type SectionMeta, type SettingsArea } from "@/lib/settings-sections";
import dynamic from "next/dynamic";
import { loadView } from "../view-fallback";
import { AdminLoading } from "./shell";
import { useUserSettings } from "./user-context";

const Loading = () => <AdminLoading />;
const AccountPanel = dynamic(() => loadView(() => import("./user/account")), { ssr: false, loading: Loading });
const MySecurityPanel = dynamic(() => loadView(() => import("./user/security")), { ssr: false, loading: Loading });
const AppearancePanel = dynamic(() => loadView(() => import("./user/appearance")), { ssr: false, loading: Loading });
const WorkspaceLookPanel = dynamic(() => loadView(() => import("./user/workspace-look")), { ssr: false, loading: Loading });
const WorkspacePanel = dynamic(() => loadView(() => import("./user/workspace")), { ssr: false, loading: Loading });
const SpacesPanel = dynamic(() => loadView(() => import("./user/spaces")), { ssr: false, loading: Loading });
const NotificationsPanel = dynamic(() => loadView(() => import("./user/notifications")), { ssr: false, loading: Loading });
const PushStatusPanel = dynamic(() => loadView(() => import("./admin/push")), { ssr: false, loading: Loading });
const AdminAiPanel = dynamic(() => loadView(() => import("./admin/ai")), { ssr: false, loading: Loading });
const UserAiPanel = dynamic(() => loadView(() => import("./user/ai")), { ssr: false, loading: Loading });
const StoragePanel = dynamic(() => loadView(() => import("./admin/storage")), { ssr: false, loading: Loading });
const EncryptionPanel = dynamic(() => loadView(() => import("./admin/security")), { ssr: false, loading: Loading });
const MailPanel = dynamic(() => loadView(() => import("./admin/mail")), { ssr: false, loading: Loading });
const ApiPanel = dynamic(() => loadView(() => import("./user/api")), { ssr: false, loading: Loading });
const DevicesPanel = dynamic(() => loadView(() => import("./user/devices")), { ssr: false, loading: Loading });
const DataPanel = dynamic(() => loadView(() => import("./user/data")), { ssr: false, loading: Loading });
const ExportPanel = dynamic(() => loadView(() => import("./admin/export")), { ssr: false, loading: Loading });
const PrintPanel = dynamic(() => loadView(() => import("./user/print").then((m) => ({ default: m.PrintSection }))), { ssr: false, loading: Loading });
const WorkspacePrintPanel = dynamic(() => loadView(() => import("./user/print").then((m) => ({ default: m.WorkspacePrintSection }))), { ssr: false, loading: Loading });
const TagsPanel = dynamic(() => loadView(() => import("./user/tags")), { ssr: false, loading: Loading });
const LinkRulesPanel = dynamic(() => loadView(() => import("./user/link-rules")), { ssr: false, loading: Loading });
const AboutPanel = dynamic(() => loadView(() => import("./user/about")), { ssr: false, loading: Loading });

function AccountSection() {
  return (
    <>
      <AccountPanel />
      <MySecurityPanel />
    </>
  );
}

function AppearanceSection() {
  return (
    <>
      <AppearancePanel />
      <WorkspacePanel />
      <WorkspaceLookPanel />
      <SpacesPanel />
    </>
  );
}

function NotificationsSection() {
  const { boot } = useUserSettings();
  return (
    <>
      <NotificationsPanel />
      {boot.user.isAdmin && <PushStatusPanel />}
    </>
  );
}

function AiSection() {
  const { boot } = useUserSettings();
  return (
    <>
      {boot.user.isAdmin && <AdminAiPanel />}
      <UserAiPanel />
    </>
  );
}

function StorageSection() {
  const { boot } = useUserSettings();
  if (!boot.user.isAdmin) return null;
  return (
    <>
      <StoragePanel />
      <EncryptionPanel />
    </>
  );
}

function MailSection() {
  const { boot } = useUserSettings();
  if (!boot.user.isAdmin) return null;
  return <MailPanel />;
}

function DevicesSection() {
  return (
    <>
      <ApiPanel />
      <DevicesPanel />
    </>
  );
}

function DataSection() {
  const { boot } = useUserSettings();
  return (
    <>
      <DataPanel />
      {boot.user.isAdmin && <ExportPanel />}
      <PrintPanel />
      <WorkspacePrintPanel />
      <TagsPanel />
      <LinkRulesPanel />
    </>
  );
}

export const ICONS: Record<string, Icon> = {
  BellSimple,
  Database,
  EnvelopeSimple,
  HardDrives,
  Info,
  PaintBrush,
  PlugsConnected,
  SlidersHorizontal,
  Sparkle,
  UserCircle,
};

const COMPONENTS: Record<string, ComponentType> = {
  account: AccountSection,
  appearance: AppearanceSection,
  notifications: NotificationsSection,
  ai: AiSection,
  storage: StorageSection,
  mail: MailSection,
  devices: DevicesSection,
  data: DataSection,
  about: AboutPanel,
};

export type SectionDef = SectionMeta & { Icon: Icon; Component: ComponentType };

export function sectionDefs(area: SettingsArea): SectionDef[] {
  return SETTINGS_SECTIONS.filter((s) => s.area === area && COMPONENTS[s.id]).map((s) => ({
    ...s,
    Icon: ICONS[s.icon] ?? SlidersHorizontal,
    Component: COMPONENTS[s.id],
  }));
}

export const groupsOf = (area: SettingsArea) => SETTINGS_GROUPS.filter((g) => g.area === area);
