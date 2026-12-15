/** Toast stack: tiny pub/sub so any module can raise a toast. */
import { useSyncExternalStore } from 'react';

export type ToastTone = 'error' | 'info' | 'success';

export interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

type Listener = () => void;

let nextId = 1;
let toasts: Toast[] = [];
const listeners = new Set<Listener>();

function emitChange(): void {
  for (const l of listeners) l();
}

export const toastBus = {
  push(message: string, tone: ToastTone = 'error'): void {
    const id = nextId++;
    toasts = [...toasts, { id, message, tone }];
    emitChange();
    setTimeout(() => {
      toasts = toasts.filter((t) => t.id !== id);
      emitChange();
    }, 3200);
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot(): Toast[] {
    return toasts;
  },
};

export const toast = (message: string, tone: ToastTone = 'error'): void => toastBus.push(message, tone);

export function useToasts(): Toast[] {
  return useSyncExternalStore(
    (cb) => toastBus.subscribe(cb),
    () => toastBus.snapshot(),
  );
}
