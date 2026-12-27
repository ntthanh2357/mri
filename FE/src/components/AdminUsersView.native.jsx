import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  FlatList,
  Image,
  Modal,
  ActivityIndicator,
} from 'react-native';
import Colors from '../constants/colors';
import Config from '../constants/config';
import { apiRequest } from '../utils/apiClient';
import { initialsOf } from '../utils/initials';
import { assetUrl } from '../utils/recordShare';
import { passwordPolicyError } from '../utils/passwordPolicy';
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
  { value: 'doctor', label: 'Bác sĩ (Doctor)' },
  { value: 'department_head', label: 'Trưởng khoa (Department Head)' },
  { value: 'radiologist', label: 'Bác sĩ CĐHA (Radiologist)' },
  { value: 'nurse', label: 'Điều dưỡng (Nurse)' },
  { value: 'technician', label: 'KTV MRI (Technician)' },
  { value: 'lab_technician', label: 'KTV XN LIS (Lab Tech)' },
  { value: 'receptionist', label: 'Tiếp đón (Receptionist)' },
  ...(isFeatureEnabled('pharmacy') ? [{ value: 'pharmacist', label: 'Dược sĩ (Pharmacist)' }] : []),
  { value: 'hospital_admin', label: 'QL Bệnh viện (Hospital Admin)' },
  { value: 'system_admin', label: 'Quản trị Hệ thống CNTT (System Admin)' },
  { value: 'patient', label: 'Bệnh nhân (Patient)' },
];

const DEPARTMENT_OPTIONS = [
  { value: 'KUTN-SURG', label: 'KUTN-SURG · Phẫu thuật & Hồi tỉnh' },
  { value: 'KUTN-ICU', label: 'KUTN-ICU · Hồi sức U Não' },
  { value: 'KUTN-CHEMO', label: 'KUTN-CHEMO · Hóa - Xạ trị' },
  { value: 'KUTN-PAL', label: 'KUTN-PAL · Chăm sóc Giảm nhẹ' },
  { value: 'KUTN-CLI', label: 'KUTN-CLI · Phòng khám & Tiếp đón' },
  { value: 'KCDHA', label: 'KCDHA · Chẩn đoán Hình ảnh' },
  { value: 'KD', label: 'KD · Khoa Dược' },
  { value: 'KXN', label: 'KXN · Khoa Xét nghiệm' },
  { value: 'KUTN', label: 'KUTN · Văn phòng Khoa' },
];

const cleanPhoneField = (u) => {
  const raw = u?.profile?.phone || u?.phone || '';
  return typeof raw === 'string' && /^[a-f0-9]{64}$/i.test(raw) ? '' : raw;
};

function mapApiUser(u) {
  return {
    id: u._id || u.id,
    name: u.profile?.name || u.email,
    email: u.email,
    phone: cleanPhoneField(u),
    role: u.role,
    departmentId: u.departmentId || '',
    specialty: u.profile?.specialty || '',
    avatarUrl:
      u.profile?.photoUrl ? assetUrl(u.profile.photoUrl, Config.API_URL) : null, // không gửi tên sang dịch vụ ảnh bên ngoài; hiển thị chữ viết tắt
    status: u.isLocked ? 'Locked' : 'Active',
    lastActive: u.createdAt,
  };
}

function mapApiUserDetail(u) {
  return {
    _id: u._id,
    email: u.email,
    phone: cleanPhoneField(u),
    role: u.role,
    departmentId: u.departmentId || '',
    specialty: u.profile?.specialty || '',
    isVerified: u.isVerified,
    isLocked: u.isLocked,
    profile: u.profile,
    createdAt: u.createdAt,
  };
}

function roleLabel(role) {
  switch (role) {
    case 'patient': return 'Bệnh nhân';
    case 'department_head': return 'Trưởng khoa Ung Thư Não';
    case 'doctor': return 'Bác sĩ';
    case 'radiologist': return 'Bác sĩ CĐHA';
    case 'admin': return 'Quản trị viên';
    case 'system_admin': return 'Quản trị Nền tảng';
    case 'hospital_admin': return 'Admin Bệnh viện';
    case 'technician': return 'Kỹ thuật viên MRI';
    case 'lab_technician': return 'KTV Xét nghiệm (LIS)';
    case 'nurse': return 'Điều dưỡng';
    case 'receptionist': return 'Tiếp đón & Thu ngân';
    case 'pharmacist': return 'Dược sĩ Khoa Dược';
    default: return role;
  }
}

