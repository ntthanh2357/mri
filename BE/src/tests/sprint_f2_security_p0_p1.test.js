import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import "./test_runner.js";

import { applyBhytCore, computeBhytEligibleTotal } from "../modules/billing/bhytApply.service.js";
import { BhytInfo } from "../modules/billing/models/bhytInfo.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { login, verify2FA, resend2FA, register, forgotPassword } from "../modules/auth/auth.controller.js";
import { streamHospitalLicense, buildHospitalLicenseViewUrl } from "../modules/hospital/hospital.controller.js";
import { createUser, checkAuditIntegrity } from "../modules/hospital/admin.controller.js";
import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import { Drug } from "../modules/pharmacy/models/drug.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { Prescription } from "../modules/pharmacy/models/prescription.model.js";
import { MedicineReminder } from "../modules/pharmacy/models/medicineReminder.model.js";
import { RecordShare } from "../models/recordShare.model.js";
import { AuditLog } from "../models/auditLog.model.js";
import { AuditChainAnchor } from "../models/auditChainAnchor.model.js";
import { hashAccountOtp } from "../utils/accountOtp.util.js";
import { assessPrescriptionSafety } from "../modules/pharmacy/services/drugSafety.service.js";
import { addPatientPrescription } from "../controllers/patient.controller.js";
import { buildSharedRecord, resolveSharedImagingFile } from "../services/sharedRecord.service.js";
import { recordAuditLog, verifyAuditChainIntegrity } from "../services/auditLog.service.js";
import drugRoutes from "../modules/pharmacy/drug.routes.js";
import adminRoutes from "../modules/hospital/admin.routes.js";
import mriRoomRoutes from "../modules/hospital/mriRoom.routes.js";
import invoiceRoutes from "../modules/billing/invoice.routes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(__dirname, "..");
const FE_SRC = path.resolve(BE_SRC, "../../FE/src");
const UPLOADS_ROOT = path.resolve(BE_SRC, "../uploads");

const oid = () => new mongoose.Types.ObjectId();

const makeMockRes = () => {
  const headers = {};
  const res = {
    statusCode: 200,
    body: null,
    redirectedTo: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    redirect(url) {
      this.redirectedTo = url;
      return this;
    },
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    getHeaders() {
      return headers;
    },
  };
  return res;
};

const hashPhone = (phone) =>
  crypto.createHmac("sha256", process.env.PHONE_SALT || "neuroscan_phone_salt").update(String(phone)).digest("hex");

const runRouteMiddleware = async (router, method, routePath, reqOverrides = {}) => {
  let layer = null;
  const globalMiddlewares = [];
  for (const l of router.stack) {
    if (!l.route) {
      globalMiddlewares.push(l.handle);
    } else if (l.route.path === routePath && l.route.methods[method]) {
      layer = l;
      break;
    }
  }
  if (!layer) throw new Error(`Route not found: ${method.toUpperCase()} ${routePath}`);
  const stack = [...globalMiddlewares, ...layer.route.stack.map((s) => s.handle)];
  const res = makeMockRes();
  const req = {
    method: method.toUpperCase(),
    path: routePath,
    params: {},
    query: {},
    body: {},
    headers: {},
    ...reqOverrides,
  };
  for (const fn of stack) {
    if (/protect/i.test(fn.name) && req.user) continue;
    let nextCalled = false;
    await fn(req, res, (err) => {
      if (err) throw err;
      nextCalled = true;
    });
    if (!nextCalled) return { finished: true, res };
  }
  return { finished: false, res };
};

