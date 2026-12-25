# Browzarr Desktop

Desktop-ready fork of [EarthyScience/Browzarr](https://github.com/EarthyScience/Browzarr) tailored for oceanography & atmospheric science NetCDF workflows on Windows (Electron + native Python `netCDF4` backend).

## Key Additions over Upstream Browzarr

- **Native Desktop Shell (`desktop/`)**: Electron app (`desktop/main.js`, `desktop/preload.js`) paired with a local Python `netCDF4` HTTP slicer (`desktop/backend/nc_server.py`) for fast local `.nc` file loading without browser WASM upload bottlenecks.
- **Full Chinese / English Localization (`src/lib/i18n.ts`)**: Accurate scientific oceanography & atmospheric terminology across panels and tooltips.
- **Map Projections & Antimeridian Seam Handling**:
  - Scientific projection presets (`Robinson`, `Equal Earth`, `Mollweide`, `Plate Carrée`, `Mercator`, `Miller`, `Sinusoidal`, `Behrmann`, `Van der Grinten`, Arctic/Antarctic `LAEA` & `Stereographic`) defaulting to Pacific-centered **`-150°` (`150°W`)**.
  - Periodic longitude wrap + `NearestFilter` on reprojection UV lookup textures (eliminates the `0°` meridian vertical stripe on global FlatMaps).
  - Default-on GPU-only **`180° Seam Smooth`** toggle (`±0.5°` – `±5.0°`, default `±2.0°`) that visually smooths antimeridian stitching ridges without modifying raw NetCDF files or affecting probe/section/analytics values.
- **3D Volume, Depth Interpolation & Cross-Sections (`CrossSectionPanel.tsx`, `IsosurfaceMesh.tsx`, `TransectLineOverlay.tsx`)**:
  - Canonical axis orientation (`X = lon`, `Y = lat/time`, `Z = depth/lat`), GPU NaN-safe vertical depth interpolation (`Raw / Linear / PCHIP`, disabled on time axes), 3D Surface Nets isosurface overlay, linked orthogonal slices (`X / Y / Z`), and great-circle `A → B` transects on both Sphere and FlatMap.
  - Adaptive **Contour Engine**: automatically computes nice intervals from the active slice range (or custom step / custom threshold list), anchors `0`, renders dashed negative contours and anti-collision halo labels.
- **Ocean Analytics Workbench (`OceanAnalysisPanel.tsx`)**:
  - Fay & McKinley (2014) ocean basin masking (with Pacific/Atlantic equator split), area-weighted depth profiles or time series with CSV export, climatology / anomaly / seasonal means / OLS trend maps (automatically disabled on single-timestep depth datasets), and interactive QC histogram range clipping.
- **Inspection & Export Polish**:
  - Point probe (auto-adapts for non-geographic profile archives like GTSPP), dual-file comparison modal (`A − B`, `B − A`, `%`, mean with auto `balance` diverging palette), NetCDF file-structure modal (`netCDF4`-style copy/download), publication-grade PNG/SVG exporter, full reset (`R`, including picked `timeSeries` lines), keyboard shortcuts, and persisted visualization preferences.

## Running & Building

### Frontend (`Next.js` static export)
```bash
npm install
npm run build
```

### Desktop Shell (`desktop/`)
```bash
cd desktop
npm install
# Point `electron-builder` or run `npx electron .` with Python + netCDF4 + numpy installed
```

## License & Attribution

- **Co-author / Desktop Fork Maintainer**: [`layne1202`](https://github.com/layne1202) ([`layne1202/browzarr-desktop`](https://github.com/layne1202/browzarr-desktop))
- **Upstream Source**: Based on [EarthyScience/Browzarr](https://github.com/EarthyScience/Browzarr) (`v0.9`, commit `7b386fc`, by Jeran Poehls) under the Apache License 2.0 (see [LICENSE](./LICENSE)).
