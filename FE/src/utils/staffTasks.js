import { isFeatureEnabled } from '../constants/featureScope.js';
// Trang chủ nhân viên — "Việc cần làm hôm nay".
// Hàm thuần (không gọi API, không import react-native) để test được bằng node.

export const SHIFT_LABELS = {
  'sáng': 'Ca sáng',
  'chiều': 'Ca chiều',
  'tối': 'Ca tối',
  'cả ngày': 'Cả ngày',
};

const DONE = ['hoàn tất', 'đã đóng', 'đã hủy'];
const SCAN_STATUSES = ['chờ chụp', 'chờ chụp lại', 'chờ chụp sau phẫu thuật', 'đang chụp'];
const countStatus = (visits, statuses) => visits.filter(v => statuses.includes(v.status)).length;
const task = (key, label, hint, count, route, params) => ({ key, label, hint, count, route, params });

/** Danh sách việc theo role; việc còn tồn (count > 0) lên trước, giữ thứ tự ưu tiên trong từng nhóm. */
export const buildStaffTasks = (role, { visits = [], emr = [], invoices = [], prescriptions = [], assignments = [] } = {}) => {
  let list = [];
  if (role === 'doctor' || role === 'department_head') {
    list = [
      // [0013-MyAssignments] Ca phân công chờ xác nhận nhận bàn giao (ACK) — lên đầu
      // vì BS chưa ACK thì hệ thống chưa thể theo dõi tiến độ đúng hạn chót.
      task('assign', 'Ca phân công chờ xác nhận', 'Đọc phim / điều trị được giao, cần xác nhận nhận ca', assignments.filter(a => a.status === 'pending').length, 'MyAssignments', { tab: 'pending' }),
      task('exam', 'Bệnh nhân chờ khám', 'Đã tiếp nhận, chưa bắt đầu khám', countStatus(visits, ['đang chờ', 'chờ khám bệnh']), 'DoctorWorkQueue', { tab: 'examQueue' }),
      task('examining', 'Đang khám, chưa kết thúc', 'Kê đơn hoặc ra y lệnh rồi kết thúc ca', countStatus(visits, ['đang khám']), 'DoctorWorkQueue', { tab: 'examQueue' }),
      task('read', 'Phim chờ đọc kết quả', 'Đã chụp xong, chờ bác sĩ kết luận', countStatus(visits, ['chờ bác sĩ đọc', 'chờ kết quả AI']), 'DoctorWorkQueue', { tab: 'mriQueue' }),
      task('scan', 'Ca chụp MRI đang xử lý', 'Chờ chụp hoặc đang chụp, bác sĩ có thể thao tác thay KTV', countStatus(visits, SCAN_STATUSES), 'DoctorWorkQueue', { tab: 'mriQueue' }),
      task('sign', 'Bệnh án chờ ký duyệt', 'Hồ sơ EMR chưa ký số', emr.filter(r => r.signStatus === 'Chưa duyệt').length, 'EMRDashboard', { tab: 'records' }),
    ];
  } else if (role === 'radiologist') {
    list = [
      task('assign', 'Ca phân công chờ xác nhận', 'Phim MRI được giao đọc, cần xác nhận nhận ca', assignments.filter(a => a.status === 'pending').length, 'MyAssignments', { tab: 'pending' }),
      task('read', 'Phim MRI chờ đọc & ký số', 'Đã chụp xong hoặc đã có AI, chờ BS CĐHA kết luận', countStatus(visits, ['chờ bác sĩ đọc', 'chờ kết quả AI']), 'DoctorWorkQueue', { tab: 'mriQueue' }),
      task('tumor_board', 'Ca chờ Hội chẩn Tumor Board', 'Ca RANO tiến triển (PD) hoặc u phức tạp chờ hội chẩn', countStatus(visits, ['chờ hội chẩn']), 'DoctorWorkQueue', { tab: 'all' }),
      task('scan', 'Ca chụp MRI đang thực hiện', 'Theo dõi tiến độ phòng chụp PACS', countStatus(visits, SCAN_STATUSES), 'DoctorWorkQueue', { tab: 'mriQueue' }),
    ];
  } else if (role === 'lab_technician') {
    list = [
      task('lab_pending', 'Bệnh nhân cần xét nghiệm (LIS)', 'Tiếp nhận mẫu & nhập kết quả xét nghiệm', countStatus(visits, ['đang chờ', 'đang khám', 'chờ bác sĩ đọc']), 'DoctorPatientList'),
      task('lab_emr', 'Hồ sơ bệnh án cần tra cứu', 'Tra cứu bệnh án & chỉ số eGFR/sinh hóa', emr.length, 'EMRDashboard', { tab: 'records' }),
    ];
  } else if (role === 'technician') {
    list = [
      task('scan', 'Ca chờ chụp MRI', 'Kiểm tra an toàn rồi đưa vào buồng chụp', countStatus(visits, SCAN_STATUSES.filter(x => x !== 'đang chụp')), 'DoctorWorkQueue', { tab: 'mriQueue' }),
      task('upload', 'Đang chụp, chưa nộp phim', 'Tải ảnh phim lên để AI phân tích', countStatus(visits, ['đang chụp']), 'DoctorWorkQueue', { tab: 'mriQueue' }),
    ];
  } else if (role === 'nurse') {
    list = [
      task('vitals', 'Chờ đo sinh hiệu', 'Bệnh nhân đã tiếp nhận, chưa có sinh hiệu', countStatus(visits, ['đang chờ']), 'NurseTriage'),
      task('inpatient', 'Bệnh nhân nội trú cần theo dõi', 'Ghi phiếu chăm sóc trong ca', emr.filter(r => r.admissionType === 'Nội trú').length, 'EMRDashboard', { tab: 'care' }),
    ];
  } else if (role === 'receptionist') {
    list = [
      task('billing', 'Hóa đơn chờ thu', 'Thu tiền mặt, PayOS hoặc áp dụng BHYT', invoices.filter(i => i.status === 'chờ thanh toán').length, 'NurseReception', { tab: 'billing' }),
      task('today', 'Lượt tiếp đón hôm nay', 'Lượt khám đã tạo trong ngày', visits.length, 'NurseReception', { tab: 'myQueue' }),
    ];
  } else if (role === 'pharmacist' && isFeatureEnabled('pharmacy')) {
    // [P1-PharmacyQueue] Việc cần làm của Dược sĩ từ hàng đợi Khoa Dược (GET /api/drugs/queue)
    const countDisp = (statuses) => prescriptions.filter(p => statuses.includes(p.dispenseStatus)).length;
    list = [
      task('verify', 'Đơn thuốc chờ thẩm định kép', 'Cảnh báo CRITICAL — rà soát liều, tương tác, dị ứng trước khi duyệt', countDisp(['AWAITING_PHARMACY_VERIFICATION']), 'PharmacyQueue', { tab: 'awaiting' }),
      task('ready', 'Đơn sẵn sàng xuất phát', 'Đã thẩm định — chờ phát khi bệnh nhân nhận thuốc', countDisp(['READY']), 'PharmacyQueue', { tab: 'ready' }),
      task('dispense', 'Đơn chờ phát thuốc', 'Kiểm tra thanh toán tiền thuốc rồi xuất kho cấp phát', countDisp(['PENDING_DISPENSE']), 'PharmacyQueue', { tab: 'pending' }),
    ];
  }
  return [...list.filter(t => t.count > 0), ...list.filter(t => t.count === 0)];
};

