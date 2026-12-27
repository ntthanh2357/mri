import assert from "node:assert";
import mongoose from "mongoose";
import { Hospital } from "../modules/hospital/models/hospital.model.js";
import { User } from "../modules/auth/models/user.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";
import { Consultation } from "../modules/emr/models/consultation.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { PeerReview } from "../models/peerReview.model.js";
import { addConsultationDiscussion, voteConsultation } from "../modules/emr/emr.controller.js";
import { detectMajorAiDiscrepancy, feedbackImagingResultAI } from "../modules/imaging/imaging.controller.js";
import { signUploadPath } from "../middlewares/uploadSignature.middleware.js";

const mockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
  };
  return res;
};

describe("MDT Tumor Board — Thảo luận đa chuyên khoa & Biểu quyết đồng thuận", () => {
  it("Nhiều bác sĩ đa chuyên khoa thảo luận, biểu quyết (1 BS = 1 phiếu), chặn liên viện (403) và chặn sau khi Chủ tọa khóa (409)", async () => {
        if (mongoose.connection.readyState === 0) {
          await mongoose.connect(process.env.TEST_MONGO_URI || process.env.MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test");
        }
        const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const hospA = await Hospital.create({ name: `BV MDT A ${suffix}`, code: `MDTA${suffix}`, status: "active" });
        const hospB = await Hospital.create({ name: `BV MDT B ${suffix}`, code: `MDTB${suffix}`, status: "active" });

        const docNeuro = await User.create({
          email: `mdt_neuro_${suffix}@test.local`, passwordHash: "h", role: "doctor", hospitalId: hospA._id, isVerified: true,
          profile: { name: "BS. Ngoại TK Minh", fullName: "BS. Ngoại TK Minh" },
        });
        const docRad = await User.create({
          email: `mdt_rad_${suffix}@test.local`, passwordHash: "h", role: "radiologist", hospitalId: hospA._id, isVerified: true,
          profile: { name: "BS. CĐHA Lan", fullName: "BS. CĐHA Lan" },
        });
        const docOther = await User.create({
          email: `mdt_other_${suffix}@test.local`, passwordHash: "h", role: "doctor", hospitalId: hospB._id, isVerified: true,
          profile: { name: "BS. Viện Khác", fullName: "BS. Viện Khác" },
        });

        const record = await MedicalRecord.create({
          hospitalId: hospA._id,
          patientId: `BNMDT${suffix}`,
          patientName: "BN MDT Test",
          medicalId: `BNMDT${suffix}`,
          diagnosis: "U thần kinh đệm thùy trán phải",
        });

        const consult = await Consultation.create({
          hospitalId: hospA._id,
          medicalRecordId: record._id,
          participants: ["BS. Chủ tọa"],
          clinicalSummary: "Đau đầu tăng dần, MRI có khối ngấm thuốc viền 32x28mm.",
          diagnosis: "Glioblastoma nghi ngờ độ IV",
          treatmentConclusion: "Vi phẫu lấy u tối đa + xạ trị hóa trị đồng thời (Stupp).",
          consultationType: "tumor_board",
        });

        try {
          // 1. BS Lâm sàng gửi thảo luận — hệ thống tự gắn specialty từ vai trò/hồ sơ thật (không cho client tự mạo danh)
          const r1 = mockRes();
          await addConsultationDiscussion(
            {
              params: { id: String(consult._id) },
              user: docNeuro,
              body: { specialty: "xa_tri", stance: "agree", message: "Đồng ý chỉ định vi phẫu có định vị thần kinh Neuronavigation." },
            },
            r1
          );
          assert.strictEqual(r1.statusCode, 201);
          assert.strictEqual(r1.body.data.discussions.length, 1);
          assert.strictEqual(r1.body.data.discussions[0].specialty, "noi_than_kinh");
          assert.ok(r1.body.data.participants.includes("BS. Ngoại TK Minh"));

          // 2. BS CĐHA gửi ý kiến đề xuất chỉnh — tự động gắn 'cdha'
          const r2 = mockRes();
          await addConsultationDiscussion(
            {
              params: { id: String(consult._id) },
              user: docRad,
              body: { stance: "suggest_change", message: "Đề nghị chụp thêm DTI bó tháp trước mổ để tránh vùng vận động." },
            },
            r2
          );
          assert.strictEqual(r2.statusCode, 201);
          assert.strictEqual(r2.body.data.discussions.length, 2);
          assert.strictEqual(r2.body.data.discussions[1].specialty, "cdha");

          // 3. Biểu quyết: mỗi bác sĩ 1 phiếu, đổi phiếu không tạo trùng
          const v1 = mockRes();
          await voteConsultation({ params: { id: String(consult._id) }, user: docNeuro, body: { decision: "approve", specialty: "ngoai_than_kinh" } }, v1);
          assert.strictEqual(v1.statusCode, 200);
          assert.strictEqual(v1.body.voteSummary.approve, 1);

          const v2 = mockRes();
          await voteConsultation({ params: { id: String(consult._id) }, user: docRad, body: { decision: "modify", specialty: "cdha" } }, v2);
          assert.strictEqual(v2.statusCode, 200);
          assert.strictEqual(v2.body.voteSummary.total, 2);
          assert.strictEqual(v2.body.voteSummary.modify, 1);

          // BS CĐHA đổi phiếu sang approve → tổng vẫn là 2 phiếu (không bị nhân đôi)
          const v2Change = mockRes();
          await voteConsultation({ params: { id: String(consult._id) }, user: docRad, body: { decision: "approve", specialty: "cdha" } }, v2Change);
          assert.strictEqual(v2Change.statusCode, 200);
          assert.strictEqual(v2Change.body.voteSummary.total, 2);
          assert.strictEqual(v2Change.body.voteSummary.approve, 2);
          assert.strictEqual(v2Change.body.voteSummary.modify, 0);

          // 4. Bác sĩ viện khác bị chặn 403
          const rOther = mockRes();
          await addConsultationDiscussion(
            { params: { id: String(consult._id) }, user: docOther, body: { message: "Truy cập trái phép liên viện" } },
            rOther
          );
          assert.strictEqual(rOther.statusCode, 403);

          // 5. Khi Chủ tọa đã khóa (isLocked=true) → chặn cả thảo luận lẫn đổi phiếu (409)
          await Consultation.findByIdAndUpdate(consult._id, { "tumorBoardDetails.isLocked": true });
          const rLocked = mockRes();
          await addConsultationDiscussion(
            { params: { id: String(consult._id) }, user: docNeuro, body: { message: "Thêm ý kiến sau khi đã khóa" } },
            rLocked
          );
          assert.strictEqual(rLocked.statusCode, 409);

          const vLocked = mockRes();
          await voteConsultation(
            { params: { id: String(consult._id) }, user: docNeuro, body: { decision: "reject" } },
            vLocked
          );
          assert.strictEqual(vLocked.statusCode, 409);
        } finally {
          await Consultation.deleteMany({ _id: consult._id }).setOptions({ bypassTenancy: true });
          await MedicalRecord.deleteMany({ _id: record._id }).setOptions({ bypassTenancy: true });
          await User.deleteMany({ _id: { $in: [docNeuro._id, docRad._id, docOther._id] } }).setOptions({ bypassTenancy: true });
          await Hospital.deleteMany({ _id: { $in: [hospA._id, hospB._id] } });
        }
      });

  it("Major Discrepancy khi hiệu chỉnh sai loại u / phủ nhận u độ tin cậy cao tự tạo PeerReview kiểm tra chéo (chặn tự duyệt) & tạm giữ Active Learning", async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.TEST_MONGO_URI || process.env.MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test");
    }

    // 1. Unit check detectMajorAiDiscrepancy
    assert.strictEqual(detectMajorAiDiscrepancy({ originalAiClass: "glioma", originalAiConfidence: 0.92, correctedClass: "notumor" }).isMajor, true);
    assert.strictEqual(detectMajorAiDiscrepancy({ originalAiClass: "glioma", originalAiConfidence: 0.65, correctedClass: "notumor" }).isMajor, false);
    assert.strictEqual(detectMajorAiDiscrepancy({ originalAiClass: "glioma", originalAiConfidence: 0.72, correctedClass: "meningioma" }).isMajor, true);
    assert.strictEqual(detectMajorAiDiscrepancy({ originalAiClass: "glioma", originalAiConfidence: 0.95, correctedClass: "glioma" }).isMajor, false);

    // 2. Integration check feedbackImagingResultAI -> auto PeerReview
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const hosp = await Hospital.create({ name: `BV PR ${suffix}`, code: `BVPR${suffix}`, status: "active" });
    const doc1 = await User.create({
      email: `pr_doc1_${suffix}@test.local`, passwordHash: "h", role: "doctor", hospitalId: hosp._id, isVerified: true,
      profile: { name: "BS. Hiệu chỉnh 1" },
    });
    const doc2 = await User.create({
      email: `pr_rad2_${suffix}@test.local`, passwordHash: "h", role: "radiologist", hospitalId: hosp._id, isVerified: true,
      profile: { name: "BS. CĐHA Kiểm tra chéo 2" },
    });
    const img = await ImagingResult.create({
      hospitalId: hosp._id,
      medicalId: `BNPR${suffix}`,
      patientName: "BN CrossCheck",
      imagingType: "MRI",
      procedure: "MRI Sọ não",
      orderDate: new Date(),
      reportDate: new Date(),
      radiologist: "BS. CĐHA",
      images: ["/uploads/tumor_01.png"],
      aiStatus: "completed",
      aiReport: {
        class_name: "glioma",
        confidence: 0.93,
        sliceResults: [{ sliceIndex: 0, imageUrl: "/uploads/tumor_01.png", class_name: "glioma", confidence: 0.93 }],
      },
      findings: "Khối nghi ngờ",
      conclusion: "Nghi ngờ u",
    });

    try {
      const res = mockRes();
      const signedImgUrl = signUploadPath("/uploads/tumor_01.png");
      await feedbackImagingResultAI(
        {
          user: { id: String(doc1._id), _id: doc1._id, role: "doctor", hospitalId: hosp._id },
          body: {
            imagingResultId: String(img._id),
            imageUrl: signedImgUrl,
            sliceIndex: 0,
            correct_class: "meningioma",
            x: 100, y: 100, w: 80, h: 80,
            note: "Hình ảnh dural tail rõ, nghi u màng não hơn u thần kinh đệm.",
          },
        },
        res
      );
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.data.crossCheckRequired, true);
      assert.strictEqual(res.body.data.aiFeedbackHeldForPeerReview, true);
      assert.ok(res.body.data.peerReviewId, "Phải tự tạo phiếu PeerReview khi đổi loại u");

      const pr = await PeerReview.findById(res.body.data.peerReviewId).setOptions({ bypassTenancy: true }).lean();
      assert.ok(pr);
      assert.strictEqual(pr.requestType, "conflict");
      assert.strictEqual(String(pr.primaryDoctorId), String(doc1._id));
      assert.strictEqual(pr.reviewerIds.length, 1);
      assert.strictEqual(String(pr.reviewerIds[0]), String(doc2._id));
    } finally {
      await PeerReview.deleteMany({ imagingResultId: img._id }).setOptions({ bypassTenancy: true });
      await ImagingResult.deleteMany({ _id: img._id }).setOptions({ bypassTenancy: true });
      await User.deleteMany({ _id: { $in: [doc1._id, doc2._id] } }).setOptions({ bypassTenancy: true });
      await Hospital.deleteMany({ _id: hosp._id });
    }
  });
});
