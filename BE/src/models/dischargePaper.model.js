import { Schema, model } from "mongoose";
import { patientIsolationPlugin } from "../plugins/patientIsolation.plugin.js";

const dischargePaperSchema = new Schema({
  visitId: { type: Schema.Types.ObjectId, ref: "Visit", default: null, index: true },
  hospitalId: {
    type: Schema.Types.ObjectId,
    ref: "Hospital",
    required: false, default: null,
    index: true
  },
  patient_id: {
    type: Schema.Types.ObjectId,
    ref: "User",
    required: true,
    index: true
  },
  doctor_name: {
    type: String,
    required: true,
    default: "Bác sĩ điều trị"
  },
  dischargeNo: {
    type: String,
    default: ""
  },
  hospitalNo: {
    type: String,
    default: ""
  },
  dateIn: {
    type: Date,
    default: null
  },
  dateOut: {
    type: Date,
    default: null
  },
  diagnosis: {
    type: String,
    default: ""
  },
  treatment: {
    type: String,
    default: ""
  },
  note: {
    type: String,
    default: ""
  },
  recorded_at: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true
});

dischargePaperSchema.plugin(patientIsolationPlugin);

export const DischargePaper = model("DischargePaper", dischargePaperSchema, "discharge_papers");
export default DischargePaper;
