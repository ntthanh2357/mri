import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { Drug } from "../modules/pharmacy/models/drug.model.js";
import { Prescription } from "../modules/pharmacy/models/prescription.model.js";
import { TransferForm } from "../models/transferForm.model.js";
import { EmergencyAlert } from "../models/emergencyAlert.model.js";
import { WorkSchedule } from "../models/workSchedule.model.js";
import { SwapRequest } from "../models/swapRequest.model.js";

import { syncInvoiceServices } from "../modules/billing/invoice.controller.js";
import { syncPrescriptionDrugs } from "../modules/billing/prescriptionBilling.service.js";
import { getDashboardStats, updateHospitalPricing } from "../modules/hospital/admin.controller.js";
import { sendTransferEmail } from "../controllers/transfer.controller.js";
import { getAlertHistory } from "../controllers/emergency.controller.js";
import { createSwapRequest } from "../controllers/schedule.controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(__dirname, "..");
const FE_SRC = path.resolve(BE_SRC, "../../FE/src");

const oid = () => new mongoose.Types.ObjectId();

const makeMockRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
});

const runInTenant = (hospitalId, fn) =>
  tenantStorage.run({ hospitalId: String(hospitalId), bypassTenancy: false }, fn);

const readFe = (rel) => fs.readFileSync(path.join(FE_SRC, rel), "utf8").replace(/\r\n/g, "\n");

