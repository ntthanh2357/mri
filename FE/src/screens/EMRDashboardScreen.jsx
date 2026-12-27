import { PAPER_BLANK, SHORT_BLANK } from '../utils/paperFields';
import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Alert,
  TextInput,
  Modal,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Colors from '../constants/colors';
import ResponsiveLayout from '../components/ResponsiveLayout';
import TumorTreatmentGuidelineCard from '../components/TumorTreatmentGuidelineCard';
import { StaffBanner, RECEPTION_IMAGES, BannerStats, PillTabs } from '../components/reception/ReceptionUI';
import {
  HeartPulse as TabVitals, FolderOpen as TabRecords, NotebookPen as TabCare, Users as TabConsult, FileSignature as TabConsent,
  Pill as TabRx, History as TabHistory, ScanLine as TabImaging, BedDouble as TabBeds, ArrowRightLeft as TabTransfer, FileClock as TabUnsigned,
} from 'lucide-react';

// Banner đầu trang Bệnh án điện tử: ảnh, tông màu & mô tả đổi theo tab (cùng phong cách các trang lễ tân / điều dưỡng)
const EMR_TAB_META = {
  nurseQueue: { icon: TabVitals, image: 'tabletScan', tone: 'teal', title: 'Đo sinh hiệu', subtitle: 'Bệnh nhân chờ đo sinh hiệu ban đầu trong ngày.' },
  records: { icon: TabRecords, image: 'doctorDesk', tone: 'navy', title: 'Hồ sơ bệnh án', subtitle: 'Tra cứu, ký số và lập phụ lục hồ sơ bệnh án điện tử theo TT 13/2025.' },
  care: { icon: TabCare, image: 'tabletScan', tone: 'plum', title: 'Phiếu chăm sóc điều dưỡng', subtitle: 'Theo dõi người bệnh nội trú: sinh hiệu, tri giác Glasgow và diễn biến trong ca.' },
  consult: { icon: TabConsult, image: 'mriDiscuss', tone: 'indigo', title: 'Hội chẩn', subtitle: 'Biên bản hội chẩn đa chuyên khoa cho ca bệnh khó.' },
  consent: { icon: TabConsent, image: 'doctorDesk', tone: 'ocean', title: 'Giấy cam đoan', subtitle: 'Cam đoan phẫu thuật, thủ thuật và tiêm thuốc cản quang.' },
  prescriptions: { icon: TabRx, image: 'doctorDesk', tone: 'teal', title: 'Kê đơn thuốc', subtitle: 'Đơn thuốc điện tử có kiểm tra tương tác & dị ứng.' },
  versions: { icon: TabHistory, image: 'schedule', tone: 'amber', title: 'Lịch sử sửa đổi', subtitle: 'Mọi lần chỉnh sửa bệnh án đều được ghi vết để kiểm toán.' },
  imaging: { icon: TabImaging, image: 'mriFilms', tone: 'indigo', title: 'Phim MRI & CT', subtitle: 'Kết quả chẩn đoán hình ảnh và phân tích AI của người bệnh.' },
  beds: { icon: TabBeds, image: 'lobby', tone: 'ocean', title: 'Sơ đồ giường bệnh', subtitle: 'Phân bổ buồng giường nội trú Khoa Ung thư Não theo thời gian thực.' },
  transfers: { icon: TabTransfer, image: 'corridor', tone: 'navy', title: 'Hồ sơ chuyển viện', subtitle: 'Đóng gói hồ sơ chuyển viện và gửi email cho người bệnh.' },
};
import Config from '../constants/config';
import '../tailwind-built.css';
import { apiRequest } from '../utils/apiClient.js';
// Lucide icons render raw <svg>/<path> (web-only) — crash trên native thật.
import {
  Stethoscope,
  FileText,
  ClipboardList,
  PenTool,
  Pill,
  History,
  Brain,
  RefreshCw,
  Search,
  Plus,
  CheckCircle2,
  X,
  Download,
  Zap,
  User,
  Building2,
  Calendar,
  FolderArchive,
  Inbox,
  AlertTriangle,
  Eye,
  Droplets,
  Activity,
  Syringe,
  Thermometer,
  HeartPulse,
} from 'lucide-react';
import { evaluateVitalSigns } from '../utils/vitalSignsSafety.js';
import { get, put, post } from '../services/api.service';
import safeStorage from '../utils/safeStorage.js';
import HospitalBedManagementView from '../components/HospitalBedManagementView';
import InterHospitalTransferView from '../components/InterHospitalTransferView';
import { isFeatureEnabled } from '../constants/featureScope';
import { buildCareAssessment } from '../utils/careSheetPayload';
import { can, isPlatformAdminRole, PLATFORM_ADMIN_NOTICE } from '../constants/clinicalPermissions';

