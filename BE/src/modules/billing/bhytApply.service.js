import { BhytInfo } from "./models/bhytInfo.model.js";
import { acquireDistributedLock, releaseDistributedLock } from "../../models/systemLock.model.js";
import { FEATURES } from "../../config/features.config.js";
import { isCardExpired, fmtDateVN } from "./bhytCard.util.js";
import { bhytCardLast4 } from "./bhytCrypto.util.js";
import { getPayOSLink, releasePayOSLink, markInvoicePaidByPayOS, inFlightMessage, MONEY_IN_FLIGHT } from "./payosLink.util.js";

const owedOf = (inv) => inv.patientPayAmount ?? ((inv.totalAmount || 0) - (inv.bhytInfo?.bhytAmount || 0));

/** Thẻ BHYT đang dùng của bệnh nhân (đã xác minh & còn hạn thì mới được trừ tiền) */
export const findActiveCard = (hospitalId, patientId) =>
  BhytInfo.findOne({ hospitalId, patientId, isActive: { $ne: false } }).sort({ updatedAt: -1 });

/**
 * Áp BHYT vào hóa đơn chờ thu (dùng chung: nút "Áp dụng BHYT" & tự áp khi phiếu thu sang quầy / trước khi thu).
 * Trả về { ok, code, message, data }. Không gửi response — nơi gọi tự xử lý.
 */
// Áp BHYT có khóa theo HÓA ĐƠN: thẻ và phần BHYT của hóa đơn được đọc lại TRONG khóa. Trước đây hai request áp
// cùng lúc cho một hóa đơn đọc thẻ và hóa đơn ở hai thời điểm khác nhau → lũy kế thẻ bị cộng trùng (QA C6).
// Hai hóa đơn khác nhau dùng chung thẻ vẫn do điều kiện cộng lũy kế (CAS trên usedThisYear) chặn.
const PRIOR_AUTH_DRUG_RE = /bevacizumab|avastin|\bbev\b/i;

const itemDisplayLabel = (item) => String(item?.description || item?.drugName || item?.name || "").trim();

const itemLineTotal = (item) => {
  if (!item) return 0;
  if (item.amount !== undefined && item.amount !== null) return Number(item.amount) || 0;
  if (item.totalPrice !== undefined && item.totalPrice !== null) return Number(item.totalPrice) || 0;
  return (Number(item.unitPrice || 0) * Number(item.quantity || 1)) || 0;
};

const cardHasValidPriorAuth = (priorAuthorizations = [], now = new Date()) =>
  Array.isArray(priorAuthorizations) &&
  priorAuthorizations.some((pa) => {
    const code = String(pa?.drugCode || "");
    const codeMatch = code && (code.toLowerCase().includes("bev") || PRIOR_AUTH_DRUG_RE.test(code));
    const notExpired = !pa?.expiresAt || new Date(pa.expiresAt) >= now;
    return codeMatch && notExpired;
  });

/**
 * TT 30/2018/TT-BYT: tính phần tiền đủ điều kiện hưởng BHYT từ danh sách dịch vụ/thuốc,
 * loại trừ thuốc đặc trị yêu cầu Prior Authorization (Bevacizumab/Avastin) nếu chưa được duyệt.
 */
export const computeBhytEligibleTotal = (
  items,
  { priorAuthApproved = false, priorAuthorizations = [], now = new Date() } = {}
) => {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) {
    return { eligibleTotal: 0, excludedItems: [], hasItems: false, priorAuthSatisfied: Boolean(priorAuthApproved) };
  }
  const priorAuthSatisfied = Boolean(priorAuthApproved) || cardHasValidPriorAuth(priorAuthorizations, now);
  let eligibleTotal = 0;
  const excludedItems = [];
  for (const item of list) {
    if (!item || item.isRefunded === true) continue;
    const label = itemDisplayLabel(item);
    const lineTotal = itemLineTotal(item);
    const requiresPriorAuth = item.requiresPriorAuth === true || PRIOR_AUTH_DRUG_RE.test(label);
    if (requiresPriorAuth && !priorAuthSatisfied) {
      excludedItems.push({
        name: label || "Thuốc đặc trị",
        description: label || "Thuốc đặc trị",
        totalPrice: lineTotal,
        amount: lineTotal,
        reason: "TT 30/2018: Thuốc yêu cầu duyệt hội chẩn/Prior Authorization trước khi hưởng BHYT.",
      });
      continue;
    }
    eligibleTotal += lineTotal;
  }
  return { eligibleTotal, excludedItems, hasItems: true, priorAuthSatisfied };
};

