import { useCallback, useEffect, useRef } from 'react';

/**
 * Tracks all scheduled timeouts and clears them automatically on unmount
 * to prevent state updates on unmounted components or leaked timers.
 */
export function useManagedTimers() {
  const timersRef = useRef(new Set());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((id) => clearTimeout(id));
      timers.clear();
    };
  }, []);

  const scheduleTimeout = useCallback((fn, delayMs) => {
    const id = setTimeout(() => {
      timersRef.current.delete(id);
      fn();
    }, delayMs);
    timersRef.current.add(id);
    return id;
  }, []);

  const clearManagedTimer = useCallback((id) => {
    if (!id) return;
    clearTimeout(id);
    timersRef.current.delete(id);
  }, []);

  return { scheduleTimeout, clearManagedTimer, timersRef };
}

/** Resolves the active AI model version label from `/admin/ai-models` response. */
export function resolveActiveAiVersion(data) {
  const versions = data?.versions ?? [];
  return (
    versions.find((v) => v.status === 'active')?.version
    || data?.currentVersion
    || (data?.activeModel ? String(data.activeModel).split('/').pop() : '')
  );
}

/** Formats restore summary toast text consistently across Web & Native SystemOpsView. */
export function formatRestoreSummary(restoredStats, prefix = 'Khôi phục dữ liệu thành công!') {
  if (!restoredStats) return prefix;
  return `${prefix} ${restoredStats.visits} lượt khám · ${restoredStats.users} tài khoản · ${restoredStats.invoices} hóa đơn`;
}

