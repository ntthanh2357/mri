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
import { Drug } from "../modules/pharmacy/models/drug.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { AiJob } from "../modules/imaging/models/aiJob.model.js";
import { MriRoom } from "../modules/hospital/models/mriRoom.model.js";
import { MriSlot } from "../modules/hospital/models/mriSlot.model.js";
import { HospitalBed } from "../modules/hospital/models/hospitalBed.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";
import { CareSheet } from "../modules/emr/models/careSheet.model.js";
import { VitalSign } from "../models/vitalSign.model.js";
import { WorkSchedule } from "../models/workSchedule.model.js";
import { SwapRequest } from "../models/swapRequest.model.js";
import { RecordShare } from "../models/recordShare.model.js";

import { createImagingResult } from "../modules/imaging/imaging.controller.js";
import { releaseRoom } from "../modules/hospital/mriRoom.controller.js";
import { getPatientLabOrders } from "../controllers/patient.controller.js";
import { updateVitals } from "../controllers/visit.controller.js";
import { createCareSheet } from "../modules/emr/emr.controller.js";
import {
  reserveBedAtomicService,
  occupyBedAtomicService,
  releaseBedService,
  completeCleaningService,
  transferBedWithinHospitalService,
} from "../services/hospitalBed.service.js";
import { getBedMapSummary } from "../modules/hospital/hospitalBed.controller.js";
import { updateStock } from "../modules/pharmacy/drug.controller.js";
import { createPendingInvoice } from "../modules/billing/invoice.controller.js";
import {
  buildShareCatalog,
  buildSharedRecord,
  resolveShareItems,
  resolveSharedImagingFile,
} from "../services/sharedRecord.service.js";
import { reviewSwapRequest } from "../controllers/schedule.controller.js";
import { getDayRangeVN } from "../utils/date.util.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FE_SRC = path.resolve(__dirname, "../../../FE/src");
const UPLOADS_DIR = path.resolve(__dirname, "../../uploads");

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

