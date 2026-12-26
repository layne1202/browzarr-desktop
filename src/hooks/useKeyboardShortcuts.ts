"use client";
import { useEffect } from "react";
import { useGlobalStore } from "@/stores/GlobalStore";
import { usePlotStore } from "@/stores/PlotStore";
import { useImageExportStore } from "@/stores/ImageExportStore";
import { performFullReset } from "@/lib/resetState";
import { getAxisIndices } from "@/hooks/useAxisIndices";

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}

/**
 * Global keyboard shortcuts for fast scientific inspection:
 * - R: full reset (camera, sections, slices, transect, ranges, CRS, diff)
 * - Space: play / pause animation (3D/4D data)
 * - ArrowLeft / ArrowRight: step backward / forward 1 frame
 * - Ctrl+S / Cmd+S: high-DPI PNG export
 * - Esc: layered close (Metadata -> Diff -> OceanPanel -> CrossSection -> Transect -> Probe)
 */
export function useKeyboardShortcuts() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "?") {
        if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        const p = usePlotStore.getState();
        p.setShowShortcutsModal(!p.showShortcutsModal);
        return;
      }

      const g = useGlobalStore.getState();
      if (!g.plotOn) return;

      // Ctrl+S / Cmd+S works everywhere (even if focus is inside inputs)
      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        const ex = useImageExportStore.getState();
        ex.EnableExport();
        ex.ExportImg();
        return;
      }

      if (e.key === "Escape") {
        const p = usePlotStore.getState();
        // Let UpdateModal handle its own Escape so it can guard mid-download dismissal
        if (p.showUpdateModal) return;
        if (p.showCommandPalette) {
          e.preventDefault();
          p.setShowCommandPalette(false);
          return;
        }
        if (p.showArrayGrid) {
          e.preventDefault();
          p.setShowArrayGrid(false);
          return;
        }
        if (p.showSplitCompare) {
          e.preventDefault();
          p.setShowSplitCompare(false);
          return;
        }
        if (p.showPythonExportModal) {
          e.preventDefault();
          p.setShowPythonExportModal(false);
          return;
        }
        if (p.showAboutModal) {
          e.preventDefault();
          p.setShowAboutModal(false);
          return;
        }
        if (p.showFeedbackModal) {
          e.preventDefault();
          p.setShowFeedbackModal(false);
          return;
        }
        if (p.showShortcutsModal) {
          e.preventDefault();
          p.setShowShortcutsModal(false);
          return;
        }
        if (p.profileViewer?.active) {
          e.preventDefault();
          p.setProfileViewer({ varName: null, active: false });
          return;
        }
        if (p.showMetaModal) {
          e.preventDefault();
          p.setShowMetaModal(false);
          return;
        }
        if (p.showDiffModal) {
          e.preventDefault();
          p.setShowDiffModal(false);
          return;
        }
        if (p.showOceanPanel) {
          e.preventDefault();
          p.setShowOceanPanel(false);
          return;
        }
        if (p.showCrossSection) {
          e.preventDefault();
          p.closeCrossSection();
          return;
        }
        if (p.transectMode) {
          e.preventDefault();
          p.setTransectMode(false);
          return;
        }
        if (p.probePinned) {
          e.preventDefault();
          p.setProbePinned(false);
          p.setProbeInfo(null);
          return;
        }
        // Let Electron handle Escape -> exit fullscreen when no overlay is open
        return;
      }

      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;

      const p = usePlotStore.getState();
      const anyModalOpen =
        p.showMetaModal ||
        p.showDiffModal ||
        p.showCommandPalette ||
        p.showArrayGrid ||
        p.showSplitCompare ||
        p.showPythonExportModal ||
        p.showAboutModal ||
        p.showUpdateModal ||
        p.showFeedbackModal ||
        Boolean(p.profileViewer?.active);
      if (anyModalOpen) return;

      if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        performFullReset();
        return;
      }

      if (g.isFlat || g.dataShape.length < 3) return;
      const { zIdx } = getAxisIndices();
      const zLen = g.axisDimArrays[zIdx]?.length ?? g.dataShape[0] ?? 1;
      if (zLen <= 1) return;

      if (e.code === "Space") {
        e.preventDefault();
        if (!p.animate && (p.plotType === "volume" || p.plotType === "point-cloud")) {
          p.setPlotType("flat");
          p.setUseOrtho(true);
        }
        p.setAnimate(!p.animate);
        return;
      }

      const step = 1 / Math.max(zLen - 1, 1);
      if (e.key === "ArrowRight") {
        e.preventDefault();
        p.setAnimate(false);
        const next = p.animProg + step;
        p.setAnimProg(next > 1.0001 ? 0 : Math.min(1, next));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        p.setAnimate(false);
        const prev = p.animProg - step;
        p.setAnimProg(prev < -0.0001 ? 1 : Math.max(0, prev));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
