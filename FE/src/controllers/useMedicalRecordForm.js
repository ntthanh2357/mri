import { useState, useEffect, useCallback, useRef } from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createEmptyMedicalRecord, MEDICAL_RECORD_STORAGE_KEY } from '../models/medicalRecord.model';
import { get, post, put } from '../services/api.service';
import { buildMedicalRecordPayload, parseTreatmentPlanToHuongDieuTri } from '../utils/medicalRecordPayload.js';

const isEditableEmrRecord = (r) =>
  Boolean(r?._id)
  && !['Đã ký số', 'Đã khóa'].includes(r.signStatus)
  && !['Xuất viện', 'Đã đóng', 'Hoàn tất'].includes(r.status);

// [BUG-05 FIX] Hook nhận patientId để kích hoạt server sync
// - Nếu có patientId: load từ server EMR, save lên server + AsyncStorage (offline cache)
// - Nếu không có patientId: chỉ lưu AsyncStorage (chế độ draft cục bộ)
export const useMedicalRecordForm = (patientId = null) => {
  const [formData, setFormData] = useState(createEmptyMedicalRecord());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Lưu id của record trên server (nếu đã tạo) để dùng PUT thay vì POST
  const serverRecordId = useRef(null);

  useEffect(() => {
    let alive = true;
    serverRecordId.current = null;
    setFormData(createEmptyMedicalRecord());

    const loadData = async () => {
      setLoading(true);
      try {
        // 1. Thử load từ server trước (nếu có patientId)
        if (patientId) {
          try {
            const serverRes = await get(`/emr/records?patientId=${patientId}`);
            if (!alive) return;
            const records = serverRes?.data || [];
            const latest = records.find(isEditableEmrRecord);
            if (latest) {
              // Chỉ gắn bản ghi còn mở để không đụng EMR_IMMUTABLE_RECORD_LOCKED khi tái khám
              serverRecordId.current = latest._id;
              // Merge dữ liệu server vào form
              setFormData((prev) => ({
                ...prev,
                hanhChinh: {
                  ...prev.hanhChinh,
                  hoTen: latest.patientName || '',
                  ngayLamBenhAn: latest.createdAt
                    ? new Date(latest.createdAt).toLocaleString('vi-VN')
                    : '',
                },
                chanDoan: {
                  ...prev.chanDoan,
                  xacDinh: latest.diagnosis || '',
                },
                huongDieuTri: parseTreatmentPlanToHuongDieuTri(latest.treatmentPlan, prev.huongDieuTri),
                _serverId: latest._id,
                updatedAt: latest.updatedAt,
              }));
              setLoading(false);
              return;
            }
          } catch (serverErr) {
            if (!alive) return;
            console.warn('[useMedicalRecordForm] Không thể load từ server, dùng local cache:', serverErr.message);
          }
        }

        // 2. Fallback: load từ AsyncStorage (offline cache)
        const storageKey = patientId
          ? `${MEDICAL_RECORD_STORAGE_KEY}_${patientId}`
          : MEDICAL_RECORD_STORAGE_KEY;
        const saved = await AsyncStorage.getItem(storageKey);
        if (!alive) return;
        if (saved) {
          setFormData({ ...createEmptyMedicalRecord(), ...JSON.parse(saved) });
        }
      } catch (err) {
        console.error('[useMedicalRecordForm] Load error:', err);
      } finally {
        if (alive) setLoading(false);
      }
    };
    loadData();
    return () => { alive = false; };
  }, [patientId]);

  const updateField = useCallback((section, field, value) => {
    setFormData((prev) => {
      if (field === null) {
        return { ...prev, [section]: value };
      }
      return {
        ...prev,
        [section]: { ...prev[section], [field]: value },
      };
    });
  }, []);

  const saveForm = useCallback(async () => {
    setSaving(true);
    try {
      const dataToSave = { ...formData, updatedAt: new Date().toISOString() };

      // [BUG-05 FIX] Lưu lên server nếu có patientId
      let serverError = null;
      if (patientId) {
        try {
          // Chỉ gửi trường người dùng đã nhập (xem utils/medicalRecordPayload.js)
          const payload = buildMedicalRecordPayload(formData, patientId);

          if (serverRecordId.current) {
            // Cập nhật bệnh án hiện có; nếu vừa bị khóa/ký số thì tạo bệnh án mới cho đợt này
            try {
              await put(`/emr/records/${serverRecordId.current}`, payload);
            } catch (putErr) {
              if (putErr?.code === 'EMR_IMMUTABLE_RECORD_LOCKED' || putErr?.data?.code === 'EMR_IMMUTABLE_RECORD_LOCKED') {
                serverRecordId.current = null;
                const res = await post('/emr/records', payload);
                if (res?.data?._id) {
                  serverRecordId.current = res.data._id;
                }
              } else {
                throw putErr;
              }
            }
          } else {
            // Tạo bệnh án mới
            const res = await post('/emr/records', payload);
            if (res?.data?._id) {
              serverRecordId.current = res.data._id;
            }
          }
        } catch (serverErr) {
          serverError = serverErr;
          // Không throw — vẫn lưu local bên dưới, nhưng báo đúng là chưa lên hệ thống
        }
      }

      // Luôn lưu local làm cache offline
      const storageKey = patientId
        ? `${MEDICAL_RECORD_STORAGE_KEY}_${patientId}`
        : MEDICAL_RECORD_STORAGE_KEY;
      await AsyncStorage.setItem(storageKey, JSON.stringify(dataToSave));
      setFormData(dataToSave);
      if (serverError) {
        Alert.alert(
          'Chưa lưu lên hệ thống',
          `Bệnh án mới lưu trên thiết bị này, chưa lên hệ thống: ${serverError.message || 'lỗi không xác định'}. Vui lòng kiểm tra và lưu lại.`
        );
        return false;
      }
      Alert.alert(
        'Đã lưu',
        patientId
          ? 'Thông tin bệnh án đã được đồng bộ lên hệ thống và lưu trên thiết bị.'
          : 'Thông tin bệnh án đã được lưu trên thiết bị (chưa liên kết bệnh nhân).'
      );
      return true;
    } catch (err) {
      console.error('[useMedicalRecordForm] Save error:', err);
      Alert.alert('Lỗi', 'Không thể lưu bệnh án. Vui lòng thử lại.');
      return false;
    } finally {
      setSaving(false);
    }
  }, [formData, patientId]);

  const resetForm = useCallback(() => {
    Alert.alert('Xóa dữ liệu', 'Bạn có chắc muốn xóa toàn bộ thông tin đã nhập trong bệnh án này?', [
      { text: 'Hủy', style: 'cancel' },
      {
        text: 'Xóa',
        style: 'destructive',
        onPress: async () => {
          const storageKey = patientId
            ? `${MEDICAL_RECORD_STORAGE_KEY}_${patientId}`
            : MEDICAL_RECORD_STORAGE_KEY;
          await AsyncStorage.removeItem(storageKey);
          serverRecordId.current = null;
          setFormData(createEmptyMedicalRecord());
        },
      },
    ]);
  }, [patientId]);

  return { formData, loading, saving, updateField, saveForm, resetForm };
};
