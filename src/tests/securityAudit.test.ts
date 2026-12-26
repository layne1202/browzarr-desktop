import { describe, expect, it } from 'vitest';
import { compileShaderExpression } from '@/lib/shaderToJs';
import { updateMetadataDescription } from '@/components/widgets/metadata';

describe('Security hardening regression suite', () => {
  it('evaluates safe math shader expressions without new Function / eval', () => {
    const f1 = compileShaderExpression('log(max(x, 1.0f)) * 2 + 1');
    expect(f1(Math.E)).toBeCloseTo(3, 5);
    const f2 = compileShaderExpression('clamp((x - 10) / 5, 0, 1)');
    expect(f2(12.5)).toBeCloseTo(0.5, 5);
    expect(f2(99)).toBe(1);
    const f3 = compileShaderExpression('pow(abs(x), 2)');
    expect(f3(-3)).toBeCloseTo(9, 5);
  });

  it('rejects arbitrary JS injection payloads in shader expressions (falls back to identity)', () => {
    const payloads = [
      'globalThis.pwned = 1',
      'constructor.constructor("return 1")()',
      'fetch("https://evil.test")',
      'x; alert(1)',
      '(() => 42)()',
      'window["location"]',
    ];
    for (const p of payloads) {
      const fn = compileShaderExpression(p);
      expect(fn(7)).toBe(7);
    }
  });

  it('renders untrusted NetCDF metadata strictly as textContent (zero HTML injection)', () => {
    document.body.innerHTML = '<div id="desc"></div><span id="nm"></span><span id="un"></span>';
    updateMetadataDescription(
      {
        name: '<img src=x onerror=alert(1)>',
        units: '<script>alert(2)</script>',
        comment: '<svg onload=alert(3)>safe',
      },
      'desc',
      'nm',
      'un'
    );
    expect(document.querySelectorAll('#desc img, #desc script, #desc svg').length).toBe(0);
    expect(document.getElementById('nm')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(document.getElementById('un')?.textContent).toBe('<script>alert(2)</script>');
    expect(document.getElementById('desc')?.textContent).toContain('<svg onload=alert(3)>safe');
  });
});
