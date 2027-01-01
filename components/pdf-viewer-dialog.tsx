"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowsOut,
  DownloadSimple,
  FilePdf,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  X,
} from "@phosphor-icons/react";
import { useT } from "./i18n";
import { loadPdf, type PdfDocument } from "./pdf-viewer";
import { currentPageOf, scrollToPage, useFirstPageSize, ViewerPage } from "./pdf-page";
import { useViewerDialog } from "./use-viewer-dialog";
import { stepZoom } from "@/lib/pinch-zoom";
import { usePinchZoom } from "./use-pinch-zoom";

const ZOOMS = { min: 0.5, max: 3, step: 0.25 };

export default function PdfViewerDialog({ src, title, page: startPage, onClose }: { src: string; title: string; page?: number; onClose: () => void }) {
  const t = useT();
  const [doc, setDoc] = useState<PdfDocument | null>(null);
  const [error, setError] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [fitWidth, setFitWidth] = useState(800);
  const [current, setCurrent] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    loadPdf(src)
      .then((d) => alive && setDoc(d))
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, [src]);

  const dialog = useViewerDialog((event) => {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") onClose();
    if ((event.metaKey || event.ctrlKey) && (event.key === "+" || event.key === "=")) {
      event.preventDefault();
      setZoom((z) => stepZoom(z, 1, ZOOMS.step, ZOOMS));
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "-") {
      event.preventDefault();
      setZoom((z) => stepZoom(z, -1, ZOOMS.step, ZOOMS));
    }
  });

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setFitWidth(Math.max(120, Math.min(900, (el.clientWidth || window.innerWidth) - 32)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const placeholder = useFirstPageSize(doc);
  const onScroll = useCallback(() => setCurrent(currentPageOf(scroller.current)), []);

  useEffect(() => {
    if (!doc || placeholder === undefined || !startPage || startPage < 2) return;
    const frame = requestAnimationFrame(() => scrollToPage(scroller.current, Math.min(startPage, doc.numPages)));
    return () => cancelAnimationFrame(frame);
  }, [doc, placeholder, startPage]);

  const pagesBox = useRef<HTMLDivElement>(null);
  usePinchZoom({ scroller, content: pagesBox, sheetSelector: ".pdf-page-wrap", zoom, setZoom, limits: ZOOMS });
  const width = Math.round(fitWidth * zoom);

  return (
    <div className="pdf-viewer" role="dialog" aria-modal="true" aria-label={title || "PDF"} ref={dialog} tabIndex={-1}>
      <header className="pdf-viewer-bar">
        <FilePdf size={20} />
        <strong title={title}>{title || "PDF"}</strong>
        {doc && (
          <span className="pdf-viewer-pages">
            {t(`Seite ${current} von ${doc.numPages}`, `Page ${current} of ${doc.numPages}`)}
          </span>
        )}
        <span className="pdf-viewer-actions">
          <button type="button" className="icon-button" aria-label={t("Verkleinern", "Zoom out")} title={t("Verkleinern", "Zoom out")} onClick={() => setZoom((z) => stepZoom(z, -1, ZOOMS.step, ZOOMS))}>
            <MagnifyingGlassMinus size={18} />
          </button>
          <span className="pdf-viewer-zoom">{Math.round(zoom * 100)} %</span>
          <button type="button" className="icon-button" aria-label={t("Vergrößern", "Zoom in")} title={t("Vergrößern", "Zoom in")} onClick={() => setZoom((z) => stepZoom(z, 1, ZOOMS.step, ZOOMS))}>
            <MagnifyingGlassPlus size={18} />
          </button>
          <button type="button" className="icon-button pdf-viewer-fit" aria-label={t("An Breite anpassen", "Fit to width")} title={t("An Breite anpassen", "Fit to width")} onClick={() => setZoom(1)}>
            <ArrowsOut size={18} />
          </button>
          <a className="icon-button" href={src} download={title || "document.pdf"} aria-label={t("Herunterladen", "Download")} title={t("Original herunterladen", "Download the original")}>
            <DownloadSimple size={18} />
          </a>
          <button type="button" className="icon-button" aria-label={t("Schließen", "Close")} title={t("Schließen", "Close")} onClick={onClose}>
            <X size={18} />
          </button>
        </span>
      </header>
      <div className="pdf-viewer-pages-area" ref={scroller} onScroll={onScroll}>
        {error ? (
          <p className="pdf-viewer-message" role="alert">
            {t("Das PDF ließ sich nicht anzeigen. Du kannst es herunterladen.", "The PDF could not be shown. You can download it.")}
          </p>
        ) : !doc ? (
          <p className="pdf-viewer-message" role="status">
            {t("PDF wird geladen …", "Loading PDF …")}
          </p>
        ) : (
          <div className="pdf-viewer-sheets" ref={pagesBox}>
            {Array.from({ length: doc.numPages }, (_, i) => (
              <ViewerPage key={i} doc={doc} number={i + 1} width={width} placeholder={placeholder} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
