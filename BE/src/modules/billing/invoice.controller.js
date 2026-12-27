import { Invoice } from "./models/invoice.model.js";
import { acquireDistributedLock, releaseDistributedLock } from "../../models/systemLock.model.js";
import { Visit } from "../../models/visit.model.js";
import { Hospital } from "../hospital/models/hospital.model.js";
import { MedicalRecord } from "../emr/models/medicalRecord.model.js";
import { EMRVersion } from "../emr/models/emrVersion.model.js";
import payos from "../../utils/payos.js";
import { User } from "../auth/models/user.model.js";
import { Drug } from "../pharmacy/models/drug.model.js";
import { Prescription } from "../pharmacy/models/prescription.model.js";
import { deductDrugStockFEFO, restockDrugBatch } from "../pharmacy/services/batchStock.service.js";
import { executeWithTransaction } from "../../utils/transaction.util.js";
import { recordAuditLog, AUDIT_ACTIONS } from "../../services/auditLog.service.js";
import { hasFreshStepUp } from "../../services/stepUp.service.js";
import { buildServiceItems, hasVitals } from "./servicePricing.util.js";
import { resolvePatientNotificationEmail, sendRefundEmail } from "../../services/email.service.js";
import { autoApplyBhytIfEligible, reconcileBhytAfterTotalChange } from "./bhytApply.service.js";
import { syncPrescriptionDrugs, dispenseAndCloseVisit, finalizeReceivedPayment, syncVisitAfterPayment } from "./prescriptionBilling.service.js";
import { publishQueueEvent } from "../../services/queueEvents.service.js";
import { BhytInfo } from "./models/bhytInfo.model.js";
import { releasePayOSLink, getPayOSLink, allOrderCodes, setLinkStatus, inFlightMessage, markInvoicePaidByPayOS, MONEY_IN_FLIGHT, PAYOS_LINK_TTL_MINUTES } from "./payosLink.util.js";

import { createNotificationInternal } from "../../controllers/notification.controller.js";
import { tenantStorage } from "../../middlewares/tenant.middleware.js";

const UNDERPAID_PAYOS_MSG =
  "Mã VietQR trước đã nhận một phần tiền (chuyển sang 'Thanh toán một phần'). Vui lòng kiểm tra số tiền còn thiếu và thao tác lại.";

const isOrderCodeAlreadyCredited = (invoice) =>
  Boolean(invoice?.orderCode)
  && Array.isArray(invoice.creditedOrderCodes)
  && invoice.creditedOrderCodes.map(Number).includes(Number(invoice.orderCode));

const respondPaidOrUnderpaidPayos = async (res, invoice, source, amountPaid, alreadyPaidMessage) => {
  const payRes = await markInvoicePaidByPayOS(invoice, source, invoice.orderCode, amountPaid);
  if (payRes === "underpaid" || (!payRes && invoice.status === "thanh toán một phần")) {
    if (!payRes && invoice.orderCode) {
      await Invoice.updateOne({ _id: invoice._id }, { $unset: { orderCode: 1 } }).catch(() => {});
      invoice.orderCode = undefined;
    }
    return res.status(409).json({
      code: "PAYOS_UNDERPAID",
      underpaid: true,
      alreadyPaid: false,
      message: UNDERPAID_PAYOS_MSG,
      invoice,
    });
  }
  return res.status(409).json({ message: alreadyPaidMessage, alreadyPaid: true });
};

/**
 * Hàm trừ kho dùng chung cho toàn bộ các luồng thanh toán (payInvoice, createAndPayInvoice, handlePayOSWebhook)
 * Đảm bảo:
 * 1. Trừ kho THEO LÔ nguyên tắc FEFO (UC-PHA-07): lô hết hạn sớm xuất trước,
 *    lô đã hết hạn bị loại khỏi xuất; guard đồng thời + thử lại trong service.
 * 2. Ghi nguồn lô đã xuất lên từng dòng hóa đơn (item.batches) để hoàn tiền
 *    trước khi phát thuốc hoàn vị về ĐÚNG lô cũ (UC-PHA-06).
 * 3. Hỗ trợ truyền session trong transaction ACID.
 */
export const deductStockForInvoice = async ({ invoice, session = null, performedBy = null, reason = "" }) => {
  // 1. Nếu toàn bộ hóa đơn đã trừ kho hoặc không còn thuốc cần trừ
  if (invoice.stockDeductionStatus === "DEDUCTED") {
    return { success: true, deductedItems: [], isAlreadyDeducted: true };
  }

  // 2. Lọc các dòng thuốc chưa xuất phát vật lý (loại trừ các dòng đã DISPENSED ở ca cấp cứu)
  const drugItems = (invoice.items || []).filter(it => it.type === 'drug' && it.quantity > 0 && it.dispenseStatus !== 'DISPENSED');
  if (drugItems.length === 0) {
    return { success: true, deductedItems: [], isAlreadyDeducted: true };
  }

  const deductedItems = [];

  for (const item of drugItems) {
    const qty = Number(item.quantity) || 1;
    let findQuery = {};
    if (invoice.hospitalId) {
      findQuery.hospitalId = invoice.hospitalId;
    }

    if (item.drugId) {
      findQuery._id = item.drugId;
    } else {
      const escapedName = (item.drugName || item.description || "").replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      findQuery.name = new RegExp(`^${escapedName}$`, "i");
    }

    // Kiểm tra thuốc có tồn tại trong danh mục không
    const drugDoc = await Drug.findOne(findQuery).session(session || null);
    if (!drugDoc) {
      return {
        success: false,
        code: "DRUG_NOT_FOUND",
        error: `Thuốc '${item.drugName || item.description}' không tồn tại trong danh mục dược phẩm của bệnh viện.`,
        failedItem: item
      };
    }

    // 1. Trừ kho theo LÔ nguyên tắc FEFO (UC-PHA-07): lô hết hạn sớm xuất trước,
    //    lô đã hết hạn bị loại; guard đồng thời + vòng thử lại nằm trong service.
    //    Đồng thời ghi nguồn lô đã xuất lên dòng hóa đơn (item.batches) để hoàn
    //    tiền trước khi phát thuốc trả về ĐÚNG lô cũ (UC-PHA-06).
    const deductRes = await deductDrugStockFEFO({
      drugId: drugDoc._id,
      qty,
      performedBy,
      reason: reason || `Xuất thuốc theo hóa đơn ${invoice._id}`,
      type: "dispense",
      invoiceId: invoice._id,
      visitId: invoice.visitId || null,
      session,
    });

    if (!deductRes.ok) {
      return {
        success: false,
        code: deductRes.code,
        error: deductRes.code === "DRUG_NOT_FOUND"
          ? `Thuốc '${item.drugName || item.description}' không tồn tại trong danh mục dược phẩm của bệnh viện.`
          : deductRes.error,
        failedItem: item
      };
    }

    // Ghi nguồn lô đã xuất lên dòng hóa đơn để hoàn vị đúng lô khi refund
    if ((deductRes.breakdown || []).length > 0) {
      item.batches = deductRes.breakdown.map((b) => ({ batchNumber: b.batchNumber, quantity: b.quantity }));
    }

    deductedItems.push({
      drugId: drugDoc._id,
      name: drugDoc.name,
      quantity: qty,
      balanceAfter: deductRes.balanceAfter,
      batches: item.batches || [],
    });
  }

  return { success: true, deductedItems };
};

const totalOwedOf = (inv) => Math.max(0, Math.round(inv.patientPayAmount ?? ((inv.totalAmount || 0) - (inv.bhytInfo?.bhytAmount || 0))));
const remainingOwedOf = (inv) => Math.max(0, totalOwedOf(inv) - Math.round(Number(inv.paidAmount) || 0));

const revertAppliedBhytOnAbort = async (inv) => {
  try {
    const bhytId = inv?.bhytInfo?.bhytId;
    const bhytAmt = Math.round(Number(inv?.bhytInfo?.bhytAmount) || 0);
    if (bhytId && bhytAmt > 0) {
      await BhytInfo.updateOne(
        { _id: bhytId, usedThisYear: { $gte: bhytAmt } },
        { $inc: { usedThisYear: -bhytAmt } }
      );
    }
  } catch (_) { /* best-effort rollback */ }
};

// @desc    Lễ tân tạo hóa đơn và thanh toán
// @route   POST /api/v1/invoices/visit/:visitId
// @access  Private (Receptionist, Admin)
const PAYMENT_METHOD_INPUTS = ["tiền mặt", "cash", "chuyển khoản", "transfer"];

// Bấm 2 lần "tạo và thu tiền": khóa theo lượt khám để chỉ tạo một hóa đơn và trừ kho một lần
export const createAndPayInvoice = async (req, res) => {
  if (!PAYMENT_METHOD_INPUTS.includes(req.body?.paymentMethod)) {
    return res.status(400).json({ success: false, message: "Vui lòng chọn phương thức thanh toán: tiền mặt hoặc chuyển khoản." });
  }
  const lockKey = `create_pay_${String(req.params.visitId)}`;
  const lock = await acquireDistributedLock(lockKey, { ttlSeconds: 60 });
  if (!lock.acquired) return res.status(409).json({ success: false, message: "Lượt khám đang được thu tiền ở phiên khác. Vui lòng tải lại." });
  try {
    return await createAndPayInvoiceLocked(req, res);
  } finally {
    await releaseDistributedLock(lockKey, lock.holder);
  }
};

const createAndPayInvoiceLocked = async (req, res) => {
  let targetInvoice = null;
  let createdFresh = false;
  let bhytAuto = null;
  try {
    const { visitId } = req.params;
    const { paymentMethod } = req.body;

    const visit = await Visit.findById(visitId);
    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám" });

    if (!["admin", "system_admin"].includes(req.user.role) && visit.hospitalId.toString() !== req.user.hospitalId) {
      return res.status(403).json({ message: "Không có quyền" });
    }

    // [LOGIC-01 FIX] Ưu tiên hóa đơn đang chờ / trả một phần mới nhất; chỉ từ chối nếu hóa đơn mới nhất đã tất toán/hoàn trả
    const existingInvoice =
      (await Invoice.findOne({ visitId, status: { $in: ["chờ thanh toán", "thanh toán một phần"] } }).sort({ createdAt: -1 })) ||
      (await Invoice.findOne({ visitId, status: { $ne: "hủy" } }).sort({ createdAt: -1 }));
    if (existingInvoice && !["chờ thanh toán", "thanh toán một phần"].includes(existingInvoice.status)) {
      return res.status(400).json({ message: "Lượt khám này đã có hóa đơn đã được thanh toán." });
    }

    const effectiveHospitalId = req.user.hospitalId || visit.hospitalId;
    const hospital = await Hospital.findById(effectiveHospitalId);
    const examFee = hospital?.pricing?.examFee ?? 150000;
    const mriFee = hospital?.pricing?.mriFee ?? 1500000;
    const aiFee = hospital?.pricing?.aiFee ?? 200000;

    // Xây dựng items dịch vụ khám lâm sàng và hình ảnh (giữ lại các dịch vụ khác như xét nghiệm/giường từ hóa đơn chờ thu nếu có)
    const preservedItems = existingInvoice && ["chờ thanh toán", "thanh toán một phần"].includes(existingInvoice.status)
      ? (existingInvoice.items || []).filter((it) => !["exam", "mri", "ai", "drug"].includes(it.type))
      : [];
    let items = [{ description: "Khám bệnh", amount: examFee, type: "exam" }];
    if (visit.mriOrder && visit.mriOrder.orderedAt && !visit.mriCancelReason) {
      items.push({ description: "Chụp MRI", amount: mriFee, type: "mri" });
      if (visit.mriOrder.requestAiAnalysis) {
        items.push({ description: "Phân tích AI hỗ trợ sàng lọc", amount: aiFee, type: "ai" });
      }
    }
    items.push(...preservedItems);

    if (existingInvoice && ["chờ thanh toán", "thanh toán một phần"].includes(existingInvoice.status) && existingInvoice.orderCode) {
      const released = await releasePayOSLink(existingInvoice, "Thu tiền trực tiếp tại quầy");
      if (released.status === "PAID") {
        return respondPaidOrUnderpaidPayos(res, existingInvoice, "Check", released.amountPaid, "Hóa đơn này đã được thanh toán qua VietQR trước đó.");
      }
      if (MONEY_IN_FLIGHT.includes(released.status) || released.status === "UNKNOWN") {
        return res.status(409).json({ code: "PAYOS_IN_FLIGHT", message: inFlightMessage(released.status) });
      }
    }

    // [LOGIC-02 FIX] Thêm visitId scope để tránh lấy nhầm đơn thuốc của ca khám khác
    const prescription = await Prescription.findOne({
      patient_id: visit.patientId,
      $or: [
        { visitId: visit._id },                              // scope chính xác theo visitId
        { visitId: null, createdAt: { $gte: visit.createdAt } } // fallback cho đơn thuốc cũ chưa có visitId
      ],
      isBilled: { $ne: true }
    });

    const hasPrescriptionDrugs = Boolean(prescription && prescription.drugs && prescription.drugs.length > 0);
    if (hasPrescriptionDrugs) {
      const escapeDrugName = (str) => (str || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const drugNames = prescription.drugs.map(d => new RegExp(`^${escapeDrugName(d.name)}$`, "i"));
      const dbDrugs = await Drug.find({
        hospitalId: effectiveHospitalId,
        name: { $in: drugNames }
      });

      for (const pDrug of prescription.drugs) {
        const pDrugRegex = new RegExp(`^${escapeDrugName(pDrug.name)}$`, "i");
        const dbDrug = dbDrugs.find(d => pDrugRegex.test(d.name));

        // Kiểm tra tồn kho trước khi thanh toán
        if (dbDrug && dbDrug.stock && dbDrug.stock.quantity < pDrug.quantity) {
          return res.status(400).json({
            message: `Thuốc '${pDrug.name}' không đủ tồn kho (Hiện có: ${dbDrug.stock.quantity}, Cần: ${pDrug.quantity}).`
          });
        }

        const unitPrice = dbDrug ? dbDrug.price : 0;
        const totalDrugPrice = unitPrice * pDrug.quantity;

        items.push({
          description: `Thuốc: ${pDrug.name} (SL: ${pDrug.quantity} ${pDrug.unit || 'Viên'})`,
          amount: totalDrugPrice,
          type: "drug",
          drugId: dbDrug ? dbDrug._id : null,
          drugName: pDrug.name,
          quantity: pDrug.quantity,
          unitPrice: unitPrice,
          unit: pDrug.unit || dbDrug?.stock?.unit || 'Viên',
          dosage: pDrug.dosage || null
        });
      }
    }

    const totalAmount = items.reduce((sum, item) => sum + item.amount, 0);
    if (existingInvoice && ["chờ thanh toán", "thanh toán một phần"].includes(existingInvoice.status)) {
      existingInvoice.items = items;
      existingInvoice.totalAmount = totalAmount;
      await existingInvoice.save();
      targetInvoice = existingInvoice;
    } else {
      targetInvoice = new Invoice({
        hospitalId: effectiveHospitalId,
        patientId: visit.patientId,
        visitId,
        items,
        totalAmount,
        status: "chờ thanh toán",
        stockDeductionStatus: "PENDING",
        paymentMethod: "",
      });
      await targetInvoice.save();
      createdFresh = true;
    }

    // Tự động tính / tính lại BHYT theo tổng mới trước khi tất toán & ghi paidAmount (BILL-13)
    if (["chờ thanh toán", "thanh toán một phần"].includes(targetInvoice.status)) {
      bhytAuto = await reconcileBhytAfterTotalChange(targetInvoice);
      if (bhytAuto.code === "PAID_BEFORE_BHYT" || bhytAuto.code === "PAYOS_IN_FLIGHT" || bhytAuto.code === "APPLY_IN_PROGRESS") {
        return res.status(409).json({ code: bhytAuto.code, message: bhytAuto.reason });
      }
      targetInvoice = (await Invoice.findById(targetInvoice._id)) || targetInvoice;
    }

    const finalOwed = totalOwedOf(targetInvoice);
    const coveredByBhyt = finalOwed <= 0 && (targetInvoice.bhytInfo?.bhytAmount || 0) > 0;
    let mappedMethod = coveredByBhyt ? "BHYT chi trả" : "tiền mặt";
    if (!coveredByBhyt && (paymentMethod === "transfer" || paymentMethod === "chuyển khoản")) {
      mappedMethod = "chuyển khoản";
    }

    let invoice;
    await executeWithTransaction(async (session) => {
      const sessOpts = session ? { session } : {};
      targetInvoice.status = "đã thanh toán";
      targetInvoice.paymentMethod = mappedMethod;
      targetInvoice.paidAt = new Date();
      targetInvoice.paidAmount = finalOwed;

      if (hasPrescriptionDrugs) {
        const stockRes = await deductStockForInvoice({
          invoice: targetInvoice,
          session,
          performedBy: req.user.id,
          reason: `Kê đơn viện phí lượt khám ${visit._id}`
        });
        if (!stockRes.success) {
          throw new Error(stockRes.error);
        }
        targetInvoice.stockDeductionStatus = "DEDUCTED";
      }

      await targetInvoice.save(sessOpts);
      invoice = targetInvoice;

      if (hasPrescriptionDrugs && prescription) {
        prescription.isBilled = true;
        prescription.invoiceId = invoice._id;
        await prescription.save(sessOpts);
      }

      await syncVisitAfterPayment(visit, invoice._id, sessOpts);
    });

    publishQueueEvent(effectiveHospitalId, { type: "visit.updated" });
    return res.status(201).json({ message: "Thanh toán thành công", invoice, bhytAuto });
  } catch (error) {
    if (bhytAuto?.applied && targetInvoice) {
      await revertAppliedBhytOnAbort(targetInvoice);
    }
    if (createdFresh && targetInvoice?._id) {
      await Invoice.deleteOne({ _id: targetInvoice._id }).catch(() => {});
    }
    if (["STOCK_SHORTAGE", "DRUG_NOT_FOUND"].includes(error?.code) || /không đủ tồn kho|không tồn tại trong danh mục/i.test(error?.message || "")) {
      return res.status(400).json({ code: error.code || "DRUG_SHORTAGE", message: error.message });
    }
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Lấy danh sách hóa đơn
// @route   GET /api/v1/invoices
// @access  Private (Receptionist, Admin)
export const getInvoices = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) {
      return res.status(403).json({ message: "Bạn chưa được gán vào bệnh viện nào." });
    }

    const { status } = req.query;
    let filter = { hospitalId };
    if (status) {
      filter.status = status;
    }

    // Phân trang tùy chọn (?limit, ?page, tối đa 500/trang); không truyền thì giữ nguyên hành vi cũ cho FE hiện tại
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 0, 0), 500);
    const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
    let query = Invoice.find(filter)
      .populate("patientId", "email profile")
      .populate("visitId", "reason status")
      .sort({ createdAt: -1 })
      .lean();
    if (limit) query = query.skip((page - 1) * limit).limit(limit);
    const invoices = await query;

    res.status(200).json(limit ? { invoices, page, limit, total: await Invoice.countDocuments(filter) } : { invoices });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Receptionist thanh toán hóa đơn chờ thanh toán
