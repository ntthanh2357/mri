import { useEffect, useState } from 'react';
import { post } from '../services/api.service';

const VIEW_REFRESH_MS = 10 * 60 * 1000; // làm mới link ảnh ký 15 phút trước khi hết hạn

/**
 * UC-PAT-09 — Trang xem bệnh án qua QR (công khai).
 * ?q=<mã QR, sống 5 phút> → đổi lấy vé xem → URL chuyển sang ?v=<vé xem> (lưu dấu trang/tải lại vẫn xem được).
 */
export function useSharedRecord(route, navigation) {
  const q = route?.params?.q;
  const v = route?.params?.v;
  const [state, setState] = useState({ loading: true, data: null, error: null });

  useEffect(() => {
    let alive = true;
    let refreshTimer = null;
    (async () => {
      setState({ loading: true, data: null, error: null });
      try {
        let viewerToken = v;
        if (!viewerToken && q) {
          const r = await post('/api/v1/shared-records/redeem', { qrToken: q });
          viewerToken = r?.data?.viewerToken;
          // Đổi URL sang vé xem, bỏ mã QR (mã QR sẽ hết hạn sau 5 phút)
          navigation.setParams({ q: undefined, v: viewerToken });
          return; // effect chạy lại với ?v=
        }
        if (!viewerToken) throw new Error('Liên kết không hợp lệ. Hãy quét lại mã QR của bệnh nhân.');
        const fetchView = async () => {
          const res = await post('/api/v1/shared-records/view', { viewerToken });
          if (alive) setState({ loading: false, data: res?.data || null, error: null });
        };
        await fetchView();
        if (!alive) return;
        refreshTimer = setInterval(() => {
          fetchView().catch(() => {});
        }, VIEW_REFRESH_MS);
      } catch (err) {
        if (alive) setState({ loading: false, data: null, error: err?.message || 'Không mở được bệnh án.' });
      }
    })();
    return () => {
      alive = false;
      if (refreshTimer) clearInterval(refreshTimer);
    };
  }, [q, v, navigation]);

  return state;
}
