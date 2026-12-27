import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { FEATURES } from "../config/features.config.js";
import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { WorkSchedule } from "../models/workSchedule.model.js";
import { EmergencyAlert } from "../models/emergencyAlert.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";
import { ConsentForm } from "../modules/emr/models/consentForm.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { BhytInfo } from "../modules/billing/models/bhytInfo.model.js";
import { Drug } from "../modules/pharmacy/models/drug.model.js";
import { Prescription } from "../modules/pharmacy/models/prescription.model.js";
import { Task } from "../models/task.model.js";
import { getRosterOnDuty, createVerbalOrder } from "../controllers/emergency.controller.js";
import { overrideChecklistRisk } from "../controllers/contrastConsent.controller.js";
import { createAndPayInvoice, requestInvoiceRefund, checkPayOSPayment } from "../modules/billing/invoice.controller.js";
import { ensureMriInvoice } from "../services/visit.service.js";
import { autoApplyBhytIfEligible, reconcileBhytAfterTotalChange } from "../modules/billing/bhytApply.service.js";
import { syncPrescriptionDrugs } from "../modules/billing/prescriptionBilling.service.js";
import { getEmrSummaryForPatient } from "../modules/patient-portal/personalHealth.controller.js";
import { updateProfile, logoutAll } from "../modules/auth/auth.controller.js";
import { getRevenueReport, getSlaReport } from "../controllers/report.controller.js";
import { getSystemStats } from "../services/user.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(__dirname, "..");
const FE_SRC = path.resolve(BE_SRC, "../../FE/src");

const oid = () => new mongoose.Types.ObjectId();

const makeMockRes = () => {
  const cookiesCleared = [];
  return {
    statusCode: 200,
    body: null,
    cookiesCleared,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    clearCookie(name, opts) {
      cookiesCleared.push({ name, ...(opts || {}) });
    },
  };
};

const runInTenant = (hospitalId, fn) =>
  tenantStorage.run({ hospitalId: String(hospitalId), bypassTenancy: false }, fn);

