import fs from "fs";
import path from "path";
import { Readable } from "stream";
import { fileURLToPath, pathToFileURL } from "url";
import mongoose from "mongoose";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";
import { Consultation } from "../modules/emr/models/consultation.model.js";
import { ConsentForm } from "../models/consentForm.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { AiJob } from "../modules/imaging/models/aiJob.model.js";
import { MriRoom } from "../modules/hospital/models/mriRoom.model.js";
import { MriSlot } from "../modules/hospital/models/mriSlot.model.js";
import { PeerReview } from "../models/peerReview.model.js";
import { QueueTicket } from "../models/queueTicket.model.js";
import { QueueCounter } from "../models/queueCounter.model.js";
import { PatientProfile } from "../models/patientProfile.model.js";
import { ScannedDocument, ScanUsage, ScanConsent } from "../models/scannedDocument.model.js";
import { approveTumorBoard } from "../modules/emr/emr.controller.js";
import { createImagingResult } from "../modules/imaging/imaging.controller.js";
import { autoScheduleSlot, releaseRoom } from "../modules/hospital/mriRoom.controller.js";
import { flagForPeerReview, finalizePeerReview } from "../controllers/peerReview.controller.js";
import { takeTicket, callNext, listToday, todayKey } from "../services/queueTicket.service.js";
import { getIdentity } from "../controllers/patientRecord.controller.js";
import { scanDocument, grantScanConsent, SCAN_CONSENT_VERSION, MAX_DOCS } from "../services/scannedDocument.service.js";
import { getAiTrainingStats } from "../modules/hospital/admin.controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(__dirname, "..");
const FE_SRC = path.resolve(BE_SRC, "../../FE/src");

const oid = () => new mongoose.Types.ObjectId();

const makeMockRes = () => {
  const headers = {};
  return {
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
    send(payload) {
      this.body = payload;
      return this;
    },
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
  };
};

const runInTenant = (hospitalId, fn) =>
  tenantStorage.run({ hospitalId: String(hospitalId), bypassTenancy: false }, fn);

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const NORMALIZED = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xdb]), Buffer.alloc(40, 7)]);

const makeFakeStorage = () => {
  const files = new Map();
  let seq = 0;
  return {
    files,
    putFile: async (args) => {
      const fileId = `f4_file_${++seq}`;
      files.set(fileId, args);
      return { fileId };
    },
    getFileStream: async (fileId) => ({
      stream: Readable.from([files.get(fileId)?.buffer || Buffer.alloc(0)]),
      file: files.get(fileId),
    }),
    deleteFile: async (fileId) => {
      files.delete(fileId);
    },
  };
};

