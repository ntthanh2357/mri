import { Invoice } from "../models/invoice.model.js";

/**
 * Bệnh nhân xem hóa đơn viện phí của mình (chỉ xem; thanh toán tại quầy, thanh toán online UC-PAT-10 đang tạm gác).
 * Chỉ trả phần bệnh nhân cần: các dòng phí, BHYT chi trả, phần bệnh nhân trả, trạng thái. Không trả trường nội bộ
 * (phê duyệt hoàn tiền, kiểm tra chống rửa tiền, thử nghiệm lâm sàng, ghi chú thu ngân, số lô thuốc, số thẻ BHYT đầy đủ...).
 */

const MAX_LIMIT = 50;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const sum = (list, pick) => list.reduce((n, x) => n + num(pick(x)), 0);

const toItem = (it, invBhyt = null) => {
  const cov = it?.insuranceCoverage || {};
  const amount = num(it?.amount);
  const hasItemCov = cov.isCovered === true || num(cov.insuranceAmount) > 0 || num(cov.coverageRate) > 0;
  const invRate = num(invBhyt?.coverageRate);
  const invHasBhyt = num(invBhyt?.bhytAmount) > 0 && invRate > 0;
  const isCovered = hasItemCov ? (Boolean(cov.isCovered) || num(cov.insuranceAmount) > 0 || num(cov.coverageRate) > 0) : invHasBhyt;
  const insuranceAmount = hasItemCov
    ? (isCovered ? num(cov.insuranceAmount) : 0)
    : (isCovered ? Math.round(amount * (invRate / 100)) : 0);
  return {
    description: String(it?.drugName || it?.description || ""),
    type: it?.type || "other",
    quantity: num(it?.quantity) || 1,
    unit: it?.type === "drug" ? String(it?.unit || "") : "",
    unitPrice: num(it?.unitPrice) || amount,
    amount,
    covered: isCovered,
    insuranceAmount,
    patientAmount: hasItemCov && isCovered && cov.patientCopayAmount !== undefined
      ? num(cov.patientCopayAmount)
      : Math.max(0, amount - insuranceAmount),
  };
};

/** Hóa đơn (lean, có thể đã populate hospitalId/visitId) → bản cho bệnh nhân. */
export const toPatientInvoice = (inv) => {
  const items = (Array.isArray(inv?.items) ? inv.items : []).map((it) => toItem(it, inv?.bhytInfo));
  const totalAmount = num(inv?.totalAmount) || sum(items, (i) => i.amount);
  // BHYT: ưu tiên tổng đã giám định trên hóa đơn, không có thì cộng theo từng dòng
  const insuranceAmount = num(inv?.bhytInfo?.bhytAmount) || sum(items, (i) => i.insuranceAmount);
  const patientAmount = inv?.patientPayAmount !== null && inv?.patientPayAmount !== undefined
    ? num(inv.patientPayAmount)
    : Math.max(0, totalAmount - insuranceAmount);
  const status = inv?.status || "chờ thanh toán";
  const paidAmount = num(inv?.paidAmount);
  const remainingAmount = ["chờ thanh toán", "thanh toán một phần"].includes(status)
    ? Math.max(0, patientAmount - paidAmount)
    : 0;
  const card = String(inv?.bhytInfo?.cardNumber || "").replace(/\s+/g, "");
  return {
    _id: String(inv?._id),
    createdAt: inv?.createdAt || null,
    status,
    hospitalName: inv?.hospitalId?.name || "",
    visitDate: inv?.visitId?.date || inv?.visitId?.createdAt || null,
    visitReason: inv?.visitId?.reason || "",
    totalAmount,
    insuranceAmount,
    patientAmount,
    paidAmount,
    remainingAmount,
    bhyt: insuranceAmount > 0 || inv?.bhytInfo?.coverageRate
      ? { coverageRate: num(inv?.bhytInfo?.coverageRate) || null, cardLast4: card ? card.slice(-4) : null }
      : null,
    paidAt: inv?.paidAt || null,
    paymentMethod: inv?.paymentMethod || "",
    refund: inv?.status === "hoàn trả" || num(inv?.refundAmount) > 0
      ? { amount: num(inv?.refundAmount), reason: inv?.refundReason || "", at: inv?.refundedAt || null }
      : null,
    items,
  };
};

/** Hóa đơn của bệnh nhân, mới nhất trước; `unpaidTotal`: tổng phần bệnh nhân còn phải trả. */
export const listPatientInvoices = async (patientId, { limit } = {}) => {
  const n = Math.min(Math.max(parseInt(limit, 10) || MAX_LIMIT, 1), MAX_LIMIT);
  const rows = await Invoice.find({ patientId })
    .sort({ createdAt: -1 })
    .limit(n)
    .select("createdAt status totalAmount patientPayAmount paidAmount items bhytInfo.bhytAmount bhytInfo.coverageRate bhytInfo.cardNumber paidAt paymentMethod refundAmount refundReason refundedAt hospitalId visitId")
    .populate({ path: "hospitalId", select: "name", options: { bypassPatientIsolation: true } })
    .populate({ path: "visitId", select: "date createdAt reason", options: { bypassPatientIsolation: true } })
     // lọc tường minh theo đúng bệnh nhân (Single-Hospital)
    .lean();
  const invoices = rows.map(toPatientInvoice);
  const unpaidTotal = invoices
    .filter((i) => ["chờ thanh toán", "thanh toán một phần"].includes(i.status))
    .reduce((s, i) => s + Math.max(0, i.patientAmount - (i.paidAmount || 0)), 0);
  return { invoices, unpaidTotal };
};