export const applyBhytCore = async (invoice, options = {}) => {
  const lockKey = `bhyt_apply_${invoice._id}`;
  const lock = await acquireDistributedLock(lockKey, { ttlSeconds: 30 });
  if (!lock.acquired) {
    return { ok: false, code: "APPLY_IN_PROGRESS", message: "Hóa đơn đang được áp BHYT ở một thao tác khác. Vui lòng đợi vài giây rồi thử lại." };
  }
  try {
    const fresh = await invoice.constructor
      .findById(invoice._id)
      .select("status totalAmount patientPayAmount orderCode payosLinks bhytInfo items")
      
      .lean();
    if (fresh) {
      invoice.status = fresh.status;
      invoice.totalAmount = fresh.totalAmount;
      invoice.patientPayAmount = fresh.patientPayAmount;
      invoice.orderCode = fresh.orderCode;
      invoice.payosLinks = fresh.payosLinks;
      invoice.bhytInfo = fresh.bhytInfo;
    }
    const itemsForCalc = (Array.isArray(invoice.items) && invoice.items.length > 0 ? invoice.items : fresh?.items) || [];
    const bhyt = options.bhyt?._id ? (await BhytInfo.findById(options.bhyt._id)) || options.bhyt : options.bhyt;
    return await applyBhytCoreUnlocked(invoice, { ...options, bhyt, itemsForCalc });
  } finally {
    await releaseDistributedLock(lockKey, lock.holder);
  }
};

