import { useShallow } from "zustand/shallow"
import { X } from "lucide-react"
import { Field, FieldLabel } from "@/components/ui/field"
import { Progress } from "@/components/ui/progress"
import { useGlobalStore } from "@/stores/GlobalStore"
import { translateStatus, useT } from "@/lib/i18n"
import { abortActiveLoad } from "@/lib/loadAbort"

export function Loading() {
  const { progress, status, setStatus, setProgress } = useGlobalStore(
    useShallow(s => ({ progress: s.progress, status: s.status, setStatus: s.setStatus, setProgress: s.setProgress }))
  )
  const { t } = useT()
  const zh = t.plot === "绘图"

  if (!status) return null

  const indeterminate = !progress || progress <= 0

  const handleCancel = () => {
    abortActiveLoad()
    setStatus(null)
    setProgress(0)
  }

  return (
    <div className="fixed top-32 sm:top-12 right-4 z-50 w-56 sm:w-76 rounded-xl border border-border/60 bg-popover/85 backdrop-blur-xl px-3 py-2.5 shadow-lg">
      <Field className="w-full gap-1.5">
        <FieldLabel htmlFor="progress-loading" className="text-xs flex items-center gap-1.5">
          <span className="truncate">{translateStatus(status, t)}</span>
          <span className="ml-auto tabular-nums text-muted-foreground shrink-0">
            {indeterminate ? (zh ? "读取中…" : "Reading…") : `${progress}%`}
          </span>
          <button
            type="button"
            onClick={handleCancel}
            title={zh ? "取消加载" : "Cancel loading"}
            aria-label={zh ? "取消加载" : "Cancel loading"}
            className="ml-0.5 h-4 w-4 shrink-0 rounded inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/70 transition-colors cursor-pointer"
          >
            <X className="size-3" />
          </button>
        </FieldLabel>
        {indeterminate ? (
          <div className="relative h-2 w-full overflow-hidden rounded-full bg-primary/20">
            <div className="absolute inset-y-0 left-0 w-2/5 rounded-full bg-primary/85 animate-pulse" style={{ transform: "translateX(75%)" }} />
          </div>
        ) : (
          <Progress value={progress} id="progress-loading" />
        )}
      </Field>
    </div>
  )
}