"use client";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { Check, Code, Copy, Eye, MagnifyingGlassPlus } from "@phosphor-icons/react";
import { Marked, type Token, type Tokens } from "marked";
import { useT } from "../i18n";

const marked = new Marked({ gfm: true, breaks: true });

const safeHref = (href: string) => {
  const clean = (href || "").trim();
  if (/^(https?:|mailto:|\/api\/files\/|\/#)/i.test(clean)) return clean;
  return null;
};

const safeImgSrc = (href: string) => {
  const clean = (href || "").trim();
  if (/^(\/api\/files\/[A-Za-z0-9-]+|https?:\/\/)/i.test(clean)) return clean;
  return null;
};

const unescapeHtml = (text: string) =>
  text.replace(
    /&(amp|lt|gt|quot|#39);/g,
    (_, entity: string) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[entity] || entity,
  );

function MermaidBlock({ code }: { code: string }) {
  const t = useT();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const mod = await import("mermaid");
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: document.documentElement.dataset.theme === "dark" ? "dark" : "neutral",
        });
        const rendered = await mermaid.render(`agent-mmd-${uid}-${Date.now()}`, code);
        if (active) {
          setSvg(rendered.svg);
          setError("");
        }
      } catch (e) {
        if (active) {
          setSvg("");
          setError(String(e instanceof Error ? e.message : e));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [code, uid]);

  return (
    <div className="agent-md-diagram">
      <div className="agent-md-diagram-bar">
        <span>Mermaid</span>
        <button
          type="button"
          className="ghost-btn agent-mini-btn"
          onClick={() => setShowSource((v) => !v)}
        >
          {showSource ? <Eye size={13} /> : <Code size={13} />}
          <span>{showSource ? t("Vorschau", "Preview") : t("Quellcode", "Source")}</span>
        </button>
      </div>
      {!showSource && svg ? (
        <div
          className="agent-md-diagram-canvas"
          // Rendered by mermaid with securityLevel="strict"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="agent-md-diagram-fallback">
          {error && !showSource && <p className="agent-md-diagram-err">{error}</p>}
          <CodeBlock text={code} lang="mermaid" />
        </div>
      )}
    </div>
  );
}

function CodeBlock({ text, lang }: { text: string; lang?: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <div className="ai-md-code agent-md-code">
      {lang && <span className="agent-md-code-lang">{lang}</span>}
      <pre>
        <code>{text}</code>
      </pre>
      <button
        type="button"
        className="icon-button ai-md-code-copy"
        aria-label={copied ? t("Kopiert", "Copied") : t("Code kopieren", "Copy code")}
        title={copied ? t("Kopiert", "Copied") : t("Code kopieren", "Copy code")}
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(
            () => setCopied(true),
            () => {},
          );
        }}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
    </div>
  );
}

function renderInline(
  tokens: Token[] | undefined,
  onOpenImage: ((img: { src: string; alt: string }) => void) | undefined,
  prefix: string,
): ReactNode[] {
  return (tokens || []).map((token, i) => {
    const key = `${prefix}.${i}`;
    switch (token.type) {
      case "strong":
        return <strong key={key}>{renderInline((token as Tokens.Strong).tokens, onOpenImage, key)}</strong>;
      case "em":
        return <em key={key}>{renderInline((token as Tokens.Em).tokens, onOpenImage, key)}</em>;
      case "del":
        return <del key={key}>{renderInline((token as Tokens.Del).tokens, onOpenImage, key)}</del>;
      case "codespan":
        return <code key={key}>{(token as Tokens.Codespan).text}</code>;
      case "br":
        return <br key={key} />;
      case "image": {
        const img = token as Tokens.Image;
        const src = safeImgSrc(img.href);
        if (!src) return <Fragment key={key}>{img.text || img.href}</Fragment>;
        return (
          <button
            key={key}
            type="button"
            className="agent-md-image-btn"
            onClick={() => onOpenImage?.({ src, alt: img.text || "image" })}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={img.text || "image"} loading="lazy" />
            <span className="agent-md-image-zoom">
              <MagnifyingGlassPlus size={14} />
            </span>
          </button>
        );
      }
      case "link": {
        const link = token as Tokens.Link;
        const href = safeHref(link.href);
        const label = renderInline(link.tokens, onOpenImage, key);
        if (!href) return <Fragment key={key}>{label}</Fragment>;
        const external = /^https?:|^mailto:/i.test(href);
        return (
          <a
            key={key}
            href={href}
            target={external ? "_blank" : undefined}
            rel={external ? "noopener noreferrer" : undefined}
          >
            {label}
          </a>
        );
      }
      case "text": {
        const txt = token as Tokens.Text;
        return txt.tokens?.length ? (
          <Fragment key={key}>{renderInline(txt.tokens, onOpenImage, key)}</Fragment>
        ) : (
          <Fragment key={key}>{unescapeHtml(txt.text)}</Fragment>
        );
      }
      case "escape":
        return <Fragment key={key}>{(token as Tokens.Escape).text}</Fragment>;
      default:
        return <Fragment key={key}>{unescapeHtml(token.raw)}</Fragment>;
    }
  });
}

