"use client";

const AboutInfo = () => {
  return (
    <div className="space-y-3 text-sm leading-relaxed">
      <h1 className="text-lg font-semibold">Pelagic</h1>
      <p className="text-muted-foreground">
        A high-performance desktop visualization toolkit for exploring and analyzing multidimensional NetCDF4 / HDF5 and Zarr ocean &amp; atmospheric datasets with WebGPU.
      </p>
      <p className="text-xs text-muted-foreground">
        © 2026 layne · Apache License, Version 2.0
      </p>
    </div>
  );
};

export default AboutInfo;
