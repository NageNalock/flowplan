"use client";
import { AdminAi } from "../../ai-settings";
import { useAdmin } from "../admin-context";

export default function AdminAiSection() {
  const { load, onError } = useAdmin();
  return <AdminAi onError={onError} onChange={load} />;
}
