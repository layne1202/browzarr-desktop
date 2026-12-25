# Browzarr Desktop v0.10.0

Desktop-ready fork of [EarthyScience/Browzarr](https://github.com/EarthyScience/Browzarr) tailored for oceanography & atmospheric science NetCDF workflows on Windows and macOS (Electron + standalone PyInstaller `netCDF4`/`cftime` backend).

## Key Additions over Upstream Browzarr

- **Zero-Dependency Native Desktop Shell (`desktop/`)**:
  - Electron app (`desktop/main.js`, `desktop/preload.js`) + standalone PyInstaller-bundled backend (`desktop/build_backend.py` → `nc_server.exe` / `nc_server`) so end users do **not** need Python, Anaconda, `netCDF4`, or `numpy` installed.
  - Ephemeral dynamic ports (`--port 0`, `allow_reuse_address = False`) eliminating multi-instance `403 Forbidden` collisions.
  - **Multi-file virtual time-series merge** (`/api/nc/open_multi`, `open_mfdataset`-style lazy stitching along time).
  - **`cftime` CF calendars** (`standard`, `proleptic_gregorian`, `360_day`, `noleap`, `365_day`, `all_leap`).
  - **Curvilinear / unstructured / sigma-coordinate detection** with clear UI advisories and VRAM recommended-coarsening guardrails.
- **Display-Layer Physical Unit Conversion (`src/lib/unitConversion.ts`)**:
  - Non-destructive `K ↔ °C`, `°C ↔ °F`, `Pa ↔ hPa ↔ dbar`, `m/s ↔ cm/s ↔ km/h`, `mol/m³ ↔ µmol/kg` (configurable seawater density `ρ`), `µmol/kg → mL/L (O₂)`, `kg m⁻² s⁻¹ → mm/day`, `PSU → g/kg`, plus custom `a·x + b`.
- **Ocean Analytics & T-S Diagram (`OceanAnalysisPanel.tsx`, `TSDiagramView.tsx`, `src/lib/seawater.ts`)**:
  - Fay & McKinley (2014) ocean basin masking (Pacific/Atlantic equator split), area-weighted depth profiles / time series, climatology / anomaly / seasonal means / OLS trends, QC histogram.
  - Interactive **T-S Diagram** with UNESCO **EOS-80** $\sigma_\theta$ isopycnals, **MLD** (`ΔT=0.2°C` & `Δσθ=0.03`), thermocline depth, and trapezoidal vertical column integral `∫X dz`.
- **Panoply-Inspired Workflows**:
  - **Array Grid View** (`ArrayGridModal.tsx`): exact matrix table with coordinate headers, min/max/NaN highlighting, and page CSV export.
  - **Split-View Comparison** (`SplitCompareModal.tsx`): side-by-side synchronized slices with locked/independent colorbars, crosshair sync, and `B − A` diff panel.
  - **Region BBox Crop & Custom Gridlines**: editable `[lonMin, lonMax, latMin, latMax]` and `5°–60°` graticule spacing.
  - **Reproducible Python Script Export** (`PythonExportModal.tsx`): generates clean `xarray + matplotlib + cartopy` scripts synced with active projection, bbox, colormap, and unit conversion.
- **Designer Interactions**:
  - **Command Palette (`Ctrl+K`)** (`CommandPalette.tsx`) for instant navigation (`pac`, `K->C`, `ts`, `grid`, `split`, `py`, `vec`, `iso`, `pchip`, `save`).
  - **3-View Hover Crosshair Sync** (2D Cross-Section ↔ glowing 3D slice dot inside `DataCube`).
  - **3D Slice Frame Direct Drag Gizmo** with live floating coordinate badge.
  - **Semantic Colormap Advisor & CVD-Safe Badges** (`src/lib/colormapAdvisor.ts`).
  - **Workspace Project Files (`.bzproj`)** (`src/lib/workspaceProject.ts`) & upgraded **WebGPU fallback diagnostics**.
- **Earlier Additions**: Full Chinese/English localization (`src/lib/i18n.ts`), Pacific-centered `-150°` projection presets, GPU-only `180°` seam smoothing (default ON), 3D Surface Nets isosurface, linked orthogonal slices + `A→B` great-circle transects, adaptive contour engine, NaN-safe GPU `Linear / PCHIP` depth interpolation, dual-file diff modal, NetCDF structure inspector, and publication-grade PNG/SVG export.

## Packaging Windows & macOS Installers

### 1. Build Standalone NetCDF Backend (Zero-Python for Users)
```bash
cd desktop
python -m pip install numpy netCDF4 cftime pyinstaller
npm run build:backend   # creates desktop/backend/bin/nc_server(.exe)
```

### 2. Build Frontend Static Export
```bash
cd ..
npm install
npm run build
```

### 3. Build Desktop Installers
- **Windows 64-bit Installer** (run on Windows):
  ```bash
  cd desktop
  npm install
  npm run dist:win
  ```
  Outputs:
  - `Browzarr-Setup-0.10.0-x64.exe` — NSIS 64-bit installer with **custom installation directory**, desktop/Start Menu shortcuts, and `.nc` / `.bzproj` file associations.
  - Note: 32-bit Windows (`ia32`) is not supported (Electron 44+ dropped `win32-ia32`, and `netCDF4` no longer ships Python 3.12 `win32` wheels).
- **macOS (`arm64` & `x64` `.dmg` / `.zip`)**:
  - Run `npm run dist:mac` on macOS (after `npm run build:backend` on macOS), **or** copy `desktop/release-desktop.yml` to `.github/workflows/release-desktop.yml` (requires `workflow` token scope) to build Windows + macOS installers in GitHub Actions.

> **Note on Unsigned Builds**: Without a paid EV/OV code-signing certificate, Windows SmartScreen or macOS Gatekeeper may display an "unverified developer" prompt on first launch.

## License & Attribution

- **Co-author / Desktop Fork Maintainer**: [`layne1202`](https://github.com/layne1202) ([`layne1202/browzarr-desktop`](https://github.com/layne1202/browzarr-desktop))
- **Upstream Source**: Based on [EarthyScience/Browzarr](https://github.com/EarthyScience/Browzarr) (`v0.9`, commit `7b386fc`, by Jeran Poehls) under the Apache License 2.0 (see [LICENSE](./LICENSE)).