const applyBhytCoreUnlocked = async (invoice, { bhyt = null, treatmentType, isOutOfNetwork = false, hasTransferForm = false, priorAuthApproved = false, itemsForCalc = null, auto = false } = {}) => {
  if (!["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) {
    return { ok: false, code: "NOT_PENDING", message: "Không thể chỉnh sửa hóa đơn đã thanh toán." };
  }
  const card = bhyt || (await findActiveCard(invoice.hospitalId, invoice.patientId));
  if (!card) return { ok: false, code: "NO_CARD", message: "Bệnh nhân chưa khai báo thẻ BHYT. Vui lòng khai báo thẻ ở bước Tiếp nhận trước khi áp dụng." };
  const effectiveTreatmentType = treatmentType || card.treatmentType || "outpatient";
  if (String(card.patientId) !== String(invoice.patientId)) return { ok: false, code: "WRONG_PATIENT", message: "Thẻ BHYT không thuộc bệnh nhân của hóa đơn này." };
  if (card.isActive === false) return { ok: false, code: "REPLACED", message: "Thẻ này đã được thay bằng thẻ mới. Vui lòng dùng thẻ đang hiệu lực của bệnh nhân." };
  if (isCardExpired(card.expiresAt)) return { ok: false, code: "EXPIRED", message: `Thẻ BHYT đã hết hạn từ ngày ${fmtDateVN(card.expiresAt)}. Bệnh nhân cần gia hạn thẻ hoặc tự chi trả.` };
  if (card.manuallyVerified !== true) return { ok: false, code: "UNVERIFIED", message: "Thẻ BHYT này chưa được lễ tân xác minh. Vui lòng mở mục Khai báo thẻ BHYT, đối chiếu thẻ gốc với CCCD rồi lưu lại trước khi áp dụng." };

  const totalAmount = invoice.totalAmount || 0;
  const effectiveOutOfNetwork = isOutOfNetwork || card.isOutOfNetwork;
  const effectiveTransferForm = hasTransferForm || card.hasTransferForm;
  let effectiveRate = card.coverageRate;
  if (effectiveOutOfNetwork && !effectiveTransferForm && effectiveTreatmentType === "outpatient") effectiveRate = 0;

  const explicitPriorAuth = Boolean(priorAuthApproved || invoice.bhytInfo?.priorAuthApproved);
  const { eligibleTotal, excludedItems, hasItems, priorAuthSatisfied } = computeBhytEligibleTotal(itemsForCalc ?? invoice.items, {
    priorAuthApproved: explicitPriorAuth,
    priorAuthorizations: card.priorAuthorizations || [],
  });
  const baseForBhyt = hasItems ? Math.min(totalAmount, eligibleTotal) : totalAmount;

  // Áp lại cho cùng hóa đơn (vd. đổi dịch vụ) → trả lại phần đã cộng vào lũy kế lần trước, tránh cộng dồn 2 lần
  const previous = String(invoice.bhytInfo?.bhytId || "") === String(card._id) ? (invoice.bhytInfo?.bhytAmount || 0) : 0;
  const usedBefore = Math.max(0, (card.usedThisYear || 0) - previous);
  const annualCap = card.annualCap || 72000000;
  const remainingCap = Math.max(0, annualCap - usedBefore);
  const bhytAmount = Math.min(Math.round(baseForBhyt * (effectiveRate / 100)), remainingCap);
  const patientAmount = totalAmount - bhytAmount;

  // Chốt chặn: bệnh nhân có thể đã quét mã VietQR (số tiền chưa trừ BHYT) trước khi áp BHYT
  const orderCodeAlreadyCredited = Array.isArray(invoice.creditedOrderCodes)
    && invoice.creditedOrderCodes.map(Number).includes(Number(invoice.orderCode));
  if (invoice.orderCode && !orderCodeAlreadyCredited) {
    const link = await getPayOSLink(invoice.orderCode);
    if (link.status === "PAID") {
      const fullPaid = link.amountPaid || owedOf(invoice);
      await markInvoicePaidByPayOS(invoice, "BHYT-Check", invoice.orderCode, fullPaid);
      // Đã trả đủ khi chưa trừ BHYT → phần BHYT đáng lẽ được hưởng phải hoàn lại cho bệnh nhân
      const shouldBe = bhytAmount;
      invoice.duplicatePayment = {
        flagged: true,
        detectedAt: new Date(),
        orderCode: Number(invoice.orderCode),
        amount: shouldBe,
        note: `Bệnh nhân đã chuyển khoản đủ ${fullPaid.toLocaleString("vi-VN")}đ qua VietQR trước khi áp BHYT (${effectiveRate}%) → cần hoàn phần BHYT ${shouldBe.toLocaleString("vi-VN")}đ cho bệnh nhân.`,
      };
      await invoice.save();
      return { ok: false, code: "PAID_BEFORE_BHYT", message: invoice.duplicatePayment.note };
    }
    if (MONEY_IN_FLIGHT.includes(link.status) || link.status === "UNKNOWN") {
      return { ok: false, code: "PAYOS_IN_FLIGHT", message: inFlightMessage(link.status) };
    }
    // Mã còn chờ → hủy để bệnh nhân không quét nhầm mã có số tiền cũ (trạng thái được lưu cùng hóa đơn bên dưới)
    await releasePayOSLink(invoice, "Áp dụng BHYT — số tiền thay đổi");
  }

  // Nếu trước đó hóa đơn từng áp một thẻ BHYT KHÁC, hoàn trả lại lũy kế đã giữ trên thẻ cũ
  const prevBhytId = invoice.bhytInfo?.bhytId ? String(invoice.bhytInfo.bhytId) : null;
  const prevBhytAmount = Number(invoice.bhytInfo?.bhytAmount || 0);
  if (prevBhytId && prevBhytId !== String(card._id) && prevBhytAmount > 0) {
    const oldCard = await BhytInfo.findById(prevBhytId);
    if (oldCard) {
      oldCard.usedThisYear = Math.max(0, (oldCard.usedThisYear || 0) - prevBhytAmount);
      await oldCard.save();
    }
  }

  invoice.bhytInfo = {
    bhytId: card._id,
    cardNumber: `****${bhytCardLast4(card)}`,
    coverageRate: effectiveRate,
    bhytAmount,
    patientCopayAmount: patientAmount,
    annualCap,
    usedThisYear: usedBefore + bhytAmount,
    isOutOfNetwork: effectiveOutOfNetwork,
    priorAuthorization: card.priorAuthorizations?.[0]?.approvalNumber || null,
    priorAuthApproved: priorAuthSatisfied,
    appliedOnTotal: totalAmount,
    autoApplied: auto,
  };
  invoice.patientPayAmount = patientAmount; // Bệnh nhân chỉ trả phần đồng chi trả

  // Cộng lũy kế có điều kiện: hai hóa đơn áp cùng lúc không được cùng dùng phần trần còn lại
  const readUsed = card.usedThisYear || 0;
  const reserved = await BhytInfo.updateOne(
    { _id: card._id, usedThisYear: readUsed === 0 ? { $in: [0, null] } : readUsed },
    { $set: { usedThisYear: usedBefore + bhytAmount, invoiceId: invoice._id } }
  );
  if (!reserved.matchedCount) {
    return { ok: false, code: "CAP_CHANGED", message: "Hạn mức BHYT của thẻ vừa thay đổi do một hóa đơn khác. Vui lòng áp lại." };
  }
  try {
    await invoice.save();
  } catch (err) {
    await BhytInfo.updateOne({ _id: card._id }, { $set: { usedThisYear: readUsed } });
    throw err;
  }
  card.invoiceId = invoice._id;
  card.usedThisYear = usedBefore + bhytAmount;

  return {
    ok: true,
    data: {
      invoiceId: invoice._id,
      totalAmount,
      eligibleTotal: baseForBhyt,
      bhytAmount,
      patientCopayAmount: patientAmount,
      coverageRate: effectiveRate,
      excludedPriorAuthItems: excludedItems,
    },
  };
};

/**
 * Tự áp BHYT nếu bệnh nhân có thẻ hợp lệ (đã xác minh, còn hạn) mà hóa đơn chưa áp, hoặc đã áp trên tổng tiền cũ.
 * Thẻ chưa xác minh / hết hạn → không áp, trả lý do để quầy thu ngân biết.
 */
export const autoApplyBhytIfEligible = async (invoice) => {
  if (!FEATURES.ENABLE_OUT_OF_SCOPE) return { applied: false, code: "OUT_OF_SCOPE" };
  if (!invoice || !["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) return { applied: false };
  const upToDate = invoice.bhytInfo?.bhytId && invoice.bhytInfo?.appliedOnTotal === invoice.totalAmount;
  if (upToDate) return { applied: false, upToDate: true };
  const card = await findActiveCard(invoice.hospitalId, invoice.patientId);
  if (!card) return { applied: false };
  const res = await applyBhytCore(invoice, { bhyt: card, treatmentType: card.treatmentType || "outpatient", auto: true });
  return res.ok ? { applied: true, ...res.data } : { applied: false, code: res.code, reason: res.message };
};

/**
 * Tổng tiền hóa đơn vừa thay đổi (thêm/bớt dịch vụ, thuốc, giường) → tính lại phần BHYT:
 *  - thẻ còn hợp lệ → áp lại theo tổng mới (không cộng dồn lũy kế)
 *  - không áp lại được (thẻ hết hạn / chưa xác minh / đã thay) → gỡ phần BHYT cũ đã sai số tiền, trả lại lũy kế cho thẻ
 */
export const reconcileBhytAfterTotalChange = async (invoice) => {
  if (!FEATURES.ENABLE_OUT_OF_SCOPE) return { applied: false, code: "OUT_OF_SCOPE" };
  const auto = await autoApplyBhytIfEligible(invoice);
  if (!auto.applied && !auto.upToDate && invoice.bhytInfo?.bhytId && invoice.bhytInfo.appliedOnTotal !== invoice.totalAmount
      && !["PAID_BEFORE_BHYT", "PAYOS_IN_FLIGHT", "APPLY_IN_PROGRESS", "NOT_PENDING"].includes(auto.code)) { // đang áp ở thao tác khác: không gỡ BHYT
    const card = await BhytInfo.findById(invoice.bhytInfo.bhytId);
    if (card) {
      card.usedThisYear = Math.max(0, (card.usedThisYear || 0) - (invoice.bhytInfo.bhytAmount || 0));
      await card.save();
    }
    invoice.bhytInfo = undefined;
    invoice.patientPayAmount = undefined;
    await invoice.save();
  }
  return auto;
};
