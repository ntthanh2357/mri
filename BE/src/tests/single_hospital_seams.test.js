/**
 * Single-Hospital Architecture — Public Seam Tests (TDD Vertical Slices)
 * Covers the pre-agreed public seams from single_hospital_transition_plan.md:
 *   Seam 1: RBAC Separation of Duties (requireSystemAdmin, requireHospitalAdmin, denyPlatformAdmin)
 *   Seam 2: Patient Isolation (patientIsolationPlugin & patientScope.util)
 *   Seam 3: Single-Hospital Profile & System Ops API contracts
 *   Seam 4: External Referral API contracts
 */

import mongoose from "mongoose";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireSystemAdmin, requireHospitalAdmin } from "../middlewares/role.middleware.js";
import { denyPlatformAdmin } from "../middlewares/auth.middleware.js";
import { tenantStorage } from "../middlewares/tenant.middleware.js";
import { patientIsolationPlugin } from "../plugins/patientIsolation.plugin.js";
import { getPrimaryHospital, invalidatePrimaryHospitalCache } from "../modules/hospital/hospitalConfig.service.js";
import { getSlaStatus } from "../modules/hospital/admin.controller.js";
import { getMyHospital } from "../modules/hospital/hospital.controller.js";
import { Hospital } from "../modules/hospital/models/hospital.model.js";
import { Visit } from "../models/visit.model.js";
import { Invoice } from "../modules/billing/models/invoice.model.js";
import { User } from "../models/user.model.js";
import { checkPatientTenancy } from "../utils/tenancy.util.js";
import { canAccessStoredFile } from "../utils/storageAccess.util.js";
import adminRouter from "../modules/hospital/admin.routes.js";
import transferRouter from "../routes/transfer.routes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const createMockRes = () => {
  let statusCode = 200;
  let body = null;
  return {
    status(code) {
      statusCode = code;
      return {
        json(payload) {
          body = payload;
          return payload;
        },
      };
    },
    getStatusCode: () => statusCode,
    getBody: () => body,
  };
};

const invokeMiddleware = (middleware, req) => {
  const res = createMockRes();
  let nextCalled = false;
  middleware(req, res, () => {
    nextCalled = true;
  });
  return { nextCalled, statusCode: res.getStatusCode(), body: res.getBody() };
};

let passed = 0;
let failed = 0;
const queue = [];

const test = (name, fn) => {
  queue.push({ name, fn });
};

const runAll = async () => {
  for (const { name, fn } of queue) {
    try {
      await fn();
      passed++;
      console.log(`  ✔ PASS: ${name}`);
    } catch (err) {
      failed++;
      console.error(`  ✖ FAIL: ${name}\n    → ${err.message}`);
    }
  }
  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
};

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

console.log("\n=== SEAM 1: RBAC Separation of Duties (System Admin vs Hospital Admin) ===");

test("requireSystemAdmin allows system_admin", () => {
  const out = invokeMiddleware(requireSystemAdmin, { user: { role: "system_admin" } });
  assert(out.nextCalled === true, "system_admin must pass requireSystemAdmin");
});

test("requireSystemAdmin allows legacy admin alias for backward compatibility", () => {
  const out = invokeMiddleware(requireSystemAdmin, { user: { role: "admin" } });
  assert(out.nextCalled === true, "legacy admin alias must pass requireSystemAdmin");
});

test("requireSystemAdmin blocks hospital_admin, doctor, and patient with 403", () => {
  for (const role of ["hospital_admin", "department_head", "doctor", "patient"]) {
    const out = invokeMiddleware(requireSystemAdmin, { user: { role } });
    assert(out.nextCalled === false && out.statusCode === 403, `${role} must receive 403 on requireSystemAdmin`);
    assert(!String(out.body?.message || "").includes("SaaS"), "Error message must not reference SaaS");
  }
});

test("requireHospitalAdmin allows hospital_admin", () => {
  const out = invokeMiddleware(requireHospitalAdmin, { user: { role: "hospital_admin" } });
  assert(out.nextCalled === true, "hospital_admin must pass requireHospitalAdmin");
});