function renderBlocks(
  tokens: Token[],
  onOpenImage: ((img: { src: string; alt: string }) => void) | undefined,
  prefix: string,
): ReactNode[] {
  return tokens.map((token, i) => {
    const key = `${prefix}-${i}`;
    switch (token.type) {
      case "space":
        return null;
      case "heading": {
        const h = token as Tokens.Heading;
        const Tag = h.depth <= 2 ? "h3" : h.depth === 3 ? "h4" : "h5";
        return <Tag key={key}>{renderInline(h.tokens, onOpenImage, key)}</Tag>;
      }
      case "paragraph":
        return <p key={key}>{renderInline((token as Tokens.Paragraph).tokens, onOpenImage, key)}</p>;
      case "list": {
        const list = token as Tokens.List;
        const items = list.items.map((item, j) => (
          <li key={`${key}.${j}`}>
            {item.task && <input type="checkbox" checked={!!item.checked} readOnly disabled aria-hidden="true" />}
            {renderBlocks(item.tokens, onOpenImage, `${key}.${j}`)}
          </li>
        ));
        return list.ordered ? (
          <ol key={key} start={typeof list.start === "number" && list.start !== 1 ? list.start : undefined}>
            {items}
          </ol>
        ) : (
          <ul key={key}>{items}</ul>
        );
      }
      case "blockquote":
        return <blockquote key={key}>{renderBlocks((token as Tokens.Blockquote).tokens, onOpenImage, key)}</blockquote>;
      case "code": {
        const code = token as Tokens.Code;
        const lang = (code.lang || "").trim().split(/\s+/)[0].toLowerCase();
        if (lang === "mermaid") {
          return <MermaidBlock key={key} code={code.text} />;
        }
        return <CodeBlock key={key} text={code.text} lang={lang || undefined} />;
      }
      case "hr":
        return <hr key={key} />;
      case "table": {
        const table = token as Tokens.Table;
        return (
          <div key={key} className="ai-md-table">
            <table>
              <thead>
                <tr>
                  {table.header.map((cell, j) => (
                    <th key={j}>{renderInline(cell.tokens, onOpenImage, `${key}.h${j}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, j) => (
                      <td key={j}>{renderInline(cell.tokens, onOpenImage, `${key}.${r}.${j}`)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "text": {
        const txt = token as Tokens.Text;
        return (
          <Fragment key={key}>
            {txt.tokens?.length ? renderInline(txt.tokens, onOpenImage, key) : unescapeHtml(txt.text)}
          </Fragment>
        );
      }
      default:
        return <p key={key}>{unescapeHtml(token.raw)}</p>;
    }
  });
}

export function AgentMarkdown({
  text,
  onOpenImage,
}: {
  text: string;
  onOpenImage?: (img: { src: string; alt: string }) => void;
}) {
  let tokens: Token[];
  try {
    tokens = marked.lexer(text || "");
  } catch {
    return (
      <div className="ai-md agent-md">
        <pre>{text}</pre>
      </div>
    );
  }
  return <div className="ai-md agent-md">{renderBlocks(tokens, onOpenImage, "am")}</div>;
}
