"use client";

import React, { useEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { useTheme } from "next-themes";
import "../layout/css/AxisBars.css";
import { usePlotStore } from "@/stores/PlotStore";
import { useGlobalStore } from "@/stores/GlobalStore";
import { useImageExportStore } from "@/stores/ImageExportStore";
import { useShallow } from "zustand/shallow";
import { useLanguageStore } from "@/lib/i18n";
import { useAxisIndices } from "@/hooks";
import { detectVolumeAxisLayout } from "@/lib/axisOrientation";

type AxisId = "x" | "y" | "z";

interface AxisSpec {
  id: AxisId;
  label: string;
  titleZh: string;
  titleEn: string;
  /** Unit vector in Three.js world coordinates */
  dir: [number, number, number];
  /** Optional camera up vector when viewing down +dir or -dir (avoids gimbal lock at poles) */
  posUp?: [number, number, number];
  negUp?: [number, number, number];
  colorDark: string;
  colorLight: string;
}

const CX = 56;
const CY = 56;
const ARM_LEN = 20;
const LABEL_GAP = 10;

export const AxisBars: React.FC = () => {
  const zh = useLanguageStore((s) => s.language === "zh");
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === "light";

  const { plotOn, dimNames, dimUnits } = useGlobalStore(
    useShallow((s) => ({
      plotOn: s.plotOn,
      dimNames: s.dimNames,
      dimUnits: s.dimUnits,
    }))
  );
  const { plotType, setCameraPreset } = usePlotStore(
    useShallow((s) => ({
      plotType: s.plotType,
      setCameraPreset: s.setCameraPreset,
    }))
  );
  const cameraRef = useImageExportStore((s) => s.cameraRef);
  const { zIdx, xIdx, yIdx } = useAxisIndices();

  const isDepthLayout = useMemo(
    () => detectVolumeAxisLayout(dimNames[zIdx], dimUnits[zIdx]) === "depth",
    [dimNames, dimUnits, zIdx]
  );

  const axes = useMemo<AxisSpec[]>(() => {
    const xName = dimNames[xIdx] || "lon";
    const yName = dimNames[yIdx] || "lat";
    const zName = dimNames[zIdx] || (isDepthLayout ? "depth" : "time");

    if (plotType === "sphere") {
      // Matches lonLatToSphereDir in projectionPresets.ts:
      // lon=0, lat=0 -> [1,0,0]; lon=90E, lat=0 -> [0,0,-1]; North Pole -> [0,1,0]
      return [
        {
          id: "x",
          label: "0°",
          titleZh: "0° 本初子午线（单击正视，双击 180°）",
          titleEn: "0° Prime Meridian (click front, double-click 180°)",
          dir: [1, 0, 0],
          colorDark: "#f38ba8",
          colorLight: "#e11d48",
        },
        {
          id: "y",
          label: "90°E",
          titleZh: "东经 90°（单击正视，双击西经 90°）",
          titleEn: "90°E (click front, double-click 90°W)",
          dir: [0, 0, -1],
          colorDark: "#a6e3a1",
          colorLight: "#16a34a",
        },
        {
          id: "z",
          label: "N",
          titleZh: "北极（单击俯视，双击南极）",
          titleEn: "North Pole (click top, double-click South Pole)",
          dir: [0, 1, 0],
          posUp: [0, 0, -1],
          negUp: [0, 0, 1],
          colorDark: "#89b4fa",
          colorLight: "#2563eb",
        },
      ];
    }

    if (plotType === "flat") {
      return [
        {
          id: "x",
          label: "X",
          titleZh: `X · ${xName}（单击重置正视）`,
          titleEn: `X · ${xName} (click to reset front view)`,
          dir: [1, 0, 0],
          colorDark: "#f38ba8",
          colorLight: "#e11d48",
        },
        {
          id: "y",
          label: "Y",
          titleZh: `Y · ${yName}（单击重置正视）`,
          titleEn: `Y · ${yName} (click to reset front view)`,
          dir: [0, 1, 0],
          colorDark: "#a6e3a1",
          colorLight: "#16a34a",
        },
        {
          id: "z",
          label: "Z",
          titleZh: "垂直屏幕方向（单击正视平面）",
          titleEn: "Normal to map plane (click to face map)",
          dir: [0, 0, 1],
          colorDark: "#89b4fa",
          colorLight: "#2563eb",
        },
      ];
    }

    // 3D Volume / Point Cloud: matches DataCube.tsx rotation={[isDepthLayout ? -Math.PI/2 : 0, 0, 0]}
    // Depth cube: X=lon (+world X), Y=lat (-world Z via Rx(-90°)), Z=depth (+world Y vertical)
    // Time cube:  X=lon (+world X), Y=time (+world Z), Z=lat (+world Y vertical)
    return [
      {
        id: "x",
        label: "X",
        titleZh: `X · ${xName}（单击正视，双击反向）`,
        titleEn: `X · ${xName} (click front, double-click reverse)`,
        dir: [1, 0, 0],
        colorDark: "#f38ba8",
        colorLight: "#e11d48",
      },
      {
        id: "y",
        label: "Y",
        titleZh: `Y · ${yName}（单击正视，双击反向）`,
        titleEn: `Y · ${yName} (click front, double-click reverse)`,
        dir: isDepthLayout ? [0, 0, -1] : [0, 0, 1],
        colorDark: "#a6e3a1",
        colorLight: "#16a34a",
      },
      {
        id: "z",
        label: "Z",
        titleZh: `Z · ${zName}（单击俯视，双击仰视）`,
        titleEn: `Z · ${zName} (click top, double-click bottom)`,
        dir: [0, 1, 0],
        posUp: [0, 0, -1],
        negUp: [0, 0, 1],
        colorDark: "#89b4fa",
        colorLight: "#2563eb",
      },
    ];
  }, [plotType, dimNames, xIdx, yIdx, zIdx, isDepthLayout]);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const groupRefs = useRef<Record<string, SVGGElement | null>>({});
  const lineRefs = useRef<Record<string, SVGLineElement | null>>({});
  const dotRefs = useRef<Record<string, SVGCircleElement | null>>({});
  const textRefs = useRef<Record<string, SVGTextElement | null>>({});
  const lastQuatRef = useRef(new THREE.Quaternion(99, 0, 0, 0));
  const lastAxesKeyRef = useRef("");

  useEffect(() => {
    if (!plotOn) return;
    let rafId = 0;
    const invQ = new THREE.Quaternion();
    const v = new THREE.Vector3();

    const update = () => {
      rafId = requestAnimationFrame(update);
      const cam = cameraRef?.current;
      const svg = svgRef.current;
      if (!cam || !svg) return;

      const axesKey = `${plotType}-${isDepthLayout ? "d" : "t"}-${isLight ? "l" : "k"}`;
      const q = cam.quaternion;
      const dq =
        Math.abs(q.x - lastQuatRef.current.x) +
        Math.abs(q.y - lastQuatRef.current.y) +
        Math.abs(q.z - lastQuatRef.current.z) +
        Math.abs(q.w - lastQuatRef.current.w);
      if (dq < 1e-4 && axesKey === lastAxesKeyRef.current) return;

      lastQuatRef.current.copy(q);
      lastAxesKeyRef.current = axesKey;
      invQ.copy(q).invert();

      const items: { key: string; depth: number }[] = [];
      const placedLabels: { key: string; ax: AxisSpec; x: number; y: number; depth: number; vx: number }[] = [];

      for (const ax of axes) {
        // Positive arm
        v.set(ax.dir[0], ax.dir[1], ax.dir[2]).applyQuaternion(invQ);
        const len2 = Math.hypot(v.x, v.y);
        const px = CX + v.x * ARM_LEN;
        const py = CY - v.y * ARM_LEN;
        const ux = len2 > 1e-4 ? v.x / len2 : 0;
        const uy = len2 > 1e-4 ? -v.y / len2 : -1;
        const lx = px + ux * LABEL_GAP;
        const ly = py + uy * LABEL_GAP;
        const depthFade = 0.52 + 0.48 * Math.max(0, Math.min(1, (v.z + 1) * 0.5));
        const posKey = `${ax.id}+`;
        const lineP = lineRefs.current[posKey];
        const dotP = dotRefs.current[posKey];
        const grpP = groupRefs.current[posKey];
        if (lineP) {
          lineP.setAttribute("x2", px.toFixed(2));
          lineP.setAttribute("y2", py.toFixed(2));
        }
        if (dotP) {
          dotP.setAttribute("cx", px.toFixed(2));
          dotP.setAttribute("cy", py.toFixed(2));
        }
        if (grpP) {
          grpP.setAttribute("opacity", depthFade.toFixed(3));
        }
        placedLabels.push({ key: posKey, ax, x: lx, y: ly, depth: v.z, vx: ux });
        items.push({ key: posKey, depth: v.z });

        // Negative subtle stub arm
        const nx = CX - v.x * (ARM_LEN * 0.62);
        const ny = CY + v.y * (ARM_LEN * 0.62);
        const negKey = `${ax.id}-`;
        const lineN = lineRefs.current[negKey];
        const dotN = dotRefs.current[negKey];
        const grpN = groupRefs.current[negKey];
        const negFade = 0.24 + 0.34 * Math.max(0, Math.min(1, (-v.z + 1) * 0.5));
        if (lineN) {
          lineN.setAttribute("x2", nx.toFixed(2));
          lineN.setAttribute("y2", ny.toFixed(2));
        }
        if (dotN) {
          dotN.setAttribute("cx", nx.toFixed(2));
          dotN.setAttribute("cy", ny.toFixed(2));
        }
        if (grpN) {
          grpN.setAttribute("opacity", negFade.toFixed(3));
        }
        items.push({ key: negKey, depth: -v.z });
      }

      // Gentle 2D separation so two close axis labels never collide
      for (let i = 0; i < placedLabels.length; i++) {
        for (let j = i + 1; j < placedLabels.length; j++) {
          const a = placedLabels[i];
          const b = placedLabels[j];
          const dy = a.y - b.y;
          const dx = a.x - b.x;
          if (Math.abs(dy) < 12 && Math.abs(dx) < 28) {
            const push = (12 - Math.abs(dy)) * 0.55;
            if (dy <= 0) { a.y -= push; b.y += push; } else { a.y += push; b.y -= push; }
          }
        }
      }
      for (const lbl of placedLabels) {
        const textP = textRefs.current[lbl.key];
        if (!textP) continue;
        const clampedX = Math.max(12, Math.min(100, lbl.x));
        const clampedY = Math.max(12, Math.min(100, lbl.y));
        const anchor = lbl.vx > 0.35 ? "start" : lbl.vx < -0.35 ? "end" : "middle";
        textP.setAttribute("x", clampedX.toFixed(2));
        textP.setAttribute("y", (clampedY + 3.2).toFixed(2));
        textP.setAttribute("text-anchor", anchor);
        textP.setAttribute("opacity", lbl.depth < -0.5 ? "0.45" : "1");
      }

      // Painter's depth-sort: back-to-front so front arms cleanly overlap rear arms
      items.sort((a, b) => a.depth - b.depth);
      for (const it of items) {
        const el = groupRefs.current[it.key];
        if (el && el.parentNode === svg) svg.appendChild(el);
      }
    };

    rafId = requestAnimationFrame(update);
    return () => cancelAnimationFrame(rafId);
  }, [plotOn, cameraRef, axes, plotType, isDepthLayout, isLight]);

  if (!plotOn) return null;

  const snapAxis = (ax: AxisSpec, negative: boolean) => {
    if (plotType === "flat") {
      setCameraPreset([0, 0, 1], [0, 1, 0]);
      return;
    }
    const s = negative ? -1 : 1;
    const d: [number, number, number] = [ax.dir[0] * s, ax.dir[1] * s, ax.dir[2] * s];
    if (ax.id === "z") {
      // Avoid gimbal lock when looking straight down the pole / top face
      d[2] = d[2] === 0 ? 0.001 : d[2];
    }
    setCameraPreset(d, negative ? ax.negUp : ax.posUp);
  };

  return (
    <div
      className="axis-panel"
      title={
        plotType === "sphere"
          ? zh
            ? "实时地理方向指示器（随球面同步旋转，点击切换视角）"
            : "Live orientation gizmo (click axis to align camera)"
          : plotType === "flat"
            ? zh
              ? "平面坐标方向（点击重置正视）"
              : "Map orientation (click to face flat map)"
            : zh
              ? "实时三维坐标轴指示器（随主视图同步旋转，点击正视/双击反向）"
              : "Live 3D orientation gizmo (click to align, double-click to reverse)"
      }
    >
      <svg ref={svgRef} viewBox="0 0 112 112" width="104" height="104" className="axis-svg">
        {/* Subtle origin ring rendered behind arms when centered */}
        <circle cx={CX} cy={CY} r="3" className="axis-origin-dot" />

        {axes.map((ax) => {
          const color = isLight ? ax.colorLight : ax.colorDark;
          const posKey = `${ax.id}+`;
          const negKey = `${ax.id}-`;
          return (
            <React.Fragment key={ax.id}>
              {/* Negative opposite stub */}
              <g
                ref={(el) => { groupRefs.current[negKey] = el; }}
                className="axis-arm axis-arm-neg"
                onClick={() => snapAxis(ax, true)}
              >
                <line
                  ref={(el) => { lineRefs.current[negKey] = el; }}
                  x1={CX}
                  y1={CY}
                  x2={CX}
                  y2={CY}
                  stroke={color}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <circle
                  ref={(el) => { dotRefs.current[negKey] = el; }}
                  cx={CX}
                  cy={CY}
                  r="3.2"
                  fill="transparent"
                  stroke={color}
                  strokeWidth="1.4"
                />
                <title>{zh ? `${ax.label} 反向视角` : `Opposite ${ax.label} view`}</title>
              </g>

              {/* Positive primary axis arm + label */}
              <g
                ref={(el) => { groupRefs.current[posKey] = el; }}
                className="axis-arm axis-arm-pos"
                onClick={() => snapAxis(ax, false)}
                onDoubleClick={() => snapAxis(ax, true)}
              >
                <line
                  ref={(el) => { lineRefs.current[posKey] = el; }}
                  x1={CX}
                  y1={CY}
                  x2={CX}
                  y2={CY}
                  stroke={color}
                  strokeWidth="2.1"
                  strokeLinecap="round"
                />
                <circle
                  ref={(el) => { dotRefs.current[posKey] = el; }}
                  cx={CX}
                  cy={CY}
                  r="3.2"
                  fill={color}
                />
                <text
                  ref={(el) => { textRefs.current[posKey] = el; }}
                  x={CX}
                  y={CY}
                  fill={color}
                  textAnchor="middle"
                  className="axis-svg-label"
                  style={{ fontSize: "9.5px", fontWeight: 600 }}
                >
                  {ax.label}
                </text>
                <title>{zh ? ax.titleZh : ax.titleEn}</title>
              </g>
            </React.Fragment>
          );
        })}
      </svg>
    </div>
  );
};
