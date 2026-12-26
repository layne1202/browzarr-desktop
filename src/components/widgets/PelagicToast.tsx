"use client";

import React from "react";
import { Check, Info, AlertTriangle } from "lucide-react";
import { useToastStore } from "@/lib/toast";

export const PelagicToast: React.FC = () => {
  const message = useToastStore((s) => s.message);
  const kind = useToastStore((s) => s.kind);
  const seq = useToastStore((s) => s.seq);

  if (!message) return null;

  const Icon = kind === "success" ? Check : kind === "warn" ? AlertTriangle : Info;
  const accent =
    kind === "success"
      ? "text-emerald-400"
      : kind === "warn"
        ? "text-amber-400"
        : "text-sky-400";

  return (
    <div
      key={seq}
      className="fixed bottom-[78px] left-1/2 -translate-x-1/2 z-[180] pointer-events-none inline-flex items-center gap-2 rounded-full border border-border/70 bg-popover/92 backdrop-blur-2xl px-3.5 py-1.5 text-xs font-medium text-popover-foreground shadow-xl animate-in fade-in slide-in-from-bottom-1 duration-200"
    >
      <Icon className={`size-3.5 shrink-0 ${accent}`} />
      <span className="whitespace-nowrap">{message}</span>
    </div>
  );
};