test("requireHospitalAdmin blocks system_admin and legacy admin (Separation of Duties)", () => {
  for (const role of ["system_admin", "admin"]) {
    const out = invokeMiddleware(requireHospitalAdmin, { user: { role } });
    assert(
      out.nextCalled === false && out.statusCode === 403,
      `${role} MUST be blocked from hospital operations/pricing (requireHospitalAdmin)`
    );
  }
});

test("requireHospitalAdmin blocks clinical staff and patient", () => {
  for (const role of ["department_head", "doctor", "nurse", "patient"]) {
    const out = invokeMiddleware(requireHospitalAdmin, { user: { role } });
    assert(out.nextCalled === false && out.statusCode === 403, `${role} must receive 403 on requireHospitalAdmin`);
  }
});

test("denyPlatformAdmin blocks system_admin and legacy admin from clinical routes", () => {
  for (const role of ["system_admin", "admin"]) {
    const out = invokeMiddleware(denyPlatformAdmin, { user: { role } });
    assert(out.nextCalled === false && out.statusCode === 403, `${role} must be denied on clinical routes`);
  }
});

test("denyPlatformAdmin allows hospital_admin, clinical staff, and patient", () => {
  for (const role of ["hospital_admin", "department_head", "doctor", "radiologist", "nurse", "patient"]) {
    const out = invokeMiddleware(denyPlatformAdmin, { user: { role } });
    assert(out.nextCalled === true, `${role} must pass denyPlatformAdmin`);
  }
});

console.log("\n=== SEAM 2: Patient Isolation & Primary Hospital Config ===");

const runFindPreHooks = async (schema, query, store) => {
  const execHooks = async () => {
    const preHooks = schema.s.hooks._pres.get("find") || [];
    for (const h of preHooks) {
      await new Promise((resolve, reject) => {
        h.fn.call(query, (err) => (err ? reject(err) : resolve()));
      });
    }
  };
  if (store !== undefined) {
    await new Promise((resolve, reject) => {
      tenantStorage.run(store, () => execHooks().then(resolve, reject));
    });
  } else {
    await execHooks();
  }
  return query.getFilter();
};

test("patientIsolationPlugin confines patient queries strictly to caller userId", async () => {
  const schema = new mongoose.Schema({
    hospitalId: mongoose.Schema.Types.ObjectId,
    patientId: mongoose.Schema.Types.ObjectId,
    notes: String,
  });
  schema.plugin(patientIsolationPlugin);
  const Model = mongoose.models.Seam2PatientNote || mongoose.model("Seam2PatientNote", schema);

  const patientA = new mongoose.Types.ObjectId();
  const filter = await runFindPreHooks(schema, Model.find({}), {
    role: "patient",
    userId: String(patientA),
    hospitalId: null,
  });

  assert(String(filter.patientId) === String(patientA), "Patient query must be pinned to caller patientId");
  assert(filter.hospitalId === undefined, "Patient query must not inject hospitalId");

  const missingUidFilter = await runFindPreHooks(schema, Model.find({}), {
    role: "patient",
    userId: null,
    hospitalId: null,
  });
  assert(missingUidFilter._id === null, "Patient query with missing userId must fail closed to {_id: null}");
});

test("patientIsolationPlugin preserves caller $or via $and on multi-ownership schemas", async () => {
  const schema = new mongoose.Schema({
    patientId: mongoose.Schema.Types.ObjectId,
    userId: mongoose.Schema.Types.ObjectId,
    title: String,
  });
  schema.plugin(patientIsolationPlugin);
  const Model = mongoose.models.Seam2MultiFieldRec || mongoose.model("Seam2MultiFieldRec", schema);

  const patientA = new mongoose.Types.ObjectId();
  const filter = await runFindPreHooks(schema, Model.find({ $or: [{ title: "MRI" }, { title: "CT" }] }), {
    role: "patient",
    userId: String(patientA),
  });
  assert(Array.isArray(filter.$or) && filter.$or.length === 2, "Caller top-level $or must not be overwritten");
  assert(Array.isArray(filter.$and) && filter.$and.length === 1, "Patient isolation $or must be combined via $and");
});

