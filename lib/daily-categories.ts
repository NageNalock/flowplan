// Client- & server-safe definitions for Daily TODO categories (Areas).
import { z } from "zod";

export const DAILY_CATEGORY_COLORS = ["blue", "amber", "green", "rose", "indigo", "gray"] as const;
export type DailyCategoryColor = (typeof DAILY_CATEGORY_COLORS)[number];

export const dailyCategorySchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/i),
  name: z.string().trim().min(1).max(32),
  color: z.enum(DAILY_CATEGORY_COLORS).default("blue"),
});

export type DailyCategory = z.infer<typeof dailyCategorySchema>;

export const DEFAULT_DAILY_CATEGORIES_ZH: DailyCategory[] = [
  { id: "work", name: "工作", color: "blue" },
  { id: "life", name: "生活", color: "amber" },
  { id: "study", name: "学习", color: "green" },
];

export const DEFAULT_DAILY_CATEGORIES_EN: DailyCategory[] = [
  { id: "work", name: "Work", color: "blue" },
  { id: "life", name: "Life", color: "amber" },
  { id: "study", name: "Study", color: "green" },
];

export const DEFAULT_DAILY_CATEGORIES_DE: DailyCategory[] = [
  { id: "work", name: "Arbeit", color: "blue" },
  { id: "life", name: "Privat", color: "amber" },
  { id: "study", name: "Lernen", color: "green" },
];

export function defaultDailyCategories(locale?: string): DailyCategory[] {
  if (locale === "zh") return DEFAULT_DAILY_CATEGORIES_ZH.map((c) => ({ ...c }));
  if (locale === "de") return DEFAULT_DAILY_CATEGORIES_DE.map((c) => ({ ...c }));
  return DEFAULT_DAILY_CATEGORIES_EN.map((c) => ({ ...c }));
}

export function resolveDailyCategories(raw: DailyCategory[] | undefined | null, locale?: string): DailyCategory[] {
  if (Array.isArray(raw) && raw.length > 0) return raw;
  return defaultDailyCategories(locale);
}

/**
 * Maps a category color key strictly to Flowplan's Paper & Ink CSS tokens
 * (defined in app/globals.css for both light and dark modes).
 */
export function categoryColorVars(color: DailyCategoryColor | string | undefined): { fg: string; bg: string } {
  switch (color) {
    case "blue":
      return { fg: "var(--chip-blue-fg)", bg: "var(--chip-blue-bg)" };
    case "amber":
      return { fg: "var(--chip-yellow-fg)", bg: "var(--chip-yellow-bg)" };
    case "green":
      return { fg: "var(--chip-green-fg)", bg: "var(--chip-green-bg)" };
    case "rose":
      return { fg: "var(--chip-red-fg)", bg: "var(--chip-red-bg)" };
    case "indigo":
      return { fg: "var(--blue)", bg: "var(--blue-light)" };
    case "gray":
    default:
      return { fg: "var(--chip-gray-fg)", bg: "var(--chip-gray-bg)" };
  }
}

/**
 * Generates a URL-/attribute-safe category id from a user-entered name.
 */
export function makeCategoryId(name: string, existingIds: Set<string>): string {
  const ascii = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const base = ascii || `cat-${Date.now().toString(36)}`;
  let candidate = base;
  let i = 2;
  while (existingIds.has(candidate)) {
    candidate = `${base.slice(0, 32)}-${i++}`;
  }
  return candidate;
}

/**
 * Parses an optional leading `#categoryName ` or `#categoryId ` tag from
 * quick-add input, returning the matched category id and cleaned text.
 */
export function parseCategoryTagPrefix(
  rawText: string,
  categories: readonly DailyCategory[],
): { categoryId: string | null; cleanText: string } {
  const trimmed = rawText.trim();
  const match = trimmed.match(/^#([^\s#]{1,32})\s+(.+)$/);
  if (!match) return { categoryId: null, cleanText: trimmed };
  const token = match[1].toLowerCase();
  const rest = match[2].trim();
  if (!rest) return { categoryId: null, cleanText: trimmed };
  const found = categories.find(
    (c) => c.id.toLowerCase() === token || c.name.toLowerCase() === token,
  );
  if (!found) return { categoryId: null, cleanText: trimmed };
  return { categoryId: found.id, cleanText: rest };
}
