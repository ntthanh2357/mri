import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  StyleSheet, View, Text, ScrollView, FlatList, TouchableOpacity,
  ActivityIndicator, TextInput, Modal, Alert, Image, Platform, Pressable, useWindowDimensions,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { get, put, post, postFormData } from '../services/api.service';
import { markDomainDirty, useRefreshOnFocus } from '../utils/dataInvalidation';
import { portalLoginRoute } from '../utils/navigationRef';
import { isRateLimitError } from '../utils/apiErrors';
import ResponsiveLayout from '../components/ResponsiveLayout';
import Config from '../constants/config';
import Colors from '../constants/colors';
import MriSafetyCheckModal from '../components/MriSafetyCheckModal';
import MriRescanModal from '../components/MriRescanModal';
import MriCancelModal from '../components/MriCancelModal';
import ContrastConsentReview from '../components/staff/ContrastConsentReview';
import ReceptionQueueBoard from '../components/reception/ReceptionQueueBoard';
import KtvStudyTriagePanel from '../components/ktv/KtvStudyTriagePanel';
import FinalizedSliceGallery from '../components/ktv/FinalizedSliceGallery';
import { consentStatus } from '../utils/signature';
import { prefillFromScreening, screeningBadge } from '../utils/mriScreening';
import ClinicalStatusBadge from '../components/ClinicalStatusBadge';
import PageHeader, { HeaderAction } from '../components/layout/PageHeader';
import PageTabs from '../components/layout/PageTabs';
import { StaffBanner, RECEPTION_IMAGES, BannerStats, PillTabs } from '../components/reception/ReceptionUI';
import { Hourglass as QStatWait, ScanLine as QStatMri, Siren as QStatEmergency, LayoutList as QStatAll, RefreshCw as QBtnRefresh } from 'lucide-react';
import PageContainer from '../components/layout/PageContainer';
import Layout from '../constants/layout';
import { getPaymentGateState } from '../utils/paymentGate';
import { 
  Scan, 
  RotateCcw, 
  CheckCircle2, 
  AlertTriangle, 
  AlertCircle, 
  Activity, 
  ShieldCheck, 
  Clock, 
  CreditCard, 
  FileText, 
  User, 
  Upload, 
  UploadCloud,
  Flame, 
  Eye, 
  Stethoscope,
  Brain,
  Camera,
  XCircle,
  PlusCircle,
  Users,
  Inbox,
  Cpu,
  Pill,
  X,
  Archive,
  Trash2,
  BellRing,
  Image as ImageIcon,
  MoreHorizontal,
  Star,
} from 'lucide-react';

const STATUS_CONFIG = {
  'đang chờ':       { color: '#FEF3C7', text: '#D97706', label: 'Đang chờ' },
  'chờ khám bệnh':  { color: '#E0F2FE', text: '#0284C7', label: 'Chờ khám bệnh' },
  'đang khám':      { color: '#DBEAFE', text: '#2563EB', label: 'Đang khám' },
  'chờ chụp':       { color: '#FDE8FF', text: '#9333EA', label: 'Chờ chụp MRI' },
  'chờ chụp lại':   { color: '#FFEDD5', text: '#EA580C', label: 'Chờ chụp lại' },
  'đang chụp':      { color: '#E0F2FE', text: '#0284C7', label: 'Đang chụp' },
  'đã hủy':         { color: '#FEE2E2', text: '#DC2626', label: 'Đã hủy' },
  'chờ kết quả AI': { color: '#FEF9C3', text: '#CA8A04', label: 'Chờ AI' },
  'lỗi AI':         { color: '#FEE2E2', text: '#B91C1C', label: 'Lỗi AI' },
  'chờ bác sĩ đọc': { color: Colors.brandGreenSoft, text: Colors.brandGreen, label: 'Chờ đọc phim' },
  'hoàn tất':       { color: '#F0FDF4', text: '#059669', label: 'Hoàn tất' },
  'đã đóng':        { color: '#F1F5F9', text: '#64748B', label: 'Đã đóng' },
};

// Cờ trạng thái nhỏ: luôn icon + chữ, màu chữ đạt AA trên nền nhạt
const FLAG_TONES = {
  danger: { bg: Colors.errorBg, fg: Colors.errorText },
  warning: { bg: Colors.warningBg, fg: Colors.warningText },
  success: { bg: Colors.successBg, fg: Colors.successText },
  info: { bg: Colors.infoBg, fg: Colors.infoText },
};
const Flag = ({ tone, icon: Icon, label }) => {
  const t = FLAG_TONES[tone];
  return (
    <View style={[styles.flag, { backgroundColor: t.bg }]}>
      <Icon size={12} color={t.fg} strokeWidth={2.4} />
      <Text style={[styles.flagText, { color: t.fg }]} numberOfLines={1}>{label}</Text>
    </View>
  );
};