test("checkPatientTenancy fails closed when caller role is missing and canAccessStoredFile enforces single-hospital SoD", async () => {
  const origFindById = User.findById;
  try {
    const pid = new mongoose.Types.ObjectId();
    const hid = new mongoose.Types.ObjectId();
    User.findById = async () => ({ _id: pid, role: "patient", hospitalId: hid });

    const missingRole = await checkPatientTenancy(String(pid), { id: "u1", role: undefined, hospitalId: String(hid) });
    assert(missingRole === null, "checkPatientTenancy MUST fail closed when userRole is missing");

    const sysAdminBlocked = await checkPatientTenancy(String(pid), { id: "u2", role: "system_admin" });
    assert(sysAdminBlocked === null, "checkPatientTenancy MUST block system_admin");

    const doctorAllowed = await checkPatientTenancy(String(pid), { id: "u3", role: "doctor" });
    assert(doctorAllowed !== null, "checkPatientTenancy allows hospital doctor in single-hospital mode");
  } finally {
    User.findById = origFindById;
  }

  const file = { patientId: "p1", uploadedBy: "tech1" };
  assert(canAccessStoredFile(file, { id: "sys1", role: "system_admin" }, []) === false, "system_admin cannot read stored clinical files");
  assert(canAccessStoredFile(file, { id: "p2", role: "patient" }, []) === false, "patient B cannot read patient A files");
  assert(canAccessStoredFile(file, { id: "p1", role: "patient" }, []) === true, "patient A can read own file");
  assert(canAccessStoredFile(file, { id: "doc1", role: "doctor", hospitalId: null }, []) === true, "hospital doctor can read clinical file even when hospitalId is null");
});

test("patientIsolationPlugin blocks patient queries on internal schemas without patient ownership field", async () => {
  const schema = new mongoose.Schema({
    hospitalId: mongoose.Schema.Types.ObjectId,
    roomCode: String,
  });
  schema.plugin(patientIsolationPlugin);
  const Model = mongoose.models.Seam2InternalRoom || mongoose.model("Seam2InternalRoom", schema);

  const patientA = new mongoose.Types.ObjectId();
  const filter = await runFindPreHooks(schema, Model.find({}), {
    role: "patient",
    userId: String(patientA),
    hospitalId: null,
  });

  assert(filter._id === null, "Patient querying internal non-patient schema must receive {_id: null}");
});

test("patientIsolationPlugin does not inject hospitalId filter for hospital staff or background jobs", async () => {
  const schema = new mongoose.Schema({
    hospitalId: mongoose.Schema.Types.ObjectId,
    patientId: mongoose.Schema.Types.ObjectId,
    status: String,
  });
  schema.plugin(patientIsolationPlugin);
  const Model = mongoose.models.Seam2StaffVisit || mongoose.model("Seam2StaffVisit", schema);

  const staffFilter = await runFindPreHooks(schema, Model.find({ status: "waiting" }), {
    role: "doctor",
    userId: String(new mongoose.Types.ObjectId()),
    hospitalId: String(new mongoose.Types.ObjectId()),
  });
  assert(staffFilter.hospitalId === undefined, "Single-hospital staff query must not inject hospitalId filter");
  assert(staffFilter._id === undefined, "Single-hospital staff query must not fail-close to {_id: null}");

  const jobFilter = await runFindPreHooks(schema, Model.find({ status: "waiting" }), undefined);
  assert(jobFilter._id === undefined && jobFilter.hospitalId === undefined, "Background job without store must not be blocked");
});

test("getPrimaryHospital resolves single primary hospital and respects cache invalidation", async () => {
  invalidatePrimaryHospitalCache();
  let dbCalls = 0;
  const mockHosp = { _id: new mongoose.Types.ObjectId(), name: "Bệnh viện Chuyên khoa Thần kinh", code: "BVTK" };
  const MockHospitalModel = {
    findOne: () => ({
      sort: () => ({
        lean: async () => {
          dbCalls++;
          return mockHosp;
        },
      }),
    }),
  };

  const first = await getPrimaryHospital({ HospitalModel: MockHospitalModel });
  const second = await getPrimaryHospital({ HospitalModel: MockHospitalModel });
  assert(first.code === "BVTK" && second.code === "BVTK", "Must return primary hospital");
  assert(dbCalls === 1, `Expected 1 DB call due to cache, got ${dbCalls}`);

  invalidatePrimaryHospitalCache();
  await getPrimaryHospital({ HospitalModel: MockHospitalModel });
  assert(dbCalls === 2, `Expected 2nd DB call after cache invalidation, got ${dbCalls}`);
});

