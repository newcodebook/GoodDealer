import type { ToastItem } from "@gooddealer/ui";
import { useEffect, useRef, useState } from "react";

/** The newest three toasts; each one leaves after a few seconds or when the person closes it. */
export function useWorkspaceToasts() {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const toastTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => () => {
    for (const timer of toastTimersRef.current) clearTimeout(timer);
    toastTimersRef.current.clear();
  }, []);

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  };

  const pushToast = (toast: Omit<ToastItem, "id">) => {
    const id = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { ...toast, id }].slice(-3));
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(timer);
      dismissToast(id);
    }, 4200);
    toastTimersRef.current.add(timer);
  };

  return { toasts, pushToast, dismissToast };
}
