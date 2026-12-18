import { createHash } from "node:crypto";
import { z } from "zod";
import { id, one, run } from "./db";
import { HttpError } from "./auth";
import { ct } from "./content-locale";
import { instanceSettings } from "./instance-settings";
import { dispatchMail, mailAppUrl, mailConfig, mailEscape, queueMail, sendMailNow } from "./mail";
import {
  DEFAULT_PULSE_EMAIL_CONFIG,
  PULSE_ALERT_SEVERITIES,
  PULSE_EMAIL_MODES,
  pulseSeverityRank,
  type PulseAlertSeverity,
  type PulseAlertView,
  type PulseEmailConfig,
  type PulseEmailMode,
  type PulseMetric,
  type PulseStatus,
  type PulseTrackSummary,
} from "./pulse-shared";

const MAX_RECIPIENTS = 10;
const MAX_COOLDOWN_SEC = 7 * 86_400;
const MAX_HTML_REPORT_CHARS = 36_000;
const DELIVERY_RETENTION_MS = 90 * 86_400_000;

export const PULSE_EMAIL_ADDR_RE = /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]+$/;

export function normalizeRecipientList(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[\s,;]+/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== "string") continue;
    const addr = item.trim().toLowerCase();
    if (!addr || addr.length > 254 || !PULSE_EMAIL_ADDR_RE.test(addr)) continue;
    if (seen.has(addr)) continue;
    seen.add(addr);
    out.push(addr);
    if (out.length >= MAX_RECIPIENTS) break;
  }
  return out;
}

export function normalizePulseEmailConfig(raw: unknown): PulseEmailConfig {
  let obj: Record<string, unknown> = {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }

  const mode: PulseEmailMode =
    typeof obj.mode === "string" && (PULSE_EMAIL_MODES as readonly string[]).includes(obj.mode)
      ? (obj.mode as PulseEmailMode)
      : DEFAULT_PULSE_EMAIL_CONFIG.mode;
  const minSeverity: PulseAlertSeverity =
    typeof obj.minSeverity === "string" && (PULSE_ALERT_SEVERITIES as readonly string[]).includes(obj.minSeverity)
      ? (obj.minSeverity as PulseAlertSeverity)
      : DEFAULT_PULSE_EMAIL_CONFIG.minSeverity;
  const cooldownRaw = typeof obj.cooldownSec === "number" && Number.isFinite(obj.cooldownSec) ? Math.round(obj.cooldownSec) : 0;
  const cooldownSec = Math.max(0, Math.min(MAX_COOLDOWN_SEC, cooldownRaw));

  return {
    enabled: Boolean(obj.enabled),
    recipients: normalizeRecipientList(obj.recipients),
    mode,
    minSeverity,
    cooldownSec,
    includeReport: obj.includeReport === undefined ? DEFAULT_PULSE_EMAIL_CONFIG.includeReport : Boolean(obj.includeReport),
  };
}

const emailAddrSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .refine((v) => PULSE_EMAIL_ADDR_RE.test(v), "Invalid e-mail address.");

export const pulseEmailPatchSchema = z.object({
  enabled: z.boolean().optional(),
  recipients: z.array(emailAddrSchema).max(MAX_RECIPIENTS).optional(),
  mode: z.enum(PULSE_EMAIL_MODES).optional(),
  minSeverity: z.enum(PULSE_ALERT_SEVERITIES).optional(),
  cooldownSec: z.number().int().min(0).max(MAX_COOLDOWN_SEC).optional(),
  includeReport: z.boolean().optional(),
});

export function mergePulseEmailConfig(current: PulseEmailConfig, patch: z.infer<typeof pulseEmailPatchSchema>): PulseEmailConfig {
  return {
    enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
    recipients: patch.recipients !== undefined ? normalizeRecipientList(patch.recipients) : current.recipients,
    mode: patch.mode !== undefined ? patch.mode : current.mode,
    minSeverity: patch.minSeverity !== undefined ? patch.minSeverity : current.minSeverity,
    cooldownSec: patch.cooldownSec !== undefined ? Math.max(0, Math.min(MAX_COOLDOWN_SEC, patch.cooldownSec)) : current.cooldownSec,
    includeReport: patch.includeReport !== undefined ? patch.includeReport : current.includeReport,
  };
}