describe("Sprint G2 — RBAC Buttons, Billing Partial-Payment Sync, Clinical & Scheduling Flows (27 P1s)", () => {
  const hospitalId = oid();
  const hospAdminId = oid();
  const doctorId = oid();
  const receptionistId = oid();
  const ptId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdDrugIds = [];
  const createdRxIds = [];
  const createdTransferIds = [];
  const createdAlertIds = [];
  const createdScheduleIds = [];
  const createdSwapIds = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    await Hospital.collection.insertOne({
      _id: hospitalId,
      name: "Bệnh viện G2 Regression",
      code: `G2H-${oid()}`,
      status: "active",
      isActive: true,
      subscriptionStatus: "active",
      pricing: { examFee: 150000, mriFee: 1500000, aiFee: 200000, maxPatients: 50 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdHospitalIds.push(hospitalId);

    const passwordHash = await bcrypt.hash("StrongPass@2026", 4);
    await User.insertMany([
      {
        _id: hospAdminId,
        email: `g2_hadmin_${oid()}@test.local`,
        passwordHash,
        role: "hospital_admin",
        hospitalId,
        isVerified: true,
        profile: { name: "Giám đốc G2" },
      },
      {
        _id: doctorId,
        email: `g2_doc_${oid()}@test.local`,
        passwordHash,
        role: "doctor",
        hospitalId,
        isVerified: true,
        profile: { name: "BS Điều trị G2" },
      },
      {
        _id: receptionistId,
        email: `g2_rec_${oid()}@test.local`,
        passwordHash,
        role: "receptionist",
        hospitalId,
        isVerified: true,
        profile: { name: "Lễ tân G2" },
      },
      {
        _id: ptId,
        email: `g2_pt_${oid()}@test.local`,
        passwordHash,
        role: "patient",
        hospitalId,
        isVerified: true,
        profile: { name: "Bệnh nhân G2", phoneLast4: "4321", medicalId: `BN-G2-${Date.now()}` },
      },
    ]);
    createdUserIds.push(hospAdminId, doctorId, receptionistId, ptId);
  });

  afterAll(async () => {
    if (createdSwapIds.length) await SwapRequest.collection.deleteMany({ _id: { $in: createdSwapIds } });
    if (createdScheduleIds.length) await WorkSchedule.collection.deleteMany({ _id: { $in: createdScheduleIds } });
    if (createdAlertIds.length) await EmergencyAlert.collection.deleteMany({ _id: { $in: createdAlertIds } });
    if (createdTransferIds.length) await TransferForm.collection.deleteMany({ _id: { $in: createdTransferIds } });
    if (createdRxIds.length) await Prescription.collection.deleteMany({ _id: { $in: createdRxIds } });
    if (createdDrugIds.length) await Drug.collection.deleteMany({ _id: { $in: createdDrugIds } });
    if (createdInvoiceIds.length) await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } });
    if (createdVisitIds.length) await Visit.collection.deleteMany({ _id: { $in: createdVisitIds } });
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } });
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } });
  });

  it("F2-05: syncInvoiceServices & syncPrescriptionDrugs accept 'thanh toán một phần' and preserve paidAmount while rejecting closed invoices", async () => {
    const visit = await Visit.create({
      hospitalId,
      patientId: ptId,
      doctorId,
      status: "đang khám",
      reason: "Khám theo dõi",
    });
    createdVisitIds.push(visit._id);

    const drug = await Drug.create({
      hospitalId,
      name: `Paracetamol-G2-${Date.now()}`,
      price: 5000,
      stock: { quantity: 100, unit: "Viên", minStock: 10 },
    });
    createdDrugIds.push(drug._id);

    const rx = await Prescription.create({
      hospitalId,
      visitId: visit._id,
      patient_id: ptId,
      doctor_name: "BS Điều trị G2",
      diagnosis: "Đau đầu",
      drugs: [{ name: drug.name, quantity: 10, unit: "Viên" }],
    });
    createdRxIds.push(rx._id);

    const partialInv = await Invoice.create({
      hospitalId,
      patientId: ptId,
      visitId: visit._id,
      items: [{ description: "Phí khám", amount: 150000, type: "exam", quantity: 1 }],
      totalAmount: 150000,
      patientPayAmount: 150000,
      paidAmount: 50000,
      status: "thanh toán một phần",
    });
    createdInvoiceIds.push(partialInv._id);

    const syncDrugRes = await runInTenant(hospitalId, () => syncPrescriptionDrugs(partialInv));
    expect(syncDrugRes.changed).toBe(true);

    // Reload clean partialInv before testing HTTP controller syncInvoiceServices
    const freshPartial = await Invoice.findById(partialInv._id).setOptions({ bypassTenancy: true });
    const resOk = makeMockRes();
    await runInTenant(hospitalId, () =>
      syncInvoiceServices(
        {
          params: { id: String(freshPartial._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalId) },
        },
        resOk
      )
    );
    expect(resOk.statusCode).toBe(200);
    expect(resOk.body.success).toBe(true);
    expect(resOk.body.invoice.paidAmount).toBe(50000);
    expect(resOk.body.invoice.totalAmount).toBe(200000);

    const paidInv = await Invoice.create({
      hospitalId,
      patientId: ptId,
      visitId: visit._id,
      items: [{ description: "Phí khám", amount: 150000, type: "exam", quantity: 1 }],
      totalAmount: 150000,
      patientPayAmount: 150000,
      paidAmount: 150000,
      status: "đã thanh toán",
      paymentMethod: "tiền mặt",
      paidAt: new Date(),
    });
    createdInvoiceIds.push(paidInv._id);

    const resBad = makeMockRes();
    await runInTenant(hospitalId, () =>
      syncInvoiceServices(
        {
          params: { id: String(paidInv._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalId) },
        },
        resBad
      )
    );
    expect(resBad.statusCode).toBe(400);
  });

  it("F2-10: updateHospitalPricing rejects blank/zero/negative/non-integer values with 400 and persists valid pricing", async () => {
    const adminUser = { id: String(hospAdminId), role: "hospital_admin", hospitalId: String(hospitalId) };

    for (const badBody of [
      { examFee: "", mriFee: 1500000, aiFee: 200000, maxPatients: 50 },
      { examFee: 0, mriFee: 1500000, aiFee: 200000, maxPatients: 50 },
      { examFee: 150000, mriFee: -50000, aiFee: 200000, maxPatients: 50 },
      { examFee: 150000, mriFee: 1500000, aiFee: -1, maxPatients: 50 },
      { examFee: 150000, mriFee: 1500000, aiFee: 200000, maxPatients: 0 },
      { examFee: 150000, mriFee: 1500000, aiFee: 200000, maxPatients: 12.5 },
    ]) {
      const badRes = makeMockRes();
      await runInTenant(hospitalId, () => updateHospitalPricing({ user: adminUser, body: badBody }, badRes));
      expect(badRes.statusCode).toBe(400);
      expect(badRes.body.success).toBe(false);
    }

    const okRes = makeMockRes();
    await runInTenant(hospitalId, () =>
      updateHospitalPricing(
        { user: adminUser, body: { examFee: 210000, mriFee: 1850000, aiFee: 0, maxPatients: 65 } },
        okRes
      )
    );
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.pricing.examFee).toBe(210000);
    expect(okRes.body.pricing.mriFee).toBe(1850000);
    expect(okRes.body.pricing.aiFee).toBe(0);
    expect(okRes.body.pricing.maxPatients).toBe(65);
  });

  it("F2-12: getDashboardStats subtracts refundAmount from totalRevenue and skips item.isRefunded in aiRevenue", async () => {
    const beforeRes = makeMockRes();
    await runInTenant(hospitalId, () =>
      getDashboardStats(
        { user: { id: String(hospAdminId), role: "hospital_admin", hospitalId: String(hospitalId) }, query: {} },
        beforeRes
      )
    );
    expect(beforeRes.statusCode).toBe(200);
    const beforeTotal = beforeRes.body.revenue.totalRevenue;
    const beforeAi = beforeRes.body.revenue.aiRevenue;

    const inv = await Invoice.create({
      hospitalId,
      patientId: ptId,
      items: [
        { description: "Khám", amount: 200000, type: "exam", quantity: 1, isRefunded: false },
        { description: "Phân tích AI", amount: 300000, type: "ai", quantity: 1, isRefunded: true },
        { description: "AI bổ sung", amount: 100000, type: "ai", quantity: 1, isRefunded: false },
      ],
      totalAmount: 600000,
      patientPayAmount: 600000,
      paidAmount: 600000,
      refundAmount: 300000,
      isPartialRefund: true,
      status: "đã thanh toán",
      paymentMethod: "tiền mặt",
      paidAt: new Date(),
    });
    createdInvoiceIds.push(inv._id);

    const res = makeMockRes();
    await runInTenant(hospitalId, () =>
      getDashboardStats(
        { user: { id: String(hospAdminId), role: "hospital_admin", hospitalId: String(hospitalId) }, query: {} },
        res
      )
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.revenue.totalRevenue - beforeTotal).toBe(300000);
    expect(res.body.revenue.aiRevenue - beforeAi).toBe(100000);
  });

  it("F3-16: sendTransferEmail rejects cancelled transfer with 400 and does not resurrect status to 'sent'", async () => {
    const tf = await TransferForm.create({
      hospitalId,
      patient_id: ptId,
      doctor_name: "BS Điều trị G2",
      transferNo: `TF-G2-${Date.now()}`,
      transferTo: "BV Chợ Rẫy",
      clinicalSummary: "Tóm tắt",
      recipientEmail: "patient@example.com",
      status: "cancelled",
    });
    createdTransferIds.push(tf._id);

    const res = makeMockRes();
    await runInTenant(hospitalId, () =>
      sendTransferEmail(
        {
          params: { id: String(tf._id) },
          body: {},
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalId) },
        },
        res
      )
    );
    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);

    const after = await TransferForm.findById(tf._id).setOptions({ bypassTenancy: true }).lean();
    expect(after.status).toBe("cancelled");
  });

  it("F3-18: getAlertHistory with status=in_progress returns triggered/active/acknowledged/in_progress/escalated and excludes closed", async () => {
    const now = Date.now();
    const docs = await EmergencyAlert.insertMany([
      { hospitalId, patientId: ptId, triggeredByUserId: doctorId, level: "RED", triggeredBy: "manual", status: "triggered", triggeredAt: new Date(now - 5000), triggerReason: "G2 triggered" },
      { hospitalId, patientId: ptId, triggeredByUserId: doctorId, level: "RED", triggeredBy: "manual", status: "acknowledged", triggeredAt: new Date(now - 4000), triggerReason: "G2 ack" },
      { hospitalId, patientId: ptId, triggeredByUserId: doctorId, level: "ORANGE", triggeredBy: "manual", status: "escalated", triggeredAt: new Date(now - 3000), triggerReason: "G2 escalated" },
      { hospitalId, patientId: ptId, triggeredByUserId: doctorId, level: "RED", triggeredBy: "manual", status: "closed", triggeredAt: new Date(now - 2000), triggerReason: "G2 closed" },
      { hospitalId, patientId: ptId, triggeredByUserId: doctorId, level: "ORANGE", triggeredBy: "manual", status: "cancelled_false_alarm", triggeredAt: new Date(now - 1000), triggerReason: "G2 false alarm" },
    ]);
    createdAlertIds.push(...docs.map((d) => d._id));

    const res = makeMockRes();
    await runInTenant(hospitalId, () =>
      getAlertHistory(
        { user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalId) }, query: { status: "in_progress", page: 1, limit: 20 } },
        res
      )
    );
    expect(res.statusCode).toBe(200);
    const returnedIds = new Set((res.body.data?.alerts || []).map((a) => String(a._id)));
    expect(returnedIds.has(String(docs[0]._id))).toBe(true);
    expect(returnedIds.has(String(docs[1]._id))).toBe(true);
    expect(returnedIds.has(String(docs[2]._id))).toBe(true);
    expect(returnedIds.has(String(docs[3]._id))).toBe(false);
    expect(returnedIds.has(String(docs[4]._id))).toBe(false);
  });

  it("F4-02: createSwapRequest rejects pending/rejected/off schedules with 400 and allows confirmed schedules", async () => {
    const baseDate = new Date(Date.now() + 7 * 86400000);
    const d1 = new Date(baseDate);
    const d2 = new Date(baseDate.getTime() + 86400000);
    const d3 = new Date(baseDate.getTime() + 2 * 86400000);
    const d4 = new Date(baseDate.getTime() + 3 * 86400000);

    const scheds = await WorkSchedule.insertMany([
      { hospitalId, staffId: doctorId, date: d1, shift: "sáng", status: "pending" },
      { hospitalId, staffId: doctorId, date: d2, shift: "chiều", status: "rejected" },
      { hospitalId, staffId: doctorId, date: d3, shift: "tối", status: "off" },
      { hospitalId, staffId: doctorId, date: d4, shift: "sáng", status: "confirmed" },
    ]);
    createdScheduleIds.push(...scheds.map((s) => s._id));

    for (const badSched of scheds.slice(0, 3)) {
      const badRes = makeMockRes();
      await createSwapRequest(
        {
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalId) },
          body: { scheduleId: String(badSched._id), targetDate: new Date(baseDate.getTime() + 5 * 86400000).toISOString(), reason: "Đổi ca" },
        },
        badRes
      );
      expect(badRes.statusCode).toBe(400);
    }

    const okRes = makeMockRes();
    await createSwapRequest(
      {
        user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalId) },
        body: { scheduleId: String(scheds[3]._id), targetDate: new Date(baseDate.getTime() + 5 * 86400000).toISOString(), reason: "Đổi lịch công tác" },
      },
      okRes
    );
    expect(okRes.statusCode).toBe(201);
    if (okRes.body?.data?.swapRequest?._id) createdSwapIds.push(okRes.body.data.swapRequest._id);
  });

  it("F3-17: medicalRecordPayload serializes & parses huongDieuTri.chuyenKhoa as boolean object without wiping treatmentPlan", async () => {
    const mod = await import(pathToFileURL(path.join(FE_SRC, "utils/medicalRecordPayload.js")).href);
    const form = {
      hanhChinh: { hoTen: "Nguyễn Văn G2", gioiTinh: "Nam", tuoi: "52" },
      chanDoan: { xacDinh: "U thần kinh đệm" },
      huongDieuTri: {
        noiKhoaCapCuu: "Chống phù não Dexamethasone",
        chuyenKhoa: { phauThuat: true, xaTri: false, hoaTri: true },
        chamSocGiamNhe: "Hỗ trợ dinh dưỡng",
      },
    };
    const payload = mod.buildMedicalRecordPayload(form, "BN-G2");
    expect(payload.treatmentPlan).toContain("Phẫu thuật");
    expect(payload.treatmentPlan).toContain("Hóa trị");
    expect(payload.treatmentPlan).toContain("Chống phù não Dexamethasone");

    const restored = mod.parseTreatmentPlanToHuongDieuTri(payload.treatmentPlan);
    expect(typeof restored.chuyenKhoa).toBe("object");
    expect(restored.chuyenKhoa.phauThuat).toBe(true);
    expect(restored.chuyenKhoa.xaTri).toBe(false);
    expect(restored.chuyenKhoa.hoaTri).toBe(true);
    expect(restored.noiKhoaCapCuu).toBe("Chống phù não Dexamethasone");
    expect(restored.chamSocGiamNhe).toBe("Hỗ trợ dinh dưỡng");

    const freeTextRestored = mod.parseTreatmentPlanToHuongDieuTri("Theo dõi hậu phẫu ngoại trú");
    expect(typeof freeTextRestored.chuyenKhoa).toBe("object");
    expect(freeTextRestored.noiKhoaCapCuu).toBe("Theo dõi hậu phẫu ngoại trú");

    const hook = readFe("controllers/useMedicalRecordForm.js");
    expect(hook).toContain("parseTreatmentPlanToHuongDieuTri(latest.treatmentPlan");
  });

  it("FE RBAC, print fallback, BHYT selector, empty-state guards & workflow continuity assertions pass", () => {
    // F2-02, F2-03, F2-04, F2-06
    const npd = readFe("screens/NursePatientDetailScreen.js");
    expect(npd).toContain("canWriteClinical");
    expect(npd).toContain("setInvoiceDone(false)");
    expect(npd).toContain("missingPatientContext");
    expect(npd).toContain("handleGoBackSafe");
    expect(npd).toContain('notify("In trên Web", "Chức năng in trực tiếp chỉ khả dụng trên trình duyệt Web.", "info")');

    // F2-06, F2-07, F2-13
    const nrec = readFe("screens/NurseReceptionScreen.js");
    expect(nrec).toContain("notify('In trên Web', 'Chức năng in trực tiếp chỉ khả dụng trên trình duyệt Web.', 'info')");
    expect(nrec).toContain("setBhytTreatmentType(opt.key)");
    expect(nrec).toContain("isCollectableStatus(bankTarget.status)");

    // F2-13 empty state nurse redirect
    expect(readFe("components/reception/ReceptionQueueBoard.js")).toContain("isNurse ? navigation.navigate('NurseTriage')");

    // F2-08 FinanceApprovals
    const fa = readFe("screens/FinanceApprovalsScreen.js");
    expect(fa).toContain("canAccessFinance");
    expect(fa).toContain("await Promise.all([loadRefunds(), loadStuck()])");

    // F2-09 NurseTriage + useQueueDesk enabled gate
    expect(readFe("controllers/useQueueDesk.js")).toContain("enabled = true");
    expect(readFe("screens/NurseTriageScreen.js")).toContain("enabled: isNurse");

    // F2-10, F2-11, F2-12 Financials
    const fin = readFe("screens/FinancialsScreen.js");
    expect(fin).toContain("paidThisMonth.forEach");
    expect(fin).toContain("inv.refundApproval?.approvalStatus === 'pending_second_approval'");
    expect(fin).toContain("Số tiền BN thực trả còn lại");
    expect(fin).toContain("err?.message || 'Không thể kết nối đến máy chủ.'");

    // F3-03 MriRooms
    const mri = readFe("screens/MriRoomsScreen.js");
    expect(mri).toContain("Promise.allSettled");
    expect(mri).toContain("const canRelease = RELEASE_ROLES.includes(me?.role)");

    // F3-04 VitalsTab
    expect(readFe("components/patientDetail/VitalsTab.jsx")).toContain(
      "['doctor', 'department_head', 'nurse', 'receptionist', 'hospital_admin'].includes(currentUser?.role)"
    );

    // F3-05 EdHandoffModal + HospitalBedManagementView
    expect(readFe("components/HospitalBedManagementView.jsx")).toContain("canOpenEdHandoff");
    expect(readFe("components/EdHandoffModal.jsx")).toContain("canAcceptHandoff");

    // F3-06, F3-08 DoctorWorkQueue
    const dwq = readFe("screens/DoctorWorkQueueScreen.js");
    expect(dwq).toContain("navigation?.navigate?.(portalLoginRoute())");
    expect(dwq).toContain("if ((isTechnician || isDoctor || isRadiologist) && canUploadMri)");

    // F3-07 AI review RBAC
    expect(readFe("screens/AIAnalysisScreen.js")).toContain("const canReview = ['doctor', 'radiologist', 'department_head'].includes(role)");
    expect(readFe("screens/ImagingResultScreen.js")).toContain("const canReviewAI = ['doctor', 'radiologist', 'department_head'].includes(localUser?.role)");

    // F3-09 EMRDashboard quick-jump tab RBAC
    expect(readFe("screens/EMRDashboardScreen.jsx")).toContain("allowedTabKeySet.has('imaging')");

    // F3-12 PeerReview
    const pr = readFe("screens/PeerReviewScreen.js");
    expect(pr).toContain("{ value: 'pending', label: 'Chưa có người đọc' }");
    expect(pr).toContain('label="Xem phim MRI"');

    // F3-13b + F3-15 CreateImagingResult & DicomViewer
    const cir = readFe("screens/CreateImagingResultScreen.js");
    expect(cir).toContain("ImagePicker.launchImageLibraryAsync");
    expect(cir).toContain("effectiveVisitId");
    expect(readFe("screens/DicomViewerScreen.js")).toContain("patientInfo: {");

    // F3-16 InterHospitalTransferView
    expect(readFe("components/InterHospitalTransferView.jsx")).toContain("isReceptionistOrStaff && item.status !== 'cancelled'");

    // F4-01 + F4-02 StaffHome, HomeScreen, useStaffHome, StaffSchedulingScreen
    expect(readFe("screens/HomeScreen.js")).toContain("const isAdminRole = ['admin', 'system_admin', 'hospital_admin'].includes(user.role)");
    expect(readFe("components/staff/StaffHome.js")).toContain("!isPlatformAdmin ? (");
    expect(readFe("controllers/useStaffHome.js")).toContain("const skipClinical = isCleaner || isPlatformAdmin");
    expect(readFe("screens/StaffSchedulingScreen.js")).toContain(") : isConfirmed ? (");
  });
});
