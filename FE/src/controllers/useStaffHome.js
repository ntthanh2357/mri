import { useCallback, useEffect, useState } from 'react';
import { get } from '../services/api.service';
import { buildStaffTasks, nextUpVisits, nextUpPrescriptions } from '../utils/staffTasks';
import { isFeatureEnabled } from '../constants/featureScope';

const VN_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const vnDateKey = (input) => {
  if (!input) return '';
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) return input.trim();
  const d = new Date(input);
  return isNaN(d.getTime()) ? '' : VN_DATE_FMT.format(d);
};

/** Dữ liệu trang chủ nhân viên: hàng đợi, bệnh án, hóa đơn (lễ tân), ca trực hôm nay.
 *  [P1-PharmacyQueue] Dược sĩ load hàng đợi Khoa Dược (GET /api/drugs/queue)
 *  thay vì my-queue — đúng nghiệp vụ "tiếp nhận đơn thuốc điện tử" (UC-PHA-01).
 *  [0013-MyAssignments] Bác sĩ load thêm ca phân công của mình (GET /api/v1/assignments/my)
 *  để đếm số ca chờ xác nhận nhận bàn giao (ACK) ngay trên trang chủ. */
const useStaffHome = (user) => {
  const [data, setData] = useState({ loading: true, visits: [], emr: [], invoices: [], prescriptions: [], assignments: [], schedule: null });

  const load = useCallback(async () => {
    if (!user) return;
    setData(d => ({ ...d, loading: true }));
    const isPharmacist = user.role === 'pharmacist';
    const isDoctor = ['doctor', 'department_head', 'radiologist'].includes(user.role);
    const isCleaner = user.role === 'cleaner'; // BE không cho vệ sinh đọc hàng đợi, bệnh án, lịch trực
    const isPlatformAdmin = ['admin', 'system_admin'].includes(user.role);
    const skipClinical = isCleaner || isPlatformAdmin;
    const [queueRes, pharmRes, emrRes, schedRes, invRes, assignRes] = await Promise.all([
      isPharmacist || skipClinical || user.role === 'hospital_admin' ? null : get('/api/v1/visits/my-queue').catch(() => null),
      isPharmacist && isFeatureEnabled('pharmacy') ? get('/api/drugs/queue').catch(() => null) : null,
      skipClinical ? null : get('/emr/records').catch(() => null),
      skipClinical ? null : get('/api/v1/schedules/my-schedule').catch(() => null),
      user.role === 'receptionist' ? get('/api/v1/invoices').catch(() => null) : null,
      isDoctor ? get('/api/v1/assignments/my').catch(() => null) : null,
    ]);
    const schedules = schedRes?.data?.schedules;
    const todayKey = vnDateKey(new Date());
    setData({
      loading: false,
      visits: queueRes?.visits || [],
      prescriptions: pharmRes?.data?.prescriptions || [],
      emr: emrRes?.status === 'success' && Array.isArray(emrRes.data) ? emrRes.data : [],
      invoices: invRes?.invoices || [],
      assignments: assignRes?.data || [],
      schedule: Array.isArray(schedules) ? schedules.find(s => vnDateKey(s.date) === todayKey) || null : null,
    });
  }, [user]);

  useEffect(() => { load(); }, [load]);

  return {
    ...data,
    tasks: buildStaffTasks(user?.role, data),
    nextUp: user?.role === 'pharmacist'
      ? nextUpPrescriptions(data.prescriptions)
      : nextUpVisits(user?.role, data.visits),
    reload: load,
  };
};

export default useStaffHome;