console.log("\n=== SEAM 3: Single-Hospital Profile & System Ops API ===");

const listRouterRoutes = (router) =>
  (router.stack || [])
    .filter((layer) => layer.route)
    .flatMap((layer) =>
      Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${layer.route.path}`)
    );

test("admin.routes excludes deleted SaaS endpoints and exposes single-hospital System Ops routes", () => {
  const routes = listRouterRoutes(adminRouter);
  for (const forbidden of [
    "POST /hospitals/provision",
    "PUT /hospitals/:id/activate",
    "PUT /hospitals/:id/toggle-lock",
    "DELETE /hospitals/:id",
    "PUT /hospitals/:id/subscription",
    "GET /subscription-dashboard",
    "PUT /hospitals/:hospitalId/upgrade-subscription",
    "GET /tenants/verify-isolation",
  ]) {
    assert(!routes.includes(forbidden), `SaaS route must be removed: ${forbidden}`);
  }
  for (const required of [
    "GET /monitoring/sla",
    "POST /backup",
    "GET /backup/download/:fileName",
    "POST /restore",
    "GET /ai-models",
    "POST /ai-models/rollback",
    "POST /announcements",
    "PUT /hospital-pricing",
  ]) {
    assert(routes.includes(required), `Required single-hospital route missing: ${required}`);
  }
});

test("getSlaStatus reports active single hospital as healthy without SaaS subscriptionStatus field", async () => {
  const origHospFind = Hospital.find;
  const origVisitCount = Visit.countDocuments;
  const origInvCount = Invoice.countDocuments;
  try {
    const hospId = new mongoose.Types.ObjectId();
    Hospital.find = () => ({
      select: () => ({
        lean: async () => [{ _id: hospId, name: "Bệnh viện Thần kinh", code: "BVTK", isActive: true, status: "active" }],
      }),
    });
    Visit.countDocuments = async () => 4;
    Invoice.countDocuments = async () => 3;

    const res = createMockRes();
    await getSlaStatus({ user: { role: "system_admin" } }, res);
    assert(res.getStatusCode() === 200, `Expected 200, got ${res.getStatusCode()}`);
    const metric = res.getBody()?.slaMetrics?.[0];
    assert(metric && metric.status === "healthy", `Expected healthy without subscriptionStatus, got ${metric?.status}`);
    assert(metric.uptime === 99.9, `Expected uptime 99.9, got ${metric?.uptime}`);
    assert(metric.visitsTodayCount === 4 && metric.invoicesTodayCount === 3, "Must count single-hospital visits & invoices today");
  } finally {
    Hospital.find = origHospFind;
    Visit.countDocuments = origVisitCount;
    Invoice.countDocuments = origInvCount;
  }
});

test("getMyHospital falls back to primary hospital when caller has no hospitalId", async () => {
  const origFindById = Hospital.findById;
  const origFindOne = Hospital.findOne;
  invalidatePrimaryHospitalCache();
  try {
    const hospId = new mongoose.Types.ObjectId();
    Hospital.findById = () => ({ lean: async () => null });
    Hospital.findOne = () => ({
      sort: () => ({
        lean: async () => ({ _id: hospId, name: "Bệnh viện Thần kinh NeuroScan", code: "BVTK", status: "active", isActive: true }),
      }),
    });

    const res = createMockRes();
    await getMyHospital({ user: { role: "hospital_admin", hospitalId: null } }, res);
    assert(res.getStatusCode() === 200, `Expected 200 from getMyHospital fallback, got ${res.getStatusCode()}`);
    assert(res.getBody()?.hospital?.code === "BVTK", "Must return primary hospital profile");
  } finally {
    Hospital.findById = origFindById;
    Hospital.findOne = origFindOne;
    invalidatePrimaryHospitalCache();
  }
});

console.log("\n=== SEAM 4: External Referral API (No SaaS Cross-Tenant Acceptance) ===");

test("transfer.routes excludes SaaS tenant acceptance/cross-view and preserves external referral endpoints", () => {
  const routes = listRouterRoutes(transferRouter);
  for (const forbidden of [
    "PUT /:id/accept",
    "PUT /:id/reject",
    "POST /:id/grant-cross-view",
    "POST /:id/revoke-cross-view",
    "GET /cross-view/:token",
  ]) {
    assert(!routes.includes(forbidden), `SaaS transfer route must be removed: ${forbidden}`);
  }
  for (const required of [
    "GET /",
    "GET /:id",
    "POST /",
    "POST /:id/send-email",
    "DELETE /:id",
  ]) {
    assert(routes.includes(required), `External referral route missing: ${required}`);
  }
});

test("transfer.controller no longer exports dead SaaS tenant-acceptance handlers", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../controllers/transfer.controller.js"), "utf8");
  for (const deadExport of [
    "export const acceptTransferRequest",
    "export const rejectTransferRequest",
    "export const grantCrossHospitalView",
    "export const revokeCrossHospitalView",
    "export const accessCrossHospitalView",
  ]) {
    assert(!src.includes(deadExport), `Dead SaaS export still present: ${deadExport}`);
  }
});

console.log("\n=== SEAM 6: Wave 3 Full-Skills Audit Hardening (SoD, SSRF, Isolation, Privacy) ===");

test("isPrivateIp blocks RFC 6598 CGNAT and hex IPv4-mapped IPv6 addresses", async () => {
  const { isPrivateIp } = await import("../utils/imageSource.util.js");
  assert(isPrivateIp("100.64.0.1") === true, "CGNAT 100.64.0.1 must be blocked");
  assert(isPrivateIp("100.127.255.254") === true, "CGNAT upper bound must be blocked");
  assert(isPrivateIp("::ffff:7f00:0001") === true, "Hex IPv4-mapped loopback must be blocked");
  assert(isPrivateIp("::ffff:a9fe:a9fe") === true, "Hex IPv4-mapped metadata 169.254.169.254 must be blocked");
  assert(isPrivateIp("8.8.8.8") === false, "Public IP 8.8.8.8 must be allowed");
});

test("DataPrivacyConsent defaults optional AI and cloud backup purposes to false (no pre-ticked consent)", async () => {
  const { DataPrivacyConsent } = await import("../modules/emr/models/dataPrivacyConsent.model.js");
  const doc = new DataPrivacyConsent({
    patientId: new mongoose.Types.ObjectId(),
    signerName: "Nguyễn Văn A",
  });
  assert(doc.purposes.medicalCareAndEmr === true, "medicalCareAndEmr must remain true");
  assert(doc.purposes.aiAssistedAnalysis === false, "aiAssistedAnalysis must default to false (NĐ 356/2025)");
  assert(doc.purposes.cloudStorageBackup === false, "cloudStorageBackup must default to false (NĐ 356/2025)");
  assert(doc.purposes.scientificResearchAnonymized === false, "scientificResearchAnonymized must default to false");
});

test("admin.controller.js barrel facade exposes all 51 decomposed domain handlers cleanly", async () => {
  const adminMod = await import("../modules/hospital/admin.controller.js");
  const exportKeys = Object.keys(adminMod);
  assert(exportKeys.length >= 51, `Expected >= 51 exports from admin.controller facade, got ${exportKeys.length}`);
  for (const fn of ["backupHospitalData", "deployAiRetrainedModel", "getDashboardStats", "createRevenueReport"]) {
    assert(typeof adminMod[fn] === "function", `Missing re-exported handler: ${fn}`);
  }
});

test("patientIsolationPlugin registers aggregate, distinct, and findOneAndReplace hooks", async () => {
  const schema = new mongoose.Schema({ patientId: mongoose.Schema.Types.ObjectId, note: String });
  schema.plugin(patientIsolationPlugin);
  const aggHooks = schema.s.hooks._pres.get("aggregate") || [];
  const distinctHooks = schema.s.hooks._pres.get("distinct") || [];
  const replaceHooks = schema.s.hooks._pres.get("findOneAndReplace") || [];
  assert(aggHooks.length > 0, "aggregate pre-hook must be registered");
  assert(distinctHooks.length > 0, "distinct pre-hook must be registered");
  assert(replaceHooks.length > 0, "findOneAndReplace pre-hook must be registered");
});

test("task, schedule, clinicalView, driveStorage, and support routes enforce Separation of Duties", () => {
  const routeChecks = [
    ["../routes/task.routes.js", "denyPlatformAdmin"],
    ["../routes/schedule.routes.js", "denyPlatformAdmin"],
    ["../routes/clinicalView.routes.js", "denyPlatformAdmin"],
    ["../routes/driveStorage.routes.js", "requireSystemAdmin"],
    ["../routes/support.routes.js", "requireSystemAdmin"],
  ];
  for (const [rel, guard] of routeChecks) {
    const src = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
    assert(src.includes(guard), `${rel} must enforce ${guard}`);
  }
});

test("auth.middleware enforces scoped activation token purpose='activate' to password change only", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../middlewares/auth.middleware.js"), "utf8");
  assert(src.includes('decoded.purpose === "activate"') && src.includes("ACTIVATION_REQUIRED"), "protect must restrict purpose='activate' tokens");
});

test("Phase 3: isPrivateIp blocks full IPv6 ULA (fc00::/7) and link-local (fe80::/10) ranges", async () => {
  const { isPrivateIp } = await import("../utils/imageSource.util.js");
  assert(isPrivateIp("fc12::1") === true, "IPv6 ULA fc12::1 must be blocked");
  assert(isPrivateIp("fdab::1") === true, "IPv6 ULA fdab::1 must be blocked");
  assert(isPrivateIp("fe90::1") === true, "IPv6 link-local fe90::1 must be blocked");
  assert(isPrivateIp("febe::1") === true, "IPv6 link-local febe::1 must be blocked");
  assert(isPrivateIp("2001:4860:4860::8888") === false, "Public IPv6 must be allowed");
});

test("Phase 3: authRateLimiter dual-bucket per-IP ceiling blocks password spraying across rotating emails", async () => {
  const { authRateLimiter, resetRateLimiters } = await import("../middlewares/rateLimiter.middleware.js");
  const prevFlag = process.env.ENABLE_RATE_LIMIT;
  process.env.ENABLE_RATE_LIMIT = "true";
  resetRateLimiters();
  try {
    let blockedAt = null;
    for (let i = 1; i <= 35; i += 1) {
      let status = 200;
      const res = {
        setHeader() {},
        status(code) { status = code; return this; },
        json() { return this; },
      };
      authRateLimiter(
        { ip: "198.51.100.77", baseUrl: "/auth", path: "/login", method: "POST", body: { email: `spray${i}@hospital.vn` } },
        res,
        () => {}
      );
      if (status === 429) {
        blockedAt = i;
        break;
      }
    }
    assert(blockedAt === 31, `Expected IP ceiling block on attempt #31 across distinct emails, got ${blockedAt}`);
  } finally {
    resetRateLimiters();
    if (prevFlag === undefined) delete process.env.ENABLE_RATE_LIMIT;
    else process.env.ENABLE_RATE_LIMIT = prevFlag;
  }
});

