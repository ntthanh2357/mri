import { Schema, model } from "mongoose";
import { patientIsolationPlugin } from "../plugins/patientIsolation.plugin.js";

const SCREENING_ANSWER = ["yes", "no", "unsure"];

const visitSchema = new Schema(
  {
    hospitalId: { type: Schema.Types.ObjectId, ref: 'Hospital', required: false, default: null },
    patientId: { type: Schema.Types.ObjectId, ref: 'User' },
    doctorId: { type: Schema.Types.ObjectId, ref: 'User' },
    nurseId: { type: Schema.Types.ObjectId, ref: 'User' },
    technicianId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    date: { type: Date, default: null },
    facility: { type: String, default: "" },
    visitType: { type: String, default: "" },
    documents: [
      {
        docKey: { type: String },
        groupKey: { type: String },
        label: { type: String },
        storageType: { type: String },
        fileUrl: { type: String },
        fileId: { type: String, default: null },
        sha256: { type: String, default: null },
        fileName: { type: String },
        fileType: { type: String },
        manualData: { type: Schema.Types.Mixed },
        uploadedAt: { type: Date, default: Date.now },
        isDeleted: { type: Boolean, default: false },
        deletedAt: { type: Date, default: null },
        deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
      }
    ],
    status: {
      type: String,
      enum: [
        'đang chờ', 'đang khám', 'chờ chụp', 'đang chụp', 'chờ chụp lại', 
        'chờ kết quả AI', 'lỗi AI', 'chờ bác sĩ đọc', 
        'chờ hội chẩn', 'chờ nhập viện', 'chờ chụp sau phẫu thuật', 'tái khám định kỳ', 'no_show',
        'hoàn tất', 'đã đóng', 'đã hủy'
      ],
      default: 'đang chờ'
    },
    priority: { type: String, enum: ['thấp', 'trung bình', 'cao', 'khẩn cấp'], default: 'trung bình' },
    // Chẩn đoán lúc tiếp nhận cấp cứu, hoặc do bệnh nhân tự ghi ở lịch sử khám ngoài viện
    diagnosis: { type: String, default: "" },
    medicalId: { type: String, default: "" },
    doctor: { type: String, default: "" },
    // UC-REC-03 — Số thứ tự gọi khám trong ngày (cấp khi tạo lượt khám) & phòng khám được phân luồng
    queueNumber: { type: Number, default: null },
    clinicRoom: { type: String, default: '' },
    reason: { type: String, default: "" },
    vitals: {
      pulse: { type: Number, default: null },
      bloodPressure: { type: String, default: "" },
      temperature: { type: Number, default: null },
      spo2: { type: Number, default: null },
      respiratoryRate: { type: Number, default: null },
      measuredAt: { type: Date, default: null },
      isAbnormal: { type: Boolean, default: false },
      alerts: { type: [String], default: [] },
      alertDetails: { type: Schema.Types.Mixed, default: [] },
      flags: { type: Schema.Types.Mixed, default: {} }
    },
    // UC-NUR-01: Điều dưỡng gọi bệnh nhân từ phòng tiếp đón vào phòng đo sinh hiệu
    vitalsCall: {
      status: { type: String, enum: ['none', 'called', 'missed'], default: 'none' },
      callCount: { type: Number, default: 0 },
      room: { type: String, default: "" },
      calledAt: { type: Date, default: null },
      calledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
    },
    // UC-NUR-03: Sàng lọc sơ bộ dị ứng & chống chỉ định (hen phế quản, suy thận, phản ứng thuốc cản quang)
    preScreening: {
      screened: { type: Boolean, default: false },
      asthma: {
        answer: { type: String, enum: ['no', 'yes', 'unknown'], default: 'no' },
        note: { type: String, default: "" }
      },
      renalFailure: {
        answer: { type: String, enum: ['no', 'yes', 'unknown'], default: 'no' },
        note: { type: String, default: "" }
      },
      contrastReaction: {
        answer: { type: String, enum: ['no', 'yes', 'unknown'], default: 'no' },
        note: { type: String, default: "" }
      },
      otherAllergies: { type: String, default: "" },
      notes: { type: String, default: "" },
      riskLevel: { type: String, enum: ['none', 'caution', 'high'], default: 'none' },
      flags: { type: [String], default: [] },
      screenedAt: { type: Date, default: null },
      screenedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      screenedByName: { type: String, default: "" }
    },
    // Phiếu chỉ định dịch vụ cận lâm sàng của điều dưỡng (bước giữa sinh hiệu và phiếu thu)
    serviceOrder: {
      services: [{ type: String }],
      diagnosis: { type: String, default: "" },
      priority: { type: String, default: "Thường" },
      orderedAt: { type: Date, default: null },
      orderedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
    },
    mriOrder: {
      region: { type: String, default: "" },
      brain_region: { type: String, default: null },
      instructions: { type: String, default: "" },
      requestAiAnalysis: { type: Boolean, default: false },
      withContrast: { type: Boolean, default: false }, // UC-PAT-06: có tiêm cản quang Gadolinium → bệnh nhân ký phiếu trên app
      clinicalScenario: {
        type: String,
        enum: ['initial_diagnosis', 'pre_op', 'post_op_72h', 'surveillance_rano'],
        default: 'initial_diagnosis'
      },
      protocolCode: { type: String, default: 'BRAIN_TUMOR_STANDARD' },
      mriStatus: {
        type: String,
        enum: ['none', 'ordered', 'safety_checked', 'scanning', 'uploaded', 'completed', 'cancelled'],
        default: 'none'
      },
      priorStudyId: { type: Schema.Types.ObjectId, ref: 'ImagingResult', default: null },
      creatinineEgfr: { type: Number, default: null },
      slotId: { type: Schema.Types.ObjectId, ref: 'MriSlot', default: null },
      imagingResultId: { type: Schema.Types.ObjectId, ref: 'ImagingResult', default: null },
      orderedAt: { type: Date, default: null }
    },
    // Bảng kiểm An toàn MRI (MRI Safety Screening Checklist) trước buồng máy
    mriSafetyChecklist: {
      hasPacemakerOrMetal: { type: Boolean, default: false }, // Chống chỉ định tuyệt đối
      hasClaustrophobia: { type: Boolean, default: false },   // Hội chứng sợ buồng kín
      hasKidneyDisease: { type: Boolean, default: false },    // Tiền sử suy thận mạn / eGFR < 30
      isPregnant: { type: Boolean, default: false },          // Đang mang thai
      metalDetails: { type: String, default: "" },            // Chi tiết dị vật kim loại
      isScreened: { type: Boolean, default: false },          // Đã hoàn thành bảng kiểm
      screenedBy: { type: String, default: "" },              // Họ tên người kiểm tra
      screenedAt: { type: Date, default: null },              // Thời gian kiểm tra
      passed: { type: Boolean, default: false },              // Đủ điều kiện vào buồng
      notes: { type: String, default: "" },
      // Bác sĩ chấp thuận ca có thiết bị kim loại (ghi đè) — lưu vết pháp lý
      overrideReason: { type: String, default: "" },
      overriddenBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      overriddenByName: { type: String, default: "" },
      overriddenAt: { type: Date, default: null },
      mrConditionalDocFileId: { type: String, default: "" } // giấy xác nhận thiết bị MR-conditional khi Bác sĩ CĐHA ghi đè
    },
    // [Q-BILLING-01] Phê duyệt nợ viện phí có thời hạn bởi Quản trị viên bệnh viện (Debt Approval Gate)
    debtApproval: {
      isApproved: { type: Boolean, default: false },
      approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      approvedByName: { type: String, default: "" },
      approvedAt: { type: Date, default: null },
      expiresAt: { type: Date, default: null },
      maxAmount: { type: Number, default: 0 },
      reason: { type: String, default: "" }
    },
    // Bệnh nhân tự khai sàng lọc an toàn MRI trên app trước khi tới chụp (services/mriPrep.service.js).
    // Chỉ để KTV biết trước; KTV vẫn tự hỏi lại và xác nhận ở mriSafetyChecklist.
    patientMriScreening: {
      answers: {
        pacemaker: { type: String, enum: SCREENING_ANSWER },
        aneurysmClip: { type: String, enum: SCREENING_ANSWER },
        cochlearImplant: { type: String, enum: SCREENING_ANSWER },
        metalFragments: { type: String, enum: SCREENING_ANSWER },
        implants: { type: String, enum: SCREENING_ANSWER },
        recentSurgery: { type: String, enum: SCREENING_ANSWER },
        pregnant: { type: String, enum: SCREENING_ANSWER },
        claustrophobia: { type: String, enum: SCREENING_ANSWER },
        cannotLieStill: { type: String, enum: SCREENING_ANSWER },
        tattoo: { type: String, enum: SCREENING_ANSWER },
      },
      details: { type: String, default: "" },
      level: { type: String, enum: ["clear", "attention", "danger"] }, // "danger": khai có thiết bị / kim loại → KTV kiểm tra kỹ
      declaredAt: { type: Date, default: null },
    },
    mriCancelReason: { type: String, default: "" },
    mriRescanReason: { type: String, default: "" },
    mriCancelledAt: { type: Date, default: null },
    mriCancelledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    mriRescanRequestedAt: { type: Date, default: null },
    mriRescanRequestedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    aiResultRef: { type: String, default: null },
    invoiceId: { type: Schema.Types.ObjectId, ref: 'Invoice', default: null },
    // [BUG-06 FIX] Flag để tránh gửi nhắc lịch MRI lặp vô hạn
    reminderSent: { type: Boolean, default: false },
    // Soft Delete tuân thủ Luật Khám bệnh, chữa bệnh 2023 & Thông tư 13/2025/TT-BYT
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true }
);

visitSchema.plugin(patientIsolationPlugin);

// Compound indexes tối ưu hiệu năng truy vấn hàng đợi bác sĩ và lượt khám (mô hình 1 bệnh viện, chuẩn ESR)
visitSchema.index({ status: 1, createdAt: -1 });
visitSchema.index({ doctorId: 1, status: 1 });
visitSchema.index({ technicianId: 1, status: 1 });
visitSchema.index({ nurseId: 1, status: 1 });
visitSchema.index({ patientId: 1, createdAt: -1 });
visitSchema.index({ "mriOrder.imagingResultId": 1 }, { sparse: true });
visitSchema.index({ updatedAt: -1 });

export const Visit = model("Visit", visitSchema);
export default Visit;

