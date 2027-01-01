"use client";
// The PDF block in the editor: a card with the first page and the file name;
// a click opens the viewer. A 3D file (#384) gets a card that opens the 3D
// viewer (components/model-viewer.tsx); three.js loads only then. A DXF or
// DWG drawing gets the same card for the drawing viewer. Video,
// audio and embeds keep their normal output.
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { DOMSerializer } from "@tiptap/pm/model";
import type { Node as TiptapNode } from "@tiptap/core";
import { FileHtml, FilePdf } from "@phosphor-icons/react";
import { PdfThumbnail, openPdf } from "./pdf-viewer";
import { openHtml } from "./html-viewer";
import { SheetCard } from "./sheet-card";
import { OfficeCard } from "./office-card";
import { useT } from "./i18n";

function PdfCard({ node, selected }: NodeViewProps) {
  const t = useT();
  const { src, title, width } = node.attrs as { src: string; title: string; width: number };
  return (
    <NodeViewWrapper
      className={`pdf-block${selected ? " is-selected" : ""}`}
      data-pdf={src}
      data-title={title}
      style={width && width !== 100 ? { width: `${width}%` } : undefined}
      contentEditable={false}
    >
      <button
        type="button"
        className="pdf-card"
        onClick={() => openPdf(src, title || "PDF")}
        aria-label={t(`PDF „${title || "PDF"}“ öffnen`, `Open PDF “${title || "PDF"}”`)}
      >
        <PdfThumbnail src={src} width={260} />
        <span className="pdf-card-name">
          <FilePdf size={16} /> {title || "PDF"}
        </span>
      </button>
    </NodeViewWrapper>
  );
}

function HtmlCard({ node, selected }: NodeViewProps) {
  const t = useT();
  const { src, title } = node.attrs as { src: string; title: string };
  const name = title || "HTML";
  return (
    <NodeViewWrapper className={`html-block${selected ? " is-selected" : ""}`} data-html-file="true" data-title={title} contentEditable={false}>
      <button type="button" className="model-card html-card" onClick={() => openHtml(src, name)} aria-label={t(`Vorschau von „${name}“ öffnen`, `Open preview of “${name}”`)}>
        <span className="model-card-icon" aria-hidden>
          <FileHtml size={30} weight="duotone" />
        </span>
        <span className="model-card-text">
          <span className="model-card-name">{name}</span>
          <small>HTML · {t("Vorschau öffnen", "Open preview")}</small>
        </span>
      </button>
    </NodeViewWrapper>
  );
}

export function withPdfView<T extends TiptapNode>(media: T): T {
  return media.extend({
    addNodeView() {
      const pdf = ReactNodeViewRenderer(PdfCard);
      const html = ReactNodeViewRenderer(HtmlCard);
      const sheet = ReactNodeViewRenderer(SheetCard);
      const office = ReactNodeViewRenderer(OfficeCard);
      return (props) => {
        if (props.node.attrs.kind === "pdf") return pdf(props);
        if (props.node.attrs.kind === "html") return html(props);
        if (props.node.attrs.kind === "sheet") return sheet(props);
        if (props.node.attrs.kind === "office") return office(props);
        // Everything else exactly as the schema renders it.
        const spec = props.node.type.spec.toDOM!(props.node);
        const { dom } = DOMSerializer.renderSpec(document, spec);
        return { dom };
      };
    },
  }) as T;
}
