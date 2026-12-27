/**
 * Sync MongoDB indexes for Single-Hospital Architecture.
 *
 * Safe by default (dry-run): inspects existing indexes vs Mongoose schema definitions
 * on the core single-hospital collections and prints which legacy `hospitalId_1_*`
 * indexes would be dropped and which simplified ESR indexes would be created.
 *
 * Pass `--apply` to execute `Model.syncIndexes()` against MONGO_URI.
 *
 * Usage:
 *   node scripts/syncSingleHospitalIndexes.js          # dry-run preview
 *   node scripts/syncSingleHospitalIndexes.js --apply  # apply index sync
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

import { Visit } from "../src/models/visit.model.js";
import { Invoice } from "../src/modules/billing/models/invoice.model.js";
import { DicomStudy } from "../src/modules/imaging/models/dicomStudy.model.js";
import { DicomSeries } from "../src/modules/imaging/models/dicomSeries.model.js";
import { ImagingResult } from "../src/modules/imaging/models/imagingResult.model.js";
import { AiJob } from "../src/modules/imaging/models/aiJob.model.js";
import { LabOrder } from "../src/modules/laboratory/models/labOrder.model.js";
import { MedicalRecord } from "../src/modules/emr/models/medicalRecord.model.js";
import { CareSheet } from "../src/modules/emr/models/careSheet.model.js";
import { Consultation } from "../src/modules/emr/models/consultation.model.js";
import { ConsentForm } from "../src/modules/emr/models/consentForm.model.js";
import { VitalSign } from "../src/modules/emr/models/vitalSign.model.js";
import { DataPrivacyConsent } from "../src/modules/emr/models/dataPrivacyConsent.model.js";
import { DsarRequest } from "../src/modules/emr/models/dsarRequest.model.js";
import { StoredMedicalFile } from "../src/models/storedMedicalFile.model.js";
import { SupportTicket } from "../src/models/supportTicket.model.js";
import { Assignment } from "../src/models/assignment.model.js";
import { AuditLog } from "../src/models/auditLog.model.js";
import { DrugReport } from "../src/models/drugReport.model.js";
import { EmergencyAlert } from "../src/models/emergencyAlert.model.js";
import { PeerReview } from "../src/models/peerReview.model.js";
import { SwapRequest } from "../src/models/swapRequest.model.js";
import { Task } from "../src/models/task.model.js";
import { WorkSchedule } from "../src/models/workSchedule.model.js";
import { User } from "../src/modules/auth/models/user.model.js";
import { BhytInfo } from "../src/modules/billing/models/bhytInfo.model.js";
import { RevenueReport } from "../src/modules/billing/models/revenueReport.model.js";
import { HospitalBed } from "../src/modules/hospital/models/hospitalBed.model.js";
import { MriSlot } from "../src/modules/hospital/models/mriSlot.model.js";
import { Drug } from "../src/modules/pharmacy/models/drug.model.js";
import { DrugStockMovement } from "../src/modules/pharmacy/models/drugStockMovement.model.js";
import { Prescription } from "../src/modules/pharmacy/models/prescription.model.js";

const MODELS = [
  Visit,
  Invoice,
  DicomStudy,
  DicomSeries,
  ImagingResult,
  AiJob,
  LabOrder,
  MedicalRecord,
  CareSheet,
  Consultation,
  ConsentForm,
  VitalSign,
  DataPrivacyConsent,
  DsarRequest,
  StoredMedicalFile,
  SupportTicket,
  Assignment,
  AuditLog,
  DrugReport,
  EmergencyAlert,
  PeerReview,
  SwapRequest,
  Task,
  WorkSchedule,
  User,
  BhytInfo,
  RevenueReport,
  HospitalBed,
  MriSlot,
  Drug,
  DrugStockMovement,
  Prescription,
];

const apply = process.argv.includes("--apply");

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error("Missing MONGO_URI in BE/.env");
    process.exit(1);
  }

  await mongoose.connect(uri);
  console.log(`Connected to DB "${mongoose.connection.name}" (mode: ${apply ? "APPLY" : "DRY-RUN"})\n`);

  for (const Model of MODELS) {
    const collName = Model.collection.name;
    const diff = await Model.diffIndexes();
    console.log(`[${Model.modelName} (${collName})]`);
    console.log(`  toDrop   (${diff.toDrop.length}):`, diff.toDrop);
    console.log(`  toCreate (${diff.toCreate.length}):`, diff.toCreate.map((idx) => JSON.stringify(Array.isArray(idx) ? idx[0] : idx)));

    if (apply && (diff.toDrop.length > 0 || diff.toCreate.length > 0)) {
      const dropped = await Model.syncIndexes();
      console.log(`  ✔ syncIndexes applied (dropped: ${dropped.length})`);
    }
  }

  if (!apply) {
    console.log("\nDry-run complete. Re-run with `--apply` when ready to update MongoDB indexes.");
  }
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("Index sync failed:", err);
  process.exit(1);
});