describe("Sprint T1 — FE/BE Continuity P1 Regression Suite (C1-C5, D1-D3)", () => {
  const hospitalAId = oid();
  const hospitalBId = oid();
  const doctorId = oid();
  const nurseId = oid();
  const techId = oid();
  const deptHeadId = oid();
  const staff2Id = oid();
  const adminId = oid();
  const patAId = oid();
  const patB2cId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdImagingIds = [];
  const createdAiJobIds = [];
  const createdMriRoomIds = [];
  const createdMriSlotIds = [];
  const createdEmrIds = [];
  const createdCareSheetIds = [];
  const createdVitalIds = [];
  const createdBedIds = [];
  const createdDrugIds = [];
  const createdInvoiceIds = [];
  const createdShareIds = [];
  const createdScheduleIds = [];
  const createdSwapIds = [];

  const suffix = String(oid()).slice(-6);

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    await Hospital.collection.insertMany([
      {
        _id: hospitalAId,
        name: `BV T1 A ${suffix}`,
        code: `T1A-${suffix.toUpperCase()}`,
        status: "active",
        isActive: true,
        subscriptionStatus: "active",
        licenseFile: "https://example.com/gpkd-t1a.pdf",
        pricing: { examFee: 200000, mriFee: 1500000, aiFee: 200000 },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: hospitalBId,
        name: `BV T1 B ${suffix}`,
        code: `T1B-${suffix.toUpperCase()}`,
        status: "active",
        isActive: true,
        subscriptionStatus: "active",
        licenseFile: "https://example.com/gpkd-t1b.pdf",
        pricing: { examFee: 250000, mriFee: 1600000, aiFee: 200000 },
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    createdHospitalIds.push(hospitalAId, hospitalBId);

    await User.collection.insertMany([
      { _id: doctorId, hospitalId: hospitalAId, email: `doc-t1-${suffix}@test.local`, password: "h", role: "doctor", isActive: true, profile: { name: "BS T1" } },
      { _id: nurseId, hospitalId: hospitalAId, email: `nur-t1-${suffix}@test.local`, password: "h", role: "nurse", isActive: true, profile: { name: "DD T1" } },
      { _id: techId, hospitalId: hospitalAId, email: `tech-t1-${suffix}@test.local`, password: "h", role: "technician", isActive: true, profile: { name: "KTV T1" } },
      { _id: deptHeadId, hospitalId: hospitalAId, email: `dh-t1-${suffix}@test.local`, password: "h", role: "department_head", isActive: true, profile: { name: "TK T1" } },
      { _id: staff2Id, hospitalId: hospitalAId, email: `st2-t1-${suffix}@test.local`, password: "h", role: "doctor", isActive: true, profile: { name: "BS2 T1" } },
      { _id: adminId, hospitalId: hospitalAId, email: `hadm-t1-${suffix}@test.local`, password: "h", role: "hospital_admin", isActive: true, profile: { name: "HA T1" } },
      {
        _id: patAId,
        hospitalId: hospitalAId,
        email: `pata-t1-${suffix}@test.local`,
        password: "h",
        role: "patient",
        isActive: true,
        profile: { name: "BN T1 A", medicalId: `BN-T1A-${suffix}`, gender: "Nam", age: 38 },
      },
      {
        _id: patB2cId,
        email: `patb2c-t1-${suffix}@example.com`,
        password: "h",
        role: "patient",
        isActive: true,
        profile: { name: "BN B2C T1" },
      },
    ]);
    createdUserIds.push(doctorId, nurseId, techId, deptHeadId, staff2Id, adminId, patAId, patB2cId);
  });

  afterAll(async () => {
    if (createdSwapIds.length) await SwapRequest.collection.deleteMany({ _id: { $in: createdSwapIds } }).catch(() => {});
    if (createdScheduleIds.length) await WorkSchedule.collection.deleteMany({ _id: { $in: createdScheduleIds } }).catch(() => {});
    if (createdShareIds.length) await RecordShare.collection.deleteMany({ _id: { $in: createdShareIds } }).catch(() => {});
    if (createdInvoiceIds.length) await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } }).catch(() => {});
    if (createdDrugIds.length) await Drug.collection.deleteMany({ _id: { $in: createdDrugIds } }).catch(() => {});
    if (createdBedIds.length) await HospitalBed.collection.deleteMany({ _id: { $in: createdBedIds } }).catch(() => {});
    if (createdVitalIds.length) await VitalSign.collection.deleteMany({ _id: { $in: createdVitalIds } }).catch(() => {});
    if (createdCareSheetIds.length) await CareSheet.collection.deleteMany({ _id: { $in: createdCareSheetIds } }).catch(() => {});
    if (createdEmrIds.length) await MedicalRecord.collection.deleteMany({ _id: { $in: createdEmrIds } }).catch(() => {});
    if (createdMriSlotIds.length) await MriSlot.collection.deleteMany({ _id: { $in: createdMriSlotIds } }).catch(() => {});
    if (createdMriRoomIds.length) await MriRoom.collection.deleteMany({ _id: { $in: createdMriRoomIds } }).catch(() => {});
    if (createdAiJobIds.length) await AiJob.collection.deleteMany({ _id: { $in: createdAiJobIds } }).catch(() => {});
    if (createdImagingIds.length) await ImagingResult.collection.deleteMany({ _id: { $in: createdImagingIds } }).catch(() => {});
    if (createdVisitIds.length) await Visit.collection.deleteMany({ _id: { $in: createdVisitIds } }).catch(() => {});
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {});
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } }).catch(() => {});
  });

  it("C1: FE selects only unlocked EMR records, resets serverRecordId across patient switch, and falls back to POST on lock", async () => {
    const nurseDetail = readFe("screens/NursePatientDetailScreen.js");
    const emrHook = readFe("controllers/useMedicalRecordForm.js");

    expect(nurseDetail.includes("const isEditableEmrRecord = (r) =>")).toBe(true);
    expect(nurseDetail.includes("list.find(isEditableEmrRecord)")).toBe(true);
    expect(nurseDetail.includes("emrErr?.code === 'EMR_IMMUTABLE_RECORD_LOCKED'")).toBe(true);
    expect(emrHook.includes("serverRecordId.current = null;")).toBe(true);
    expect(emrHook.includes("const latest = records.find(isEditableEmrRecord);")).toBe(true);
    expect(emrHook.includes("putErr?.code === 'EMR_IMMUTABLE_RECORD_LOCKED'")).toBe(true);
  });

  it("C2: createImagingResult & releaseRoom detect AiJob with status='running' and move visit to 'chờ kết quả AI'", async () => {
    const v1 = await Visit.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      doctorId,
      status: "đang chụp",
      reason: "Chụp MRI theo dõi T1-C2a",
      mriOrder: { region: "Sọ não", requestAiAnalysis: true },
    });
    createdVisitIds.push(v1._id);

    const job1 = await AiJob.create({
      hospitalId: hospitalAId,
      visitId: v1._id,
      status: "running",
    });
    createdAiJobIds.push(job1._id);

    const resImg = makeMockRes();
    await runInTenant(hospitalAId, () =>
      createImagingResult(
        {
          user: { id: String(techId), role: "technician", hospitalId: String(hospitalAId) },
          body: {
            visitId: String(v1._id),
            medicalId: `BN-T1A-${suffix}`,
            patientName: "BN T1 A",
            orderDate: new Date().toISOString(),
            procedure: "MRI sọ não T2 FLAIR",
            findings: "Đang xử lý AI",
            conclusion: "Chờ phân tích AI",
            radiologist: "BS CĐHA T1",
            reportDate: new Date().toISOString(),
            imagingType: "MRI",
          },
        },
        resImg
      )
    );
    expect(resImg.statusCode).toBe(201);
    const createdImgId = resImg.body?.data?._id || resImg.body?._id;
    if (createdImgId) createdImagingIds.push(createdImgId);
    const v1After = await Visit.findById(v1._id).setOptions({ bypassTenancy: true }).lean();
    expect(v1After.status).toBe("chờ kết quả AI");

    // Second check: releaseRoom detects 'running' AiJob on 'đang chụp' visit
    const room = await MriRoom.create({
      hospitalId: hospitalAId,
      name: `MRI T1 ${suffix}`,
      status: "active",
    });
    createdMriRoomIds.push(room._id);

    const v2 = await Visit.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      doctorId,
      status: "đang chụp",
      reason: "Chụp MRI giải phóng buồng T1-C2b",
      mriOrder: { region: "Sọ não", requestAiAnalysis: true },
    });
    createdVisitIds.push(v2._id);

    const slot = await MriSlot.create({
      hospitalId: hospitalAId,
      roomId: room._id,
      visitId: v2._id,
      patientId: patAId,
      startTime: new Date(),
      endTime: new Date(Date.now() + 1800000),
      status: "in_progress",
    });
    createdMriSlotIds.push(slot._id);

    const job2 = await AiJob.create({
      hospitalId: hospitalAId,
      visitId: v2._id,
      status: "running",
    });
    createdAiJobIds.push(job2._id);

    const resRel = makeMockRes();
    await runInTenant(hospitalAId, () =>
      releaseRoom(
        {
          params: { slotId: String(slot._id) },
          user: { id: String(techId), role: "technician", hospitalId: String(hospitalAId) },
        },
        resRel
      )
    );
    expect(resRel.statusCode).toBe(200);
    const v2After = await Visit.findById(v2._id).setOptions({ bypassTenancy: true }).lean();
    expect(v2After.status).toBe("chờ kết quả AI");
  });

  it("C3: manual lab aliases, terminal-visit 409 on updateVitals, and single VitalSign row via skipVitalSync + height/weight/BMI", async () => {
    const manualVisit = await Visit.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      doctorId,
      status: "đang khám",
      reason: "Nhập xét nghiệm tay T1-C3",
      documents: [
        {
          docKey: "xet_nghiem_mau",
          fileName: "huyet-hoc.json",
          fileUrl: "/uploads/huyet-hoc.json",
          uploadedAt: new Date(),
          manualData: { wbc: "7.8", rbc: "4.6", hgb: "142", hct: "43", plt: "250" },
        },
        {
          docKey: "hoa_sinh",
          fileName: "hoa-sinh.json",
          fileUrl: "/uploads/hoa-sinh.json",
          uploadedAt: new Date(),
          manualData: { creatinine: "84", hdl: "1.4", ldl: "2.3", na: "140", k: "4.1" },
        },
      ],
    });
    createdVisitIds.push(manualVisit._id);

    const labRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      getPatientLabOrders(
        {
          params: { patientId: String(patAId) },
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalAId) },
        },
        labRes
      )
    );
    expect(labRes.statusCode).toBe(200);
    const manualOrders = (labRes.body?.data || []).filter((o) => o.source === "manual_doc" && String(o.visitId) === String(manualVisit._id));
    expect(manualOrders.length).toBe(2);
    const allCodes = manualOrders.flatMap((o) => (o.results || []).map((r) => r.biomarker_code));
    expect(allCodes).toContain("BACHCAU");
    expect(allCodes).toContain("HONGCAU");
    expect(allCodes).toContain("HEMOGLOBIN");
    expect(allCodes).toContain("HEMATOCRIT");
    expect(allCodes).toContain("TIEUCAU");
    expect(allCodes).toContain("CREATININNAM");
    expect(allCodes).toContain("HDLCHO");
    expect(allCodes).toContain("LDLCHO");
    expect(allCodes).toContain("NAPLUS");
    expect(allCodes).toContain("KPLUS");

    // Closed visit -> updateVitals returns 409
    const closedVisit = await Visit.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      doctorId,
      status: "hoàn tất",
      reason: "Đã xong T1-C3",
    });
    createdVisitIds.push(closedVisit._id);

    const closedRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      updateVitals(
        {
          params: { id: String(closedVisit._id) },
          user: { id: String(nurseId), role: "nurse", hospitalId: String(hospitalAId) },
          body: { vitals: { pulse: 80, bloodPressure: "120/80", spo2: 98, temperature: 36.6, respiratoryRate: 18 } },
        },
        closedRes
      )
    );
    expect(closedRes.statusCode).toBe(409);

    // CareSheet with skipVitalSync=true followed by updateVitals with height/weight -> exactly 1 VitalSign with BMI
    const activeVisit = await Visit.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      doctorId,
      status: "đang chờ",
      reason: "Khám mới đo sinh hiệu T1-C3",
    });
    createdVisitIds.push(activeVisit._id);

    const emr = await MedicalRecord.create({
      hospitalId: hospitalAId,
      patientId: `BN-T1A-${suffix}`,
      userId: patAId,
      patientName: "BN T1 A",
      department: "Khoa Ung Thư Não",
    });
    createdEmrIds.push(emr._id);

    const csRes = makeMockRes();
    await createCareSheet(
      {
        params: { id: String(emr._id) },
        user: { id: String(nurseId), role: "nurse", hospitalId: String(hospitalAId) },
        body: {
          careLevel: 3,
          pulse: 76,
          bloodPressure: "122/78",
          temperature: 36.7,
          respiratoryRate: 17,
          spo2: 99,
          height: 170,
          weight: 65,
          skipVitalSync: true,
          progressNotes: "Đo sinh hiệu đầu giờ",
          careActions: "Đo đủ 5 chỉ số",
          nurse: "DD T1",
        },
      },
      csRes
    );
    expect(csRes.statusCode).toBe(201);
    if (csRes.body?.data?._id) createdCareSheetIds.push(csRes.body.data._id);

    const countBeforeVitals = await VitalSign.countDocuments({ hospitalId: hospitalAId, patient_id: patAId, visit_id: activeVisit._id }).setOptions({ bypassTenancy: true });
    expect(countBeforeVitals).toBe(0);

    const vUpdRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      updateVitals(
        {
          params: { id: String(activeVisit._id) },
          user: { id: String(nurseId), role: "nurse", hospitalId: String(hospitalAId) },
          body: {
            vitals: { pulse: 76, bloodPressure: "122/78", spo2: 99, temperature: 36.7, respiratoryRate: 17, height: 170, weight: 65 },
          },
        },
        vUpdRes
      )
    );
    expect(vUpdRes.statusCode).toBe(200);

    const syncedVitals = await VitalSign.find({ hospitalId: hospitalAId, patient_id: patAId, visit_id: activeVisit._id }).setOptions({ bypassTenancy: true }).lean();
    syncedVitals.forEach((v) => createdVitalIds.push(v._id));
    expect(syncedVitals.length).toBe(1);
    expect(syncedVitals[0].height).toBe(170);
    expect(syncedVitals[0].weight).toBe(65);
    expect(syncedVitals[0].bmi).toBe(22.49);

    const emrDash = readFe("screens/EMRDashboardScreen.jsx");
    expect(emrDash.includes("TERMINAL_NURSE_STATUSES")).toBe(true);
    expect(emrDash.includes("activeVisits")).toBe(true);
  });

  it("C4: PatientDetailScreen handles 422 safetyCheck, strips .neuroscan.local emails, and forwards visitId", async () => {
    const pds = readFe("screens/PatientDetailScreen.js");
    expect(pds.includes("const sc = error?.data?.safetyCheck;")).toBe(true);
    expect(pds.includes("error?.status === 422 && sc")).toBe(true);
    expect(pds.includes(".toLowerCase().endsWith('.neuroscan.local')")).toBe(true);
    expect((pds.match(/visitId:\s*visitId\s*\|\|\s*undefined/g) || []).length).toBeGreaterThanOrEqual(4);
  });

  it("C5: Beds allow department_head, 48h Craniotomy & notes, clean map-summary counts, and Drug legacy stock metadata creates batch", async () => {
    const bed1 = await HospitalBed.create({
      hospitalId: hospitalAId,
      departmentId: "KNT",
      departmentName: "Ngoại thần kinh",
      bedNumber: `T1B1-${suffix}`,
      roomNumber: "ICU-1",
      type: "icu_neuro_icp",
      status: "available",
    });
    const bed2 = await HospitalBed.create({
      hospitalId: hospitalAId,
      departmentId: "KNT",
      departmentName: "Ngoại thần kinh",
      bedNumber: `T1B2-${suffix}`,
      roomNumber: "ICU-2",
      type: "post_op_recovery",
      status: "available",
    });
    createdBedIds.push(bed1._id, bed2._id);

    const dhUser = { id: String(deptHeadId), role: "department_head", hospitalId: String(hospitalAId) };
    const reserved = await reserveBedAtomicService({
      bedId: bed1._id,
      hospitalId: hospitalAId,
      user: dhUser,
      reserveData: {
        patientId: patAId,
        holdHours: 48,
        reason: "Mổ phiên u não tầng trước",
      },
    });
    expect(reserved.reserveReason).toBe("scheduled_craniotomy");
    expect(reserved.notes).toBe("Mổ phiên u não tầng trước");
    const heldHours = Math.round((new Date(reserved.reservedUntil) - new Date(reserved.reservedAt)) / 3600000);
    expect(heldHours).toBe(48);

    const occupied = await occupyBedAtomicService({
      bedId: bed1._id,
      hospitalId: hospitalAId,
      user: dhUser,
      occupyData: { patientId: patAId, diagnosis: "U màng não" },
    });
    expect(occupied.status).toBe("occupied");

    const transferred = await transferBedWithinHospitalService({
      fromBedId: bed1._id,
      toBedId: bed2._id,
      hospitalId: hospitalAId,
      user: dhUser,
      transferData: { patientId: patAId },
    });
    expect(transferred.toBed.status).toBe("occupied");
  });

  it("C5 (part 2): releaseBed preserves dischargeNotes, completeCleaning works for department_head, mapSummary counts without NaN, and legacy drug import keeps expiryDate/supplier", async () => {
    const bed3 = await HospitalBed.create({
      hospitalId: hospitalAId,
      departmentId: "KNT",
      departmentName: "Ngoại thần kinh",
      bedNumber: `T1B3-${suffix}`,
      roomNumber: "P101",
      type: "standard",
      status: "occupied",
      currentPatientId: patAId,
    });
    const bed4 = await HospitalBed.create({
      hospitalId: hospitalAId,
      departmentId: "KNT",
      departmentName: "Ngoại thần kinh",
      bedNumber: `T1B4-${suffix}`,
      roomNumber: "P102",
      type: "standard",
      status: "maintenance",
    });
    createdBedIds.push(bed3._id, bed4._id);

    const dhUser = { id: String(deptHeadId), role: "department_head", hospitalId: String(hospitalAId) };
    const released = await releaseBedService({
      bedId: bed3._id,
      hospitalId: hospitalAId,
      user: dhUser,
      releaseData: { dischargeNotes: "Xuất viện ổn định T1" },
    });
    expect(released.status).toBe("cleaning");
    expect(released.notes).toBe("Xuất viện ổn định T1");

    const summaryRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      getBedMapSummary(
        { user: { id: String(deptHeadId), role: "department_head", hospitalId: String(hospitalAId) } },
        summaryRes
      )
    );
    expect(summaryRes.statusCode).toBe(200);
    const kntDept = (summaryRes.body?.data?.departments || []).find((d) => d.departmentId === "KNT");
    expect(Number.isFinite(summaryRes.body?.data?.summary?.cleaningCount)).toBe(true);
    expect(Number.isFinite(summaryRes.body?.data?.summary?.maintenanceCount)).toBe(true);
    expect(Number.isFinite(kntDept?.cleaning)).toBe(true);
    expect(Number.isFinite(kntDept?.maintenance)).toBe(true);
    expect(kntDept.cleaning).toBeGreaterThanOrEqual(1);
    expect(kntDept.maintenance).toBeGreaterThanOrEqual(1);

    const cleaned = await completeCleaningService({
      bedId: bed3._id,
      hospitalId: hospitalAId,
      user: dhUser,
    });
    expect(cleaned.status).toBe("available");

    // Legacy drug (0 batches) imported with action='add' + expiryDate + supplier creates a batch instead of dropping metadata
    const drug = await Drug.create({
      hospitalId: hospitalAId,
      name: `Thuoc Legacy T1 ${suffix}`,
      stock: { quantity: 10, unit: "Viên", minStock: 5 },
      batches: [],
    });
    createdDrugIds.push(drug._id);

    const futureExpiry = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
    const stockRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      updateStock(
        {
          params: { id: String(drug._id) },
          user: { id: String(adminId), role: "hospital_admin", hospitalId: String(hospitalAId) },
          body: {
            action: "add",
            quantity: 25,
            expiryDate: futureExpiry,
            supplier: "NCC Dược TW T1",
          },
        },
        stockRes
      )
    );
    expect(stockRes.statusCode).toBe(200);
    const updatedDrug = await Drug.findById(drug._id).lean();
    expect(updatedDrug.stock.quantity).toBe(35);
    expect(updatedDrug.batches.length).toBe(1);
    expect(updatedDrug.batches[0].quantity).toBe(25);
    expect(updatedDrug.batches[0].supplier).toBe("NCC Dược TW T1");
  });

  it("D1: createPendingInvoice blocks duplicate invoice on 'thanh toán một phần' / 'đang xử lý' (409) & NurseReceptionScreen handles PAYOS_UNDERPAID", async () => {
    const visitPartial = await Visit.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      doctorId,
      status: "đang khám",
      reason: "Khám trả một phần T1-D1",
      vitals: { pulse: 78, bloodPressure: "120/80", spo2: 98, temperature: 36.5 },
      serviceOrder: { services: ["Khám thần kinh"] },
    });
    createdVisitIds.push(visitPartial._id);

    const partialInv = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: patAId,
      visitId: visitPartial._id,
      items: [{ type: "exam", description: "Khám thần kinh", amount: 200000 }],
      totalAmount: 200000,
      paidAmount: 100000,
      status: "thanh toán một phần",
    });
    createdInvoiceIds.push(partialInv._id);
    visitPartial.invoiceId = partialInv._id;
    await visitPartial.save();

    const resPartial = makeMockRes();
    await runInTenant(hospitalAId, () =>
      createPendingInvoice(
        {
          user: { id: String(nurseId), role: "nurse", hospitalId: String(hospitalAId) },
          body: { visitId: String(visitPartial._id) },
        },
        resPartial
      )
    );
    expect(resPartial.statusCode).toBe(409);
    expect(resPartial.body?.code).toBe("INVOICE_ALREADY_ACTIVE_OR_PAID");
    const countInvoices = await Invoice.countDocuments({ visitId: visitPartial._id }).setOptions({ bypassTenancy: true });
    expect(countInvoices).toBe(1);
    const visitAfter = await Visit.findById(visitPartial._id).setOptions({ bypassTenancy: true }).lean();
    expect(String(visitAfter.invoiceId)).toBe(String(partialInv._id));

    const recFe = readFe("screens/NurseReceptionScreen.js");
    expect(recFe.includes("check?.underpaid || check?.status === 'thanh toán một phần'")).toBe(true);
    expect(recFe.includes("err?.code === 'PAYOS_UNDERPAID' || err?.data?.underpaid")).toBe(true);
  });

  it("D2: B2C patient without medicalId/hospitalId includes signed visit-linked imaging across QR share & copy services (and blocks unsigned)", async () => {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const fileName = `test-t1-b2c-${suffix}.png`;
    const fileAbs = path.join(UPLOADS_DIR, fileName);
    const relUrl = `/uploads/${fileName}`;
    fs.writeFileSync(fileAbs, Buffer.from("89504e470d0a1a0a", "hex"));

    try {
      const b2cVisit = await Visit.create({
        hospitalId: hospitalBId,
        patientId: patB2cId,
        doctorId,
        status: "hoàn tất",
        reason: "Khám B2C T1-D2",
      });
      createdVisitIds.push(b2cVisit._id);

      const signedImg = await ImagingResult.create({
        hospitalId: hospitalBId,
        visitId: b2cVisit._id,
        medicalId: `BN-B2C-${suffix}`,
        patientName: "BN B2C T1",
        orderDate: new Date(),
        isSigned: true,
        imagingType: "MRI",
        reportDate: new Date(),
        radiologist: "BS CĐHA B",
        procedure: "MRI sọ não B2C đã ký",
        findings: "Bình thường",
        conclusion: "Không u",
        images: [relUrl],
        representativeSliceUrl: relUrl,
      });
      const unsignedImg = await ImagingResult.create({
        hospitalId: hospitalBId,
        visitId: b2cVisit._id,
        medicalId: `BN-B2C-U-${suffix}`,
        patientName: "BN B2C T1",
        orderDate: new Date(),
        isSigned: false,
        imagingType: "MRI",
        reportDate: new Date(),
        radiologist: "BS CĐHA B",
        procedure: "MRI chưa ký T1",
        findings: "Chưa duyệt",
        conclusion: "Chờ ký",
        images: [relUrl],
      });
      createdImagingIds.push(signedImg._id, unsignedImg._id);

      const catalog = await buildShareCatalog(patB2cId);
      const imagingCatalog = (catalog.items || []).filter((i) => i.section === "imaging");
      expect(imagingCatalog.length).toBe(1);
      expect(imagingCatalog[0].id).toBe(String(signedImg._id));

      const chosen = await resolveShareItems(patB2cId, ["imaging"], { imaging: [String(signedImg._id)] });
      expect(chosen.imaging.length).toBe(1);

      let blockedUnsigned = false;
      try {
        await resolveShareItems(patB2cId, ["imaging"], { imaging: [String(unsignedImg._id)] });
      } catch (e) {
        if (e.status === 400) blockedUnsigned = true;
      }
      expect(blockedUnsigned).toBe(true);

      const share = await RecordShare.create({
        patientId: patB2cId,
        hospitalId: null,
        qrTokenHash: `t1-hash-${suffix}`,
        qrExpiresAt: new Date(Date.now() + 300000),
        sections: ["imaging", "visits"],
      });
      createdShareIds.push(share._id);

      const shared = await buildSharedRecord(patB2cId, ["imaging", "visits"], {
        shareId: share._id,
        onlyHospitalId: hospitalBId,
      });
      expect((shared.imaging || []).length).toBe(1);
      expect(String(shared.imaging[0]._id)).toBe(String(signedImg._id));

      const streamed = await resolveSharedImagingFile({
        iid: String(signedImg._id),
        sid: String(share._id),
        fp: relUrl,
      });
      expect(streamed.mimeType).toBe("image/png");
      if (streamed.stream?.destroy) streamed.stream.destroy();

      let blockedFile = false;
      try {
        await resolveSharedImagingFile({
          iid: String(unsignedImg._id),
          sid: String(share._id),
          fp: relUrl,
        });
      } catch (e) {
        if (e.status === 404) blockedFile = true;
      }
      expect(blockedFile).toBe(true);
    } finally {
      if (fs.existsSync(fileAbs)) fs.unlinkSync(fileAbs);
    }
  });

  it("D3: Admin doctor CCHN verify UI, SaaS Restore confirm+lock, and atomic SwapRequest double-approval & conflict guards", async () => {
    const usersWeb = readFe("components/AdminUsersView.jsx");
    const usersNative = readFe("components/AdminUsersView.native.jsx");
    expect(usersWeb.includes("['hospital_admin', 'doctor'].includes(selectedUserDetail.role)")).toBe(true);
    expect(usersNative.includes("['hospital_admin', 'doctor'].includes(selectedUserDetail.role)")).toBe(true);

    const opsWeb = readFe("components/SystemOpsView.jsx");
    const opsNative = readFe("components/SystemOpsView.native.jsx");
    const systemOpsCtrl = fs.readFileSync(path.resolve(__dirname, "../modules/hospital/systemOps.controller.js"), "utf8");
    expect(opsWeb.includes("window.confirm(") && opsWeb.includes("if (restoring) return;")).toBe(true);
    expect(opsNative.includes("Xác nhận khôi phục dữ liệu") && opsNative.includes("if (restoring) return;")).toBe(true);
    expect(systemOpsCtrl.includes("acquireDistributedLock(`hospital_restore_${id}`")).toBe(true);

    const schedFe = readFe("screens/StaffSchedulingScreen.js");
    expect(schedFe.includes("const [busyActionId, setBusyActionId] = useState(null);")).toBe(true);

    const baseDate = new Date(Date.now() + 7 * 86400000);
    const { startOfDay: origStart } = getDayRangeVN(baseDate);
    const targetDay = new Date(origStart.getTime() + 2 * 86400000);
    const { startOfDay: targetStart } = getDayRangeVN(targetDay);

    const schOrig = await WorkSchedule.create({
      hospitalId: hospitalAId,
      staffId: doctorId,
      date: origStart,
      shift: "sáng",
      status: "confirmed",
    });
    const schTargetConflict = await WorkSchedule.create({
      hospitalId: hospitalAId,
      staffId: staff2Id,
      date: origStart,
      shift: "sáng",
      status: "confirmed",
    });
    createdScheduleIds.push(schOrig._id, schTargetConflict._id);

    const conflictSwap = await SwapRequest.create({
      hospitalId: hospitalAId,
      requesterId: doctorId,
      scheduleId: schOrig._id,
      targetStaffId: staff2Id,
      targetDate: targetStart,
      reason: "Test trùng ca",
      status: "pending",
    });
    createdSwapIds.push(conflictSwap._id);

    const resConflict = makeMockRes();
    await reviewSwapRequest(
      {
        params: { id: String(conflictSwap._id) },
        user: { id: String(adminId), role: "hospital_admin", hospitalId: String(hospitalAId) },
        body: { status: "approved" },
      },
      resConflict
    );
    expect(resConflict.statusCode).toBe(409);

    // Clear target staff conflict and test atomic concurrent double-approval
    await WorkSchedule.deleteOne({ _id: schTargetConflict._id });
    const reqAdmin = {
      params: { id: String(conflictSwap._id) },
      user: { id: String(adminId), role: "hospital_admin", hospitalId: String(hospitalAId) },
      body: { status: "approved" },
    };
    const r1 = makeMockRes();
    const r2 = makeMockRes();
    await Promise.all([reviewSwapRequest(reqAdmin, r1), reviewSwapRequest(reqAdmin, r2)]);
    const codes = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
    expect(codes[0]).toBe(200);
    expect([400, 409].includes(codes[1])).toBe(true);
    const schAfter = await WorkSchedule.findById(schOrig._id).lean();
    expect(String(schAfter.staffId)).toBe(String(staff2Id));
  });
});
