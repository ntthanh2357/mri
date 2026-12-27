import React, { useState, useEffect } from 'react';
import {
  Database,
  Send,
  Activity,
  Loader2,
  Download,
  Upload,
  Zap,
  Cpu,
  Bell,
  ShieldCheck,
  RefreshCw,
} from 'lucide-react';
import { apiRequest } from '../utils/apiClient';
import Config from '../constants/config';
import { getToken } from '../services/api.service';
import { useManagedTimers, resolveActiveAiVersion, formatRestoreSummary } from '../hooks/admin/useSystemOps';

/**
 * System Operations View (Single-Hospital IT Ops — system_admin only).
 * Retains SLA monitoring, encrypted database backup/restore, AI model versioning/rollback,
 * and hospital-wide announcements; removes multi-hospital SaaS subscriptions and tenant isolation.
 */
export default function SystemOpsView() {
  const [subTab, setSubTab] = useState('sla');
  const [hospital, setHospital] = useState(null);
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // SLA Monitoring state
  const [slaMetrics, setSlaMetrics] = useState([]);
  const [slaLoading, setSlaLoading] = useState(false);

  // Encrypted Backup/Restore states (Single-Hospital)
  const [backupLoading, setBackupLoading] = useState(false);
  const [backupFile, setBackupFile] = useState('');
  const [backupUrl, setBackupUrl] = useState('');
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // Storage Reconciliation & Active Self-Healing states
  const [reconcileStatus, setReconcileStatus] = useState(null);
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [reconciling, setReconciling] = useState(false);

  // AI Model versioning state
  const [aiVersions, setAiVersions] = useState([]);
  const [currentAiVersion, setCurrentAiVersion] = useState('');
  const [aiLoading, setAiLoading] = useState(false);

  // Announcements state
  const [annTitle, setAnnTitle] = useState('');
  const [annContent, setAnnContent] = useState('');
  const [annType, setAnnType] = useState('info');

  const { scheduleTimeout } = useManagedTimers();

  const showToast = (msg, isError = false) => {
    if (isError) {
      setErrorMsg(msg);
      scheduleTimeout(() => setErrorMsg(''), 5000);
    } else {
      setSuccessMsg(msg);
      scheduleTimeout(() => setSuccessMsg(''), 5000);
    }
  };

  const loadHospitalProfile = async () => {
    try {
      const data = await apiRequest('/api/v1/hospital/me');
      setHospital(data?.hospital || null);
    } catch {
      // Optional metadata for display
    }
  };

  const loadSlaMetrics = async () => {
    setSlaLoading(true);
    try {
      const data = await apiRequest('/admin/monitoring/sla');
      setSlaMetrics(data.slaMetrics ?? []);
    } catch {
      showToast('Lỗi khi tải trạng thái SLA hệ thống', true);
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
      showToast('Lỗi khi tải danh sách phiên bản mô hình AI', true);
    } finally {
      setAiLoading(false);
    }
  };

  const loadStorageReconcileStatus = async () => {
    setReconcileLoading(true);
    try {
      const data = await apiRequest('/admin/storage/reconcile/status');
      setReconcileStatus(data);
    } catch {
      // Optional status panel when offline
    } finally {
      setReconcileLoading(false);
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
      const healthy = data?.report?.healthy !== false;
      showToast(data?.message || 'Đã đối chiếu và tự phục hồi kho dữ liệu.', !healthy);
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
      showToast(err?.message || 'Sao lưu dữ liệu thất bại', true);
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
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objUrl;
      link.download = backupFile;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(objUrl);
      showToast(`Đã tải tệp sao lưu: ${backupFile}`);
    } catch (err) {
      showToast(err?.message || 'Tải tệp sao lưu thất bại', true);
    } finally {
      setDownloadingBackup(false);
    }
  };

  const handleRestore = async () => {
    if (restoring) return;
    if (!backupFile) {
      showToast('Chưa có tệp sao lưu nào để khôi phục.', true);
      return;
    }
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const ok = window.confirm(
        `CẢNH BÁO: Khôi phục từ tệp "${backupFile}" sẽ ghi đè toàn bộ lượt khám và hóa đơn hiện tại của bệnh viện. Bạn có chắc chắn muốn tiếp tục?`
      );
      if (!ok) return;
    }
    setRestoring(true);
    try {
      const data = await apiRequest('/admin/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: backupFile }),
      });
      const { restoredStats, warnings } = data;
      showToast(formatRestoreSummary(restoredStats, 'Khôi phục dữ liệu thành công!'));
      if (warnings && warnings.length > 0) {
        scheduleTimeout(() => {
          showToast(`${warnings.length} tài khoản được tạo mới với mật khẩu tạm — yêu cầu đặt lại mật khẩu.`, true);
        }, 1200);
      }
    } catch (err) {
      showToast(err?.message || 'Khôi phục dữ liệu thất bại', true);
    } finally {
      setRestoring(false);
    }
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

  const handleSendAnnouncement = async (e) => {
    e.preventDefault();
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
    <div className="space-y-6">
      {successMsg ? (
        <div className="fixed top-4 right-4 z-50 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold shadow-lg">
          {successMsg}
        </div>
      ) : null}
      {errorMsg ? (
        <div className="fixed top-4 right-4 z-50 px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold shadow-lg">
          {errorMsg}
        </div>
      ) : null}

      {/* Sub-tab Navigation (4 Single-Hospital IT Ops tools) */}
      <div className="border-b border-slate-200 flex flex-wrap gap-1">
        <button
          onClick={() => setSubTab('sla')}
          className={`px-4 py-2 border-b-2 text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${subTab === 'sla' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
        >
          <Zap className="w-3.5 h-3.5" /> Giám sát SLA
        </button>
        <button
          onClick={() => setSubTab('backup')}
          className={`px-4 py-2 border-b-2 text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${subTab === 'backup' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
        >
          <Database className="w-3.5 h-3.5" /> Sao lưu & Khôi phục
        </button>
        <button
          onClick={() => setSubTab('ai-models')}
          className={`px-4 py-2 border-b-2 text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${subTab === 'ai-models' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
        >
          <Cpu className="w-3.5 h-3.5" /> Phiên bản mô hình AI
        </button>
        <button
          onClick={() => setSubTab('announcements')}
          className={`px-4 py-2 border-b-2 text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${subTab === 'announcements' ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
        >
          <Bell className="w-3.5 h-3.5" /> Thông báo toàn viện
        </button>
      </div>

      {/* ─── TAB: SLA MONITORING ─── */}
      {subTab === 'sla' && (
        <div className="bg-white rounded-2xl border border-[#e8edf5] shadow-3xs p-6 space-y-4">
          <div className="flex justify-between items-center">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Giám sát SLA & Uptime Hệ thống Bệnh viện</h3>
              <p className="text-xs text-slate-600 font-medium">Theo dõi độ sẵn sàng dịch vụ, độ trễ phản hồi và lưu lượng xử lý trong ngày</p>
            </div>
            <button onClick={loadSlaMetrics} disabled={slaLoading} className="p-2 border border-slate-200 rounded-lg hover:bg-slate-50 text-xs font-bold flex items-center gap-1 cursor-pointer">
              {slaLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
              Làm mới SLA
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {slaMetrics.map((m) => (
              <div key={m.hospitalId} className="border border-slate-150 rounded-xl p-4 space-y-2">
                <div className="flex justify-between items-start">
                  <div>
                    <h4 className="text-xs font-bold text-slate-800">{m.name}</h4>
                    <p className="text-[11px] text-slate-600 font-mono font-bold uppercase">{m.code}</p>
                  </div>
                  <span className={`px-2 py-0.5 rounded-lg text-[11px] font-extrabold uppercase ${m.status === 'healthy' ? 'bg-emerald-50 text-emerald-700 border border-emerald-250' :
                    m.status === 'warning' ? 'bg-amber-50 text-amber-700 border border-amber-250' : 'bg-slate-50 text-slate-500 border border-slate-200'
                    }`}>
                    {m.status}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs pt-1 border-t">
                  <div>
                    <span className="text-[11px] text-slate-600">Uptime</span>
                    <p className="font-mono font-bold text-slate-800">{m.uptime}%</p>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-600">Latency</span>
                    <p className="font-mono font-bold text-slate-800">{m.latencyMs} ms</p>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-600">Lượt khám hôm nay</span>
                    <p className="font-mono font-bold text-slate-800">{m.visitsTodayCount ?? 0}</p>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-600">Hóa đơn hôm nay</span>
                    <p className="font-mono font-bold text-slate-800">{m.invoicesTodayCount ?? 0}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── TAB: ENCRYPTED BACKUP & RESTORE ─── */}
      {subTab === 'backup' && (
        <div className="bg-white rounded-2xl border border-[#e8edf5] shadow-3xs p-6 space-y-5">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Sao lưu & Khôi phục Mã hóa (AES-256-GCM)</h3>
            <p className="text-xs text-slate-600 font-medium">
              Sao lưu toàn bộ dữ liệu vận hành của {hospital?.name || 'bệnh viện'} thành tệp mã hóa an toàn và khôi phục khi cần thiết.
            </p>
          </div>

          <div className="border border-slate-200 rounded-xl p-5 bg-slate-50/70 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-bold text-slate-800">{hospital?.name || 'Hệ thống Bệnh viện NeuroScan'}</p>
              <p className="text-[11px] font-mono text-slate-500">
                Bản sao lưu trong phiên: {backupFile || 'Chưa tạo bản sao lưu trong phiên này'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleBackup}
                disabled={backupLoading}
                className="px-3.5 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {backupLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                Tạo bản sao lưu mã hóa
              </button>
              {backupFile ? (
                <button
                  onClick={handleDownloadBackup}
                  disabled={downloadingBackup}
                  className="px-3.5 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {downloadingBackup ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  Tải tệp sao lưu
                </button>
              ) : null}
              <button
                onClick={handleRestore}
                disabled={!backupFile || restoring}
                className="px-3.5 py-2 bg-slate-800 text-white rounded-lg hover:bg-slate-900 text-xs font-bold flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {restoring ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                {restoring ? 'Đang khôi phục...' : 'Khôi phục dữ liệu'}
              </button>
            </div>
          </div>

          {/* ── Đối chiếu & Tự phục hồi hai chiều (Local AES-256-GCM ↔ Google Drive ↔ DB) ── */}
          <div className="border border-slate-200 rounded-xl p-5 bg-white space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="space-y-1">
                <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  Đối chiếu & Tự phục hồi Kho lưu trữ (Local ↔ Google Drive)
                </h4>
                <p className="text-xs text-slate-600">
                  Quét giải mã AES-256-GCM & đối chiếu SHA-256: tự tải từ Drive khi tệp cục bộ bị xóa/hỏng, tự đẩy bù lên Drive khi mất bản sao đám mây, phát cảnh báo SIEM nếu mất cả hai nơi.
                </p>
              </div>
              <button
                onClick={handleRunStorageReconcile}
                disabled={reconciling}
                className="px-3.5 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                {reconciling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                {reconciling ? 'Đang đối chiếu...' : 'Đối chiếu & Tự phục hồi ngay'}
              </button>
            </div>

            {reconcileLoading && !reconcileStatus ? (
              <p className="text-xs text-slate-600">Đang tải thống kê toàn vẹn kho tệp...</p>
            ) : reconcileStatus ? (
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <span className="text-[11px] text-slate-600 block">Tổng tệp quản lý</span>
                  <p className="font-mono font-bold text-slate-900 text-sm">{reconcileStatus.totalManaged ?? 0}</p>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
                  <span className="text-[11px] text-emerald-800 block">Toàn vẹn (SHA-256)</span>
                  <p className="font-mono font-bold text-emerald-800 text-sm">{reconcileStatus.byIntegrity?.VERIFIED ?? 0}</p>
                </div>
                <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3">
                  <span className="text-[11px] text-blue-800 block">Đã tự phục hồi</span>
                  <p className="font-mono font-bold text-blue-800 text-sm">{reconcileStatus.byIntegrity?.HEALED_FROM_DRIVE ?? 0}</p>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                  <span className="text-[11px] text-amber-800 block">Đang đẩy bù Drive</span>
                  <p className="font-mono font-bold text-amber-800 text-sm">{reconcileStatus.byIntegrity?.DRIVE_RESYNC_QUEUED ?? 0}</p>
                </div>
                <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-3">
                  <span className="text-[11px] text-rose-800 block">Mất/Hỏng cả 2 nơi</span>
                  <p className="font-mono font-bold text-rose-800 text-sm">
                    {(reconcileStatus.byIntegrity?.MISSING_BOTH ?? 0) + (reconcileStatus.byIntegrity?.CORRUPTED ?? 0)}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <span className="text-[11px] text-slate-600 block">Tệp mồ côi trên đĩa</span>
                  <p className="font-mono font-bold text-slate-900 text-sm">{reconcileStatus.lastReport?.orphanFilesCount ?? 0}</p>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* ─── TAB: AI MODELS ─── */}
      {subTab === 'ai-models' && (
        <div className="bg-white rounded-2xl border border-[#e8edf5] shadow-3xs p-6 space-y-6">
          <div className="flex justify-between items-center">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Quản lý phiên bản mô hình AI</h3>
              <p className="text-xs text-slate-600 font-medium">Theo dõi lịch sử huấn luyện Active Learning và cấu hình Rollback phiên bản</p>
            </div>
            <div className="text-right">
              <span className="text-[11px] text-slate-600 uppercase tracking-wider block font-bold">Phiên bản hiện tại</span>
              <span className="text-xs font-bold text-blue-600 font-mono bg-blue-50 px-2 py-0.5 rounded-lg">{currentAiVersion || '—'}</span>
            </div>
          </div>

          {aiLoading ? (
            <div className="flex justify-center py-8 text-xs text-slate-600 gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Đang tải dữ liệu mô hình...
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full w-max text-xs">
                <thead className="bg-[#f8fafc]">
                  <tr className="text-slate-500 uppercase tracking-wider text-[11px]">
                    <th className="text-left px-4 py-3">Tên phiên bản AI</th>
                    <th className="text-left px-4 py-3">Độ chính xác (Accuracy)</th>
                    <th className="text-left px-4 py-3">Ngày triển khai</th>
                    <th className="text-left px-4 py-3">Trạng thái</th>
                    <th className="text-center px-4 py-3">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e8edf5]">
                  {aiVersions.map((v) => (
                    <tr key={v.version} className="hover:bg-[#f8fafc]/50">
                      <td className="px-4 py-4 font-mono font-bold text-slate-800">{v.version}</td>
                      <td className="px-4 py-4 font-mono font-bold text-slate-700">{v.accuracy}%</td>
                      <td className="px-4 py-4 text-slate-500 font-mono">
                        {new Date(v.deployedAt).toLocaleDateString('vi-VN')}
                      </td>
                      <td className="px-4 py-4">
                        <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${v.version === currentAiVersion ? 'bg-emerald-50 text-emerald-700 border border-emerald-150' : 'bg-slate-50 text-slate-500'
                          }`}>
                          {v.version === currentAiVersion ? 'Đang chạy' : 'Sẵn sàng rollback'}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-center">
                        <button
                          onClick={() => handleRollback(v.version)}
                          disabled={v.version === currentAiVersion}
                          className="px-3 py-1 bg-slate-800 text-white rounded-lg hover:bg-slate-900 disabled:opacity-40 text-[11px] font-bold cursor-pointer"
                        >
                          Rollback
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ─── TAB: ANNOUNCEMENTS ─── */}
      {subTab === 'announcements' && (
        <div className="bg-white rounded-2xl border border-[#e8edf5] shadow-3xs p-6 space-y-6">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Đăng thông báo vận hành toàn bệnh viện</h3>
            <p className="text-xs text-slate-600 font-medium">Gửi thông báo bảo trì hệ thống hoặc cảnh báo kỹ thuật tới toàn bộ nhân sự bệnh viện</p>
          </div>

          <form onSubmit={handleSendAnnouncement} className="space-y-4 text-xs font-medium text-slate-700">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-[11px]">Tiêu đề thông báo</label>
                <input
                  type="text"
                  placeholder="Ví dụ: Bảo trì máy chủ AI NeuroScan lúc 23:00"
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  className="w-full border p-2.5 bg-slate-50 border-slate-200 rounded-xl"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px]">Phân loại thông báo</label>
                <select value={annType} onChange={(e) => setAnnType(e.target.value)} className="w-full border p-2.5 bg-slate-50 border-slate-200 rounded-xl">
                  <option value="info">Info (Thông tin chung)</option>
                  <option value="warning">Warning (Cảnh báo quan trọng)</option>
                  <option value="maintenance">Maintenance (Bảo trì định kỳ)</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px]">Nội dung chi tiết</label>
              <textarea
                rows={4}
                placeholder="Nhập nội dung thông báo gửi tới các khoa phòng trong bệnh viện..."
                value={annContent}
                onChange={(e) => setAnnContent(e.target.value)}
                className="w-full border p-3 bg-slate-50 border-slate-200 rounded-xl"
                required
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5 shadow-md shadow-blue-500/20"
              >
                <Send className="w-3.5 h-3.5" /> Gửi thông báo toàn viện
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

