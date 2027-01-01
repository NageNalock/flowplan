"use client";
import { useT } from "./i18n";
import { useEffect, useRef } from "react";
import { revealSpoiler } from "./link-preview";
import { mountDiagram } from "@/lib/mermaid-render";
import { renderMathInto } from "@/lib/math-render-lazy";
import { enhanceCodeBlock } from "./code-block-static";
import { tr } from "@/lib/locale-tag";
import { finishDocumentHtml, wrapTables } from "@/lib/document-html";
import { decorateLinkIcons, setLinkTargetPages } from "./page-link-icons-store";
// Callers provide server-sanitized HTML. Generated math is never stored as document content.
export function ReadOnlyDocument({
  html,
  className = "",
  shareToken,
  pageId,
  title = "",
  captionNumbers = false,
  linkPages,
}: {
  // Published pages: the pages of the publication, for the icons of links
  // between them (#96). In the app the sidebar's pages are known already.
  linkPages?: { id: string; icon: string; kind: string }[];
  html: string;
  // The page numbers the captions of images, tables and code blocks.
  captionNumbers?: boolean;
  className?: string;
  // Published pages: block extensions are asked for through the link.
  shareToken?: string;
  // In the app: the page, for the workspace's block extensions.
  pageId?: string;
  title?: string;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    // Right-to-left blocks and footnotes (numbers, list at the end).
    finishDocumentHtml(root, { captionNumbers });
    wrapTables(root);
    // Page links: the target's own icon in front (#96).
    if (linkPages) setLinkTargetPages(linkPages, "share");
    const undecorate = decorateLinkIcons(root);
    const diagrams = Array.from(
      root.querySelectorAll<HTMLElement>("[data-mermaid]"),
    ).map((element) => mountDiagram(element, element.dataset.mermaid || ""));
    for (const element of root.querySelectorAll<HTMLElement>("[data-math]")) {
      renderMathInto(element, element.dataset.math || "", element.tagName === "SPAN");
    }
    // Flow diagrams (#427): drawn from their text.
    const flows = Array.from(root.querySelectorAll<HTMLElement>("[data-flow-diagram]"));
    if (flows.length)
      void import("@/lib/flow-diagram").then(({ flowSourceSvg }) => {
        for (const element of flows) element.innerHTML = flowSourceSvg(element.dataset.flowDiagram || "", { unit: element.dataset.flowUnit || "" });
      });
    // Dashboard numbers: fetched for whoever reads the page ("–" without access).
    const metrics = Array.from(root.querySelectorAll<HTMLElement>("[data-metric]"));
    const metricHandles: { destroy(): void }[] = [];
    let unmounted = false;
    if (metrics.length)
      void import("./metric-view").then(({ mountMetric, parseMetric }) => {
        if (unmounted) return;
        for (const element of metrics) metricHandles.push(mountMetric(element, parseMetric(element.dataset.metric), { editable: false }));
      });
    for (const image of root.querySelectorAll("img")) image.loading = "lazy";
    // Code blocks: highlighting, line numbers, preview and collapsing
    // (components/code-block-static.ts).
    const codeHandles = Array.from(root.querySelectorAll<HTMLElement>("pre > code")).map((code) => enhanceCodeBlock(code, () => unmounted));
    // Embedded database tables: search and sort by column in the browser.
    for (const embed of root.querySelectorAll<HTMLElement>(".public-embed")) {
      const table = embed.querySelector("table");
      const body = table?.querySelector("tbody");
      if (!table || !body || embed.dataset.interactive) continue;
      embed.dataset.interactive = "true";
      const rows = Array.from(body.querySelectorAll("tr"));
      const search = document.createElement("input");
      search.type = "search";
      search.placeholder = t("In dieser Ansicht suchen …", "Search in this view …");
      search.setAttribute("aria-label", "Eingebettete Ansicht durchsuchen");
      search.className = "public-embed-search";
      search.addEventListener("input", () => {
        const term = search.value.trim().toLocaleLowerCase("de");
        for (const row of rows)
          row.hidden =
            !!term && !row.textContent?.toLocaleLowerCase("de").includes(term);
      });
      table.before(search);
      table.querySelectorAll("th").forEach((th, column) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "public-embed-sort";
        button.textContent = th.textContent;
        th.setAttribute("aria-sort", "none");
        th.replaceChildren(button);
        button.addEventListener("click", () => {
          const ascending = th.getAttribute("aria-sort") !== "ascending";
          table
            .querySelectorAll("th")
            .forEach((other) => other.setAttribute("aria-sort", "none"));
          th.setAttribute("aria-sort", ascending ? "ascending" : "descending");
          const text = (row: Element) =>
            row.children[column]?.textContent?.trim() || "";
          rows.sort((a, b) => {
            const x = text(a),
              y = text(b);
            const nx = Number(x.replace(/\./g, "").replace(",", ".")),
              ny = Number(y.replace(/\./g, "").replace(",", "."));
            const order =
              x && y && !isNaN(nx) && !isNaN(ny)
                ? nx - ny
                : x.localeCompare(y, "de", { numeric: true });
            return ascending ? order : -order;
          });
          body.append(...rows);
        });
      });
    }
    return () => {
      undecorate();
      codeHandles.forEach((stop) => stop());
      diagrams.forEach((cancel) => cancel());
      unmounted = true;
      metricHandles.forEach((handle) => handle.destroy());
    };
  }, [html, shareToken, pageId, title, captionNumbers, linkPages]);
  return (
    <div
      ref={ref}
      className={`document-editor ${className}`}
      // In the app the page-wide handler already reacted (and prevented).
      onClick={(event) => {
        if (!event.defaultPrevented) revealSpoiler(event);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
