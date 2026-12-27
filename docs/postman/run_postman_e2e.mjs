// Chạy trực tiếp Postman Collection v2.1 trên Express server thật + MongoDB localhost (neuroscan_test)
import fs from "fs";
import path from "path";
import net from "net";
import os from "os";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const BE_DIR = path.join(ROOT, "BE");
const COLLECTION_PATH = path.join(__dirname, "NeuroScan_RealHospital_E2E.postman_collection.json");

const DB_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
const E2E_JWT_SECRET = "postman_e2e_local_jwt_secret_key_32chars_min";
process.env.MONGO_URI = DB_URI;
process.env.TEST_MONGO_URI = DB_URI;
process.env.JWT_SECRET = E2E_JWT_SECRET;
process.env.UPLOAD_URL_SECRET = E2E_JWT_SECRET;

const { default: mongoose } = await import("../../BE/node_modules/mongoose/index.js");
const { default: jwt } = await import("../../BE/node_modules/jsonwebtoken/index.js");
const { getJwtSecret } = await import("../../BE/src/config/jwt.config.js");
const { signUploadPath } = await import("../../BE/src/middlewares/uploadSignature.middleware.js");
const { Hospital } = await import("../../BE/src/modules/hospital/models/hospital.model.js");
const { User } = await import("../../BE/src/modules/auth/models/user.model.js");
const { Visit } = await import("../../BE/src/models/visit.model.js");
const { Invoice } = await import("../../BE/src/modules/billing/models/invoice.model.js");
const { ImagingResult } = await import("../../BE/src/modules/imaging/models/imagingResult.model.js");
const { LabOrder } = await import("../../BE/src/modules/laboratory/models/labOrder.model.js");
const { MedicalRecord } = await import("../../BE/src/modules/emr/models/medicalRecord.model.js");
const { Task } = await import("../../BE/src/models/task.model.js");
const { Notification } = await import("../../BE/src/models/notification.model.js");
const { VitalSign } = await import("../../BE/src/modules/emr/models/vitalSign.model.js");
const { QueueTicket } = await import("../../BE/src/models/queueTicket.model.js");

const oid = () => new mongoose.Types.ObjectId();
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const getByPath = (obj, dotPath) =>
  dotPath.split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);

const interpolate = (str, vars) =>
  String(str || "").replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ""));

const EXTERNAL_BLANK = [
  "EMAIL_USER", "EMAIL_PASS", "FIREBASE_API_KEY", "FIREBASE_STORAGE_BUCKET",
  "FIREBASE_SERVICE_ACCOUNT", "FIREBASE_SERVICE_ACCOUNT_PATH", "GCS_BUCKET_NAME",
  "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_DRIVE_CLIENT_ID", "GOOGLE_DRIVE_CLIENT_SECRET",
  "GOOGLE_DRIVE_REDIRECT_URI", "GOOGLE_DRIVE_REFRESH_TOKEN", "DRIVE_ROOT_FOLDER_ID",
  "PAYOS_CLIENT_ID", "PAYOS_API_KEY", "PAYOS_CHECKSUM_KEY",
  "SECURITY_SIEM_WEBHOOK_URL", "SLACK_SECURITY_WEBHOOK_URL", "OPS_ALERT_WEBHOOK_URL",
];

await mongoose.connect(DB_URI);

const suffix = Date.now();
const hospA = await Hospital.create({
  name: `BV Postman Single-Hospital ${suffix}`,
  code: `BVPM${suffix}`,
  status: "active",
  pricing: { examFee: 150000, mriFee: 1500000, aiFee: 200000, maxPatients: 100 },
});

const createdUserIds = [];
const makeUser = async (role, hospitalId, name, extra = {}) => {
  const rand = Math.random().toString(36).slice(2, 6);
  const u = await User.create({
    email: `pm_${role}_${suffix}_${rand}@test.local`,
    passwordHash: "hash",
    role,
    hospitalId,
    isVerified: true,
    profile: {
      name,
      fullName: name,
      gender: "Nam",
      medicalId: role === "patient" ? (extra.medicalId || `BNPM${suffix}_${rand}`) : "",
      notificationEmail: role === "patient" ? (extra.notificationEmail || `bn.pm.${suffix}.${rand}@example.com`) : "",
    },
  });
  createdUserIds.push(u._id);
  const tok = jwt.sign(
    { id: String(u._id), role: u.role, tokenVersion: 0, hospitalId: hospitalId ? String(hospitalId) : null },
    getJwtSecret(),
    { algorithm: "HS256", expiresIn: "2h" }
  );
  return { user: u, token: tok };
};

