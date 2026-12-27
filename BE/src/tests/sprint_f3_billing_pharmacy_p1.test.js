import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import mongoose from "mongoose";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { FEATURES } from "../config/features.config.js";
import { acquireDistributedLock, releaseDistributedLock } from "../models/systemLock.model.js";
import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { BhytInfo } from "../modules/billing/models/bhytInfo.model.js";
import { Drug } from "../modules/pharmacy/models/drug.model.js";
import { Prescription } from "../modules/pharmacy/models/prescription.model.js";
import { LabOrder } from "../modules/laboratory/models/labOrder.model.js";
import { toPatientInvoice, listPatientInvoices } from "../services/patientInvoice.service.js";
import {
  createAndPayInvoice,
  payInvoice,
  createPayOSPayment,
  recordBankTransfer,
} from "../modules/billing/invoice.controller.js";
import { exportRevenueCSV } from "../modules/hospital/admin.controller.js";
import {
  dispensePrescription,
  getPharmacyQueue,
  getDoctorOverrideStats,
} from "../modules/pharmacy/drug.controller.js";
import { getPatientLabOrders } from "../controllers/patient.controller.js";
import drugRoutes from "../modules/pharmacy/drug.routes.js";
import transferRoutes from "../routes/transfer.routes.js";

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
    getHeaders() {
      return headers;
    },
  };
};

const runInTenant = (hospitalId, fn) =>
  tenantStorage.run({ hospitalId: String(hospitalId), bypassTenancy: false }, fn);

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
  const middlewaresOnly = layer.route.stack.slice(0, -1).map((s) => s.handle);
  const stack = [...globalMiddlewares, ...middlewaresOnly];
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

