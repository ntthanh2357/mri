import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.JWT_SECRET = "workflow_continuity_test_jwt_secret_32bytes";

const { Hospital } = await import("../../modules/hospital/models/hospital.model.js");
const { User } = await import("../../modules/auth/models/user.model.js");
const { Visit } = await import("../../models/visit.model.js");
const { QueueTicket } = await import("../../models/queueTicket.model.js");
const { QueueCounter } = await import("../../models/queueCounter.model.js");
const { Task } = await import("../../models/task.model.js");
const { PeerReview } = await import("../../models/peerReview.model.js");
const { ImagingResult } = await import("../../modules/imaging/models/imagingResult.model.js");
const { Notification } = await import("../../models/notification.model.js");
const { Drug } = await import("../../modules/pharmacy/models/drug.model.js");
const { Prescription } = await import("../../modules/pharmacy/models/prescription.model.js");
const { Invoice } = await import("../../models/invoice.model.js");
const { tenantStorage } = await import("../../middlewares/tenant.middleware.js");

const { takeTicket, callNext, todayKey } = await import("../queueTicket.service.js");
const { createVisit, updateVitals, createMriOrder, updateStatus } = await import("../../controllers/visit.controller.js");
const { finalizePeerReview } = await import("../../controllers/peerReview.controller.js");
const { createTasksForVisit, syncWorkflowTasks } = await import("../../controllers/task.controller.js");
const { ensurePrescriptionPendingInvoice, syncVisitAfterPayment } = await import(
  "../../modules/billing/prescriptionBilling.service.js"
);

let mongod = null;
let hospital = null;
let receptionist = null;
let doctor = null;
let deptHead = null;
let nurse = null;
let patientA = null;
let patientB = null;
let drugDoc = null;

