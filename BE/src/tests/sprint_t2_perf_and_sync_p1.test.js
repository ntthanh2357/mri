import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { Hospital } from "../modules/hospital/models/hospital.model.js";
import { User } from "../modules/auth/models/user.model.js";
import { AuditLog } from "../models/auditLog.model.js";
import { AuditChainAnchor } from "../models/auditChainAnchor.model.js";
import { VitalSign } from "../modules/emr/models/vitalSign.model.js";
import { LabOrder } from "../modules/laboratory/models/labOrder.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";
import { CareSheet } from "../modules/emr/models/careSheet.model.js";
import { ConsentForm } from "../modules/emr/models/consentForm.model.js";
import { Consultation } from "../modules/emr/models/consultation.model.js";
import { EMRVersion } from "../modules/emr/models/emrVersion.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { Visit } from "../models/visit.model.js";
import { Prescription } from "../modules/pharmacy/models/prescription.model.js";
import { HospitalBed } from "../modules/hospital/models/hospitalBed.model.js";
import { Task } from "../models/task.model.js";
import { QueueTicket } from "../models/queueTicket.model.js";
import { PeerReview } from "../models/peerReview.model.js";
import { AiJob } from "../modules/imaging/models/aiJob.model.js";
import { StoredMedicalFile } from "../models/storedMedicalFile.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { MriRoom } from "../modules/hospital/models/mriRoom.model.js";
import { MriSlot } from "../modules/hospital/models/mriSlot.model.js";
import { Drug } from "../modules/pharmacy/models/drug.model.js";
import { Assignment } from "../models/assignment.model.js";
import { Notification } from "../models/notification.model.js";
import { Announcement } from "../models/announcement.model.js";

import { getAllImagingResults, getPatientRanoTimeline } from "../modules/imaging/imaging.controller.js";
import { getMyQueue } from "../controllers/visit.controller.js";
import { getDrugs } from "../modules/pharmacy/drug.controller.js";
import { getRecords } from "../modules/emr/emr.controller.js";
import {
  getRevenueReport,
  getAiPerformanceReport,
  getClinicalAnalyticsDashboard,
} from "../controllers/report.controller.js";
import { listVisits } from "../services/patientRecord.service.js";
import { updateRoom } from "../modules/hospital/mriRoom.controller.js";
import { createTasksForVisit } from "../controllers/task.controller.js";
import { getCaseloadDashboard } from "../controllers/assignment.controller.js";
import {
  getDashboardStats,
  getSlaStatus,
  createAnnouncement,
} from "../modules/hospital/admin.controller.js";
import { getSystemStats } from "../services/user.service.js";
import { canPatientAccessImaging, resolvePatientAccessScope } from "../utils/patientScope.util.js";
import { recordAuditLog, verifyAuditChainIntegrity } from "../services/auditLog.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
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

const hasIndexPrefix = (schema, expectedKeys) => {
  const indexes = schema.indexes();
  return indexes.some(([spec]) => {
    const keys = Object.keys(spec);
    if (keys.length < expectedKeys.length) return false;
    return expectedKeys.every((k, idx) => keys[idx] === k);
  });
};

