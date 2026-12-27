import { useCallback, useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { get } from '../services/api.service';

const POLL_MS = 30000; // dự án chưa có WebSocket: tự tải lại mỗi 30 giây

const isHiddenOrBackground = () => {
  if (typeof document !== 'undefined' && document.hidden) return true;
  if (Platform.OS !== 'web' && AppState.currentState && AppState.currentState !== 'active') return true;
  return false;
};

/** UC-PAT-05 — tiến trình lượt khám đang diễn ra của bệnh nhân (null nếu hôm nay không có lượt khám nào). */
export function useVisitProgress() {
  const [state, setState] = useState({ loading: true, progress: null, error: null });

  const load = useCallback(async () => {
    try {
      const res = await get('/api/v1/patient/visit-progress');
      setState({ loading: false, progress: res?.data || null, error: null });
    } catch (err) {
      console.error('Lỗi tải tình trạng lượt khám:', err);
      setState((s) => ({ ...s, loading: false, error: 'Không tải được tình trạng lượt khám.' }));
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      if (!isHiddenOrBackground()) load();
    }, POLL_MS);
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) load();
    };
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    const appSub = Platform.OS !== 'web' && typeof AppState?.addEventListener === 'function'
      ? AppState.addEventListener('change', (nextState) => {
          if (nextState === 'active') load();
        })
      : null;
    return () => {
      clearInterval(timer);
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (appSub && typeof appSub.remove === 'function') appSub.remove();
    };
  }, [load]);

  return { ...state, reload: load };
}
