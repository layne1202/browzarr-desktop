<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/pelagic-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/pelagic-banner-light.svg">
  <img alt="Pelagic" src="./docs/assets/pelagic-banner-dark.svg" width="580">
</picture>

<br/>

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-2c7ca8.svg)](./LICENSE)
[![NetCDF4 / HDF5](https://img.shields.io/badge/NetCDF4%20%2F%20HDF5-Native-008B8B)](https://www.unidata.ucar.edu/software/netcdf/)
[![Zarr](https://img.shields.io/badge/Zarr-Compatible-e34b75)](https://zarr.dev/)
[![WebGPU](https://img.shields.io/badge/WebGPU-Enabled-6b4fbb)](https://www.w3.org/TR/webgpu/)
[![Electron](https://img.shields.io/badge/Desktop-Windows%20x64%20%7C%20macOS-1e466e)](https://www.electronjs.org/)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000)](https://nextjs.org/)
[![Three.js](https://img.shields.io/badge/Three.js-0.186-222222)](https://threejs.org/)

<br/>

**Interactive 3D scientific visualization desktop app for oceanography & atmospheric datasets.**  
Built by **layne** on top of [EarthyScience/Browzarr](https://github.com/EarthyScience/Browzarr) (`v0.9`, Apache-2.0).

面向海洋与大气科研人员的 **WebGPU + 原生 NetCDF4/HDF5** 三维可视化桌面工具，开箱即用，无需配置 Python 环境。  
桌面打包细节见 [README_DESKTOP.md](./README_DESKTOP.md)。

</div>

---

## Highlights

### Zero-Dependency Desktop Engine
- **Electron shell + standalone PyInstaller backend** (`netCDF4`, `cftime`, `numpy`) bundled inside the installer — end users do not need Python, Conda, or HDF5 installed.
- **Dynamic ephemeral ports** (`--port 0`, per-session auth token) to safely run multiple instances without port collisions.
- **Multi-file virtual time-series merge** (`/api/nc/open_multi`) with automatic consistent-grid grouping (skips stray climatology/derived files) and exact `cftime` calendar date parsing (`standard`, `proleptic_gregorian`, `360_day`, `noleap`, `365_day`, `all_leap`).
- **Large dataset guardrails** detecting curvilinear, unstructured, and sigma-coordinate grids with recommended coarsening hints.

### Globe, Projections & Visual Polish
- **Pacific-centered `160°E` default Sphere** with smooth cinematic camera transitions, a subtle procedural dark-mode **Starfield** dome, and toggleable borders (default off).
- **Accurate coastlines on irregular latitude grids** and GPU-only **`180°` seam smoothing** (default ON) without modifying source files.
- **Multiple Flat map projections** (equirectangular, Mollweide, Robinson, orthographic, etc.), custom `[lonMin, lonMax, latMin, latMax]` crop, and adjustable graticule spacing.
- **Aligned Point-Cloud view** with matching geographic degree axes and coastline boundaries.

### 3D Volume, Cross-Sections & Interpolation
- **GPU Volume rendering** with fixed scientific axis semantics (`lon` / `lat` / `depth` or `time`) and integer tick labels.
- **Linked orthogonal cross-sections** (zonal, meridional, depth) plus **`A → B` great-circle transects**, interactive **3D slice drag handles**, and **3-view hover crosshair sync**.
- **NaN-safe GPU `Linear` / `PCHIP` depth interpolation** for continuous vertical profiles and sections.
- **Adaptive contour engine** and **3D Surface Nets isosurface** extraction.

### Ocean & Atmospheric Research Workflows
- **Streaming multi-file statistics** in constant memory (`<20 MB` RAM): annual means, climatology, anomalies, seasonal means (`DJF`/`MAM`/`JJA`/`SON`), and OLS linear trends with Student-*t* `p < 0.05` significance masking.
- **Instant `LayerBar` scrubber** on Flat/Sphere views for depth levels and merged time steps, paired with lazy single-point time-series extraction.
- **Basin masking** (Fay & McKinley 2014 biomes with Pacific/Atlantic equator splits), area-weighted profiles, and QC histograms.
- **Interactive T–S Diagram** with UNESCO **EOS-80** σ<sub>θ</sub> isopycnals, mixed-layer depth (`ΔT = 0.2 °C` / `Δσθ = 0.03`), thermocline depth, and vertical column integral (`∫X dz`).
- **Non-destructive physical unit conversion** (`K ↔ °C ↔ °F`, `Pa ↔ hPa ↔ dbar`, `m/s ↔ cm/s ↔ km/h`, `mol/m³ ↔ µmol/kg`, `µmol/kg → mL/L O₂`, `kg m⁻² s⁻¹ → mm/day`, `PSU → g/kg`, or custom `a·x + b`).
- **Data inspection & comparison**: Array Grid table with CSV export, Split-View `B − A` comparison, reproducible **Python (`xarray + matplotlib + cartopy`) script export**, publication-grade PNG/SVG export, `.bzproj` workspace projects, and **`Ctrl+K` Command Palette**.
- **Full Chinese / English UI** with live menu & dialog localization and Dark / Light theme support.

---

## Development & Packaging

### 1. Frontend
```bash
pnpm install
pnpm dev          # local development server
pnpm build        # static export to ./out
pnpm test         # run Vitest unit tests
```

### 2. Standalone NetCDF Backend (`desktop/`)
```bash
cd desktop
python -m pip install numpy netCDF4 cftime pyinstaller
npm run build:backend   # builds desktop/backend/bin/nc_server(.exe)
```

### 3. Desktop Installers
```bash
cd desktop
npm install
npm run dist:win   # Windows 64-bit NSIS installer (custom install path)
npm run dist:mac   # macOS arm64 & x64 .dmg / .zip (run on macOS)
```

See [README_DESKTOP.md](./README_DESKTOP.md) for detailed packaging notes and unsigned build advisories.

---

## Repository Status

Pelagic is actively developed as a personal open-source research tool without external institutional funding. Bug reports, suggestions, and pull requests are welcome.

## License & Attribution

- **Maintainer**: [`layne1202`](https://github.com/layne1202) · Copyright © 2026 layne
- **License**: [Apache License, Version 2.0](./LICENSE)
- **Upstream Attribution**: Pelagic builds upon [EarthyScience/Browzarr](https://github.com/EarthyScience/Browzarr) (`v0.9`, commit `7b386fc`, Apache-2.0).