const rec = await makeUser("receptionist", hospA._id, "Lễ tân PM");
const nurse = await makeUser("nurse", hospA._id, "Điều dưỡng PM");
const doctor = await makeUser("doctor", hospA._id, "Bác sĩ PM");
const tech = await makeUser("technician", hospA._id, "KTV MRI PM");
const rad = await makeUser("radiologist", hospA._id, "BS CĐHA PM");
const pat = await makeUser("patient", hospA._id, "Bệnh nhân Postman E2E");
const patOther = await makeUser("patient", null, "Bệnh nhân Khác PM");
const sysAdmin = await makeUser("system_admin", null, "System Admin PM");

const port = await freePort();
const baseUrl = `http://127.0.0.1:${port}`;
const env = {
  ...process.env,
  PORT: String(port),
  MONGO_URI: DB_URI,
  JWT_SECRET: E2E_JWT_SECRET,
  UPLOAD_URL_SECRET: E2E_JWT_SECRET,
  NODE_ENV: "test",
  STORAGE_MODE: "local",
  STORAGE_LOCAL_DIR: path.join(os.tmpdir(), `neuroscan_pm_${process.pid}`),
  AI_SERVER_URL: "http://127.0.0.1:9",
  ENABLE_RATE_LIMIT: "false",
};
for (const k of EXTERNAL_BLANK) env[k] = "";

