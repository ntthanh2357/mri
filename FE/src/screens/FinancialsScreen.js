import React, { useState, useEffect } from 'react';
import { isFeatureEnabled } from '../constants/featureScope';
import Colors from '../constants/colors';
import {
  StyleSheet,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Alert,
  useWindowDimensions,
  TextInput,
  ActivityIndicator,
  Modal,
  Platform,
  FlatList,
  Share,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import ResponsiveLayout from '../components/ResponsiveLayout';
import { get, post, put } from '../services/api.service';
import { request } from '../api/client';
import { useRefreshOnFocus } from '../utils/dataInvalidation';
import styles from './FinancialsScreen.styles';
import PageHeader, { HeaderAction } from '../components/layout/PageHeader';
import { StaffBanner, RECEPTION_IMAGES, BannerStats, PillTabs } from '../components/reception/ReceptionUI';
import PageContainer from '../components/layout/PageContainer';
import PageTabs from '../components/layout/PageTabs';
import Config from '../constants/config';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DollarSign,
  CreditCard,
  TrendingUp,
  TrendingDown,
  BarChart2,
  Download,
  Plus,
  RefreshCw,
  X,
  Save,
  ArrowRight,
  Pill,
  FileText,
  Calculator,
  Undo2,
  Info,
} from 'lucide-react';

const DRUG_SUGGESTIONS = [
  { name: 'Keppra', unit: 'Viên' },
  { name: 'Depakine', unit: 'Viên' },
  { name: 'Tegretol', unit: 'Viên' },
  { name: 'Phenobarbital', unit: 'Viên' },
  { name: 'Diazepam', unit: 'Viên' },
  { name: 'Dexamethasone', unit: 'Viên' },
  { name: 'Donepezil', unit: 'Viên' },
];

