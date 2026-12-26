"use client";

import React from "react";
import {
  getStyleCssVars,
  getVisibleTimelineItems,
  hasVisibleProfile,
  parseResumeMarkdown,
  type AtomicBlock,
  type InlineToken,
  type MarkdownBlock,
  type ResumeDocument,
  type ResumeSection,
  type TimelineItem,
} from "@/lib/resume-studio-core";

function renderInlineTokens(tokens: InlineToken[]) {
  return tokens.map((tok, i) => {
    if (tok.type === "bold") {
      return (
        <strong key={i} style={{ fontWeight: 700, color: "#111827" }}>
          {tok.text}
        </strong>
      );
    }
    if (tok.type === "code") {
      return (
        <code key={i} className="rs-inline-code">
          {tok.text}
        </code>
      );
    }
    if (tok.type === "link") {
      return (
        <a
          key={i}
          href={tok.url}
          target="_blank"
          rel="noreferrer"
          className="rs-link"
          onClick={(e) => e.stopPropagation()}
        >
          {tok.text}
        </a>
      );
    }
    return <React.Fragment key={i}>{tok.text}</React.Fragment>;
  });
}

export function RenderMdBlock({ block }: { block: MarkdownBlock }) {
  if (block.type === "bullet") {
    return (
      <div className={`rs-bullet-row rs-level-${block.level}`}>
        <span className="rs-bullet-dot">{block.level === 0 ? "•" : "◦"}</span>
        <div className="rs-bullet-text">{renderInlineTokens(block.tokens)}</div>
      </div>
    );
  }
  return <div className="rs-para">{renderInlineTokens(block.tokens)}</div>;
}

