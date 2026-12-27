import { Schema, model } from "mongoose";
import { patientIsolationPlugin } from "../../../plugins/patientIsolation.plugin.js";

/**
 * Model: DsarRequest (Data Subject Access / Erasure / Rectification / Restriction Request)
 * Tuân thủ Điều 4 Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 & Điều 5 Nghị định 356/2025/NĐ-CP.
 */

export const DSAR_REQUEST_TYPES = [
  "delete_account",
  "export_data",
  "rectify_data",
  "restrict_processing",
];

export const DSAR_STATUSES = [
  "pending",
  "acknowledged",
  "completed",
  "rejected_legal_retention",
];

/**
 * Cộng thêm N ngày làm việc (bỏ Thứ 7, Chủ nhật) — dùng cho mốc 2 ngày làm việc xác nhận tiếp nhận (khoản 2 Điều 5 NĐ 356/2025).
 */
export const addBusinessDays = (startDate, businessDays) => {
  const result = new Date(startDate.getTime());
  let added = 0;
  while (added < businessDays) {
    result.setDate(result.getDate() + 1);
    const day = result.getDay();
    if (day !== 0 && day !== 6) {
      added += 1;
    }
  }
  return result;
};

/**
 * Tính mốc thời hạn xử lý đúng Điều 5 Nghị định 356/2025/NĐ-CP:
 * - Xác nhận tiếp nhận: 2 ngày làm việc
 * - Cung cấp / chỉnh sửa dữ liệu: 10 ngày
 * - Hạn chế xử lý: 15 ngày
 * - Xóa dữ liệu: 20 ngày
 */
export const computeDsarDeadlines = (requestType, fromDate = new Date()) => {
  const base = fromDate instanceof Date ? fromDate : new Date(fromDate);
  const acknowledgeDueAt = addBusinessDays(base, 2);

  const completionDaysMap = {
    export_data: 10,
    rectify_data: 10,
    restrict_processing: 15,
    delete_account: 20,
  };
  const completionDays = completionDaysMap[requestType] ?? 20;
  const completionDueAt = new Date(base.getTime() + completionDays * 24 * 60 * 60 * 1000);

  return { acknowledgeDueAt, completionDueAt, completionDays };
};

const dsarRequestSchema = new Schema(
  {
    hospitalId: {
      type: Schema.Types.ObjectId,
      ref: "Hospital",
      default: null,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    requestType: {
      type: String,
      enum: DSAR_REQUEST_TYPES,
      required: true,
    },
    reason: {
      type: String,
      trim: true,
      default: "",
      maxlength: 1000,
    },
    status: {
      type: String,
      enum: DSAR_STATUSES,
      default: "pending",
      index: true,
    },
    acknowledgeDueAt: {
      type: Date,
      required: true,
    },
    completionDueAt: {
      type: Date,
      required: true,
    },
    legalRetentionNotice: {
      type: String,
      default: "",
    },
    resolutionNote: {
      type: String,
      trim: true,
      default: "",
      maxlength: 1000,
    },
    resolvedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    ipAddress: {
      type: String,
      default: "",
    },
  },
  {
    timestamps: true,
  }
);

dsarRequestSchema.index({ patientId: 1, createdAt: -1 });
dsarRequestSchema.index({ status: 1, completionDueAt: 1 });
dsarRequestSchema.plugin(patientIsolationPlugin);

export const DsarRequest = model("DsarRequest", dsarRequestSchema);
export default DsarRequest;

