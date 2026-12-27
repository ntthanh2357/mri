import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Alert,
  useWindowDimensions,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { get, post } from '../services/api.service';
import { markDomainDirty } from '../utils/dataInvalidation';
import Colors from '../constants/colors';

// Tab hợp lệ — defaultTab lạ (vd. 'emr' từ nút "Bệnh án EMR") trước đây làm trang trống.
const VALID_TABS = ['lab', 'vitals', 'prescription', 'discharge', 'transfer', 'imaging'];
const sameLabRange = (a, b) => Boolean(a && b) && a.min === b.min && a.max === b.max;
const resolveGenderLabRange = (ref, gender) => {
  if (!ref) return null;
  if (gender === 'Nam') return ref.male || null;
  if (gender === 'Nữ') return ref.female || null;
  return sameLabRange(ref.male, ref.female) ? ref.male : null;
};
import ResponsiveLayout from '../components/ResponsiveLayout';
import PageHeader from '../components/layout/PageHeader';
import PageTabs from '../components/layout/PageTabs';
import PageContainer from '../components/layout/PageContainer';
import PatientSafetyStrip from '../components/staff/PatientSafetyStrip';
import {
  Edit2,
  Save,
  Plus,
  Printer,
  ShieldAlert,
  AlertTriangle,
  FolderArchive,
  Heart,
  Wind,
  Scale,
  Sparkles,
  Droplets,
} from 'lucide-react';
import ImagingTab from '../components/patientDetail/ImagingTab';
import VitalsTab from '../components/patientDetail/VitalsTab';
import LabOrdersTab from '../components/patientDetail/LabOrdersTab';
import PrescriptionTab from '../components/patientDetail/PrescriptionTab';
import DischargeTransferTab from '../components/patientDetail/DischargeTransferTab';
import { isFeatureEnabled } from '../constants/featureScope';
import { can } from '../constants/clinicalPermissions';

// Tab / dữ liệu chỉ tải khi vai trò được BE cho đọc (KTV xét nghiệm mở hồ sơ trước đây nhận 403 ở phim, giấy ra viện, chuyển tuyến).
// Bệnh nhân xem hồ sơ của chính mình: giấy ra viện, chuyển tuyến theo quyền tự xem.
const TAB_PERM = { discharge: 'dischargeRead', transfer: 'transferFormRead', imaging: 'imagingStaffRead' };
const canTab = (role, key) => !TAB_PERM[key] || can(role, TAB_PERM[key]) || (role === 'patient' && key !== 'imaging');

const calculateAge = (dob, birthYear) => {
  if (dob) {
    const birthDate = new Date(dob);
    const age = new Date().getFullYear() - birthDate.getFullYear();
    return isNaN(age) ? (birthYear ? new Date().getFullYear() - birthYear : 30) : age;
  }
  if (birthYear) {
    return new Date().getFullYear() - birthYear;
  }
  return 30;
};