const EMRDashboardScreen = ({ navigation, route }) => {
  // Quản lý giường ngoài phạm vi đồ án (constants/featureScope.js): tab 'beds' quy về hồ sơ bệnh án
  const scopedTab = (tab) => (tab === 'beds' && !isFeatureEnabled('beds') ? 'records' : tab);
  // Tài khoản nền tảng (admin, system_admin) không xem dữ liệu lâm sàng, kể cả hồ sơ chuyển viện
  const isPlatformAdmin = (u) => isPlatformAdminRole(u?.role);
  const [activeTab, setActiveTab] = useState(scopedTab(route?.params?.tab || 'records'));
  const [searchQuery, setSearchQuery] = useState('');
  const [isModalVisible, setIsModalVisible] = useState(false);
  const [modalType, setModalType] = useState('');
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [detailRecord, setDetailRecord] = useState(null);
  const [localUser, setLocalUser] = useState(null);
  // Nurse workflow: selected patient for detail panel
  const [nurseSelectedPatient, setNurseSelectedPatient] = useState(null);

  // EMR Signing & Addendum states (Thông tư 13/2025/TT-BYT)
  const [addendumModal, setAddendumModal] = useState(false);
  const [addendumRecord, setAddendumRecord] = useState(null);
  const [addendumTitle, setAddendumTitle] = useState('');
  const [addendumReason, setAddendumReason] = useState('');
  const [addendumContent, setAddendumContent] = useState('');
  const [submittingAddendum, setSubmittingAddendum] = useState(false);

  useEffect(() => {
    if (route?.params?.tab) {
      setActiveTab(scopedTab(route.params.tab));
    }
  }, [route?.params?.tab]);

  const executeSignRecord = async (record) => {
    try {
      const res = await apiRequest(`/emr/records/${record._id}/sign`, {
        method: 'PUT',
      });
      // BE trả { status: "success" } — trước đây kiểm tra res.success nên ký xong vẫn báo lỗi
      if (res && (res.success || res.status === 'success')) {
        Alert.alert('Thành công', 'Đã ký hồ sơ bệnh án (mã băm toàn vẹn nội bộ).');
        fetchRecords();
      } else {
        Alert.alert('Lỗi', res?.message || 'Không thể ký bệnh án.');
      }
    } catch (err) {
      Alert.alert('Lỗi', err.message || 'Ký số thất bại.');
    }
  };

  const handleSignRecord = async (record) => {
    const confirmText = `Xác nhận ký hồ sơ bệnh án của bệnh nhân ${record.patientName}? Sau khi ký, hồ sơ bị khóa, chỉ bổ sung bằng phụ lục. Hệ thống ghi mã băm toàn vẹn SHA-256, chưa dùng chứng thư số của tổ chức chứng thực (CA).`;
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm(confirmText)) return;
      await executeSignRecord(record);
    } else {
      Alert.alert('Xác nhận ký hồ sơ bệnh án', confirmText, [
        { text: 'Hủy', style: 'cancel' },
        { text: 'Ký khóa bệnh án', style: 'destructive', onPress: () => executeSignRecord(record) },
      ]);
    }
  };

  const handleOpenAddendum = (record) => {
    setAddendumRecord(record);
    setAddendumTitle('');
    setAddendumReason('');
    setAddendumContent('');
    setAddendumModal(true);
  };

  const handleCreateAddendum = async () => {
    if (!addendumTitle.trim() || !addendumReason.trim() || !addendumContent.trim()) {
      Alert.alert('Thông báo', 'Vui lòng nhập tiêu đề, lý do bổ sung và nội dung phụ lục.');
      return;
    }
    setSubmittingAddendum(true);
    try {
      const res = await apiRequest(`/emr/records/${addendumRecord._id}/addendum`, {
        method: 'POST',
        body: JSON.stringify({
          title: addendumTitle.trim(),
          reason: addendumReason.trim(),
          content: addendumContent.trim(),
        }),
      });
      if (res && (res.success || res.status === 'success')) {
        Alert.alert('Thành công', 'Đã tạo phụ lục bệnh án thành công!');
        setAddendumModal(false);
        fetchRecords();
      } else {
        Alert.alert('Lỗi', res?.message || 'Không thể tạo phụ lục.');
      }
    } catch (err) {
      Alert.alert('Lỗi', err.message || 'Tạo phụ lục thất bại.');
    } finally {
      setSubmittingAddendum(false);
    }
  };

  useEffect(() => {
    const loadUser = async () => {
      try {
        let u = null;
        // Try reading from safeStorage first as a quick cache
        const storedUser = safeStorage.getItem('user');
        if (storedUser) {
          u = typeof storedUser === 'string' ? JSON.parse(storedUser) : storedUser;
          setLocalUser(u);
          if (u.role === 'nurse' && !route?.params?.tab) {
            setActiveTab('records');
          }
        }

        // Fetch fresh user details from backend to ensure correct role is loaded
        const res = await get('/auth/me');
        if (res && res.user) {
          u = res.user;
          setLocalUser(u);
          safeStorage.setItem('user', JSON.stringify(u));
          if (u.role === 'nurse' && !route?.params?.tab) {
            setActiveTab('records');
          }
        }
      } catch (e) {
        console.log('Error loading user role:', e);
      }
    };
    loadUser();
  }, []);
  
  // Data states
  const [records, setRecords] = useState([]);
  const [careSheets, setCareSheets] = useState([]);
  const [consultations, setConsultations] = useState([]);
  const [consents, setConsents] = useState([]);
  const [versions, setVersions] = useState([]);
  const [imagingResults, setImagingResults] = useState([]);
  const [prescriptions, setPrescriptions] = useState([]);
  const [availableDrugs, setAvailableDrugs] = useState([]);

  // Fetch drugs for autocomplete
  useEffect(() => {
    if (!can(localUser?.role, 'prescriptionCreate')) return; // chỉ form kê đơn dùng danh mục thuốc
    get('/api/drugs').then(res => {
      if(res && res.success) setAvailableDrugs(res.data?.drugs || []);
    }).catch(err => console.log('Error fetching drugs:', err));
  }, [localUser?.role]);
  
  // Fetch imaging
  useEffect(() => {
    if (selectedRecord && (selectedRecord.patientId || selectedRecord.userId) && can(localUser?.role, 'imagingStaffRead')) {
      const pid = String(selectedRecord.patientId || '');
      const uid = String(selectedRecord.userId || (/^[a-f\d]{24}$/i.test(pid) ? pid : ''));
      const primaryPath = /^[a-f\d]{24}$/i.test(pid)
        ? `/api/v1/imaging/by-patient/${pid}`
        : `/api/v1/imaging/patient/${pid}`;
      get(primaryPath)
        .then(async (res) => {
          if (res && res.success && Array.isArray(res.data) && res.data.length > 0) {
            setImagingResults(res.data);
          } else if (uid && primaryPath !== `/api/v1/imaging/by-patient/${uid}`) {
            const fb = await get(`/api/v1/imaging/by-patient/${uid}`).catch(() => null);
            setImagingResults(fb && fb.success ? (fb.data || []) : []);
          } else {
            setImagingResults(res?.data || []);
          }
        })
        .catch(err => console.log('Error fetching imaging:', err));
    }
  }, [selectedRecord, localUser?.role]);
  
  // Loading states
  const [loading, setLoading] = useState(false);

  // Fetch medical records
  const fetchRecords = async () => {
    setLoading(true);
    try {
      const data = await apiRequest('/emr/records');
      setRecords(data.data || []);
    } catch (error) {
      Alert.alert('Lỗi', error.message || 'Không thể tải danh sách bệnh án.');
    } finally {
      setLoading(false);
    }
  };

  const handleSignConsent = async (consent) => {
    try {
      await apiRequest(`/emr/consents/${consent._id || consent.id}/sign`, { method: 'PUT', body: JSON.stringify({}) });
      await fetchRecordDetails(selectedRecord._id);
    } catch (err) {
      Alert.alert('Chưa ký được', err.message || 'Vui lòng thử lại.');
    }
  };

  // Fetch care sheets, consultations, consents for a specific record
  const fetchRecordDetails = async (recordId, patientId = selectedRecord?.patientId) => {
    setLoading(true);
    try {
      const role = localUser?.role;
      const ifAllowed = (perm, url) => (can(role, perm) ? apiRequest(url).catch(() => ({ data: [] })) : Promise.resolve({ data: [] }));
      const [careData, consultData, consentData, versionData, rxData] = await Promise.all([
        ifAllowed('careRead', `/emr/records/${recordId}/care-sheets`),
        ifAllowed('consultRead', `/emr/records/${recordId}/consultations`),
        ifAllowed('consentRead', `/emr/records/${recordId}/consents`),
        ifAllowed('versionsRead', `/emr/records/${recordId}/versions`),
        patientId && can(role, 'prescriptionCreate') ? get(`/api/patients/${patientId}/prescriptions`).catch(() => null) : null,
      ]);
      setCareSheets(careData.data || []);
      setConsultations(consultData.data || []);
      setConsents(consentData.data || []);
      setVersions(versionData.data || []);
      if (rxData && rxData.data) {
        setPrescriptions(rxData.data);
      } else {
        setPrescriptions([]);
      }
    } catch (error) {
      console.log('Error loading details:', error.message);
    } finally {
      setLoading(false);
    }
  };

  // Số liệu banner (hồ sơ / nội trú / chưa ký) — tải nhẹ 1 lần, không ảnh hưởng nội dung tab đang mở
  const [bannerRecords, setBannerRecords] = useState([]);
  useEffect(() => {
    if (!localUser || isPlatformAdmin(localUser) || activeTab === 'records') return;
    get('/emr/records').then((res) => { if (Array.isArray(res?.data)) setBannerRecords(res.data); }).catch(() => {});
  }, [localUser?.role]);

  // Load records when tab changes
  useEffect(() => {
    // Chờ biết vai trò (đọc từ bộ nhớ đệm ngay khi mở màn) để tài khoản nền tảng không gọi API bệnh án
    if (!localUser || isPlatformAdmin(localUser)) return;
    if (activeTab === 'records') {
      fetchRecords();
    } else if (selectedRecord) {
      fetchRecordDetails(selectedRecord._id);
    }
  }, [activeTab, localUser?.role]);

  // Create new record
  const handleCreateRecord = async (formData) => {
    try {
      const data = await apiRequest('/emr/records', {
        method: 'POST',
        body: JSON.stringify(formData),
      });
      setRecords(prev => [data.data, ...prev]);
      setIsModalVisible(false);
      Alert.alert('Thành công', 'Hồ sơ bệnh án mới đã được tạo!');
    } catch (error) {
      Alert.alert('Lỗi', error.message || 'Không thể tạo hồ sơ.');
    }
  };

  // Create new care sheet
  const handleCreateCareSheet = async (formData) => {
    if (!selectedRecord) {
      Alert.alert('Lỗi', 'Vui lòng chọn một hồ sơ bệnh án trước!');
      return;
    }
    try {
      const data = await apiRequest(`/emr/records/${selectedRecord._id}/care-sheets`, {
        method: 'POST',
        body: JSON.stringify(formData),
      });
      setCareSheets(prev => [data.data, ...prev]);
      setIsModalVisible(false);
      Alert.alert('Thành công', 'Phiếu chăm sóc đã được tạo!');
    } catch (error) {
      Alert.alert('Lỗi', error.message || 'Không thể tạo phiếu chăm sóc.');
    }
  };

  // Create new consultation
  const handleCreateConsultation = async (formData) => {
    if (!selectedRecord) {
      Alert.alert('Lỗi', 'Vui lòng chọn một hồ sơ bệnh án trước!');
      return;
    }
    try {
      const data = await apiRequest(`/emr/records/${selectedRecord._id}/consultations`, {
        method: 'POST',
        body: JSON.stringify(formData),
      });
      setConsultations(prev => [data.data, ...prev]);
      setIsModalVisible(false);
      Alert.alert('Thành công', 'Biên bản hội chẩn đã được tạo!');
    } catch (error) {
      Alert.alert('Lỗi', error.message || 'Không thể tạo biên bản hội chẩn.');
    }
  };

  // Create new consent
  const handleCreateConsent = async (formData) => {
    if (!selectedRecord) {
      Alert.alert('Lỗi', 'Vui lòng chọn một hồ sơ bệnh án trước!');
      return;
    }
    try {
      const data = await apiRequest(`/emr/records/${selectedRecord._id}/consents`, {
        method: 'POST',
        body: JSON.stringify(formData),
      });
      setConsents(prev => [data.data, ...prev]);
      setIsModalVisible(false);
      Alert.alert('Thành công', 'Giấy cam đoan đã được tạo!');
    } catch (error) {
      Alert.alert('Lỗi', error.message || 'Không thể tạo giấy cam đoan.');
    }
  };

  // Create new prescription (supports HTTP 422 requiresOverride clinical override flow)
  const handleCreatePrescription = async (formData) => {
    if (!selectedRecord) {
      Alert.alert('Lỗi', 'Vui lòng chọn một hồ sơ bệnh án trước!');
      return { ok: false };
    }
    try {
      const data = await post(`/api/patients/${selectedRecord.patientId}/prescriptions`, {
        ...formData,
        doctor_name: localUser?.profile?.name || localUser?.email || 'Bác sĩ'
      });
      if (data && data.success) {
        setPrescriptions(prev => [data.data, ...prev]);
        setIsModalVisible(false);
        Alert.alert('Thành công', 'Đã tạo đơn thuốc mới!');
        return { ok: true };
      }
      Alert.alert('Lỗi', data?.message || 'Không thể tạo đơn thuốc.');
      return { ok: false };
    } catch (error) {
      const errData = error?.data || {};
      if (error?.status === 422 && errData?.requiresOverride) {
        return {
          ok: false,
          requiresOverride: true,
          message: errData.message || error.message,
          safetyCheck: errData.safetyCheck || null,
        };
      }
      Alert.alert('Lỗi', error.message || 'Lỗi kết nối khi tạo đơn thuốc.');
      return { ok: false };
    }
  };

  // SĐT / CCCD được lưu dạng băm nên không lọc tại chỗ được → tra trên máy chủ để lấy mã y tế khớp
  const [serverMatchIds, setServerMatchIds] = useState([]);
  useEffect(() => {
    const digits = searchQuery.replace(/[\s.+-]/g, '');
    if (!/^\d{2,12}$/.test(digits)) { setServerMatchIds([]); return undefined; }
    const timer = setTimeout(async () => {
      try {
        const res = await get(`/api/patients?all=true&search=${encodeURIComponent(searchQuery.trim())}`);
        setServerMatchIds((res?.data || []).map((p) => p.profile?.medicalId).filter(Boolean));
      } catch {
        setServerMatchIds([]);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Filter records for search
  const filteredRecords = records.filter(r =>
    (r.patientName || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
    (r.patientId || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
    serverMatchIds.includes(r.patientId)
  );

  const isDoctorLike = ['doctor', 'department_head'].includes(localUser?.role);
  const role = localUser?.role;
  // Tab chỉ hiện khi vai trò được BE cho phép (constants/clinicalPermissions.js); tài khoản nền tảng không có tab nào
  const emrTabs = isPlatformAdmin(localUser) ? [] : [
    role === 'nurse' && { key: 'nurseQueue', label: 'Đo sinh hiệu' },
    can(role, 'emrRead') && { key: 'records', label: 'Hồ sơ bệnh án' },
    can(role, 'careRead') && { key: 'care', label: 'Phiếu chăm sóc' },
    isDoctorLike && { key: 'consult', label: 'Hội chẩn' },
    isDoctorLike && { key: 'consent', label: 'Giấy cam đoan' },
    isDoctorLike && { key: 'prescriptions', label: 'Kê đơn thuốc' },
    can(role, 'versionsRead') && { key: 'versions', label: 'Lịch sử sửa đổi' },
    (isDoctorLike || role === 'radiologist') && { key: 'imaging', label: 'Phim MRI & CT' },
    isFeatureEnabled('beds') && { key: 'beds', label: 'Giường bệnh' },
    can(role, 'transfersRead') && { key: 'transfers', label: 'Chuyển viện' },
  ].filter(Boolean);
  const allowedTabKeySet = new Set(emrTabs.map((t) => t.key));
  const allowedTabKeys = emrTabs.map((t) => t.key).join(',');
  useEffect(() => {
    // mở bằng đường dẫn tới tab vai trò không được dùng → chuyển về tab đầu tiên được phép
    if (localUser && allowedTabKeys && !allowedTabKeys.split(',').includes(activeTab)) setActiveTab(allowedTabKeys.split(',')[0]);
  }, [localUser, allowedTabKeys, activeTab]);

  const tabMeta = EMR_TAB_META[activeTab] || EMR_TAB_META.records;
  const statRecords = records.length ? records : bannerRecords;
  const inpatientCount = statRecords.filter((r) => r.admissionType === 'Nội trú').length;
  const unsignedCount = statRecords.filter((r) => r.signStatus === 'Chưa duyệt').length;

  if (isPlatformAdmin(localUser)) {
    return (
      <ResponsiveLayout navigation={navigation} activeRoute="EMRDashboard">
        <View style={{ padding: 24 }}>
          <Text style={{ fontSize: 15, color: '#334155' }}>{PLATFORM_ADMIN_NOTICE}</Text>
        </View>
      </ResponsiveLayout>
    );
  }

  return (
    <ResponsiveLayout navigation={navigation} activeRoute={activeTab ? `EMRDashboard_${activeTab}` : 'EMRDashboard'}>
      <SafeAreaView style={styles.container}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.emrPage}>
          <StaffBanner
            compact
            image={RECEPTION_IMAGES[tabMeta.image]}
            tone={tabMeta.tone}
            eyebrow="Bệnh án điện tử"
            title={tabMeta.title}
            subtitle={tabMeta.subtitle}
            right={(
              <BannerStats items={[
                { icon: TabRecords, value: statRecords.length, label: 'Hồ sơ' },
                { icon: TabBeds, value: inpatientCount, label: 'Nội trú' },
                { icon: TabUnsigned, value: unsignedCount, label: 'Chưa ký duyệt' },
              ]} />
            )}
          />
          <PillTabs
            tabs={emrTabs.map((t) => ({ ...t, icon: EMR_TAB_META[t.key]?.icon }))}
            value={activeTab}
            onChange={setActiveTab}
          />

          {/* Main Content */}
          <View style={styles.mainContent}>
            {(selectedRecord && localUser?.role !== 'nurse') || (nurseSelectedPatient && localUser?.role === 'nurse') ? (
              <View style={styles.contextBar}>
                <View style={styles.contextInner}>
                  <Text style={styles.contextText} numberOfLines={1}>
                    {localUser?.role === 'nurse' ? 'Bệnh nhân: ' : 'Đang xem bệnh án: '}
                    <Text style={styles.contextName}>{localUser?.role === 'nurse' ? nurseSelectedPatient.patientName : selectedRecord.patientName}</Text>
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    onPress={() => (localUser?.role === 'nurse' ? setNurseSelectedPatient(null) : setSelectedRecord(null))}
                  >
                    <Text style={styles.contextAction}>{localUser?.role === 'nurse' ? 'Quay lại danh sách' : 'Bỏ chọn'}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}

            {loading ? (
              <View style={styles.loadingContainer}>
                <ActivityIndicator size="large" color={Colors.brandGreen} />
                <Text style={styles.loadingText}>Đang tải dữ liệu...</Text>
              </View>
            ) : (
              <View style={styles.scrollContainer}>
                {activeTab === 'nurseQueue' && (
                  <NurseQueueTab navigation={navigation} />
                )}
                {activeTab === 'records' && (
                  <RecordsTab
                    records={filteredRecords}
                    searchQuery={searchQuery}
                    onSearch={setSearchQuery}
                    onNewRecord={() => {
                      setModalType('newRecord');
                      setIsModalVisible(true);
                    }}
                    onOpenMedicalRecordForm={() => {
                      navigation.navigate('MedicalRecordForm', {
                        patientId: selectedRecord?.patientId || undefined,
                      });
                    }}
                    onViewRecord={(record) => {
                      setSelectedRecord(record);
                      fetchRecordDetails(record._id, record.patientId);
                      if (localUser?.role === 'nurse') {
                        navigation.navigate('NursePatientDetail', {
                          patient: record,
                          recordId: record._id,
                        });
                      } else {
                        setDetailRecord(record);
                      }
                    }}
                    onRefresh={fetchRecords}
                    onSign={handleSignRecord}
                    onAddendum={handleOpenAddendum}
                    canCreate={can(localUser?.role, 'emrCreate')}
                    canSign={can(localUser?.role, 'emrSign')}
                    canAddendum={can(localUser?.role, 'emrAddendum')}
                  />
                )}

                {activeTab === 'care' && (
                  <CareTab
                    careSheets={careSheets}
                    selectedRecord={selectedRecord}
                    canCreate={can(localUser?.role, 'careCreate')}
                    onNewCare={() => {
                      if (!selectedRecord) {
                        Alert.alert('Chưa chọn bệnh án', 'Chọn một hồ sơ ở tab "Hồ sơ bệnh án" trước khi tạo phiếu chăm sóc.');
                        return;
                      }
                      setModalType('newCareSheet');
                      setIsModalVisible(true);
                    }}
                  />
                )}

                {activeTab === 'consult' && (
                  <ConsultationTab
                    currentUser={localUser}
                    canApproveTumorBoard={localUser?.role === 'department_head'}
                    consultations={consultations}
                    selectedRecord={selectedRecord}
                    onNewConsult={() => {
                      if (!selectedRecord) {
                        Alert.alert('Chưa chọn bệnh án', 'Chọn một hồ sơ ở tab "Hồ sơ bệnh án" trước khi tạo hội chẩn.');
                        return;
                      }
                      setModalType('newConsultation');
                      setIsModalVisible(true);
                    }}
                  />
                )}

                {activeTab === 'consent' && (
                  <ConsentTab
                    consents={consents}
                    selectedRecord={selectedRecord}
                    canSignAsDoctor={['doctor', 'department_head'].includes(localUser?.role)}
                    onSignConsent={handleSignConsent}
                    onNewConsent={() => {
                      if (!selectedRecord) {
                        Alert.alert('Chưa chọn bệnh án', 'Chọn một hồ sơ ở tab "Hồ sơ bệnh án" trước khi tạo giấy cam đoan.');
                        return;
                      }
                      setModalType('newConsent');
                      setIsModalVisible(true);
                    }}
                  />
                )}

                {activeTab === 'versions' && (
                  <VersionTab
                    versions={versions}
                    selectedRecord={selectedRecord}
                  />
                )}

                {activeTab === 'prescriptions' && (
                  <PrescriptionTab
                    prescriptions={prescriptions}
                    availableDrugs={availableDrugs}
                    selectedRecord={selectedRecord}
                    onNewPrescription={() => {
                      if (!selectedRecord) {
                        Alert.alert('Chưa chọn bệnh án', 'Chọn một hồ sơ ở tab "Hồ sơ bệnh án" trước khi kê đơn.');
                        return;
                      }
                      setModalType('newPrescription');
                      setIsModalVisible(true);
                    }}
                  />
                )}

                {activeTab === 'imaging' && (
                  <ImagingTab
                    imagingResults={imagingResults}
                    selectedRecord={selectedRecord}
                    navigation={navigation}
                  />
                )}

                {activeTab === 'beds' && isFeatureEnabled('beds') && (
                  <HospitalBedManagementView currentUser={localUser} />
                )}

                {activeTab === 'transfers' && (
                  <InterHospitalTransferView currentUser={localUser} />
                )}
              </View>
            )}
          </View>
        </ScrollView>

        <EMRModal
          isVisible={isModalVisible}
          type={modalType}
          onClose={() => setIsModalVisible(false)}
          onCreateRecord={handleCreateRecord}
          onCreateCareSheet={handleCreateCareSheet}
          onCreateConsultation={handleCreateConsultation}
          onCreateConsent={handleCreateConsent}
          onCreatePrescription={handleCreatePrescription}
          availableDrugs={availableDrugs}
        />

        {/* Modal Lập phụ lục bệnh án theo TT 13/2025/TT-BYT */}
        <Modal visible={addendumModal} transparent animationType="slide" onRequestClose={() => setAddendumModal(false)}>
          <View style={styles.modalOverlay}>
            <View style={[styles.modalBox, { maxWidth: 500, backgroundColor: '#fff', borderRadius: 16, padding: 20 }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <Text style={{ fontSize: 16, fontWeight: 'bold', color: Colors.brandNavy }}>Lập phụ lục bệnh án (TT 13/2025)</Text>
                <TouchableOpacity onPress={() => setAddendumModal(false)}>
                  <Text style={{ fontSize: 18, color: '#64748B', fontWeight: 'bold' }}>Đóng</Text>
                </TouchableOpacity>
              </View>
              <Text style={{ fontSize: 12, color: '#64748B', marginBottom: 10 }}>
                Bệnh nhân: <Text style={{ fontWeight: 'bold', color: Colors.brandNavy }}>{addendumRecord?.patientName}</Text> • Mã BA: {addendumRecord?.patientId}
              </Text>
              <Text style={{ fontSize: 12, color: Colors.brandGreen, backgroundColor: Colors.brandGreenSoft, padding: 8, borderRadius: 8, marginBottom: 12 }}>
                Theo quy định Thông tư 13/2025/TT-BYT, hồ sơ bệnh án đã khóa không được sửa đổi trực tiếp mà phải ghi nhận bổ sung qua phụ lục (Addendum) có chữ ký bác sĩ.
              </Text>

              <Text style={{ fontSize: 12, fontWeight: 'bold', color: '#334155', marginBottom: 4 }}>Tiêu đề phụ lục *</Text>
              <TextInput
                style={styles.textInput}
                placeholder="VD: Bổ sung diễn tiến lâm sàng sau phẫu thuật..."
                value={addendumTitle}
                onChangeText={setAddendumTitle}
              />

              <Text style={{ fontSize: 12, fontWeight: 'bold', color: '#334155', marginBottom: 4, marginTop: 8 }}>Lý do lập phụ lục</Text>
              <TextInput
                style={styles.textInput}
                placeholder="VD: Cập nhật kết quả giải phẫu bệnh mới nhận từ phòng xét nghiệm..."
                value={addendumReason}
                onChangeText={setAddendumReason}
              />

              <Text style={{ fontSize: 12, fontWeight: 'bold', color: '#334155', marginBottom: 4, marginTop: 8 }}>Nội dung bổ sung *</Text>
              <TextInput
                style={[styles.textInput, { minHeight: 80, textAlignVertical: 'top' }]}
                placeholder="Nhập chi tiết diễn biến, y lệnh bổ sung hoặc kết quả cận lâm sàng..."
                value={addendumContent}
                onChangeText={setAddendumContent}
                multiline
                numberOfLines={3}
              />

              <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
                <TouchableOpacity
                  style={{ flex: 1, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', backgroundColor: '#F1F5F9' }}
                  onPress={() => setAddendumModal(false)}
                >
                  <Text style={{ fontSize: 13, fontWeight: '600', color: '#475569' }}>Hủy</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={{ flex: 2, paddingVertical: 10, borderRadius: 8, alignItems: 'center', backgroundColor: Colors.brandGreen, opacity: submittingAddendum ? 0.6 : 1 }}
                  onPress={handleCreateAddendum}
                  disabled={submittingAddendum}
                >
                  <Text style={{ fontSize: 13, fontWeight: 'bold', color: '#fff' }}>
                    {submittingAddendum ? 'Đang lưu phụ lục...' : 'Lưu phụ lục bệnh án'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* Modal Chi tiết Hồ sơ bệnh án */}
        <Modal
          visible={Boolean(detailRecord)}
          transparent
          animationType="fade"
          onRequestClose={() => setDetailRecord(null)}
        >
          <View style={styles.modalOverlay}>
            <View style={[styles.modalBox, { maxWidth: 680, width: '95%', maxHeight: '88%', backgroundColor: '#FFFFFF', borderRadius: 16, overflow: 'hidden', padding: 0 }]}>
              {detailRecord && (() => {
                const markers = detailRecord.molecularMarkers || {};
                const markerList = [
                  markers.idhStatus && `IDH: ${markers.idhStatus}`,
                  markers.mgmtMethylation && `MGMT: ${markers.mgmtMethylation}`,
                  markers.codeletion1p19q && `1p/19q: ${markers.codeletion1p19q}`,
                  markers.tertPromoter && `TERT: ${markers.tertPromoter}`,
                  markers.atrxStatus && `ATRX: ${markers.atrxStatus}`,
                  markers.egfrAmplification && `EGFR: ${markers.egfrAmplification}`,
                  markers.h3k27mStatus && `H3K27M: ${markers.h3k27mStatus}`,
                  markers.brafMutation && `BRAF: ${markers.brafMutation}`,
                ].filter(Boolean);
                const sig = detailRecord.digitalSignatureMetadata || {};
                const addendums = Array.isArray(detailRecord.addendums) ? detailRecord.addendums : [];
                const goToTab = (tabKey) => {
                  setDetailRecord(null);
                  setActiveTab(tabKey);
                };
                return (
                  <>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: '#E2E8F0', backgroundColor: '#F8FAFC' }}>
                      <View style={{ flex: 1, marginRight: 12 }}>
                        <Text style={{ fontSize: 17, fontWeight: '800', color: Colors.brandNavy }}>
                          {detailRecord.patientName}
                        </Text>
                        <Text style={{ fontSize: 12.5, color: '#64748B', marginTop: 2 }}>
                          Mã BN: {detailRecord.patientId || '—'} • {detailRecord.gender || 'Chưa rõ giới tính'} • {detailRecord.age != null ? `${detailRecord.age} tuổi` : 'Chưa rõ tuổi'} • Phiên bản v{detailRecord.currentVersion || 1}
                        </Text>
                      </View>
                      <TouchableOpacity onPress={() => setDetailRecord(null)} style={{ padding: 6 }}>
                        <X size={20} color="#64748B" />
                      </TouchableOpacity>
                    </View>

                    <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 20, gap: 14 }}>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                        <StatusBadge status={detailRecord.status} />
                        <SignBadge signStatus={detailRecord.signStatus} />
                        <View style={{ backgroundColor: '#F1F5F9', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 }}>
                          <Text style={{ fontSize: 12, fontWeight: '600', color: '#334155' }}>
                            {detailRecord.admissionType || 'Ngoại trú'} • {detailRecord.department || 'Khoa Ung Thư Não'}
                          </Text>
                        </View>
                      </View>

                      <View style={{ backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, padding: 12, gap: 6 }}>
                        <Text style={{ fontSize: 12.5, color: '#475569' }}>
                          <Text style={{ fontWeight: '700', color: '#0F172A' }}>Bác sĩ phụ trách: </Text>
                          {detailRecord.doctorInCharge || 'Chưa phân công'}
                        </Text>
                        <Text style={{ fontSize: 12.5, color: '#475569' }}>
                          <Text style={{ fontWeight: '700', color: '#0F172A' }}>Dị ứng: </Text>
                          {Array.isArray(detailRecord.allergies) && detailRecord.allergies.length > 0 ? detailRecord.allergies.join(', ') : 'Chưa ghi nhận'}
                        </Text>
                        {(detailRecord.tumorType || detailRecord.whoGrade) ? (
                          <Text style={{ fontSize: 12.5, color: '#475569' }}>
                            <Text style={{ fontWeight: '700', color: '#0F172A' }}>Phân loại u / WHO CNS5: </Text>
                            {[detailRecord.tumorType, detailRecord.whoGrade].filter(Boolean).join(' • ')}
                          </Text>
                        ) : null}
                        {markerList.length > 0 ? (
                          <Text style={{ fontSize: 12.5, color: '#475569' }}>
                            <Text style={{ fontWeight: '700', color: '#0F172A' }}>Dấu ấn phân tử: </Text>
                            {markerList.join(' | ')}
                          </Text>
                        ) : null}
                      </View>

                      <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, padding: 14, gap: 10 }}>
                        <View>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B', textTransform: 'uppercase', marginBottom: 4 }}>Chẩn đoán lâm sàng</Text>
                          <Text style={{ fontSize: 14, color: '#0F172A', lineHeight: 20 }}>
                            {detailRecord.diagnosis || 'Chưa ghi nhận chẩn đoán.'}
                          </Text>
                        </View>
                        <View style={{ height: 1, backgroundColor: '#F1F5F9' }} />
                        <View>
                          <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B', textTransform: 'uppercase', marginBottom: 4 }}>Kế hoạch điều trị</Text>
                          <Text style={{ fontSize: 14, color: '#0F172A', lineHeight: 20 }}>
                            {detailRecord.treatmentPlan || 'Chưa có kế hoạch điều trị.'}
                          </Text>
                        </View>
                      </View>

                      {addendums.length > 0 && (
                        <View style={{ borderWidth: 1, borderColor: '#FDE68A', backgroundColor: '#FFFBEB', borderRadius: 10, padding: 12, gap: 8 }}>
                          <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#92400E' }}>
                            Phụ lục bệnh án đã bổ sung ({addendums.length})
                          </Text>
                          {addendums.map((ad, idx) => (
                            <View key={ad._id || idx} style={{ borderTopWidth: idx > 0 ? 1 : 0, borderTopColor: '#FDE68A', paddingTop: idx > 0 ? 8 : 0 }}>
                              <Text style={{ fontSize: 13, color: '#1E293B', fontWeight: '600' }}>{ad.content}</Text>
                              <Text style={{ fontSize: 11.5, color: '#78350F', marginTop: 2 }}>
                                Lý do: {ad.reason || '—'} • BS: {ad.author || '—'}
                              </Text>
                            </View>
                          ))}
                        </View>
                      )}

                      {detailRecord.signStatus === 'Đã ký số' && sig.signedBy ? (
                        <View style={{ backgroundColor: '#F0FDF4', borderWidth: 1, borderColor: '#BBF7D0', borderRadius: 10, padding: 10 }}>
                          <Text style={{ fontSize: 12, color: '#166534', fontWeight: '700' }}>
                            ✓ Đã ký khóa bởi {sig.signedBy}
                            {sig.signedAt ? ` (${new Date(sig.signedAt).toLocaleString('vi-VN')})` : ''}
                          </Text>
                          {sig.signedHash ? (
                            <Text style={{ fontSize: 11, color: '#15803D', marginTop: 2 }} numberOfLines={1}>
                              SHA-256: {sig.signedHash}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}

                      <View>
                        <Text style={{ fontSize: 12, fontWeight: '700', color: '#64748B', marginBottom: 8 }}>
                          Chuyển nhanh dữ liệu liên quan của hồ sơ này:
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                          {allowedTabKeySet.has('imaging') && (
                            <TouchableOpacity
                              style={{ backgroundColor: '#EEF2FF', borderWidth: 1, borderColor: '#C7D2FE', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              onPress={() => goToTab('imaging')}
                            >
                              <Text style={{ color: '#3730A3', fontSize: 12.5, fontWeight: '700' }}>Phim MRI & CT</Text>
                            </TouchableOpacity>
                          )}
                          {allowedTabKeySet.has('care') && (
                            <TouchableOpacity
                              style={{ backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              onPress={() => goToTab('care')}
                            >
                              <Text style={{ color: '#334155', fontSize: 12.5, fontWeight: '700' }}>Phiếu chăm sóc ({careSheets.length})</Text>
                            </TouchableOpacity>
                          )}
                          {allowedTabKeySet.has('consult') && (
                            <TouchableOpacity
                              style={{ backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              onPress={() => goToTab('consult')}
                            >
                              <Text style={{ color: '#334155', fontSize: 12.5, fontWeight: '700' }}>Hội chẩn ({consultations.length})</Text>
                            </TouchableOpacity>
                          )}
                          {allowedTabKeySet.has('prescriptions') && (
                            <TouchableOpacity
                              style={{ backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              onPress={() => goToTab('prescriptions')}
                            >
                              <Text style={{ color: '#334155', fontSize: 12.5, fontWeight: '700' }}>Đơn thuốc ({prescriptions.length})</Text>
                            </TouchableOpacity>
                          )}
                          {allowedTabKeySet.has('versions') && (
                            <TouchableOpacity
                              style={{ backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#CBD5E1', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              onPress={() => goToTab('versions')}
                            >
                              <Text style={{ color: '#334155', fontSize: 12.5, fontWeight: '700' }}>Lịch sử ({versions.length})</Text>
                            </TouchableOpacity>
                          )}
                          {detailRecord.userId && (
                            <TouchableOpacity
                              style={{ backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              onPress={() => {
                                const targetUid = typeof detailRecord.userId === 'object' ? detailRecord.userId._id : detailRecord.userId;
                                setDetailRecord(null);
                                navigation.navigate('PatientDetail', { patientId: targetUid });
                              }}
                            >
                              <Text style={{ color: '#065F46', fontSize: 12.5, fontWeight: '700' }}>Mở trang Bệnh nhân</Text>
                            </TouchableOpacity>
                          )}
                          {can(localUser?.role, 'emrCreate') && (
                            <TouchableOpacity
                              style={{ backgroundColor: '#F0FDFA', borderWidth: 1, borderColor: '#99F6E4', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}
                              onPress={() => {
                                const pid = detailRecord.patientId;
                                setDetailRecord(null);
                                navigation.navigate('MedicalRecordForm', { patientId: pid });
                              }}
                            >
                              <Text style={{ color: '#0F766E', fontSize: 12.5, fontWeight: '700' }}>Biểu mẫu Bệnh án U Não</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      </View>
                    </ScrollView>

                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingHorizontal: 20, paddingVertical: 14, borderTopWidth: 1, borderTopColor: '#E2E8F0', backgroundColor: '#F8FAFC' }}>
                      {detailRecord.signStatus !== 'Đã ký số' && can(localUser?.role, 'emrSign') && (
                        <TouchableOpacity
                          style={{ backgroundColor: Colors.brandGreen, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8 }}
                          onPress={() => {
                            const r = detailRecord;
                            setDetailRecord(null);
                            handleSignRecord(r);
                          }}
                        >
                          <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '700' }}>Ký số bệnh án</Text>
                        </TouchableOpacity>
                      )}
                      {can(localUser?.role, 'emrAddendum') && (
                        <TouchableOpacity
                          style={{ backgroundColor: '#EFF6FF', borderWidth: 1, borderColor: '#BFDBFE', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8 }}
                          onPress={() => {
                            const r = detailRecord;
                            setDetailRecord(null);
                            handleOpenAddendum(r);
                          }}
                        >
                          <Text style={{ color: '#1D4ED8', fontSize: 13, fontWeight: '700' }}>Lập phụ lục</Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity
                        style={{ backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#CBD5E1', paddingHorizontal: 16, paddingVertical: 9, borderRadius: 8 }}
                        onPress={() => setDetailRecord(null)}
                      >
                        <Text style={{ color: '#334155', fontSize: 13, fontWeight: '700' }}>Đóng</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                );
              })()}
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </ResponsiveLayout>
  );
};

// Tab Components
const NurseQueueTab = ({ navigation }) => {
  const [visits, setVisits] = useState([]);
  const [loading, setLoading] = useState(false);
  
  // Vitals form state
  const [selectedVisit, setSelectedVisit] = useState(null);
  const [vitalsModal, setVitalsModal] = useState(false);
  const [pulse, setPulse] = useState('');
  const [systolic, setSystolic] = useState('');
  const [diastolic, setDiastolic] = useState('');
  const [spo2, setSpo2] = useState('');
  const [temperature, setTemperature] = useState('');
  const [respiratoryRate, setRespiratoryRate] = useState('');
  const [updating, setUpdating] = useState(false);

  const pulseValue = pulse.trim() ? Number(pulse) : null;
  const systolicValue = systolic.trim() ? Number(systolic) : null;
  const diastolicValue = diastolic.trim() ? Number(diastolic) : null;
  const spo2Value = spo2.trim() ? Number(spo2) : null;
  const temperatureValue = temperature.trim() ? Number(temperature) : null;
  const respiratoryRateValue = respiratoryRate.trim() ? Number(respiratoryRate) : null;
  const vitalAlerts = [];

  if (pulseValue !== null && Number.isFinite(pulseValue) && (pulseValue < 60 || pulseValue > 100)) {
    vitalAlerts.push({ key: 'pulse', message: 'Mạch bất thường (ngưỡng tham khảo: 60–100 lần/phút).' });
  }
  if (systolicValue !== null && Number.isFinite(systolicValue) && (systolicValue < 90 || systolicValue > 140)) {
    vitalAlerts.push({ key: 'systolic', message: 'Huyết áp tâm thu bất thường (ngưỡng tham khảo: 90–140 mmHg).' });
  }
  if (diastolicValue !== null && Number.isFinite(diastolicValue) && (diastolicValue < 60 || diastolicValue > 90)) {
    vitalAlerts.push({ key: 'diastolic', message: 'Huyết áp tâm trương bất thường (ngưỡng tham khảo: 60–90 mmHg).' });
  }
  if (temperatureValue !== null && Number.isFinite(temperatureValue) && (temperatureValue < 36.0 || temperatureValue > 37.5)) {
    vitalAlerts.push({ key: 'temperature', message: 'Thân nhiệt bất thường (ngưỡng an toàn: 36.0–37.5°C).' });
  }
  if (spo2Value !== null && Number.isFinite(spo2Value) && (spo2Value < 95 || spo2Value > 100)) {
    vitalAlerts.push({ key: 'spo2', message: 'SpO₂ bất thường (ngưỡng tham khảo: 95–100%).' });
  }
  if (respiratoryRateValue !== null && Number.isFinite(respiratoryRateValue) && (respiratoryRateValue < 12 || respiratoryRateValue > 20)) {
    vitalAlerts.push({ key: 'respiratoryRate', message: 'Nhịp thở bất thường (ngưỡng tham khảo: 12–20 lần/phút).' });
  }

  const hasVitalAlert = (key) => vitalAlerts.some((item) => item.key === key);

  const fetchQueue = async () => {
    setLoading(true);
    try {
      const res = await get('/api/v1/visits/my-queue');
      setVisits(res.visits || []);
    } catch (err) {
      console.error('Error fetching nurse queue:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchQueue();
  }, []);

  const openVitalsModal = (visit) => {
    setSelectedVisit(visit);
    setPulse(visit.vitals?.pulse?.toString() || '');
    const [savedSystolic = '', savedDiastolic = ''] = String(visit.vitals?.bloodPressure || '').split('/');
    setSystolic(savedSystolic.trim());
    setDiastolic(savedDiastolic.trim());
    setSpo2(visit.vitals?.spo2?.toString() || '');
    setTemperature(visit.vitals?.temperature?.toString() || '');
    setRespiratoryRate(visit.vitals?.respiratoryRate?.toString() || '');
    setVitalsModal(true);
  };

  const handleSaveVitals = async () => {
    if (!pulse.trim() || !systolic.trim() || !diastolic.trim() || !spo2.trim() || !temperature.trim() || !respiratoryRate.trim()) {
      Alert.alert("Thông báo", "Vui lòng điền đủ mạch, huyết áp tâm thu/tâm trương, thân nhiệt, SpO₂ và nhịp thở.");
      return;
    }

    const requiredValues = [pulseValue, systolicValue, diastolicValue, spo2Value, temperatureValue, respiratoryRateValue];
    if (requiredValues.some((value) => value === null || !Number.isFinite(value) || value <= 0)) {
      Alert.alert("Thông báo", "Các chỉ số sinh hiệu phải là số lớn hơn 0.");
      return;
    }

    setUpdating(true);
    try {
      const res = await put(`/api/v1/visits/${selectedVisit._id}/vitals`, {
        vitals: {
          pulse: pulseValue,
          bloodPressure: `${systolicValue}/${diastolicValue}`,
          spo2: spo2Value,
          temperature: temperatureValue,
          respiratoryRate: respiratoryRateValue,
        }
      });
      const actualStatus = res?.visit?.status || selectedVisit.status;
      Alert.alert(
        vitalAlerts.length ? "Đã lưu sinh hiệu có cảnh báo" : "Thành công",
        vitalAlerts.length
          ? `Đã lưu sinh hiệu. Báo bác sĩ phụ trách để đánh giá:\n${vitalAlerts.map((item) => `• ${item.message}`).join('\n')}`
          : actualStatus === 'đang khám'
            ? "Đã cập nhật sinh hiệu. Lượt khám chuyển sang Đang khám."
            : `Đã cập nhật sinh hiệu (trạng thái hiện tại: ${actualStatus}).`
      );
      setVitalsModal(false);
      fetchQueue();
    } catch (err) {
      Alert.alert("Lỗi", err.message || "Không thể cập nhật sinh hiệu.");
    } finally {
      setUpdating(false);
    }
  };

  const TERMINAL_NURSE_STATUSES = ['hoàn tất', 'đã đóng', 'đã hủy', 'no_show'];
  const activeVisits = visits.filter((v) => !TERMINAL_NURSE_STATUSES.includes(v.status));

  return (
    <View style={styles.tabContainer}>
      <View style={styles.tabHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Stethoscope size={22} color={Colors.brandGreen} />
          <Text style={styles.tabTitle}>Hàng đợi đo sinh hiệu</Text>
        </View>
        <TouchableOpacity style={styles.refreshButton} onPress={fetchQueue}>
          <RefreshCw size={14} color="#64748B" />
        </TouchableOpacity>
      </View>

      {loading ? (
        <ActivityIndicator size="large" color={Colors.brandGreen} style={{ marginTop: 40 }} />
      ) : (
        <View style={{ gap: 12 }}>
          {activeVisits.length === 0 ? (
            <View style={styles.emptyState}>
              <Stethoscope size={36} color={Colors.secondary} style={{ marginBottom: 8 }} />
              <Text style={styles.emptyText}>Không có ca khám nào đang chờ đo sinh hiệu.</Text>
            </View>
          ) : (
            activeVisits.map(v => {
              const isWaitingVitals = v.status === 'đang chờ';
              return (
              <View key={v._id} style={[styles.card, { padding: 20, marginBottom: 12 }]}>
                <View style={styles.cardHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.patientName}>
                      {v.patientId?.profile?.name || v.patientId?.profile?.fullName || v.patientId?.email || 'Bệnh nhân'}
                    </Text>
                    <Text style={styles.patientInfo}>
                      Mã y tế: {v.patientId?.profile?.medicalId || 'N/A'} • Lý do: {v.reason}
                    </Text>
                  </View>
                  <View style={[styles.statusBadge, { backgroundColor: isWaitingVitals ? '#FEF3C7' : '#DBEAFE' }]}>
                    <Text style={[styles.statusBadgeText, { color: isWaitingVitals ? '#D97706' : '#1D4ED8' }]}>
                      {isWaitingVitals ? 'CHỜ ĐO SINH HIỆU' : String(v.status || 'ĐANG XỬ LÝ').toUpperCase()}
                    </Text>
                  </View>
                </View>
                <View style={{ marginTop: 8, gap: 4 }}>
                  <Text style={{ fontSize: 13, color: '#475569' }}><Text style={{ fontWeight: 'bold' }}>Bác sĩ chỉ định:</Text> {v.doctorId?.profile?.name || v.doctorId?.profile?.fullName || v.doctorId?.email || 'Đang phân công'}</Text>
                  <Text style={{ fontSize: 12, color: Colors.secondary }}>Tiếp nhận lúc: {new Date(v.createdAt).toLocaleString('vi-VN')}</Text>
                </View>
                <TouchableOpacity 
                  style={[styles.primaryButton, { marginTop: 12, paddingVertical: 10, maxWidth: 160 }]} 
                  onPress={() => openVitalsModal(v)}
                >
                  <Text style={styles.primaryButtonText}>{isWaitingVitals ? 'Nhập sinh hiệu' : 'Cập nhật sinh hiệu'}</Text>
                </TouchableOpacity>
              </View>
              );
            })
          )}
        </View>
      )}

      {/* Vitals Modal */}
      <Modal visible={vitalsModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={[styles.modalContainer, { padding: 20 }]}>
            <Text style={styles.modalTitle}>Nhập sinh hiệu cho bệnh nhân</Text>
            <Text style={{ fontSize: 14, color: '#64748B', marginBottom: 16 }}>
              Bệnh nhân: {selectedVisit?.patientId?.profile?.name || selectedVisit?.patientId?.profile?.fullName || selectedVisit?.patientId?.email}
            </Text>

            <View style={{ gap: 12 }}>
              {vitalAlerts.length > 0 && (
                <View style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FEF2F2', gap: 5 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <AlertTriangle size={16} color="#B91C1C" />
                    <Text style={{ color: '#B91C1C', fontSize: 13, fontWeight: '700' }}>CẢNH BÁO SINH HIỆU</Text>
                  </View>
                  {vitalAlerts.map((item) => (
                    <Text key={item.key} style={{ color: '#991B1B', fontSize: 12 }}>{item.message}</Text>
                  ))}
                </View>
              )}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Tâm thu (mmHg) *</Text>
                  <TextInput
                    style={[styles.textInput, hasVitalAlert('systolic') && { borderColor: '#DC2626', backgroundColor: '#FEF2F2' }]}
                    placeholder="Ví dụ: 120"
                    keyboardType="numeric"
                    value={systolic}
                    onChangeText={setSystolic}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>Tâm trương (mmHg) *</Text>
                  <TextInput
                    style={[styles.textInput, hasVitalAlert('diastolic') && { borderColor: '#DC2626', backgroundColor: '#FEF2F2' }]}
                    placeholder="Ví dụ: 80"
                    keyboardType="numeric"
                    value={diastolic}
                    onChangeText={setDiastolic}
                  />
                </View>
              </View>
              <View>
                <Text style={styles.fieldLabel}>Mạch (lần/phút) *</Text>
                <TextInput 
                  style={[styles.textInput, hasVitalAlert('pulse') && { borderColor: '#DC2626', backgroundColor: '#FEF2F2' }]} 
                  placeholder="Ví dụ: 80" 
                  keyboardType="numeric"
                  value={pulse}
                  onChangeText={setPulse}
                />
              </View>
              <View>
                <Text style={styles.fieldLabel}>SpO2 (%) *</Text>
                <TextInput 
                  style={[styles.textInput, hasVitalAlert('spo2') && { borderColor: '#DC2626', backgroundColor: '#FEF2F2' }]} 
                  placeholder="Ví dụ: 98" 
                  keyboardType="numeric"
                  value={spo2}
                  onChangeText={setSpo2}
                />
              </View>
              <View>
                <Text style={styles.fieldLabel}>Nhiệt độ (°C) *</Text>
                <TextInput 
                  style={[styles.textInput, hasVitalAlert('temperature') && { borderColor: '#DC2626', backgroundColor: '#FEF2F2' }]} 
                  placeholder="Ví dụ: 37" 
                  keyboardType="numeric"
                  value={temperature}
                  onChangeText={setTemperature}
                />
              </View>
              <View>
                <Text style={styles.fieldLabel}>Nhịp thở (lần/phút) *</Text>
                <TextInput 
                  style={[styles.textInput, hasVitalAlert('respiratoryRate') && { borderColor: '#DC2626', backgroundColor: '#FEF2F2' }]} 
                  placeholder="Ví dụ: 18" 
                  keyboardType="numeric"
                  value={respiratoryRate}
                  onChangeText={setRespiratoryRate}
                />
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 24 }}>
              <TouchableOpacity 
                style={styles.cancelButton} 
                onPress={() => setVitalsModal(false)}
              >
                <Text style={styles.cancelButtonText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity 
                style={styles.primaryButton} 
                onPress={handleSaveVitals}
                disabled={updating}
              >
                {updating ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.primaryButtonText}>Lưu & hoàn thành</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// NURSE PATIENT DETAIL TAB
// Shows patient info + 3 clinical forms: Mẫu khám bệnh, Phiếu chỉ định, Phiếu thu viện phí
// ─────────────────────────────────────────────────────────────────────────────
const NursePatientDetailTab = ({ patient, localUser, onBack }) => {
  const [activeForm, setActiveForm] = useState('info'); // 'info' | 'exam' | 'order' | 'fee'
  const [submitting, setSubmitting] = useState(false);
  const [invoiceCreated, setInvoiceCreated] = useState(false);

  // ── Mẫu khám bệnh (Clinical Exam Form) ──
  const [examDiagnosis, setExamDiagnosis] = useState('');
  const [examRequest, setExamRequest] = useState('');
  const [examPulse, setExamPulse] = useState('');
  const [examBP, setExamBP] = useState('');
  const [examHeight, setExamHeight] = useState('');
  const [examWeight, setExamWeight] = useState('');
  const [examBreath, setExamBreath] = useState('');
  const [examTemp, setExamTemp] = useState('');
  const [examSpo2, setExamSpo2] = useState('');

  // ── Phiếu chỉ định dịch vụ (Service Order) ──
  const [orderServices, setOrderServices] = useState([]);
  const [orderNewService, setOrderNewService] = useState('');
  const [orderPriority, setOrderPriority] = useState('Thường');
  const [orderDiagnosis, setOrderDiagnosis] = useState('');

  // ── Phiếu thu viện phí (Fee Items do máy chủ tính từ phiếu chỉ định & bảng giá) ──
  const canCreatePendingInvoice = ['nurse', 'receptionist', 'hospital_admin'].includes(localUser?.role);
  const [feeItems, setFeeItems] = useState([]);
  const [feeNote, setFeeNote] = useState('');

  const patientName = patient?.patientName || patient?.profile?.name || 'Bệnh nhân';
  const patientId = patient?.patientId || patient?._id || '';
  const gender = patient?.gender || patient?.profile?.gender || '';
  const age = patient?.age || '';
  const department = patient?.department || '';
  const doctor = patient?.doctorInCharge || '';

  const totalFee = feeItems.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0);

  const tabVitalEval = evaluateVitalSigns(
    {
      pulse: examPulse,
      bloodPressure: examBP,
      temperature: examTemp,
      spo2: examSpo2,
      respiratoryRate: examBreath
    },
    { age, gender }
  );

  const addOrderService = () => {
    const s = orderNewService.trim();
    if (!s) return;
    setOrderServices(prev => [...prev, s]);
    setOrderNewService('');
  };

  const removeOrderService = (idx) => {
    setOrderServices(prev => prev.filter((_, i) => i !== idx));
  };

  const handleConfirmFee = async () => {
    if (!canCreatePendingInvoice) {
      Alert.alert('Không có quyền', 'Chỉ điều dưỡng, lễ tân hoặc quản trị viện mới được lập phiếu thu chờ thanh toán.');
      return;
    }
    const vid = patient?.visitId?._id || patient?.visitId;
    if (!vid) {
      Alert.alert('Thiếu lượt khám', 'Phiếu thu phải gắn với một lượt khám. Vui lòng mở bệnh nhân từ Hàng chờ / Lượt khám hôm nay.');
      return;
    }
    setSubmitting(true);
    try {
      if (orderServices.length > 0) {
        const orderRes = await put(`/api/v1/visits/${vid}/service-order`, {
          services: orderServices,
          diagnosis: orderDiagnosis || examDiagnosis || 'Chỉ định dịch vụ',
          priority: orderPriority,
        });
        if (Array.isArray(orderRes?.feeItems)) {
          setFeeItems(orderRes.feeItems.map(i => ({ name: i.description, amount: String(i.amount) })));
        }
      }

      const res = await post('/api/v1/invoices/pending', {
        visitId: vid,
        notes: feeNote,
      });

      const inv = res?.invoice;
      if (Array.isArray(inv?.items)) {
        setFeeItems(inv.items.map(i => ({ name: i.description, amount: String(i.amount) })));
      }
      const serverTotal = inv?.totalAmount ?? 0;

      setInvoiceCreated(true);
      Alert.alert(
        'Xác nhận thành công',
        `Phiếu thu viện phí của ${patientName} đã được gửi sang hàng đợi Thu Ngân.\nTổng tiền (bảng giá bệnh viện): ${serverTotal.toLocaleString('vi-VN')} VNĐ`,
        [{ text: 'OK', onPress: () => onBack() }]
      );
    } catch (err) {
      Alert.alert('Lỗi', err?.message || 'Không thể tạo hóa đơn. Vui lòng thử lại.');
    } finally {
      setSubmitting(false);
    }
  };

  const formTabs = [
    { key: 'info',  label: 'Thông tin' },
    { key: 'exam',  label: 'Khám bệnh' },
    { key: 'order', label: 'Chỉ định' },
    { key: 'fee',   label: 'Viện phí' },
  ].filter(t => t.key !== 'fee' || canCreatePendingInvoice);

  return (
    <View style={{ minHeight: 400 }}>
      {/* Back button */}
      <TouchableOpacity
        onPress={onBack}
        style={{ flexDirection: 'row', alignItems: 'center', padding: 12, paddingBottom: 4 }}
      >
        <Text style={{ color: Colors.brandGreen, fontWeight: '600', fontSize: 15 }}>← Quay lại danh sách</Text>
      </TouchableOpacity>

      {/* Patient name header */}
      <View style={{ backgroundColor: Colors.brandGreen, padding: 16, marginHorizontal: 0, marginBottom: 0 }}>
        <Text style={{ color: '#fff', fontSize: 18, fontWeight: '700' }}>{patientName}</Text>
        <Text style={{ color: Colors.brandGreenSoft, fontSize: 13, marginTop: 2 }}>
          {gender}{age ? ` • ${age} tuổi` : ''}{department ? ` • ${department}` : ''}
        </Text>
        {doctor ? <Text style={{ color: Colors.brandGreenSoft, fontSize: 12, marginTop: 1 }}>BS: {doctor}</Text> : null}
      </View>

      {/* Form tab bar */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ backgroundColor: '#F1F5F9', flexGrow: 0 }}>
        <View style={{ flexDirection: 'row', padding: 6, gap: 6 }}>
          {formTabs.map(t => (
            <TouchableOpacity
              key={t.key}
              onPress={() => setActiveForm(t.key)}
              style={{
                paddingHorizontal: 14, paddingVertical: 8,
                borderRadius: 20,
                backgroundColor: activeForm === t.key ? Colors.brandGreen : '#fff',
                borderWidth: 1,
                borderColor: activeForm === t.key ? Colors.brandGreen : '#CBD5E1',
              }}
            >
              <Text style={{ color: activeForm === t.key ? '#fff' : '#475569', fontWeight: '600', fontSize: 13 }}>
                {t.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>

      <View style={{ backgroundColor: '#F8FAFC', padding: 16, paddingBottom: 40 }}>

        {/* ── INFO TAB ── */}
        {activeForm === 'info' && (
          <View style={{ gap: 12 }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: Colors.brandNavy, marginBottom: 4 }}>Thông tin bệnh nhân</Text>
            {[
              ['Họ và tên', patientName],
              ['Mã bệnh nhân', patientId],
              ['Giới tính', gender || 'N/A'],
              ['Tuổi', age ? `${age} tuổi` : 'N/A'],
              ['Khoa / Phòng', department || 'N/A'],
              ['Bác sĩ phụ trách', doctor || 'N/A'],
              ['Trạng thái', patient?.status || 'N/A'],
            ].map(([label, value]) => (
              <View key={label} style={{ flexDirection: 'row', borderBottomWidth: 1, borderColor: '#E2E8F0', paddingBottom: 8 }}>
                <Text style={{ width: 140, color: '#64748B', fontSize: 13 }}>{label}</Text>
                <Text style={{ flex: 1, color: Colors.brandNavy, fontSize: 13, fontWeight: '500' }}>{value}</Text>
              </View>
            ))}
            <View style={{ backgroundColor: Colors.brandGreenSoft, borderRadius: 10, padding: 14, marginTop: 8, borderWidth: 1, borderColor: '#A5F3FC' }}>
              <Text style={{ color: '#0E7490', fontWeight: '600', fontSize: 13 }}>Hướng dẫn quy trình</Text>
              <Text style={{ color: '#155E75', fontSize: 12, marginTop: 4, lineHeight: 18 }}>
                Điền đầy đủ 3 phiếu bên dưới theo trình tự:{'\n'}
                1. Mẫu khám bệnh – nhập sinh hiệu{'\n'}
                2. Phiếu chỉ định – thêm dịch vụ chỉ định{'\n'}
                3. Phiếu thu viện phí – xác nhận để gửi Thu Ngân
              </Text>
            </View>
          </View>
        )}

        {/* ── EXAM TAB (Mẫu khám bệnh) ── */}
        {activeForm === 'exam' && (
          <View style={{ gap: 14 }}>
            <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#E2E8F0' }}>
              <Text style={{ fontSize: 15, fontWeight: '700', color: Colors.brandNavy, marginBottom: 12 }}>
                PHIẾU THÔNG TIN KHÁM BỆNH
              </Text>
              <Text style={{ fontSize: 12, color: Colors.secondary, marginBottom: 16 }}>Patient Information Registration Form</Text>

              <Text style={{ fontWeight: '700', color: Colors.brandGreen, marginBottom: 8 }}>Sinh hiệu (Vital Signs)</Text>

              {tabVitalEval.isAbnormal && (
                <View style={{ backgroundColor: '#FEF2F2', borderRadius: 8, borderWidth: 1, borderColor: '#F87171', padding: 10, marginBottom: 12 }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#B91C1C' }}>⚠️ CẢNH BÁO: CHỈ SỐ VƯỢT NGƯỠNG AN TOÀN</Text>
                  {tabVitalEval.alerts.map((al, idx) => (
                    <Text key={idx} style={{ fontSize: 12, color: '#991B1B', marginTop: 2 }}>• {al.message}</Text>
                  ))}
                </View>
              )}

              {[
                { key: 'pulse', label: 'Mạch (lần/phút)', val: examPulse, setter: setExamPulse, kbType: 'numeric', ph: 'Ví dụ: 80', isAbnormal: tabVitalEval.flags.pulse, alert: tabVitalEval.alerts.find(a => a.key === 'pulse') },
                { key: 'bloodPressure', label: 'Huyết áp (mmHg)', val: examBP, setter: setExamBP, kbType: 'default', ph: 'Ví dụ: 120/80', isAbnormal: tabVitalEval.flags.bloodPressure, alert: tabVitalEval.alerts.find(a => a.key === 'systolic' || a.key === 'diastolic') },
                { key: 'height', label: 'Chiều cao (cm)', val: examHeight, setter: setExamHeight, kbType: 'numeric', ph: 'Ví dụ: 165', isAbnormal: false },
                { key: 'weight', label: 'Cân nặng (kg)', val: examWeight, setter: setExamWeight, kbType: 'numeric', ph: 'Ví dụ: 60', isAbnormal: false },
                { key: 'respiratoryRate', label: 'Nhịp thở (lần/phút)', val: examBreath, setter: setExamBreath, kbType: 'numeric', ph: 'Ví dụ: 18', isAbnormal: tabVitalEval.flags.respiratoryRate, alert: tabVitalEval.alerts.find(a => a.key === 'respiratoryRate') },
                { key: 'temperature', label: 'Nhiệt độ (°C)', val: examTemp, setter: setExamTemp, kbType: 'numeric', ph: 'Ví dụ: 37.0', isAbnormal: tabVitalEval.flags.temperature, alert: tabVitalEval.alerts.find(a => a.key === 'temperature') },
                { key: 'spo2', label: 'SpO2 (%)', val: examSpo2, setter: setExamSpo2, kbType: 'numeric', ph: 'Ví dụ: 98', isAbnormal: tabVitalEval.flags.spo2, alert: tabVitalEval.alerts.find(a => a.key === 'spo2') },
              ].map((item) => (
                <View key={item.label} style={{ marginBottom: 10 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <Text style={{ fontSize: 13, color: item.isAbnormal ? '#B91C1C' : '#374151', fontWeight: item.isAbnormal ? '700' : '500' }}>{item.label}</Text>
                    {item.isAbnormal && (
                      <Text style={{ fontSize: 11, color: '#DC2626', fontWeight: '700' }}>⚠️ Vượt ngưỡng</Text>
                    )}
                  </View>
                  <TextInput
                    style={[
                      styles.textInput,
                      item.isAbnormal && { borderColor: '#DC2626', backgroundColor: '#FEF2F2', borderWidth: 1.5 }
                    ]}
                    placeholder={item.ph}
                    placeholderTextColor={Colors.secondary}
                    keyboardType={item.kbType}
                    value={item.val}
                    onChangeText={item.setter}
                  />
                  {item.isAbnormal && item.alert && (
                    <Text style={{ fontSize: 11, color: '#DC2626', marginTop: 2 }}>{item.alert.message}</Text>
                  )}
                </View>
              ))}

              <Text style={{ fontWeight: '700', color: Colors.brandGreen, marginBottom: 8, marginTop: 8 }}>Thông tin khám</Text>
              <View style={{ marginBottom: 10 }}>
                <Text style={{ fontSize: 13, color: '#374151', marginBottom: 4 }}>Yêu cầu khám (Request)</Text>
                <TextInput
                  style={[styles.textInput, { height: 70, textAlignVertical: 'top' }]}
                  placeholder="Nhập yêu cầu khám..."
                  placeholderTextColor={Colors.secondary}
                  multiline
                  value={examRequest}
                  onChangeText={setExamRequest}
                />
              </View>
              <View style={{ marginBottom: 10 }}>
                <Text style={{ fontSize: 13, color: '#374151', marginBottom: 4 }}>Đối tượng</Text>
                <TextInput
                  style={styles.textInput}
                  placeholder={isFeatureEnabled('bhyt') ? 'Thu phí / BHYT...' : 'Viện phí / Dịch vụ...'}
                  placeholderTextColor={Colors.secondary}
                  value={examDiagnosis}
                  onChangeText={setExamDiagnosis}
                />
              </View>
            </View>
          </View>
        )}

        {/* ── ORDER TAB (Phiếu chỉ định dịch vụ) ── */}
        {activeForm === 'order' && (
          <View style={{ gap: 14 }}>
            <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#E2E8F0' }}>
              <Text style={{ fontSize: 15, fontWeight: '700', color: Colors.brandNavy, marginBottom: 4 }}>
                PHIẾU CHỈ ĐỊNH DỊCH VỤ
              </Text>
              <Text style={{ fontSize: 12, color: Colors.secondary, marginBottom: 16 }}>SỞ Y TẾ: {SHORT_BLANK} • CƠ SỞ KCB: {PAPER_BLANK}</Text>

              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
                {['Thường', 'Cấp Cứu'].map(p => (
                  <TouchableOpacity
                    key={p}
                    onPress={() => setOrderPriority(p)}
                    style={{
                      paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8,
                      backgroundColor: orderPriority === p ? (p === 'Cấp Cứu' ? '#FEE2E2' : '#ECFDF5') : '#F8FAFC',
                      borderWidth: 1,
                      borderColor: orderPriority === p ? (p === 'Cấp Cứu' ? '#F87171' : '#6EE7B7') : '#E2E8F0',
                    }}
                  >
                    <Text style={{ color: orderPriority === p ? (p === 'Cấp Cứu' ? '#DC2626' : '#065F46') : '#64748B', fontWeight: '600', fontSize: 13 }}>
                      {p}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <View style={{ marginBottom: 12 }}>
                <Text style={{ fontSize: 13, color: '#374151', marginBottom: 4 }}>Chẩn đoán</Text>
                <TextInput
                  style={styles.textInput}
                  placeholder="Nhập chẩn đoán..."
                  placeholderTextColor={Colors.secondary}
                  value={orderDiagnosis}
                  onChangeText={setOrderDiagnosis}
                />
              </View>

              <Text style={{ fontWeight: '600', color: '#374151', marginBottom: 8 }}>Danh sách chỉ định:</Text>

              {orderServices.map((svc, idx) => (
                <View key={idx} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: '#F0FDF4', borderRadius: 8, padding: 10, marginBottom: 6, borderWidth: 1, borderColor: '#BBF7D0' }}>
                  <Text style={{ flex: 1, color: '#065F46', fontSize: 13 }}>{svc}</Text>
                  <TouchableOpacity onPress={() => removeOrderService(idx)}>
                    <X size={16} color="#B91C1C" />
                  </TouchableOpacity>
                </View>
              ))}

              {orderServices.length === 0 && (
                <Text style={{ color: Colors.secondary, fontSize: 13, textAlign: 'center', padding: 16 }}>Chưa có dịch vụ nào được chỉ định</Text>
              )}

              <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                <TextInput
                  style={[styles.textInput, { flex: 1 }]}
                  placeholder="Tên dịch vụ chỉ định..."
                  placeholderTextColor={Colors.secondary}
                  value={orderNewService}
                  onChangeText={setOrderNewService}
                />
                <TouchableOpacity
                  onPress={addOrderService}
                  style={{ backgroundColor: '#047857', borderRadius: 8, paddingHorizontal: 14, justifyContent: 'center' }}
                >
                  <Text style={{ color: '#fff', fontWeight: '700', fontSize: 16 }}>+</Text>
                </TouchableOpacity>
              </View>

              {/* Common service shortcuts */}
              <Text style={{ fontSize: 12, color: '#64748B', marginTop: 12, marginBottom: 6 }}>Chọn nhanh:</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {['Khám chuyên khoa Ung Thư Não', 'Chụp MRI sọ não cản từ', 'Phân tích AI u não (Glioma/Meningioma)'].map(s => (
                  <TouchableOpacity
                    key={s}
                    onPress={() => { setOrderServices(prev => prev.includes(s) ? prev : [...prev, s]); }}
                    style={{ backgroundColor: '#EFF6FF', borderRadius: 16, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: '#BFDBFE' }}
                  >
                    <Text style={{ color: Colors.brandGreen, fontSize: 12 }}>{s}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </View>
        )}

        {/* ── FEE TAB (Phiếu thu viện phí) ── */}
        {activeForm === 'fee' && canCreatePendingInvoice && (
          <View style={{ gap: 14 }}>
            <View style={{ backgroundColor: '#fff', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#E2E8F0' }}>
              <Text style={{ fontSize: 15, fontWeight: '700', color: Colors.brandNavy, marginBottom: 4 }}>
                PHIẾU THU VIỆN PHÍ
              </Text>
              <Text style={{ fontSize: 12, color: Colors.secondary, marginBottom: 12 }}>CƠ SỞ KCB: {PAPER_BLANK}</Text>

              {/* Patient info summary */}
              <View style={{ backgroundColor: '#F8FAFC', borderRadius: 8, padding: 12, marginBottom: 14, borderWidth: 1, borderColor: '#E2E8F0' }}>
                <Text style={{ fontWeight: '700', color: '#374151', marginBottom: 6 }}>Thông tin bệnh nhân:</Text>
                <Text style={{ color: '#374151', fontSize: 13 }}>Họ và tên: <Text style={{ fontWeight: '600' }}>{patientName}</Text></Text>
                <Text style={{ color: '#374151', fontSize: 13 }}>Giới tính: {gender || 'N/A'}  •  Đối tượng: Thu phí</Text>
              </View>

              <Text style={{ fontWeight: '600', color: '#374151', marginBottom: 8 }}>Danh sách dịch vụ theo bảng giá bệnh viện:</Text>

              {/* Fee items table */}
              <View style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, overflow: 'hidden', marginBottom: 10 }}>
                <View style={{ flexDirection: 'row', backgroundColor: '#F1F5F9', padding: 10 }}>
                  <Text style={{ flex: 3, fontWeight: '600', color: '#374151', fontSize: 13 }}>Tên dịch vụ</Text>
                  <Text style={{ flex: 2, fontWeight: '600', color: '#374151', fontSize: 13, textAlign: 'right' }}>Thành tiền (VNĐ)</Text>
                </View>
                {feeItems.length > 0 ? feeItems.map((item, idx) => (
                  <View key={idx} style={{ flexDirection: 'row', alignItems: 'center', padding: 10, borderTopWidth: 1, borderColor: '#F1F5F9', backgroundColor: idx % 2 === 0 ? '#fff' : '#FAFAFA' }}>
                    <Text style={{ flex: 3, color: '#374151', fontSize: 13 }}>{item.name}</Text>
                    <Text style={{ flex: 2, color: Colors.brandNavy, fontSize: 13, fontWeight: '500', textAlign: 'right' }}>
                      {parseFloat(item.amount).toLocaleString('vi-VN')}
                    </Text>
                  </View>
                )) : (
                  <View style={{ padding: 12, borderTopWidth: 1, borderColor: '#F1F5F9' }}>
                    <Text style={{ color: '#64748B', fontSize: 12 }}>
                      {orderServices.length > 0
                        ? `Sẽ tính tự động từ ${orderServices.length} dịch vụ ở tab Chỉ định khi gửi sang Thu Ngân.`
                        : 'Hoàn tất tab Chỉ định hoặc gửi phiếu thu để máy chủ áp bảng giá bệnh viện.'}
                    </Text>
                  </View>
                )}
              </View>

              <View style={{ marginBottom: 12 }}>
                <Text style={{ fontSize: 13, color: '#374151', marginBottom: 4 }}>Ghi chú</Text>
                <TextInput
                  style={[styles.textInput, { height: 60, textAlignVertical: 'top' }]}
                  placeholder="Ghi chú thêm..."
                  placeholderTextColor={Colors.secondary}
                  multiline
                  value={feeNote}
                  onChangeText={setFeeNote}
                />
              </View>

              {/* Total */}
              <View style={{ backgroundColor: Colors.brandGreen, borderRadius: 10, padding: 14, marginBottom: 16 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>TỔNG CỘNG:</Text>
                  <Text style={{ color: '#fff', fontWeight: '800', fontSize: 18 }}>
                    {totalFee.toLocaleString('vi-VN')} VNĐ
                  </Text>
                </View>
              </View>

              {invoiceCreated ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#ECFDF5', borderRadius: 10, padding: 14, borderWidth: 1, borderColor: '#6EE7B7' }}>
                  <CheckCircle2 size={18} color="#047857" />
                  <Text style={{ color: '#065F46', fontWeight: '700', textAlign: 'center' }}>Đã gửi sang hàng đợi Thu Ngân</Text>
                </View>
              ) : (
                <TouchableOpacity
                  onPress={handleConfirmFee}
                  disabled={submitting}
                  style={{
                    backgroundColor: submitting ? Colors.secondary : '#047857',
                    borderRadius: 10, padding: 14,
                    alignItems: 'center',
                    flexDirection: 'row',
                    justifyContent: 'center',
                    gap: 8,
                  }}
                >
                  {submitting ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <>
                      <CheckCircle2 size={18} color="#FFFFFF" />
                      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>
                        Xác nhận & Gửi sang Thu Ngân
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              )}

              <Text style={{ color: Colors.secondary, fontSize: 12, textAlign: 'center', marginTop: 8 }}>
                Sau khi xác nhận, hóa đơn sẽ xuất hiện trong danh sách chờ thanh toán của Thu Ngân
              </Text>
            </View>
          </View>
        )}

      </View>
    </View>
  );
};

// Tab Components
const RecordsTab = ({ records, searchQuery, onSearch, onNewRecord, onOpenMedicalRecordForm, onViewRecord, onRefresh, onSign, onAddendum, canCreate, canSign, canAddendum }) => {

  return (
    <View style={styles.tabContainer}>
      <View style={styles.tabHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <ClipboardList size={22} color={Colors.brandGreen} />
          <Text style={styles.tabTitle}>Hồ sơ bệnh án</Text>
        </View>
        <View style={styles.headerActions}>
          <TouchableOpacity style={styles.refreshButton} onPress={onRefresh}>
            <RefreshCw size={14} color="#64748B" />
          </TouchableOpacity>
          {canCreate && onOpenMedicalRecordForm && (
            <TouchableOpacity
              style={[styles.refreshButton, { paddingHorizontal: 12, borderColor: '#99F6E4', backgroundColor: '#F0FDFA' }]}
              onPress={onOpenMedicalRecordForm}
            >
              <Text style={{ fontSize: 12.5, fontWeight: '700', color: '#0F766E' }}>Mẫu Bệnh án U Não</Text>
            </TouchableOpacity>
          )}
          {canCreate && (
            <TouchableOpacity style={styles.actionButton} onPress={onNewRecord}>
              <Text style={styles.actionButtonText}>+ Thêm mới</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      <View style={styles.searchContainer}>
        <Search size={16} color="#64748B" style={{ marginRight: 8 }} />
        <TextInput
          style={styles.searchInput}
          placeholder="Tìm theo tên, mã bệnh nhân (BN…), SĐT hoặc CCCD..."
          placeholderTextColor={Colors.secondary}
          value={searchQuery}
          onChangeText={onSearch}
        />
      </View>

      <View style={styles.listContainer}>
        {records.length === 0 ? (
          <View style={styles.emptyState}>
            <Inbox size={32} color={Colors.secondary} style={{ marginBottom: 8 }} />
            <Text style={styles.emptyText}>Không tìm thấy hồ sơ nào</Text>
          </View>
        ) : (
          records.map((record) => (
            <RecordCard
              key={record._id || record.id}
              record={record}
              onPress={() => onViewRecord(record)}
              onSign={onSign}
              onAddendum={onAddendum}
              canSign={canSign}
              canAddendum={canAddendum}
            />
          ))
        )}
      </View>
    </View>
  );
};

const RecordCard = ({ record, onPress, onSign, onAddendum, canSign, canAddendum }) => (
  <View style={styles.card}>
    <TouchableOpacity onPress={onPress}>
      <View style={styles.cardHeader}>
        <View style={styles.cardHeaderMain}>
          <Text style={styles.patientName}>{record.patientName}</Text>
          <Text style={styles.patientInfo}>
            {record.gender} • {record.age} tuổi • {record.patientId}
          </Text>
        </View>
        <View style={styles.badgeContainer}>
          <StatusBadge status={record.status} />
          <SignBadge signStatus={record.signStatus} />
        </View>
      </View>
      <View style={styles.cardFooter}>
        <View style={styles.footerItem}>
          <User size={12} color="#64748B" />
          <Text style={styles.footerText}>{record.doctorInCharge}</Text>
        </View>
        <View style={styles.footerItem}>
          <Building2 size={12} color="#64748B" />
          <Text style={styles.footerText}>{record.department}, {record.admissionType}</Text>
        </View>
      </View>
      {record.diagnosis ? (
        <Text style={{ fontSize: 13, color: '#334155', marginTop: 6 }} numberOfLines={2}>
          <Text style={{ fontWeight: '700', color: '#0F172A' }}>Chẩn đoán: </Text>
          {record.diagnosis}
        </Text>
      ) : null}
    </TouchableOpacity>

    {/* Nút Xem chi tiết, Ký Số EMR & Lập Phụ Lục theo TT 13/2025 */}
    <View style={styles.cardActions}>
      <TouchableOpacity
        style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#F8FAFC', flexDirection: 'row', alignItems: 'center', gap: 4 }}
        onPress={onPress}
        accessibilityRole="button"
      >
        <Eye size={13} color="#334155" />
        <Text style={{ color: '#334155', fontSize: 12, fontWeight: '700' }}>Xem chi tiết</Text>
      </TouchableOpacity>
      {record.signStatus !== 'Đã ký số' ? (canSign &&
        <TouchableOpacity
          style={styles.signBtn}
          onPress={() => onSign && onSign(record)}
          accessibilityRole="button"
        >
          <Text style={styles.signBtnText}>Ký số bệnh án</Text>
        </TouchableOpacity>
      ) : (
        <View style={{ paddingHorizontal: 8, paddingVertical: 4, backgroundColor: '#DCFCE7', borderRadius: 6, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <CheckCircle2 size={11} color="#166534" />
          <Text style={{ color: '#166534', fontSize: 12, fontWeight: 'bold' }}>Đã ký số</Text>
        </View>
      )}
      {canAddendum && (<TouchableOpacity
        style={styles.addendumBtn}
        onPress={() => onAddendum && onAddendum(record)}
        accessibilityRole="button"
      >
        <Text style={styles.addendumBtnText}>Lập phụ lục</Text>
      </TouchableOpacity>)}
    </View>
  </View>
);

const CareTab = ({ careSheets, selectedRecord, onNewCare, canCreate }) => (
  <View style={styles.tabContainer}>
    <View style={styles.tabHeader}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <FileText size={18} color={Colors.brandGreen} />
        <Text style={styles.tabTitle}>Phiếu chăm sóc Điều dưỡng</Text>
      </View>
      {canCreate && selectedRecord && (
        <TouchableOpacity style={styles.actionButton} onPress={onNewCare}>
          <Text style={styles.actionButtonText}>+ Thêm phiếu</Text>
        </TouchableOpacity>
      )}
    </View>

    {!selectedRecord ? (
      <View style={styles.emptyState}>
        <FileText size={32} color={Colors.brandGreen} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyText}>Chưa chọn hồ sơ. Mở tab "Hồ sơ bệnh án" và bấm vào một bệnh nhân.</Text>
      </View>
    ) : (
      <View style={styles.listContainer}>
        {careSheets.length === 0 ? (
          <View style={styles.emptyState}>
            <Inbox size={32} color={Colors.secondary} style={{ marginBottom: 8 }} />
            <Text style={styles.emptyText}>Chưa có phiếu chăm sóc nào</Text>
          </View>
        ) : (
          careSheets.map(cs => {
            const gcs = cs.glasgow?.totalScore ? cs.glasgow : null; // phiếu không đánh giá GCS → không hiển thị
            const gcsCritical = gcs && gcs.totalScore <= 8;
            const gcsMedium = gcs && gcs.totalScore > 8 && gcs.totalScore <= 12;
            return (
              <View key={cs._id || cs.id} style={[styles.itemCard, { borderLeftWidth: 4, borderLeftColor: gcsCritical ? '#DC2626' : gcsMedium ? '#F59E0B' : Colors.brandGreen }]}>
                {/* Header */}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <Text style={styles.itemTitle}>Phiếu chăm sóc Cấp {cs.careLevel}</Text>
                  {gcsCritical && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEE2E2', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 }}>
                      <AlertTriangle size={11} color='#DC2626' />
                      <Text style={{ fontSize: 10, fontWeight: '700', color: '#DC2626' }}>GCS NGUY KỊCH</Text>
                    </View>
                  )}
                  {gcsMedium && !gcsCritical && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: '#FEF3C7', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12 }}>
                      <AlertTriangle size={11} color='#D97706' />
                      <Text style={{ fontSize: 10, fontWeight: '700', color: '#D97706' }}>GCS HÔN MÊ VỪA</Text>
                    </View>
                  )}
                </View>

                {/* Date & Nurse */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 8 }}>
                  <Calendar size={12} color="#64748B" />
                  <Text style={styles.itemSubtitle}>
                    {new Date(cs.createdAt).toLocaleDateString('vi-VN', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' })} • Y tá: {cs.nurse}
                  </Text>
                </View>

                {/* Vitals Row */}
                <View style={[styles.vitalsRow, { marginBottom: 8 }]}>
                  <Text style={styles.vitalText}>❤️ Mạch: {cs.pulse} bpm</Text>
                  <Text style={styles.vitalText}>🩸 HA: {cs.bloodPressure}</Text>
                  <Text style={styles.vitalText}>🌡️ {cs.temperature}°C</Text>
                  <Text style={styles.vitalText}>💧 SpO2: {cs.spo2}%</Text>
                </View>

                {/* GCS Section */}
                {gcs && (
                  <View style={{ backgroundColor: gcsCritical ? '#FEF2F2' : '#F0FDF4', borderRadius: 8, padding: 8, marginBottom: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <Brain size={13} color={gcsCritical ? '#DC2626' : Colors.brandGreen} />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: gcsCritical ? '#DC2626' : '#065F46' }}>
                        Thang điểm Glasgow (GCS): {gcs.totalScore}/15
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 12 }}>
                      <Text style={{ fontSize: 11, color: '#475569' }}>👁 Mắt: E{gcs.eye}</Text>
                      <Text style={{ fontSize: 11, color: '#475569' }}>🗣 Lời: V{gcs.verbal}</Text>
                      <Text style={{ fontSize: 11, color: '#475569' }}>💪 Vận động: M{gcs.motor}</Text>
                    </View>
                    <Text style={{ fontSize: 11, color: gcsCritical ? '#DC2626' : '#047857', fontStyle: 'italic', marginTop: 2 }}>
                      {gcs.classification}
                    </Text>
                  </View>
                )}

                {/* Pupil Reflex */}
                {Boolean(cs.pupils && (cs.pupils.leftSize || cs.pupils.rightSize)) ? (
                  <View style={{ backgroundColor: '#F8FAFC', borderRadius: 8, padding: 8, marginBottom: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <Eye size={13} color='#6366F1' />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#3730A3' }}>Phản xạ đồng tử</Text>
                    </View>
                    <View style={{ flexDirection: 'row', gap: 16 }}>
                      <Text style={{ fontSize: 11, color: '#475569' }}>Trái: {cs.pupils.leftSize}mm ({cs.pupils.leftLightReflex})</Text>
                      <Text style={{ fontSize: 11, color: '#475569' }}>Phải: {cs.pupils.rightSize}mm ({cs.pupils.rightLightReflex})</Text>
                    </View>
                    {Boolean(cs.pupils.shape) ? <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>Hình dạng: {cs.pupils.shape}</Text> : null}
                  </View>
                ) : null}

                {/* Surgical Drainage */}
                {Boolean(cs.surgicalDrainage && cs.surgicalDrainage.site) ? (
                  <View style={{ backgroundColor: '#FFFBEB', borderRadius: 8, padding: 8, marginBottom: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <Droplets size={13} color='#D97706' />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#92400E' }}>Dịch dẫn lưu phẫu thuật sọ não</Text>
                    </View>
                    <Text style={{ fontSize: 11, color: '#78350F' }}>Vị trí: {cs.surgicalDrainage.site}</Text>
                    <Text style={{ fontSize: 11, color: '#78350F' }}>Thể tích: {cs.surgicalDrainage.volume} ml • Màu: {cs.surgicalDrainage.color}</Text>
                    {Boolean(cs.surgicalDrainage.condition) ? <Text style={{ fontSize: 11, color: '#78350F' }}>Chân dẫn lưu: {cs.surgicalDrainage.condition}</Text> : null}
                  </View>
                ) : null}

                {/* Fluid Infusions */}
                {cs.fluidInfusions && cs.fluidInfusions.length > 0 && (
                  <View style={{ backgroundColor: '#EFF6FF', borderRadius: 8, padding: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                      <Activity size={13} color='#2563EB' />
                      <Text style={{ fontSize: 12, fontWeight: '700', color: '#1E3A8A' }}>Lịch truyền dịch ({cs.fluidInfusions.length} chai)</Text>
                    </View>
                    {cs.fluidInfusions.map((inf, idx) => (
                      <View key={idx} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: inf.status === 'đang truyền' ? '#22C55E' : inf.status === 'tạm dừng' ? '#F59E0B' : '#94A3B8' }} />
                        <Text style={{ fontSize: 11, color: '#1E40AF', flex: 1 }}>{inf.fluidName} {inf.volume}ml • {inf.rate}</Text>
                        <Text style={{ fontSize: 10, color: '#64748B' }}>{inf.status}</Text>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            );
          })
        )}
      </View>
    )}
  </View>
);

const MDT_ROLE_BADGE = {
  department_head: { label: 'Trưởng khoa (Chủ tọa)', color: '#7C3AED', bg: '#F3E8FF' },
  radiologist: { label: 'Bác sĩ CĐHA (MRI/CT)', color: '#0F766E', bg: '#CCFBF1' },
  doctor: { label: 'Bác sĩ Lâm sàng', color: '#0369A1', bg: '#E0F2FE' },
};

const MDT_STANCE_OPTIONS = [
  { key: 'agree', label: 'Đồng ý', color: '#166534', bg: '#DCFCE7' },
  { key: 'suggest_change', label: 'Đề xuất chỉnh', color: '#92400E', bg: '#FEF3C7' },
  { key: 'disagree', label: 'Phản biện', color: '#991B1B', bg: '#FEE2E2' },
  { key: 'note', label: 'Ghi chú chuyên môn', color: '#334155', bg: '#F1F5F9' },
];

const ConsultationTab = ({ currentUser, canApproveTumorBoard, consultations, selectedRecord, onNewConsult }) => {
  const [approvingId, setApprovingId] = useState(null);
  const [approvedMap, setApprovedMap] = useState({});
  const [consultOverrides, setConsultOverrides] = useState({});
  const [draftMessages, setDraftMessages] = useState({});
  const [draftStance, setDraftStance] = useState({});
  const [sendingId, setSendingId] = useState(null);
  const [votingId, setVotingId] = useState(null);

  const canParticipateMdt = ['doctor', 'radiologist', 'department_head'].includes(currentUser?.role);
  const myUserId = String(currentUser?._id || currentUser?.id || '');
  const myRoleMeta = MDT_ROLE_BADGE[currentUser?.role] || MDT_ROLE_BADGE.doctor;

  const handleSendDiscussion = async (cId) => {
    const message = String(draftMessages[cId] || '').trim();
    if (message.length < 2) {
      if (Platform.OS === 'web') alert('Vui lòng nhập nội dung thảo luận (tối thiểu 2 ký tự).');
      else Alert.alert('Thiếu nội dung', 'Vui lòng nhập nội dung thảo luận (tối thiểu 2 ký tự).');
      return;
    }
    setSendingId(cId);
    try {
      const res = await post(`/emr/consultations/${cId}/discussions`, {
        message,
        stance: draftStance[cId] || 'note',
      });
      if (res?.data) {
        setConsultOverrides((prev) => ({ ...prev, [cId]: res.data }));
        setDraftMessages((prev) => ({ ...prev, [cId]: '' }));
      }
    } catch (err) {
      if (Platform.OS === 'web') alert(err?.message || 'Không thể gửi ý kiến thảo luận.');
      else Alert.alert('Lỗi', err?.message || 'Không thể gửi ý kiến thảo luận.');
    } finally {
      setSendingId(null);
    }
  };

  const handleVote = async (cId, decision) => {
    setVotingId(`${cId}:${decision}`);
    try {
      const res = await post(`/emr/consultations/${cId}/vote`, { decision });
      if (res?.data) {
        setConsultOverrides((prev) => ({ ...prev, [cId]: res.data }));
      }
    } catch (err) {
      if (Platform.OS === 'web') alert(err?.message || 'Không thể ghi nhận phiếu biểu quyết.');
      else Alert.alert('Lỗi', err?.message || 'Không thể ghi nhận phiếu biểu quyết.');
    } finally {
      setVotingId(null);
    }
  };

  const handleApproveTumorBoard = async (consult) => {
    const cId = consult._id || consult.id;
    if (!cId) return;
    setApprovingId(cId);
    try {
      const res = await post(`/emr/consultations/${cId}/approve-tumor-board`, {
        consensusDecision: consult.treatmentConclusion || 'Phác đồ đồng thuận Hội đồng U não (MTB)',
        scheduledSurgeryDate: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      });
      if (res?.data) {
        setApprovedMap((prev) => ({ ...prev, [cId]: res.data.tumorBoardDetails }));
        setConsultOverrides((prev) => ({ ...prev, [cId]: res.data }));
        if (Platform.OS === 'web') {
          alert(res.message || 'Trưởng khoa đã phê duyệt phác đồ Hội đồng U não & kích hoạt lịch chụp MRI hậu phẫu <= 72h.');
        } else {
          Alert.alert('Thành công', res.message || 'Đã phê duyệt phác đồ Tumor Board.');
        }
      }
    } catch (err) {
      if (Platform.OS === 'web') alert('Lỗi phê duyệt Tumor Board: ' + (err.message || 'Chỉ Trưởng khoa / Quản trị viên mới có quyền phê duyệt.'));
      else Alert.alert('Lỗi', err.message || 'Không thể phê duyệt Tumor Board.');
    } finally {
      setApprovingId(null);
    }
  };

  return (
    <View style={styles.tabContainer}>
      <View style={styles.tabHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Brain size={18} color={Colors.brandGreen} />
          <Text style={styles.tabTitle}>Hội chẩn Đa chuyên khoa Ung thư Não (Tumor Board — MTB)</Text>
        </View>
        {selectedRecord && (
          <TouchableOpacity style={styles.actionButton} onPress={onNewConsult}>
            <Text style={styles.actionButtonText}>+ Tạo hội chẩn</Text>
          </TouchableOpacity>
        )}
      </View>

      {!selectedRecord ? (
        <View style={styles.emptyState}>
          <FileText size={32} color={Colors.brandGreen} style={{ marginBottom: 8 }} />
          <Text style={styles.emptyText}>Chưa chọn hồ sơ. Mở tab "Hồ sơ bệnh án" và bấm vào một bệnh nhân.</Text>
        </View>
      ) : (
        <View style={styles.listContainer}>
          {/* CDSS Tham khảo phác đồ điều trị chuẩn NCCN / EANO ngay tại phòng Hội chẩn */}
          <TumorTreatmentGuidelineCard
            detectedTumor={consultations?.[0]?.diagnosis || selectedRecord?.diagnosis || selectedRecord?.primaryDiagnosis}
            patientContext={{
              age: selectedRecord?.age || selectedRecord?.patientAge,
              allergies: selectedRecord?.allergies || selectedRecord?.allergyHistory,
            }}
          />
          {consultations.length === 0 ? (
            <View style={styles.emptyState}>
              <Inbox size={32} color={Colors.secondary} style={{ marginBottom: 8 }} />
              <Text style={styles.emptyText}>Chưa có biên bản hội chẩn nào</Text>
            </View>
          ) : (
            consultations.map(rawC => {
              const cId = rawC._id || rawC.id;
              const c = consultOverrides[cId] || rawC;
              const tb = approvedMap[cId] || c.tumorBoardDetails || {};
              const isApproved = Boolean(tb.isLocked || tb.chairApprovedAt);
              const discussions = Array.isArray(c.discussions) ? c.discussions : [];
              const votes = Array.isArray(c.votes) ? c.votes : [];
              const approveCount = votes.filter((v) => v.decision === 'approve').length;
              const modifyCount = votes.filter((v) => v.decision === 'modify').length;
              const rejectCount = votes.filter((v) => v.decision === 'reject').length;
              const myVote = votes.find((v) => String(v.doctorId) === myUserId)?.decision || null;
              const curStance = draftStance[cId] || 'note';

              return (
                <View key={cId} style={styles.itemCard}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <Text style={styles.itemTitle}>{`Hội chẩn ${new Date(c.meetingDate).toLocaleDateString('vi-VN')}`}</Text>
                    <View style={{ backgroundColor: isApproved ? '#DCFCE7' : '#FEF3C7', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6 }}>
                      <Text style={{ fontSize: 11, fontWeight: '800', color: isApproved ? '#166534' : '#92400E' }}>
                        {isApproved ? `Đã duyệt bởi Chủ tọa (${tb.chairApprovedByName || 'Trưởng khoa'})` : 'Đang thảo luận — Chờ Trưởng khoa duyệt'}
                      </Text>
                    </View>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginVertical: 4 }}>
                    <Calendar size={12} color="#64748B" />
                    <Text style={styles.itemSubtitle}>
                      {new Date(c.meetingDate).toLocaleDateString('vi-VN')}
                    </Text>
                  </View>
                  <Text style={styles.itemDescription}>Thành viên hội đồng: {c.participants?.join(', ')}</Text>
                  <Text style={styles.itemDescription}>Chẩn đoán: {c.diagnosis}</Text>
                  <Text style={styles.itemDescription}>Kết luận đề xuất: {c.treatmentConclusion}</Text>

                  {/* Biểu quyết đồng thuận Hội đồng Đa chuyên khoa */}
                  <View style={{ marginTop: 12, padding: 10, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                      <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A' }}>
                        Biểu quyết đồng thuận Hội đồng ({votes.length} phiếu)
                      </Text>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#475569' }}>
                        Đồng thuận: {approveCount} • Đề xuất chỉnh: {modifyCount} • Phản biện: {rejectCount}
                      </Text>
                    </View>
                    {canParticipateMdt && !isApproved && (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {[
                          { key: 'approve', label: 'Đồng thuận', activeBg: '#166534', activeText: '#FFFFFF', bg: '#DCFCE7', text: '#166534' },
                          { key: 'modify', label: 'Đề xuất điều chỉnh', activeBg: '#B45309', activeText: '#FFFFFF', bg: '#FEF3C7', text: '#92400E' },
                          { key: 'reject', label: 'Phản biện', activeBg: '#991B1B', activeText: '#FFFFFF', bg: '#FEE2E2', text: '#991B1B' },
                        ].map((opt) => {
                          const selected = myVote === opt.key;
                          const busy = votingId === `${cId}:${opt.key}`;
                          return (
                            <TouchableOpacity
                              key={opt.key}
                              onPress={() => handleVote(cId, opt.key)}
                              disabled={Boolean(votingId)}
                              style={{
                                backgroundColor: selected ? opt.activeBg : opt.bg,
                                paddingHorizontal: 12,
                                paddingVertical: 6,
                                borderRadius: 6,
                                borderWidth: 1,
                                borderColor: selected ? opt.activeBg : 'transparent',
                              }}
                            >
                              <Text style={{ fontSize: 11, fontWeight: '800', color: selected ? opt.activeText : opt.text }}>
                                {busy ? 'Đang gửi...' : `${selected ? '✓ ' : ''}${opt.label}`}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}
                  </View>

                    {/* Luồng thảo luận giữa các bác sĩ hội đồng (gắn tự động theo vai trò thật) */}
                  <View style={{ marginTop: 12, padding: 10, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A', marginBottom: 8 }}>
                      Thảo luận chuyên môn Hội đồng ({discussions.length} ý kiến)
                    </Text>
                    {discussions.length === 0 ? (
                      <Text style={{ fontSize: 12, color: '#64748B', fontStyle: 'italic', marginBottom: 8 }}>
                        Chưa có ý kiến trao đổi giữa các bác sĩ. Hãy gửi nhận định chuyên môn của bạn bên dưới.
                      </Text>
                    ) : (
                      <View style={{ gap: 8, marginBottom: 10 }}>
                        {discussions.map((d, dIdx) => {
                          const roleMeta = MDT_ROLE_BADGE[d.authorRole] || MDT_ROLE_BADGE.doctor;
                          const stanceMeta = MDT_STANCE_OPTIONS.find((s) => s.key === d.stance) || MDT_STANCE_OPTIONS[3];
                          return (
                            <View key={d._id || dIdx} style={{ padding: 8, backgroundColor: '#F8FAFC', borderRadius: 6, borderLeftWidth: 3, borderLeftColor: roleMeta.color }}>
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                                <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F172A' }}>{d.authorName}</Text>
                                <View style={{ backgroundColor: roleMeta.bg, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                  <Text style={{ fontSize: 10, fontWeight: '700', color: roleMeta.color }}>{roleMeta.label}</Text>
                                </View>
                                <View style={{ backgroundColor: stanceMeta.bg, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}>
                                  <Text style={{ fontSize: 10, fontWeight: '700', color: stanceMeta.color }}>{stanceMeta.label}</Text>
                                </View>
                                {d.createdAt && (
                                  <Text style={{ fontSize: 10, color: '#64748B' }}>
                                    {new Date(d.createdAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}
                                  </Text>
                                )}
                              </View>
                              <Text style={{ fontSize: 12, color: '#1E293B', lineHeight: 18 }}>{d.message}</Text>
                            </View>
                          );
                        })}
                      </View>
                    )}

                    {canParticipateMdt && !isApproved ? (
                      <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: '#E2E8F0', paddingTop: 8 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                          <View style={{ backgroundColor: myRoleMeta.bg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 }}>
                            <Text style={{ fontSize: 10, fontWeight: '800', color: myRoleMeta.color }}>Vai trò của bạn: {myRoleMeta.label}</Text>
                          </View>
                          {MDT_STANCE_OPTIONS.map((st) => {
                            const active = curStance === st.key;
                            return (
                              <TouchableOpacity
                                key={st.key}
                                onPress={() => setDraftStance((prev) => ({ ...prev, [cId]: st.key }))}
                                style={{
                                  backgroundColor: active ? st.color : st.bg,
                                  paddingHorizontal: 8,
                                  paddingVertical: 4,
                                  borderRadius: 6,
                                }}
                              >
                                <Text style={{ fontSize: 10, fontWeight: '700', color: active ? '#FFFFFF' : st.color }}>{st.label}</Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
                          <TextInput
                            style={{
                              flex: 1,
                              borderWidth: 1,
                              borderColor: '#CBD5E1',
                              borderRadius: 6,
                              paddingHorizontal: 10,
                              paddingVertical: 8,
                              fontSize: 12,
                              color: '#0F172A',
                              backgroundColor: '#FFFFFF',
                              minHeight: 40,
                            }}
                            multiline
                            value={draftMessages[cId] || ''}
                            onChangeText={(txt) => setDraftMessages((prev) => ({ ...prev, [cId]: txt }))}
                            placeholder="Nhập ý kiến thảo luận chuyên khoa (VD: Đề xuất vi phẫu có định vị thần kinh + xạ trị bổ trợ Stupp)..."
                            placeholderTextColor="#94A3B8"
                          />
                          <TouchableOpacity
                            onPress={() => handleSendDiscussion(cId)}
                            disabled={sendingId === cId}
                            style={{ backgroundColor: '#0369A1', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 6 }}
                          >
                            <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>
                              {sendingId === cId ? 'Đang gửi...' : 'Gửi ý kiến'}
                            </Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ) : isApproved ? (
                      <Text style={{ fontSize: 11, color: '#64748B', fontStyle: 'italic' }}>
                        Biên bản hội đồng đã được Chủ tọa phê duyệt & khóa — chỉ xem lịch sử thảo luận.
                      </Text>
                    ) : null}
                  </View>

                  {tb.postOpMriDueAt && (
                    <View style={{ backgroundColor: '#EFF6FF', borderWidth: 1, borderColor: '#BFDBFE', borderRadius: 6, padding: 8, marginTop: 8 }}>
                      <Text style={{ fontSize: 11, fontWeight: '700', color: '#1E40AF' }}>
                        Đã kích hoạt tự động Y lệnh chụp MRI Hậu phẫu sớm ≤ 72h (Đánh giá tồn dư u EOR): Hạn chụp trước {new Date(tb.postOpMriDueAt).toLocaleString('vi-VN')}
                      </Text>
                    </View>
                  )}
                  {!isApproved && canApproveTumorBoard && (
                    <TouchableOpacity
                      style={{ backgroundColor: '#0F766E', paddingVertical: 8, paddingHorizontal: 14, borderRadius: 6, marginTop: 10, alignSelf: 'flex-start' }}
                      onPress={() => handleApproveTumorBoard(c)}
                      disabled={approvingId === cId}
                    >
                      <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>
                        {approvingId === cId ? 'Đang phê duyệt...' : '✓ Trưởng khoa Phê duyệt Phác đồ Tumor Board & Lên lịch MRI Hậu phẫu 72h'}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              );
            })
          )}
        </View>
      )}
    </View>
  );
};

const ConsentTab = ({ consents, selectedRecord, onNewConsent, canSignAsDoctor, onSignConsent }) => (
  <View style={styles.tabContainer}>
    <View style={styles.tabHeader}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <PenTool size={18} color={Colors.brandGreen} />
        <Text style={styles.tabTitle}>Giấy cam đoan</Text>
      </View>
      {selectedRecord && (
        <TouchableOpacity style={styles.actionButton} onPress={onNewConsent}>
          <Text style={styles.actionButtonText}>+ Tạo giấy cam đoan</Text>
        </TouchableOpacity>
      )}
    </View>

    {!selectedRecord ? (
      <View style={styles.emptyState}>
        <FileText size={32} color={Colors.brandGreen} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyText}>Chưa chọn hồ sơ. Mở tab "Hồ sơ bệnh án" và bấm vào một bệnh nhân.</Text>
      </View>
    ) : (
      <View style={styles.listContainer}>
        {consents.length === 0 ? (
          <View style={styles.emptyState}>
            <Inbox size={32} color={Colors.secondary} style={{ marginBottom: 8 }} />
            <Text style={styles.emptyText}>Chưa có giấy cam đoan nào</Text>
          </View>
        ) : (
          consents.map(c => (
            <View key={c._id || c.id} style={styles.itemCard}>
              <Text style={styles.itemTitle}>{c.procedureName}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginVertical: 4 }}>
                <Calendar size={12} color="#64748B" />
                <Text style={styles.itemSubtitle}>
                  {new Date(c.createdAt).toLocaleDateString('vi-VN')}
                </Text>
              </View>
              <View style={styles.signatureRow}>
                <StatusBadge status={c.doctorSigned ? 'Đã ký' : 'Chưa ký'} color="blue" />
                <StatusBadge status={c.patientSigned ? 'Đã ký' : 'Chưa ký'} color="green" />
              </View>
              {canSignAsDoctor && !c.doctorSigned ? (
                <TouchableOpacity style={[styles.actionButton, { alignSelf: 'flex-start', marginTop: 8 }]} onPress={() => onSignConsent(c)}>
                  <Text style={styles.actionButtonText}>Bác sĩ ký giấy cam đoan</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ))
        )}
      </View>
    )}
  </View>
);

const PrescriptionTab = ({ prescriptions, availableDrugs, selectedRecord, onNewPrescription }) => (
  <View style={styles.tabContainer}>
    <View style={styles.tabHeader}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pill size={18} color={Colors.brandGreen} />
        <Text style={styles.tabTitle}>Kê đơn thuốc</Text>
      </View>
      {selectedRecord && (
        <TouchableOpacity style={styles.actionButton} onPress={onNewPrescription}>
          <Text style={styles.actionButtonText}>+ Thêm đơn thuốc</Text>
        </TouchableOpacity>
      )}
    </View>

    {!selectedRecord ? (
      <View style={styles.emptyState}>
        <FileText size={32} color={Colors.brandGreen} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyText}>Chưa chọn hồ sơ. Mở tab "Hồ sơ bệnh án" và bấm vào một bệnh nhân.</Text>
      </View>
    ) : (
      <View style={styles.listContainer}>
        {prescriptions.length === 0 ? (
          <View style={styles.emptyState}>
            <Inbox size={32} color={Colors.secondary} style={{ marginBottom: 8 }} />
            <Text style={styles.emptyText}>Chưa có đơn thuốc nào</Text>
          </View>
        ) : (
          prescriptions.map(p => (
            <View key={p._id || p.id} style={styles.itemCard}>
              <Text style={styles.itemTitle}>{`Đơn thuốc ${new Date(p.recorded_at || p.createdAt || p.date || Date.now()).toLocaleDateString('vi-VN')}`}</Text>
              <Text style={styles.itemSubtitle}>Bác sĩ: {p.doctor_name} • Chẩn đoán: {p.diagnosis}</Text>
              <View style={{ marginTop: 8 }}>
                <Text style={{ fontWeight: '600', color: '#374151' }}>Danh sách thuốc:</Text>
                {p.drugs?.map((d, i) => (
                  <Text key={i} style={{ color: '#475569', fontSize: 13 }}>- {d.name} ({d.quantity} {d.unit}): {d.usage}</Text>
                ))}
              </View>
              {p.note && <Text style={{ color: Colors.secondary, fontSize: 12, marginTop: 4 }}>Ghi chú: {p.note}</Text>}
            </View>
          ))
        )}
      </View>
    )}
  </View>
);

const VersionTab = ({ versions, selectedRecord }) => (
  <View style={styles.tabContainer}>
    <View style={styles.tabHeader}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <History size={18} color={Colors.brandGreen} />
        <Text style={styles.tabTitle}>Lịch sử sửa đổi bệnh án (Audit Trail)</Text>
      </View>
    </View>

    {!selectedRecord ? (
      <View style={styles.emptyState}>
        <FileText size={32} color={Colors.brandGreen} style={{ marginBottom: 8 }} />
        <Text style={styles.emptyText}>Chưa chọn hồ sơ. Mở tab "Hồ sơ bệnh án" và bấm vào một bệnh nhân.</Text>
      </View>
    ) : (
      <View style={styles.listContainer}>
        {versions.length === 0 ? (
          <View style={styles.emptyState}>
            <History size={36} color={Colors.secondary} style={{ marginBottom: 8 }} />
            <Text style={styles.emptyText}>Chưa có bản ghi nhận chỉnh sửa nào (Phiên bản đầu tiên v1)</Text>
          </View>
        ) : (
          versions.map(v => (
            <View key={v._id || v.id} style={styles.itemCard}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <Text style={[styles.itemTitle, { color: Colors.brandGreen }]}>Phiên bản EMR v{v.version}</Text>
                <Text style={{ fontSize: 12, color: '#64748B', fontWeight: 'bold' }}>
                  {new Date(v.modifiedAt).toLocaleString('vi-VN')}
                </Text>
              </View>
              <Text style={{ fontSize: 12, color: '#475569', fontWeight: '600', marginBottom: 8 }}>
                Người sửa đổi: {v.modifiedBy}
              </Text>
              <View style={{ backgroundColor: '#F8FAFC', padding: 12, borderRadius: 8, gap: 8 }}>
                <Text style={{ fontSize: 12, color: Colors.secondary, fontWeight: 'bold', textTransform: 'uppercase' }}>Chi tiết thay đổi:</Text>
                {Object.keys(v.changes || {}).map(field => (
                  <View key={field} style={{ borderBottomWidth: 1, borderBottomColor: '#F1F5F9', paddingBottom: 6 }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: '#1E293B', textTransform: 'capitalize' }}>
                      {field === 'diagnosis' ? 'Chẩn đoán' : field === 'treatmentPlan' ? 'Kế hoạch điều trị' : field}:
                    </Text>
                    <Text style={{ fontSize: 12, color: '#B91C1C', textDecorationLine: 'line-through', marginTop: 2 }}>
                      Cũ: {v.changes[field].old || '(Trống)'}
                    </Text>
                    <Text style={{ fontSize: 12, color: '#047857', fontWeight: '500', marginTop: 1 }}>
                      Mới: {v.changes[field].new || '(Trống)'}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ))
        )}
      </View>
    )}
  </View>
);

// Badge Components
const StatusBadge = ({ status }) => {
  let color, bg;
  if (status === 'Đang điều trị' || status === 'Đang điều trị') {
    bg = '#EFF6FF';
    color = '#047857';
  } else if (status === 'Xuất viện' || status === 'Đã ký') {
    bg = '#DCFCE7';
    color = '#166534';
  } else {
    bg = '#FEF3C7';
    color = '#B45309';
  }
  return (
    <View style={[styles.statusBadge, { backgroundColor: bg }]}>
      <Text style={[styles.statusBadgeText, { color }]}>{status}</Text>
    </View>
  );
};

const SignBadge = ({ signStatus }) => {
  let color, bg;
  if (signStatus === 'Đã ký số' || signStatus === 'Đã duyệt') {
    bg = '#DCFCE7';
    color = '#166534';
  } else if (signStatus === 'Đã duyệt') {
    bg = '#EFF6FF';
    color = '#047857';
  } else {
    bg = '#FEF3C7';
    color = '#B45309';
  }
  return (
    <View style={[styles.statusBadge, { backgroundColor: bg, marginTop: 6 }]}>
      <Text style={[styles.statusBadgeText, { color, fontSize: 12 }]}>{signStatus}</Text>
    </View>
  );
};

const ImagingTab = ({ imagingResults, selectedRecord, navigation }) => {
  return (
    <View style={styles.tabContainer}>
      <View style={styles.tabHeader}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Brain size={18} color={Colors.brandGreen} />
          <Text style={styles.tabTitle}>Lịch sử Chẩn đoán Hình ảnh</Text>
        </View>
      </View>

      {!selectedRecord ? (
        <View style={styles.emptyState}>
          <FileText size={32} color={Colors.brandGreen} style={{ marginBottom: 8 }} />
          <Text style={styles.emptyText}>Chưa chọn hồ sơ. Mở tab "Hồ sơ bệnh án" và bấm vào một bệnh nhân.</Text>
        </View>
      ) : imagingResults.length === 0 ? (
        <View style={styles.emptyState}>
          <FolderArchive size={32} color={Colors.secondary} style={{ marginBottom: 8 }} />
          <Text style={styles.emptyText}>Chưa có kết quả chẩn đoán hình ảnh nào được lưu trữ cho bệnh án này.</Text>
        </View>
      ) : (
        <View style={styles.listContainer}>
          {imagingResults.map((item) => {
            const date = new Date(item.reportDate);
            const dateStr = `${date.getDate().toString().padStart(2, '0')}/${(date.getMonth() + 1).toString().padStart(2, '0')}/${date.getFullYear()} lúc ${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
            
            return (
              <TouchableOpacity
                key={item._id}
                style={styles.card}
                onPress={() => navigation.navigate('ImagingResult', { resultId: item._id })}
              >
                <View style={[styles.cardHeader, { marginBottom: 12 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <View style={{ backgroundColor: item.imagingType === 'MRI' ? '#EFF6FF' : '#FDF4FF', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 16 }}>
                      <Text style={{ color: item.imagingType === 'MRI' ? '#0284C7' : '#C026D3', fontWeight: 'bold' }}>{item.imagingType}</Text>
                    </View>
                    {item.dicomZipUrl && (
                      <View style={{ backgroundColor: '#F5F3FF', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 12, borderWidth: 1, borderColor: '#DDD6FE', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <FolderArchive size={12} color={Colors.brandNavy} />
                        <Text style={{ color: Colors.brandNavy, fontSize: 12, fontWeight: 'bold' }}>
                          DICOM gốc {item.dicomZipSize ? `(${(item.dicomZipSize / (1024 * 1024)).toFixed(1)} MB)` : ''}
                        </Text>
                      </View>
                    )}
                  </View>
                  <Text style={{ color: '#64748B', fontSize: 13 }}>{dateStr}</Text>
                </View>
                <Text style={{ fontSize: 16, fontWeight: 'bold', color: Colors.brandNavy, marginBottom: 8 }}>{item.procedure}</Text>
                <Text style={{ color: '#475569', fontSize: 14, marginBottom: 4 }}>Bác sĩ: <Text style={{ fontWeight: '500', color: '#1E293B' }}>{item.radiologist}</Text></Text>
                <Text style={{ color: '#475569', fontSize: 14, marginBottom: 12 }}>Chẩn đoán: <Text style={{ fontWeight: '500', color: '#1E293B' }}>{item.diagnosis}</Text></Text>
                <View style={{ height: 1, backgroundColor: '#E2E8F0', marginBottom: 12 }} />
                <Text style={{ color: '#64748B', fontSize: 13, marginBottom: 4 }}>Kết luận:</Text>
                <Text style={{ color: '#334155', fontSize: 14 }} numberOfLines={2}>{item.conclusion}</Text>

                {item.dicomZipUrl && (
                  <View style={{ marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderTopColor: '#F1F5F9', flexDirection: 'row', justifyContent: 'flex-end' }}>
                    <TouchableOpacity
                      style={{
                        backgroundColor: Colors.brandGreen,
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 6,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                      }}
                      onPress={(e) => {
                        e.stopPropagation?.();
                        const url = item.dicomZipUrl.startsWith('http') ? item.dicomZipUrl : `${Config.API_URL}${item.dicomZipUrl}`;
                        if (Platform.OS === 'web') {
                          window.open(url, '_blank', 'noopener,noreferrer');
                        } else {
                          Alert.alert('Tải phim DICOM', `Mở liên kết tải: ${url}`);
                        }
                      }}
                    >
                      <Download size={14} color="#FFFFFF" />
                      <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: 'bold' }}>Tải trọn bộ DICOM (.zip)</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </View>
  );
};

// Modal Component
const EMRModal = ({ isVisible, type, onClose, onCreateRecord, onCreateCareSheet, onCreateConsultation, onCreateConsent, onCreatePrescription, availableDrugs }) => {
  return (
    <Modal
      animationType="fade"
      transparent={true}
      visible={isVisible}
      onRequestClose={onClose}
    >
      <View style={styles.modalOverlay}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalContainer}
        >
          {type === 'newRecord' && <NewRecordForm onClose={onClose} onSubmit={onCreateRecord} />}
          {type === 'newCareSheet' && <NewCareSheetForm onClose={onClose} onSubmit={onCreateCareSheet} />}
          {type === 'newConsultation' && <NewConsultationForm onClose={onClose} onSubmit={onCreateConsultation} />}
          {type === 'newConsent' && <NewConsentForm onClose={onClose} onSubmit={onCreateConsent} />}
          {type === 'newPrescription' && <NewPrescriptionForm onClose={onClose} onSubmit={onCreatePrescription} availableDrugs={availableDrugs} />}
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
};

// Form Components
const NewRecordForm = ({ onClose, onSubmit }) => {
  const [formData, setFormData] = useState({
    patientId: '',
    patientName: '',
    gender: '',
    age: '',
    bhytNumber: '',
    admissionType: 'Ngoại trú',
    department: 'Khoa Ung Thư Não',
    paymentMethod: '',
    doctorInCharge: '',
    diagnosis: '',
    treatmentPlan: '',
  });

  const handleSubmit = () => {
    if (!formData.patientId || !formData.patientName || !formData.age || !formData.diagnosis || !formData.doctorInCharge) {
      Alert.alert('Lỗi', 'Vui lòng điền đầy đủ thông tin bắt buộc!');
      return;
    }
    // Ô giới tính / thanh toán để trống thì không gửi (BE để trống giới tính, thanh toán theo mặc định của viện)
    const { bhytNumber, ...payload } = formData;
    if (!String(payload.gender || '').trim()) delete payload.gender;
    if (!String(payload.paymentMethod || '').trim()) delete payload.paymentMethod;
    onSubmit({ ...payload, age: Number(formData.age) });
  };


  return (
    <View style={styles.formContainer}>
      <View style={styles.modalHeader}>
        <Text style={styles.modalTitle}>Tạo Hồ sơ bệnh án mới</Text>
        <TouchableOpacity onPress={onClose} style={styles.closeButton}>
          <X size={20} color="#64748B" />
        </TouchableOpacity>
      </View>
      <ScrollView style={styles.formScroll} showsVerticalScrollIndicator={false}>
        <FormField
          label="Mã bệnh nhân"
          placeholder="VD: PT-1234"
          value={formData.patientId}
          onChangeText={(text) => setFormData({ ...formData, patientId: text })}
        />
        <FormField
          label="Họ tên bệnh nhân"
          placeholder="Nguyễn Văn A"
          value={formData.patientName}
          onChangeText={(text) => setFormData({ ...formData, patientName: text })}
        />
        <FormField
          label="Giới tính"
          placeholder="Nam/Nữ"
          value={formData.gender}
          onChangeText={(text) => setFormData({ ...formData, gender: text })}
        />
        <FormField
          label="Tuổi"
          placeholder="45"
          keyboardType="numeric"
          value={formData.age}
          onChangeText={(text) => setFormData({ ...formData, age: text })}
        />
        {/* BHYT removed for privacy regulations */}
        <FormField
          label="Khoa khám"
          placeholder="Khoa Ung Thư Não"
          value={formData.department}
          onChangeText={(text) => setFormData({ ...formData, department: text })}
        />
        <FormField
          label="Loại khám"
          placeholder="Nội trú/Ngoại trú"
          value={formData.admissionType}
          onChangeText={(text) => setFormData({ ...formData, admissionType: text })}
        />
        <FormField
          label="Phương thức thanh toán"
          placeholder={isFeatureEnabled('bhyt') ? 'BHYT/Viện phí/Dịch vụ' : 'Viện phí/Dịch vụ (để trống nếu chưa rõ)'}
          value={formData.paymentMethod}
          onChangeText={(text) => setFormData({ ...formData, paymentMethod: text })}
        />
        <FormField
          label="Bác sĩ phụ trách"
          placeholder="Tên bác sĩ"
          value={formData.doctorInCharge}
          onChangeText={(text) => setFormData({ ...formData, doctorInCharge: text })}
        />
        <FormField
          label="Chẩn đoán"
          placeholder="VD: U nguyên bào thần kinh đệm (Glioblastoma)..."
          multiline
          value={formData.diagnosis}
          onChangeText={(text) => setFormData({ ...formData, diagnosis: text })}
        />
        <FormField
          label="Kế hoạch điều trị"
          placeholder="Kế hoạch điều trị..."
          multiline
          value={formData.treatmentPlan}
          onChangeText={(text) => setFormData({ ...formData, treatmentPlan: text })}
        />
      </ScrollView>
      <View style={styles.modalFooter}>
        <TouchableOpacity style={styles.cancelButton} onPress={onClose}>
          <Text style={styles.cancelButtonText}>Hủy</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.primaryButton} onPress={handleSubmit}>
          <Text style={styles.primaryButtonText}>Tạo hồ sơ</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const SectionLabel = ({ icon: Icon, title, color = Colors.brandGreen }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16, marginBottom: 8, paddingBottom: 6, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }}>
    <Icon size={15} color={color} />
    <Text style={{ fontSize: 13, fontWeight: '700', color: color }}>{title}</Text>
  </View>
);

const NewCareSheetForm = ({ onClose, onSubmit }) => {
  // ── Base vitals ──
  const [careLevel, setCareLevel] = useState('1');
  const [pulse, setPulse] = useState('');
  const [bloodPressure, setBloodPressure] = useState('');
  const [temperature, setTemperature] = useState('');
  const [respiratoryRate, setRespiratoryRate] = useState('');
  const [spo2, setSpo2] = useState('');
  const [nurse, setNurse] = useState('');
  const [progressNotes, setProgressNotes] = useState('');
  const [careActions, setCareActions] = useState('');

  // ── UC-NUR-04: Glasgow Coma Scale (Khởi tạo trống) ──
  const [gcsEye, setGcsEye] = useState('');    // E1-4
  const [gcsVerbal, setGcsVerbal] = useState(''); // V1-5
  const [gcsMotor, setGcsMotor] = useState('');   // M1-6
  const hasGcs = (parseInt(gcsEye) || 0) > 0 || (parseInt(gcsVerbal) || 0) > 0 || (parseInt(gcsMotor) || 0) > 0;
  const gcsTotal = (parseInt(gcsEye)||0) + (parseInt(gcsVerbal)||0) + (parseInt(gcsMotor)||0);
  const gcsClassification = !hasGcs ? 'Chưa nhập điểm GCS' : gcsTotal <= 8 ? 'Hôn mê sâu / Nguy kịch ⚠️' : gcsTotal <= 12 ? 'Hôn mê vừa' : gcsTotal <= 14 ? 'Hôn mê nhẹ / Lú lẫn' : 'Tỉnh táo / Tri giác tốt';
  const gcsCritical = hasGcs && gcsTotal <= 8;

  // ── UC-NUR-04: Pupil Reflex (Khởi tạo trống) ──
  const [pupilLeftSize, setPupilLeftSize] = useState('');
  const [pupilRightSize, setPupilRightSize] = useState('');
  const [pupilLeftReflex, setPupilLeftReflex] = useState('+');
  const [pupilRightReflex, setPupilRightReflex] = useState('+');
  const [pupilShape, setPupilShape] = useState('');

  // ── UC-NUR-04: Surgical Drainage (Khởi tạo trống) ──
  const [drainageSite, setDrainageSite] = useState('');
  const [drainageVolume, setDrainageVolume] = useState('');
  const [drainageColor, setDrainageColor] = useState('');
  const [drainageCondition, setDrainageCondition] = useState('');

  // ── UC-NUR-04: Fluid Infusions (Khởi tạo mảng trống) ──
  const [fluidInfusions, setFluidInfusions] = useState([]);

  const updateFluid = (idx, field, val) => {
    setFluidInfusions(prev => prev.map((f, i) => i === idx ? { ...f, [field]: val } : f));
  };
  const addFluidRow = () => setFluidInfusions(prev => [...prev, { fluidName: '', volume: '', rate: '', status: 'đang truyền' }]);
  const removeFluidRow = (idx) => setFluidInfusions(prev => prev.filter((_, i) => i !== idx));

  const handleSubmit = () => {
    if (!pulse || !bloodPressure || !temperature || !respiratoryRate || !spo2 || !progressNotes || !nurse) {
      Alert.alert('Lỗi', 'Vui lòng nhập đầy đủ các chỉ số sinh hiệu và diễn biến bệnh!');
      return;
    }
    const assessment = buildCareAssessment({
      careLevel, gcsEye, gcsVerbal, gcsMotor,
      pupilLeftSize, pupilRightSize, pupilLeftReflex, pupilRightReflex, pupilShape,
      drainageSite, drainageVolume, drainageColor, drainageCondition, fluidInfusions,
    });
    if (assessment.error) {
      Alert.alert('Lỗi', assessment.error);
      return;
    }
    const payload = {
      ...assessment.value,
      pulse: Number(pulse),
      bloodPressure,
      temperature: Number(temperature),
      respiratoryRate: Number(respiratoryRate),
      spo2: Number(spo2),
      nurse,
      progressNotes,
      careActions,
    };
    onSubmit(payload);
  };


  const REFLEX_OPTIONS = ['+', 'chậm', '-'];
  const FLUID_STATUSES = ['đang truyền', 'đã hoàn thành', 'tạm dừng'];

  return (
    <View style={styles.formContainer}>
      <View style={styles.modalHeader}>
        <Text style={styles.modalTitle}>🏥 Phiếu Chăm sóc Điều dưỡng</Text>
        <TouchableOpacity onPress={onClose} style={styles.closeButton}>
          <X size={20} color="#64748B" />
        </TouchableOpacity>
      </View>
      <ScrollView style={styles.formScroll} showsVerticalScrollIndicator={false}>

        {/* ── SECTION 1: Sinh hiệu ── */}
        <SectionLabel icon={HeartPulse} title="1. Sinh hiệu lâm sàng (Vital Signs)" color="#DC2626" />
        <FormField label="Cấp chăm sóc (1-3)" placeholder="1" keyboardType="numeric" value={String(careLevel)} onChangeText={setCareLevel} />
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <FormField label="Mạch (lần/phút) *" placeholder="78" keyboardType="numeric" value={pulse} onChangeText={setPulse} />
          </View>
          <View style={{ flex: 1 }}>
            <FormField label="Huyết áp (mmHg) *" placeholder="120/80" value={bloodPressure} onChangeText={setBloodPressure} />
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <FormField label="Nhiệt độ (°C) *" placeholder="36.8" keyboardType="decimal-pad" value={temperature} onChangeText={setTemperature} />
          </View>
          <View style={{ flex: 1 }}>
            <FormField label="Nhịp thở (lần/phút) *" placeholder="18" keyboardType="numeric" value={respiratoryRate} onChangeText={setRespiratoryRate} />
          </View>
          <View style={{ flex: 1 }}>
            <FormField label="SpO2 (%) *" placeholder="98" keyboardType="numeric" value={spo2} onChangeText={setSpo2} />
          </View>
        </View>
        <FormField label="Điều dưỡng thực hiện *" placeholder="Họ tên điều dưỡng" value={nurse} onChangeText={setNurse} />

        {/* ── SECTION 2: GCS (Glasgow) ── */}
        <SectionLabel icon={Brain} title="2. Tri giác — Thang điểm Hôn mê Glasgow (GCS)" color="#7C3AED" />
        <View style={{ backgroundColor: gcsCritical ? '#FEF2F2' : '#F5F3FF', borderRadius: 10, padding: 12, marginBottom: 8 }}>
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#4C1D95', marginBottom: 4 }}>👁 Mở mắt (E) 1–4</Text>
              <TextInput
                style={[styles.textInput, { textAlign: 'center', fontWeight: 'bold' }]}
                placeholder="4"
                keyboardType="numeric"
                value={gcsEye}
                onChangeText={v => setGcsEye(v.replace(/[^1-4]/g, '').slice(0,1))}
                maxLength={1}
              />
              <Text style={{ fontSize: 9, color: '#6D28D9', textAlign: 'center', marginTop: 2 }}>1=Không • 4=Tự nhiên</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#4C1D95', marginBottom: 4 }}>🗣 Lời nói (V) 1–5</Text>
              <TextInput
                style={[styles.textInput, { textAlign: 'center', fontWeight: 'bold' }]}
                placeholder="5"
                keyboardType="numeric"
                value={gcsVerbal}
                onChangeText={v => {
                  const n = parseInt(v);
                  if (!v) { setGcsVerbal(''); return; }
                  if (n >= 1 && n <= 5) setGcsVerbal(String(n));
                }}
                maxLength={1}
              />
              <Text style={{ fontSize: 9, color: '#6D28D9', textAlign: 'center', marginTop: 2 }}>1=Không • 5=Định hướng</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#4C1D95', marginBottom: 4 }}>💪 Vận động (M) 1–6</Text>
              <TextInput
                style={[styles.textInput, { textAlign: 'center', fontWeight: 'bold' }]}
                placeholder="6"
                keyboardType="numeric"
                value={gcsMotor}
                onChangeText={v => {
                  const n = parseInt(v);
                  if (!v) { setGcsMotor(''); return; }
                  if (n >= 1 && n <= 6) setGcsMotor(String(n));
                }}
                maxLength={1}
              />
              <Text style={{ fontSize: 9, color: '#6D28D9', textAlign: 'center', marginTop: 2 }}>1=Không • 6=Theo lệnh</Text>
            </View>
          </View>
          <View style={{ backgroundColor: !hasGcs ? '#64748B' : gcsCritical ? '#DC2626' : '#7C3AED', borderRadius: 8, padding: 10, alignItems: 'center' }}>
            <Text style={{ fontSize: 18, fontWeight: '900', color: '#fff' }}>Tổng GCS: {hasGcs ? `${gcsTotal} / 15` : '— / 15'}</Text>
            <Text style={{ fontSize: 12, color: '#E9D5FF', marginTop: 2 }}>{gcsClassification}</Text>
            {gcsCritical && <Text style={{ fontSize: 11, color: '#FCA5A5', marginTop: 4 }}>⚠️ Nguy kịch: GCS ≤ 8 — Cần thông báo Bác sĩ ngay!</Text>}
          </View>
        </View>

        {/* ── SECTION 3: Phản xạ đồng tử ── */}
        <SectionLabel icon={Eye} title="3. Phản xạ đồng tử" color="#0891B2" />
        <View style={{ backgroundColor: '#F0F9FF', borderRadius: 10, padding: 12, marginBottom: 8 }}>
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 10 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#0E7490', marginBottom: 6 }}>MẮT TRÁI</Text>
              <Text style={{ fontSize: 11, color: '#0E7490', marginBottom: 3 }}>Kích thước (mm)</Text>
              <TextInput style={styles.textInput} placeholder="2.5" keyboardType="decimal-pad" value={pupilLeftSize} onChangeText={setPupilLeftSize} />
              <Text style={{ fontSize: 11, color: '#0E7490', marginBottom: 3, marginTop: 6 }}>Phản xạ ánh sáng</Text>
              <View style={{ flexDirection: 'row', gap: 4 }}>
                {REFLEX_OPTIONS.map(opt => (
                  <TouchableOpacity key={opt} onPress={() => setPupilLeftReflex(opt)}
                    style={{ flex: 1, paddingVertical: 6, borderRadius: 6, alignItems: 'center', backgroundColor: pupilLeftReflex === opt ? '#0E7490' : '#E0F2FE', borderWidth: 1, borderColor: pupilLeftReflex === opt ? '#0E7490' : '#BAE6FD' }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: pupilLeftReflex === opt ? '#fff' : '#0E7490' }}>{opt}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
            <View style={{ width: 1, backgroundColor: '#BAE6FD' }} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#0E7490', marginBottom: 6 }}>MẮT PHẢI</Text>
              <Text style={{ fontSize: 11, color: '#0E7490', marginBottom: 3 }}>Kích thước (mm)</Text>
              <TextInput style={styles.textInput} placeholder="2.5" keyboardType="decimal-pad" value={pupilRightSize} onChangeText={setPupilRightSize} />
              <Text style={{ fontSize: 11, color: '#0E7490', marginBottom: 3, marginTop: 6 }}>Phản xạ ánh sáng</Text>
              <View style={{ flexDirection: 'row', gap: 4 }}>
                {REFLEX_OPTIONS.map(opt => (
                  <TouchableOpacity key={opt} onPress={() => setPupilRightReflex(opt)}
                    style={{ flex: 1, paddingVertical: 6, borderRadius: 6, alignItems: 'center', backgroundColor: pupilRightReflex === opt ? '#0E7490' : '#E0F2FE', borderWidth: 1, borderColor: pupilRightReflex === opt ? '#0E7490' : '#BAE6FD' }}>
                    <Text style={{ fontSize: 12, fontWeight: '700', color: pupilRightReflex === opt ? '#fff' : '#0E7490' }}>{opt}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </View>
          <Text style={{ fontSize: 11, color: '#0E7490', marginBottom: 3 }}>Hình dạng đồng tử</Text>
          <TextInput style={styles.textInput} placeholder="Tròn đều 2 bên / Không đều / Giãn" value={pupilShape} onChangeText={setPupilShape} />
        </View>

        {/* ── SECTION 4: Dịch dẫn lưu phẫu thuật sọ não ── */}
        <SectionLabel icon={Droplets} title="4. Dịch dẫn lưu phẫu thuật sọ não" color="#D97706" />
        <View style={{ backgroundColor: '#FFFBEB', borderRadius: 10, padding: 12, marginBottom: 8 }}>
          <FormField label="Vị trí dẫn lưu" placeholder="VD: EVD não thất, Ngoài màng cứng, Hố mổ..." value={drainageSite} onChangeText={setDrainageSite} />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <FormField label="Thể tích (ml)" placeholder="40" keyboardType="numeric" value={drainageVolume} onChangeText={setDrainageVolume} />
            </View>
            <View style={{ flex: 2 }}>
              <FormField label="Màu sắc / Tính chất" placeholder="Hồng nhạt / Trong / Đục vàng" value={drainageColor} onChangeText={setDrainageColor} />
            </View>
          </View>
          <FormField label="Tình trạng chân dẫn lưu" placeholder="Chân ống khô ráo, cố định tốt" value={drainageCondition} onChangeText={setDrainageCondition} />
        </View>

        {/* ── SECTION 5: Lịch truyền dịch ── */}
        <SectionLabel icon={Activity} title="5. Lịch truyền dịch" color="#2563EB" />
        <View style={{ backgroundColor: '#EFF6FF', borderRadius: 10, padding: 12, marginBottom: 8 }}>
          {fluidInfusions.length === 0 ? (
            <View style={{ paddingVertical: 12, alignItems: 'center' }}>
              <Text style={{ fontSize: 12, color: '#64748B', fontStyle: 'italic', textAlign: 'center' }}>
                Chưa có chai truyền dịch nào. Bấm nút "+ Thêm dịch truyền" bên dưới để nhập.
              </Text>
            </View>
          ) : (
            fluidInfusions.map((inf, idx) => (
            <View key={idx} style={{ marginBottom: 12, borderBottomWidth: idx < fluidInfusions.length - 1 ? 1 : 0, borderBottomColor: '#BFDBFE', paddingBottom: 12 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#1E3A8A' }}>Chai #{idx + 1}</Text>
                <TouchableOpacity onPress={() => removeFluidRow(idx)}>
                  <X size={14} color='#DC2626' />
                </TouchableOpacity>
              </View>
              <FormField label="Tên dịch / Thuốc" placeholder="Mannitol 20%, NaCl 0.9%, Ringer..." value={inf.fluidName} onChangeText={v => updateFluid(idx, 'fluidName', v)} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FormField label="Thể tích (ml)" placeholder="500" keyboardType="numeric" value={inf.volume} onChangeText={v => updateFluid(idx, 'volume', v)} />
                </View>
                <View style={{ flex: 2 }}>
                  <FormField label="Tốc độ truyền" placeholder="40 giọt/phút hoặc 80ml/h" value={inf.rate} onChangeText={v => updateFluid(idx, 'rate', v)} />
                </View>
              </View>
              <Text style={{ fontSize: 11, fontWeight: '600', color: '#1E40AF', marginBottom: 4 }}>Trạng thái</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {FLUID_STATUSES.map(st => (
                  <TouchableOpacity key={st} onPress={() => updateFluid(idx, 'status', st)}
                    style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, backgroundColor: inf.status === st ? '#2563EB' : '#DBEAFE', borderWidth: 1, borderColor: inf.status === st ? '#2563EB' : '#93C5FD' }}>
                    <Text style={{ fontSize: 10, fontWeight: '700', color: inf.status === st ? '#fff' : '#1E40AF' }}>{st}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )))}
          <TouchableOpacity onPress={addFluidRow} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'center', paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: '#3B82F6', borderStyle: 'dashed' }}>
            <Plus size={14} color='#2563EB' />
            <Text style={{ fontSize: 12, color: '#2563EB', fontWeight: '600' }}>Thêm dịch truyền</Text>
          </TouchableOpacity>
        </View>

        {/* ── SECTION 6: Diễn biến & Hành động ── */}
        <SectionLabel icon={Stethoscope} title="6. Diễn biến & Hành động chăm sóc" color={Colors.brandGreen} />
        <FormField
          label="Diễn biến bệnh *"
          placeholder="Mô tả diễn biến lâm sàng trong ca trực..."
          multiline
          value={progressNotes}
          onChangeText={setProgressNotes}
        />
        <FormField
          label="Hành động chăm sóc"
          placeholder="Các biện pháp điều dưỡng đã thực hiện..."
          multiline
          value={careActions}
          onChangeText={setCareActions}
        />
      </ScrollView>
      <View style={styles.modalFooter}>
        <TouchableOpacity style={styles.cancelButton} onPress={onClose}>
          <Text style={styles.cancelButtonText}>Hủy</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.primaryButton, gcsCritical && { backgroundColor: '#DC2626' }]} onPress={handleSubmit}>
          <Text style={styles.primaryButtonText}>{gcsCritical ? '🚨 Lưu phiếu (GCS NGUY KỊCH)' : 'Lưu phiếu chăm sóc'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const NewConsultationForm = ({ onClose, onSubmit }) => {
  const [formData, setFormData] = useState({
    meetingDate: new Date().toISOString().split('T')[0],
    participants: '',
    clinicalSummary: '',
    diagnosis: '',
    treatmentConclusion: '',
  });

  const handleSubmit = () => {
    if (!formData.participants || !formData.clinicalSummary || !formData.diagnosis || !formData.treatmentConclusion) {
      Alert.alert('Lỗi', 'Vui lòng nhập đầy đủ thông tin hội chẩn!');
      return;
    }
    onSubmit({
      ...formData,
      participants: formData.participants.split(',').map(p => p.trim()).filter(p => p),
    });
  };


  return (
    <View style={styles.formContainer}>
      <View style={styles.modalHeader}>
        <Text style={styles.modalTitle}>Tạo Biên bản hội chẩn</Text>
        <TouchableOpacity onPress={onClose} style={styles.closeButton}>
          <X size={20} color="#64748B" />
        </TouchableOpacity>
      </View>
      <ScrollView style={styles.formScroll} showsVerticalScrollIndicator={false}>
        <FormField
          label="Ngày hội chẩn"
          placeholder="YYYY-MM-DD"
          value={formData.meetingDate}
          onChangeText={(text) => setFormData({ ...formData, meetingDate: text })}
        />
        <FormField
          label="Danh sách bác sĩ tham gia (phân cách bằng dấu phẩy)"
          placeholder="Bs. A, Bs. B, Bs. C"
          multiline
          value={formData.participants}
          onChangeText={(text) => setFormData({ ...formData, participants: text })}
        />
        <FormField
          label="Tóm tắt lâm sàng"
          placeholder="Tóm tắt tình trạng bệnh..."
          multiline
          value={formData.clinicalSummary}
          onChangeText={(text) => setFormData({ ...formData, clinicalSummary: text })}
        />
        <FormField
          label="Kết luận chẩn đoán"
          placeholder="Kết luận hội chẩn..."
          multiline
          value={formData.diagnosis}
          onChangeText={(text) => setFormData({ ...formData, diagnosis: text })}
        />
        <FormField
          label="Hướng điều trị"
          placeholder="Phương án điều trị..."
          multiline
          value={formData.treatmentConclusion}
          onChangeText={(text) => setFormData({ ...formData, treatmentConclusion: text })}
        />
      </ScrollView>
      <View style={styles.modalFooter}>
        <TouchableOpacity style={styles.cancelButton} onPress={onClose}>
          <Text style={styles.cancelButtonText}>Hủy</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.primaryButton} onPress={handleSubmit}>
          <Text style={styles.primaryButtonText}>Lưu biên bản</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const NewConsentForm = ({ onClose, onSubmit }) => {
  const [formData, setFormData] = useState({
    procedureName: '',
    risks: '',
    doctorExplanation: '',
  });

  const handleSubmit = () => {
    if (!formData.procedureName || !formData.risks || !formData.doctorExplanation) {
      Alert.alert('Lỗi', 'Vui lòng nhập đầy đủ thông tin!');
      return;
    }
    onSubmit(formData);
  };

  return (
    <View style={styles.formContainer}>
      <View style={styles.modalHeader}>
        <Text style={styles.modalTitle}>Tạo Giấy cam đoan</Text>
        <TouchableOpacity onPress={onClose} style={styles.closeButton}>
          <X size={20} color="#64748B" />
        </TouchableOpacity>
      </View>
      <ScrollView style={styles.formScroll} showsVerticalScrollIndicator={false}>
        <FormField
          label="Tên thủ thuật/phẫu thuật"
          placeholder="Phẫu thuật..."
          value={formData.procedureName}
          onChangeText={(text) => setFormData({ ...formData, procedureName: text })}
        />
        <FormField
          label="Nguy cơ có thể gặp"
          placeholder="Mô tả các nguy cơ..."
          multiline
          value={formData.risks}
          onChangeText={(text) => setFormData({ ...formData, risks: text })}
        />
        <FormField
          label="Giải thích của bác sĩ"
          placeholder="Giải thích về thủ thuật..."
          multiline
          value={formData.doctorExplanation}
          onChangeText={(text) => setFormData({ ...formData, doctorExplanation: text })}
        />
      </ScrollView>
      <View style={styles.modalFooter}>
        <TouchableOpacity style={styles.cancelButton} onPress={onClose}>
          <Text style={styles.cancelButtonText}>Hủy</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.primaryButton} onPress={handleSubmit}>
          <Text style={styles.primaryButtonText}>Tạo giấy cam đoan</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const EMR_OVERRIDE_CATEGORIES = [
  { id: 'BENEFIT_EXCEEDS_RISK', label: 'Lợi ích > Nguy cơ lâm sàng' },
  { id: 'ACUTE_EMERGENCY', label: 'Cấp cứu tối khẩn cấp' },
  { id: 'TOLERATED_PREVIOUSLY', label: 'Đã dung nạp tốt trước đó' },
  { id: 'ALTERNATIVE_UNAVAILABLE', label: 'Không có thuốc thay thế' },
  { id: 'SPECIALIST_CONSULTED', label: 'Đã hội chẩn chuyên khoa' },
  { id: 'CLOSE_MONITORING_PLANNED', label: 'Theo dõi sát sau 48h' },
  { id: 'PATIENT_INFORMED_CONSENT', label: 'BN/Gia đình đã cam kết' },
  { id: 'OTHER', label: 'Lý do chuyên môn khác' },
];

const NewPrescriptionForm = ({ onClose, onSubmit, availableDrugs }) => {
  const [formData, setFormData] = useState({
    diagnosis: '',
    note: '',
  });
  const [drugs, setDrugs] = useState([{ drugId: '', name: '', quantity: '', unit: '', usage: '' }]);
  const [submitting, setSubmitting] = useState(false);
  const [safetyWarning, setSafetyWarning] = useState(null);
  const [overrideCategory, setOverrideCategory] = useState('BENEFIT_EXCEEDS_RISK');
  const [overrideReason, setOverrideReason] = useState('');

  const handleSubmit = async () => {
    if (!formData.diagnosis || drugs.some(d => !d.name || !d.quantity || !(Number(d.quantity) > 0))) {
      Alert.alert('Lỗi', 'Vui lòng nhập chẩn đoán và thông tin thuốc (tên, số lượng > 0).');
      return;
    }
    if (safetyWarning) {
      const cleanOver = overrideReason.trim();
      const isRep = /(.)\1{4,}/.test(cleanOver);
      const words = cleanOver.split(/\s+/).filter((w) => w.length > 1);
      if (cleanOver.length < 15 || isRep || words.length < 3) {
        Alert.alert('Thiếu giải trình lâm sàng', 'Vui lòng nhập giải trình chuyên môn hợp lệ (tối thiểu 15 ký tự, 3 từ trở lên, không lặp ký tự vô nghĩa).');
        return;
      }
    }
    setSubmitting(true);
    try {
      const res = await onSubmit({
        ...formData,
        drugs: drugs.map(d => ({ ...d, quantity: Number(d.quantity) })),
        ...(safetyWarning ? { overrideCategory, overrideReason: overrideReason.trim() } : {}),
      });
      if (res?.requiresOverride) {
        setSafetyWarning({
          message: res.message || 'Đơn thuốc có cảnh báo tương tác / chống chỉ định nghiêm trọng.',
          warnings: res.safetyCheck?.warnings || [],
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const updateDrug = (index, field, value) => {
    const newDrugs = [...drugs];
    newDrugs[index][field] = value;
    if (field === 'drugId') {
       const selected = availableDrugs.find(ad => ad._id === value);
       if (selected) {
         newDrugs[index].name = selected.name;
         newDrugs[index].unit = selected.stock?.unit || selected.unit || 'Viên';
       }
    }
    setDrugs(newDrugs);
  };

  return (
    <View style={styles.formContainer}>
      <View style={styles.modalHeader}>
        <Text style={styles.modalTitle}>Kê đơn thuốc</Text>
        <TouchableOpacity onPress={onClose} style={styles.closeButton}>
          <X size={20} color="#64748B" />
        </TouchableOpacity>
      </View>
      <ScrollView style={styles.formScroll} showsVerticalScrollIndicator={false}>
        <FormField label="Chẩn đoán" placeholder="VD: U nguyên bào thần kinh đệm (Glioblastoma) / Phù não quanh u" value={formData.diagnosis} onChangeText={t => setFormData({...formData, diagnosis: t})} />
        
        <Text style={{ fontWeight: 'bold', fontSize: 14, color: '#374151', marginVertical: 10 }}>Danh sách thuốc</Text>
        {drugs.map((d, index) => (
          <View key={index} style={{ borderWidth: 1, borderColor: '#E2E8F0', padding: 10, borderRadius: 8, marginBottom: 10 }}>
            <Text style={{ fontSize: 12, color: '#64748B', marginBottom: 4 }}>Chọn thuốc từ kho</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
              {availableDrugs.map(ad => (
                 <TouchableOpacity 
                   key={ad._id} 
                   style={{ padding: 8, backgroundColor: d.drugId === ad._id ? Colors.brandGreen : '#F1F5F9', borderRadius: 6, marginRight: 8 }}
                   onPress={() => updateDrug(index, 'drugId', ad._id)}
                 >
                   <Text style={{ color: d.drugId === ad._id ? '#FFF' : '#374151', fontSize: 12 }}>{ad.name}</Text>
                 </TouchableOpacity>
              ))}
            </ScrollView>
            <FormField label="Tên thuốc" value={d.name} onChangeText={t => updateDrug(index, 'name', t)} />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}><FormField label="Số lượng" keyboardType="numeric" value={d.quantity} onChangeText={t => updateDrug(index, 'quantity', t)} /></View>
              <View style={{ flex: 1 }}><FormField label="Đơn vị" value={d.unit} onChangeText={t => updateDrug(index, 'unit', t)} /></View>
            </View>
            <FormField label="Cách dùng" placeholder="VD: Ngày 2 lần, mỗi lần 1 viên sau ăn" value={d.usage} onChangeText={t => updateDrug(index, 'usage', t)} />
            {drugs.length > 1 && (
              <TouchableOpacity onPress={() => setDrugs(drugs.filter((_, i) => i !== index))} style={{ alignSelf: 'flex-end', marginTop: 5 }}>
                <Text style={{ color: '#B91C1C', fontSize: 12, fontWeight: 'bold' }}>Xóa thuốc này</Text>
              </TouchableOpacity>
            )}
          </View>
        ))}
        <TouchableOpacity onPress={() => setDrugs([...drugs, { drugId: '', name: '', quantity: '', unit: '', usage: '' }])} style={{ padding: 10, backgroundColor: '#EFF6FF', borderRadius: 8, alignItems: 'center', marginBottom: 10 }}>
          <Text style={{ color: '#3B82F6', fontWeight: '600' }}>+ Thêm thuốc khác</Text>
        </TouchableOpacity>
        
        <FormField label="Ghi chú" placeholder="Ghi chú thêm..." value={formData.note} onChangeText={t => setFormData({...formData, note: t})} />

        {safetyWarning && (
          <View style={{ marginTop: 10, padding: 12, backgroundColor: '#FEF2F2', borderRadius: 10, borderWidth: 1, borderColor: '#EF4444' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
              <AlertTriangle size={15} color="#DC2626" />
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#B91C1C', flex: 1 }}>
                CẢNH BÁO AN TOÀN DƯỢC — CẦN XÁC NHẬN GHI ĐÈ
              </Text>
            </View>
            <Text style={{ fontSize: 12, color: '#7F1D1D', marginBottom: 6 }}>{safetyWarning.message}</Text>
            {Array.isArray(safetyWarning.warnings) && safetyWarning.warnings.map((w, idx) => (
              <Text key={idx} style={{ fontSize: 11, color: '#991B1B', marginBottom: 3 }}>
                • [{w.severity || 'HIGH'}] {w.message || w.description || w.drugName}
              </Text>
            ))}
            <Text style={{ fontSize: 11, fontWeight: '700', color: '#334155', marginTop: 6, marginBottom: 4 }}>Nhóm lý do lâm sàng *</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {EMR_OVERRIDE_CATEGORIES.map((cat) => (
                <TouchableOpacity
                  key={cat.id}
                  onPress={() => setOverrideCategory(cat.id)}
                  style={{
                    paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#DC2626',
                    backgroundColor: overrideCategory === cat.id ? '#DC2626' : '#FFFFFF',
                  }}
                >
                  <Text style={{ fontSize: 10, fontWeight: '700', color: overrideCategory === cat.id ? '#FFFFFF' : '#DC2626' }}>
                    {cat.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <FormField
              label="Giải trình chuyên môn (tối thiểu 15 ký tự, 3 từ) *"
              placeholder="VD: Đã hội chẩn chuyên khoa và lập kế hoạch theo dõi sát..."
              multiline
              value={overrideReason}
              onChangeText={setOverrideReason}
            />
          </View>
        )}
      </ScrollView>
      <View style={styles.modalFooter}>
        <TouchableOpacity style={styles.cancelButton} onPress={onClose}><Text style={styles.cancelButtonText}>Hủy</Text></TouchableOpacity>
        <TouchableOpacity style={[styles.primaryButton, submitting && { opacity: 0.6 }]} onPress={handleSubmit} disabled={submitting}>
          <Text style={styles.primaryButtonText}>{submitting ? 'Đang lưu...' : safetyWarning ? 'Xác nhận ghi đè & Lưu đơn' : 'Lưu đơn thuốc'}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const FormField = ({ label, placeholder, keyboardType, multiline, value, onChangeText }) => (
  <View style={styles.formField}>
    <Text style={styles.fieldLabel}>{label}</Text>
    <TextInput
      style={[styles.textInput, multiline && styles.textInputMultiline]}
      placeholder={placeholder}
      placeholderTextColor={Colors.secondary}
      keyboardType={keyboardType}
      multiline={multiline}
      value={value}
      onChangeText={onChangeText}
    />
  </View>
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F3F7FC',
  },
  emrPage: { padding: 28, paddingBottom: 56, maxWidth: 1360, width: '100%', alignSelf: 'center', gap: 18 },
  mainContent: { flex: 1 },
  contextBar: { backgroundColor: Colors.brandGreenSoft, borderWidth: 1, borderColor: '#BFE5D6', borderRadius: 14, marginBottom: 14 },
  contextInner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 10, paddingHorizontal: 16 },
  contextText: { flex: 1, fontSize: 14, color: Colors.slateMuted },
  contextName: { fontWeight: '700', color: Colors.brandNavy },
  contextAction: { fontSize: 14, fontWeight: '600', color: Colors.brandGreen },
  scrollContainer: { paddingTop: 4 },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 50,
  },
  loadingText: {
    marginTop: 12,
    fontSize: 14,
    color: '#64748B',
  },
  tabContainer: {
    width: '100%',
  },
  tabHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
  },
  headerActions: {
    flexDirection: 'row',
    gap: 10,
  },
  tabTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: Colors.brandNavy,
  },
  actionButton: {
    backgroundColor: Colors.brandGreen,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 10,
    shadowColor: Colors.brandGreen,
    shadowOpacity: 0.2,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 3,
  },
  refreshButton: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  refreshButtonText: {
    fontSize: 16,
  },
  actionButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 20,
  },
  searchIcon: {
    fontSize: 18,
    marginRight: 10,
    color: Colors.secondary,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: Colors.brandNavy,
  },
  listContainer: {
    gap: 14,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    padding: 18,
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 8,
    elevation: 2,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 14,
  },
  patientName: {
    fontSize: 17,
    fontWeight: '700',
    color: Colors.brandNavy,
  },
  patientInfo: {
    fontSize: 13,
    color: '#64748B',
    marginTop: 4,
  },
  badgeContainer: {
    alignItems: 'flex-end',
    gap: 6,
    flexShrink: 0,
  },
  cardHeaderMain: { flex: 1, minWidth: 0 },
  footerItem: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1, minWidth: 0 },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: Colors.border },
  signBtn: { height: 34, paddingHorizontal: 12, borderRadius: 8, backgroundColor: Colors.brandGreen, justifyContent: 'center' },
  signBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  addendumBtn: { height: 34, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: Colors.borderStrong, backgroundColor: Colors.surface, justifyContent: 'center' },
  addendumBtnText: { color: Colors.brandGreen, fontSize: 13, fontWeight: '600' },
  cardFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    paddingTop: 14,
  },
  footerText: {
    fontSize: 13,
    color: '#64748B',
  },
  itemCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 16,
  },
  itemTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.brandNavy,
    marginBottom: 4,
  },
  itemSubtitle: {
    fontSize: 13,
    color: '#64748B',
    marginBottom: 8,
  },
  itemDescription: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 4,
    lineHeight: 16,
  },
  vitalsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  vitalText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
  },
  signatureRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  statusBadge: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 20,
    alignSelf: 'flex-start',
  },
  statusBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: 50,
  },
  emptyIcon: {
    fontSize: 48,
    marginBottom: 12,
  },
  emptyText: {
    fontSize: 15,
    color: '#64748B',
    fontWeight: '500',
    textAlign: 'center',
  },
  // Modal styles
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContainer: {
    width: '100%',
    maxWidth: 650,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    maxHeight: '90%',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowOffset: { width: 0, height: 10 },
    shadowRadius: 30,
    elevation: 20,
  },
  formContainer: {
    flex: 1,
    maxHeight: '100%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  modalTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: Colors.brandNavy,
  },
  closeButton: {
    padding: 4,
  },
  closeButtonText: {
    fontSize: 22,
    color: Colors.secondary,
    fontWeight: '500',
  },
  formScroll: {
    flex: 1,
    paddingHorizontal: 20,
    paddingVertical: 20,
  },
  formField: {
    marginBottom: 18,
  },
  fieldLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#334155',
    marginBottom: 8,
  },
  textInput: {
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: '#FAFAFA',
    fontSize: 15,
    color: Colors.brandNavy,
  },
  textInputMultiline: {
    height: 100,
    textAlignVertical: 'top',
  },
  modalFooter: {
    flexDirection: 'row',
    gap: 14,
    paddingHorizontal: 20,
    paddingVertical: 18,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  cancelButton: {
    flex: 1,
    paddingVertical: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
  },
  cancelButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#64748B',
  },
  primaryButton: {
    flex: 1,
    paddingVertical: 14,
    backgroundColor: '#047857',
    borderRadius: 10,
    alignItems: 'center',
    shadowColor: '#047857',
    shadowOpacity: 0.2,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 3,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  ocrFillBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    backgroundColor: Colors.brandNavy,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#1E293B',
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 2,
  },
  ocrFillBtnText: {
    color: '#4ADE80',
    fontSize: 14,
    fontWeight: 'bold',
  },
});

export default EMRDashboardScreen;
