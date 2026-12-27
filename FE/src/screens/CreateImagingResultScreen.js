import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  useWindowDimensions,
  Platform,
  Image,
  StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as ImagePicker from 'expo-image-picker';
import { post, postFormData } from '../services/api.service';
import ResponsiveLayout from '../components/ResponsiveLayout';
import { StaffBanner, RECEPTION_IMAGES, BannerStats } from '../components/reception/ReceptionUI';
import Config from '../constants/config';
import KtvStudyTriagePanel from '../components/ktv/KtvStudyTriagePanel';
import FinalizedSliceGallery from '../components/ktv/FinalizedSliceGallery';
import { useCurrentRole } from '../controllers/useCurrentRole';
import styles from './CreateImagingResultScreen.styles';
import Colors from '../constants/colors';
import { Zap, Brain, Edit3, CheckCircle2, RotateCw, X, Upload, UploadCloud, Image as ImgIcon, ScanLine as ScanIcon, ListChecks as ListIcon, Star, Monitor } from 'lucide-react';

// Thẻ biểu mẫu có số mục — đặt ngoài component để ô nhập không bị mất con trỏ khi gõ
const SectionCard = ({ no, title, hint, children }) => (
  <View style={L.card}>
    <View style={L.cardHead}>
      <View style={L.cardNo}><Text style={L.cardNoText}>{no}</Text></View>
      <View style={{ flex: 1 }}>
        <Text style={L.cardTitle}>{title}</Text>
        {hint ? <Text style={L.cardHint}>{hint}</Text> : null}
      </View>
    </View>
    {children}
  </View>
);

