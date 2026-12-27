import { Schema, model } from "mongoose";
import { patientIsolationPlugin } from "../../../plugins/patientIsolation.plugin.js";

const labOrderSchema = new Schema({
  visitId: { type: Schema.Types.ObjectId, ref: "Visit", default: null, index: true },
  hospitalId: {
    type: Schema.Types.ObjectId,
    ref: "Hospital",
    required: false, default: null
  },
  patient_id: { 
    type: Schema.Types.ObjectId, 
    ref: "User",
    required: true
  },
  patient_gender: { 
    type: String, 
    enum: ["Nam", "Nữ", null], // null = chưa có giới tính → không so khoảng tham chiếu theo giới
    default: null
  },
  barcode: { 
    type: String, 
    required: true,
    unique: true,
    trim: true
  }, // Mã vạch kết nối với máy LIS giả lập
  category: { 
    type: String, 
    enum: ["HOA_SINH", "HUYET_HOC"],
    required: true
  },
  // [P2-7] Vòng đời: PENDING → RESULTED (LIS trả) → VERIFIED (bác sĩ duyệt).
  // COMPLETED giữ lại để tương thích dữ liệu cũ; kết quả chỉ được coi là hoàn tất sau VERIFIED.
  status: { 
    type: String, 
    enum: ["PENDING", "COLLECTED", "RESULTED", "VERIFIED", "COMPLETED", "REJECTED"],
    default: "PENDING",
    index: true
  },
  specimenStatus: {
    type: String,
    enum: ["PENDING", "COLLECTED", "RECEIVED", "RESULTED", "VERIFIED"],
    default: "PENDING",
    index: true
  },
  ordered_at: { 
    type: Date, 
    default: Date.now 
  },
  collected_at: { type: Date, default: null },
  received_at: { type: Date, default: null },
  resulted_at: { 
    type: Date 
  },
  verified_at: { type: Date, default: null },
  verified_by: { type: Schema.Types.ObjectId, ref: "User", default: null },
  // Người nhập kết quả lần gần nhất (null khi máy LIS gửi) — người này không được tự duyệt
  resulted_by: { type: Schema.Types.ObjectId, ref: "User", default: null },
  resulted_source: { type: String, enum: ["", "lis_machine", "manual"], default: "" },
  // Cảnh báo giá trị nguy kịch (critical value) — phải báo ngay cho bác sĩ điều trị
  hasCriticalValue: { type: Boolean, default: false, index: true },
  criticalValues: [{ type: String }],
  // Kết quả cũ bị thay khi máy gửi lại trước lúc bác sĩ duyệt (giữ dấu vết, gồm giá trị nguy kịch)
  resultHistory: { type: [Schema.Types.Mixed], default: [] },
  criticalNotifiedAt: { type: Date, default: null },
  results: [{
    biomarker_code: { type: String, required: true },
    biomarker_name: { type: String, required: true },
    value_result: { type: Number, required: true },
    unit: { type: String, required: true, default: "N/A" },
    is_abnormal: { type: Boolean, default: false }, // Đánh dấu nếu vượt ngưỡng tham chiếu
    abnormal_direction: { type: String, enum: ['HIGH', 'LOW', ''], default: '' }, // Hướng lệch: cao hay thấp
    reference_range_display: { type: String, default: '' }, // Chuỗi khoảng tham chiếu đã format sẵn: e.g. "3.9 - 6.4" hoặc "<= 37"
    is_critical: { type: Boolean, default: false },
    critical_note: { type: String, default: '' }
  }]
}, {
  timestamps: true
});

labOrderSchema.index({ patient_id: 1, ordered_at: -1 });
labOrderSchema.index({ status: 1, specimenStatus: 1 });
labOrderSchema.plugin(patientIsolationPlugin);

export const LabOrder = model("LabOrder", labOrderSchema, "lab_orders");
export default LabOrder;
