/**
 * Browzarr Desktop Workspace Project file (`.bzproj`) serializer & validator.
 * Saves/restores complete visual state without modifying original NetCDF files.
 */

export const BZPROJ_VERSION = 1;

export interface WorkspaceProject {
  format: "browzarr-project";
  version: number;
  savedAt: string;
  filePaths: string[];
  variable?: string | null;
  plotType: string;
  destCRS?: string;
  centralLon: number;
  colormapName: string;
  flipColormap: boolean;
  valueRange: number[];
  cScale: number;
  cOffset: number;
  nanColor: string;
  nanTransparency: number;
  selectedBasinId: number;
  temporalMode: string;
  depthInterpMode: string;
  showCrossSection: boolean;
  crossSectionAxis: string;
  sliceXPos: number;
  sliceYPos: number;
  sliceZPos: number;
  transectPoints: { lon: number; lat: number }[];
  showIsoSurface: boolean;
  isoThreshold: number;
  unitConversionId?: string;
  customUnitScale?: number;
  customUnitOffset?: number;
  customUnitTarget?: string;
  bbox?: [number, number, number, number] | null;
  gridStepDeg?: number;
  smoothSeam180?: boolean;
  smoothSeamWidthDeg?: number;
}

export function serializeWorkspaceProject(proj: Omit<WorkspaceProject, "format" | "version" | "savedAt">): string {
  const payload: WorkspaceProject = {
    format: "browzarr-project",
    version: BZPROJ_VERSION,
    savedAt: new Date().toISOString(),
    ...proj,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseWorkspaceProject(raw: string): WorkspaceProject {
  const obj = JSON.parse(raw);
  if (!obj || typeof obj !== "object" || obj.format !== "browzarr-project") {
    throw new Error("Invalid .bzproj file: missing format='browzarr-project'");
  }
  if (!Array.isArray(obj.filePaths)) {
    throw new Error("Invalid .bzproj file: filePaths must be an array");
  }
  return obj as WorkspaceProject;
}

export function downloadWorkspaceProject(proj: Omit<WorkspaceProject, "format" | "version" | "savedAt">, fileName?: string): void {
  const json = serializeWorkspaceProject(proj);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName || `${proj.variable || "workspace"}.bzproj`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
