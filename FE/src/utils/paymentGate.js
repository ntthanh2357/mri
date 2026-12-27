import { isFeatureEnabled } from '../constants/featureScope.js';

const INPATIENT_VISIT_TYPES = new Set(['inpatient', 'nội trú', 'noi_tru', 'noi tru']);

export const isInpatientVisitType = (visitType) =>
  INPATIENT_VISIT_TYPES.has(String(visitType || '').trim().toLowerCase());

/**
 * Đánh giá trạng thái cổng viện phí phía FE — đồng bộ thứ tự ưu tiên với
 * `shouldEnforcePaymentGate` tại `BE/src/services/visit.service.js`.
 */
export const getPaymentGateState = (visit, invoice = null, options = {}) => {
  const rawInv = invoice || visit?.mriInvoice || visit?.invoiceId;
  const inv = rawInv && typeof rawInv === 'object' && ('status' in rawInv || 'totalAmount' in rawInv) ? rawInv : null;

  const isEmergency = visit?.priority === 'khẩn cấp' || visit?.priority === 'cấp cứu';
  const isPostOp =
    visit?.status === 'chờ chụp sau phẫu thuật' ||
    visit?.mriOrder?.clinicalScenario === 'post_op_72h';
  const isInpatient =
    isInpatientVisitType(visit?.visitType) ||
    visit?.status === 'chờ nhập viện' ||
    Boolean(visit?.bedId);

  if (isEmergency) {
    return {
      enforced: false,
      status: 'exempt_emergency',
      label: 'Cấp cứu · Miễn chặn phí',
      badgeLabel: 'CẤP CỨU: Chụp trước, thu sau',
      tone: 'danger',
      owed: 0,
      remainingOwed: 0,
    };
  }

  if (isInpatient || isPostOp) {
    return {
      enforced: false,
      status: 'exempt_inpatient',
      label: isPostOp ? 'Hậu phẫu · Không chặn phí' : 'Nội trú · Không chặn phí',
      badgeLabel: 'NỘI TRÚ / HẬU PHẪU: Quyết toán sau',
      tone: 'info',
      owed: 0,
      remainingOwed: 0,
    };
  }

  const owed = inv
    ? Math.max(0, Number(inv.patientPayAmount ?? ((inv.totalAmount || 0) - (inv.bhytInfo?.bhytAmount || 0))) || 0)
    : null;
  const paidAmount = inv?.status === 'thanh toán một phần' ? Number(inv.paidAmount || 0) : 0;
  const remainingOwed = owed === null ? null : Math.max(0, owed - paidAmount);

  const debt = visit?.debtApproval;
  const hasValidDebtApproval = Boolean(
    (debt?.isApproved === true || debt?.approved === true) &&
    debt?.expiresAt &&
    new Date(debt.expiresAt) > new Date() &&
    (debt?.maxAmount == null || remainingOwed == null || remainingOwed <= Number(debt.maxAmount || 0))
  );

  // Kiểm tra hóa đơn đã hoàn trả / hủy TRƯỚC mọi thông tin BHYT
  if (inv?.status === 'hoàn trả' || inv?.status === 'hủy') {
    if (hasValidDebtApproval) {
      return {
        enforced: false,
        status: 'debt_approved',
        label: 'BGĐ bảo lãnh viện phí',
        badgeLabel: 'BGĐ bảo lãnh viện phí',
        tone: 'info',
        owed: owed ?? 0,
        remainingOwed: remainingOwed ?? 0,
      };
    }
    const refunded = inv.status === 'hoàn trả';
    return {
      enforced: true,
      status: 'voided',
      label: refunded ? 'Hóa đơn đã hoàn trả' : 'Hóa đơn đã hủy',
      badgeLabel: refunded ? 'HÓA ĐƠN ĐÃ HOÀN TRẢ' : 'HÓA ĐƠN ĐÃ HỦY',
      tone: 'danger',
      owed: owed ?? 0,
      remainingOwed: remainingOwed ?? 0,
    };
  }

  const bhytEnabled = isFeatureEnabled('bhyt');
  const fullBhyt = bhytEnabled && ((inv?.bhytInfo?.coverageRate === 100 && owed !== null && owed <= 0) || inv?.paymentMethod === 'BHYT chi trả');
  const sponsored = ['clinical_trial', 'sponsored', 'charity'].includes(inv?.billingType);

  if (fullBhyt || sponsored) {
    return {
      enforced: false,
      status: 'paid',
      label: fullBhyt ? 'BHYT 100% / Bảo lãnh' : 'Tài trợ / Miễn giảm',
      badgeLabel: fullBhyt ? 'BHYT 100% / Bảo lãnh' : 'Tài trợ / Bảo lãnh',
      tone: 'success',
      owed: owed ?? 0,
      remainingOwed: remainingOwed ?? 0,
    };
  }

  if (hasValidDebtApproval) {
    return {
      enforced: false,
      status: 'debt_approved',
      label: 'BGĐ bảo lãnh viện phí',
      badgeLabel: 'BGĐ bảo lãnh viện phí',
      tone: 'info',
      owed: owed ?? 0,
      remainingOwed: remainingOwed ?? 0,
    };
  }

  const settled = ['paid', 'đã thanh toán', 'đang xử lý', 'PAID'].includes(inv?.status) || (inv && owed !== null && owed <= 0);
  if (settled) {
    const processing = inv?.status === 'đang xử lý';
    const paidLabel = processing ? 'Đã nhận tiền · Chờ xuất kho' : 'Đã đóng viện phí';
    const paidAmountDisplay = owed ?? Number(inv?.totalAmount || 0);
    return {
      enforced: false,
      status: 'paid',
      label: paidLabel,
      badgeLabel: paidAmountDisplay > 0 ? `${paidLabel} (${paidAmountDisplay.toLocaleString('vi-VN')}đ)` : paidLabel,
      tone: 'success',
      owed: paidAmountDisplay,
      remainingOwed: 0,
    };
  }

  if (inv?.status === 'thanh toán một phần') {
    const rem = remainingOwed ?? 0;
    const threshold = Number(options?.partialDebtThreshold ?? visit?.partialPaymentDebtThreshold ?? 0);
    if (threshold > 0 && rem <= threshold) {
      return {
        enforced: false,
        status: 'partial_allowed',
        label: 'Thanh toán một phần (trong hạn mức nợ)',
        badgeLabel: rem > 0 ? `THANH TOÁN MỘT PHẦN · ĐỦ ĐIỀU KIỆN (Còn ${rem.toLocaleString('vi-VN')}đ)` : 'THANH TOÁN MỘT PHẦN · ĐỦ ĐIỀU KIỆN',
        tone: 'success',
        owed: owed ?? 0,
        remainingOwed: rem,
      };
    }
    return {
      enforced: true,
      status: 'partial',
      label: 'Thanh toán một phần',
      badgeLabel: rem > 0 ? `THANH TOÁN MỘT PHẦN (Còn ${rem.toLocaleString('vi-VN')}đ)` : 'THANH TOÁN MỘT PHẦN',
      tone: 'warning',
      owed: owed ?? 0,
      remainingOwed: rem,
    };
  }

  const hasBhytProfile = bhytEnabled && Boolean(
    inv?.bhytInfo?.bhytAmount > 0 ||
    visit?.patientId?.profile?.hasBhyt ||
    visit?.patientId?.profile?.bhytCardNumber ||
    visit?.visitType === 'BHYT'
  );
  if (hasBhytProfile) {
    return {
      enforced: true,
      status: 'bhyt_copay_unpaid',
      label: 'BHYT · Chờ đóng đồng chi trả',
      badgeLabel: remainingOwed && remainingOwed > 0
        ? `BHYT · CHỜ ĐÓNG ĐỒNG CHI TRẢ (${remainingOwed.toLocaleString('vi-VN')}đ)`
        : 'BHYT · CHỜ ĐÓNG ĐỒNG CHI TRẢ',
      tone: 'warning',
      owed: owed ?? 0,
      remainingOwed: remainingOwed ?? 0,
    };
  }

  return {
    enforced: true,
    status: 'unpaid',
    label: 'Chưa đóng phí MRI',
    badgeLabel: owed ? `CHƯA ĐÓNG PHÍ MRI (${owed.toLocaleString('vi-VN')}đ)` : 'CHƯA ĐÓNG PHÍ MRI',
    tone: 'warning',
    owed: owed ?? 0,
    remainingOwed: remainingOwed ?? 0,
  };
};
