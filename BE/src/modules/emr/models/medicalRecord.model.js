import { Schema, model } from "mongoose";
import { patientIsolationPlugin } from "../../../plugins/patientIsolation.plugin.js";

const medicalRecordSchema = new Schema(
  {
    hospitalId: {
      type: Schema.Types.ObjectId,
      ref: 'Hospital',
      required: false, default: null,
    },
    patientId: {
      type: String,
      required: true,
      trim: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    patientName: {
      type: String,
      required: true,
      trim: true,
    },
    gender: {
      type: String,
      enum: ["Nam", "Nữ", "Khác", ""], // để trống khi chưa có giới tính (không tự gán "Nam")
      default: "",
    },
    // Để trống (null) khi chưa có tuổi — không tự điền giá trị giả.
    age: {
      type: Number,
      default: null,
      min: 0,
      max: 150,
    },

    admissionType: {
      type: String,
      enum: ["Ngoại trú", "Nội trú", "Cấp cứu"],
      default: "Ngoại trú",
    },
    department: {
      type: String,
      required: true,
      default: "Khoa Ung Thư Não",
    },
    paymentMethod: {
      type: String,
      enum: ["BHYT", "Viện phí", "Dịch vụ"],
      default: "Viện phí",
    },
    // Để trống khi bác sĩ chưa ghi chẩn đoán; ký số bệnh án yêu cầu có chẩn đoán (emr.controller).
    diagnosis: {
      type: String,
      default: "",
    },
    treatmentPlan: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: ["Đang điều trị", "Xuất viện", "Cấp cứu"],
      default: "Đang điều trị",
    },
    dischargeDate: {
      type: Date,
      default: null,
    },
    doctorInCharge: {
      type: String,
      default: "",
    },
    signStatus: {
      type: String,
      enum: ["Chưa duyệt", "Đã duyệt", "Đã ký số"],
      default: "Chưa duyệt",
    },
    allergies: [
      {
        type: String,
      },
    ],
    wardId: {
      type: String,
      default: "",
      trim: true,
    },
    currentVersion: {
      type: Number,
      default: 1,
    },

    // [TT 13/2025/TT-BYT (thay TT 13/2025) & LUẬT LƯU TRỮ 2024 & NEURO-ONCOLOGY]: Động cơ thời hạn lưu trữ hồ sơ bệnh án
    retentionCategory: {
      type: String,
      enum: [
        "ngoai_tru",
        "noi_tru",
        "tai_nan_lao_dong",
        "tam_than",
        "tu_vong",
        "neuro_oncology_malignant",
        "neuro_oncology_benign",
        "neuro_oncology_metastatic",
        "clinical_trial_participant",
        "deceased_neuro_oncology",
      ],
      default: "neuro_oncology_malignant",
      required: true,
    },
    retentionYears: {
      type: Number,
      default: 30,
    },
    retentionExpiresAt: {
      type: Date,
      default: null,
    },
    legalHold: {
      isHeld: { type: Boolean, default: false },
      reason: { type: String, default: "" },
      heldBy: { type: String, default: "" },
      heldAt: { type: Date, default: null },
    },
    requiresReview: {
      type: Boolean,
      default: false, // true cho các hồ sơ chuyển đổi từ hệ thống cũ cần rà soát
    },

    // [NEURO-ONCOLOGY / WHO CNS5 (2021)]: Phân độ mô bệnh học và chẩn đoán u sọ não
    whoGrade: {
      type: String,
      enum: ["Grade 1", "Grade 2", "Grade 3", "Grade 4", "Chưa xác định", ""],
      default: "",
    },
    tumorType: {
      type: String,
      enum: ["Glioma", "Meningioma", "Pituitary", "Metastatic", "Khác", ""],
      default: "",
    },
    molecularMarkers: {
      idhStatus: { type: String, default: "" }, // IDH1/IDH2 mutant vs wildtype
      mgmtMethylation: { type: String, default: "" }, // Methylated vs Unmethylated
      codeletion1p19q: { type: String, default: "" }, // Co-deleted vs Non-codeleted
      tertPromoter: { type: String, default: "" },
      atrxStatus: { type: String, default: "" },
      egfrAmplification: { type: String, default: "" },
      h3k27mStatus: { type: String, default: "" },
      brafMutation: { type: String, default: "" },
    },

    // [DICOM HYBRID MINI-PACS INTEGRITY]: Băm kiểm tra tính toàn vẹn gói DICOM (.zip)
    dicomIntegrityHash: {
      type: String,
      default: "", // SHA-256 của file nén DICOM gốc
    },

    // [ICH-GCP / THỬ NGHIỆM LÂM SÀNG]: Đánh dấu tham gia nghiên cứu thử nghiệm lâm sàng
    isClinicalTrial: {
      type: Boolean,
      default: false,
    },
    clinicalTrialProtocolId: {
      type: String,
      default: "",
    },

    // [HIPAA §164.312(a)(2)(iv)]: Ghi chú nhạy cảm hỗ trợ mã hóa cấp trường (AES-256-GCM)
    psychiatricNotes: {
      type: String,
      default: "",
    },
    hivStatusNotes: {
      type: String,
      default: "",
    },
    geneticNotes: {
      type: String,
      default: "", // Tư vấn di truyền / NGS ghi chú bảo mật
    },

    // [LUẬT GDĐT 20/2023/QH15 & TT 13/2025/TT-BYT (thay TT 13/2025)]: Chữ ký số y tế pháp lý
    digitalSignatureMetadata: {
      signatureType: {
        type: String,
        // 'internal_hash': mã băm toàn vẹn nội bộ, KHÔNG phải chữ ký số có chứng thư CA
        enum: ["pki_token", "cloud_hsm", "smartcard", "electronic", "internal_hash"],
        default: "electronic",
      },
      certificateSerial: { type: String, default: "" },
      signingAlgorithm: { type: String, default: "" },
      timestampToken: { type: String, default: "" },
      caProvider: { type: String, default: "" },
      signedHash: { type: String, default: "" },
      signedBy: { type: String, default: "" },
      signedAt: { type: Date, default: null },
    },

    // [TT 13/2025/TT-BYT & LUẬT 15/2023/QH15]: Phụ lục bệnh án Append-Only sau khi đã ký số
    addendums: [
      {
        content: { type: String, required: true },
        reason: { type: String, required: true },
        author: { type: String, required: true },
        authorId: { type: Schema.Types.ObjectId, ref: "User" },
        createdAt: { type: Date, default: Date.now },
        signedHash: { type: String, default: "" },
        signedAt: { type: Date, default: Date.now },
      },
    ],

    // [Y LỆNH MIỆNG CẤP CỨU & KÝ BỔ SUNG 24H]: Quy chế quản lý hồ sơ bệnh án & JCI IPSG.2 Read-Back
    verbalOrders: [
      {
        emergencyEventId: { type: Schema.Types.ObjectId, ref: "EmergencyAlert" },
        orderText: { type: String, required: true },
        isControlledSubstance: { type: Boolean, default: false }, // Thuốc gây nghiện, hướng thần
        prescribedAt: { type: Date, default: Date.now },
        prescribedByDoctorId: { type: Schema.Types.ObjectId, ref: "User" },
        prescribedByDoctorName: { type: String, default: "" },
        nurseReceivedId: { type: Schema.Types.ObjectId, ref: "User" },
        nurseReceivedName: { type: String, default: "" },
        isReadBackConfirmed: { type: Boolean, default: false },
        readBackConfirmedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
        readBackConfirmedAt: { type: Date, default: null },
        readBackMethod: {
          type: String,
          // "witness", "bedside_immediate" chỉ còn ở dữ liệu cũ
          enum: ["app_confirm", "otp", "witness", "bedside_immediate", null],
          default: null,
        },
        readBackOtpHash: { type: String, default: null, select: false },
        readBackOtpExpires: { type: Date, default: null },
        readBackOtpAttempts: { type: Number, default: 0 },
        witnessUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
        witnessUserName: { type: String, default: "" },
        countersignDeadline: { type: Date }, // Mặc định 24h từ lúc ra lệnh
        countersignedBy: { type: Schema.Types.ObjectId, ref: "User" },
        countersignedByName: { type: String, default: "" },
        countersignedAt: { type: Date, default: null },
        signatureHash: { type: String, default: "" },
        escalatedReadBackAt: { type: Date, default: null },
        overdueAt: { type: Date, default: null },
        status: {
          type: String,
          enum: [
            "pending_readback",
            "readback_confirmed",
            "fully_signed",
            "rejected",
            // Y lệnh trước v3.4 chưa xác minh được đọc lại (xem scripts/migrateVerbalOrdersV34.js)
            "legacy_unverified",
            // Tên cũ, chỉ để bản ghi chưa migrate vẫn lưu được; code không ghi mới
            "pending_countersign",
            "countersigned",
            "overdue_warning",
          ],
          default: "pending_readback",
        },
        legacyStatus: { type: String, default: null },
        rejectionReason: { type: String, default: "" },
      },
    ],
  },
  {
    timestamps: true,
  }
);

medicalRecordSchema.index({ patientId: 1, updatedAt: -1 });
medicalRecordSchema.index({ userId: 1, updatedAt: -1 });
medicalRecordSchema.index({ signStatus: 1, updatedAt: -1 });
medicalRecordSchema.index({ "verbalOrders._id": 1 });
medicalRecordSchema.index({ "verbalOrders.status": 1, "verbalOrders.countersignDeadline": 1 });
medicalRecordSchema.index({ "verbalOrders.nurseReceivedId": 1, "verbalOrders.status": 1 });
medicalRecordSchema.index({ "verbalOrders.prescribedByDoctorId": 1, "verbalOrders.status": 1 });

medicalRecordSchema.plugin(patientIsolationPlugin);

export const MedicalRecord = model("MedicalRecord", medicalRecordSchema);
export default MedicalRecord;
