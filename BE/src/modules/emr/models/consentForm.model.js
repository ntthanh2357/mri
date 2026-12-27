import { Schema, model } from "mongoose";
import { patientIsolationPlugin } from "../../../plugins/patientIsolation.plugin.js";

const consentFormSchema = new Schema(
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
    procedureName: {
      type: String,
      required: true,
    },
    risks: {
      type: String,
      required: true,
    },
    doctorExplanation: {
      type: String,
      required: true,
    },
    doctorSigned: {
      type: Boolean,
      default: false,
    },
    patientSigned: {
      type: Boolean,
      default: false,
    },
    doctorSignature: {
      type: String, // Tên bác sĩ ký xác thực
      default: "",
    },
    patientSignature: {
      type: String, // Tên bệnh nhân/đại diện ký xác thực
      default: "",
    },
    // Module S — Đồng thuận tiêm thuốc cản quang Gadolinium
    visitId: { type: Schema.Types.ObjectId, ref: "Visit", default: null, index: true },
    patientId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    allergyChecklist: {
      contrastAllergy: { type: String, enum: ['yes', 'no', 'unknown'], default: 'no' }, // Tiền sử dị ứng cản quang
      gfrLevel: { type: Number, default: null },                                        // eGFR (mL/min/1.73m²)
      isPregnant: { type: Boolean, default: false },                                    // Mang thai
      isBreastfeeding: { type: Boolean, default: false },                               // Cho con bú
      kidneyDisease: { type: Boolean, default: false },                                 // Tiền sử bệnh thận mạn
      severeAsthma: { type: Boolean, default: false },                                  // Hen phế quản nặng
    },
    riskLevel: {
      type: String,
      enum: ['low', 'moderate', 'high'],
      default: 'low'
    },
    isBlockedByChecklist: { type: Boolean, default: false },
    isDoctorOverridden: { type: Boolean, default: false },
    doctorOverrideReason: { type: String, default: "" },
    doctorOverrideByUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    signedAt: { type: Date, default: null },
    // UC-PAT-06 — bệnh nhân tự trả lời bảng sàng lọc và ký trên app
    patientChecklistAt: { type: Date, default: null },
    patientSignatureKind: { type: String, enum: ['', 'drawn', 'typed'], default: '' },
    patientSignatureSvg: { type: String, default: "" }, // đường SVG (viewBox 0 0 300 120) khi ký bằng tay
    patientSignedAt: { type: Date, default: null },
    // Chuẩn hóa Chữ ký số y tế PKI / Cloud HSM / SmartCard theo NĐ 130/2018/NĐ-CP & TT 13/2025/TT-BYT (thay TT 46/2018)
    digitalSignatureMetadata: {
      signatureType: { type: String, enum: ['electronic', 'pki_token', 'cloud_hsm', 'smartcard'], default: 'electronic' },
      certificateSerial: { type: String, default: "" },
      signingAlgorithm: { type: String, default: "" },
      timestampToken: { type: String, default: "" },
      caProvider: { type: String, default: "" },
      signedHash: { type: String, default: "" },
      signedAt: { type: Date, default: null },
    },
  },
  {
    timestamps: true,
  }
);

consentFormSchema.index({ medicalRecordId: 1, createdAt: -1 });
consentFormSchema.index({ patientId: 1, createdAt: -1 });
consentFormSchema.plugin(patientIsolationPlugin);

export const ConsentForm = model("ConsentForm", consentFormSchema);
export default ConsentForm;
