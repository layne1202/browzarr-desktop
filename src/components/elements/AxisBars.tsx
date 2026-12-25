import React from 'react'
import "../layout/css/AxisBars.css"
import { usePlotStore } from '@/stores/PlotStore'
import { useGlobalStore } from '@/stores/GlobalStore'
import { useShallow } from 'zustand/shallow'
import { useLanguageStore } from '@/lib/i18n'

export const AxisBars = () => {
    const zh = useLanguageStore((s) => s.language === 'zh')
    const plotOn = useGlobalStore(s => s.plotOn)
    const setCameraPreset = usePlotStore(useShallow(s => s.setCameraPreset))

    if (!plotOn) return null

    return (
        <div className="axis-panel">
            <div className="origin" />

            {/* Right-down: X */}
            <div
                className="axis axis-x"
                title={zh ? '沿 X 轴查看（双击反向）' : 'View along X axis (double-click to reverse)'}
                onClick={() => setCameraPreset([1, 0, 0])}
                onDoubleClick={() => setCameraPreset([-1, 0, 0])}
            >
                <div className="shaft" />
                <div className="arrow" />
                <span className="axis-label">X</span>
            </div>

            {/* Straight up: Z */}
            <div
                className="axis axis-z-up"
                title={zh ? '沿 Z 轴俯视（双击仰视）' : 'View from top along Z axis (double-click for bottom)'}
                onClick={() => setCameraPreset([0, 1, 0.001], [0, 0, -1])}
                onDoubleClick={() => setCameraPreset([0, -1, 0.001], [0, 0, 1])}
            >
                <div className="shaft" />
                <div className="arrow" />
                <span className="axis-label">Z</span>
            </div>

            {/* Left-down: Y */}
            <div
                className="axis axis-y-left"
                title={zh ? '沿 Y 轴查看（双击反向）' : 'View along Y axis (double-click to reverse)'}
                onClick={() => setCameraPreset([0, 0, 1])}
                onDoubleClick={() => setCameraPreset([0, 0, -1])}
            >
                <div className="shaft" />
                <div className="arrow" />
                <span className="axis-label">Y</span>
            </div>
        </div>
    )
}
