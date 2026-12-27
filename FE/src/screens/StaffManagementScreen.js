import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Colors from '../constants/colors';
import ResponsiveLayout from '../components/ResponsiveLayout';
import PageHeader from '../components/layout/PageHeader';
import { StaffBanner, RECEPTION_IMAGES, BannerStats, PillTabs } from '../components/reception/ReceptionUI';
import PageTabs from '../components/layout/PageTabs';
import PageContainer from '../components/layout/PageContainer';
import { get, post, put } from '../services/api.service';
import { isFeatureEnabled } from '../constants/featureScope';
import { passwordPolicyError } from '../utils/passwordPolicy';
import { Plus, Save, Users, Search, Lock, Unlock } from 'lucide-react';

const ROLE_LABELS = {
  department_head: 'Trưởng khoa Ung Thư Não',
  doctor: 'Bác sĩ Ung Thư Não',
  radiologist: 'Bác sĩ Chẩn đoán Hình ảnh (CĐHA)',
  lab_technician: 'Kỹ thuật viên Xét nghiệm (LIS)',
  nurse: 'Điều dưỡng Hồi sức & Chăm sóc',
  technician: 'Kỹ thuật viên CĐHA & MRI',
  receptionist: 'Nhân viên Tiếp đón & Thu ngân',
  ...(isFeatureEnabled('pharmacy') ? { pharmacist: 'Dược sĩ Bệnh viện (Khoa Dược)' } : {}),
};

const DEPT_OPTIONS = [
  { value: 'KUTN-SURG', label: 'Đơn nguyên Phẫu thuật & Hồi tỉnh Mở Sọ (KUTN-SURG)' },
  { value: 'KUTN-ICU', label: 'Đơn nguyên Hồi sức Cấp cứu U Não - Neuro-ICU (KUTN-ICU)' },
  { value: 'KUTN-CHEMO', label: 'Đơn nguyên Hóa trị & Xạ trị U Não - Phác đồ Stupp (KUTN-CHEMO)' },
  { value: 'KUTN-PAL', label: 'Đơn nguyên Chăm sóc Giảm nhẹ & Phục hồi (KUTN-PAL)' },
  { value: 'KUTN-CLI', label: 'Phòng khám Chuyên khoa U Não & Tiếp đón (KUTN-CLI)' },
  { value: 'KCDHA', label: 'Khoa Chẩn đoán Hình ảnh Thần kinh & Mini-PACS (KCDHA)' },
  ...(isFeatureEnabled('pharmacy') ? [{ value: 'KD', label: 'Khoa Dược Lâm sàng & Pha chế Hóa chất (KD)' }] : []),
  { value: 'KXN', label: 'Khoa Xét nghiệm & GPB Sinh học Phân tử (KXN)' },
  { value: 'KUTN', label: 'Khoa Ung Thư Não - Văn phòng Khoa (KUTN)' },
];