test("Phase 3 & 6: hashPhone trims input cleanly & zero non-test bypassTenancy outside patientIsolation.plugin.js", async () => {
  const { hashPhone, isHashedPhone } = await import("../utils/piiHash.util.js");
  const h = hashPhone("0912345678");
  assert(isHashedPhone(h) === true, "hashPhone must return 64-char hex HMAC-SHA256");
  assert(hashPhone("  0912345678  ") === h, "hashPhone must trim whitespace consistently");
  assert(hashPhone("") === null, "hashPhone returns null on empty input");

  // Quét đệ quy toàn bộ BE/src (ngoài tests/ và patientIsolation.plugin.js): bắt buộc 0 dòng bypassTenancy
  const srcRoot = path.resolve(__dirname, "..");
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "tests" || entry.name === "__tests__") continue;
        walk(full);
      } else if (/\.(js|mjs)$/.test(entry.name)) {
        if (entry.name === "patientIsolation.plugin.js") continue;
        const content = fs.readFileSync(full, "utf8");
        if (content.includes("bypassTenancy")) {
          offenders.push(path.relative(srcRoot, full));
        }
      }
    }
  };
  walk(srcRoot);
  assert(offenders.length === 0, `Found non-test bypassTenancy outside plugin: ${offenders.join(", ")}`);
});

