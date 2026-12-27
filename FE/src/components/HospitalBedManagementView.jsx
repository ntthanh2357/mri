import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Plus,
  RefreshCw,
  Search,
  User,
  ArrowRightLeft,
  ShieldAlert,
  Building2,
  X,
  Lock,
  Sparkles,
  Info,
} from 'lucide-react';
import { get, post, put } from '../services/api.service';
import { markDomainDirty } from '../utils/dataInvalidation';
import InpatientEmergencyModal from './InpatientEmergencyModal';
import EdHandoffModal from './EdHandoffModal';
import Portal from './ui/Portal';
import { useAppDialog } from './ui/AppDialog';

const STATUS_MAP = {
  available: { label: 'Trống', bg: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
  reserved: { label: 'Đang giữ chỗ', bg: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  occupied: { label: 'Đang điều trị', bg: 'bg-rose-50 text-rose-700 border-rose-200', dot: 'bg-rose-500' },
  cleaning: { label: 'Đang khử khuẩn', bg: 'bg-purple-50 text-purple-700 border-purple-200', dot: 'bg-purple-500' },
};

const BED_TYPES = {
  standard: 'Nội trú U Não tiêu chuẩn',
  icu: 'Hồi sức Cấp cứu U Não (Neuro-ICU)',
  icu_standard: 'Hồi sức Cấp cứu U Não',
  icu_neuro_icp: 'Neuro-ICU Monitor ICP (Áp lực nội sọ)',
  icu_neuro_eeg: 'Neuro-ICU Monitor EEG (Chống co giật)',
  post_op_recovery: 'Hồi tỉnh sau mổ cắt u não (Craniotomy)',
  isolation: 'Cách ly vô trùng (Hóa trị Temozolomide)',
  vip: 'Phòng chăm sóc U Não VIP',
};

// Danh mục 4 Phân khu lâm sàng chuyên biệt thuộc Khoa Ung Thư Não
const NEURO_ONCOLOGY_DIVISIONS = [
  { id: 'all', name: 'Tất cả phân khu u não' },
  { id: 'KUTN-ICU', name: 'Hồi sức Cấp cứu U Não (Neuro-ICU)' },
  { id: 'KUTN-SURG', name: 'Phẫu thuật & Hồi tỉnh Mổ Mở Sọ' },
  { id: 'KUTN-CHEMO', name: 'Hóa trị & Xạ trị U Não' },
  { id: 'KUTN-PAL', name: 'Chăm sóc giảm nhẹ & Phục hồi' },
];

export default function HospitalBedManagementView({ currentUser }) {
  // Popup thay cho alert() của trình duyệt
  const { dialog, notify } = useAppDialog();
  const alert = (msg = '') => {
    const m = String(msg);
    const type = /thành công|^đã |đã (cập nhật|giải|xác nhận|hoàn tất)/i.test(m) ? 'success' : /^(vui lòng|bắt buộc)/i.test(m) ? 'info' : 'error';
    return notify(type === 'success' ? 'Thành công' : type === 'info' ? 'Thông báo' : 'Có lỗi xảy ra', m, type);
  };
  const [loading, setLoading] = useState(false);
  const [bedMapData, setBedMapData] = useState({ summary: {}, departments: [] });
  const [icuAlert, setIcuAlert] = useState(null);
  const [selectedDepartment, setSelectedDepartment] = useState('all');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [searchKeyword, setSearchKeyword] = useState('');
  // True khi BE trả 403/404 vì tài khoản chưa gán bệnh viện (vd: system admin) —
  // hiển thị banner giải thích thay vì sơ đồ giường toàn 0.
  const [noHospitalScope, setNoHospitalScope] = useState(false);

  // Modals state
  const [activeModal, setActiveModal] = useState(null); // 'reserve' | 'occupy' | 'release' | 'transfer' | 'create'
  const [selectedBed, setSelectedBed] = useState(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [patients, setPatients] = useState([]);
  const [inpatientEmergencyModalOpen, setInpatientEmergencyModalOpen] = useState(false);
  const [edHandoffModalOpen, setEdHandoffModalOpen] = useState(false);
  const [selectedEmergencyBed, setSelectedEmergencyBed] = useState(null);

  // Form states
  const [formPatientId, setFormPatientId] = useState('');
  const [formHoldHours, setFormHoldHours] = useState(4);
  const [formReason, setFormReason] = useState('');
  const [formDiagnosis, setFormDiagnosis] = useState('');
  const [formTargetBedId, setFormTargetBedId] = useState('');

  // Create bed form (Admin only) - Mặc định Đơn nguyên Hồi sức Cấp cứu U Não
  const [newBedDept, setNewBedDept] = useState('KUTN-ICU');
  const [newBedNumber, setNewBedNumber] = useState('');
  const [newBedRoom, setNewBedRoom] = useState('');
  const [newBedFloor, setNewBedFloor] = useState('Tầng 2');
  const [newBedType, setNewBedType] = useState('icu_neuro_icp');

  // Fetch bed map data
  const fetchBedData = useCallback(async () => {
    setLoading(true);
    try {
      const [mapRes, icuRes] = await Promise.all([
        get('/api/v1/hospital-beds/map-summary'),
        get('/api/v1/hospital-beds/neuro-icu-capacity').catch(() => null),
      ]);
      if (mapRes && mapRes.success) {
        setBedMapData(mapRes.data || { summary: {}, departments: [] });
      }
      if (icuRes && icuRes.success) {
        const d = icuRes.data || {};
        const total = d.totalBeds ?? d.total ?? 0;
        const occupied = d.occupiedBeds ?? d.occupied ?? 0;
        setIcuAlert({
          ...d,
          totalBeds: total,
          occupiedBeds: occupied,
          availableBeds: d.availableBeds ?? d.available ?? 0,
          reservedBeds: d.reservedBeds ?? d.reserved ?? 0,
          occupancyRate: d.occupancyRate ?? (total ? Math.round((occupied / total) * 100) : 0),
          alertMessage: d.alertMessage ?? d.message,
          isWarning: d.isWarning ?? d.alertLevel === 'WARNING',
          isCritical: d.isCritical ?? d.alertLevel === 'CRITICAL',
        });
      }
    } catch (err) {
      console.error('Lỗi tải dữ liệu buồng giường:', err);
      const msg = (err && (err.message || err.errorMessage)) || '';
      if ((err && (err.status === 403 || err.status === 404)) && /bệnh viện/i.test(msg)) {
        setNoHospitalScope(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Fetch patients list for dropdowns
  const fetchPatients = async () => {
    try {
      const res = await get('/api/patients?all=true');
      if (res && res.success) {
        setPatients(res.data || []);
      }
    } catch (err) {
      console.warn('Lỗi tải danh sách bệnh nhân:', err);
    }
  };

  useEffect(() => {
    fetchBedData();
    fetchPatients();
  }, [fetchBedData]);

  const role = currentUser?.role;
  const canCreateBed = ['hospital_admin', 'department_head'].includes(role);
  const canReserveBed = ['doctor', 'department_head', 'nurse', 'hospital_admin', 'receptionist'].includes(role);
  const canOccupyOrReleaseBed = ['doctor', 'department_head', 'nurse', 'hospital_admin'].includes(role);
  const canTransferBed = ['doctor', 'department_head', 'nurse', 'hospital_admin'].includes(role);
  const canCompleteCleaning = ['doctor', 'department_head', 'nurse', 'hospital_admin', 'cleaner'].includes(role);
  const canTriggerEmergency = ['doctor', 'department_head', 'nurse', 'hospital_admin'].includes(role);
  const canOpenEdHandoff = ['doctor', 'department_head', 'nurse', 'technician', 'radiologist', 'hospital_admin'].includes(role);
  const canOperateBedModal = canCreateBed || canReserveBed || canOccupyOrReleaseBed || canTransferBed;

  // Open action modal
  const handleOpenModal = (type, bed) => {
    if (type === 'create' && !canCreateBed) return;
    if (type === 'reserve' && !canReserveBed) return;
    if ((type === 'occupy' || type === 'release') && !canOccupyOrReleaseBed) return;
    if (type === 'transfer' && !canTransferBed) return;
    setSelectedBed(bed);
    setActiveModal(type);
    setFormPatientId(bed?.reservedForPatientId?._id || bed?.currentPatientId?._id || '');
    setFormHoldHours(4);
    setFormReason('');
    setFormDiagnosis('');
    setFormTargetBedId('');
  };

  const handleCloseModal = () => {
    setActiveModal(null);
    setSelectedBed(null);
  };

  // 1. Giữ chỗ giường bệnh (4 giờ)
  const handleReserve = async () => {
    if (!formPatientId) {
      alert('Vui lòng chọn bệnh nhân cần giữ chỗ.');
      return;
    }
    setActionLoading(true);
    try {
      const holdHoursNum = Number(formHoldHours) || 4;
      const res = await post(`/api/v1/hospital-beds/${selectedBed._id}/reserve`, {
        patientId: formPatientId,
        holdHours: holdHoursNum,
        reserveReason: holdHoursNum > 24 ? 'scheduled_craniotomy' : 'emergency',
        reason: formReason || 'Chờ tiếp nhận nhập viện',
        notes: formReason || 'Chờ tiếp nhận nhập viện',
      });
      if (res && res.success) {
        markDomainDirty('beds', 'visits');
        alert(res.message || 'Giữ chỗ giường bệnh thành công!');
        handleCloseModal();
        fetchBedData();
      } else {
        alert(res.message || 'Không thể giữ chỗ giường.');
      }
    } catch (err) {
      alert(err.message || 'Lỗi khi giữ chỗ giường bệnh.');
    } finally {
      setActionLoading(false);
    }
  };

  // 2. Nhập viện vào giường
  const handleOccupy = async () => {
    if (!formPatientId) {
      alert('Vui lòng chọn bệnh nhân nhập giường.');
      return;
    }
    setActionLoading(true);
    try {
      const res = await put(`/api/v1/hospital-beds/${selectedBed._id}/occupy`, {
        patientId: formPatientId,
        diagnosis: formDiagnosis || 'Điều trị nội trú',
      });
      if (res && res.success) {
        markDomainDirty('beds', 'visits');
        alert(res.message || 'Bệnh nhân đã nhập giường điều trị thành công!');
        handleCloseModal();
        fetchBedData();
      } else {
        alert(res.message || 'Không thể nhập giường.');
      }
    } catch (err) {
      alert(err.message || 'Lỗi khi nhập giường.');
    } finally {
      setActionLoading(false);
    }
  };

  // 3. Giải phóng giường khi xuất viện (hoặc hủy giữ chỗ → về available)
  const handleRelease = async () => {
    setActionLoading(true);
    try {
      const isCancellingReserve = selectedBed?.status === 'reserved';
      const noteText = formReason || (isCancellingReserve ? 'Hủy giữ chỗ giường bệnh' : 'Bệnh nhân xuất viện / chuyển khoa');
      const res = await put(`/api/v1/hospital-beds/${selectedBed._id}/release`, {
        toCleaning: !isCancellingReserve,
        notes: noteText,
        dischargeNotes: noteText,
      });
      if (res && res.success) {
        markDomainDirty('beds', 'visits');
        alert(isCancellingReserve
          ? 'Đã hủy giữ chỗ. Giường bệnh chuyển về trạng thái Trống.'
          : 'Đã giải phóng giường. Giường bệnh được chuyển sang trạng thái "Đang khử khuẩn".');
        handleCloseModal();
        fetchBedData();
      } else {
        alert(res.message || 'Không thể giải phóng giường.');
      }
    } catch (err) {
      alert(err.message || 'Lỗi giải phóng giường.');
    } finally {
      setActionLoading(false);
    }
  };

  // 4. Hoàn tất khử khuẩn
  const handleCompleteCleaning = async (bedId) => {
    if (!canCompleteCleaning) return;
    try {
      const res = await put(`/api/v1/hospital-beds/${bedId}/cleaning-complete`, {});
      if (res && res.success) {
        markDomainDirty('beds');
        alert('Đã hoàn tất khử khuẩn. Giường sẵn sàng đón bệnh nhân mới!');
        fetchBedData();
      } else {
        alert(res.message || 'Thất bại.');
      }
    } catch (err) {
      alert(err.message || 'Lỗi cập nhật trạng thái khử khuẩn.');
    }
  };

  // 5. Chuyển giường nội bộ viện
  const handleInternalTransfer = async () => {
    if (!formTargetBedId) {
      alert('Vui lòng chọn giường đích còn trống.');
      return;
    }
    setActionLoading(true);
    try {
      const res = await post('/api/v1/hospital-beds/transfer-internal', {
        fromBedId: selectedBed._id,
        toBedId: formTargetBedId,
        patientId: selectedBed?.currentPatientId?._id || formPatientId,
        reason: formReason || 'Chuyển buồng điều trị theo chỉ định chuyên môn',
        diagnosis: formDiagnosis || 'Theo dõi chuyên khoa',
      });
      if (res && res.success) {
        markDomainDirty('beds', 'visits');
        alert('Điều chuyển giường nội bộ thành công!');
        handleCloseModal();
        fetchBedData();
      } else {
        alert(res.message || 'Không thể chuyển giường.');
      }
    } catch (err) {
      alert(err.message || 'Lỗi khi điều chuyển giường.');
    } finally {
      setActionLoading(false);
    }
  };

  // 6. Thêm giường mới (Admin)
  const handleCreateBed = async () => {
    if (!newBedNumber.trim()) {
      alert('Vui lòng nhập số giường.');
      return;
    }
    setActionLoading(true);
    try {
      const getDepartmentFullName = (deptId) => {
        switch (deptId) {
          case 'KUTN-ICU':
          case 'ICU':
            return 'Khoa Ung Thư Não - Đơn nguyên Hồi Sức Cấp Cứu (Neuro-ICU)';
          case 'KUTN-SURG':
          case 'KNT':
            return 'Khoa Ung Thư Não - Đơn nguyên Phẫu Thuật & Hồi Tỉnh Mổ Mở Sọ (Post-Op Craniotomy)';
          case 'KUTN-CHEMO':
            return 'Khoa Ung Thư Não - Đơn nguyên Hóa Trị & Xạ Trị (Phác đồ Stupp / Temozolomide)';
          case 'KUTN-PAL':
            return 'Khoa Ung Thư Não - Đơn nguyên Chăm Sóc Giảm Nhẹ & Phục Hồi Chức Năng';
          default:
            return 'Khoa Ung Thư Não';
        }
      };

      const res = await post('/api/v1/hospital-beds', {
        departmentId: newBedDept,
        departmentName: getDepartmentFullName(newBedDept),
        bedNumber: newBedNumber.trim(),
        roomNumber: newBedRoom.trim() || 'Phòng U Não 101',
        floor: newBedFloor,
        type: newBedType,
      });
      if (res && res.success) {
        alert('Tạo giường bệnh chuyên khoa Ung Thư Não mới thành công!');
        handleCloseModal();
        setNewBedNumber('');
        fetchBedData();
      } else {
        alert(res.message || 'Không thể tạo giường.');
      }
    } catch (err) {
      alert(err.message || 'Lỗi tạo giường bệnh.');
    } finally {
      setActionLoading(false);
    }
  };

  // Filter beds
  const allBeds = (bedMapData.departments || []).flatMap(dept => 
    Object.values(dept.rooms || {}).flat()
  );

  const availableBedsList = allBeds.filter(b => b.status === 'available');

  const filteredDepartments = (bedMapData.departments || []).filter(dept => {
    if (selectedDepartment === 'all') return true;
    if (selectedDepartment === 'KUTN-ICU' && (dept.departmentId === 'KUTN-ICU' || dept.departmentId === 'ICU')) return true;
    if (selectedDepartment === 'KUTN-SURG' && (dept.departmentId === 'KUTN-SURG' || dept.departmentId === 'KNT')) return true;
    return dept.departmentId === selectedDepartment;
  });

  return (
    <div className="flex-1 bg-[#F8FAFC] p-4 md:p-6 overflow-y-auto space-y-6">
      {dialog}
      
      {/* Cảnh báo phạm vi: tài khoản chưa gán bệnh viện → không có dữ liệu giường */}
      {noHospitalScope && (
        <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-2xl p-4">
          <Info className="w-5 h-5 text-amber-700 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-bold text-amber-800">Chưa có dữ liệu giường bệnh theo bệnh viện</p>
            <p className="text-xs text-amber-700 mt-1 leading-relaxed">
              Tài khoản của bạn chưa được gán vào một bệnh viện cụ thể nên sơ đồ giường hiển thị bằng 0. Hãy gán bệnh viện cho tài khoản (Quản trị → Người dùng) hoặc đăng nhập bằng tài khoản quản lý bệnh viện để xem sơ đồ giường thật.
            </p>
          </div>
        </div>
      )}
      
      {/* ── HEADER & CAPACITY ALERT ────────────────────────────────────── */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
        <div>
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-cyan-50 rounded-xl text-cyan-700 border border-cyan-100">
              <Building2 className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl md:text-2xl font-bold text-slate-800 tracking-tight">
                Sơ đồ giường Khoa Ung Thư Não
              </h1>
              <p className="text-xs md:text-sm text-slate-500 mt-0.5">
                Quản lý phân bổ buồng giường nội trú u não: Hồi sức tụt não, Hậu phẫu mổ mở sọ vi phẫu, Hóa - Xạ trị và Chăm sóc giảm nhẹ
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {canOpenEdHandoff && (
            <button
              onClick={() => setEdHandoffModalOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-linear-to-r from-orange-600 to-amber-600 hover:from-orange-700 hover:to-amber-700 text-white text-xs md:text-sm font-semibold rounded-xl shadow-xs transition-all"
            >
              <ShieldAlert className="w-4 h-4" />
              Tiếp Nhận Từ Cấp Cứu (ISBAR)
            </button>
          )}
          {canCreateBed && (
            <button
              onClick={() => handleOpenModal('create', null)}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs md:text-sm font-semibold rounded-xl shadow-sm transition-all"
            >
              <Plus className="w-4 h-4" />
              Thêm Giường U Não
            </button>
          )}
          <button
            onClick={fetchBedData}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs md:text-sm font-semibold rounded-xl transition-all"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Làm mới
          </button>
        </div>
      </div>

      {/* ── NEURO-ICU CAPACITY ALERT WIDGET ─────────────────────────────── */}
      {icuAlert && (
        <div className={`p-4 rounded-2xl border flex flex-col md:flex-row items-start md:items-center justify-between gap-3 ${
          icuAlert.isCritical ? 'bg-rose-50 border-rose-200 text-rose-900' :
          icuAlert.isWarning ? 'bg-amber-50 border-amber-200 text-amber-900' :
          'bg-emerald-50 border-emerald-200 text-emerald-900'
        }`}>
          <div className="flex items-center gap-3">
            <ShieldAlert className={`w-5 h-5 shrink-0 ${
              icuAlert.isCritical ? 'text-rose-600 animate-pulse' :
              icuAlert.isWarning ? 'text-amber-600' : 'text-emerald-600'
            }`} />
            <div>
              <p className="text-sm font-bold">
                Công suất Giường Hồi sức U Não (Neuro-ICU): {icuAlert.occupancyRate}% ({icuAlert.occupiedBeds}/{icuAlert.totalBeds} giường)
              </p>
              <p className="text-xs opacity-80 mt-0.5">
                {icuAlert.alertMessage || `Khoa Ung Thư Não còn ${icuAlert.availableBeds} giường Neuro-ICU sẵn sàng cấp cứu tăng áp lực nội sọ / tụt não.`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs px-2.5 py-1 rounded-full font-bold bg-white/80 border border-current shadow-2xs">
              Trống: {icuAlert.availableBeds} | Giữ chỗ: {icuAlert.reservedBeds || 0}
            </span>
          </div>
        </div>
      )}

      {/* ── STATS BAR ──────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 md:gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
          <p className="text-xs text-slate-500 font-medium">Tổng số giường</p>
          <p className="text-2xl font-bold text-slate-800 mt-1">{bedMapData.summary?.totalBeds || 0}</p>
          <div className="mt-2 text-[11px] text-cyan-700 font-medium">Khoa Ung Thư Não</div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-emerald-100 shadow-2xs">
          <p className="text-xs text-emerald-700 font-medium">Giường trống</p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">{bedMapData.summary?.availableCount || 0}</p>
          <div className="mt-2 text-[11px] text-emerald-600 flex items-center gap-1 font-semibold">
            <span className="w-2 h-2 rounded-full bg-emerald-500" /> Sẵn sàng tiếp nhận
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-amber-100 shadow-2xs">
          <p className="text-xs text-amber-700 font-medium">Đang giữ chỗ (4h/48h)</p>
          <p className="text-2xl font-bold text-amber-600 mt-1">{bedMapData.summary?.reservedCount || 0}</p>
          <div className="mt-2 text-[11px] text-amber-600 flex items-center gap-1 font-semibold">
            <Clock className="w-3 h-3" /> Đang khóa chỗ
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-rose-100 shadow-2xs">
          <p className="text-xs text-rose-700 font-medium">Đang điều trị u não</p>
          <p className="text-2xl font-bold text-rose-600 mt-1">{bedMapData.summary?.occupiedCount || 0}</p>
          <div className="mt-2 text-[11px] text-rose-600 flex items-center gap-1 font-semibold">
            <User className="w-3 h-3" /> Bệnh nhân nội trú
          </div>
        </div>
      </div>

      {/* ── FILTERS ────────────────────────────────────────────────────── */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider mr-1">Phân khu:</span>
          {NEURO_ONCOLOGY_DIVISIONS.map((div) => {
            const isActive = selectedDepartment === div.id || 
              (div.id === 'KUTN-ICU' && selectedDepartment === 'ICU') ||
              (div.id === 'KUTN-SURG' && selectedDepartment === 'KNT');
            return (
              <button
                key={div.id}
                onClick={() => setSelectedDepartment(div.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  isActive ? 'bg-cyan-700 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {div.name}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Tìm theo số giường, phòng..."
              value={searchKeyword}
              onChange={(e) => setSearchKeyword(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-cyan-500"
            />
          </div>

          <select
            value={selectedStatus}
            onChange={(e) => setSelectedStatus(e.target.value)}
            className="text-xs px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none font-medium text-slate-700"
          >
            <option value="all">Tất cả trạng thái</option>
            <option value="available">Trống</option>
            <option value="reserved">Đang giữ chỗ</option>
            <option value="occupied">Đang điều trị</option>
            <option value="cleaning">Đang khử khuẩn</option>
          </select>
        </div>
      </div>

      {/* ── VISUAL BED GRID ────────────────────────────────────────────── */}
      <div className="space-y-6">
        {filteredDepartments.map((dept) => {
          const rooms = dept.rooms || {};
          return (
            <div key={dept.departmentId} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-cyan-600" />
                  <h2 className="text-base md:text-lg font-bold text-slate-800">{dept.departmentName}</h2>
                  <span className="text-xs px-2 py-0.5 bg-slate-100 text-slate-600 rounded-md font-semibold">
                    {dept.total} giường
                  </span>
                </div>
                <div className="flex items-center gap-3 text-xs">
                  <span className="text-emerald-600 font-medium">Trống: <b>{dept.available || 0}</b></span>
                  <span className="text-amber-600 font-medium">Giữ chỗ: <b>{dept.reserved || 0}</b></span>
                  <span className="text-rose-600 font-medium">Có người: <b>{dept.occupied || 0}</b></span>
                </div>
              </div>

              {/* Rooms inside department */}
              <div className="space-y-4">
                {Object.entries(rooms).map(([roomNumber, beds]) => {
                  const filteredBeds = beds.filter((b) => {
                    if (selectedStatus !== 'all' && b.status !== selectedStatus) return false;
                    if (searchKeyword.trim()) {
                      const kw = searchKeyword.toLowerCase();
                      const matchNumber = b.bedNumber?.toLowerCase().includes(kw);
                      const matchRoom = b.roomNumber?.toLowerCase().includes(kw);
                      const matchPt = (b.currentPatientId?.profile?.name || b.currentPatientId?.profile?.fullName || '').toLowerCase().includes(kw);
                      return matchNumber || matchRoom || matchPt;
                    }
                    return true;
                  });

                  if (filteredBeds.length === 0) return null;

                  return (
                    <div key={roomNumber} className="bg-slate-50/60 p-4 rounded-xl border border-slate-100">
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
                          {roomNumber} {filteredBeds[0]?.floor ? `(${filteredBeds[0].floor})` : ''}
                        </span>
                        <span className="text-[11px] text-slate-400 font-medium">{filteredBeds.length} giường</span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                        {filteredBeds.map((bed) => {
                          const statusConfig = STATUS_MAP[bed.status] || STATUS_MAP.available;
                          const patientName = bed.currentPatientId?.profile?.name ||
                                              bed.currentPatientId?.profile?.fullName ||
                                              bed.reservedForPatientId?.profile?.name ||
                                              bed.reservedForPatientId?.profile?.fullName ||
                                              null;

                          return (
                            <div
                              key={bed._id}
                              className={`p-3.5 bg-white rounded-xl border transition-all duration-200 shadow-2xs hover:shadow-md flex flex-col justify-between ${
                                bed.status === 'available' ? 'border-emerald-200 hover:border-emerald-400' :
                                bed.status === 'reserved' ? 'border-amber-200 hover:border-amber-400' :
                                bed.status === 'occupied' ? 'border-rose-200 hover:border-rose-400' :
                                'border-purple-200 hover:border-purple-400'
                              }`}
                            >
                              <div>
                                <div className="flex items-center justify-between mb-2">
                                  <span className="text-sm font-bold text-slate-800">
                                    Giường {bed.bedNumber}
                                  </span>
                                  <span className={`text-[11px] px-2 py-0.5 rounded-full font-bold border flex items-center gap-1 ${statusConfig.bg}`}>
                                    <span className={`w-1.5 h-1.5 rounded-full ${statusConfig.dot}`} />
                                    {statusConfig.label}
                                  </span>
                                </div>

                                <p className="text-[11px] text-slate-500">
                                  Phân loại: <span className="font-semibold text-slate-700">{BED_TYPES[bed.type] || bed.type}</span>
                                </p>

                                {/* Nhãn trang thiết bị chuyên khoa Ung Thư Não */}
                                <div className="flex flex-wrap items-center gap-1 mt-1.5">
                                  {(bed.hasIcpMonitor || bed.type === 'icu_neuro_icp') && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-semibold">
                                      ICP Monitor
                                    </span>
                                  )}
                                  {(bed.hasEegMonitor || bed.type === 'icu_neuro_eeg') && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold">
                                      EEG Monitor
                                    </span>
                                  )}
                                  {(bed.isIsolationRoom || bed.type === 'isolation') && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 font-semibold">
                                      Buồng vô trùng
                                    </span>
                                  )}
                                  {bed.type === 'post_op_recovery' && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200 font-semibold">
                                      Hậu phẫu mở sọ
                                    </span>
                                  )}
                                </div>

                                {bed.notes && (
                                  <p className="text-[10px] text-slate-500 mt-1.5 line-clamp-2 italic bg-slate-50 p-1.5 rounded border border-slate-100">
                                    {bed.notes}
                                  </p>
                                )}

                                {patientName && (
                                  <div className="mt-2 p-2 bg-slate-50 rounded-lg border border-slate-100">
                                    <p className="text-[11px] text-slate-400 font-medium">Bệnh nhân u não:</p>
                                    <p className="text-xs font-bold text-slate-800 truncate">{patientName}</p>
                                    {bed.reservedUntil && bed.status === 'reserved' && (
                                      <p className="text-[10px] text-amber-600 font-semibold mt-1 flex items-center gap-1">
                                        <Clock className="w-3 h-3" />
                                        Hết hạn giữ chỗ: {new Date(bed.reservedUntil).toLocaleTimeString('vi-VN')}
                                      </p>
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* Clinical Action Buttons */}
                              {(canReserveBed || canOccupyOrReleaseBed || canTransferBed || canCompleteCleaning || canTriggerEmergency) && (
                                <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
                                {bed.status === 'available' && (
                                  <>
                                    {canReserveBed && (
                                      <button
                                        onClick={() => handleOpenModal('reserve', bed)}
                                        className="flex-1 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-lg text-xs font-bold transition-all border border-amber-200"
                                      >
                                        Giữ chỗ 4h
                                      </button>
                                    )}
                                    {canOccupyOrReleaseBed && (
                                      <button
                                        onClick={() => handleOpenModal('occupy', bed)}
                                        className="flex-1 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all shadow-2xs"
                                      >
                                        Nhập giường
                                      </button>
                                    )}
                                  </>
                                )}

                                {bed.status === 'reserved' && canOccupyOrReleaseBed && (
                                  <>
                                    <button
                                      onClick={() => handleOpenModal('occupy', bed)}
                                      className="flex-1 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all shadow-2xs"
                                    >
                                      Vào giường
                                    </button>
                                    <button
                                      onClick={() => handleOpenModal('release', bed)}
                                      className="py-1.5 px-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg text-xs font-semibold"
                                    >
                                      Hủy chỗ
                                    </button>
                                  </>
                                )}

                                {bed.status === 'occupied' && (
                                  <>
                                    {canTriggerEmergency && (
                                      <button
                                        onClick={() => {
                                          setSelectedEmergencyBed(bed);
                                          setInpatientEmergencyModalOpen(true);
                                        }}
                                        className="w-full py-1.5 mb-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold shadow-xs flex items-center justify-center gap-1.5 transition-all"
                                      >
                                        <AlertTriangle className="w-3.5 h-3.5" /> Báo Động Cấp Cứu Tại Giường
                                      </button>
                                    )}
                                    {canTransferBed && (
                                      <button
                                        onClick={() => handleOpenModal('transfer', bed)}
                                        className="flex-1 py-1.5 bg-cyan-50 hover:bg-cyan-100 text-cyan-800 rounded-lg text-xs font-bold border border-cyan-200 flex items-center justify-center gap-1"
                                      >
                                        <ArrowRightLeft className="w-3 h-3" /> Chuyển
                                      </button>
                                    )}
                                    {canOccupyOrReleaseBed && (
                                      <button
                                        onClick={() => handleOpenModal('release', bed)}
                                        className="flex-1 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg text-xs font-bold border border-rose-200"
                                      >
                                        Trả giường
                                      </button>
                                    )}
                                  </>
                                )}

                                {bed.status === 'cleaning' && canCompleteCleaning && (
                                  <button
                                    onClick={() => handleCompleteCleaning(bed._id)}
                                    className="w-full py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-xs font-bold flex items-center justify-center gap-1 shadow-2xs"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" /> Đã khử khuẩn xong
                                  </button>
                                )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* ── MODALS FOR ACTIONS ─────────────────────────────────────────── */}
      {canOperateBedModal && activeModal && (
        <Portal>
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="text-lg font-bold text-slate-800">
                {activeModal === 'reserve' && `Giữ Chỗ Giường ${selectedBed?.bedNumber} (Khóa 4h)`}
                {activeModal === 'occupy' && `Nhập Viện Vào Giường ${selectedBed?.bedNumber}`}
                {activeModal === 'release' && `Giải Phóng Giường ${selectedBed?.bedNumber}`}
                {activeModal === 'transfer' && `Điều Chuyển Bệnh Nhân (Giường ${selectedBed?.bedNumber})`}
                {activeModal === 'create' && 'Thêm giường bệnh mới'}
                </h3>
              <button onClick={handleCloseModal} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Content for Reserve */}
            {activeModal === 'reserve' && (
              <div className="space-y-3">
                <p className="text-xs text-slate-500">
                  Cơ chế khóa giữ chỗ ngăn ngừa 2 bác sĩ cùng chỉ định 1 giường tại cùng thời điểm (Chống Race Condition - TT 13/2025).
                </p>
                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Chọn bệnh nhân giữ chỗ:</label>
                  <select
                    value={formPatientId}
                    onChange={(e) => setFormPatientId(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  >
                    <option value="">-- Chọn bệnh nhân --</option>
                    {patients.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.profile?.name || p.profile?.fullName || p.email} ({p.profile?.medicalId || 'N/A'})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Thời gian giữ chỗ tối đa:</label>
                  <select
                    value={formHoldHours}
                    onChange={(e) => setFormHoldHours(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  >
                    <option value={2}>2 giờ</option>
                    <option value={4}>4 giờ (Cấp cứu u não / Tăng áp lực nội sọ cấp)</option>
                    <option value={8}>8 giờ (Hội chẩn / Chờ kết quả MRI)</option>
                    <option value={12}>12 giờ</option>
                    <option value={48}>48 giờ (Mổ mở sọ vi phẫu cắt u não theo kế hoạch - Craniotomy)</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Lý do giữ chỗ chuyên môn:</label>
                  <div className="flex flex-wrap gap-1 mb-1.5">
                    {[
                      'Mổ mở sọ vi phẫu cắt u não (Craniotomy)',
                      'Cấp cứu tăng áp lực nội sọ / Tụt kẹt não',
                      'Hồi sức tích cực sau phẫu thuật u não (Neuro-ICU)',
                      'Vào viện truyền hóa chất Temozolomide (Phác đồ Stupp)',
                      'Hội chẩn Tumor Board u não đa chuyên khoa'
                    ].map((reasonText) => (
                      <button
                        key={reasonText}
                        type="button"
                        onClick={() => setFormReason(reasonText)}
                        className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 hover:bg-cyan-50 hover:text-cyan-700 border border-slate-200 transition-all"
                      >
                        + {reasonText}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows={2}
                    placeholder="Nhập hoặc chọn nhanh lý do chuyên môn u não ở trên..."
                    value={formReason}
                    onChange={(e) => setFormReason(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-2">
                  <button onClick={handleCloseModal} className="px-4 py-2 bg-slate-100 rounded-xl text-xs font-semibold text-slate-600">
                    Hủy
                  </button>
                  <button
                    onClick={handleReserve}
                    disabled={actionLoading}
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold shadow-xs"
                  >
                    {actionLoading ? 'Đang khóa giường...' : 'Xác nhận giữ chỗ'}
                  </button>
                </div>
              </div>
            )}

            {/* Content for Occupy */}
            {activeModal === 'occupy' && (
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Chọn bệnh nhân nhập giường:</label>
                  <select
                    value={formPatientId}
                    onChange={(e) => setFormPatientId(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  >
                    <option value="">-- Chọn bệnh nhân --</option>
                    {patients.map((p) => (
                      <option key={p._id} value={p._id}>
                        {p.profile?.name || p.profile?.fullName || p.email} ({p.profile?.medicalId || 'N/A'})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Chẩn đoán u não nhập khoa:</label>
                  <div className="flex flex-wrap gap-1 mb-1.5">
                    {[
                      'U nguyên bào thần kinh đệm (Glioblastoma - GBM)',
                      'U màng não thùy trán / thái dương (Meningioma)',
                      'U tuyến yên chèn ép giao thoa thị (Pituitary Adenoma)',
                      'U sao bào lông độ I-II (Astrocytoma)',
                      'U thần kinh thính giác (Vestibular Schwannoma)',
                      'U não thứ phát di căn (Metastatic Brain Tumor)'
                    ].map((diagText) => (
                      <button
                        key={diagText}
                        type="button"
                        onClick={() => setFormDiagnosis(diagText)}
                        className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 hover:bg-emerald-50 hover:text-emerald-700 border border-slate-200 transition-all"
                      >
                        + {diagText}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    placeholder="Nhập hoặc chọn nhanh chẩn đoán u não..."
                    value={formDiagnosis}
                    onChange={(e) => setFormDiagnosis(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-2">
                  <button onClick={handleCloseModal} className="px-4 py-2 bg-slate-100 rounded-xl text-xs font-semibold text-slate-600">
                    Hủy
                  </button>
                  <button
                    onClick={handleOccupy}
                    disabled={actionLoading}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs"
                  >
                    {actionLoading ? 'Đang lưu...' : 'Xác nhận nhập giường'}
                  </button>
                </div>
              </div>
            )}

            {/* Content for Release */}
            {activeModal === 'release' && (
              <div className="space-y-3">
                <p className="text-xs text-slate-600">
                  Khi xác nhận xuất viện hoặc trả giường, giường sẽ tự động chuyển sang trạng thái <b>Đang khử khuẩn</b> để hộ lý/điều dưỡng vệ sinh trước khi đón bệnh nhân mới.
                </p>
                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Ghi chú xuất viện / Trả giường:</label>
                  <textarea
                    rows={2}
                    placeholder="Ghi chú diễn tiến xuất viện hoặc lý do trả giường..."
                    value={formReason}
                    onChange={(e) => setFormReason(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  />
                </div>
                <div className="pt-2 flex items-center justify-end gap-2">
                  <button onClick={handleCloseModal} className="px-4 py-2 bg-slate-100 rounded-xl text-xs font-semibold text-slate-600">
                    Hủy
                  </button>
                  <button
                    onClick={handleRelease}
                    disabled={actionLoading}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold shadow-xs"
                  >
                    {actionLoading ? 'Đang xử lý...' : 'Xác nhận giải phóng giường'}
                  </button>
                </div>
              </div>
            )}

            {/* Content for Transfer Internal */}
            {activeModal === 'transfer' && (
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Chọn giường đích chuyển đến (Đang trống):</label>
                  <select
                    value={formTargetBedId}
                    onChange={(e) => setFormTargetBedId(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  >
                    <option value="">-- Chọn giường trống đích --</option>
                    {availableBedsList.map((b) => (
                      <option key={b._id} value={b._id}>
                        Giường {b.bedNumber} - {b.roomNumber} ({b.departmentName || b.departmentId})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Lý do điều chuyển buồng nội khoa U Não:</label>
                  <div className="flex flex-wrap gap-1 mb-1.5">
                    {[
                      'Hậu phẫu u não ổn định: Chuyển từ Hồi tỉnh về Buồng nội trú',
                      'Tăng áp lực nội sọ / Co giật: Chuyển khẩn cấp vào Neuro-ICU (ICP/EEG)',
                      'Chu kỳ hóa trị: Chuyển vào buồng cách ly vô trùng Temozolomide',
                      'Chuyển sang buồng Chăm sóc giảm nhẹ & Phục hồi chức năng'
                    ].map((transReason) => (
                      <button
                        key={transReason}
                        type="button"
                        onClick={() => setFormReason(transReason)}
                        className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 hover:bg-cyan-50 hover:text-cyan-700 border border-slate-200 transition-all"
                      >
                        + {transReason}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows={2}
                    placeholder="VD: Chuyển từ ICU sang phòng nội trú sau mổ u não 48h..."
                    value={formReason}
                    onChange={(e) => setFormReason(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  />
                </div>

                <div className="pt-2 flex items-center justify-end gap-2">
                  <button onClick={handleCloseModal} className="px-4 py-2 bg-slate-100 rounded-xl text-xs font-semibold text-slate-600">
                    Hủy
                  </button>
                  <button
                    onClick={handleInternalTransfer}
                    disabled={actionLoading}
                    className="px-4 py-2 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl text-xs font-bold shadow-xs"
                  >
                    {actionLoading ? 'Đang điều chuyển...' : 'Xác nhận chuyển giường'}
                  </button>
                </div>
              </div>
            )}

            {/* Content for Create Bed (Admin only) */}
            {activeModal === 'create' && (
              <div className="space-y-3">
                <div>
                  <label className="text-xs font-bold text-slate-700 mb-1 block">Đơn nguyên thuộc Khoa Ung Thư Não:</label>
                  <select
                    value={newBedDept}
                    onChange={(e) => setNewBedDept(e.target.value)}
                    className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                  >
                    <option value="KUTN-ICU">Khoa Ung Thư Não - Đơn nguyên Hồi Sức Cấp Cứu (Neuro-ICU)</option>
                    <option value="KUTN-SURG">Khoa Ung Thư Não - Đơn nguyên Phẫu Thuật & Hồi Tỉnh Mổ Mở Sọ</option>
                    <option value="KUTN-CHEMO">Khoa Ung Thư Não - Đơn nguyên Hóa Trị & Xạ Trị (Phác đồ Stupp)</option>
                    <option value="KUTN-PAL">Khoa Ung Thư Não - Đơn nguyên Chăm Sóc Giảm Nhẹ & Phục Hồi Chức Năng</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs font-bold text-slate-700 mb-1 block">Số giường:</label>
                    <input
                      type="text"
                      placeholder="VD: ICU-04, SURG-205..."
                      value={newBedNumber}
                      onChange={(e) => setNewBedNumber(e.target.value)}
                      className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-700 mb-1 block">Phòng:</label>
                    <input
                      type="text"
                      placeholder="VD: Phòng Hồi tỉnh 201"
                      value={newBedRoom}
                      onChange={(e) => setNewBedRoom(e.target.value)}
                      className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs font-bold text-slate-700 mb-1 block">Tầng:</label>
                    <input
                      type="text"
                      placeholder="VD: Tầng 2"
                      value={newBedFloor}
                      onChange={(e) => setNewBedFloor(e.target.value)}
                      className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-700 mb-1 block">Phân loại giường u não:</label>
                    <select
                      value={newBedType}
                      onChange={(e) => setNewBedType(e.target.value)}
                      className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none"
                    >
                      <option value="icu_neuro_icp">Neuro-ICU (Monitor ICP đo áp lực nội sọ)</option>
                      <option value="icu_neuro_eeg">Neuro-ICU (Monitor EEG theo dõi co giật u não)</option>
                      <option value="post_op_recovery">Hồi tỉnh sau mổ mở sọ (Post-Op Craniotomy)</option>
                      <option value="isolation">Buồng cách ly vô trùng (Hóa trị Temozolomide)</option>
                      <option value="standard">Nội trú U Não tiêu chuẩn</option>
                      <option value="vip">Phòng chăm sóc U Não VIP</option>
                    </select>
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-end gap-2">
                  <button onClick={handleCloseModal} className="px-4 py-2 bg-slate-100 rounded-xl text-xs font-semibold text-slate-600">
                    Hủy
                  </button>
                  <button
                    onClick={handleCreateBed}
                    disabled={actionLoading}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs"
                  >
                    {actionLoading ? 'Đang tạo...' : 'Tạo giường mới'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
        </Portal>
      )}

      {/* Modal Cấp Cứu Nội Viện 1-Chạm */}
      {canTriggerEmergency && (
        <InpatientEmergencyModal
          isOpen={inpatientEmergencyModalOpen}
          onClose={() => {
            setInpatientEmergencyModalOpen(false);
            setSelectedEmergencyBed(null);
          }}
          bed={selectedEmergencyBed}
          patient={selectedEmergencyBed?.currentPatientId}
          onSuccess={() => fetchBedData()}
        />
      )}

      {/* Modal Bàn Giao ISBAR từ Khoa Cấp Cứu */}
      {canOpenEdHandoff && (
        <EdHandoffModal
          isOpen={edHandoffModalOpen}
          currentUser={currentUser}
          onClose={() => setEdHandoffModalOpen(false)}
          onSuccess={() => fetchBedData()}
        />
      )}
    </div>
  );
}
