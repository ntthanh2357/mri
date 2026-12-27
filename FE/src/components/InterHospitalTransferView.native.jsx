import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import { Building2, Mail, RefreshCw, Clock, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react-native';
import Colors from '../constants/colors';
import { get } from '../services/api.service';

const STATUS_LABELS = {
  draft: { label: 'Chờ Lễ tân gửi email', color: '#B45309', bg: '#FEF3C7' },
  sent: { label: 'Đã gửi email', color: '#047857', bg: '#D1FAE5' },
  failed: { label: 'Gửi thất bại', color: '#BE123C', bg: '#FFE4E6' },
  cancelled: { label: 'Đã hủy', color: '#475569', bg: '#F1F5F9' },
  pending: { label: 'Chờ xử lý', color: '#B45309', bg: '#FEF3C7' },
  accepted: { label: 'Đã duyệt', color: '#047857', bg: '#D1FAE5' },
  rejected: { label: 'Từ chối', color: '#BE123C', bg: '#FFE4E6' },
};

export default function InterHospitalTransferView({ currentUser }) {
  const [transfers, setTransfers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const fetchTransfers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await get('/api/v1/transfers');
      if (res && res.success) {
        setTransfers(Array.isArray(res.data) ? res.data : []);
      } else {
        setTransfers([]);
      }
    } catch (err) {
      setError(err?.message || 'Không thể tải danh sách hồ sơ chuyển viện.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTransfers();
  }, [fetchTransfers]);

  return (
    <View style={styles.container}>
      <View style={styles.banner}>
        <View style={styles.bannerTextWrap}>
          <Text style={styles.bannerTitle}>Chuyển tuyến ngoại viện</Text>
          <Text style={styles.bannerSub}>
            Chế độ xem trên di động. Để tạo gói chuyển viện mới hoặc gửi email bệnh viện tiếp nhận, vui lòng thao tác trên trình duyệt Web.
          </Text>
        </View>
        <TouchableOpacity style={styles.refreshBtn} onPress={fetchTransfers} disabled={loading}>
          <RefreshCw size={15} color="#FFFFFF" />
          <Text style={styles.refreshText}>Làm mới</Text>
        </TouchableOpacity>
      </View>

      {error ? (
        <View style={styles.errorBox}>
          <AlertTriangle size={16} color="#B91C1C" />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="small" color={Colors.brandGreen} />
          <Text style={styles.mutedText}>Đang tải danh sách chuyển viện...</Text>
        </View>
      ) : transfers.length === 0 ? (
        <View style={styles.emptyBox}>
          <Mail size={28} color="#94A3B8" />
          <Text style={styles.emptyTitle}>Chưa có hồ sơ chuyển viện nào</Text>
          <Text style={styles.emptySub}>
            Hồ sơ chuyển tuyến được bác sĩ tạo tại bệnh án bệnh nhân sẽ hiển thị tại đây.
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {transfers.map((item) => {
            const st = STATUS_LABELS[item.status] || STATUS_LABELS.draft;
            const ptName =
              item.patient_id?.profile?.fullName ||
              item.patient_id?.profile?.name ||
              item.patient_id?.email ||
              'Bệnh nhân';
            const destHospital = item.transferTo || item.targetHospitalName || 'Bệnh viện tuyến trên';
            const createdLabel = item.createdAt ? new Date(item.createdAt).toLocaleString('vi-VN') : '—';
            const StatusIcon =
              item.status === 'sent' || item.status === 'accepted'
                ? CheckCircle2
                : item.status === 'failed' || item.status === 'rejected'
                ? XCircle
                : Clock;
            return (
              <View key={item._id} style={styles.card}>
                <View style={styles.cardTop}>
                  <Text style={styles.codeBadge}>{item.transferNo || 'CV-Chưa số'}</Text>
                  <View style={[styles.statusBadge, { backgroundColor: st.bg }]}>
                    <StatusIcon size={12} color={st.color} />
                    <Text style={[styles.statusText, { color: st.color }]}>{st.label}</Text>
                  </View>
                </View>
                <Text style={styles.patientName}>{ptName}</Text>
                <View style={styles.metaRow}>
                  <Building2 size={14} color="#2563EB" />
                  <Text style={styles.destText}>{destHospital}</Text>
                </View>
                <Text style={styles.timeText}>
                  Lập lúc: {createdLabel} · {item.doctor_name || item.createdBy?.profile?.name || 'Chưa ghi nhận'}
                </Text>
              </View>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 14,
  },
  bannerTextWrap: { flex: 1 },
  bannerTitle: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  bannerSub: { fontSize: 12, color: '#64748B', marginTop: 3, lineHeight: 17 },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: Colors.brandGreen,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  refreshText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  errorText: { flex: 1, color: '#B91C1C', fontSize: 13 },
  centerBox: { padding: 28, alignItems: 'center', gap: 8 },
  mutedText: { fontSize: 13, color: '#64748B' },
  emptyBox: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 24,
    alignItems: 'center',
    gap: 6,
  },
  emptyTitle: { fontSize: 14, fontWeight: '700', color: '#334155' },
  emptySub: { fontSize: 12, color: '#64748B', textAlign: 'center', lineHeight: 18 },
  list: { gap: 10, paddingBottom: 16 },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 14,
    gap: 6,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  codeBadge: {
    fontSize: 12,
    fontWeight: '700',
    color: '#1D4ED8',
    backgroundColor: '#EFF6FF',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  statusText: { fontSize: 11, fontWeight: '700' },
  patientName: { fontSize: 15, fontWeight: '700', color: '#0F172A', marginTop: 2 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  destText: { fontSize: 13, fontWeight: '600', color: '#1E40AF', flex: 1 },
  timeText: { fontSize: 12, color: '#64748B' },
});