const CreateImagingResultScreen = ({ route, navigation }) => {
  const { patientInfo, visit, visitId: routeVisitId, patientName: routePatientName, medicalId: routeMedicalId } = route.params || {};
  const effectiveVisitId = visit?._id || routeVisitId || null;
  const { width } = useWindowDimensions();
  const isDesktop = width > 768;
  const role = useCurrentRole();
  const isTechnician = role === 'technician';

  const [loading, setLoading] = useState(false);

  // Pre-fill fields from visit if technician launched this screen from the queue
  const initialMedicalId = visit?.patientId?.profile?.medicalId || patientInfo?.id || routeMedicalId || '';
  const initialPatientName = visit?.patientId?.profile?.name || visit?.patientId?.profile?.fullName || patientInfo?.name || routePatientName || '';
  const initialGender = visit?.patientId?.profile?.gender || patientInfo?.gender || ''; // chưa có thì để trống
  const initialAddress = visit?.patientId?.profile?.address || patientInfo?.address || ''; // chưa có thì để trống
  const initialProcedure = visit?.mriOrder?.region ? `Chụp cộng hưởng từ sọ não - Vùng ${visit.mriOrder.region}` : 'Chụp cộng hưởng từ (MRI) sọ não';

  const [medicalId, setMedicalId] = useState(initialMedicalId);
  const [patientName, setPatientName] = useState(initialPatientName);
  const [birthYear, setBirthYear] = useState(String(visit?.patientId?.profile?.birthYear || patientInfo?.birthYear || ''));
  const [gender, setGender] = useState(initialGender);
  const [address, setAddress] = useState(initialAddress);
  const [imagingType, setImagingType] = useState('MRI');
  const [procedure, setProcedure] = useState(initialProcedure);
  const [technique, setTechnique] = useState(''); // KTV ghi kỹ thuật thực tế của ca chụp
  const [findings, setFindings] = useState('');
  const [conclusion, setConclusion] = useState('');
  const [radiologist, setRadiologist] = useState(''); // tên bác sĩ CĐHA thật, bắt buộc nhập
  const [images, setImages] = useState([]);
  const [sliceSeriesMeta, setSliceSeriesMeta] = useState([]);
  const [primarySliceIndex, setPrimarySliceIndex] = useState(0);
  const [triageSummary, setTriageSummary] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [errors, setErrors] = useState({});
  const [aiResult, setAiResult] = useState(null);

  // ── Nhận kết quả trả về từ AIAnalysisScreen ──
  useEffect(() => {
    const params = route.params || {};
    if (params.aiResult && params.prefillFindings) {
      const ar = params.aiResult;
      setAiResult(ar);
      setFindings(params.prefillFindings || '');
      setConclusion(params.prefillConclusion || '');
      // Thêm ảnh heatmap vào gallery nếu có
      if (ar.annotated_image) {
        setImages((prev) => {
          const already = prev.includes(ar.annotated_image);
          return already ? prev : [...prev, ar.annotated_image];
        });
      }
    }
  }, [route.params?.aiResult]);

  const showAlert = (title, message, callback) => {
    Alert.alert(title, message, callback ? [{ text: 'OK', onPress: callback }] : undefined);
  };

  const readFileAsBase64 = (file) => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = (error) => reject(error);
      reader.readAsDataURL(file);
    });
  };

  const handlePickImages = async () => {
    if (Platform.OS !== 'web') {
      if (images.length >= 15) {
        showAlert('Giới hạn', 'Bạn chỉ được chọn tối đa 15 hình ảnh.');
        return;
      }
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        showAlert('Quyền truy cập', 'Vui lòng cấp quyền truy cập thư viện ảnh để tải ảnh phim chụp.');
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
      const uploadedUrls = [...images];
      try {
        for (const asset of result.assets.slice(0, Math.max(0, 15 - images.length))) {
          const fileName = asset.fileName || `mri_${Date.now()}.jpg`;
          const fileType = asset.mimeType || (fileName.endsWith('.png') ? 'image/png' : 'image/jpeg');
          try {
            const formData = new FormData();
            formData.append('file', { uri: asset.uri, name: fileName, type: fileType });
            formData.append('imagingType', imagingType);

            let response = await postFormData('/api/v1/imaging/upload', formData);
            if (!response?.success && asset.base64) {
              response = await post('/api/v1/imaging/upload', {
                fileData: `data:${fileType};base64,${asset.base64}`,
                fileName,
                imagingType,
              });
            }
            if (response?.success && response.data?.imageUrl) {
              uploadedUrls.push(response.data.imageUrl);
            } else {
              showAlert('Lỗi', `Tải ảnh ${fileName} thất bại: ${response?.message || 'Không có phản hồi'}`);
            }
          } catch (err) {
            let recovered = false;
            if (asset.base64) {
              try {
                const fbRes = await post('/api/v1/imaging/upload', {
                  fileData: `data:${fileType};base64,${asset.base64}`,
                  fileName,
                  imagingType,
                });
                if (fbRes?.success && fbRes.data?.imageUrl) {
                  uploadedUrls.push(fbRes.data.imageUrl);
                  recovered = true;
                }
              } catch { /* fallback thất bại, báo lỗi bên dưới */ }
            }
            if (!recovered) {
              showAlert('Lỗi', `Không thể tải tệp ${fileName} lên server.`);
            }
          }
        }
        setImages(uploadedUrls);
      } finally {
        setUploading(false);
      }
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*,.zip,.rar,.7z,.dcm,.nii,.nii.gz';
    input.multiple = true;
    input.onchange = async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length === 0) return;

      if (images.length + files.length > 15) {
        showAlert('Giới hạn', 'Bạn chỉ được chọn tối đa 15 hình ảnh.');
        return;
      }

      setUploading(true);
      const uploadedUrls = [...images];

      for (let file of files) {
        try {
          // Gửi trực tiếp dạng Multipart FormData nhị phân (Zero Base64 overhead, nhanh gấp 5-10 lần)
          const formData = new FormData();
          formData.append('file', file);
          formData.append('imagingType', imagingType);

          const response = await postFormData('/api/v1/imaging/upload', formData);

          if (response.success && response.data?.imageUrl) {
            uploadedUrls.push(response.data.imageUrl);
          } else {
            showAlert('Lỗi', `Tải ảnh ${file.name} thất bại: ${response.message || 'Không có phản hồi'}`);
          }
        } catch (err) {
          console.error('Upload error:', err);
          showAlert('Lỗi', `Không thể tải tệp ${file.name} lên server.`);
        }
      }

      setImages(uploadedUrls);
      setUploading(false);
    };
    input.click();
  };

  const handleRemoveImage = (indexToRemove) => {
    setImages((prev) => prev.filter((_, idx) => idx !== indexToRemove));
    setSliceSeriesMeta((prev) => prev.filter((_, idx) => idx !== indexToRemove).map((m, newIdx) => ({ ...m, sliceIndex: newIdx })));
    setPrimarySliceIndex((prev) => (prev === indexToRemove ? 0 : prev > indexToRemove ? prev - 1 : prev));
  };

  // Điền thông tin hành chính có thật từ lượt khám/hồ sơ bệnh nhân. Không bịa mô tả, kết luận hay thông tin bệnh nhân.
  const handleOcrFill = () => {
    const realMedicalId = visit?.patientId?.profile?.medicalId || patientInfo?.id || medicalId || '';
    const realPatientName = visit?.patientId?.profile?.name || visit?.patientId?.profile?.fullName || patientInfo?.name || patientName || '';
    const realBirthYear = String(visit?.patientId?.profile?.birthYear || patientInfo?.birthYear || birthYear || '');
    const realGender = visit?.patientId?.profile?.gender || patientInfo?.gender || gender || '';
    const realAddress = visit?.patientId?.profile?.address || patientInfo?.address || address || '';

    setMedicalId(realMedicalId);
    setPatientName(realPatientName);
    setBirthYear(realBirthYear);
    setGender(realGender);
    setAddress(realAddress);
    setImagingType('MRI');
    setErrors(prev => ({ ...prev, medicalId: realMedicalId ? null : prev.medicalId, patientName: realPatientName ? null : prev.patientName }));
    showAlert('Đã điền thông tin bệnh nhân', 'Đã điền thông tin hành chính từ lượt khám. Mô tả hình ảnh và kết luận do Bác sĩ CĐHA ghi.');
  };

  // ── Điều hướng sang màn hình AI chuyên biệt ──
  const handleAiAnalysis = () => {
    if (images.length === 0) {
      showAlert('Yêu cầu', 'Vui lòng tải lên ít nhất một hình ảnh MRI trước khi chạy phân tích AI hỗ trợ sàng lọc.');
      return;
    }
    const safePrimary = Math.min(Math.max(0, primarySliceIndex), images.length - 1);
    navigation.navigate('AIAnalysis', {
      ...route.params,
      imageUrl: images[safePrimary] || images[0],
      images,
      sliceIndex: safePrimary,
      aiReportData: aiResult || null,
      visitId: effectiveVisitId,
    });
  };

  // ── Điều hướng sang trình xem DICOM (PACS / file .dcm cục bộ / từng lát đang chọn) ──
  const handleOpenDicomViewer = () => {
    navigation.navigate('DicomViewer', {
      draftImages: images,
      sliceSeriesMeta,
      aiReportData: aiResult || null,
      patientName: patientName || 'Ca chụp MRI',
      medicalId: medicalId || '',
      procedure: procedure || 'Chụp MRI Sọ não',
      visitId: effectiveVisitId,
    });
  };

  const handleSaveResult = async () => {
    // Validate required fields
    const newErrors = {};
    if (!medicalId || !medicalId.trim()) newErrors.medicalId = 'Mã y tế là trường bắt buộc.';
    if (!patientName || !patientName.trim()) newErrors.patientName = 'Họ tên bệnh nhân là trường bắt buộc.';
    if (!procedure || !procedure.trim()) newErrors.procedure = 'Chỉ định dịch vụ là trường bắt buộc.';
    if (!isTechnician) {
      if (!findings || !findings.trim()) newErrors.findings = 'Mô tả hình ảnh y khoa là trường bắt buộc.';
      if (!conclusion || !conclusion.trim()) newErrors.conclusion = 'Kết luận chẩn đoán là trường bắt buộc.';
      if (!radiologist || !radiologist.trim()) newErrors.radiologist = 'Bác sĩ ký tên là trường bắt buộc.';
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      showAlert('Lỗi', 'Vui lòng điền đầy đủ các thông tin bắt buộc được đánh dấu đỏ.');
      return;
    }

    if (isTechnician && images.length === 0) {
      showAlert('Yêu cầu', 'Vui lòng tải lên ít nhất 1 ảnh phim chụp trước khi lưu.');
      return;
    }

    setErrors({});
    setLoading(true);
    try {
      // [BUG-KTV-08 FIX]: Sinh medicalRecordNumber nhất quán từ ID lượt khám hoặc mã y tế
      const generatedMrn = effectiveVisitId
        ? `BA${effectiveVisitId.toString().substring(18)}`
        : `SBA-${new Date().getFullYear()}-${(medicalId || 'MRN').toString().slice(-6).toUpperCase()}`;

      const payload = {
        medicalId,
        patientName,
        birthYear: parseInt(birthYear) || null,
        gender,
        address,
        orderDate: new Date(),
        orderingDoctor: visit?.doctorId?.profile?.name || '',
        orderingDepartment: '', // không suy khoa từ loại chụp
        medicalRecordNumber: generatedMrn,
        diagnosis: visit?.reason || '',
        procedure,
        technique,
        findings: findings?.trim() || 'Đã tải ảnh phim chụp từ máy MRI. Đang chờ Bác sĩ CĐHA đọc phim.',
        conclusion: conclusion?.trim() || 'Đang chờ Bác sĩ CĐHA kết luận.',
        radiologist: radiologist?.trim() || 'Chờ Bác sĩ CĐHA ký duyệt',
        reportDate: new Date(),
        images,
        imagingType,
        visitId: effectiveVisitId,
        ...(aiResult ? { triageAiPreview: aiResult } : {}),
        ...((sliceSeriesMeta.length > 0 || triageSummary) ? {
          dicomMetadata: {
            sliceSeriesMeta,
            primarySliceIndex,
            studyTriage: triageSummary || undefined,
          },
        } : {}),
      };

      const response = await post('/api/v1/imaging', payload);
      const handleGoBack = () => {
        if (navigation.canGoBack()) {
          navigation.goBack();
        } else {
          navigation.navigate('DoctorWorkQueue', { tab: 'mriQueue' });
        }
      };

      if (response.success) {
        showAlert('Thành công', 'Đã đăng tải kết quả chẩn đoán hình ảnh mới lên hệ thống!', handleGoBack);
      } else {
        showAlert('Lỗi', response.message || 'Không thể lưu kết quả chụp.');
      }
    } catch (error) {
      console.error('Save imaging result error:', error);
      showAlert('Lỗi', error?.message || 'Không thể kết nối đến máy chủ. Vui lòng kiểm tra lại Backend.');
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('DoctorWorkQueue', { tab: 'mriQueue' });
    }
  };

  // Tiến độ điền biểu mẫu — hiện ở banner & danh sách kiểm tra trước khi lưu
  const checks = isTechnician ? [
    { key: 'medicalId', label: 'Mã y tế', ok: !!medicalId?.trim() },
    { key: 'patientName', label: 'Họ tên bệnh nhân', ok: !!patientName?.trim() },
    { key: 'procedure', label: 'Chỉ định dịch vụ', ok: !!procedure?.trim() },
    { key: 'images', label: 'Ảnh phim chụp', ok: images.length > 0 },
  ] : [
    { key: 'medicalId', label: 'Mã y tế', ok: !!medicalId?.trim() },
    { key: 'patientName', label: 'Họ tên bệnh nhân', ok: !!patientName?.trim() },
    { key: 'procedure', label: 'Chỉ định dịch vụ', ok: !!procedure?.trim() },
    { key: 'findings', label: 'Mô tả hình ảnh', ok: !!findings?.trim() },
    { key: 'conclusion', label: 'Kết luận chẩn đoán', ok: !!conclusion?.trim() },
    { key: 'radiologist', label: 'Bác sĩ ký tên', ok: !!radiologist?.trim() },
  ];
  const doneCount = checks.filter((c) => c.ok).length;
  const isWide = width > 1100;


  return (
    <ResponsiveLayout navigation={navigation} activeRoute="CreateImagingResult">
      <SafeAreaView style={styles.container}>
        <ScrollView contentContainerStyle={L.page}>
          <StaffBanner
            compact
            image={RECEPTION_IMAGES.mriFilms}
            tone="ocean"
            eyebrow="Phòng chụp MRI 3.0T"
            title="Nhập kết quả chụp MRI / CT"
            subtitle="Điền thông tin bệnh nhân và chỉ định, tải ảnh phim lên. Có ảnh rồi thì có thể chạy AI phân tích."
            right={(
              <BannerStats items={[
                { icon: ImgIcon, value: images.length, label: 'Ảnh đã nạp' },
                { icon: ScanIcon, value: imagingType, label: 'Loại chụp' },
                { icon: ListIcon, value: `${doneCount}/${checks.length}`, label: 'Trường bắt buộc' },
              ]} />
            )}
          >
            <View style={L.bannerBtns}>
              <TouchableOpacity style={L.bannerBtn} onPress={handleSaveResult} disabled={loading} dataSet={{ hover: 'glow' }}>
                {loading ? <ActivityIndicator size="small" color="#082F49" /> : <UploadCloud size={16} color="#082F49" />}
                <Text style={L.bannerBtnText}>{loading ? 'Đang lưu…' : 'Lưu và đăng kết quả'}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={L.bannerGhost} onPress={handleCancel}>
                <X size={15} color="#FFFFFF" />
                <Text style={L.bannerGhostText}>Hủy</Text>
              </TouchableOpacity>
            </View>
          </StaffBanner>

          <View style={[L.columns, isWide && L.columnsWide]}>
            {/* ── Cột trái: biểu mẫu ── */}
            <View style={[L.mainCol, isWide && { flex: 1.55 }]}>
              <SectionCard no="I" title="Thông tin hành chính bệnh nhân" hint="Tự điền khi mở từ hàng đợi phòng chụp">
                <View style={styles.row}>
                  <View style={[styles.inputGroup, { flex: 1.5 }]}>
                    <Text style={styles.inputLabel}>Mã y tế (Medical ID) *</Text>
                    <TextInput
                      style={[styles.input, errors.medicalId && styles.inputError]}
                      placeholder="Nhập mã y tế y khoa"
                      value={medicalId}
                      onChangeText={(text) => {
                        setMedicalId(text);
                        if (errors.medicalId) setErrors(prev => ({ ...prev, medicalId: null }));
                      }}
                    />
                    {errors.medicalId && <Text style={styles.errorText}>{errors.medicalId}</Text>}
                  </View>
                  <View style={[styles.inputGroup, { flex: 2 }]}>
                    <Text style={styles.inputLabel}>Họ và tên bệnh nhân *</Text>
                    <TextInput
                      style={[styles.input, errors.patientName && styles.inputError]}
                      placeholder="Nhập họ và tên"
                      value={patientName}
                      onChangeText={(text) => {
                        setPatientName(text);
                        if (errors.patientName) setErrors(prev => ({ ...prev, patientName: null }));
                      }}
                    />
                    {errors.patientName && <Text style={styles.errorText}>{errors.patientName}</Text>}
                  </View>
                </View>

                <View style={styles.row}>
                  <View style={styles.inputGroup}>
                    <Text style={styles.inputLabel}>Năm sinh</Text>
                    <TextInput
                      style={styles.input}
                      placeholder="Ví dụ: 1995"
                      keyboardType="numeric"
                      value={birthYear}
                      onChangeText={setBirthYear}
                    />
                  </View>
                  <View style={styles.inputGroup}>
                    <Text style={styles.inputLabel}>Giới tính *</Text>
                    <View style={styles.genderRow}>
                      {['Nam', 'Nữ', 'Khác'].map((g) => (
                        <TouchableOpacity
                          key={g}
                          style={[styles.genderBtn, gender === g && styles.activeGenderBtn]}
                          onPress={() => setGender(g)}
                        >
                          <Text style={[styles.genderBtnText, gender === g && styles.activeGenderBtnText]}>{g}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>
                </View>

                <View style={[styles.inputGroup, { marginBottom: 0 }]}>
                  <Text style={styles.inputLabel}>Địa chỉ</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="Nhập địa chỉ bệnh nhân"
                    value={address}
                    onChangeText={setAddress}
                  />
                </View>
              </SectionCard>

              <SectionCard no="II" title="Chỉ định lâm sàng & kỹ thuật">
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Loại chẩn đoán hình ảnh *</Text>
                  <View style={styles.typeRow}>
                    {['MRI', 'CT'].map((type) => (
                      <TouchableOpacity
                        key={type}
                        style={[styles.typeBtn, imagingType === type && styles.activeTypeBtn]}
                        onPress={() => setImagingType(type)}
                      >
                        <Text style={[styles.typeBtnText, imagingType === type && styles.activeTypeBtnText]}>
                          Chụp {type}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Chỉ định dịch vụ (Tên phim chụp) *</Text>
                  <TextInput
                    style={[styles.input, errors.procedure && styles.inputError]}
                    placeholder="Ví dụ: Chụp cộng hưởng từ sọ não..."
                    value={procedure}
                    onChangeText={(text) => {
                      setProcedure(text);
                      if (errors.procedure) setErrors(prev => ({ ...prev, procedure: null }));
                    }}
                  />
                  {errors.procedure && <Text style={styles.errorText}>{errors.procedure}</Text>}
                </View>

                <View style={[styles.inputGroup, { marginBottom: 0 }]}>
                  <Text style={styles.inputLabel}>Kỹ thuật thực hiện</Text>
                  <TextInput
                    style={[styles.input, styles.textArea]}
                    multiline
                    numberOfLines={2}
                    placeholder="Mô tả kỹ thuật lát cắt..."
                    value={technique}
                    onChangeText={setTechnique}
                  />
                </View>
              </SectionCard>

              {!isTechnician && (
                <SectionCard no="III" title="Nội dung mô tả & kết luận" hint="Có thể điền tự động từ kết quả phân tích AI">
                  <View style={styles.inputGroup}>
                    <Text style={styles.inputLabel}>Mô tả hình ảnh y khoa *</Text>
                    <TextInput
                      style={[styles.input, styles.textArea, { height: 120 }, errors.findings && styles.inputError]}
                      multiline
                      numberOfLines={6}
                      placeholder="Nhập mô tả phim chụp chi tiết (ví dụ: phát hiện khối u thái dương kích thước 22x24mm...)"
                      value={findings}
                      onChangeText={(text) => {
                        setFindings(text);
                        if (errors.findings) setErrors(prev => ({ ...prev, findings: null }));
                      }}
                    />
                    {errors.findings && <Text style={styles.errorText}>{errors.findings}</Text>}
                  </View>

                  <View style={styles.inputGroup}>
                    <Text style={styles.inputLabel}>Kết luận chẩn đoán *</Text>
                    <TextInput
                      style={[styles.input, styles.textArea, { height: 80 }, errors.conclusion && styles.inputError]}
                      multiline
                      numberOfLines={4}
                      placeholder="Nhập kết luận chính của Bác sĩ chuyên khoa..."
                      value={conclusion}
                      onChangeText={(text) => {
                        setConclusion(text);
                        if (errors.conclusion) setErrors(prev => ({ ...prev, conclusion: null }));
                      }}
                    />
                    {errors.conclusion && <Text style={styles.errorText}>{errors.conclusion}</Text>}
                  </View>

                  <View style={[styles.inputGroup, { marginBottom: 0 }]}>
                    <Text style={styles.inputLabel}>Bác sĩ chuyên khoa ký tên *</Text>
                    <TextInput
                      style={[styles.input, errors.radiologist && styles.inputError]}
                      placeholder="Nhập tên bác sĩ đọc phim"
                      value={radiologist}
                      onChangeText={(text) => {
                        setRadiologist(text);
                        if (errors.radiologist) setErrors(prev => ({ ...prev, radiologist: null }));
                      }}
                    />
                    {errors.radiologist && <Text style={styles.errorText}>{errors.radiologist}</Text>}
                  </View>
                </SectionCard>
              )}
            </View>

            {/* ── Cột phải: công cụ, AI, kiểm tra ── */}
            <View style={[L.sideCol, isWide && { flex: 1 }]}>
              <View style={L.toolCard}>
                <Text style={L.toolTitle}>Công cụ hỗ trợ</Text>
                <TouchableOpacity style={L.toolBtn} onPress={handleOcrFill} dataSet={{ hover: 'tint' }}>
                  <View style={[L.toolIcon, { backgroundColor: 'rgba(111,221,178,0.16)' }]}><Zap size={16} color="#6FDDB2" /></View>
                  <View style={{ flex: 1 }}>
                    <Text style={L.toolBtnTitle}>Điền thông tin bệnh nhân</Text>
                    <Text style={L.toolBtnHint}>Lấy từ lượt khám, không điền kết luận</Text>
                  </View>
                </TouchableOpacity>
                <TouchableOpacity style={[L.toolBtn, images.length === 0 && { opacity: 0.5 }]} onPress={handleAiAnalysis} disabled={images.length === 0} dataSet={{ hover: 'tint' }}>
                  <View style={[L.toolIcon, { backgroundColor: 'rgba(165,180,252,0.18)' }]}><Brain size={16} color="#A5B4FC" /></View>
                  <View style={{ flex: 1 }}>
                    <Text style={L.toolBtnTitle}>{images.length === 0 ? 'Phân tích AI' : 'Mở phân tích AI 3 tầng'}</Text>
                    <Text style={L.toolBtnHint}>{images.length === 0 ? 'Cần tải ít nhất 1 ảnh trước' : `Dùng ảnh đại diện (#${Math.min(primarySliceIndex, images.length - 1) + 1}/${images.length} ảnh)`}</Text>
                  </View>
                </TouchableOpacity>
                <TouchableOpacity style={L.toolBtn} onPress={handleOpenDicomViewer} dataSet={{ hover: 'tint' }}>
                  <View style={[L.toolIcon, { backgroundColor: 'rgba(34,211,238,0.18)' }]}><Monitor size={16} color="#22D3EE" /></View>
                  <View style={{ flex: 1 }}>
                    <Text style={L.toolBtnTitle}>Xem ảnh DICOM / từng lát (PACS)</Text>
                    <Text style={L.toolBtnHint}>{images.length > 0 ? `Mở ${images.length} lát đang chọn hoặc tệp .dcm từ máy` : 'Mở thư mục .dcm cục bộ hoặc ca trên PACS'}</Text>
                  </View>
                </TouchableOpacity>
              </View>

              {/* Kết quả AI trả về (sau khi bác sĩ xác nhận từ AIAnalysisScreen hoặc sau khi AI 3 tầng/sàng lọc hoàn tất) */}
              {aiResult && (
                <View style={[L.aiBox, { borderColor: aiResult.isWrong ? '#FCA5A5' : '#6EE7B7' }]}>
                  <View style={{ backgroundColor: aiResult.isWrong ? '#B91C1C' : Colors.brandGreen, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    {aiResult.isWrong ? <Edit3 size={15} color="#fff" /> : <CheckCircle2 size={15} color="#fff" />}
                    <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 13 }}>
                      {aiResult.isWrong
                        ? 'AI đã được điều chỉnh bởi bác sĩ'
                        : (isTechnician ? 'Kết quả AI chi tiết toàn thư mục' : 'Kết quả AI đã được bác sĩ xác nhận')}
                    </Text>
                  </View>
                  <View style={{ backgroundColor: aiResult.isWrong ? '#FEF2F2' : '#ECFDF5', padding: 14 }}>
                    <Text style={{ fontSize: 13, color: '#1E293B', marginBottom: 4 }}>
                      Loại khối u: <Text style={{ fontWeight: 'bold', color: aiResult.isWrong ? '#B91C1C' : Colors.brandGreen }}>{aiResult.class_name?.toUpperCase()}</Text>
                      {aiResult.isWrong && aiResult.originalClass && (
                        <Text style={{ color: '#9CA3AF', fontSize: 12 }}> (AI gốc: {aiResult.originalClass?.toUpperCase()})</Text>
                      )}
                    </Text>
                    <Text style={{ fontSize: 13, color: '#1E293B', marginBottom: 4 }}>
                      Độ tự tin AI: <Text style={{ fontWeight: 'bold' }}>{aiResult.confidence != null ? (Number(aiResult.confidence) <= 1 ? Math.round(Number(aiResult.confidence) * 100) : Math.round(Number(aiResult.confidence))) : 0}%</Text>
                    </Text>
                    {aiResult.studyDiagnosisSummary?.totalAnalyzed > 0 && (
                      <Text style={{ fontSize: 12, color: '#312E81', fontWeight: '700', marginBottom: 4 }}>
                        Đa số toàn thư mục: {aiResult.studyDiagnosisSummary.dominantCount ?? 0}/
                        {aiResult.studyDiagnosisSummary.totalAnalyzed} lát ({aiResult.studyDiagnosisSummary.dominantPctOfTotal ?? 0}%) là{' '}
                        {String(aiResult.studyDiagnosisSummary.dominantClass || aiResult.class_name || 'notumor').toUpperCase()}
                      </Text>
                    )}
                    {aiResult.totalSlices > 0 && (
                      <Text style={{ fontSize: 12, color: '#475569' }}>
                        Nghi khối u trên {aiResult.tumorSliceCount ?? 0}/{aiResult.totalSlices} lát PACS •{' '}
                        {aiResult.deepAiCompleted
                          ? 'Đã chạy đủ 3 tầng AI + Grad-CAM'
                          : '3-CNN Ensemble + YOLOv8 + Gemini VLM giới hạn'}
                      </Text>
                    )}
                    {aiResult.isWrong && (
                      <View style={{ marginTop: 10, backgroundColor: '#FEE2E2', borderRadius: 6, padding: 10, borderLeftWidth: 3, borderLeftColor: '#B91C1C' }}>
                        <Text style={{ fontSize: 11, color: '#991B1B', lineHeight: 17 }}>{aiResult.warningNote}</Text>
                      </View>
                    )}
                    <TouchableOpacity
                      style={{ marginTop: 12, paddingVertical: 8, paddingHorizontal: 14, backgroundColor: '#6366F1', borderRadius: 999, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6 }}
                      onPress={handleAiAnalysis}
                    >
                      <RotateCw size={13} color="#fff" />
                      <Text style={{ color: '#fff', fontSize: 12, fontWeight: 'bold' }}>Quét AI lại</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}

              <View style={L.checkCard}>
                <View style={L.checkHead}>
                  <Text style={L.checkTitle}>Kiểm tra trước khi lưu</Text>
                  <Text style={[L.checkCount, doneCount === checks.length && { color: '#0F9D6B' }]}>{doneCount}/{checks.length}</Text>
                </View>
                <View style={L.progress}><View style={[L.progressFill, { width: `${(doneCount / checks.length) * 100}%` }]} /></View>
                {checks.map((c) => (
                  <View key={c.key} style={L.checkRow}>
                    {c.ok ? <CheckCircle2 size={15} color="#0F9D6B" /> : <View style={L.checkDot} />}
                    <Text style={[L.checkLabel, c.ok && { color: '#64748B' }]}>{c.label}</Text>
                  </View>
                ))}
                <TouchableOpacity style={[L.saveBtn, loading && { opacity: 0.6 }]} onPress={handleSaveResult} disabled={loading} dataSet={{ hover: 'glow' }}>
                  {loading ? <ActivityIndicator size="small" color="#FFFFFF" /> : <UploadCloud size={16} color="#FFFFFF" />}
                  <Text style={L.saveBtnText}>{loading ? 'Đang lưu…' : 'Lưu và đăng kết quả'}</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>

          {/* ── Khối ảnh phim & bộ lọc thư mục MRI toàn chiều ngang để dễ quan sát ── */}
          <SectionCard no="IV" title="Ảnh phim chụp & Phân tích AI toàn thư mục MRI" hint={`${images.length}/15 ảnh · Phân tích AI chi tiết toàn thư mục (~60–300 ảnh), thống kê đa số & chọn ~10 lát rõ nhất · Bấm ★ đặt ảnh đại diện`}>
            <KtvStudyTriagePanel
              visit={visit}
              onComplete={({ images: pickedImages, sliceSeriesMeta: pickedMeta, primarySliceIndex: pIdx, triageSummary: summary, triageAiPreview }) => {
                setImages(pickedImages || []);
                setSliceSeriesMeta(pickedMeta || []);
                setPrimarySliceIndex(Number.isInteger(pIdx) ? pIdx : 0);
                setTriageSummary(summary || null);
                if (triageAiPreview) {
                  setAiResult(triageAiPreview);
                }
                if (summary && !technique.trim()) {
                  setTechnique(
                    `Lọc thư mục MRI (${summary.totalUploadedRaw || 0} ảnh, bỏ ${summary.ignoredSequenceCount || 0} ảnh định vị/localizer), chọn ${pickedImages?.length || 0} lát rõ tổn thương nhất.`
                  );
                }
              }}
            />

            {images.length < 15 && (
              <TouchableOpacity style={[L.drop, uploading && { opacity: 0.6 }]} onPress={handlePickImages} disabled={uploading} dataSet={{ hover: 'tint' }}>
                {uploading ? (
                  <ActivityIndicator size="large" color="#0369A1" />
                ) : (
                  <>
                    <View style={L.dropIcon}><Upload size={24} color="#0369A1" /></View>
                    <Text style={L.dropTitle}>Hoặc bấm để thêm ảnh phim lẻ</Text>
                    <Text style={L.dropHint}>Chọn nhiều tệp cùng lúc, tối đa 15 ảnh ({15 - images.length} chỗ trống)</Text>
                  </>
                )}
              </TouchableOpacity>
            )}
            <FinalizedSliceGallery
              images={images}
              sliceSeriesMeta={sliceSeriesMeta}
              primarySliceIndex={primarySliceIndex}
              aiResult={aiResult}
              onSelectPrimary={(idx) => setPrimarySliceIndex(idx)}
              onRemoveSlice={handleRemoveImage}
              onOpenDicomViewer={handleOpenDicomViewer}
            />
          </SectionCard>
        </ScrollView>
      </SafeAreaView>
    </ResponsiveLayout>
  );
};

const isWebL = Platform.OS === 'web';
const shadowL = isWebL ? { boxShadow: '0 10px 30px -18px rgba(8,47,73,0.35)' } : { elevation: 2 };
const L = StyleSheet.create({
  page: { padding: 28, paddingBottom: 56, maxWidth: 1440, width: '100%', alignSelf: 'center', gap: 20 },
  bannerBtns: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 18 },
  bannerBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#FFFFFF', paddingVertical: 10, paddingHorizontal: 18, borderRadius: 999 },
  bannerBtnText: { color: '#082F49', fontWeight: '800', fontSize: 13 },
  bannerGhost: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.45)', paddingVertical: 9, paddingHorizontal: 16, borderRadius: 999 },
  bannerGhostText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },

  columns: { gap: 20 },
  columnsWide: { flexDirection: 'row', alignItems: 'flex-start' },
  mainCol: { gap: 18 },
  sideCol: { gap: 18 },

  card: { backgroundColor: '#FFFFFF', borderRadius: 20, padding: 22, borderWidth: 1, borderColor: '#E2E8F0', ...shadowL },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 18 },
  cardNo: { minWidth: 34, height: 34, borderRadius: 10, paddingHorizontal: 8, backgroundColor: '#E0F2FE', alignItems: 'center', justifyContent: 'center' },
  cardNoText: { color: '#0369A1', fontWeight: '900', fontSize: 13 },
  cardTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  cardHint: { fontSize: 12, color: '#64748B', marginTop: 2 },

  drop: { alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 28, borderRadius: 16, borderWidth: 2, borderStyle: 'dashed', borderColor: '#7DD3FC', backgroundColor: '#F0F9FF' },
  dropIcon: { width: 52, height: 52, borderRadius: 16, backgroundColor: '#E0F2FE', alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  dropTitle: { fontSize: 14, fontWeight: '800', color: '#0369A1' },
  dropHint: { fontSize: 12, color: '#64748B' },
  thumbGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 14 },
  thumb: { width: 120, height: 120, borderRadius: 12, overflow: 'hidden', position: 'relative', borderWidth: 1, borderColor: '#E2E8F0' },
  thumbImg: { width: '100%', height: '100%' },

  toolCard: { backgroundColor: '#082F49', borderRadius: 20, padding: 20, gap: 10, ...shadowL },
  toolTitle: { color: '#FFFFFF', fontSize: 15, fontWeight: '800', marginBottom: 4 },
  toolBtn: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.06)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  toolIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  toolBtnTitle: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  toolBtnHint: { color: '#94A3B8', fontSize: 12, marginTop: 2 },

  aiBox: { borderRadius: 16, overflow: 'hidden', borderWidth: 1.5 },

  checkCard: { backgroundColor: '#FFFFFF', borderRadius: 20, padding: 20, gap: 10, borderWidth: 1, borderColor: '#E2E8F0', ...shadowL },
  checkHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  checkTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A' },
  checkCount: { fontSize: 15, fontWeight: '800', color: '#D97706', fontVariant: ['tabular-nums'] },
  progress: { height: 8, borderRadius: 4, backgroundColor: '#EEF2F7', overflow: 'hidden', marginBottom: 4 },
  progressFill: { height: '100%', borderRadius: 4, backgroundColor: '#0F9D6B' },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  checkDot: { width: 15, height: 15, borderRadius: 8, borderWidth: 2, borderColor: '#F59E0B' },
  checkLabel: { fontSize: 13, color: '#0F172A', fontWeight: '600' },
  saveBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 8, height: 46, borderRadius: 999, backgroundColor: '#0369A1' },
  saveBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
});

export default CreateImagingResultScreen;
