import { Visit } from "../../models/visit.model.js";
import { Hospital } from "../../models/hospital.model.js";
import { Drug } from "../pharmacy/models/drug.model.js";
import { Prescription } from "../pharmacy/models/prescription.model.js";
import { planFEFO } from "../pharmacy/services/batchStock.service.js";
import { User } from "../auth/models/user.model.js";
import { Invoice } from "./models/invoice.model.js";
import { executeWithTransaction } from "../../utils/transaction.util.js";
import { createNotificationInternal } from "../../controllers/notification.controller.js";
import { syncWorkflowTasks } from "../../controllers/task.controller.js";
import { publishQueueEvent } from "../../services/queueEvents.service.js";
// Hàm trừ kho theo lô FEFO dùng chung của mọi luồng thanh toán (import vòng: chỉ gọi lúc chạy, không dùng khi nạp module)
import { deductStockForInvoice } from "./invoice.controller.js";

const escapeRx = (s) => String(s || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Đơn thuốc chưa tính tiền của lượt khám (lọc theo bệnh viện để chạy được cả trong webhook không có ngữ cảnh người dùng).
 * Không khớp theo mốc thời gian (đơn kê trước khi mở lượt khám) → đối chiếu theo tên thuốc đang có trên hóa đơn.
 */
const findOpenPrescription = async (invoice, visit) => {
  if (!visit) return null;
  const base = { hospitalId: invoice.hospitalId, patient_id: visit.patientId, isBilled: { $ne: true } };
  const byVisit = await Prescription.findOne({
    ...base,
    $or: [
      { visitId: visit._id },
      { visitId: null, createdAt: { $gte: visit.createdAt } },
      { invoiceId: invoice._id },
    ],
  }).sort({ createdAt: -1 });
  if (byVisit) return byVisit;
  const invDrugNames = (invoice.items || [])
    .filter((it) => it.type === "drug")
    .map((it) => (it.drugName || "").trim().toLowerCase())
    .filter(Boolean);
  if (!invDrugNames.length) return null;
  const candidates = await Prescription.find({
    ...base,
    $or: [{ visitId: visit._id }, { visitId: null }],
  }).sort({ createdAt: -1 });
  return candidates.find((p) => (p.drugs || []).some((d) => invDrugNames.includes((d.name || "").trim().toLowerCase()))) || null;
};

const loadDrugs = async (invoice, prescription) => {
  const names = (prescription?.drugs || []).map((d) => new RegExp(`^${escapeRx(d.name)}$`, "i"));
  if (!names.length) return [];
  return Drug.find({ hospitalId: invoice.hospitalId, name: { $in: names } });
};

/**
 * Đưa thuốc theo đơn (chưa tính tiền) vào hóa đơn — CHƯA trừ kho.
 * Gọi khi mở hóa đơn ở quầy / trước khi tạo mã VietQR / trước khi thu để số tiền hiển thị đã gồm tiền thuốc.
 * Trả về { changed, shortages: [câu báo thiếu kho] }. Nơi gọi tự save hóa đơn.
 */
export const syncPrescriptionDrugs = async (invoice) => {
  if (!invoice?.visitId || !["chờ thanh toán", "thanh toán một phần"].includes(invoice.status)) return { changed: false, shortages: [] };
  const visit = await Visit.findById(invoice.visitId);
  const prescription = await findOpenPrescription(invoice, visit);
  if (!prescription?.drugs?.length) return { changed: false, shortages: [] };

  const dbDrugs = await loadDrugs(invoice, prescription);
  const shortages = [];
  const existingDrugItems = (invoice.items || []).filter((it) => it.type === "drug");
  const drugItems = prescription.drugs.map((pDrug) => {
    const rx = new RegExp(`^${escapeRx(pDrug.name)}$`, "i");
    const dbDrug = dbDrugs.find((d) => rx.test(d.name));
    const prevItem = existingDrugItems.find((it) => rx.test(it.drugName || "") || (it.description || "").toLowerCase().includes((pDrug.name || "").toLowerCase()));
    const alreadyDispensed = prevItem?.dispenseStatus === "DISPENSED";
    if (!alreadyDispensed) {
      if (!dbDrug) {
        shortages.push(`Thuốc '${pDrug.name}' không tồn tại trong danh mục kho thuốc của bệnh viện.`);
      } else if (Array.isArray(dbDrug.batches) && dbDrug.batches.length > 0) {
        const { shortage, expiredQty } = planFEFO(dbDrug.batches, pDrug.quantity);
        if (shortage > 0) {
          const usableQty = Math.max(0, Number(pDrug.quantity) - shortage);
          shortages.push(`Thuốc '${pDrug.name}' không đủ tồn kho còn hạn (khả dụng ${usableQty}${expiredQty > 0 ? `, hết hạn ${expiredQty}` : ""}, cần ${pDrug.quantity}).`);
        }
      } else if (dbDrug.stock && (Number(dbDrug.stock.quantity) || 0) < pDrug.quantity) {
        shortages.push(`Thuốc '${pDrug.name}' không đủ tồn kho (hiện có ${dbDrug.stock.quantity}, cần ${pDrug.quantity}).`);
      }
    }
    const unitPrice = (dbDrug && dbDrug.price) || pDrug.price || pDrug.unitPrice || 0;
    return {
      description: `Thuốc: ${pDrug.name} (SL: ${pDrug.quantity} ${pDrug.unit || "Viên"})`,
      amount: unitPrice * pDrug.quantity,
      type: "drug",
      drugId: dbDrug ? dbDrug._id : (prevItem?.drugId || null),
      drugName: pDrug.name,
      quantity: pDrug.quantity,
      unitPrice,
      unit: pDrug.unit || dbDrug?.stock?.unit || "Viên",
      dosage: pDrug.dosage || null,
      ...(alreadyDispensed ? {
        dispenseStatus: prevItem.dispenseStatus,
        dispensedAt: prevItem.dispensedAt,
        dispensedBy: prevItem.dispensedBy,
        batches: prevItem.batches || [],
      } : {}),
    };
  });

  // So với dòng thuốc đang có trong hóa đơn → chỉ thay khi đơn thuốc khác đi
  const key = (it) => `${it.drugName || it.description}|${it.quantity}|${it.amount}`;
  const current = invoice.items.filter((it) => it.type === "drug").map(key).sort().join(";");
  const next = drugItems.map(key).sort().join(";");
  if (current === next) return { changed: false, shortages };

  invoice.items = [...invoice.items.filter((it) => it.type !== "drug"), ...drugItems];
  invoice.totalAmount = invoice.items.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
  if (invoice.patientPayAmount !== undefined && invoice.patientPayAmount !== null) {
    invoice.patientPayAmount = Math.max(0, Math.round(invoice.totalAmount - (invoice.bhytInfo?.bhytAmount || 0)));
  }
  return { changed: true, shortages };
};

// Chỉ đóng lượt khám khi quy trình lâm sàng đã xong ('hoàn tất', 'chờ nhập viện', 'no_show').
// Nếu thu phí trước khi hoàn tất khám / chụp MRI (VD: 'chờ chụp', 'chờ chụp lại',
// 'chờ chụp sau phẫu thuật', 'đang chụp', 'đang khám'...), chỉ gắn invoiceId để mở cổng
// viện phí và GIỮ NGUYÊN visit.status để ca bệnh không biến mất khỏi hàng chờ KTV/bác sĩ.
export const CLOSABLE_ON_PAYMENT_STATUSES = ["hoàn tất", "chờ nhập viện", "no_show"];

export const syncVisitAfterPayment = async (visit, invoiceId, sessOpts = {}) => {
  if (!visit) return false;
  visit.invoiceId = invoiceId;
  if (CLOSABLE_ON_PAYMENT_STATUSES.includes(visit.status)) {
    const hasOtherUnpaid = await Invoice.exists({
      visitId: visit._id,
      hospitalId: visit.hospitalId,
      _id: { $ne: invoiceId },
      status: { $in: ["chờ thanh toán", "thanh toán một phần", "đang xử lý"] },
    }).session(sessOpts.session || null);
    if (!hasOtherUnpaid) {
      visit.status = "đã đóng";
    }
  }
  await visit.save(sessOpts);
  if (visit.status === "đã đóng") {
    await syncWorkflowTasks({
      visitId: visit._id,
      hospitalId: visit.hospitalId,
      completeSteps: [8],
      skipSteps: [1, 2, 3, 4, 5, 6, 7],
      session: sessOpts.session || null,
    });
  }
  return visit.status === "đã đóng";
};

/**
 * Hóa đơn vừa được thu tiền: trừ kho thuốc theo lô FEFO (ghi nguồn lô lên dòng hóa đơn để hoàn vị khi refund),
 * đánh dấu đơn thuốc đã tính tiền, đồng bộ lượt khám (chỉ đóng khi ca đã hoàn tất). Chạy trong session nếu có.
 * Kho không đủ / thuốc không có trong danh mục → ném lỗi có err.code (STOCK_SHORTAGE / DRUG_NOT_FOUND / ...).
 */
export const dispenseAndCloseVisit = async (invoice, { userId = null, session = null, reason = "" } = {}) => {
  const sessOpts = session ? { session } : {};
  const visit = invoice.visitId ? await Visit.findById(invoice.visitId).session(session || null) : null;
  const prescription = await findOpenPrescription(invoice, visit);

  const stockRes = await deductStockForInvoice({
    invoice,
    session,
    performedBy: userId,
    reason: reason || `Thanh toán hóa đơn ${invoice._id} (${invoice.paymentMethod || "—"})`,
  });
  if (!stockRes.success) {
    const err = new Error(stockRes.error || "Thiếu tồn kho dược phẩm");
    err.code = stockRes.code || "STOCK_SHORTAGE";
    throw err;
  }
  invoice.stockDeductionStatus = "DEDUCTED";

  if (prescription) {
    prescription.isBilled = true;
    prescription.invoiceId = invoice._id;
    await prescription.save(sessOpts);
  }
  await syncVisitAfterPayment(visit, invoice._id, sessOpts);
  return stockRes;
};

const TRANSIENT_CODES = ["ETIMEDOUT", "ECONNRESET", 112, "CONCURRENT_CONFLICT"];
const isTransient = (err) =>
  TRANSIENT_CODES.includes(err?.code) ||
  /WriteConflict|timed out|MongoNetworkError|TransientTransactionError/.test(err?.message || "");

/**
 * Tiền ĐÃ về (VietQR / chuyển khoản theo sao kê): trừ kho + đóng lượt khám + chuyển "đã thanh toán" trong 1 giao dịch.
 * Không được chặn hay quay về "chờ thanh toán" vì bệnh nhân đã trả tiền:
 *  - Lỗi hạ tầng tạm thời → giữ "chờ thanh toán" để webhook / tác vụ đối soát thử lại (tối đa 5 lần)
 *  - Thiếu kho / lỗi vĩnh viễn → "đang xử lý" + cờ trừ kho, báo dược sĩ & quản trị (luồng gỡ kẹt resolve-processing)
 * Trả về "paid" | "retry" | "flagged". Hóa đơn (bản trong bộ nhớ) được cập nhật theo kết quả.
 */
export const finalizeReceivedPayment = async (invoice, { userId = null, reason = "", label = "", rollback = null } = {}) => {
  try {
    await executeWithTransaction(async (session) => {
      await dispenseAndCloseVisit(invoice, { userId, session, reason });
      invoice.status = "đã thanh toán";
      await invoice.save(session ? { session } : {});
    });
    publishQueueEvent(invoice.hospitalId, { type: "visit.updated" });
    return "paid";
  } catch (err) {
    if (isTransient(err)) {
      const retries = (invoice.webhookRetryCount || 0) + 1;
      if (retries < 5) {
        const restoredStatus = rollback?.prevStatus || "chờ thanh toán";
        const note = `Lỗi hạ tầng tạm thời khi ghi nhận ${label} (lần ${retries}/5): ${err.message}. Hệ thống sẽ thử lại.`;
        const setDoc = {
          status: restoredStatus,
          webhookRetryCount: retries,
          paymentNotes: note,
        };
        if (rollback) {
          setDoc.paidAmount = rollback.prevPaidAmount ?? 0;
          setDoc.paymentMethod = rollback.prevPaymentMethod ?? "";
          setDoc.paidAt = rollback.prevPaidAt ?? null;
          setDoc.paidOrderCode = rollback.prevPaidOrderCode ?? null;
          if (rollback.prevDuplicatePayment !== undefined) {
            setDoc.duplicatePayment = rollback.prevDuplicatePayment;
          }
          if (rollback.resetLinkOrderCode && Array.isArray(invoice.payosLinks)) {
            const entry = invoice.payosLinks.find((l) => Number(l.orderCode) === Number(rollback.resetLinkOrderCode));
            if (entry) entry.status = rollback.resetLinkStatus || "PROCESSING";
            setDoc.payosLinks = invoice.payosLinks;
          }
        }
        const pullDoc = {};
        if (rollback?.pullCreditedOrderCode !== undefined && rollback?.pullCreditedOrderCode !== null) {
          pullDoc.creditedOrderCodes = rollback.pullCreditedOrderCode;
        }
        if (rollback?.pullBankTransferRef) {
          pullDoc.bankTransfers = { reference: rollback.pullBankTransferRef };
        }
        const updateOp = Object.keys(pullDoc).length > 0 ? { $set: setDoc, $pull: pullDoc } : { $set: setDoc };
        await Invoice.updateOne({ _id: invoice._id }, updateOp).catch(() => {});
        invoice.status = restoredStatus;
        invoice.webhookRetryCount = retries;
        invoice.paymentNotes = note;
        if (rollback) {
          invoice.paidAmount = setDoc.paidAmount;
          invoice.paymentMethod = setDoc.paymentMethod;
          invoice.paidAt = setDoc.paidAt;
          invoice.paidOrderCode = setDoc.paidOrderCode;
          if (rollback.prevDuplicatePayment !== undefined) {
            invoice.duplicatePayment = rollback.prevDuplicatePayment;
          }
          if (rollback.pullCreditedOrderCode !== undefined && Array.isArray(invoice.creditedOrderCodes)) {
            invoice.creditedOrderCodes = invoice.creditedOrderCodes.filter((c) => Number(c) !== Number(rollback.pullCreditedOrderCode));
          }
          if (rollback.pullBankTransferRef && Array.isArray(invoice.bankTransfers)) {
            invoice.bankTransfers = invoice.bankTransfers.filter((b) => b.reference !== rollback.pullBankTransferRef);
          }
        }
        return "retry";
      }
    }
    const flag = err.code === "STOCK_SHORTAGE" ? "SHORTAGE_FLAGGED" : isTransient(err) ? "EXCEEDED_MAX_RETRIES" : "PERMANENT_ERROR_FLAGGED";
    const note = `Đã nhận tiền (${label}) nhưng chưa xuất được kho thuốc (${flag}): ${err.message}`;
    await Invoice.updateOne(
      { _id: invoice._id },
      { $set: { status: "đang xử lý", stockDeductionStatus: flag, paymentNotes: note, dispenseWarning: note } }
    ).catch(() => {});
    invoice.status = "đang xử lý";
    invoice.stockDeductionStatus = flag;
    invoice.paymentNotes = note;
    invoice.dispenseWarning = note;
    console.error(`[Thanh toán ${label}] ⚠️ Hóa đơn ${invoice._id}: ${note}`);

    // Báo dược sĩ & quản trị của bệnh viện để nhập kho bù hoặc hoàn tiền
    try {
      const staff = await User.find({ hospitalId: invoice.hospitalId, role: { $in: ["hospital_admin", "pharmacist"] } }).select("_id").lean();
      for (const u of staff) {
        await createNotificationInternal({
          hospitalId: invoice.hospitalId,
          recipientId: u._id,
          type: flag === "SHORTAGE_FLAGGED" ? "stock_shortage" : "system_alert",
          title: "🚨 Đã nhận tiền nhưng chưa xuất được thuốc",
          message: `Hóa đơn ${String(invoice._id).slice(-8).toUpperCase()} đã thanh toán (${label}) nhưng ${err.message}. Hóa đơn chuyển sang 'đang xử lý' — cần nhập kho bù hoặc hoàn tiền.`,
          relatedId: invoice._id,
        });
      }
    } catch (notifErr) {
      console.error("[Thanh toán] Không gửi được thông báo thiếu kho:", notifErr.message);
    }
    return "flagged";
  }
};

/**
 * Đồng bộ ngay tiền thuốc vào hóa đơn chờ thanh toán ngay khi Bác sĩ lưu đơn thuốc (addPatientPrescription),
 * giúp bệnh nhân / quầy Thu ngân / Khoa Dược thấy ngay hóa đơn hợp lệ mà không phải đợi bác sĩ bấm "Hoàn tất khám".
 * - Nếu lượt khám đã có hóa đơn "chờ thanh toán" → cộng thêm dòng thuốc (hủy link PayOS cũ an toàn + tính lại BHYT).
 * - Nếu lượt khám đã thanh toán trước đó (tạm ứng khám/MRI) → sinh hóa đơn bổ sung riêng tiền thuốc.
 * - Nếu lượt khám chưa từng có hóa đơn → lập hóa đơn chờ thanh toán gồm khám (+ MRI/AI nếu có) + thuốc và gắn vào visit.invoiceId.
 */
export const ensurePrescriptionPendingInvoice = async (prescription) => {
  if (!prescription?.visitId || !prescription?.hospitalId || !Array.isArray(prescription.drugs) || prescription.drugs.length === 0) {
    return null;
  }
  const visit = await Visit.findById(prescription.visitId);
  if (!visit) return null;

  const buildDrugItems = async () => {
    const dbDrugs = await loadDrugs({ hospitalId: prescription.hospitalId }, prescription);
    return prescription.drugs.map((pDrug) => {
      const rx = new RegExp(`^${escapeRx(pDrug.name)}$`, "i");
      const dbDrug = dbDrugs.find((d) => rx.test(d.name));
      const qty = Number(pDrug.quantity) || 1;
      const unitPrice = (dbDrug && dbDrug.price) || pDrug.price || pDrug.unitPrice || 0;
      return {
        description: `Thuốc: ${pDrug.name} (SL: ${qty} ${pDrug.unit || "Viên"})`,
        amount: unitPrice * qty,
        type: "drug",
        drugId: dbDrug ? dbDrug._id : null,
        drugName: pDrug.name,
        quantity: qty,
        unitPrice,
        unit: pDrug.unit || dbDrug?.stock?.unit || "Viên",
        dosage: pDrug.dosage || null,
      };
    });
  };

  let existingPending = await Invoice.findOne({
    visitId: visit._id,
    hospitalId: prescription.hospitalId,
    status: "chờ thanh toán",
  }).sort({ createdAt: -1 });

  let needSupplementaryDrugInvoice = false;
  if (existingPending) {
    const { changed } = await syncPrescriptionDrugs(existingPending);
    if (changed) {
      const { releasePayOSLink, markInvoicePaidByPayOS, MONEY_IN_FLIGHT } = await import("./payosLink.util.js");
      const { reconcileBhytAfterTotalChange } = await import("./bhytApply.service.js");
      const released = await releasePayOSLink(existingPending, "Bổ sung đơn thuốc mới");
      if (released.status === "PAID" || MONEY_IN_FLIGHT.includes(released.status) || released.status === "UNKNOWN") {
        if (released.status === "PAID") {
          await markInvoicePaidByPayOS(existingPending, "PrescriptionSync", existingPending.orderCode, released.amountPaid);
        }
        needSupplementaryDrugInvoice = true;
      } else {
        await existingPending.save();
        await reconcileBhytAfterTotalChange(existingPending);
      }
    }
    if (!needSupplementaryDrugInvoice) {
      if (!prescription.invoiceId || String(prescription.invoiceId) !== String(existingPending._id)) {
        prescription.invoiceId = existingPending._id;
        await prescription.save();
      }
      if (!visit.invoiceId) {
        visit.invoiceId = existingPending._id;
        await visit.save();
      }
      publishQueueEvent(prescription.hospitalId, { type: "visit.updated" });
      return existingPending;
    }
  }

  const drugItems = await buildDrugItems();
  if (drugItems.length === 0) return null;

  const hasPriorActiveInvoice =
    needSupplementaryDrugInvoice ||
    Boolean(
      await Invoice.exists({
        visitId: visit._id,
        hospitalId: prescription.hospitalId,
        status: { $nin: ["hủy", "hoàn trả"] },
      })
    );

  let items = drugItems;
  if (!hasPriorActiveInvoice) {
    const hospital = await Hospital.findById(prescription.hospitalId).select("pricing").lean();
    const examFee = hospital?.pricing?.examFee ?? 150000;
    const mriFee = hospital?.pricing?.mriFee ?? 1500000;
    const aiFee = hospital?.pricing?.aiFee ?? 200000;
    items = [{ description: "Khám bệnh", amount: examFee, type: "exam" }];
    if (visit.mriOrder && visit.mriOrder.orderedAt && !visit.mriCancelReason) {
      items.push({ description: `Chụp MRI vùng ${visit.mriOrder.region || "Không xác định"}`, amount: mriFee, type: "mri" });
      if (visit.mriOrder.requestAiAnalysis) {
        items.push({ description: "Phân tích AI hỗ trợ sàng lọc", amount: aiFee, type: "ai" });
      }
    }
    items.push(...drugItems);
  }

  const totalAmount = items.reduce((sum, it) => sum + (Number(it.amount) || 0), 0);
  const newInvoice = await new Invoice({
    hospitalId: prescription.hospitalId,
    patientId: visit.patientId,
    visitId: visit._id,
    items,
    totalAmount,
    status: "chờ thanh toán",
  }).save();

  if (!visit.invoiceId) {
    visit.invoiceId = newInvoice._id;
    await visit.save();
  }
  prescription.invoiceId = newInvoice._id;
  await prescription.save();
  publishQueueEvent(prescription.hospitalId, { type: "visit.updated" });
  return newInvoice;
};
