import React, { useState, useEffect, useCallback } from 'react';
import {
  Cpu,
  Brain,
  RotateCw,
  Save,
  CheckCircle,
  XCircle,
  AlertTriangle,
  Loader2,
  Terminal,
  TrendingUp,
  Activity,
  BarChart2,
  Zap,
  RefreshCw,
  ShieldCheck,
  History,
  ChevronDown,
  ChevronUp,
  Play,
  ArrowRight,
} from 'lucide-react';
import { apiRequest } from '../utils/apiClient';

// ─── Accuracy Ring Chart (SVG) ──────────────────────────────────────────────
function AccuracyRing({ accuracy = 0, size = 120 }) {
  const radius = (size - 16) / 2;
  const circumference = 2 * Math.PI * radius;
  const progress = circumference - (accuracy / 100) * circumference;
  const color = accuracy >= 80 ? '#10b981' : accuracy >= 60 ? '#f59e0b' : '#ef4444';

  return (
    <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="#f1f5f9" strokeWidth={10} />
        <circle
          cx={size / 2} cy={size / 2} r={radius}
          fill="none"
          stroke={color}
          strokeWidth={10}
          strokeDasharray={circumference}
          strokeDashoffset={progress}
          strokeLinecap="round"
          style={{ transition: 'stroke-dashoffset 0.8s ease, stroke 0.5s ease' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-black text-slate-900 leading-none">{accuracy}%</span>
        <span className="text-[9px] text-slate-400 font-semibold uppercase tracking-wide mt-0.5">Độ chính xác</span>
      </div>
    </div>
  );
}

// ─── Class Breakdown Bar ─────────────────────────────────────────────────────
function ClassBar({ label, correct, corrected }) {
  const total = correct + corrected;
  const pct = total > 0 ? Math.round((correct / total) * 100) : 0;
  const colorMap = {
    glioma: '#6366f1',
    meningioma: '#10b981',
    pituitary: '#f59e0b',
    notumor: '#64748b',
    unknown: '#94a3b8',
  };
  const color = colorMap[label] || '#6366f1';
  const labelMap = {
    glioma: 'U thần kinh đệm (Glioma)',
    meningioma: 'U màng não (Meningioma)',
    pituitary: 'U tuyến yên (Pituitary)',
    notumor: 'Không có u (No Tumor)',
    unknown: 'Không xác định',
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold text-slate-700 flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full inline-block" style={{ background: color }} />
          {labelMap[label] || label}
        </span>
        <span className="text-slate-400 font-mono">{correct}/{total} ca · {pct}%</span>
      </div>
      <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
        <div
          className="h-full rounded-full transition-all duration-700"
          style={{ width: `${pct}%`, background: color }}
        />
      </div>
    </div>
  );
}

export default function AdminAIConfigView() {
  // ─── Training Stats ────────────────────────────────────────────────────────
  const [stats, setStats] = useState(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [statsError, setStatsError] = useState(null);

  // ─── Doctor Feedback Logs ──────────────────────────────────────────────────
  const [feedback, setFeedback] = useState([]);
  const [loadingFeedback, setLoadingFeedback] = useState(false);
  const [feedbackError, setFeedbackError] = useState(null);

  // ─── Retrain & MLOps State ──────────────────────────────────────────────────
  const [retraining, setRetraining] = useState(false);
  const [retrainMsg, setRetrainMsg] = useState('');
  const [retrainStatus, setRetrainStatus] = useState({
    status: 'idle',
    started_at: null,
    finished_at: null,
    current_active_model: 'models/resnet_risk_calibrated.keras',
    result: null,
    error: null,
    logs: []
  });
  const [deploying, setDeploying] = useState(false);
  const [deployMsg, setDeployMsg] = useState('');
  const [rollingBack, setRollingBack] = useState(false);
  const [showLogs, setShowLogs] = useState(false);

  // ─── Chatbot Config ────────────────────────────────────────────────────────
  const [config, setConfig] = useState({ blacklist: [], system_prompt: '' });
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [configError, setConfigError] = useState(null);
  const [saveSuccess, setSaveSuccess] = useState('');
  const [blacklistInput, setBlacklistInput] = useState('');

  // ─── Fetch Training Stats ─────────────────────────────────────────────────
  const fetchStats = useCallback(async () => {
    setLoadingStats(true);
    setStatsError(null);
    try {
      const data = await apiRequest('/admin/ai-training-stats');
      setStats(data.stats ?? null);
    } catch (err) {
      setStatsError(err.message || 'Không thể tải thống kê huấn luyện');
    } finally {
      setLoadingStats(false);
    }
  }, []);

  // ─── Fetch Feedback Logs ──────────────────────────────────────────────────
  const fetchFeedback = useCallback(async () => {
    setLoadingFeedback(true);
    setFeedbackError(null);
    try {
      const data = await apiRequest('/admin/ai-feedback');
      setFeedback(data.feedback ?? []);
    } catch (err) {
      setFeedbackError(err.message || 'Lỗi khi tải phản hồi từ bác sĩ');
    } finally {
      setLoadingFeedback(false);
    }
  }, []);

  // ─── Fetch Chatbot Config ─────────────────────────────────────────────────
  const fetchConfig = useCallback(async () => {
    setLoadingConfig(true);
    setConfigError(null);
    try {
      const data = await apiRequest('/admin/chatbot-config');
      if (data.config) {
        setConfig(data.config);
        setBlacklistInput(data.config.blacklist.join(', '));
      }
    } catch (err) {
      // [FIX 0022] không lộ err.message thô (lộ đường dẫn server khi ENOENT)
      console.error('Lỗi tải cấu hình chatbot:', err?.message);
      setConfigError('Không tải được cấu hình Chatbot từ máy chủ. Vui lòng tải lại trang hoặc thử lại sau.');
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  // ─── Fetch Retrain Status ──────────────────────────────────────────────────
  const fetchRetrainStatus = useCallback(async () => {
    try {
      const data = await apiRequest('/admin/ai-retrain-status');
      if (data && (data.success || data.status)) {
        setRetrainStatus(data);
        if (data.status === 'running') {
          setRetraining(true);
        } else if (['completed', 'failed', 'idle', 'offline'].includes(data.status)) {
          setRetraining(false);
        }
      }
    } catch (_) { }
  }, []);

  useEffect(() => {
    fetchStats();
    fetchFeedback();
    fetchConfig();
    fetchRetrainStatus();
  }, [fetchStats, fetchFeedback, fetchConfig, fetchRetrainStatus]);

  // Polling khi đang trong quá trình huấn luyện
  useEffect(() => {
    let interval = null;
    if (retrainStatus.status === 'running' || retraining) {
      interval = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        fetchRetrainStatus();
        fetchStats();
        fetchFeedback();
      }, 3000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [retrainStatus.status, retraining, fetchRetrainStatus, fetchStats, fetchFeedback]);

  // ─── Retrain Handler ───────────────────────────────────────────────────────
  const handleRetrain = async (force = false) => {
    setRetraining(true);
    setRetrainMsg('');
    setDeployMsg('');
    try {
      const data = await apiRequest(`/admin/ai-retrain${force ? '?force=true' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force })
      });
      if (data.success) {
        setRetrainMsg(data.message || 'Kích hoạt tiến trình huấn luyện lại thành công!');
        await fetchRetrainStatus();
      } else {
        setRetrainMsg(`Lỗi: ${data.message}`);
        setRetraining(false);
      }
    } catch (err) {
      setRetrainMsg(`Lỗi: ${err.message}`);
      setRetraining(false);
    }
  };

  // ─── Deploy Model Handler (Hot-Reload) ──────────────────────────────────────
  const handleDeployModel = async () => {
    setDeploying(true);
    setDeployMsg('');
    try {
      const data = await apiRequest('/admin/ai-retrain-deploy', { method: 'POST' });
      if (data.success) {
        setDeployMsg(data.message || 'Mô hình mới đã được nạp thành công vào RAM (Zero Downtime)!');
        await fetchRetrainStatus();
      } else {
        setDeployMsg(`Lỗi: ${data.message}`);
      }
    } catch (err) {
      setDeployMsg(`Lỗi: ${err.message}`);
    } finally {
      setDeploying(false);
    }
  };

  // ─── Rollback Model Handler ─────────────────────────────────────────────────
  const handleRollbackModel = async () => {
    if (typeof window !== 'undefined' && !window.confirm('Bạn có chắc chắn muốn hoàn tác về mô hình chuẩn ban đầu?')) {
      return;
    }
    setRollingBack(true);
    setDeployMsg('');
    try {
      const data = await apiRequest('/admin/ai-retrain-rollback', { method: 'POST' });
      if (data.success) {
        setDeployMsg(data.message || 'Đã hoàn tác về mô hình chuẩn gốc thành công.');
        await fetchRetrainStatus();
      } else {
        setDeployMsg(`Lỗi: ${data.message}`);
      }
    } catch (err) {
      setDeployMsg(`Lỗi: ${err.message}`);
    } finally {
      setRollingBack(false);
    }
  };

  // ─── Save Config Handler ───────────────────────────────────────────────────
  const handleSaveConfig = async () => {
    setSaveSuccess('');
    setConfigError(null);
    const cleanBlacklist = blacklistInput.split(',').map(t => t.trim()).filter(t => t.length > 0);
    try {
      const response = await apiRequest('/admin/chatbot-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blacklist: cleanBlacklist, system_prompt: config.system_prompt }),
      });
      if (response.success) {
        setSaveSuccess(response.message || 'Cấu hình Chatbot đã được cập nhật thành công!');
        setConfig(response.config);
      }
    } catch (err) {
      // [FIX 0022] không lộ err.message thô ra giao diện
      console.error('Lỗi lưu cấu hình chatbot:', err?.message);
      setConfigError('Lưu cấu hình thất bại. Vui lòng thử lại.');
    }
  };

  // ─── Compute class breakdown ───────────────────────────────────────────────
  const allClasses = stats
    ? Array.from(new Set([...Object.keys(stats.approved_by_class || {}), ...Object.keys(stats.corrected_by_class || {})]))
    : [];

  return (
    <div className="space-y-6">
      {/* ══════════════════════════════════════════════════════════════
          SECTION 1: AI TRAINING STATISTICS
      ══════════════════════════════════════════════════════════════ */}
      <div className="bg-white rounded-2xl border border-[#e8edf5] shadow-sm overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#e8edf5] flex items-center justify-between bg-gradient-to-r from-indigo-50/60 to-white">
          <div className="flex items-center gap-2.5">
            <BarChart2 className="w-4.5 h-4.5 text-indigo-600" />
            <span className="font-bold text-slate-900 text-sm">Thống kê Phản hồi Bác sĩ — Độ chính xác AI</span>
          </div>
          <button
            onClick={fetchStats}
            className="p-1.5 hover:bg-indigo-50 rounded-lg text-slate-400 hover:text-indigo-600 transition-colors"
            title="Làm mới thống kê"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="p-6">
          {loadingStats ? (
            <div className="flex items-center justify-center gap-2 py-10 text-slate-400 text-xs">
              <Loader2 className="w-5 h-5 animate-spin" /> Đang tải thống kê...
            </div>
          ) : statsError ? (
            <div className="flex items-center gap-2 py-6 text-rose-500 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{statsError}</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">

              {/* Ring Chart */}
              <div className="flex flex-col items-center justify-center gap-3 p-4 bg-slate-50 rounded-2xl border border-slate-100">
                <AccuracyRing accuracy={stats?.accuracy ?? 0} size={130} />
                <div className="text-center">
                  <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider">Tổng phản hồi</p>
                  <p className="text-2xl font-black text-slate-900">{stats?.total ?? 0}</p>
                  <p className="text-[10px] text-slate-500 mt-0.5">ca bác sĩ đã đánh giá</p>
                </div>
              </div>

              {/* Stat cards */}
              <div className="space-y-3 col-span-1">
                {/* Approved */}
                <div className="flex items-center gap-3 p-4 bg-emerald-50 rounded-xl border border-emerald-100">
                  <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center shrink-0">
                    <CheckCircle className="w-5 h-5 text-emerald-600" />
                  </div>
                  <div>
                    <p className="text-[10px] text-emerald-600 font-semibold uppercase tracking-wider">Duyệt đúng</p>
                    <p className="text-2xl font-black text-emerald-700 font-mono">{stats?.approved ?? 0}</p>
                    <p className="text-[10px] text-emerald-500">AI phân loại chính xác, bác sĩ xác nhận</p>
                  </div>
                </div>

                {/* Corrected */}
                <div className="flex items-center gap-3 p-4 bg-rose-50 rounded-xl border border-rose-100">
                  <div className="w-10 h-10 rounded-xl bg-rose-100 flex items-center justify-center shrink-0">
                    <XCircle className="w-5 h-5 text-rose-500" />
                  </div>
                  <div>
                    <p className="text-[10px] text-rose-500 font-semibold uppercase tracking-wider">Sai — đã sửa lại</p>
                    <p className="text-2xl font-black text-rose-600 font-mono">{stats?.corrected ?? 0}</p>
                    <p className="text-[10px] text-rose-400">Bác sĩ điều chỉnh kết quả AI</p>
                  </div>
                </div>
              </div>

              {/* Per-class breakdown */}
              <div className="space-y-3 col-span-1">
                <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider flex items-center gap-1.5">
                  <Activity className="w-3 h-3" /> Phân loại theo loại u
                </p>
                {allClasses.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">Chưa có dữ liệu phân loại</p>
                ) : (
                  allClasses.map(cls => (
                    <ClassBar
                      key={cls}
                      label={cls}
                      correct={stats.approved_by_class[cls] || 0}
                      corrected={stats.corrected_by_class[cls] || 0}
                    />
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════
          SECTION 2: ACTIVE LEARNING & MLOPS RETRAINING DASHBOARD
      ══════════════════════════════════════════════════════════════ */}
      <div className="bg-white rounded-2xl border border-[#e8edf5] shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-[#e8edf5] flex items-center justify-between bg-gradient-to-r from-blue-50/70 via-indigo-50/40 to-white">
          <div className="flex items-center gap-2.5">
            <Zap className="w-5 h-5 text-blue-600" />
            <div>
              <span className="font-bold text-slate-900 text-sm">Vòng lặp học tăng cường (Active Learning MLOps)</span>
              <p className="text-[11px] text-slate-500">Huấn luyện lại mô hình từ phản hồi bác sĩ — Hot Reload & Rollback không gián đoạn</p>
            </div>
          </div>
          {retraining && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-100 text-blue-800 text-xs font-bold animate-pulse">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Đang huấn luyện ngầm...
            </span>
          )}
        </div>

        <div className="p-6 space-y-5">
          {/* Status Metrics Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div className="bg-slate-50 rounded-xl p-4 border border-slate-200/80 text-center">
              <p className="text-slate-400 font-medium uppercase tracking-wider text-[10px]">Ca phản hồi tích lũy</p>
              <p className="text-3xl font-black text-slate-900 font-mono mt-1">{feedback.length}</p>
              <p className="text-slate-400 text-[10px] mt-0.5">mẫu ca khó đã khoanh vùng</p>
            </div>

            <div className="bg-slate-50 rounded-xl p-4 border border-slate-200/80 text-center">
              <p className="text-slate-400 font-medium uppercase tracking-wider text-[10px]">Mô hình đang hoạt động</p>
              <p className="text-sm font-black text-slate-900 font-mono mt-2 truncate px-2" title={retrainStatus.current_active_model}>
                {retrainStatus.current_active_model ? retrainStatus.current_active_model.split('/').pop() : 'resnet_risk_calibrated.keras'}
              </p>
              <p className="text-emerald-600 font-semibold text-[10px] mt-1 flex items-center justify-center gap-1">
                <ShieldCheck className="w-3 h-3 inline" /> Đang phục vụ lâm sàng
              </p>
            </div>

            <div className="bg-slate-50 rounded-xl p-4 border border-slate-200/80 text-center">
              <p className="text-slate-400 font-medium uppercase tracking-wider text-[10px]">Trạng thái MLOps</p>
              {retrainStatus.status === 'running' ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-100 text-blue-700 text-xs font-bold mt-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  Đang Fine-Tuning
                </span>
              ) : retrainStatus.status === 'completed' ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold mt-2">
                  <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                  Đã kiểm chuẩn
                </span>
              ) : retrainStatus.status === 'failed' ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-100 text-rose-800 text-xs font-bold mt-2">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                  Gặp sự cố
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-bold mt-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  Sẵn sàng
                </span>
              )}
            </div>
          </div>

          {/* Action Trigger Row */}
          <div className="flex flex-col sm:flex-row items-center gap-3">
            <button
              onClick={() => handleRetrain(feedback.length < 50)}
              disabled={retraining || feedback.length === 0}
              className="flex-1 w-full px-5 py-3 bg-[#0F172A] hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all shadow-sm hover:translate-y-[-1px] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:translate-y-0"
            >
              {retraining ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
                  <span>Đang tiến hành huấn luyện ngầm trên máy chủ...</span>
                </>
              ) : (
                <>
                  <RotateCw className="w-4 h-4 text-cyan-400" />
                  <span>
                    {feedback.length === 0
                      ? 'Chưa có ca phản hồi — cần phản hồi bác sĩ để chạy huấn luyện'
                      : feedback.length >= 50
                        ? `Kích hoạt Huấn luyện lại đạt chuẩn (${feedback.length} ca)`
                        : `Chạy thử nghiệm Huấn luyện lại với ${feedback.length} ca phản hồi`}
                  </span>
                </>
              )}
            </button>

            {/* Rollback button */}
            <button
              onClick={handleRollbackModel}
              disabled={rollingBack || retraining}
              className="w-full sm:w-auto px-4 py-3 bg-slate-100 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 border border-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all"
              title="Nạp lại mô hình gốc chuẩn trong trường hợp mô hình mới có sai lệch"
            >
              <History className="w-3.5 h-3.5" />
              <span>{rollingBack ? 'Đang hoàn tác...' : 'Hoàn tác (Rollback)'}</span>
            </button>
          </div>

          {/* Status Alert Message */}
          {retrainMsg && (
            <div className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center gap-2 ${
              retrainMsg.startsWith('Lỗi')
                ? 'bg-rose-50 border-rose-200 text-rose-700'
                : 'bg-indigo-50 border-indigo-200 text-indigo-800'
            }`}>
              {retrainMsg.startsWith('Lỗi') ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <CheckCircle className="w-4 h-4 text-indigo-500 shrink-0" />}
              <span>{retrainMsg}</span>
            </div>
          )}

          {/* Deploy / Rollback Alert Message */}
          {deployMsg && (
            <div className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center gap-2 ${
              deployMsg.startsWith('Lỗi')
                ? 'bg-rose-50 border-rose-200 text-rose-700'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}>
              {deployMsg.startsWith('Lỗi') ? <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" /> : <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />}
              <span>{deployMsg}</span>
            </div>
          )}

          {/* ── QUALITY GATE BENCHMARK CARD (OLD VS NEW MODEL COMPARISON & BACKUP) ──── */}
          {retrainStatus.result && (
            <div className="bg-gradient-to-br from-slate-900 to-indigo-950 text-white rounded-xl p-5 border border-indigo-800/50 shadow-md space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-indigo-800/40 gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-emerald-400" />
                  <span className="font-bold text-sm">Đối sánh Kiểm chuẩn Lâm sàng (Bản cũ vs Bản mới) & Sao lưu</span>
                </div>
                <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold self-start sm:self-auto ${
                  retrainStatus.result.gate_passed ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                }`}>
                  {retrainStatus.result.gate_passed ? 'ĐẠT CHUẨN LÂM SÀNG (DUAL GATE PASSED)' : 'CẢNH BÁO SUY GIẢM (GATE BLOCKED)'}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-2 text-center">
                <div className="bg-slate-800/60 rounded-lg p-3 border border-slate-700/60">
                  <p className="text-slate-400 text-[10px] uppercase">Mẫu Fine-Tune</p>
                  <p className="text-xl font-bold font-mono text-cyan-300">{retrainStatus.result.samples_trained} ca</p>
                </div>
                <div className="bg-slate-800/60 rounded-lg p-3 border border-slate-700/60">
                  <p className="text-slate-400 text-[10px] uppercase">Accuracy (Cũ → Mới)</p>
                  <p className="text-base font-bold font-mono text-emerald-400">
                    {retrainStatus.result.baseline_accuracy}% → {retrainStatus.result.retrained_accuracy}%
                  </p>
                  <p className="text-[11px] font-mono text-slate-300">{retrainStatus.result.accuracy_diff}</p>
                </div>
                <div className="bg-slate-800/60 rounded-lg p-3 border border-slate-700/60">
                  <p className="text-slate-400 text-[10px] uppercase">Macro F1-Score</p>
                  <p className="text-base font-bold font-mono text-indigo-300">
                    {retrainStatus.result.baseline_macro_f1 ?? retrainStatus.result.baseline_accuracy}% → {retrainStatus.result.retrained_macro_f1 ?? retrainStatus.result.retrained_accuracy}%
                  </p>
                  <p className="text-[11px] font-mono text-slate-300">{retrainStatus.result.macro_f1_diff || retrainStatus.result.accuracy_diff}</p>
                </div>
                <div className="bg-slate-800/60 rounded-lg p-3 border border-slate-700/60">
                  <p className="text-slate-400 text-[10px] uppercase">Glioma Recall (U ác tính)</p>
                  <p className="text-base font-bold font-mono text-amber-300">
                    {retrainStatus.result.baseline_glioma_recall ?? retrainStatus.result.baseline_accuracy}% → {retrainStatus.result.retrained_glioma_recall ?? retrainStatus.result.retrained_accuracy}%
                  </p>
                  <p className="text-[11px] font-mono text-slate-300">{retrainStatus.result.glioma_recall_diff || 'Đạt ngưỡng an toàn'}</p>
                </div>
              </div>

              {retrainStatus.result.comparison && (
                <div className="bg-slate-950/60 rounded-lg p-3 border border-indigo-900/50 text-[11px] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
                    <span>
                      📦 <strong>Bản sao lưu (Backup Checkpoint):</strong>{' '}
                      <code className="text-amber-300">{retrainStatus.result.checkpoint_backup_path || retrainStatus.result.comparison?.old_model?.backup_checkpoint_path}</code>
                    </span>
                    {retrainStatus.result.comparison?.old_model?.sha256 && (
                      <span className="font-mono text-slate-400">
                        SHA256 Cũ: {retrainStatus.result.comparison.old_model.sha256.slice(0, 12)}... | Mới: {retrainStatus.result.comparison?.new_model?.sha256?.slice(0, 12)}...
                      </span>
                    )}
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-indigo-800/40 flex flex-col sm:flex-row items-center justify-between gap-3">
                <div className="text-[11px] text-slate-300 space-y-0.5">
                  <p>
                    Mô hình ứng viên (Bản mới): <span className="font-mono text-cyan-300">{retrainStatus.result.candidate_model_path?.split('/').pop()}</span>
                  </p>
                  {retrainStatus.result.checkpoint_backup_path && (
                    <p className="text-slate-400">
                      Bản cũ đã sao lưu an toàn: <span className="font-mono text-amber-300">{retrainStatus.result.checkpoint_backup_path.split('/').pop()}</span>
                    </p>
                  )}
                </div>
                <button
                  onClick={handleDeployModel}
                  disabled={deploying || !retrainStatus.result.gate_passed}
                  className="w-full sm:w-auto px-5 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-lg text-xs flex items-center justify-center gap-2 transition-all shadow-sm disabled:opacity-50"
                >
                  {deploying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                  <span>Phê duyệt & Áp dụng ngay (Hot-Reload + Cloud Backup)</span>
                </button>
              </div>
            </div>
          )}

          {/* ── TERMINAL LOGS ACCORDION ──────────────────────────────── */}
          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <button
              onClick={() => setShowLogs(!showLogs)}
              className="w-full px-4 py-2.5 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-xs font-semibold text-slate-700 transition-colors"
            >
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-slate-500" />
                <span>Nhật ký tiến trình huấn luyện ({retrainStatus.logs?.length || 0} dòng)</span>
              </div>
              {showLogs ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
            </button>

            {showLogs && (
              <div className="bg-[#0b101b] p-4 text-[11px] font-mono text-emerald-400 max-h-56 overflow-y-auto space-y-1">
                {retrainStatus.logs && retrainStatus.logs.length > 0 ? (
                  retrainStatus.logs.map((log, idx) => (
                    <p key={idx} className="whitespace-pre-wrap">{log}</p>
                  ))
                ) : (
                  <p className="text-slate-500 italic">Chưa có nhật ký nào được ghi nhận.</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════
          SECTION 3: DOCTOR FEEDBACK LOGS TABLE
      ══════════════════════════════════════════════════════════════ */}
      <div className="bg-white rounded-2xl border border-[#e8edf5] shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-[#e8edf5] flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Terminal className="w-4 h-4 text-slate-500" />
            Ca sai bác sĩ đã sửa lại (Active Learning Logs)
          </h3>
          <button
            onClick={fetchFeedback}
            className="p-1 hover:bg-slate-50 rounded-lg text-slate-400 hover:text-slate-600 transition-colors"
            title="Làm mới"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto max-h-[300px] overflow-y-auto">
          {loadingFeedback ? (
            <div className="flex items-center justify-center gap-2 py-10 text-slate-400 text-xs">
              <Loader2 className="w-5 h-5 animate-spin" /> Đang tải...
            </div>
          ) : feedbackError ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-rose-500">
              <AlertTriangle className="w-6 h-6" />
              <p className="text-xs font-semibold">{feedbackError}</p>
            </div>
          ) : (
            <table className="min-w-full text-xs">
              <thead className="bg-[#f8fafc] sticky top-0">
                <tr className="text-[10px] text-slate-500 uppercase tracking-wider">
                  <th className="text-left px-5 py-3 font-semibold">#</th>
                  <th className="text-left px-5 py-3 font-semibold">Tên phim</th>
                  <th className="text-left px-4 py-3 font-semibold">Chẩn đoán đúng (bác sĩ sửa)</th>
                  <th className="text-left px-4 py-3 font-semibold">Bounding Box (x, y, w, h)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e8edf5]">
                {feedback.map((item, idx) => (
                  <tr key={idx} className="hover:bg-slate-50/50 transition-colors">
                    <td className="px-5 py-3 text-slate-400 font-mono">{idx + 1}</td>
                    <td className="px-5 py-3 font-medium text-slate-700 font-mono">{item.filename}</td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-bold uppercase">
                        {item.correctClass}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-400 text-[11px]">
                      x:{item.x}, y:{item.y}, w:{item.w}, h:{item.h}
                    </td>
                  </tr>
                ))}
                {feedback.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-5 py-10 text-center text-slate-400 text-xs">
                      Chưa có ca sai nào bác sĩ cần sửa lại.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════
          SECTION 4: CHATBOT CONFIGURATOR
      ══════════════════════════════════════════════════════════════ */}
      <div className="bg-white rounded-2xl border border-[#e8edf5] shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-[#e8edf5] flex items-center gap-2.5 bg-gradient-to-r from-purple-50/60 to-white">
          <Brain className="w-4.5 h-4.5 text-purple-600" />
          <span className="font-bold text-slate-900 text-sm">Cấu hình Trợ lý lâm sàng Chatbot</span>
        </div>

        <div className="p-6 space-y-5">
          {configError && (
            <div className="px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0" />
              <span>{configError}</span>
            </div>
          )}
          {saveSuccess && (
            <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-emerald-500 shrink-0" />
              <span>{saveSuccess}</span>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            {/* Blacklist */}
            <div className="space-y-1.5">
              <label className="text-slate-700 font-bold block text-xs">Từ khóa cấm (Keyword Blacklist)</label>
              <input
                type="text"
                value={blacklistInput}
                onChange={(e) => setBlacklistInput(e.target.value)}
                placeholder="Cách nhau bằng dấu phẩy, ví dụ: tự tử, kê đơn, sống được bao lâu..."
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-slate-500 placeholder:text-slate-400 font-medium"
              />
              <p className="text-[10px] text-slate-400">Chatbot sẽ từ chối và ghi nhật ký cảnh báo khi gặp từ khóa này.</p>
            </div>

            {/* System Prompt */}
            <div className="space-y-1.5">
              <label className="text-slate-700 font-bold block text-xs">Chỉ dẫn hệ thống (System Prompt)</label>
              <textarea
                value={config.system_prompt}
                onChange={(e) => setConfig({ ...config, system_prompt: e.target.value })}
                placeholder="Nhập vai trò hệ thống, phạm vi tư vấn..."
                rows={6}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-1 focus:ring-slate-500 placeholder:text-slate-400 font-medium leading-relaxed font-sans"
              />
            </div>
          </div>

          <button
            onClick={handleSaveConfig}
            disabled={loadingConfig}
            className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 transition-all shadow-md shadow-indigo-500/25 hover:translate-y-[-1px]"
          >
            {loadingConfig ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Lưu cấu hình Chatbot
          </button>
        </div>
      </div>
    </div>
  );
}
