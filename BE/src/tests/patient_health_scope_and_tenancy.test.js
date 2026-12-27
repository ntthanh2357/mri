import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { patientIsolationPlugin as tenancyPlugin } from "../plugins/patientIsolation.plugin.js";
import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { resolvePatientAccessScope } from "../utils/patientScope.util.js";
import { parseLooseVitalEntry } from "../services/vitalSign.service.js";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { VitalSign } from "../models/vitalSign.model.js";
import { LabOrder } from "../models/labOrder.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";
import { CareSheet } from "../modules/emr/models/careSheet.model.js";
import { getPatientVitals, getPatientLabOrders } from "../controllers/patient.controller.js";

const mockRes = () => ({
  statusCode: 200,
  body: null,
  status(c) { this.statusCode = c; return this; },
  json(p) { this.body = p; return this; },
});

const chain = (rows) => ({
  setOptions() { return this; },
  sort() { return this; },
  select() { return this; },
  lean: async () => rows,
});

describe("Patient health scope, tenancy plugin patient_id & MyHealth fallback merges", () => {
  const originals = {
    userFindById: User.findById,
    userFind: User.find,
    visitFind: Visit.find,
    vitalFind: VitalSign.find,
    labFind: LabOrder.find,
    mrFind: MedicalRecord.find,
    csFind: CareSheet.find,
  };

  afterEach(() => {
    User.findById = originals.userFindById;
    User.find = originals.userFind;
    Visit.find = originals.visitFind;
    VitalSign.find = originals.vitalFind;
    LabOrder.find = originals.labFind;
    MedicalRecord.find = originals.mrFind;
    CareSheet.find = originals.csFind;
  });

  it("tenancyPlugin filters patient_id-keyed models by patient_id when store.role === 'patient'", async () => {
    const schema = new mongoose.Schema({
      hospitalId: mongoose.Schema.Types.ObjectId,
      patient_id: mongoose.Schema.Types.ObjectId,
      pulse: Number,
    });
    schema.plugin(tenancyPlugin);
    const Dummy = mongoose.models.DummyPatientIdVital || mongoose.model("DummyPatientIdVital", schema);

    const pid = new mongoose.Types.ObjectId();
    const q = Dummy.find({});
    await new Promise((resolve, reject) => {
      tenantStorage.run({ role: "patient", userId: String(pid), hospitalId: null }, async () => {
        try {
          const preHooks = schema.s.hooks._pres.get("find") || [];
          for (const h of preHooks) {
            await new Promise((resHook, rejHook) => {
              h.fn.call(q, (err) => (err ? rejHook(err) : resHook()));
            });
          }
          resolve();
        } catch (e) { reject(e); }
      });
    });

    const filter = q.getFilter();
    assert.equal(String(filter.patient_id), String(pid));
    assert.equal(filter.$or, undefined);
  });

  it("resolvePatientAccessScope links sibling hospital record with matching notificationEmail only for self-patient", async () => {
    const selfId = new mongoose.Types.ObjectId();
    const siblingId = new mongoose.Types.ObjectId();
    const hospId = new mongoose.Types.ObjectId();

    const MockUser = {
      findById: () => chain({ _id: selfId, email: "hainampromax@gmail.com", profile: {} }),
      find: () => chain([{ _id: siblingId, profile: { medicalId: "BN004" } }]),
    };

    const selfScope = await resolvePatientAccessScope(
      { _id: selfId, role: "patient", profile: {} },
      { id: String(selfId), role: "patient", email: "hainampromax@gmail.com" },
      { UserModel: MockUser }
    );
    assert.equal(selfScope.isSelfPatient, true);
    assert.deepEqual(selfScope.patientIdStrings, [String(selfId), String(siblingId)]);
    assert.deepEqual(selfScope.medicalIds, ["BN004"]);

    const staffScope = await resolvePatientAccessScope(
      { _id: siblingId, role: "patient", profile: { medicalId: "BN004" }, hospitalId: hospId },
      { id: String(new mongoose.Types.ObjectId()), role: "doctor", hospitalId: String(hospId) },
      { UserModel: MockUser }
    );
    assert.equal(staffScope.isSelfPatient, false);
    assert.deepEqual(staffScope.patientIdStrings, [String(siblingId)]);
  });

  it("parseLooseVitalEntry keeps partial BP+pulse measurements without SpO2", () => {
    const partial = parseLooseVitalEntry(
      { bloodPressure: "125/80", pulse: 76, temperature: 36.7 },
      { id: "v-1", patientId: "p1", recordedAt: "2026-11-15T10:00:00Z" }
    );
    assert.deepEqual(partial.blood_pressure, { systolic: 125, diastolic: 80 });
    assert.equal(partial.pulse, 76);
    assert.equal(partial.spo2, undefined);
    assert.equal(partial.temperature, 36.7);
    assert.equal(parseLooseVitalEntry({}), null);
  });

  it("getPatientVitals & getPatientLabOrders return linked sibling vitals, unsynced Visit.vitals & manual hoa_sinh docs", async () => {
    const selfId = new mongoose.Types.ObjectId();
    const siblingId = new mongoose.Types.ObjectId();
    const visitId = new mongoose.Types.ObjectId();
    const hospId = new mongoose.Types.ObjectId();

    User.findById = (id) => {
      if (String(id) === String(selfId)) {
        return {
          _id: selfId,
          role: "patient",
          email: "hainampromax@gmail.com",
          profile: {},
          setOptions() { return this; },
          select() { return this; },
          lean: async () => ({ _id: selfId, role: "patient", email: "hainampromax@gmail.com", profile: {} }),
        };
      }
      return null;
    };
    User.find = () => chain([{ _id: siblingId, profile: { medicalId: "BN009" } }]);
    VitalSign.find = () => chain([
      { _id: "vs1", patient_id: siblingId, pulse: 78, blood_pressure: { systolic: 120, diastolic: 80 }, spo2: 98, recorded_at: new Date("2026-11-15T08:00:00Z") },
    ]);
    Visit.find = () => chain([
      {
        _id: visitId,
        patientId: siblingId,
        vitals: { bloodPressure: "132/84", pulse: 82, measuredAt: new Date("2026-11-15T09:00:00Z") },
        documents: [
          {
            _id: "doc-hs-1",
            docKey: "hoa_sinh",
            uploadedAt: new Date("2026-11-15T09:30:00Z"),
            manualData: { glucose: "5.6", ure: "4.8" },
          },
        ],
        createdAt: new Date("2026-11-15T07:30:00Z"),
      },
    ]);
    MedicalRecord.find = () => chain([]);
    CareSheet.find = () => chain([]);
    LabOrder.find = () => chain([
      { _id: "lab1", patient_id: siblingId, category: "HOA_SINH", status: "VERIFIED", ordered_at: new Date("2026-11-15T08:30:00Z"), resulted_at: new Date("2026-11-15T08:50:00Z"), results: [{ biomarker_code: "GLU", biomarker_name: "Glucose", value_result: 5.4, unit: "mmol/L" }] },
    ]);

    const resVitals = mockRes();
    await getPatientVitals(
      { params: { patientId: String(selfId) }, user: { id: String(selfId), role: "patient", email: "hainampromax@gmail.com", hospitalId: String(hospId) } },
      resVitals
    );
    assert.equal(resVitals.statusCode, 200);
    assert.equal(resVitals.body.data.length, 2);
    assert.equal(resVitals.body.data[1].blood_pressure.systolic, 132);

    const resLabs = mockRes();
    await getPatientLabOrders(
      { params: { patientId: String(selfId) }, user: { id: String(selfId), role: "patient", email: "hainampromax@gmail.com" } },
      resLabs
    );
    assert.equal(resLabs.statusCode, 200);
    assert.equal(resLabs.body.data.length, 2);
    assert.ok(resLabs.body.data.some((o) => o.status === "VERIFIED" && o.category === "HOA_SINH"));
    assert.ok(resLabs.body.data.some((o) => o.source === "manual_doc" && o.results.some((r) => r.biomarker_name === "Glucose")));
  });
});