test("Phase 1 & 6: POST /auth/register enforces privacyConsentAccepted === true & exportRevenueCSV rejects injected year/month", async () => {
  const { register } = await import("../modules/auth/auth.controller.js");
  const { exportRevenueCSV } = await import("../modules/hospital/hospitalReports.controller.js");

  const makeRes = () => {
    const r = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    return r;
  };

  // Omitted privacyConsentAccepted on unauthenticated patient self-registration must return 400
  const regOmittedRes = makeRes();
  await register(
    { body: { email: `consent_${Date.now()}@test.local`, password: "StrongPass2026", name: "BN Consent", role: "patient" } },
    regOmittedRes
  );
  assert(regOmittedRes.statusCode === 400, `Expected 400 when privacyConsentAccepted is omitted, got ${regOmittedRes.statusCode}`);

  // Injected year in exportRevenueCSV must return 400 before setting Content-Disposition
  const csvRes = makeRes();
  await exportRevenueCSV(
    { user: { id: "u1", role: "hospital_admin", hospitalId: "65a000000000000000000001" }, query: { year: '2026";filename="evil.exe', month: "1" } },
    csvRes
  );
  assert(csvRes.statusCode === 400, `Expected 400 on malformed exportRevenueCSV year, got ${csvRes.statusCode}`);
});