const DoctorWorkQueueScreen = ({ navigation, route }) => {
  const [currentMode, setCurrentMode] = useState(route?.params?.tab || 'all');
  const [user, setUser] = useState(route?.params?.user || null);
  const [visits, setVisits] = useState([]);
  const [technicians, setTechnicians] = useState([]);
  const [mriRooms, setMriRooms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('queue'); // 'queue' | 'done'
  const { width: winWidth } = useWindowDimensions();
  const tableLayout = winWidth >= Layout.wide;
  const [menuFor, setMenuFor] = useState(null); // id ca đang mở menu "⋯"
  const [busyVisitId, setBusyVisitId] = useState(null);
  const busyVisitRef = useRef(null);

  useEffect(() => {
    if (route?.params?.tab) {
      setCurrentMode(route.params.tab);
    }
  }, [route?.params?.tab]);

  // MRI Order modal
  const [mriModal, setMriModal] = useState(false);
  const [selectedVisit, setSelectedVisit] = useState(null);
  const [technicianId, setTechnicianId] = useState('');
  const [region, setRegion] = useState('');
  const [clinicalScenario, setClinicalScenario] = useState('initial_diagnosis');
  const [protocolCode, setProtocolCode] = useState('BRAIN_TUMOR_STANDARD');
  const [instructions, setInstructions] = useState('');
  const [requestAi, setRequestAi] = useState(true);
  const [withContrast, setWithContrast] = useState(false);
  const [consentVisit, setConsentVisit] = useState(null); // UC-PAT-06: ca đang xem phiếu cản quang
  const [mriLoading, setMriLoading] = useState(false);

  // Upload modal state
  const [uploadModal, setUploadModal] = useState(false);
  const [activeVisit, setActiveVisit] = useState(null);
  const [uploadedImages, setUploadedImages] = useState([]);
  const [sliceSeriesMeta, setSliceSeriesMeta] = useState([]);
  const [primarySliceIndex, setPrimarySliceIndex] = useState(0);
  const [uploadAiPreview, setUploadAiPreview] = useState(null);
  const [dicomZipFile, setDicomZipFile] = useState(null); // { url, size, filename }
  const [techNotes, setTechNotes] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadingZip, setUploadingZip] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // [THỰC TẾ BV: NGHỊCH LÝ 3] Bảng kiểm An toàn MRI (MRI Safety Screening Checklist)
  const [safetyModal, setSafetyModal] = useState(false);
  const [safetyVisit, setSafetyVisit] = useState(null);
  const [hasPacemakerOrMetal, setHasPacemakerOrMetal] = useState(false);
  const [hasClaustrophobia, setHasClaustrophobia] = useState(false);
  const [hasKidneyDisease, setHasKidneyDisease] = useState(false);
  const [isPregnant, setIsPregnant] = useState(false);
  const [metalDetails, setMetalDetails] = useState('');
  const [safetyNotes, setSafetyNotes] = useState('');
  const [submittingSafety, setSubmittingSafety] = useState(false);
  // Bác sĩ xác nhận an toàn MRI: 'review' (thai kỳ / suy thận có cản quang) hoặc 'override' (Bác sĩ CĐHA, thiết bị MR-conditional)
  const [confirmMode, setConfirmMode] = useState(null);
  const [confirmReason, setConfirmReason] = useState('');
  const [mrDoc, setMrDoc] = useState(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);

  // [THỰC TẾ BV: NGHỊCH LÝ 4] Yêu cầu Chụp lại (Rescan modal)
  const [rescanModal, setRescanModal] = useState(false);
  const [rescanVisit, setRescanVisit] = useState(null);
  const [rescanReason, setRescanReason] = useState('Nhiễu ảnh chuyển động do bệnh nhân cử động đầu (Motion Artifact)');
  const [submittingRescan, setSubmittingRescan] = useState(false);

  // [THỰC TẾ BV: NGHỊCH LÝ 4] Hủy ca chụp MRI (Cancel modal)
  const [cancelModal, setCancelModal] = useState(false);
  const [cancelVisit, setCancelVisit] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [submittingCancel, setSubmittingCancel] = useState(false);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [visitRes, staffRes, roomRes] = await Promise.all([
        get('/api/v1/visits/my-queue'),
        get('/api/v1/visits/staff'),
        get('/api/v1/mri-rooms').catch(() => null),
      ]);
      if (isMountedRef.current) {
        setVisits(visitRes.visits || []);
        setTechnicians(staffRes.technicians || []);
        if (Array.isArray(roomRes?.data)) setMriRooms(roomRes.data);
      }
    } catch (e) {
      console.error('Lỗi nạp dữ liệu hàng đợi:', e);
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!user) {
      get('/auth/me')
        .then(r => {
          if (isMountedRef.current && r?.user) {
            setUser(r.user);
          }
        })
        .catch(err => {
          console.warn('[DoctorWorkQueueScreen] Lỗi xác thực người dùng:', err);
          if (isMountedRef.current) {
            // [FIX 0014] 429 (hệ thống bận) không phải phiên hết hạn — không đá user đi đăng nhập lại
            if (isRateLimitError(err)) {
              Alert.alert(
                'Hệ thống đang bận',
                'Có quá nhiều yêu cầu cùng lúc. Vui lòng chờ vài giây rồi bấm Làm mới.',
                [{ text: 'Đã hiểu' }]
              );
              return;
            }
            Alert.alert(
              'Phiên làm việc hết hạn',
              'Không thể xác thực thông tin tài khoản hoặc phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
              [{ text: 'Đăng nhập', onPress: () => navigation?.navigate?.(portalLoginRoute()) }]
            );
          }
        });
    }
  }, [user, navigation]);

  useEffect(() => {
    fetchData();
  }, [fetchData, route.params?.refresh]);

  useRefreshOnFocus(navigation, fetchData, { domains: ['visits', 'imaging', 'beds'] });

  // Emergency Modal states
  const [emergencyModal, setEmergencyModal] = useState(false);
  const [emergencyVisit, setEmergencyVisit] = useState(null);
  const [emergencyLevel, setEmergencyLevel] = useState('RED');
  const [emergencyReason, setEmergencyReason] = useState('');
  const [triggeringEmergency, setTriggeringEmergency] = useState(false);

  const openEmergencyModal = (visit) => {
    setEmergencyVisit(visit);
    setEmergencyLevel('RED');
    setEmergencyReason('');
    setEmergencyModal(true);
  };

  const handleSendEmergencyAlert = async () => {
    if (!emergencyVisit) return;
    setTriggeringEmergency(true);
    try {
      const res = await post('/api/v1/emergency/trigger', {
        visitId: emergencyVisit._id,
        level: emergencyLevel,
        reason: emergencyReason || 'Cấp cứu tăng áp lực nội sọ / tụt kẹt não do u não cấp',
      });
      if (res && res.success) {
        Alert.alert('Thành công', `Đã kích hoạt Cảnh báo Cấp cứu [${emergencyLevel}] cho ca bệnh.`);
        setEmergencyModal(false);
        fetchData();
      } else {
        Alert.alert('Lỗi', res.message || 'Không thể kích hoạt cấp cứu.');
      }
    } catch (err) {
      console.error('Trigger emergency error:', err);
      Alert.alert(
        'Lỗi kích hoạt cấp cứu',
        err?.message || 'Không thể gửi tín hiệu cảnh báo cấp cứu. Vui lòng thử lại hoặc liên hệ trực tiếp kíp trực.'
      );
    } finally {
      setTriggeringEmergency(false);
    }
  };

  const openMriModal = (visit) => {
    setSelectedVisit(visit);
    setTechnicianId('');
    setRegion('Não bộ');
    setClinicalScenario('initial_diagnosis');
    setProtocolCode('BRAIN_TUMOR_STANDARD');
    setInstructions('');
    setRequestAi(true);
    setWithContrast(false);
    setMriModal(true);
  };

  const handleIssueMriOrder = async () => {
    // If roles are merged, the doctor is the technician.
    const assignedTechnicianId = technicianId || null;
    
    if (!user?._id && !assignedTechnicianId) {
      Alert.alert('Thông báo', 'Không thể xác định người thực hiện (Lỗi phiên đăng nhập).');
      return;
    }
    if (!region) {
      Alert.alert('Thông báo', 'Vui lòng nhập vùng cần chụp.');
      return;
    }
    setMriLoading(true);
    try {
      await put(`/api/v1/visits/${selectedVisit._id}/mri-order`, {
        technicianId: assignedTechnicianId,
        region,
        clinicalScenario,
        protocolCode,
        instructions,
        requestAiAnalysis: requestAi,
        withContrast,
      });
      markDomainDirty('visits', 'imaging');
      Alert.alert('Thành công', withContrast
        ? 'Đã ra y lệnh chụp MRI. Bệnh nhân sẽ nhận phiếu đồng thuận tiêm cản quang trên ứng dụng.'
        : `Đã ra y lệnh chụp MRI và phân công KTV thực hiện.`);
      setMriModal(false);
      fetchData();
    } catch (err) {
      Alert.alert('Lỗi', err.message || 'Không thể ra y lệnh MRI');
    } finally {
      setMriLoading(false);
    }
  };

  // [THỰC TẾ BV: NGHỊCH LÝ 3] Mở bảng kiểm an toàn trước khi vào buồng chụp
  const openSafetyModal = (visit) => {
    // Điền sẵn theo phiếu bệnh nhân tự khai trên app (nếu có); KTV vẫn phải hỏi lại và tự xác nhận
    const pre = prefillFromScreening(visit.patientMriScreening);
    // Chưa có lời khai thì để trống (null): KTV phải chọn Có/Không cho từng câu, không mặc định "không"
    const declared = Boolean(visit.patientMriScreening?.declaredAt);
    setSafetyVisit(visit);
    setHasPacemakerOrMetal(declared ? pre.hasPacemakerOrMetal : null);
    setHasClaustrophobia(declared ? pre.hasClaustrophobia : null);
    // [P2-3 FIX] Giữ tiền sử suy thận đã lưu của ca (mở lại bảng kiểm không được xóa trắng);
    // đây là yếu tố quyết định có được tiêm cản quang hay không.
    setHasKidneyDisease(visit.mriSafetyChecklist?.isScreened ? Boolean(visit.mriSafetyChecklist?.hasKidneyDisease) : null);
    setIsPregnant(declared ? pre.isPregnant : null);
    setMetalDetails('');
    setSafetyNotes(pre.safetyNotes);
    setConfirmMode(null);
    setConfirmReason('');
    setMrDoc(null);
    setSafetyModal(true);
  };

  // Bác sĩ mở lại đúng câu trả lời KTV đã ghi, xem lại rồi xác nhận kèm lý do
  const openConfirmModal = (visit, mode) => {
    const c = visit.mriSafetyChecklist || {};
    setSafetyVisit(visit);
    setHasPacemakerOrMetal(Boolean(c.hasPacemakerOrMetal));
    setHasClaustrophobia(Boolean(c.hasClaustrophobia));
    setHasKidneyDisease(Boolean(c.hasKidneyDisease));
    setIsPregnant(Boolean(c.isPregnant));
    setMetalDetails(c.metalDetails || '');
    setSafetyNotes(c.notes || '');
    setConfirmMode(mode);
    setConfirmReason('');
    setMrDoc(null);
    setSafetyModal(true);
  };

  // Giấy xác nhận MR-conditional (PDF hoặc ảnh) cho ca Bác sĩ CĐHA ghi đè
  const uploadMrDoc = async (file) => {
    setUploadingDoc(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await postFormData(`/api/v1/visits/${safetyVisit._id}/mri-conditional-doc`, formData);
      if (res?.success && res.data?.fileId) setMrDoc({ fileId: res.data.fileId, name: res.data.fileName || file.name || 'Giấy xác nhận' });
      else throw new Error(res?.message || 'Không tải được giấy xác nhận.');
    } catch (err) {
      const msg = err.message || 'Không tải được giấy xác nhận.';
      if (Platform.OS === 'web') alert(msg); else Alert.alert('Lỗi', msg);
    } finally {
      setUploadingDoc(false);
    }
  };
  const pickMrDoc = async () => {
    if (!safetyVisit) return;
    if (Platform.OS === 'web') {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/pdf,image/jpeg,image/png';
      input.onchange = (e) => { const file = e.target.files?.[0]; if (file) uploadMrDoc(file); };
      input.click();
      return;
    }
    const result = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/jpeg', 'image/png'], copyToCacheDirectory: true });
    const asset = result?.assets?.[0];
    if (result?.canceled || !asset) return;
    uploadMrDoc({ uri: asset.uri, name: asset.name || 'giay-xac-nhan', type: asset.mimeType || 'application/pdf' });
  };

  const handleSubmitSafety = async () => {
    if (!safetyVisit) return;
    if ([hasPacemakerOrMetal, hasClaustrophobia, hasKidneyDisease, isPregnant].some((v) => v !== true && v !== false)) {
      const msg = 'Vui lòng trả lời đủ 4 câu (Có/Không) sau khi hỏi lại bệnh nhân.';
      if (Platform.OS === 'web') alert(msg); else Alert.alert('Chưa trả lời đủ', msg);
      return;
    }
    if (confirmMode && confirmReason.trim().length < 10) {
      const msg = 'Vui lòng ghi lý do xác nhận (tối thiểu 10 ký tự).';
      if (Platform.OS === 'web') alert(msg); else Alert.alert('Thiếu lý do', msg);
      return;
    }
    if (confirmMode === 'override' && !mrDoc) {
      const msg = 'Vui lòng tải lên giấy xác nhận thiết bị MR-conditional.';
      if (Platform.OS === 'web') alert(msg); else Alert.alert('Thiếu giấy xác nhận', msg);
      return;
    }
    // Có kim loại vẫn gửi lên máy chủ: máy chủ chặn và lưu vết chống chỉ định

    setSubmittingSafety(true);
    try {
      const res = await post(`/api/v1/visits/${safetyVisit._id}/mri-safety-check`, {
        hasPacemakerOrMetal,
        hasClaustrophobia,
        hasKidneyDisease,
        isPregnant,
        metalDetails,
        notes: safetyNotes,
        passed: true,
        enforcePaymentGate: true,
        screeningDeclaredAt: safetyVisit.patientMriScreening?.declaredAt || null, // lời khai KTV đang xem
        ...(confirmMode ? { overrideReason: confirmReason.trim() } : {}),
        ...(confirmMode === 'override' && mrDoc ? { mrConditionalDocFileId: mrDoc.fileId } : {}),
      });

      if (res && res.success && res.contrastConsentPending) {
        const msg = 'Đã lưu bảng kiểm an toàn MRI. Bệnh nhân chưa ký phiếu đồng thuận tiêm cản quang nên chưa thể bắt đầu chụp.';
        if (Platform.OS === 'web') alert(msg); else Alert.alert('Đã lưu bảng kiểm', msg);
        setSafetyModal(false);
        fetchData();
      } else if (res && res.success && res.contrastBlocked) {
        const msg = res.message || 'Sàng lọc cản quang có nguy cơ cao, bác sĩ chưa xác nhận nên chưa thể bắt đầu chụp.';
        if (Platform.OS === 'web') alert(msg); else Alert.alert('Chưa thể bắt đầu chụp', msg);
        setSafetyModal(false);
        fetchData();
      } else if (res && res.success && res.requiresDoctorReview) {
        const msg = res.message || 'Đã lưu bảng kiểm. Trường hợp này cần Bác sĩ xác nhận trước khi vào buồng chụp (thai kỳ hoặc suy thận eGFR < 30 có cản quang).';
        if (Platform.OS === 'web') alert(msg); else Alert.alert('Cần Bác sĩ duyệt', msg);
        setSafetyModal(false);
        fetchData();
      } else if (res && res.success && res.roomBlocked) {
        const msg = res.roomBlockMessage || res.message || 'Phòng máy MRI đang bảo trì hoặc ngừng hoạt động. Chưa thể đưa bệnh nhân vào buồng chụp.';
        if (Platform.OS === 'web') alert(msg); else Alert.alert('Phòng máy chưa sẵn sàng', msg);
        setSafetyModal(false);
        fetchData();
      } else if (res && res.success) {
        if (Platform.OS === 'web') alert('Đã hoàn tất bảng kiểm an toàn MRI. Đưa bệnh nhân vào buồng chụp.');
        else Alert.alert('An toàn đạt chuẩn', 'Đã hoàn tất bảng kiểm an toàn MRI. Đưa bệnh nhân vào buồng chụp.');
        setSafetyModal(false);
        fetchData();
      } else {
        Alert.alert('Lỗi', res?.message || 'Không thể lưu bảng kiểm an toàn.');
      }
    } catch (err) {
      const msg = err.message || 'Không thể lưu bảng kiểm an toàn.';
      if (Platform.OS === 'web') alert(msg); else Alert.alert('Lỗi', msg);
      // bệnh nhân vừa sửa phiếu tự khai: đóng bảng kiểm, tải lại để KTV mở lại với lời khai mới nhất
      if (/vừa cập nhật phiếu tự khai|CHỐNG CHỈ ĐỊNH|chống chỉ định/.test(msg)) { setSafetyModal(false); fetchData(); }
    } finally {
      setSubmittingSafety(false);
    }
  };

  // [THỰC TẾ BV: NGHỊCH LÝ 4] Yêu cầu chụp lại (Rescan)
  const openRescanModal = (visit) => {
    setRescanVisit(visit);
    setRescanReason('Nhiễu ảnh chuyển động do bệnh nhân cử động đầu (Motion Artifact)');
    setRescanModal(true);
  };

  const handleConfirmRescan = async () => {
    if (!rescanVisit || !rescanReason.trim()) {
      Alert.alert('Thông báo', 'Vui lòng nhập lý do chuyên môn cần chụp lại.');
      return;
    }

    setSubmittingRescan(true);
    try {
      const res = await post(`/api/v1/visits/${rescanVisit._id}/mri-rescan`, {
        reason: rescanReason.trim(),
      });
      if (res && res.success) {
        Alert.alert('Thành công', 'Đã ghi nhận yêu cầu chụp lại. Ca bệnh chuyển về trạng thái [Chờ chụp lại].');
        setRescanModal(false);
        fetchData();
      } else {
        Alert.alert('Lỗi', res?.message || 'Không thể gửi yêu cầu chụp lại.');
      }
    } catch (err) {
      Alert.alert('Lỗi', err.message || 'Lỗi gửi yêu cầu chụp lại.');
    } finally {
      setSubmittingRescan(false);
    }
  };

  // [THỰC TẾ BV: NGHỊCH LÝ 4] Hủy ca chụp MRI
  const openCancelModal = (visit) => {
    setCancelVisit(visit);
    setCancelReason('');
    setCancelModal(true);
  };

  const handleConfirmCancel = async () => {
    if (!cancelVisit || !cancelReason.trim()) {
      Alert.alert('Thông báo', 'Vui lòng nhập lý do hủy ca chụp MRI.');
      return;
    }

    setSubmittingCancel(true);
    try {
      const res = await post(`/api/v1/visits/${cancelVisit._id}/mri-cancel`, {
        reason: cancelReason.trim(),
        returnToDoctor: true,
      });
      if (res && res.success) {
        Alert.alert('Thành công', 'Đã hủy chỉ định chụp MRI, tự động gỡ phí MRI tạm tính và trả bệnh nhân về buồng khám bác sĩ.');
        setCancelModal(false);
        fetchData();
      } else {
        Alert.alert('Lỗi', res?.message || 'Không thể hủy ca chụp.');
      }
    } catch (err) {
      Alert.alert('Lỗi', err.message || 'Lỗi hủy ca chụp.');
    } finally {
      setSubmittingCancel(false);
    }
  };

  const handleStartScan = async (visit) => {
    // UC-PAT-06: tiêm cản quang mà bệnh nhân chưa ký phiếu → chưa cho bắt đầu chụp (BE cũng chặn)
    if (visit.mriOrder?.withContrast && !visit.contrastConsent?.patientSigned) {
      const msg = 'Bệnh nhân chưa ký phiếu đồng thuận tiêm thuốc cản quang trên ứng dụng. Mở "Phiếu cản quang" để xem trạng thái.';
      if (Platform.OS === 'web') alert(msg);
      else Alert.alert('Chưa thể bắt đầu chụp', msg);
      return;
    }
    // [THỰC TẾ BV: NGHỊCH LÝ 3] Nếu chưa qua bảng kiểm an toàn MRI, bắt buộc kiểm tra trước
    if (!visit.mriSafetyChecklist?.isScreened || !visit.mriSafetyChecklist?.passed) {
      openSafetyModal(visit);
      return;
    }

    if (!visit?._id || busyVisitRef.current === visit._id) return;
    busyVisitRef.current = visit._id;
    setBusyVisitId(visit._id);
    try {
      await put(`/api/v1/visits/${visit._id}/status`, { status: 'đang chụp' });
      markDomainDirty('visits', 'imaging');
      fetchData();
    } catch (e) {
      if (Platform.OS === 'web') alert('Lỗi: ' + e.message);
      else Alert.alert('Lỗi', e.message);
    } finally {
      busyVisitRef.current = null;
      setBusyVisitId(null);
    }
  };

  const handleAutoScheduleRoom = async (visit) => {
    if (!visit?._id || busyVisitRef.current === visit._id) return;
    busyVisitRef.current = visit._id;
    setBusyVisitId(visit._id);
    try {
      const res = await post('/api/v1/mri-rooms/schedule/auto', { visitId: visit._id });
      markDomainDirty('visits', 'imaging');
      const roomName = res?.data?.room?.name || 'phòng MRI';
      const msg = res?.message || `Đã xếp ca chụp vào ${roomName}.`;
      if (Platform.OS === 'web') alert(msg);
      else Alert.alert('Đã xếp phòng MRI', msg);
      fetchData();
    } catch (e) {
      const msg = e?.message || 'Chưa xếp được phòng chụp MRI.';
      if (Platform.OS === 'web') alert(msg);
      else Alert.alert('Không xếp được phòng', msg);
    } finally {
      busyVisitRef.current = null;
      setBusyVisitId(null);
    }
  };

  const openUploadModal = (visit) => {
    setActiveVisit(visit);
    setUploadedImages([]);
    setSliceSeriesMeta([]);
    setPrimarySliceIndex(0);
    setUploadAiPreview(null);
    setDicomZipFile(null);
    setTechNotes('');
    setUploadModal(true);
  };

  const formatBytes = (bytes) => {
    if (!bytes && bytes !== 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  };

  const readFileAsBase64 = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  // Vùng 1: Tải lên tối đa 15 lát cắt tiêu biểu (khuyến nghị ~10 lát rõ khối u) qua multipart stream
  const handlePickAndUpload = async () => {
    if (Platform.OS === 'web') {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/jpeg,image/png,image/webp';
      input.multiple = true;
      input.onchange = async (e) => {
        const files = Array.from(e.target.files || []);
        if (!files.length) return;
        if (uploadedImages.length + files.length > 15) {
          alert('Tối đa 15 lát cắt tiêu biểu (khuyến nghị ~10 ảnh rõ khối u) mỗi ca chụp.');
          return;
        }
        setUploading(true);
        const results = [...uploadedImages];
        for (const file of files) {
          try {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('imagingType', 'MRI');
            const res = await postFormData('/api/v1/imaging/upload', formData);
            if (res.success && res.data?.imageUrl) {
              results.push(res.data.imageUrl);
            } else {
              alert(`Tải ảnh "${file.name}" thất bại: ${res.message || 'Lỗi không xác định'}`);
            }
          } catch (err) {
            alert(`Lỗi khi upload "${file.name}": ${err.message}`);
          }
        }
        setUploadedImages(results);
        setUploading(false);
      };
      input.click();
    } else {
      // Mobile fallback
      if (uploadedImages.length >= 15) {
        Alert.alert('Giới hạn', 'Tối đa 15 lát cắt tiêu biểu mỗi ca chụp.');
        return;
      }

      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('Quyền truy cập', 'Vui lòng cấp quyền truy cập ảnh để tải ảnh phim chụp MRI.');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsMultipleSelection: true,
        quality: 0.8,
        base64: true,
      });

      if (result.canceled || !result.assets?.length) return;

      setUploading(true);
      const results = [...uploadedImages];
      for (const asset of result.assets.slice(0, Math.max(0, 15 - uploadedImages.length))) {
        try {
          const fileName = asset.fileName || `mri_${Date.now()}.jpg`;
          const fileType = asset.mimeType || (fileName.endsWith('.png') ? 'image/png' : 'image/jpeg');

          // Ưu tiên multipart FormData chuẩn REST API
          const formData = new FormData();
          formData.append('file', {
            uri: asset.uri,
            name: fileName,
            type: fileType,
          });
          formData.append('imagingType', 'MRI');

          let res = await postFormData('/api/v1/imaging/upload', formData);

          // Fallback sang base64 nếu môi trường native không hỗ trợ streaming FormData
          if (!res?.success && asset.base64) {
            const fileData = `data:${fileType};base64,${asset.base64}`;
            res = await post('/api/v1/imaging/upload', {
              fileData,
              fileName,
              imagingType: 'MRI',
            });
          }

          if (res?.success && res.data?.imageUrl) {
            results.push(res.data.imageUrl);
          } else {
            Alert.alert('Lỗi upload', res?.message || 'Không thể tải ảnh này.');
          }
        } catch (err) {
          // Thử lại bằng base64 nếu FormData xảy ra lỗi ngoại lệ
          let recovered = false;
          if (asset.base64) {
            try {
              const fileType = asset.mimeType || 'image/jpeg';
              const fileData = `data:${fileType};base64,${asset.base64}`;
              const fbRes = await post('/api/v1/imaging/upload', {
                fileData,
                fileName: asset.fileName || `mri_${Date.now()}.jpg`,
                imagingType: 'MRI',
              });
              if (fbRes?.success && fbRes.data?.imageUrl) {
                results.push(fbRes.data.imageUrl);
                recovered = true;
              }
            } catch (fbErr) {
              // ignore
            }
          }
          if (!recovered) {
            Alert.alert('Lỗi', `Không thể upload ảnh: ${err.message}`);
          }
        }
      }
      setUploadedImages(results);
      setUploading(false);
    }
  };

  const handleRemoveImage = (idx) => {
    setUploadedImages(prev => prev.filter((_, i) => i !== idx));
    setSliceSeriesMeta(prev => prev.filter((_, i) => i !== idx).map((m, newIdx) => ({ ...m, sliceIndex: newIdx })));
    setPrimarySliceIndex(prev => (prev === idx ? 0 : prev > idx ? prev - 1 : prev));
  };

  // Vùng 2: Tải lên trọn bộ file nén DICOM .zip / .rar (Mini-PACS archive, tối đa 600MB)
  const handlePickAndUploadDicomZip = async () => {
    if (Platform.OS === 'web') {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.zip,.rar,.7z,application/zip,application/x-zip-compressed,application/octet-stream';
      input.onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > 600 * 1024 * 1024) {
          alert('Dung lượng tệp nén DICOM vượt quá giới hạn cho phép (tối đa 600MB).');
          return;
        }
        setUploadingZip(true);
        try {
          const formData = new FormData();
          formData.append('file', file);
          formData.append('imagingType', 'MRI');
          const res = await postFormData('/api/v1/imaging/upload', formData);
          if (res.success && (res.data?.fileUrl || res.data?.imageUrl)) {
            setDicomZipFile({
              url: res.data.fileUrl || res.data.imageUrl,
              size: res.data.size || file.size,
              filename: res.data.filename || file.name,
            });
          } else {
            alert(`Tải tệp DICOM thất bại: ${res.message || 'Lỗi không xác định'}`);
          }
        } catch (err) {
          alert(`Lỗi khi upload tệp DICOM: ${err.message}`);
        } finally {
          setUploadingZip(false);
        }
      };
      input.click();
    } else {
      Alert.alert('Thông báo', 'Tính năng tải trọn bộ DICOM .zip hiện được tối ưu trên máy tính/trình duyệt Web.');
    }
  };

  const handleRemoveDicomZip = () => {
    setDicomZipFile(null);
  };

  const handleSubmitResult = async () => {
    if (uploadedImages.length === 0) {
      if (Platform.OS === 'web') alert('Vui lòng tải lên ít nhất 1 ảnh lát cắt tiêu biểu (Key Slice) ở Vùng 1 trước khi nộp.');
      else Alert.alert('Yêu cầu', 'Vui lòng tải lên ít nhất 1 ảnh lát cắt tiêu biểu (Key Slice) ở Vùng 1 trước khi nộp.');
      return;
    }
    setSubmitting(true);
    try {
      const patientId = activeVisit.patientId?._id 
        || (typeof activeVisit.patientId === 'string' ? activeVisit.patientId : null) 
        || activeVisit.patientId;

      await post('/api/v1/imaging-results', {
        visitId: activeVisit._id,
        patientId,
        imageUrl: uploadedImages[primarySliceIndex] || uploadedImages[0],
        images: uploadedImages,
        sliceSeriesMeta,
        primarySliceIndex,
        triageAiPreview: uploadAiPreview || null,
        dicomZipUrl: dicomZipFile?.url || null,
        dicomZipSize: dicomZipFile?.size || null,
        dicomZipFilename: dicomZipFile?.filename || null,
        techNotes: techNotes.trim(),
        region: activeVisit.mriOrder?.region || '',
        requestAiAnalysis: activeVisit.mriOrder?.requestAiAnalysis || false,
      });

      // BE createKtvImagingResult đã cập nhật trạng thái visit + đồng bộ MriSlot nguyên tử
      markDomainDirty('visits', 'imaging');

      if (Platform.OS === 'web') {
        alert('Hoàn thành: Đã nộp ảnh phim chụp & lưu trữ Mini-PACS thành công. Bác sĩ sẽ nhận thông báo đọc kết quả.');
        setUploadModal(false);
        fetchData();
      } else {
        Alert.alert(
          'Hoàn thành',
          'Đã nộp ảnh phim chụp & lưu trữ Mini-PACS.',
          [{ text: 'Đóng', onPress: () => { setUploadModal(false); fetchData(); } }]
        );
      }
    } catch (err) {
      if (Platform.OS === 'web') alert('Lỗi: ' + (err.message || 'Không thể nộp kết quả.'));
      else Alert.alert('Lỗi', err.message || 'Không thể nộp kết quả.');
    } finally {
      setSubmitting(false);
    }
  };

  const getImageUrl = (url) => {
    if (!url) return '';
    if (url.startsWith('http')) return url;
    return `${Config.API_URL}${url}`;
  };


  const isDoctor = user?.role === 'doctor' || user?.role === 'department_head';
  const isRadiologist = user?.role === 'radiologist';
  const isTechnician = user?.role === 'technician';
  const isNurse = user?.role === 'nurse';
  const isReceptionist = user?.role === 'receptionist';
  const isAdmin = ['admin', 'system_admin', 'hospital_admin'].includes(user?.role);
  const effectiveMode = isTechnician ? 'mriQueue' : currentMode;

  const activeVisits = visits.filter(v => {
    if (['hoàn tất', 'đã đóng', 'đã hủy', 'no_show'].includes(v.status)) return false;
    if (effectiveMode === 'all') {
      return ['đang chờ', 'chờ khám bệnh', 'đang khám', 'chờ chụp', 'chờ chụp lại', 'chờ chụp sau phẫu thuật', 'đang chụp', 'chờ kết quả AI', 'lỗi AI', 'chờ bác sĩ đọc', 'chờ hội chẩn', 'chờ nhập viện', 'tái khám định kỳ'].includes(v.status);
    }
    if (effectiveMode === 'mriQueue') {
      return ['chờ chụp', 'chờ chụp lại', 'chờ chụp sau phẫu thuật', 'đang chụp', 'chờ kết quả AI', 'lỗi AI', 'chờ bác sĩ đọc', 'chờ hội chẩn'].includes(v.status);
    } else {
      return ['đang chờ', 'chờ khám bệnh', 'đang khám', 'chờ nhập viện', 'tái khám định kỳ'].includes(v.status);
    }
  });

  const doneVisits = visits.filter(v => {
    if (v.status === 'đã hủy' || v.status === 'no_show') return true;
    if (!['hoàn tất', 'đã đóng'].includes(v.status)) return false;
    if (effectiveMode === 'all') {
      return true;
    }
    if (effectiveMode === 'mriQueue') {
      return !!v.mriOrder?.region;
    } else {
      return !v.mriOrder?.region;
    }
  });

  const patientNameOf = (v) => v.patientId?.profile?.name || v.patientId?.profile?.fullName || v.patientId?.email || 'Bệnh nhân';
  const isEmergency = (v) => v.priority === 'khẩn cấp';
  // Ca cấp cứu lên đầu, còn lại giữ nguyên thứ tự tiếp nhận
  const queueList = [...activeVisits].sort((a, b) => isEmergency(b) - isEmergency(a));
  const shownList = activeTab === 'queue' ? queueList : doneVisits;
  const emergencyCount = activeVisits.filter(isEmergency).length;

  // [THỰC TẾ BV: NGHỊCH LÝ 1] Viện phí & BHYT/Cấp cứu trước khi chụp MRI (dùng chung 1 helper với Mobile Card & FeeStatusBadge)
  const GATE_ICONS = {
    exempt_emergency: Flame,
    exempt_inpatient: ShieldCheck,
    paid: CreditCard,
    debt_approved: ShieldCheck,
    voided: XCircle,
    partial: AlertTriangle,
    bhyt_copay_unpaid: AlertTriangle,
    unpaid: AlertTriangle,
  };
  const feeFlagOf = (v) => {
    const gate = getPaymentGateState(v);
    return {
      tone: gate.tone === 'success' ? 'info' : gate.tone,
      icon: GATE_ICONS[gate.status] || AlertTriangle,
      label: gate.label,
    };
  };
  const safetyFlagOf = (v) => {
    if (v.mriSafetyChecklist?.passed) return { tone: 'success', icon: CheckCircle2, label: 'An toàn MRI: đạt' };
    if (v.mriSafetyChecklist?.isScreened && !v.mriSafetyChecklist?.hasPacemakerOrMetal) return { tone: 'warning', icon: AlertTriangle, label: 'Chờ xác nhận an toàn' };
    if (v.mriSafetyChecklist?.isScreened) return { tone: 'danger', icon: XCircle, label: 'Chống chỉ định MRI' };
    // KTV chưa kiểm tra: hiện lời khai của bệnh nhân trên app (nếu có)
    const declared = screeningBadge(v.patientMriScreening);
    return declared ? { ...declared, icon: declared.tone === 'info' ? ShieldCheck : AlertTriangle } : null;
  };
  const CONSENT_FLAG = {
    checklist: { tone: 'info', icon: Clock, label: 'Cản quang: chờ trả lời' },
    blocked: { tone: 'warning', icon: AlertTriangle, label: 'Cản quang: chờ duyệt' },
    ready: { tone: 'info', icon: Clock, label: 'Cản quang: chờ ký' },
    signed: { tone: 'success', icon: CheckCircle2, label: 'Cản quang: đã ký' },
  };
  const consentFlagOf = (v) => (v.mriOrder?.withContrast ? CONSENT_FLAG[consentStatus(v.contrastConsent || {}).key] : null);
  const fmtWhen = (d) => {
    const t = new Date(d);
    const sameDay = t.toDateString() === new Date().toDateString();
    return t.toLocaleString('vi-VN', sameDay ? { hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
  };
  const waitLabel = (d) => {
    const m = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000));
    if (m < 60) return `chờ ${m} phút`;
    if (m < 1440) return `chờ ${Math.floor(m / 60)} giờ ${m % 60} phút`;
    return `chờ ${Math.floor(m / 1440)} ngày`;
  };

  const openReadResult = (v) => {
    const rid = v.mriOrder?.imagingResultId;
    const ridStr = rid?._id ? rid._id.toString() : (rid ? rid.toString() : null);
    if (!ridStr) {
      Alert.alert('Chưa có kết quả', 'Kỹ thuật viên chưa upload kết quả phim chụp cho ca khám này.');
      return;
    }
    navigation.navigate('ImagingResult', {
      visitId: v._id,
      resultId: ridStr,
      imagingResultId: ridStr,
      activeRoute: `DoctorWorkQueue_${effectiveMode}`,
      visitStatus: v.status,
    });
  };

  const startExam = async (v) => {
    if (!v?._id || busyVisitRef.current === v._id) return;
    busyVisitRef.current = v._id;
    setBusyVisitId(v._id);
    try {
      await put(`/api/v1/visits/${v._id}/status`, { status: 'đang khám' });
      markDomainDirty('visits');
      fetchData();
    } catch (e) {
      Alert.alert('Lỗi', e.message);
    } finally {
      busyVisitRef.current = null;
      setBusyVisitId(null);
    }
  };

  const finishExam = (v) => {
    Alert.alert(
      'Kết thúc khám',
      'Vui lòng chọn hướng điều trị cho bệnh nhân này:',
      [
        {
          text: 'Ngoại trú (Cấp toa)',
          onPress: async () => {
            try {
              await put(`/api/v1/visits/${v._id}/status`, { status: 'hoàn tất', visitType: 'Ngoại trú' });
              markDomainDirty('visits');
              fetchData();
              Alert.alert('Thành công', 'Đã hoàn tất ca khám (Ngoại trú).');
            } catch (e) { Alert.alert('Lỗi', e.message); }
          }
        },
        {
          text: 'Nội trú (Nhập viện)',
          onPress: async () => {
            try {
              const nextStatus = ['đang khám', 'chờ bác sĩ đọc', 'chờ hội chẩn'].includes(v.status)
                ? 'chờ nhập viện'
                : 'hoàn tất';
              await put(`/api/v1/visits/${v._id}/status`, { status: nextStatus, visitType: 'Nội trú' });
              markDomainDirty('visits', 'beds');
              fetchData();
              Alert.alert(
                'Thành công',
                nextStatus === 'chờ nhập viện'
                  ? 'Đã chuyển ca khám sang Chờ nhập viện (Nội trú).'
                  : 'Đã hoàn tất ca khám và chỉ định Nhập viện (Nội trú).'
              );
            } catch (e) { Alert.alert('Lỗi', e.message); }
          }
        },
        { text: 'Hủy', style: 'cancel' }
      ]
    );
  };

  // Thao tác theo role — 1 nguồn dùng chung cho thẻ (điện thoại) và dòng bảng (desktop).
  const actionsOf = (v) => {
    const canOrderMri = v.status === 'đang khám';
    const canStartMri = v.status === 'chờ chụp' || v.status === 'chờ chụp lại' || v.status === 'chờ chụp sau phẫu thuật';
    const canUploadMri = v.status === 'đang chụp';
    const hasReadResult = v.status === 'chờ bác sĩ đọc' || v.status === 'chờ kết quả AI' || v.status === 'lỗi AI' || Boolean(v.mriOrder?.imagingResultId);
    const isRowBusy = busyVisitId === v._id;
    const list = [];
    if (isDoctor && (v.status === 'đang chờ' || v.status === 'chờ khám bệnh')) list.push({ key: 'start', variant: 'primary', icon: Stethoscope, label: 'Bắt đầu khám', disabled: isRowBusy, onPress: () => startExam(v) });
    if (isDoctor && ['đang khám', 'chờ bác sĩ đọc', 'chờ hội chẩn', 'chờ nhập viện', 'tái khám định kỳ'].includes(v.status)) list.push({ key: 'exam', variant: 'primary', icon: Pill, label: 'Khám & kê đơn', onPress: () => navigation.navigate('PatientDetail', { patientId: v.patientId?._id || v.patientId, visitId: v._id, defaultTab: 'prescription' }) });

    if (isDoctor && canOrderMri) list.push({ key: 'mri', variant: 'secondary', icon: Scan, label: 'Ra y lệnh MRI', onPress: () => openMriModal(v) });
    if (isDoctor && ['đang khám', 'chờ bác sĩ đọc', 'chờ hội chẩn', 'chờ nhập viện', 'tái khám định kỳ'].includes(v.status)) list.push({ key: 'finish', variant: 'secondary', icon: CheckCircle2, label: 'Kết thúc khám', onPress: () => finishExam(v) });
    // Bảng kiểm đã làm nhưng chưa đạt: bác sĩ xác nhận ca cần duyệt; ca có kim loại chỉ Bác sĩ CĐHA (trừ máy tạo nhịp bệnh nhân tự khai)
    const awaitingConfirm = canStartMri && v.mriSafetyChecklist?.isScreened && !v.mriSafetyChecklist?.passed;
    if (awaitingConfirm && !v.mriSafetyChecklist?.hasPacemakerOrMetal && (isDoctor || isRadiologist)) list.push({ key: 'confirm', variant: 'primary', icon: ShieldCheck, label: 'Xác nhận an toàn MRI', onPress: () => openConfirmModal(v, 'review') });
    if (awaitingConfirm && v.mriSafetyChecklist?.hasPacemakerOrMetal && isRadiologist && v.patientMriScreening?.answers?.pacemaker !== 'yes') list.push({ key: 'confirm', variant: 'primary', icon: ShieldCheck, label: 'Xác nhận an toàn MRI', onPress: () => openConfirmModal(v, 'override') });
    if (canStartMri && !v.mriSlot && (isTechnician || isDoctor || isRadiologist || isAdmin)) list.push({ key: 'scheduleRoom', variant: 'secondary', icon: Scan, label: 'Xếp phòng MRI', disabled: isRowBusy, onPress: () => handleAutoScheduleRoom(v) });
    if (isTechnician && canStartMri) list.push({ key: 'scan', variant: 'primary', icon: Camera, label: v.mriOrder?.withContrast && !v.contrastConsent?.patientSigned ? 'Chờ BN ký phiếu' : v.mriSafetyChecklist?.passed ? 'Vào buồng chụp' : 'Kiểm tra an toàn & chụp', disabled: isRowBusy, onPress: () => handleStartScan(v) });
    if ((isTechnician || isDoctor || isRadiologist) && canUploadMri) list.push({ key: 'upload', variant: 'primary', icon: Upload, label: 'Nộp ảnh phim', onPress: () => openUploadModal(v) });
    if ((isDoctor || isRadiologist || isTechnician || isAdmin) && hasReadResult) {
      const readLabel = v.status === 'lỗi AI' ? 'Xem phim / Thử lại AI' : (v.status === 'chờ kết quả AI' ? 'Xem tiến độ AI' : isTechnician ? 'Xem ảnh chụp & AI' : 'Đọc kết quả phim');
      list.push({ key: 'read', variant: 'primary', icon: Eye, label: readLabel, onPress: () => openReadResult(v) });
    }
    if (isNurse && v.status === 'đang chờ') list.push({ key: 'vitals', variant: 'primary', icon: Activity, label: 'Nhập sinh hiệu', onPress: () => navigation.navigate('NursePatientDetail', { patient: { ...v.patientId, visitId: v._id } }) });
    if ((isTechnician || isAdmin) && (canStartMri || canUploadMri)) {
      list.push({ key: 'rescan', variant: 'secondary', icon: RotateCcw, label: 'Chụp lại', onPress: () => openRescanModal(v) });
      list.push({ key: 'cancel', variant: 'danger', icon: XCircle, label: 'Hủy ca', onPress: () => openCancelModal(v) });
    }
    if ((isTechnician || isDoctor || isRadiologist || isAdmin) && v.mriOrder?.withContrast) list.push({ key: 'consent', variant: 'secondary', icon: FileText, label: 'Phiếu cản quang', onPress: () => setConsentVisit(v) });
    if (isDoctor) list.push({ key: 'emergency', variant: 'danger', icon: Flame, label: 'Chuyển cấp cứu', onPress: () => openEmergencyModal(v) });
    return list;
  };

  const btnStyleOf = (variant) => ({
    primary: { box: styles.btnPrimary, text: styles.btnPrimaryText, icon: '#FFFFFF' },
    secondary: { box: styles.btnSecondary, text: styles.btnSecondaryText, icon: Colors.brandGreen },
    danger: { box: styles.btnDangerOutline, text: styles.btnDangerOutlineText, icon: Colors.errorText },
  })[variant];

  const renderActionButton = (a) => {
    const s = btnStyleOf(a.variant);
    const Icon = a.icon;
    return (
      <TouchableOpacity key={a.key} disabled={Boolean(a.disabled)} style={[styles.btnBase, s.box, a.disabled && { opacity: 0.6 }]} onPress={a.onPress} accessibilityRole="button">
        <Icon size={14} color={s.icon} strokeWidth={2.2} />
        <Text style={s.text}>{a.label}</Text>
      </TouchableOpacity>
    );
  };

  // Thẻ (điện thoại): hiện đủ nút
  const renderActions = (v) => actionsOf(v).map(renderActionButton);

  // Dòng bảng (desktop): nút chính + menu "⋯" cho thao tác phụ
  const renderRowActions = (v) => {
    const all = actionsOf(v);
    const main = all.filter(a => a.variant === 'primary');
    const more = all.filter(a => a.variant !== 'primary');
    const open = menuFor === v._id;
    return (
      <View style={[styles.colActions, styles.rowActions]}>
        {main.map(renderActionButton)}
        {more.length > 0 ? (
          <View>
            <Pressable
              onPress={() => setMenuFor(open ? null : v._id)}
              accessibilityRole="button"
              accessibilityLabel="Thao tác khác"
              accessibilityState={{ expanded: open }}
              style={({ hovered }) => [styles.moreBtn, (hovered || open) && styles.moreBtnActive]}
            >
              <MoreHorizontal size={18} color={Colors.slateMuted} strokeWidth={2.2} />
            </Pressable>
            {open ? (
              <>
                <Pressable style={styles.menuBackdrop} onPress={() => setMenuFor(null)} accessibilityLabel="Đóng menu" />
                <View style={styles.menu}>
                  {more.map(a => {
                    const Icon = a.icon;
                    const danger = a.variant === 'danger';
                    return (
                      <Pressable
                        key={a.key}
                        accessibilityRole="menuitem"
                        disabled={Boolean(a.disabled)}
                        onPress={() => { if (a.disabled) return; setMenuFor(null); a.onPress(); }}
                        style={({ hovered }) => [styles.menuItem, hovered && !a.disabled && styles.menuItemHover, a.disabled && { opacity: 0.6 }]}
                      >
                        <Icon size={15} color={danger ? Colors.errorText : Colors.slateMuted} strokeWidth={2.2} />
                        <Text style={[styles.menuText, danger && styles.menuTextDanger]}>{a.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  // Desktop: mỗi ca 1 dòng — đọc lướt theo cột, thao tác ở cuối dòng
  const renderVisitRow = (v, i) => {
    const mri = Boolean(v.mriOrder?.region);
    const fee = mri ? feeFlagOf(v) : isEmergency(v) ? { tone: 'danger', icon: Flame, label: 'Cấp cứu' } : null;
    const safety = mri ? safetyFlagOf(v) : null;
    const consent = mri ? consentFlagOf(v) : null;
    return (
      <View key={v._id} style={[styles.tr, styles.trBody, activeTab === 'queue' && isEmergency(v) && styles.trUrgent, menuFor === v._id && styles.trMenuOpen]}>
        <Text style={[styles.cellNo, styles.colNo]}>{i + 1}</Text>
        <View style={styles.colPatient}>
          <Text style={styles.cellName} numberOfLines={1}>{patientNameOf(v)}</Text>
          <Text style={styles.cellSub} numberOfLines={1}>{v.reason || 'Khám tổng quát'} · {v.visitType || 'Ngoại trú'}</Text>
        </View>
        <View style={[styles.colStatus, styles.cellStack]}>
          <ClinicalStatusBadge status={v.status} />
          {fee ? <Flag {...fee} /> : null}
          {safety ? <Flag {...safety} /> : null}
          {consent ? <Flag {...consent} /> : null}
        </View>
        <View style={[styles.colInfo, styles.cellStack]}>
          {mri ? (
            <Text style={styles.cellText}>MRI {v.mriOrder.region}{v.mriOrder.requestAiAnalysis ? ' · có AI phân tích' : ''}</Text>
          ) : isTechnician ? (
            <Text style={styles.cellMuted}>Chưa có y lệnh chụp</Text>
          ) : v.vitals?.bloodPressure ? (
            <Text style={styles.cellNum}>HA {v.vitals.bloodPressure} · Mạch {v.vitals.pulse} · SpO₂ {v.vitals.spo2}%</Text>
          ) : (
            <Text style={styles.cellMuted}>Chưa đo sinh hiệu</Text>
          )}
          {v.mriSlot?.roomId?.name ? (
            <Text style={[styles.cellNote, v.mriSlot.roomId.status && v.mriSlot.roomId.status !== 'active' ? styles.cellNoteDanger : { color: '#0369A1' }]}>
              {v.mriSlot.roomId.name}{v.mriSlot.roomId.status === 'maintenance' ? ' (Đang bảo trì)' : v.mriSlot.roomId.status === 'inactive' ? ' (Ngưng dùng)' : ''}
            </Text>
          ) : null}
          {v.mriOrder?.imagingResultId?.aiReport?.class_name ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 }}>
              <Brain size={12} color={v.mriOrder.imagingResultId.aiReport.class_name === 'notumor' ? '#059669' : '#DC2626'} />
              <Text style={{ fontSize: 11, fontWeight: '700', color: v.mriOrder.imagingResultId.aiReport.class_name === 'notumor' ? '#059669' : '#DC2626' }}>
                AI: {v.mriOrder.imagingResultId.aiReport.class_name.toUpperCase()} ({Number(v.mriOrder.imagingResultId.aiReport.confidence) <= 1 ? Math.round(Number(v.mriOrder.imagingResultId.aiReport.confidence) * 100) : Math.round(Number(v.mriOrder.imagingResultId.aiReport.confidence))}%)
              </Text>
            </View>
          ) : null}
          {v.status === 'chờ chụp lại' && v.mriRescanReason ? (
            <Text style={[styles.cellNote, styles.cellNoteWarn]}>Chụp lại: {v.mriRescanReason}</Text>
          ) : null}
          {v.status === 'đã hủy' && v.mriCancelReason ? (
            <Text style={[styles.cellNote, styles.cellNoteDanger]}>Lý do hủy: {v.mriCancelReason}</Text>
          ) : null}
        </View>
        <View style={styles.colTime}>
          <Text style={styles.cellNum}>{fmtWhen(v.createdAt)}</Text>
          {activeTab === 'queue' ? <Text style={styles.cellSub}>{waitLabel(v.createdAt)}</Text> : null}
          {!isTechnician && (
            <Text style={styles.cellSub} numberOfLines={1}>Điều dưỡng: {v.nurseId?.profile?.name || v.nurseId?.email || 'Đã phân công'}</Text>
          )}
        </View>
        {renderRowActions(v)}
      </View>
    );
  };

  const renderVisitCard = (v) => {
    const cfg = STATUS_CONFIG[v.status] || STATUS_CONFIG['đang chờ'];

    return (
      <View key={v._id} style={styles.card}>
        {/* Header */}
        <View style={styles.cardHeader}>
          <View style={{ flex: 1 }}>
            <Text style={styles.patientName}>
              {v.patientId?.profile?.name || v.patientId?.profile?.fullName || v.patientId?.email || 'Bệnh nhân'}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
              <FileText size={13} color="#64748B" />
              <Text style={styles.reason} numberOfLines={1}>{v.reason || 'Khám tổng quát'} ({v.visitType || 'Ngoại trú'})</Text>
            </View>
          </View>
          <ClinicalStatusBadge status={v.status} />
        </View>
        {isEmergency(v) && !v.mriOrder?.region ? <View style={styles.cardFlags}><Flag tone="danger" icon={Flame} label="Cấp cứu" /></View> : null}

        {/* [THỰC TẾ BV: NGHỊCH LÝ 1] Trạng thái Viện phí & Quy chuẩn BHYT/Cấp cứu */}
        {Boolean(v.mriOrder?.region) && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
            {(() => {
              const gate = getPaymentGateState(v);
              const BadgeIcon = GATE_ICONS[gate.status] || AlertTriangle;
              const palette = gate.tone === 'danger'
                ? { bg: '#FEE2E2', border: '#FCA5A5', fg: '#DC2626' }
                : gate.tone === 'success'
                ? { bg: '#E0F2FE', border: '#BAE6FD', fg: '#0369A1' }
                : gate.tone === 'info'
                ? { bg: '#EDE9FE', border: '#DDD6FE', fg: '#5B21B6' }
                : { bg: '#FEF3C7', border: '#FDE68A', fg: '#B45309' };
              return (
                <View style={{ backgroundColor: palette.bg, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: palette.border, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <BadgeIcon size={12} color={palette.fg} strokeWidth={2.4} />
                  <Text style={{ color: palette.fg, fontSize: 11, fontWeight: 'bold' }}>{gate.badgeLabel}</Text>
                </View>
              );
            })()}

            {/* Bảng kiểm an toàn MRI status badge */}
            {v.mriSafetyChecklist?.passed ? (
              <View style={{ backgroundColor: '#F0FDF4', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#BBF7D0', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <CheckCircle2 size={12} color="#15803D" strokeWidth={2.4} />
                <Text style={{ color: '#15803D', fontSize: 11, fontWeight: '600' }}>An toàn MRI: Đạt ({v.mriSafetyChecklist.screenedBy || 'KTV'})</Text>
              </View>
            ) : v.mriSafetyChecklist?.isScreened && !v.mriSafetyChecklist?.passed && !v.mriSafetyChecklist?.hasPacemakerOrMetal ? (
              <View style={{ backgroundColor: '#FEF3C7', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#FDE68A', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <AlertTriangle size={12} color="#92400E" strokeWidth={2.4} />
                <Text style={{ color: '#92400E', fontSize: 11, fontWeight: 'bold' }}>Chờ xác nhận an toàn</Text>
              </View>
            ) : v.mriSafetyChecklist?.isScreened && !v.mriSafetyChecklist?.passed ? (
              <View style={{ backgroundColor: '#FEE2E2', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: '#FCA5A5', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <XCircle size={12} color="#DC2626" strokeWidth={2.4} />
                <Text style={{ color: '#DC2626', fontSize: 11, fontWeight: 'bold' }}>Chống chỉ định MRI</Text>
              </View>
            ) : screeningBadge(v.patientMriScreening) ? (
              <View style={[styles.declaredBadge, styles[`declared_${screeningBadge(v.patientMriScreening).tone}`]]}>
                <AlertTriangle size={12} color={screeningBadge(v.patientMriScreening).tone === 'danger' ? Colors.errorText : screeningBadge(v.patientMriScreening).tone === 'warning' ? Colors.warningText : Colors.infoText} strokeWidth={2.4} />
                <Text style={[styles.declaredText, styles[`declaredText_${screeningBadge(v.patientMriScreening).tone}`]]}>{screeningBadge(v.patientMriScreening).label}</Text>
              </View>
            ) : null}
          </View>
        )}

        {/* Thông báo chụp lại nếu có */}
        {v.status === 'chờ chụp lại' && Boolean(v.mriRescanReason) ? (
          <View style={{ backgroundColor: '#FFF7ED', borderWidth: 1, borderColor: '#FFEDD5', padding: 8, borderRadius: 6, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <RotateCcw size={14} color="#C2410C" />
            <Text style={{ color: '#C2410C', fontSize: 12 }}>
              <Text style={{ fontWeight: 'bold' }}>Yêu cầu chụp lại: </Text>{v.mriRescanReason}
            </Text>
          </View>
        ) : null}

        {/* Thông báo hủy ca nếu có */}
        {v.status === 'đã hủy' && Boolean(v.mriCancelReason) ? (
          <View style={{ backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA', padding: 8, borderRadius: 6, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <XCircle size={14} color="#991B1B" />
            <Text style={{ color: '#991B1B', fontSize: 12 }}>
              <Text style={{ fontWeight: 'bold' }}>Lý do hủy ca: </Text>{v.mriCancelReason}
            </Text>
          </View>
        ) : null}

        {/* Vitals */}
        {!isTechnician && Boolean(v.vitals?.bloodPressure) && (
          <View style={styles.vitalsRow}>
            <Activity size={13} color={Colors.brandGreen} strokeWidth={2.2} />
            <Text style={styles.vitalsLabel}>Sinh hiệu:</Text>
            <Text style={styles.vitalsValue}>
              HA {v.vitals.bloodPressure} | Mạch {v.vitals.pulse} | SpO₂ {v.vitals.spo2}%
            </Text>
          </View>
        )}

        {/* MRI Order info */}
        {Boolean(v.mriOrder?.region) && (
          <View style={[styles.mriInfo, { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }]}>
            <Scan size={13} color={Colors.brandGreen} strokeWidth={2.2} />
            <Text style={styles.mriInfoText}>
              Y lệnh MRI: <Text style={{ fontWeight: 'bold' }}>{v.mriOrder.region}</Text>
              {v.mriOrder.requestAiAnalysis ? ' · Yêu cầu AI phân tích' : ''}
              {v.mriSlot?.roomId?.name ? ` · ${v.mriSlot.roomId.name}${v.mriSlot.roomId.status === 'maintenance' ? ' (Bảo trì)' : v.mriSlot.roomId.status === 'inactive' ? ' (Ngưng dùng)' : ''}` : ''}
            </Text>
          </View>
        )}
        {v.mriOrder?.imagingResultId?.aiReport?.class_name ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: v.mriOrder.imagingResultId.aiReport.class_name === 'notumor' ? '#ECFDF5' : '#FEF2F2', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, marginBottom: 8, borderWidth: 1, borderColor: v.mriOrder.imagingResultId.aiReport.class_name === 'notumor' ? '#A7F3D0' : '#FECACA' }}>
            <Brain size={14} color={v.mriOrder.imagingResultId.aiReport.class_name === 'notumor' ? '#059669' : '#DC2626'} strokeWidth={2.4} />
            <Text style={{ fontSize: 12, fontWeight: '700', color: v.mriOrder.imagingResultId.aiReport.class_name === 'notumor' ? '#065F46' : '#991B1B' }}>
              Kết quả AI: {v.mriOrder.imagingResultId.aiReport.class_name.toUpperCase()} ({Number(v.mriOrder.imagingResultId.aiReport.confidence) <= 1 ? Math.round(Number(v.mriOrder.imagingResultId.aiReport.confidence) * 100) : Math.round(Number(v.mriOrder.imagingResultId.aiReport.confidence))}%)
            </Text>
          </View>
        ) : null}
        {consentFlagOf(v) ? <View style={styles.cardFlags}><Flag {...consentFlagOf(v)} /></View> : null}

        {/* Nurse info */}
        {!isTechnician && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <User size={13} color="#64748B" />
            <Text style={styles.subInfo}>
              Điều dưỡng: {v.nurseId?.profile?.name || v.nurseId?.email || 'Đã phân công'}
            </Text>
          </View>
        )}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2, marginBottom: 8 }}>
          <Clock size={12} color="#94A3B8" />
          <Text style={styles.subInfo}>
            {new Date(v.createdAt).toLocaleString('vi-VN')}
          </Text>
        </View>

        {/* Actions - differ by role */}
        <View style={styles.actions}>{renderActions(v)}</View>
      </View>
    );
  };

  const examActiveCount = visits.filter(v => 
    !['hoàn tất', 'đã đóng', 'đã hủy', 'no_show'].includes(v.status) &&
    ['đang chờ', 'chờ khám bệnh', 'đang khám', 'chờ nhập viện', 'tái khám định kỳ'].includes(v.status)
  ).length;

  const mriActiveCount = visits.filter(v => 
    !['hoàn tất', 'đã đóng', 'đã hủy'].includes(v.status) &&
    ['chờ chụp', 'chờ chụp lại', 'chờ chụp sau phẫu thuật', 'đang chụp', 'chờ kết quả AI', 'lỗi AI', 'chờ bác sĩ đọc', 'chờ hội chẩn'].includes(v.status)
  ).length;

  const mriScanningCount = visits.filter(v =>
    !['hoàn tất', 'đã đóng', 'đã hủy'].includes(v.status) &&
    ['chờ chụp', 'chờ chụp lại', 'chờ chụp sau phẫu thuật', 'đang chụp'].includes(v.status)
  ).length;

  const mriPostScanCount = visits.filter(v =>
    !['hoàn tất', 'đã đóng', 'đã hủy'].includes(v.status) &&
    ['chờ kết quả AI', 'lỗi AI', 'chờ bác sĩ đọc', 'chờ hội chẩn'].includes(v.status)
  ).length;

  // Lễ tân & điều dưỡng: cùng một bảng gọi số ca khám (giao diện nhất quán giữa 2 vai trò)
  if (isReceptionist || isNurse) {
    return (
      <ResponsiveLayout navigation={navigation} title="Hàng chờ ca khám" user={user} activeRoute={`DoctorWorkQueue_${currentMode}`}>
        <ReceptionQueueBoard navigation={navigation} role={user?.role} />
      </ResponsiveLayout>
    );
  }

  const screenTitle = isNurse ? 'Hàng đợi đo sinh hiệu' : isTechnician ? 'Hàng đợi phòng chụp MRI 3.0T' : 'Hàng đợi khám & chẩn đoán';

  return (
    <ResponsiveLayout navigation={navigation} title={screenTitle} user={user} activeRoute={`DoctorWorkQueue_${effectiveMode}`}>
      <ScrollView>
        <PageContainer style={styles.page}>
          <View style={styles.bannerBlock}>
            <StaffBanner
              image={isTechnician ? RECEPTION_IMAGES.mriFilms : effectiveMode === 'mriQueue' ? RECEPTION_IMAGES.mriFilms : RECEPTION_IMAGES.mriDiscuss}
              tone="indigo"
              eyebrow={isTechnician ? 'Phòng chụp MRI' : 'Hàng đợi bác sĩ'}
              title={screenTitle}
              subtitle={isTechnician
                ? 'Kiểm tra an toàn từ trường, vận hành chụp MRI, lọc lát cắt và tải phim lên hệ thống AI / Mini-PACS.'
                : 'Ca cấp cứu luôn nằm đầu danh sách. Bấm thao tác ở cuối mỗi dòng để khám, kê đơn hoặc đọc kết quả phim.'}
              right={(
                <BannerStats items={isTechnician ? [
                  { icon: QStatWait, value: mriScanningCount, label: 'Chờ / Đang chụp' },
                  { icon: QStatMri, value: mriPostScanCount, label: 'Đã chụp / AI' },
                  { icon: QStatEmergency, value: emergencyCount, label: 'Ca cấp cứu' },
                ] : [
                  { icon: QStatWait, value: examActiveCount, label: 'Khám lâm sàng' },
                  { icon: QStatMri, value: mriActiveCount, label: 'Chụp MRI' },
                  { icon: QStatEmergency, value: emergencyCount, label: 'Ca cấp cứu' },
                ]} />
              )}
            >
              <View style={[styles.bannerBtns, isTechnician && { marginBottom: 0 }]}>
                <Pressable style={styles.bannerGhost} onPress={fetchData}>
                  <QBtnRefresh size={15} color="#FFFFFF" />
                  <Text style={styles.bannerGhostText}>Làm mới</Text>
                </Pressable>
              </View>
            </StaffBanner>
            {!isTechnician && (
              <PillTabs
                tabs={[
                  { key: 'all', label: 'Tất cả', icon: QStatAll, count: examActiveCount + mriActiveCount },
                  { key: 'examQueue', label: 'Khám lâm sàng', icon: QStatWait, count: examActiveCount },
                  { key: 'mriQueue', label: 'Chụp MRI', icon: QStatMri, count: mriActiveCount },
                ]}
                value={currentMode}
                onChange={(k) => { setMenuFor(null); setCurrentMode(k); }}
              />
            )}
          </View>
          <View style={styles.toolbar}>
            <View style={styles.seg}>
              {[
                { key: 'queue', label: 'Đang xử lý', count: activeVisits.length },
                { key: 'done', label: 'Đã xong', count: doneVisits.length },
              ].map(t => (
                <Pressable
                  key={t.key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: activeTab === t.key }}
                  onPress={() => { setMenuFor(null); setActiveTab(t.key); }}
                  style={({ hovered }) => [styles.segBtn, activeTab === t.key && styles.segBtnActive, hovered && activeTab !== t.key && styles.segBtnHover]}
                >
                  <Text style={[styles.segText, activeTab === t.key && styles.segTextActive]}>{t.label} · {t.count}</Text>
                </Pressable>
              ))}
            </View>
            {activeTab === 'queue' && emergencyCount > 0 ? (
              <Flag tone="danger" icon={Flame} label={`${emergencyCount} ca cấp cứu`} />
            ) : null}
          </View>

          {effectiveMode === 'mriQueue' && mriRooms.length > 0 && mriRooms.every((r) => r.status !== 'active') ? (
            <View style={{ backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA', borderRadius: 12, padding: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 240 }}>
                <AlertTriangle size={18} color="#DC2626" />
                <Text style={{ color: '#991B1B', fontSize: 13, fontWeight: '600', flex: 1 }}>
                  Tất cả phòng máy MRI hiện đang Bảo trì hoặc Ngưng dùng. Hệ thống sẽ chặn đưa bệnh nhân vào buồng chụp cho tới khi có ít nhất 1 phòng hoạt động.
                </Text>
              </View>
              <Pressable onPress={() => navigation.navigate('MriRooms')} style={{ backgroundColor: '#DC2626', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}>
                <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>Mở Phòng máy MRI</Text>
              </Pressable>
            </View>
          ) : null}

          {loading ? (
            <View style={styles.empty}>
              <ActivityIndicator size="large" color={Colors.brandGreen} />
              <Text style={styles.emptyText}>Đang tải…</Text>
            </View>
          ) : shownList.length === 0 ? (
            <View style={styles.empty}>
              <View style={styles.emptyIconWrap}>
                {activeTab === 'queue' ? <Inbox size={26} color={Colors.brandGreen} strokeWidth={2} /> : <CheckCircle2 size={26} color={Colors.brandGreen} strokeWidth={2} />}
              </View>
              <Text style={styles.emptyText}>
                {activeTab === 'queue' ? 'Không có ca nào đang chờ xử lý' : 'Chưa có ca hoàn tất'}
              </Text>
              <Text style={styles.emptyHint}>
                {activeTab === 'queue' ? 'Ca mới do điều dưỡng/lễ tân tiếp nhận sẽ hiện ở đây. Bấm "Làm mới" để cập nhật.' : 'Ca đã kết thúc trong hàng đợi này sẽ được lưu ở đây.'}
              </Text>
            </View>
          ) : tableLayout ? (
            <View style={styles.table}>
              <View style={[styles.tr, styles.thead]}>
                <Text style={[styles.th, styles.colNo]}>STT</Text>
                <Text style={[styles.th, styles.colPatient]}>Bệnh nhân</Text>
                <Text style={[styles.th, styles.colStatus]}>Trạng thái</Text>
                <Text style={[styles.th, styles.colInfo]}>{effectiveMode === 'mriQueue' ? 'Y lệnh chụp' : effectiveMode === 'all' ? 'Sinh hiệu / y lệnh chụp' : 'Sinh hiệu'}</Text>
                <Text style={[styles.th, styles.colTime]}>Tiếp nhận</Text>
                <Text style={[styles.th, styles.colActions, styles.thRight]}>Thao tác</Text>
              </View>
              <FlatList
                data={shownList}
                keyExtractor={(item, idx) => String(item._id || idx)}
                scrollEnabled={false}
                initialNumToRender={12}
                maxToRenderPerBatch={12}
                windowSize={7}
                renderItem={({ item, index }) => renderVisitRow(item, index)}
              />
            </View>
          ) : (
            <FlatList
              data={shownList}
              keyExtractor={(item, idx) => String(item._id || idx)}
              scrollEnabled={false}
              initialNumToRender={12}
              maxToRenderPerBatch={12}
              windowSize={7}
              contentContainerStyle={styles.list}
              renderItem={({ item, index }) => renderVisitCard(item, index)}
            />
          )}
        </PageContainer>
      </ScrollView>

      {/* MRI Order Modal */}
      <Modal visible={mriModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <Scan size={20} color={Colors.brandGreen} strokeWidth={2.4} />
              <Text style={styles.modalTitle}>Ra y lệnh chụp MRI</Text>
            </View>
            <Text style={styles.modalSub}>
              Bệnh nhân: {selectedVisit?.patientId?.profile?.name || selectedVisit?.patientId?.profile?.fullName || selectedVisit?.patientId?.email}
            </Text>

            {/* Vùng chụp */}
            <Text style={styles.fieldLabel}>Vùng Chụp *</Text>
            <View style={[styles.chipRow, { flexWrap: 'wrap' }]}>
              {['Não bộ', 'Hố sau & Tuyến yên', 'Cột sống cổ', 'Cột sống ngực', 'Cột sống thắt lưng', 'Tủy sống toàn phần'].map(r => (
                <TouchableOpacity
                  key={r}
                  style={[styles.chip, region === r && styles.chipActive]}
                  onPress={() => setRegion(r)}
                >
                  <Text style={[styles.chipText, region === r && styles.chipTextActive]}>{r}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Kịch bản lâm sàng & Protocol chụp U não */}
            <Text style={styles.fieldLabel}>Kịch bản Lâm sàng & Protocol Chuỗi xung U não *</Text>
            <View style={[styles.chipRow, { flexWrap: 'wrap' }]}>
              {[
                { sc: 'initial_diagnosis', pr: 'BRAIN_TUMOR_STANDARD', label: 'Chẩn đoán mới (T1/T2/FLAIR/DWI)' },
                { sc: 'pre_op', pr: 'PRE_OP_NAVIGATION', label: 'Định vị Tiền phẫu (3D T1C+ 1mm)' },
                { sc: 'post_op_72h', pr: 'POST_OP_72H', label: 'Hậu phẫu sớm ≤ 72h (Đánh giá EOR)' },
                { sc: 'surveillance_rano', pr: 'RANO_FOLLOWUP', label: 'Tái khám đối chiếu RANO' },
              ].map(item => (
                <TouchableOpacity
                  key={item.sc}
                  style={[styles.chip, clinicalScenario === item.sc && styles.chipActive]}
                  onPress={() => {
                    setClinicalScenario(item.sc);
                    setProtocolCode(item.pr);
                    if (['pre_op', 'post_op_72h', 'surveillance_rano'].includes(item.sc)) {
                      setWithContrast(true);
                    }
                  }}
                >
                  <Text style={[styles.chipText, clinicalScenario === item.sc && styles.chipTextActive]}>{item.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Ghi chú */}
            {technicians.length > 0 && (<><Text style={styles.fieldLabel}>Kỹ thuật viên chụp (Tùy chọn)</Text><View style={[styles.chipRow, { flexWrap: 'wrap' }]}><TouchableOpacity style={[styles.chip, !technicianId && styles.chipActive]} onPress={() => setTechnicianId('')}><Text style={[styles.chipText, !technicianId && styles.chipTextActive]}>Tự động phân bổ</Text></TouchableOpacity>{technicians.map(t => (<TouchableOpacity key={t._id} style={[styles.chip, technicianId === t._id && styles.chipActive]} onPress={() => setTechnicianId(t._id)}><Text style={[styles.chipText, technicianId === t._id && styles.chipTextActive]}>{t.profile?.name || t.profile?.fullName || t.email}</Text></TouchableOpacity>))}</View></>)}
            <Text style={styles.fieldLabel}>Dặn thêm (KTV và bệnh nhân đều thấy)</Text>
            <TextInput
              style={styles.textArea}
              placeholder="Ví dụ: mang theo phim cũ, nhịn ăn 6 giờ, lưu ý tư thế khi chụp..."
              multiline
              numberOfLines={3}
              value={instructions}
              onChangeText={setInstructions}
            />

            {/* Yêu cầu AI */}
            <TouchableOpacity style={styles.aiToggleRow} onPress={() => setRequestAi(v => !v)}>
              <View style={[styles.checkbox, requestAi && styles.checkboxChecked]}>
                {requestAi && <CheckCircle2 size={13} color="#FFFFFF" />}
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Cpu size={14} color={Colors.brandGreen} strokeWidth={2.2} />
                <Text style={styles.aiToggleText}>Yêu cầu AI phân tích kết quả sau khi chụp</Text>
              </View>
            </TouchableOpacity>

            {/* UC-PAT-06: tiêm cản quang → bệnh nhân ký phiếu đồng thuận trên app */}
            <TouchableOpacity style={styles.aiToggleRow} onPress={() => setWithContrast(v => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: withContrast }}>
              <View style={[styles.checkbox, withContrast && styles.checkboxChecked]}>
                {withContrast && <CheckCircle2 size={13} color="#FFFFFF" />}
              </View>
              <View style={styles.contrastToggleBody}>
                <Text style={styles.aiToggleText}>Có tiêm thuốc cản quang Gadolinium</Text>
                <Text style={styles.contrastToggleHint}>Bệnh nhân trả lời sàng lọc và ký phiếu đồng thuận trên ứng dụng.</Text>
              </View>
            </TouchableOpacity>

            {/* Buttons */}
            <View style={styles.modalBtns}>
              <TouchableOpacity style={styles.btnCancel} onPress={() => setMriModal(false)}>
                <Text style={styles.btnCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.btnConfirm} onPress={handleIssueMriOrder} disabled={mriLoading}>
                {mriLoading
                  ? <ActivityIndicator color="#fff" />
                  : <Text style={styles.btnConfirmText}>Xác Nhận Ra Y Lệnh</Text>
                }
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Upload Modal - Chuẩn hóa Mini-PACS & KTV 2 Vùng */}
      <Modal visible={uploadModal} transparent animationType="slide" onRequestClose={() => setUploadModal(false)}>
        <View style={[styles.modalOverlay, { justifyContent: 'center', padding: 16 }]}>
          <View style={[styles.modalBox, { padding: 0, overflow: 'hidden', maxWidth: 1280, maxHeight: '95%', alignSelf: 'center', width: '96%', borderRadius: 20 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 20, backgroundColor: '#FAFAFF', borderBottomWidth: 1, borderBottomColor: '#E2E8F0', flexShrink: 0 }}>
              <View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <UploadCloud size={20} color={Colors.brandGreen} />
                  <Text style={{ fontSize: 18, fontWeight: 'bold', color: '#0F172A' }}>Nộp Phim Chụp & Lưu Trữ Mini-PACS</Text>
                </View>
                <Text style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>
                  Ca chụp: <Text style={{ fontWeight: '600', color: Colors.brandNavy }}>MRI vùng {activeVisit?.mriOrder?.region || 'Não bộ'}</Text> — {activeVisit?.patientId?.profile?.name || 'Bệnh nhân'}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setUploadModal(false)} style={{ padding: 4 }}>
                <X size={20} color="#64748B" />
              </TouchableOpacity>
            </View>
            
            <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 20 }}>
              {/* ── BỘ LỌC THƯ MỤC CA CHỤP MRI THÔNG MINH (~1,000 ẢNH -> ~10 LÁT RÕ NHẤT) ── */}
              <KtvStudyTriagePanel
                visit={activeVisit}
                onComplete={({ images: pickedImages, sliceSeriesMeta: pickedMeta, primarySliceIndex: pIdx, triageSummary, triageAiPreview }) => {
                  setUploadedImages(pickedImages || []);
                  setSliceSeriesMeta(pickedMeta || []);
                  setPrimarySliceIndex(Number.isInteger(pIdx) ? pIdx : 0);
                  setUploadAiPreview(triageAiPreview || null);
                    if (triageSummary && !techNotes.trim()) {
                      const diag = triageAiPreview?.studyDiagnosisSummary;
                      const domNote = diag?.totalAnalyzed
                        ? ` Đa số toàn thư mục (${diag.totalAnalyzed} lát): ${diag.dominantCount}/${diag.totalAnalyzed} lát (${diag.dominantPctOfTotal}%) là ${String(diag.dominantClass || 'notumor').toUpperCase()}.`
                        : '';
                      setTechNotes(
                        `Đã phân tích AI chi tiết từ ${triageSummary.totalUploadedRaw || 0} ảnh MRI (bỏ ${triageSummary.ignoredSequenceCount || 0} ảnh định vị/localizer), chọn ${pickedImages?.length || 0} lát cắt rõ khối u nhất.${domNote}`
                      );
                    }
                }}
              />

              {/* ── VÙNG 1: KEY SLICES (BẮT BUỘC) ────────────────────── */}
              <View style={{ backgroundColor: '#F8FAFC', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 16 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#1E293B' }}>
                    ① Ảnh cắt lớp tiêu biểu (Key Slices) <Text style={{ color: '#EF4444' }}>*</Text>
                  </Text>
                  <View style={{ backgroundColor: uploadedImages.length > 0 ? '#DCFCE7' : '#FEE2E2', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 }}>
                    <Text style={{ fontSize: 11, fontWeight: 'bold', color: uploadedImages.length > 0 ? '#166534' : '#991B1B' }}>
                      {uploadedImages.length}/15 ảnh
                    </Text>
                  </View>
                </View>
                <Text style={{ fontSize: 12, color: '#64748B', marginBottom: 10 }}>
                  Chọn 1 – 15 lát cắt rõ tổn thương nhất (.jpg, .png — khuyến nghị ~10 lát từ bộ lọc) phục vụ AI sàng lọc u tức thì và hiển thị nhanh trên Web EMR. Bấm ★ để đổi ảnh đại diện.
                </Text>

                <FinalizedSliceGallery
                  images={uploadedImages}
                  sliceSeriesMeta={sliceSeriesMeta}
                  primarySliceIndex={primarySliceIndex}
                  aiResult={uploadAiPreview}
                  onSelectPrimary={(idx) => setPrimarySliceIndex(idx)}
                  onRemoveSlice={handleRemoveImage}
                  onOpenDicomViewer={() => {
                    setUploadModal(false);
                    navigation.navigate('DicomViewer', {
                      draftImages: uploadedImages,
                      sliceSeriesMeta,
                      aiReportData: uploadAiPreview,
                      patientName: activeVisit?.patientId?.profile?.fullName || activeVisit?.patientId?.profile?.name || 'Bệnh nhân',
                      medicalId: activeVisit?.patientId?.profile?.medicalId || activeVisit?.patientId?.profile?.patientId || '',
                      procedure: `MRI vùng ${activeVisit?.mriOrder?.region || 'Não bộ'}`,
                      visitId: activeVisit?._id || null,
                    });
                  }}
                />

                {uploadedImages.length < 15 && (
                  <TouchableOpacity
                    style={[styles.textArea, { alignItems: 'center', justifyContent: 'center', paddingVertical: 14, borderStyle: 'dashed', borderColor: '#7C3AED', borderWidth: 1.5, backgroundColor: '#FAF5FF' }]}
                    onPress={handlePickAndUpload}
                    disabled={uploading}
                  >
                    {uploading ? (
                      <View style={{ alignItems: 'center' }}>
                        <ActivityIndicator color={Colors.brandGreen} />
                        <Text style={{ color: Colors.brandGreen, marginTop: 8, fontSize: 13, fontWeight: '600' }}>Đang tải ảnh cắt lớp lên...</Text>
                      </View>
                    ) : (
                      <View style={{ alignItems: 'center' }}>
                        <ImageIcon size={22} color={Colors.brandGreen} />
                        <Text style={{ color: Colors.brandGreen, fontWeight: 'bold', marginTop: 4, fontSize: 12.5 }}>
                          + Chọn thêm lát cắt lẻ thủ công (.jpg, .png)
                        </Text>
                        <Text style={{ color: '#94A3B8', fontSize: 11, marginTop: 2 }}>
                          (Đã chọn {uploadedImages.length}/15 ảnh — Khuyến nghị ~10 lát rõ khối u nhất)
                        </Text>
                      </View>
                    )}
                  </TouchableOpacity>
                )}
              </View>

              {/* ── VÙNG 2: DICOM ARCHIVE (TÙY CHỌN) ────────────────── */}
              <View style={{ backgroundColor: '#F8FAFC', padding: 14, borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', marginBottom: 16 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <Text style={{ fontSize: 14, fontWeight: 'bold', color: '#1E293B' }}>
                    ② Trọn bộ thư mục DICOM gốc (Mini-PACS)
                  </Text>
                  <View style={{ backgroundColor: '#EDE9FE', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 }}>
                    <Text style={{ fontSize: 11, fontWeight: 'bold', color: '#6D28D9' }}>Tùy chọn • Tối đa 600MB</Text>
                  </View>
                </View>
                <Text style={{ fontSize: 12, color: '#64748B', marginBottom: 10 }}>
                  Nén toàn bộ file DICOM của ca chụp thành 1 tệp <Text style={{ fontWeight: 'bold' }}>.zip</Text> hoặc <Text style={{ fontWeight: 'bold' }}>.rar</Text> để lưu trữ lâu dài và đồng bộ Google Drive bệnh viện.
                </Text>

                {dicomZipFile ? (
                  <View style={{ backgroundColor: '#F5F3FF', borderWidth: 1, borderColor: '#DDD6FE', borderRadius: 10, padding: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, marginRight: 10 }}>
                      <Archive size={26} color="#6D28D9" />
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 13, fontWeight: 'bold', color: '#4C1D95' }} numberOfLines={1}>
                          {dicomZipFile.filename}
                        </Text>
                        <Text style={{ fontSize: 11, color: '#6D28D9', marginTop: 2 }}>
                          Dung lượng: <Text style={{ fontWeight: 'bold' }}>{formatBytes(dicomZipFile.size)}</Text> • Sẵn sàng lưu trữ PACS
                        </Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      style={{ backgroundColor: '#FEE2E2', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, flexDirection: 'row', alignItems: 'center', gap: 4 }}
                      onPress={handleRemoveDicomZip}
                    >
                      <Trash2 size={12} color="#DC2626" />
                      <Text style={{ color: '#DC2626', fontSize: 12, fontWeight: 'bold' }}>Gỡ bỏ</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={[styles.textArea, { alignItems: 'center', justifyContent: 'center', paddingVertical: 20, borderStyle: 'dashed', borderColor: '#6366F1', borderWidth: 1.5, backgroundColor: '#EEF2FF' }]}
                    onPress={handlePickAndUploadDicomZip}
                    disabled={uploadingZip}
                  >
                    {uploadingZip ? (
                      <View style={{ alignItems: 'center' }}>
                        <ActivityIndicator color="#4F46E5" />
                        <Text style={{ color: '#4F46E5', marginTop: 8, fontSize: 12, fontWeight: '600' }}>Đang tải luồng file nén DICOM lên máy chủ...</Text>
                        <Text style={{ color: '#6B7280', fontSize: 11, marginTop: 2 }}>Quá trình có thể mất vài giây tùy dung lượng mạng.</Text>
                      </View>
                    ) : (
                      <View style={{ alignItems: 'center' }}>
                        <UploadCloud size={26} color="#4F46E5" />
                        <Text style={{ color: '#4F46E5', fontWeight: 'bold', marginTop: 6, fontSize: 13 }}>
                          + Chọn file nén DICOM (.zip, .rar)
                        </Text>
                        <Text style={{ color: '#94A3B8', fontSize: 11, marginTop: 2 }}>
                          Hỗ trợ file nén series lên đến 600MB
                        </Text>
                      </View>
                    )}
                  </TouchableOpacity>
                )}
              </View>

              {/* ── VÙNG 3: GHI CHÚ KỸ THUẬT ──────────────────────────── */}
              <Text style={styles.fieldLabel}>③ Ghi chú kỹ thuật viên (tùy chọn)</Text>
              <TextInput
                style={styles.textArea}
                placeholder="Ghi chú về tư thế bệnh nhân, chất lượng xung chụp, cản quang..."
                multiline
                numberOfLines={3}
                value={techNotes}
                onChangeText={setTechNotes}
              />
            </ScrollView>

            {uploadedImages.length > 0 && (
              <View style={{ backgroundColor: '#ECFDF5', borderTopWidth: 1, borderTopColor: '#A7F3D0', paddingHorizontal: 20, paddingVertical: 10 }}>
                <Text style={{ color: '#065F46', fontSize: 12.5, fontWeight: '700' }}>
                  ✓ Đã sẵn sàng {uploadedImages.length} lát cắt MRI{uploadAiPreview ? ' kèm phân tích AI 3 tầng' : ''}. Bấm "Nộp kết quả phim chụp" bên dưới để lưu và gửi cho bác sĩ xem ảnh.
                </Text>
              </View>
            )}

            <View style={[styles.modalBtns, { padding: 20, marginTop: 0, borderTopWidth: 1, borderTopColor: '#E2E8F0', backgroundColor: '#FAFAFF' }]}>
              <TouchableOpacity style={styles.btnCancel} onPress={() => setUploadModal(false)}>
                <Text style={styles.btnCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.btnConfirm,
                  (uploadedImages.length === 0 || submitting || uploading || uploadingZip) && { opacity: 0.5 }
                ]}
                onPress={handleSubmitResult}
                disabled={uploadedImages.length === 0 || submitting || uploading || uploadingZip}
              >
                {submitting ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <ActivityIndicator color="#fff" />
                    <Text style={styles.btnConfirmText}>Đang lưu trữ...</Text>
                  </View>
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <CheckCircle2 size={15} color="#fff" />
                    <Text style={styles.btnConfirmText}>Nộp kết quả phim chụp</Text>
                  </View>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Emergency Modal */}
      <Modal visible={emergencyModal} transparent animationType="slide" onRequestClose={() => setEmergencyModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalBox, { backgroundColor: '#FFF5F5', borderColor: '#FCA5A5', borderWidth: 2 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <AlertTriangle size={22} color="#DC2626" />
              <Text style={[styles.modalTitle, { color: '#991B1B', marginBottom: 0 }]}>Kích hoạt cảnh báo cấp cứu</Text>
            </View>
            <Text style={styles.modalSub}>
              Bệnh nhân: <Text style={{ fontWeight: 'bold', color: '#1E293B' }}>{emergencyVisit?.patientId?.profile?.name || 'Bệnh nhân'}</Text>
            </Text>

            <Text style={styles.fieldLabel}>Mức độ cảnh báo cấp cứu (Priority Level):</Text>
            <View style={{ flexDirection: 'row', gap: 10, marginBottom: 12 }}>
              <TouchableOpacity
                style={{
                  flex: 1, paddingVertical: 10, borderRadius: 8, alignItems: 'center',
                  backgroundColor: emergencyLevel === 'RED' ? '#DC2626' : '#FEE2E2',
                  borderWidth: 1, borderColor: '#DC2626'
                }}
                onPress={() => setEmergencyLevel('RED')}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <AlertCircle size={15} color={emergencyLevel === 'RED' ? '#FFFFFF' : '#991B1B'} />
                  <Text style={{ color: emergencyLevel === 'RED' ? '#FFFFFF' : '#991B1B', fontWeight: 'bold', fontSize: 13 }}>
                    CẤP CỨU ĐỎ (RED)
                  </Text>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                style={{
                  flex: 1, paddingVertical: 10, borderRadius: 8, alignItems: 'center',
                  backgroundColor: emergencyLevel === 'ORANGE' ? '#EA580C' : '#FFEDD5',
                  borderWidth: 1, borderColor: '#EA580C'
                }}
                onPress={() => setEmergencyLevel('ORANGE')}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <AlertTriangle size={15} color={emergencyLevel === 'ORANGE' ? '#FFFFFF' : '#9A3412'} />
                  <Text style={{ color: emergencyLevel === 'ORANGE' ? '#FFFFFF' : '#9A3412', fontWeight: 'bold', fontSize: 13 }}>
                    CẤP CỨU CAM (ORANGE)
                  </Text>
                </View>
              </TouchableOpacity>
            </View>

            <Text style={styles.fieldLabel}>Lý do cấp cứu khẩn cấp:</Text>
            <TextInput
              style={[styles.textArea, { backgroundColor: '#FFFFFF' }]}
              placeholder="Nhập lý do kích hoạt cấp cứu (VD: tăng áp lực nội sọ cấp, dọa tụt kẹt não, co giật liên tục do khối u não...)"
              multiline
              numberOfLines={3}
              value={emergencyReason}
              onChangeText={setEmergencyReason}
            />

            <View style={styles.modalBtns}>
              <TouchableOpacity style={styles.btnCancel} onPress={() => setEmergencyModal(false)}>
                <Text style={styles.btnCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btnConfirm, { backgroundColor: '#DC2626' }]}
                onPress={handleSendEmergencyAlert}
                disabled={triggeringEmergency}
              >
                {triggeringEmergency ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                    <BellRing size={16} color="#FFF" />
                    <Text style={styles.btnConfirmText}>PHÁT TÍN HIỆU CẤP CỨU</Text>
                  </View>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ── [THỰC TẾ BV: NGHỊCH LÝ 3] MODAL BẢNG KIỂM AN TOÀN CHỤP MRI ────────────── */}
      <MriSafetyCheckModal
        visible={safetyModal}
        onClose={() => setSafetyModal(false)}
        patientName={safetyVisit?.patientId?.profile?.name || 'Bệnh nhân'}
        hasPacemakerOrMetal={hasPacemakerOrMetal}
        setHasPacemakerOrMetal={setHasPacemakerOrMetal}
        hasClaustrophobia={hasClaustrophobia}
        setHasClaustrophobia={setHasClaustrophobia}
        hasKidneyDisease={hasKidneyDisease}
        setHasKidneyDisease={setHasKidneyDisease}
        isPregnant={isPregnant}
        setIsPregnant={setIsPregnant}
        safetyNotes={safetyNotes}
        setSafetyNotes={setSafetyNotes}
        patientScreening={safetyVisit?.patientMriScreening}
        onSubmit={handleSubmitSafety}
        submitting={submittingSafety}
        confirmMode={confirmMode}
        confirmReason={confirmReason}
        setConfirmReason={setConfirmReason}
        mrDocName={mrDoc?.name || ''}
        onPickDoc={pickMrDoc}
        uploadingDoc={uploadingDoc}
      />

      {/* ── [THỰC TẾ BV: NGHỊCH LÝ 4] MODAL YÊU CẦU CHỤP LẠI (RESCAN) ───────────────── */}
      <MriRescanModal
        visible={rescanModal}
        onClose={() => setRescanModal(false)}
        patientName={rescanVisit?.patientId?.profile?.name || 'Bệnh nhân'}
        rescanReason={rescanReason}
        setRescanReason={setRescanReason}
        onConfirm={handleConfirmRescan}
        submitting={submittingRescan}
      />

      {/* ── [THỰC TẾ BV: NGHỊCH LÝ 4] MODAL HỦY CA CHỤP MRI ───────────────────────── */}
      <ContrastConsentReview
        visible={Boolean(consentVisit)}
        onClose={() => setConsentVisit(null)}
        consent={consentVisit?.contrastConsent || null}
        patientName={consentVisit?.patientId?.profile?.name || 'Bệnh nhân'}
        canOverride={isDoctor || isRadiologist}
        onChanged={fetchData}
      />

      <MriCancelModal
        visible={cancelModal}
        onClose={() => setCancelModal(false)}
        patientName={cancelVisit?.patientId?.profile?.name || 'Bệnh nhân'}
        cancelReason={cancelReason}
        setCancelReason={setCancelReason}
        onConfirm={handleConfirmCancel}
        submitting={submittingCancel}
      />

    </ResponsiveLayout>
  );
};

const styles = StyleSheet.create({
  bannerBtns: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 18, marginBottom: 30 },
  bannerBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#FFFFFF', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 999 },
  bannerBtnText: { color: '#1E1B4B', fontWeight: '800', fontSize: 13 },
  bannerGhost: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.45)', paddingVertical: 9, paddingHorizontal: 16, borderRadius: 999 },
  bannerGhostText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  bannerBlock: { marginBottom: 18 },
  // nhãn lời khai sàng lọc MRI của bệnh nhân (thẻ ca chụp trên điện thoại)
  declaredBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 4 },
  declared_danger: { backgroundColor: Colors.errorBg, borderColor: Colors.errorText },
  declared_warning: { backgroundColor: Colors.warningBg, borderColor: Colors.warningText },
  declared_info: { backgroundColor: Colors.infoBg, borderColor: Colors.infoBg },
  declaredText: { fontSize: 12, fontWeight: '700' },
  declaredText_danger: { color: Colors.errorText },
  declaredText_warning: { color: Colors.warningText },
  declaredText_info: { color: Colors.infoText },
  page: { paddingTop: 20, paddingBottom: 32 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 16 },
  seg: { flexDirection: 'row', backgroundColor: '#EEF2F7', borderRadius: 10, padding: 3, gap: 2 },
  segBtn: { height: 34, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 8 },
  segBtnActive: { backgroundColor: Colors.surface, boxShadow: '0 1px 2px rgba(11, 42, 85, 0.12)' },
  segBtnHover: { backgroundColor: 'rgba(255, 255, 255, 0.6)' },
  segText: { fontSize: 13, fontWeight: '600', color: Colors.slateMuted, fontVariant: ['tabular-nums'] },
  segTextActive: { color: Colors.brandNavy, fontWeight: '700' },
  flag: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', maxWidth: '100%', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  flagText: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  cardFlags: { flexDirection: 'row', marginBottom: 8 },
  // Bảng hàng đợi (desktop)
  table: { backgroundColor: Colors.surface, borderRadius: 14, borderWidth: 1, borderColor: Colors.border },
  tr: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16 },
  thead: { backgroundColor: Colors.background, paddingVertical: 10, borderTopLeftRadius: 13, borderTopRightRadius: 13 },
  th: { fontSize: 12, fontWeight: '600', color: Colors.slateMuted, textTransform: 'uppercase', letterSpacing: 0.4 },
  thRight: { textAlign: 'right' },
  trBody: { paddingVertical: 14, borderTopWidth: 1, borderTopColor: Colors.border },
  trUrgent: { backgroundColor: Colors.errorBg },
  trMenuOpen: { zIndex: 20 },
  colNo: { width: 32 },
  colPatient: { flex: 2.2, minWidth: 0 },
  colStatus: { flex: 1.5, minWidth: 0 },
  colInfo: { flex: 1.8, minWidth: 0 },
  colTime: { flex: 1.3, minWidth: 0 },
  colActions: { width: 280 },
  cellStack: { gap: 6, alignItems: 'flex-start' },
  cellNo: { fontSize: 14, fontWeight: '600', color: Colors.secondary, fontVariant: ['tabular-nums'] },
  cellName: { fontSize: 15, fontWeight: '700', color: Colors.brandNavy },
  cellSub: { fontSize: 13, color: Colors.secondary, marginTop: 2 },
  cellText: { fontSize: 14, color: Colors.slateDark },
  cellNum: { fontSize: 14, color: Colors.slateDark, fontVariant: ['tabular-nums'] },
  cellMuted: { fontSize: 14, color: Colors.secondary },
  cellNote: { fontSize: 13, lineHeight: 18 },
  cellNoteWarn: { color: Colors.warningText },
  cellNoteDanger: { color: Colors.errorText },
  rowActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8 },
  moreBtn: { width: 36, height: 36, borderRadius: 8, borderWidth: 1, borderColor: Colors.borderStrong, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.surface },
  moreBtnActive: { backgroundColor: Colors.background },
  menuBackdrop: { position: Platform.OS === 'web' ? 'fixed' : 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1 },
  menu: { position: 'absolute', top: 42, right: 0, zIndex: 2, minWidth: 200, paddingVertical: 6, backgroundColor: Colors.surface, borderRadius: 10, borderWidth: 1, borderColor: Colors.border, boxShadow: '0 4px 12px rgba(11, 42, 85, 0.10)' },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 40, paddingHorizontal: 14 },
  menuItemHover: { backgroundColor: Colors.background },
  menuText: { fontSize: 14, color: Colors.slateDark },
  menuTextDanger: { color: Colors.errorText, fontWeight: '600' },
  list: { gap: 12 },
  card: {
    backgroundColor: Colors.surface, borderRadius: 14, padding: 16,
    borderWidth: 1, borderColor: Colors.border,
    boxShadow: '0 1px 2px rgba(11, 42, 85, 0.05)',
  },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10, gap: 8 },
  patientName: { fontSize: 16, fontWeight: '700', color: Colors.brandNavy, marginBottom: 2 },
  reason: { fontSize: 13, color: Colors.slateMuted, lineHeight: 18 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  badgeText: { fontSize: 12, fontWeight: '700' },
  vitalsRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  vitalsLabel: { fontSize: 12, color: '#64748B', fontWeight: '600' },
  vitalsValue: { fontSize: 12, color: '#0F172A' },
  mriInfo: { backgroundColor: '#EEF3FA', padding: 8, borderRadius: 8, marginBottom: 6 },
  mriInfoText: { fontSize: 13, color: Colors.brandNavy },
  subInfo: { fontSize: 12, color: Colors.secondary, marginTop: 3 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  btnBase: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 12, borderRadius: 8 },
  btnPrimary: { backgroundColor: Colors.brandGreen },
  btnPrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  btnSecondary: { backgroundColor: Colors.surface, borderWidth: 1, borderColor: Colors.borderStrong },
  btnSecondaryText: { color: Colors.slateDark, fontSize: 13, fontWeight: '600' },
  btnDangerOutline: { backgroundColor: Colors.surface, borderWidth: 1, borderColor: '#FCA5A5' },
  btnDangerOutlineText: { color: '#B91C1C', fontSize: 13, fontWeight: '700' },
  btnMri: { backgroundColor: '#7C3AED', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  btnMriText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  empty: { alignItems: 'center', paddingVertical: 56, paddingHorizontal: 24, gap: 8 },
  emptyIconWrap: { width: 52, height: 52, borderRadius: 26, backgroundColor: Colors.brandGreenSoft, justifyContent: 'center', alignItems: 'center', marginBottom: 4 },
  emptyHint: { fontSize: 14, color: Colors.secondary, textAlign: 'center', maxWidth: 420, lineHeight: 20 },
  emptyIcon: { fontSize: 48 },
  emptyText: { fontSize: 15, color: Colors.secondary, fontWeight: '500' },
  // Modal
  modalOverlay: { flex: 1, backgroundColor: 'rgba(11, 42, 85, 0.45)', justifyContent: 'flex-end' },
  modalBox: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, maxHeight: '90%' },
  modalTitle: { fontSize: 20, fontWeight: '800', color: Colors.brandNavy, marginBottom: 4 },
  modalSub: { fontSize: 13, color: '#64748B', marginBottom: 16 },
  fieldLabel: { fontSize: 13, fontWeight: '600', color: '#334155', marginBottom: 8, marginTop: 12 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 4 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC' },
  chipActive: { backgroundColor: Colors.brandGreen, borderColor: Colors.brandGreen },
  chipText: { fontSize: 13, color: '#475569', fontWeight: '500' },
  chipTextActive: { color: '#fff' },
  noTechText: { fontSize: 12, color: '#EF4444', fontStyle: 'italic' },
  textArea: { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, padding: 12, fontSize: 13, color: '#0F172A', minHeight: 70, textAlignVertical: 'top', backgroundColor: '#F8FAFC' },
  aiToggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  checkbox: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: '#CBD5E1', justifyContent: 'center', alignItems: 'center' },
  checkboxChecked: { backgroundColor: Colors.brandGreen, borderColor: Colors.brandGreen },
  checkmark: { color: '#fff', fontSize: 13, fontWeight: 'bold' },
  aiToggleText: { fontSize: 13, color: '#334155', flex: 1 },
  modalBtns: { flexDirection: 'row', gap: 10, marginTop: 20 },
  btnCancel: { flex: 1, height: 48, borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0', justifyContent: 'center', alignItems: 'center' },
  btnCancelText: { fontSize: 15, color: '#64748B', fontWeight: '600' },
  btnConfirm: { flex: 2, height: 48, borderRadius: 12, backgroundColor: Colors.brandGreen, justifyContent: 'center', alignItems: 'center' },
  btnConfirmText: { fontSize: 15, color: '#fff', fontWeight: 'bold' },
  contrastToggleBody: { flex: 1, gap: 2 },
  contrastToggleHint: { fontSize: 13, color: Colors.slateMuted },
});

export default DoctorWorkQueueScreen;