describe("Sprint F3 — Billing & Pharmacy/LIS Functional Integrity (P1 Real Runtime)", () => {
  const hospitalA = oid();
  const doctorId = oid();
  const receptionistId = oid();
  const pharmacistId = oid();
  const patientId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdBhytIds = [];
  const createdDrugIds = [];
  const createdPrescriptionIds = [];
  const createdLabIds = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    await Hospital.collection.insertOne({
      _id: hospitalA,
      name: "Bệnh viện F3",
      code: `F3-${oid()}`,
      isActive: true,
      pricing: { examFee: 200_000, mriFee: 1_500_000, aiFee: 200_000 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdHospitalIds.push(hospitalA);

    await User.insertMany([
      {
        _id: doctorId,
        email: `f3_doc_${oid()}@test.local`,
        passwordHash: "x",
        role: "doctor",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "BS F3 Test" },
      },
      {
        _id: receptionistId,
        email: `f3_rec_${oid()}@test.local`,
        passwordHash: "x",
        role: "receptionist",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "Lễ tân F3 Test" },
      },
      {
        _id: pharmacistId,
        email: `f3_pharm_${oid()}@test.local`,
        passwordHash: "x",
        role: "pharmacist",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "Dược sĩ F3 Test" },
      },
      {
        _id: patientId,
        email: `f3_pt_${oid()}@test.local`,
        passwordHash: "x",
        role: "patient",
        hospitalId: hospitalA,
        isVerified: true,
        profile: { name: "Bệnh nhân F3 Test", medicalId: `BN-F3-${String(patientId).slice(-6)}` },
      },
    ]);
    createdUserIds.push(doctorId, receptionistId, pharmacistId, patientId);
  });

  afterAll(async () => {
    if (createdLabIds.length) await LabOrder.collection.deleteMany({ _id: { $in: createdLabIds } });
    if (createdPrescriptionIds.length) await Prescription.collection.deleteMany({ _id: { $in: createdPrescriptionIds } });
    if (createdDrugIds.length) await Drug.collection.deleteMany({ _id: { $in: createdDrugIds } });
    if (createdInvoiceIds.length) await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } });
    if (createdBhytIds.length) await BhytInfo.collection.deleteMany({ _id: { $in: createdBhytIds } });
    if (createdVisitIds.length) await Visit.collection.deleteMany({ _id: { $in: createdVisitIds } });
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } });
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } });
  });

  it("BILL-21: toPatientInvoice handles Mongoose default insuranceCoverage.isCovered:false without masking invoice BHYT", async () => {
    const pt = oid();
    const inv = await Invoice.create({
      hospitalId: hospitalA,
      patientId: pt,
      totalAmount: 1_000_000,
      patientPayAmount: 200_000,
      status: "chờ thanh toán",
      items: [{ description: "Khám thần kinh F3", amount: 1_000_000, type: "exam" }],
      bhytInfo: { cardNumber: "DN4790000099999", coverageRate: 80, bhytAmount: 800_000, patientCopayAmount: 200_000 },
    });
    createdInvoiceIds.push(inv._id);

    // Mongoose schema mặc định điền insuranceCoverage.isCovered = false trên subdocument item
    expect(inv.items[0].insuranceCoverage.isCovered).toBe(false);
    const dto = toPatientInvoice(inv.toObject());
    expect(dto.items[0].covered).toBe(true);
    expect(dto.items[0].insuranceAmount).toBe(800_000);
    expect(dto.items[0].patientAmount).toBe(200_000);

    // Hóa đơn không có BHYT vẫn trả covered: false
    const plainInv = await Invoice.create({
      hospitalId: hospitalA,
      patientId: pt,
      totalAmount: 300_000,
      patientPayAmount: 300_000,
      status: "chờ thanh toán",
      items: [{ description: "Khám dịch vụ", amount: 300_000, type: "exam" }],
    });
    createdInvoiceIds.push(plainInv._id);
    const plainDto = toPatientInvoice(plainInv.toObject());
    expect(plainDto.items[0].covered).toBe(false);
    expect(plainDto.items[0].insuranceAmount).toBe(0);
  });

  it("BILL-15: patientInvoice, payInvoice and recordBankTransfer support 'thanh toán một phần' and persist paidAmount", async () => {
    const pt = oid();
    const visit1 = await Visit.create({
      hospitalId: hospitalA,
      patientId: pt,
      reason: "Tái khám partial pay",
      status: "đang khám",
    });
    const visit2 = await Visit.create({
      hospitalId: hospitalA,
      patientId: pt,
      reason: "Tái khám bank partial pay",
      status: "đang khám",
    });
    createdVisitIds.push(visit1._id, visit2._id);

    const invPending = await Invoice.create({
      hospitalId: hospitalA,
      patientId: pt,
      totalAmount: 500_000,
      patientPayAmount: 500_000,
      status: "chờ thanh toán",
      items: [{ description: "Dịch vụ A", amount: 500_000, type: "exam" }],
    });
    const invPartial1 = await Invoice.create({
      hospitalId: hospitalA,
      patientId: pt,
      visitId: visit1._id,
      totalAmount: 1_000_000,
      patientPayAmount: 1_000_000,
      paidAmount: 400_000,
      status: "thanh toán một phần",
      items: [{ description: "Chụp MRI phần còn lại", amount: 1_000_000, type: "mri" }],
    });
    const invPartial2 = await Invoice.create({
      hospitalId: hospitalA,
      patientId: pt,
      visitId: visit2._id,
      totalAmount: 900_000,
      patientPayAmount: 900_000,
      paidAmount: 300_000,
      status: "thanh toán một phần",
      items: [{ description: "Dịch vụ B", amount: 900_000, type: "exam" }],
    });
    createdInvoiceIds.push(invPending._id, invPartial1._id, invPartial2._id);

    // 1. listPatientInvoices tính tổng còn phải trả gồm phần dư của hóa đơn 'thanh toán một phần'
    const summary = await listPatientInvoices(pt);
    expect(summary.unpaidTotal).toBe(500_000 + 600_000 + 600_000);
    const partialView = summary.invoices.find((i) => i._id === String(invPartial1._id));
    expect(partialView.paidAmount).toBe(400_000);
    expect(partialView.remainingAmount).toBe(600_000);

    // 2. payInvoice thu tiếp phần còn lại trên hóa đơn 'thanh toán một phần' và ghi paidAmount
    const payRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      payInvoice(
        {
          params: { id: String(invPartial1._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalA), profile: { name: "Lễ tân F3" } },
          body: { paymentMethod: "tiền mặt" },
        },
        payRes
      )
    );
    expect(payRes.statusCode).toBe(200);
    const saved1 = await Invoice.findById(invPartial1._id).setOptions({ bypassTenancy: true }).lean();
    expect(saved1.status).toBe("đã thanh toán");
    expect(saved1.paidAmount).toBe(1_000_000);

    // 3. recordBankTransfer không gán cờ duplicatePayment cho 'thanh toán một phần' & kiểm tra đủ phần còn thiếu (600k)
    const shortRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      recordBankTransfer(
        {
          params: { id: String(invPartial2._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalA) },
          body: { reference: "FT-SHORT-F3", amount: 500_000 },
        },
        shortRes
      )
    );
    expect(shortRes.statusCode).toBe(400);

    const okRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      recordBankTransfer(
        {
          params: { id: String(invPartial2._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalA) },
          body: { reference: `FT-OK-F3-${oid()}`, amount: 600_000, note: "Thu nốt phần còn lại" },
        },
        okRes
      )
    );
    expect(okRes.statusCode).toBe(200);
    expect(Boolean(okRes.body?.duplicate)).toBe(false);
    const saved2 = await Invoice.findById(invPartial2._id).setOptions({ bypassTenancy: true }).lean();
    expect(saved2.status).toBe("đã thanh toán");
    expect(saved2.paidAmount).toBe(900_000);
    expect(Boolean(saved2.duplicatePayment?.flagged)).toBe(false);
  });

  it("BILL-08: createPayOSPayment rejects concurrent calls with 409 PAYOS_CREATE_IN_PROGRESS and uses atomic $push", async () => {
    const inv = await Invoice.create({
      hospitalId: hospitalA,
      patientId,
      totalAmount: 350_000,
      patientPayAmount: 350_000,
      status: "chờ thanh toán",
      items: [{ description: "Khám PayOS lock", amount: 350_000, type: "exam" }],
    });
    createdInvoiceIds.push(inv._id);

    const lockKey = `payos_create_${String(inv._id)}`;
    const holderLock = await acquireDistributedLock(lockKey, { ttlSeconds: 30, holder: "f3-test-holder" });
    expect(holderLock.acquired).toBe(true);

    const prevEnv = {
      id: process.env.PAYOS_CLIENT_ID,
      key: process.env.PAYOS_API_KEY,
      cs: process.env.PAYOS_CHECKSUM_KEY,
    };
    process.env.PAYOS_CLIENT_ID = "dummy-client";
    process.env.PAYOS_API_KEY = "dummy-key";
    process.env.PAYOS_CHECKSUM_KEY = "dummy-checksum";

    try {
      const res = makeMockRes();
      await runInTenant(hospitalA, () =>
        createPayOSPayment(
          {
            params: { visitId: String(inv._id) },
            user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalA) },
            get: () => "localhost:5000",
            protocol: "http",
          },
          res
        )
      );
      expect(res.statusCode).toBe(409);
      expect(res.body?.code).toBe("PAYOS_CREATE_IN_PROGRESS");
    } finally {
      if (prevEnv.id === undefined) delete process.env.PAYOS_CLIENT_ID; else process.env.PAYOS_CLIENT_ID = prevEnv.id;
      if (prevEnv.key === undefined) delete process.env.PAYOS_API_KEY; else process.env.PAYOS_API_KEY = prevEnv.key;
      if (prevEnv.cs === undefined) delete process.env.PAYOS_CHECKSUM_KEY; else process.env.PAYOS_CHECKSUM_KEY = prevEnv.cs;
      await releaseDistributedLock(lockKey, holderLock.holder);
    }

    const ctrlSrc = fs.readFileSync(path.join(BE_SRC, "modules/billing/invoice.controller.js"), "utf8");
    expect(ctrlSrc).toContain("$push: { payosLinks: newLinkEntry }");
  });

  it("BILL-13: createAndPayInvoice reconciles verified BHYT before finalizing payment and persists paidAmount", async () => {
    const pt = await User.create({
      email: `f3_bhyt_cp_${oid()}@test.local`,
      passwordHash: "x",
      role: "patient",
      hospitalId: hospitalA,
      isVerified: true,
      profile: { name: "BN F3 BHYT" },
    });
    createdUserIds.push(pt._id);

    const bhytCard = await BhytInfo.create({
      hospitalId: hospitalA,
      patientId: pt._id,
      cardNumber: "DN4790000123456",
      coverageRate: 80,
      annualCap: 72_000_000,
      usedThisYear: 0,
      treatmentType: "outpatient",
      manuallyVerified: true,
      isActive: true,
      expiresAt: new Date(Date.now() + 86400_000 * 30),
    });
    createdBhytIds.push(bhytCard._id);

    const visit = await Visit.create({
      hospitalId: hospitalA,
      patientId: pt._id,
      reason: "Khám có thẻ BHYT",
      status: "đang chờ",
    });
    createdVisitIds.push(visit._id);

    const res = makeMockRes();
    const prevOutOfScope = FEATURES.ENABLE_OUT_OF_SCOPE;
    FEATURES.ENABLE_OUT_OF_SCOPE = true;
    try {
      await runInTenant(hospitalA, () =>
        createAndPayInvoice(
          {
            params: { visitId: String(visit._id) },
            user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalA), profile: { name: "Lễ tân F3" } },
            body: { paymentMethod: "tiền mặt" },
          },
          res
        )
      );
    } finally {
      FEATURES.ENABLE_OUT_OF_SCOPE = prevOutOfScope;
    }
    expect(res.statusCode).toBe(201);
    const inv = res.body?.invoice;
    expect(Boolean(inv?._id)).toBe(true);
    createdInvoiceIds.push(inv._id);
    expect(inv.totalAmount).toBe(200_000);
    expect(inv.bhytInfo?.bhytAmount).toBe(160_000);
    expect(inv.patientPayAmount).toBe(40_000);
    expect(inv.paidAmount).toBe(40_000);
    expect(inv.status).toBe("đã thanh toán");

    const updatedCard = await BhytInfo.findById(bhytCard._id).setOptions({ bypassTenancy: true }).lean();
    expect(updatedCard.usedThisYear).toBe(160_000);
  });

  it("BILL-19: exportRevenueCSV subtracts refundAmount and skips refunded line items", async () => {
    const targetMonth = 11;
    const targetYear = 2027;
    const inv = await Invoice.create({
      hospitalId: hospitalA,
      patientId,
      status: "đã thanh toán",
      paymentMethod: "tiền mặt",
      paidAt: new Date(targetYear, targetMonth - 1, 15, 10, 0, 0),
      totalAmount: 1_000_000,
      refundAmount: 300_000,
      items: [
        { description: "Khám bệnh", type: "exam", amount: 200_000, isRefunded: false },
        { description: "Chụp MRI đã hoàn", type: "mri", amount: 800_000, isRefunded: true },
      ],
    });
    createdInvoiceIds.push(inv._id);

    const res = makeMockRes();
    await exportRevenueCSV(
      {
        query: { month: String(targetMonth), year: String(targetYear) },
        user: { id: String(oid()), role: "hospital_admin", hospitalId: String(hospitalA) },
      },
      res
    );
    expect(res.statusCode).toBe(200);
    const csv = String(res.body || "");
    expect(csv).toContain(",200000,0,0,0,0,700000");
    expect(csv.includes(",800000,")).toBe(false);
  });

  it("W5-09: Emergency dispensePrescription with partiallyDispensed does not double-deduct stock on second dispense", async () => {
    const drugName = `Keppra_F3_${oid()}`;
    const drug = await Drug.create({
      hospitalId: hospitalA,
      name: drugName,
      price: 25_000,
      stock: { quantity: 10, unit: "Viên", minStock: 2 },
      batches: [{ batchNumber: "B-F3-01", quantity: 10, expiryDate: new Date(Date.now() + 86400_000 * 180) }],
    });
    createdDrugIds.push(drug._id);

    const rx = await Prescription.create({
      hospitalId: hospitalA,
      patient_id: patientId,
      doctorId,
      doctor_name: "BS F3",
      diagnosis: "Động kinh cấp",
      dispenseStatus: "PENDING_DISPENSE",
      clinicalSafety: {
        status: "CRITICAL",
        isOverridden: true,
        overrideCategory: "ACUTE_EMERGENCY",
        requiresDualSign: true,
        dualSignStatus: "PENDING_PHARMACY_VERIFICATION",
      },
      drugs: [{ name: drugName, quantity: 4, unit: "Viên" }],
    });
    createdPrescriptionIds.push(rx._id);

    // Lần 1: phát từng phần (4 viên) -> tồn kho còn 6
    const res1 = makeMockRes();
    await runInTenant(hospitalA, () =>
      dispensePrescription(
        {
          params: { id: String(rx._id) },
          user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalA), profile: { name: "DS F3" } },
          body: { partiallyDispensed: true },
        },
        res1
      )
    );
    expect(res1.statusCode).toBe(200);
    const after1Drug = await Drug.findById(drug._id).lean();
    expect(after1Drug.stock.quantity).toBe(6);

    // Lần 2: phát nốt (partiallyDispensed: false) -> không được trừ thêm 4 viên nữa
    const res2 = makeMockRes();
    await runInTenant(hospitalA, () =>
      dispensePrescription(
        {
          params: { id: String(rx._id) },
          user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalA), profile: { name: "DS F3" } },
          body: { partiallyDispensed: false },
        },
        res2
      )
    );
    expect(res2.statusCode).toBe(200);
    const after2Drug = await Drug.findById(drug._id).lean();
    expect(after2Drug.stock.quantity).toBe(6);
    const after2Rx = await Prescription.findById(rx._id).setOptions({ bypassTenancy: true }).lean();
    expect(after2Rx.dispenseStatus).toBe("DISPENSED");
  });

  it("W5-11 & W5-14: /check-capacity enforces outOfScope and /check-prescription allows hospital_admin", async () => {
    const capRes = await runRouteMiddleware(transferRoutes, "post", "/check-capacity", {
      user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalA) },
    });
    expect(capRes.finished).toBe(true);
    expect(capRes.res.statusCode).toBe(404);

    const hospAdminPass = await runRouteMiddleware(drugRoutes, "post", "/check-prescription", {
      user: { id: String(oid()), role: "hospital_admin", hospitalId: String(hospitalA) },
    });
    expect(hospAdminPass.finished).toBe(false);

    const patientDeny = await runRouteMiddleware(drugRoutes, "post", "/check-prescription", {
      user: { id: String(patientId), role: "patient", hospitalId: String(hospitalA) },
    });
    expect(patientDeny.finished).toBe(true);
    expect(patientDeny.res.statusCode).toBe(403);
  });

  it("W5-16 & W5-17: getDoctorOverrideStats counts all categories and getPharmacyQueue supports multi-status + countsByStatus", async () => {
    const docOverride = oid();
    await User.create({
      _id: docOverride,
      email: `f3_doc_ovr_${oid()}@test.local`,
      passwordHash: "x",
      role: "doctor",
      hospitalId: hospitalA,
      isVerified: true,
      profile: { name: "BS Override F3" },
    });
    createdUserIds.push(docOverride);

    const rxSpec = await Prescription.create({
      hospitalId: hospitalA,
      patient_id: patientId,
      doctorId: docOverride,
      diagnosis: "U não F3-1",
      dispenseStatus: "DISPENSED",
      clinicalSafety: { isOverridden: true, overrideCategory: "SPECIALIST_CONSULTED" },
      drugs: [{ name: "DrugA", quantity: 1 }],
    });
    const rxMonitor = await Prescription.create({
      hospitalId: hospitalA,
      patient_id: patientId,
      doctorId: docOverride,
      diagnosis: "U não F3-2",
      dispenseStatus: "PARTIALLY_DISPENSED",
      clinicalSafety: { isOverridden: true, overrideCategory: "CLOSE_MONITORING_PLANNED" },
      drugs: [{ name: "DrugB", quantity: 1 }],
    });
    const rxCancel = await Prescription.create({
      hospitalId: hospitalA,
      patient_id: patientId,
      doctorId: docOverride,
      diagnosis: "U não F3-3",
      dispenseStatus: "CANCELLED",
      clinicalSafety: { isOverridden: true, overrideCategory: "OTHER" },
      drugs: [{ name: "DrugC", quantity: 1 }],
    });
    createdPrescriptionIds.push(rxSpec._id, rxMonitor._id, rxCancel._id);

    const statRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      getDoctorOverrideStats(
        {
          query: {},
          user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalA) },
        },
        statRes
      )
    );
    expect(statRes.statusCode).toBe(200);
    const row = (statRes.body?.data?.stats || []).find((s) => String(s.doctorId) === String(docOverride));
    expect(row.totalOverrides).toBe(3);
    expect(row.specialistConsultedCount).toBe(1);
    expect(row.closeMonitoringPlannedCount).toBe(1);
    expect(row.otherCount).toBe(1);
    expect(row.categoryBreakdown.SPECIALIST_CONSULTED).toBe(1);
    expect(row.categoryBreakdown.CLOSE_MONITORING_PLANNED).toBe(1);

    const queueRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      getPharmacyQueue(
        {
          query: { status: "DISPENSED,PARTIALLY_DISPENSED" },
          user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalA) },
        },
        queueRes
      )
    );
    expect(queueRes.statusCode).toBe(200);
    const qIds = new Set((queueRes.body?.data?.prescriptions || []).map((p) => String(p._id)));
    expect(qIds.has(String(rxSpec._id))).toBe(true);
    expect(qIds.has(String(rxMonitor._id))).toBe(true);
    expect(qIds.has(String(rxCancel._id))).toBe(false);
    expect(queueRes.body?.data?.countsByStatus?.CANCELLED >= 1).toBe(true);
  });

  it("W5-19: getPatientLabOrders hides unverified RESULTED lab results from patients while keeping staff access", async () => {
    const labResulted = await LabOrder.create({
      hospitalId: hospitalA,
      patient_id: patientId,
      barcode: `F3-LAB-RES-${oid()}`,
      category: "HOA_SINH",
      status: "RESULTED",
      resulted_at: new Date(),
      hasCriticalValue: true,
      criticalValues: ["GLU = 15.2"],
      results: [{ biomarker_code: "GLU", biomarker_name: "Glucose", value_result: 15.2, unit: "mmol/L", is_critical: true }],
    });
    const labVerified = await LabOrder.create({
      hospitalId: hospitalA,
      patient_id: patientId,
      barcode: `F3-LAB-VER-${oid()}`,
      category: "HUYET_HOC",
      status: "VERIFIED",
      resulted_at: new Date(),
      verified_at: new Date(),
      results: [{ biomarker_code: "HGB", biomarker_name: "Hemoglobin", value_result: 135, unit: "g/L" }],
    });
    createdLabIds.push(labResulted._id, labVerified._id);

    const ptRes = makeMockRes();
    await getPatientLabOrders(
      { params: { patientId: String(patientId) }, user: { id: String(patientId), role: "patient" } },
      ptRes
    );
    expect(ptRes.statusCode).toBe(200);
    const ptResulted = (ptRes.body?.data || []).find((o) => String(o._id) === String(labResulted._id));
    const ptVerified = (ptRes.body?.data || []).find((o) => String(o._id) === String(labVerified._id));
    expect(ptResulted.results.length).toBe(0);
    expect(ptResulted.hasCriticalValue).toBe(false);
    expect(ptVerified.results.length).toBe(1);

    const docRes = makeMockRes();
    await runInTenant(hospitalA, () =>
      getPatientLabOrders(
        { params: { patientId: String(patientId) }, user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalA) } },
        docRes
      )
    );
    expect(docRes.statusCode).toBe(200);
    const docResulted = (docRes.body?.data || []).find((o) => String(o._id) === String(labResulted._id));
    expect(docResulted.results.length).toBe(1);
    expect(docResulted.hasCriticalValue).toBe(true);
  });

  it("BILL-12, BILL-14, BILL-19, BILL-20, W5-19 FE alignment checks (including paymentGate runtime rules)", async () => {
    const { getPaymentGateState } = await import(pathToFileURL(path.join(FE_SRC, "utils/paymentGate.js")).href);

    // Hóa đơn đã hoàn trả không được BHYT che mất
    const voidedGate = getPaymentGateState({
      priority: "trung bình",
      patientId: { profile: { hasBhyt: true } },
      invoiceId: { status: "hoàn trả", bhytInfo: { coverageRate: 100, bhytAmount: 1000 } },
    });
    expect(voidedGate.enforced).toBe(true);
    expect(voidedGate.status).toBe("voided");

    // Bảo lãnh nợ hợp lệ còn hạn được miễn chặn
    const debtGate = getPaymentGateState({
      priority: "trung bình",
      debtApproval: { isApproved: true, expiresAt: new Date(Date.now() + 86400_000), maxAmount: 5_000_000 },
      invoiceId: { status: "chờ thanh toán", totalAmount: 2_000_000, patientPayAmount: 2_000_000 },
    });
    expect(debtGate.enforced).toBe(false);
    expect(debtGate.status).toBe("debt_approved");

    // Ca hậu phẫu / nội trú được miễn chặn
    expect(getPaymentGateState({ status: "chờ chụp sau phẫu thuật" }).enforced).toBe(false);

    // FinanceApprovalsScreen: pharmacist guard & requiredRole check
    const faSrc = fs.readFileSync(path.join(FE_SRC, "screens/FinanceApprovalsScreen.js"), "utf8");
    expect(faSrc).toContain("if (isPharmacist)");
    expect(faSrc).toContain("approval.requiredRole === 'hospital_admin'");

    // EMRDashboardScreen: role gate + server-priced pending invoice without arbitrary items/totalAmount
    const emrSrc = fs.readFileSync(path.join(FE_SRC, "screens/EMRDashboardScreen.jsx"), "utf8").replace(/\r\n/g, "\n");
    expect(emrSrc).toContain("canCreatePendingInvoice");
    expect(emrSrc).toContain("post('/api/v1/invoices/pending', {\n        visitId: vid,\n        notes: feeNote,");
    expect(emrSrc.includes("totalAmount: totalFee")).toBe(false);

    // FinancialsScreen: escapeXml & Share & request rawText
    const finSrc = fs.readFileSync(path.join(FE_SRC, "screens/FinancialsScreen.js"), "utf8");
    expect(finSrc).toContain("escapeXml");
    expect(finSrc).toContain("rawText: true");
    expect(finSrc).toContain("Share.share");

    // MyHealthScreen: RESULTED không hiển thị bảng chỉ số thô trước khi bác sĩ duyệt
    const mhSrc = fs.readFileSync(path.join(FE_SRC, "screens/MyHealthScreen.js"), "utf8");
    expect(mhSrc).toContain("const hasResults = (o.results || []).length > 0 && isVerified;");
  });
});
