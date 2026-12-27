import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import mongoose from "mongoose";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { Hospital } from "../modules/hospital/models/hospital.model.js";
import { User } from "../modules/auth/models/user.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { Visit } from "../models/visit.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { HospitalBed } from "../modules/hospital/models/hospitalBed.model.js";
import { WorkSchedule } from "../models/workSchedule.model.js";
import { Notification } from "../models/notification.model.js";
import { PatientProfile } from "../models/patientProfile.model.js";

import { stripUploadSignatures } from "../middlewares/uploadSignature.middleware.js";
import { AuthCache } from "../utils/authCache.util.js";
import { MemoryStore } from "../middlewares/rateLimiter.middleware.js";
import { getRevenueReport } from "../controllers/report.controller.js";
import { getDashboardStats } from "../modules/hospital/admin.controller.js";
import { getSystemStats } from "../services/user.service.js";
import { getMyQueue } from "../controllers/visit.controller.js";
import { assessPrescriptionSafety } from "../modules/pharmacy/services/drugSafety.service.js";
import { updateSchedule } from "../controllers/schedule.controller.js";
import { getBedsService } from "../services/hospitalBed.service.js";
import { getNotifications } from "../controllers/notification.controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(__dirname, "..");
const FE_SRC = path.resolve(__dirname, "../../../FE/src");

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
const readBe = (rel) => fs.readFileSync(path.join(BE_SRC, rel), "utf8").replace(/\r\n/g, "\n");

const hasIndexPrefix = (schema, expectedKeys) => {
  const indexes = schema.indexes();
  return indexes.some(([spec]) => {
    const keys = Object.keys(spec);
    if (keys.length < expectedKeys.length) return false;
    return expectedKeys.every((k, idx) => keys[idx] === k);
  });
};

