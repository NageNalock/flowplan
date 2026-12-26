import { DEFAULT_STYLE, type ResumeDocument } from "./resume-studio-core";

const DB_NAME = "flowplan-ephemeral-rs-v1";
const STORE_NAME = "docs";
const LS_FLAG = "fp-rs-init";
const LS_FALLBACK = "fp-rs-docs-v1";
const LS_ACTIVE = "fp-rs-active-v1";

function openDB(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function normalizeResume(doc: Partial<ResumeDocument> & { id: string }): ResumeDocument {
  const rawProfile = (doc.profile || {}) as Partial<ResumeDocument["profile"]>;
  const rawStyle = (doc.style || {}) as Partial<ResumeDocument["style"]>;
  return {
    id: doc.id,
    title: doc.title || "未命名简历",
    updatedAt: doc.updatedAt || Date.now(),
    style: { ...DEFAULT_STYLE, ...rawStyle },
    profile: {
      name: "",
      jobTitle: "",
      phone: "",
      email: "",
      location: "",
      extras: [],
      avatar: "",
      showAvatar: false,
      avatarShape: "circle",
      ...rawProfile,
    },
    sections: Array.isArray(doc.sections) ? doc.sections : [],
  };
}

/**
 * Strictly lazy read: if the user has never persisted any resume edits on this device,
 * returns [] immediately WITHOUT creating an IndexedDB database or writing localStorage.
 */
export async function loadLocalResumes(): Promise<ResumeDocument[]> {
  try {
    if (localStorage.getItem(LS_FLAG) !== "1" && !localStorage.getItem(LS_FALLBACK)) {
      return [];
    }
  } catch {
    return [];
  }

  const db = await openDB();
  if (db) {
    try {
      const items = await new Promise<ResumeDocument[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result || []) as ResumeDocument[]);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (items.length > 0) {
        return items.map(normalizeResume).sort((a, b) => b.updatedAt - a.updatedAt);
      }
    } catch {
      db.close();
    }
  }

  try {
    const raw = localStorage.getItem(LS_FALLBACK);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(normalizeResume);
      }
    }
  } catch {
    // ignore
  }
  return [];
}

export async function saveLocalResumes(resumes: ResumeDocument[], activeId: string): Promise<void> {
  try {
    localStorage.setItem(LS_FLAG, "1");
    localStorage.setItem(LS_ACTIVE, activeId);
    localStorage.setItem(LS_FALLBACK, JSON.stringify(resumes));
  } catch {
    // quota fallback handled by IDB
  }

  const db = await openDB();
  if (!db) return;

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.clear();
      for (const r of resumes) store.put(r);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  } finally {
    db.close();
  }
}

export function loadLocalActiveId(): string | null {
  try {
    return localStorage.getItem(LS_ACTIVE);
  } catch {
    return null;
  }
}

export async function wipeLocalResumeStorage(): Promise<void> {
  try {
    localStorage.removeItem(LS_FLAG);
    localStorage.removeItem(LS_FALLBACK);
    localStorage.removeItem(LS_ACTIVE);
  } catch {
    // ignore
  }
  if (typeof indexedDB !== "undefined") {
    await new Promise<void>((resolve) => {
      try {
        const req = indexedDB.deleteDatabase(DB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export function downloadTextFile(filename: string, content: string, mime = "application/json") {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function resumeToMarkdownArchive(doc: ResumeDocument): string {
  const lines: string[] = [];
  lines.push(`# ${doc.profile.name || doc.title}`);
  if (doc.profile.jobTitle) lines.push(`**${doc.profile.jobTitle}**`);
  const contacts = [
    doc.profile.phone,
    doc.profile.email,
    doc.profile.location,
    ...doc.profile.extras
      .filter((e) => e.value.trim())
      .map((e) => (e.label ? `${e.label}: ${e.value}` : e.value)),
  ].filter(Boolean);
  if (contacts.length) lines.push(contacts.join(" | "));
  lines.push("");

  for (const sec of doc.sections) {
    if (!sec.visible) continue;
    lines.push(`## ${sec.title}`);
    if (sec.type === "timeline" && sec.items) {
      for (const item of sec.items) {
        if (!item.visible) continue;
        const head = [item.org, item.role, item.date, item.location].filter(Boolean).join(" | ");
        if (head) lines.push(`### ${head}`);
        if (item.content.trim()) lines.push(item.content.trim());
        lines.push("");
      }
    } else if (sec.content?.trim()) {
      lines.push(sec.content.trim());
      lines.push("");
    }
  }
  return lines.join("\n").trim() + "\n";
}

export function parseImportedBackup(raw: string): ResumeDocument | null {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.profile || !Array.isArray(parsed.sections)) return null;
    return normalizeResume({
      ...parsed,
      id: `res_${Date.now().toString(36)}`,
      updatedAt: Date.now(),
    });
  } catch {
    return null;
  }
}
