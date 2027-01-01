"use client";

import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Eye,
  EyeSlash,
  FileText,
  LockKey,
  LockKeyOpen,
  Sparkle,
  X,
} from "@phosphor-icons/react";
import {
  PRIVATE_CAPABILITIES,
  type PrivateCapabilityDef,
  type PrivateCapabilityId,
} from "@/lib/privacy-capabilities";
import { api } from "@/components/ui";

export function capabilityIcon(icon: PrivateCapabilityDef["icon"]) {
  switch (icon) {
    case "studio":
      return Sparkle;
    case "resume":
    default:
      return FileText;
  }
}

export function PrivacyVaultControl({
  unlocked,
  activeCapability,
  onRequestUnlock,
  onLock,
  onOpenCapability,
}: {
  unlocked: boolean;
  activeCapability: PrivateCapabilityId | null;
  onRequestUnlock: () => void;
  onLock: () => void;
  onOpenCapability: (id: PrivateCapabilityId) => void;
}) {
  return (
    <div className="privacy-vault-box" data-testid="privacy-vault">
      <button
        type="button"
        role="switch"
        aria-checked={unlocked}
        className={`privacy-vault-row${unlocked ? " unlocked" : ""}`}
        onClick={() => (unlocked ? onLock() : onRequestUnlock())}
        title={unlocked ? "点击关闭并隐藏全部隐私能力" : "点击输入密码解锁隐私能力"}
      >
        <span className="privacy-vault-label">
          {unlocked ? (
            <LockKeyOpen size={15} weight="fill" style={{ color: "var(--blue, #2563eb)" }} />
          ) : (
            <LockKey size={15} />
          )}
          <span>隐私能力</span>
        </span>
        <span className={`privacy-vault-switch${unlocked ? " on" : ""}`} aria-hidden="true" />
      </button>

      {unlocked && (
        <div className="privacy-vault-list" role="group" aria-label="隐私能力列表">
          {PRIVATE_CAPABILITIES.map((cap) => {
            const Icon = capabilityIcon(cap.icon);
            const isActive = activeCapability === cap.id;
            return (
              <button
                key={cap.id}
                type="button"
                className={`privacy-cap-btn${isActive ? " active" : ""}`}
                onClick={() => onOpenCapability(cap.id)}
                title={cap.description}
              >
                <Icon size={15} />
                <span>{cap.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PrivacyUnlockDialog({
  open,
  workspaceId,
  onClose,
  onUnlocked,
}: {
  open: boolean;
  workspaceId: string;
  onClose: () => void;
  onUnlocked: (token: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword("");
      setShowPwd(false);
      setError(null);
      setSubmitting(false);
      return;
    }
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api<{ ok: true; token: string }>("/api/privacy/verify", {
        workspaceId,
        password,
      });
      setPassword("");
      onUnlocked(res.token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "验证失败，请重试";
      setError(msg);
      requestAnimationFrame(() => inputRef.current?.select());
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="privacy-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="解锁隐私能力"
      onClick={onClose}
    >
      <form
        className="privacy-modal-card"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="privacy-modal-head">
          <h3 className="privacy-modal-title">
            <LockKey size={18} weight="duotone" style={{ color: "var(--blue, #2563eb)" }} />
            <span>解锁隐私能力</span>
          </h3>
          <button
            type="button"
            className="privacy-input-eye"
            style={{ position: "static" }}
            onClick={onClose}
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>

        <p className="privacy-modal-desc">
          请输入 NekoDeck 登录密码解锁隐私能力。解锁仅在当前页面内存生效，关闭开关或刷新页面后自动隐藏锁定。
        </p>

        <div className="privacy-input-wrap">
          <input
            ref={inputRef}
            type={showPwd ? "text" : "password"}
            className="privacy-input"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError(null);
            }}
            placeholder="输入密码"
            autoComplete="current-password"
            disabled={submitting}
          />
          <button
            type="button"
            className="privacy-input-eye"
            onClick={() => setShowPwd((v) => !v)}
            aria-label={showPwd ? "隐藏密码" : "显示密码"}
            tabIndex={-1}
          >
            {showPwd ? <EyeSlash size={15} /> : <Eye size={15} />}
          </button>
        </div>

        {error && <p className="privacy-modal-error" role="alert">{error}</p>}

        <div className="privacy-modal-actions">
          <button type="button" className="privacy-btn" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="submit"
            className="privacy-btn privacy-btn-primary"
            disabled={submitting || !password.trim()}
          >
            {submitting ? "验证中…" : "确认解锁"}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
