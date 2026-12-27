import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post, put } from '../services/api.service';
import { notifyQueueChanged, subscribeQueueSync } from '../utils/queueSync';
import { safeStorage } from '../utils/safeStorage';

const POLL_MS = 8000; // đồng bộ dự phòng (kết hợp SSE + focus + tab sync)

const hospitalStorageKey = () => {
  try {
    const u = JSON.parse(safeStorage.getItem('user') || 'null');
    const id = u?._id || u?.id;
    return id ? `queue_ticket_hospital_${id}` : 'queue_ticket_hospital_guest';
  } catch {
    return 'queue_ticket_hospital_guest';
  }
};

/** UC-PAT-03 — số thứ tự tiếp đón hôm nay của bệnh nhân. */
export function useQueueTicket() {
  const [state, setState] = useState({ loading: true, data: null, hospitals: [], error: null });
  const [hospitalId, setHospitalIdState] = useState(() => safeStorage.getItem(hospitalStorageKey()) || null); // chỉ dùng khi tài khoản chưa gắn bệnh viện
  const hospitalRef = useRef(hospitalId);
  hospitalRef.current = hospitalId;
  const pickingHospitalRef = useRef(false);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const queuedRef = useRef(false);

  const setHospitalId = useCallback((nextId) => {
    const val = nextId ? String(nextId) : null;
    pickingHospitalRef.current = !val;
    hospitalRef.current = val;
    setHospitalIdState(val);
    const key = hospitalStorageKey();
    if (val) safeStorage.setItem(key, val);
    else safeStorage.removeItem(key);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    if (inFlightRef.current) {
      queuedRef.current = true;
      return;
    }
    inFlightRef.current = true;
    try {
      const q = hospitalRef.current ? `?hospitalId=${hospitalRef.current}` : '';
      const res = await get(`/api/v1/queue-tickets/me${q}`);
      const payload = res?.data || null;
      let hospitals = [];
      let effectiveData = payload;

      if (payload?.needHospital || pickingHospitalRef.current) {
        if (payload?.needHospital && hospitalRef.current) {
          hospitalRef.current = null;
          safeStorage.removeItem(hospitalStorageKey());
          if (mountedRef.current) setHospitalIdState(null);
        }
        const h = await get('/api/v1/queue-tickets/hospitals');
        hospitals = h?.data?.hospitals || [];
        if (pickingHospitalRef.current && payload && !payload.needHospital) {
          effectiveData = { ...payload, needHospital: true };
        }
      } else if (
        payload?.hospitalId &&
        !payload?.assignedHospitalId &&
        String(payload.hospitalId) !== String(hospitalRef.current || '')
      ) {
        const hydrated = String(payload.hospitalId);
        hospitalRef.current = hydrated;
        safeStorage.setItem(hospitalStorageKey(), hydrated);
        if (mountedRef.current) setHospitalIdState(hydrated);
      }

      if (!mountedRef.current) return;
      setState((s) => ({
        loading: false,
        data: effectiveData,
        hospitals: hospitals.length ? hospitals : s.hospitals,
        error: null,
      }));
    } catch (err) {
      console.error('Lỗi tải số thứ tự:', err);
      if (!mountedRef.current) return;
      if (hospitalRef.current) {
        hospitalRef.current = null;
        safeStorage.removeItem(hospitalStorageKey());
        setHospitalIdState(null);
        try {
          const h = await get('/api/v1/queue-tickets/hospitals');
          if (!mountedRef.current) return;
          setState((s) => ({
            loading: false,
            data: { ...(s.data || {}), needHospital: true },
            hospitals: h?.data?.hospitals || s.hospitals,
            error: null,
          }));
          return;
        } catch (_) {}
      }
      setState((s) => ({ ...s, loading: false, error: 'Không tải được thông tin lấy số. Vui lòng thử lại.' }));
    } finally {
      inFlightRef.current = false;
      if (queuedRef.current && mountedRef.current) {
        queuedRef.current = false;
        load();
      }
    }
  }, []);

  const needHospital = Boolean(state.data?.needHospital && !hospitalId);

  useEffect(() => {
    load();
    const q = hospitalId ? `?hospitalId=${hospitalId}` : '';
    return subscribeQueueSync({
      query: q,
      pollMs: POLL_MS,
      streamEnabled: !needHospital,
      onSync: load,
    });
  }, [load, hospitalId, needHospital]);

  const act = useCallback(async (fn) => {
    try {
      const res = await fn();
      pickingHospitalRef.current = false;
      notifyQueueChanged('ticket.updated');
      await load();
      return { ok: true, message: res?.message };
    } catch (err) {
      return { ok: false, message: err?.message || 'Không thực hiện được. Vui lòng thử lại.' };
    }
  }, [load]);

  const take = useCallback(() => act(() => post('/api/v1/queue-tickets', hospitalRef.current ? { hospitalId: hospitalRef.current } : {})), [act]);
  const cancel = useCallback(() => act(() => put(`/api/v1/queue-tickets/me/cancel${hospitalRef.current ? `?hospitalId=${hospitalRef.current}` : ''}`, {})), [act]);

  return { ...state, reload: load, take, cancel, hospitalId, setHospitalId };
}