// ---- Markdown -> Email-Safe Inline HTML Renderer ----

function safeHeader(s: string): string {
  return s.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

function renderInlineMarkdown(raw: string): string {
  // Protect inline code spans first so bold/link patterns don't mutate code content.
  const codeTokens: string[] = [];
  let text = raw.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codeTokens.length;
    codeTokens.push(
      `<code style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;background:#f1efe9;color:#1d1c22;padding:1px 5px;border-radius:4px;border:1px solid #e6e2d8">${mailEscape(code)}</code>`,
    );
    return `\u0000CODE${idx}\u0000`;
  });

  // Escape everything outside code spans before applying safe inline markup.
  text = mailEscape(text);

  // Markdown links: only allow http:// or https:// URLs.
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label: string, url: string) => {
    return `<a href="${url}" style="color:#3b3fd8;text-decoration:underline">${label}</a>`;
  });

  // Bold & italic
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");

  // Restore code tokens
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, i: string) => codeTokens[Number(i)] || "");
  return text;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function parseTableAlignments(line: string): Array<"left" | "center" | "right"> {
  return splitTableRow(line).map((c) => {
    if (c.startsWith(":") && c.endsWith(":")) return "center";
    if (c.endsWith(":")) return "right";
    return "left";
  });
}

function calloutStyle(kind: string): { border: string; bg: string; labelColor: string } {
  switch (kind.toUpperCase()) {
    case "CAUTION":
      return { border: "#dc2626", bg: "#fef2f2", labelColor: "#991b1b" };
    case "WARNING":
      return { border: "#d97706", bg: "#fffbeb", labelColor: "#92400e" };
    case "IMPORTANT":
      return { border: "#3b3fd8", bg: "#eef2ff", labelColor: "#312e81" };
    case "TIP":
      return { border: "#059669", bg: "#ecfdf5", labelColor: "#065f46" };
    default:
      return { border: "#6b7280", bg: "#f9fafb", labelColor: "#374151" };
  }
}