const FinancialsScreen = ({ navigation }) => {
  const { width } = useWindowDimensions();
  const isDesktop = width > 768;

  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'invoices' | 'revenue' | 'drugs'
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // True khi BE trả 403/404 vì tài khoản chưa gán bệnh viện (vd: system admin) —
  // hiển thị banner giải thích thay vì KPI toàn 0 gây hiểu nhầm.
  const [noHospitalScope, setNoHospitalScope] = useState(false);

  // Hóa đơn & Hoàn tiền (UC-PHA-06)
  const [invoices, setInvoices] = useState([]);
  const [refundTarget, setRefundTarget] = useState(null);
  const [refundReason, setRefundReason] = useState('');
  const [refunding, setRefunding] = useState(false);

  // Statistics & Transactions
  const [stats, setStats] = useState({
    monthlyRevenue: 0,
    transactionCount: 0,
    averageTransaction: 0,
    refunds: 0,
  });
  const [recentTransactions, setRecentTransactions] = useState([]);
  const [revenueDistribution, setRevenueDistribution] = useState({
    exam: 0,
    mri: 0,
    ai: 0,
    drug: 0,
    other: 0,
  });

  // Reports lists
  const [revenueReports, setRevenueReports] = useState([]);
  const [drugReports, setDrugReports] = useState([]);

  // Selected details modal
  const [selectedReport, setSelectedReport] = useState(null);
  const [detailsModalVisible, setDetailsModalVisible] = useState(false);

  // BHYT Export State (Module R.3 XML 4210)
  const [bhytMonth, setBhytMonth] = useState(String(new Date().getMonth() + 1));
  const [bhytYear, setBhytYear] = useState(String(new Date().getFullYear()));
  const [exportingBhyt, setExportingBhyt] = useState(false);
  const [bhytExportModal, setBhytExportModal] = useState(false);
  const [bhytExportData, setBhytExportData] = useState(null);

  const handleExportBhytXml = async () => {
    const month = parseInt(String(bhytMonth || '').trim(), 10);
    const year = parseInt(String(bhytYear || '').trim(), 10);
    if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(year) || year < 2020 || year > 2100) {
      Alert.alert('Kỳ xuất không hợp lệ', 'Vui lòng nhập tháng từ 1–12 và năm từ 2020–2100.');
      return;
    }
    setExportingBhyt(true);
    try {
      const res = await post('/api/v1/bhyt/export-claims', { month, year });
      if (res && res.success) {
        setBhytExportData(res.data);
        setBhytExportModal(true);
      } else {
        Alert.alert('Lỗi', res.message || 'Không thể xuất file BHYT XML.');
      }
    } catch (err) {
      console.error('Export BHYT error:', err);
      // Lỗi thật phải báo lỗi thật — trước đây catch lại hiển thị thông báo
      // "thành công" khiến user tưởng đã xuất được file (BE trả 400 vẫn báo OK).
      Alert.alert('Lỗi xuất BHYT', err?.message || 'Không thể xuất file giám định BHYT XML 4210. Vui lòng thử lại sau.');
    } finally {
      setExportingBhyt(false);
    }
  };
  const [detailsType, setDetailsType] = useState('revenue'); // 'revenue' | 'drug'

  // New Revenue Report Form State
  const [showRevenueForm, setShowRevenueForm] = useState(false);
  const [revMonth, setRevMonth] = useState(String(new Date().getMonth() + 1));
  const [revYear, setRevYear] = useState(String(new Date().getFullYear()));
  const [dailyRecords, setDailyRecords] = useState(
    Array.from({ length: 31 }, (_, i) => ({
      day: i + 1,
      patientCount: '0',
      revenue: '0',
      percentage: 0,
    }))
  );
  const [totalRevenue, setTotalRevenue] = useState(0);

  // New Drug Report Form State
  const [showDrugForm, setShowDrugForm] = useState(false);
  const [drugMonth, setDrugMonth] = useState(String(new Date().getMonth() + 1));
  const [drugYear, setDrugYear] = useState(String(new Date().getFullYear()));
  const [drugItems, setDrugItems] = useState([]);

  // Pricing & Limits Form State
  const [examFee, setExamFee] = useState('150000');
  const [mriFee, setMriFee] = useState('1500000');
  const [aiFee, setAiFee] = useState('200000');
  const [maxPatients, setMaxPatients] = useState('50');
  const [updatingPricing, setUpdatingPricing] = useState(false);

  useEffect(() => {
    fetchFinancialData();
    fetchPricing();
  }, []);

  useEffect(() => {
    if (activeTab === 'revenue') {
      fetchRevenueReports();
    } else if (activeTab === 'drugs') {
      fetchDrugReports();
    } else if (activeTab === 'invoices') {
      fetchFinancialData();
    }
  }, [activeTab]);

  const escapeXml = (val) =>
    String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');

  const handleExportRevenueCSV = async () => {
    try {
      setLoading(true);
      const csvText = await request(`/admin/reports/revenue-export?month=${revMonth}&year=${revYear}`, { rawText: true });

      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        const objectUrl = URL.createObjectURL(blob);
        link.href = objectUrl;
        link.setAttribute('download', `Bao_cao_doanh_thu_${revYear}_${revMonth}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        Alert.alert('Thành công', 'Đã tải xuống báo cáo kiểm toán CSV.');
      } else {
        await Share.share({
          title: `Bao_cao_doanh_thu_${revYear}_${revMonth}.csv`,
          message: String(csvText || ''),
        });
      }
    } catch (err) {
      console.error(err);
      Alert.alert('Lỗi', 'Không thể xuất báo cáo kiểm toán CSV.');
    } finally {
      setLoading(false);
    }
  };

  const fetchFinancialData = async () => {
    setLoading(true);
    try {
      // Fetch unpaid or paid invoices from the hospital to compute statistics
      const res = await get('/api/v1/invoices');
      if (res && res.invoices) {
        const invoices = res.invoices;
        const now = new Date();
        const curMonth = now.getMonth();
        const curYear = now.getFullYear();
        const paid = invoices.filter(inv =>
          inv.status === 'đã thanh toán' ||
          (inv.status === 'thanh toán một phần' && (Number(inv.paidAmount) || 0) > 0)
        );
        const paidThisMonth = paid.filter(inv => {
          const d = new Date(inv.paidAt || inv.updatedAt || inv.createdAt);
          return !Number.isNaN(d.getTime()) && d.getMonth() === curMonth && d.getFullYear() === curYear;
        });
        const refunded = invoices.filter(inv => {
          const isRef = inv.status === 'hoàn trả' || (Number(inv.refundAmount) || 0) > 0;
          if (!isRef) return false;
          const d = new Date(inv.refundedAt || inv.updatedAt || inv.createdAt);
          return !Number.isNaN(d.getTime()) && d.getMonth() === curMonth && d.getFullYear() === curYear;
        });
        const totalPaid = paidThisMonth.reduce((sum, inv) => {
          const collected = inv.status === 'thanh toán một phần'
            ? Math.min(Number(inv.paidAmount) || 0, Number(inv.totalAmount) || 0)
            : (Number(inv.totalAmount) || 0);
          return sum + Math.max(0, collected - (Number(inv.refundAmount) || 0));
        }, 0);
        const totalRefunded = refunded.reduce((sum, inv) => sum + (Number(inv.refundAmount) || (inv.status === 'hoàn trả' ? Number(inv.totalAmount) || 0 : 0)), 0);

        setStats({
          monthlyRevenue: totalPaid,
          transactionCount: paidThisMonth.length,
          averageTransaction: paidThisMonth.length > 0 ? Math.round(totalPaid / paidThisMonth.length) : 0,
          refunds: totalRefunded,
        });

        // Tính toán phân bổ nguồn thu cùng kỳ tháng hiện tại (bỏ qua dòng đã hoàn tiền và hóa đơn chưa thanh toán đủ)
        let exam = 0;
        let mri = 0;
        let ai = 0;
        let drug = 0;
        let other = 0;

        paidThisMonth.forEach(inv => {
          if (inv.status !== 'đã thanh toán') return;
          if (inv.items && Array.isArray(inv.items)) {
            inv.items.forEach(item => {
              if (item?.isRefunded) return;
              if (item.type === 'exam') exam += item.amount;
              else if (item.type === 'mri') mri += item.amount;
              else if (item.type === 'ai') ai += item.amount;
              else if (item.type === 'drug') drug += item.amount;
              else other += item.amount;
            });
          }
        });

        setRevenueDistribution({ exam, mri, ai, drug, other });

        const STATUS_META = {
          'đã thanh toán': { key: 'success', label: 'ĐÃ THANH TOÁN' },
          'thanh toán một phần': { key: 'partial', label: 'THU MỘT PHẦN' },
          'đang xử lý': { key: 'processing', label: 'ĐANG XỬ LÝ' },
          'hoàn trả': { key: 'refunded', label: 'HOÀN TRẢ' },
          'hủy': { key: 'cancelled', label: 'ĐÃ HỦY' },
          'chờ thanh toán': { key: 'pending', label: 'CHỜ THANH TOÁN' },
        };

        // Format recent transactions
        const txs = invoices.slice(0, 10).map(inv => {
          const formattedDate = new Date(inv.updatedAt || inv.createdAt);
          const dateStr = `${formattedDate.getDate()}/${formattedDate.getMonth() + 1}/${formattedDate.getFullYear()}`;
          const meta = STATUS_META[inv.status] || STATUS_META['chờ thanh toán'];
          return {
            id: inv._id.toString().substring(18).toUpperCase(),
            patientName: inv.patientId?.profile?.name || 'Bệnh nhân',
            amount: inv.totalAmount,
            status: meta.key,
            statusLabel: meta.label,
            date: dateStr,
          };
        });
        setRecentTransactions(txs);
        setInvoices(invoices);
      }
    } catch (err) {
      console.error('Error fetching financial data:', err);
      const msg = (err && (err.message || err.errorMessage)) || '';
      if ((err && (err.status === 403 || err.status === 404)) && /bệnh viện|quản trị nền tảng/i.test(msg)) {
        setNoHospitalScope(true);
      }
    } finally {
      setLoading(false);
    }
  };

  useRefreshOnFocus(navigation, fetchFinancialData, { domains: ['billing', 'visits'] });

  const fetchPricing = async () => {
    try {
      const res = await get('/api/v1/hospital/me');
      const h = res.hospital || res.data?.hospital;
      if (h && h.pricing) {
        setExamFee(String(h.pricing.examFee ?? 150000));
        setMriFee(String(h.pricing.mriFee ?? 1500000));
        setAiFee(String(h.pricing.aiFee ?? 200000));
        setMaxPatients(String(h.pricing.maxPatients ?? 50));
      }
    } catch (err) {
      console.error('Error fetching hospital pricing:', err);
      const msg = (err && (err.message || err.errorMessage)) || '';
      if ((err && (err.status === 403 || err.status === 404)) && /bệnh viện|quản trị nền tảng/i.test(msg)) {
        setNoHospitalScope(true);
      }
    }
  };

  const handleUpdatePricing = async () => {
    const rawExam = String(examFee ?? '').trim();
    const rawMri = String(mriFee ?? '').trim();
    const rawAi = String(aiFee ?? '').trim();
    const rawMax = String(maxPatients ?? '').trim();

    if (!rawExam || !rawMri || !rawAi || !rawMax) {
      Alert.alert('Dữ liệu không hợp lệ', 'Vui lòng nhập đầy đủ phí khám, phí MRI, phí AI và số bệnh nhân tối đa.');
      return;
    }

    const parsedExam = Number(rawExam);
    const parsedMri = Number(rawMri);
    const parsedAi = Number(rawAi);
    const parsedMax = Number(rawMax);

    if (!Number.isFinite(parsedExam) || parsedExam <= 0) {
      Alert.alert('Dữ liệu không hợp lệ', 'Phí khám chuyên khoa phải là số dương lớn hơn 0.');
      return;
    }
    if (!Number.isFinite(parsedMri) || parsedMri <= 0) {
      Alert.alert('Dữ liệu không hợp lệ', 'Phí chụp MRI phải là số dương lớn hơn 0.');
      return;
    }
    if (!Number.isFinite(parsedAi) || parsedAi < 0) {
      Alert.alert('Dữ liệu không hợp lệ', 'Phí phân tích AI phải là số không âm.');
      return;
    }
    if (!Number.isFinite(parsedMax) || !Number.isInteger(parsedMax) || parsedMax < 1) {
      Alert.alert('Dữ liệu không hợp lệ', 'Số bệnh nhân tối đa/ngày phải là số nguyên lớn hơn hoặc bằng 1.');
      return;
    }

    setUpdatingPricing(true);
    try {
      const response = await put('/admin/hospital-pricing', {
        examFee: parsedExam,
        mriFee: parsedMri,
        aiFee: parsedAi,
        maxPatients: parsedMax
      });

      if (response && response.success) {
        Alert.alert('Thành công', 'Cập nhật bảng giá dịch vụ bệnh viện thành công!');
      } else {
        Alert.alert('Lỗi', response.message || 'Không thể cập nhật cấu hình.');
      }
    } catch (err) {
      console.error('Error updating hospital pricing:', err);
      Alert.alert('Lỗi', err?.message || 'Không thể kết nối đến máy chủ.');
    } finally {
      setUpdatingPricing(false);
    }
  };

  const fetchRevenueReports = async () => {
    setLoading(true);
    try {
      const res = await get('/admin/reports/revenue');
      if (res && res.success) {
        setRevenueReports(res.reports || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const fetchDrugReports = async () => {
    setLoading(true);
    try {
      const res = await get('/admin/reports/drugs');
      if (res && res.success) {
        setDrugReports(res.reports || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  // Helper to calculate percentages for revenue report
  const calculatePercentages = () => {
    let sum = 0;
    const updated = dailyRecords.map(rec => {
      const revVal = Number(rec.revenue) || 0;
      sum += revVal;
      return { ...rec, revenue: String(revVal), patientCount: String(Number(rec.patientCount) || 0) };
    });

    const finalRecords = updated.map(rec => {
      const revVal = Number(rec.revenue) || 0;
      const percentage = sum > 0 ? Number(((revVal / sum) * 100).toFixed(2)) : 0;
      return { ...rec, percentage };
    });

    setDailyRecords(finalRecords);
    setTotalRevenue(sum);
    Alert.alert('Thành công', `Đã tính toán xong tỷ lệ. Tổng doanh thu: ${sum.toLocaleString('vi-VN')}đ`);
  };

  const handleCreateRevenueReport = async () => {
    if (!revMonth || !revYear) {
      Alert.alert('Lỗi', 'Vui lòng nhập tháng và năm.');
      return;
    }

    setSubmitting(true);
    try {
      // Calculate total amount
      const total = dailyRecords.reduce((sum, rec) => sum + (Number(rec.revenue) || 0), 0);

      const payload = {
        month: Number(revMonth),
        year: Number(revYear),
        totalAmount: total,
        dailyRecords: dailyRecords.map(rec => ({
          day: rec.day,
          patientCount: Number(rec.patientCount) || 0,
          revenue: Number(rec.revenue) || 0,
          percentage: rec.percentage
        }))
      };

      const res = await post('/admin/reports/revenue', payload);
      if (res && res.success) {
        Alert.alert('Thành công', 'Đã lưu báo cáo doanh thu thành công!');
        setShowRevenueForm(false);
        fetchRevenueReports();
        fetchFinancialData();
      } else {
        Alert.alert('Lỗi', res.message || 'Không thể lưu báo cáo.');
      }
    } catch (err) {
      Alert.alert('Lỗi kết nối', err.message || 'Không thể kết nối máy chủ.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateDrugReport = async () => {
    if (!drugMonth || !drugYear) {
      Alert.alert('Lỗi', 'Vui lòng nhập tháng và năm.');
      return;
    }

    if (drugItems.length === 0) {
      Alert.alert('Lỗi', 'Cần thêm ít nhất một thuốc vào báo cáo.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        month: Number(drugMonth),
        year: Number(drugYear),
        items: drugItems.map(item => ({
          drugName: item.drugName,
          unit: item.unit,
          quantity: Number(item.quantity) || 0,
          usedCount: Number(item.usedCount) || 0
        }))
      };

      const res = await post('/admin/reports/drugs', payload);
      if (res && res.success) {
        Alert.alert('Thành công', 'Đã lưu báo cáo sử dụng thuốc thành công!');
        setShowDrugForm(false);
        fetchDrugReports();
      } else {
        Alert.alert('Lỗi', res.message || 'Không thể lưu báo cáo.');
      }
    } catch (err) {
      Alert.alert('Lỗi kết nối', err.message || 'Không thể kết nối máy chủ.');
    } finally {
      setSubmitting(false);
    }
  };

  const addDrugRow = () => {
    setDrugItems([...drugItems, { drugName: 'Keppra', unit: 'Viên', quantity: '0', usedCount: '0' }]);
  };

  const removeDrugRow = (index) => {
    const updated = drugItems.filter((_, idx) => idx !== index);
    setDrugItems(updated);
  };

  const updateDrugItem = (index, key, val) => {
    const updated = [...drugItems];
    updated[index][key] = val;

    // Auto-fill unit if drug is chosen from default suggestions
    if (key === 'drugName') {
      const matched = DRUG_SUGGESTIONS.find(d => d.name.toLowerCase() === val.toLowerCase());
      if (matched) {
        updated[index]['unit'] = matched.unit;
      }
    }
    setDrugItems(updated);
  };

  const viewReportDetails = (report, type) => {
    setSelectedReport(report);
    setDetailsType(type);
    setDetailsModalVisible(true);
  };

  // ── UC-PHA-06: Hoàn tiền hóa đơn thuốc — hoàn vị kho theo đúng phân nhánh ──
  const canRefund = currentUserRole => currentUserRole === 'hospital_admin';

  const handleRefundInvoice = async () => {
    if (!refundReason.trim()) {
      Alert.alert('Thiếu thông tin', 'Vui lòng nhập lý do hoàn tiền để lưu vết kiểm toán (TT 13/2025).');
      return;
    }
    setRefunding(true);
    try {
      const res = await post(`/api/v1/invoices/${refundTarget._id}/refund/request`, {
        refundReason: refundReason.trim(),
      });
      if (res && res.approvalStatus === 'pending_second_approval') {
        Alert.alert('Đã gửi yêu cầu', 'Khoản từ 10 triệu đồng cần người thứ hai duyệt tại mục "Duyệt hoàn tiền và bảo lãnh".');
        setRefundTarget(null);
        setRefundReason('');
        fetchFinancialData();
      } else if (res && res.status === 'success') {
        const amt = (res.data?.refundedAmount || 0).toLocaleString('vi-VN');
        const restockInfo = refundDrugItems.length === 0
          ? ''
          : refundHasPendingDrugs
            ? ' Thuốc chưa phát đã hoàn vị về đúng lô đã xuất (tồn kho tăng tương ứng).'
            : ' Thuốc đã phát vật lý được chuyển vào Kho Biệt trữ chờ kiểm định / tiêu hủy.';
        Alert.alert('Hoàn tiền thành công', `Đã hoàn ${amt}đ cho bệnh nhân.${restockInfo}`);
        setRefundTarget(null);
        setRefundReason('');
        fetchFinancialData();
      } else {
        Alert.alert('Lỗi', (res && (res.message || res.error)) || 'Không thể hoàn tiền hóa đơn.');
      }
    } catch (err) {
      console.error('Refund invoice error:', err);
      Alert.alert('Không hoàn tiền được', err.message || 'Lỗi kết nối máy chủ.');
    } finally {
      setRefunding(false);
    }
  };

  // Thông tin phân nhánh hoàn vị kho cho modal hoàn tiền
  const refundDrugItems = (refundTarget?.items || []).filter(it => it.type === 'drug');
  const refundHasDispensedDrugs = refundDrugItems.some(it => it.dispenseStatus === 'DISPENSED') || refundTarget?.dispenseStatus === 'DISPENSED';
  const refundHasPendingDrugs = refundDrugItems.some(it => it.dispenseStatus !== 'DISPENSED');

  // Vai trò hiện tại để phân quyền nút hoàn tiền
  const [currentUserRole, setCurrentUserRole] = useState(null);
  useEffect(() => {
    get('/auth/me').then(res => {
      if (res && res.user) setCurrentUserRole(res.user.role);
    }).catch(() => {});
  }, []);

  return (
    <ResponsiveLayout
      navigation={navigation}
      activeRoute="Financials"
    >
      <SafeAreaView style={styles.container}>
        {loading && <ActivityIndicator size="large" color={Colors.brandGreen} style={{ marginVertical: 30 }} />}

        <ScrollView>
          <PageContainer>
            <View style={{ marginBottom: 18 }}>
              <StaffBanner
                compact
                image={RECEPTION_IMAGES.payment}
                tone="amber"
                eyebrow="Tài chính"
                title="Báo cáo tài chính"
                subtitle="Doanh thu, giao dịch và báo cáo thuốc của bệnh viện."
              >
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 18, marginBottom: 30 }}>{isFeatureEnabled('bhyt') && (
                  <>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(255,255,255,0.16)', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5 }}>
                      <Text style={{ color: '#FFF', fontSize: 12, fontWeight: '700' }}>Tháng</Text>
                      <TextInput
                        value={bhytMonth}
                        onChangeText={setBhytMonth}
                        keyboardType="numeric"
                        maxLength={2}
                        style={{ width: 38, backgroundColor: '#FFF', color: '#0F172A', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 4, fontSize: 13, fontWeight: '700', textAlign: 'center' }}
                      />
                      <Text style={{ color: '#FFF', fontSize: 12, fontWeight: '700' }}>Năm</Text>
                      <TextInput
                        value={bhytYear}
                        onChangeText={setBhytYear}
                        keyboardType="numeric"
                        maxLength={4}
                        style={{ width: 58, backgroundColor: '#FFF', color: '#0F172A', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 4, fontSize: 13, fontWeight: '700', textAlign: 'center' }}
                      />
                    </View>
                    <HeaderAction
                      variant="primary"
                      icon="file-text"
                      label={exportingBhyt ? 'Đang xuất…' : 'Xuất BHYT XML 4210'}
                      onPress={handleExportBhytXml}
                      disabled={exportingBhyt}
                    />
                  </>
                )}</View>
              </StaffBanner>
              <PillTabs
              value={activeTab}
              onChange={setActiveTab}
              tabs={[
                { key: 'overview', label: 'Tổng quan chung' },
                { key: 'invoices', label: 'Hóa đơn & Hoàn tiền' },
                { key: 'revenue', label: 'Báo cáo doanh thu' },
                { key: 'drugs', label: 'Báo cáo thuốc' },
              ]}
            />
            </View>
          {/* Cảnh báo phạm vi: tài khoản chưa gán bệnh viện → dữ liệu tài chính theo bệnh viện không khả dụng */}
          {noHospitalScope && (
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: '#FEF3C7', borderWidth: 1, borderColor: '#FDE68A', borderRadius: 12, padding: 14, marginBottom: 16 }}>
              <Info size={18} color="#B45309" style={{ marginTop: 2 }} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 14, fontWeight: '700', color: '#92400E' }}>Chưa có dữ liệu tài chính theo bệnh viện</Text>
                <Text style={{ fontSize: 12.5, color: '#A16207', marginTop: 3, lineHeight: 18 }}>
                  Tài khoản của bạn chưa được gán vào một bệnh viện cụ thể nên các chỉ số bên dưới hiển thị bằng 0 và bảng giá dịch vụ không áp dụng. Hãy gán bệnh viện cho tài khoản (Quản trị → Người dùng) hoặc đăng nhập bằng tài khoản quản lý bệnh viện để xem báo cáo tài chính thật.
                </Text>
              </View>
            </View>
          )}
          {/* TAB 1: OVERVIEW */}
          {activeTab === 'overview' && (
            <View>
              {/* Metric Grid Cards */}
              <View style={styles.metricsGrid}>
                <View style={styles.metricRow}>
                  <View style={styles.metricCard}>
                    <View style={styles.metricHeader}>
                      <View style={{ backgroundColor: Colors.brandGreenSoft, padding: 8, borderRadius: 8 }}>
                        <DollarSign size={20} color={Colors.brandGreen} />
                      </View>
                      <View style={styles.badgeGreen}>
                        <Text style={styles.badgeGreenText}>Hoạt động</Text>
                      </View>
                    </View>
                    <Text style={styles.metricLabel}>Doanh thu tháng này (lũy kế)</Text>
                    <Text style={styles.metricVal}>{stats.monthlyRevenue.toLocaleString('vi-VN')}đ</Text>
                  </View>

                  <View style={styles.metricCard}>
                    <View style={styles.metricHeader}>
                      <View style={{ backgroundColor: '#DBEAFE', padding: 8, borderRadius: 8 }}>
                        <CreditCard size={20} color="#1D4ED8" />
                      </View>
                    </View>
                    <Text style={styles.metricLabel}>Giao dịch đã thanh toán</Text>
                    <Text style={styles.metricVal}>{stats.transactionCount}</Text>
                  </View>
                </View>

                <View style={styles.metricRow}>
                  <View style={styles.metricCard}>
                    <View style={styles.metricHeader}>
                      <View style={{ backgroundColor: '#F3E8FF', padding: 8, borderRadius: 8 }}>
                        <TrendingUp size={20} color="#7C3AED" />
                      </View>
                    </View>
                    <Text style={styles.metricLabel}>Giá trị trung bình / GD</Text>
                    <Text style={styles.metricVal}>{stats.averageTransaction.toLocaleString('vi-VN')}đ</Text>
                  </View>

                  <View style={styles.metricCard}>
                    <View style={styles.metricHeader}>
                      <View style={{ backgroundColor: '#FEE2E2', padding: 8, borderRadius: 8 }}>
                        <TrendingDown size={20} color="#B91C1C" />
                      </View>
                    </View>
                    <Text style={styles.metricLabel}>Giao dịch hoàn trả</Text>
                    <Text style={styles.metricVal}>{stats.refunds.toLocaleString('vi-VN')}đ</Text>
                  </View>
                </View>
              </View>
              {/* Stacked Bar Chart for Revenue Distribution */}
              <View style={styles.chartCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <BarChart2 size={16} color={Colors.brandGreen} />
                  <Text style={[styles.chartTitle, { marginBottom: 0 }]}>Cơ cấu nguồn thu trung tâm MRI & não bộ</Text>
                </View>
                <Text style={styles.chartSub}>Tỷ lệ nguồn thu bóc tách từ các hóa đơn đã thanh toán</Text>

                {(() => {
                  const total = (revenueDistribution.exam + revenueDistribution.mri + revenueDistribution.ai + revenueDistribution.drug + revenueDistribution.other) || 1;
                  const pExam = Math.round((revenueDistribution.exam / total) * 100);
                  const pMri = Math.round((revenueDistribution.mri / total) * 100);
                  const pAi = Math.round((revenueDistribution.ai / total) * 100);
                  const pDrug = Math.round((revenueDistribution.drug / total) * 100);
                  const pOther = Math.round((revenueDistribution.other / total) * 100);

                  return (
                    <View style={{ marginTop: 12 }}>
                      <View style={styles.stackedBar}>
                        {pExam > 0 && <View style={[styles.barSegment, { flex: pExam, backgroundColor: '#3B82F6' }]} />}
                        {pMri > 0 && <View style={[styles.barSegment, { flex: pMri, backgroundColor: '#8B5CF6' }]} />}
                        {pAi > 0 && <View style={[styles.barSegment, { flex: pAi, backgroundColor: '#10B981' }]} />}
                        {pDrug > 0 && <View style={[styles.barSegment, { flex: pDrug, backgroundColor: '#F59E0B' }]} />}
                        {pOther > 0 && <View style={[styles.barSegment, { flex: pOther, backgroundColor: '#64748B' }]} />}
                      </View>

                      <View style={styles.legendContainer}>
                        <View style={styles.legendItem}>
                          <View style={[styles.legendDot, { backgroundColor: '#3B82F6' }]} />
                          <Text style={styles.legendText}>Khám thần kinh ({pExam}%): {revenueDistribution.exam.toLocaleString('vi-VN')}đ</Text>
                        </View>
                        <View style={styles.legendItem}>
                          <View style={[styles.legendDot, { backgroundColor: '#8B5CF6' }]} />
                          <Text style={styles.legendText}>Chụp MRI ({pMri}%): {revenueDistribution.mri.toLocaleString('vi-VN')}đ</Text>
                        </View>
                        <View style={styles.legendItem}>
                          <View style={[styles.legendDot, { backgroundColor: '#10B981' }]} />
                          <Text style={styles.legendText}>Phân tích AI ({pAi}%): {revenueDistribution.ai.toLocaleString('vi-VN')}đ</Text>
                        </View>
                        <View style={styles.legendItem}>
                          <View style={[styles.legendDot, { backgroundColor: '#F59E0B' }]} />
                          <Text style={styles.legendText}>Thuốc hướng thần/não ({pDrug}%): {revenueDistribution.drug.toLocaleString('vi-VN')}đ</Text>
                        </View>
                        <View style={styles.legendItem}>
                          <View style={[styles.legendDot, { backgroundColor: '#64748B' }]} />
                          <Text style={styles.legendText}>Chi phí khác ({pOther}%): {revenueDistribution.other.toLocaleString('vi-VN')}đ</Text>
                        </View>
                      </View>
                    </View>
                  );
                })()}
              </View>

              {/* Pricing Section Card */}
              <View style={styles.chartCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <Pill size={16} color={Colors.brandGreen} />
                  <Text style={[styles.chartTitle, { marginBottom: 0 }]}>Bảng giá dịch vụ & Giới hạn tiếp đón</Text>
                </View>
                <Text style={styles.chartSub}>Cấu hình giá dịch vụ áp dụng cho hóa đơn và số lượng bệnh nhân tối đa tại cơ sở của bạn.</Text>

                <View style={{ gap: 12, marginTop: 12 }}>
                  <View style={{ flexDirection: isDesktop ? 'row' : 'column', gap: 12 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: 'bold', color: '#475569', marginBottom: 4 }}>Phí khám lâm sàng (đ) *</Text>
                      <TextInput
                        style={styles.formInput}
                        keyboardType="numeric"
                        value={examFee}
                        onChangeText={setExamFee}
                        placeholder="Ví dụ: 150000"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: 'bold', color: '#475569', marginBottom: 4 }}>Phí chụp phim MRI (đ) *</Text>
                      <TextInput
                        style={styles.formInput}
                        keyboardType="numeric"
                        value={mriFee}
                        onChangeText={setMriFee}
                        placeholder="Ví dụ: 1500000"
                      />
                    </View>
                  </View>

                  <View style={{ flexDirection: isDesktop ? 'row' : 'column', gap: 12 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: 'bold', color: '#475569', marginBottom: 4 }}>Phí phân tích tự động AI (đ) *</Text>
                      <TextInput
                        style={styles.formInput}
                        keyboardType="numeric"
                        value={aiFee}
                        onChangeText={setAiFee}
                        placeholder="Ví dụ: 200000"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontWeight: 'bold', color: '#475569', marginBottom: 4 }}>Số bệnh nhân tối đa trong ngày *</Text>
                      <TextInput
                        style={styles.formInput}
                        keyboardType="numeric"
                        value={maxPatients}
                        onChangeText={setMaxPatients}
                        placeholder="Ví dụ: 50"
                      />
                    </View>
                  </View>

                  <TouchableOpacity
                    style={[styles.btnPrimary, { marginTop: 8, flexDirection: 'row', justifyContent: 'center', gap: 6 }]}
                    onPress={handleUpdatePricing}
                    disabled={updatingPricing}
                  >
                    {updatingPricing ? (
                      <ActivityIndicator color="#fff" size="small" />
                    ) : (
                      <>
                        <Save size={16} color="#FFFFFF" />
                        <Text style={styles.btnPrimaryText}>Cập nhật bảng giá & giới hạn</Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              </View>

              {/* Transactions List */}
              <View style={styles.recentHeaderRow}>
                <Text style={styles.sectionTitle}>Các hóa đơn phát sinh gần đây</Text>
                <TouchableOpacity onPress={fetchFinancialData} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <RefreshCw size={12} color={Colors.brandGreen} />
                  <Text style={styles.viewAllText}>Làm mới</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.transactionsCard}>
                <FlatList
                  data={recentTransactions}
                  keyExtractor={item => item.id}
                  scrollEnabled={false}
                  ListEmptyComponent={() => (
                    <View style={{ paddingVertical: 30, alignItems: 'center' }}>
                      <Text style={{ color: Colors.secondary, fontSize: 13 }}>Chưa có giao dịch thực tế nào được thực hiện hôm nay.</Text>
                    </View>
                  )}
                  renderItem={({ item: tx, index: idx }) => (
                    <View style={[styles.txRow, idx === recentTransactions.length - 1 && styles.lastTxRow]}>
                      <View style={styles.txLeft}>
                        <Text style={styles.txId}>Hóa đơn #{tx.id} - {tx.patientName}</Text>
                        <Text style={styles.txDate}>{tx.date}</Text>
                      </View>
                      <View style={styles.txRight}>
                        <Text style={styles.txAmount}>{tx.amount.toLocaleString('vi-VN')}đ</Text>
                        <View style={[
                          styles.statusBadge,
                          tx.status === 'success' ? styles.statusSuccess : tx.status === 'refunded' ? styles.statusRefunded : styles.statusPending,
                        ]}>
                          <Text style={[
                            styles.statusText,
                            tx.status === 'success' ? styles.statusSuccessText : tx.status === 'refunded' ? styles.statusRefundedText : styles.statusPendingText,
                          ]}>
                            {tx.statusLabel || (tx.status === 'success' ? 'ĐÃ THANH TOÁN' : 'CHỜ THANH TOÁN')}
                          </Text>
                        </View>
                      </View>
                    </View>
                  )}
                />
              </View>
            </View>
          )}

          {/* TAB: HÓA ĐƠN & HOÀN TIỀN (UC-PHA-06) */}
          {activeTab === 'invoices' && (
            <View>
              <View style={styles.recentHeaderRow}>
                <Text style={styles.sectionTitle}>Danh sách hóa đơn bệnh viện</Text>
                <TouchableOpacity onPress={fetchFinancialData} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <RefreshCw size={12} color={Colors.brandGreen} />
                  <Text style={styles.viewAllText}>Làm mới</Text>
                </TouchableOpacity>
              </View>
              <Text style={styles.invSub}>
                Hoàn tiền trước khi phát thuốc sẽ tự động hoàn vị kho về đúng lô đã xuất (UC-PHA-06); thuốc đã phát vật lý được chuyển vào Kho Biệt trữ chờ kiểm định / tiêu hủy theo quy chế GPP — không bao giờ hoàn lại kho cấp phát.
              </Text>

              {invoices.length === 0 ? (
                <View style={styles.invEmpty}>
                  <Text style={{ color: Colors.secondary, fontSize: 13 }}>Chưa có hóa đơn nào được phát sinh.</Text>
                </View>
              ) : (
                <View style={styles.transactionsCard}>
                  {invoices.map((inv, idx) => {
                    const code = `#${(inv._id || '').toString().slice(-6).toUpperCase()}`;
                    const patientName = inv.patientId?.profile?.name || 'Bệnh nhân';
                    const d = new Date(inv.updatedAt || inv.createdAt);
                    const dateStr = `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
                    const drugItems = (inv.items || []).filter(it => it.type === 'drug');
                    const anyDispensed = drugItems.some(it => it.dispenseStatus === 'DISPENSED') || inv.dispenseStatus === 'DISPENSED';
                    const refunded = inv.status === 'hoàn trả';
                    const paid = inv.status === 'đã thanh toán';
                    const partial = inv.status === 'thanh toán một phần';
                    const processing = inv.status === 'đang xử lý';
                    const cancelled = inv.status === 'hủy';
                    const pendingRefundApproval = inv.refundApproval?.approvalStatus === 'pending_second_approval';
                    const canRefundThis = paid && currentUserRole === 'hospital_admin' && !pendingRefundApproval;
                    return (
                      <View key={inv._id} style={[styles.invRow, idx === invoices.length - 1 && styles.lastTxRow]}>
                        <View style={styles.txLeft}>
                          <Text style={styles.txId}>Hóa đơn {code} — {patientName}</Text>
                          <Text style={styles.txDate}>
                            {dateStr} · {(inv.items || []).length} dòng{drugItems.length > 0 ? ` · ${drugItems.length} thuốc` : ''}
                            {drugItems.length > 0 ? (anyDispensed ? ' · đã phát thuốc' : ' · chưa phát thuốc') : ''}
                            {inv.isPartialRefund ? ' · hoàn một phần' : ''}
                          </Text>
                        </View>
                        <View style={styles.txRight}>
                          <Text style={styles.txAmount}>{inv.totalAmount.toLocaleString('vi-VN')}đ</Text>
                          <View style={[styles.statusBadge, refunded ? styles.statusRefunded : paid ? styles.statusSuccess : styles.statusPending]}>
                            <Text style={[styles.statusText, refunded ? styles.statusRefundedText : paid ? styles.statusSuccessText : styles.statusPendingText]}>
                              {refunded ? 'HOÀN TRẢ' : paid ? 'ĐÃ THANH TOÁN' : partial ? 'THU MỘT PHẦN' : processing ? 'ĐANG XỬ LÝ' : cancelled ? 'ĐÃ HỦY' : 'CHỜ THANH TOÁN'}
                            </Text>
                          </View>
                          {paid && currentUserRole === 'hospital_admin' && pendingRefundApproval && (
                            <View style={[styles.btnRefund, { opacity: 0.7 }]}>
                              <Text style={styles.btnRefundText}>Đang chờ duyệt hoàn</Text>
                            </View>
                          )}
                          {canRefundThis && (
                            <TouchableOpacity
                              style={styles.btnRefund}
                              onPress={() => { setRefundTarget(inv); setRefundReason(''); }}
                            >
                              <Undo2 size={11} color="#B91C1C" />
                              <Text style={styles.btnRefundText}>Hoàn tiền</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          )}

          {/* TAB 2: REVENUE REPORTS */}
          {activeTab === 'revenue' && !showRevenueForm && (
            <View>
              <View style={styles.recentHeaderRow}>
                <Text style={styles.sectionTitle}>Danh sách báo cáo doanh thu tháng</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#F1F5F9', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 }}>
                    <Text style={{ fontSize: 12, color: '#475569', fontWeight: 'bold' }}>Tháng:</Text>
                    <TextInput
                      style={{ width: 30, fontSize: 12, padding: 0, fontWeight: 'bold', color: '#1E293B', outlineStyle: 'none' }}
                      value={revMonth}
                      onChangeText={setRevMonth}
                      keyboardType="numeric"
                    />
                    <Text style={{ fontSize: 12, color: '#475569', fontWeight: 'bold' }}>Năm:</Text>
                    <TextInput
                      style={{ width: 45, fontSize: 12, padding: 0, fontWeight: 'bold', color: '#1E293B', outlineStyle: 'none' }}
                      value={revYear}
                      onChangeText={setRevYear}
                      keyboardType="numeric"
                    />
                  </View>
                  <TouchableOpacity style={[styles.btnExport, { flexDirection: 'row', alignItems: 'center', gap: 4 }]} onPress={handleExportRevenueCSV}>
                    <Download size={12} color="#475569" />
                    <Text style={styles.btnExportText}>Xuất kiểm toán CSV</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.btnCreate, { flexDirection: 'row', alignItems: 'center', gap: 4 }]} onPress={() => setShowRevenueForm(true)}>
                    <Plus size={12} color="#FFFFFF" />
                    <Text style={styles.btnCreateText}>Lập báo cáo mới</Text>
                  </TouchableOpacity>
                </View>
              </View>

              <View style={styles.reportsCard}>
                <FlatList
                  data={revenueReports}
                  keyExtractor={item => item._id}
                  scrollEnabled={false}
                  ListEmptyComponent={() => (
                    <View style={{ paddingVertical: 30, alignItems: 'center' }}>
                      <Text style={{ color: Colors.secondary, fontSize: 13 }}>Không có dữ liệu báo cáo trước đây.</Text>
                    </View>
                  )}
                  renderItem={({ item: report }) => (
                    <TouchableOpacity
                      style={styles.reportRow}
                      onPress={() => viewReportDetails(report, 'revenue')}
                    >
                      <View style={styles.reportLeft}>
                        <Text style={styles.reportTitle}>Báo cáo doanh thu tháng {report.month}/{report.year}</Text>
                        <Text style={styles.reportSub}>Người lập: {report.author?.profile?.name || report.author?.email || 'N/A'}</Text>
                        <Text style={styles.reportDate}>Lập lúc: {new Date(report.createdAt).toLocaleString()}</Text>
                      </View>
                      <View style={styles.reportRight}>
                        <Text style={styles.reportValue}>{report.totalAmount.toLocaleString('vi-VN')}đ</Text>
                        <Text style={styles.reportDetailLink}>Xem chi tiết</Text>
                      </View>
                    </TouchableOpacity>
                  )}
                />
              </View>
            </View>
          )}

          {/* TAB 2 FORM: CREATE REVENUE REPORT */}
          {activeTab === 'revenue' && showRevenueForm && (
            <View style={styles.formCard}>
              <View style={styles.formHeader}>
                <Text style={styles.formTitle}>Lập báo cáo doanh thu tháng</Text>
                <TouchableOpacity onPress={() => setShowRevenueForm(false)} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <X size={14} color="#64748B" />
                  <Text style={styles.formCloseText}>Đóng</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.formInputsRow}>
                <View style={styles.formInputGroup}>
                  <Text style={styles.formInputLabel}>Tháng</Text>
                  <TextInput
                    style={styles.formInput}
                    value={revMonth}
                    onChangeText={setRevMonth}
                    keyboardType="numeric"
                    placeholder="1-12"
                  />
                </View>
                <View style={styles.formInputGroup}>
                  <Text style={styles.formInputLabel}>Năm</Text>
                  <TextInput
                    style={styles.formInput}
                    value={revYear}
                    onChangeText={setRevYear}
                    keyboardType="numeric"
                    placeholder="VD: 2026"
                  />
                </View>
              </View>

              <Text style={styles.formSectionSubtitle}>Nhập số liệu chi tiết từng ngày (1 - 31)</Text>

              <View style={styles.gridTable}>
                <View style={styles.gridTableHeader}>
                  <Text style={[styles.gridTh, { flex: 1 }]}>Ngày</Text>
                  <Text style={[styles.gridTh, { flex: 2 }]}>Số bệnh nhân</Text>
                  <Text style={[styles.gridTh, { flex: 3 }]}>Doanh thu (đ)</Text>
                  <Text style={[styles.gridTh, { flex: 2 }]}>Tỉ lệ (%)</Text>
                </View>

                {dailyRecords.map((rec, index) => (
                  <View key={rec.day} style={styles.gridTableRow}>
                    <Text style={[styles.gridTd, { flex: 1, fontWeight: 'bold' }]}>Ngày {rec.day}</Text>
                    <TextInput
                      style={[styles.gridTdInput, { flex: 2 }]}
                      value={rec.patientCount}
                      onChangeText={(val) => {
                        const updated = [...dailyRecords];
                        updated[index].patientCount = val;
                        setDailyRecords(updated);
                      }}
                      keyboardType="numeric"
                    />
                    <TextInput
                      style={[styles.gridTdInput, { flex: 3 }]}
                      value={rec.revenue}
                      onChangeText={(val) => {
                        const updated = [...dailyRecords];
                        updated[index].revenue = val;
                        setDailyRecords(updated);
                      }}
                      keyboardType="numeric"
                    />
                    <Text style={[styles.gridTd, { flex: 2, textAlign: 'center' }]}>{rec.percentage}%</Text>
                  </View>
                ))}
              </View>

              <View style={styles.formActions}>
                <TouchableOpacity style={[styles.btnSecondary, { flexDirection: 'row', alignItems: 'center', gap: 6 }]} onPress={calculatePercentages}>
                  <BarChart2 size={14} color={Colors.brandGreen} />
                  <Text style={styles.btnSecondaryText}>Tính tỉ lệ & Tổng</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.btnPrimary, { flexDirection: 'row', alignItems: 'center', gap: 6 }]} onPress={handleCreateRevenueReport} disabled={submitting}>
                  {submitting ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <Save size={14} color="#FFFFFF" />
                      <Text style={styles.btnPrimaryText}>Gửi báo cáo</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* TAB 3: DRUG REPORTS */}
          {activeTab === 'drugs' && !showDrugForm && (
            <View>
              <View style={styles.recentHeaderRow}>
                <Text style={styles.sectionTitle}>Danh sách báo cáo sử dụng thuốc</Text>
                <TouchableOpacity style={[styles.btnCreate, { flexDirection: 'row', alignItems: 'center', gap: 6 }]} onPress={() => setShowDrugForm(true)}>
                  <Plus size={14} color="#FFFFFF" />
                  <Text style={styles.btnCreateText}>Lập báo cáo mới</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.reportsCard}>
                {drugReports.length === 0 ? (
                  <View style={{ paddingVertical: 30, alignItems: 'center' }}>
                    <Text style={{ color: Colors.secondary, fontSize: 13 }}>Không có dữ liệu báo cáo trước đây.</Text>
                  </View>
                ) : (
                  drugReports.map((report) => (
                    <TouchableOpacity
                      key={report._id}
                      style={styles.reportRow}
                      onPress={() => viewReportDetails(report, 'drug')}
                    >
                      <View style={styles.reportLeft}>
                        <Text style={styles.reportTitle}>Báo cáo sử dụng thuốc tháng {report.month}/{report.year}</Text>
                        <Text style={styles.reportSub}>Người lập: {report.author?.profile?.name || report.author?.email || 'N/A'}</Text>
                        <Text style={styles.reportDate}>Lập lúc: {new Date(report.createdAt).toLocaleString()}</Text>
                      </View>
                      <View style={styles.reportRight}>
                        <Text style={styles.reportValue}>{report.items?.length || 0} loại thuốc</Text>
                        <Text style={styles.reportDetailLink}>Xem chi tiết</Text>
                      </View>
                    </TouchableOpacity>
                  ))
                )}
              </View>
            </View>
          )}

          {/* TAB 3 FORM: CREATE DRUG REPORT */}
          {activeTab === 'drugs' && showDrugForm && (
            <View style={styles.formCard}>
              <View style={styles.formHeader}>
                <Text style={styles.formTitle}>Lập báo cáo sử dụng thuốc</Text>
                <TouchableOpacity onPress={() => setShowDrugForm(false)} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <X size={14} color="#64748B" />
                  <Text style={styles.formCloseText}>Đóng</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.formInputsRow}>
                <View style={styles.formInputGroup}>
                  <Text style={styles.formInputLabel}>Tháng</Text>
                  <TextInput
                    style={styles.formInput}
                    value={drugMonth}
                    onChangeText={setDrugMonth}
                    keyboardType="numeric"
                    placeholder="1-12"
                  />
                </View>
                <View style={styles.formInputGroup}>
                  <Text style={styles.formInputLabel}>Năm</Text>
                  <TextInput
                    style={styles.formInput}
                    value={drugYear}
                    onChangeText={setDrugYear}
                    keyboardType="numeric"
                    placeholder="VD: 2026"
                  />
                </View>
              </View>

              <View style={styles.formSectionHeader}>
                <Text style={styles.formSectionSubtitle}>Danh sách thuốc sử dụng</Text>
                <TouchableOpacity style={[styles.btnAddRow, { flexDirection: 'row', alignItems: 'center', gap: 4 }]} onPress={addDrugRow}>
                  <Plus size={14} color={Colors.brandGreen} />
                  <Text style={styles.btnAddRowText}>Thêm thuốc</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.gridTable}>
                <View style={styles.gridTableHeader}>
                  <Text style={[styles.gridTh, { flex: 3 }]}>Thuốc</Text>
                  <Text style={[styles.gridTh, { flex: 2 }]}>Đơn vị</Text>
                  <Text style={[styles.gridTh, { flex: 2 }]}>Số lượng</Text>
                  <Text style={[styles.gridTh, { flex: 2 }]}>Số lần dùng</Text>
                  <Text style={[styles.gridTh, { flex: 1 }]}></Text>
                </View>

                {drugItems.map((item, idx) => (
                  <View key={idx} style={styles.gridTableRow}>
                    <TextInput
                      style={[styles.gridTdInput, { flex: 3 }]}
                      value={item.drugName}
                      onChangeText={(val) => updateDrugItem(idx, 'drugName', val)}
                      placeholder="Tên thuốc"
                    />
                    <TextInput
                      style={[styles.gridTdInput, { flex: 2 }]}
                      value={item.unit}
                      onChangeText={(val) => updateDrugItem(idx, 'unit', val)}
                      placeholder="VD: Viên"
                    />
                    <TextInput
                      style={[styles.gridTdInput, { flex: 2 }]}
                      value={item.quantity}
                      onChangeText={(val) => updateDrugItem(idx, 'quantity', val)}
                      keyboardType="numeric"
                    />
                    <TextInput
                      style={[styles.gridTdInput, { flex: 2 }]}
                      value={item.usedCount}
                      onChangeText={(val) => updateDrugItem(idx, 'usedCount', val)}
                      keyboardType="numeric"
                    />
                    <TouchableOpacity style={styles.btnDeleteRow} onPress={() => removeDrugRow(idx)}>
                      <X size={14} color="#B91C1C" />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>

              <View style={styles.formActions}>
                <TouchableOpacity style={[styles.btnPrimary, { flexDirection: 'row', alignItems: 'center', gap: 6 }]} onPress={handleCreateDrugReport} disabled={submitting}>
                  {submitting ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <Save size={14} color="#FFFFFF" />
                      <Text style={styles.btnPrimaryText}>Gửi báo cáo</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          )}
          </PageContainer>
        </ScrollView>

        {/* DETAILS MODAL */}
        <Modal
          visible={detailsModalVisible}
          transparent={true}
          animationType="fade"
          onRequestClose={() => setDetailsModalVisible(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalContent}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>
                  {detailsType === 'revenue'
                    ? `Chi tiết báo cáo doanh thu - Tháng ${selectedReport?.month}/${selectedReport?.year}`
                    : `Chi tiết báo cáo sử dụng thuốc - Tháng ${selectedReport?.month}/${selectedReport?.year}`
                  }
                </Text>
                <TouchableOpacity onPress={() => setDetailsModalVisible(false)}>
                  <X size={20} color="#64748B" />
                </TouchableOpacity>
              </View>

              <ScrollView style={styles.modalBody}>
                <Text style={styles.modalMeta}>Người lập: {selectedReport?.author?.profile?.name || selectedReport?.author?.email}</Text>
                <Text style={styles.modalMeta}>Thời gian lập: {selectedReport ? new Date(selectedReport.createdAt).toLocaleString() : ''}</Text>

                {detailsType === 'revenue' && (
                  <View style={{ marginTop: 16 }}>
                    <Text style={styles.modalSummaryText}>Tổng doanh thu: {selectedReport?.totalAmount?.toLocaleString('vi-VN')}đ</Text>

                    <View style={styles.detailTable}>
                      <View style={styles.detailTableHeader}>
                        <Text style={[styles.detailTh, { flex: 1 }]}>Ngày</Text>
                        <Text style={[styles.detailTh, { flex: 2, textAlign: 'center' }]}>Số BN</Text>
                        <Text style={[styles.detailTh, { flex: 3, textAlign: 'right' }]}>Doanh thu</Text>
                        <Text style={[styles.detailTh, { flex: 2, textAlign: 'right' }]}>Tỉ lệ</Text>
                      </View>

                      {selectedReport?.dailyRecords?.map((rec) => (
                        <View key={rec.day} style={styles.detailTableRow}>
                          <Text style={[styles.detailTd, { flex: 1, fontWeight: 'bold' }]}>Ngày {rec.day}</Text>
                          <Text style={[styles.detailTd, { flex: 2, textAlign: 'center' }]}>{rec.patientCount}</Text>
                          <Text style={[styles.detailTd, { flex: 3, textAlign: 'right' }]}>{rec.revenue.toLocaleString('vi-VN')}đ</Text>
                          <Text style={[styles.detailTd, { flex: 2, textAlign: 'right' }]}>{rec.percentage}%</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                )}

                {detailsType === 'drug' && (
                  <View style={{ marginTop: 16 }}>
                    <View style={styles.detailTable}>
                      <View style={styles.detailTableHeader}>
                        <Text style={[styles.detailTh, { flex: 3 }]}>Thuốc</Text>
                        <Text style={[styles.detailTh, { flex: 2, textAlign: 'center' }]}>Đơn vị</Text>
                        <Text style={[styles.detailTh, { flex: 2, textAlign: 'center' }]}>Số lượng</Text>
                        <Text style={[styles.detailTh, { flex: 2, textAlign: 'center' }]}>Số lần dùng</Text>
                      </View>

                      {selectedReport?.items?.map((item, idx) => (
                        <View key={idx} style={styles.detailTableRow}>
                          <Text style={[styles.detailTd, { flex: 3, fontWeight: 'bold' }]}>{item.drugName}</Text>
                          <Text style={[styles.detailTd, { flex: 2, textAlign: 'center' }]}>{item.unit}</Text>
                          <Text style={[styles.detailTd, { flex: 2, textAlign: 'center' }]}>{item.quantity}</Text>
                          <Text style={[styles.detailTd, { flex: 2, textAlign: 'center' }]}>{item.usedCount}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>

        {/* BHYT Export Modal */}
        <Modal
          visible={bhytExportModal}
          transparent={true}
          animationType="slide"
          onRequestClose={() => setBhytExportModal(false)}
        >
          <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.7)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
            <View style={{ backgroundColor: '#FFFFFF', borderRadius: 16, padding: 24, width: '100%', maxWidth: 560, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 10, elevation: 10 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <FileText size={20} color={Colors.brandGreen} />
                  <Text style={{ fontSize: 18, fontWeight: 'bold', color: Colors.brandGreen }}>
                    Hồ Sơ Giám Định Điện Tử BHYT (XML 4210)
                  </Text>
                </View>
                <TouchableOpacity onPress={() => setBhytExportModal(false)}>
                  <X size={20} color="#64748B" />
                </TouchableOpacity>
              </View>

              <Text style={{ fontSize: 13, color: '#64748B', marginBottom: 12 }}>
                Kỳ giám định: <Text style={{ fontWeight: 'bold', color: Colors.brandNavy }}>{bhytExportData?.period || 'Tháng hiện tại'}</Text> | Tổng số hồ sơ lượt khám: <Text style={{ fontWeight: 'bold', color: Colors.brandGreen }}>{bhytExportData?.totalRecords || 0}</Text>
              </Text>

              <View style={{ backgroundColor: Colors.brandGreenSoft, padding: 14, borderRadius: 10, marginBottom: 16, borderWidth: 1, borderColor: '#BBF7D0' }}>
                <Text style={{ fontSize: 12, color: Colors.brandGreenPressed, marginBottom: 4 }}>
                  • Tổng chi phí BHYT chi trả: <Text style={{ fontWeight: 'bold', fontSize: 14 }}>{(bhytExportData?.totalBhytAmount || 0).toLocaleString('vi-VN')}đ</Text>
                </Text>
                <Text style={{ fontSize: 12, color: Colors.brandGreenPressed }}>
                  • Tổng người bệnh đồng chi trả: <Text style={{ fontWeight: 'bold', fontSize: 14 }}>{(bhytExportData?.totalPatientAmount || 0).toLocaleString('vi-VN')}đ</Text>
                </Text>
              </View>

              <Text style={{ fontSize: 12, color: Colors.secondary, marginBottom: 16, fontStyle: 'italic' }}>
                {bhytExportData?.note || 'Dữ liệu đã mã hóa cấu trúc XML 4210/QĐ-BHXH sẵn sàng nộp lên Cổng giám định BHYT.'}
              </Text>

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity
                  style={{ flex: 1, backgroundColor: Colors.brandGreen, paddingVertical: 12, borderRadius: 8, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 }}
                  onPress={async () => {
                    if (!bhytExportData) return;
                    const xmlRows = (bhytExportData.claims || []).map((c) =>
                      `  <HO_SO><STT>${escapeXml(c.stt)}</STT><MA_THE>${escapeXml(c.soThe || '')}</MA_THE><HO_TEN>${escapeXml(c.hoTen || '')}</HO_TEN><MA_BN>${escapeXml(c.maYTe || '')}</MA_BN><TY_LE>${escapeXml(c.tyLeHuong || 0)}</TY_LE><T_TONGCHI>${escapeXml(c.tongChiPhi || 0)}</T_TONGCHI><T_BHTT>${escapeXml(c.bhytChiTra || 0)}</T_BHTT><T_BNCCT>${escapeXml(c.benhNhanDongChiTra || 0)}</T_BNCCT></HO_SO>`
                    ).join('\n');
                    const xmlContent = `<?xml version="1.0" encoding="UTF-8"?>\n<GIAM_DINH_BHYT_4210 period="${escapeXml(bhytExportData.period || '')}">\n${xmlRows}\n</GIAM_DINH_BHYT_4210>`;
                    if (Platform.OS === 'web' && typeof document !== 'undefined') {
                      const blob = new Blob([xmlContent], { type: 'application/xml;charset=utf-8;' });
                      const link = document.createElement('a');
                      const objectUrl = URL.createObjectURL(blob);
                      link.href = objectUrl;
                      link.setAttribute('download', `BHYT_XML4210_${String(bhytExportData.period || 'export').replace(/[\\/]/g, '_')}.xml`);
                      document.body.appendChild(link);
                      link.click();
                      document.body.removeChild(link);
                      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
                      Alert.alert('Thành công', 'Đã tải xuống dữ liệu XML 4210 chuẩn Bảo hiểm xã hội!');
                    } else {
                      await Share.share({
                        title: `BHYT_XML4210_${String(bhytExportData.period || 'export').replace(/[\\/]/g, '_')}.xml`,
                        message: xmlContent,
                      });
                    }
                    setBhytExportModal(false);
                  }}
                >
                  <Download size={16} color="#FFF" />
                  <Text style={{ color: '#FFFFFF', fontWeight: 'bold', fontSize: 13 }}>Tải XML 4210</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={{ flex: 1, backgroundColor: '#E2E8F0', paddingVertical: 12, borderRadius: 8, alignItems: 'center' }}
                  onPress={() => setBhytExportModal(false)}
                >
                  <Text style={{ color: '#475569', fontWeight: 'bold', fontSize: 13 }}>Đóng</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* ── MODAL HOÀN TIỀN HÓA ĐƠN (UC-PHA-06) ── */}
        <Modal
          visible={!!refundTarget}
          transparent
          animationType="fade"
          onRequestClose={() => !refunding && setRefundTarget(null)}
        >
          <View style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.7)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
            <View style={{ backgroundColor: '#FFFFFF', borderRadius: 16, padding: 24, width: '100%', maxWidth: 520, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 10, elevation: 10 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Undo2 size={20} color="#B91C1C" />
                  <Text style={{ fontSize: 18, fontWeight: 'bold', color: '#B91C1C' }}>Xác nhận hoàn tiền hóa đơn</Text>
                </View>
                <TouchableOpacity onPress={() => !refunding && setRefundTarget(null)}>
                  <X size={20} color="#64748B" />
                </TouchableOpacity>
              </View>

              <Text style={{ fontSize: 13, color: '#64748B', marginBottom: 14 }}>
                Hóa đơn <Text style={{ fontWeight: 'bold', color: Colors.brandNavy }}>#{(refundTarget?._id || '').toString().slice(-6).toUpperCase()}</Text> —{' '}
                <Text style={{ fontWeight: 'bold', color: Colors.brandNavy }}>{refundTarget?.patientId?.profile?.name || 'Bệnh nhân'}</Text> · Số tiền BN thực trả còn lại:{' '}
                <Text style={{ fontWeight: 'bold', color: '#B91C1C' }}>
                  {Math.max(0, (refundTarget?.patientPayAmount ?? refundTarget?.totalAmount ?? 0) - (Number(refundTarget?.refundAmount) || 0)).toLocaleString('vi-VN')}đ
                </Text>
              </Text>

              {refundHasPendingDrugs && (
                <View style={styles.refundBranchGreen}>
                  <Text style={styles.refundBranchGreenText}>
                    Thuốc CHƯA phát vật lý ({refundDrugItems.filter(it => it.dispenseStatus !== 'DISPENSED').length} dòng): hoàn vị về đúng lô đã xuất — tồn kho tăng tương ứng, không tạo tồn kho ma.
                  </Text>
                </View>
              )}
              {refundHasDispensedDrugs && (
                <View style={styles.refundBranchRed}>
                  <Text style={styles.refundBranchRedText}>
                    Lưu ý — Thuốc ĐÃ phát cho người bệnh ({refundDrugItems.filter(it => it.dispenseStatus === 'DISPENSED').length} dòng): chuyển vào Kho Biệt trữ (cách ly) chờ kiểm định / tiêu hủy theo quy chế GPP — không hoàn lại kho cấp phát.
                  </Text>
                </View>
              )}
              {refundDrugItems.length === 0 && (
                <View style={styles.refundBranchGreen}>
                  <Text style={styles.refundBranchGreenText}>
                    Hóa đơn không có dòng thuốc — hoàn tiền thuần túy, không ảnh hưởng tồn kho dược phẩm.
                  </Text>
                </View>
              )}

              <Text style={{ fontSize: 12, fontWeight: 'bold', color: '#475569', marginBottom: 6 }}>Lý do hoàn tiền *</Text>
              <TextInput
                style={{ borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, padding: 10, fontSize: 13, minHeight: 70, backgroundColor: '#F8FAFC', color: Colors.brandNavy, textAlignVertical: 'top', outlineStyle: 'none', marginBottom: 6 }}
                multiline
                numberOfLines={3}
                placeholder="VD: Bệnh nhân hủy đơn thuốc trước khi nhận thuốc tại quầy Dược..."
                placeholderTextColor={Colors.secondary}
                value={refundReason}
                onChangeText={setRefundReason}
              />
              <Text style={{ fontSize: 11, color: '#94A3B8', marginBottom: 16 }}>
                Lý do được ghi vào chuỗi kiểm toán hash-chain (TT 13/2025/TT-BYT) kèm EMRVersion lưu vết.
              </Text>

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity
                  style={{ flex: 1, backgroundColor: '#E2E8F0', paddingVertical: 12, borderRadius: 8, alignItems: 'center' }}
                  onPress={() => !refunding && setRefundTarget(null)}
                  disabled={refunding}
                >
                  <Text style={{ color: '#475569', fontWeight: 'bold', fontSize: 13 }}>Hủy bỏ</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={{ flex: 1.4, backgroundColor: '#B91C1C', paddingVertical: 12, borderRadius: 8, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 }}
                  onPress={handleRefundInvoice}
                  disabled={refunding}
                >
                  {refunding ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <>
                      <Undo2 size={15} color="#FFFFFF" />
                      <Text style={{ color: '#FFFFFF', fontWeight: 'bold', fontSize: 13 }}>Xác nhận hoàn tiền</Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </ResponsiveLayout>
  );
};


export default FinancialsScreen;