test("Storage Reconciliation & Self-Healing routes enforce system_admin SoD and wire scheduler cron", async () => {
  const adminRoutesSrc = fs.readFileSync(path.resolve(__dirname, "../modules/hospital/admin.routes.js"), "utf8");
  assert(
    adminRoutesSrc.includes('router.get("/storage/reconcile/status", requireSystemAdmin, getStorageReconcileDashboard)'),
    "GET /admin/storage/reconcile/status must require system_admin"
  );
  assert(
    adminRoutesSrc.includes('router.post("/storage/reconcile", requireSystemAdmin, triggerStorageReconcile)'),
    "POST /admin/storage/reconcile must require system_admin"
  );
  const schedulerSrc = fs.readFileSync(path.resolve(__dirname, "../jobs/scheduler.js"), "utf8");
  assert(schedulerSrc.includes("reconcileStorageInventory"), "scheduler.js must run periodic storage reconciliation");
  assert(schedulerSrc.includes("startAuditIntegrityCron"), "scheduler.js must run periodic audit hash-chain verification");
  assert(schedulerSrc.includes("runAutomatedDatabaseBackup"), "scheduler.js must schedule daily encrypted DB backup");
});

test("MLOps Docker volume parity: resolveMriTeamFile honors AI_MLOPS_DIR for persistent model_registry.json", async () => {
  const os = await import("node:os");
  const { resolveMriTeamFile } = await import("../modules/hospital/aiMlops.controller.js");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mlops_shared_"));
  const dataDir = path.join(tmpDir, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const regFile = path.join(dataDir, "model_registry.json");
  fs.writeFileSync(regFile, JSON.stringify({ active_model: "models/resnet_risk_calibrated.keras" }));
  const prevDir = process.env.AI_MLOPS_DIR;
  try {
    process.env.AI_MLOPS_DIR = tmpDir;
    assert(resolveMriTeamFile("models/model_registry.json") === regFile, "Expected AI_MLOPS_DIR/data/model_registry.json");
  } finally {
    if (prevDir === undefined) delete process.env.AI_MLOPS_DIR;
    else process.env.AI_MLOPS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await runAll();