function renderMarkdownBlocks(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push(`<hr style="border:0;border-top:1px solid #e6e2d8;margin:16px 0">`);
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(
        `<pre style="margin:0 0 12px;padding:10px 12px;background:#f5f3ee;border:1px solid #e6e2d8;border-radius:6px;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5;color:#1d1c22">${mailEscape(buf.join("\n"))}</pre>`,
      );
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const size = level === 1 ? 19 : level === 2 ? 16 : level === 3 ? 14 : 13;
      out.push(
        `<h${level + 1} style="margin:18px 0 10px;font-size:${size}px;line-height:1.35;font-weight:700;color:#1d1c22">${renderInlineMarkdown(headingMatch[2])}</h${level + 1}>`,
      );
      i++;
      continue;
    }

    // Blockquote / GitHub-style Callout (> [!IMPORTANT])
    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      let calloutKind = "NOTE";
      if (qLines.length > 0) {
        const tag = qLines[0].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
        if (tag) {
          calloutKind = tag[1].toUpperCase();
          qLines.shift();
        }
      }
      const st = calloutStyle(calloutKind);
      const innerHtml = qLines
        .map((l) => l.trim())
        .reduce<string[][]>(
          (groups, l) => {
            if (!l) {
              if (groups[groups.length - 1].length > 0) groups.push([]);
            } else {
              groups[groups.length - 1].push(l);
            }
            return groups;
          },
          [[]],
        )
        .filter((g) => g.length > 0)
        .map((g) => `<p style="margin:0 0 6px;line-height:1.55">${g.map(renderInlineMarkdown).join("<br>")}</p>`)
        .join("");

      out.push(
        `<div style="margin:0 0 14px;padding:12px 14px;border-left:4px solid ${st.border};background:${st.bg};border-radius:0 8px 8px 0;color:${st.labelColor};font-size:13px">${innerHtml}</div>`,
      );
      continue;
    }

    // GFM Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(lines[i]);
      const aligns = parseTableAlignments(lines[i + 1]);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      const ths = headers
        .map(
          (h, idx) =>
            `<th style="text-align:${aligns[idx] || "left"};padding:8px 9px;border-bottom:2px solid #dcd7cc;background:#f6f4ef;font-size:12px;font-weight:700;color:#3f3c47;white-space:nowrap">${renderInlineMarkdown(h)}</th>`,
        )
        .join("");
      const trs = bodyRows
        .map((row, rIdx) => {
          const bg = rIdx % 2 === 1 ? "#faf9f6" : "#ffffff";
          const tds = headers
            .map((_, idx) => {
              const cell = row[idx] ?? "";
              return `<td style="text-align:${aligns[idx] || "left"};padding:8px 9px;border-bottom:1px solid #ece8df;font-size:12.5px;line-height:1.45;vertical-align:top;color:#1d1c22">${renderInlineMarkdown(cell)}</td>`;
            })
            .join("");
          return `<tr style="background:${bg}">${tds}</tr>`;
        })
        .join("");
      out.push(
        `<div style="margin:0 0 14px;overflow-x:auto"><table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse;border:1px solid #e6e2d8;border-radius:8px;background:#ffffff"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`,
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i++;
      }
      out.push(
        `<ul style="margin:0 0 12px;padding-left:20px;font-size:13.5px;line-height:1.55;color:#1d1c22">${items
          .map((item) => `<li style="margin:0 0 5px">${renderInlineMarkdown(item)}</li>`)
          .join("")}</ul>`,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      out.push(
        `<ol style="margin:0 0 12px;padding-left:20px;font-size:13.5px;line-height:1.55;color:#1d1c22">${items
          .map((item) => `<li style="margin:0 0 5px">${renderInlineMarkdown(item)}</li>`)
          .join("")}</ol>`,
      );
      continue;
    }

    // Plain paragraph (collect contiguous non-structural lines)
    const pLines: string[] = [];
    while (i < lines.length) {
      const t = lines[i].trim();
      if (
        !t ||
        t.startsWith("#") ||
        t.startsWith(">") ||
        t.startsWith("```") ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(t) ||
        /^[-*+]\s+/.test(t) ||
        /^\d+\.\s+/.test(t) ||
        (t.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(t);
      i++;
    }
    if (pLines.length > 0) {
      out.push(`<p style="margin:0 0 10px;font-size:13.5px;line-height:1.6;color:#1d1c22">${pLines.map(renderInlineMarkdown).join("<br>")}</p>`);
    }
  }

  return out.join("\n");
}

/**
 * Renders Flowplan Pulse Markdown (including GFM tables, GitHub callouts, and
 * `<details><summary>` sections) into XSS-safe, email-client-friendly HTML.
 */
