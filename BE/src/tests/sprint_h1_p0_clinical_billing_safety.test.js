import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import "./test_runner.js";

import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { FEATURES } from "../config/features.config.js";
import { getJwtSecret } from "../config/jwt.config.js";
import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { BhytInfo } from "../modules/billing/models/bhytInfo.model.js";
import { Drug } from "../modules/pharmacy/models/drug.model.js";
import { Prescription } from "../modules/pharmacy/models/prescription.model.js";
import { LabOrder } from "../modules/laboratory/models/labOrder.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { DicomStudy } from "../modules/imaging/models/dicomStudy.model.js";

import { createMriOrder } from "../controllers/visit.controller.js";
import { streamHospitalLicense } from "../modules/hospital/hospital.controller.js";
import { dispensePrescription } from "../modules/pharmacy/drug.controller.js";
import { markInvoicePaidByPayOS } from "../modules/billing/payosLink.util.js";
import { payInvoice } from "../modules/billing/invoice.controller.js";
import { syncPrescriptionDrugs } from "../modules/billing/prescriptionBilling.service.js";
import { reconcileBhytAfterTotalChange } from "../modules/billing/bhytApply.service.js";
import { getPatientResults, getResultById } from "../modules/imaging/imaging.controller.js";
import { getViewerManifest } from "../modules/imaging/dicom.controller.js";
import { listVisits } from "../services/patientRecord.service.js";
import { getLabResultsWithExplanation } from "../modules/patient-portal/personalHealth.controller.js";
import { buildSharedRecord } from "../services/sharedRecord.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FE_SRC = path.resolve(__dirname, "../../../FE/src");

const oid = () => new mongoose.Types.ObjectId();

const makeMockRes = () => ({
  statusCode: 200,
  body: null,
  redirectUrl: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
  redirect(url) {
    this.statusCode = 302;
    this.redirectUrl = url;
    return this;
  },
});

const runInTenant = (hospitalId, fn) =>
  tenantStorage.run({ hospitalId: String(hospitalId), bypassTenancy: false }, fn);

const readFe = (rel) => fs.readFileSync(path.join(FE_SRC, rel), "utf8").replace(/\r\n/g, "\n");