const NEXT_STATUSES = {
  doctor: ['đang chờ', 'chờ khám bệnh', 'đang khám', 'chờ bác sĩ đọc', 'chờ kết quả AI', 'chờ hội chẩn', ...SCAN_STATUSES],
  department_head: ['đang chờ', 'chờ khám bệnh', 'đang khám', 'chờ bác sĩ đọc', 'chờ kết quả AI', 'chờ hội chẩn', 'chờ nhập viện', ...SCAN_STATUSES],
  radiologist: ['chờ bác sĩ đọc', 'chờ kết quả AI', 'chờ hội chẩn', 'đang chụp'],
  lab_technician: ['đang khám', 'đang chờ', 'chờ bác sĩ đọc'],
  technician: SCAN_STATUSES,
  nurse: ['đang chờ'],
};

/** Các ca tiếp theo cần xử lý của role (role khác: mọi ca chưa xong); ca cấp cứu lên đầu. */
export const nextUpVisits = (role, visits = [], limit = 5) => {
  const statuses = NEXT_STATUSES[role];
  const list = visits.filter(v => (statuses ? statuses.includes(v.status) : !DONE.includes(v.status)));
  return [...list]
    .sort((a, b) => (b.priority === 'khẩn cấp') - (a.priority === 'khẩn cấp'))
    .slice(0, limit);
};

/** Đơn thuốc tiếp theo của Dược sĩ: CRITICAL/cấp cứu lên đầu, mới nhất trước. (P1-PharmacyQueue) */
export const nextUpPrescriptions = (prescriptions = [], limit = 5) =>
  [...prescriptions]
    .sort((a, b) => {
      const isCrit = (p) => p.clinicalSafety?.status === 'CRITICAL' || p.clinicalSafety?.overrideCategory === 'ACUTE_EMERGENCY';
      if (isCrit(a) && !isCrit(b)) return -1;
      if (!isCrit(a) && isCrit(b)) return 1;
      return new Date(b.createdAt) - new Date(a.createdAt);
    })
    .slice(0, limit)
    .map(p => ({
      _id: p._id,
      patientId: p.patient_id,
      reason: p.diagnosis || 'Đơn thuốc điện tử',
      createdAt: p.createdAt,
      priority: (p.clinicalSafety?.status === 'CRITICAL' || p.clinicalSafety?.overrideCategory === 'ACUTE_EMERGENCY') ? 'khẩn cấp' : 'thường',
      status: PHARMACY_STATUS_VI[p.dispenseStatus] || p.dispenseStatus,
    }));

const PHARMACY_STATUS_VI = {
  AWAITING_PHARMACY_VERIFICATION: 'Chờ thẩm định kép',
  READY: 'Sẵn sàng phát thuốc',
  PENDING_DISPENSE: 'Chờ phát thuốc',
  PARTIALLY_DISPENSED: 'Phát từng phần',
  DISPENSED: 'Đã phát thuốc',
  REJECTED_BY_PHARMACY: 'Khoa Dược từ chối',
  CANCELLED: 'Đã hủy',
};
