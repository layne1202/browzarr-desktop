import { describe, expect, it } from 'vitest';
import { computeTemporalField } from '@/lib/oceanAnalytics';
import { buildPdfFromJpeg } from '@/lib/pdfExport';
import { sigmaTheta, computeProfileDerivedMetrics } from '@/lib/seawater';
import { abortActiveLoad, beginActiveLoad, clearActiveLoad, isAbortError } from '@/lib/loadAbort';

describe('Pelagic v0.12 feature suite', () => {
  it('computes detrended residuals accurately (removes linear trend)', () => {
    const nz = 12;
    const arr = new Float32Array(nz * 4);
    const zArr = new Float64Array(nz);
    for (let t = 0; t < nz; t++) {
      zArr[t] = t * 30;
      const trendVal = 10 + 0.5 * t;
      for (let i = 0; i < 4; i++) arr[t * 4 + i] = trendVal;
    }
    const res = computeTemporalField(arr, [nz, 2, 2], zArr, 'days since 2020-01-01', 'detrended');
    expect(res).not.toBeNull();
    expect(res!.shape).toEqual([nz, 2, 2]);
    for (let i = 0; i < res!.data.length; i++) {
      expect(Math.abs(res!.data[i])).toBeLessThan(1e-2);
    }
  });

  it('builds a valid PDF 1.4 binary header and EOF', () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdf = buildPdfFromJpeg(fakeJpeg, 800, 500, 'Test Figure');
    const txt = new TextDecoder('latin1').decode(pdf);
    expect(txt.startsWith('%PDF-1.4')).toBe(true);
    expect(txt.includes('/Subtype /Image')).toBe(true);
    expect(txt.includes('/Filter /DCTDecode')).toBe(true);
    expect(txt.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('computes UNESCO EOS-80 sigma_theta and MLD accurately', () => {
    const sig = sigmaTheta(35, 10);
    expect(sig).toBeGreaterThan(26.9);
    expect(sig).toBeLessThan(27.1);
    const m = computeProfileDerivedMetrics([5, 10, 20, 40, 80], [20, 20, 19.9, 19.2, 16.0], [35, 35, 35, 35.1, 35.3], 'degC', 'temp');
    expect(m.mldByDensity).not.toBeNull();
    expect(m.mldByTemp).not.toBeNull();
    expect(m.mldByTemp!).toBeGreaterThan(20);
    expect(m.mldByTemp!).toBeLessThan(40);
  });

  it('manages AbortController lifecycle cleanly', () => {
    const sig1 = beginActiveLoad();
    expect(sig1.aborted).toBe(false);
    const sig2 = beginActiveLoad();
    expect(sig1.aborted).toBe(true);
    expect(sig2.aborted).toBe(false);
    expect(abortActiveLoad()).toBe(true);
    expect(sig2.aborted).toBe(true);
    clearActiveLoad(sig2);
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('network error'))).toBe(false);
  });
});
