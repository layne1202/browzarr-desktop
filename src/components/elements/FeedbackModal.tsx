"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X, MessageSquare, ExternalLink, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button-enhanced";
import { usePlotStore } from "@/stores/PlotStore";
import { useLanguageStore } from "@/lib/i18n";

export const FeedbackModal: React.FC = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const open = usePlotStore((s) => s.showFeedbackModal);
  const setOpen = usePlotStore((s) => s.setShowFeedbackModal);
  const [kind, setKind] = useState<"bug" | "feature" | "other">("bug");
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [errMsg, setErrMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setStatus("idle");
    setErrMsg("");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  if (!open || typeof document === "undefined") return null;

  const appVer = process.env.NEXT_PUBLIC_APP_VERSION || "0.10.2";
  const bridge = (window as any).browzarrDesktop;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = message.trim();
    if (!trimmed) return;
    setStatus("saving");
    setErrMsg("");
    try {
      if (bridge?.submitFeedback) {
        const res = await bridge.submitFeedback({
          type: kind,
          message: trimmed,
          contact: contact.trim(),
        });
        if (!res?.ok) throw new Error(res?.error || "Failed to save");
        setStatus("saved");
        setMessage("");
      } else {
        // Web fallback: open pre-filled GitHub Issue
        const url = `https://github.com/layne1202/pelagic/issues/new?title=${encodeURIComponent(`[${kind}] ${trimmed.slice(0, 60)}`)}&body=${encodeURIComponent(`${trimmed}\n\n---\nPelagic v${appVer}`)}`;
        window.open(url, "_blank", "noopener,noreferrer");
        setStatus("saved");
      }
    } catch (err) {
      setStatus("error");
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const ghIssueUrl = `https://github.com/layne1202/pelagic/issues/new?title=${encodeURIComponent(
    `[${kind}] ${message.trim().slice(0, 60) || "Feedback"}`
  )}&body=${encodeURIComponent(
    `${message.trim()}\n\n${contact.trim() ? `Contact: ${contact.trim()}\n` : ""}---\nPelagic v${appVer}`
  )}`;

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="w-[min(440px,94vw)] rounded-2xl border border-border/70 bg-popover/95 backdrop-blur-2xl shadow-2xl p-4 text-popover-foreground space-y-3">
        <div className="flex items-center justify-between border-b border-border/50 pb-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <MessageSquare className="size-4 text-sky-400" />
            <span>{zh ? "用户反馈" : "Send Feedback"}</span>
            <span className="text-[10px] font-mono text-muted-foreground">v{appVer}</span>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        {status === "saved" ? (
          <div className="py-6 text-center space-y-3">
            <CheckCircle2 className="size-9 text-emerald-400 mx-auto" />
            <p className="text-sm font-medium">
              {zh ? "已记录您的反馈，将在每日 20:00 汇总发送。" : "Feedback saved to local queue for the daily 20:00 digest."}
            </p>
            <div className="flex justify-center gap-2 pt-1">
              <a
                href={ghIssueUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-border bg-muted/40 hover:bg-muted text-xs font-medium transition-colors"
              >
                <ExternalLink className="size-3.5" />
                {zh ? "同步提交到 GitHub Issue" : "Also open GitHub Issue"}
              </a>
              <Button size="sm" variant="default" className="cursor-pointer" onClick={() => setOpen(false)}>
                {zh ? "完成" : "Done"}
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted/65 p-0.5">
              {(
                [
                  ["bug", zh ? "Bug 报告" : "Bug"],
                  ["feature", zh ? "功能建议" : "Feature"],
                  ["other", zh ? "其他" : "Other"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={`h-7 rounded-md font-medium cursor-pointer transition-all ${
                    kind === k ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <textarea
              required
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={
                zh
                  ? "请描述遇到的问题、数据文件名或希望新增的功能…"
                  : "Describe the issue, dataset name, or feature request…"
              }
              className="w-full rounded-xl border border-input bg-background/70 px-3 py-2 text-xs outline-none focus:ring-2 focus:ring-primary/40 resize-none"
            />

            <input
              type="text"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder={zh ? "联系方式（选填：邮箱 / 微信号）" : "Contact email (optional)"}
              className="w-full h-8 rounded-lg border border-input bg-background/70 px-3 text-xs outline-none focus:ring-2 focus:ring-primary/40"
            />

            {status === "error" && (
              <p className="text-[11px] text-rose-400">{errMsg}</p>
            )}

            <div className="flex items-center justify-between pt-1">
              <a
                href={ghIssueUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
              >
                <ExternalLink className="size-3" />
                {zh ? "通过 GitHub Issue 反馈" : "Open GitHub Issue"}
              </a>
              <div className="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="ghost" className="cursor-pointer" onClick={() => setOpen(false)}>
                  {zh ? "取消" : "Cancel"}
                </Button>
                <Button type="submit" size="sm" variant="default" className="cursor-pointer" disabled={!message.trim() || status === "saving"}>
                  {zh ? "提交反馈" : "Submit"}
                </Button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
};
