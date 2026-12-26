export interface AdaptiveResetMetrics {
  /** Angular separation between current and target camera directions (radians). */
  angleRad: number;
  /** Absolute log-scale zoom/distance difference |ln(end / start)|. */
  zoomDelta: number;
  /** Normalized pan/target offset delta (0 = centered, >= 1 = far offscreen). */
  panNorm: number;
  /** Combined normalized motion magnitude in [0, +inf). */
  motion: number;
  /** Smooth adaptive animation duration in milliseconds. */
  durationMs: number;
  /** Subtle midpoint zoom-out pull-back ratio (0 when already near target). */
  arcBreath: number;
}

export const DEFAULT_NAN_COLOR = "#EBEAEA";

/**
 * Computes a silky, motion-proportional camera reset duration & subtle orbital pull-back
 * from the actual current pose to the target default pose (eliminating jarring cuts).
 */
export function computeAdaptiveResetMetrics(params: {
  angleRad: number;
  startScale: number;
  endScale: number;
  panNorm: number;
  isSphere?: boolean;
}): AdaptiveResetMetrics {
  const angleRad = Math.max(0, Math.min(Math.PI, Number.isFinite(params.angleRad) ? params.angleRad : 0));
  const safeStart = Math.max(1e-4, Number.isFinite(params.startScale) ? params.startScale : 1);
  const safeEnd = Math.max(1e-4, Number.isFinite(params.endScale) ? params.endScale : 1);
  const zoomDelta = Math.abs(Math.log(safeEnd / safeStart));
  const panNorm = Math.max(0, Number.isFinite(params.panNorm) ? params.panNorm : 0);

  const angleNorm = angleRad / Math.PI; // 0 .. 1
  const zoomNorm = zoomDelta / 1.25; // ~1 for a ~3.5x zoom change
  const motion = Math.max(angleNorm, zoomNorm, Math.min(1.5, panNorm));

  let durationMs: number;
  if (motion < 0.015) {
    durationMs = 260;
  } else {
    // Non-linear ease curve: crisp ~480-700ms for small nudges, graceful ~1050-1380ms for 180° turns
    const eased = Math.pow(Math.min(1, motion), 0.72);
    durationMs = Math.round(440 + eased * 940);
  }

  // Only add a gentle Google-Earth-style midpoint pull-back when sweeping across a wide globe arc
  // and not already executing a large zoom transition.
  const arcBreath =
    params.isSphere && angleRad > (65 * Math.PI) / 180 && zoomDelta < 0.45
      ? Math.min(0.11, ((angleRad - (65 * Math.PI) / 180) / ((115 * Math.PI) / 180)) * 0.11)
      : 0;

  return { angleRad, zoomDelta, panNorm, motion, durationMs, arcBreath };
}

/**
 * Logarithmic interpolation between two positive zoom/distance values so perceived zoom speed
 * feels constant across large magnifications.
 */
export function lerpLogScale(start: number, end: number, t: number): number {
  const s = Math.max(1e-4, start);
  const e = Math.max(1e-4, end);
  return Math.exp(Math.log(s) + (Math.log(e) - Math.log(s)) * t);
}

/**
 * Determines whether a camera reset should migrate a stored `nanColor` to `#EBEAEA`
 * during schema upgrade (preserves user-customized colors).
 */
export function resolveMigratedNanColor(
  savedColor: unknown,
  schemaVersion: number
): string {
  const isHex = typeof savedColor === "string" && /^#[0-9a-f]{3,8}$/i.test(savedColor.trim());
  const normalized = isHex ? savedColor.trim() : "";
  if (schemaVersion < 5) {
    if (!normalized || normalized.toLowerCase() === "#d8dce2") {
      return DEFAULT_NAN_COLOR;
    }
  }
  return normalized || DEFAULT_NAN_COLOR;
}
