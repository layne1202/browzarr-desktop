import React from 'react'
import "../layout/css/AxisBars.css"
import { usePlotStore } from '@/stores/PlotStore'
import { useShallow } from 'zustand/shallow'
import { useLanguageStore } from '@/lib/i18n'
import * as THREE from 'three'

export const AxisBars = () => {
    const zh = useLanguageStore((s) => s.language === 'zh')
    const { setCameraPosition } = usePlotStore(useShallow(s => ({ setCameraPosition: s.setCameraPosition })))

    return (
        <div className="axis-panel">
            <div className="origin" />

            {/* Right-down: X */}
            <div
                className="axis axis-x"
                title={zh ? '沿 X 轴查看（双击反向）' : 'View along X axis (double-click to reverse)'}
                onClick={() => setCameraPosition(new THREE.Vector3(5, 0, 0))}
                onDoubleClick={() => setCameraPosition(new THREE.Vector3(-5, 0, 0))}
            >
                <div className="shaft" />
                <div className="arrow" />
                <span className="axis-label">X</span>
            </div>

            {/* Straight up: Z */}
            <div
                className="axis axis-z-up"
                title={zh ? '沿 Z 轴俯视（双击仰视）' : 'View from top along Z axis (double-click for bottom)'}
                onClick={() => setCameraPosition(new THREE.Vector3(0, 5, 0.001))}
                onDoubleClick={() => setCameraPosition(new THREE.Vector3(0, -5, 0.001))}
            >
                <div className="shaft" />
                <div className="arrow" />
                <span className="axis-label">Z</span>
            </div>

            {/* Left-down: Y */}
            <div
                className="axis axis-y-left"
                title={zh ? '沿 Y 轴查看（双击反向）' : 'View along Y axis (double-click to reverse)'}
                onClick={() => setCameraPosition(new THREE.Vector3(0, 0, 5))}
                onDoubleClick={() => setCameraPosition(new THREE.Vector3(0, 0, -5))}
            >
                <div className="shaft" />
                <div className="arrow" />
                <span className="axis-label">Y</span>
            </div>
        </div>
    )
}
