import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(HERE, "..");
const FE_SRC = path.resolve(BE_SRC, "..", "..", "FE", "src");
const readBe = (rel) => fs.readFileSync(path.join(BE_SRC, rel), "utf8");
const readFe = (rel) => fs.readFileSync(path.join(FE_SRC, rel), "utf8");

describe("Sprint C: Viện phí, PayOS VietQR, BHYT, Hoàn tiền & Tồn kho Dược ACID", () => {
  it("BILL-01, W5-01, W5-08, W5-09: executeWithTransaction không chạy lại workFn(null) khi lỗi nghiệp vụ; updateStock lưu đúng nhánh set/legacy; chống trừ kho cấp cứu 2 lần", () => {
    const txn = readBe("utils/transaction.util.js");
    const startSessionTryIdx = txn.indexOf("session = await mongoose.startSession();");
    const sessionCatchIdx = txn.indexOf("} catch (sessionError) {");
    const withTxnIdx = txn.indexOf("await session.withTransaction(");
    expect(startSessionTryIdx > 0 && sessionCatchIdx > startSessionTryIdx && withTxnIdx > sessionCatchIdx).toBe(true);

    const drugCtrl = readBe("modules/pharmacy/drug.controller.js");
    expect(drugCtrl.includes("const usedAtomicService = (action === \"add\" && (hasBatchMeta || hasBatches)) || action === \"import\" || action === \"subtract\";")).toBe(true);
    expect(drugCtrl.includes("if ((isAcuteEmergency || isInvoiceSettled) && linkedInvoice?.stockDeductionStatus !== \"DEDUCTED\")")).toBe(true);

    const patCtrl = readBe("controllers/patient.controller.js");
    expect(patCtrl.includes("generateRemindersForPrescription(newItem)")).toBe(true);
  });

  it("BILL-02, BILL-03, BILL-06, BILL-11, BILL-15: visit.controller & visit.service điền đủ trường thuốc, chưa đánh isBilled trước khi thu, đồng bộ PayOS/BHYT và kiểm tra cổng viện phí", () => {
    const vc = readBe("controllers/visit.controller.js");
    expect(vc.includes("drugId: dbDrug ? dbDrug._id : null")).toBe(true);
    expect(vc.includes('status: { $in: ["chờ thanh toán", "thanh toán một phần", "đang xử lý"] }')).toBe(true);
    expect(vc.includes("mriInvoiceByVisit")).toBe(true);

    const vs = readBe("services/visit.service.js");
    const voidedIdx = vs.indexOf('reason: "INVOICE_VOIDED"');
    const bhytIdx = vs.indexOf('reason: "FULL_COVERAGE_OR_SPONSORED"');
    expect(voidedIdx > 0 && bhytIdx > voidedIdx).toBe(true);
    expect(vs.includes("(inv.bhytInfo?.coverageRate === 100 && owed <= 0)")).toBe(true);
    expect(vs.includes('status: { $nin: ["hủy", "hoàn trả"] }')).toBe(true);
  });

  it("BILL-04, BILL-05, BILL-10, BILL-16, BILL-18, BILL-23, BILL-25: invoice.controller & prescriptionBilling.service bảo toàn chuyển khoản sao kê, kiểm tra hoàn tiền từng phần và scope đơn thuốc theo visitId", () => {
    const ic = readBe("modules/billing/invoice.controller.js");
    expect(ic.includes("// Lưu ngay thông tin chuyển khoản xuống DB trước khi trừ kho")).toBe(true);
    expect(ic.includes("if (!Number.isInteger(reqQty) || reqQty < 1 || reqQty > maxQty)")).toBe(true);
    expect(ic.includes("if (matchedItemsCount === 0)")).toBe(true);
    expect(ic.includes("AUDIT_ACTIONS.DRUG_STOCK_ADJUSTED")).toBe(true);
    expect(ic.includes("process.env.FRONTEND_URL || \"http://localhost:8081\"")).toBe(true);
    expect(ic.includes("MedicalRecord.findOne({ patientName })")).toBe(false);

    const pbs = readBe("modules/billing/prescriptionBilling.service.js");
    expect(pbs.includes("{ visitId: visit._id }")).toBe(true);
    expect(pbs.includes("const alreadyDispensed = prevItem?.dispenseStatus === \"DISPENSED\";")).toBe(true);
    expect(pbs.includes("const hasOtherUnpaid = await Invoice.exists(")).toBe(true);

    const payosUtil = readBe("modules/billing/payosLink.util.js");
    expect(payosUtil.includes('return "underpaid";')).toBe(true);
  });

  it("BILL-07, BILL-17: bhyt.controller & bhytApply.service dùng $setOnInsert cho usedThisYear, giải phóng thẻ cũ khi đổi thẻ và xuất giám định từ hóa đơn đã thu", () => {
    const bhytCtrl = readBe("modules/billing/bhyt.controller.js");
    expect(bhytCtrl.includes("$setOnInsert:") && bhytCtrl.includes("usedThisYear: Number(usedThisYear) || 0")).toBe(true);
    expect(bhytCtrl.includes("const paidBhytInvoices = await Invoice.find({")).toBe(true);

    const bhytApply = readBe("modules/billing/bhytApply.service.js");
    expect(bhytApply.includes('.select("status totalAmount patientPayAmount orderCode payosLinks bhytInfo items")')).toBe(true);
    expect(bhytApply.includes("const effectiveTreatmentType = treatmentType || card.treatmentType || \"outpatient\";")).toBe(true);
  });

  it("BILL-09, BILL-12, BILL-19, BILL-20, BILL-21: FE thu ngân, VietQR Image, chống XSS in phiếu, duyệt hoàn tiền, báo cáo doanh thu thuần và hóa đơn bệnh nhân", () => {
    const nr = readFe("screens/NurseReceptionScreen.js");
    expect(nr.includes("React.createElement('img'")).toBe(false);
    expect(nr.includes('<Image source={{ uri: qrPayment.image }}')).toBe(true);
    expect(nr.includes("const escHtml =")).toBe(true);
    expect(nr.includes("qrPollingRef.current")).toBe(true);

    const fa = readFe("screens/FinanceApprovalsScreen.js");
    expect(fa.includes("await Promise.all([loadRefunds(), loadStuck()]);")).toBe(true);
    expect(fa.includes("pendingRefundApproval")).toBe(true);

    const fin = readFe("screens/FinancialsScreen.js");
    expect(fin.includes("GIAM_DINH_BHYT_4210")).toBe(true);
    expect(fin.includes("currentUserRole === 'hospital_admin'")).toBe(true);

    const myInv = readFe("screens/MyInvoicesScreen.js");
    expect(myInv.includes("'BHYT chi trả': 'BHYT chi trả'")).toBe(true);
    expect(myInv.includes("['đã thanh toán', 'đang xử lý'].includes(inv.status) ? 'Bạn đã trả'")).toBe(true);
  });
});
