# Pelagic Desktop — Packaging & Feature Guide

Desktop distribution of **Pelagic** (`layne1202/pelagic`), built on [EarthyScience/Browzarr](https://github.com/EarthyScience/Browzarr) (`v0.9`, Apache-2.0) and tailored for oceanography & atmospheric science NetCDF4/HDF5 and Zarr workflows on Windows and macOS.

## Key Capabilities

- **Zero-Dependency Native Desktop Shell (`desktop/`)**:
  - Electron app (`desktop/main.js`, `desktop/preload.js`) + standalone PyInstaller-bundled backend (`desktop/build_backend.py` → `nc_server.exe` / `nc_server`) so end users do **not** need Python, Anaconda, `netCDF4`, or `numpy` installed.
  - Ephemeral dynamic ports (`--port 0`, `allow_reuse_address = False`) eliminating multi-instance collisions.
  - **Multi-file virtual time-series merge** (`/api/nc/open_multi`) with consistent-grid grouping, exact `cftime` date parsing, single-point lazy time series (`/api/nc/point_timeseries`), and constant-RAM streaming climatology/anomaly/seasonal/trend fields (`/api/nc/temporal_field`).
  - **Curvilinear / unstructured / sigma-coordinate detection** with UI advisories and VRAM coarsening guardrails.
- **Globe, Flat Maps & 3D Rendering**:
  - Pacific-centered `160°E` default Sphere with dark-mode procedural Starfield, irregular-lat coastline alignment, GPU-only `180°` seam smoothing (default ON), aligned Point-Cloud view, and smooth camera transitions.
  - Volume rendering with fixed scientific axis semantics & integer ticks, Surface Nets isosurface, orthogonal & `A → B` great-circle transects, adaptive contours, and NaN-safe GPU `Linear / PCHIP` depth interpolation.
- **Ocean Analytics & T–S Diagnostics (`OceanAnalysisPanel.tsx`, `TSDiagramView.tsx`, `src/lib/seawater.ts`)**:
  - Fay & McKinley (2014) ocean basin masking (Pacific/Atlantic equator split), area-weighted depth profiles / time series, streaming climatology / anomaly / seasonal means / OLS trends with Student-*t* `p < 0.05` masking, and QC histogram.
  - Interactive **T–S Diagram** with UNESCO **EOS-80** σ<sub>θ</sub> isopycnals, MLD (`ΔT = 0.2 °C` & `Δσθ = 0.03`), thermocline depth, and trapezoidal vertical column integral `∫X dz`.
- **Research Productivity**:
  - Display-layer physical unit conversion (`src/lib/unitConversion.ts`), Array Grid table (`ArrayGridModal.tsx`), Split-View comparison (`SplitCompareModal.tsx`), Region BBox crop & custom gridlines, `Ctrl+K` Command Palette (`CommandPalette.tsx`), `.bzproj` workspace projects, reproducible Python script export (`PythonExportModal.tsx`), publication-grade PNG/SVG export, and full Chinese / English UI synchronization.

## Packaging Windows & macOS Installers

### 1. Build Standalone NetCDF Backend
```bash
cd desktop
python -m pip install numpy netCDF4 cftime pyinstaller
npm run build:backend   # creates desktop/backend/bin/nc_server(.exe)
```

### 2. Build Frontend Static Export
```bash
cd ..
pnpm install
pnpm build
```

### 3. Build Desktop Installers
- **Windows 64-bit Installer** (run on Windows):
  ```bash
  cd desktop
  npm install
  npm run dist:win
  ```
  Outputs `Pelagic-Setup-<version>-x64.exe` — NSIS 64-bit installer with custom installation directory, desktop/Start Menu shortcuts, and `.nc` / `.nc3` / `.nc4` / `.netcdf` / `.bzproj` file associations.
  - Note: 32-bit Windows (`ia32`) is not supported.
- **macOS (`arm64` & `x64` `.dmg` / `.zip`)**:
  - Run `npm run dist:mac` on macOS (after `npm run build:backend` on macOS), **or** use the workflow template in `desktop/release-desktop.yml`.

> **Note on Unsigned Builds**: Without a paid code-signing certificate, Windows SmartScreen or macOS Gatekeeper may display an "unverified developer" prompt on first launch.

## License & Attribution

- **Maintainer**: [`layne1202`](https://github.com/layne1202) ([`layne1202/pelagic`](https://github.com/layne1202/pelagic)) · Copyright © 2026 layne
- **Upstream Source**: Based on [EarthyScience/Browzarr](https://github.com/EarthyScience/Browzarr) (`v0.9`, commit `7b386fc`, Apache-2.0, see [LICENSE](./LICENSE)).