const makeRes = () => {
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

const runInTenant = (fn) =>
  tenantStorage.run({ hospitalId: String(hospital._id), bypassPatientIsolation: true }, fn);

test.before(async () => {
  mongod = await MongoMemoryServer.create({
    instance: { ip: "127.0.0.1", dbName: "neuroscan_continuity_test" },
  });
  await mongoose.connect(mongod.getUri("neuroscan_continuity_test"));

  hospital = await Hospital.create({
    name: "Bệnh viện U Não Continuity Test",
    code: "BV_CONT_01",
    address: "123 Test St",
    isActive: true,
    status: "active",
    pricing: { examFee: 200000, mriFee: 1600000, aiFee: 250000, maxPatients: 100 },
  });

  const basePass = "hashed_pw_1234567890";
  [receptionist, doctor, deptHead, nurse, patientA, patientB] = await User.insertMany([
    { email: "rec@cont.vn", passwordHash: basePass, role: "receptionist", hospitalId: hospital._id, profile: { name: "Lễ tân A" } },
    { email: "doc@cont.vn", passwordHash: basePass, role: "doctor", hospitalId: hospital._id, profile: { name: "BS Điều Trị" } },
    { email: "head@cont.vn", passwordHash: basePass, role: "department_head", hospitalId: hospital._id, profile: { name: "Trưởng Khoa CĐHA" } },
    { email: "nurse@cont.vn", passwordHash: basePass, role: "nurse", hospitalId: hospital._id, profile: { name: "Điều dưỡng A" } },
    { email: "patA@cont.vn", passwordHash: basePass, role: "patient", hospitalId: hospital._id, profile: { name: "Bệnh nhân A", medicalId: "BN-CONT-A" } },
    { email: "patB@cont.vn", passwordHash: basePass, role: "patient", hospitalId: hospital._id, profile: { name: "Bệnh nhân B", medicalId: "BN-CONT-B" } },
  ]);

  drugDoc = await Drug.create({
    hospitalId: hospital._id,
    name: "Levetiracetam 500mg",
    activeIngredient: "Levetiracetam",
    price: 15000,
    expiryDate: new Date(Date.now() + 365 * 86400 * 1000),
    stock: { quantity: 200, unit: "Viên", minStock: 10 },
  });
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

test("1. QueueTicket -> Visit: createVisit tự động đóng QueueTicket hôm nay sang 'served' và đẩy con trỏ", async () => {
  await runInTenant(async () => {
    const ticket = await takeTicket(patientA._id, hospital._id);
    assert.equal(ticket.status, "waiting");
    await callNext(hospital._id);

    const res = makeRes();
    await createVisit(
      {
        user: { id: String(receptionist._id), role: "receptionist", hospitalId: String(hospital._id) },
        body: {
          patientId: String(patientA._id),
          doctorId: String(doctor._id),
          nurseId: String(nurse._id),
          reason: "Đau đầu kéo dài 2 tuần",
          visitType: "Ngoại trú",
        },
      },
      res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.servedQueueTicketNumber, ticket.number);

    const updatedTicket = await QueueTicket.findById(ticket._id).lean();
    assert.equal(updatedTicket.status, "served");
    assert.ok(updatedTicket.servedAt, "servedAt phải được ghi nhận");

    const counter = await QueueCounter.findOne({ hospitalId: hospital._id, dateKey: todayKey() }).lean();
    assert.ok(counter.cursor >= ticket.number, "con trỏ hàng đợi phải tiến >= số vừa phục vụ");
  });
});

test("2. Walk-in patient (không lấy số online): createVisit thành công với servedQueueTicketNumber=null", async () => {
  await runInTenant(async () => {
    const res = makeRes();
    await createVisit(
      {
        user: { id: String(receptionist._id), role: "receptionist", hospitalId: String(hospital._id) },
        body: {
          patientId: String(patientB._id),
          doctorId: String(doctor._id),
          nurseId: String(nurse._id),
          reason: "Tái khám định kỳ",
        },
      },
      res
    );

    assert.equal(res.statusCode, 201);
    assert.equal(res.body.servedQueueTicketNumber, null);
  });
});

test("3. PeerReview finalize: tự chuyển Visit thoát 'chờ hội chẩn' -> 'đang khám' và gửi thông báo bác sĩ chính", async () => {
  await runInTenant(async () => {
    const visit = await Visit.create({
      hospitalId: hospital._id,
      patientId: patientA._id,
      doctorId: doctor._id,
      nurseId: nurse._id,
      reason: "Theo dõi khối u thùy trán",
      status: "chờ hội chẩn",
    });

    const img = await ImagingResult.create({
      hospitalId: hospital._id,
      visitId: visit._id,
      patientName: "Bệnh nhân A",
      medicalId: "BN-CONT-A",
      imagingType: "MRI",
      procedure: "MRI Sọ não có thuốc cản quang",
      orderDate: new Date(),
      reportDate: new Date(),
      findings: "Nghi ngờ u thần kinh đệm",
      conclusion: "Theo dõi Glioma",
      radiologist: "BS Điều Trị",
    });

    const pr1 = await PeerReview.create({
      hospitalId: hospital._id,
      imagingResultId: img._id,
      visitId: visit._id,
      primaryDoctorId: doctor._id,
      requestType: "conflict",
      status: "awaiting_final",
      readings: [{ doctorId: deptHead._id, submittedAt: new Date(), conclusion: "Glioma bậc cao", malignancyLevel: "high" }],
    });

    const pr2 = await PeerReview.create({
      hospitalId: hospital._id,
      imagingResultId: img._id,
      visitId: visit._id,
      primaryDoctorId: doctor._id,
      requestType: "manual",
      status: "awaiting_final",
      readings: [{ doctorId: deptHead._id, submittedAt: new Date(), conclusion: "Đồng thuận Glioma bậc cao", malignancyLevel: "high" }],
    });

    // Hoàn tất pr1 khi pr2 vẫn đang mở -> Visit KHÔNG được chuyển sớm
    const res1 = makeRes();
    await finalizePeerReview(
      {
        params: { id: String(pr1._id) },
        user: { id: String(deptHead._id), role: "department_head", hospitalId: String(hospital._id) },
        body: { finalConclusion: "Kết luận vòng 1: theo dõi thêm" },
      },
      res1
    );
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.body.data.visitStatusUpdated, false);
    assert.equal((await Visit.findById(visit._id).lean()).status, "chờ hội chẩn");

    // Hoàn tất pr2 (phiếu mở cuối cùng) -> Visit tự chuyển 'đang khám' & bác sĩ điều trị nhận thông báo
    const res2 = makeRes();
    await finalizePeerReview(
      {
        params: { id: String(pr2._id) },
        user: { id: String(deptHead._id), role: "department_head", hospitalId: String(hospital._id) },
        body: { finalConclusion: "Thống nhất Glioma thùy trán phải — đề nghị hội chẩn phẫu thuật" },
      },
      res2
    );
    assert.equal(res2.statusCode, 200);
    assert.equal(res2.body.data.visitStatusUpdated, true);

    const updatedVisit = await Visit.findById(visit._id).lean();
    assert.equal(updatedVisit.status, "đang khám");

    const notifs = await Notification.find({
      hospitalId: hospital._id,
      recipientId: doctor._id,
      type: "result_ready",
      relatedId: img._id,
    }).lean();
    assert.equal(notifs.length, 2, "Bác sĩ điều trị phải nhận đủ 2 thông báo cho 2 phiếu bình duyệt");
    assert.ok(
      notifs.some((n) => /Thống nhất Glioma/.test(n.message)),
      "Thông báo kết luận cuối phải chứa nội dung kết luận của phiếu bình duyệt mới nhất"
    );
  });
});

test("4. TaskBoard 8 bước tự động đồng bộ xuyên suốt các mốc lâm sàng và bảo toàn mốc SLA đã hoàn thành", async () => {
  await runInTenant(async () => {
    const visit = await Visit.create({
      hospitalId: hospital._id,
      patientId: patientA._id,
      doctorId: doctor._id,
      nurseId: nurse._id,
      reason: "Chụp MRI tầm soát",
      status: "đang chờ",
    });

    const created = await createTasksForVisit(visit._id, hospital._id);
    assert.equal(created.length, 8);

    // Mốc 1: Điều dưỡng đo sinh hiệu -> Step 1 completed, Step 2 in_progress
    const vitalsRes = makeRes();
    await updateVitals(
      {
        params: { id: String(visit._id) },
        user: { id: String(nurse._id), role: "nurse", hospitalId: String(hospital._id) },
        body: { vitals: { bloodPressure: "120/80", pulse: 76, temperature: 36.7, spo2: 99, respiratoryRate: 18 } },
      },
      vitalsRes
    );
    assert.equal(vitalsRes.statusCode, 200);

    let tasks = await Task.find({ visitId: visit._id }).sort({ stepNumber: 1 }).lean();
    assert.equal(tasks[0].status, "completed");
    assert.ok(tasks[0].completedAt);
    assert.equal(tasks[1].status, "in_progress");
    assert.ok(tasks[1].startedAt);

    // Mốc 2: Bác sĩ chỉ định MRI -> Steps 1..3 completed, Step 4 in_progress
    const mriRes = makeRes();
    await createMriOrder(
      {
        params: { id: String(visit._id) },
        user: { id: String(doctor._id), role: "doctor", hospitalId: String(hospital._id) },
        body: { region: "Sọ não", requestAiAnalysis: true },
      },
      mriRes
    );
    assert.equal(mriRes.statusCode, 200);

    tasks = await Task.find({ visitId: visit._id }).sort({ stepNumber: 1 }).lean();
    assert.deepEqual(
      tasks.slice(0, 4).map((t) => t.status),
      ["completed", "completed", "completed", "in_progress"]
    );

    // Mốc 3..5: KTV chụp -> AI chạy xong -> Bác sĩ ký duyệt -> Step 8 in_progress
    await syncWorkflowTasks({ visitId: visit._id, hospitalId: hospital._id, completeSteps: [4, 5], activeStep: 6 });
    await syncWorkflowTasks({ visitId: visit._id, hospitalId: hospital._id, completeSteps: [6, 7], activeStep: 8 });
    tasks = await Task.find({ visitId: visit._id }).sort({ stepNumber: 1 }).lean();
    assert.deepEqual(
      tasks.map((t) => t.status),
      ["completed", "completed", "completed", "completed", "completed", "completed", "completed", "in_progress"]
    );

    // Mốc 6: Hoàn tất & thanh toán đóng ca -> Step 8 completed, các bước đã completed KHÔNG bị ghi đè thành skipped
    await Visit.updateOne({ _id: visit._id }, { $set: { status: "hoàn tất" } });
    const inv = await Invoice.findOne({ visitId: visit._id }).sort({ createdAt: -1 });
    inv.status = "đã thanh toán";
    await inv.save();
    const visitFresh = await Visit.findById(visit._id);
    const closed = await syncVisitAfterPayment(visitFresh, inv._id);
    assert.equal(closed, true);

    tasks = await Task.find({ visitId: visit._id }).sort({ stepNumber: 1 }).lean();
    assert.deepEqual(
      tasks.map((t) => t.status),
      ["completed", "completed", "completed", "completed", "completed", "completed", "completed", "completed"]
    );
    assert.ok(tasks[7].completedAt, "Bước 8 phải có completedAt để tính SLA thanh toán");
  });
});

test("5. Ca khám không chụp MRI chuyển 'hoàn tất': giữ Step 8 'in_progress' khi còn hóa đơn chưa thu", async () => {
  await runInTenant(async () => {
    const visit = await Visit.create({
      hospitalId: hospital._id,
      patientId: patientB._id,
      doctorId: doctor._id,
      nurseId: nurse._id,
      reason: "Khám tư vấn nội thần kinh",
      status: "đang khám",
    });
    await createTasksForVisit(visit._id, hospital._id);

    const res = makeRes();
    await updateStatus(
      {
        params: { id: String(visit._id) },
        user: { id: String(doctor._id), role: "doctor", hospitalId: String(hospital._id) },
        body: { status: "hoàn tất" },
      },
      res
    );
    assert.equal(res.statusCode, 200);

    const tasks = await Task.find({ visitId: visit._id }).sort({ stepNumber: 1 }).lean();
    assert.equal(tasks[0].status, "completed");
    assert.equal(tasks[1].status, "completed");
    assert.deepEqual(
      tasks.slice(2, 7).map((t) => t.status),
      ["skipped", "skipped", "skipped", "skipped", "skipped"]
    );
    assert.equal(tasks[7].status, "in_progress", "Bước 8 phải ở in_progress chờ thu ngân thanh toán");
  });
});

test("6. Prescription -> Invoice sync: tạo hóa đơn mới, gộp vào hóa đơn đang chờ, và tách hóa đơn bổ sung khi MRI đã thanh toán", async () => {
  await runInTenant(async () => {
    // Case A: Visit chưa có hóa đơn -> lưu đơn thuốc tự sinh hóa đơn gồm exam + drug
    const visitA = await Visit.create({
      hospitalId: hospital._id,
      patientId: patientA._id,
      doctorId: doctor._id,
      nurseId: nurse._id,
      reason: "Kê đơn động kinh",
      status: "đang khám",
    });
    const rxA = await Prescription.create({
      hospitalId: hospital._id,
      patient_id: patientA._id,
      visitId: visitA._id,
      doctorId: doctor._id,
      doctor_name: "BS Điều Trị",
      diagnosis: "Động kinh cục bộ",
      drugs: [{ name: drugDoc.name, quantity: 10, unit: "Viên", dosage: "1 viên x 2" }],
    });
    const invA = await ensurePrescriptionPendingInvoice(rxA);
    assert.ok(invA, "Phải tạo hóa đơn chờ thanh toán ngay khi lưu đơn");
    assert.equal(invA.status, "chờ thanh toán");
    assert.equal(invA.totalAmount, 200000 + 10 * 15000);
    assert.equal(String((await Prescription.findById(rxA._id).lean()).invoiceId), String(invA._id));

    // Case B: Visit đã thanh toán hóa đơn MRI tạm ứng -> kê đơn tự sinh hóa đơn bổ sung chỉ chứa tiền thuốc
    const visitB = await Visit.create({
      hospitalId: hospital._id,
      patientId: patientB._id,
      doctorId: doctor._id,
      nurseId: nurse._id,
      reason: "Sau chụp MRI cần kê thuốc",
      status: "đang khám",
    });
    const paidMriInv = await Invoice.create({
      hospitalId: hospital._id,
      patientId: patientB._id,
      visitId: visitB._id,
      items: [
        { description: "Khám bệnh", amount: 200000, type: "exam" },
        { description: "Chụp MRI Sọ não", amount: 1600000, type: "mri" },
      ],
      totalAmount: 1800000,
      status: "đã thanh toán",
    });
    visitB.invoiceId = paidMriInv._id;
    await visitB.save();

    const rxB = await Prescription.create({
      hospitalId: hospital._id,
      patient_id: patientB._id,
      visitId: visitB._id,
      doctorId: doctor._id,
      doctor_name: "BS Điều Trị",
      diagnosis: "Giảm phù não",
      drugs: [{ name: drugDoc.name, quantity: 4, unit: "Viên", dosage: "2 viên/ngày" }],
    });
    const invB = await ensurePrescriptionPendingInvoice(rxB);
    assert.ok(invB, "Phải sinh hóa đơn bổ sung tiền thuốc khi hóa đơn MRI đã thu");
    assert.notEqual(String(invB._id), String(paidMriInv._id));
    assert.equal(invB.status, "chờ thanh toán");
    assert.equal(invB.totalAmount, 4 * 15000);
    assert.equal(invB.items.length, 1);
    assert.equal(invB.items[0].type, "drug");
    assert.equal(String((await Prescription.findById(rxB._id).lean()).invoiceId), String(invB._id));
  });
});
