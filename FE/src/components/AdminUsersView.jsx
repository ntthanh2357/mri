import React, { useState, useEffect } from 'react';
import {
  Users,
  Search,
  UserCheck,
  UserX,
  ShieldAlert,
  Mail,
  Phone,
  MapPin,
  FileText,
  X,
  User,
  Activity,
  Calendar,
  Lock,
  Unlock,
  Plus,
  Loader2,
  ShieldCheck
} from 'lucide-react';
import { apiRequest } from '../utils/apiClient';
import { localAvatarUri } from '../utils/localAvatar';
import { passwordPolicyError } from '../utils/passwordPolicy';
import Config from '../constants/config';
import { assetUrl } from '../utils/recordShare';
import { isFeatureEnabled } from '../constants/featureScope';

const HOSPITAL_CENTRIC_ROLES = [
  'hospital_admin',
  'department_head',
  'doctor',
  'radiologist',
  'nurse',
  'technician',
  'lab_technician',
  'receptionist',
  'pharmacist',
];

const CREATE_ROLE_OPTIONS = [
  { value: 'doctor', label: 'Bác sĩ Ung Thư Não & Phẫu thuật (Doctor)' },
  { value: 'department_head', label: 'Trưởng khoa Ung Thư Não (Department Head)' },
  { value: 'radiologist', label: 'Bác sĩ Chẩn đoán Hình ảnh (Radiologist)' },
  { value: 'nurse', label: 'Điều dưỡng Hồi sức & Chăm sóc U Não (Nurse)' },
  { value: 'technician', label: 'Kỹ thuật viên CĐHA & MRI 3.0T (Technician)' },
  { value: 'lab_technician', label: 'Kỹ thuật viên Xét nghiệm LIS (Lab Technician)' },
  { value: 'receptionist', label: 'Nhân viên Tiếp đón & Thu ngân (Receptionist)' },
  ...(isFeatureEnabled('pharmacy') ? [{ value: 'pharmacist', label: 'Dược sĩ Khoa Dược (Pharmacist)' }] : []),
  { value: 'hospital_admin', label: 'Ban Giám đốc / Quản trị Bệnh viện (Hospital Admin)' },
  { value: 'system_admin', label: 'Quản trị Hệ thống — Phòng CNTT (System Admin)' },
  { value: 'patient', label: 'Bệnh nhân & Thân nhân (Patient)' },
];

// "KS. Huy Hoàng (Quản trị Hệ thống)" → { name: "KS. Huy Hoàng", title: "Quản trị Hệ thống" }
const splitTitle = (full = '') => {
  const m = String(full).match(/^(.*?)\s*\((.+)\)\s*$/);
  return m ? { name: m[1], title: m[2] } : { name: String(full), title: '' };
};

// Map an API user to the BackofficeUser list row shape
const cleanPhoneField = (u) => {
  const raw = u?.profile?.phone || u?.phone || '';
  return typeof raw === 'string' && /^[a-f0-9]{64}$/i.test(raw) ? '' : raw;
};

function mapApiUser(u) {
  return {
    id: u._id || u.id,          // Hỗ trợ cả MongoDB _id và alias id
    name: u.profile?.name || u.email,
    email: u.email,
    phone: cleanPhoneField(u),
    role: u.role,
    departmentId: u.departmentId || '',
    specialty: u.profile?.specialty || '',
    avatarUrl:
      (u.profile?.photoUrl ? assetUrl(u.profile.photoUrl, Config.API_URL) : '') ||
      localAvatarUri(u.profile?.name || u.email),
    status: u.isLocked ? 'Locked' : 'Active',
    lastActive: u.createdAt,
  };
}

// Map an API user to the ApiUserDetail shape used by the detail panel
function mapApiUserDetail(u) {
  return {
    _id: u._id,
    email: u.email,
    phone: cleanPhoneField(u),
    role: u.role,
    departmentId: u.departmentId || '',
    isVerified: u.isVerified,
    isLocked: u.isLocked,
    profile: u.profile,
    createdAt: u.createdAt,
  };
}

// Human-readable role label bám sát thực tế y tế
function roleLabel(role) {
  switch (role) {
    case 'patient':
      return 'Bệnh nhân & Thân nhân';
    case 'department_head':
      return 'Trưởng khoa Ung Thư Não';
    case 'doctor':
      return 'Bác sĩ Ung Thư Não & Phẫu thuật';
    case 'radiologist':
      return 'Bác sĩ Chẩn đoán Hình ảnh (CĐHA)';
    case 'admin':
    case 'system_admin':
      return 'Quản trị viên Hệ thống Y tế';
    case 'hospital_admin':
      return 'Ban Lãnh đạo Khoa / Quản lý BV';
    case 'technician':
      return 'Kỹ thuật viên CĐHA & MRI 3.0T';
    case 'lab_technician':
      return 'Kỹ thuật viên Xét nghiệm (LIS)';
    case 'nurse':
      return 'Điều dưỡng Hồi sức & Chăm sóc U Não';
    case 'receptionist':
      return 'Nhân viên Tiếp đón & Thu ngân';
    case 'pharmacist':
      return 'Dược sĩ Bệnh viện (Khoa Dược)';
    default:
      return role;
  }
}