describe("Sprint F4 — Clinical, EMR, Media & Admin FE↔BE Parity (P1 Real Runtime)", () => {
  const hospitalA = oid();
  const hospitalB = oid();
  const deptHeadId = oid();
  const doctor1Id = oid();
  const doctor2Id = oid();
  const techId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdRecordIds = [];
  const createdConsultIds = [];
  const createdConsentIds = [];
  const createdImagingIds = [];
  const createdAiJobIds = [];
  const createdRoomIds = [];
  const createdSlotIds = [];
  const createdPeerReviewIds = [];
  const createdProfileIds = [];
  const createdScannedDocPatientIds = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    await Hospital.collection.insertMany([
      { _id: hospitalA, name: "Bệnh viện F4 A", code: `F4A-${oid()}`, isActive: true, createdAt: new Date(), updatedAt: new Date() },
      { _id: hospitalB, name: "Bệnh viện F4 B", code: `F4B-${oid()}`, isActive: true, createdAt: new Date(), updatedAt: new Date() },
    ]);
    createdHospitalIds.push(hospitalA, hospitalB);

    await User.insertMany([
      {
        _id: deptHeadId,
        email: `f4_head_${oid()}@test.local`,
        passwordHash: "x",
        role: "department_head",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "Trưởng khoa F4" },
      },
      {
        _id: doctor1Id,
        email: `f4_doc1_${oid()}@test.local`,
        passwordHash: "x",
        role: "doctor",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "Bác sĩ F4 1" },
      },
      {
        _id: doctor2Id,
        email: `f4_doc2_${oid()}@test.local`,
        passwordHash: "x",
        role: "radiologist",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "BS CĐHA F4 2" },
      },
      {
        _id: techId,
        email: `f4_tech_${oid()}@test.local`,
        passwordHash: "x",
        role: "technician",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "KTV F4" },
      },
    ]);
    createdUserIds.push(deptHeadId, doctor1Id, doctor2Id, techId);
  });

  afterAll(async () => {
    await QueueTicket.collection.deleteMany({ hospitalId: hospitalA });
    await QueueCounter.collection.deleteMany({ hospitalId: hospitalA });
    if (createdScannedDocPatientIds.length) {
      await ScannedDocument.collection.deleteMany({ patientId: { $in: createdScannedDocPatientIds } });
      await ScanUsage.collection.deleteMany({ patientId: { $in: createdScannedDocPatientIds } });
      await ScanConsent.collection.deleteMany({ patientId: { $in: createdScannedDocPatientIds } });
    }
    if (createdProfileIds.length) await PatientProfile.collection.deleteMany({ _id: { $in: createdProfileIds } });
    if (createdPeerReviewIds.length) await PeerReview.collection.deleteMany({ _id: { $in: createdPeerReviewIds } });
    if (createdSlotIds.length) await MriSlot.collection.deleteMany({ _id: { $in: createdSlotIds } });
    if (createdRoomIds.length) await MriRoom.collection.deleteMany({ _id: { $in: createdRoomIds } });
    if (createdAiJobIds.length) await AiJob.collection.deleteMany({ _id: { $in: createdAiJobIds } });
    if (createdImagingIds.length) await ImagingResult.collection.deleteMany({ _id: { $in: createdImagingIds } });
    if (createdConsentIds.length) await ConsentForm.collection.deleteMany({ _id: { $in: createdConsentIds } });
    if (createdConsultIds.length) await Consultation.collection.deleteMany({ _id: { $in: createdConsultIds } });
    if (createdRecordIds.length) await MedicalRecord.collection.deleteMany({ _id: { $in: createdRecordIds } });
    if (createdVisitIds.length) await Visit.collection.deleteMany({ _id: { $in: createdVisitIds } });
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } });
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } });
  });

  it("CL-22: approveTumorBoard scopes patient lookup to hospitalId, resets mriSafetyChecklist on contrast upgrade & creates ContrastConsent", async () => {
    const sharedMedId = `BN-F4-DUP-${String(oid()).slice(-6)}`;
    const ptB = await User.create({
      email: `f4_ptB_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: hospitalB,
      isVerified: true,
      profile: { name: "BN Bệnh viện B", medicalId: sharedMedId },
    });
    const ptA = await User.create({
      email: `f4_ptA_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: hospitalA,
      isVerified: true,
      profile: { name: "BN Bệnh viện A", medicalId: sharedMedId },
    });
    createdUserIds.push(ptB._id, ptA._id);

    // Tạo lượt khám của viện B (không được phép khớp) và lượt khám của viện A đã qua sàng lọc không cản quang
    const visitB = await Visit.create({
      hospitalId: hospitalB,
      patientId: ptB._id,
      status: "đang khám",
    });
    const visitA = await Visit.create({
      hospitalId: hospitalA,
      patientId: ptA._id,
      status: "chờ hội chẩn",
      mriOrder: { region: "Sọ não", withContrast: false },
      mriSafetyChecklist: { isScreened: true, passed: true, hasPacemakerOrMetal: false, screenedBy: "KTV cũ", screenedAt: new Date() },
    });
    createdVisitIds.push(visitB._id, visitA._id);

    const record = await MedicalRecord.create({
      hospitalId: hospitalA,
      patientId: sharedMedId,
      patientName: "BN Bệnh viện A",
      age: 45,
      gender: "Nữ",
      diagnosis: "U màng não",
      doctorInCharge: "Bác sĩ F4 1",
    });
    const consult = await Consultation.create({
      hospitalId: hospitalA,
      medicalRecordId: record._id,
      clinicalSummary: "Tổn thương nền sọ",
      diagnosis: "U màng não",
      treatmentConclusion: "Phẫu thuật bóc u",
      consultationType: "tumor_board",
    });
    createdRecordIds.push(record._id);
    createdConsultIds.push(consult._id);

    const res = makeMockRes();
    await runInTenant(hospitalA, () =>
      approveTumorBoard(
        {
          params: { id: String(consult._id) },
          user: { id: String(deptHeadId), role: "department_head", hospitalId: String(hospitalA), profile: { name: "Trưởng khoa F4" } },
          body: { scheduledSurgeryDate: new Date(Date.now() + 86400_000).toISOString() },
        },
        res
      )
    );
    expect(res.statusCode).toBe(200);

    const updatedVisitA = await Visit.findById(visitA._id).setOptions({ bypassTenancy: true }).lean();
    expect(updatedVisitA.status).toBe("chờ chụp sau phẫu thuật");
    expect(updatedVisitA.mriOrder.withContrast).toBe(true);
    expect(updatedVisitA.mriSafetyChecklist.passed).toBe(false);
    expect(updatedVisitA.mriSafetyChecklist.isScreened).toBe(false);

    const unchangedVisitB = await Visit.findById(visitB._id).setOptions({ bypassTenancy: true }).lean();
    expect(unchangedVisitB.status).toBe("đang khám");

    const consent = await ConsentForm.findOne({ visitId: visitA._id, hospitalId: hospitalA }).setOptions({ bypassTenancy: true }).lean();
    expect(Boolean(consent?._id)).toBe(true);
    if (consent?._id) createdConsentIds.push(consent._id);
  });

  it("CL-15: createImagingResult does not strand visit at 'chờ kết quả AI' without an active AiJob", async () => {
    const pt = oid();
    const visitNoJob = await Visit.create({
      hospitalId: hospitalA,
      patientId: pt,
      status: "đang chụp",
      mriOrder: { region: "Sọ não", requestAiAnalysis: true },
    });
    const visitWithJob = await Visit.create({
      hospitalId: hospitalA,
      patientId: pt,
      status: "đang chụp",
      mriOrder: { region: "Sọ não", requestAiAnalysis: true },
    });
    createdVisitIds.push(visitNoJob._id, visitWithJob._id);

    const job = await AiJob.create({
      hospitalId: hospitalA,
      visitId: visitWithJob._id,
      status: "queued",
      triggeredBy: techId,
    });
    createdAiJobIds.push(job._id);

    const baseBody = {
      medicalId: `BN-CL15-${oid()}`,
      patientName: "BN CL15",
      orderDate: new Date().toISOString(),
      procedure: "MRI Sọ não",
      findings: "Chưa có nhận xét chính thức",
      conclusion: "Chờ bác sĩ đọc",
      radiologist: "BS CĐHA F4",
      reportDate: new Date().toISOString(),
      imagingType: "MRI",
      images: [],
    };

    const res1 = makeMockRes();
    await runInTenant(hospitalA, () =>
      createImagingResult(
        { body: { ...baseBody, visitId: String(visitNoJob._id) }, user: { id: String(techId), role: "technician", hospitalId: String(hospitalA) } },
        res1
      )
    );
    expect(res1.statusCode).toBe(201);
    if (res1.body?.data?._id) createdImagingIds.push(res1.body.data._id);
    const v1After = await Visit.findById(visitNoJob._id).setOptions({ bypassTenancy: true }).lean();
    expect(v1After.status).toBe("chờ bác sĩ đọc");

    const res2 = makeMockRes();
    await runInTenant(hospitalA, () =>
      createImagingResult(
        { body: { ...baseBody, visitId: String(visitWithJob._id) }, user: { id: String(techId), role: "technician", hospitalId: String(hospitalA) } },
        res2
      )
    );
    expect(res2.statusCode).toBe(201);
    if (res2.body?.data?._id) createdImagingIds.push(res2.body.data._id);
    const v2After = await Visit.findById(visitWithJob._id).setOptions({ bypassTenancy: true }).lean();
    expect(v2After.status).toBe("chờ kết quả AI");
  });

  it("CL-14: autoScheduleSlot rejects terminal visits, falls back across active rooms, and releaseRoom avoids orphaned AI status", async () => {
    const pt = oid();
    const visitTerminal = await Visit.create({ hospitalId: hospitalA, patientId: pt, status: "hoàn tất" });
    const visitActive = await Visit.create({ hospitalId: hospitalA, patientId: pt, status: "đang khám" });
    const visitScan = await Visit.create({
      hospitalId: hospitalA,
      patientId: pt,
      status: "đang chụp",
      mriOrder: { region: "Sọ não", requestAiAnalysis: true },
    });
    createdVisitIds.push(visitTerminal._id, visitActive._id, visitScan._id);

    // Room 1 có 0 slot nhưng giờ đóng cửa 00:05 đã qua; Room 2 có 1 slot và mở tới 23:55
    const futureDate = new Date(Date.now() + 86400_000 * 2).toISOString();
    const { startOfDay } = await import("../utils/date.util.js").then((m) => m.getDayRangeVN(futureDate));
    // Chọn ngày hôm nay nếu còn sớm hoặc dùng preferredDate với Room 1 đóng 00:05 -> vượt quá dayEndCloseMs của hôm nay khi past < startOfDay+5m!
    // Để không phụ thuộc giờ trong ngày, test today (past/closed: 00:01-00:05) vs Room 2: 23:00-23:59 hoặc futureDate với Room 1 operatingHours 07:00-07:10 (slot 30p -> candidateEnd > dayEndCloseMs!)
    const closedRoom = await MriRoom.create({
      hospitalId: hospitalA,
      name: "Phòng MRI ClosedWindow F4",
      status: "active",
      maxSlotsPerDay: 10,
      slotDurationMinutes: 30,
      operatingHours: { start: "07:00", end: "07:10" },
    });
    const openRoom = await MriRoom.create({
      hospitalId: hospitalA,
      name: "Phòng MRI OpenWindow F4",
      status: "active",
      maxSlotsPerDay: 10,
      slotDurationMinutes: 30,
      operatingHours: { start: "08:00", end: "22:00" },
    });
    createdRoomIds.push(closedRoom._id, openRoom._id);

    // Tạo 1 slot ở openRoom để openRoom có count=1 > closedRoom count=0 (closedRoom sẽ được xét trước rồi fallback sang openRoom!)
    const existingOpenSlot = await MriSlot.create({
      hospitalId: hospitalA,
      roomId: openRoom._id,
      visitId: visitScan._id,
      patientId: pt,
      startTime: new Date(startOfDay.getTime() + 8 * 3600_000),
      endTime: new Date(startOfDay.getTime() + 8.5 * 3600_000),
      status: "in_progress",
    });
    createdSlotIds.push(existingOpenSlot._id);

    // 1. Terminal visit bị chặn 400
    const termRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      autoScheduleSlot(
        { body: { visitId: String(visitTerminal._id), preferredDate: futureDate }, user: { id: String(techId), role: "technician", hospitalId: String(hospitalA) } },
        termRes
      )
    );
    expect(termRes.statusCode).toBe(400);

    // 2. Fallback từ closedRoom (count=0 nhưng slotDuration 30m > window 07:00-07:10) sang openRoom
    const schedRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      autoScheduleSlot(
        { body: { visitId: String(visitActive._id), preferredDate: futureDate }, user: { id: String(techId), role: "technician", hospitalId: String(hospitalA) } },
        schedRes
      )
    );
    expect(schedRes.statusCode).toBe(201);
    expect(String(schedRes.body?.data?.room?.id)).toBe(String(openRoom._id));
    if (schedRes.body?.data?.slot?._id) createdSlotIds.push(schedRes.body.data.slot._id);

    // 3. releaseRoom khi không có active AiJob chuyển sang 'chờ bác sĩ đọc'
    const relRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      releaseRoom(
        { params: { slotId: String(existingOpenSlot._id) }, user: { id: String(techId), role: "technician", hospitalId: String(hospitalA) } },
        relRes
      )
    );
    expect(relRes.statusCode).toBe(200);
    const vScanAfter = await Visit.findById(visitScan._id).setOptions({ bypassTenancy: true }).lean();
    expect(vScanAfter.status).toBe("chờ bác sĩ đọc");
  });

  it("CL-21: peerReview blocks signedByDoctorId when no Assignment exists (both flag and finalize)", async () => {
    const img = await ImagingResult.create({
      hospitalId: hospitalA,
      medicalId: `BN-PR-${oid()}`,
      patientName: "BN PR",
      orderDate: new Date(),
      procedure: "MRI",
      findings: "Tổn thương trán",
      conclusion: "Theo dõi u",
      radiologist: "Bác sĩ F4 1",
      reportDate: new Date(),
      imagingType: "MRI",
      signedByDoctorId: doctor1Id,
      isSigned: true,
    });
    createdImagingIds.push(img._id);

    // Không có Assignment: doctor2 yêu cầu bình duyệt -> primaryDoctorId phải là signer doctor1Id
    const flagRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      flagForPeerReview(
        {
          body: { imagingResultId: String(img._id), requestType: "manual" },
          user: { id: String(doctor2Id), role: "radiologist", hospitalId: String(hospitalA) },
        },
        flagRes
      )
    );
    expect(flagRes.statusCode).toBe(201);
    const review = flagRes.body?.data?.peerReview;
    expect(Boolean(review?._id)).toBe(true);
    createdPeerReviewIds.push(review._id);
    expect(String(review.primaryDoctorId)).toBe(String(doctor1Id));

    // Giả lập có reading đã nộp để thử finalize
    await PeerReview.updateOne(
      { _id: review._id },
      { $push: { readings: { reviewerId: doctor2Id, conclusion: "Đồng ý", submittedAt: new Date() } }, $set: { status: "awaiting_final" } }
    ).setOptions({ bypassTenancy: true });

    // doctor1Id (người ký kết quả) không thể tự finalize (kể cả khi bỏ qua primaryDoctorId hay giữ nguyên)
    const selfFinalRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      finalizePeerReview(
        {
          params: { id: String(review._id) },
          body: { finalConclusion: "Tự chốt" },
          user: { id: String(doctor1Id), role: "doctor", hospitalId: String(hospitalA) },
        },
        selfFinalRes
      )
    );
    expect(selfFinalRes.statusCode).toBe(403);
  });

  it("CL-26 & W3-10: listToday exposes cursor and getIdentity merges User.profile.name", async () => {
    const pt = await User.create({
      email: `f4_pt_w310_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: hospitalA,
      isVerified: true,
      profile: { name: "Nguyễn Thị Hồng Nhung" },
    });
    createdUserIds.push(pt._id);

    await takeTicket(pt._id, hospitalA, new Date());
    await callNext(hospitalA, new Date());
    const todayData = await runInTenant(hospitalA, () => listToday(hospitalA, new Date()));
    expect(typeof todayData.cursor).toBe("number");
    expect(todayData.cursor >= 1).toBe(true);

    // W3-10: PatientProfile không có trường name riêng → vẫn lấy từ User.profile.name
    const prof = await PatientProfile.create({ userId: pt._id });
    createdProfileIds.push(prof._id);

    const idRes = makeMockRes();
    await getIdentity({ user: { id: String(pt._id), role: "patient" }, query: {}, body: {} }, idRes, (e) => { throw e; });
    expect(idRes.statusCode).toBe(200);
    expect(idRes.body?.data?.name).toBe("Nguyễn Thị Hồng Nhung");
    expect(idRes.body?.data?.fullName).toBe("Nguyễn Thị Hồng Nhung");
  });

  it("W3-14: scanDocument with replaceDocId preserves existing document on OCR failure and replaces atomically on success at 30-doc cap", async () => {
    const ptId = oid();
    createdScannedDocPatientIds.push(ptId);
    const storage = makeFakeStorage();
    await grantScanConsent(ptId, SCAN_CONSENT_VERSION);

    // Chèn đủ 30 giấy tờ
    const batchDocs = Array.from({ length: MAX_DOCS }, (_, idx) => ({
      patientId: ptId,
      hospitalId: hospitalA,
      title: `Giấy tờ ${idx + 1}`,
      text: `Nội dung ${idx + 1}`,
      fileId: `old_f_${idx + 1}`,
      mimeType: "image/jpeg",
    }));
    const inserted = await ScannedDocument.insertMany(batchDocs);
    const targetDocId = inserted[0]._id;

    // 1. Quét lại thất bại POOR_QUALITY -> giấy tờ cũ vẫn nguyên 30/30
    let poorErr = null;
    try {
      await scanDocument(
        { patientId: ptId, hospitalId: hospitalA, buffer: JPEG, autocrop: false, replaceDocId: String(targetDocId) },
        {
          storage,
          ocr: async () => {
            throw Object.assign(new Error("poor"), { code: "POOR_QUALITY", reasons: ["blurry"] });
          },
        }
      );
    } catch (e) {
      poorErr = e;
    }
    expect(poorErr?.code).toBe("POOR_QUALITY");
    const stillOld = await ScannedDocument.findById(targetDocId).lean();
    expect(Boolean(stillOld)).toBe(true);

    // 2. Quét lại thành công -> tạo bản mới và thay bản cũ, tổng giữ nguyên 30
    const swapRes = await scanDocument(
      { patientId: ptId, hospitalId: hospitalA, buffer: JPEG, autocrop: false, replaceDocId: String(targetDocId) },
      {
        storage,
        ocr: async () => ({ title: "Bản quét mới", text: "Chữ rõ nét", image: NORMALIZED, failed: false }),
      }
    );
    expect(swapRes.replaced).toBe(true);
    const countAfter = await ScannedDocument.countDocuments({ patientId: ptId });
    expect(countAfter).toBe(MAX_DOCS);
    const removedOld = await ScannedDocument.findById(targetDocId).lean();
    expect(removedOld).toBeNull();
  });

  it("NEW-AUTH-02: getAiTrainingStats strips /predict from AI_SERVER_URL so Docker hits /training-stats", async () => {
    const prevUrl = process.env.AI_SERVER_URL;
    const prevFetch = globalThis.fetch;
    let requestedUrl = null;
    process.env.AI_SERVER_URL = "http://ai-service:8000/predict";
    globalThis.fetch = async (url) => {
      requestedUrl = String(url);
      return { ok: true, json: async () => ({ total: 5, approved: 4, corrected: 1, accuracy: 80 }) };
    };
    try {
      const res = makeMockRes();
      await getAiTrainingStats({}, res);
      expect(res.statusCode).toBe(200);
      expect(requestedUrl).toBe("http://ai-service:8000/training-stats");
      expect(res.body?.stats?.total).toBe(5);
    } finally {
      if (prevUrl === undefined) delete process.env.AI_SERVER_URL;
      else process.env.AI_SERVER_URL = prevUrl;
      globalThis.fetch = prevFetch;
    }
  });

  it("W5-24, W5-21, NEW-W5-03/04/05, CL-24, AUTH-19 FE checks", async () => {
    const { buildStaffTasks } = await import(pathToFileURL(path.join(FE_SRC, "utils/staffTasks.js")).href);
    const labTasks = buildStaffTasks("lab_technician", { visits: [{ status: "đang chờ" }], emr: [{ _id: "1" }] });
    expect(labTasks.map((t) => t.key)).toEqual(["lab_pending", "lab_emr"]);

    const doctorHome = fs.readFileSync(path.join(FE_SRC, "components/staff/DoctorHome.js"), "utf8");
    expect(doctorHome).toContain("kpis: ['lab_pending', 'lab_emr']");
    expect(doctorHome).toContain("defaultTab: 'lab'");

    const sched = fs.readFileSync(path.join(FE_SRC, "screens/StaffSchedulingScreen.js"), "utf8");
    expect(sched).toContain("timeZone: 'Asia/Ho_Chi_Minh'");
    for (const r of ["department_head", "radiologist", "lab_technician", "pharmacist"]) {
      expect(sched).toContain(r);
    }

    const staffHome = fs.readFileSync(path.join(FE_SRC, "controllers/useStaffHome.js"), "utf8");
    expect(staffHome).toContain("timeZone: 'Asia/Ho_Chi_Minh'");

    const dt = fs.readFileSync(path.join(FE_SRC, "components/patientDetail/DischargeTransferTab.jsx"), "utf8");
    expect(dt).toContain("ai.class_name");
    expect(dt).toContain("ai.confidence <= 1 ? ai.confidence * 100 : ai.confidence");
    expect(dt).toContain("['VERIFIED', 'COMPLETED'].includes(o.status)");
    expect(dt).toContain("canCreateClinicalDoc");

    const dpl = fs.readFileSync(path.join(FE_SRC, "screens/DoctorPatientListScreen.js"), "utf8");
    expect(dpl).toContain("qs.set('search', searchText)");
    expect(dpl).toContain("totalPages");

    const triage = fs.readFileSync(path.join(FE_SRC, "screens/NurseTriageScreen.js"), "utf8");
    expect(triage).toContain("t.number <= cursor");

    const usersWeb = fs.readFileSync(path.join(FE_SRC, "components/AdminUsersView.jsx"), "utf8");
    expect(usersWeb).toContain("assetUrl(selectedUserDetail.profile.photoUrl, Config.API_URL)");
    expect(usersWeb).toContain("HOSPITAL_CENTRIC_ROLES");

    const usersNative = fs.readFileSync(path.join(FE_SRC, "components/AdminUsersView.native.jsx"), "utf8");
    expect(usersNative).toContain("cleanPhoneField");
    expect(usersNative).toContain("department_head");
  });
});