// @route   PUT /api/v1/invoices/:id/pay
// @access  Private (Receptionist, Admin)
export const payInvoice = async (req, res) => {
  let lockedId = null; // khóa chống thu 2 lần cùng lúc
  try {
    const { id } = req.params;
    const { paymentMethod } = req.body;

    const invoice = await Invoice.findById(id);
    if (!invoice) return res.status(404).json({ message: "Không tìm thấy hóa đơn" });
    if (!["admin", "system_admin"].includes(req.user.role) && invoice.hospitalId && invoice.hospitalId.toString() !== req.user.hospitalId) {
      return res.status(403).json({ message: "Không có quyền thao tác" });
    }

    // Chỉ thu tiền hóa đơn đang chờ (đã thanh toán / đã hoàn trả / đã hủy thì không thu lại)
    if (invoice.status === "đang xử lý") {
      return res.status(400).json({
        message: "Hóa đơn đã nhận tiền nhưng đang kẹt ở trạng thái 'đang xử lý' (lỗi trừ kho) — vui lòng xử lý theo luồng hóa đơn kẹt (nhập kho bù hoặc hoàn tiền), không thu lại.",
      });
    }
    if (!["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) {
      return res.status(400).json({ message: `Hóa đơn đang ở trạng thái "${invoice.status}" — không thể thu tiền.` });
    }
    // Khóa nguyên tử: chỉ 1 yêu cầu thu tiền được xử lý tại một thời điểm (khóa tự hết sau 60 giây nếu lỗi giữa chừng)
    const lock = await Invoice.updateOne(
      { _id: invoice._id, status: { $in: ["chờ thanh toán", "thanh toán một phần"] }, $or: [{ payLock: null }, { payLock: { $lt: new Date(Date.now() - 60 * 1000) } }] },
      { $set: { payLock: new Date() } }
    );
    if (!lock.modifiedCount) {
      return res.status(409).json({ message: "Hóa đơn đang được xử lý thanh toán ở một yêu cầu khác. Vui lòng tải lại để xem trạng thái." });
    }
    lockedId = invoice._id;

    // Bệnh nhân có thẻ BHYT hợp lệ mà hóa đơn chưa áp (hoặc áp trên tổng cũ) → tự áp trước khi thu
    if (["chờ thanh toán", "thanh toán một phần"].includes(invoice.status) && (["admin", "system_admin"].includes(req.user.role) || String(invoice.hospitalId) === String(req.user.hospitalId))) {
      const auto = await autoApplyBhytIfEligible(invoice);
      // APPLY_IN_PROGRESS: BHYT đang được áp ở thao tác khác → chưa thu, tránh thu đủ tiền khi phần BHYT sắp trừ
      if (auto.code === "PAID_BEFORE_BHYT" || auto.code === "PAYOS_IN_FLIGHT" || auto.code === "APPLY_IN_PROGRESS") {
        return res.status(409).json({ code: auto.code, message: auto.reason });
      }
      if (auto.applied && paymentMethod !== "bhyt") {
        return res.status(409).json({
          code: "BHYT_AUTO_APPLIED",
          message: auto.patientCopayAmount > 0
            ? `Hệ thống vừa tự áp BHYT (${auto.coverageRate}%): bệnh nhân chỉ còn trả ${auto.patientCopayAmount.toLocaleString("vi-VN")}đ. Kiểm tra lại số tiền rồi thu.`
            : `Hệ thống vừa tự áp BHYT (${auto.coverageRate}%): BHYT chi trả toàn bộ, bệnh nhân không phải trả tiền.`,
          bhyt: auto,
        });
      }
    }

    // BHYT chi trả 100%: bệnh nhân không phải trả gì → ghi nhận "đã thanh toán" bằng BHYT (không thu tiền mặt / QR)
    // Hóa đơn 0đ nhờ BHYT (kể cả khi lễ tân bấm "thu tiền mặt") → ghi nhận bằng BHYT, không ghi là tiền mặt
    const owedNow = remainingOwedOf(invoice);
    const coveredByBhyt = paymentMethod === "bhyt" || (owedNow <= 0 && (invoice.bhytInfo?.bhytAmount || 0) > 0);
    if (coveredByBhyt) {
      if (!(invoice.bhytInfo?.bhytAmount > 0) || owedNow > 0) {
        return res.status(400).json({ message: "Chỉ hóa đơn được BHYT chi trả 100% (bệnh nhân trả 0đ) mới được xác nhận thanh toán bằng BHYT." });
      }
    }

    if (!["admin", "system_admin"].includes(req.user.role) && invoice.hospitalId.toString() !== req.user.hospitalId) {
      return res.status(403).json({ message: "Không có quyền thao tác" });
    }

    // Đồng bộ tiền thuốc theo đơn trước khi hủy mã QR hoặc thu tiền — số tiền thu phải khớp với số lễ tân đang thấy trên hóa đơn
    const drugSync = await syncPrescriptionDrugs(invoice);
    if (drugSync.shortages.length) {
      return res.status(400).json({ code: "DRUG_SHORTAGE", message: drugSync.shortages.join(" ") });
    }
    if (drugSync.changed) {
      if (invoice.orderCode) {
        await releasePayOSLink(invoice, "Đơn thuốc vừa được cộng vào hóa đơn");
      }
      await invoice.save();
      await reconcileBhytAfterTotalChange(invoice); // tổng mới → tính lại phần BHYT (nếu có thẻ hợp lệ)
      const owedAfter = invoice.patientPayAmount ?? (invoice.totalAmount - (invoice.bhytInfo?.bhytAmount || 0));
      return res.status(409).json({
        code: "DRUGS_ADDED",
        message: `Đơn thuốc vừa được cộng vào hóa đơn: tổng mới ${invoice.totalAmount.toLocaleString("vi-VN")}đ, bệnh nhân trả ${owedAfter.toLocaleString("vi-VN")}đ. Kiểm tra lại số tiền rồi thu.`,
      });
    }

    // Hóa đơn từng tạo mã VietQR: kiểm tra trước khi thu bằng cách khác để không thu trùng
    if (["chờ thanh toán", "thanh toán một phần"].includes(invoice.status) && invoice.orderCode) {
      if (isOrderCodeAlreadyCredited(invoice)) {
        invoice.orderCode = undefined;
      } else {
        const current = await getPayOSLink(invoice.orderCode);
        setLinkStatus(invoice, invoice.orderCode, current.status);
        if (current.status === "PAID") {
          return respondPaidOrUnderpaidPayos(
            res,
            invoice,
            "Check",
            current.amountPaid,
            "Hóa đơn này đã được thanh toán qua VietQR trước đó. Hệ thống đã cập nhật trạng thái 'Đã thanh toán' — không thu thêm."
          );
        }
        if (MONEY_IN_FLIGHT.includes(current.status)) {
          await invoice.save();
          return res.status(409).json({ code: "PAYOS_IN_FLIGHT", message: inFlightMessage(current.status) });
        }
        // Mã còn chờ (hoặc không kiểm tra được): lễ tân phải hỏi bệnh nhân đã chuyển khoản chưa rồi mới thu
        if (["PENDING", "UNKNOWN"].includes(current.status) && req.body.confirmNoTransfer !== true && !coveredByBhyt) {
          const entry = (invoice.payosLinks || []).find((l) => Number(l.orderCode) === Number(invoice.orderCode));
          const at = entry?.createdAt ? new Date(entry.createdAt).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" }) : "trước đó";
          return res.status(409).json({
            code: "PAYOS_LINK_PENDING",
            message: `Hóa đơn đang có mã VietQR tạo lúc ${at} chờ thanh toán. Hãy hỏi bệnh nhân đã chuyển khoản theo mã này chưa trước khi thu tiền mặt.`,
          });
        }
        await releasePayOSLink(invoice, coveredByBhyt ? "Hóa đơn được BHYT chi trả 100%" : "Đã thu tiền tại quầy");
      }
    }

    let mappedMethod = coveredByBhyt ? "BHYT chi trả" : "tiền mặt";
    if (paymentMethod === "transfer" || paymentMethod === "chuyển khoản") {
      mappedMethod = "chuyển khoản";
    }
    invoice.status = "đã thanh toán";
    invoice.paymentMethod = mappedMethod;
    invoice.paidAt = new Date();
    invoice.paidAmount = totalOwedOf(invoice);

    // Trừ kho thuốc theo lô FEFO + đóng lượt khám + lưu hóa đơn trong cùng một giao dịch.
    // Chưa nhận tiền nên thiếu kho → dừng, không thu (lễ tân báo dược sĩ / bác sĩ đổi thuốc)
    try {
      await executeWithTransaction(async (session) => {
        await dispenseAndCloseVisit(invoice, { userId: req.user.id, session, reason: `Thanh toán hóa đơn ${invoice._id} (${mappedMethod})` });
        await invoice.save(session ? { session } : {});
      });
      publishQueueEvent(invoice.hospitalId, { type: "visit.updated" });
    } catch (stockErr) {
      if (["STOCK_SHORTAGE", "DRUG_NOT_FOUND"].includes(stockErr.code)) {
        return res.status(400).json({ code: "DRUG_SHORTAGE", message: stockErr.message });
      }
      throw stockErr;
    }

    // ── Ghi nhận Lịch sử sửa đổi bệnh án (Audit Trail / EMR Version) ──
    try {
      const patientUser = await User.findById(invoice.patientId);
      if (patientUser) {
        const medicalId = patientUser.profile?.medicalId;
        const patientName = patientUser.profile?.name || patientUser.profile?.fullName;
        
        let query = { hospitalId: invoice.hospitalId };
        if (medicalId) {
          query.$or = [{ patientId: medicalId }, { patientId: invoice.patientId.toString() }, { userId: invoice.patientId }];
        } else {
          query.$or = [{ patientId: invoice.patientId.toString() }, { userId: invoice.patientId }];
        }
        
        let medicalRecord = await MedicalRecord.findOne(query);

        if (medicalRecord) {
          const nextVersion = (medicalRecord.currentVersion || 1) + 1;
          
          const changes = {
            paymentStatus: {
              old: "Chờ thanh toán",
              new: `Đã xác nhận thanh toán thành công cho bệnh nhân (Mã HS: ${medicalId || 'N/A'}, ID: ${invoice.patientId}) bởi Điều dưỡng / Lễ tân (ID: ${req.user.id})`
            }
          };

          const emrVersion = new EMRVersion({
            medicalRecordId: medicalRecord._id,
            version: medicalRecord.currentVersion || 1,
            modifiedBy: `${req.user?.profile?.name || req.user?.email || "Điều dưỡng / Lễ tân"} (ID: ${req.user?.id})`,
            changes,
          });
          
          await emrVersion.save();
          medicalRecord.currentVersion = nextVersion;
          await medicalRecord.save();
          console.log(`[Audit Log] Created EMRVersion v${nextVersion - 1} for payment confirmation by ${req.user?.id}.`);
        }
      }
    } catch (auditError) {
      // Log audit error but don't fail the payment request
      console.error("Lỗi ghi nhận lịch sử sửa đổi bệnh án khi thanh toán:", auditError);
    }

    res.status(200).json({ message: "Thanh toán hóa đơn thành công", invoice });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  } finally {
    if (lockedId) await Invoice.updateOne({ _id: lockedId }, { $set: { payLock: null } }).catch(() => {});
  }
};
// @desc    Điều dưỡng tạo hóa đơn chờ thanh toán (từ phiếu thu viện phí)
// @route   POST /api/v1/invoices/pending
// @access  Private (Nurse, Admin)
export const createPendingInvoice = async (req, res) => {
  try {
    const { visitId, notes } = req.body;

    // Phiếu thu luôn gắn với 1 lượt khám và chỉ lập khi đã đo sinh hiệu + đã chỉ định dịch vụ
    if (!visitId) {
      return res.status(400).json({ message: "Phiếu thu phải gắn với một lượt khám. Vui lòng mở bệnh nhân từ Hàng chờ / Lượt khám hôm nay." });
    }
    const visit = await Visit.findById(visitId);
    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám." });
    if (!["admin", "system_admin"].includes(req.user.role) && String(visit.hospitalId) !== String(req.user.hospitalId)) {
      return res.status(403).json({ message: "Không có quyền thao tác lượt khám này." });
    }
    if (!hasVitals(visit)) {
      return res.status(400).json({ message: "Chưa nhập sinh hiệu. Vui lòng hoàn thành tab Khám bệnh trước khi lập phiếu thu." });
    }
    const services = visit.serviceOrder?.services || [];
    if (!services.length) {
      return res.status(400).json({ message: "Chưa có phiếu chỉ định. Vui lòng hoàn thành tab Chỉ định trước khi lập phiếu thu." });
    }

    // Giá tính theo bảng giá bệnh viện (bỏ qua số tiền gửi từ màn hình)
    const hospital = await Hospital.findById(visit.hospitalId).lean();
    const serviceItems = buildServiceItems(services, hospital?.pricing);

    // Mỗi lượt khám chỉ 1 hóa đơn đang hoạt động / đã thu: đã có hóa đơn đã thanh toán, đang xử lý, hoặc trả một phần → không tạo hóa đơn thứ 2 làm mồ côi hóa đơn cũ
    const existingSettledOrPartial = await Invoice.findOne({
      visitId: visit._id,
      status: { $in: ["đã thanh toán", "đang xử lý", "thanh toán một phần"] },
    }).lean();
    if (existingSettledOrPartial) {
      const statusMsg = existingSettledOrPartial.status === "đã thanh toán"
        ? "Lượt khám này đã được thanh toán. Dịch vụ phát sinh thêm cần lập hóa đơn bổ sung ở quầy thu ngân."
        : `Lượt khám này đang có hóa đơn ở trạng thái "${existingSettledOrPartial.status}". Vui lòng đối soát hoặc thu tiếp phần còn lại ở quầy thu ngân thay vì tạo hóa đơn mới.`;
      return res.status(409).json({
        code: "INVOICE_ALREADY_ACTIVE_OR_PAID",
        message: statusMsg,
        invoice: existingSettledOrPartial,
      });
    }
    let invoice = await Invoice.findOne({ visitId: visit._id, status: "chờ thanh toán" });
    if (invoice) {
      // Số tiền sắp thay đổi → mã VietQR cũ (nếu có) không còn đúng
      const link = await releasePayOSLink(invoice, "Hóa đơn được cập nhật dịch vụ");
      if (link.status === "PAID") {
        return respondPaidOrUnderpaidPayos(
          res,
          invoice,
          "PendingUpdate",
          link.amountPaid,
          "Hóa đơn này đã được thanh toán qua VietQR. Dịch vụ phát sinh thêm cần lập hóa đơn bổ sung ở quầy thu ngân."
        );
      }
      if (MONEY_IN_FLIGHT.includes(link.status) || link.status === "UNKNOWN") {
        return res.status(409).json({ code: "PAYOS_IN_FLIGHT", message: inFlightMessage(link.status) });
      }
      const kept = invoice.items.filter((it) => ["drug", "bed"].includes(it.type)
        || (["mri", "ai"].includes(it.type) && !serviceItems.some((s) => s.type === it.type)));
      invoice.items = [...serviceItems, ...kept];
    } else {
      invoice = new Invoice({
        hospitalId: visit.hospitalId,
        patientId: visit.patientId,
        visitId: visit._id,
        items: serviceItems,
        status: "chờ thanh toán",
        paymentMethod: "",
        paidAt: null,
      });
    }
    invoice.totalAmount = invoice.items.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
    if (notes !== undefined) invoice.notes = String(notes || "");
    // Giữ thông tin BHYT cũ (nếu có) để bước tự áp bên dưới tính lại đúng theo tổng mới mà không cộng dồn lũy kế 2 lần
    await invoice.save();

    // Gắn hóa đơn vào lượt khám để luồng y lệnh MRI / hoàn tất ca không lập thêm hóa đơn trùng
    if (!visit.invoiceId || String(visit.invoiceId) !== String(invoice._id)) {
      visit.invoiceId = invoice._id;
      await visit.save();
    }

    // Bệnh nhân có BHYT hợp lệ → tự áp ngay để quầy thu ngân & mã VietQR dùng đúng số tiền sau BHYT
    const bhytAuto = await reconcileBhytAfterTotalChange(invoice);
    const finalInvoice = await Invoice.findById(invoice._id).populate('patientId', 'email profile').populate('visitId', 'reason status');

    res.status(201).json({ message: "Đã gửi phiếu thu sang quầy thu ngân.", invoice: finalInvoice, bhytAuto });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Tạo link thanh toán PayOS cho lượt khám
// @route   POST /api/v1/invoices/visit/:visitId/payos
// @access  Private
export const createPayOSPayment = async (req, res) => {
  let lock = null;
  let lockKey = null;
  try {
    const { visitId } = req.params; // Có thể là invoiceId hoặc visitId

    let invoice = null;
    const isValidObjectId = /^[0-9a-fA-F]{24}$/.test(visitId);

    if (isValidObjectId) {
      // 1. Tìm theo invoiceId trước (hỗ trợ cả hóa đơn trả một phần)
      invoice = await Invoice.findOne({ _id: visitId, status: { $in: ["chờ thanh toán", "thanh toán một phần"] } });
      // 2. Nếu không thấy, tìm theo visitId
      if (!invoice) {
        invoice = await Invoice.findOne({ visitId, status: { $in: ["chờ thanh toán", "thanh toán một phần"] } });
      }
    }

    if (!invoice) return res.status(404).json({ message: "Không tìm thấy hóa đơn ở trạng thái chờ thanh toán" });

    // Kiểm tra quyền (chỉ lễ tân, điều dưỡng, quản trị viện của cơ sở hoặc chính bệnh nhân)
    const isPatient = invoice.patientId.toString() === req.user.id.toString();
    const isClinicStaff =
      ["receptionist", "nurse", "hospital_admin"].includes(req.user?.role) &&
      req.user.hospitalId &&
      invoice.hospitalId.toString() === req.user.hospitalId.toString();

    if (!isPatient && !isClinicStaff) {
      return res.status(403).json({ message: "Bạn không có quyền thanh toán cho hóa đơn này" });
    }

    // Khóa phân tán chống tạo song song nhiều link VietQR cho cùng 1 hóa đơn (BILL-08)
    lockKey = `payos_create_${String(invoice._id)}`;
    lock = await acquireDistributedLock(lockKey, { ttlSeconds: 30 });
    if (!lock.acquired) {
      return res.status(409).json({
        code: "PAYOS_CREATE_IN_PROGRESS",
        message: "Đang tạo mã VietQR cho hóa đơn này ở một yêu cầu khác. Vui lòng đợi vài giây rồi thử lại.",
      });
    }

    // UC-REC-08: báo rõ khi máy chủ chưa cấu hình cổng PayOS
    if (!process.env.PAYOS_CLIENT_ID || !process.env.PAYOS_API_KEY || !process.env.PAYOS_CHECKSUM_KEY) {
      return res.status(503).json({ message: "Cổng thanh toán PayOS chưa được cấu hình trên máy chủ (thiếu PAYOS_CLIENT_ID / PAYOS_API_KEY / PAYOS_CHECKSUM_KEY). Vui lòng thu tiền mặt hoặc liên hệ quản trị." });
    }

    // Đọc lại hóa đơn bên trong khóa
    invoice = await Invoice.findById(invoice._id);
    if (!invoice || !["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) {
      return res.status(404).json({ message: "Không tìm thấy hóa đơn ở trạng thái chờ thanh toán" });
    }

    // Cộng tiền thuốc theo đơn (nếu có) trước khi tính số tiền in lên mã QR
    const drugSync = await syncPrescriptionDrugs(invoice);
    if (drugSync.shortages.length) {
      return res.status(400).json({ code: "DRUG_SHORTAGE", message: drugSync.shortages.join(" ") });
    }
    if (drugSync.changed) await invoice.save();

    // Tự áp BHYT (nếu có thẻ hợp lệ) trước khi tính số tiền in lên mã QR
    if (["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) {
      const bhytAuto = await reconcileBhytAfterTotalChange(invoice);
      if (bhytAuto.code === "PAID_BEFORE_BHYT" || bhytAuto.code === "PAYOS_IN_FLIGHT" || bhytAuto.code === "APPLY_IN_PROGRESS") {
        return res.status(409).json({ code: bhytAuto.code, message: bhytAuto.reason });
      }
    }

    // UC-REC-06 + BILL-15: chỉ thu phần còn lại bệnh nhân phải trả sau BHYT & đã trả trước đó
    const amountDue = remainingOwedOf(invoice);
    if (amountDue <= 0) {
      return res.status(400).json({ message: "Hóa đơn này bệnh nhân không phải trả tiền (BHYT chi trả 100%). Bấm 'Xác nhận BHYT chi trả' thay vì tạo mã VietQR." });
    }

    if (invoice.orderCode && isOrderCodeAlreadyCredited(invoice)) {
      invoice.orderCode = undefined;
    }

    // Mã cũ của hóa đơn: đã trả / đang xử lý → dừng; còn hạn & đúng số tiền → DÙNG LẠI (không tạo mã thứ 2)
    if (invoice.orderCode) {
      const old = await getPayOSLink(invoice.orderCode);
      setLinkStatus(invoice, invoice.orderCode, old.status);
      if (old.status === "PAID") {
        return respondPaidOrUnderpaidPayos(
          res,
          invoice,
          "Check",
          old.amountPaid,
          "Hóa đơn này đã được thanh toán qua VietQR trước đó. Hệ thống đã cập nhật trạng thái 'Đã thanh toán'."
        );
      }
      if (MONEY_IN_FLIGHT.includes(old.status) || old.status === "UNKNOWN") {
        await invoice.save();
        return res.status(409).json({ code: "PAYOS_IN_FLIGHT", message: inFlightMessage(old.status) });
      }
      const entry = (invoice.payosLinks || []).find((l) => Number(l.orderCode) === Number(invoice.orderCode));
      const stillValid = entry?.qrCode && entry.expiresAt && new Date(entry.expiresAt).getTime() - Date.now() > 60 * 1000;
      if (old.status === "PENDING" && Number(old.amount) === amountDue && stillValid) {
        await invoice.save();
        return res.status(200).json({
          message: "Hiển thị lại mã VietQR đang chờ thanh toán (không tạo mã mới).",
          reused: true,
          checkoutUrl: entry.checkoutUrl,
          qrCode: entry.qrCode,
          amount: amountDue,
          orderCode: invoice.orderCode,
          expiresAt: entry.expiresAt,
          invoice,
        });
      }
      // Hết hạn / sai số tiền / không còn chuỗi QR → hủy mã cũ (nếu còn chờ) rồi tạo mã mới
      const released = await releasePayOSLink(invoice, "Tạo mã VietQR mới thay thế");
      if (released.status === "PAID") {
        return respondPaidOrUnderpaidPayos(
          res,
          invoice,
          "Check",
          released.amountPaid,
          "Hóa đơn này đã được thanh toán qua VietQR trước đó. Hệ thống đã cập nhật trạng thái 'Đã thanh toán'."
        );
      }
      if (MONEY_IN_FLIGHT.includes(released.status) || released.status === "UNKNOWN") {
        await invoice.save();
        return res.status(409).json({ code: "PAYOS_IN_FLIGHT", message: inFlightMessage(released.status) });
      }
    }

    // Tạo mã orderCode duy nhất dạng số nguyên cho PayOS (9 chữ số cuối của timestamp + số ngẫu nhiên)
    const orderCode = Number(String(Date.now()).slice(-9)) + Math.floor(Math.random() * 1000);

    // Chuẩn bị dữ liệu gửi lên PayOS
    const hostname = req.get("host");
    const protocol = req.protocol;
    // URL dẫn đến endpoint GET của backend để hiển thị trang success/cancel đẹp mắt
    const returnUrl = `${protocol}://${hostname}/api/v1/invoices/payment/success?invoiceId=${invoice._id}`;
    const cancelUrl = `${protocol}://${hostname}/api/v1/invoices/payment/cancel?invoiceId=${invoice._id}`;

    const hasBhyt = (invoice.bhytInfo?.bhytAmount || 0) > 0;
    const isPartialPaid = (Number(invoice.paidAmount) || 0) > 0;
    const expiresAt = new Date(Date.now() + PAYOS_LINK_TTL_MINUTES * 60 * 1000);
    const paymentBody = {
      orderCode,
      amount: amountDue,
      description: `Thanh toan HD ${orderCode}`,
      items: isPartialPaid
        ? [{ name: "Phan vien phi con lai", quantity: 1, price: amountDue }]
        : hasBhyt
          ? [{ name: "Vien phi dong chi tra sau BHYT", quantity: 1, price: amountDue }]
          : invoice.items.map(item => ({
              name: item.description,
              quantity: 1,
              price: item.amount
            })),
      returnUrl,
      cancelUrl,
      // Mã hết hiệu lực sau PAYOS_LINK_TTL_MINUTES (15) phút để không treo "chờ thanh toán" trên PayOS
      expiredAt: Math.floor(expiresAt.getTime() / 1000),
    };

    const paymentLinkData = await payos.paymentRequests.create(paymentBody);

    // Cập nhật nguyên tử mã hiện tại + $push lịch sử payosLinks
    const newLinkEntry = {
      orderCode,
      amount: amountDue,
      qrCode: paymentLinkData.qrCode || "",
      checkoutUrl: paymentLinkData.checkoutUrl || "",
      expiresAt,
      status: "PENDING",
      createdAt: new Date(),
    };
    const updatedInvoice = await Invoice.findOneAndUpdate(
      { _id: invoice._id, status: { $in: ["chờ thanh toán", "thanh toán một phần"] } },
      { $set: { orderCode }, $push: { payosLinks: newLinkEntry } },
      { new: true }
    );
    invoice = updatedInvoice || invoice;

    res.status(200).json({
      message: "Tạo link thanh toán thành công",
      checkoutUrl: paymentLinkData.checkoutUrl,
      qrCode: paymentLinkData.qrCode || null, // UC-REC-08: chuỗi VietQR để hiển thị mã ngay tại quầy
      amount: amountDue,
      orderCode,
      expiresAt,
      invoice
    });
  } catch (error) {
    res.status(500).json({ message: "Lỗi tạo link thanh toán PayOS", error: error.message });
  } finally {
    if (lock?.acquired && lockKey) {
      await releaseDistributedLock(lockKey, lock.holder).catch(() => {});
    }
  }
};

// Ghi nhận hóa đơn lượt khám đã thanh toán qua PayOS (dùng chung cho webhook và kiểm tra chủ động)

// @desc    UC-REC-08 — Hỏi PayOS trạng thái MỌI mã VietQR của hóa đơn (dự phòng khi webhook không tới / đối soát thu trùng)
// @route   POST /api/v1/invoices/:id/payos-check
// @access  Private (Receptionist, Nurse, Hospital Admin, Admin)
export const checkPayOSPayment = async (req, res) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ message: "Không tìm thấy hóa đơn" });
    if (!["admin", "system_admin"].includes(req.user.role) && String(invoice.hospitalId) !== String(req.user.hospitalId)) {
      return res.status(403).json({ message: "Không có quyền thao tác" });
    }
    const codes = allOrderCodes(invoice);
    if (!codes.length) return res.status(200).json({ status: invoice.status, paid: ["đã thanh toán", "đang xử lý"].includes(invoice.status), payosStatus: null, invoice });

    // Dò cả mã cũ: tiền về muộn cho mã đã thay thế vẫn được ghi nhận (hoặc gắn cờ thu trùng)
    let currentStatus = null;
    let sawPaid = false;
    let sawUnderpaid = false;
    for (const code of codes) {
      const link = await getPayOSLink(code);
      if (Number(code) === Number(invoice.orderCode)) currentStatus = link.status;
      if (link.status === "PAID") {
        sawPaid = true;
        const payRes = await markInvoicePaidByPayOS(invoice, "Check", code, link.amountPaid);
        if (payRes === "underpaid") sawUnderpaid = true;
      } else {
        setLinkStatus(invoice, code, link.status);
      }
    }
    if (!sawPaid && invoice.isModified()) {
      await invoice.save();
    }
    const latestInvoice = sawPaid ? ((await Invoice.findById(invoice._id)) || invoice) : invoice;
    return res.status(200).json({
      status: latestInvoice.status,
      paid: ["đã thanh toán", "đang xử lý"].includes(latestInvoice.status),
      underpaid: sawUnderpaid || latestInvoice.status === "thanh toán một phần",
      payosStatus: currentStatus,
      duplicate: latestInvoice.duplicatePayment?.flagged ? latestInvoice.duplicatePayment : null,
      invoice: latestInvoice,
    });
  } catch (error) {
    return res.status(502).json({ message: "Không kiểm tra được trạng thái thanh toán từ PayOS", error: error.message });
  }
};

// @desc    Webhook tiếp nhận kết quả thanh toán từ PayOS
// @route   POST /api/v1/invoices/payos-webhook
// @access  Public
export const handlePayOSWebhook = async (req, res) => {
  let verifiedData;
  try {
    // Xác thực chữ ký dữ liệu từ PayOS để chống giả mạo
    // SDK @payos/node v2: verify() là hàm bất đồng bộ — thiếu await thì verifiedData là Promise và webhook không bao giờ được xử lý
    verifiedData = await payos.webhooks.verify(req.body);
  } catch (error) {
    console.error("[PayOS Webhook Error]", error.message);
    return res.status(400).json({ message: "Lỗi xác thực webhook", error: error.message });
  }

  try {
    if (verifiedData.code !== "00") {
      return res.status(200).json({ success: true, message: "Webhook nhận thành công nhưng không phải trạng thái thành công 00." });
    }
    const orderCode = Number(verifiedData.orderCode);

    // Tìm theo mã hiện tại hoặc mã cũ trong lịch sử (tiền về muộn cho mã đã thay thế).
    // Webhook từ PayOS không có ngữ cảnh bệnh viện → bỏ qua plugin tenancy (an toàn vì chữ ký đã được xác thực ở trên)
    const invoice = await Invoice.findOne({ $or: [{ orderCode }, { "payosLinks.orderCode": orderCode }] });
    if (!invoice) {
      console.warn(`[PayOS Webhook] Không tìm thấy hóa đơn cho mã ${orderCode}.`);
      return res.status(200).json({ success: true, message: "Không có hóa đơn khớp mã giao dịch." });
    }

    // Ghi nhận thanh toán + trừ kho FEFO + đóng lượt khám (nguyên tử, idempotent, phát hiện thu trùng)
    const result = await markInvoicePaidByPayOS(invoice, "Webhook", orderCode, verifiedData.amount);
    if (result === "retry") {
      // Lỗi hạ tầng tạm thời: trả 500 để PayOS gửi lại (tác vụ đối soát 5 phút/lần cũng sẽ thử lại)
      return res.status(500).json({ message: "Lỗi hạ tầng tạm thời, yêu cầu gửi lại webhook.", retryCount: invoice.webhookRetryCount });
    }
    const messages = {
      true: "Thanh toán và trừ tồn kho thành công.",
      false: "Hóa đơn đã được xử lý thanh toán trước đó (idempotent).",
      duplicate: "Hóa đơn đã thanh toán trước đó — gắn cờ THU TRÙNG.",
      flagged: "Đã ghi nhận thanh toán nhưng chưa xuất được kho — hóa đơn chuyển 'đang xử lý'.",
      underpaid: "Đã ghi nhận thanh toán một phần qua VietQR — cần thu thêm phần chênh lệch.",
    };
    return res.status(200).json({ success: true, message: messages[String(result)] || "Đã xử lý." });
  } catch (error) {
    console.error("[PayOS Webhook Error]", error.message);
    return res.status(500).json({ message: "Lỗi xử lý webhook", error: error.message });
  }
};

// @desc    Lấy danh sách các hóa đơn kẹt ở trạng thái "đang xử lý" (thiếu kho hoặc timeout)
// @route   GET /api/v1/invoices/stuck-processing
// @access  Private (Pharmacist, Hospital Admin, Admin, Receptionist)
export const getStuckProcessingInvoices = async (req, res) => {
  try {
    const hospitalId = req.user?.hospitalId;
    if (!hospitalId) {
      return res.status(403).json({ message: "Tài khoản không gắn với bệnh viện cụ thể." });
    }
    const filter = { status: "đang xử lý", hospitalId };

    const invoices = await Invoice.find(filter)
      .populate("patientId", "profile email")
      .populate("visitId", "reason status")
      .sort({ updatedAt: -1 })
      .lean();

    return res.status(200).json({ success: true, count: invoices.length, invoices });
  } catch (error) {
    console.error("Lỗi getStuckProcessingInvoices:", error);
    return res.status(500).json({ message: "Lỗi hệ thống", error: error.message });
  }
};

// @desc    Xử lý lối thoát cho hóa đơn kẹt "đang xử lý" (Dược sĩ nhập kho bù -> trừ kho, hoặc Thu ngân hoàn tiền)
// @route   POST /api/v1/invoices/:id/resolve-processing
// @access  Private (Pharmacist, Hospital Admin, Admin)
export const resolveProcessingInvoice = async (req, res) => {
  try {
    const { id } = req.params;
    const { action, note } = req.body; // action: "retry_deduct" | "cancel_refund"

    const invoice = await Invoice.findById(id);
    if (!invoice) return res.status(404).json({ message: "Không tìm thấy hóa đơn." });

    if (invoice.status !== "đang xử lý") {
      return res.status(400).json({ message: `Hóa đơn không ở trạng thái 'đang xử lý' (Hiện tại: ${invoice.status}).` });
    }

    if (invoice.refundApproval?.approvalStatus === "pending_second_approval") {
      return res.status(409).json({ message: "Hóa đơn đang có yêu cầu hoàn tiền chờ duyệt. Chờ người duyệt xử lý (duyệt hoặc từ chối) trước." });
    }

    if (action === "retry_deduct") {
      // Dược sĩ đã nhập thêm thuốc vào kho, thử trừ kho lại
      await executeWithTransaction(async (session) => {
        const sessOpts = session ? { session } : {};
        // Trừ kho FEFO + đánh dấu đơn thuốc đã tính tiền + đóng lượt khám (giống luồng thanh toán bình thường)
        await dispenseAndCloseVisit(invoice, {
          userId: req.user.id,
          session,
          reason: `Trừ kho bù sau khi bổ sung tồn kho (Người duyệt: ${req.user.email})`,
        });

        invoice.status = "đã thanh toán";
        invoice.dispenseWarning = "";
        invoice.stockDeductionStatus = "DEDUCTED";
        invoice.paymentNotes = note || "Đã bổ sung thuốc và trừ kho thành công.";
        await invoice.save(sessOpts);
      });

      try {
        await recordAuditLog({
          action: AUDIT_ACTIONS.DRUG_STOCK_ADJUSTED || AUDIT_ACTIONS.STOCK_RESTOCKED,
          entity: "Invoice",
          entityId: invoice._id,
          performedBy: req.user.id,
          hospitalId: req.user.hospitalId || invoice.hospitalId,
          details: `Xử lý gỡ kẹt hóa đơn PayOS: Dược sĩ đã bổ sung kho và trừ bù tồn kho thành công cho hóa đơn ${invoice._id}. Ghi chú: ${note || 'N/A'}`
        });
      } catch (auditErr) {
        console.warn("[AuditLog Warn]", auditErr.message);
      }

      return res.status(200).json({ success: true, message: "Đã trừ kho bù thành công và chuyển hóa đơn sang 'đã thanh toán'.", invoice });
    } else if (action === "cancel_refund") {
      // Không thể cấp thuốc -> hoàn tiền cho người bệnh. Hoàn tiền là quyết định tài chính: KHÔNG cho một người
      // tự hủy và hoàn (trước đây dược sĩ một mình hoàn được hóa đơn bất kỳ, không ghi số tiền). Mở yêu cầu theo
      // quy trình Maker-Checker chung: người khác duyệt (từ 50 triệu BGĐ duyệt, từ 300 triệu thêm người kiểm tra),
      // hoàn tiền ghi đúng số đã thu. Bị từ chối thì hóa đơn vẫn "đang xử lý" để trừ kho lại.
      if (!isSameHospital(invoice, req.user)) {
        return res.status(403).json({ message: "Không có quyền xử lý hóa đơn của bệnh viện khác." });
      }
      const opened = await openRefundRequest(invoice, req.user, { refundReason: note || "Kho không thể cung ứng thuốc sau thanh toán VietQR." }, ["đang xử lý"]);
      if (!opened) return res.status(409).json(REFUND_ALREADY_PENDING);
      return res.status(202).json({
        success: true,
        message: "Đã lập yêu cầu hoàn tiền do kho không cấp được thuốc. Chờ người thứ hai phê duyệt độc lập.",
        approvalStatus: "pending_second_approval",
        requiredRole: opened.refundApproval.requiredRole,
        invoice: opened,
      });
    } else {
      return res.status(400).json({ message: "action phải là 'retry_deduct' hoặc 'cancel_refund'." });
    }
  } catch (error) {
    console.error("Lỗi resolveProcessingInvoice:", error);
    return res.status(500).json({ message: error.message || "Lỗi xử lý hóa đơn treo.", error: error.message });
  }
};

// @desc    Trang HTML hiển thị thanh toán thành công
// @route   GET /api/v1/invoices/payment/success
// @access  Public
export const paymentSuccess = async (req, res) => {
  try {
    // BẢO MẬT (BUG-01): Tuyệt đối không thay đổi trạng thái hóa đơn tại returnUrl công khai.
    // Toàn bộ việc cập nhật trạng thái thanh toán bắt buộc phải thông qua Webhook PayOS đã xác thực chữ ký số HMAC.
    const { orderCode, invoiceId } = req.query || {};
    if (orderCode || invoiceId) {
      console.log(`[PaymentSuccess Redirect] User redirected back with orderCode: ${orderCode || 'N/A'}, invoiceId: ${invoiceId || 'N/A'}. Waiting for webhook confirmation.`);
    }
  } catch (error) {
    console.error("Lỗi paymentSuccess:", error);
  }

  res.send(`
    <!DOCTYPE html>
    <html lang="vi">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Thanh toán thành công - NeuroScan AI</title>
        <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;800&display=swap" rel="stylesheet">
        <style>
            body {
                font-family: 'Outfit', sans-serif;
                background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%);
                color: #f8fafc;
                display: flex;
                justify-content: center;
                align-items: center;
                min-height: 100vh;
                margin: 0;
                padding: 20px;
                box-sizing: border-box;
            }
            .card {
                background: rgba(30, 41, 59, 0.7);
                backdrop-filter: blur(16px);
                border: 1px solid rgba(255, 255, 255, 0.1);
                border-radius: 24px;
                padding: 40px;
                text-align: center;
                max-width: 480px;
                width: 100%;
                box-shadow: 0 20px 40px rgba(0, 0, 0, 0.3);
                animation: fadeIn 0.6s ease-out;
            }
            @keyframes fadeIn {
                from { opacity: 0; transform: translateY(20px); }
                to { opacity: 1; transform: translateY(0); }
            }
            .icon-container {
                width: 80px;
                height: 80px;
                background: rgba(16, 185, 129, 0.1);
                border: 2px solid #10b981;
                border-radius: 50%;
                display: flex;
                justify-content: center;
                align-items: center;
                margin: 0 auto 24px;
                animation: scaleIn 0.5s cubic-bezier(0.175, 0.885, 0.32, 1.275) 0.3s both;
            }
            @keyframes scaleIn {
                from { transform: scale(0); }
                to { transform: scale(1); }
            }
            .icon-container svg {
                width: 40px;
                height: 40px;
                stroke: #10b981;
            }
            h1 {
                font-size: 28px;
                font-weight: 800;
                margin: 0 0 12px;
                background: linear-gradient(to right, #34d399, #059669);
                -webkit-background-clip: text;
                -webkit-text-fill-color: transparent;
            }
            p {
                color: #94a3b8;
                font-size: 16px;
                line-height: 1.6;
                margin: 0 0 32px;
            }
            .btn {
                display: inline-block;
                background: linear-gradient(135deg, #3b82f6 0%, #1d4ed8 100%);
                color: white;
                text-decoration: none;
                padding: 14px 32px;
                border-radius: 12px;
                font-weight: 600;
                font-size: 16px;
                transition: all 0.3s ease;
                box-shadow: 0 4px 12px rgba(59, 130, 246, 0.3);
                border: none;
                cursor: pointer;
                width: 100%;
                box-sizing: border-box;
            }
            .btn:hover {
                transform: translateY(-2px);
                box-shadow: 0 6px 20px rgba(59, 130, 246, 0.4);
                background: linear-gradient(135deg, #60a5fa 0%, #2563eb 100%);
            }
        </style>
    </head>
    <body>
        <div class="card">
            <div class="icon-container">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                </svg>
            </div>
            <h1>Thanh toán thành công</h1>
            <p>Giao dịch của bạn đã được xử lý an toàn thông qua PayOS. Hồ sơ bệnh án và lịch chụp MRI đã sẵn sàng để tiếp tục.</p>
            <button class="btn" onclick="window.location.href='${process.env.FRONTEND_URL || "http://localhost:8081"}'">Quay lại ứng dụng</button>
        </div>
    </body>
    </html>
  `);
};

// @desc    Trang HTML hiển thị thanh toán bị hủy
// @route   GET /api/v1/invoices/payment/cancel
// @access  Public
export const paymentCancel = async (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html lang="vi">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Thanh toán bị hủy - NeuroScan AI</title>
        <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;800&display=swap" rel="stylesheet">
        <style>
            body {
                font-family: 'Outfit', sans-serif;
                background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%);
                color: #f8fafc;
                display: flex;
                justify-content: center;
                align-items: center;
                min-height: 100vh;
                margin: 0;
                padding: 20px;
                box-sizing: border-box;
            }
            .card {
                background: rgba(30, 41, 59, 0.7);
                backdrop-filter: blur(16px);
                border: 1px solid rgba(255, 255, 255, 0.1);
                border-radius: 24px;
                padding: 40px;
                text-align: center;
                max-width: 480px;
                width: 100%;
                box-shadow: 0 20px 40px rgba(0, 0, 0, 0.3);
                animation: fadeIn 0.6s ease-out;
            }
            @keyframes fadeIn {
                from { opacity: 0; transform: translateY(20px); }
                to { opacity: 1; transform: translateY(0); }
            }
            .icon-container {
                width: 80px;
                height: 80px;
                background: rgba(239, 68, 68, 0.1);
                border: 2px solid #ef4444;
                border-radius: 50%;
                display: flex;
                justify-content: center;
                align-items: center;
                margin: 0 auto 24px;
                animation: scaleIn 0.5s cubic-bezier(0.175, 0.885, 0.32, 1.275) 0.3s both;
            }
            @keyframes scaleIn {
                from { transform: scale(0); }
                to { transform: scale(1); }
            }
            .icon-container svg {
                width: 40px;
                height: 40px;
                stroke: #ef4444;
            }
            h1 {
                font-size: 28px;
                font-weight: 800;
                margin: 0 0 12px;
                background: linear-gradient(to right, #f87171, #dc2626);
                -webkit-background-clip: text;
                -webkit-text-fill-color: transparent;
            }
            p {
                color: #94a3b8;
                font-size: 16px;
                line-height: 1.6;
                margin: 0 0 32px;
            }
            .btn {
                display: inline-block;
                background: linear-gradient(135deg, #475569 0%, #1e293b 100%);
                color: white;
                text-decoration: none;
                padding: 14px 32px;
                border-radius: 12px;
                font-weight: 600;
                font-size: 16px;
                transition: all 0.3s ease;
                box-shadow: 0 4px 12px rgba(71, 85, 105, 0.3);
                border: none;
                cursor: pointer;
                width: 100%;
                box-sizing: border-box;
            }
            .btn:hover {
                transform: translateY(-2px);
                box-shadow: 0 6px 20px rgba(71, 85, 105, 0.4);
                background: linear-gradient(135deg, #64748b 0%, #334155 100%);
            }
        </style>
    </head>
    <body>
        <div class="card">
            <div class="icon-container">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
            </div>
            <h1>Giao dịch bị hủy</h1>
            <p>Yêu cầu thanh toán của bạn đã bị hủy. Vui lòng thử lại nếu bạn muốn hoàn thành thanh toán dịch vụ.</p>
            <button class="btn" onclick="window.location.href='${process.env.FRONTEND_URL || "http://localhost:8081"}'">Quay lại ứng dụng</button>
        </div>
    </body>
    </html>
  `);
};

// ─────────────────────────────────────────────────────────────────────────────
// M.5 — Hoàn tiền hóa đơn (Full & Partial Refund, Drug FK Restock, Dual Approval)
// PUT /api/v1/invoices/:id/refund
// @access Private (Receptionist, Hospital Admin)
// ─────────────────────────────────────────────────────────────────────────────
// Ngưỡng duyệt hoàn tiền là quy chế kiểm soát nội bộ, không phải báo cáo theo Luật Phòng, chống rửa tiền:
// bệnh viện không thuộc đối tượng báo cáo tại Điều 4 của Luật (rà soát 11/2026).
const REFUND_DUAL_APPROVAL_THRESHOLD = 10_000_000;
const REFUND_ADMIN_APPROVAL_THRESHOLD = 50_000_000;
const LARGE_REFUND_REVIEW_THRESHOLD = 300_000_000;
const REFUND_ROLES = ["receptionist", "hospital_admin"];

// Ngưỡng luôn tính từ hóa đơn ở máy chủ, không bao giờ lấy từ số tiền client gửi lên.
const refundThresholdAmount = (invoice) =>
  invoice.status === "thanh toán một phần"
    ? Math.max(0, Number(invoice.paidAmount || 0))
    : Math.max(Number(invoice.totalAmount || 0), Number(invoice.patientPayAmount || 0));

const refundablePatientAmount = (invoice) => {
  const basePatientPay =
    invoice.status === "thanh toán một phần"
      ? Math.max(0, Number(invoice.paidAmount || 0))
      : invoice.patientPayAmount !== undefined && invoice.patientPayAmount !== null
        ? Number(invoice.patientPayAmount)
        : Math.max(0, Number(invoice.totalAmount || 0) - Number(invoice.bhytInfo?.bhytAmount || 0));
  return Math.max(0, Math.round(basePatientPay - Number(invoice.refundAmount || 0)));
};

const isSameHospital = (invoice, user) => String(invoice.hospitalId) === String(user.hospitalId);

// Mở yêu cầu hoàn tiền chờ người thứ hai. Trả null nếu đã có yêu cầu đang chờ: yêu cầu mới
// không được ghi đè, nếu không maker gốc có thể tự duyệt sau khi người khác lập lại yêu cầu.
// fromStatuses: hóa đơn "đang xử lý" (đã thu tiền, kẹt trừ kho) chỉ vào đây qua resolveProcessingInvoice → cancel_refund.
const openRefundRequest = async (invoice, user, { refundReason, itemsToRefund }, fromStatuses = ["đã thanh toán", "thanh toán một phần"]) => {
  const thresholdAmount = refundThresholdAmount(invoice);
  const amount = refundablePatientAmount(invoice);
  const requiredRole = thresholdAmount >= REFUND_ADMIN_APPROVAL_THRESHOLD ? "hospital_admin" : "receptionist";
  const requestedReason = String(refundReason || "Theo yêu cầu khách hàng").trim();
  const opened = await Invoice.findOneAndUpdate(
    {
      _id: invoice._id,
      status: { $in: fromStatuses },
      "refundApproval.approvalStatus": { $nin: ["pending_second_approval", "approved"] },
    },
    {
      $set: {
        refundApproval: {
          requiresDualApproval: true,
          requiredRole,
          firstApproverId: user.id || user._id,
          secondApproverId: null,
          requestedAmount: amount,
          requestedReason,
          requestedItems: Array.isArray(itemsToRefund) && itemsToRefund.length > 0 ? itemsToRefund : null,
          requestedAt: new Date(),
          approvalStatus: "pending_second_approval",
        },
        largeRefundReview: {
          required: thresholdAmount >= LARGE_REFUND_REVIEW_THRESHOLD,
          reviewedBy: null,
          reviewedByName: "",
          reviewedAt: null,
          note: "",
        },
      },
    },
    { new: true }
  );
  if (!opened) return null;

  await recordAuditLog({
    action: AUDIT_ACTIONS.REFUND_REQUESTED,
    actorId: user.id || user._id,
    actorRole: user.role,
    hospitalId: opened.hospitalId,
    targetModel: "Invoice",
    targetId: String(opened._id),
    metadata: { amount, requiredRole, requestedReason },
  });
  return opened;
};

const REFUND_ALREADY_PENDING = {
  success: false,
  code: "REFUND_ALREADY_PENDING",
  message: "Hóa đơn này đã có yêu cầu hoàn tiền đang chờ duyệt. Vui lòng duyệt hoặc từ chối yêu cầu đó trước.",
};

export const refundInvoice = async (req, res) => {
  try {
    const { id } = req.params;
    const { refundReason, itemsToRefund } = req.body || {};

    if (!REFUND_ROLES.includes(req.user?.role)) {
      return res.status(403).json({ message: "Không có quyền thực hiện hoàn tiền hóa đơn." });
    }

    const invoice = await Invoice.findById(id);
    if (!invoice) return res.status(404).json({ message: "Không tìm thấy hóa đơn." });

    if (!isSameHospital(invoice, req.user)) {
      return res.status(403).json({ message: "Không có quyền xử lý hóa đơn của bệnh viện khác." });
    }

    if (invoice.status === "hoàn trả" || invoice.status === "hủy") {
      return res.status(400).json({ message: `Hóa đơn này đã ở trạng thái '${invoice.status}'.` });
    }
    // Chỉ hóa đơn ĐÃ thu tiền (đủ hoặc tạm ứng thanh toán một phần > 0) mới có tiền để hoàn:
    // - Hóa đơn "chờ thanh toán": hoàn sẽ ghi sổ cho tiền chưa từng thu.
    // - Hóa đơn "đang xử lý" (kẹt trừ kho VietQR/PayOS) đi luồng resolveProcessingInvoice.
    const canRefundPartialPaid = invoice.status === "thanh toán một phần" && Number(invoice.paidAmount || 0) > 0;
    if (invoice.status !== "đã thanh toán" && !canRefundPartialPaid) {
      return res.status(400).json({
        message: `Không thể hoàn tiền: hóa đơn đang ở trạng thái '${invoice.status}'. Chỉ hóa đơn ĐÃ thanh toán hoặc đã tạm ứng (thanh toán một phần > 0đ) mới được hoàn tiền.`,
      });
    }

    // Từ 10 triệu đồng: mọi vai trò đều phải qua người thứ hai, kể cả Ban Giám đốc.
    if (refundThresholdAmount(invoice) >= REFUND_DUAL_APPROVAL_THRESHOLD) {
      const opened = await openRefundRequest(invoice, req.user, { refundReason, itemsToRefund });
      if (!opened) return res.status(409).json(REFUND_ALREADY_PENDING);
      return res.status(403).json({
        message: "Hóa đơn giá trị cao (≥ 10.000.000 VNĐ) yêu cầu phê duyệt 2 cấp (Maker-Checker). Đã chuyển sang trạng thái chờ người thứ 2 phê duyệt độc lập.",
        approvalStatus: "pending_second_approval",
        requiredRole: opened.refundApproval.requiredRole,
        invoice: opened,
      });
    }

    // Dưới ngưỡng: giành quyền xử lý atomic để 2 request song song không hoàn 2 lần.
    const previousApprovalStatus = invoice.refundApproval?.approvalStatus || "none";
    const claimed = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        status: { $in: ["đã thanh toán", "thanh toán một phần"] },
        "refundApproval.approvalStatus": { $nin: ["pending_second_approval", "approved"] },
      },
      { $set: { "refundApproval.approvalStatus": "approved" } },
      { new: true }
    );
    if (!claimed) return res.status(409).json(REFUND_ALREADY_PENDING);

    try {
      return await performRefund(req, res, claimed, { refundReason, itemsToRefund });
    } catch (refundErr) {
      await Invoice.updateOne(
        { _id: invoice._id, "refundApproval.approvalStatus": "approved" },
        { $set: { "refundApproval.approvalStatus": previousApprovalStatus } }
      );
      if (refundErr?.statusCode === 400) {
        return res.status(400).json({ success: false, message: refundErr.message });
      }
      throw refundErr;
    }
  } catch (error) {
    console.error("Lỗi refundInvoice:", error);
    return res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// Thực thi hoàn tiền trên hóa đơn đã giành quyền xử lý. Lỗi được ném lên để nơi gọi trả lại quyền.
const performRefund = async (req, res, invoice, { refundReason, itemsToRefund }) => {
    // 3. Phân biệt Hoàn tiền từng phần (Partial Refund) vs Toàn bộ (Full Refund)
    const isPartial = Array.isArray(itemsToRefund) && itemsToRefund.length > 0;
    let targetDrugItems = [];
    let refundedAmount = 0;
    let grossRefundedNow = 0; // tổng giá trị (chưa tách BHYT) các dòng hoàn trong lần này
    // Chỉ hoàn phần bệnh nhân đã thực trả: phần BHYT chi trả không phải tiền của bệnh nhân (BHXH không thanh toán dịch vụ đã hủy)
    const isPartialPaymentStatus = invoice.status === "thanh toán một phần";
    if (isPartialPaymentStatus && isPartial) {
      const err = new Error("Hóa đơn thanh toán một phần chỉ hỗ trợ hoàn toàn bộ số tiền đã tạm ứng.");
      err.statusCode = 400;
      throw err;
    }
    const totalForShare = invoice.totalAmount || 0;
    const patientPaid = isPartialPaymentStatus
      ? Math.max(0, Number(invoice.paidAmount || 0))
      : (invoice.patientPayAmount ?? (totalForShare - (invoice.bhytInfo?.bhytAmount || 0)));
    const patientShare = totalForShare > 0 ? Math.max(0, Math.min(1, patientPaid / totalForShare)) : 1;

    if (isPartial) {
      let matchedItemsCount = 0;
      for (let index = 0; index < invoice.items.length; index++) {
        const item = invoice.items[index];
        const matchRefund = itemsToRefund.find(r =>
          (r.itemIndex !== undefined && Number(r.itemIndex) === index) ||
          (r.drugId && item.drugId && r.drugId.toString() === item.drugId.toString()) ||
          (r.description && item.description === r.description)
        );
        if (matchRefund && !item.isRefunded) {
          const maxQty = Math.max(1, Number(item.quantity || 1));
          const reqQty = matchRefund.quantity !== undefined && matchRefund.quantity !== null
            ? Number(matchRefund.quantity)
            : maxQty;
          if (!Number.isInteger(reqQty) || reqQty < 1 || reqQty > maxQty) {
            const err = new Error(`Số lượng hoàn cho dòng '${item.description}' không hợp lệ (phải là số nguyên từ 1 đến ${maxQty}).`);
            err.statusCode = 400;
            throw err;
          }
          matchedItemsCount++;
          item.isRefunded = true;
          item.refundedQuantity = reqQty;
          const itemRefundPrice = (item.amount / maxQty) * item.refundedQuantity;
          grossRefundedNow += itemRefundPrice;
          refundedAmount += Math.round(itemRefundPrice * patientShare); // chỉ phần bệnh nhân đồng chi trả của dòng này
          if (item.type === "drug") {
            targetDrugItems.push({ ...item.toObject ? item.toObject() : item, refundQuantity: item.refundedQuantity });
          }
        }
      }
      if (matchedItemsCount === 0) {
        const err = new Error("Không tìm thấy dòng dịch vụ hợp lệ chưa hoàn tiền để hoàn một phần.");
        err.statusCode = 400;
        throw err;
      }
      invoice.isPartialRefund = true;
      invoice.refundAmount = (invoice.refundAmount || 0) + refundedAmount;
      const allItemsRefunded = invoice.items.every(i => i.isRefunded);
      invoice.status = allItemsRefunded ? "hoàn trả" : "đã thanh toán";
    } else {
      // Hoàn toàn bộ PHẦN CÒN LẠI: trả lại số bệnh nhân đã thanh toán (không gồm phần BHYT) trừ phần đã hoàn trước đó.
      // Trước đây hoàn một phần rồi hoàn toàn bộ thì trả lại cả hóa đơn lần nữa (hoàn 800.000đ trên hóa đơn 500.000đ),
      // ghi đè refundAmount và nhập kho lại cả dòng thuốc đã hoàn.
      const alreadyRefunded = Math.max(0, Number(invoice.refundAmount || 0));
      refundedAmount = Math.max(0, Math.round(patientPaid) - alreadyRefunded);
      const remainingItems = (invoice.items || []).filter((item) => !item.isRefunded);
      remainingItems.forEach(item => {
        item.isRefunded = true;
        item.refundedQuantity = item.quantity;
      });
      targetDrugItems = remainingItems.filter(item => item.type === "drug");
      invoice.isPartialRefund = false;
      invoice.refundAmount = alreadyRefunded + refundedAmount;
      invoice.status = "hoàn trả";
    }

    let bhytCardRelease = null;
    // 3b. Phần BHYT của dịch vụ bị hoàn sẽ không được BHXH thanh toán → trả lại lũy kế cho thẻ & giảm phần BHYT trên hóa đơn
    const bhytOnInvoice = invoice.bhytInfo?.bhytAmount || 0;
    if (bhytOnInvoice > 0) {
      const bhytReleased = isPartial
        ? Math.min(bhytOnInvoice, Math.round(grossRefundedNow * (1 - patientShare)))
        : bhytOnInvoice;
      if (bhytReleased > 0 && invoice.bhytInfo?.bhytId) {
        bhytCardRelease = { bhytId: invoice.bhytInfo.bhytId, amount: bhytReleased };
        invoice.bhytInfo.bhytAmount = bhytOnInvoice - bhytReleased;
      }
    }

    invoice.refundReason = refundReason || 'Theo yêu cầu khách hàng';
    invoice.refundedAt = new Date();
    invoice.refundedBy = req.user.id;
    invoice.notes = `[HOÀN TIỀN ${isPartial ? 'MỘT PHẦN' : 'TOÀN BỘ'}] Số tiền: ${refundedAmount.toLocaleString('vi-VN')} VNĐ. Lý do: ${refundReason || 'N/A'}. Thực hiện bởi: ${req.user.id} vào ${new Date().toLocaleString('vi-VN')}`;
    // Mỗi lần phê duyệt chỉ dùng cho đúng một lần hoàn: lần hoàn một phần sau phải xin duyệt mới.
    invoice.refundApproval.approvalStatus = "completed";
    await invoice.save();

    // Hóa đơn đã ghi xong mới động tới thẻ BHYT và kho: nếu bước lưu trên lỗi thì chưa có tác dụng phụ nào,
    // và yêu cầu quay về trạng thái chờ duyệt mà không làm hoàn kho hai lần khi duyệt lại.
    if (bhytCardRelease) {
      try {
        const card = await BhytInfo.findById(bhytCardRelease.bhytId);
        if (card) {
          card.usedThisYear = Math.max(0, (card.usedThisYear || 0) - bhytCardRelease.amount);
          await card.save();
        }
      } catch (bhytErr) {
        console.warn("⚠️ Không cập nhật được lũy kế BHYT khi hoàn tiền:", bhytErr.message);
      }
    }

    // 4. [BUG-08 REFACTOR] Hoàn trả tồn kho dược phẩm: CHỈ hoàn trả nếu kho ĐÃ TỪNG BỊ KHẤU TRỪ (stockDeductionStatus === 'DEDUCTED')
    // Nếu hóa đơn bị thiếu kho (SHORTAGE_FLAGGED) hoặc chưa trừ kho (PENDING), tuyệt đối không cộng kho để chống tạo tồn kho ma!
    if (targetDrugItems.length > 0) {
      if (invoice.stockDeductionStatus !== "DEDUCTED") {
        console.log(`[RefundInvoice] Hóa đơn ${invoice._id} chưa từng khấu trừ tồn kho (Trạng thái trừ kho: ${invoice.stockDeductionStatus}). Bỏ qua hoàn kho để chống tạo tồn kho ma.`);
      } else {
        try {
          const bulkOps = [];
        const quarantineLedgerTasks = [];
        let quarantinedCount = 0;
        let restockedCount = 0;

        for (const item of targetDrugItems) {
          const qty = item.refundQuantity || item.quantity;
          const isPhysicallyDispensed = item.dispenseStatus === 'DISPENSED' || invoice.dispenseStatus === 'DISPENSED';

          if (item.drugId) {
            if (isPhysicallyDispensed) {
              // Quy chế Dược Bệnh viện (Thông tư 22/2011/TT-BYT & GPP):
              // Thuốc đã xuất vật lý ra khỏi quầy dược cho người bệnh TUYỆT ĐỐI KHÔNG hoàn lại kho cấp phát chính!
              // Tự động chuyển vào Kho Biệt Trữ / Cách Ly (quarantineStock) chờ kiểm định hoặc tiêu hủy.
              quarantinedCount++;
              const quarantineMove = {
                type: "return_quarantine",
                quantity: qty,
                invoiceId: invoice._id,
                performedBy: req.user.id,
                reason: `[Quy chế Dược] Thuốc đã xuất vật lý cho người bệnh - Đưa vào Kho Biệt Trữ kiểm định tiêu hủy: ${refundReason || 'Hoàn tiền trả thuốc'}`,
                timestamp: new Date(),
              };
              bulkOps.push({
                updateOne: {
                  filter: { _id: item.drugId },
                  update: {
                    $inc: { "quarantineStock.quantity": qty },
                    $set: { "stock.lastUpdated": new Date() },
                    $push: {
                      stockMovements: {
                        $each: [quarantineMove],
                        $slice: -50,
                      }
                    }
                  }
                }
              });
              quarantineLedgerTasks.push({
                drug: { _id: item.drugId, hospitalId: invoice.hospitalId || null },
                movement: quarantineMove,
              });
            } else {
              // Thuốc chưa xuất kho vật lý (bệnh nhân hủy thanh toán trước khi quầy dược phát thuốc)
              // → Hoàn vị về ĐÚNG lô đã xuất (UC-PHA-06): item.batches ghi nguồn lô tại
              // thời điểm trừ kho; hóa đơn cũ không có breakdown → lô hết hạn sớm nhất.
              restockedCount++;
              const restockRes = await restockDrugBatch({
                drugId: item.drugId,
                qty,
                breakdown: Array.isArray(item.batches) && item.batches.length > 0 ? item.batches : null,
                performedBy: req.user.id,
                reason: `[Hủy trước khi phát thuốc] Hoàn kho cấp phát chính: ${refundReason || 'Hủy đơn thuốc'}`,
                invoiceId: invoice._id,
              });
              if (!restockRes.ok) {
                console.error(`⚠️ [RefundInvoice] Hoàn vị kho thất bại cho thuốc '${item.drugName || item.description}': ${restockRes.error}`);
              }
            }
          } else {
            // Fallback an toàn cho các hóa đơn cũ lưu dạng text description
            console.warn(`[LEGACY_REFUND_MIGRATION_WARN] Invoice ${invoice._id} item '${item.description}' using regex fallback. Migration deadline: 2026-12-31.`);
            const match = item.description?.match(/Thuốc:\s*(.+?)\s*\(SL:\s*(\d+)/i);
            if (match) {
              const drugName = match[1].trim();
              const parsedQty = parseInt(match[2], 10);
              if (drugName && !isNaN(parsedQty) && parsedQty > 0) {
                const escapedName = drugName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                bulkOps.push({
                  updateOne: {
                    filter: { hospitalId: invoice.hospitalId, name: new RegExp(`^${escapedName}$`, "i") },
                    update: {
                      $inc: { "stock.quantity": parsedQty },
                      $set: { "stock.lastUpdated": new Date() }
                    }
                  }
                });
              }
            }
          }
        }

        if (bulkOps.length > 0) {
          await Drug.bulkWrite(bulkOps);
        }
        if (quarantineLedgerTasks.length > 0) {
          const { persistStockMovementsLedger } = await import("../pharmacy/services/batchStock.service.js");
          await Promise.all(
            quarantineLedgerTasks.map(({ drug, movement }) => persistStockMovementsLedger(drug, [movement]))
          );
        }
        if (restockedCount > 0 || quarantinedCount > 0 || bulkOps.length > 0) {
          console.log(`[RefundInvoice] Đã xử lý tồn kho (${restockedCount} hoàn kho chính, ${quarantinedCount} đưa vào kho biệt trữ) cho hóa đơn ${invoice._id}`);
          try {
            await recordAuditLog({
              action: quarantinedCount > 0 ? "STOCK_QUARANTINED" : AUDIT_ACTIONS.STOCK_RESTOCKED,
              entity: "Drug",
              entityId: invoice._id,
              performedBy: req.user.id,
              hospitalId: req.user.hospitalId || invoice.hospitalId,
              details: `Xử lý hoàn tiền dược phẩm: ${restockedCount} loại thuốc chưa xuất vật lý hoàn kho chính, ${quarantinedCount} loại thuốc đã xuất vật lý đưa vào Kho Biệt Trữ kiểm định tiêu hủy theo quy chế GPP.`
            });
          } catch (stockLogErr) {
            console.warn("[Stock AuditLog Warn]", stockLogErr.message);
          }
        }
        if (invoice.status === "hoàn trả" && quarantinedCount === 0) {
          await Prescription.updateMany({ invoiceId: invoice._id }, { $set: { isBilled: false } }).catch(() => {});
        }
        } catch (stockErr) {
          console.error("⚠️ Lỗi hoàn trả kho thuốc khi refundInvoice:", stockErr);
        }
      }
    }

    // 5. Ghi nhận chuỗi băm Audit Trail
    try {
      await recordAuditLog({
        action: AUDIT_ACTIONS.REFUND_COMPLETED,
        entity: "Invoice",
        entityId: invoice._id,
        performedBy: req.user.id,
        hospitalId: invoice.hospitalId,
        details: `Hoàn tiền hóa đơn viện phí (${invoice.isPartialRefund ? 'Một phần' : 'Toàn bộ'}). Số tiền hoàn: ${refundedAmount} VNĐ. Lý do: ${refundReason || 'N/A'}`
      });
    } catch (auditErr) {
      console.warn("⚠️ Lỗi ghi recordAuditLog cho refundInvoice:", auditErr.message);
    }

    // 6. (Đã dọn) Block EMRVersion cũ dùng sai schema (recordId/recordType không tồn tại
    // trong model → mọi create đều fail validation từ trước). Vết kiểm toán hoàn tiền
    // đã đầy đủ qua chuỗi hash recordAuditLog (REFUND_APPROVED) + invoice.notes phía trên.

    // UC-REC-04/09: gửi email thông báo hoàn tiền cho bệnh nhân
    let emailSent = false;
    try {
      const patientDoc = await User.findById(invoice.patientId)
        .select("email profile.notificationEmail profile.email profile.name profile.fullName")
        .lean();
      emailSent = await sendRefundEmail({
        toEmail: resolvePatientNotificationEmail(patientDoc),
        patientName: patientDoc?.profile?.name || patientDoc?.profile?.fullName || "Quý bệnh nhân",
        amount: refundedAmount,
        reason: refundReason,
        invoiceCode: String(invoice._id).slice(-8).toUpperCase(),
        isPartial,
      });
    } catch (mailErr) {
      console.warn("⚠️ Không gửi được email hoàn tiền:", mailErr.message);
    }

    return res.status(200).json({
      status: "success",
      message: isPartial ? "Hoàn tiền một phần thành công." : "Hoàn tiền toàn bộ hóa đơn thành công.",
      data: { invoice, refundedAmount, isPartial, emailSent }
    });
};



// @desc    UC-REC-05 — Cập nhật dịch vụ phát sinh vào hóa đơn đang chờ (hiện tại: tiền giường nội trú)
// @route   POST /api/v1/invoices/:id/sync
// @access  Private (Receptionist, Nurse, Hospital Admin, Admin)
export const syncInvoiceServices = async (req, res) => {
  try {
    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ message: "Không tìm thấy hóa đơn." });
    if (!["admin", "system_admin"].includes(req.user.role) && invoice.hospitalId.toString() !== String(req.user.hospitalId)) {
      return res.status(403).json({ message: "Không có quyền xử lý hóa đơn của bệnh viện khác." });
    }
    if (!["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) {
      return res.status(400).json({ message: "Chỉ cập nhật được hóa đơn đang chờ thanh toán hoặc thanh toán một phần." });
    }

    const { HospitalBed } = await import("../hospital/models/hospitalBed.model.js");
    const hospital = await Hospital.findById(invoice.hospitalId).lean();
    const bedFee = hospital?.pricing?.bedFee ?? 300000;

    // Giường đang được bệnh nhân của lượt khám này sử dụng
    const bed = await HospitalBed.findOne({
      hospitalId: invoice.hospitalId,
      status: "occupied",
      $or: [{ currentVisitId: invoice.visitId }, { currentPatientId: invoice.patientId }],
    }).lean();

    const changes = [];

    // Thuốc theo đơn của bác sĩ (chưa tính tiền) → đưa vào hóa đơn để quầy thu đủ
    const drugSync = await syncPrescriptionDrugs(invoice);
    if (drugSync.changed) changes.push("tiền thuốc theo đơn");
    const others = invoice.items.filter((it) => it.type !== "bed");
    let items = others;
    if (bed) {
      const since = bed.admittedAt || bed.occupiedAt || invoice.createdAt;
      const days = Math.max(1, Math.ceil((Date.now() - new Date(since).getTime()) / 86400000));
      items = [...others, {
        description: `Giường bệnh ${bed.bedNumber} (${days} ngày × ${bedFee.toLocaleString("vi-VN")}đ)`,
        amount: days * bedFee,
        type: "bed",
        quantity: days,
        unitPrice: bedFee,
        unit: "ngày",
      }];
      changes.push(`Tiền giường ${bed.bedNumber}: ${days} ngày`);
    }

    const prevTotal = invoice.totalAmount;
    const nextTotal = items.reduce((sum, it) => sum + (it.amount || 0), 0);
    if (nextTotal !== prevTotal && invoice.orderCode) {
      const released = await releasePayOSLink(invoice, "Hóa đơn cập nhật dịch vụ phát sinh");
      if (released.status === "PAID") {
        return respondPaidOrUnderpaidPayos(
          res,
          invoice,
          "SyncServices",
          released.amountPaid,
          "Mã VietQR của hóa đơn này vừa nhận tiền — không thể sửa dịch vụ trên hóa đơn đã thanh toán."
        );
      }
      if (MONEY_IN_FLIGHT.includes(released.status) || released.status === "UNKNOWN") {
        return res.status(409).json({ message: inFlightMessage(released.status) || "Giao dịch VietQR đang xử lý, không thể cập nhật dịch vụ hóa đơn lúc này." });
      }
    }
    invoice.items = items;
    invoice.totalAmount = nextTotal;

    await invoice.save();

    // Tổng tiền có thể vừa đổi / hóa đơn chưa áp BHYT → tính lại phần BHYT theo thẻ hợp lệ của bệnh nhân
    const bhytAuto = await reconcileBhytAfterTotalChange(invoice);
    if (bhytAuto.applied) changes.push(`tự áp BHYT ${bhytAuto.coverageRate}%`);

    return res.status(200).json({
      success: true,
      message: changes.length ? `Đã cập nhật: ${changes.join(", ")}.` : "Không có dịch vụ phát sinh mới.",
      invoice,
      bhytAuto,
    });
  } catch (error) {
    return res.status(500).json({ message: "Lỗi cập nhật dịch vụ phát sinh", error: error.message });
  }
};

// @desc    Lễ tân ghi nhận khoản chuyển khoản đối chiếu được trên sao kê ngân hàng
//          (tiền vào mã VietQR đã hủy / hết hạn mà PayOS không ghi nhận, hoặc bệnh nhân chuyển khoản trực tiếp)
// @route   POST /api/v1/invoices/:id/bank-transfer
// @access  Private (Receptionist, Hospital Admin, Admin)
export const recordBankTransfer = async (req, res) => {
  let lockedId = null;
  try {
    const reference = String(req.body.reference || "").trim();
    const amount = Math.round(Number(req.body.amount));
    const note = String(req.body.note || "").trim();
    if (!reference) return res.status(400).json({ message: "Vui lòng nhập mã giao dịch / số bút toán trên sao kê ngân hàng." });
    if (!(amount > 0)) return res.status(400).json({ message: "Số tiền chuyển khoản không hợp lệ." });

    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ message: "Không tìm thấy hóa đơn." });
    if (!["admin", "system_admin"].includes(req.user.role) && String(invoice.hospitalId) !== String(req.user.hospitalId)) {
      return res.status(403).json({ message: "Không có quyền thao tác hóa đơn này." });
    }
    // Một giao dịch ngân hàng chỉ được ghi nhận cho một hóa đơn
    const usedRef = await Invoice.findOne({ hospitalId: invoice.hospitalId, "bankTransfers.reference": reference }).select("_id").lean();
    if (usedRef) {
      return res.status(409).json({ message: `Mã giao dịch "${reference}" đã được ghi nhận cho ${String(usedRef._id) === String(invoice._id) ? "hóa đơn này" : "một hóa đơn khác"}.` });
    }
    const entry = { reference, amount, note, recordedBy: req.user.id, recordedAt: new Date() };

    // Hóa đơn đã thanh toán / đã hoàn mà sao kê có thêm tiền → bệnh nhân trả trùng, cần hoàn khoản dư
    if (!["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) {
      invoice.bankTransfers.push(entry);
      invoice.duplicatePayment = {
        flagged: true,
        detectedAt: new Date(),
        orderCode: null,
        amount,
        note: `Sao kê ghi nhận thêm ${amount.toLocaleString("vi-VN")}đ (mã GD ${reference}) trong khi hóa đơn đã ${invoice.status} (${invoice.paymentMethod || "—"}) → cần hoàn khoản dư cho bệnh nhân.`,
      };
      await invoice.save();
      return res.status(200).json({ message: "Đã ghi nhận chuyển khoản và gắn cờ THU TRÙNG — cần hoàn tiền cho bệnh nhân.", duplicate: true, invoice });
    }

    const lock = await Invoice.updateOne(
      { _id: invoice._id, status: { $in: ["chờ thanh toán", "thanh toán một phần"] }, $or: [{ payLock: null }, { payLock: { $lt: new Date(Date.now() - 60 * 1000) } }] },
      { $set: { payLock: new Date() } }
    );
    if (!lock.modifiedCount) return res.status(409).json({ message: "Hóa đơn đang được xử lý thanh toán ở một yêu cầu khác. Vui lòng tải lại." });
    lockedId = invoice._id;

    // Số tiền phải trả hiện tại (đã gồm thuốc theo đơn & BHYT)
    const drugSync = await syncPrescriptionDrugs(invoice);
    if (drugSync.changed) await invoice.save();
    if (["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) {
      const bhytAuto = await reconcileBhytAfterTotalChange(invoice);
      if (bhytAuto.code === "PAID_BEFORE_BHYT" || bhytAuto.code === "PAYOS_IN_FLIGHT" || bhytAuto.code === "APPLY_IN_PROGRESS") {
        return res.status(409).json({ code: bhytAuto.code, message: bhytAuto.reason });
      }
    }
    const owed = remainingOwedOf(invoice);
    if (amount < owed) {
      return res.status(400).json({ message: `Số tiền trên sao kê (${amount.toLocaleString("vi-VN")}đ) ít hơn số bệnh nhân phải trả (${owed.toLocaleString("vi-VN")}đ). Thu thêm phần còn thiếu trước khi ghi nhận.` });
    }

    // Mã VietQR còn chờ → hủy để không thu thêm lần nữa; mã đó cũng đã được trả → ghi nhận VietQR, khoản sao kê là thu trùng
    const released = await releasePayOSLink(invoice, "Đã nhận chuyển khoản (đối chiếu sao kê)");
    if (released.status === "PAID") {
      const payRes = await markInvoicePaidByPayOS(invoice, "Check", invoice.orderCode, released.amountPaid);
      if (payRes === "underpaid" || (!payRes && invoice.status === "thanh toán một phần")) {
        if (!payRes && invoice.orderCode) {
          await Invoice.updateOne({ _id: invoice._id }, { $unset: { orderCode: 1 } }).catch(() => {});
          invoice.orderCode = undefined;
        }
        return res.status(409).json({
          code: "PAYOS_UNDERPAID",
          underpaid: true,
          alreadyPaid: false,
          message: UNDERPAID_PAYOS_MSG,
          invoice,
        });
      }
      invoice.bankTransfers.push(entry);
      invoice.duplicatePayment = {
        flagged: true,
        detectedAt: new Date(),
        orderCode: null,
        amount,
        note: `Hóa đơn đã được trả qua VietQR, sao kê ghi nhận thêm ${amount.toLocaleString("vi-VN")}đ (mã GD ${reference}) → cần hoàn khoản dư cho bệnh nhân.`,
      };
      await invoice.save();
      return res.status(200).json({ message: "Hóa đơn đã được trả qua VietQR — khoản chuyển khoản này được gắn cờ THU TRÙNG.", duplicate: true, invoice });
    }
    if (MONEY_IN_FLIGHT.includes(released.status) || released.status === "UNKNOWN") {
      await invoice.save();
      return res.status(409).json({ code: "PAYOS_IN_FLIGHT", message: inFlightMessage(released.status) });
    }
    const prevStatus = invoice.status;
    const prevPaidAmount = Number(invoice.paidAmount) || 0;
    const prevPaymentMethod = invoice.paymentMethod || "";
    const prevPaidAt = invoice.paidAt || null;
    const prevPaidOrderCode = invoice.paidOrderCode ?? null;
    const prevDuplicatePayment = invoice.duplicatePayment
      ? (typeof invoice.duplicatePayment.toObject === "function" ? invoice.duplicatePayment.toObject() : { ...invoice.duplicatePayment })
      : { flagged: false, detectedAt: null, orderCode: null, amount: 0, note: "" };

    invoice.bankTransfers.push(entry);
    invoice.status = "đang xử lý";
    invoice.paymentMethod = "chuyển khoản";
    invoice.paidAt = new Date();
    invoice.paidAmount = totalOwedOf(invoice);
    if (amount > owed) {
      invoice.duplicatePayment = {
        flagged: true,
        detectedAt: new Date(),
        orderCode: null,
        amount: amount - owed,
        note: `Bệnh nhân chuyển ${amount.toLocaleString("vi-VN")}đ, nhiều hơn số phải trả ${owed.toLocaleString("vi-VN")}đ → cần hoàn ${(amount - owed).toLocaleString("vi-VN")}đ.`,
      };
    }
    // Lưu ngay thông tin chuyển khoản xuống DB trước khi trừ kho để không mất mã bút toán / paidAt khi thiếu kho
    await invoice.save();
    // Tiền đã về → trừ kho FEFO & đóng lượt khám; thiếu kho thì chuyển "đang xử lý" + báo dược sĩ thay vì chặn
    const result = await finalizeReceivedPayment(invoice, {
      userId: req.user.id,
      reason: `Chuyển khoản theo sao kê mã GD ${reference}`,
      label: `chuyển khoản ${reference}`,
      rollback: {
        prevStatus,
        prevPaidAmount,
        prevPaidOrderCode,
        prevPaymentMethod,
        prevPaidAt,
        prevDuplicatePayment,
        pullBankTransferRef: reference,
      },
    });
    if (result === "retry") {
      return res.status(503).json({ message: "Lỗi hạ tầng tạm thời khi ghi nhận — vui lòng bấm ghi nhận lại sau ít giây." });
    }
    return res.status(200).json({
      message: result === "flagged"
        ? "Đã ghi nhận chuyển khoản nhưng chưa xuất được kho thuốc — hóa đơn chuyển 'đang xử lý', đã báo dược sĩ."
        : "Đã ghi nhận chuyển khoản, hóa đơn chuyển sang \"Đã thanh toán\".",
      invoice,
    });
  } catch (error) {
    return res.status(500).json({ message: "Lỗi ghi nhận chuyển khoản", error: error.message });
  } finally {
    if (lockedId) await Invoice.updateOne({ _id: lockedId }, { $set: { payLock: null } }).catch(() => {});
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// [Q-BILLING-02 / BUG-BILLING-001] LUỒNG HOÀN TIỀN 2 BƯỚC PHÂN TẦNG (MAKER-CHECKER)
// ─────────────────────────────────────────────────────────────────────────────

// @desc    Danh sách yêu cầu hoàn tiền đang chờ duyệt của viện
// @route   GET /api/v1/invoices/refund-requests/pending
// @access  Private (Receptionist, Hospital Admin)
export const getPendingRefundRequests = async (req, res) => {
  try {
    const requests = await Invoice.find({
      hospitalId: req.user.hospitalId,
      // gồm cả hóa đơn kẹt trừ kho có yêu cầu hoàn do dược sĩ/BGĐ lập (cancel_refund)
      status: { $in: ["đã thanh toán", "đang xử lý"] },
      "refundApproval.approvalStatus": "pending_second_approval",
    })
      .select("patientId totalAmount patientPayAmount refundApproval largeRefundReview createdAt")
      .populate("patientId", "profile.name profile.fullName")
      .populate("refundApproval.firstApproverId", "profile.name profile.fullName email")
      .sort({ "refundApproval.requestedAt": 1 })
      .lean();
    return res.status(200).json({ success: true, requests });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Lỗi máy chủ" });
  }
};

// @desc    Bước 1 (Maker): Tạo yêu cầu hoàn tiền (hoặc hoàn ngay nếu dưới 10.000.000 VNĐ)
// @route   POST /api/v1/invoices/:id/refund/request
// @access  Private (Receptionist, Hospital Admin)
export const requestInvoiceRefund = async (req, res) => {
  try {
    const { id } = req.params;
    const { refundReason, requestedAmount, itemsToRefund } = req.body || {};

    if (!REFUND_ROLES.includes(req.user?.role)) {
      return res.status(403).json({ success: false, message: "Không có quyền lập yêu cầu hoàn tiền." });
    }

    const invoice = await Invoice.findById(id);
    if (!invoice) return res.status(404).json({ success: false, message: "Không tìm thấy hóa đơn." });

    if (!isSameHospital(invoice, req.user)) {
      return res.status(403).json({ success: false, message: "Không có quyền xử lý hóa đơn của bệnh viện khác." });
    }

    if (invoice.status !== "đã thanh toán") {
      return res.status(400).json({
        success: false,
        message: `Chỉ hóa đơn 'đã thanh toán' mới được yêu cầu hoàn tiền (hiện tại: '${invoice.status}').`,
      });
    }

    const thresholdAmount = refundThresholdAmount(invoice);
    const refundableAmount = refundablePatientAmount(invoice);
    if (requestedAmount !== undefined && requestedAmount !== null) {
      const requested = Number(requestedAmount);
      if (!Number.isFinite(requested) || requested <= 0 || requested > refundableAmount) {
        return res.status(400).json({
          success: false,
          message: "Số tiền yêu cầu hoàn không hợp lệ: phải lớn hơn 0 và không vượt quá số tiền bệnh nhân còn có thể hoàn.",
        });
      }
    }

    // QA-14: hoàn theo số tiền chỉ hỗ trợ hoàn toàn bộ; hoàn một phần phải chọn dòng (itemsToRefund)
    const hasItems = Array.isArray(itemsToRefund) && itemsToRefund.length > 0;
    if (requestedAmount !== undefined && requestedAmount !== null && !hasItems && Math.round(Number(requestedAmount)) !== refundableAmount) {
      return res.status(400).json({
        success: false,
        message: `Hoàn một phần cần chọn dòng dịch vụ cần hoàn. Không chọn dòng thì số tiền hoàn phải bằng ${refundableAmount.toLocaleString("vi-VN")}đ.`,
      });
    }

    if (thresholdAmount < REFUND_DUAL_APPROVAL_THRESHOLD) {
      return refundInvoice(req, res);
    }

    const opened = await openRefundRequest(invoice, req.user, { refundReason, itemsToRefund });
    if (!opened) return res.status(409).json(REFUND_ALREADY_PENDING);

    return res.status(202).json({
      success: true,
      message: "Đã khởi tạo yêu cầu hoàn tiền (Maker). Chờ người có thẩm quyền cấp 2 (Checker) phê duyệt độc lập.",
      approvalStatus: "pending_second_approval",
      requiredRole: opened.refundApproval.requiredRole,
      largeRefundReviewRequired: opened.largeRefundReview.required,
      invoice: opened,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Lỗi máy chủ" });
  }
};

// Người duyệt, người từ chối phải đúng thẩm quyền theo giá trị hóa đơn và khác người lập.
const checkRefundDecisionAuthority = (invoice, user) => {
  if (invoice.refundApproval?.approvalStatus !== "pending_second_approval") {
    return { status: 409, message: "Hóa đơn không có yêu cầu hoàn tiền đang chờ duyệt." };
  }
  const makerId = String(invoice.refundApproval.firstApproverId || "");
  if (!makerId || String(user.id || user._id) === makerId) {
    return {
      status: 403,
      message: "Vi phạm nguyên tắc Maker-Checker: Người phê duyệt bước 2 bắt buộc phải khác người tạo yêu cầu bước 1.",
    };
  }
  const needsAdmin =
    refundThresholdAmount(invoice) >= REFUND_ADMIN_APPROVAL_THRESHOLD ||
    invoice.refundApproval.requiredRole === "hospital_admin";
  if (needsAdmin && user.role !== "hospital_admin") {
    return { status: 403, message: "Khoản hoàn tiền từ 50.000.000 VNĐ trở lên bắt buộc phải do Ban Giám đốc (hospital_admin) quyết định." };
  }
  return null;
};

// @desc    Bước 2 (Checker): Phê duyệt độc lập yêu cầu hoàn tiền & thực thi hoàn tiền
// @route   POST /api/v1/invoices/:id/refund/approve
// @access  Private (Receptionist [10M-<50M], Hospital Admin [mọi mức])
export const approveInvoiceRefund = async (req, res) => {
  try {
    const { id } = req.params;
    if (!REFUND_ROLES.includes(req.user?.role)) {
      return res.status(403).json({ success: false, message: "Không có quyền phê duyệt hoàn tiền." });
    }

    const invoice = await Invoice.findById(id);
    if (!invoice) return res.status(404).json({ success: false, message: "Không tìm thấy hóa đơn." });

    if (!isSameHospital(invoice, req.user)) {
      return res.status(403).json({ success: false, message: "Không có quyền xử lý hóa đơn của bệnh viện khác." });
    }

    const authorityError = checkRefundDecisionAuthority(invoice, req.user);
    if (authorityError) {
      return res.status(authorityError.status).json({ success: false, message: authorityError.message });
    }

    const currentUserId = String(req.user.id || req.user._id);

    // Khoản từ 300 triệu đồng cần thêm một Ban Giám đốc khác kiểm tra trước khi duyệt
    if (refundThresholdAmount(invoice) >= LARGE_REFUND_REVIEW_THRESHOLD) {
      const reviewerId = invoice.largeRefundReview?.reviewedBy ? String(invoice.largeRefundReview.reviewedBy) : null;
      if (!reviewerId) {
        return res.status(403).json({
          success: false,
          code: "LARGE_REFUND_REVIEW_REQUIRED",
          message: "Khoản hoàn từ 300.000.000 VNĐ cần một Ban Giám đốc khác kiểm tra (large-review) trước khi phê duyệt.",
        });
      }
      if (reviewerId === currentUserId) {
        return res.status(403).json({
          success: false,
          code: "LARGE_REFUND_REVIEW_REQUIRED",
          message: "Người kiểm tra và người phê duyệt khoản hoàn lớn phải là hai người khác nhau.",
        });
      }
    }

    // Xác thực bước 2: lộ phiên đăng nhập của người duyệt thôi thì không đủ để duyệt tiền
    if (!(await hasFreshStepUp(currentUserId))) {
      return res.status(403).json({
        success: false,
        code: "STEP_UP_REQUIRED",
        message: "Vui lòng xác thực bước 2 bằng mã OTP email trước khi phê duyệt hoàn tiền (hiệu lực 5 phút).",
      });
    }

    // Giành quyền duyệt atomic: 2 người bấm cùng lúc thì chỉ một người được thực thi hoàn tiền
    const claimed = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        status: { $in: ["đã thanh toán", "thanh toán một phần", "đang xử lý"] },
        "refundApproval.approvalStatus": "pending_second_approval",
        "refundApproval.firstApproverId": { $ne: currentUserId },
      },
      {
        $set: {
          "refundApproval.approvalStatus": "approved",
          "refundApproval.secondApproverId": currentUserId,
          "refundApproval.approvedAt": new Date(),
        },
      },
      { new: true }
    );
    if (!claimed) {
      return res.status(409).json({ success: false, message: "Yêu cầu hoàn tiền này vừa được người khác xử lý." });
    }

    await recordAuditLog({
      action: AUDIT_ACTIONS.REFUND_APPROVED,
      actorId: currentUserId,
      actorRole: req.user.role,
      hospitalId: claimed.hospitalId,
      targetModel: "Invoice",
      targetId: String(claimed._id),
      metadata: {
        makerId: String(claimed.refundApproval.firstApproverId),
        amount: claimed.refundApproval.requestedAmount,
        reviewedBy: claimed.largeRefundReview?.reviewedBy ? String(claimed.largeRefundReview.reviewedBy) : null,
      },
    });

    try {
      // Phạm vi và lý do hoàn lấy từ yêu cầu đã lập, không lấy từ request của người duyệt
      return await performRefund(req, res, claimed, {
        refundReason: claimed.refundApproval.requestedReason || "Phê duyệt hoàn tiền cấp 2",
        itemsToRefund: claimed.refundApproval.requestedItems || undefined,
      });
    } catch (refundErr) {
      console.error("Lỗi thực thi hoàn tiền sau phê duyệt:", refundErr);
      await Invoice.updateOne(
        { _id: claimed._id, "refundApproval.approvalStatus": "approved" },
        {
          $set: {
            "refundApproval.approvalStatus": "pending_second_approval",
            "refundApproval.secondApproverId": null,
            "refundApproval.approvedAt": null,
          },
        }
      );
      if (refundErr?.statusCode === 400) {
        return res.status(400).json({ success: false, message: refundErr.message });
      }
      return res.status(500).json({ success: false, message: "Không thực thi được hoàn tiền. Yêu cầu đã quay về trạng thái chờ duyệt." });
    }
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Lỗi máy chủ" });
  }
};

// @desc    Từ chối yêu cầu hoàn tiền bước 2
// @route   POST /api/v1/invoices/:id/refund/reject
// @access  Private (cùng thẩm quyền với người duyệt)
export const rejectInvoiceRefund = async (req, res) => {
  try {
    const { id } = req.params;
    const { rejectReason } = req.body || {};

    if (!REFUND_ROLES.includes(req.user?.role)) {
      return res.status(403).json({ success: false, message: "Không có quyền từ chối yêu cầu hoàn tiền." });
    }

    const invoice = await Invoice.findById(id);
    if (!invoice) return res.status(404).json({ success: false, message: "Không tìm thấy hóa đơn." });

    if (!isSameHospital(invoice, req.user)) {
      return res.status(403).json({ success: false, message: "Không có quyền xử lý hóa đơn của bệnh viện khác." });
    }

    const authorityError = checkRefundDecisionAuthority(invoice, req.user);
    if (authorityError) {
      return res.status(authorityError.status).json({ success: false, message: authorityError.message });
    }

    const reason = String(rejectReason || "Không đủ điều kiện hoàn tiền").trim();
    const rejected = await Invoice.findOneAndUpdate(
      { _id: invoice._id, "refundApproval.approvalStatus": "pending_second_approval" },
      {
        $set: {
          "refundApproval.approvalStatus": "rejected",
          "refundApproval.rejectedBy": req.user.id || req.user._id,
          "refundApproval.rejectedAt": new Date(),
          "refundApproval.rejectReason": reason,
        },
      },
      { new: true }
    );
    if (!rejected) {
      return res.status(409).json({ success: false, message: "Yêu cầu hoàn tiền này vừa được người khác xử lý." });
    }

    await recordAuditLog({
      action: AUDIT_ACTIONS.REFUND_REJECTED,
      actorId: req.user.id || req.user._id,
      actorRole: req.user.role,
      hospitalId: rejected.hospitalId,
      targetModel: "Invoice",
      targetId: String(rejected._id),
      metadata: { rejectReason: reason },
    });

    return res.status(200).json({ success: true, message: "Đã từ chối yêu cầu hoàn tiền.", invoice: rejected });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Lỗi máy chủ" });
  }
};

// @desc    Ban Giám đốc thứ hai kiểm tra khoản hoàn từ 300.000.000 VNĐ (kiểm soát nội bộ)
// @route   PUT /api/v1/invoices/:id/refund/large-review
// @access  Private (Hospital Admin, khác người lập yêu cầu)
export const reviewLargeRefund = async (req, res) => {
  try {
    if (req.user?.role !== "hospital_admin") {
      return res.status(403).json({ success: false, message: "Chỉ Ban Giám đốc bệnh viện mới được kiểm tra khoản hoàn lớn." });
    }

    const note = String(req.body?.note || "").trim();
    if (note.length < 10) {
      return res.status(400).json({ success: false, message: "Vui lòng ghi nội dung kiểm tra, tối thiểu 10 ký tự." });
    }

    const invoice = await Invoice.findById(req.params.id);
    if (!invoice) return res.status(404).json({ success: false, message: "Không tìm thấy hóa đơn." });

    if (!isSameHospital(invoice, req.user)) {
      return res.status(403).json({ success: false, message: "Không có quyền xử lý hóa đơn của bệnh viện khác." });
    }
    if (invoice.refundApproval?.approvalStatus !== "pending_second_approval") {
      return res.status(409).json({ success: false, message: "Hóa đơn không có yêu cầu hoàn tiền đang chờ duyệt." });
    }
    if (refundThresholdAmount(invoice) < LARGE_REFUND_REVIEW_THRESHOLD) {
      return res.status(400).json({ success: false, message: "Khoản hoàn này chưa tới ngưỡng cần kiểm tra bổ sung." });
    }

    const currentUserId = String(req.user.id || req.user._id);
    if (String(invoice.refundApproval.firstApproverId) === currentUserId) {
      return res.status(403).json({ success: false, message: "Người lập yêu cầu không được tự kiểm tra khoản hoàn của mình." });
    }

    const reviewerName = req.user.profile?.fullName || req.user.profile?.name || req.user.email || "Ban Giám đốc";
    const reviewed = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        "refundApproval.approvalStatus": "pending_second_approval",
        "largeRefundReview.reviewedBy": null,
      },
      {
        $set: {
          "largeRefundReview.reviewedBy": currentUserId,
          "largeRefundReview.reviewedByName": reviewerName,
          "largeRefundReview.reviewedAt": new Date(),
          "largeRefundReview.note": note,
        },
      },
      { new: true }
    );
    if (!reviewed) {
      return res.status(409).json({ success: false, message: "Khoản hoàn này đã được kiểm tra hoặc vừa được xử lý." });
    }

    await recordAuditLog({
      action: AUDIT_ACTIONS.LARGE_REFUND_REVIEWED,
      actorId: currentUserId,
      actorRole: req.user.role,
      hospitalId: reviewed.hospitalId,
      targetModel: "Invoice",
      targetId: String(reviewed._id),
      metadata: { note },
    });

    return res.status(200).json({ success: true, message: "Đã ghi nhận kết quả kiểm tra khoản hoàn lớn.", invoice: reviewed });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Lỗi máy chủ" });
  }
};