// Human-readable department label chuẩn lâm sàng u não
function getDepartmentLabel(deptId) {
  switch (deptId) {
    case 'KUTN-SURG':
      return 'Phẫu thuật & Hồi tỉnh Mở Sọ (KUTN-SURG)';
    case 'KUTN-ICU':
      return 'Hồi sức Cấp cứu U Não (Neuro-ICU)';
    case 'KUTN-CHEMO':
      return 'Hóa trị & Xạ trị U Não (KUTN-CHEMO)';
    case 'KUTN-PAL':
      return 'Chăm sóc Giảm nhẹ & Phục hồi (KUTN-PAL)';
    case 'KUTN-CLI':
      return 'Phòng khám U Não & Tiếp đón (KUTN-CLI)';
    case 'KCDHA':
      return 'Chẩn đoán Hình ảnh & Mini-PACS (KCDHA)';
    case 'KD':
      return 'Khoa Dược & Pha chế Hóa chất (KD)';
    case 'KXN':
      return 'Xét nghiệm & GPB Sinh học Phân tử (KXN)';
    case 'KUTN':
      return 'Khoa Ung Thư Não (Trung tâm / Văn phòng Khoa)';
    case 'KNT':
      return 'Khoa Ngoại Thần Kinh (KNT)';
    case 'ICU':
      return 'Hồi Sức Cấp Cứu (ICU)';
    default:
      return deptId || 'Khoa Ung Thư Não';
  }
}

// Human-readable specialty label
function getSpecialtyLabel(spec) {
  switch (spec) {
    case 'neurosurgeon_radiologist':
      return 'Khám Lâm Sàng & Đọc Phim CĐHA';
    case 'neurosurgeon':
      return 'Phẫu thuật Thần kinh U Não';
    case 'neuro_oncologist':
      return 'Ung thư Thần kinh Lâm sàng (Hóa xạ trị)';
    case 'neuroradiologist':
      return 'Chẩn đoán Hình ảnh Thần kinh & MRI';
    case 'neuro_icu_nurse':
      return 'Điều dưỡng Hồi sức Cấp cứu Neuro-ICU';
    case 'oncology_nurse':
      return 'Điều dưỡng Hóa trị & Nội trú';
    case 'surgical_nurse':
      return 'Điều dưỡng Hồi tỉnh Mở Sọ';
    case 'mri_technician':
      return 'KTV Vận hành Máy MRI 3.0T Sọ Não';
    case 'radiation_technician':
      return 'KTV Mô phỏng & Xạ trị Gia tốc';
    case 'receptionist':
      return 'Tiếp đón, Phân luồng & Thu viện phí';
    case 'hospital_director':
      return 'Ban Giám đốc Khối Thần kinh & Ung bướu';
    case 'medical_affairs':
      return 'Kế hoạch Tổng hợp & Chỉ đạo Tuyến';
    case 'clinical_pharmacist':
      return 'Dược sĩ Lâm sàng & Giám sát Phác đồ';
    case 'it_admin':
      return 'Quản trị Hệ thống HIS/RIS/PACS';
    case 'security_admin':
      return 'Bảo mật An toàn Y tế & HIPAA';
    case 'ai_engineer':
      return 'Kỹ sư AI & Bệnh án Điện tử';
    default:
      return spec || '';
  }
}

// BE (services/user.service.js canModerateRole) chỉ cho khóa/mở khóa tài khoản hạng THẤP hơn:
// màn này chỉ admin/system_admin dùng, nên không hiện nút khóa với tài khoản quản trị nền tảng (trước đây bấm vào bị 403)
const canModerate = (targetRole) => !['admin', 'system_admin'].includes(targetRole);

