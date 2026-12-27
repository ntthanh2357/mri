import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Share,
  Alert,
} from 'react-native';
import Colors from '../constants/colors';
import Config from '../constants/config';
import { getToken } from '../services/api.service';
import { apiRequest } from '../utils/apiClient';
import { useManagedTimers, resolveActiveAiVersion, formatRestoreSummary } from '../hooks/admin/useSystemOps';

const SUB_TABS = [
  { key: 'sla', label: '⚡ Giám sát SLA' },
  { key: 'backup', label: '📂 Sao lưu/Khôi phục' },
  { key: 'ai-models', label: '🤖 AI Models' },
  { key: 'announcements', label: '📢 Thông báo viện' },
];

export default function SystemOpsView() {
  const [subTab, setSubTab] = useState('sla');
  const [hospital, setHospital] = useState(null);
  const [toast, setToast] = useState(null);

  const [slaMetrics, setSlaMetrics] = useState([]);
  const [slaLoading, setSlaLoading] = useState(false);

  const [backupLoading, setBackupLoading] = useState(false);
  const [backupFile, setBackupFile] = useState('');
  const [backupUrl, setBackupUrl] = useState('');
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [reconcileStatus, setReconcileStatus] = useState(null);
  const [reconciling, setReconciling] = useState(false);

  const [aiVersions, setAiVersions] = useState([]);
  const [currentAiVersion, setCurrentAiVersion] = useState('');
  const [aiLoading, setAiLoading] = useState(false);

  const [annTitle, setAnnTitle] = useState('');
  const [annContent, setAnnContent] = useState('');
  const [annType, setAnnType] = useState('info');

  const { scheduleTimeout } = useManagedTimers();

  const showToast = (msg, isError = false) => {
    setToast({ msg, isError });
    scheduleTimeout(() => setToast(null), 4000);
  };

  const loadHospitalProfile = async () => {
    try {
      const data = await apiRequest('/api/v1/hospital/me');
      setHospital(data?.hospital || null);
    } catch {
      // Optional display metadata
    }
  };

  const loadSlaMetrics = async () => {
    setSlaLoading(true);
    try {
      const data = await apiRequest('/admin/monitoring/sla');
      setSlaMetrics(data.slaMetrics ?? []);
    } catch {
      showToast('Lỗi khi tải SLA', true);
    } finally {
      setSlaLoading(false);
    }
  };

  const loadAiVersions = async () => {
    setAiLoading(true);
    try {
      const data = await apiRequest('/admin/ai-models');
      const versions = data.versions ?? [];
      setAiVersions(versions);
      const activeVer = resolveActiveAiVersion(data);
      if (activeVer) setCurrentAiVersion(activeVer);
    } catch {
      showToast('Lỗi khi tải các phiên bản AI', true);
    } finally {
      setAiLoading(false);
    }
  };

  const loadStorageReconcileStatus = async () => {
    try {
      const data = await apiRequest('/admin/storage/reconcile/status');
      setReconcileStatus(data);
    } catch {
      // Optional panel when offline
    }
  };

  const handleRunStorageReconcile = async () => {
    if (reconciling) return;
    setReconciling(true);
    try {
      const data = await apiRequest('/admin/storage/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ heal: true, checkDrive: true, scanOrphans: true }),
      });
      if (data?.status) setReconcileStatus(data.status);
      else await loadStorageReconcileStatus();
      showToast(data?.message || 'Đã đối chiếu & tự phục hồi kho dữ liệu.', data?.report?.healthy === false);
    } catch (err) {
      showToast(err?.message || 'Đối chiếu kho lưu trữ thất bại', true);
    } finally {
      setReconciling(false);
    }
  };

  useEffect(() => {
    loadHospitalProfile();
  }, []);

  useEffect(() => {
    if (subTab === 'sla') loadSlaMetrics();
    if (subTab === 'backup') loadStorageReconcileStatus();
    if (subTab === 'ai-models') loadAiVersions();
  }, [subTab]);

  const handleBackup = async () => {
    setBackupLoading(true);
    try {
      const data = await apiRequest('/admin/backup', { method: 'POST' });
      setBackupFile(data.fileName || '');
      if (data.downloadUrl) setBackupUrl(data.downloadUrl);
      showToast(`Sao lưu mã hóa thành công: ${data.fileName}`);
    } catch (err) {
      showToast(err?.message || 'Sao lưu thất bại', true);
    } finally {
      setBackupLoading(false);
    }
  };

  const handleDownloadBackup = async () => {
    if (!backupFile) {
      showToast('Chưa có tệp sao lưu để tải xuống.', true);
      return;
    }
    setDownloadingBackup(true);
    try {
      const rawUrl = backupUrl || `/admin/backup/download/${encodeURIComponent(backupFile)}`;
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${Config.API_URL}${rawUrl}`;
      const token = await getToken();
      const res = await fetch(fullUrl, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const content = await res.text();
      await Share.share({ title: backupFile, message: content });
      showToast(`Đã tải tệp sao lưu: ${backupFile}`);
    } catch (err) {
      showToast(err?.message || 'Tải tệp sao lưu thất bại', true);
    } finally {
      setDownloadingBackup(false);
    }
  };

  const executeRestore = async (fileName) => {
    if (restoring) return;
    setRestoring(true);
    try {
      const data = await apiRequest('/admin/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName }),
      });
      showToast(formatRestoreSummary(data.restoredStats, 'Khôi phục thành công!'));
      if (Array.isArray(data.warnings) && data.warnings.length > 0) {
        scheduleTimeout(() => {
          showToast(`${data.warnings.length} tài khoản được tạo mới với mật khẩu tạm — yêu cầu đặt lại mật khẩu.`, true);
        }, 1200);
      }
    } catch (err) {
      showToast(err?.message || 'Khôi phục thất bại', true);
    } finally {
      setRestoring(false);
    }
  };

  const handleRestore = () => {
    if (restoring) return;
    if (!backupFile) {
      showToast('Chưa có tệp sao lưu nào để khôi phục.', true);
      return;
    }
    Alert.alert(
      'Xác nhận khôi phục dữ liệu',
      `Khôi phục từ "${backupFile}" sẽ ghi đè toàn bộ lượt khám và hóa đơn hiện tại. Bạn có chắc chắn muốn tiếp tục?`,
      [
        { text: 'Hủy', style: 'cancel' },
        { text: 'Khôi phục', style: 'destructive', onPress: () => executeRestore(backupFile) },
      ]
    );
  };

  const handleRollback = async (version) => {
    try {
      const data = await apiRequest('/admin/ai-models/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version }),
      });
      setCurrentAiVersion(data.currentVersion);
      showToast(`Đã khôi phục mô hình AI về phiên bản: ${version}`);
      loadAiVersions();
    } catch {
      showToast('Khôi phục mô hình AI thất bại', true);
    }
  };

  const handleSendAnnouncement = async () => {
    if (!annTitle.trim() || !annContent.trim()) {
      showToast('Vui lòng nhập tiêu đề và nội dung thông báo.', true);
      return;
    }
    try {
      const data = await apiRequest('/admin/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: annTitle.trim(), content: annContent.trim(), type: annType }),
      });
      showToast(data?.message || 'Đã gửi thông báo toàn bệnh viện thành công!');
      setAnnTitle('');
      setAnnContent('');
    } catch (err) {
      showToast(err?.message || 'Gửi thông báo thất bại', true);
    }
  };

  return (
    <View style={styles.wrap}>
      {toast ? (
        <View style={[styles.toast, { backgroundColor: toast.isError ? '#fef2f2' : '#ecfdf5', borderColor: toast.isError ? '#fecdd3' : '#a7f3d0' }]}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: toast.isError ? '#e11d48' : '#047857' }}>{toast.msg}</Text>
        </View>
      ) : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} style={{ flexGrow: 0 }}>
        {SUB_TABS.map((t) => (
          <TouchableOpacity key={t.key} onPress={() => setSubTab(t.key)} style={[styles.subTabChip, subTab === t.key && styles.subTabChipActive]}>
            <Text style={[styles.subTabText, subTab === t.key && styles.subTabTextActive]}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {subTab === 'sla' ? (
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <View>
              <Text style={styles.cardTitle}>Giám sát SLA & Uptime Hệ thống</Text>
              <Text style={styles.cardSubtitle}>Uptime và độ trễ phản hồi bệnh viện</Text>
            </View>
            <TouchableOpacity onPress={loadSlaMetrics}>
              <Text style={styles.refreshText}>{slaLoading ? '⏳' : '🔄'} Làm mới</Text>
            </TouchableOpacity>
          </View>
          {slaMetrics.map((m) => (
            <View key={m.hospitalId} style={styles.slaCard}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <View>
                  <Text style={styles.rowTitle}>{m.name}</Text>
                  <Text style={styles.rowSub}>{m.code}</Text>
                </View>
                <View style={[styles.pill, { backgroundColor: m.status === 'healthy' ? '#ecfdf5' : m.status === 'warning' ? '#fffbeb' : '#f1f5f9' }]}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: m.status === 'healthy' ? '#047857' : m.status === 'warning' ? '#b45309' : Colors.secondary }}>{m.status}</Text>
                </View>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, marginTop: 8 }}>
                <View>
                  <Text style={styles.metricLabel}>Uptime</Text>
                  <Text style={styles.metricValue}>{m.uptime}%</Text>
                </View>
                <View>
                  <Text style={styles.metricLabel}>Latency</Text>
                  <Text style={styles.metricValue}>{m.latencyMs} ms</Text>
                </View>
                <View>
                  <Text style={styles.metricLabel}>Lượt khám hôm nay</Text>
                  <Text style={styles.metricValue}>{m.visitsTodayCount ?? 0}</Text>
                </View>
                <View>
                  <Text style={styles.metricLabel}>Hóa đơn hôm nay</Text>
                  <Text style={styles.metricValue}>{m.invoicesTodayCount ?? 0}</Text>
                </View>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {subTab === 'backup' ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Sao lưu & Khôi phục mã hóa</Text>
          <Text style={styles.cardSubtitle}>{hospital?.name || 'Dữ liệu hệ thống bệnh viện'}</Text>
          <View style={styles.rowCard}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>Bản sao lưu hiện tại</Text>
              <Text style={styles.rowSub} numberOfLines={1}>{backupFile || 'Chưa backup trong phiên này'}</Text>
            </View>
            <View style={{ gap: 6 }}>
              <TouchableOpacity style={[styles.smallActionBtn, { backgroundColor: Colors.brandGreen }]} onPress={handleBackup} disabled={backupLoading}>
                <Text style={styles.smallActionText}>{backupLoading ? '...' : '⬇ Backup'}</Text>
              </TouchableOpacity>
              {backupFile ? (
                <TouchableOpacity
                  style={[styles.smallActionBtn, { backgroundColor: '#0284c7', opacity: downloadingBackup ? 0.5 : 1 }]}
                  onPress={handleDownloadBackup}
                  disabled={downloadingBackup}
                >
                  <Text style={styles.smallActionText}>{downloadingBackup ? '...' : '📥 Tải file'}</Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                style={[styles.smallActionBtn, { backgroundColor: '#1e293b', opacity: (!backupFile || restoring) ? 0.4 : 1 }]}
                onPress={handleRestore}
                disabled={!backupFile || restoring}
              >
                <Text style={styles.smallActionText}>{restoring ? '⏳ Đang khôi phục...' : '⬆ Restore'}</Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={[styles.rowCard, { marginTop: 10, flexDirection: 'column', alignItems: 'stretch', gap: 8 }]}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>Đối chiếu & Tự phục hồi (Local ↔ Drive)</Text>
                <Text style={styles.rowSub}>
                  Toàn vẹn: {reconcileStatus?.byIntegrity?.VERIFIED ?? 0} · Đã cứu từ Drive: {reconcileStatus?.byIntegrity?.HEALED_FROM_DRIVE ?? 0} · Mất/Hỏng: {(reconcileStatus?.byIntegrity?.MISSING_BOTH ?? 0) + (reconcileStatus?.byIntegrity?.CORRUPTED ?? 0)}
                </Text>
              </View>
              <TouchableOpacity
                style={[styles.smallActionBtn, { backgroundColor: '#059669', opacity: reconciling ? 0.5 : 1 }]}
                onPress={handleRunStorageReconcile}
                disabled={reconciling}
              >
                <Text style={styles.smallActionText}>{reconciling ? '⏳...' : '🔄 Đối chiếu'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ) : null}

      {subTab === 'ai-models' ? (
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Text style={styles.cardTitle}>Quản lý phiên bản mô hình AI</Text>
            <View style={[styles.pill, { backgroundColor: Colors.brandGreenSoft }]}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: Colors.brandGreenPressed }}>{currentAiVersion || '—'}</Text>
            </View>
          </View>
          {aiLoading ? <ActivityIndicator color={Colors.brandGreen} /> : aiVersions.map((v) => (
            <View key={v.version} style={styles.rowCard}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{v.version}</Text>
                <Text style={styles.rowSub}>Accuracy: {v.accuracy}% · {new Date(v.deployedAt).toLocaleDateString('vi-VN')}</Text>
                <View style={[styles.pill, { backgroundColor: v.version === currentAiVersion ? '#ecfdf5' : '#f1f5f9', marginTop: 4, alignSelf: 'flex-start' }]}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: v.version === currentAiVersion ? '#047857' : Colors.secondary }}>
                    {v.version === currentAiVersion ? 'Đang chạy' : 'Sẵn sàng rollback'}
                  </Text>
                </View>
              </View>
              <TouchableOpacity
                style={[styles.smallActionBtn, { backgroundColor: '#1e293b', opacity: v.version === currentAiVersion ? 0.4 : 1 }]}
                onPress={() => handleRollback(v.version)}
                disabled={v.version === currentAiVersion}
              >
                <Text style={styles.smallActionText}>Rollback</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      ) : null}

      {subTab === 'announcements' ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Thông báo vận hành toàn bệnh viện</Text>
          <Text style={styles.cardSubtitle}>Gửi tin nhắn bảo trì tới toàn bộ nhân sự trong bệnh viện</Text>
          <View style={{ gap: 10, marginTop: 8 }}>
            <View>
              <Text style={styles.inputLabel}>Tiêu đề thông báo</Text>
              <TextInput style={styles.modalInput} placeholder="VD: Bảo trì máy chủ AI NeuroScan" value={annTitle} onChangeText={setAnnTitle} />
            </View>
            <View>
              <Text style={styles.inputLabel}>Phân loại</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {[{ v: 'info', l: 'Info' }, { v: 'warning', l: 'Warning' }, { v: 'maintenance', l: 'Maintenance' }].map((o) => (
                  <TouchableOpacity key={o.v} onPress={() => setAnnType(o.v)} style={[styles.filterChip, annType === o.v && styles.filterChipActive]}>
                    <Text style={[styles.filterChipText, annType === o.v && styles.filterChipTextActive]}>{o.l}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
            <View>
              <Text style={styles.inputLabel}>Nội dung chi tiết</Text>
              <TextInput style={[styles.modalInput, { height: 90, textAlignVertical: 'top' }]} placeholder="Nhập nội dung thông báo..." value={annContent} onChangeText={setAnnContent} multiline />
            </View>
            <TouchableOpacity style={styles.sendBtn} onPress={handleSendAnnouncement}>
              <Text style={styles.sendBtnText}>📤 Gửi thông báo</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 10 },
  toast: { padding: 10, borderRadius: 10, borderWidth: 1 },
  subTabChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, backgroundColor: Colors.white, borderWidth: 1, borderColor: Colors.border },
  subTabChipActive: { backgroundColor: Colors.brandGreen, borderColor: Colors.brandGreen },
  subTabText: { fontSize: 12, fontWeight: '700', color: Colors.secondary },
  subTabTextActive: { color: Colors.white },
  card: { backgroundColor: Colors.white, borderRadius: 16, borderWidth: 1, borderColor: Colors.border, padding: 14, gap: 8 },
  cardHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { fontSize: 13.5, fontWeight: '800', color: Colors.black },
  cardSubtitle: { fontSize: 12, color: Colors.secondary },
  refreshText: { fontSize: 12, fontWeight: '700', color: Colors.brandGreen },
  rowCard: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: '#f1f5f9' },
  rowTitle: { fontSize: 12.5, fontWeight: '700', color: Colors.black },
  rowSub: { fontSize: 12, color: Colors.secondary, marginTop: 2 },
  pill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10 },
  slaCard: { borderWidth: 1, borderColor: '#f1f5f9', borderRadius: 12, padding: 10, marginTop: 8 },
  metricLabel: { fontSize: 12, color: Colors.secondary },
  metricValue: { fontSize: 13, fontWeight: '800', color: Colors.black, marginTop: 1 },
  smallActionBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
  smallActionText: { fontSize: 12, fontWeight: '700', color: Colors.white },
  inputLabel: { fontSize: 12, fontWeight: '700', color: Colors.secondary, marginBottom: 4 },
  modalInput: { borderWidth: 1, borderColor: Colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13, color: Colors.black },
  filterChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, backgroundColor: Colors.white, borderWidth: 1, borderColor: Colors.border },
  filterChipActive: { backgroundColor: Colors.brandGreen, borderColor: Colors.brandGreen },
  filterChipText: { fontSize: 12, fontWeight: '600', color: Colors.secondary },
  filterChipTextActive: { color: Colors.white },
  sendBtn: { backgroundColor: Colors.brandGreen, borderRadius: 12, paddingVertical: 11, alignItems: 'center' },
  sendBtnText: { fontSize: 12, fontWeight: '700', color: Colors.white },
});

