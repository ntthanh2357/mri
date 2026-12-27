import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { Hospital } from "../modules/hospital/models/hospital.model.js";
import { User } from "../modules/auth/models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { HospitalBed } from "../modules/hospital/models/hospitalBed.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";

import { updateStatus } from "../controllers/visit.controller.js";
import { createKtvImagingResult } from "../modules/imaging/imaging.controller.js";
import { submitMriSafetyCheckService } from "../services/visit.service.js";
import { refundInvoice } from "../modules/billing/invoice.controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FE_SRC = path.resolve(__dirname, "../../../FE/src");
const oid = () => new mongoose.Types.ObjectId();

const makeMockRes = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; },
});

const runInTenant = (hospitalId, fn) =>
  tenantStorage.run({ hospitalId: String(hospitalId), bypassTenancy: false }, fn);

describe("Sprint T4 — 5 Chốt An Toàn Nghiệp Vụ Bệnh Viện Thực Tế (P0–P1)", () => {
  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdImagingIds = [];
  const createdBedIds = [];
  const createdRecordIds = [];

  let hospitalId, doctorId, receptionistId, technicianId, patientId;

  beforeAll(async () => {
    const suffix = Date.now();
    hospitalId = oid();
    doctorId = oid();
    receptionistId = oid();
    technicianId = oid();
    patientId = oid();
    createdHospitalIds.push(hospitalId);
    createdUserIds.push(doctorId, receptionistId, technicianId, patientId);

    await Hospital.create({
      _id: hospitalId,
      name: `BV T4 Real ${suffix}`,
      code: `BVT4${suffix}`,
      status: "active",
      pricing: { examFee: 150000, mriFee: 1500000, aiFee: 200000, maxPatients: 100 },
    });
    await User.insertMany([
      { _id: doctorId, email: `t4_doc_${suffix}@test.local`, passwordHash: "h", role: "doctor", hospitalId, isVerified: true, profile: { name: "BS T4" } },
      { _id: receptionistId, email: `t4_rec_${suffix}@test.local`, passwordHash: "h", role: "receptionist", hospitalId, isVerified: true, profile: { name: "LT T4" } },
      { _id: technicianId, email: `t4_tech_${suffix}@test.local`, passwordHash: "h", role: "technician", hospitalId, isVerified: true, profile: { name: "KTV T4" } },
      { _id: patientId, email: `t4_pat_${suffix}@test.local`, passwordHash: "h", role: "patient", hospitalId, isVerified: true, profile: { name: "BN T4", medicalId: `BNT4${suffix}` } },
    ]);
  });

  afterAll(async () => {
    await MedicalRecord.deleteMany({ _id: { $in: createdRecordIds } }).setOptions({ bypassTenancy: true });
    await HospitalBed.deleteMany({ _id: { $in: createdBedIds } }).setOptions({ bypassTenancy: true });
    await ImagingResult.deleteMany({ _id: { $in: createdImagingIds } }).setOptions({ bypassTenancy: true });
    await Invoice.deleteMany({ _id: { $in: createdInvoiceIds } }).setOptions({ bypassTenancy: true });
    await Visit.deleteMany({ _id: { $in: createdVisitIds } }).setOptions({ bypassTenancy: true });
    await User.deleteMany({ _id: { $in: createdUserIds } });
    await Hospital.deleteMany({ _id: { $in: createdHospitalIds } });
  });

  it("P0-1: RBAC updateStatus chặn receptionist hủy/hoàn tất ca khám (403) nhưng vẫn cho đóng ca (đã đóng)", async () => {
    const vId = oid();
    createdVisitIds.push(vId);
    await Visit.create({ _id: vId, hospitalId, patientId, doctorId, status: "đang chờ" });

    await runInTenant(hospitalId, async () => {
      const resCancel = makeMockRes();
      await updateStatus(
        { params: { id: String(vId) }, user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalId) }, body: { status: "đã hủy" } },
        resCancel
      );
      expect(resCancel.statusCode).toBe(403);

      await Visit.updateOne({ _id: vId }, { $set: { status: "đang khám" } });
      const resComplete = makeMockRes();
      await updateStatus(
        { params: { id: String(vId) }, user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalId) }, body: { status: "hoàn tất" } },
        resComplete
      );
      expect(resComplete.statusCode).toBe(403);
    });
  });

  it("P0-2: createKtvImagingResult chặn nộp ảnh MRI khi lượt khám chưa ở trạng thái đang chụp (409)", async () => {
    const vId = oid();
    createdVisitIds.push(vId);
    await Visit.create({ _id: vId, hospitalId, patientId, doctorId, status: "đang chờ" });

    await runInTenant(hospitalId, async () => {
      const res = makeMockRes();
      await createKtvImagingResult(
        {
          user: { id: String(technicianId), role: "technician", hospitalId: String(hospitalId) },
          body: { visitId: String(vId), patientId: String(patientId), images: ["/uploads/t4_slice.png"] },
        },
        res
      );
      expect(res.statusCode).toBe(409);
      expect(res.body.code).toBe("ERR_VISIT_NOT_IN_SCANNING_STATE");
    });
  });

  it("P1-3: Chặn hoàn tất khi MRI chưa ký hoặc Critical Finding chưa xác nhận; chặn đóng ca khi còn giường occupied hoặc y lệnh miệng chưa ký", async () => {
    const vId = oid();
    const imgId = oid();
    const bedId = oid();
    const recId = oid();
    createdVisitIds.push(vId);
    createdImagingIds.push(imgId);
    createdBedIds.push(bedId);
    createdRecordIds.push(recId);

    await ImagingResult.create({
      _id: imgId,
      hospitalId,
      visitId: vId,
      medicalId: `BNT4-${vId}`,
      patientName: "BN T4",
      procedure: "MRI Sọ não",
      imagingType: "MRI",
      orderDate: new Date(),
      reportDate: new Date(),
      findings: "Chờ đọc",
      conclusion: "Chờ kết luận",
      radiologist: "Chờ ký",
      isSigned: false,
      criticalFinding: { isCritical: true, reason: "Midline shift 8mm", acknowledgedAt: null },
    });
    await Visit.create({
      _id: vId,
      hospitalId,
      patientId,
      doctorId,
      status: "chờ bác sĩ đọc",
      mriOrder: { region: "Não", orderedAt: new Date(), imagingResultId: imgId },
    });

    await runInTenant(hospitalId, async () => {
      const r1 = makeMockRes();
      await updateStatus(
        { params: { id: String(vId) }, user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalId) }, body: { status: "hoàn tất" } },
        r1
      );
      expect(r1.statusCode).toBe(409);
      expect(r1.body.code).toBe("ERR_IMAGING_UNSIGNED");

      await ImagingResult.updateOne({ _id: imgId }, { $set: { isSigned: true } });
      const r2 = makeMockRes();
      await updateStatus(
        { params: { id: String(vId) }, user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalId) }, body: { status: "hoàn tất" } },
        r2
      );
      expect(r2.statusCode).toBe(409);
      expect(r2.body.code).toBe("ERR_CRITICAL_FINDING_UNACKNOWLEDGED");

      await ImagingResult.updateOne({ _id: imgId }, { $set: { "criticalFinding.acknowledgedAt": new Date() } });
      await Visit.updateOne({ _id: vId }, { $set: { status: "hoàn tất" } });

      // Giường nội trú đang chiếm -> chặn đóng ca 409
      await HospitalBed.create({
        _id: bedId,
        hospitalId,
        departmentId: "KUTN",
        bedNumber: `T4-${Date.now()}`,
        status: "occupied",
        currentPatientId: patientId,
        currentVisitId: vId,
      });
      const rBed = makeMockRes();
      await updateStatus(
        { params: { id: String(vId) }, user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalId) }, body: { status: "đã đóng" } },
        rBed
      );
      expect(rBed.statusCode).toBe(409);
      expect(rBed.body.code).toBe("ERR_BED_STILL_OCCUPIED");

      // Giải phóng giường nhưng còn y lệnh miệng chưa ký bổ sung -> chặn 409
      await HospitalBed.updateOne({ _id: bedId }, { $set: { status: "available", currentVisitId: null, currentPatientId: null } });
      await MedicalRecord.create({
        _id: recId,
        hospitalId,
        patientId,
        patientName: "BN T4",
        diagnosis: "U não",
        verbalOrders: [{ orderText: "Tiêm Mannitol 20%", status: "pending_readback", prescribedByDoctorId: doctorId }],
      });
      const rVerbal = makeMockRes();
      await updateStatus(
        { params: { id: String(vId) }, user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalId) }, body: { status: "đã đóng" } },
        rVerbal
      );
      expect(rVerbal.statusCode).toBe(409);
      expect(rVerbal.body.code).toBe("ERR_VERBAL_ORDER_PENDING");
    });

    // FE DoctorWorkQueueScreen: nút Nội trú chuyển sang 'chờ nhập viện'
    const dwqSrc = fs.readFileSync(path.join(FE_SRC, "screens/DoctorWorkQueueScreen.js"), "utf8");
    expect(dwqSrc).toContain("? 'chờ nhập viện'");
  });

  it("P1-4: Bảng kiểm an toàn MRI chặn máy tạo nhịp (400) TRƯỚC khi kiểm tra cổng viện phí (402)", async () => {
    const vId = oid();
    const invId = oid();
    createdVisitIds.push(vId);
    createdInvoiceIds.push(invId);

    await Invoice.create({
      _id: invId,
      hospitalId,
      visitId: vId,
      patientId,
      items: [{ description: "MRI", amount: 1_500_000, type: "mri" }],
      totalAmount: 1_500_000,
      patientPayAmount: 1_500_000,
      status: "chờ thanh toán",
    });
    await Visit.create({
      _id: vId,
      hospitalId,
      patientId,
      doctorId,
      invoiceId: invId,
      status: "chờ chụp",
      visitType: "Ngoại trú",
      mriOrder: { region: "Sọ não", orderedAt: new Date() },
    });

    let caughtErr = null;
    try {
      await runInTenant(hospitalId, () =>
        submitMriSafetyCheckService({
          visitId: vId,
          hospitalId,
          user: { id: String(technicianId), role: "technician", hospitalId: String(hospitalId), profile: { name: "KTV T4" } },
          checklistData: { hasPacemakerOrMetal: true, hasClaustrophobia: false, hasKidneyDisease: false, isPregnant: false, passed: true },
        })
      );
    } catch (err) {
      caughtErr = err;
    }
    expect(caughtErr).toBeTruthy();
    expect(caughtErr.statusCode).toBe(400);
  });

  it("P1-5: Cho phép hoàn toàn bộ tiền tạm ứng trên hóa đơn 'thanh toán một phần' (đúng số paidAmount)", async () => {
    const invId = oid();
    createdInvoiceIds.push(invId);
    await Invoice.create({
      _id: invId,
      hospitalId,
      patientId,
      items: [{ description: "Chụp MRI", amount: 1_500_000, quantity: 1, type: "mri" }],
      totalAmount: 1_500_000,
      patientPayAmount: 1_500_000,
      paidAmount: 400_000,
      status: "thanh toán một phần",
      paymentMethod: "chuyển khoản",
    });

    await runInTenant(hospitalId, async () => {
      const res = makeMockRes();
      await refundInvoice(
        {
          params: { id: String(invId) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalId) },
          body: { refundReason: "Bệnh nhân hủy chụp MRI do mang máy tạo nhịp" },
        },
        res
      );
      expect(res.statusCode).toBe(200);
      const updated = await Invoice.findById(invId).lean();
      expect(updated.status).toBe("hoàn trả");
      expect(updated.refundAmount).toBe(400_000);
    });
  });
});