const child = spawn(process.execPath, ["src/index.js"], { cwd: BE_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
const serverLogs = [];
child.stdout.on("data", (d) => serverLogs.push(String(d)));
child.stderr.on("data", (d) => serverLogs.push(String(d)));

let ready = false;
for (let i = 0; i < 80; i++) {
  if (child.exitCode !== null) break;
  try {
    const r = await fetch(`${baseUrl}/ping`, { signal: AbortSignal.timeout(1000) });
    if (r.status === 200) { ready = true; break; }
  } catch { /* wait */ }
  await new Promise((r) => setTimeout(r, 250));
}

const vars = {
  baseUrl,
  receptionistToken: rec.token,
  nurseToken: nurse.token,
  doctorToken: doctor.token,
  technicianToken: tech.token,
  radiologistToken: rad.token,
  patientToken: pat.token,
  patientOtherToken: patOther.token,
  systemAdminToken: sysAdmin.token,
  patientId: String(pat.user._id),
  doctorId: String(doctor.user._id),
  nurseId: String(nurse.user._id),
  signedSliceUrl: signUploadPath(`/uploads/postman_slice_${suffix}.png`),
};

let passed = 0;
let failed = 0;

try {
  if (!ready) {
    throw new Error(`Server failed to boot:\n${serverLogs.join("").slice(-1500)}`);
  }

  const collection = JSON.parse(fs.readFileSync(COLLECTION_PATH, "utf8"));
  console.log(`\n=== RUNNING POSTMAN COLLECTION: ${collection.info.name} (${collection.item.length} requests) ===\n`);

  for (const item of collection.item) {
    const method = item.request.method;
    const url = interpolate(item.request.url, vars);
    const headers = {};
    for (const h of item.request.header || []) {
      headers[h.key] = interpolate(h.value, vars);
    }
    const body = item.request.body?.raw ? interpolate(item.request.body.raw, vars) : undefined;
    const t0 = Date.now();
    const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(15000) });
    const ms = Date.now() - t0;
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }

    const exp = item["x-expect"] || {};
    const errors = [];
    if (exp.status && res.status !== exp.status) {
      errors.push(`expected HTTP ${exp.status}, got ${res.status} (${text.slice(0, 180)})`);
    }
    if (exp.hasKey && (!json || json[exp.hasKey] === undefined)) {
      errors.push(`missing key "${exp.hasKey}"`);
    }
    if (exp.pathEquals) {
      const [dotPath, expectedVal] = exp.pathEquals;
      const actualVal = getByPath(json, dotPath);
      if (actualVal !== expectedVal) {
        errors.push(`expected ${dotPath}=${JSON.stringify(expectedVal)}, got ${JSON.stringify(actualVal)}`);
      }
    }
    if (exp.saveVar && json) {
      for (const [varName, dotPath] of Object.entries(exp.saveVar)) {
        const v = getByPath(json, dotPath);
        if (v !== undefined && v !== null) vars[varName] = String(v);
        else errors.push(`could not extract {{${varName}}} from ${dotPath}`);
      }
    }

    if (errors.length === 0) {
      passed++;
      console.log(`  ✔ PASS [${res.status}] ${item.name} (${ms}ms)`);
    } else {
      failed++;
      console.log(`  ✖ FAIL [${res.status}] ${item.name} (${ms}ms) -> ${errors.join("; ")}`);
    }
  }

  // Extra P0-P1 negative probes (Fix #1 RBAC, Fix #2 Imaging state gate, Fix #4 Pacemaker before Payment)
  const v2Res = await fetch(`${baseUrl}/api/v1/visits`, {
    method: "POST",
    headers: { Authorization: `Bearer ${rec.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ patientId: vars.patientId, doctorId: vars.doctorId, nurseId: vars.nurseId, reason: "Probe P0-P1 Gates", priority: "trung bình" }),
  });
  const v2Json = await v2Res.json();
  const v2Id = v2Json?.visit?._id;
  if (v2Id) {
    const rbacProbe = await fetch(`${baseUrl}/api/v1/visits/${v2Id}/status`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${rec.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "đã hủy" }),
    });
    const imgGateProbe = await fetch(`${baseUrl}/api/v1/imaging-results`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tech.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ visitId: v2Id, patientId: vars.patientId, images: [vars.signedSliceUrl], region: "Não" }),
    });
    // Chuyển v2 sang chờ chụp (chưa thanh toán) và kiểm tra máy tạo nhịp phải chặn 400 TRƯỚC 402
    await fetch(`${baseUrl}/api/v1/visits/${v2Id}/vitals`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${nurse.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ vitals: { pulse: 76, bloodPressure: "118/76", temperature: 36.6, spo2: 99 } }),
    });
    await fetch(`${baseUrl}/api/v1/visits/${v2Id}/mri-order`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${doctor.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ region: "Sọ não", withContrast: false, requestAiAnalysis: false }),
    });
    const pacemakerProbe = await fetch(`${baseUrl}/api/v1/visits/${v2Id}/mri-safety-check`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tech.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ hasPacemakerOrMetal: true, hasClaustrophobia: false, hasKidneyDisease: false, isPregnant: false, passed: true }),
    });
    const probes = [
      ["FIX-1 RBAC Receptionist cancel blocked", rbacProbe.status, 403],
      ["FIX-2 KTV imaging upload on 'đang chờ' blocked", imgGateProbe.status, 409],
      ["FIX-4 Pacemaker blocked BEFORE payment gate", pacemakerProbe.status, 400],
    ];
    for (const [label, got, exp] of probes) {
      if (got === exp) { passed++; console.log(`  ✔ PASS [${got}] ${label}`); }
      else { failed++; console.log(`  ✖ FAIL [${got}] ${label} -> expected ${exp}`); }
    }
  }

  console.log(`\nPOSTMAN E2E SUMMARY: ${passed}/${passed + failed} PASSED (${failed} failed)\n`);
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 800));
  }
  await Promise.all([
    QueueTicket.deleteMany({ hospitalId: hospA._id }),
    VitalSign.deleteMany({ hospitalId: hospA._id }),
    Notification.deleteMany({ hospitalId: hospA._id }),
    Task.deleteMany({ hospitalId: hospA._id }),
    MedicalRecord.deleteMany({ hospitalId: hospA._id }),
    LabOrder.deleteMany({ hospitalId: hospA._id }),
    ImagingResult.deleteMany({ hospitalId: hospA._id }),
    Invoice.deleteMany({ hospitalId: hospA._id }),
    Visit.deleteMany({ hospitalId: hospA._id }),
    User.deleteMany({ _id: { $in: createdUserIds } }),
    Hospital.deleteMany({ _id: hospA._id }),
  ]).catch(() => {});
  await mongoose.disconnect().catch(() => {});
}

if (failed > 0) process.exit(1);