const ROLE_FILTERS = [
  { value: '', label: 'Tất cả' },
  { value: 'patient', label: '🧑‍⚕️ Bệnh nhân' },
  { value: 'doctor', label: '👨‍⚕️ Bác sĩ' },
  { value: 'department_head', label: '🎓 Trưởng khoa' },
  { value: 'radiologist', label: '🩻 BS CĐHA' },
  { value: 'hospital_admin', label: '🏥 QL Bệnh viện' },
  { value: 'nurse', label: '👩‍⚕️ Điều dưỡng' },
  { value: 'receptionist', label: '🧾 Tiếp đón' },
  { value: 'technician', label: '🧲 KTV MRI' },
  { value: 'lab_technician', label: '🧪 KTV XN' },
  { value: 'pharmacist', label: '💊 Dược sĩ' },
  { value: 'admin', label: '🛡️ Admin' },
  { value: 'system_admin', label: '⚙️ SysAdmin' },
];

const STATUS_FILTERS = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'Active', label: 'Đang hoạt động' },
  { value: 'Locked', label: 'Đã bị khóa' },
];

// BE (services/user.service.js canModerateRole) chỉ cho khóa/mở khóa tài khoản hạng THẤP hơn:
// màn này chỉ admin/system_admin dùng, nên không hiện nút khóa với tài khoản quản trị nền tảng (trước đây bấm vào bị 403)
const canModerate = (targetRole) => !['admin', 'system_admin'].includes(targetRole);

