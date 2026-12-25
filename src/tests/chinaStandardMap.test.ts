import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const PUBLIC_DIR = path.resolve(__dirname, "../../public");

function flattenCoords(geom: any): [number, number][] {
  const out: [number, number][] = [];
  const walk = (x: any) => {
    if (!Array.isArray(x) || x.length === 0) return;
    if (typeof x[0] === "number" && typeof x[1] === "number") {
      out.push([x[0], x[1]]);
      return;
    }
    for (const c of x) walk(c);
  };
  walk(geom.coordinates);
  return out;
}

describe("China 2023 standard map boundary assets", () => {
  it("world_countries_chn.json includes Zangnan, Aksai Chin, Barijias, Taiwan, Diaoyu, Penghu, Chongming, Zhoushan & SCS islands", () => {
    const raw = fs.readFileSync(path.join(PUBLIC_DIR, "world_countries_chn.json"), "utf8");
    const fc = JSON.parse(raw);
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features.length).toBeGreaterThanOrEqual(230);

    const chn = fc.features.find((f: any) => f.properties?.iso_a3 === "CHN");
    expect(chn).toBeTruthy();
    expect(chn.geometry.type).toBe("MultiPolygon");
    expect(chn.geometry.coordinates.length).toBeGreaterThanOrEqual(250);

    const pts = flattenCoords(chn.geometry);
    // Zangnan southern boundary (not McMahon line)
    const zangnan = pts.filter(([lon, lat]) => lon >= 91.5 && lon <= 97.5 && lat <= 29.0);
    expect(zangnan.length).toBeGreaterThan(80);
    expect(Math.min(...zangnan.map((p) => p[1]))).toBeLessThan(26.9);

    // Aksai Chin & Barijias / Demchok
    const aksai = pts.filter(([lon, lat]) => lon >= 78.0 && lon <= 80.2 && lat >= 34.0 && lat <= 36.0);
    expect(aksai.length).toBeGreaterThan(30);
    const barijias = pts.filter(([lon, lat]) => lon >= 78.5 && lon <= 79.8 && lat >= 32.0 && lat <= 33.5);
    expect(barijias.length).toBeGreaterThan(30);

    // Diaoyu Islands & Chiwei Yu
    const diaoyu = pts.filter(([lon, lat]) => lon >= 123.2 && lon <= 124.8 && lat >= 25.5 && lat <= 26.2);
    expect(diaoyu.length).toBeGreaterThanOrEqual(10);

    // Penghu Islands
    const penghu = pts.filter(([lon, lat]) => lon >= 119.3 && lon <= 119.8 && lat >= 23.1 && lat <= 23.8);
    expect(penghu.length).toBeGreaterThanOrEqual(15);

    // Chongming Island & Zhoushan Archipelago
    const chongming = pts.filter(([lon, lat]) => lon >= 121.1 && lon <= 122.0 && lat >= 31.35 && lat <= 31.9);
    expect(chongming.length).toBeGreaterThanOrEqual(20);
    const zhoushan = pts.filter(([lon, lat]) => lon >= 121.7 && lon <= 122.9 && lat >= 29.7 && lat <= 30.9);
    expect(zhoushan.length).toBeGreaterThanOrEqual(100);

    // South China Sea islands down to Zengmu Ansha (~3.8°N)
    const scs = pts.filter(([lon, lat]) => lon >= 109.0 && lon <= 118.0 && lat >= 3.0 && lat <= 17.5);
    expect(scs.length).toBeGreaterThan(400);
    expect(Math.min(...scs.map((p) => p[1]))).toBeLessThan(4.0);

    // Ensure India does NOT contain the northern McMahon line boundary across Zangnan or Aksai Chin
    const ind = fc.features.find((f: any) => f.properties?.iso_a3 === "IND");
    expect(ind).toBeTruthy();
    const indPts = flattenCoords(ind.geometry);
    const indZangnanIntrusion = indPts.filter(([lon, lat]) => lon >= 92.2 && lon <= 96.5 && lat > 28.45);
    expect(indZangnanIntrusion.length).toBe(0);
    const indAksaiIntrusion = indPts.filter(([lon, lat]) => lon >= 79.1 && lon <= 80.5 && lat > 34.4);
    expect(indAksaiIntrusion.length).toBe(0);

    // Ensure Taiwan is NOT listed as a separate country feature
    const separateTwn = fc.features.find((f: any) => f.properties?.iso_a3 === "TWN");
    expect(separateTwn).toBeUndefined();
  });

  it("china_ten_dash_line.json contains exactly 10 clean centerline dashes including east of Taiwan", () => {
    const raw = fs.readFileSync(path.join(PUBLIC_DIR, "china_ten_dash_line.json"), "utf8");
    const fc = JSON.parse(raw);
    expect(fc.features.length).toBe(1);
    const geom = fc.features[0].geometry;
    expect(geom.type).toBe("MultiLineString");
    expect(geom.coordinates.length).toBe(10);

    // Dash #1 east of Taiwan (~122.5-122.8°E, 23.4-24.6°N)
    const hasEastTaiwanDash = geom.coordinates.some((ln: [number, number][]) =>
      ln.some(([lon, lat]) => lon >= 122.4 && lon <= 122.9 && lat >= 23.3 && lat <= 24.7)
    );
    expect(hasEastTaiwanDash).toBe(true);

    // Southernmost dash near Zengmu Ansha (~3.4°N)
    const allPts = flattenCoords(geom);
    expect(Math.min(...allPts.map((p) => p[1]))).toBeLessThan(3.6);
  });
});