export default function StaffManagementScreen({ navigation }) {
  const [activeRoleTab, setActiveRoleTab] = useState('doctor');
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newDepartmentId, setNewDepartmentId] = useState('KUTN-SURG');
  const [creatingUser, setCreatingUser] = useState(false);

  const [hospitalStaff, setHospitalStaff] = useState([]);
  const [loadingStaff, setLoadingStaff] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [currentUser, setCurrentUser] = useState(null);

  const fetchCurrentUser = async () => {
    try {
      const res = await get('/auth/me');
      if (res && res.user) {
        setCurrentUser(res.user);
      }
    } catch (err) {
      console.error('Lỗi lấy thông tin admin:', err);
    }
  };

  const fetchHospitalStaff = async () => {
    setLoadingStaff(true);
    try {
      const res = await get('/api/v1/hospital/staff');
      if (res && res.success) {
        setHospitalStaff(res.staff || []);
      }
    } catch (err) {
      console.error('Lỗi khi lấy danh sách nhân viên:', err);
      Alert.alert('Lỗi', 'Không thể tải danh sách nhân sự.');
    } finally {
      setLoadingStaff(false);
    }
  };

  useEffect(() => {
    fetchCurrentUser();
    fetchHospitalStaff();
  }, []);

  const handleCreateUser = async () => {
    if (!newUserName.trim() || !newUserEmail.trim() || !newUserPassword.trim()) {
      Alert.alert('Yêu cầu', 'Vui lòng nhập đầy đủ các trường thông tin.');
      return;
    }
    const pwdErr = passwordPolicyError(newUserPassword);
    if (pwdErr) {
      Alert.alert('Mật khẩu chưa đạt yêu cầu', pwdErr);
      return;
    }
    setCreatingUser(true);
    try {
      // Không gửi hospitalId từ client — BE sẽ tự lấy từ JWT để bảo mật
      const response = await post('/auth/register', {
        email: newUserEmail.trim(),
        password: newUserPassword,
        name: newUserName.trim(),
        role: activeRoleTab,
        departmentId: newDepartmentId,
      });

      if (response.success || response.user) {
        Alert.alert('Thành công', `Đã cấp tài khoản thành công cho ${newUserName} (${(ROLE_LABELS[activeRoleTab] || activeRoleTab).toUpperCase()})!`);
        setNewUserName('');
        setNewUserEmail('');
        setNewUserPassword('');
        setNewDepartmentId('KUTN-SURG');
        fetchHospitalStaff();
      } else {
        Alert.alert('Lỗi', response.message || 'Không thể tạo tài khoản.');
      }
    } catch (err) {
      console.error('Error creating user:', err);
      Alert.alert('Lỗi', err?.message || 'Không thể kết nối đến máy chủ.');
    } finally {
      setCreatingUser(false);
    }
  };


  const [grantTarget, setGrantTarget] = useState(null);
  const [licenseNote, setLicenseNote] = useState('');
  const [busyStaffId, setBusyStaffId] = useState(null);

  const performUpdateImagingSignPermission = async (staffId, canSignImaging, note) => {
    if (busyStaffId) return;
    setBusyStaffId(staffId);
    try {
      const res = await put(`/admin/staff/${staffId}/imaging-sign-permission`, { canSignImaging, licenseNote: note });
      Alert.alert('Thành công', res?.message || 'Đã cập nhật quyền ký CĐHA.');
      setGrantTarget(null);
      setLicenseNote('');
      fetchHospitalStaff();
    } catch (err) {
      Alert.alert('Lỗi', err.message || 'Không cập nhật được quyền ký CĐHA.');
    } finally {
      setBusyStaffId(null);
    }
  };

  const updateImagingSignPermission = (staffId, canSignImaging, note) => {
    if (busyStaffId) return;
    if (!canSignImaging) {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
        if (!window.confirm('Bạn có chắc chắn muốn thu hồi quyền ký báo cáo CĐHA của Trưởng khoa này?')) return;
        performUpdateImagingSignPermission(staffId, false, note);
      } else {
        Alert.alert(
          'Xác nhận thu hồi quyền',
          'Bạn có chắc chắn muốn thu hồi quyền ký báo cáo CĐHA của Trưởng khoa này?',
          [
            { text: 'Hủy', style: 'cancel' },
            { text: 'Thu hồi', style: 'destructive', onPress: () => performUpdateImagingSignPermission(staffId, false, note) },
          ]
        );
      }
      return;
    }
    performUpdateImagingSignPermission(staffId, canSignImaging, note);
  };

  const handleToggleLock = async (staffId, email, isLocked) => {
    if (busyStaffId) return;
    const actionText = isLocked ? 'MỞ KHÓA' : 'KHÓA';
    Alert.alert(
      'Xác nhận',
      `Bạn có chắc chắn muốn ${actionText.toLowerCase()} tài khoản ${email}?`,
      [
        { text: 'Hủy', style: 'cancel' },
        {
          text: actionText,
          style: isLocked ? 'default' : 'destructive',
          onPress: async () => {
            setBusyStaffId(staffId);
            try {
              const res = await put(`/api/v1/hospital/staff/${staffId}/toggle-lock`, {});
              if (res && res.success) {
                Alert.alert('Thành công', `Đã ${isLocked ? 'mở khóa' : 'khóa'} tài khoản ${email}.`);
                fetchHospitalStaff();
              }
            } catch (err) {
              console.error('Lỗi khi thay đổi trạng thái khóa:', err);
              Alert.alert('Lỗi', err.message || 'Thay đổi trạng thái thất bại.');
            } finally {
              setBusyStaffId(null);
            }
          },
        },
      ]
    );
  };

  const { width } = useWindowDimensions();
  const isDesktop = width > 768;

  const filteredStaff = hospitalStaff.filter((s) => {
    const isRole = s.role === activeRoleTab;
    const matchesSearch =
      !searchQuery.trim() ||
      s.profile?.name?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      s.email?.toLowerCase().includes(searchQuery.toLowerCase());
    return isRole && matchesSearch;
  });

  return (
    <ResponsiveLayout navigation={navigation} activeRoute="StaffManagement">
      <SafeAreaView style={styles.container}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <PageContainer>
            <View style={{ marginBottom: 18 }}>
              <StaffBanner
                compact
                image={RECEPTION_IMAGES.office}
                tone="navy"
                eyebrow="Nhân sự bệnh viện"
                title="Quản lý nhân sự"
                subtitle="Cấp tài khoản, phân chức danh và khóa/mở khóa tài khoản nhân viên của bệnh viện."
              >
              </StaffBanner>
              <PillTabs
              tabs={Object.keys(ROLE_LABELS).map((role) => ({ key: role, label: ROLE_LABELS[role] }))}
              value={activeRoleTab}
              onChange={setActiveRoleTab}
            />
            </View>
          {/* Grid Layout */}
          <View style={isDesktop ? styles.desktopRow : styles.mobileColumn}>
            {/* Form Column */}
            <View style={isDesktop ? styles.formColumn : styles.fullWidth}>
              <View style={styles.card}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <Plus size={16} color={Colors.brandNavy} />
                    <Text style={[styles.cardTitle, { marginBottom: 0 }]}>Cấp tài khoản {ROLE_LABELS[activeRoleTab]} mới</Text>
                  </View>
                <Text style={styles.cardSub}>Điền đầy đủ thông tin để cấp tài khoản. Tài khoản mới sẽ ở trạng thái chờ kích hoạt.</Text>

                <View style={styles.field}>
                  <Text style={styles.label}>Họ và tên nhân viên *</Text>
                  <TextInput
                    style={styles.input}
                    placeholder={`Ví dụ: ${
                      activeRoleTab === 'doctor'
                        ? 'Bác sĩ Lê Mạnh Minh'
                        : activeRoleTab === 'nurse'
                        ? 'Điều dưỡng Nguyễn Thị Hà'
                        : 'KTV Trần Văn Hùng'
                    }`}
                    placeholderTextColor={Colors.secondary}
                    value={newUserName}
                    onChangeText={setNewUserName}
                  />
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>Địa chỉ Email *</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="email@benhvien.vn"
                    placeholderTextColor={Colors.secondary}
                    value={newUserEmail}
                    onChangeText={setNewUserEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                  />
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>Mật khẩu ban đầu *</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Tối thiểu 8 ký tự, gồm cả chữ và số"
                    placeholderTextColor={Colors.secondary}
                    secureTextEntry
                    value={newUserPassword}
                    onChangeText={setNewUserPassword}
                    autoCapitalize="none"
                  />
                </View>

                <View style={styles.field}>
                  <Text style={styles.label}>Đơn nguyên / Khoa phòng lâm sàng *</Text>
                  {Platform.OS === 'web' ? (
                    <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, overflow: 'hidden', backgroundColor: '#F8FAFC' }}>
                      <select
                        value={newDepartmentId}
                        onChange={(e) => setNewDepartmentId(e.target.value)}
                        style={{
                          width: '100%',
                          height: 40,
                          paddingLeft: 12,
                          paddingRight: 12,
                          fontSize: 13,
                          color: Colors.brandNavy,
                          border: 'none',
                          outlineStyle: 'none',
                          backgroundColor: 'transparent',
                          cursor: 'pointer',
                        }}
                      >
                        {DEPT_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </View>
                  ) : (
                    <View style={{ gap: 6 }}>
                      {DEPT_OPTIONS.map((opt) => {
                        const selected = newDepartmentId === opt.value;
                        return (
                          <TouchableOpacity
                            key={opt.value}
                            onPress={() => setNewDepartmentId(opt.value)}
                            style={{
                              paddingHorizontal: 12,
                              paddingVertical: 8,
                              borderRadius: 8,
                              borderWidth: 1,
                              borderColor: selected ? Colors.brandGreen : '#E2E8F0',
                              backgroundColor: selected ? '#ECFDF5' : '#F8FAFC',
                            }}
                          >
                            <Text style={{ fontSize: 12, fontWeight: selected ? '700' : '500', color: selected ? '#065F46' : Colors.brandNavy }}>
                              {opt.label}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  )}
                </View>

                <TouchableOpacity
                  style={[styles.submitButton, creatingUser && styles.buttonDisabled]}
                  onPress={handleCreateUser}
                  disabled={creatingUser}
                >
                  {creatingUser ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'center' }}>
                      <Save size={14} color="#FFFFFF" />
                      <Text style={styles.submitButtonText}>Tạo tài khoản {ROLE_LABELS[activeRoleTab]}</Text>
                    </View>
                  )}
                </TouchableOpacity>
              </View>
            </View>

            {/* List Column */}
            <View style={isDesktop ? styles.listColumn : styles.fullWidth}>
              <View style={styles.card}>
                <View style={styles.listHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                    <Users size={16} color={Colors.brandNavy} />
                    <Text style={[styles.cardTitle, { marginBottom: 0 }]}>Danh sách {ROLE_LABELS[activeRoleTab]} hiện có</Text>
                  </View>
                  <View style={{ position: 'relative', justifyContent: 'center' }}>
                    <TextInput
                      style={[styles.searchInput, { paddingLeft: 34 }]}
                      placeholder="Tìm kiếm theo tên, email..."
                      placeholderTextColor={Colors.secondary}
                      value={searchQuery}
                      onChangeText={setSearchQuery}
                    />
                    <View style={{ position: 'absolute', left: 12 }}>
                      <Search size={14} color={Colors.secondary} />
                    </View>
                  </View>
                </View>

                {loadingStaff ? (
                  <View style={styles.loadingBox}>
                    <ActivityIndicator size="small" color={Colors.brandGreen} />
                  </View>
                ) : filteredStaff.length === 0 ? (
                  <View style={styles.emptyBox}>
                    <Text style={styles.emptyText}>Chưa có tài khoản {ROLE_LABELS[activeRoleTab]} nào phù hợp.</Text>
                  </View>
                ) : (
                  <View style={styles.staffList}>
                    {filteredStaff.map((item) => {
                      const dateStr = item.createdAt ? new Date(item.createdAt).toLocaleDateString('vi-VN') : '—';
                      return (
                        <View key={item.email} style={styles.staffItem}>
                          <View style={styles.staffInfo}>
                            <Text style={styles.staffName}>{item.profile?.name || 'Nhân viên'}</Text>
                            <Text style={styles.staffEmail}>{item.email}</Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                              {item.departmentId ? (
                                <View style={{ backgroundColor: '#F1F5F9', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, borderWidth: 1, borderColor: '#E2E8F0' }}>
                                  <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>
                                    {item.departmentId}
                                  </Text>
                                </View>
                              ) : null}
                              <Text style={styles.staffDate}>Ngày tạo: {dateStr}</Text>
                            </View>
                          </View>
                          
                          <View style={styles.staffActions}>
                            <View style={[
                              styles.statusBadge,
                              item.isLocked ? styles.badgeLocked : item.isVerified ? styles.badgeActive : styles.badgePending
                            ]}>
                              <Text style={[
                                styles.statusBadgeText,
                                item.isLocked ? styles.textLocked : item.isVerified ? styles.textActive : styles.textPending
                              ]}>
                                {item.isLocked ? 'Đã khóa' : item.isVerified ? 'Hoạt động' : 'Chờ kích hoạt'}
                              </Text>
                            </View>

                            <TouchableOpacity
                              disabled={busyStaffId === item._id}
                              onPress={() => handleToggleLock(item._id, item.email, item.isLocked)}
                              style={[styles.lockButton, item.isLocked ? styles.unlockButton : styles.lockButton, busyStaffId === item._id && { opacity: 0.6 }]}
                            >
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                {item.isLocked ? <Unlock size={12} color={Colors.brandGreenPressed} /> : <Lock size={12} color="#475569" />}
                                <Text style={[styles.lockButtonText, item.isLocked && { color: Colors.brandGreenPressed }]}>
                                  {item.isLocked ? 'Mở khóa' : 'Khóa'}
                                </Text>
                              </View>
                            </TouchableOpacity>
                          </View>

                          {item.role === 'department_head' && (
                            <View style={{ width: '100%', marginTop: 8, gap: 6 }}>
                              <Text style={{ fontSize: 12, color: '#475569' }}>
                                {item.canSignImaging ? 'Được ký báo cáo CĐHA khi ký thay Bác sĩ CĐHA.' : 'Chưa được cấp quyền ký báo cáo CĐHA.'}
                              </Text>
                              {grantTarget === item._id ? (
                                <View style={{ gap: 6 }}>
                                  <TextInput
                                    style={styles.input}
                                    placeholder="Số chứng chỉ, phạm vi hành nghề đã đối chiếu"
                                    placeholderTextColor={Colors.secondary}
                                    value={licenseNote}
                                    onChangeText={setLicenseNote}
                                  />
                                  <View style={{ flexDirection: 'row', gap: 8 }}>
                                    <TouchableOpacity disabled={busyStaffId === item._id} style={[styles.lockButton, busyStaffId === item._id && { opacity: 0.6 }]} onPress={() => updateImagingSignPermission(item._id, true, licenseNote)}>
                                      <Text style={styles.lockButtonText}>Xác nhận cấp quyền</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={styles.lockButton} onPress={() => { setGrantTarget(null); setLicenseNote(''); }}>
                                      <Text style={styles.lockButtonText}>Hủy</Text>
                                    </TouchableOpacity>
                                  </View>
                                </View>
                              ) : (
                                <TouchableOpacity
                                  disabled={busyStaffId === item._id}
                                  style={[styles.lockButton, { alignSelf: 'flex-start' }, busyStaffId === item._id && { opacity: 0.6 }]}
                                  onPress={() => (item.canSignImaging ? updateImagingSignPermission(item._id, false, '') : setGrantTarget(item._id))}
                                >
                                  <Text style={styles.lockButtonText}>{item.canSignImaging ? 'Thu hồi quyền ký CĐHA' : 'Cấp quyền ký CĐHA'}</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          )}
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            </View>
          </View>
          </PageContainer>
        </ScrollView>
      </SafeAreaView>
    </ResponsiveLayout>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F3F7FC' },
  scroll: { paddingTop: 20, paddingBottom: 40 },
  desktopRow: { flexDirection: 'row', gap: 20 },
  mobileColumn: { flexDirection: 'column', gap: 20 },
  formColumn: { flex: 1 },
  listColumn: { flex: 1.5 },
  fullWidth: { width: '100%' },
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, borderHeight: 1, borderWidth: 1, borderColor: '#E2E8F0', padding: 20, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.05, shadowRadius: 3 },
  cardTitle: { fontSize: 15, fontWeight: 'bold', color: '#334155', marginBottom: 6 },
  cardSub: { fontSize: 12, color: '#64748B', marginBottom: 16, lineHeight: 16 },
  field: { marginBottom: 14 },
  label: { fontSize: 12, fontWeight: 'bold', color: '#475569', marginBottom: 4 },
  input: { height: 40, borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, paddingHorizontal: 12, fontSize: 13, backgroundColor: '#F8FAFC', color: Colors.brandNavy },
  submitButton: { height: 40, backgroundColor: Colors.brandGreen, borderRadius: 8, justifyContent: 'center', alignItems: 'center', marginTop: 8 },
  buttonDisabled: { opacity: 0.7 },
  submitButtonText: { fontSize: 13, fontWeight: 'bold', color: '#FFFFFF' },
  listHeader: { flexDirection: 'column', gap: 10, marginBottom: 16 },
  searchInput: { height: 38, borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, paddingHorizontal: 12, fontSize: 12, backgroundColor: '#F8FAFC', color: Colors.brandNavy },
  loadingBox: { paddingVertical: 40, alignItems: 'center' },
  emptyBox: { paddingVertical: 40, alignItems: 'center', borderWidth: 1, borderStyle: 'dashed', borderColor: '#CBD5E1', borderRadius: 10 },
  emptyText: { color: Colors.secondary, fontSize: 12 },
  staffList: { gap: 8 },
  staffItem: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 12, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10 },
  staffInfo: { flex: 1, marginRight: 10 },
  staffName: { fontSize: 13, fontWeight: 'bold', color: Colors.brandNavy },
  staffEmail: { fontSize: 12, color: '#64748B', marginTop: 1 },
  staffDate: { fontSize: 12, color: Colors.secondary, marginTop: 2 },
  staffActions: { alignItems: 'flex-end', gap: 6 },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  badgeLocked: { backgroundColor: '#FEE2E2' },
  badgeActive: { backgroundColor: Colors.brandGreenSoft },
  badgePending: { backgroundColor: '#FEF3C7' },
  statusBadgeText: { fontSize: 12, fontWeight: '600' },
  textLocked: { color: '#991B1B' },
  textActive: { color: Colors.brandGreenPressed },
  textPending: { color: '#B45309' },
  lockButton: { paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 6, backgroundColor: '#FFFFFF' },
  unlockButton: { borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' },
  lockButtonText: { fontSize: 12, fontWeight: '600', color: '#475569' },
});