export default function AdminUsersView({ initialRoleFilter = 'all' }) {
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

  React.useEffect(() => {
    setRoleFilter(initialRoleFilter === 'all' ? '' : (initialRoleFilter || ''));
  }, [initialRoleFilter]);

  const [showCreateModal, setShowCreateModal] = useState(false);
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
    if (!newEmail.trim() || !newPassword || !newName.trim() || !newRole) {
      setCreateError('Vui lòng nhập đầy đủ các trường bắt buộc.');
      return;
    }
    const pwErr = passwordPolicyError(newPassword);
    if (pwErr) {
      setCreateError(pwErr);
      return;
    }
    const isHospitalCentric = HOSPITAL_CENTRIC_ROLES.includes(newRole);
    setCreateLoading(true);
    try {
      const payload = {
        email: newEmail.trim(),
        password: newPassword,
        role: newRole,
        name: newName.trim(),
        phone: newPhone.trim() || undefined,
        departmentId: isHospitalCentric ? newDepartmentId : undefined,
        specialty: newSpecialty.trim() || undefined,
      };
      const data = await apiRequest('/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (data?.success && data.user) {
        setCreateSuccess('Tạo tài khoản thành công!');
        const mapped = mapApiUser(data.user);
        setUsersList((prev) => [mapped, ...prev]);
        setShowCreateModal(false);
        resetCreateForm();
      } else {
        setCreateError(data?.message || 'Tạo tài khoản thất bại.');
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Tạo tài khoản thất bại.');
    } finally {
      setCreateLoading(false);
    }
  };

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

  const closeDetail = () => {
    setSelectedUserId(null);
    setSelectedUserDetail(null);
    setDetailError(null);
  };

  const handleLockUser = async (userId) => {
    setActionError(null);
    try {
      const data = await apiRequest(`/admin/users/${userId}/lock`, { method: 'PUT' });
      const updatedStatus = data.user.isLocked ? 'Locked' : 'Active';
      setUsersList((prev) => prev.map((u) => (u.id === userId ? { ...u, status: updatedStatus } : u)));
      if (selectedUserId === userId && selectedUserDetail) {
        setSelectedUserDetail({ ...selectedUserDetail, isLocked: data.user.isLocked });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Không thể khóa tài khoản.');
    }
  };

  const handleUnlockUser = async (userId) => {
    setActionError(null);
    try {
      const data = await apiRequest(`/admin/users/${userId}/unlock`, { method: 'PUT' });
      const updatedStatus = data.user.isLocked ? 'Locked' : 'Active';
      setUsersList((prev) => prev.map((u) => (u.id === userId ? { ...u, status: updatedStatus } : u)));
      if (selectedUserId === userId && selectedUserDetail) {
        setSelectedUserDetail({ ...selectedUserDetail, isLocked: data.user.isLocked });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Không thể mở khóa tài khoản.');
    }
  };

  const handleVerifyUser = async (userId, verified) => {
    setActionError(null);
    try {
      const data = await apiRequest(`/admin/users/${userId}/verify`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verified }),
      });
      if (selectedUserId === userId && selectedUserDetail) {
        setSelectedUserDetail({ ...selectedUserDetail, isVerified: data.user.isVerified });
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Không thể cập nhật trạng thái xác thực.');
    }
  };

  const filteredUsers = usersList.filter((u) => {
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

  return (
    <View style={styles.wrap}>
      <View style={styles.headerCard}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>Quản lý Tài Khoản & Khóa User</Text>
            <Text style={styles.headerSubtitle}>Tổng: {usersList.length} tài khoản</Text>
          </View>
          <TouchableOpacity
            style={styles.createBtn}
            onPress={() => { resetCreateForm(); setShowCreateModal(true); }}
          >
            <Text style={styles.createBtnText}>+ Tạo tài khoản mới</Text>
          </TouchableOpacity>
        </View>
      </View>

      <TextInput
        style={styles.searchInput}
        placeholder="Tìm theo Tên, Email, SĐT..."
        placeholderTextColor={Colors.secondary}
        value={searchQuery}
        onChangeText={setSearchQuery}
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterRow} contentContainerStyle={{ gap: 6 }}>
        {ROLE_FILTERS.map((f) => (
          <TouchableOpacity
            key={f.value}
            onPress={() => setRoleFilter(f.value)}
            style={[styles.filterChip, roleFilter === f.value && styles.filterChipActive]}
          >
            <Text style={[styles.filterChipText, roleFilter === f.value && styles.filterChipTextActive]}>{f.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterRow} contentContainerStyle={{ gap: 6 }}>
        {STATUS_FILTERS.map((f) => (
          <TouchableOpacity
            key={f.value}
            onPress={() => setStatusFilter(f.value)}
            style={[styles.filterChip, statusFilter === f.value && styles.filterChipActive]}
          >
            <Text style={[styles.filterChipText, statusFilter === f.value && styles.filterChipTextActive]}>{f.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <View style={styles.listCard}>
        {loading ? (
          <ActivityIndicator color={Colors.brandGreen} style={{ paddingVertical: 24 }} />
        ) : error ? (
          <Text style={styles.errorText}>{error}</Text>
        ) : filteredUsers.length === 0 ? (
          <Text style={styles.emptyText}>Không tìm thấy người dùng nào phù hợp.</Text>
        ) : (
          <FlatList
            data={filteredUsers}
            keyExtractor={(item) => String(item.id)}
            scrollEnabled={false}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={7}
            renderItem={({ item: user }) => (
              <TouchableOpacity
                onPress={() => handleSelectUser(user.id)}
                accessibilityRole="button"
                accessibilityLabel={`Xem chi tiết ${user.name}`}
                style={[styles.userRow, user.status === 'Locked' && styles.userRowLocked]}
              >
                {user.avatarUrl ? <Image source={{ uri: user.avatarUrl }} style={styles.avatar} /> : (
                  <View style={[styles.avatar, styles.avatarInitials]}><Text style={styles.avatarInitialsText}>{initialsOf(user.name)}</Text></View>
                )}
                <View style={{ flex: 1 }}>
                  <Text style={styles.userName} numberOfLines={1}>{user.name}</Text>
                  <Text style={styles.userEmail} numberOfLines={1}>{user.email}</Text>
                  <View style={styles.userMetaRow}>
                    <View style={styles.roleBadge}>
                      <Text style={styles.roleBadgeText}>{roleLabel(user.role)}</Text>
                    </View>
                    <View style={[styles.statusBadge, { backgroundColor: user.status === 'Active' ? '#ecfdf5' : '#fef2f2' }]}>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: user.status === 'Active' ? '#047857' : '#e11d48' }}>
                        {user.status}
                      </Text>
                    </View>
                  </View>
                </View>
                {canModerate(user.role) ? (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={user.status === 'Active' ? `Khóa tài khoản ${user.name}` : `Mở khóa tài khoản ${user.name}`}
                    onPress={(e) => { e.stopPropagation?.(); user.status === 'Active' ? handleLockUser(user.id) : handleUnlockUser(user.id); }}
                    style={styles.lockBtn}
                  >
                    <Text style={{ fontSize: 14 }}>{user.status === 'Active' ? '🔒' : '🔓'}</Text>
                  </TouchableOpacity>
                ) : null}
              </TouchableOpacity>
            )}
          />
        )}
      </View>

      {/* Detail modal */}
      <Modal visible={!!selectedUserId} animationType="slide" transparent onRequestClose={closeDetail}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Chi tiết Hồ sơ Quản trị</Text>
              <TouchableOpacity onPress={closeDetail}>
                <Text style={styles.modalClose}>✕</Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 460 }}>
              {detailLoading ? (
                <ActivityIndicator color={Colors.brandGreen} style={{ paddingVertical: 40 }} />
              ) : detailError ? (
                <Text style={styles.errorText}>{detailError}</Text>
              ) : selectedUserDetail ? (
                <View style={{ gap: 12 }}>
                  {actionError && <Text style={styles.errorText}>{actionError}</Text>}

                  <View style={styles.detailHeaderRow}>
                    {selectedUserDetail.profile?.photoUrl ? (
                      <Image source={{ uri: assetUrl(selectedUserDetail.profile.photoUrl, Config.API_URL) }} style={styles.detailAvatar} />
                    ) : (
                      <View style={[styles.detailAvatar, styles.avatarInitials]}>
                        <Text style={styles.avatarInitialsText}>{initialsOf(selectedUserDetail.profile?.name || selectedUserDetail.email)}</Text>
                      </View>
                    )}
                    <View>
                      <Text style={styles.detailName}>{selectedUserDetail.profile?.name || selectedUserDetail.email}</Text>
                      <Text style={styles.detailRole}>{roleLabel(selectedUserDetail.role)}</Text>
                    </View>
                  </View>

                  <DetailRow label="Email liên hệ" value={selectedUserDetail.email} />
                  <DetailRow label="Số điện thoại" value={selectedUserDetail.phone || '—'} />
                  <DetailRow label="Đơn nguyên / Khoa" value={selectedUserDetail.departmentId || '—'} />
                  <DetailRow label="Chuyên khoa" value={selectedUserDetail.specialty || '—'} />
                  <DetailRow label="Địa chỉ" value={selectedUserDetail.profile?.address || '—'} />
                  <DetailRow
                    label="Trạng thái khóa"
                    value={selectedUserDetail.isLocked ? 'Locked' : 'Active'}
                    valueColor={selectedUserDetail.isLocked ? '#e11d48' : '#047857'}
                  />
                  <DetailRow
                    label="Xác minh danh tính"
                    value={selectedUserDetail.isVerified ? '✅ Verified' : '⚠️ Unverified'}
                  />
                  <DetailRow
                    label="Ngày tạo tài khoản"
                    value={new Date(selectedUserDetail.createdAt).toLocaleDateString('vi-VN')}
                  />

                  <View style={{ gap: 8, marginTop: 8 }}>
                    {!canModerate(selectedUserDetail.role) ? null : selectedUserDetail.isLocked ? (
                      <TouchableOpacity style={[styles.actionBtn, { backgroundColor: Colors.success }]} onPress={() => handleUnlockUser(selectedUserDetail._id)}>
                        <Text style={styles.actionBtnText}>🔓 Mở khóa tài khoản</Text>
                      </TouchableOpacity>
                    ) : (
                      <TouchableOpacity style={[styles.actionBtn, { backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecdd3' }]} onPress={() => handleLockUser(selectedUserDetail._id)}>
                        <Text style={[styles.actionBtnText, { color: '#e11d48' }]}>🔒 Khóa tài khoản</Text>
                      </TouchableOpacity>
                    )}

                    {['hospital_admin', 'doctor'].includes(selectedUserDetail.role) && (() => {
                      const subjectLabel = selectedUserDetail.role === 'doctor' ? 'CCHN Bác sĩ' : 'Quản lý bệnh viện';
                      return selectedUserDetail.isVerified ? (
                        <TouchableOpacity style={[styles.actionBtn, { backgroundColor: '#fffbeb', borderWidth: 1, borderColor: '#fde68a' }]} onPress={() => handleVerifyUser(selectedUserDetail._id, false)}>
                          <Text style={[styles.actionBtnText, { color: '#b45309' }]}>⚠️ Hủy duyệt {subjectLabel}</Text>
                        </TouchableOpacity>
                      ) : (
                        <TouchableOpacity style={[styles.actionBtn, { backgroundColor: Colors.brandGreen }]} onPress={() => handleVerifyUser(selectedUserDetail._id, true)}>
                          <Text style={styles.actionBtnText}>✅ Duyệt {subjectLabel}</Text>
                        </TouchableOpacity>
                      );
                    })()}
                  </View>
                </View>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Create user modal */}
      <Modal visible={showCreateModal} animationType="slide" transparent onRequestClose={() => !createLoading && setShowCreateModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>+ Tạo tài khoản mới</Text>
              <TouchableOpacity onPress={() => !createLoading && setShowCreateModal(false)}>
                <Text style={styles.modalClose}>✕</Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 500 }}>
              <View style={{ gap: 10 }}>
                {!!createError && <Text style={styles.errorText}>{createError}</Text>}
                {!!createSuccess && <Text style={styles.successText}>{createSuccess}</Text>}

                <View>
                  <Text style={styles.inputLabel}>Họ và tên *</Text>
                  <TextInput style={styles.modalInput} placeholder="VD: BS. Nguyễn Văn A" value={newName} onChangeText={setNewName} />
                </View>

                <View>
                  <Text style={styles.inputLabel}>Email đăng nhập *</Text>
                  <TextInput style={styles.modalInput} placeholder="email@hospital.vn" value={newEmail} onChangeText={setNewEmail} autoCapitalize="none" keyboardType="email-address" />
                </View>

                <View>
                  <Text style={styles.inputLabel}>Mật khẩu ban đầu *</Text>
                  <TextInput style={styles.modalInput} placeholder="Ít nhất 8 ký tự, chữ hoa, số, ký tự đặc biệt" value={newPassword} onChangeText={setNewPassword} secureTextEntry />
                </View>

                <View>
                  <Text style={styles.inputLabel}>Số điện thoại</Text>
                  <TextInput style={styles.modalInput} placeholder="09xxxxxxxx" value={newPhone} onChangeText={setNewPhone} keyboardType="phone-pad" />
                </View>

                <View>
                  <Text style={styles.inputLabel}>Chuyên khoa (Specialty)</Text>
                  <TextInput style={styles.modalInput} placeholder="VD: Ngoại Thần kinh / Ung thư não" value={newSpecialty} onChangeText={setNewSpecialty} />
                </View>

                <View>
                  <Text style={styles.inputLabel}>Vai trò *</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {CREATE_ROLE_OPTIONS.map((opt) => (
                      <TouchableOpacity
                        key={opt.value}
                        onPress={() => setNewRole(opt.value)}
                        style={[styles.filterChip, newRole === opt.value && styles.filterChipActive]}
                      >
                        <Text style={[styles.filterChipText, newRole === opt.value && styles.filterChipTextActive]}>{opt.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>

                {HOSPITAL_CENTRIC_ROLES.includes(newRole) ? (
                  <View>
                    <Text style={styles.inputLabel}>Đơn nguyên / Khoa phòng *</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                      {DEPARTMENT_OPTIONS.map((dept) => (
                        <TouchableOpacity
                          key={dept.value}
                          onPress={() => setNewDepartmentId(dept.value)}
                          style={[styles.filterChip, newDepartmentId === dept.value && styles.filterChipActive]}
                        >
                          <Text style={[styles.filterChipText, newDepartmentId === dept.value && styles.filterChipTextActive]}>{dept.label}</Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  </View>
                ) : null}

                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                  <TouchableOpacity
                    style={[styles.actionBtn, { flex: 1, backgroundColor: '#f1f5f9' }]}
                    onPress={() => { setShowCreateModal(false); resetCreateForm(); }}
                    disabled={createLoading}
                  >
                    <Text style={[styles.actionBtnText, { color: Colors.secondary }]}>Hủy</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.actionBtn, { flex: 1, backgroundColor: Colors.brandGreen, opacity: createLoading ? 0.6 : 1 }]}
                    onPress={handleCreateUser}
                    disabled={createLoading}
                  >
                    <Text style={styles.actionBtnText}>{createLoading ? 'Đang tạo...' : 'Tạo tài khoản'}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function DetailRow({ label, value, valueColor }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={[styles.detailValue, valueColor && { color: valueColor }]} numberOfLines={1}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  headerCard: {
    backgroundColor: Colors.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.border,
    padding: 14,
  },
  headerTitle: { fontSize: 14, fontWeight: '800', color: Colors.black },
  headerSubtitle: { fontSize: 12, color: Colors.secondary, marginTop: 4 },
  searchInput: {
    backgroundColor: Colors.white,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 13,
    color: Colors.black,
  },
  filterRow: { flexGrow: 0 },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: Colors.white,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  filterChipActive: {
    backgroundColor: Colors.brandGreen,
    borderColor: Colors.brandGreen,
  },
  filterChipText: { fontSize: 12, fontWeight: '600', color: Colors.secondary },
  filterChipTextActive: { color: Colors.white },
  listCard: {
    backgroundColor: Colors.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.border,
    padding: 8,
  },
  userRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  userRowLocked: { backgroundColor: '#fff5f5' },
  avatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: '#e2e8f0' },
  avatarInitials: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#e2e8f0' },
  avatarInitialsText: { color: '#475569', fontWeight: '700' },
  userName: { fontSize: 13, fontWeight: '700', color: Colors.black },
  userEmail: { fontSize: 12, color: Colors.secondary, marginTop: 1 },
  userMetaRow: { flexDirection: 'row', gap: 6, marginTop: 5 },
  roleBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: Colors.brandGreenSoft,
  },
  roleBadgeText: { fontSize: 12, fontWeight: '700', color: Colors.brandGreenPressed },
  statusBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10 },
  lockBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: Colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorText: { fontSize: 12, fontWeight: '700', color: '#e11d48', padding: 12, textAlign: 'center' },
  emptyText: { fontSize: 12, color: Colors.secondary, padding: 20, textAlign: 'center' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.5)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: Colors.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 16,
    maxHeight: '85%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    marginBottom: 12,
  },
  modalTitle: { fontSize: 14, fontWeight: '800', color: Colors.black },
  modalClose: { fontSize: 16, color: Colors.secondary, padding: 4 },
  detailHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#f8fafc',
    padding: 10,
    borderRadius: 12,
  },
  detailAvatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#e2e8f0' },
  detailName: { fontSize: 14, fontWeight: '800', color: Colors.black },
  detailRole: { fontSize: 12, color: Colors.secondary, marginTop: 2, textTransform: 'uppercase', fontWeight: '700' },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    borderStyle: 'dashed',
  },
  detailLabel: { fontSize: 12, color: Colors.secondary, fontWeight: '700', textTransform: 'uppercase' },
  detailValue: { fontSize: 12, color: Colors.black, fontWeight: '700', maxWidth: '55%' },
  actionBtn: {
    paddingVertical: 11,
    borderRadius: 12,
    alignItems: 'center',
  },
  actionBtnText: { fontSize: 12, fontWeight: '700', color: Colors.white },
  createBtn: { backgroundColor: Colors.brandGreen, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  createBtnText: { fontSize: 12, fontWeight: '700', color: Colors.white },
  inputLabel: { fontSize: 12, fontWeight: '700', color: Colors.black, marginBottom: 4 },
  modalInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13, color: Colors.black, backgroundColor: '#f8fafc' },
  successText: { fontSize: 12, fontWeight: '700', color: '#047857', backgroundColor: '#ecfdf5', padding: 10, borderRadius: 10 },
});