const PatientDetailScreen = ({ route, navigation }) => {
  const patientId = route.params?.patientId;
  const visitId = route.params?.visitId;
  const { width } = useWindowDimensions();
  const isDesktop = width > 768;

  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState(null);
  const [patient, setPatient] = useState(null);
  const [vitals, setVitals] = useState([]);
  const [labOrders, setLabOrders] = useState([]);
  const [imagingResults, setImagingResults] = useState([]);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [activeTab, setActiveTab] = useState(VALID_TABS.includes(route.params?.defaultTab) ? route.params.defaultTab : 'lab'); // 'vitals', 'lab', 'imaging', 'prescription', 'discharge', 'transfer'
  // Tab mặc định (?defaultTab=) bị ẩn với vai trò này → về tab Xét nghiệm
  useEffect(() => { if (currentUser?.role && !canTab(currentUser.role, activeTab)) setActiveTab('lab'); }, [currentUser?.role, activeTab]);

  // State cho form ghi nhận sinh hiệu mới
  const [pulseInput, setPulseInput] = useState('');
  const [systolicInput, setSystolicInput] = useState('');
  const [diastolicInput, setDiastolicInput] = useState('');
  const [spo2Input, setSpo2Input] = useState('');
  const [weightInput, setWeightInput] = useState('');
  const [heightInput, setHeightInput] = useState('');
  const [isSubmittingVital, setIsSubmittingVital] = useState(false);

  // State cho LIS Simulator
  const [biomarkerList, setBiomarkerList] = useState([]);
  const [selectedBiomarkerCode, setSelectedBiomarkerCode] = useState('');
  const [customLisValue, setCustomLisValue] = useState('');
  const [customValidation, setCustomValidation] = useState(null); // { isAbnormal, direction, range }
  const [isSendingLis, setIsSendingLis] = useState(false);
  const [customLisCode, setCustomLisCode] = useState('GLU');

  const [labInputValues, setLabInputValues] = useState({});
  const [savingManualLab, setSavingManualLab] = useState(false);
  const [isEditingLab, setIsEditingLab] = useState(false);
  const [labActionBusy, setLabActionBusy] = useState(false);
  const labActionBusyRef = useRef(false);

  // State cho Đơn thuốc (Toa thuốc)
  const [prescriptions, setPrescriptions] = useState([]);
  const [prescriptionDiagnosis, setPrescriptionDiagnosis] = useState('');
  const [prescriptionNote, setPrescriptionNote] = useState('');
  const [prescriptionDrugs, setPrescriptionDrugs] = useState([]); // [{ name: '', quantity: 1, unit: 'viên', usage: '' }]
  const [selectedPredefinedDrug, setSelectedPredefinedDrug] = useState('');
  const [drugQuantity, setDrugQuantity] = useState('10');
  const [drugUnit, setDrugUnit] = useState('viên');
  const [drugUsage, setDrugUsage] = useState('Ngày uống 2 lần, mỗi lần 1 viên sau ăn');
  const [drugTimesPerDay, setDrugTimesPerDay] = useState('2');
  const [drugDurationDays, setDrugDurationDays] = useState('7');
  const [clinicalWarnings, setClinicalWarnings] = useState([]);
  const [clinicalClassifications, setClinicalClassifications] = useState([]);
  const [clinicalSafetyScore, setClinicalSafetyScore] = useState(100);
  const [clinicalSafetyStatus, setClinicalSafetyStatus] = useState('SAFE');
  const [clinicalEvaluationCoverage, setClinicalEvaluationCoverage] = useState(null);
  const [clinicalSources, setClinicalSources] = useState(null);
  const [aiConsultationData, setAiConsultationData] = useState(null);
  const [isConsultingAi, setIsConsultingAi] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideCategory, setOverrideCategory] = useState('BENEFIT_EXCEEDS_RISK');
  const [isSavingPrescription, setIsSavingPrescription] = useState(false);
  const [availableDrugs, setAvailableDrugs] = useState([]); // Kho thuốc của bệnh viện

  // State cho Giấy ra viện
  const [dischargePapers, setDischargePapers] = useState([]);
  const [dischargeNo, setDischargeNo] = useState('');
  const [hospitalNo, setHospitalNo] = useState('');
  const [dischargeDiagnosis, setDischargeDiagnosis] = useState('');
  const [dischargeTreatment, setDischargeTreatment] = useState('');
  const [dischargeNote, setDischargeNote] = useState('');
  const [dateIn, setDateIn] = useState(new Date());
  const [dateOut, setDateOut] = useState(new Date());
  const [isSavingDischarge, setIsSavingDischarge] = useState(false);

  // State cho Phiếu chuyển tuyến
  const [transferForms, setTransferForms] = useState([]);
  const [transferNo, setTransferNo] = useState('');
  const [transferHospitalNo, setTransferHospitalNo] = useState('');
  const [transferTo, setTransferTo] = useState('');
  const [transferClinicalSummary, setTransferClinicalSummary] = useState('');
  const [transferLabSummary, setTransferLabSummary] = useState('');
  const [transferDiagnosis, setTransferDiagnosis] = useState('');
  const [transferTreatment, setTransferTreatment] = useState('');
  const [transferDrugsUsed, setTransferDrugsUsed] = useState('');
  const [transferPatientStatus, setTransferPatientStatus] = useState('');
  const [transferReason, setTransferReason] = useState('1'); // '1' or '2'
  const [transferReasonDetail, setTransferReasonDetail] = useState('Phù hợp với quy định chuyển cấp chuyên môn kỹ thuật (**)');
  const [transferDirection, setTransferDirection] = useState('');
  const [transferOneYearValid, setTransferOneYearValid] = useState('Không');
  const [transferTransportation, setTransferTransportation] = useState('Xe cấp cứu');
  const [transferEscort, setTransferEscort] = useState('');
  const [isSavingTransfer, setIsSavingTransfer] = useState(false);

  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef(null);
  const safetySeqRef = useRef(0);

  // Fetch dữ liệu từ backend
  const fetchData = async () => {
    const reqSeq = ++loadSeqRef.current;
    try { loadAbortRef.current?.abort(); } catch {}
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    loadAbortRef.current = controller;
    const reqOpts = controller ? { signal: controller.signal } : {};

    setLoading(true);
    try {
      // 1. Lấy song song thông tin tài khoản hiện tại và hồ sơ bệnh nhân (khi đã có patientId)
      const [meData, prefetchedPatientRes] = await Promise.all([
        get('/auth/me', reqOpts),
        patientId
          ? get(`/api/patients/${patientId}`, reqOpts).catch((err) => ({ __patientErr: err }))
          : Promise.resolve(null),
      ]);
      if (reqSeq !== loadSeqRef.current || controller?.signal?.aborted) return;
      setCurrentUser(meData.user);

      // Xác định ID bệnh nhân cần lấy
      const targetPatientId = patientId || (meData.user.role === 'patient' ? meData.user._id : null);

      if (!targetPatientId) {
        Alert.alert('Lỗi', 'Không tìm thấy ID bệnh nhân.');
        navigation.navigate('Home');
        return;
      }

      // 2. Lấy chi tiết bệnh nhân (cho phép xuyên viện để phục vụ chuyển tuyến)
      let foundPatient = null;
      if (meData.user.role === 'patient' && meData.user._id === targetPatientId) {
        foundPatient = meData.user;
        setPatient(foundPatient);
      } else if (prefetchedPatientRes && !prefetchedPatientRes.__patientErr) {
        foundPatient = prefetchedPatientRes.data;
        setPatient(foundPatient);
      } else if (prefetchedPatientRes?.__patientErr) {
        const err = prefetchedPatientRes.__patientErr;
        if (err?.name === 'AbortError' || reqSeq !== loadSeqRef.current) return;
        Alert.alert('Lỗi', err.message || 'Không tìm thấy thông tin bệnh nhân trong hệ thống.');
        navigation.navigate('Home');
        return;
      } else {
        try {
          const patientRes = await get(`/api/patients/${targetPatientId}`, reqOpts);
          if (reqSeq !== loadSeqRef.current || controller?.signal?.aborted) return;
          foundPatient = patientRes.data;
          setPatient(foundPatient);
        } catch (err) {
          if (err?.name === 'AbortError' || reqSeq !== loadSeqRef.current) return;
          Alert.alert('Lỗi', err.message || 'Không tìm thấy thông tin bệnh nhân trong hệ thống.');
          navigation.navigate('Home');
          return;
        }
      }

      const myRole = meData.user.role;
      const medId = foundPatient?.profile?.medicalId;

      // 3-9. Tải song song sinh hiệu, xét nghiệm, phim MRI/CT, đơn thuốc, giấy ra viện, chuyển tuyến và kho thuốc
      const [
        vitalsData,
        ordersData,
        imagingSettled,
        presRes,
        discRes,
        transRes,
        drugsRes,
      ] = await Promise.all([
        get(`/api/patients/${targetPatientId}/vitals`, reqOpts),
        get(`/api/patients/${targetPatientId}/lab-orders`, reqOpts),
        (async () => {
          if (canTab(myRole, 'imaging')) try {
            const [imgMedRes, imgPatRes] = await Promise.all([
              medId ? get(`/api/v1/imaging/patient/${medId}`, reqOpts).catch(() => null) : Promise.resolve(null),
              get(`/api/v1/imaging/by-patient/${targetPatientId}`, reqOpts).catch(() => null),
            ]);
            let allImaging = imgMedRes?.success ? (imgMedRes.data || []) : [];
            if (imgPatRes?.success && imgPatRes.data?.length > 0) {
              const existingIds = new Set(allImaging.map(r => r._id));
              const extras = imgPatRes.data.filter(r => !existingIds.has(r._id));
              allImaging = [...allImaging, ...extras];
            }
            return allImaging;
          } catch (err) {
            console.warn('Lỗi tải phim MRI:', err);
          }
          return null;
        })(),
        get(`/api/patients/${targetPatientId}/prescriptions`, reqOpts).catch((err) => {
          console.warn('Lỗi tải đơn thuốc:', err);
          return null;
        }),
        (async () => {
          if (canTab(myRole, 'discharge')) try {
            return await get(`/api/patients/${targetPatientId}/discharge-papers`, reqOpts);
          } catch (err) {
            console.warn('Lỗi tải giấy ra viện:', err);
          }
          return null;
        })(),
        (async () => {
          if (canTab(myRole, 'transfer')) try {
            return await get(`/api/patients/${targetPatientId}/transfer-forms`, reqOpts);
          } catch (err) {
            console.warn('Lỗi tải phiếu chuyển tuyến:', err);
          }
          return null;
        })(),
        get('/api/drugs', reqOpts).catch((err) => {
          console.warn('Lỗi tải danh mục thuốc:', err);
          return null;
        }),
      ]);

      if (reqSeq !== loadSeqRef.current || controller?.signal?.aborted) return;

      setVitals(vitalsData.data || []);
      setLabOrders(ordersData.data || []);
      if (Array.isArray(imagingSettled)) {
        setImagingResults(imagingSettled);
      }
      if (presRes) {
        setPrescriptions(presRes.data || []);
      }
      if (discRes) {
        setDischargePapers(discRes.data || []);
      }
      if (transRes) {
        setTransferForms(transRes.data || []);
      }

      // Chọn mặc định phiếu đầu tiên để hiển thị chi tiết
      if (ordersData.data && ordersData.data.length > 0) {
        setSelectedOrder(ordersData.data[0]);
      } else {
        setSelectedOrder(null);
      }

      if (drugsRes && drugsRes.success) {
        setAvailableDrugs(drugsRes.data?.drugs || []);
      }

    } catch (error) {
      if (error?.name === 'AbortError' || reqSeq !== loadSeqRef.current) return;
      console.error('Lỗi tải dữ liệu chi tiết bệnh nhân:', error);
      Alert.alert('Lỗi', 'Không thể kết nối đến máy chủ để tải hồ sơ bệnh nhân.');
    } finally {
      if (reqSeq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    fetchData();
    return () => {
      try { loadAbortRef.current?.abort(); } catch {}
    };
  }, [patientId]);

  // Fetch danh sách biomarkers khi có phiếu XN được chọn
  useEffect(() => {
    if (!selectedOrder) return;
    const loadBiomarkers = async () => {
      try {
        const resp = await get(`/api/lis/biomarkers?category=${selectedOrder.category}`);
        const list = resp.data || [];
        setBiomarkerList(list);
        // Đặt mặc định chỉ số đầu tiên
        if (list.length > 0 && !selectedBiomarkerCode) {
          setSelectedBiomarkerCode(list[0].code);
        }
      } catch (e) {
        console.warn('Không tải được danh sách biomarkers:', e);
      }
    };
    loadBiomarkers();
  }, [selectedOrder?._id, selectedOrder?.category]);

  // Khởi tạo các giá trị nhập kết quả xét nghiệm khi chọn phiếu hoặc đổi danh sách biomarkers
  useEffect(() => {
    if (!selectedOrder) {
      setLabInputValues({});
      return;
    }
    const initialValues = {};
    if (selectedOrder.results && selectedOrder.results.length > 0) {
      selectedOrder.results.forEach(res => {
        initialValues[res.biomarker_code] = String(res.value_result);
      });
    } else {
      biomarkerList.forEach(b => {
        initialValues[b.code] = '';
      });
    }
    setLabInputValues(initialValues);
  }, [selectedOrder?._id, biomarkerList]);

  // Validate giá trị tùy biến mỗi khi thay đổi
  useEffect(() => {
    if (!selectedBiomarkerCode || !customLisValue || !selectedOrder) {
      setCustomValidation(null);
      return;
    }
    const numVal = Number(customLisValue);
    if (isNaN(numVal) || customLisValue.trim() === '') {
      setCustomValidation(null);
      return;
    }
    const biomarker = biomarkerList.find(b => b.code === selectedBiomarkerCode);
    if (!biomarker || !biomarker.reference_range) {
      setCustomValidation(null);
      return;
    }
    const range = resolveGenderLabRange(biomarker.reference_range, selectedOrder.patient_gender);
    if (!range) {
      setCustomValidation(null);
      return;
    }
    let isAbnormal = false;
    let direction = '';
    const hasMin = range.min !== null && range.min !== undefined;
    const hasMax = range.max !== null && range.max !== undefined;
    if (hasMin && numVal < range.min) { isAbnormal = true; direction = 'LOW'; }
    if (hasMax && numVal > range.max) { isAbnormal = true; direction = 'HIGH'; }
    setCustomValidation({ isAbnormal, direction, range, biomarker });
  }, [selectedBiomarkerCode, customLisValue, biomarkerList, selectedOrder]);

  // Kiểm tra an toàn thuốc lâm sàng (Real-time Clinical DSS & AI Copilot)
  const checkMedicationSafety = async (drugsList, requestAi = false) => {
    const reqSeq = ++safetySeqRef.current;
    if (!drugsList || drugsList.length === 0 || !patient) {
      setClinicalWarnings([]);
      setClinicalClassifications([]);
      setClinicalSafetyScore(100);
      setClinicalSafetyStatus('SAFE');
      setClinicalEvaluationCoverage(null);
      setClinicalSources(null);
      setAiConsultationData(null);
      return;
    }
    if (requestAi) setIsConsultingAi(true);
    try {
      const response = await post('/api/drugs/check-prescription', {
        patientId: patient._id,
        medications: drugsList.map(d => ({
          name: d.name,
          quantity: d.quantity,
          unit: d.unit,
          usage: d.usage,
          timesPerDay: d.timesPerDay,
          durationDays: d.durationDays
        })),
        diagnosis: prescriptionDiagnosis || patient?.profile?.diagnosis || "U não",
        requestAi
      });
      if (reqSeq !== safetySeqRef.current) return;
      if (response && response.success && response.data) {
        setClinicalWarnings(response.data.warnings || []);
        setClinicalClassifications(response.data.classifications || []);
        setClinicalSafetyScore(response.data.safetyScore ?? 100);
        setClinicalSafetyStatus(response.data.status || 'SAFE');
        setClinicalEvaluationCoverage(response.data.evaluationCoverage || null);
        setClinicalSources(response.data.sources || null);
        if (response.data.aiConsultation) {
          setAiConsultationData(response.data.aiConsultation);
        }
      }
    } catch (e) {
      if (reqSeq !== safetySeqRef.current) return;
      console.warn('Lỗi kiểm tra dược lâm sàng:', e);
    } finally {
      if (requestAi) setIsConsultingAi(false);
    }
  };

  const handleConsultAi = () => {
    if (prescriptionDrugs.length === 0) {
      Alert.alert('Chưa có thuốc', 'Vui lòng thêm ít nhất một loại thuốc trước khi tham vấn Dược sĩ AI.');
      return;
    }
    checkMedicationSafety(prescriptionDrugs, true);
  };

  const handleAddDrugToPrescription = () => {
    if (!selectedPredefinedDrug || !drugQuantity || !drugUnit) {
      Alert.alert('Lỗi', 'Vui lòng nhập đầy đủ thông tin thuốc.');
      return;
    }

    // Kiểm tra tồn kho
    const drugObj = availableDrugs.find(d => d.name === selectedPredefinedDrug);
    if (drugObj && Number(drugQuantity) > (drugObj.stock?.quantity || 0)) {
      Alert.alert('Cảnh báo Tồn Kho', `Thuốc ${drugObj.name} hiện chỉ còn ${drugObj.stock?.quantity || 0} ${drugObj.stock?.unit || 'viên'} trong kho. Hãy nhập số lượng nhỏ hơn hoặc bằng tồn kho.`);
      return;
    }

    const newDrug = {
      name: selectedPredefinedDrug,
      quantity: Number(drugQuantity),
      unit: drugUnit,
      usage: drugUsage,
      timesPerDay: Math.min(Math.max(Number(drugTimesPerDay) || 2, 1), 4),
      durationDays: Math.max(Number(drugDurationDays) || 7, 1)
    };
    const updated = [...prescriptionDrugs, newDrug];
    setPrescriptionDrugs(updated);
    checkMedicationSafety(updated);
  };

  const handleRemoveDrugFromPrescription = (index) => {
    const updated = prescriptionDrugs.filter((_, i) => i !== index);
    setPrescriptionDrugs(updated);
    checkMedicationSafety(updated);
  };

  const handleSavePrescription = async () => {
    if (!prescriptionDiagnosis) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập chẩn đoán cho đơn thuốc.');
      return;
    }
    if (prescriptionDrugs.length === 0) {
      Alert.alert('Thiếu thông tin', 'Vui lòng thêm ít nhất một loại thuốc.');
      return;
    }

    // Kiểm tra nếu có cảnh báo nghiêm trọng mà bác sĩ chưa ghi chú lý do ghi đè hợp lệ (tối thiểu 15 ký tự)
    const hasSevereWarning = clinicalWarnings.some(w => w.severity === 'CRITICAL' || w.severity === 'HIGH');
    const cleanOverride = (overrideReason || '').trim();
    const isRepetitive = /(.)\1{4,}/.test(cleanOverride);
    const words = cleanOverride.split(/\s+/).filter(w => w.length > 1);
    const isMeaningful = cleanOverride.length >= 15 && !isRepetitive && words.length >= 3;

    if (hasSevereWarning && !isMeaningful) {
      Alert.alert(
        'Yêu cầu Lý do Lâm sàng Hợp lệ (Override)',
        'Đơn thuốc có cảnh báo tương tác hoặc chống chỉ định mức độ CAO / NGUY KỊCH. Bác sĩ bắt buộc phải chọn nhóm lý do và nhập giải trình chuyên môn có ý nghĩa (tối thiểu 15 ký tự, từ 3 từ có nghĩa trở lên, không lặp ký tự vô nghĩa) trước khi ký số lưu đơn.'
      );
      return;
    }

    setIsSavingPrescription(true);
    try {
      const targetPatientId = patient?._id;
      const body = {
        doctor_name: currentUser?.profile?.name || "", // BE ghi tên theo tài khoản đăng nhập
        diagnosis: prescriptionDiagnosis,
        visitId: visitId || undefined,
        drugs: prescriptionDrugs,
        note: prescriptionNote,
        overrideCategory: overrideCategory || 'BENEFIT_EXCEEDS_RISK',
        overrideReason: cleanOverride,
        requestAi: !!aiConsultationData,
        aiConsultation: aiConsultationData
      };

      const res = await post(`/api/patients/${targetPatientId}/prescriptions`, body);
      if (res && res.success) {
        markDomainDirty('visits', 'prescriptions', 'billing');
        Alert.alert('Thành công', 'Đã thẩm định an toàn và lưu đơn thuốc thành công.');
        
        // Reset form
        setPrescriptionDiagnosis('');
        setPrescriptionNote('');
        setOverrideReason('');
        setOverrideCategory('BENEFIT_EXCEEDS_RISK');
        setPrescriptionDrugs([]);
        setClinicalWarnings([]);
        setClinicalClassifications([]);
        setClinicalSafetyScore(100);
        setClinicalSafetyStatus('SAFE');
        setAiConsultationData(null);

        // Reload prescriptions list
        const presRes = await get(`/api/patients/${targetPatientId}/prescriptions`);
        setPrescriptions(presRes.data || []);
      } else {
        Alert.alert('Lỗi', res?.message || 'Không thể lưu đơn thuốc.');
      }
    } catch (error) {
      console.error('Lỗi lưu đơn thuốc:', error);
      const sc = error?.data?.safetyCheck;
      if (error?.status === 422 && sc) {
        setClinicalWarnings(sc.warnings || []);
        setClinicalClassifications(sc.classifications || []);
        setClinicalSafetyScore(sc.safetyScore ?? 100);
        setClinicalSafetyStatus(sc.status || 'CRITICAL');
        Alert.alert(
          'Cần giải trình lâm sàng (CDSS)',
          error.message || 'Đơn thuốc có cảnh báo tương tác hoặc chống chỉ định mức độ cao. Vui lòng xem cảnh báo và nhập lý do ghi đè trước khi lưu.'
        );
      } else {
        Alert.alert('Thất bại', error.message || 'Không thể kê đơn thuốc.');
      }
    } finally {
      setIsSavingPrescription(false);
    }
  };


  const handleSaveDischargePaper = async () => {
    if (!dischargeDiagnosis || !dischargeTreatment) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập Chẩn đoán và Phương pháp điều trị.');
      return;
    }

    setIsSavingDischarge(true);
    try {
      const targetPatientId = patient?._id;
      const body = {
        visitId: visitId || undefined,
        doctor_name: currentUser?.profile?.name || "", // BE ghi tên theo tài khoản đăng nhập
        // số giấy/số bệnh án do phòng KHTH cấp: chưa có thì để trống (giấy in dòng chấm điền tay), không sinh số ngẫu nhiên
        dischargeNo: dischargeNo || '',
        hospitalNo: hospitalNo || '',
        dateIn: dateIn,
        dateOut: dateOut,
        diagnosis: dischargeDiagnosis,
        treatment: dischargeTreatment,
        note: dischargeNote
      };

      await post(`/api/patients/${targetPatientId}/discharge-papers`, body);
      markDomainDirty('visits', 'beds');
      Alert.alert('Thành công', 'Đã cấp giấy ra viện thành công.');
      
      // Reset form
      setDischargeNo('');
      setHospitalNo('');
      setDischargeDiagnosis('');
      setDischargeTreatment('');
      setDischargeNote('');

      // Reload discharge papers list
      const discRes = await get(`/api/patients/${targetPatientId}/discharge-papers`);
      setDischargePapers(discRes.data || []);
    } catch (error) {
      console.error('Lỗi lưu giấy ra viện:', error);
      Alert.alert('Thất bại', error.message || 'Không thể cấp giấy ra viện.');
    } finally {
      setIsSavingDischarge(false);
    }
  };

  const handleSaveTransferForm = async (extraData = {}) => {
    if (!transferTo || !transferDiagnosis) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập nơi chuyển tuyến đến và chẩn đoán bệnh.');
      return;
    }

    setIsSavingTransfer(true);
    try {
      const targetPatientId = patient?._id;
      const isSmart = extraData.isSmartPackage !== false; // Mặc định là gói chuyển viện thông minh
      const rawRecipientEmail = extraData.recipientEmail
        || patient?.profile?.notificationEmail
        || patient?.profile?.email
        || patient?.email
        || "";
      const safeRecipientEmail = rawRecipientEmail && !rawRecipientEmail.toLowerCase().endsWith('.neuroscan.local')
        ? rawRecipientEmail
        : "";

      const body = {
        visitId: visitId || undefined,
        patient_id: targetPatientId,
        doctor_name: currentUser?.profile?.name || currentUser?.name || "", // BE ghi tên theo tài khoản đăng nhập
        transferNo: transferNo || '',
        hospitalNo: transferHospitalNo || '',
        transferTo,
        dateIn,
        dateOut,
        clinicalSummary: transferClinicalSummary,
        labSummary: transferLabSummary,
        diagnosis: transferDiagnosis,
        treatment: transferTreatment,
        drugsUsed: transferDrugsUsed,
        patientStatus: transferPatientStatus,
        reason: transferReason,
        reasonDetail: transferReasonDetail,
        treatmentDirection: transferDirection,
        transferTime: new Date(),
        isOneYearValid: transferOneYearValid,
        transportation: transferTransportation,
        escort: transferEscort,
        // Dành riêng cho gói chuyển viện số (DICOM, AI Report, 3D Mesh)
        imagingResultId: extraData.imagingResultId || undefined,
        recipientEmail: safeRecipientEmail,
      };

      if (isSmart) {
        await post('/api/v1/transfers', body);
        markDomainDirty('visits', 'imaging', 'beds');
        Alert.alert(
          'Khởi tạo Gói Chuyển Viện Thành Công',
          'Hệ thống đã tự động đóng gói file DICOM nén, Báo cáo AI u não và Mô hình 3D khối u, đồng thời chuyển hồ sơ sang bàn Lễ tân để gửi email điện tử cho bệnh nhân!'
        );
      } else {
        await post(`/api/patients/${targetPatientId}/transfer-forms`, body);
        markDomainDirty('visits', 'beds');
        Alert.alert('Thành công', 'Đã lập phiếu chuyển tuyến thành công.');
      }
      
      // Reset form
      setTransferNo('');
      setTransferHospitalNo('');
      setTransferTo('');
      setTransferClinicalSummary('');
      setTransferLabSummary('');
      setTransferDiagnosis('');
      setTransferTreatment('');
      setTransferDrugsUsed('');
      setTransferPatientStatus('');
      setTransferDirection('');
      setTransferEscort('');

      // Reload transfer list
      const transRes = await get(`/api/patients/${targetPatientId}/transfer-forms`);
      setTransferForms(transRes.data || []);
    } catch (error) {
      console.error('Lỗi lưu phiếu chuyển tuyến:', error);
      Alert.alert('Thất bại', error.message || 'Không thể lập phiếu chuyển tuyến.');
    } finally {
      setIsSavingTransfer(false);
    }
  };

  // Xử lý thêm sinh hiệu mới
  const handleAddVitals = async () => {
    if (!pulseInput || !systolicInput || !diastolicInput || !spo2Input) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập đầy đủ Mạch, Huyết áp và SpO2.');
      return;
    }

    const targetPatientId = patient?._id;
    if (!targetPatientId) return;

    setIsSubmittingVital(true);
    try {
      const body = {
        visitId: visitId || undefined,
        pulse: Number(pulseInput),
        blood_pressure: {
          systolic: Number(systolicInput),
          diastolic: Number(diastolicInput),
        },
        spo2: Number(spo2Input),
        weight: weightInput ? Number(weightInput) : undefined,
        height: heightInput ? Number(heightInput) : undefined,
      };

      await post(`/api/patients/${targetPatientId}/vitals`, body);
      markDomainDirty('visits');
      Alert.alert('Thành công', 'Đã ghi nhận chỉ số sinh hiệu mới.');
      
      // Reset form
      setPulseInput('');
      setSystolicInput('');
      setDiastolicInput('');
      setSpo2Input('');
      setWeightInput('');
      setHeightInput('');

      // Reload vitals
      const vitalsData = await get(`/api/patients/${targetPatientId}/vitals`);
      setVitals(vitalsData.data || []);
    } catch (error) {
      console.error('Lỗi thêm sinh hiệu:', error);
      Alert.alert('Thất bại', error.message || 'Không thể thêm sinh hiệu mới.');
    } finally {
      setIsSubmittingVital(false);
    }
  };


  // Lưu kết quả xét nghiệm điền tay của bác sĩ
  const handleSaveManualLab = async () => {
    if (!selectedOrder) return;
    
    const results = Object.keys(labInputValues)
      .filter(code => labInputValues[code] !== undefined && labInputValues[code].trim() !== '')
      .map(code => ({
        code,
        value: Number(labInputValues[code])
      }));

    if (results.length === 0) {
      Alert.alert('Lỗi', 'Vui lòng nhập ít nhất một kết quả xét nghiệm.');
      return;
    }

    const hasInvalidVal = results.some(r => isNaN(r.value));
    if (hasInvalidVal) {
      Alert.alert('Lỗi', 'Giá trị kết quả nhập vào phải là số.');
      return;
    }

    setSavingManualLab(true);
    try {
      await post('/api/lis/receiver', {
        barcode: selectedOrder.barcode,
        results
      });
      markDomainDirty('visits');
      Alert.alert('Thành công', 'Đã lưu kết quả xét nghiệm.');
      setIsEditingLab(false);
      
      const targetPatientId = patient?._id;
      const ordersData = await get(`/api/patients/${targetPatientId}/lab-orders`);
      setLabOrders(ordersData.data || []);
      
      const updated = ordersData.data.find(o => o._id === selectedOrder._id);
      if (updated) {
        setSelectedOrder(updated);
      }
    } catch (error) {
      console.error('Lỗi lưu kết quả xét nghiệm:', error);
      Alert.alert('Thất bại', error.message || 'Không thể lưu kết quả xét nghiệm.');
    } finally {
      setSavingManualLab(false);
    }
  };

  // Vòng đời mẫu xét nghiệm: lấy mẫu, rồi duyệt kết quả sau khi có kết quả
  const advanceLabOrder = async (order, step, successMessage) => {
    if (!order?._id || labActionBusyRef.current) return;
    labActionBusyRef.current = true;
    setLabActionBusy(true);
    try {
      await post(`/api/lis/orders/${order._id}/${step}`, {});
      markDomainDirty('visits');
      Alert.alert('Thành công', successMessage);
      const ordersData = await get(`/api/patients/${patient?._id}/lab-orders`);
      setLabOrders(ordersData.data || []);
      setSelectedOrder((ordersData.data || []).find((o) => o._id === order._id) || null);
    } catch (error) {
      Alert.alert('Chưa thực hiện được', error.message || 'Vui lòng thử lại.');
    } finally {
      labActionBusyRef.current = false;
      setLabActionBusy(false);
    }
  };

  // Tạo chỉ định xét nghiệm mới từ UI
  const handleCreateLabOrder = async (category) => {
    const targetPatientId = patient?._id;
    if (!targetPatientId || labActionBusyRef.current) return;

    // Giới tính quyết định khoảng tham chiếu của kết quả nên phải lấy từ hồ sơ, không được đoán
    const rawGender = String(patient.profile?.gender || '').trim().toLowerCase();
    const patientGender = ['nam', 'male'].includes(rawGender) ? 'Nam' : ['nữ', 'nu', 'female'].includes(rawGender) ? 'Nữ' : null;
    if (!patientGender) {
      Alert.alert('Thiếu giới tính', 'Vui lòng cập nhật giới tính của bệnh nhân trước khi tạo phiếu xét nghiệm.');
      return;
    }

    labActionBusyRef.current = true;
    setLabActionBusy(true);
    try {
      // mã vạch phải duy nhất (máy LIS ghép kết quả theo mã vạch): thời điểm + chuỗi ngẫu nhiên, không chỉ 4 chữ số
      const barcode = `LIS-${category === 'HOA_SINH' ? 'HS' : 'HH'}-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      
      await post(`/api/patients/${targetPatientId}/lab-orders`, {
        visitId: visitId || undefined,
        category,
        barcode,
        patient_gender: patientGender
      });
      markDomainDirty('visits');

      Alert.alert('Thành công', `Đã tạo phiếu xét nghiệm mới (${category}) với mã Barcode: ${barcode}`);
      
      // Reload orders
      const ordersData = await get(`/api/patients/${targetPatientId}/lab-orders`);
      setLabOrders(ordersData.data || []);
      if (ordersData.data.length > 0) {
        setSelectedOrder(ordersData.data[0]);
      }
    } catch (error) {
      console.error('Lỗi tạo phiếu xét nghiệm:', error);
      Alert.alert('Thất bại', error.message || 'Không thể tạo phiếu xét nghiệm.');
    } finally {
      labActionBusyRef.current = false;
      setLabActionBusy(false);
    }
  };

  // Trả về mũi tên ↑ hoặc ↓ dựa theo abnormal_direction từ server
  const getAbnormalDirection = (result) => {
    if (!result.is_abnormal) return '';
    // Dùng trường abnormal_direction từ server (HIGH/LOW) nếu có
    if (result.abnormal_direction === 'HIGH') return '↑';
    if (result.abnormal_direction === 'LOW') return '↓';
    return '!'; // Fallback nếu không xác định được hướng
  };

  // Hàm vẽ SVG Line Chart cho Web
  const renderSvgLineChart = () => {
    if (vitals.length === 0) {
      return (
        <View style={styles.chartFallback}>
          <Text style={styles.fallbackText}>Chưa có dữ liệu sinh hiệu để vẽ đồ thị.</Text>
        </View>
      );
    }

    const paddingLeft = 40;
    const paddingRight = 20;
    const paddingTop = 20;
    const paddingBottom = 30;
    const chartHeight = 240;
    const chartWidth = 550;

    const plotWidth = chartWidth - paddingLeft - paddingRight;
    const plotHeight = chartHeight - paddingTop - paddingBottom;

    // Y-Axis limits: Unified 40 - 200
    const minY = 40;
    const maxY = 200;

    // Tính toán pixel coordinates
    const getCoords = (val, idx) => {
      const x = paddingLeft + (idx / (vitals.length - 1 || 1)) * plotWidth;
      const yRatio = Math.max(0, Math.min(1, (val - minY) / (maxY - minY)));
      const y = paddingTop + (1 - yRatio) * plotHeight;
      return { x, y };
    };

    // Chuỗi điểm cho polyline
    // Chỉ vẽ số đo có thật: lần đo thiếu huyết áp/mạch không được vẽ thành 120/80/70 (giá trị bình thường giả)
    const measured = (val) => Number.isFinite(Number(val)) && Number(val) > 0;
    const seriesPoints = (pick) => vitals
      .map((v, i) => (measured(pick(v)) ? getCoords(Number(pick(v)), i) : null))
      .filter(Boolean)
      .map(({ x, y }) => `${x},${y}`)
      .join(' ');
    const systolicPoints = seriesPoints((v) => v.blood_pressure?.systolic);
    const diastolicPoints = seriesPoints((v) => v.blood_pressure?.diastolic);
    const pulsePoints = seriesPoints((v) => v.pulse);

    // Vẽ Grid Lines ngang (40, 80, 120, 160, 200)
    const gridValues = [40, 80, 120, 160, 200];
    const gridLines = gridValues.map((val) => {
      const yRatio = (val - minY) / (maxY - minY);
      const y = paddingTop + (1 - yRatio) * plotHeight;
      return (
        <React.Fragment key={val}>
          <line x1={paddingLeft} y1={y} x2={chartWidth - paddingRight} y2={y} stroke="#E2E8F0" strokeDasharray="4 4" />
          <text x={paddingLeft - 10} y={y + 4} fill="#64748B" fontSize="10" textAnchor="end" fontFamily="monospace">
            {val}
          </text>
        </React.Fragment>
      );
    });

    // Vẽ nhãn mốc thời gian X-Axis
    const xLabels = vitals.map((v, i) => {
      const x = paddingLeft + (i / (vitals.length - 1 || 1)) * plotWidth;
      const date = new Date(v.recorded_at);
      const label = `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
      const dayLabel = `${date.getDate()}/${date.getMonth() + 1}`;
      
      return (
        <g key={i} transform={`translate(${x}, ${chartHeight - paddingBottom + 14})`}>
          <text fill="#64748B" fontSize="9" textAnchor="middle" fontWeight="bold">
            {label}
          </text>
          <text fill="#94A3B8" fontSize="8" textAnchor="middle" y="10">
            {dayLabel}
          </text>
        </g>
      );
    });

    if (Platform.OS !== 'web') {
      // Fallback cho môi trường mobile nếu react-native-svg chưa cài đặt
      return (
        <View style={styles.mobileChartFallback}>
          <Text style={styles.mobileChartFallbackTitle}>Lịch sử số đo gần nhất</Text>
          <View style={styles.fallbackMetricsTable}>
            <View style={styles.fallbackTableHeader}>
              <Text style={styles.tableHeaderCol}>Thời điểm</Text>
              <Text style={styles.tableHeaderCol}>H.Áp Tâm Thu</Text>
              <Text style={styles.tableHeaderCol}>H.Áp Tâm Trương</Text>
              <Text style={styles.tableHeaderCol}>Mạch (BPM)</Text>
            </View>
            {vitals.map((v, i) => {
              const d = new Date(v.recorded_at);
              return (
                <View key={i} style={styles.fallbackTableRow}>
                  <Text style={styles.tableRowCol}>{`${d.getHours()}:${d.getMinutes()} - ${d.getDate()}/${d.getMonth()+1}`}</Text>
                  <Text style={[styles.tableRowCol, {color: '#EF4444', fontWeight: 'bold'}]}>{v.blood_pressure?.systolic} mmHg</Text>
                  <Text style={[styles.tableRowCol, {color: '#F59E0B', fontWeight: 'bold'}]}>{v.blood_pressure?.diastolic} mmHg</Text>
                  <Text style={[styles.tableRowCol, {color: '#10B981', fontWeight: 'bold'}]}>{v.pulse} bpm</Text>
                </View>
              );
            })}
          </View>
        </View>
      );
    }

    // JSX SVG vẽ hoàn chỉnh
    return (
      <View style={styles.chartContainer}>
        <svg width="100%" height={chartHeight} viewBox={`0 0 ${chartWidth} ${chartHeight}`} style={{ overflow: 'visible' }}>
          {/* Grid lines */}
          {gridLines}

          {/* Lines */}
          <polyline fill="none" stroke="#EF4444" strokeWidth="3" points={systolicPoints} strokeLinecap="round" strokeLinejoin="round" />
          <polyline fill="none" stroke="#F59E0B" strokeWidth="3" points={diastolicPoints} strokeLinecap="round" strokeLinejoin="round" />
          <polyline fill="none" stroke="#10B981" strokeWidth="3" points={pulsePoints} strokeLinecap="round" strokeLinejoin="round" />

          {/* Dots */}
          {vitals.map((v, i) => {
            const sysC = measured(v.blood_pressure?.systolic) ? getCoords(Number(v.blood_pressure.systolic), i) : null;
            const diaC = measured(v.blood_pressure?.diastolic) ? getCoords(Number(v.blood_pressure.diastolic), i) : null;
            const pulC = measured(v.pulse) ? getCoords(Number(v.pulse), i) : null;

            return (
              <g key={i}>
                {sysC ? <circle cx={sysC.x} cy={sysC.y} r="5" fill="#EF4444" stroke="#FFFFFF" strokeWidth="1.5" /> : null}
                {diaC ? <circle cx={diaC.x} cy={diaC.y} r="5" fill="#F59E0B" stroke="#FFFFFF" strokeWidth="1.5" /> : null}
                {pulC ? <circle cx={pulC.x} cy={pulC.y} r="5" fill="#10B981" stroke="#FFFFFF" strokeWidth="1.5" /> : null}
              </g>
            );
          })}

          {/* X Axis labels */}
          {xLabels}
        </svg>

        {/* Legend */}
        <View style={styles.chartLegend}>
          <View style={styles.legendItem}>
            <View style={[styles.legendColor, { backgroundColor: '#EF4444' }]} />
            <Text style={styles.legendText}>Huyết áp tâm thu (Systolic)</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.legendColor, { backgroundColor: '#F59E0B' }]} />
            <Text style={styles.legendText}>Huyết áp tâm trương (Diastolic)</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.legendColor, { backgroundColor: '#10B981' }]} />
            <Text style={styles.legendText}>Mạch (Pulse)</Text>
          </View>
        </View>
      </View>
    );
  };

  const renderManualLabForm = () => {
    if (!selectedOrder) return null;
    return (
      <View style={styles.manualLabFormContainer}>
        <View style={styles.manualFormHeader}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Edit2 size={15} color={Colors.brandGreen} />
            <Text style={styles.manualFormTitle}>
              {selectedOrder.status === 'RESULTED' ? 'Chỉnh sửa kết quả xét nghiệm' : 'Nhập kết quả xét nghiệm'}
            </Text>
          </View>
        </View>

        <View style={styles.manualLabGrid}>
          {biomarkerList.map((biomarker) => {
            const range = resolveGenderLabRange(biomarker.reference_range, selectedOrder.patient_gender);

            let rangeStr = '';
            if (range) {
              const hasMin = range.min !== null && range.min !== undefined;
              const hasMax = range.max !== null && range.max !== undefined;
              if (hasMin && hasMax) rangeStr = `${range.min} - ${range.max}`;
              else if (hasMax) rangeStr = `≤ ${range.max}`;
              else if (hasMin) rangeStr = `≥ ${range.min}`;
            } else if (biomarker.reference_range && selectedOrder.patient_gender !== 'Nam' && selectedOrder.patient_gender !== 'Nữ') {
              rangeStr = 'Chưa rõ giới tính';
            }

            return (
              <View key={biomarker.code} style={styles.manualLabField}>
                <Text style={styles.manualLabFieldLabel}>
                  {biomarker.name} ({biomarker.code}) {biomarker.unit ? `[${biomarker.unit}]` : ''}
                </Text>
                <TextInput
                  style={styles.manualLabInput}
                  placeholder="Nhập trị số..."
                  placeholderTextColor="#94A3B8"
                  value={labInputValues[biomarker.code] || ''}
                  onChangeText={(val) => setLabInputValues(prev => ({ ...prev, [biomarker.code]: val }))}
                  keyboardType="decimal-pad"
                />
                {rangeStr ? (
                  <Text style={styles.manualLabRangeHint}>
                    Khoảng chuẩn: {rangeStr}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>

        <View style={styles.manualFormFooter}>
          {selectedOrder.status === 'RESULTED' && (
            <TouchableOpacity
              style={styles.cancelManualBtn}
              onPress={() => setIsEditingLab(false)}
              disabled={savingManualLab}
            >
              <Text style={styles.cancelManualBtnText}>Hủy</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={styles.saveManualBtn}
            onPress={handleSaveManualLab}
            disabled={savingManualLab}
          >
            {savingManualLab ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Save size={14} color="#FFF" />
                <Text style={styles.saveManualBtnText}>Lưu kết quả xét nghiệm</Text>
              </View>
            )}
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  // Ghi chú kiến trúc: Các tab Toa thuốc, Giấy ra viện, Phiếu chuyển tuyến, Sinh hiệu,
  // Xét nghiệm LIS và Hình ảnh đã được module hóa thành các subcomponents chuyên biệt
  // tại src/components/patientDetail/ để tuân thủ kiến trúc Single Responsibility.


  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={Colors.brandGreen} />
        <Text style={styles.loadingText}>Đang tải hồ sơ bệnh án...</Text>
      </View>
    );
  }

  const latestVital = vitals.length > 0 ? vitals[vitals.length - 1] : null;

  // Quay lại màn trước; mở thẳng bằng đường dẫn (không có lịch sử) thì về danh sách bệnh nhân
  const handleBackNavigation = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate(currentUser?.role === 'patient' ? 'PatientRecords' : 'DoctorPatientList');
    }
  };

  return (
    <ResponsiveLayout
      navigation={navigation}
      activeRoute="PatientRecords"
    >
      <SafeAreaView style={styles.container}>
        <PageHeader
          bar
          onBack={handleBackNavigation}
          backLabel="Danh sách bệnh nhân"
          title={patient?.profile?.name || 'Chưa rõ họ tên'}
          subtitle={[
            `Mã bệnh nhân ${patient?.profile?.medicalId || `NS-${patient?._id?.substring(18).toUpperCase() || ''}`}`,
            patient?.profile?.gender,
            (() => {
              const rawPhone = patient?.profile?.phone || patient?.phone || '';
              const safePhone = typeof rawPhone === 'string' && /^[a-f0-9]{64}$/i.test(rawPhone.trim())
                ? (patient?.profile?.phoneLast4 ? `•••• ${patient.profile.phoneLast4}` : '')
                : rawPhone;
              return safePhone ? `Điện thoại ${safePhone}` : null;
            })(),
            patient?.email,
          ].filter(Boolean).join(', ')}
          below={
            <PageTabs
              tabs={[
                { key: 'lab', label: 'Xét nghiệm LIS' },
                { key: 'vitals', label: 'Sinh hiệu' },
                { key: 'prescription', label: 'Toa thuốc' },
                { key: 'discharge', label: 'Giấy ra viện' },
                { key: 'transfer', label: 'Chuyển tuyến' },
                { key: 'imaging', label: 'Phim MRI/CT' },
              ].filter((t) => !currentUser?.role || canTab(currentUser.role, t.key))}
              value={activeTab}
              onChange={setActiveTab}
            />
          }
        />

        <ScrollView contentContainerStyle={styles.scrollContainer}>
          <PageContainer>
          <PatientSafetyStrip patientId={patientId} role={currentUser?.role} />
          {/* 3. Nội dung TAB 1: SINH HIỆU */}
          {activeTab === 'vitals' && (
            <VitalsTab
              isDesktop={isDesktop}
              latestVital={latestVital}
              renderSvgLineChart={renderSvgLineChart}
              currentUser={currentUser}
              pulseInput={pulseInput}
              setPulseInput={setPulseInput}
              systolicInput={systolicInput}
              setSystolicInput={setSystolicInput}
              diastolicInput={diastolicInput}
              setDiastolicInput={setDiastolicInput}
              spo2Input={spo2Input}
              setSpo2Input={setSpo2Input}
              heightInput={heightInput}
              setHeightInput={setHeightInput}
              weightInput={weightInput}
              setWeightInput={setWeightInput}
              handleAddVitals={handleAddVitals}
              isSubmittingVital={isSubmittingVital}
              styles={styles}
            />
          )}

          {/* 4. Nội dung TAB 2: PHIẾU XÉT NGHIỆM LIS */}
          {activeTab === 'lab' && (
            <LabOrdersTab
              isDesktop={isDesktop}
              labOrders={labOrders}
              selectedOrder={selectedOrder}
              setSelectedOrder={setSelectedOrder}
              currentUser={currentUser}
              handleCreateLabOrder={handleCreateLabOrder}
              advanceLabOrder={advanceLabOrder}
              labActionBusy={labActionBusy}
              patient={patient}
              isEditingLab={isEditingLab}
              setIsEditingLab={setIsEditingLab}
              getAbnormalDirection={getAbnormalDirection}
              renderManualLabForm={renderManualLabForm}
              styles={styles}
            />
          )}

          {/* Nội dung TAB: TOA THUỐC */}
          {activeTab === 'prescription' && (
            <PrescriptionTab
              isDesktop={isDesktop}
              currentUser={currentUser}
              patient={patient}
              prescriptions={prescriptions}
              prescriptionDiagnosis={prescriptionDiagnosis}
              setPrescriptionDiagnosis={setPrescriptionDiagnosis}
              selectedPredefinedDrug={selectedPredefinedDrug}
              setSelectedPredefinedDrug={setSelectedPredefinedDrug}
              availableDrugs={availableDrugs}
              drugQuantity={drugQuantity}
              setDrugQuantity={setDrugQuantity}
              drugUnit={drugUnit}
              setDrugUnit={setDrugUnit}
              drugUsage={drugUsage}
              setDrugUsage={setDrugUsage}
              drugTimesPerDay={drugTimesPerDay}
              setDrugTimesPerDay={setDrugTimesPerDay}
              drugDurationDays={drugDurationDays}
              setDrugDurationDays={setDrugDurationDays}
              handleAddDrugToPrescription={handleAddDrugToPrescription}
              prescriptionDrugs={prescriptionDrugs}
              handleRemoveDrugFromPrescription={handleRemoveDrugFromPrescription}
              clinicalWarnings={clinicalWarnings}
              clinicalClassifications={clinicalClassifications}
              clinicalSafetyScore={clinicalSafetyScore}
              clinicalSafetyStatus={clinicalSafetyStatus}
              clinicalEvaluationCoverage={clinicalEvaluationCoverage}
              clinicalSources={clinicalSources}
              aiConsultationData={aiConsultationData}
              isConsultingAi={isConsultingAi}
              onConsultAi={isFeatureEnabled('pharmacy') ? handleConsultAi : undefined}
              overrideReason={overrideReason}
              setOverrideReason={setOverrideReason}
              overrideCategory={overrideCategory}
              setOverrideCategory={setOverrideCategory}
              prescriptionNote={prescriptionNote}
              setPrescriptionNote={setPrescriptionNote}
              handleSavePrescription={handleSavePrescription}
              isSavingPrescription={isSavingPrescription}
              calculateAge={calculateAge}
            />
          )}

          {/* Nội dung TAB: GIẤY RA VIỆN & CHUYỂN TUYẾN */}
          {(activeTab === 'discharge' || activeTab === 'transfer') && (
            <DischargeTransferTab
              activeTab={activeTab}
              isDesktop={isDesktop}
              currentUser={currentUser}
              patient={patient}
              calculateAge={calculateAge}
              dischargePapers={dischargePapers}
              dischargeNo={dischargeNo}
              setDischargeNo={setDischargeNo}
              hospitalNo={hospitalNo}
              setHospitalNo={setHospitalNo}
              dischargeDiagnosis={dischargeDiagnosis}
              setDischargeDiagnosis={setDischargeDiagnosis}
              dischargeTreatment={dischargeTreatment}
              setDischargeTreatment={setDischargeTreatment}
              dischargeNote={dischargeNote}
              setDischargeNote={setDischargeNote}
              handleSaveDischargePaper={handleSaveDischargePaper}
              isSavingDischarge={isSavingDischarge}
              transferForms={transferForms}
              transferNo={transferNo}
              setTransferNo={setTransferNo}
              transferHospitalNo={transferHospitalNo}
              setTransferHospitalNo={setTransferHospitalNo}
              transferTo={transferTo}
              setTransferTo={setTransferTo}
              transferClinicalSummary={transferClinicalSummary}
              setTransferClinicalSummary={setTransferClinicalSummary}
              transferLabSummary={transferLabSummary}
              setTransferLabSummary={setTransferLabSummary}
              transferDiagnosis={transferDiagnosis}
              setTransferDiagnosis={setTransferDiagnosis}
              transferTreatment={transferTreatment}
              setTransferTreatment={setTransferTreatment}
              transferDrugsUsed={transferDrugsUsed}
              setTransferDrugsUsed={setTransferDrugsUsed}
              transferPatientStatus={transferPatientStatus}
              setTransferPatientStatus={setTransferPatientStatus}
              transferReason={transferReason}
              setTransferReason={setTransferReason}
              transferReasonDetail={transferReasonDetail}
              setTransferReasonDetail={setTransferReasonDetail}
              transferDirection={transferDirection}
              setTransferDirection={setTransferDirection}
              transferTransportation={transferTransportation}
              setTransferTransportation={setTransferTransportation}
              transferEscort={transferEscort}
              setTransferEscort={setTransferEscort}
              transferOneYearValid={transferOneYearValid}
              setTransferOneYearValid={setTransferOneYearValid}
              handleSaveTransferForm={handleSaveTransferForm}
              isSavingTransfer={isSavingTransfer}
              labOrders={labOrders}
              imagingResults={imagingResults}
            />
          )}

          {/* 5. Nội dung TAB 3: HÌNH ẢNH PHIM MRI/CT */}
          {activeTab === 'imaging' && (
            <ImagingTab
              imagingResults={imagingResults}
              navigation={navigation}
            />
          )}

          </PageContainer>
        </ScrollView>
      </SafeAreaView>
    </ResponsiveLayout>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F3F7FC',
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
  },
  loadingText: {
    marginTop: 16,
    color: '#64748B',
    fontSize: 14,
  },
  scrollContainer: { paddingTop: 20, paddingBottom: 40 },
  desktopRow: {
    flexDirection: 'row',
    gap: 20,
    width: '100%',
  },
  mobileColumn: {
    flexDirection: 'column',
    width: '100%',
  },
  mainCol: {
    flex: 2.2,
  },
  sideCol: {
    flex: 1,
  },
  fullWidth: {
    width: '100%',
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 16,
  },
  metricCard: {
    flex: 1,
    minWidth: '45%',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 12,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  metricEmoji: {
    fontSize: 24,
  },
  metricLabelText: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 2,
  },
  metricValueText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  metricUnitText: {
    fontSize: 12,
    color: '#94A3B8',
    fontWeight: 'normal',
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
  },
  cardHeader: {
    marginBottom: 16,
  },
  cardTitleText: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  cardSubtitleText: {
    fontSize: 12,
    color: '#64748B',
    marginTop: 2,
  },
  chartContainer: {
    alignItems: 'center',
    marginTop: 10,
  },
  chartFallback: {
    height: 180,
    justifyContent: 'center',
    alignItems: 'center',
  },
  fallbackText: {
    color: '#94A3B8',
    fontSize: 13,
  },
  chartLegend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 16,
    marginTop: 16,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    paddingTop: 12,
    width: '100%',
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendColor: {
    width: 12,
    height: 6,
    borderRadius: 3,
  },
  legendText: {
    fontSize: 12,
    color: '#64748B',
  },
  mobileChartFallback: {
    padding: 12,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  mobileChartFallbackTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#334155',
    marginBottom: 10,
  },
  fallbackMetricsTable: {
    gap: 6,
  },
  fallbackTableHeader: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#CBD5E1',
    paddingBottom: 4,
  },
  tableHeaderCol: {
    flex: 1,
    fontSize: 12,
    fontWeight: 'bold',
    color: '#64748B',
  },
  fallbackTableRow: {
    flexDirection: 'row',
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  tableRowCol: {
    flex: 1,
    fontSize: 12,
    color: '#334155',
  },
  formGroup: {
    marginBottom: 12,
  },
  formRow: {
    flexDirection: 'row',
    gap: 10,
  },
  inputLabel: {
    fontSize: 12,
    color: '#475569',
    marginBottom: 6,
    fontWeight: '500',
  },
  textInput: {
    height: 40,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 13,
    color: '#0F172A',
  },
  submitButton: {
    height: 42,
    backgroundColor: Colors.brandGreen,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 8,
  },
  submitButtonText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: 'bold',
  },
  labOrdersList: {
    gap: 10,
    marginBottom: 16,
  },
  orderItem: {
    padding: 12,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
  },
  selectedOrderItem: {
    borderColor: Colors.brandGreen,
    backgroundColor: '#F0FDF4',
  },
  orderItemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  orderCategoryText: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#334155',
  },
  selectedOrderText: {
    color: '#166534',
  },
  orderBarcodeText: {
    fontSize: 12,
    color: '#64748B',
    fontFamily: 'monospace',
  },
  orderDateText: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 2,
  },
  statusBadgeSmall: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  badgeSuccess: {
    backgroundColor: '#DCFCE7',
  },
  badgePending: {
    backgroundColor: '#FEF3C7',
  },
  badgeTextSmall: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#166534',
  },
  createOrderActions: {
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    paddingTop: 16,
  },
  actionSectionTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#334155',
    marginBottom: 10,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionBtnOutline: {
    height: 38,
    borderWidth: 1,
    borderColor: Colors.brandGreen,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
  },
  actionBtnOutlineText: {
    fontSize: 12,
    color: Colors.brandGreen,
    fontWeight: 'bold',
  },
  labReportSheet: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#94A3B8',
    borderRadius: 12,
    padding: 20,
    shadowColor: '#000000',
    shadowOpacity: 0.05,
    shadowRadius: 10,
  },
  reportHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderBottomWidth: 2,
    borderBottomColor: '#000000',
    paddingBottom: 10,
    marginBottom: 14,
  },
  reportHeaderLeft: {
    flex: 1.2,
  },
  reportHeaderRight: {
    flex: 0.8,
    alignItems: 'flex-end',
  },
  hospitalName: {
    fontSize: 12,
    color: '#475569',
  },
  hospitalSub: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  departmentName: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: 'bold',
  },
  barcodeLabel: {
    fontSize: 12,
    color: '#000000',
    fontFamily: 'monospace',
    fontWeight: 'bold',
    marginTop: 4,
  },
  reportTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    textAlign: 'center',
    color: '#0F172A',
  },
  reportSubtitle: {
    fontSize: 12,
    textAlign: 'center',
    color: '#475569',
    marginBottom: 16,
    fontStyle: 'italic',
  },
  reportDemographics: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    padding: 10,
    marginBottom: 16,
    gap: 6,
  },
  demoRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  demoLabel: {
    fontSize: 12,
    color: '#64748B',
    width: '28%',
  },
  demoVal: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#0F172A',
    width: '22%',
  },
  tableContainer: {
    borderWidth: 1,
    borderColor: '#94A3B8',
    borderRadius: 6,
    overflow: 'hidden',
    marginBottom: 20,
  },
  tableRowHeader: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderBottomWidth: 1.5,
    borderBottomColor: '#94A3B8',
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  colHeader: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    paddingVertical: 8,
    paddingHorizontal: 10,
    backgroundColor: '#FFFFFF',
  },
  tableRowAbnormal: {
    backgroundColor: '#FEF2F2',
  },
  lastTableRow: {
    borderBottomWidth: 0,
  },
  colCell: {
    fontSize: 12,
    color: '#334155',
  },
  textAbnormalBold: {
    color: '#EF4444',
    fontWeight: 'bold',
  },
  textMuted: {
    color: '#64748B',
  },
  alertIndicator: {
    backgroundColor: '#EF4444',
    width: 22,
    height: 22,
    borderRadius: 11,
    justifyContent: 'center',
    alignItems: 'center',
  },
  alertIndicatorText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: 'bold',
  },
  pendingReportBox: {
    paddingVertical: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    borderStyle: 'dashed',
    marginBottom: 20,
    paddingHorizontal: 20,
  },
  pendingReportText: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#D97706',
    textAlign: 'center',
  },
  pendingReportSubText: {
    fontSize: 12,
    color: '#64748B',
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 16,
  },
  signatureRow: {
    alignItems: 'flex-end',
    marginTop: 16,
  },
  signatureTitle: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#334155',
    textAlign: 'center',
    width: 180,
  },
  signatureSigned: {
    fontSize: 12,
    color: '#10B981',
    fontWeight: 'bold',
    fontStyle: 'italic',
    textAlign: 'center',
    width: 180,
    marginTop: 20,
    borderWidth: 1.5,
    borderColor: '#10B981',
    borderStyle: 'dashed',
    paddingVertical: 4,
    borderRadius: 4,
    backgroundColor: '#ECFDF5',
  },
  noOrderSelectedCard: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 16,
    padding: 30,
    alignItems: 'center',
  },
  noOrderSelectedText: {
    fontSize: 13,
    color: '#64748B',
    textAlign: 'center',
  },
  simHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  badgeSim: {
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  badgeSimText: {
    fontSize: 12,
    fontWeight: 'bold',
    color: Colors.brandGreen,
  },
  simActionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
    marginBottom: 16,
  },
  simButton: {
    flex: 1,
    height: 40,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  simButtonText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: 'bold',
  },
  customSimSection: {
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingTop: 12,
  },
  customSimTitle: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#334155',
    marginBottom: 8,
  },
  customSimHint: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 10,
    lineHeight: 16,
  },
  validationBadge: {
    marginTop: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
  },
  validationText: {
    fontSize: 12,
    fontWeight: '600',
  },
  customSimRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  smallLabel: {
    fontSize: 12,
    color: '#64748B',
    marginBottom: 4,
  },
  smallTextInput: {
    height: 34,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 6,
    paddingHorizontal: 8,
    fontSize: 12,
    color: '#0F172A',
  },
  customSendBtn: {
    height: 34,
    backgroundColor: Colors.brandGreen,
    borderRadius: 6,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  customSendBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: 'bold',
  },
  emptyText: {
    fontSize: 12,
    color: '#94A3B8',
    textAlign: 'center',
    marginVertical: 12,
  },
  manualLabFormContainer: {
    padding: 16,
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginTop: 10,
    marginBottom: 10,
  },
  manualFormHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
    flexWrap: 'wrap',
    gap: 8,
  },
  manualFormTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#1E293B',
  },
  autofillBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#EFF6FF',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#3B82F6',
  },
  autofillBtnText: {
    fontSize: 12,
    color: Colors.brandGreen,
    fontWeight: '600',
  },
  manualLabGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  manualLabField: {
    width: Platform.OS === 'web' ? '48%' : '100%',
    minWidth: 200,
    marginBottom: 12,
  },
  manualLabFieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#475569',
    marginBottom: 6,
  },
  manualLabInput: {
    height: 38,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 10,
    fontSize: 13,
    color: '#0F172A',
  },
  manualLabRangeHint: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 4,
  },
  manualFormFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 16,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingTop: 12,
  },
  cancelManualBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  cancelManualBtnText: {
    color: '#475569',
    fontSize: 13,
    fontWeight: '600',
  },
  saveManualBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#047857',
    justifyContent: 'center',
    alignItems: 'center',
  },
  saveManualBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: 'bold',
  },
  editLabResultsBtn: {
    marginVertical: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#86EFAC',
    borderRadius: 8,
    alignSelf: 'flex-start',
  },
  editLabResultsBtnText: {
    fontSize: 13,
    color: '#166534',
    fontWeight: '600',
  },
  suggestionsContainer: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 8,
    marginTop: 4,
    maxHeight: 150,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
    zIndex: 999,
  },
  suggestionItem: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  suggestionText: {
    fontSize: 13,
    color: '#0F172A',
    fontWeight: '500',
  },
});

export default PatientDetailScreen;
