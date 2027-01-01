"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "@phosphor-icons/react";
import { useT } from "./i18n";
import { renderPage, type PdfDocument } from "./pdf-viewer";

export type PageSize = { width: number; height: number };
export type Rect = { left: number; top: number; width: number; height: number };
export type PdfNoticeText = { text: string; error?: boolean };

export const pageScale = (page: PageSize, cssWidth: number) => (page.width > 0 ? cssWidth / page.width : 1);

export function clientToPage(clientX: number, clientY: number, rect: Rect, page: PageSize) {
  return {
    x: ((clientX - rect.left) * page.width) / (rect.width || 1),
    y: ((clientY - rect.top) * page.height) / (rect.height || 1),
  };
}

export function canvasSize(page: PageSize, cssWidth: number, dpr: number, maxRatio = 2) {
  const ratio = Math.min(dpr || 1, maxRatio);
  const scale = pageScale(page, cssWidth) * ratio;
  return { width: Math.floor(page.width * scale), height: Math.floor(page.height * scale), scale, ratio };
}

const aspectOf = (size: PageSize | null | undefined) => (size ? `${size.width} / ${size.height}` : undefined);

export function useFirstPageSize(doc: PdfDocument | null): PageSize | null | undefined {
  const [size, setSize] = useState<{ doc: PdfDocument; size: PageSize | null } | null>(null);
  useEffect(() => {
    if (!doc) return;
    let alive = true;
    doc
      .getPage(1)
      .then((page) => {
        const { width, height } = page.getViewport({ scale: 1 });
        if (alive) setSize({ doc, size: width > 0 && height > 0 ? { width, height } : null });
      })
      .catch(() => alive && setSize({ doc, size: null }));
    return () => {
      alive = false;
    };
  }, [doc]);
  if (!doc) return null;
  return size && size.doc === doc ? size.size : undefined;
}

export function ViewerPage({
  doc,
  number,
  width,
  overlay,
  placeholder,
}: {
  doc: PdfDocument;
  number: number;
  width: number;
  overlay?: (size: PageSize) => ReactNode;
  placeholder?: PageSize | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(number <= 2);
  const [size, setSize] = useState<PageSize | null>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el || visible) return;
    const io = new IntersectionObserver(([entry]) => entry.isIntersecting && setVisible(true), { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible || !canvas.current) return;
    let alive = true;
    const aside = document.createElement("canvas");
    renderPage(doc, number, aside, width)
      .then(() => {
        const el = canvas.current;
        if (!alive || !el || !aside.width) return;
        el.width = aside.width;
        el.height = aside.height;
        el.getContext("2d")?.drawImage(aside, 0, 0);
        aside.width = aside.height = 0;
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [doc, number, width, visible]);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    doc
      .getPage(number)
      .then((page) => {
        const { width: w, height: h } = page.getViewport({ scale: 1 });
        if (alive) setSize({ width: w, height: h });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [doc, number, visible]);
  return (
    <div className="pdf-page-wrap" data-page={number} style={{ width }}>
      <canvas ref={canvas} className="pdf-page" data-page={number} style={{ width, aspectRatio: aspectOf(size ?? placeholder) }} />
      {size && overlay?.(size)}
    </div>
  );
}

export function PdfNotice({ notice, onDismiss }: { notice: PdfNoticeText | null; onDismiss: () => void }) {
  const t = useT();
  if (!notice) return null;
  return (
    <p className={`pdf-viewer-notice${notice.error ? " is-error" : ""}`} role={notice.error ? "alert" : "status"}>
      {notice.text}
      <button type="button" aria-label={t("Hinweis schließen", "Dismiss")} onClick={onDismiss}>
        <X size={14} />
      </button>
    </p>
  );
}

export function currentPageOf(scroller: HTMLElement | null) {
  if (!scroller) return 1;
  const pages = [...scroller.querySelectorAll<HTMLElement>(".pdf-page-wrap")];
  const middle = scroller.scrollTop + scroller.clientHeight / 3;
  const page = pages.findLast((p) => p.offsetTop <= middle);
  return Number(page?.dataset.page || 1);
}

export function scrollToPage(scroller: HTMLElement | null, number: number, behavior: ScrollBehavior = "auto") {
  const page = scroller?.querySelector<HTMLElement>(`.pdf-page-wrap[data-page="${number}"]`);
  if (!scroller || !page) return false;
  scroller.scrollTo({ top: Math.max(0, page.offsetTop - 12), behavior });
  return true;
}
