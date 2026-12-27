import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { refundInvoice, approveInvoiceRefund } from "../modules/billing/invoice.controller.js";
import { login, verify2FA, getMe } from "../modules/auth/auth.controller.js";
import { getPatients, getPatientById } from "../controllers/patient.controller.js";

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
  cookie() {
    return this;
  },
});

const runInTenant = (hospitalId, fn) =>
  tenantStorage.run({ hospitalId: String(hospitalId), bypassTenancy: false }, fn);

describe("Sprint G1 — Core P0 Hotfixes, Navigation Continuity, Refund Rollback & PII Parity", () => {
  const hospitalProvId = oid();
  const hospAdminId = oid();
  const recMakerId = oid();
  const recCheckerId = oid();
  const ptId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdInvoiceIds = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    await Hospital.collection.insertOne({
      _id: hospitalProvId,
      name: "Bệnh viện G1 Provisioned",
      code: `G1H-${oid()}`,
      status: "provisioned",
      isActive: true,
      subscriptionStatus: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdHospitalIds.push(hospitalProvId);

    const passwordHash = await bcrypt.hash("StrongPass@2026", 4);
    const fakePhoneHash = crypto.createHash("sha256").update(`0901235678_${Date.now()}`).digest("hex");

    await User.insertMany([
      {
        _id: hospAdminId,
        email: `g1_hadmin_${oid()}@test.local`,
        passwordHash,
        role: "hospital_admin",
        hospitalId: hospitalProvId,
        isVerified: true,
        profile: { name: "Giám đốc G1" },
      },
      {
        _id: recMakerId,
        email: `g1_maker_${oid()}@test.local`,
        passwordHash,
        role: "receptionist",
        hospitalId: hospitalProvId,
        isVerified: true,
        profile: { name: "Lễ tân Maker G1" },
      },
      {
        _id: recCheckerId,
        email: `g1_checker_${oid()}@test.local`,
        passwordHash,
        role: "receptionist",
        hospitalId: hospitalProvId,
        isVerified: true,
        stepUpVerifiedAt: new Date(),
        profile: { name: "Lễ tân Checker G1" },
      },
      {
        _id: ptId,
        email: `g1_pt_${oid()}@test.local`,
        phone: fakePhoneHash,
        passwordHash,
        role: "patient",
        hospitalId: hospitalProvId,
        isVerified: true,
        profile: { name: "Bệnh nhân G1 Hash", phoneLast4: "5678", medicalId: `BN-G1-${Date.now()}` },
      },
    ]);
    createdUserIds.push(hospAdminId, recMakerId, recCheckerId, ptId);
  });

  afterAll(async () => {
    if (createdInvoiceIds.length) await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } });
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } });
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } });
  });

  it("F2-01: performRefund 400 validation rolls back refundApproval.approvalStatus in both refundInvoice and approveInvoiceRefund", async () => {
    // 1. Hóa đơn dưới 10M (single-step refundInvoice)
    const invSmall = await Invoice.create({
      hospitalId: hospitalProvId,
      patientId: ptId,
      items: [{ description: "Khám bệnh", amount: 150_000, type: "exam", quantity: 1 }],
      totalAmount: 150_000,
      patientPayAmount: 150_000,
      paidAmount: 150_000,
      status: "đã thanh toán",
      paymentMethod: "tiền mặt",
      paidAt: new Date(),
    });
    createdInvoiceIds.push(invSmall._id);

    const badSmall = makeMockRes();
    await runInTenant(hospitalProvId, () =>
      refundInvoice(
        {
          params: { id: String(invSmall._id) },
          user: { id: String(recMakerId), role: "receptionist", hospitalId: String(hospitalProvId) },
          body: { refundReason: "Chọn sai dòng", itemsToRefund: [{ description: "KHONG_TON_TAI" }] },
        },
        badSmall
      )
    );
    expect(badSmall.statusCode).toBe(400);
    const afterBadSmall = await Invoice.findById(invSmall._id).setOptions({ bypassTenancy: true }).lean();
    expect(afterBadSmall.refundApproval?.approvalStatus).toBe("none");

    // Thử lại hợp lệ phải thành công 200 (không bị kẹt 409)
    const goodSmall = makeMockRes();
    await runInTenant(hospitalProvId, () =>
      refundInvoice(
        {
          params: { id: String(invSmall._id) },
          user: { id: String(recMakerId), role: "receptionist", hospitalId: String(hospitalProvId) },
          body: { refundReason: "Hoàn toàn bộ hợp lệ" },
        },
        goodSmall
      )
    );
    expect(goodSmall.statusCode).toBe(200);

    // 2. Hóa đơn >= 10M (dual-approval approveInvoiceRefund)
    const invLarge = await Invoice.create({
      hospitalId: hospitalProvId,
      patientId: ptId,
      items: [{ description: "Chụp MRI đặc biệt", amount: 12_000_000, type: "mri", quantity: 1 }],
      totalAmount: 12_000_000,
      patientPayAmount: 12_000_000,
      paidAmount: 12_000_000,
      status: "đã thanh toán",
      paymentMethod: "chuyển khoản",
      paidAt: new Date(),
      refundApproval: {
        requiresDualApproval: true,
        requiredRole: "receptionist",
        firstApproverId: recMakerId,
        requestedAmount: 12_000_000,
        requestedReason: "Yêu cầu có item không hợp lệ",
        requestedItems: [{ description: "KHONG_TON_TAI" }],
        requestedAt: new Date(),
        approvalStatus: "pending_second_approval",
      },
    });
    createdInvoiceIds.push(invLarge._id);

    const badLarge = makeMockRes();
    await runInTenant(hospitalProvId, () =>
      approveInvoiceRefund(
        {
          params: { id: String(invLarge._id) },
          user: { id: String(recCheckerId), _id: recCheckerId, role: "receptionist", hospitalId: String(hospitalProvId) },
          body: {},
        },
        badLarge
      )
    );
    expect(badLarge.statusCode).toBe(400);
    const afterBadLarge = await Invoice.findById(invLarge._id).setOptions({ bypassTenancy: true }).lean();
    expect(afterBadLarge.refundApproval?.approvalStatus).toBe("pending_second_approval");
    expect(afterBadLarge.refundApproval?.secondApproverId).toBeNull();
  });

  it("F5-05 BE: login->verify2FA and getMe include user.hospitalStatus for HospitalOnboarding redirect", async () => {
    const adminUser = await User.findById(hospAdminId).lean();
    const prevDebug = process.env.ENABLE_DEBUG_OTP;
    const prevEnv = process.env.NODE_ENV;
    process.env.ENABLE_DEBUG_OTP = "true";
    process.env.NODE_ENV = "test";
    try {
      const loginRes = makeMockRes();
      await login(
        { body: { email: adminUser.email, password: "StrongPass@2026", roleType: "staff" }, headers: {}, ip: "127.0.0.1" },
        loginRes
      );
      expect(loginRes.statusCode).toBe(200);
      expect(loginRes.body.requires2FA).toBe(true);
      expect(Boolean(loginRes.body.pending2FAToken)).toBe(true);
      expect(Boolean(loginRes.body.otp2FA)).toBe(true);

      const v2Res = makeMockRes();
      await verify2FA(
        {
          body: {
            email: adminUser.email,
            otp: loginRes.body.otp2FA,
            roleType: "staff",
            pending2FAToken: loginRes.body.pending2FAToken,
          },
          headers: {},
          ip: "127.0.0.1",
        },
        v2Res
      );
      expect(v2Res.statusCode).toBe(200);
      expect(v2Res.body?.user?.hospitalStatus).toBe("provisioned");
    } finally {
      if (prevDebug === undefined) delete process.env.ENABLE_DEBUG_OTP;
      else process.env.ENABLE_DEBUG_OTP = prevDebug;
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
    }

    const meRes = makeMockRes();
    await getMe({ user: { id: String(hospAdminId) } }, meRes);
    expect(meRes.statusCode).toBe(200);
    expect(meRes.body?.user?.hospitalStatus).toBe("provisioned");
  });

  it("F3-20 BE: getPatientById and getPatients mask 64-char HMAC phone hashes", async () => {
    const listRes = makeMockRes();
    await runInTenant(hospitalProvId, () =>
      getPatients(
        { user: { id: String(hospAdminId), role: "hospital_admin", hospitalId: String(hospitalProvId) }, query: {} },
        listRes
      )
    );
    expect(listRes.statusCode).toBe(200);
    const listedPt = (listRes.body?.data || []).find((p) => String(p._id) === String(ptId));
    expect(Boolean(listedPt)).toBe(true);
    expect(listedPt.phone).toBe("•••• 5678");
    expect(/^[a-f0-9]{64}$/i.test(listedPt.phone)).toBe(false);

    const detailRes = makeMockRes();
    await runInTenant(hospitalProvId, () =>
      getPatientById(
        {
          params: { patientId: String(ptId) },
          user: { id: String(hospAdminId), role: "hospital_admin", hospitalId: String(hospitalProvId) },
        },
        detailRes
      )
    );
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.body?.data?.phone).toBe("•••• 5678");
  });

  it("F5-01, F3-01, F3-02, R3-PAT & Admin FE flow parity checks", () => {
    // F5-01 & R3-PAT-02
    const welcome = fs.readFileSync(path.join(FE_SRC, "screens/WelcomeScreen.js"), "utf8").replace(/\r\n/g, "\n");
    expect(welcome).toContain("const WelcomeScreen = ({ navigation, route }) =>");
    expect(welcome).toContain("route?.params?.mode");
    expect(welcome).toContain("const [pending2FAToken, setPending2FAToken] = useState('')");
    expect(welcome).toContain("post('/auth/verify-2fa', {\n        email: twoFactorEmail,\n        otp: twoFactorCode.trim(),\n        roleType: loginRole,\n        pending2FAToken,");
    expect(welcome).toContain("post('/auth/resend-2fa', { email: twoFactorEmail, pending2FAToken })");
    expect(welcome.includes("hospitalStatus === 'provisioned'")).toBe(false);

    const client = fs.readFileSync(path.join(FE_SRC, "api/client.js"), "utf8");
    expect(client).toContain("'/auth/verify-2fa'");
    expect(client).toContain("'/auth/resend-2fa'");
    expect(client).toContain("if (!isNoRefreshAuth)");

    // F3-01
    const emergencyModal = fs.readFileSync(path.join(FE_SRC, "components/InpatientEmergencyModal.jsx"), "utf8");
    expect(emergencyModal).toContain("canLeadEmergency && isFeatureEnabled('beds')");

    // F3-02
    const emrDash = fs.readFileSync(path.join(FE_SRC, "screens/EMRDashboardScreen.jsx"), "utf8");
    expect(emrDash).toContain("from '../components/HospitalBedManagementView'");
    expect(emrDash).toContain("from '../components/InterHospitalTransferView'");
    for (const rel of [
      "components/InterHospitalTransferView.native.jsx",
      "components/HospitalBedManagementView.native.jsx",
      "components/InpatientEmergencyModal.native.jsx",
      "components/EdHandoffModal.native.jsx",
    ]) {
      const src = fs.readFileSync(path.join(FE_SRC, rel), "utf8");
      expect(/<\s*(div|button|input|select|table|form)\b/i.test(src)).toBe(false);
    }

    // R3-PAT-01/F5-02, F5-04, F5-03
    const layout = fs.readFileSync(path.join(FE_SRC, "components/ResponsiveLayout.js"), "utf8");
    expect(layout.includes("'MyAppointments'")).toBe(false);
    expect(layout).toContain("role === 'patient' ? { route: 'QueueTicket' }");
    expect(layout).toContain("params: { tab: 'mriQueue' }");

    const usersWeb = fs.readFileSync(path.join(FE_SRC, "components/AdminUsersView.jsx"), "utf8");
    const createSliceMatch = usersWeb.match(/const CREATE_ROLE_OPTIONS = \[([\s\S]*?)\];/);
    expect(Boolean(createSliceMatch)).toBe(true);
    expect(createSliceMatch[1].includes("value: 'admin'")).toBe(false);
    expect(createSliceMatch[1].includes("value: 'system_admin'")).toBe(true);

    // F5-05 StaffLogin & Login (Single-Hospital: định tuyến thống nhất qua defaultRouteForRole, không còn SaaS provisioned onboarding)
    const staffLogin = fs.readFileSync(path.join(FE_SRC, "screens/StaffLoginScreen.js"), "utf8");
    expect(staffLogin.includes("hospitalStatus === 'provisioned'")).toBe(false);
    expect(staffLogin).toContain("defaultRouteForRole");
    const loginScreen = fs.readFileSync(path.join(FE_SRC, "screens/LoginScreen.js"), "utf8");
    expect(loginScreen.includes("hospitalStatus === 'provisioned'")).toBe(false);
    expect(loginScreen).toContain("defaultRouteForRole");

    // R3-PAT-03/F3-13a & R3-PAT-11
    const imgRes = fs.readFileSync(path.join(FE_SRC, "screens/ImagingResultScreen.js"), "utf8");
    expect(imgRes).toContain("const isPatient = localUser?.role === 'patient';");
    expect(imgRes).toContain("Linking.openURL(fullUrl)");
    expect(imgRes).toContain("!isTechnician && !isPatient && Boolean(result.criticalFinding?.isCritical)");

    // R3-PAT-10
    const picker = fs.readFileSync(path.join(FE_SRC, "components/patient/AiFilmPicker.js"), "utf8");
    expect(picker).toContain("images: Array.isArray(item.images) && item.images.length > 0 ? item.images : (firstImg ? [firstImg] : [])");
    expect(picker).toContain("aiReportData: item.aiReport || null");
    const aiScreen = fs.readFileSync(path.join(FE_SRC, "screens/AIAnalysisScreen.js"), "utf8");
    expect(aiScreen.includes("cổng 8000")).toBe(false);

    // F3-19 & F3-20
    const dt = fs.readFileSync(path.join(FE_SRC, "components/patientDetail/DischargeTransferTab.jsx"), "utf8");
    expect(dt.includes("Khoảng 45 MB")).toBe(false);
    expect(dt.includes("Sẵn sàng tương tác")).toBe(false);
    expect(dt.includes("top5SlicesUrls?.length || 5")).toBe(false);
    expect(dt).toContain("pkgAi.confidence <= 1 ? pkgAi.confidence * 100 : pkgAi.confidence");

    const pd = fs.readFileSync(path.join(FE_SRC, "screens/PatientDetailScreen.js"), "utf8");
    expect(pd).toContain("/^[a-f0-9]{64}$/i");
    const lab = fs.readFileSync(path.join(FE_SRC, "components/patientDetail/LabOrdersTab.jsx"), "utf8");
    expect(lab).toContain("/^[a-f0-9]{64}$/i");
  });
});
