import { Schema, model } from "mongoose";
import { patientIsolationPlugin } from "../../../plugins/patientIsolation.plugin.js";

const consultationSchema = new Schema(
  {
    hospitalId: {
      type: Schema.Types.ObjectId,
      ref: 'Hospital',
      required: false, default: null
    },
    medicalRecordId: {
      type: Schema.Types.ObjectId,
      ref: "MedicalRecord",
      required: true,
    },
    meetingDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    participants: {
      type: [String], // Danh sách bác sĩ tham gia
      required: true,
      default: [],
    },
    clinicalSummary: {
      type: String,
      required: true,
      default: "",
    },
    diagnosis: {
      type: String,
      required: true,
      default: "",
    },
    treatmentConclusion: {
      type: String,
      required: true,
      default: "",
    },
    // [NEURO-ONCOLOGY TUMOR BOARD]: Hội chẩn đa chuyên khoa ung thư thần kinh
    consultationType: {
      type: String,
      enum: ["ordinary", "tumor_board"],
      default: "ordinary",
      index: true,
    },
    tumorBoardDetails: {
      surgicalPlan: { type: String, default: "" }, // Ngoại thần kinh (vi phẫu, navigation)
      radiotherapyPlan: { type: String, default: "" }, // Xạ phẫu Gamma Knife / CyberKnife / IMRT
      chemotherapyPlan: { type: String, default: "" }, // Hóa chất (Temozolomide phác đồ Stupp)
      molecularReview: { type: String, default: "" }, // Đánh giá IDH, MGMT, 1p/19q
      imagingReview: { type: String, default: "" }, // So sánh MRI đa thời điểm (RANO criteria)
      consensusDecision: { type: String, default: "" }, // Kết luận đồng thuận của Hội đồng
      chairApprovedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
      chairApprovedByName: { type: String, default: "" },
      chairApprovedAt: { type: Date, default: null },
      isLocked: { type: Boolean, default: false },
      scheduledSurgeryDate: { type: Date, default: null },
      radiotherapyEndDate: { type: Date, default: null },
      postOpMriDueAt: { type: Date, default: null },
      postOpMriVisitId: { type: Schema.Types.ObjectId, ref: "Visit", default: null },
      nextSurveillanceDate: { type: Date, default: null },
    },
    // [MDT DISCUSSION & CONSENSUS VOTING]: Luồng thảo luận đa chuyên khoa & biểu quyết giữa các bác sĩ
    discussions: {
      type: [
        {
          authorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
          authorName: { type: String, required: true },
          authorRole: { type: String, default: "doctor" },
          specialty: {
            type: String,
            enum: ["noi_than_kinh", "ngoai_than_kinh", "cdha", "xa_tri", "ung_buou", "giai_phau_benh", "khac"],
            default: "noi_than_kinh",
          },
          stance: {
            type: String,
            enum: ["agree", "suggest_change", "disagree", "note"],
            default: "note",
          },
          message: { type: String, required: true, trim: true },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
    votes: {
      type: [
        {
          doctorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
          doctorName: { type: String, required: true },
          specialty: {
            type: String,
            enum: ["noi_than_kinh", "ngoai_than_kinh", "cdha", "xa_tri", "ung_buou", "giai_phau_benh", "khac"],
            default: "noi_than_kinh",
          },
          decision: {
            type: String,
            enum: ["approve", "modify", "reject"],
            required: true,
          },
          reason: { type: String, default: "", trim: true },
          votedAt: { type: Date, default: Date.now },
        },
      ],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

consultationSchema.index({ medicalRecordId: 1, meetingDate: -1 });
consultationSchema.index({ consultationType: 1, meetingDate: -1 });
consultationSchema.plugin(patientIsolationPlugin);

export const Consultation = model("Consultation", consultationSchema);
export default Consultation;