describe("Sprint F5 — P2 Polish & Hardening (Real Runtime + FE↔BE Parity)", () => {
  const hospitalA = oid();
  const doctorId = oid();
  const nurseId = oid();
  const receptionistId = oid();
  const patientId = oid();
  const patientMedicalId = `BN-F5-${Date.now()}`;

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdRecordIds = [];
  const createdAlertIds = [];
  const createdConsentIds = [];
  const createdInvoiceIds = [];
  const createdBhytIds = [];
  const createdDrugIds = [];
  const createdPrescriptionIds = [];
  const createdTaskIds = [];
  const createdScheduleIds = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    await Hospital.collection.insertOne({
      _id: hospitalA,
      name: "Bệnh viện F5",
      code: `F5H-${oid()}`,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdHospitalIds.push(hospitalA);

    await User.insertMany([
      {
        _id: doctorId,
        email: `f5_doc_${oid()}@test.local`,
        passwordHash: "x",
        role: "doctor",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "BS. Trần Quang F5", specialty: "neurosurgeon" },
      },
      {
        _id: nurseId,
        email: `f5_nurse_${oid()}@test.local`,
        passwordHash: "x",
        role: "nurse",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "ĐD. Nguyễn Lan F5" },
      },
      {
        _id: receptionistId,
        email: `f5_rec_${oid()}@test.local`,
        passwordHash: "x",
        role: "receptionist",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "Lễ tân F5" },
      },
      {
        _id: patientId,
        email: `f5_pt_${oid()}@test.local`,
        passwordHash: "x",
        role: "patient",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "BN Lê Văn F5", medicalId: patientMedicalId },
      },
    ]);
    createdUserIds.push(doctorId, nurseId, receptionistId, patientId);
  });

  afterAll(async () => {
    if (createdScheduleIds.length) await WorkSchedule.collection.deleteMany({ _id: { $in: createdScheduleIds } });
    if (createdAlertIds.length) await EmergencyAlert.collection.deleteMany({ _id: { $in: createdAlertIds } });
    if (createdConsentIds.length) await ConsentForm.collection.deleteMany({ _id: { $in: createdConsentIds } });
    if (createdRecordIds.length) await MedicalRecord.collection.deleteMany({ _id: { $in: createdRecordIds } });
    if (createdBhytIds.length) await BhytInfo.collection.deleteMany({ _id: { $in: createdBhytIds } });
    if (createdPrescriptionIds.length) await Prescription.collection.deleteMany({ _id: { $in: createdPrescriptionIds } });
    if (createdDrugIds.length) await Drug.collection.deleteMany({ _id: { $in: createdDrugIds } });
    if (createdTaskIds.length) await Task.collection.deleteMany({ _id: { $in: createdTaskIds } });
    if (createdInvoiceIds.length) await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } });
    if (createdVisitIds.length) await Visit.collection.deleteMany({ _id: { $in: createdVisitIds } });
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } });
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } });
  });

  it("CL-28: getRosterOnDuty uses Asia/Ho_Chi_Minh bounds and createVerbalOrder resolves MedicalRecord by profile.medicalId", async () => {
    const vnDateStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    const sched = await WorkSchedule.create({
      hospitalId: hospitalA,
      staffId: doctorId,
      date: new Date(`${vnDateStr}T12:00:00.000+07:00`),
      shift: "sáng",
      status: "confirmed",
      role: "doctor",
    });
    createdScheduleIds.push(sched._id);

    const roster = await runInTenant(hospitalA, () => getRosterOnDuty(hospitalA));
    expect(roster.some((r) => String(r.staffId) === String(doctorId))).toBe(true);

    // Bệnh án chỉ gắn mã medicalId (không gắn ObjectId làm patientId)
    const mr = await MedicalRecord.create({
      hospitalId: hospitalA,
      patientId: patientMedicalId,
      patientName: "BN Lê Văn F5",
      status: "Đang điều trị",
    });
    createdRecordIds.push(mr._id);

    const alert = await EmergencyAlert.create({
      hospitalId: hospitalA,
      patientId,
      medicalRecordId: null,
      status: "triggered",
      level: "RED",
      triggeredBy: "manual",
    });
    createdAlertIds.push(alert._id);

    const res = makeMockRes();
    await runInTenant(hospitalA, () =>
      createVerbalOrder(
        {
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalA), profile: { name: "BS. Trần Quang F5" } },
          body: {
            emergencyEventId: String(alert._id),
            nurseReceivedId: String(nurseId),
            orderText: "Tiêm Mannitol 20% 250ml TTM xxx giọt/phút",
          },
        },
        res
      )
    );
    expect(res.statusCode).toBe(201);
    const updatedMr = await MedicalRecord.findById(mr._id).setOptions({ bypassTenancy: true }).lean();
    expect(updatedMr.verbalOrders.length).toBe(1);
    expect(updatedMr.verbalOrders[0].orderText).toContain("Mannitol");
  });

  it("NEW-CL-03: overrideChecklistRisk stores req.user.profile.name instead of generic fallback", async () => {
    const mr = await MedicalRecord.create({
      hospitalId: hospitalA,
      patientId: String(patientId),
      patientName: "BN Contrast F5",
    });
    createdRecordIds.push(mr._id);

    const consent = await ConsentForm.create({
      hospitalId: hospitalA,
      medicalRecordId: mr._id,
      patientId,
      procedureName: "Chụp MRI có thuốc cản quang",
      risks: "Nguy cơ phản vệ nhẹ",
      doctorExplanation: "Theo dõi sát 30 phút sau tiêm",
      riskLevel: "moderate",
      isBlockedByChecklist: true,
    });
    createdConsentIds.push(consent._id);

    const res = makeMockRes();
    await runInTenant(hospitalA, () =>
      overrideChecklistRisk(
        {
          params: { id: String(consent._id) },
          user: {
            id: String(doctorId),
            role: "doctor",
            hospitalId: String(hospitalA),
            profile: { name: "BS. Trần Quang F5" },
          },
          body: { overrideReason: "Lâm sàng cần MRI cản quang khẩn" },
        },
        res
      )
    );
    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.consentForm?.doctorSignature).toBe("BS. Trần Quang F5");
  });

  it("BILL-22: createAndPayInvoice and ensureMriInvoice default examFee to 150000 when hospital pricing.examFee is unset", async () => {
    const hospNoPricingId = oid();
    await Hospital.collection.insertOne({
      _id: hospNoPricingId,
      name: "Bệnh viện Mặc định 150k",
      code: `F5D-${oid()}`,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdHospitalIds.push(hospNoPricingId);

    const vMri = await Visit.create({
      hospitalId: hospNoPricingId,
      patientId,
      reason: "Chụp MRI kiểm tra",
      status: "chờ chụp",
    });
    createdVisitIds.push(vMri._id);

    await runInTenant(hospNoPricingId, () => ensureMriInvoice(vMri, { region: "Não bộ", requestAiAnalysis: false }));
    expect(Boolean(vMri.invoiceId)).toBe(true);
    createdInvoiceIds.push(vMri.invoiceId);
    const invMri = await Invoice.findById(vMri.invoiceId).setOptions({ bypassTenancy: true }).lean();
    const mriExamItem = invMri.items.find((it) => it.type === "exam");
    expect(mriExamItem?.amount).toBe(150000);

    const vPay = await Visit.create({
      hospitalId: hospNoPricingId,
      patientId,
      reason: "Khám tổng quát",
      status: "đang chờ",
    });
    createdVisitIds.push(vPay._id);

    const payRes = makeMockRes();
    await runInTenant(hospNoPricingId, () =>
      createAndPayInvoice(
        {
          params: { visitId: String(vPay._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospNoPricingId), profile: { name: "Lễ tân F5" } },
          body: { paymentMethod: "tiền mặt" },
        },
        payRes
      )
    );
    expect(payRes.statusCode).toBe(201);
    createdInvoiceIds.push(payRes.body.invoice._id);
    const payExamItem = payRes.body.invoice.items.find((it) => it.type === "exam");
    expect(payExamItem?.amount).toBe(150000);
    expect(payRes.body.invoice.totalAmount).toBe(150000);
  });

  it("BILL-24: autoApplyBhytIfEligible & reconcileBhytAfterTotalChange skip discount when ENABLE_OUT_OF_SCOPE is false", async () => {
    const bhytCard = await BhytInfo.create({
      hospitalId: hospitalA,
      patientId,
      cardNumber: "DN4790000999888",
      coverageRate: 80,
      annualCap: 72_000_000,
      usedThisYear: 0,
      treatmentType: "outpatient",
      manuallyVerified: true,
      isActive: true,
      expiresAt: new Date(Date.now() + 86400_000 * 30),
    });
    createdBhytIds.push(bhytCard._id);

    const inv = await Invoice.create({
      hospitalId: hospitalA,
      patientId,
      items: [{ description: "Khám bệnh", amount: 200_000, type: "exam" }],
      totalAmount: 200_000,
      status: "chờ thanh toán",
    });
    createdInvoiceIds.push(inv._id);

    const prevOutOfScope = FEATURES.ENABLE_OUT_OF_SCOPE;
    try {
      FEATURES.ENABLE_OUT_OF_SCOPE = false;
      const offAuto = await autoApplyBhytIfEligible(inv);
      const offReconcile = await reconcileBhytAfterTotalChange(inv);
      expect(offAuto.applied).toBe(false);
      expect(offAuto.code).toBe("OUT_OF_SCOPE");
      expect(offReconcile.applied).toBe(false);
      expect(offReconcile.code).toBe("OUT_OF_SCOPE");
      expect(inv.bhytInfo?.bhytAmount || 0).toBe(0);

      FEATURES.ENABLE_OUT_OF_SCOPE = true;
      const onAuto = await autoApplyBhytIfEligible(inv);
      expect(onAuto.applied).toBe(true);
      expect(inv.bhytInfo?.bhytAmount).toBe(160_000);
      expect(inv.patientPayAmount).toBe(40_000);
    } finally {
      FEATURES.ENABLE_OUT_OF_SCOPE = prevOutOfScope;
    }
  });

  it("BILL-25: requestInvoiceRefund checks remaining patientPayAmount (not gross) & syncPrescriptionDrugs flags missing/expired drugs", async () => {
    // 1. Hóa đơn có BHYT: tổng 20M, BHYT trả 16M, bệnh nhân trả 4M → đòi hoàn 20M phải bị chặn 400; đòi 4M hợp lệ
    const invBhyt = await Invoice.create({
      hospitalId: hospitalA,
      patientId,
      items: [{ description: "Chụp MRI + Điều trị", amount: 20_000_000, type: "mri" }],
      totalAmount: 20_000_000,
      patientPayAmount: 4_000_000,
      paidAmount: 4_000_000,
      bhytInfo: { bhytAmount: 16_000_000, coverageRate: 80 },
      status: "đã thanh toán",
      paymentMethod: "tiền mặt",
      paidAt: new Date(),
    });
    createdInvoiceIds.push(invBhyt._id);

    const grossReq = makeMockRes();
    await runInTenant(hospitalA, () =>
      requestInvoiceRefund(
        {
          params: { id: String(invBhyt._id) },
          user: { id: String(receptionistId), _id: receptionistId, role: "receptionist", hospitalId: String(hospitalA) },
          body: { requestedAmount: 20_000_000, refundReason: "Yêu cầu vượt phần BN đóng" },
        },
        grossReq
      )
    );
    expect(grossReq.statusCode).toBe(400);

    const patientPayReq = makeMockRes();
    await runInTenant(hospitalA, () =>
      requestInvoiceRefund(
        {
          params: { id: String(invBhyt._id) },
          user: { id: String(receptionistId), _id: receptionistId, role: "receptionist", hospitalId: String(hospitalA) },
          body: { requestedAmount: 4_000_000, refundReason: "Hoàn đúng phần đồng chi trả bệnh nhân" },
        },
        patientPayReq
      )
    );
    expect(patientPayReq.statusCode).toBe(202);
    expect(patientPayReq.body?.invoice?.refundApproval?.requestedAmount).toBe(4_000_000);
    // Ngưỡng dual approval vẫn dựa trên gross >= 10M để tránh hạ bậc phê duyệt
    expect(patientPayReq.body?.invoice?.refundApproval?.requiresDualApproval).toBe(true);

    // 2. syncPrescriptionDrugs kiểm tra FEFO lô hết hạn và thuốc thiếu khỏi danh mục (!dbDrug)
    const expiredOnlyDrug = await Drug.create({
      hospitalId: hospitalA,
      name: `Mannitol-Expired-${Date.now()}`,
      price: 50_000,
      stock: { quantity: 100, unit: "Chai" },
      batches: [
        { batchNumber: "LOT-OLD", quantity: 100, expiryDate: new Date(Date.now() - 86400_000 * 5) },
      ],
    });
    createdDrugIds.push(expiredOnlyDrug._id);

    const vRx = await Visit.create({
      hospitalId: hospitalA,
      patientId,
      reason: "Kê đơn kiểm kho",
      status: "đang khám",
    });
    createdVisitIds.push(vRx._id);

    const rx = await Prescription.create({
      hospitalId: hospitalA,
      visitId: vRx._id,
      patient_id: patientId,
      doctorId,
      doctor_name: "BS. Trần Quang F5",
      diagnosis: "U não",
      drugs: [
        { name: expiredOnlyDrug.name, quantity: 2, unit: "Chai" },
        { name: `Thuoc-Khong-Ton-Tai-${Date.now()}`, quantity: 1, unit: "Viên" },
      ],
    });
    createdPrescriptionIds.push(rx._id);

    const invRx = await Invoice.create({
      hospitalId: hospitalA,
      patientId,
      visitId: vRx._id,
      items: [{ description: "Khám bệnh", amount: 150_000, type: "exam" }],
      totalAmount: 150_000,
      status: "chờ thanh toán",
    });
    createdInvoiceIds.push(invRx._id);

    const syncRes = await runInTenant(hospitalA, () => syncPrescriptionDrugs(invRx));
    expect(syncRes.shortages.length).toBe(2);
    expect(syncRes.shortages.some((msg) => msg.includes(expiredOnlyDrug.name) && msg.includes("khả dụng 0"))).toBe(true);
    expect(syncRes.shortages.some((msg) => msg.includes("không tồn tại trong danh mục"))).toBe(true);

    // 3. checkPayOSPayment không gọi save() lại sau khi sawPaid để tránh VersionError
    const resCheck = makeMockRes();
    await runInTenant(hospitalA, () =>
      checkPayOSPayment(
        {
          params: { id: String(invBhyt._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalA) },
        },
        resCheck
      )
    );
    expect(resCheck.statusCode).toBe(200);
  });

  it("W3-13: getEmrSummaryForPatient returns MedicalRecord matched by patient's profile.medicalId", async () => {
    const ptNoRec = await User.create({
      email: `f5_w313_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: hospitalA,
      isVerified: true,
      profile: { name: "BN W3-13", medicalId: `BN-W313-${Date.now()}` },
    });
    createdUserIds.push(ptNoRec._id);

    const mrByMedId = await MedicalRecord.create({
      hospitalId: hospitalA,
      patientId: ptNoRec.profile.medicalId,
      patientName: "BN W3-13",
      diagnosis: "U màng não nền sọ",
      status: "Đang điều trị",
    });
    createdRecordIds.push(mrByMedId._id);

    const res = makeMockRes();
    await tenantStorage.run({ userId: String(ptNoRec._id), role: "patient", bypassTenancy: false }, () =>
      getEmrSummaryForPatient(
        {
          user: { id: String(ptNoRec._id), _id: ptNoRec._id, role: "patient", hospitalId: String(hospitalA) },
          query: {},
        },
        res
      )
    );
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body?.data)).toBe(true);
    expect(res.body.data.some((r) => String(r.recordId) === String(mrByMedId._id))).toBe(true);
  });

  it("W3-18 & AUTH-16: PUT /auth/profile updates/validates photoUrl and logoutAll clears both /auth and / cookies", async () => {
    const resGood = makeMockRes();
    await updateProfile(
      { user: { id: String(patientId) }, body: { photoUrl: "https://cdn.example.com/u/avatar.png" } },
      resGood
    );
    expect(resGood.statusCode).toBe(200);
    expect(resGood.body?.user?.profile?.photoUrl).toBe("https://cdn.example.com/u/avatar.png");

    const resBad = makeMockRes();
    await updateProfile(
      { user: { id: String(patientId) }, body: { photoUrl: "javascript:alert(1)" } },
      resBad
    );
    expect(resBad.statusCode).toBe(400);

    const resClear = makeMockRes();
    await updateProfile({ user: { id: String(patientId) }, body: { photoUrl: "" } }, resClear);
    expect(resClear.statusCode).toBe(200);
    expect(resClear.body?.user?.profile?.photoUrl).toBe("");

    const resLogoutAll = makeMockRes();
    await logoutAll({ user: { id: String(patientId) } }, resLogoutAll);
    expect(resLogoutAll.statusCode).toBe(200);
    const clearedPaths = resLogoutAll.cookiesCleared.map((c) => c.path);
    expect(clearedPaths).toContain("/auth");
    expect(clearedPaths).toContain("/");
  });

  it("W5-23 & W5-30 BE: getRevenueReport blocks platform admin, buckets 'BHYT chi trả' separately & getSlaReport measures step-to-step wait", async () => {
    const denied = makeMockRes();
    await getRevenueReport(
      { user: { role: "admin", hospitalId: String(hospitalA) }, query: {} },
      denied
    );
    expect(denied.statusCode).toBe(403);

    const invCash = await Invoice.create({
      hospitalId: hospitalA,
      patientId,
      items: [{ description: "Khám", amount: 150_000, type: "exam" }],
      totalAmount: 150_000,
      status: "đã thanh toán",
      paymentMethod: "tiền mặt",
      paidAt: new Date(),
    });
    const invBhytPay = await Invoice.create({
      hospitalId: hospitalA,
      patientId,
      items: [{ description: "Khám BHYT 100%", amount: 300_000, type: "exam" }],
      totalAmount: 300_000,
      status: "đã thanh toán",
      paymentMethod: "BHYT chi trả",
      paidAt: new Date(),
    });
    createdInvoiceIds.push(invCash._id, invBhytPay._id);

    const revRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      getRevenueReport(
        { user: { role: "hospital_admin", hospitalId: String(hospitalA) }, query: {} },
        revRes
      )
    );
    expect(revRes.statusCode).toBe(200);
    const methods = revRes.body?.data?.breakdownByPaymentMethod;
    expect(methods.bhyt).toBeGreaterThanOrEqual(300_000);
    expect(methods.transfer).toBe(0);

    // W5-30: Visit có 8 task đều tạo cùng T0, Bước 7 xong lúc T0 + 40m, Bước 8 bắt đầu lúc T0 + 45m → chờ riêng bước 8 là 5 phút (không phải 45 phút)
    const vSla = await Visit.create({
      hospitalId: hospitalA,
      patientId,
      reason: "SLA test",
      status: "hoàn tất",
    });
    createdVisitIds.push(vSla._id);

    const t0 = new Date(Date.now() - 60 * 60_000);
    const step7Completed = new Date(t0.getTime() + 40 * 60_000);
    const step8Started = new Date(t0.getTime() + 45 * 60_000);
    const step8Completed = new Date(t0.getTime() + 48 * 60_000);

    const [t7, t8] = await Task.insertMany([
      {
        hospitalId: hospitalA,
        visitId: vSla._id,
        patientId,
        stepNumber: 7,
        title: "Ký duyệt báo cáo",
        roleRequired: "doctor",
        status: "completed",
        createdAt: t0,
        startedAt: new Date(t0.getTime() + 30 * 60_000),
        completedAt: step7Completed,
      },
      {
        hospitalId: hospitalA,
        visitId: vSla._id,
        patientId,
        stepNumber: 8,
        title: "Thanh toán viện phí",
        roleRequired: "receptionist",
        status: "completed",
        createdAt: t0,
        startedAt: step8Started,
        completedAt: step8Completed,
      },
    ]);
    createdTaskIds.push(t7._id, t8._id);

    const slaRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      getSlaReport(
        { user: { role: "hospital_admin", hospitalId: String(hospitalA) }, query: { days: "7" } },
        slaRes
      )
    );
    expect(slaRes.statusCode).toBe(200);
    const payStage = slaRes.body?.data?.stages?.find((s) => s.key === "thanh_toan");
    expect(payStage?.avgWaitMinutes).toBe(5);
  });

  it("AUTH-21: getSystemStats uses aggregation pipelines and omits hospital revenue (SoD)", async () => {
    const stats = await getSystemStats();
    // SoD (Single-Hospital v3.5): system_admin chỉ xem chỉ số hạ tầng/AI/Audit, KHÔNG đọc doanh thu viện phí
    expect(stats.totalRevenue).toBe(undefined);
    expect(Boolean(stats.aiConfidenceDistribution)).toBe(true);
    expect(Array.isArray(stats.monthlyScans)).toBe(true);

    const userSvcSrc = fs.readFileSync(path.join(BE_SRC, "services/user.service.js"), "utf8");
    expect(userSvcSrc).toContain("Visit.aggregate(");
    expect(userSvcSrc).toContain("ImagingResult.aggregate(");
    expect(userSvcSrc.includes('Invoice.find({ status: "đã thanh toán" })')).toBe(false);
  });

  it("CL-28, W3-09, W3-18, W5-29, W5-30, AUTH-16 FE source parity checks", () => {
    const nurseDetail = fs.readFileSync(path.join(FE_SRC, "screens/NursePatientDetailScreen.js"), "utf8");
    expect(nurseDetail).toContain("handlePrintDocument");
    expect(nurseDetail.includes("() => window.print()")).toBe(false);
    expect(nurseDetail.includes("csFluidInfusions.length > 1")).toBe(false);

    const emrDash = fs.readFileSync(path.join(FE_SRC, "screens/EMRDashboardScreen.jsx"), "utf8");
    expect(emrDash.includes("fluidInfusions.length > 1")).toBe(false);

    const docDetail = fs.readFileSync(path.join(FE_SRC, "screens/DocumentDetailScreen.js"), "utf8");
    expect(docDetail).toContain("CHECK_PRESCRIPTION_ROLES");
    expect(docDetail).toContain("safeStorage.getItemAsync?.('user')");

    const pd = fs.readFileSync(path.join(FE_SRC, "screens/PatientDetailScreen.js"), "utf8");
    expect(pd).toContain("resolveGenderLabRange");
    expect(pd).toContain("Chưa rõ giới tính");

    const layout = fs.readFileSync(path.join(FE_SRC, "components/ResponsiveLayout.js"), "utf8");
    expect(layout).toContain("onError={() => setAvatarLoadError(true)}");
    expect(layout).toContain("handleNotificationPress");
    expect(layout).toContain("navigation.navigate(target.route, target.params)");

    const client = fs.readFileSync(path.join(FE_SRC, "api/client.js"), "utf8");
    expect(client).toContain("isForcingLogout");
    expect(client).toContain("fetch(`${Config.API_URL}/auth/logout`");
  });
});