export default function AdminUsersView({ initialRoleFilter = 'all' }) {
  // ─── State ────────────────────────────────────────────────────────────────
  const [usersList, setUsersList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const [selectedUserId, setSelectedUserId] = useState(null);
  const [selectedUserDetail, setSelectedUserDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);

  const [actionError, setActionError] = useState(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState(initialRoleFilter === 'all' ? '' : initialRoleFilter);
  const [statusFilter, setStatusFilter] = useState('');

  useEffect(() => {
    setRoleFilter(initialRoleFilter === 'all' ? '' : (initialRoleFilter || ''));
  }, [initialRoleFilter]);

  // ─── Create User Modal State ───────────────────────────────────────────────
  const [showCreateModal, setShowCreateModal] = useState(false);

  useEffect(() => {
    if (!showCreateModal || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setShowCreateModal(false);
        resetCreateForm();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showCreateModal]);
  
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState('doctor');
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newDepartmentId, setNewDepartmentId] = useState('KUTN-SURG');
  const [newSpecialty, setNewSpecialty] = useState('');
  
  const [createLoading, setCreateLoading] = useState(false);
  const [createError, setCreateError] = useState(null);
  const [createSuccess, setCreateSuccess] = useState(null);

  // ─── 8.1  Fetch user list on mount ────────────────────────────────────────
  useEffect(() => {
    const fetchUsers = async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await apiRequest('/admin/users');
        setUsersList((data.users ?? []).map(mapApiUser));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Không thể tải danh sách người dùng.');
      } finally {
        setLoading(false);
      }
    };
    fetchUsers();
  }, []);

  const resetCreateForm = () => {
    setNewEmail('');
    setNewPassword('');
    setNewRole('doctor');
    setNewName('');
    setNewPhone('');
    setNewDepartmentId('KUTN-SURG');
    setNewSpecialty('');
    setCreateError(null);
    setCreateSuccess(null);
  };

  const handleCreateUser = async () => {
    setCreateError(null);
    setCreateSuccess(null);
    if (!newEmail || !newPassword || !newName || !newRole) {
      setCreateError('Vui lòng nhập đầy đủ các trường bắt buộc.');
      return;
    }
    if (passwordPolicyError(newPassword)) {
      setCreateError(passwordPolicyError(newPassword));
      return;
    }
    
    const isHospitalCentric = HOSPITAL_CENTRIC_ROLES.includes(newRole);

    setCreateLoading(true);
    try {
      const payload = {
        email: newEmail,
        password: newPassword,
        role: newRole,
        name: newName,
        phone: newPhone || undefined,
        departmentId: isHospitalCentric ? newDepartmentId : undefined,
        specialty: newSpecialty || undefined,
      };

      const data = await apiRequest('/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (data.success) {
        setCreateSuccess('Tạo tài khoản thành công!');
        const mapped = mapApiUser(data.user);
        setUsersList(prev => [mapped, ...prev]);
        // BE trả về data.user._id (từ newUser._id), fallback sang .id nếu có
        const newUserId = data.user._id || data.user.id;
        if (newUserId) handleSelectUser(newUserId);
        setTimeout(() => {
          setShowCreateModal(false);
          resetCreateForm();
        }, 1500);
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Tạo tài khoản thất bại.');
    } finally {
      setCreateLoading(false);
    }
  };

  // ─── 8.2  Fetch user detail when a row is clicked ─────────────────────────
  const handleSelectUser = async (userId) => {
    setSelectedUserId(userId);
    setSelectedUserDetail(null);
    setDetailError(null);
    setActionError(null);
    setDetailLoading(true);
    try {
      const data = await apiRequest(`/admin/users/${userId}`);
      setSelectedUserDetail(mapApiUserDetail(data.user));
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Không thể tải chi tiết người dùng.');
    } finally {
      setDetailLoading(false);
    }
  };

  // ─── 8.3  Lock action ─────────────────────────────────────────────────────
  const handleLockUser = async (userId) => {
    setActionError(null);
    try {
      const data = await apiRequest(`/admin/users/${userId}/lock`, {
        method: 'PUT',
      });
      const updatedStatus = data.user.isLocked ? 'Locked' : 'Active';

      // Update list row
      setUsersList(prev =>
        prev.map(u => (u.id === userId ? { ...u, status: updatedStatus } : u))
      );

      // Update detail panel if it shows the same user
      if (selectedUserId === userId && selectedUserDetail) {
        setSelectedUserDetail({ ...selectedUserDetail, isLocked: data.user.isLocked });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Không thể khóa tài khoản.');
    }
  };

  // ─── 8.3  Unlock action ───────────────────────────────────────────────────
  const handleUnlockUser = async (userId) => {
    setActionError(null);
    try {
      const data = await apiRequest(`/admin/users/${userId}/unlock`, {
        method: 'PUT',
      });
      const updatedStatus = data.user.isLocked ? 'Locked' : 'Active';

      // Update list row
      setUsersList(prev =>
        prev.map(u => (u.id === userId ? { ...u, status: updatedStatus } : u))
      );

      // Update detail panel if it shows the same user
      if (selectedUserId === userId && selectedUserDetail) {
        setSelectedUserDetail({ ...selectedUserDetail, isLocked: data.user.isLocked });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Không thể mở khóa tài khoản.');
    }
  };

  // ─── Verify action for admin ────────────────────────────────────────────────
  const handleVerifyUser = async (userId, verified) => {
    setActionError(null);
    try {
      const data = await apiRequest(`/admin/users/${userId}/verify`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verified }),
      });

      // Update detail panel if it shows the same user
      if (selectedUserId === userId && selectedUserDetail) {
        setSelectedUserDetail({ ...selectedUserDetail, isVerified: data.user.isVerified });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Không thể cập nhật trạng thái xác thực.');
    }
  };

  // ─── Filtered rows ────────────────────────────────────────────────────────
  const filteredUsers = usersList.filter(u => {
    const query = searchQuery.toLowerCase();
    const matchSearch =
      u.name.toLowerCase().includes(query) ||
      u.email.toLowerCase().includes(query) ||
      u.id.toLowerCase().includes(query) ||
      u.phone.includes(query);
    const matchRole = roleFilter === '' || u.role === roleFilter;
    const matchStatus = statusFilter === '' || u.status === statusFilter;
    return matchSearch && matchRole && matchStatus;
  });

  // ─── Render ───────────────────────────────────────────────────────────────
  return (
    <div className="space-y-6">

      {/* Control filters & search query */}
      <div className="flex flex-col lg:flex-row gap-3">
        {/* Search */}
        <div className="relative flex-1 text-xs">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-600 w-4 h-4" />
          <input
            type="text"
            placeholder="Tìm theo Mã ID, Tên, Số điện thoại, Email tài khoản..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2 bg-white border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500 font-bold text-slate-700"
          />
        </div>

        {/* Filter Role */}
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 w-full lg:w-56"
        >
          <option value="">Tất cả các Chức vụ / Role</option>
          <option value="doctor">Bác sĩ Ung Thư Não & Phẫu thuật</option>
          <option value="department_head">Trưởng khoa Ung Thư Não</option>
          <option value="radiologist">Bác sĩ Chẩn đoán Hình ảnh (CĐHA)</option>
          <option value="nurse">Điều dưỡng Hồi sức & Chăm sóc U Não</option>
          <option value="technician">Kỹ thuật viên CĐHA & MRI 3.0T</option>
          <option value="lab_technician">Kỹ thuật viên Xét nghiệm (LIS)</option>
          <option value="receptionist">Nhân viên Tiếp đón & Thu ngân</option>
          <option value="pharmacist">Dược sĩ Bệnh viện (Khoa Dược)</option>
          <option value="hospital_admin">Ban Lãnh đạo Khoa / Quản lý BV</option>
          <option value="admin">Quản trị viên Hệ thống Y tế</option>
          <option value="system_admin">Quản trị Nền tảng (System Admin)</option>
          <option value="patient">Bệnh nhân & Thân nhân</option>
        </select>

        {/* Filter Status */}
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 w-full lg:w-44"
        >
          <option value="">Tất cả Trạng thái</option>
          <option value="Active">Đang hoạt động (Active)</option>
          <option value="Locked">Đã bị Khóa (Locked)</option>
        </select>

        <button
          type="button"
          onClick={() => { resetCreateForm(); setShowCreateModal(true); }}
          className="bg-blue-600 hover:bg-blue-700 text-white rounded-xl px-4 py-2 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Tạo tài khoản mới</span>
        </button>
      </div>

      {/* Main table and details flex */}
      <div className={`grid grid-cols-1 gap-6 ${selectedUserId ? 'xl:grid-cols-3' : ''}`}>

        {/* Users Roster List Table (Covers ADM-01) */}
        <div className={`${selectedUserId ? 'xl:col-span-2' : ''} bg-white border border-slate-150 rounded-2xl p-5 shadow-3xs`}>
          <h3 className="text-base font-bold text-slate-850 mb-4 font-sans">Danh sách người dùng ({filteredUsers.length})</h3>

          <div className="overflow-x-auto border border-slate-100 rounded-xl">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-250 text-slate-500 font-bold text-xs uppercase">
                  <th className="py-2.5 px-3">Mã</th>
                  <th className="py-2.5 px-3">Họ và tên</th>
                  <th className="py-2.5 px-3">Vai trò</th>
                  <th className="py-2.5 px-3">Liên hệ</th>
                  <th className="py-2.5 px-3 text-center">Trạng thái</th>
                  <th className="py-2.5 px-3 text-right">Tương tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium text-slate-600">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center">
                      <div className="flex items-center justify-center gap-2 text-slate-600">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span className="text-xs font-semibold">Đang tải danh sách người dùng…</span>
                      </div>
                    </td>
                  </tr>
                ) : error ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center">
                      <p className="text-xs font-bold text-rose-500">{error}</p>
                    </td>
                  </tr>
                ) : filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-600 font-bold">
                      Không tìm thấy người dùng nào phù hợp.
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((user) => (
                    <tr
                      key={user.id}
                      onClick={() => handleSelectUser(user.id)}
                      className={`hover:bg-slate-50 cursor-pointer transition-colors ${
                        selectedUserId === user.id ? 'bg-emerald-50' : ''
                      } ${user.status === 'Locked' ? 'bg-red-50/20 opacity-80' : ''}`}
                    >
                      {/* ID */}
                      <td className="py-3.5 px-3 font-mono font-bold text-slate-700 whitespace-nowrap">
                        <span title={user.id}>#{String(user.id).slice(-6).toUpperCase()}</span>
                      </td>

                      {/* Avatar & Name */}
                      <td className="py-3.5 px-3">
                        <div className="flex items-center gap-2.5">
                          <img
                            src={user.avatarUrl}
                            alt={user.name}
                            referrerPolicy="no-referrer"
                            className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                          />
                          <div className="min-w-0">
                            <span className="font-bold text-slate-800 block">{splitTitle(user.name).name}</span>
                            {splitTitle(user.name).title ? (
                              <span className="text-xs text-slate-500 block">{splitTitle(user.name).title}</span>
                            ) : null}
                          </div>
                        </div>
                      </td>

                      {/* Role Badge */}
                      <td className="py-3.5 px-3">
                        <div className="flex flex-col gap-1 items-start">
                          <span className={`text-xs px-2 py-0.5 rounded-md font-bold whitespace-nowrap ${
                            user.role === 'doctor'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                              : user.role === 'patient'
                              ? 'bg-blue-50 text-blue-700 border border-blue-100'
                              : user.role === 'admin'
                              ? 'bg-violet-50 text-violet-700 border border-violet-100'
                              : user.role === 'technician'
                              ? 'bg-cyan-50 text-cyan-700 border border-cyan-100'
                              : user.role === 'nurse'
                              ? 'bg-teal-50 text-teal-700 border border-teal-100'
                              : user.role === 'receptionist'
                              ? 'bg-amber-50 text-amber-700 border border-amber-100'
                              : user.role === 'pharmacist'
                              ? 'bg-rose-50 text-rose-700 border border-rose-100'
                              : 'bg-indigo-50 text-indigo-700 border border-indigo-100'
                          }`}>
                            {roleLabel(user.role)}
                          </span>
                          {user.departmentId && user.role !== 'patient' && (
                            <span className="text-xs text-slate-500 font-mono font-medium px-1 bg-slate-50 rounded border border-slate-100">
                              {user.departmentId}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Contact */}
                      <td className="py-3.5 px-3 text-slate-500 font-sans">
                        <div className="flex flex-col text-xs leading-tight">
                          <span className="flex items-center gap-1 font-semibold text-slate-700">
                            <Mail className="w-3 h-3 text-slate-600" />
                            {user.email}
                          </span>
                          <span className="flex items-center gap-1 text-xs text-slate-500 mt-1">
                            <Phone className="w-3 h-3 text-slate-600" />
                            {user.phone || '—'}
                          </span>
                        </div>
                      </td>

                      {/* Status */}
                      <td className="py-3.5 px-3 text-center">
                        <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 whitespace-nowrap ${
                          user.status === 'Active'
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-100'
                            : 'bg-rose-50 text-rose-800 border border-rose-100'
                        }`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${user.status === 'Active' ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                          {user.status === 'Active' ? 'Hoạt động' : user.status === 'Locked' ? 'Đã khóa' : user.status}
                        </span>
                      </td>

                      {/* Interactive Buttons (ADM-04, ADM-05) */}
                      <td className="py-3.5 px-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex gap-1.5">
                          {!canModerate(user.role) ? null : user.status === 'Active' ? (
                            <button
                              onClick={() => handleLockUser(user.id)}
                              title="Khóa tài khoản này"
                              className="w-7 h-7 hover:bg-rose-50 text-slate-600 hover:text-rose-600 bg-slate-50 border border-slate-200 rounded-lg transition-colors cursor-pointer flex items-center justify-center shadow-3xs"
                            >
                              <Lock className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              onClick={() => handleUnlockUser(user.id)}
                              title="Mở khóa tài khoản"
                              className="w-7 h-7 hover:bg-emerald-50 text-slate-600 hover:text-emerald-600 bg-slate-50 border border-slate-200 rounded-lg transition-colors cursor-pointer flex items-center justify-center shadow-3xs"
                            >
                              <Unlock className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Detailed User Panel / Information (Covers ADM-02) */}
        {selectedUserId && (
        <div className="bg-white border border-slate-150 rounded-2xl p-5 shadow-3xs">
          <div className="flex justify-between items-center pb-2.5 border-b border-slate-100 mb-4">
            <h3 className="text-sm font-bold text-slate-800 font-sans">Chi tiết Hồ sơ Quản trị</h3>
            <button
              onClick={() => { setSelectedUserId(null); setSelectedUserDetail(null); }}
              title="Đóng chi tiết"
              aria-label="Đóng chi tiết"
              className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Loading state for detail panel */}
          {detailLoading && (
            <div className="h-72 flex flex-col items-center justify-center gap-2 text-slate-600">
              <Loader2 className="w-6 h-6 animate-spin" />
              <span className="text-xs font-semibold">Đang tải thông tin…</span>
            </div>
          )}

          {/* Error state for detail panel */}
          {!detailLoading && detailError && (
            <div className="h-72 flex flex-col items-center justify-center border border-dashed border-rose-200 rounded-xl bg-rose-50/30 text-center p-4">
              <p className="text-xs font-bold text-rose-500">{detailError}</p>
            </div>
          )}

          {/* No user selected yet */}
          {!detailLoading && !detailError && !selectedUserDetail && !selectedUserId && (
            <div className="h-72 flex flex-col items-center justify-center border border-dashed border-slate-200 rounded-xl bg-slate-50 text-center p-4">
              <User className="w-10 h-10 text-slate-350 stroke-[1.5] mb-2" />
              <p className="text-xs font-bold text-slate-500">Chưa Chọn Hồ sơ</p>
              <p className="text-[11px] text-slate-600 mt-1 max-w-[200px]">Click chọn bất kỳ người dùng nào bên bảng danh sách để tra cứu sâu thông tin bảo mật chuẩn HIPAA.</p>
            </div>
          )}

          {/* Detail content */}
          {!detailLoading && !detailError && selectedUserDetail && (
            <div className="space-y-5" id="user-details-pane">

              {/* Inline action error */}
              {actionError && (
                <div className="bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                  <p className="text-xs font-bold text-rose-600">{actionError}</p>
                </div>
              )}

              {/* Header card with avatar */}
              <div className="flex items-center gap-3 bg-slate-50/60 p-3 rounded-xl border border-slate-100">
                <img
                  src={
                    (selectedUserDetail.profile?.photoUrl ? assetUrl(selectedUserDetail.profile.photoUrl, Config.API_URL) : '') ||
                    localAvatarUri(selectedUserDetail.profile?.name || selectedUserDetail.email)
                  }
                  alt={selectedUserDetail.profile?.name || selectedUserDetail.email}
                  className="w-12 h-12 rounded-full object-cover border-2 border-white shadow-sm shrink-0"
                />
                <div>
                  <h4 className="text-sm font-extrabold text-slate-850 leading-tight">
                    {selectedUserDetail.profile?.name || selectedUserDetail.email}
                  </h4>
                  <p className="text-[11px] text-slate-600 font-bold uppercase tracking-wider mt-0.5">
                    {roleLabel(selectedUserDetail.role)}
                  </p>
                </div>
              </div>

              {/* Detail rows */}
              <div className="space-y-2.5 text-xs">
                <div className="flex justify-between py-1.5 border-b border-dashed border-slate-100">
                  <span className="text-slate-600 font-semibold uppercase text-[11px] tracking-wider">Email liên hệ</span>
                  <span className="text-slate-700 font-bold truncate max-w-[160px]" title={selectedUserDetail.email}>{selectedUserDetail.email}</span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-dashed border-slate-100">
                  <span className="text-slate-600 font-semibold uppercase text-[11px] tracking-wider">Số điện thoại</span>
                  <span className="text-slate-700 font-bold">{selectedUserDetail.phone || '—'}</span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-dashed border-slate-100">
                  <span className="text-slate-600 font-semibold uppercase text-[11px] tracking-wider">Địa chỉ</span>
                  <span className="text-slate-700 font-bold truncate max-w-[160px]" title={selectedUserDetail.profile?.address || '—'}>
                    {selectedUserDetail.profile?.address || '—'}
                  </span>
                </div>
                {selectedUserDetail.role !== 'patient' && (
                  <div className="flex justify-between py-1.5 border-b border-dashed border-slate-100">
                    <span className="text-slate-600 font-semibold uppercase text-[11px] tracking-wider">Đơn nguyên / Khoa</span>
                    <span className="text-slate-700 font-bold truncate max-w-[170px]" title={getDepartmentLabel(selectedUserDetail.departmentId)}>
                      {getDepartmentLabel(selectedUserDetail.departmentId)}
                    </span>
                  </div>
                )}
                {selectedUserDetail.profile?.specialty && (
                  <div className="flex justify-between py-1.5 border-b border-dashed border-slate-100">
                    <span className="text-slate-600 font-semibold uppercase text-[11px] tracking-wider">Chuyên môn</span>
                    <span className="text-slate-700 font-bold truncate max-w-[170px]" title={getSpecialtyLabel(selectedUserDetail.profile?.specialty)}>
                      {getSpecialtyLabel(selectedUserDetail.profile?.specialty)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between py-1.5 border-b border-dashed border-slate-100">
                  <span className="text-slate-600 font-semibold uppercase text-[11px] tracking-wider">Trạng thái khóa</span>
                  <span className={`font-black uppercase text-[11px] px-2 py-0.5 rounded-full ${
                    selectedUserDetail.isLocked
                      ? 'text-rose-600 bg-rose-50 border border-rose-100'
                      : 'text-emerald-600 bg-emerald-50 border border-emerald-100'
                  }`}>
                    {selectedUserDetail.isLocked ? 'Locked' : 'Active'}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-dashed border-slate-100">
                  <span className="text-slate-600 font-semibold uppercase text-[11px] tracking-wider">Xác minh danh tính</span>
                  <span className={`inline-flex items-center gap-1 font-black uppercase text-[11px] px-2 py-0.5 rounded-full ${
                    selectedUserDetail.isVerified
                      ? 'text-blue-600 bg-blue-50 border border-blue-100'
                      : 'text-slate-500 bg-slate-50 border border-slate-200'
                  }`}>
                    {selectedUserDetail.isVerified
                      ? <><ShieldCheck className="w-3 h-3" /> Verified</>
                      : <><ShieldAlert className="w-3 h-3" /> Unverified</>
                    }
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-dashed border-slate-100">
                  <span className="text-slate-600 font-semibold uppercase text-[11px] tracking-wider">Ngày tạo tài khoản</span>
                  <span className="text-slate-600 font-semibold">
                    {new Date(selectedUserDetail.createdAt).toLocaleDateString('vi-VN', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                    })}
                  </span>
                </div>
              </div>

              {/* Bottom Actions inside detailed card */}
              <div className="pt-4 border-t border-slate-100 flex flex-col gap-2">
                <div className="flex gap-2">
                  {!canModerate(selectedUserDetail.role) ? null : selectedUserDetail.isLocked ? (
                    <button
                      onClick={() => handleUnlockUser(selectedUserDetail._id)}
                      className="flex-1 bg-emerald-500 text-white hover:bg-emerald-600 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-sm shadow-emerald-500/10"
                    >
                      <Unlock className="w-4 h-4 shrink-0" />
                      <span>Mở khóa tài khoản</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => handleLockUser(selectedUserDetail._id)}
                      className="flex-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-3xs"
                    >
                      <Lock className="w-4 h-4 shrink-0" />
                      <span>Khóa tài khoản</span>
                    </button>
                  )}
                </div>

                {/* Nút Duyệt / Hủy duyệt cho hospital_admin (Quản lý bệnh viện) và doctor (CCHN Bác sĩ) */}
                {['hospital_admin', 'doctor'].includes(selectedUserDetail.role) && (() => {
                  const subjectLabel = selectedUserDetail.role === 'doctor' ? 'CCHN Bác sĩ' : 'Quản lý bệnh viện';
                  return (
                    <div className="flex">
                      {selectedUserDetail.isVerified ? (
                        <button
                          onClick={() => handleVerifyUser(selectedUserDetail._id, false)}
                          className="flex-1 bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-3xs"
                        >
                          <ShieldAlert className="w-4 h-4 shrink-0 text-amber-600" />
                          <span>Hủy duyệt {subjectLabel}</span>
                        </button>
                      ) : (
                        <button
                          onClick={() => handleVerifyUser(selectedUserDetail._id, true)}
                          className="flex-1 bg-blue-600 text-white hover:bg-blue-700 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-sm shadow-blue-500/10"
                        >
                          <ShieldCheck className="w-4 h-4 shrink-0 text-white" />
                          <span>Duyệt {subjectLabel}</span>
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
        </div>
        )}

      </div>

      {/* Create User Modal Dialog */}
      {showCreateModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tạo tài khoản mới"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4 animate-fade-in"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full p-6 animate-in fade-in zoom-in-95 duration-200">
            
            {/* Modal Header */}
            <div className="flex justify-between items-center pb-3 border-b border-slate-100 mb-4">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-blue-500 text-white flex items-center justify-center shadow-sm">
                  <Plus className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-800">Tạo tài khoản mới</h3>
                  <p className="text-[11px] text-slate-450 font-medium">Cấp quyền quản trị bệnh viện hoặc y bác sĩ</p>
                </div>
              </div>
              <button 
                type="button"
                aria-label="Đóng hộp thoại tạo tài khoản"
                onClick={() => { setShowCreateModal(false); resetCreateForm(); }}
                className="text-slate-600 hover:text-slate-900 font-bold p-1 cursor-pointer transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Error & Success Alerts */}
            {createError && (
              <div className="mb-4 px-4 py-2.5 rounded-xl bg-rose-50 border border-rose-150 text-rose-700 text-xs font-semibold flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 text-rose-500" />
                <span>{createError}</span>
              </div>
            )}
            {createSuccess && (
              <div className="mb-4 px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-150 text-emerald-700 text-xs font-semibold flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-500" />
                <span>{createSuccess}</span>
              </div>
            )}

            {/* Form Inputs */}
            <div className="space-y-3.5 text-xs text-slate-750">
              {/* Họ tên */}
              <div>
                <label className="block font-bold text-slate-700 mb-1.5">Họ và tên *</label>
                <input 
                  type="text"
                  placeholder="Nhập họ tên đầy đủ..."
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium"
                />
              </div>

              {/* Email */}
              <div>
                <label className="block font-bold text-slate-700 mb-1.5">Email tài khoản *</label>
                <input 
                  type="email"
                  placeholder="name@neuroscan.com..."
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium"
                />
              </div>

              {/* Password */}
              <div>
                <label className="block font-bold text-slate-700 mb-1.5">Mật khẩu *</label>
                <input 
                  type="password"
                  placeholder="Nhập mật khẩu..."
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium"
                />
              </div>

              {/* Phone */}
              <div>
                <label className="block font-bold text-slate-700 mb-1.5">Số điện thoại</label>
                <input 
                  type="text"
                  placeholder="Nhập số điện thoại..."
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500 font-medium"
                />
              </div>

              {/* Role Selection */}
              <div>
                <label className="block font-bold text-slate-700 mb-1.5">Vai trò chức danh (Role) *</label>
                <select 
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500 font-bold text-slate-750"
                >
                  {CREATE_ROLE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>

              {/* Department Selection for Hospital Roles */}
              {HOSPITAL_CENTRIC_ROLES.includes(newRole) && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1.5">Đơn nguyên / Khoa phòng lâm sàng *</label>
                  <select 
                    value={newDepartmentId}
                    onChange={(e) => setNewDepartmentId(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-blue-500 font-bold text-slate-750"
                  >
                    <option value="KUTN-SURG">Đơn nguyên Phẫu thuật & Hồi tỉnh Mở Sọ (KUTN-SURG)</option>
                    <option value="KUTN-ICU">Đơn nguyên Hồi sức Cấp cứu U Não - Neuro-ICU (KUTN-ICU)</option>
                    <option value="KUTN-CHEMO">Đơn nguyên Hóa trị & Xạ trị U Não - Phác đồ Stupp (KUTN-CHEMO)</option>
                    <option value="KUTN-PAL">Đơn nguyên Chăm sóc Giảm nhẹ & Phục hồi Thần kinh (KUTN-PAL)</option>
                    <option value="KUTN-CLI">Phòng khám Chuyên khoa U Não & Tiếp đón (KUTN-CLI)</option>
                    <option value="KCDHA">Khoa Chẩn đoán Hình ảnh Thần kinh & Mini-PACS (KCDHA)</option>
                    <option value="KD">Khoa Dược Lâm sàng & Pha chế Hóa chất (KD)</option>
                    <option value="KXN">Khoa Xét nghiệm & GPB Sinh học Phân tử (KXN)</option>
                    <option value="KUTN">Khoa Ung Thư Não - Văn phòng Khoa & Lãnh đạo (KUTN)</option>
                  </select>
                </div>
              )}
            </div>

            {/* Modal Actions */}
            <div className="flex gap-3 pt-5 border-t border-slate-100 mt-5">
              <button
                disabled={createLoading}
                onClick={() => { setShowCreateModal(false); resetCreateForm(); }}
                className="flex-1 px-4 py-2 rounded-xl text-xs font-bold bg-slate-50 text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer border border-slate-200 disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                disabled={createLoading}
                onClick={handleCreateUser}
                className="flex-1 px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-blue-600 to-indigo-600 text-white hover:opacity-90 transition-opacity flex items-center justify-center gap-1.5 cursor-pointer shadow-md shadow-blue-500/10 disabled:opacity-50"
              >
                {createLoading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Đang tạo...</span>
                  </>
                ) : (
                  <span>Tạo tài khoản</span>
                )}
              </button>
            </div>

          </div>
        </div>
      )}
    </div>
  );
}
