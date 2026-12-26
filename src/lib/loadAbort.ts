/** Shared AbortController manager for active foreground NetCDF slice downloads. */

let activeController: AbortController | null = null;

export function beginActiveLoad(): AbortSignal {
  if (activeController) {
    try {
      activeController.abort();
    } catch {
      // ignore
    }
  }
  activeController = new AbortController();
  return activeController.signal;
}

export function clearActiveLoad(signal?: AbortSignal): void {
  if (!signal || (activeController && activeController.signal === signal)) {
    activeController = null;
  }
}

export function abortActiveLoad(): boolean {
  if (!activeController) return false;
  try {
    activeController.abort();
  } catch {
    // ignore
  }
  activeController = null;
  return true;
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  const msg = String((err as { message?: string })?.message ?? err);
  return /abort/i.test(msg);
}