describe("Sprint H1 — 9 P0 & 3 Patient-Safety P1 Regression Suite", () => {
  const hospitalAId = oid();
  const doctorId = oid();
  const pharmacistId = oid();
  const receptionistId = oid();
  const b2cNoMedId = oid();
  const otherPatientId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdVisitIds = [];
  const createdImagingIds = [];
  const createdDicomStudyIds = [];
  const createdDrugIds = [];
  const createdRxIds = [];
  const createdInvoiceIds = [];
  const createdBhytIds = [];
  const createdLabIds = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    const suffix = String(oid()).slice(-6);
    await Hospital.collection.insertOne({
      _id: hospitalAId,
      name: `BV H1 Test ${suffix}`,
      code: `H1-${suffix.toUpperCase()}`,
      status: "active",
      isActive: true,
      subscriptionStatus: "active",
      licenseFile: "https://example.com/gpkd-h1.pdf",
      pricing: { examFee: 200000, mriFee: 1500000, aiFee: 200000 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdHospitalIds.push(hospitalAId);

    await User.collection.insertMany([
      {
        _id: doctorId,
        hospitalId: hospitalAId,
        email: `doc-h1-${suffix}@test.local`,
        password: "hashed-password",
        role: "doctor",
        isActive: true,
        profile: { name: "BS H1" },
      },
      {
        _id: pharmacistId,
        hospitalId: hospitalAId,
        email: `pha-h1-${suffix}@test.local`,
        password: "hashed-password",
        role: "pharmacist",
        isActive: true,
        profile: { name: "DS H1" },
      },
      {
        _id: receptionistId,
        hospitalId: hospitalAId,
        email: `rec-h1-${suffix}@test.local`,
        password: "hashed-password",
        role: "receptionist",
        isActive: true,
        profile: { name: "LT H1" },
      },
      {
        _id: b2cNoMedId,
        email: `b2c-h1-${suffix}@example.com`,
        password: "hashed-password",
        role: "patient",
        isActive: true,
        profile: { name: "BN B2C H1" },
      },
      {
        _id: otherPatientId,
        hospitalId: hospitalAId,
        email: `other-h1-${suffix}@test.local`,
        password: "hashed-password",
        role: "patient",
        isActive: true,
        profile: { name: "BN Khac H1", medicalId: `BN-OTH-${suffix}` },
      },
    ]);
    createdUserIds.push(doctorId, pharmacistId, receptionistId, b2cNoMedId, otherPatientId);
  });

  afterAll(async () => {
    if (createdLabIds.length) await LabOrder.collection.deleteMany({ _id: { $in: createdLabIds } }).catch(() => {});
    if (createdBhytIds.length) await BhytInfo.collection.deleteMany({ _id: { $in: createdBhytIds } }).catch(() => {});
    if (createdInvoiceIds.length) await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } }).catch(() => {});
    if (createdRxIds.length) await Prescription.collection.deleteMany({ _id: { $in: createdRxIds } }).catch(() => {});
    if (createdDrugIds.length) await Drug.collection.deleteMany({ _id: { $in: createdDrugIds } }).catch(() => {});
    if (createdDicomStudyIds.length) await DicomStudy.collection.deleteMany({ _id: { $in: createdDicomStudyIds } }).catch(() => {});
    if (createdImagingIds.length) await ImagingResult.collection.deleteMany({ _id: { $in: createdImagingIds } }).catch(() => {});
    if (createdVisitIds.length) await Visit.collection.deleteMany({ _id: { $in: createdVisitIds } }).catch(() => {});
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {});
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } }).catch(() => {});
  });

  it("H4-P0-01: createMriOrder never leaks another patient's priorStudyId when patient lacks medicalId", async () => {
    const otherSignedImg = await ImagingResult.create({
      hospitalId: hospitalAId,
      visitId: oid(),
      medicalId: `BN-OTH-${String(otherPatientId).slice(-6)}`,
      patientName: "BN Khac H1",
      orderDate: new Date(),
      isSigned: true,
      imagingType: "MRI",
      reportDate: new Date(),
      radiologist: "BS CĐHA H1",
      procedure: "MRI sọ não",
      findings: "Không tổn thương mới",
      conclusion: "Bình thường",
    });
    createdImagingIds.push(otherSignedImg._id);

    const openVisit = await Visit.create({
      hospitalId: hospitalAId,
      patientId: b2cNoMedId,
      doctorId,
      status: "đang khám",
      reason: "Tái khám theo dõi u não",
    });
    createdVisitIds.push(openVisit._id);

    const res = makeMockRes();
    await runInTenant(hospitalAId, () =>
      createMriOrder(
        {
          params: { id: String(openVisit._id) },
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalAId) },
          body: { region: "Sọ não", clinicalScenario: "surveillance_rano" },
        },
        res
      )
    );
    expect(res.statusCode).toBe(200);
    expect(res.body?.visit?.mriOrder?.priorStudyId ?? null).toBe(null);

    // Nếu chính bệnh nhân đó CÓ lần khám trước đã ký kết quả theo visitId thì phải lấy đúng phim của chính mình
    const prevVisit = await Visit.create({
      hospitalId: hospitalAId,
      patientId: b2cNoMedId,
      doctorId,
      status: "hoàn tất",
      reason: "Chụp nền trước đó",
    });
    createdVisitIds.push(prevVisit._id);
    const ownPriorImg = await ImagingResult.create({
      hospitalId: hospitalAId,
      visitId: prevVisit._id,
      medicalId: `BN-OWN-${String(oid()).slice(-5)}`,
      patientName: "BN B2C H1",
      orderDate: new Date(),
      isSigned: true,
      imagingType: "MRI",
      reportDate: new Date(),
      radiologist: "BS CĐHA H1",
      procedure: "MRI sọ não nền",
      findings: "Khối ổn định theo RANO",
      conclusion: "Theo dõi định kỳ",
    });
    createdImagingIds.push(ownPriorImg._id);

    const resOwn = makeMockRes();
    await runInTenant(hospitalAId, () =>
      createMriOrder(
        {
          params: { id: String(openVisit._id) },
          user: { id: String(doctorId), role: "doctor", hospitalId: String(hospitalAId) },
          body: { region: "Sọ não", clinicalScenario: "surveillance_rano" },
        },
        resOwn
      )
    );
    expect(resOwn.statusCode).toBe(200);
    expect(String(resOwn.body?.visit?.mriOrder?.priorStudyId)).toBe(String(ownPriorImg._id));
  });

  it("H4-P0-02 & H4-P0-04: FE modal reset/no-fabricated-room guards and Native clinical staff 2FA login", () => {
    const emergencyModal = readFe("components/InpatientEmergencyModal.jsx");
    expect(emergencyModal).toContain("[isOpen, existingEvent?._id, bed?._id, patient?._id]");
    expect(emergencyModal.includes("'P.302'")).toBe(false);
    expect(emergencyModal.includes("'G.01'")).toBe(false);

    const edModal = readFe("components/EdHandoffModal.jsx");
    expect(edModal).toContain("useEffect");
    expect(edModal).toContain("setStep('form')");
    expect(edModal.includes("age ? Number(age) : 40")).toBe(false);

    const welcome = readFe("screens/WelcomeScreen.js");
    expect(welcome).toContain("performLogout");
    expect(welcome).toContain("Platform.OS === 'web' || loginRole === 'patient'");
    expect(welcome).toContain("Platform.OS !== 'web' && loginRole === 'staff' && verifiedRole === 'patient'");
  });

  it("H4-P0-03: streamHospitalLicense validates ?lt token without req.params.id and rejects invalid tokens", async () => {
    const validToken = jwt.sign(
      { purpose: "hospital-license", hid: String(hospitalAId) },
      getJwtSecret(),
      { algorithm: "HS256", expiresIn: "15m" }
    );
    const okRes = makeMockRes();
    await streamHospitalLicense({ params: {}, query: { lt: validToken } }, okRes);
    expect(okRes.statusCode).toBe(302);
    expect(okRes.redirectUrl).toBe("https://example.com/gpkd-h1.pdf");

    const badRes = makeMockRes();
    await streamHospitalLicense({ params: {}, query: { lt: "bad.jwt.token" } }, badRes);
    expect(badRes.statusCode).toBe(401);
  });

  it("H4-P0-05: dispensePrescription succeeds when paid invoice already deducted last batch to 0, while blocking actually expired batches", async () => {
    const futureDate = new Date(Date.now() + 86400_000 * 180);
    const pastDate = new Date(Date.now() - 86400_000 * 2);

    const depletedDrug = await Drug.create({
      hospitalId: hospitalAId,
      name: `Levetiracetam_H1_${String(oid()).slice(-6)}`,
      price: 20_000,
      stock: { quantity: 0, unit: "Viên", minStock: 1 },
      batches: [{ batchNumber: "L-DEP-01", quantity: 0, expiryDate: futureDate }],
    });
    createdDrugIds.push(depletedDrug._id);

    const paidInv = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: otherPatientId,
      status: "đã thanh toán",
      stockDeductionStatus: "DEDUCTED",
      totalAmount: 40_000,
      paidAmount: 40_000,
      items: [{
        type: "drug",
        description: depletedDrug.name,
        drugId: depletedDrug._id,
        drugName: depletedDrug.name,
        quantity: 2,
        amount: 40_000,
        dispenseStatus: "PENDING",
      }],
    });
    createdInvoiceIds.push(paidInv._id);

    const paidRx = await Prescription.create({
      hospitalId: hospitalAId,
      patient_id: otherPatientId,
      doctorId,
      doctor_name: "BS H1",
      invoiceId: paidInv._id,
      diagnosis: "Động kinh",
      dispenseStatus: "PENDING_DISPENSE",
      drugs: [{ name: depletedDrug.name, quantity: 2, unit: "Viên" }],
    });
    createdRxIds.push(paidRx._id);

    const okRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      dispensePrescription(
        { params: { id: String(paidRx._id) }, user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalAId), profile: { name: "DS H1" } }, body: {} },
        okRes
      )
    );
    expect(okRes.statusCode).toBe(200);

    const expiredDrug = await Drug.create({
      hospitalId: hospitalAId,
      name: `ExpiredDrug_H1_${String(oid()).slice(-6)}`,
      price: 10_000,
      stock: { quantity: 3, unit: "Viên", minStock: 1 },
      batches: [{ batchNumber: "L-EXP-01", quantity: 3, expiryDate: pastDate }],
    });
    createdDrugIds.push(expiredDrug._id);
    const expiredRx = await Prescription.create({
      hospitalId: hospitalAId,
      patient_id: otherPatientId,
      doctorId,
      doctor_name: "BS H1",
      diagnosis: "Test hết hạn",
      dispenseStatus: "PENDING_DISPENSE",
      drugs: [{ name: expiredDrug.name, quantity: 2, unit: "Viên" }],
    });
    createdRxIds.push(expiredRx._id);

    const expRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      dispensePrescription(
        { params: { id: String(expiredRx._id) }, user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalAId), profile: { name: "DS H1" } }, body: {} },
        expRes
      )
    );
    expect(expRes.statusCode).toBe(400);
  });

  it("H4-P0-06: dispensePrescription deducts real FEFO stock for non-emergency settled orders (e.g., debt-approved) & blocks shortage", async () => {
    const futureDate = new Date(Date.now() + 86400_000 * 180);
    const drug = await Drug.create({
      hospitalId: hospitalAId,
      name: `DebtDrug_H1_${String(oid()).slice(-6)}`,
      price: 15_000,
      stock: { quantity: 10, unit: "Viên", minStock: 1 },
      batches: [{ batchNumber: "L-DEBT-10", quantity: 10, expiryDate: futureDate }],
    });
    createdDrugIds.push(drug._id);

    const debtVisit = await Visit.create({
      hospitalId: hospitalAId,
      patientId: otherPatientId,
      doctorId,
      status: "đang khám",
      debtApproval: { isApproved: true, maxAmount: 500_000, expiresAt: futureDate },
    });
    createdVisitIds.push(debtVisit._id);

    const debtInv = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: otherPatientId,
      visitId: debtVisit._id,
      status: "chờ thanh toán",
      stockDeductionStatus: "PENDING",
      totalAmount: 60_000,
      patientPayAmount: 60_000,
      items: [{ type: "drug", description: drug.name, drugId: drug._id, drugName: drug.name, quantity: 4, amount: 60_000 }],
    });
    createdInvoiceIds.push(debtInv._id);

    const shortRx = await Prescription.create({
      hospitalId: hospitalAId,
      patient_id: otherPatientId,
      visitId: debtVisit._id,
      invoiceId: debtInv._id,
      doctorId,
      doctor_name: "BS H1",
      diagnosis: "Bảo lãnh nợ vượt tồn",
      dispenseStatus: "PENDING_DISPENSE",
      drugs: [{ name: drug.name, quantity: 12, unit: "Viên" }],
    });
    createdRxIds.push(shortRx._id);

    const shortRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      dispensePrescription(
        { params: { id: String(shortRx._id) }, user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalAId), profile: { name: "DS H1" } }, body: {} },
        shortRes
      )
    );
    expect(shortRes.statusCode).toBe(400);

    const okRx = await Prescription.create({
      hospitalId: hospitalAId,
      patient_id: otherPatientId,
      visitId: debtVisit._id,
      invoiceId: debtInv._id,
      doctorId,
      doctor_name: "BS H1",
      diagnosis: "Bảo lãnh nợ hợp lệ",
      dispenseStatus: "PENDING_DISPENSE",
      drugs: [{ name: drug.name, quantity: 4, unit: "Viên" }],
    });
    createdRxIds.push(okRx._id);

    const okRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      dispensePrescription(
        { params: { id: String(okRx._id) }, user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalAId), profile: { name: "DS H1" } }, body: {} },
        okRes
      )
    );
    expect(okRes.statusCode).toBe(200);
    const updatedDrug = await Drug.findById(drug._id).setOptions({ bypassTenancy: true }).lean();
    const updatedInv = await Invoice.findById(debtInv._id).setOptions({ bypassTenancy: true }).lean();
    expect(updatedDrug.stock.quantity).toBe(6);
    expect(updatedInv.stockDeductionStatus).toBe("DEDUCTED");
  });

  it("H4-P0-07: underpaid VietQR unsets orderCode without sparse-unique collision and allows collecting remaining balance", async () => {
    const code1 = 8100000 + Math.floor(Math.random() * 10000);
    const code2 = code1 + 1;

    const inv1 = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: otherPatientId,
      status: "chờ thanh toán",
      totalAmount: 1_000_000,
      orderCode: code1,
      payosLinks: [{ orderCode: code1, amount: 300_000, status: "PENDING" }],
      items: [{ description: "Chụp MRI", amount: 1_000_000, type: "mri" }],
    });
    const inv2 = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: otherPatientId,
      status: "chờ thanh toán",
      totalAmount: 500_000,
      orderCode: code2,
      payosLinks: [{ orderCode: code2, amount: 200_000, status: "PENDING" }],
      items: [{ description: "Khám bệnh", amount: 500_000, type: "exam" }],
    });
    createdInvoiceIds.push(inv1._id, inv2._id);

    const r1 = await markInvoicePaidByPayOS(inv1, "Webhook", code1, 300_000);
    const r2 = await markInvoicePaidByPayOS(inv2, "Webhook", code2, 200_000);
    expect(r1).toBe("underpaid");
    expect(r2).toBe("underpaid");

    const dbInv1 = await Invoice.findById(inv1._id).setOptions({ bypassTenancy: true }).lean();
    expect(dbInv1.status).toBe("thanh toán một phần");
    expect(dbInv1.paidAmount).toBe(300_000);
    expect(dbInv1.orderCode).toBe(undefined);

    const cashRes = makeMockRes();
    await runInTenant(hospitalAId, () =>
      payInvoice(
        {
          params: { id: String(inv1._id) },
          user: { id: String(receptionistId), role: "receptionist", hospitalId: String(hospitalAId) },
          body: { paymentMethod: "tiền mặt" },
        },
        cashRes
      )
    );
    expect(cashRes.statusCode).toBe(200);
    const settledInv1 = await Invoice.findById(inv1._id).setOptions({ bypassTenancy: true }).lean();
    expect(settledInv1.status).toBe("đã thanh toán");
    expect(settledInv1.paidAmount).toBe(1_000_000);
  });

  it("H4-P0-08: transient error during finalizeReceivedPayment rolls back creditedOrderCodes/paidAmount so retry succeeds", async () => {
    const code = 8200000 + Math.floor(Math.random() * 10000);
    const retryDrug = await Drug.create({
      hospitalId: hospitalAId,
      name: `RetryDrug_H1_${String(oid()).slice(-6)}`,
      price: 50_000,
      stock: { quantity: 10, unit: "Viên", minStock: 1 },
      batches: [{ batchNumber: "L-RET-01", quantity: 10, expiryDate: new Date(Date.now() + 86400_000 * 90) }],
    });
    createdDrugIds.push(retryDrug._id);

    const inv = await Invoice.create({
      hospitalId: hospitalAId,
      patientId: otherPatientId,
      status: "chờ thanh toán",
      totalAmount: 100_000,
      orderCode: code,
      payosLinks: [{ orderCode: code, amount: 100_000, status: "PENDING" }],
      items: [{ type: "drug", description: retryDrug.name, drugId: retryDrug._id, drugName: retryDrug.name, quantity: 2, amount: 100_000 }],
    });
    createdInvoiceIds.push(inv._id);

    const origFindOne = Drug.findOne;
    Drug.findOne = () => {
      const e = new Error("WriteConflict simulated");
      e.code = 112;
      throw e;
    };
    let retryResult;
    try {
      retryResult = await markInvoicePaidByPayOS(inv, "Webhook", code, 100_000);
    } finally {
      Drug.findOne = origFindOne;
    }
    expect(retryResult).toBe("retry");

    const afterRollback = await Invoice.findById(inv._id).setOptions({ bypassTenancy: true }).lean();
    expect(afterRollback.status).toBe("chờ thanh toán");
    expect(afterRollback.paidAmount).toBe(0);
    expect(afterRollback.creditedOrderCodes.length).toBe(0);
    expect(afterRollback.payosLinks[0].status).toBe("PROCESSING");

    const freshDoc = await Invoice.findById(inv._id).setOptions({ bypassTenancy: true });
    const finalResult = await markInvoicePaidByPayOS(freshDoc, "Reconcile", code, 100_000);
    expect(finalResult).toBe(true);
    const settled = await Invoice.findById(inv._id).setOptions({ bypassTenancy: true }).lean();
    expect(settled.status).toBe("đã thanh toán");
    const afterDrug = await Drug.findById(retryDrug._id).setOptions({ bypassTenancy: true }).lean();
    expect(afterDrug.stock.quantity).toBe(8);
  });

  it("H4-P0-09: reconcileBhytAfterTotalChange & syncPrescriptionDrugs keep BHYT and recompute patientPayAmount on partial invoices", async () => {
    const prevOutOfScope = FEATURES.ENABLE_OUT_OF_SCOPE;
    try {
      FEATURES.ENABLE_OUT_OF_SCOPE = true;
      const card = await BhytInfo.create({
        hospitalId: hospitalAId,
        patientId: otherPatientId,
        cardNumber: `DN479${String(oid()).slice(-10)}`,
        coverageRate: 80,
        manuallyVerified: true,
        isActive: true,
        usedThisYear: 800_000,
        annualCap: 72_000_000,
        expiresAt: new Date(Date.now() + 86400_000 * 180),
      });
      createdBhytIds.push(card._id);

      const inv = await Invoice.create({
        hospitalId: hospitalAId,
        patientId: otherPatientId,
        status: "thanh toán một phần",
        totalAmount: 1_500_000,
        paidAmount: 100_000,
        patientPayAmount: 200_000,
        bhytInfo: {
          bhytId: card._id,
          cardNumber: "****7890",
          coverageRate: 80,
          bhytAmount: 800_000,
          patientCopayAmount: 200_000,
          appliedOnTotal: 1_000_000,
        },
        items: [
          { description: "Chụp MRI", amount: 1_000_000, type: "mri" },
          { description: "Thuốc bổ sung", amount: 500_000, type: "other" },
        ],
      });
      createdInvoiceIds.push(inv._id);

      const res = await runInTenant(hospitalAId, () => reconcileBhytAfterTotalChange(inv));
      expect(res.applied).toBe(true);
      const afterBhyt = await Invoice.findById(inv._id).setOptions({ bypassTenancy: true }).lean();
      expect(Boolean(afterBhyt.bhytInfo?.bhytId)).toBe(true);
      expect(afterBhyt.bhytInfo.bhytAmount).toBe(1_200_000);
      expect(afterBhyt.patientPayAmount).toBe(300_000);

      // Even with ENABLE_OUT_OF_SCOPE=false, syncPrescriptionDrugs updates patientPayAmount so new drugs are never 0đ
      FEATURES.ENABLE_OUT_OF_SCOPE = false;
      const syncDrug = await Drug.create({
        hospitalId: hospitalAId,
        name: `SyncDrug_H1_${String(oid()).slice(-6)}`,
        price: 150_000,
        stock: { quantity: 20, unit: "Viên", minStock: 1 },
      });
      createdDrugIds.push(syncDrug._id);

      const partialVisit = await Visit.create({ hospitalId: hospitalAId, patientId: otherPatientId, doctorId, status: "đang khám" });
      createdVisitIds.push(partialVisit._id);
      const rx = await Prescription.create({
        hospitalId: hospitalAId,
        patient_id: otherPatientId,
        visitId: partialVisit._id,
        doctorId,
        doctor_name: "BS H1",
        diagnosis: "Test sync thuốc",
        dispenseStatus: "PENDING_DISPENSE",
        drugs: [{ name: syncDrug.name, quantity: 2, unit: "Viên" }],
      });
      createdRxIds.push(rx._id);

      const noBhytInv = await Invoice.create({
        hospitalId: hospitalAId,
        patientId: otherPatientId,
        visitId: partialVisit._id,
        status: "thanh toán một phần",
        totalAmount: 200_000,
        paidAmount: 100_000,
        patientPayAmount: 200_000,
        items: [{ description: "Khám bệnh", amount: 200_000, type: "exam" }],
      });
      createdInvoiceIds.push(noBhytInv._id);

      const syncOut = await runInTenant(hospitalAId, () => syncPrescriptionDrugs(noBhytInv));
      expect(syncOut.changed).toBe(true);
      expect(noBhytInv.totalAmount).toBe(500_000);
      expect(noBhytInv.patientPayAmount).toBe(500_000);
    } finally {
      FEATURES.ENABLE_OUT_OF_SCOPE = prevOutOfScope;
    }
  });

  it("H4-P1-B2C-IMG, H4-P1-OVERRIDE-CARD & H4-P1-UNVERIFIED-LEAK: B2C imaging access, doctor override card, and signed/verified filters", async () => {
    const b2cVisit = await Visit.create({
      hospitalId: hospitalAId,
      patientId: b2cNoMedId,
      doctorId,
      status: "hoàn tất",
      reason: "Khám H1 B2C",
    });
    createdVisitIds.push(b2cVisit._id);

    const signedImg = await ImagingResult.create({
      hospitalId: hospitalAId,
      visitId: b2cVisit._id,
      medicalId: `BN-SYN-${String(oid()).slice(-5)}`,
      patientName: "BN B2C H1",
      orderDate: new Date(),
      isSigned: true,
      imagingType: "MRI",
      reportDate: new Date(),
      radiologist: "BS CĐHA H1",
      procedure: "MRI sọ não",
      findings: "Mô tả đã ký duyệt",
      conclusion: "Bình thường",
      images: ["/uploads/mri-h1.jpg"],
    });
    const unsignedImg = await ImagingResult.create({
      hospitalId: hospitalAId,
      visitId: b2cVisit._id,
      medicalId: `BN-SYN2-${String(oid()).slice(-5)}`,
      patientName: "BN B2C H1",
      orderDate: new Date(),
      isSigned: false,
      imagingType: "MRI",
      reportDate: new Date(),
      radiologist: "BS CĐHA H1",
      procedure: "MRI chưa ký",
      findings: "Bản nháp bí mật chưa ký",
      conclusion: "Chờ BS duyệt",
    });
    b2cVisit.mriOrder = { imagingResultId: unsignedImg._id, region: "Sọ não", orderedAt: new Date() };
    await b2cVisit.save();

    const study = await DicomStudy.create({
      hospitalId: hospitalAId,
      patientId: b2cNoMedId,
      visitId: b2cVisit._id,
      imagingResultId: signedImg._id,
      studyUID: `1.2.840.${Date.now()}`,
      status: "completed",
    });
    createdImagingIds.push(signedImg._id, unsignedImg._id);
    createdDicomStudyIds.push(study._id);

    // 1. B2C without profile.medicalId can list signed result, open detail, and view DICOM manifest
    const ptUser = { id: String(b2cNoMedId), role: "patient" };
    const listRes = makeMockRes();
    await getPatientResults({ user: ptUser }, listRes);
    expect(listRes.statusCode).toBe(200);
    expect((listRes.body?.data || []).some((x) => String(x._id) === String(signedImg._id))).toBe(true);
    expect((listRes.body?.data || []).some((x) => String(x._id) === String(unsignedImg._id))).toBe(false);

    const detailOkRes = makeMockRes();
    await getResultById({ params: { id: String(signedImg._id) }, user: ptUser }, detailOkRes);
    expect(detailOkRes.statusCode).toBe(200);

    const detailUnsignedRes = makeMockRes();
    await getResultById({ params: { id: String(unsignedImg._id) }, user: ptUser }, detailUnsignedRes);
    expect(detailUnsignedRes.statusCode).toBe(403);

    const manifestOkRes = makeMockRes();
    await getViewerManifest({ params: { id: String(study._id) }, user: ptUser }, manifestOkRes);
    expect(manifestOkRes.statusCode).toBe(200);

    const manifestForbiddenRes = makeMockRes();
    await getViewerManifest({ params: { id: String(study._id) }, user: { id: String(otherPatientId), role: "patient" } }, manifestForbiddenRes);
    expect(manifestForbiddenRes.statusCode).toBe(403);

    // 2. Unverified RESULTED LabOrder & unsigned ImagingResult must NOT leak in /patient/records, personal-health, or QR shared records
    const labResulted = await LabOrder.create({
      hospitalId: hospitalAId,
      patient_id: b2cNoMedId,
      barcode: `H1-RES-${oid()}`,
      category: "HOA_SINH",
      status: "RESULTED",
      ordered_at: b2cVisit.createdAt,
      resulted_at: new Date(),
      results: [{ biomarker_code: "GLU", biomarker_name: "Glucose", value_result: 18.5, unit: "mmol/L", is_abnormal: true }],
    });
    const labVerified = await LabOrder.create({
      hospitalId: hospitalAId,
      patient_id: b2cNoMedId,
      barcode: `H1-VER-${oid()}`,
      category: "HUYET_HOC",
      status: "VERIFIED",
      ordered_at: b2cVisit.createdAt,
      resulted_at: new Date(),
      verified_at: new Date(),
      results: [{ biomarker_code: "HGB", biomarker_name: "Hemoglobin", value_result: 132, unit: "g/L" }],
    });
    createdLabIds.push(labResulted._id, labVerified._id);

    const records = await listVisits(b2cNoMedId);
    const vEntry = records.find((v) => String(v._id) === String(b2cVisit._id));
    expect(Boolean(vEntry)).toBe(true);
    expect((vEntry.documents || []).some((d) => String(d._id) === String(unsignedImg._id))).toBe(false);
    expect((vEntry.documents || []).some((d) => String(d._id) === String(labResulted._id))).toBe(false);
    expect((vEntry.documents || []).some((d) => String(d._id) === String(labVerified._id))).toBe(true);

    const phRes = makeMockRes();
    await getLabResultsWithExplanation({ user: ptUser, query: {} }, phRes);
    expect(phRes.statusCode).toBe(200);
    expect((phRes.body?.data || []).some((o) => String(o._id) === String(labResulted._id))).toBe(false);
    expect((phRes.body?.data || []).some((o) => String(o._id) === String(labVerified._id))).toBe(true);

    const shared = await buildSharedRecord(b2cNoMedId, ["labs"]);
    expect((shared.labs || []).length).toBe(1);
    expect(shared.labs[0].status).toBe("VERIFIED");

    // 3. FE AiResultPatientCard honors doctorOverride/doctorCorrection & probabilities
    const cardSrc = readFe("components/patient/AiResultPatientCard.js");
    expect(cardSrc).toContain("doctorOverride?.correctedClass");
    expect(cardSrc).toContain("doctorCorrection?.correctClass");
    expect(cardSrc).toContain("result?.probabilities");
  });
});