export function renderPulseMarkdownHtml(rawMarkdown: string): { html: string; truncated: boolean } {
  const normalized = rawMarkdown.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return { html: "", truncated: false };

  let truncated = false;
  let source = normalized;
  if (source.length > MAX_HTML_REPORT_CHARS) {
    source = source.slice(0, MAX_HTML_REPORT_CHARS);
    // Avoid cutting inside an open <details> block awkwardly
    const lastBreak = source.lastIndexOf("\n\n");
    if (lastBreak > MAX_HTML_REPORT_CHARS * 0.7) source = source.slice(0, lastBreak);
    truncated = true;
  }

  // Split out <details><summary>...</summary>...</details> blocks so Gmail/Apple Mail
  // display them cleanly as structured collapsible-style cards (Gmail strips <details>).
  const detailsRe = /<details>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi;
  const parts: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = detailsRe.exec(source)) !== null) {
    const before = source.slice(cursor, match.index).trim();
    if (before) parts.push(renderMarkdownBlocks(before));
    const summaryText = match[1].trim();
    const innerMd = match[2].trim();
    parts.push(
      `<div style="margin:14px 0;border:1px solid #e6e2d8;border-radius:8px;overflow:hidden;background:#ffffff">` +
        `<div style="padding:9px 12px;background:#f6f4ef;border-bottom:1px solid #e6e2d8;font-size:13px;font-weight:700;color:#2e2b36">${renderInlineMarkdown(summaryText)}</div>` +
        `<div style="padding:12px 14px">${renderMarkdownBlocks(innerMd)}</div>` +
        `</div>`,
    );
    cursor = match.index + match[0].length;
  }
  const rest = source.slice(cursor).replace(/<\/?details>|<\/?summary>/gi, "").trim();
  if (rest) parts.push(renderMarkdownBlocks(rest));

  return { html: parts.join("\n"), truncated };
}

function statusBadgeStyle(status: PulseStatus): { label: string; bg: string; color: string; border: string } {
  switch (status) {
    case "error":
      return { label: "ERROR", bg: "#fef2f2", color: "#b91c1c", border: "#fecaca" };
    case "warn":
      return { label: "WARN", bg: "#fffbeb", color: "#b45309", border: "#fde68a" };
    case "attention":
      return { label: "ACTION", bg: "#eef2ff", color: "#3730a3", border: "#c7d2fe" };
    case "pending":
      return { label: "PENDING", bg: "#f3f4f6", color: "#4b5563", border: "#e5e7eb" };
    default:
      return { label: "OK", bg: "#ecfdf5", color: "#047857", border: "#a7f3d0" };
  }
}

function severityStyle(sev: PulseAlertSeverity): { tag: string; border: string; bg: string; color: string } {
  switch (sev) {
    case "error":
      return { tag: "ERROR", border: "#dc2626", bg: "#fef2f2", color: "#991b1b" };
    case "warn":
      return { tag: "WARN", border: "#d97706", bg: "#fffbeb", color: "#92400e" };
    case "action":
      return { tag: "ACTION", border: "#2563eb", bg: "#eff6ff", color: "#1e40af" };
    default:
      return { tag: "INFO", border: "#6b7280", bg: "#f9fafb", color: "#374151" };
  }
}

function metricToneColor(tone?: PulseMetric["tone"]): string {
  switch (tone) {
    case "ok":
      return "#047857";
    case "warn":
      return "#b45309";
    case "error":
      return "#b91c1c";
    case "accent":
      return "#3b3fd8";
    default:
      return "#1d1c22";
  }
}

