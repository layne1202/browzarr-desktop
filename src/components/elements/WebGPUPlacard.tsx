import { useLanguageStore, useT } from '@/lib/i18n'
import React, { useEffect, useState } from 'react'

export async function detectGpuBackend() {
  try {
    const gpu = (navigator as any).gpu;
    if (gpu) {
      const adapter = await gpu.requestAdapter();
      if (adapter) return { backend: "webgpu" as const, info: (adapter as any).info?.description || (adapter as any).info?.vendor || "" };
    }
  } catch {
    /* fall through to WebGL */
  }
  return { backend: "webgl" as const, info: "" };
}

export const WebGPUPlacard = () => {
    const { t } = useT();
    const zh = useLanguageStore(s => s.language === 'zh');
    const [active, setActive] = useState<'webgpu' | 'webgl'>('webgpu');
    const [showDiag, setShowDiag] = useState(false);
    const [adapterInfo, setAdapterInfo] = useState('');
    useEffect(() => {
      detectGpuBackend().then(res => {
        setActive(res.backend);
        setAdapterInfo(res.info);
      });
    }, []);
    const text = active === 'webgpu' ? t.webgpuEnabled : t.webglEnabled;
    const hint = active === 'webgpu' ? t.webgpuHint : t.webglHint;
    const copyDiag = () => {
      const report = [
        `Backend: ${active}`,
        `Adapter: ${adapterInfo || 'unavailable'}`,
        `UserAgent: ${navigator.userAgent}`,
        `Platform: ${(navigator as any).platform || 'unknown'}`,
      ].join('\n');
      navigator.clipboard?.writeText(report).catch(() => {});
    };
    return (
        <>
            <style>{css}</style>
            <button
                type="button"
                className={`gpu-badge gpu-badge--${active}`.trim()}
                role="status"
                title={hint}
                onClick={() => active === 'webgl' && setShowDiag(v => !v)}
                style={{ cursor: active === 'webgl' ? 'pointer' : 'default' }}
            >
                <span className="gpu-badge__dot" aria-hidden="true" />
                {text}
                {active === 'webgl' && <span style={{ fontSize: 11, opacity: 0.75 }}>{zh ? '（点击排查）' : '(Troubleshoot)'}</span>}
            </button>
            {active === 'webgl' && showDiag && (
              <div
                style={{
                  position: 'fixed', top: 52, left: '50%', transform: 'translateX(-50%)',
                  zIndex: 90, width: 'min(440px, 92vw)', padding: 14, borderRadius: 14,
                  background: 'var(--popover, #181a1f)', color: 'var(--popover-foreground, #f4f4f5)',
                  border: '1px solid var(--border, rgba(255,255,255,0.14))',
                  boxShadow: '0 16px 40px rgba(0,0,0,0.45)', fontSize: 12, lineHeight: 1.55,
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 6 }}>
                  {zh ? 'WebGPU 不可用 — 当前已自动降级为 WebGL' : 'WebGPU Unavailable — Fallback to WebGL'}
                </div>
                <ul style={{ margin: '0 0 10px 16px', padding: 0, opacity: 0.85 }}>
                  <li>{zh ? '若通过远程桌面（RDP）或虚拟机使用，请改用本机显卡直接显示。' : 'If using RDP or a VM, switch to a local GPU display session.'}</li>
                  <li>{zh ? '请更新显卡驱动（NVIDIA / AMD / Intel Arc 或较新核显）。' : 'Update GPU drivers (NVIDIA / AMD / Intel).'}</li>
                  <li>{zh ? '确认浏览器/系统未禁用硬件加速。' : 'Ensure hardware acceleration is enabled.'}</li>
                </ul>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button type="button" onClick={copyDiag} style={{ padding: '4px 10px', borderRadius: 8, border: '1px solid rgba(128,128,128,0.4)', cursor: 'pointer', background: 'transparent', color: 'inherit' }}>
                    {zh ? '复制诊断信息' : 'Copy Diagnostics'}
                  </button>
                  <button type="button" onClick={() => setShowDiag(false)} style={{ padding: '4px 10px', borderRadius: 8, border: 'none', cursor: 'pointer', background: '#38bdf8', color: '#0f172a', fontWeight: 600 }}>
                    {zh ? '关闭' : 'Close'}
                  </button>
                </div>
              </div>
            )}
        </>
    )
}

const css = `
.gpu-badge {
  --gb-fg: #1f4a44;
  --gb-bg: rgba(63, 130, 120, 0.06);
  --gb-border: rgba(63, 130, 120, 0.07);
  --gb-dot: #2f9a8a;
  position: absolute;
  left:50%;
  top: 2%;
  transform:translatex(-50%);
  display: inline-flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.4rem 0.95rem 0.4rem 0.8rem;
  border: 1px solid var(--gb-border);
  border-radius: 999px;
  background: var(--gb-bg);
  color: var(--text-paragraph);
  box-shadow: 0 1px 2px var(--modal-shadow),
    0 4px 18px -4px color-mix(in srgb, var(--gb-dot) 35%, transparent);
  font: 600 0.875rem/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  letter-spacing: 0.01em;
  white-space: nowrap;
  cursor: default;
  user-select: none;
}
 
.gpu-badge--webgl {
  --gb-fg: #5a4a2a;
  --gb-bg: rgba(160, 128, 70, 0.15);
  --gb-border: rgba(160, 128, 70, 0.45);
  --gb-dot: #b8903f;
}
 
.gpu-badge__dot {
  width: 0.55rem;
  height: 0.55rem;
  border-radius: 50%;
  background: var(--gb-dot);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--gb-dot) 24%, transparent);
}

`;