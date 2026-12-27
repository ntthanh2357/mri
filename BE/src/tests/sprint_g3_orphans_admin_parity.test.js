import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import "./test_runner.js";

import { Hospital } from "../models/hospital.model.js";
import { User } from "../models/user.model.js";
import {
  getAiModels,
  backupHospitalData,
  downloadHospitalBackup,
  createUser,
} from "../modules/hospital/admin.controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(__dirname, "..");
const FE_SRC = path.resolve(BE_SRC, "../../FE/src");
const BACKUP_DIR = path.resolve(BE_SRC, "secure_backups");

const oid = () => new mongoose.Types.ObjectId();

const makeMockRes = () => ({
  statusCode: 200,
  body: null,
  downloadedFile: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
  download(filePath, fileName) {
    this.statusCode = 200;
    this.downloadedFile = { filePath, fileName };
    return this;
  },
});

const readFe = (rel) => fs.readFileSync(path.join(FE_SRC, rel), "utf8").replace(/\r\n/g, "\n");

describe("Sprint G3 — Orphan Screens Resolved & Admin Native Parity (F5-07..F5-13)", () => {
  const hospAId = oid();
  const hospBId = oid();
  const sysAdminId = oid();

  const createdHospitalIds = [];
  const createdUserIds = [];
  const createdBackupFiles = [];

  beforeAll(async () => {
    const mongoUri = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/neuroscan_test";
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }

    await Hospital.collection.insertMany([
      {
        _id: hospAId,
        name: `BV G3 Alpha ${Date.now()}`,
        code: `G3A-${String(oid()).slice(-6).toUpperCase()}`,
        status: "active",
        isActive: true,
        subscriptionStatus: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: hospBId,
        name: `BV G3 Beta ${Date.now()}`,
        code: `G3B-${String(oid()).slice(-6).toUpperCase()}`,
        status: "active",
        isActive: true,
        subscriptionStatus: "active",
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    createdHospitalIds.push(hospAId, hospBId);

    const passwordHash = await bcrypt.hash("StrongPass@2026", 4);
    await User.collection.insertOne({
      _id: sysAdminId,
      email: `g3_sys_${oid()}@test.local`,
      passwordHash,
      role: "system_admin",
      isVerified: true,
      profile: { name: "SysAdmin G3" },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdUserIds.push(sysAdminId);
  });

  afterAll(async () => {
    for (const fileName of createdBackupFiles) {
      const fp = path.join(BACKUP_DIR, fileName);
      if (fs.existsSync(fp)) {
        try { fs.unlinkSync(fp); } catch { /* ignore */ }
      }
    }
    if (createdUserIds.length) await User.collection.deleteMany({ _id: { $in: createdUserIds } });
    if (createdHospitalIds.length) await Hospital.collection.deleteMany({ _id: { $in: createdHospitalIds } });
  });

  it("F5-11 BE: getAiModels returns versions array and active model info for AdminSaaSSuite sync", async () => {
    const res = makeMockRes();
    await getAiModels({ user: { id: String(sysAdminId), role: "system_admin" } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.versions)).toBe(true);
    expect(res.body.versions.length).toBeGreaterThan(0);
    expect(Boolean(res.body.activeModel || res.body.versions.find((v) => v.status === "active"))).toBe(true);
  });

  it("F5-13 BE: backupHospitalData returns downloadUrl and downloadHospitalBackup enforces ownership & path safety", async () => {
    const bRes = makeMockRes();
    await backupHospitalData(
      {
        params: { id: String(hospAId) },
        user: { id: String(sysAdminId), role: "system_admin" },
      },
      bRes
    );
    expect(bRes.statusCode).toBe(200);
    expect(bRes.body.success).toBe(true);
    expect(bRes.body.fileName).toContain("backup_");
    createdBackupFiles.push(bRes.body.fileName);
    expect(bRes.body.downloadUrl).toBe(`/admin/backup/download/${bRes.body.fileName}`);

    // Cross-tenant download must return 403
    const crossRes = makeMockRes();
    await downloadHospitalBackup(
      { params: { id: String(hospBId), fileName: bRes.body.fileName } },
      crossRes
    );
    expect(crossRes.statusCode).toBe(403);

    // Path traversal attempt must return 400
    const travRes = makeMockRes();
    await downloadHospitalBackup(
      { params: { id: String(hospAId), fileName: "../../package.json" } },
      travRes
    );
    expect(travRes.statusCode).toBe(400);

    // Valid download calls res.download cleanly
    const okRes = makeMockRes();
    await downloadHospitalBackup(
      { params: { id: String(hospAId), fileName: bRes.body.fileName } },
      okRes
    );
    expect(okRes.statusCode).toBe(200);
    expect(okRes.downloadedFile?.fileName).toBe(bRes.body.fileName);
  });

  it("F5-13 BE: createUser persists departmentId and profile.specialty for hospital staff", async () => {
    const hospDoc = await Hospital.findById(hospAId).lean();
    const res = makeMockRes();
    await createUser(
      {
        user: { id: String(sysAdminId), role: "system_admin" },
        body: {
          email: `g3_doc_${oid()}@test.local`,
          password: "StrongPass@2026",
          role: "doctor",
          name: "BS G3 Native Parity",
          hospitalName: hospDoc.name,
          departmentId: "KUTN-ICU",
          specialty: "Hồi sức Ngoại Thần kinh",
        },
      },
      res
    );
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    const createdId = res.body.user?._id;
    createdUserIds.push(createdId);

    const saved = await User.findById(createdId).lean();
    expect(saved.departmentId).toBe("KUTN-ICU");
    expect(saved.profile?.specialty).toBe("Hồi sức Ngoại Thần kinh");
    expect(Boolean(saved.hospitalId)).toBe(true);
  });

  it("R3-PAT-06 / F3-11 / F5-08: orphan screens wired cleanly, desktop Back buttons shown, legacy SystemAdmin removed from navigators", () => {
    // R3-PAT-06 / F5-08a: PatientRecords -> RecordVault + Desktop Back
    const pr = readFe("screens/PatientRecordsScreen.js");
    expect(pr).toContain("navigation.navigate('RecordVault')");
    const rv = readFe("screens/RecordVaultScreen.js");
    expect(rv.includes("width <= 768")).toBe(false);
    expect(rv).toContain("navigation.canGoBack() ? navigation.goBack() : navigation.navigate('PatientRecords')");

    // F3-11 / F5-08b: EMRDashboard -> MedicalRecordForm + Desktop Back
    const emr = readFe("screens/EMRDashboardScreen.jsx");
    expect(emr).toContain("navigation.navigate('MedicalRecordForm'");
    const mrf = readFe("screens/MedicalRecordFormScreen.js");
    expect(mrf.includes("!isDesktop && (")).toBe(false);
    expect(mrf).toContain("navigation.canGoBack() ? navigation.goBack() : navigation.navigate('EMRDashboard')");

    // F5-08c: SystemAdmin legacy shim deleted completely in Single-Hospital architecture
    expect(readFe("navigation/AppNavigator.js").includes('name="SystemAdmin"')).toBe(false);
    expect(readFe("navigation/StaffPortal.js").includes('name="SystemAdmin"')).toBe(false);
    expect(readFe("navigation/linking.js").includes("SystemAdmin:")).toBe(false);
    expect(fs.existsSync(path.join(FE_SRC, "screens/SystemAdminScreen.js"))).toBe(false);
  });

  it("F5-07 / F5-09 / F5-10 / F5-11 / F5-13: Admin Web & Native screens have full auth gating and feature parity", () => {
    // F5-07: AdminBackofficeScreen.native
    const ab = readFe("screens/AdminBackofficeScreen.native.jsx");
    expect(ab).toContain("if (authorized !== true)");
    expect(ab).toContain("routes: [{ name: 'Home' }]");
    expect(ab).toContain("await performLogout()");

    // F5-09: AdminAIConfigView.native
    const aiNative = readFe("components/AdminAIConfigView.native.jsx");
    expect(aiNative.includes("v4.2-ensemble")).toBe(false);
    expect(aiNative).toContain("/admin/ai-retrain-status");
    expect(aiNative).toContain("/admin/ai-retrain-deploy");
    expect(aiNative).toContain("/admin/ai-retrain-rollback");
    expect(aiNative).toContain("body: JSON.stringify({ force })");

    // F5-10 & F5-13: AdminAuditLogsView.native
    const auditNative = readFe("components/AdminAuditLogsView.native.jsx");
    expect(auditNative).toContain("Xác nhận ẩn danh dữ liệu");
    expect(auditNative).toContain("String(log.action ?? '').toLowerCase()");
    expect(auditNative).toContain("handleExportCSV");
    expect(auditNative).toContain("Share.share");

    // F5-11 & F5-13: SystemOpsView (Web & Native — replaced AdminSaaSSuiteView in Single-Hospital mode)
    for (const rel of ["components/SystemOpsView.jsx", "components/SystemOpsView.native.jsx"]) {
      const src = readFe(rel);
      expect(src.includes("useState('neuroscan-v2.1.0')")).toBe(false);
      expect(src).toContain("handleDownloadBackup");
      expect(src).toContain("downloadUrl");
      expect(src).toContain("setCurrentAiVersion(activeVer)");
    }
    expect(readFe("components/SystemOpsView.native.jsx")).toContain(
      "showToast('Vui lòng nhập tiêu đề và nội dung thông báo.', true)"
    );

    // F5-13: AdminUsersView.native
    const usersNative = readFe("components/AdminUsersView.native.jsx");
    expect(usersNative).toContain("+ Tạo tài khoản mới");
    expect(usersNative).toContain("passwordPolicyError");
    expect(usersNative).toContain("departmentId");
    expect(usersNative).toContain("specialty");
    const createOptsBlock = usersNative.slice(
      usersNative.indexOf("const CREATE_ROLE_OPTIONS"),
      usersNative.indexOf("];", usersNative.indexOf("const CREATE_ROLE_OPTIONS"))
    );
    expect(createOptsBlock.includes("value: 'system_admin'")).toBe(true);
    expect(createOptsBlock.includes("value: 'admin'")).toBe(false);

    // AdminHospitalsView deleted in Single-Hospital mode
    expect(fs.existsSync(path.join(FE_SRC, "components/AdminHospitalsView.jsx"))).toBe(false);
    expect(fs.existsSync(path.join(FE_SRC, "components/AdminHospitalsView.native.jsx"))).toBe(false);
  });
});
