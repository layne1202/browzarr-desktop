import { describe, expect, it } from "vitest";
import {
  DEFAULT_NAN_COLOR,
  computeAdaptiveResetMetrics,
  lerpLogScale,
  resolveMigratedNanColor,
} from "@/lib/cameraTransitions";

describe("computeAdaptiveResetMetrics", () => {
  it("uses a quick gentle settle when camera is already near default", () => {
    const m = computeAdaptiveResetMetrics({
      angleRad: 0.005,
      startScale: 10,
      endScale: 10.02,
      panNorm: 0,
      isSphere: true,
    });
    expect(m.durationMs).toBe(260);
    expect(m.arcBreath).toBe(0);
  });

  it("scales duration smoothly from small nudge to 180-degree turn", () => {
    const small = computeAdaptiveResetMetrics({
      angleRad: (18 * Math.PI) / 180,
      startScale: 10,
      endScale: 10,
      panNorm: 0,
      isSphere: true,
    });
    const full = computeAdaptiveResetMetrics({
      angleRad: Math.PI,
      startScale: 10,
      endScale: 10,
      panNorm: 0,
      isSphere: true,
    });
    expect(small.durationMs).toBeGreaterThanOrEqual(450);
    expect(small.durationMs).toBeLessThan(850);
    expect(full.durationMs).toBeGreaterThan(small.durationMs);
    expect(full.durationMs).toBeLessThanOrEqual(1400);
    expect(small.arcBreath).toBe(0);
    expect(full.arcBreath).toBeGreaterThan(0.08);
  });

  it("scales duration for large zoom deltas even when angle is zero", () => {
    const m = computeAdaptiveResetMetrics({
      angleRad: 0,
      startScale: 40,
      endScale: 10,
      panNorm: 0,
      isSphere: false,
    });
    expect(m.zoomDelta).toBeCloseTo(Math.log(4), 5);
    expect(m.durationMs).toBeGreaterThan(1000);
    expect(m.arcBreath).toBe(0);
  });
});

describe("lerpLogScale", () => {
  it("interpolates geometrically at t=0.5", () => {
    expect(lerpLogScale(4, 16, 0.5)).toBeCloseTo(8, 6);
    expect(lerpLogScale(16, 4, 0)).toBeCloseTo(16, 6);
    expect(lerpLogScale(16, 4, 1)).toBeCloseTo(4, 6);
  });
});

describe("resolveMigratedNanColor", () => {
  it("migrates legacy #d8dce2 default to #EBEAEA on pre-v5 prefs", () => {
    expect(resolveMigratedNanColor("#d8dce2", 4)).toBe(DEFAULT_NAN_COLOR);
    expect(resolveMigratedNanColor("#D8DCE2", 3)).toBe("#EBEAEA");
    expect(resolveMigratedNanColor(undefined, 4)).toBe("#EBEAEA");
  });

  it("preserves custom user NaN colors across schema upgrade", () => {
    expect(resolveMigratedNanColor("#223344", 4)).toBe("#223344");
    expect(resolveMigratedNanColor("#d8dce2", 5)).toBe("#d8dce2");
  });
});
