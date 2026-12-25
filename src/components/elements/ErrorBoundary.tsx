"use client";

import React from "react";
import { AlertTriangle, Copy, RotateCcw, Check } from "lucide-react";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  stack: string;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "", stack: "", copied: false };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      message: error?.message || String(error),
      stack: error?.stack || "",
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[Pelagic ErrorBoundary]", error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    const isZh =
      typeof document !== "undefined" &&
      (document.documentElement.lang?.startsWith("zh") ||
        window.localStorage?.getItem("browzarr-lang") === "zh");

    const diag = `Pelagic Error: ${this.state.message}\n${this.state.stack}`;

    return (
      <div className="fixed inset-0 z-[200] flex items-center justify-center bg-background/85 backdrop-blur-xl p-6">
        <div className="w-full max-w-md rounded-2xl border border-border bg-popover/95 p-6 shadow-2xl text-popover-foreground space-y-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="space-y-1 min-w-0">
              <h2 className="text-sm font-semibold">
                {isZh ? "视图渲染出现异常" : "View encountered an error"}
              </h2>
              <p className="text-xs text-muted-foreground break-words font-mono">
                {this.state.message}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(diag).catch(() => {});
                this.setState({ copied: true });
                setTimeout(() => this.setState({ copied: false }), 1500);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium hover:bg-muted cursor-pointer transition-colors"
            >
              {this.state.copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
              {isZh ? "复制诊断信息" : "Copy Diagnostics"}
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90 cursor-pointer transition-opacity"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {isZh ? "重新加载视图" : "Reload View"}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
