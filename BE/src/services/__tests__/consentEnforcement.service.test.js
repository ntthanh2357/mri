import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateConsentDecision,
  checkPatientConsentForPurpose,
  hasPatientConsentFor,
} from "../../modules/emr/consentEnforcement.service.js";

const makeStubModel = (record) => {
  let capturedQuery = null;
  let capturedOptions = null;
  return {
    getLastQuery: () => capturedQuery,
    getLastOptions: () => capturedOptions,
    findOne(query, _projection, options) {
      capturedQuery = query;
      capturedOptions = options || null;
      return {
        sort() {
          return {
            lean: async () => record,
          };
        },
      };
    },
  };
};

test("evaluateConsentDecision: không có bản ghi đồng ý → mặc định cho phép để không gián đoạn luồng hiện hữu", () => {
  const res = evaluateConsentDecision(null, "aiAssistedAnalysis");
  assert.equal(res.allowed, true);
  assert.equal(res.status, "no_record");
});

test("evaluateConsentDecision: bản ghi granted bật aiAssistedAnalysis → cho phép", () => {
  const res = evaluateConsentDecision(
    { consentStatus: "granted", purposes: { medicalCareAndEmr: true, aiAssistedAnalysis: true, cloudStorageBackup: false } },
    "aiAssistedAnalysis"
  );
  assert.equal(res.allowed, true);
  assert.equal(res.status, "granted");
});

test("evaluateConsentDecision: bản ghi granted nhưng tắt aiAssistedAnalysis → chặn với lý do rõ ràng", () => {
  const res = evaluateConsentDecision(
    { consentStatus: "granted", purposes: { medicalCareAndEmr: true, aiAssistedAnalysis: false, cloudStorageBackup: true } },
    "aiAssistedAnalysis"
  );
  assert.equal(res.allowed, false);
  assert.match(res.reason, /AI/i);
});

test("evaluateConsentDecision: partially_revoked tắt cloudStorageBackup → chặn Drive sync nhưng vẫn cho phép AI nếu còn bật", () => {
  const record = {
    consentStatus: "partially_revoked",
    purposes: { medicalCareAndEmr: true, aiAssistedAnalysis: true, cloudStorageBackup: false },
  };
  const cloudRes = evaluateConsentDecision(record, "cloudStorageBackup");
  const aiRes = evaluateConsentDecision(record, "aiAssistedAnalysis");
  assert.equal(cloudRes.allowed, false);
  assert.match(cloudRes.reason, /đám mây|sao lưu/i);
  assert.equal(aiRes.allowed, true);
});

test("evaluateConsentDecision: fully_revoked → chặn cả AI lẫn Drive cloud backup", () => {
  const record = {
    consentStatus: "fully_revoked",
    purposes: { medicalCareAndEmr: true, aiAssistedAnalysis: true, cloudStorageBackup: true },
  };
  assert.equal(evaluateConsentDecision(record, "aiAssistedAnalysis").allowed, false);
  assert.equal(evaluateConsentDecision(record, "cloudStorageBackup").allowed, false);
  assert.equal(evaluateConsentDecision(record, "scientificResearchAnonymized").allowed, false);
});

test("checkPatientConsentForPurpose & hasPatientConsentFor: truy vấn theo patientId với bypassPatientIsolation và trả đúng quyết định", async () => {
  const pid = "507f1f77bcf86cd799439011";
  const stubRevoked = makeStubModel({
    patientId: pid,
    consentStatus: "fully_revoked",
    purposes: { medicalCareAndEmr: true, aiAssistedAnalysis: false, cloudStorageBackup: false },
  });
  const decision = await checkPatientConsentForPurpose(pid, "aiAssistedAnalysis", { ConsentModel: stubRevoked });
  assert.equal(decision.allowed, false);
  assert.deepEqual(stubRevoked.getLastQuery(), { patientId: pid });
  assert.equal(stubRevoked.getLastOptions()?.bypassPatientIsolation, true);

  const allowedBool = await hasPatientConsentFor(pid, "cloudStorageBackup", { ConsentModel: stubRevoked });
  assert.equal(allowedBool, false);
});

test("checkPatientConsentForPurpose: fallback theo medicalId khi không có patientId", async () => {
  const stub = makeStubModel({
    medicalId: "BN-2026-001",
    consentStatus: "granted",
    purposes: { medicalCareAndEmr: true, aiAssistedAnalysis: false, cloudStorageBackup: true },
  });
  const decision = await checkPatientConsentForPurpose(null, "aiAssistedAnalysis", {
    medicalId: "BN-2026-001",
    ConsentModel: stub,
  });
  assert.equal(decision.allowed, false);
  assert.deepEqual(stub.getLastQuery(), { medicalId: "BN-2026-001" });
});

