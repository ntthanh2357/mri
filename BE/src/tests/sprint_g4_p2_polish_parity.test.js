import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { TransferForm } from "../models/transferForm.model.js";
import { DischargePaper } from "../models/dischargePaper.model.js";
import { Prescription } from "../modules/pharmacy/models/prescription.model.js";
import { Task } from "../models/task.model.js";
import { createPrivacyConsent } from "../modules/emr/emr.controller.js";
import { getVisitById } from "../controllers/visit.controller.js";
import { getTransfers, getTransferById } from "../controllers/transfer.controller.js";
import { addPatientDischargePaper, getPatientLabOrders } from "../controllers/patient.controller.js";
import { verifyPrescription, dispensePrescription } from "../modules/pharmacy/drug.controller.js";
import { updateTaskStatus } from "../controllers/task.controller.js";
import { createDataset } from "../services/dataset.service.js";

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
const readBe = (rel) => fs.readFileSync(path.join(BE_SRC, rel), "utf8").replace(/\r\n/g, "\n");

describe("Sprint G4 — Đợt G4 P2 Polish & FE/BE Parity (All 31 Remaining P2s)", () => {
  const hospitalAId = oid();
  const doctorId = oid();
  const receptionistId = oid();
  const pharmacistId = oid();
  const hospAdminId = oid();
  const patientId = oid();
  const b2cPatientId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdTransferIds = [];
  const createdDischargeIds = [];
  const createdPrescriptionIds = [];
  const createdTaskIds = [];
  const createdConsentIds = [];
  const createdDatasetIds = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    const suffix = String(oid()).slice(-6);
    await Hospital.collection.insertOne({
      _id: hospitalAId,
      name: `BV G4 Test ${suffix}`,
      code: `G4-${suffix.toUpperCase()}`,
      status: "active",
      isActive: true,
      subscriptionStatus: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdHospitalIds.push(hospitalAId);

    await User.collection.insertMany([
      {
        _id: doctorId,
        hospitalId: hospitalAId,
        email: `doc-g4-${suffix}@test.local`,
        password: "hashed-password",
        role: "doctor",
        isActive: true,
        profile: { name: "BS G4" },
      },
      {
        _id: receptionistId,
        hospitalId: hospitalAId,
        email: `rec-g4-${suffix}@test.local`,
        password: "hashed-password",
        role: "receptionist",
        isActive: true,
        profile: { name: "LT G4" },
      },
      {
        _id: pharmacistId,
        hospitalId: hospitalAId,
        email: `pha-g4-${suffix}@test.local`,
        password: "hashed-password",
        role: "pharmacist",
        isActive: true,
        profile: { name: "DS G4" },
      },
      {
        _id: hospAdminId,
        hospitalId: hospitalAId,
        email: `hadm-g4-${suffix}@test.local`,
        password: "hashed-password",
        role: "hospital_admin",
        isActive: true,
        profile: { name: "GĐ BV G4" },
      },
      {
        _id: patientId,
        hospitalId: hospitalAId,
        email: `${suffix}@neuroscan.local`,
        password: "hashed-password",
        role: "patient",
        isActive: true,
        profile: {
          name: "BN G4",
          gender: "Nữ",
          notificationEmail: `notify-g4-${suffix}@example.com`,
          email: `alt-g4-${suffix}@example.com`,
        },
      },
      {
        _id: b2cPatientId,
        email: `b2c-g4-${suffix}@example.com`,
        password: "hashed-password",
        role: "patient",
        isActive: true,
        profile: { name: "BN B2C G4" },
      },
    ]);
    createdUserIds.push(doctorId, receptionistId, pharmacistId, hospAdminId, patientId, b2cPatientId);
  });

  afterAll(async () => {
    const DataPrivacyConsent = mongoose.models.DataPrivacyConsent;
    const Dataset = mongoose.models.Dataset;

    if (createdConsentIds.length && DataPrivacyConsent) {
      await DataPrivacyConsent.deleteMany({ _id: { $in: createdConsentIds } }).catch(() => {});
    }
    if (createdDatasetIds.length && Dataset) {
      await Dataset.deleteMany({ _id: { $in: createdDatasetIds } }).catch(() => {});
    }
    if (createdTaskIds.length) {
      await Task.collection.deleteMany({ _id: { $in: createdTaskIds } }).catch(() => {});
    }
    if (createdPrescriptionIds.length) {
      await Prescription.collection.deleteMany({ _id: { $in: createdPrescriptionIds } }).catch(() => {});
    }
    if (createdDischargeIds.length) {
      await DischargePaper.collection.deleteMany({ _id: { $in: createdDischargeIds } }).catch(() => {});
    }
    if (createdTransferIds.length) {
      await TransferForm.collection.deleteMany({ _id: { $in: createdTransferIds } }).catch(() => {});
    }
    if (createdInvoiceIds.length) {
      await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } }).catch(() => {});
    }
    if (createdVisitIds.length) {
      await Visit.collection.deleteMany({ _id: { $in: createdVisitIds } }).catch(() => {});
    }
    if (createdUserIds.length) {
      await User.collection.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {});
    }
    if (createdHospitalIds.length) {
      await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } }).catch(() => {});
    }
  });

  it("R3-PAT-13: createPrivacyConsent falls back to primary hospital in Single-Hospital mode and rejects invalid/unknown hospitalId", async () => {
    const user = { id: String(b2cPatientId), role: "patient" };

    // Single-Hospital v3.5: bệnh nhân chưa có lượt khám vẫn lập được cam kết (tự gắn bệnh viện chính duy nhất)
    const fallbackRes = makeMockRes();
    await createPrivacyConsent(
      { user, body: { consentType: "RESEARCH_DATASET", granted: true, signerName: "BN B2C G4" } },
      fallbackRes
    );
    expect(fallbackRes.statusCode).toBe(201);
    const fallbackId = fallbackRes.body?.data?._id || fallbackRes.body?.consent?._id;
    if (fallbackId) createdConsentIds.push(fallbackId);

    const invalidRes = makeMockRes();
    await createPrivacyConsent(
      { user, body: { consentType: "RESEARCH_DATASET", granted: true, signerName: "BN B2C G4", hospitalId: "invalid-oid" } },
      invalidRes
    );
    expect(invalidRes.statusCode).toBe(400);

    const unknownRes = makeMockRes();
    await createPrivacyConsent(
      { user, body: { consentType: "RESEARCH_DATASET", granted: true, signerName: "BN B2C G4", hospitalId: String(oid()) } },
      unknownRes
    );
    expect(unknownRes.statusCode).toBe(400);

    const okRes = makeMockRes();
    await createPrivacyConsent(
      { user, body: { consentType: "RESEARCH_DATASET", granted: true, signerName: "BN B2C G4", hospitalId: String(hospitalAId) } },
      okRes
    );
    expect(okRes.statusCode).toBe(201);
    const savedId = okRes.body?.data?._id || okRes.body?.consent?._id;
    if (savedId) createdConsentIds.push(savedId);
  });

  it("F2-15: getVisitById includes partially-paid invoice ('thanh toán một phần') with paidAmount", async () => {
    const visit = await Visit.create({
      hospitalId: hospitalAId,
      patientId,
      doctorId,
      status: "đang khám",
      reason: "Khám G4 partial invoice",
    });
    createdVisitIds.push(visit._id);

    const invoice = await Invoice.create({
      hospitalId: hospitalAId,
      patientId,
      visitId: visit._id,
      totalAmount: 1_000_000,
      paidAmount: 400_000,
      status: "thanh toán một phần",
      items: [{ description: "Chụp MRI sọ não", amount: 1_000_000, type: "mri" }],
    });
    createdInvoiceIds.push(invoice._id);

    const res = makeMockRes();
    await runInTenant(hospitalAId, () =>
      getVisitById(
        {
          params: { id: String(visit._id) },
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalAId) },
        },
        res
      )
    );
    expect(res.statusCode).toBe(200);
    expect(res.body?.invoice?.status).toBe("thanh toán một phần");
    expect(res.body?.invoice?.paidAmount).toBe(400_000);
  });

  it("F3-22: getTransfers and getTransferById populate patient_id.profile.notificationEmail & profile.email", async () => {
    const tf = await TransferForm.create({
      hospitalId: hospitalAId,
      patient_id: patientId,
      doctor_name: "BS G4",
      transferNo: `TF-G4-${String(oid()).slice(-5)}`,
      status: "draft",
    });
    createdTransferIds.push(tf._id);

    const listRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      getTransfers(
        { user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalAId) }, query: {} },
        listRes
      )
    );
    expect(listRes.statusCode).toBe(200);
    const row = (listRes.body?.data || []).find((x) => String(x._id) === String(tf._id));
    expect(Boolean(row)).toBe(true);
    expect(/^notify-g4-/.test(row.patient_id?.profile?.notificationEmail || "")).toBe(true);
    expect(/^alt-g4-/.test(row.patient_id?.profile?.email || "")).toBe(true);

    const detailRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      getTransferById(
        {
          params: { id: String(tf._id) },
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalAId) },
        },
        detailRes
      )
    );
    expect(detailRes.statusCode).toBe(200);
    expect(/^notify-g4-/.test(detailRes.body?.data?.patient_id?.profile?.notificationEmail || "")).toBe(true);
  });

  it("F3-23: DischargePaper & addPatientDischargePaper default dateIn/dateOut to null rather than Date.now", async () => {
    const directDoc = await DischargePaper.create({
      hospitalId: hospitalAId,
      patient_id: patientId,
      doctor_name: "BS G4",
      diagnosis: "Theo dõi sau chụp MRI",
    });
    createdDischargeIds.push(directDoc._id);
    expect(directDoc.dateIn).toBe(null);
    expect(directDoc.dateOut).toBe(null);

    const apiRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      addPatientDischargePaper(
        {
          params: { patientId: String(patientId) },
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalAId), profile: { name: "BS G4" } },
          body: { diagnosis: "Xuất viện kiểm tra G4", treatment: "Theo dõi nội khoa" },
        },
        apiRes
      )
    );
    expect(apiRes.statusCode).toBe(201);
    const saved = apiRes.body?.paper || apiRes.body?.data || apiRes.body;
    if (saved?._id) createdDischargeIds.push(saved._id);
    expect(saved?.dateIn ?? null).toBe(null);
    expect(saved?.dateOut ?? null).toBe(null);
  });

  it("F4-03: verifyPrescription & dispensePrescription reject CANCELLED / REJECTED_BY_PHARMACY prescriptions", async () => {
    const rxCancelled = await Prescription.create({
      hospitalId: hospitalAId,
      patient_id: patientId,
      doctorId,
      doctor_name: "BS G4",
      diagnosis: "Hủy đơn G4",
      dispenseStatus: "CANCELLED",
      drugs: [{ name: "Paracetamol 500mg", quantity: 10, unit: "Viên" }],
    });
    const rxRejected = await Prescription.create({
      hospitalId: hospitalAId,
      patient_id: patientId,
      doctorId,
      doctor_name: "BS G4",
      diagnosis: "Từ chối đơn G4",
      dispenseStatus: "REJECTED_BY_PHARMACY",
      drugs: [{ name: "Paracetamol 500mg", quantity: 5, unit: "Viên" }],
    });
    createdPrescriptionIds.push(rxCancelled._id, rxRejected._id);

    const pharmaUser = {
      id: String(pharmacistId),
      role: "pharmacist",
      hospitalId: String(hospitalAId),
      profile: { name: "DS G4" },
    };

    const verifyCancelledRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      verifyPrescription(
        { params: { id: String(rxCancelled._id) }, user: pharmaUser, body: { action: "APPROVE" } },
        verifyCancelledRes
      )
    );
    expect(verifyCancelledRes.statusCode).toBe(400);

    const verifyRejectedRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      verifyPrescription(
        { params: { id: String(rxRejected._id) }, user: pharmaUser, body: { action: "APPROVE" } },
        verifyRejectedRes
      )
    );
    expect(verifyRejectedRes.statusCode).toBe(400);

    const dispenseCancelledRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      dispensePrescription(
        { params: { id: String(rxCancelled._id) }, user: pharmaUser, body: {} },
        dispenseCancelledRes
      )
    );
    expect(dispenseCancelledRes.statusCode).toBe(400);
  });

  it("F4-04: updateTaskStatus with status 'skipped' activates the next workflow step", async () => {
    const visit = await Visit.create({
      hospitalId: hospitalAId,
      patientId,
      doctorId,
      status: "đang chờ",
      reason: "Test skip task G4",
    });
    createdVisitIds.push(visit._id);

    const step1 = await Task.create({
      hospitalId: hospitalAId,
      visitId: visit._id,
      patientId,
      stepNumber: 1,
      title: "Tiếp nhận bệnh nhân",
      roleRequired: "receptionist",
      status: "in_progress",
      startedAt: new Date(),
    });
    const step2 = await Task.create({
      hospitalId: hospitalAId,
      visitId: visit._id,
      patientId,
      stepNumber: 2,
      title: "Khám lâm sàng ban đầu",
      roleRequired: "doctor",
      status: "pending",
    });
    createdTaskIds.push(step1._id, step2._id);

    const res = makeMockRes();
    await runInTenant(hospitalAId, () =>
      updateTaskStatus(
        {
          params: { id: String(step1._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalAId) },
          body: { status: "skipped", notes: "Chuyển thẳng bước khám" },
        },
        res
      )
    );
    expect(res.statusCode).toBe(200);

    const updatedStep1 = await Task.findById(step1._id).setOptions({ bypassTenancy: true }).lean();
    const updatedStep2 = await Task.findById(step2._id).setOptions({ bypassTenancy: true }).lean();
    expect(updatedStep1.status).toBe("skipped");
    expect(updatedStep1.completedAt).toBe(null);
    expect(updatedStep2.status).toBe("in_progress");
    expect(Boolean(updatedStep2.startedAt)).toBe(true);
  });

  it("F4-08: getPatientLabOrders attaches barcode and patient_gender to synthetic manual_doc lab rows", async () => {
    const visit = await Visit.create({
      hospitalId: hospitalAId,
      patientId,
      doctorId,
      status: "đang khám",
      documents: [
        {
          docKey: "xet_nghiem_mau",
          groupKey: "lab",
          label: "Xét nghiệm máu ngoại viện",
          storageType: "manual",
          manualData: { hemoglobin: "135", bachCau: "7.2" },
        },
      ],
    });
    createdVisitIds.push(visit._id);

    const res = makeMockRes();
    await runInTenant(hospitalAId, () =>
      getPatientLabOrders(
        {
          params: { patientId: String(patientId) },
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalAId) },
        },
        res
      )
    );
    expect(res.statusCode).toBe(200);
    const manualRows = (res.body?.data || []).filter((item) => item.source === "manual_doc");
    expect(manualRows.length).toBeGreaterThan(0);
    expect(typeof manualRows[0].barcode).toBe("string");
    expect(manualRows[0].barcode.length).toBeGreaterThan(0);
    expect(manualRows[0].patient_gender).toBe("Nữ");
  });

  it("F5-14: createDataset persists isPublic: false when given and defaults isPublic: true", async () => {
    const privDoc = await createDataset(
      { name: "G4 Private Dataset", description: "Internal only", isPublic: false },
      hospAdminId
    );
    const pubDoc = await createDataset(
      { name: "G4 Public Dataset", description: "Shared default" },
      hospAdminId
    );
    createdDatasetIds.push(privDoc._id, pubDoc._id);

    expect(privDoc.isPublic).toBe(false);
    expect(pubDoc.isPublic).toBe(true);
  });

  it("All 31 Đợt G4 P2 FE/BE polish fixes maintain contract parity", () => {
    // Cluster A: Patient Portal, Landing & Documents
    const vault = readFe("screens/RecordVaultScreen.js");
    expect(vault).toContain("openPdfUri");
    expect(vault.includes("expo-sharing")).toBe(false);

    const landing = readFe("components/landing/LandingSections.js");
    expect(landing).toContain("activeService");
    expect(landing).toContain("showFaq");
    expect(landing.includes("24/7")).toBe(false);
    expect(landing.includes("1800 1234")).toBe(false);
    expect(landing.includes("Chat trực tiếp")).toBe(false);

    const tumor = readFe("screens/TumorProgressScreen.js");
    expect(tumor).toContain("onBack=");

    const patientHomeHook = readFe("controllers/usePatientHome.js");
    expect(patientHomeHook).toContain("skipReminder");
    const patientHome = readFe("components/patient/PatientHome.js");
    expect(patientHome).toContain("Bỏ qua");
    expect(patientHome).toContain("Đặt lịch tái khám");
    expect(patientHome).toContain("book-followup");
    expect(patientHome).toContain("representativeSliceUrl");
    expect(patientHome).toContain("assetUrl");

    const layout = readFe("components/ResponsiveLayout.js");
    expect(layout).toContain("result_ready");
    expect(layout).toContain("ai_ready");
    expect(layout).toContain("activeAnnouncement");

    const consents = readFe("screens/PrivacyConsentsScreen.js");
    expect(consents).toContain("hospitalId");
    expect(consents).toContain("ChoiceChips");

    const docIcon = readFe("components/DocTypeIcon.js");
    for (const k of ["mau_kham_benh", "phieu_thu_vien_phi", "phieu_chi_dinh", "xet_nghiem_mau", "cam_ket_phau_thuat"]) {
      expect(docIcon).toContain(k);
    }
    const docDetail = readFe("screens/DocumentDetailScreen.js");
    expect(docDetail).toContain("type={docType}");
    expect(docDetail).toContain("type={doc?.docKey}");

    expect(readFe("screens/ImagingHistoryScreen.js")).toContain("assetUrl");
    expect(readFe("components/patient/AiFilmPicker.js")).toContain("assetUrl");

    // Cluster B: Reception, Billing & Finance
    expect(readFe("screens/NurseReceptionScreen.js")).toContain("silent === true");
    expect(readFe("components/reception/ReceptionQueueBoard.js")).toContain("silent === true");
    expect(readFe("components/reception/ReceptionistHome.js")).toContain("thanh toán một phần");
    expect(readFe("screens/FinancialsScreen.js")).toContain("bhytMonth");
    expect(readFe("screens/FinancialsScreen.js")).toContain("bhytYear");
    expect(readFe("screens/MyInvoicesScreen.js")).toContain("showBhyt");
    expect(readFe("screens/ClinicDashboardScreen.js").includes("handleOpenStaffModal")).toBe(false);
    expect(readFe("components/staff/NurseHome.js")).toContain("isFeatureEnabled('beds')");
    expect(readFe("screens/NurseReceptionScreen.js")).toContain("payingInvoiceId === inv._id");
    expect(readFe("screens/FinanceApprovalsScreen.js")).toContain("Duyệt hoàn tiền");
    const nursePt = readFe("screens/NursePatientDetailScreen.js");
    expect(nursePt).toContain("Nhịp thở (lần/phút) *");
    expect(nursePt.includes("Chuyên Khoa U Não Đà Nẵng")).toBe(false);

    // Cluster C: Clinical, EMR, Imaging & Beds
    const beds = readFe("components/HospitalBedManagementView.jsx");
    expect(beds).toContain("canCreateBed");
    expect(beds).toContain("canReserveBed");
    expect(readFe("api/client.js")).toContain("err.data = data");

    const emr = readFe("screens/EMRDashboardScreen.jsx");
    expect(emr).toContain("requiresOverride");
    expect(emr).toContain("EMR_OVERRIDE_CATEGORIES");
    expect(emr).toContain("selectedRecord");

    const imgRes = readFe("screens/ImagingResultScreen.js");
    expect(imgRes).toContain("Phân loại đáp ứng RANO:");
    expect(imgRes.includes("Hòa Xuân")).toBe(false);

    expect(readFe("components/InterHospitalTransferView.jsx")).toContain("resolveTransferEmail");
    const disTab = readFe("components/patientDetail/DischargeTransferTab.jsx");
    expect(disTab).toContain("resolvePatientRealEmail");
    expect(disTab).toContain("dateTimeOrBlank");

    // Cluster D: Pharmacy, Scheduling, Tasks & Lab
    const rxTab = readFe("components/patientDetail/PrescriptionTab.jsx");
    expect(rxTab).toContain("PATIENT_INFORMED_CONSENT");
    expect(rxTab).toContain("OTHER");

    const drugMgmt = readFe("screens/DrugManagementScreen.js");
    expect(drugMgmt).toContain("canManageStock");
    expect(drugMgmt).toContain("parseOptionalDateIso");
    expect(drugMgmt).toContain("CATEGORY_LABELS");

    const sched = readFe("screens/StaffSchedulingScreen.js");
    expect(sched).toContain("parseStrictYmd");
    expect(sched).toContain("selectedDateText");

    const labTab = readFe("components/patientDetail/LabOrdersTab.jsx");
    expect(labTab).toContain("padStart(2, '0')");
    expect(labTab).toContain("order.barcode || '—'");
    expect(labTab).toContain("selectedOrder.patient_gender || patient?.profile?.gender || '—'");

    // Cluster E: Auth, Admin & Onboarding
    const onboard = readFe("screens/HospitalOnboardingScreen.js");
    expect(onboard).toContain("licenseViewUrl");
    expect(onboard).toContain("Xem giấy phép");

    const dsWeb = readFe("components/AdminDatasetsView.jsx");
    expect(dsWeb).toContain("createLoading");
    expect(dsWeb).toContain("isPublic");
    const dsNat = readFe("components/AdminDatasetsView.native.jsx");
    expect(dsNat).toContain("Dataset công khai");
    expect(dsNat).toContain("isPublic");

    expect(readFe("screens/AdminBackofficeScreen.jsx")).toContain("roleFilter");
    expect(readFe("screens/AdminBackofficeScreen.native.jsx")).toContain("roleFilter");
    expect(readFe("components/AdminMetricsView.jsx")).toContain("roleFilter");
    expect(readFe("components/AdminMetricsView.native.jsx")).toContain("roleFilter");
    expect(readFe("components/AdminUsersView.jsx")).toContain("roleFilter");
    expect(readFe("components/AdminUsersView.native.jsx")).toContain("roleFilter");

    const welcome = readFe("screens/WelcomeScreen.js");
    expect(welcome).toContain("remembered_login_email");
    expect(welcome).toContain("setTwoFactorError('')");

    const login = readFe("screens/LoginScreen.js");
    expect(login).toContain("remembered_login_email");
    expect(login).toContain("ForgotPasswordModal");
    expect(login).toContain("loginRole === 'patient'");
    expect(login.includes("handleRequestOtp")).toBe(false);
    expect(login).toContain("setTwoFactorError('')");

    const register = readFe("screens/RegisterScreen.js");
    expect(register.includes("const [role, setRole]")).toBe(false);
    expect(readBe("models/dataset.model.js")).toContain("isPublic");
  });
});