describe("Sprint T2 — FE Network/Sync & BE Perf/Indexes/N+1 P1 Regression Suite", () => {
  const hospitalAId = oid();
  const hospitalBId = oid();
  const doctor1Id = oid();
  const doctor2Id = oid();
  const nurseId = oid();
  const techId = oid();
  const adminId = oid();
  const patAId = oid();
  const patB2cId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdImagingIds = [];
  const createdAiJobIds = [];
  const createdDrugIds = [];
  const createdEmrIds = [];
  const createdConsentIds = [];
  const createdMriRoomIds = [];
  const createdMriSlotIds = [];
  const createdTaskIds = [];
  const createdAssignmentIds = [];
  const createdAnnouncementIds = [];
  const createdNotificationIds = [];

  const suffix = String(oid()).slice(-6);

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    await Hospital.collection.insertMany([
      {
        _id: hospitalAId,
        name: `BV T2 A ${suffix}`,
        code: `T2A-${suffix.toUpperCase()}`,
        status: "active",
        isActive: true,
        subscriptionStatus: "active",
        licenseFile: "https://example.com/gpkd-t2a.pdf",
        pricing: { examFee: 200000, mriFee: 1500000, aiFee: 200000 },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: hospitalBId,
        name: `BV T2 B ${suffix}`,
        code: `T2B-${suffix.toUpperCase()}`,
        status: "inactive",
        isActive: false,
        subscriptionStatus: "suspended",
        licenseFile: "https://example.com/gpkd-t2b.pdf",
        pricing: { examFee: 250000, mriFee: 1600000, aiFee: 200000 },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    createdHospitalIds.push(hospitalAId, hospitalBId);

    await User.collection.insertMany([
      { _id: doctor1Id, hospitalId: hospitalAId, email: `doc1-t2-${suffix}@test.local`, passwordHash: "h", role: "doctor", isLocked: false, isDeleted: false, profile: { name: "BS1 T2", specialty: "neurosurgeon", maxCaseload: 10 } },
      { _id: doctor2Id, hospitalId: hospitalAId, email: `doc2-t2-${suffix}@test.local`, passwordHash: "h", role: "radiologist", isLocked: false, isDeleted: false, profile: { name: "BS2 T2", specialty: "neuroradiologist", maxCaseload: 8 } },
      { _id: nurseId, hospitalId: hospitalAId, email: `nur-t2-${suffix}@test.local`, passwordHash: "h", role: "nurse", isLocked: false, isDeleted: false, profile: { name: "DD T2" } },
      { _id: techId, hospitalId: hospitalAId, email: `tech-t2-${suffix}@test.local`, passwordHash: "h", role: "technician", isLocked: false, isDeleted: false, profile: { name: "KTV T2" } },
      { _id: adminId, hospitalId: hospitalAId, email: `adm-t2-${suffix}@test.local`, passwordHash: "h", role: "hospital_admin", isLocked: false, isDeleted: false, profile: { name: "HA T2" } },
      { _id: patAId, hospitalId: hospitalAId, email: `pata-t2-${suffix}@test.local`, passwordHash: "h", role: "patient", isLocked: false, isDeleted: false, profile: { name: "BN T2 A", medicalId: `BN-T2A-${suffix}`, gender: "Nam", age: 42 } },
      { _id: patB2cId, email: `patb2c-t2-${suffix}@example.com`, passwordHash: "h", role: "patient", isLocked: false, isDeleted: false, profile: { name: "BN B2C T2", age: 12 } },
    ]);
    createdUserIds.push(doctor1Id, doctor2Id, nurseId, techId, adminId, patAId, patB2cId);
  });

  afterAll(async () => {
    if (createdNotificationIds.length) await Notification.collection.deleteMany({ _id: { $in: createdNotificationIds } }).catch(() => { });
    if (createdAnnouncementIds.length) {
      await Notification.collection.deleteMany({ relatedId: { $in: createdAnnouncementIds } }).catch(() => { });
      await Announcement.collection.deleteMany({ _id: { $in: createdAnnouncementIds } }).catch(() => { });
    }
    if (createdAssignmentIds.length) await Assignment.collection.deleteMany({ _id: { $in: createdAssignmentIds } }).catch(() => { });
    if (createdTaskIds.length) await Task.collection.deleteMany({ _id: { $in: createdTaskIds } }).catch(() => { });
    if (createdMriSlotIds.length) await MriSlot.collection.deleteMany({ _id: { $in: createdMriSlotIds } }).catch(() => { });
    if (createdMriRoomIds.length) await MriRoom.collection.deleteMany({ _id: { $in: createdMriRoomIds } }).catch(() => { });
    if (createdConsentIds.length) await ConsentForm.collection.deleteMany({ _id: { $in: createdConsentIds } }).catch(() => { });
    if (createdEmrIds.length) await MedicalRecord.collection.deleteMany({ _id: { $in: createdEmrIds } }).catch(() => { });
    if (createdDrugIds.length) await Drug.collection.deleteMany({ _id: { $in: createdDrugIds } }).catch(() => { });
    if (createdAiJobIds.length) await AiJob.collection.deleteMany({ _id: { $in: createdAiJobIds } }).catch(() => { });
    if (createdImagingIds.length) await ImagingResult.collection.deleteMany({ _id: { $in: createdImagingIds } }).catch(() => { });
    if (createdInvoiceIds.length) await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } }).catch(() => { });
    if (createdVisitIds.length) {
      await Task.collection.deleteMany({ visitId: { $in: createdVisitIds } }).catch(() => { });
      await Visit.collection.deleteMany({ _id: { $in: createdVisitIds } }).catch(() => { });
    }
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } }).catch(() => { });
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } }).catch(() => { });
  });

  it("A1-A4: FE shell store, GET dedupe, parallel PatientDetail, SSE backoff & cross-screen invalidation wiring", () => {
    const shellStore = readFe("utils/shellStore.js");
    expect(shellStore).toContain("subscribeShellStore");
    expect(shellStore).toContain("ensureShellUser");
    expect(shellStore).toContain("registerLogoutListener(clearShellStore)");

    const client = readFe("api/client.js");
    expect(client).toContain("const inFlightGets = new Map();");
    expect(client).toContain("export const registerLogoutListener =");
    expect(client).toContain("export const get = (endpoint, options = {}) => request(endpoint, options);");

    const layout = readFe("components/ResponsiveLayout.js");
    expect(layout).toContain("subscribeShellStore");
    expect(layout).toContain("ensureShellUser");
    expect(layout.includes("15000")).toBe(false);

    const pd = readFe("screens/PatientDetailScreen.js");
    expect(pd).toContain("loadSeqRef");
    expect(pd).toContain("loadAbortRef");
    expect(pd).toContain("safetySeqRef");
    expect(pd).toContain("await Promise.all([");
    expect(pd).toContain("markDomainDirty(");

    const safetyStrip = readFe("components/staff/PatientSafetyStrip.js");
    expect(safetyStrip).toContain("if (!patientId) return null;");
    expect(safetyStrip).toContain("if (loading) {");

    const queueSync = readFe("utils/queueSync.js");
    expect(queueSync).toContain("let connecting = false;");
    expect(queueSync).toContain("let sseConnected = false;");
    expect(queueSync).toContain("SSE_BACKOFF_POLL_MS");
    expect(queueSync).toContain("appInBackground");

    const triage = readFe("screens/NurseTriageScreen.js");
    expect(triage).toContain("inFlightLoadRef");
    expect(triage.includes("setInterval(() => load(true), POLL_MS)")).toBe(false);

    const invalidation = readFe("utils/dataInvalidation.js");
    expect(invalidation).toContain("export const markDomainDirty =");
    expect(invalidation).toContain("export const useRefreshOnFocus =");

    const pharmQueue = readFe("screens/PharmacyQueueScreen.js");
    expect(pharmQueue).toContain("activeQueueCount");
    expect(pharmQueue).toContain("useRefreshOnFocus(");
    expect(pharmQueue).toContain("markDomainDirty(");

    const workQueue = readFe("screens/DoctorWorkQueueScreen.js");
    expect(workQueue).toContain("[fetchData, route.params?.refresh]");
    expect(workQueue).toContain("useRefreshOnFocus(");

    for (const rel of [
      "components/staff/DoctorHome.js",
      "components/staff/NurseHome.js",
      "components/staff/StaffHome.js",
      "components/reception/ReceptionistHome.js",
      "components/patient/PatientHome.js",
    ]) {
      expect(readFe(rel)).toContain("useRefreshOnFocus(");
    }
  });

  it("B2: Compound database indexes are registered across all 19 target schemas", () => {
    const hasIndex = (schema, keys) =>
      hasIndexPrefix(schema, keys) || (keys[0] === "hospitalId" && hasIndexPrefix(schema, keys.slice(1)));

    expect(hasIndex(User.schema, ["hospitalId", "role", "isDeleted", "isLocked"])).toBe(true);
    expect(hasIndex(User.schema, ["hospitalId", "profile.medicalId"])).toBe(true);
    expect(hasIndex(User.schema, ["role", "isVerified", "isDeleted"])).toBe(true);

    expect(hasIndex(ImagingResult.schema, ["hospitalId", "medicalId", "reportDate", "createdAt"])).toBe(true);
    expect(hasIndex(ImagingResult.schema, ["hospitalId", "isSigned", "aiStatus"])).toBe(true);
    expect(hasIndex(ImagingResult.schema, ["visitId"])).toBe(true);

    expect(hasIndex(AuditLog.schema, ["hospitalId", "createdAt"])).toBe(true);
    expect(hasIndex(AuditLog.schema, ["entity", "entityId", "createdAt"])).toBe(true);
    expect(hasIndex(AuditLog.schema, ["action", "createdAt"])).toBe(true);

    expect(hasIndex(VitalSign.schema, ["hospitalId", "patient_id", "recorded_at"])).toBe(true);
    expect(hasIndex(LabOrder.schema, ["hospitalId", "patient_id", "ordered_at"])).toBe(true);
    expect(hasIndex(LabOrder.schema, ["hospitalId", "status", "specimenStatus"])).toBe(true);

    expect(hasIndex(MedicalRecord.schema, ["hospitalId", "patientId", "updatedAt"])).toBe(true);
    expect(hasIndex(MedicalRecord.schema, ["hospitalId", "userId", "updatedAt"])).toBe(true);
    expect(hasIndex(MedicalRecord.schema, ["hospitalId", "signStatus", "updatedAt"])).toBe(true);

    expect(hasIndex(CareSheet.schema, ["hospitalId", "medicalRecordId", "createdAt"])).toBe(true);
    expect(hasIndex(ConsentForm.schema, ["hospitalId", "medicalRecordId", "createdAt"])).toBe(true);
    expect(hasIndex(ConsentForm.schema, ["hospitalId", "patientId", "createdAt"])).toBe(true);
    expect(hasIndex(Consultation.schema, ["hospitalId", "medicalRecordId", "meetingDate"])).toBe(true);
    expect(hasIndex(EMRVersion.schema, ["medicalRecordId", "version"])).toBe(true);

    expect(hasIndex(Invoice.schema, ["hospitalId", "createdAt"])).toBe(true);
    expect(hasIndex(Invoice.schema, ["hospitalId", "status", "paidAt"])).toBe(true);
    expect(hasIndex(Visit.schema, ["status", "createdAt"])).toBe(true);
    expect(hasIndex(Visit.schema, ["hospitalId", "technicianId", "status"])).toBe(true);
    expect(hasIndex(Visit.schema, ["hospitalId", "nurseId", "status"])).toBe(true);

    expect(hasIndex(Prescription.schema, ["hospitalId", "dispenseStatus", "createdAt"])).toBe(true);
    expect(hasIndex(Prescription.schema, ["invoiceId"])).toBe(true);
    expect(hasIndex(HospitalBed.schema, ["hospitalId", "status", "reservedUntil"])).toBe(true);
    expect(hasIndex(HospitalBed.schema, ["hospitalId", "currentPatientId"])).toBe(true);
    expect(hasIndex(Task.schema, ["hospitalId", "status", "deadlineAt"])).toBe(true);
    expect(hasIndex(Task.schema, ["hospitalId", "assignedToUserId", "status"])).toBe(true);
    expect(hasIndex(QueueTicket.schema, ["hospitalId", "dateKey", "status", "number"])).toBe(true);
    expect(hasIndex(PeerReview.schema, ["hospitalId", "reviewerIds", "status"])).toBe(true);
    expect(hasIndex(AiJob.schema, ["visitId", "status"])).toBe(true);
    expect(hasIndex(StoredMedicalFile.schema, ["hospitalId", "category", "createdAt"])).toBe(true);
    expect(hasIndex(StoredMedicalFile.schema, ["syncStatus", "syncRetries", "lastSyncAttemptAt"])).toBe(true);
  });

  it("B1: Trimmed projections, pagination caps & MongoDB report aggregations preserve exact outputs", async () => {
    const inv1 = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      totalAmount: 2000000,
      refundAmount: 200000,
      paidAmount: 1800000,
      status: "đã thanh toán",
      paymentMethod: "vietqr",
      paidAt: new Date(),
      items: [
        { description: "MRI sọ não", amount: 1500000, type: "mri" },
        { description: "Phân tích AI", amount: 500000, type: "ai" },
      ],
    });
    const inv2 = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      totalAmount: 300000,
      paidAmount: 300000,
      status: "đã thanh toán",
      paymentMethod: "tiền mặt",
      paidAt: new Date(),
      items: [{ description: "Khám", amount: 300000, type: "exam" }],
    });
    createdInvoiceIds.push(inv1._id, inv2._id);

    const img1 = await ImagingResult.create({
      hospitalId: hospitalAId,
      medicalId: `BN-T2A-${suffix}`,
      patientName: "BN T2 A",
      orderDate: new Date(),
      procedure: "MRI sọ não",
      findings: "Khối u thùy trán",
      conclusion: "Glioma grade III",
      radiologist: "BS2 T2",
      reportDate: new Date(),
      imagingType: "MRI",
      isSigned: true,
      aiStatus: "completed",
      aiReport: {
        class_name: "glioma",
        confidence: 94,
        malignancyScore: 0.88,
        malignancyLevel: "high",
        clinical_report: "LARGE_CLINICAL_REPORT_PAYLOAD",
        sliceResults: [{ sliceIndex: 0, class_name: "glioma", confidence: 94 }],
      },
      dicomMetadata: { sliceSeriesMeta: [{ sliceIndex: 0 }], studyInstanceUID: "1.2.3.4" },
      acknowledgmentHistory: [{ acknowledgedByName: "BS1 T2", acknowledgedAt: new Date() }],
      structuredReport: {
        lobe: "frontal",
        midlineShiftMm: 7,
        measurements: { d1Mm: 20, d2Mm: 15, crossProductMm2: 300 },
      },
    });
    const img2 = await ImagingResult.create({
      hospitalId: hospitalAId,
      medicalId: `BN-T2A-${suffix}`,
      patientName: "BN T2 A",
      orderDate: new Date(Date.now() - 86400000),
      procedure: "MRI nền",
      findings: "Khối u nền",
      conclusion: "Theo dõi",
      radiologist: "BS2 T2",
      reportDate: new Date(Date.now() - 86400000),
      imagingType: "MRI",
      isSigned: true,
      aiStatus: "completed",
      aiReport: { class_name: "meningioma", confidence: 82 },
      structuredReport: {
        lobe: "parietal",
        midlineShiftMm: 2,
        measurements: { d1Mm: 18, d2Mm: 12, crossProductMm2: 216 },
      },
    });
    createdImagingIds.push(img1._id, img2._id);

    const t0 = new Date(Date.now() - 120000);
    const t1 = new Date(Date.now() - 60000);
    const jobDone = await AiJob.create({
      hospitalId: hospitalAId,
      visitId: oid(),
      imagingResultId: img1._id,
      status: "completed",
      startedAt: t0,
      completedAt: t1,
    });
    const jobFail = await AiJob.create({
      hospitalId: hospitalAId,
      visitId: oid(),
      imagingResultId: img2._id,
      status: "failed",
    });
    createdAiJobIds.push(jobDone._id, jobFail._id);

    const visitQ = await Visit.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      doctorId: doctor1Id,
      status: "chờ bác sĩ đọc",
      reason: "Đau đầu T2",
      invoiceId: inv2._id,
      mriOrder: {
        region: "Sọ não",
        requestAiAnalysis: true,
        withContrast: true,
        orderedAt: new Date(),
        imagingResultId: img1._id,
      },
    });
    createdVisitIds.push(visitQ._id);
    await Invoice.updateOne({ _id: inv1._id }, { $set: { visitId: visitQ._id } }).setOptions({ bypassTenancy: true });

    const drug1 = await Drug.create({
      hospitalId: hospitalAId,
      name: `Levetiracetam T2 ${suffix}`,
      stock: { quantity: 100, unit: "Viên", minStock: 10 },
      stockMovements: [{ type: "import", quantity: 100, balanceAfter: 100 }],
    });
    createdDrugIds.push(drug1._id);

    const emr1 = await MedicalRecord.create({
      hospitalId: hospitalAId,
      patientId: `BN-T2A-${suffix}`,
      userId: patAId,
      patientName: "BN T2 A",
      diagnosis: "Glioma T2 1",
    });
    const emr2 = await MedicalRecord.create({
      hospitalId: hospitalAId,
      patientId: `BN-T2A-${suffix}`,
      userId: patAId,
      patientName: "BN T2 A",
      diagnosis: "Glioma T2 2",
    });
    createdEmrIds.push(emr1._id, emr2._id);

    await runInTenant(hospitalAId, async () => {
      // 1. getAllImagingResults pagination + projection (img1 has latest reportDate so limit=1 returns img1 with stripped heavy fields)
      const resAllImg = makeMockRes();
      await getAllImagingResults(
        { user: { role: "doctor", hospitalId: String(hospitalAId) }, query: { limit: "1", page: "1" } },
        resAllImg
      );
      expect(resAllImg.statusCode).toBe(200);
      expect(resAllImg.body.data.length).toBe(1);
      expect(String(resAllImg.body.data[0]._id)).toBe(String(img1._id));
      expect(resAllImg.body.data[0].aiReport?.class_name).toBe("glioma");
      expect(resAllImg.body.data[0].aiReport?.sliceResults).toBe(undefined);
      expect(resAllImg.body.data[0].aiReport?.clinical_report).toBe(undefined);
      expect(resAllImg.body.data[0].dicomMetadata?.sliceSeriesMeta).toBe(undefined);
      expect(resAllImg.body.data[0].acknowledgmentHistory).toBe(undefined);

      // 2. getPatientRanoTimeline projection & computed RANO
      const resRano = makeMockRes();
      await getPatientRanoTimeline(
        { params: { medicalId: `BN-T2A-${suffix}` }, user: { role: "doctor", hospitalId: String(hospitalAId) } },
        resRano
      );
      expect(resRano.statusCode).toBe(200);
      expect(resRano.body.totalStudies).toBe(2);
      expect(resRano.body.baselineCrossProductMm2).toBe(216);
      expect(resRano.body.timeline[1]?.crossProductMm2).toBe(300);

      // 3. getMyQueue compact imagingResultId & full invoice/slot hydration
      const resQueue = makeMockRes();
      await getMyQueue(
        { user: { role: "doctor", id: String(doctor1Id), hospitalId: String(hospitalAId) }, query: {} },
        resQueue
      );
      expect(resQueue.statusCode).toBe(200);
      const qRow = resQueue.body.visits.find((v) => String(v._id) === String(visitQ._id));
      expect(Boolean(qRow)).toBe(true);
      expect(qRow.mriOrder?.imagingResultId?.aiReport?.class_name).toBe("glioma");
      expect(qRow.mriOrder?.imagingResultId?.aiReport?.confidence).toBe(94);
      expect(qRow.mriOrder?.imagingResultId?.aiReport?.sliceResults).toBe(undefined);
      expect(qRow.mriOrder?.imagingResultId?.aiReport?.clinical_report).toBe(undefined);
      expect(String(qRow.invoiceId?._id)).toBe(String(inv1._id));

      // 4. getDrugs omits stockMovements
      const resDrugs = makeMockRes();
      await getDrugs(
        { user: { role: "doctor", hospitalId: String(hospitalAId) }, query: {} },
        resDrugs
      );
      expect(resDrugs.statusCode).toBe(200);
      const dRow = resDrugs.body.data.drugs.find((d) => String(d._id) === String(drug1._id));
      expect(Boolean(dRow)).toBe(true);
      expect(dRow.stockMovements).toBe(undefined);

      // 5. getRecords bounded pagination
      const resEmr = makeMockRes();
      await getRecords(
        { user: { role: "doctor", hospitalId: String(hospitalAId) }, query: { limit: "1", page: "1" } },
        resEmr
      );
      expect(resEmr.statusCode).toBe(200);
      expect(resEmr.body.data.length).toBe(1);

      // 6. Report aggregations with string hospitalId
      const resRev = makeMockRes();
      await getRevenueReport(
        { user: { role: "hospital_admin", hospitalId: String(hospitalAId) }, query: {} },
        resRev
      );
      expect(resRev.statusCode).toBe(200);
      expect(resRev.body.data.totalInvoicesCount).toBe(2);
      expect(resRev.body.data.totalRevenue).toBe(2100000);
      expect(resRev.body.data.breakdownByService.mriRevenue).toBe(1500000);
      expect(resRev.body.data.breakdownByService.aiRevenue).toBe(500000);
      expect(resRev.body.data.breakdownByService.examRevenue).toBe(300000);
      expect(resRev.body.data.breakdownByPaymentMethod.payos).toBe(1800000);
      expect(resRev.body.data.breakdownByPaymentMethod.cash).toBe(300000);

      const resAiRep = makeMockRes();
      await getAiPerformanceReport(
        { user: { role: "hospital_admin", hospitalId: String(hospitalAId) }, query: {} },
        resAiRep
      );
      expect(resAiRep.statusCode).toBe(200);
      expect(resAiRep.body.data.totalJobsProcessed).toBe(2);
      expect(resAiRep.body.data.completedJobs).toBe(1);
      expect(resAiRep.body.data.failedJobs).toBe(1);
      expect(resAiRep.body.data.successRatePercentage).toBe(50);
      expect(resAiRep.body.data.averageProcessingTimeSeconds).toBe(60);
      expect(resAiRep.body.data.tumorDistribution.glioma).toBe(1);
      expect(resAiRep.body.data.tumorDistribution.meningioma).toBe(1);

      const resClin = makeMockRes();
      await getClinicalAnalyticsDashboard(
        { user: { role: "hospital_admin", hospitalId: String(hospitalAId) }, query: {} },
        resClin
      );
      expect(resClin.statusCode).toBe(200);
      expect(resClin.body.data.totalAnalyzedCases).toBe(2);
      expect(resClin.body.data.highMalignancyCount).toBe(1);
      expect(resClin.body.data.midlineShiftCasesCount).toBe(1);
      expect(resClin.body.data.brainRegionDistribution.frontal).toBe(1);
      expect(resClin.body.data.brainRegionDistribution.parietal).toBe(1);
    });
  });

  it("B3: Batched services/aggregations, MRI rescheduling, 8-task batch insert, admin stats & audit chain", async () => {
    const signedImg = await ImagingResult.create({
      hospitalId: hospitalAId,
      medicalId: `BN-T2B-${suffix}`,
      patientName: "BN B2C T2",
      orderDate: new Date(),
      procedure: "MRI não B2C",
      findings: "Bình thường",
      conclusion: "Không u",
      radiologist: "BS2 T2",
      reportDate: new Date(),
      imagingType: "MRI",
      isSigned: true,
    });
    createdImagingIds.push(signedImg._id);

    const invPat = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: patB2cId,
      totalAmount: 200000,
      status: "đã thanh toán",
      paymentMethod: "tiền mặt",
      paidAt: new Date(),
      items: [{ description: "Khám", amount: 200000, type: "exam" }],
    });
    createdInvoiceIds.push(invPat._id);

    const visitB2c = await Visit.create({
      hospitalId: hospitalAId,
      patientId: patB2cId,
      doctorId: doctor1Id,
      status: "hoàn tất",
      reason: "Khám T2 B2C",
      invoiceId: invPat._id,
      mriOrder: {
        region: "Não",
        orderedAt: new Date(),
        requestAiAnalysis: true,
        imagingResultId: signedImg._id,
      },
    });
    createdVisitIds.push(visitB2c._id);

    const emrPat = await MedicalRecord.create({
      hospitalId: hospitalAId,
      patientId: String(patB2cId),
      userId: patB2cId,
      patientName: "BN B2C T2",
      diagnosis: "Theo dõi",
    });
    createdEmrIds.push(emrPat._id);

    const consentPat = await ConsentForm.create({
      hospitalId: hospitalAId,
      medicalRecordId: emrPat._id,
      patientId: patB2cId,
      procedureName: "Cam kết MRI",
      risks: "Ít nguy cơ",
      doctorExplanation: "Đã giải thích",
      doctorSigned: true,
      doctorSignature: "BS1 T2",
    });
    createdConsentIds.push(consentPat._id);

    // 1. listVisits batched Invoices, ImagingResults, ConsentForms
    const compiled = await listVisits(String(patB2cId));
    const entry = compiled.find((v) => String(v._id) === String(visitB2c._id));
    expect(Boolean(entry)).toBe(true);
    const docKeys = entry.documents.map((d) => d.docKey);
    expect(docKeys).toContain("phieu_thu_vien_phi");
    expect(docKeys).toContain("mri");
    expect(docKeys).toContain("cam_ket_phau_thuat");

    // 2. canPatientAccessImaging with resolvedUser/resolvedScope
    const reqPat = { id: String(patB2cId), role: "patient", email: `patb2c-t2-${suffix}@example.com` };
    const patDoc = await User.findById(patB2cId).setOptions({ bypassTenancy: true }).lean();
    const patScope = await resolvePatientAccessScope(patDoc, reqPat);
    expect(
      await canPatientAccessImaging(reqPat, signedImg, { resolvedUser: patDoc, resolvedScope: patScope })
    ).toBe(true);

    // 3. createTasksForVisit inserts 8 tasks in batch
    const createdTasks = await runInTenant(hospitalAId, () =>
      createTasksForVisit(visitB2c._id, hospitalAId)
    );
    expect(Array.isArray(createdTasks) && createdTasks.length === 8).toBe(true);
    createdTaskIds.push(...createdTasks.map((t) => t._id));
    expect(createdTasks[0].status).toBe("in_progress");
    expect(createdTasks[7].status).toBe("pending");

    // 4. updateRoom maintenance reschedules multiple slots with prefetched findFreeWindow
    const room1 = await MriRoom.create({
      hospitalId: hospitalAId,
      name: `MRI-1-${suffix}`,
      status: "active",
      operatingHours: { start: "00:00", end: "23:59" },
      slotDurationMinutes: 30,
      maxSlotsPerDay: 24,
    });
    const room2 = await MriRoom.create({
      hospitalId: hospitalAId,
      name: `MRI-2-${suffix}`,
      status: "active",
      operatingHours: { start: "00:00", end: "23:59" },
      slotDurationMinutes: 30,
      maxSlotsPerDay: 24,
    });
    createdMriRoomIds.push(room1._id, room2._id);

    const futureStart = new Date(Date.now() + 2 * 3600000);
    const futureEnd = new Date(futureStart.getTime() + 30 * 60000);
    const slot1 = await MriSlot.create({
      hospitalId: hospitalAId,
      roomId: room1._id,
      visitId: visitB2c._id,
      patientId: patB2cId,
      startTime: futureStart,
      endTime: futureEnd,
      status: "booked",
    });
    createdMriSlotIds.push(slot1._id);

    await runInTenant(hospitalAId, async () => {
      const resRoom = makeMockRes();
      await updateRoom(
        {
          params: { id: String(room1._id) },
          user: { id: String(adminId), role: "hospital_admin", hospitalId: String(hospitalAId) },
          body: { status: "maintenance" },
        },
        resRoom
      );
      expect(resRoom.statusCode).toBe(200);
      const movedSlot = await MriSlot.findById(slot1._id).lean();
      expect(String(movedSlot.roomId)).toBe(String(room2._id));
    });

    // 5. getCaseloadDashboard single aggregation
    const pastDeadline = new Date(Date.now() - 3600000);
    const a1 = await Assignment.create({
      hospitalId: hospitalAId,
      visitId: visitB2c._id,
      doctorId: doctor1Id,
      type: "read",
      status: "pending",
      deadlineAt: pastDeadline,
    });
    const a2 = await Assignment.create({
      hospitalId: hospitalAId,
      visitId: visitB2c._id,
      doctorId: doctor1Id,
      type: "treat",
      status: "in_progress",
      deadlineAt: pastDeadline,
    });
    createdAssignmentIds.push(a1._id, a2._id);

    await runInTenant(hospitalAId, async () => {
      const resCase = makeMockRes();
      await getCaseloadDashboard(
        { user: { role: "hospital_admin", hospitalId: String(hospitalAId) } },
        resCase
      );
      expect(resCase.statusCode).toBe(200);
      const doc1Stats = resCase.body.data.find((d) => String(d.doctorId) === String(doctor1Id));
      expect(doc1Stats.currentCaseload).toBe(2);
      expect(doc1Stats.overdueCases).toBe(1);
    });

    // 6. Admin getDashboardStats, getSlaStatus, createAnnouncement & getSystemStats
    const resDash = makeMockRes();
    await runInTenant(hospitalAId, () =>
      getDashboardStats(
        { user: { role: "hospital_admin", hospitalId: String(hospitalAId) }, query: {} },
        resDash
      )
    );
    expect(resDash.statusCode).toBe(200);
    expect(resDash.body.totalPatientsToday).toBeGreaterThanOrEqual(2);
    expect(resDash.body.totalPatients).toBeGreaterThanOrEqual(2);

    const resSla = makeMockRes();
    await getSlaStatus({}, resSla);
    expect(resSla.statusCode).toBe(200);
    const primarySla = resSla.body.slaMetrics[0];
    expect(primarySla.status).toBe("healthy");
    expect(primarySla.visitsTodayCount).toBeGreaterThanOrEqual(2);

    const resAnn = makeMockRes();
    await createAnnouncement(
      {
        user: { id: String(adminId), role: "system_admin" },
        body: { title: `TB T2 ${suffix}`, content: "Nội dung T2", type: "info" },
      },
      resAnn
    );
    expect(resAnn.statusCode).toBe(201);
    createdAnnouncementIds.push(resAnn.body.announcement._id);
    expect(resAnn.body.deliveredCount).toBeGreaterThanOrEqual(4);
    const annNotifs = await Notification.find({
      relatedId: resAnn.body.announcement._id,
      recipientId: { $in: [doctor1Id, nurseId] },
    }).lean();
    expect(annNotifs.length).toBe(2);

    const sysStats = await getSystemStats();
    expect(Array.isArray(sysStats.monthlyScans) && sysStats.monthlyScans.length === 12).toBe(true);
    expect(sysStats.totalAiScans).toBeGreaterThanOrEqual(2);

    // 7. Concurrent recordAuditLog preserves sequential sequenceNumber & anchor integrity
    const [l1, l2, l3] = await Promise.all([
      recordAuditLog({ action: "T2_AUDIT_1", entity: "System", performedBy: String(adminId), hospitalId: hospitalAId }),
      recordAuditLog({ action: "T2_AUDIT_2", entity: "System", performedBy: String(adminId), hospitalId: hospitalAId }),
      recordAuditLog({ action: "T2_AUDIT_3", entity: "System", performedBy: String(adminId), hospitalId: hospitalAId }),
    ]);
    expect(l2.sequenceNumber).toBe(l1.sequenceNumber + 1);
    expect(l3.sequenceNumber).toBe(l2.sequenceNumber + 1);
    const anchor = await AuditChainAnchor.findById("head").lean();
    expect(anchor.sequenceNumber).toBeGreaterThanOrEqual(l3.sequenceNumber);
    const integrity = await verifyAuditChainIntegrity({ tailLimit: 10 });
    expect(integrity.valid).toBe(true);
  });
});