export function RenderProfileHeader({
  doc,
  interactive,
  onFocus,
}: {
  doc: ResumeDocument;
  interactive?: boolean;
  onFocus?: (sectionId: string, itemId?: string) => void;
}) {
  const { profile, style } = doc;
  const isLeft =
    style.headerAlign === "left" ||
    style.template === "modern" ||
    (profile.showAvatar && Boolean(profile.avatar));

  const contactItems: string[] = [
    profile.phone.trim(),
    profile.email.trim(),
    profile.location.trim(),
    ...profile.extras
      .filter((e) => e.value.trim())
      .map((e) => (e.label.trim() ? `${e.label.trim()}：${e.value.trim()}` : e.value.trim())),
  ].filter(Boolean);

  return (
    <div
      className={interactive ? "rs-clickable" : undefined}
      onClick={interactive && onFocus ? () => onFocus("__profile__") : undefined}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: isLeft ? "space-between" : "center",
        gap: "16px",
        paddingBottom: style.template === "modern" ? "8px" : "4px",
        borderBottom:
          style.template === "modern"
            ? `2px solid ${style.themeColor}`
            : style.template === "two-column"
              ? "1.5px solid #e5e7eb"
              : "none",
      }}
    >
      <div style={{ flex: 1, textAlign: isLeft ? "left" : "center" }}>
        {profile.name.trim() && <div className="rs-name">{profile.name.trim()}</div>}
        {profile.jobTitle.trim() && <div className="rs-job-title">{profile.jobTitle.trim()}</div>}
        {contactItems.length > 0 && (
          <div className="rs-contacts" style={{ justifyContent: isLeft ? "flex-start" : "center" }}>
            {contactItems.map((text, i) => (
              <React.Fragment key={i}>
                {i > 0 && <span className="rs-contact-sep">|</span>}
                <span>{text}</span>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>

      {profile.showAvatar && profile.avatar && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={profile.avatar}
          alt={profile.name || "头像"}
          style={{
            width: profile.avatarShape === "circle" ? "68px" : "62px",
            height: profile.avatarShape === "circle" ? "68px" : "78px",
            objectFit: "cover",
            borderRadius: profile.avatarShape === "circle" ? "9999px" : "4px",
            border: "1px solid #e5e7eb",
            flexShrink: 0,
          }}
        />
      )}
    </div>
  );
}

function RenderTimelineHeader({ item }: { item: TimelineItem }) {
  const hasRow1 = Boolean(item.org.trim() || item.date.trim());
  const hasRow2 = Boolean(item.role.trim() || item.location.trim());

  return (
    <div>
      {hasRow1 && (
        <div className="rs-entry-row1">
          <div className="rs-entry-org">{item.org.trim()}</div>
          {item.date.trim() && <div className="rs-entry-date">{item.date.trim()}</div>}
        </div>
      )}
      {hasRow2 && (
        <div className="rs-entry-row2">
          <div className="rs-entry-role">{item.role.trim()}</div>
          {item.location.trim() && <div className="rs-entry-loc">{item.location.trim()}</div>}
        </div>
      )}
    </div>
  );
}

export function RenderAtomicBlock({
  block,
  doc,
  isFirstOnPage,
  interactive,
  onFocus,
}: {
  block: AtomicBlock;
  doc: ResumeDocument;
  isFirstOnPage: boolean;
  interactive?: boolean;
  onFocus?: (sectionId: string, itemId?: string) => void;
}) {
  const padTop = isFirstOnPage ? 0 : block.spacingTop;

  if (block.kind === "header") {
    return (
      <div style={{ paddingTop: `${padTop}px` }}>
        <RenderProfileHeader doc={doc} interactive={interactive} onFocus={onFocus} />
      </div>
    );
  }

  if (block.kind === "section-timeline-first") {
    return (
      <div style={{ paddingTop: `${padTop}px` }}>
        <div
          className={`rs-sec-heading ${interactive ? "rs-clickable" : ""}`}
          onClick={interactive && onFocus ? () => onFocus(block.sectionId) : undefined}
        >
          {block.sectionTitle}
        </div>
        <div
          className={interactive ? "rs-clickable" : undefined}
          onClick={interactive && onFocus ? () => onFocus(block.sectionId, block.item.id) : undefined}
        >
          <RenderTimelineHeader item={block.item} />
          {block.firstBlock && (
            <div style={{ paddingTop: "3px" }}>
              <RenderMdBlock block={block.firstBlock} />
            </div>
          )}
        </div>
      </div>
    );
  }

  if (block.kind === "timeline-item-head") {
    return (
      <div
        style={{ paddingTop: `${padTop}px` }}
        className={interactive ? "rs-clickable" : undefined}
        onClick={interactive && onFocus ? () => onFocus(block.sectionId, block.item.id) : undefined}
      >
        <RenderTimelineHeader item={block.item} />
        {block.firstBlock && (
          <div style={{ paddingTop: "3px" }}>
            <RenderMdBlock block={block.firstBlock} />
          </div>
        )}
      </div>
    );
  }

  if (block.kind === "section-bullets-first") {
    return (
      <div style={{ paddingTop: `${padTop}px` }}>
        <div
          className={`rs-sec-heading ${interactive ? "rs-clickable" : ""}`}
          onClick={interactive && onFocus ? () => onFocus(block.sectionId) : undefined}
        >
          {block.sectionTitle}
        </div>
        <div
          className={interactive ? "rs-clickable" : undefined}
          onClick={interactive && onFocus ? () => onFocus(block.sectionId) : undefined}
        >
          <RenderMdBlock block={block.firstBlock} />
        </div>
      </div>
    );
  }

  return (
    <div
      style={{ paddingTop: `${padTop}px` }}
      className={interactive ? "rs-clickable" : undefined}
      onClick={interactive && onFocus ? () => onFocus(block.sectionId, block.itemId) : undefined}
    >
      <RenderMdBlock block={block.block} />
    </div>
  );
}

export function SingleColumnPage({
  blocks,
  doc,
  interactive,
  onFocus,
}: {
  blocks: AtomicBlock[];
  doc: ResumeDocument;
  interactive?: boolean;
  onFocus?: (sectionId: string, itemId?: string) => void;
}) {
  const vars = getStyleCssVars(doc.style) as React.CSSProperties;
  return (
    <div className={`rs-sheet rs-tpl-${doc.style.template}`} style={vars}>
      {blocks.map((block, idx) => (
        <RenderAtomicBlock
          key={block.id}
          block={block}
          doc={doc}
          isFirstOnPage={idx === 0}
          interactive={interactive}
          onFocus={onFocus}
        />
      ))}
    </div>
  );
}

function isSidebarSection(sec: ResumeSection): boolean {
  return sec.type === "bullets" || /教育|技能|证书|荣誉|语言|自我|edu|skill/i.test(sec.title);
}

function RenderFullSectionFlow({
  sec,
  interactive,
  onFocus,
  isFirst,
}: {
  sec: ResumeSection;
  interactive?: boolean;
  onFocus?: (sectionId: string, itemId?: string) => void;
  isFirst: boolean;
}) {
  if (!sec.visible) return null;

  if (sec.type === "timeline") {
    const items = getVisibleTimelineItems(sec);
    if (items.length === 0) return null;
    return (
      <div style={{ paddingTop: isFirst ? 0 : "var(--r-section-gap)" }}>
        <div
          className={`rs-sec-heading ${interactive ? "rs-clickable" : ""}`}
          onClick={interactive && onFocus ? () => onFocus(sec.id) : undefined}
        >
          {sec.title}
        </div>
        {items.map((item, idx) => {
          const mdBlocks = parseResumeMarkdown(item.content);
          const prevHadBody = idx > 0 && parseResumeMarkdown(items[idx - 1].content).length > 0;
          const gap =
            idx === 0
              ? "0px"
              : prevHadBody
                ? "var(--r-item-gap)"
                : "max(4px, calc(var(--r-item-gap) * 0.65))";
          return (
            <div
              key={item.id}
              style={{ paddingTop: gap }}
              className={interactive ? "rs-clickable" : undefined}
              onClick={interactive && onFocus ? () => onFocus(sec.id, item.id) : undefined}
            >
              <RenderTimelineHeader item={item} />
              {mdBlocks.map((b, bIdx) => (
                <div key={bIdx} style={{ paddingTop: bIdx === 0 ? "3px" : "2.5px" }}>
                  <RenderMdBlock block={b} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    );
  }

  const mdBlocks = parseResumeMarkdown(sec.content || "");
  if (mdBlocks.length === 0) return null;

  return (
    <div style={{ paddingTop: isFirst ? 0 : "var(--r-section-gap)" }}>
      <div
        className={`rs-sec-heading ${interactive ? "rs-clickable" : ""}`}
        onClick={interactive && onFocus ? () => onFocus(sec.id) : undefined}
      >
        {sec.title}
      </div>
      <div
        className={interactive ? "rs-clickable" : undefined}
        onClick={interactive && onFocus ? () => onFocus(sec.id) : undefined}
      >
        {mdBlocks.map((b, idx) => (
          <div key={idx} style={{ paddingTop: idx === 0 ? 0 : "2.5px" }}>
            <RenderMdBlock block={b} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function TwoColumnSheet({
  doc,
  interactive,
  onFocus,
  measureMode = false,
}: {
  doc: ResumeDocument;
  interactive?: boolean;
  onFocus?: (sectionId: string, itemId?: string) => void;
  measureMode?: boolean;
}) {
  const vars = getStyleCssVars(doc.style) as React.CSSProperties;
  const visibleSections = doc.sections.filter((s) => s.visible);
  let leftSections = visibleSections.filter(isSidebarSection);
  let rightSections = visibleSections.filter((s) => !isSidebarSection(s));

  if (rightSections.length === 0 && leftSections.length > 1) {
    rightSections = leftSections.slice(1);
    leftSections = leftSections.slice(0, 1);
  } else if (leftSections.length === 0 && rightSections.length > 1) {
    leftSections = rightSections.slice(0, 1);
    rightSections = rightSections.slice(1);
  }

  return (
    <div
      className={`${measureMode ? "" : "rs-sheet"} rs-tpl-two-column`}
      style={
        measureMode
          ? { width: "100%", boxSizing: "border-box" }
          : { ...vars, height: "auto", minHeight: "1123px" }
      }
    >
      {hasVisibleProfile(doc) && (
        <RenderProfileHeader doc={doc} interactive={interactive} onFocus={onFocus} />
      )}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "32% 1fr",
          gap: "22px",
          paddingTop: hasVisibleProfile(doc) ? "max(10px, var(--r-section-gap))" : 0,
          alignItems: "start",
        }}
      >
        <div
          className="rs-two-col-sidebar"
          style={{ borderRight: "1px solid #e5e7eb", paddingRight: "16px", minWidth: 0 }}
        >
          {leftSections.map((sec, idx) => (
            <RenderFullSectionFlow
              key={sec.id}
              sec={sec}
              interactive={interactive}
              onFocus={onFocus}
              isFirst={idx === 0}
            />
          ))}
        </div>
        <div style={{ minWidth: 0 }}>
          {rightSections.map((sec, idx) => (
            <RenderFullSectionFlow
              key={sec.id}
              sec={sec}
              interactive={interactive}
              onFocus={onFocus}
              isFirst={idx === 0}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