describe("ĐỢT T3 — Tối ưu P2/P3, Middleware/Cache, Revenue Partial, PaymentGate & Web/Native Parity", () => {
  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdScheduleIds = [];
  const createdBedIds = [];
  const createdNotifIds = [];
  const createdPatientProfileIds = [];

  afterAll(async () => {
    await PatientProfile.deleteMany({ _id: { $in: createdPatientProfileIds } }).setOptions({ bypassTenancy: true });
    await Notification.deleteMany({ _id: { $in: createdNotifIds } });
    await HospitalBed.deleteMany({ _id: { $in: createdBedIds } });
    await WorkSchedule.deleteMany({ _id: { $in: createdScheduleIds } });
    await Invoice.deleteMany({ _id: { $in: createdInvoiceIds } }).setOptions({ bypassTenancy: true });
    await Visit.deleteMany({ _id: { $in: createdVisitIds } }).setOptions({ bypassTenancy: true });
    await User.deleteMany({ _id: { $in: createdUserIds } });
    await Hospital.deleteMany({ _id: { $in: createdHospitalIds } });
  });

  it("1. Bổ sung đầy đủ B-P1 indexes trên User, ImagingResult, Invoice, Visit", () => {
    const hasIndex = (schema, keys) =>
      hasIndexPrefix(schema, keys) || (keys[0] === "hospitalId" && hasIndexPrefix(schema, keys.slice(1)));

    expect(hasIndex(User.schema, ["profile.notificationEmail"])).toBe(true);
    expect(hasIndex(ImagingResult.schema, ["studyId"])).toBe(true);
    expect(hasIndex(ImagingResult.schema, ["hospitalId", "reportDate"])).toBe(true);
    expect(hasIndex(Invoice.schema, ["payosLinks.orderCode"])).toBe(true);
    expect(hasIndex(Invoice.schema, ["payosLinks.status", "payosLinks.createdAt"])).toBe(true);
    expect(hasIndex(Visit.schema, ["mriOrder.imagingResultId"])).toBe(true);
    expect(hasIndex(Visit.schema, ["hospitalId", "updatedAt"])).toBe(true);
  });

  it("2. Middleware stripUploadSignatures bỏ qua data: URL / văn bản thường; AuthCache & MemoryStore giới hạn maxSize", () => {
    const base64Avatar = "data:image/png;base64,/uploads/fake?exp=999999&sig=bad";
    const reqSafe = {
      body: {
        avatar: base64Avatar,
        notes: "Bệnh nhân tỉnh táo, sinh hiệu ổn",
      },
    };
    const resSafe = makeMockRes();
    let nextCalled = false;
    stripUploadSignatures(reqSafe, resSafe, () => {
      nextCalled = true;
    });
    expect(nextCalled).toBe(true);
    expect(reqSafe.body.avatar).toBe(base64Avatar);

    // Đường dẫn /uploads/ chưa ký vẫn bị chặn 403 bình thường
    const reqUnsigned = { body: { avatar: "/uploads/secret.png" } };
    const resUnsigned = makeMockRes();
    let nextUnsignedCalled = false;
    stripUploadSignatures(reqUnsigned, resUnsigned, () => {
      nextUnsignedCalled = true;
    });
    expect(nextUnsignedCalled).toBe(false);
    expect(resUnsigned.statusCode).toBe(403);

    const cache = new AuthCache(3);
    try {
      cache.setUserAuth("u1", { role: "doctor" }, 60000);
      cache.setUserAuth("u2", { role: "doctor" }, 60000);
      cache.setUserAuth("u3", { role: "doctor" }, 60000);
      cache.setUserAuth("u4", { role: "doctor" }, 60000);
      expect(cache.userStore.size).toBeLessThanOrEqual(3);
      expect(cache.getUserAuth("u1")).toBeNull();
      expect(cache.getUserAuth("u4").role).toBe("doctor");
    } finally {
      clearInterval(cache.cleanupInterval);
      cache.clear();
    }

    const store = new MemoryStore(3);
    try {
      const future = Date.now() + 60000;
      store.setRecord("k1", { count: 1, resetTime: future });
      store.setRecord("k2", { count: 1, resetTime: future });
      store.setRecord("k3", { count: 1, resetTime: future });
      store.setRecord("k4", { count: 1, resetTime: future });
      expect(store.hits.size).toBeLessThanOrEqual(3);
      expect(store.getRecord("k1")).toBe(undefined);
      expect(store.getRecord("k4").count).toBe(1);
    } finally {
      clearInterval(store.cleanupInterval);
      store.reset();
    }
  });

  it("3. Revenue BE & FE: tính đúng hóa đơn thanh toán một phần + trừ refundAmount", async () => {
    const suffix = Date.now();
    const hospitalId = oid();
    const adminId = oid();
    const patientId = oid();
    createdHospitalIds.push(hospitalId);
    createdUserIds.push(adminId, patientId);

    await Hospital.create({
      _id: hospitalId,
      name: `BV T3 Rev ${suffix}`,
      code: `BVT3R${suffix}`,
      status: "active",
      pricing: { examFee: 150000, mriFee: 1500000, aiFee: 200000, maxPatients: 50 },
    });
    await User.insertMany([
      {
        _id: adminId,
        email: `t3_admin_${suffix}@test.local`,
        passwordHash: "hash",
        role: "hospital_admin",
        hospitalId,
        isVerified: true,
        profile: { name: "Admin T3" },
      },
      {
        _id: patientId,
        email: `t3_pat_${suffix}@test.local`,
        passwordHash: "hash",
        role: "patient",
        hospitalId,
        isVerified: true,
        profile: {
          name: "BN T3",
          medicalId: `BNT3${suffix}`,
          allergies: ["Penicillin"],
        },
      },
    ]);

    const now = new Date();
    const revQuery = {
      from: new Date(now.getTime() - 24 * 3600 * 1000).toISOString(),
      to: new Date(now.getTime() + 60 * 1000).toISOString(),
    };
    let revBeforeTotal = 0;
    let revBeforeMri = 0;
    let dashBeforeTotal = 0;
    await runInTenant(hospitalId, async () => {
      const r0 = makeMockRes();
      await getRevenueReport({ user: { role: "hospital_admin", hospitalId: String(hospitalId) }, query: revQuery }, r0);
      expect(r0.statusCode).toBe(200);
      revBeforeTotal = r0.body.data.totalRevenue || 0;
      revBeforeMri = r0.body.data.breakdownByService.mriRevenue || 0;

      const d0 = makeMockRes();
      await getDashboardStats({ user: { role: "hospital_admin", hospitalId: String(hospitalId) }, query: {} }, d0);
      expect(d0.statusCode).toBe(200);
      dashBeforeTotal = d0.body.revenue.totalRevenue || 0;
    });

    const invFullId = oid();
    const invPartialId = oid();
    createdInvoiceIds.push(invFullId, invPartialId);

    await Invoice.insertMany([
      {
        _id: invFullId,
        hospitalId,
        patientId,
        items: [{ description: "Chụp MRI", amount: 1_000_000, type: "mri" }],
        totalAmount: 1_000_000,
        refundAmount: 100_000,
        status: "đã thanh toán",
        paymentMethod: "tiền mặt",
        paidAt: now,
        updatedAt: now,
      },
      {
        _id: invPartialId,
        hospitalId,
        patientId,
        items: [{ description: "Gói khám + MRI", amount: 1_000_000, type: "mri" }],
        totalAmount: 1_000_000,
        paidAmount: 400_000,
        refundAmount: 0,
        status: "thanh toán một phần",
        paymentMethod: "chuyển khoản",
        updatedAt: now,
      },
    ]);

    // Kỳ vọng tổng thực thu tăng thêm = (1,000,000 - 100,000) + 400,000 = 1,300,000
    await runInTenant(hospitalId, async () => {
      const resRev = makeMockRes();
      await getRevenueReport(
        {
          user: { role: "hospital_admin", hospitalId: String(hospitalId) },
          query: revQuery,
        },
        resRev
      );
      expect(resRev.statusCode).toBe(200);
      expect(resRev.body.data.totalRevenue - revBeforeTotal).toBe(1_300_000);
      expect(resRev.body.data.breakdownByService.mriRevenue - revBeforeMri).toBe(1_000_000);

      const resDash = makeMockRes();
      await getDashboardStats(
        { user: { role: "hospital_admin", hospitalId: String(hospitalId) }, query: {} },
        resDash
      );
      expect(resDash.statusCode).toBe(200);
      expect(resDash.body.revenue.totalRevenue - dashBeforeTotal).toBe(1_300_000);
    });

    // SoD: getSystemStats (system_admin) không đọc doanh thu viện phí
    const sysAfter = await getSystemStats();
    expect(sysAfter.totalRevenue).toBe(undefined);
  });

  it("4. PaymentGate threshold sync (getMyQueue + FE paymentGate.js), DrugSafety medicalId, UpdateSchedule date, Bed & Notifs", async () => {
    const suffix = Date.now();
    const hospitalId = oid();
    const doctorId = oid();
    const patientId = oid();
    const adminId = oid();
    createdHospitalIds.push(hospitalId);
    createdUserIds.push(doctorId, patientId, adminId);

    const medicalId = `BNT3SAFE${suffix}`;
    await Hospital.create({
      _id: hospitalId,
      name: `BV T3 Gate ${suffix}`,
      code: `BVT3G${suffix}`,
      status: "active",
      billingPolicy: { partialPaymentDebtThreshold: 500_000 },
    });
    await User.insertMany([
      {
        _id: doctorId,
        email: `t3_doc_${suffix}@test.local`,
        passwordHash: "hash",
        role: "doctor",
        hospitalId,
        isVerified: true,
        profile: { name: "BS T3" },
      },
      {
        _id: adminId,
        email: `t3_ha_${suffix}@test.local`,
        passwordHash: "hash",
        role: "hospital_admin",
        hospitalId,
        isVerified: true,
        profile: { name: "HA T3" },
      },
      {
        _id: patientId,
        email: `t3_p_${suffix}@test.local`,
        passwordHash: "hash",
        role: "patient",
        hospitalId,
        isVerified: true,
        profile: {
          name: "BN T3 Allergy",
          medicalId,
          allergies: ["Gadolinium"],
        },
      },
    ]);

    const invId = oid();
    const visitId = oid();
    createdInvoiceIds.push(invId);
    createdVisitIds.push(visitId);

    await Invoice.create({
      _id: invId,
      hospitalId,
      visitId,
      patientId,
      items: [{ description: "MRI", amount: 1_000_000, type: "mri" }],
      totalAmount: 1_000_000,
      patientPayAmount: 1_000_000,
      paidAmount: 700_000,
      status: "thanh toán một phần",
    });
    await Visit.create({
      _id: visitId,
      hospitalId,
      patientId,
      doctorId,
      invoiceId: invId,
      status: "chờ chụp",
      priority: "trung bình",
      visitType: "Ngoại trú",
      mriOrder: { region: "Não bộ", orderedAt: new Date() },
    });

    await runInTenant(hospitalId, async () => {
      const resQ = makeMockRes();
      await getMyQueue({ user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalId) }, query: {} }, resQ);
      expect(resQ.statusCode).toBe(200);
      expect(resQ.body.billingPolicy.partialPaymentDebtThreshold).toBe(500_000);
      const vRow = resQ.body.visits.find((v) => String(v._id) === String(visitId));
      expect(vRow.partialPaymentDebtThreshold).toBe(500_000);

      const { getPaymentGateState } = await import(pathToFileURL(path.join(FE_SRC, "utils/paymentGate.js")).href);
      const allowedGate = getPaymentGateState(vRow);
      expect(allowedGate.enforced).toBe(false);
      expect(allowedGate.status).toBe("partial_allowed");

      const blockedGate = getPaymentGateState({
        ...vRow,
        partialPaymentDebtThreshold: 100_000,
      });
      expect(blockedGate.enforced).toBe(true);
      expect(blockedGate.status).toBe("partial");
    });

    // DrugSafety: nhận medicalId dạng string không phải ObjectId vẫn đối chiếu đúng dị ứng từ PatientProfile.drugAllergies
    const hpDoc = await PatientProfile.create({
      hospitalId,
      userId: patientId,
      drugAllergies: ["Gadolinium"],
    });
    createdPatientProfileIds.push(hpDoc._id);
    const safety = await assessPrescriptionSafety({
      patientId: medicalId,
      hospitalId,
      medications: [{ name: "Dexamethasone", quantity: 10 }],
      orders: ["Chụp MRI não có tiêm thuốc cản từ Gadolinium"],
    });
    expect(safety.warnings.some((w) => w.type === "ALLERGY_ADR")).toBe(true);

    // updateSchedule: cho phép cập nhật date
    const schedId = oid();
    createdScheduleIds.push(schedId);
    await WorkSchedule.create({
      _id: schedId,
      hospitalId,
      staffId: doctorId,
      date: new Date("2026-12-01T00:00:00+07:00"),
      shift: "sáng",
      startTime: "07:00",
      endTime: "15:00",
      status: "confirmed",
    });
    await runInTenant(hospitalId, async () => {
      const resSched = makeMockRes();
      await updateSchedule(
        {
          params: { id: String(schedId) },
          user: { role: "hospital_admin", hospitalId: String(hospitalId) },
          body: { date: "2026-12-05", notes: "Đổi ngày T3" },
        },
        resSched
      );
      expect(resSched.statusCode).toBe(200);
      const updated = await WorkSchedule.findById(schedId).lean();
      expect(updated.notes).toBe("Đổi ngày T3");
      expect(new Date(updated.date).getTime()).toBe(new Date("2026-12-05T00:00:00+07:00").getTime());
    });

    // getBedsService: hoạt động bình thường khi có và không có giường reserved quá hạn
    const bedId = oid();
    createdBedIds.push(bedId);
    await HospitalBed.create({
      _id: bedId,
      hospitalId,
      departmentId: "NEURO_ICU",
      bedNumber: `T3-${suffix}`,
      roomNumber: "P101",
      status: "available",
    });
    const bedsList = await runInTenant(hospitalId, () => getBedsService({ hospitalId }));
    expect(bedsList.some((b) => String(b._id) === String(bedId))).toBe(true);

    // getNotifications: Promise.all song song trả đúng list + unreadCount
    const notifId = oid();
    createdNotifIds.push(notifId);
    await Notification.create({
      _id: notifId,
      hospitalId,
      recipientId: doctorId,
      senderId: adminId,
      type: "task_new",
      title: "T3 Test",
      message: "Check parallel notification query",
      isRead: false,
    });
    await runInTenant(hospitalId, async () => {
      const resNotif = makeMockRes();
      await getNotifications({ user: { id: String(doctorId) }, query: {} }, resNotif);
      expect(resNotif.statusCode).toBe(200);
      expect(resNotif.body.data.unreadCount).toBeGreaterThanOrEqual(1);
    });
  });

  it("5. Kiểm chứng tĩnh BE/FE Đợt T3 (jobs, middleware, auth, parity & lifecycle)", () => {
    const schedulerSrc = readBe("jobs/scheduler.js");
    expect(schedulerSrc).toContain('runWithJobLock("verbal-order-escalation", 55 * 1000, runVerbalOrderEscalationJob)');

    const payosJobSrc = readBe("modules/billing/payosReconcile.job.js");
    expect(payosJobSrc).toContain(".limit(RECONCILE_BATCH_LIMIT)");
    expect(payosJobSrc).toContain("Promise.allSettled(");

    const authCtrlSrc = readBe("modules/auth/auth.controller.js");
    expect(authCtrlSrc).toContain('!cleanIdentifier.includes("@")');
    expect(authCtrlSrc).toContain('.select("-passwordHash -loginHistory -otpCode -otpExpires")');

    const notifCtrlSrc = readBe("controllers/notification.controller.js");
    expect(notifCtrlSrc).toContain("await Promise.all([");

    const bedSvcSrc = readBe("services/hospitalBed.service.js");
    const bedCtrlSrc = readBe("modules/hospital/hospitalBed.controller.js");
    expect(bedSvcSrc).toContain("await HospitalBed.exists(");
    expect(bedCtrlSrc).toContain("await HospitalBed.exists(");

    const transferCtrlSrc = readBe("controllers/transfer.controller.js");
    expect(transferCtrlSrc).toContain("structuredReport: imagingResult.structuredReport || null");

    const emergCtrlSrc = readBe("controllers/emergency.controller.js");
    expect(emergCtrlSrc).toContain("patient.profile?.medicalId || patient.profile?.patientId");

    // FE lifecycle & leaks
    const emrSrc = readFe("screens/EMRDashboardScreen.jsx");
    expect(emrSrc).toContain("activeTab === 'records') return;");
    expect(emrSrc).toContain("selected.stock?.unit || selected.unit || 'Viên'");

    const reminderSyncSrc = readFe("controllers/useLocalReminderSync.js");
    expect(reminderSyncSrc).toContain("Platform.OS === 'web'");

    const staffPortalSrc = readFe("navigation/StaffPortal.js");
    expect(staffPortalSrc).toContain("const token = await getToken();");

    const sharedRecSrc = readFe("controllers/useSharedRecord.js");
    expect(sharedRecSrc).toContain("await fetchView();\n        if (!alive) return;");

    const visitProgSrc = readFe("controllers/useVisitProgress.js");
    expect(visitProgSrc).toContain("document.hidden");
    expect(visitProgSrc).toContain("AppState.currentState");

    const aiConfigSrc = readFe("components/AdminAIConfigView.jsx");
    expect(aiConfigSrc).toContain("'offline'");
    expect(aiConfigSrc).toContain("document.hidden");

    const recSrc = readFe("screens/NurseReceptionScreen.js");
    expect(recSrc).toContain("if (typeof document !== 'undefined' && document.hidden) return;");

    const nurseDetailSrc = readFe("screens/NursePatientDetailScreen.js");
    expect(nurseDetailSrc).toContain("flushPendingFormCache");

    const finSrc = readFe("screens/FinancialsScreen.js");
    expect(finSrc).toContain("URL.revokeObjectURL(");
    expect(finSrc).toContain("useRefreshOnFocus(");
    expect(finSrc).toContain("quản trị nền tảng");
    expect(finSrc).toContain("inv.status === 'thanh toán một phần'");

    // FE flows & parity
    const dwqSrc = readFe("screens/DoctorWorkQueueScreen.js");
    expect(dwqSrc.includes("put(`/api/v1/visits/${activeVisit._id}/status`")).toBe(false);
    expect(dwqSrc).toContain("'chờ nhập viện', 'tái khám định kỳ'");
    expect(dwqSrc).toContain("busyVisitRef");

    const irSrc = readFe("screens/ImagingResultScreen.js");
    expect(irSrc.includes("put(`/api/v1/visits/${visitId}/status`")).toBe(false);
    expect(irSrc).toContain("['radiologist', 'department_head'].includes(localUser?.role) ? 'addendum' : 'clinical-addendum'");

    const cirSrc = readFe("screens/CreateImagingResultScreen.js");
    expect(cirSrc).toContain("error?.message ||");

    const pdSrc = readFe("screens/PatientDetailScreen.js");
    expect(pdSrc).toContain("labActionBusyRef");

    const xferWebSrc = readFe("components/InterHospitalTransferView.jsx");
    expect(xferWebSrc).toContain("structuredReport");
    const xferNativeSrc = readFe("components/InterHospitalTransferView.native.jsx");
    expect(xferNativeSrc.includes("currentUser?.profile?.name")).toBe(false);

    const emergHistSrc = readFe("screens/EmergencyHistoryScreen.js");
    expect(emergHistSrc).toContain("alert.isbarHandoff?.situation");

    const pharmQSrc = readFe("screens/PharmacyQueueScreen.js");
    expect(pharmQSrc).toContain("BHYT 100%");
    expect(pharmQSrc).toContain("Thanh toán một phần");

    const schedSrc = readFe("screens/StaffSchedulingScreen.js");
    expect(schedSrc).toContain("fetchSwapRequests();");
    expect(schedSrc).toContain("formatDateKey(parsedTarget)");
    expect(schedSrc.includes("parsedTarget.toISOString()")).toBe(false);

    expect(fs.existsSync(path.join(FE_SRC, "components/AdminHospitalsView.jsx"))).toBe(false);

    const admNativeSrc = readFe("screens/AdminBackofficeScreen.native.jsx");
    expect(admNativeSrc).toContain("SupportTicketsAdmin");
    expect(admNativeSrc).toContain("ComplianceCenter");

    const welcomeSrc = readFe("screens/WelcomeScreen.js");
    expect(welcomeSrc).toContain("passwordPolicyError(");
    expect(welcomeSrc.includes("password.length < 6")).toBe(false);

    const loginSrc = readFe("screens/LoginScreen.js");
    expect(loginSrc.includes("hoặc CCCD")).toBe(false);
    expect(loginSrc).toContain("const token = await getToken();");

    const supportSrc = readFe("screens/SupportScreen.js");
    expect(supportSrc).toContain("tk.note");
    expect(supportSrc).toContain("err?.message ||");

    const auditSrc = readFe("screens/ClinicalAuditScreen.js");
    expect(auditSrc).toContain("'REFUND_COMPLETED', 'REFUND_REJECTED', 'LARGE_REFUND_REVIEWED'");

    const staffMgmtSrc = readFe("screens/StaffManagementScreen.js");
    expect(staffMgmtSrc).toContain("busyStaffId");

    const mhSrc = readFe("screens/MyHealthScreen.js");
    expect(mhSrc).toContain("isFeatureEnabled('bhyt')");
  });
});

