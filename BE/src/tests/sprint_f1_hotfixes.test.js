import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import "./test_runner.js";
import { updateStock } from "../modules/pharmacy/drug.controller.js";
import {
  getPatientMriResult,
  downloadPatientReport,
  generateShareQr,
} from "../modules/patient-portal/patientB2c.controller.js";
import { markInvoicePaidByPayOS } from "../modules/billing/payosLink.util.js";
import { Drug } from "../modules/pharmacy/models/drug.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FE_SRC = path.resolve(__dirname, "../../../FE/src");

const oid = () => new mongoose.Types.ObjectId();

const makeMockRes = () => {
  const res = {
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
  };
  return res;
};

describe("Sprint F1 — Critical P0 Hotfixes (Real Runtime & Contract Verification)", () => {
  const hospitalA = oid();
  const hospitalB = oid();
  const pharmacistId = oid();
  const patientId = oid();
  const doctorA = oid();
  const doctorB = oid();
  const createdDrugIds = [];
  const createdImagingIds = [];
  const createdInvoiceIds = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }
  });

  afterAll(async () => {
    if (createdDrugIds.length) {
      await Drug.collection.deleteMany({ _id: { $in: createdDrugIds } });
    }
    if (createdImagingIds.length) {
      await ImagingResult.collection.deleteMany({ _id: { $in: createdImagingIds } });
    }
    if (createdInvoiceIds.length) {
      await Invoice.collection.deleteMany({ _id: { $in: createdInvoiceIds } });
    }
  });

  it("NEW-W5-01 & W5-01/NEW-W5-02: drug.controller imports cleanly and updateStock preserves batch imports & first-batch add", async () => {
    const drug1 = await Drug.create({
      hospitalId: hospitalA,
      name: `SprintF1 Drug Import ${Date.now()}`,
      stock: { quantity: 0, unit: "Viên", minStock: 10 },
      batches: [],
    });
    createdDrugIds.push(drug1._id);

    const res1 = makeMockRes();
    await updateStock(
      {
        params: { id: String(drug1._id) },
        user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalA) },
        body: { action: "import", quantity: 25, batchNumber: "LOT-F1-01" },
      },
      res1
    );
    expect(res1.statusCode).toBe(200);
    const reloaded1 = await Drug.findById(drug1._id).lean();
    expect(reloaded1.stock.quantity).toBe(25);
    expect(reloaded1.batches.length).toBe(1);
    expect(reloaded1.batches[0].batchNumber).toBe("LOT-F1-01");

    const drug2 = await Drug.create({
      hospitalId: hospitalA,
      name: `SprintF1 Drug AddBatch ${Date.now()}`,
      stock: { quantity: 0, unit: "Viên", minStock: 10 },
      batches: [],
    });
    createdDrugIds.push(drug2._id);

    const res2 = makeMockRes();
    await updateStock(
      {
        params: { id: String(drug2._id) },
        user: { id: String(pharmacistId), role: "pharmacist", hospitalId: String(hospitalA) },
        body: { action: "add", quantity: 10, batchNumber: "LOT-F1-02" },
      },
      res2
    );
    expect(res2.statusCode).toBe(200);
    const reloaded2 = await Drug.findById(drug2._id).lean();
    expect(reloaded2.stock.quantity).toBe(10);
    expect(reloaded2.batches.length).toBe(1);
    expect(reloaded2.batches[0].batchNumber).toBe("LOT-F1-02");
  });

  it("NEW-AUTH-01: patientB2c blocks system_admin (SoD) and foreign patient (Anti-IDOR) on MRI view, PDF report & QR share while allowing hospital staff", async () => {
    const imgDoc = await ImagingResult.create({
      hospitalId: hospitalA,
      medicalId: `BN-F1-${Date.now()}`,
      patientName: "Bệnh nhân Kiểm thử F1",
      orderDate: new Date(),
      procedure: "MRI Sọ não",
      findings: "Bình thường",
      conclusion: "Không thấy tổn thương",
      radiologist: "BS CĐHA",
      reportDate: new Date(),
      imagingType: "MRI",
      isSigned: true,
    });
    createdImagingIds.push(imgDoc._id);

    const sysAdminUser = { id: String(oid()), role: "system_admin", hospitalId: null };
    const rViewSys = makeMockRes();
    await getPatientMriResult({ params: { imagingResultId: String(imgDoc._id) }, user: sysAdminUser }, rViewSys);
    expect(rViewSys.statusCode).toBe(403);

    const rPdfSys = makeMockRes();
    await downloadPatientReport({ params: { imagingResultId: String(imgDoc._id) }, user: sysAdminUser }, rPdfSys);
    expect(rPdfSys.statusCode).toBe(403);

    const rQrSys = makeMockRes();
    await generateShareQr({ params: { imagingResultId: String(imgDoc._id) }, user: sysAdminUser, body: { expireDays: 7 } }, rQrSys);
    expect(rQrSys.statusCode).toBe(403);

    const foreignPatientUser = { id: String(patientId), role: "patient" };
    const rViewForeignPat = makeMockRes();
    await getPatientMriResult({ params: { imagingResultId: String(imgDoc._id) }, user: foreignPatientUser }, rViewForeignPat);
    expect(rViewForeignPat.statusCode).toBe(403);

    const staffAUser = { id: String(doctorA), role: "doctor", hospitalId: String(hospitalA) };
    const rViewA = makeMockRes();
    await getPatientMriResult({ params: { imagingResultId: String(imgDoc._id) }, user: staffAUser }, rViewA);
    expect(rViewA.statusCode).toBe(200);
  });

  it("BILL-03 / NEW-BILL-01: markInvoicePaidByPayOS credits each orderCode once and prevents underpaid inflation across polling/webhook retries", async () => {
    const orderCode = 991234000 + (Date.now() % 50000);
    const inv = await Invoice.create({
      hospitalId: hospitalA,
      patientId,
      visitId: oid(),
      items: [
        { description: "Khám chuyên khoa", amount: 150000, type: "exam" },
        { description: "Chụp MRI não", amount: 1500000, type: "mri" },
      ],
      totalAmount: 1650000,
      status: "chờ thanh toán",
      orderCode,
      payosLinks: [{ orderCode, amount: 150000, status: "PENDING" }],
    });
    createdInvoiceIds.push(inv._id);

    const firstResult = await markInvoicePaidByPayOS(inv, "Check", orderCode, 150000);
    expect(firstResult).toBe("underpaid");

    const afterFirst = await Invoice.findById(inv._id).setOptions({ bypassTenancy: true }).lean();
    expect(afterFirst.status).toBe("thanh toán một phần");
    expect(afterFirst.paidAmount).toBe(150000);
    expect(afterFirst.creditedOrderCodes.map(Number)).toContain(orderCode);

    // Retry from FE poll or webhook with same orderCode -> must NOT inflate paidAmount
    const secondResult = await markInvoicePaidByPayOS(inv, "Webhook", orderCode, 150000);
    expect(secondResult).toBe(false);

    const freshDoc = await Invoice.findById(inv._id).setOptions({ bypassTenancy: true });
    const thirdResult = await markInvoicePaidByPayOS(freshDoc, "Reconcile", orderCode, 150000);
    expect(thirdResult).toBe(false);

    const afterRetries = await Invoice.findById(inv._id).setOptions({ bypassTenancy: true }).lean();
    expect(afterRetries.paidAmount).toBe(150000);
    expect(afterRetries.status).toBe("thanh toán một phần");
  });

  it("BILL-09 / NEW-BILL-02: NurseReceptionScreen imports Image, gates QRCodeLib canvas to web, handles partial PayOS, and gates bank-transfer via can(invoicePay)", () => {
    const src = fs.readFileSync(path.join(FE_SRC, "screens/NurseReceptionScreen.js"), "utf8");
    const rnImportMatch = src.match(/import\s*\{([\s\S]*?)\}\s*from\s*['"]react-native['"]/);
    expect(Boolean(rnImportMatch && /\bImage\b/.test(rnImportMatch[1]))).toBe(true);
    expect(src).toContain("res?.qrCode && Platform.OS === 'web'");
    expect(src).toContain("check?.underpaid || check?.status === 'thanh toán một phần'");
    expect(src).toContain("can(user?.role, 'invoicePay')");
    expect(src.includes("['receptionist', 'nurse', 'admin', 'hospital_admin'].includes(user.role)")).toBe(false);
  });
});

