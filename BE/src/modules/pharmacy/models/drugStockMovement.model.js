import { Schema, model } from "mongoose";
import { patientIsolationPlugin } from "../../../plugins/patientIsolation.plugin.js";

/**
 * DrugStockMovement — Sổ cái biến động tồn kho dược phẩm (tách khỏi mảng nhúng Drug.stockMovements)
 * Tuân thủ pattern-outlier / fundamental-document-size của MongoDB: ngăn document Drug phình vượt ngưỡng 16MB
 * khi phát thuốc liên tục nhiều năm, vẫn đảm bảo vết kiểm toán đầy đủ theo TT 13/2025/TT-BYT.
 */
const drugStockMovementSchema = new Schema(
  {
    hospitalId: {
      type: Schema.Types.ObjectId,
      ref: "Hospital",
      required: false, default: null,
    },
    drugId: {
      type: Schema.Types.ObjectId,
      ref: "Drug",
      required: true,
    },
    type: {
      type: String,
      enum: [
        "import",
        "dispense",
        "export",
        "refund",
        "adjustment",
        "clinical_trial_dispense",
        "return_quarantine",
        "cancel_restock",
      ],
      required: true,
    },
    quantity: { type: Number, required: true },
    invoiceId: { type: Schema.Types.ObjectId, ref: "Invoice", default: null },
    visitId: { type: Schema.Types.ObjectId, ref: "Visit", default: null },
    performedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    reason: { type: String, default: "" },
    batchNumber: { type: String, default: null },
    balanceAfter: { type: Number, default: 0 },
    timestamp: { type: Date, default: Date.now },
  },
  { timestamps: false }
);

drugStockMovementSchema.index({ drugId: 1, timestamp: -1 });
drugStockMovementSchema.index({ invoiceId: 1 }, { sparse: true });
drugStockMovementSchema.index({ timestamp: -1 });

drugStockMovementSchema.plugin(patientIsolationPlugin);

export const DrugStockMovement = model("DrugStockMovement", drugStockMovementSchema, "drug_stock_movements");
export default DrugStockMovement;