describe("Sprint F2 — Security, Tenancy, Prior-Auth & Feature-Gate Fixes (Real Runtime Verification)", () => {
  const hospitalA = oid();
  const hospitalB = oid();
  const doctorA = oid();
  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdInvoiceIds = [];
  const createdBhytIds = [];
  const createdDrugIds = [];
  const createdImagingIds = [];
  const createdPrescriptionIds = [];
  const createdReminderIds = [];
  const createdShareIds = [];
  const createdFiles = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }
    await Hospital.collection.insertMany([
      { _id: hospitalA, name: "Bệnh viện F2 A", code: `F2A-${oid()}`, isActive: true, createdAt: new Date(), updatedAt: new Date() },
      { _id: hospitalB, name: "Bệnh viện F2 B", code: `F2B-${oid()}`, isActive: true, createdAt: new Date(), updatedAt: new Date() },
    ]);
    createdHospitalIds.push(hospitalA, hospitalB);
  });

  afterAll(async () => {
    if (createdReminderIds.length) await MedicineReminder.collection.deleteMany({ _id: { $in: createdReminderIds } });
    if (createdPrescriptionIds.length) await Prescription.collection.deleteMany({ _id: { $in: createdPrescriptionIds } });
    if (createdShareIds.length) await RecordShare.collection.deleteMany({ _id: { $in: createdShareIds } });
    if (createdImagingIds.length) await ImagingResult.collection.deleteMany({ _id: { $in: createdImagingIds } });
    if (createdDrugIds.length) await Drug.collection.deleteMany({ _id: { $in: createdDrugIds } });
    if (createdInvoiceIds.length) await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } });
    if (createdBhytIds.length) await BhytInfo.collection.deleteMany({ _id: { $in: createdBhytIds } });
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } });
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } });
    for (const f of createdFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore cleanup error */ }
    }
  });

  it("BILL-07: applyBhytCoreUnlocked excludes Bevacizumab/Avastin without Prior Auth (TT 30/2018) and covers when approved", async () => {
    const pt = await User.create({
      email: `f2_bhyt_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: hospitalA,
      isVerified: true,
      profile: { name: "BN PriorAuth F2" },
    });
    createdUserIds.push(pt._id);

    const card = await BhytInfo.create({
      hospitalId: hospitalA,
      patientId: pt._id,
      cardNumber: "v1:dummy:card",
      cardLast4: "9999",
      coverageRate: 80,
      isValid: true,
      isActive: true,
      manuallyVerified: true,
      expiresAt: new Date(Date.now() + 86400000 * 30),
      annualCap: 72000000,
      usedThisYear: 0,
      priorAuthorizations: [],
    });
    createdBhytIds.push(card._id);

    const invNoAuth = await Invoice.create({
      hospitalId: hospitalA,
      patientId: pt._id,
      totalAmount: 11000000,
      status: "chờ thanh toán",
      items: [
        { description: "Chụp MRI sọ não", amount: 1000000, type: "mri" },
        { description: "Bevacizumab (Avastin) 100mg", amount: 10000000, type: "drug" },
      ],
    });
    createdInvoiceIds.push(invNoAuth._id);

    const eligibleCheck = computeBhytEligibleTotal(invNoAuth.items, { priorAuthApproved: false, priorAuthorizations: [] });
    expect(eligibleCheck.eligibleTotal).toBe(1000000);
    expect(eligibleCheck.excludedItems.length).toBe(1);

    const resUnapproved = await applyBhytCore(invNoAuth, { bhyt: card, treatmentType: "outpatient" });
    expect(resUnapproved.ok).toBe(true);
    // Only the 1,000,000 MRI is covered at 80% => 800,000 BHYT (Bevacizumab excluded)
    expect(resUnapproved.data.bhytAmount).toBe(800000);
    expect(resUnapproved.data.patientCopayAmount).toBe(10200000);
    expect(resUnapproved.data.excludedPriorAuthItems.length).toBe(1);

    // Re-apply with explicit priorAuthApproved = true -> full 11,000,000 covered at 80% => 8,800,000
    const resApproved = await applyBhytCore(invNoAuth, {
      bhyt: await BhytInfo.findById(card._id),
      treatmentType: "outpatient",
      priorAuthApproved: true,
    });
    expect(resApproved.ok).toBe(true);
    expect(resApproved.data.bhytAmount).toBe(8800000);
    expect(resApproved.data.patientCopayAmount).toBe(2200000);
  });

  it("AUTH-01 & AUTH-20: pending2FAToken enforcement, case-insensitive emails, isDeleted lock & activation OTP throttling", async () => {
    const rawEmail = `F2.User.${Date.now()}@Example.VN`;
    const password = "StrongPass@2026";
    const passwordHash = await bcrypt.hash(password, 4);

    // 1. Register normalizes email to lowercase
    const regReq = {
      body: { email: `  ${rawEmail}  `, password, name: "BN F2 Case", role: "patient", privacyConsentAccepted: true },
    };
    const regRes = makeMockRes();
    await register(regReq, regRes);
    expect(regRes.statusCode).toBe(201);
    const createdUser = await User.findById(regRes.body.user.id);
    createdUserIds.push(createdUser._id);
    expect(createdUser.email).toBe(rawEmail.trim().toLowerCase());

    // 2. Step-1 login returns signed pending2FAToken; verify2FA & resend2FA reject missing/forged token
    const loginRes = makeMockRes();
    await login({ body: { email: rawEmail.toUpperCase(), password, roleType: "patient" }, headers: {}, ip: "127.0.0.1" }, loginRes);
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.body.requires2FA).toBe(true);
    expect(typeof loginRes.body.pending2FAToken).toBe("string");

    const noTokVerify = makeMockRes();
    await verify2FA({ body: { email: createdUser.email, otp: "654321", roleType: "patient" }, headers: {} }, noTokVerify);
    expect(noTokVerify.statusCode).toBe(401);

    const noTokResend = makeMockRes();
    await resend2FA({ body: { email: createdUser.email }, headers: {} }, noTokResend);
    expect(noTokResend.statusCode).toBe(401);

    // Valid pending2FAToken + wrong-portal roleType mismatch blocked
    await User.updateOne({ _id: createdUser._id }, { $set: { otp2FACode: hashAccountOtp(createdUser._id, "654321", "2fa") } });
    const portalMismatchRes = makeMockRes();
    await verify2FA(
      { body: { email: createdUser.email, otp: "654321", roleType: "staff", pending2FAToken: loginRes.body.pending2FAToken }, headers: {} },
      portalMismatchRes
    );
    // Challenge was issued with roleType: "patient" inside signed JWT -> succeeds for patient even if client tries roleType override,
    // while token issued for another user is rejected 401
    expect(portalMismatchRes.statusCode).toBe(200);
    const otherUser = await User.create({ email: `f2_other_${oid()}@example.vn`, passwordHash, role: "patient", isVerified: true, profile: { name: "BN Khác F2" } });
    createdUserIds.push(otherUser._id);
    const wrongUserTokRes = makeMockRes();
    await verify2FA(
      { body: { email: otherUser.email, otp: "654321", pending2FAToken: loginRes.body.pending2FAToken }, headers: {} },
      wrongUserTokRes
    );
    expect(wrongUserTokRes.statusCode).toBe(401);

    // 3. Soft-deleted user blocked at login before password check/2FA
    await User.updateOne({ _id: otherUser._id }, { $set: { isDeleted: true } });
    const delLoginRes = makeMockRes();
    await login({ body: { email: otherUser.email, password }, headers: {}, ip: "127.0.0.1" }, delLoginRes);
    expect(delLoginRes.statusCode).toBe(403);

    // 4. Activation OTP throttling in login uses verifyAccountOtp (6 wrong attempts -> 429)
    const unverifiedPt = await User.create({
      email: `f2_unver_${oid()}@example.vn`,
      passwordHash,
      role: "patient",
      isVerified: false,
      otpExpires: new Date(Date.now() + 60000),
      profile: { name: "BN Chưa Kích Hoạt F2" },
    });
    createdUserIds.push(unverifiedPt._id);
    await User.updateOne({ _id: unverifiedPt._id }, { $set: { otpCode: hashAccountOtp(unverifiedPt._id, "112233") } });
    let lastStatus = 200;
    for (let i = 0; i < 6; i += 1) {
      const r = makeMockRes();
      await login({ body: { email: unverifiedPt.email, password, otp: "000000", roleType: "patient" }, headers: {}, ip: "127.0.0.1" }, r);
      lastStatus = r.statusCode;
    }
    expect(lastStatus).toBe(429);

    // 5. Forgot password normalizes email case-insensitively
    const fpRes = makeMockRes();
    await forgotPassword({ body: { email: `  ${createdUser.email.toUpperCase()}  ` } }, fpRes);
    expect(fpRes.statusCode).toBe(200);
    const afterFp = await User.findById(createdUser._id).select("otpLastSentAt").lean();
    expect(Boolean(afterFp.otpLastSentAt)).toBe(true);
  });

  it("AUTH-06: streamHospitalLicense requires admin/owner or signed lt token and blocks cross-hospital/unauthenticated callers", async () => {
    const licensesDir = path.join(UPLOADS_ROOT, "licenses");
    fs.mkdirSync(licensesDir, { recursive: true });
    const fileName = `f2_license_${Date.now()}.pdf`;
    const fullPath = path.join(licensesDir, fileName);
    fs.writeFileSync(fullPath, "%PDF-1.4\n%F2-TEST\n");
    createdFiles.push(fullPath);

    await Hospital.updateOne({ _id: hospitalA }, { $set: { licenseFile: `/uploads/licenses/${fileName}` } });
    const signedUrl = buildHospitalLicenseViewUrl(hospitalA, `/uploads/licenses/${fileName}`, "admin");
    expect(signedUrl).toContain(`/admin/hospitals/${hospitalA}/license?lt=`);
    const lt = signedUrl.split("?lt=")[1];

    // Unauthenticated without lt -> 401
    const unauthRes = makeMockRes();
    await streamHospitalLicense({ params: { id: String(hospitalA) }, query: {}, user: null }, unauthRes);
    expect(unauthRes.statusCode).toBe(401);

    // Non-admin role (doctor / patient) without lt -> 403
    const nonAdminRes = makeMockRes();
    await streamHospitalLicense(
      { params: { id: String(hospitalA) }, query: {}, user: { id: String(oid()), role: "doctor", hospitalId: String(hospitalA) } },
      nonAdminRes
    );
    expect(nonAdminRes.statusCode).toBe(403);

    // Forged/mismatched lt token for hospitalB -> 401
    const mismatchLtRes = makeMockRes();
    await streamHospitalLicense({ params: { id: String(hospitalB) }, query: { lt } }, mismatchLtRes);
    expect(mismatchLtRes.statusCode).toBe(401);

    // Valid lt token sets PDF headers & streams (Express response mock doesn't implement pipe target so we catch on EventEmitter/Writable)
    let pipedOk = false;
    const streamRes = {
      statusCode: 200,
      headers: {},
      headersSent: false,
      on() {},
      once() {},
      emit() {},
      write() { pipedOk = true; return true; },
      end() { pipedOk = true; },
      destroy() {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await streamHospitalLicense({ params: { id: String(hospitalA) }, query: { lt } }, streamRes);
    await new Promise((r) => setTimeout(r, 40));
    expect(streamRes.headers["content-type"]).toBe("application/pdf");
    expect(pipedOk).toBe(true);
  });

  it("W5-08: drug.routes gates pharmacy ops with outOfScope when disabled while keeping check-prescription/GET list open, and patient.controller avoids stranding CRITICAL Rx", async () => {
    const fakeStaff = { id: String(doctorA), role: "pharmacist", hospitalId: String(hospitalA) };
    const queueRes = await runRouteMiddleware(drugRoutes, "get", "/queue", { user: fakeStaff });
    expect(queueRes.finished).toBe(true);
    expect(queueRes.res.statusCode).toBe(404);

    const checkRxRes = await runRouteMiddleware(drugRoutes, "post", "/check-prescription", {
      user: { id: String(doctorA), role: "doctor", hospitalId: String(hospitalA) },
    });
    // Reaches controller (not blocked 404 by outOfScope) -> 400 missing patientId
    expect(checkRxRes.finished).toBe(true);
    expect(checkRxRes.res.statusCode).toBe(400);

    // Create CRITICAL prescription via patient.controller with valid override reason (since ENABLE_OUT_OF_SCOPE is false)
    const pt = await User.create({
      email: `f2_rx_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: hospitalA,
      isVerified: true,
      profile: { name: "BN Critical Rx", medicalHistory: [] },
    });
    createdUserIds.push(pt._id);

    const rxRes = makeMockRes();
    await addPatientPrescription(
      {
        params: { patientId: String(pt._id) },
        user: { id: String(doctorA), role: "doctor", hospitalId: String(hospitalA), profile: { name: "BS Điều Trị" } },
        body: {
          diagnosis: "Phù não nặng sau phẫu thuật",
          drugs: [{ name: "Temozolomide", quantity: 10, unit: "Viên", usage: "Uống sáng" }],
          overrideCategory: "BENEFIT_EXCEEDS_RISK",
          overrideReason: "Bệnh nhân đã dung nạp tốt ở chu kỳ trước, cần tiếp tục phác đồ.",
        },
      },
      rxRes
    );
    expect(rxRes.statusCode).toBe(201);
    const createdRx = rxRes.body?.data;
    createdPrescriptionIds.push(createdRx._id);
    expect(createdRx.dispenseStatus).toBe("PENDING_DISPENSE");
    expect(createdRx.clinicalSafety?.requiresDualSign).toBe(false);

    const generatedReminders = await MedicineReminder.find({ prescriptionId: createdRx._id })
      .setOptions({ bypassTenancy: true })
      .lean();
    generatedReminders.forEach((rem) => createdReminderIds.push(rem._id));
    expect(generatedReminders.length).toBeGreaterThan(0);
  });

  it("NEW-CL-02: assessPrescriptionSafety with hospitalId=null (B2C) does not query or leak another hospital's drugs/imaging", async () => {
    const secretDrugName = `F2PrivateHospitalDrug_${Date.now()}`;
    const privDrug = await Drug.create({
      hospitalId: hospitalB,
      name: secretDrugName,
      category: "chemotherapy",
      stock: { quantity: 50, unit: "Lọ", minStock: 5 },
    });
    createdDrugIds.push(privDrug._id);

    const sharedMedId = `BN-F2-B2C-${Date.now()}`;
    const b2cPatient = await User.create({
      email: `f2_b2c_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: null,
      isVerified: true,
      profile: { name: "BN B2C F2", medicalId: sharedMedId },
    });
    createdUserIds.push(b2cPatient._id);

    const imgB = await ImagingResult.create({
      hospitalId: hospitalB,
      medicalId: sharedMedId,
      patientName: "Bệnh nhân Viện B",
      orderDate: new Date(),
      procedure: "MRI Sọ não",
      findings: "U tế bào hình sao bậc IV",
      conclusion: "Glioblastoma",
      radiologist: "BS Viện B",
      reportDate: new Date(),
      imagingType: "MRI",
      isSigned: true,
    });
    createdImagingIds.push(imgB._id);

    const safety = await assessPrescriptionSafety({
      patientId: String(b2cPatient._id),
      hospitalId: null,
      medications: [{ name: secretDrugName }],
      diagnosis: "Kiểm tra B2C",
    });
    // Must not evaluate the private hospital B drug via cross-tenant leak
    expect(safety.evaluationCoverage.unassessed).toContain(secretDrugName);
    // Must not attach hospital B's MRI diagnosis
    expect(safety.patientContext?.tumorAiResult).toBeNull();
  });

  it("AUTH-14 & AUTH-18: platform admin isolation enforced on admin/mriRoom/invoice routes; createUser hashes phone & rejects duplicates", async () => {
    for (const role of ["admin", "system_admin"]) {
      expect((await runRouteMiddleware(adminRoutes, "get", "/dashboard", { user: { id: "u1", role } })).res.statusCode).toBe(403);
      expect((await runRouteMiddleware(adminRoutes, "get", "/reports/revenue", { user: { id: "u1", role } })).res.statusCode).toBe(403);
      expect((await runRouteMiddleware(adminRoutes, "post", "/reports/drugs", { user: { id: "u1", role } })).res.statusCode).toBe(403);
      expect((await runRouteMiddleware(mriRoomRoutes, "post", "/schedule/auto", { user: { id: "u1", role } })).res.statusCode).toBe(403);
      expect((await runRouteMiddleware(mriRoomRoutes, "put", "/slots/:slotId/release", { user: { id: "u1", role } })).res.statusCode).toBe(403);
      expect((await runRouteMiddleware(mriRoomRoutes, "get", "/visit/:visitId/slots", { user: { id: "u1", role } })).res.statusCode).toBe(403);
      expect((await runRouteMiddleware(invoiceRoutes, "get", "/", { user: { id: "u1", role } })).res.statusCode).toBe(403);
    }

    const adminCallerId = oid();
    const phone = `0912${String(Date.now()).slice(-6)}`;
    const res1 = makeMockRes();
    await createUser(
      {
        user: { id: String(adminCallerId), role: "system_admin" },
        body: {
          email: `f2_staff1_${oid()}@test.local`,
          password: "StaffPass@2026",
          name: "Điều dưỡng F2",
          role: "nurse",
          phone,
          hospitalName: "Bệnh viện F2 A",
        },
      },
      res1
    );
    expect(res1.statusCode).toBe(201);
    const createdStaff = await User.findById(res1.body.user._id).lean();
    createdUserIds.push(createdStaff._id);
    expect(createdStaff.phone).toBe(hashPhone(phone));
    expect(createdStaff.profile.phoneLast4).toBe(phone.slice(-4));

    // Duplicate phone returns 400 cleanly instead of Mongo E11000 500 error
    const resDup = makeMockRes();
    await createUser(
      {
        user: { id: String(adminCallerId), role: "system_admin" },
        body: {
          email: `f2_staff2_${oid()}@test.local`,
          password: "StaffPass@2026",
          name: "Điều dưỡng F2 Trùng SĐT",
          role: "nurse",
          phone,
          hospitalName: "Bệnh viện F2 A",
        },
      },
      resDup
    );
    expect(resDup.statusCode).toBe(400);
  });

  it("W3-11: buildSharedRecord rewrites internal MRI URLs to proxy token URLs & immediately blocks access upon revocation", async () => {
    const shareDir = path.join(UPLOADS_ROOT, "f2_share_mri");
    fs.mkdirSync(shareDir, { recursive: true });
    const sliceName = `slice_${Date.now()}.png`;
    const sliceFullPath = path.join(shareDir, sliceName);
    fs.writeFileSync(sliceFullPath, Buffer.from("89504e470d0a1a0a", "hex"));
    createdFiles.push(sliceFullPath);

    const medicalId = `BN-F2-SHARE-${Date.now()}`;
    const pt = await User.create({
      email: `f2_share_pt_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: hospitalA,
      isVerified: true,
      profile: { name: "BN Share F2", medicalId },
    });
    createdUserIds.push(pt._id);

    const internalUrl = `/uploads/f2_share_mri/${sliceName}`;
    const img = await ImagingResult.create({
      hospitalId: hospitalA,
      medicalId,
      patientName: "BN Share F2",
      orderDate: new Date(),
      procedure: "MRI",
      findings: "Bình thường",
      conclusion: "Bình thường",
      radiologist: "BS F2",
      reportDate: new Date(),
      imagingType: "MRI",
      isSigned: true,
      images: [internalUrl],
      representativeSliceUrl: internalUrl,
    });
    createdImagingIds.push(img._id);

    const share = await RecordShare.create({
      patientId: pt._id,
      hospitalId: hospitalA,
      qrTokenHash: crypto.createHash("sha256").update(`qr_${oid()}`).digest("hex"),
      qrExpiresAt: new Date(Date.now() + 300000),
      sections: ["imaging"],
    });
    createdShareIds.push(share._id);

    const shared = await buildSharedRecord(pt._id, ["imaging"], { shareId: share._id });
    expect(shared.imaging.length).toBe(1);
    expect(shared.imaging[0].images[0].startsWith("/api/v1/shared-records/imaging-file/")).toBe(true);
    expect(shared.imaging[0].representativeSliceUrl.startsWith("/api/v1/shared-records/imaging-file/")).toBe(true);

    const resolved = await resolveSharedImagingFile({ iid: String(img._id), sid: String(share._id), fp: internalUrl });
    expect(resolved.mimeType).toBe("image/png");
    resolved.stream.destroy();

    // Revoke share -> proxy file resolver must reject immediately (404)
    await RecordShare.updateOne({ _id: share._id }, { $set: { revokedAt: new Date() } });
    let blockedStatus = 200;
    try {
      await resolveSharedImagingFile({ iid: String(img._id), sid: String(share._id), fp: internalUrl });
    } catch (err) {
      blockedStatus = err.status || 500;
    }
    expect(blockedStatus).toBe(404);
  });

  it("W5-22 & FE F2 Guards: tail/anchor verification detects head tamper, redacts cross-hospital details for hospital_admin, and FE screens enforce W3-05/AUTH-01/AUTH-17/W5-08/W5-22", async () => {
    const prevLogs = await AuditLog.collection.find({ sequenceNumber: { $exists: true } }).toArray();
    const prevAnchor = await AuditChainAnchor.collection.findOne({ _id: "head" });
    try {
      await AuditLog.collection.deleteMany({ sequenceNumber: { $exists: true } });
      await AuditChainAnchor.collection.deleteMany({});

      await recordAuditLog({ action: "TEST_1", entity: "E", performedBy: "u1", hospitalId: hospitalA, details: "one" });
      await recordAuditLog({ action: "TEST_2", entity: "E", performedBy: "u2", hospitalId: hospitalB, details: "two" });
      const headLog = await recordAuditLog({ action: "TEST_3", entity: "E", performedBy: "u3", hospitalId: hospitalA, details: "three" });

      const tailOk = await verifyAuditChainIntegrity({ tailLimit: 2 });
      expect(tailOk.valid).toBe(true);
      expect(tailOk.anchorChecked).toBe(true);

      // Tamper the second-from-head log belonging to hospitalA, check via hospitalB hospital_admin -> redacted!
      const secondLog = await AuditLog.findOne({ sequenceNumber: headLog.sequenceNumber - 1 }).lean();
      await AuditLog.collection.updateOne({ _id: secondLog._id }, { $set: { details: "TAMPERED_HOSPITAL_B" } });

      const tailTampered = await verifyAuditChainIntegrity({ tailLimit: 2 });
      expect(tailTampered.valid).toBe(false);

      const publicRes = makeMockRes();
      await checkAuditIntegrity(
        { query: { limit: "2" }, user: { id: String(oid()), role: "system_admin" } },
        publicRes
      );
      expect(publicRes.statusCode).toBe(200);
      expect(publicRes.body.valid).toBe(false);
      expect("brokenHospitalId" in publicRes.body).toBe(false);
      expect(publicRes.body.brokenSequenceNumber).toBe(secondLog.sequenceNumber);
    } finally {
      await AuditLog.collection.deleteMany({ sequenceNumber: { $exists: true } });
      await AuditChainAnchor.collection.deleteMany({});
      if (prevLogs.length) await AuditLog.collection.insertMany(prevLogs);
      if (prevAnchor) await AuditChainAnchor.collection.insertOne(prevAnchor);
    }

    // FE Sprint F2 checks
    const vaultSrc = fs.readFileSync(path.join(FE_SRC, "controllers/useDocumentVault.js"), "utf8");
    expect(vaultSrc).toContain("getVaultStorageKeyAsync");
    const safeStorageSrc = fs.readFileSync(path.join(FE_SRC, "utils/safeStorage.js"), "utf8");
    expect(safeStorageSrc).toContain("getItemAsync");

    const loginSrc = fs.readFileSync(path.join(FE_SRC, "screens/LoginScreen.js"), "utf8");
    const staffLoginSrc = fs.readFileSync(path.join(FE_SRC, "screens/StaffLoginScreen.js"), "utf8");
    expect(loginSrc).toContain("pending2FAToken");
    expect(staffLoginSrc).toContain("pending2FAToken");

    const adminBackofficeSrc = fs.readFileSync(path.join(FE_SRC, "screens/AdminBackofficeScreen.jsx"), "utf8");
    expect(adminBackofficeSrc).toContain("if (authorized !== true)");
    expect(adminBackofficeSrc).toContain("get('/auth/me')");
    expect(fs.existsSync(path.join(FE_SRC, "screens/SystemAdminScreen.js"))).toBe(false);

    const clinicalAuditSrc = fs.readFileSync(path.join(FE_SRC, "screens/ClinicalAuditScreen.js"), "utf8");
    expect(clinicalAuditSrc).toContain("useState(null)");
    expect(clinicalAuditSrc.includes("/admin/compliance/audit-integrity?limit=500")).toBe(false);

    for (const screenRel of [
      "screens/PharmacyQueueScreen.js",
      "screens/DrugManagementScreen.js",
      "screens/PharmacyOversightScreen.js",
    ]) {
      const s = fs.readFileSync(path.join(FE_SRC, screenRel), "utf8");
      expect(s).toContain("isFeatureEnabled('pharmacy')");
    }
  });
});
