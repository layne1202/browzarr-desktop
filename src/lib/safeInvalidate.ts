import { invalidate } from "@react-three/fiber";

let rendererReady = false;

/**
 * Mark whether the React Three Fiber WebGPURenderer has finished initializing.
 * R3F's global `invalidate()` iterates all roots and reads `state.gl.xr` without
 * checking `state.gl != null`, so calling it before async `renderer.init()`
 * resolves throws `TypeError: Cannot read properties of null (reading 'xr')`.
 */
export function markRendererReady(ready: boolean): void {
  rendererReady = ready;
}

export function isRendererReady(): boolean {
  return rendererReady;
}

/**
 * Safe wrapper around R3F's global `invalidate()` that becomes a no-op while
 * the async WebGPURenderer is still initializing or after canvas unmount.
 */
export function safeInvalidate(frames?: number): void {
  if (!rendererReady) return;
  try {
    invalidate(undefined, frames);
  } catch {
    // Guard against teardown races between unmount and async GPU callbacks
  }
}