export async function buildPulseEmailMessage(input: {
  track: PulseTrackSummary;
  alerts: PulseAlertView[];
  reportMarkdown: string;
  includeReport: boolean;
  isTest?: boolean;
  alertsOnly?: boolean;
}): Promise<{ subject: string; text: string; html: string; fromName: string }> {
  const { track, alerts, reportMarkdown, includeReport, isTest, alertsOnly } = input;
  const instName = (await instanceSettings()).name || "Flowplan";
  const trackLabel = track.shortName || track.name || track.slug;
  const baseUrl = mailAppUrl();
  const trackUrl = track.portfolioEnabled
    ? `${baseUrl}/#ic?track=${encodeURIComponent(track.slug)}`
    : `${baseUrl}/?pulse=${encodeURIComponent(track.slug)}#home`;
  const portfolioUrl = track.portfolioEnabled
    ? `${baseUrl}/#ic?track=${encodeURIComponent(track.slug)}&tab=desk`
    : `${baseUrl}/?pulse=${encodeURIComponent(track.slug)}&tab=portfolio#home`;

  // Crisp, scannable subject line
  const metricPill = track.primaryMetric?.value ? ` · ${track.primaryMetric.value}` : "";
  let subjectCore: string;
  if (alertsOnly && alerts.length > 0) {
    const extra = alerts.length > 1 ? ` (+${alerts.length - 1})` : "";
    subjectCore = `[${trackLabel}] ${alerts[0].title}${extra}`;
  } else if (track.headline) {
    subjectCore = `[${trackLabel}${metricPill}] ${track.headline}`;
  } else if (alerts.length > 0) {
    subjectCore = `[${trackLabel}${metricPill}] ${alerts[0].title}`;
  } else {
    subjectCore = `[${trackLabel}${metricPill}] ${track.name}`;
  }
  const subject = safeHeader(isTest ? `[Test] ${subjectCore}` : subjectCore).slice(0, 180);

  // Plain-text body
  const textParts: string[] = [
    `${track.name}${track.group ? ` (${track.group})` : ""} — ${track.effectiveStatus.toUpperCase()}`,
  ];
  if (track.headline) textParts.push(track.headline);
  if (track.metrics.length > 0) {
    textParts.push(
      track.metrics
        .slice(0, 6)
        .map((m) => `• ${m.label}: ${m.value}${m.delta ? ` (${m.delta})` : ""}`)
        .join("\n"),
    );
  }
  if (alerts.length > 0) {
    textParts.push(
      "Alerts:\n" +
        alerts
          .map((a) => `[${a.severity.toUpperCase()}] ${a.title}${a.detail ? `\n  ${a.detail}` : ""}`)
          .join("\n"),
    );
  }
  if (track.nextAction) {
    textParts.push(
      `Next Action: ${track.nextAction.title}${track.nextAction.detail ? ` — ${track.nextAction.detail}` : ""}`,
    );
  }
  if (includeReport && reportMarkdown.trim()) {
    const plainMd = reportMarkdown.replace(/<\/?details>|<\/?summary>/gi, "").trim();
    textParts.push("---\n" + (plainMd.length > 18_000 ? plainMd.slice(0, 18_000) + "\n…(see Flowplan for full report)" : plainMd));
  }
  textParts.push(`Open in ${instName}: ${trackUrl}`);
  const text = textParts.join("\n\n") + "\n";

  // HTML body
  const badge = statusBadgeStyle(track.effectiveStatus);
  const metricsToShow = track.metrics.length > 0 ? track.metrics.slice(0, 4) : track.primaryMetric ? [track.primaryMetric] : [];
  const metricsHtml =
    metricsToShow.length > 0
      ? `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:separate;border-spacing:8px 0;margin:0 -8px 16px"><tr>${metricsToShow
          .map(
            (m) =>
              `<td style="background:#f8f7f3;border:1px solid #e6e2d8;border-radius:8px;padding:10px 12px;vertical-align:top">` +
              `<div style="font-size:11px;color:#736f7d;margin:0 0 4px">${mailEscape(m.label)}</div>` +
              `<div style="font-size:15px;font-weight:700;color:${metricToneColor(m.tone)}">${mailEscape(m.value)}</div>` +
              (m.delta ? `<div style="font-size:11.5px;color:#736f7d;margin-top:2px">${mailEscape(m.delta)}</div>` : "") +
              `</td>`,
          )
          .join("")}</tr></table>`
      : "";

  const alertsHtml =
    alerts.length > 0
      ? `<div style="margin:0 0 16px">${alerts
          .map((a) => {
            const s = severityStyle(a.severity);
            return (
              `<div style="margin:0 0 8px;padding:10px 12px;border-left:4px solid ${s.border};background:${s.bg};border-radius:0 8px 8px 0">` +
              `<div style="font-size:13px;font-weight:700;color:${s.color};margin:0 0 3px">` +
              `<span style="display:inline-block;font-size:10px;letter-spacing:0.04em;padding:1px 5px;border-radius:4px;background:#ffffff;border:1px solid ${s.border};color:${s.color};margin-right:6px;vertical-align:1px">${s.tag}</span>` +
              `${mailEscape(a.title)}</div>` +
              (a.detail ? `<div style="font-size:12.5px;line-height:1.5;color:#2e2b36">${mailEscape(a.detail).replace(/\n/g, "<br>")}</div>` : "") +
              `</div>`
            );
          })
          .join("")}</div>`
      : "";

  const nextActionHtml = track.nextAction
    ? `<div style="margin:0 0 16px;padding:10px 12px;background:#f5f6ff;border:1px solid #d7dbff;border-radius:8px">` +
      `<div style="font-size:11px;font-weight:700;color:#3b3fd8;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:3px">Next Action</div>` +
      `<div style="font-size:13.5px;font-weight:700;color:#1d1c22">${mailEscape(track.nextAction.title)}</div>` +
      (track.nextAction.detail ? `<div style="font-size:12.5px;color:#4a4654;margin-top:3px;line-height:1.5">${mailEscape(track.nextAction.detail)}</div>` : "") +
      `</div>`
    : "";

  let reportHtml = "";
  if (includeReport && reportMarkdown.trim()) {
    const rendered = renderPulseMarkdownHtml(reportMarkdown);
    reportHtml =
      `<div style="margin-top:16px;padding-top:16px;border-top:1px solid #e6e2d8">${rendered.html}` +
      (rendered.truncated
        ? `<p style="margin:12px 0 0;font-size:12px;color:#736f7d"><em>${mailEscape(ct("Der vollständige Bericht ist in Flowplan verfügbar.", "Full report truncated for e-mail — open Flowplan to read everything."))}</em></p>`
        : "") +
      `</div>`;
  }

  const extraLinks = (track.links || [])
    .slice(0, 4)
    .map(
      (l) =>
        `<a href="${mailEscape(l.url)}" style="display:inline-block;margin:0 8px 6px 0;color:#3b3fd8;font-size:12.5px;text-decoration:underline">${mailEscape(l.label)}</a>`,
    )
    .join("");

  const stamp = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";

  const html =
    `<!doctype html><html><body style="margin:0;padding:0;background:#f4f2ec;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',Helvetica,Arial,sans-serif;color:#1d1c22">` +
    `<div style="max-width:720px;margin:0 auto;padding:24px 16px">` +
    `<div style="background:#ffffff;border:1px solid #e6e2d8;border-radius:12px;padding:22px 24px">` +
    `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;margin-bottom:14px"><tr>` +
    `<td style="font-size:13px;font-weight:700;color:#3b3fd8">${mailEscape(instName)} · Pulse${track.group ? ` / ${mailEscape(track.group)}` : ""}</td>` +
    `<td style="text-align:right"><span style="display:inline-block;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:${badge.bg};color:${badge.color};border:1px solid ${badge.border}">${badge.label}</span></td>` +
    `</tr></table>` +
    `<h1 style="margin:0 0 8px;font-size:20px;line-height:1.3;color:#1d1c22">${mailEscape(track.name)}${isTest ? ` <span style="font-size:13px;font-weight:500;color:#736f7d">(Test)</span>` : ""}</h1>` +
    (track.headline ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.55;color:#3f3c47;font-weight:600">${mailEscape(track.headline)}</p>` : "") +
    metricsHtml +
    alertsHtml +
    nextActionHtml +
    reportHtml +
    `<div style="margin-top:22px;padding-top:16px;border-top:1px solid #ece8df">` +
    `<a href="${mailEscape(trackUrl)}" style="display:inline-block;background:#3b3fd8;color:#ffffff;padding:10px 16px;border-radius:8px;text-decoration:none;font-size:13px;font-weight:600;margin-right:8px">${mailEscape(track.portfolioEnabled ? ct("In Flowplan öffnen & Order verbuchen", "Open in Flowplan & log fill") : ct("In Flowplan öffnen", "Open in Flowplan"))}</a>` +
    (track.portfolioEnabled
      ? `<a href="${mailEscape(portfolioUrl)}" style="display:inline-block;background:#f5f6ff;color:#3b3fd8;border:1px solid #c7d2fe;padding:9px 14px;border-radius:8px;text-decoration:none;font-size:13px;font-weight:600">${mailEscape(ct("Depot & Watchlist", "Portfolio & Watchlist"))}</a>`
      : "") +
    (extraLinks ? `<div style="margin-top:10px">${extraLinks}</div>` : "") +
    `</div>` +
    `</div>` +
    `<p style="margin:14px 4px 0;font-size:11.5px;color:#8a8691;line-height:1.5">${mailEscape(instName)} Pulse (${mailEscape(track.slug)}) · ${mailEscape(stamp)} · ${mailEscape(baseUrl)}</p>` +
    `</div></body></html>`;

  return { subject, text, html, fromName: `${trackLabel} · ${instName}` };
}

function reportContentFingerprint(track: PulseTrackSummary, reportMarkdown: string): string {
  return createHash("sha256")
    .update(`${track.effectiveStatus}\n${track.headline}\n${track.primaryMetric?.value || ""}\n${reportMarkdown.slice(0, 4000)}`)
    .digest("hex")
    .slice(0, 20);
}

/**
 * Evaluates a track's per-track email notification settings after a Pulse ingest
 * and enqueues + immediately dispatches at most ONE unified e-mail per ingest.
 */
export async function dispatchPulseEmailsForIngest(input: {
  track: PulseTrackSummary;
  runId: string;
  hasChanges: boolean;
  reportMarkdown: string;
}): Promise<{ queued: number; reason: string }> {
  const { track, runId, hasChanges, reportMarkdown } = input;
  if (!mailConfig()) return { queued: 0, reason: "smtp_not_configured" };
  if (track.muted || track.archived) return { queued: 0, reason: "track_muted_or_archived" };

  const cfg = track.email;
  if (!cfg.enabled || cfg.recipients.length === 0) return { queued: 0, reason: "disabled" };

  const nowMs = Date.now();
  const minRank = pulseSeverityRank(cfg.minSeverity);
  const qualifyingAlerts = track.activeAlerts.filter((a) => pulseSeverityRank(a.severity) >= minRank);

  // Dedupe alerts by (track_id, 'alert', alert.key) fingerprint + optional cooldown.
  const freshAlerts: PulseAlertView[] = [];
  for (const alert of qualifyingAlerts) {
    const prev = await one<{ fingerprint: string; sent_at: number }>(
      `SELECT fingerprint, sent_at FROM pulse_mail_deliveries
       WHERE track_id=? AND kind='alert' AND dedupe_key=?
       ORDER BY sent_at DESC LIMIT 1`,
      track.id,
      alert.key,
    );
    if (prev) {
      if (prev.fingerprint === alert.fingerprint) continue;
      if (cfg.cooldownSec > 0 && nowMs - Number(prev.sent_at) < cfg.cooldownSec * 1000) continue;
    }
    freshAlerts.push(alert);
  }

  let shouldSend = false;
  let alertsOnlyMail = false;

  if (cfg.mode === "alerts_only") {
    shouldSend = freshAlerts.length > 0;
    alertsOnlyMail = true;
  } else if (cfg.mode === "every_change") {
    if (freshAlerts.length > 0) {
      shouldSend = true;
    } else if (hasChanges) {
      const prevReport = await one<{ fingerprint: string; sent_at: number }>(
        `SELECT fingerprint, sent_at FROM pulse_mail_deliveries
         WHERE track_id=? AND kind='report' AND dedupe_key='report'
         ORDER BY sent_at DESC LIMIT 1`,
        track.id,
      );
      const fp = reportContentFingerprint(track, reportMarkdown);
      const inCooldown = prevReport && cfg.cooldownSec > 0 && nowMs - Number(prevReport.sent_at) < cfg.cooldownSec * 1000;
      const sameContent = prevReport && prevReport.fingerprint === fp;
      shouldSend = !inCooldown && !sameContent;
    }
  } else {
    // all_runs
    if (freshAlerts.length > 0) {
      shouldSend = true;
    } else {
      const prevReport = await one<{ sent_at: number }>(
        `SELECT sent_at FROM pulse_mail_deliveries
         WHERE track_id=? AND kind='report' AND dedupe_key='report'
         ORDER BY sent_at DESC LIMIT 1`,
        track.id,
      );
      const inCooldown = prevReport && cfg.cooldownSec > 0 && nowMs - Number(prevReport.sent_at) < cfg.cooldownSec * 1000;
      shouldSend = !inCooldown;
    }
  }

  if (!shouldSend) return { queued: 0, reason: "filtered_or_deduped" };

  // Build ONE unified email (prioritize freshAlerts when in alerts_only mode, or all active alerts in briefing mode).
  const alertsToDisplay = alertsOnlyMail ? freshAlerts : track.activeAlerts;
  const msg = await buildPulseEmailMessage({
    track,
    alerts: alertsToDisplay,
    reportMarkdown,
    includeReport: cfg.includeReport,
    alertsOnly: alertsOnlyMail,
  });

  let queued = 0;
  for (const to of cfg.recipients) {
    if (await queueMail(to, msg.subject, msg.text, msg.html, { fromName: msg.fromName })) {
      queued++;
    }
  }
  if (queued === 0) return { queued: 0, reason: "queue_failed" };

  const recipientsJson = JSON.stringify(cfg.recipients);
  const reportFp = reportContentFingerprint(track, reportMarkdown);

  if (!alertsOnlyMail) {
    await run(
      `INSERT INTO pulse_mail_deliveries(id,track_id,kind,dedupe_key,fingerprint,recipients_json,subject,sent_at)
       VALUES(?,?,?,?,?,?,?,?)`,
      id(),
      track.id,
      "report",
      "report",
      reportFp,
      recipientsJson,
      msg.subject,
      nowMs,
    );
  }
  for (const alert of freshAlerts) {
    await run(
      `INSERT INTO pulse_mail_deliveries(id,track_id,kind,dedupe_key,fingerprint,recipients_json,subject,sent_at)
       VALUES(?,?,?,?,?,?,?,?)`,
      id(),
      track.id,
      "alert",
      alert.key,
      alert.fingerprint,
      recipientsJson,
      msg.subject,
      nowMs,
    );
  }

  // Prune old delivery logs (>90 days)
  await run("DELETE FROM pulse_mail_deliveries WHERE track_id=? AND sent_at<?", track.id, nowMs - DELIVERY_RETENTION_MS);

  // Trigger immediate SMTP flush instead of waiting for the 60s mail worker tick.
  void dispatchMail();
  return { queued, reason: `queued:${runId}` };
}

export async function sendDirectPulseTestEmail(input: {
  track: PulseTrackSummary;
  recipients: string[];
  reportMarkdown: string;
  includeReport: boolean;
}): Promise<{ ok: true; sent: number; recipients: string[]; subject: string }> {
  const recipients = normalizeRecipientList(input.recipients);
  if (recipients.length === 0) {
    throw new HttpError(400, ct("Mindestens eine gültige E-Mail-Adresse angeben.", "Please enter at least one valid e-mail address."));
  }
  const msg = await buildPulseEmailMessage({
    track: input.track,
    alerts: input.track.activeAlerts,
    reportMarkdown: input.reportMarkdown,
    includeReport: input.includeReport,
    isTest: true,
  });

  for (const to of recipients) {
    await sendMailNow({
      to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      fromName: msg.fromName,
    });
  }

  await run(
    `INSERT INTO pulse_mail_deliveries(id,track_id,kind,dedupe_key,fingerprint,recipients_json,subject,sent_at)
     VALUES(?,?,?,?,?,?,?,?)`,
    id(),
    input.track.id,
    "test",
    "test",
    "",
    JSON.stringify(recipients),
    msg.subject,
    Date.now(),
  );

  return { ok: true, sent: recipients.length, recipients, subject: msg.subject };
}
