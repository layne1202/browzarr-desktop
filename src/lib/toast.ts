import { create } from 'zustand';

interface ToastState {
  message: string | null;
  kind: 'info' | 'success' | 'warn';
  seq: number;
  show: (message: string, kind?: 'info' | 'success' | 'warn') => void;
  clear: () => void;
}

let timer: ReturnType<typeof setTimeout> | null = null;

export const useToastStore = create<ToastState>((set) => ({
  message: null,
  kind: 'info',
  seq: 0,
  show: (message, kind = 'info') => {
    if (timer) clearTimeout(timer);
    set((s) => ({ message, kind, seq: s.seq + 1 }));
    timer = setTimeout(() => {
      set({ message: null });
      timer = null;
    }, 2200);
  },
  clear: () => {
    if (timer) { clearTimeout(timer); timer = null; }
    set({ message: null });
  },
}));

export function showToast(message: string, kind: 'info' | 'success' | 'warn' = 'info'): void {
  useToastStore.getState().show(message, kind);
}
