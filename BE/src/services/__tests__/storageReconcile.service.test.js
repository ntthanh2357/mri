import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "neuroscan_reconcile_test_"));
const tmpStorage = path.join(tmpRoot, "storage");
const tmpBackups = path.join(tmpRoot, "backups");
fs.mkdirSync(tmpStorage, { recursive: true });
fs.mkdirSync(tmpBackups, { recursive: true });

process.env.STORAGE_LOCAL_DIR = tmpStorage;
process.env.STORAGE_BACKUP_DIR = tmpBackups;
process.env.FILE_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
process.env.JWT_SECRET = "storage_reconcile_test_jwt_secret_32bytes_min";

const { encryptBuffer, computeSha256 } = await import("../../utils/cryptoStorage.util.js");
const { StoredMedicalFile } = await import("../../models/storedMedicalFile.model.js");
const {
  verifyLocalFileIntegrity,
  reconcileStorageInventory,
  getStorageReconcileStatus,
} = await import("../storage/storageReconcile.service.js");
const { Hospital } = await import("../../modules/hospital/models/hospital.model.js");
const { User } = await import("../../modules/auth/models/user.model.js");
const { Visit } = await import("../../models/visit.model.js");
const { MedicalRecord } = await import("../../modules/emr/models/medicalRecord.model.js");
const { ImagingResult } = await import("../../modules/imaging/models/imagingResult.model.js");
const { backupHospitalData, restoreHospitalData } = await import("../../modules/hospital/systemOps.controller.js");
const { writeEncryptedBackup, readEncryptedBackup } = await import("../../utils/encryptedBackup.util.js");

let mongod = null;

test.before(async () => {
  mongod = await MongoMemoryServer.create({
    instance: { ip: "127.0.0.1", dbName: "neuroscan_reconcile_test" },
  });
  await mongoose.connect(mongod.getUri("neuroscan_reconcile_test"));
});

test.after(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const createEncryptedStoredFile = async ({
  content = "DICOM_MRI_SLICE_PAYLOAD_V35",
  fileName = "slice_01.dcm",
  driveFileId = "drv_file_001",
  syncStatus = "SYNCED",
  patientId = null,
}) => {
  const plainBuf = Buffer.from(content, "utf8");
  const sha256 = computeSha256(plainBuf);
  const { encryptedBuffer, ivHex, authTagHex } = encryptBuffer(plainBuf);
  const fileId = crypto.randomUUID();
  const logicalPath = `pacs/2026/12/study_test/${fileId}_${fileName}`;
  const localPath = path.join(tmpStorage, logicalPath);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, encryptedBuffer);

  const doc = await StoredMedicalFile.create({
    fileId,
    category: "pacs",
    studyId: "study_test",
    fileName,
    logicalPath,
    localPath,
    sha256,
    sizeBytes: plainBuf.length,
    mimeType: "application/dicom",
    driveFileId,
    syncStatus,
    localEncrypted: true,
    isEncrypted: true,
    encryptionIv: ivHex,
    encryptionAuthTag: authTagHex,
    patientId,
  });

  return { doc, plainBuf, encryptedBuffer, localPath };
};

test("1. verifyLocalFileIntegrity giải mã AES-256-GCM trước khi so SHA-256 và xác nhận tệp mã hóa toàn vẹn", async () => {
  await StoredMedicalFile.deleteMany({});
  const { doc } = await createEncryptedStoredFile({ fileName: "healthy.dcm" });
  const check = await verifyLocalFileIntegrity(doc);
  assert.equal(check.status, "ok");
  assert.equal(check.sha256, doc.sha256);
});

test("2. Khi tệp cục bộ bị XÓA mất nhưng còn bản mã trên Drive → tự tải về, kiểm tra SHA-256 và tự phục hồi (HEALED_FROM_DRIVE)", async () => {
  await StoredMedicalFile.deleteMany({});
  const { doc, encryptedBuffer, localPath } = await createEncryptedStoredFile({
    fileName: "deleted_local.dcm",
    driveFileId: "drv_heal_01",
  });

  // Giả lập sự cố: tệp trên ổ cứng bị xóa mất
  fs.unlinkSync(localPath);
  assert.equal(fs.existsSync(localPath), false);

  const audits = [];
  const report = await reconcileStorageInventory({
    heal: true,
    checkDrive: true,
    scanOrphans: false,
    deps: {
      downloadEncryptedFile: async (id) => {
        assert.equal(id, "drv_heal_01");
        return encryptedBuffer;
      },
      recordAuditLog: async (entry) => audits.push(entry),
      sendSecuritySIEMAlert: async () => {
        throw new Error("Không được bắn SIEM alert khi đã tự phục hồi thành công");
      },
    },
  });

  assert.equal(report.healthy, true);
  assert.equal(report.healedFromDrive, 1);
  assert.equal(report.missingBoth, 0);

  const updated = await StoredMedicalFile.findById(doc._id).lean();
  assert.equal(updated.integrityStatus, "HEALED_FROM_DRIVE");
  assert.equal(fs.existsSync(updated.localPath), true);
  assert.equal((await verifyLocalFileIntegrity(updated)).status, "ok");
  assert.ok(audits.some((a) => a.action === "STORAGE_SELF_HEALED"));
});

test("3. Khi tệp cục bộ bị HỎNG/SỬA LÉN (lật 1 byte phá vỡ GCM tag) → phát hiện ngay và tự phục hồi từ Drive", async () => {
  await StoredMedicalFile.deleteMany({});
  const { doc, encryptedBuffer, localPath } = await createEncryptedStoredFile({
    fileName: "tampered_local.dcm",
    driveFileId: "drv_tamper_01",
  });

  // Giả lập sửa lén 1 byte trên đĩa cục bộ
  const corrupted = Buffer.from(encryptedBuffer);
  corrupted[0] = corrupted[0] ^ 0xff;
  fs.writeFileSync(localPath, corrupted);

  const preCheck = await verifyLocalFileIntegrity(doc);
  assert.equal(preCheck.status, "corrupted");

  const report = await reconcileStorageInventory({
    heal: true,
    checkDrive: true,
    scanOrphans: false,
    deps: {
      downloadEncryptedFile: async () => encryptedBuffer,
      recordAuditLog: async () => {},
      sendSecuritySIEMAlert: async () => {},
    },
  });

  assert.equal(report.healthy, true);
  assert.equal(report.healedFromDrive, 1);
  const updated = await StoredMedicalFile.findById(doc._id).lean();
  assert.notEqual(updated.localPath, localPath, "Phải ghi vào đường dẫn mới không ghi đè tệp cũ");
  assert.equal((await verifyLocalFileIntegrity(updated)).status, "ok");
});

test("4. Đối chiếu chiều ngược: Local còn nguyên nhưng bản sao Google Drive bị xóa → tự xếp hàng đồng bộ bù (và tôn trọng quyền rút đồng ý Luật 91/2025)", async () => {
  await StoredMedicalFile.deleteMany({});
  const patientConsented = new mongoose.Types.ObjectId();
  const patientRevoked = new mongoose.Types.ObjectId();

  const f1 = await createEncryptedStoredFile({
    fileName: "drive_deleted_ok.dcm",
    driveFileId: "drv_gone_1",
    patientId: patientConsented,
  });
  const f2 = await createEncryptedStoredFile({
    fileName: "drive_deleted_revoked.dcm",
    driveFileId: "drv_gone_2",
    patientId: patientRevoked,
  });

  const queued = [];
  const report = await reconcileStorageInventory({
    heal: true,
    checkDrive: true,
    scanOrphans: false,
    deps: {
      checkDriveFileExists: async () => ({ exists: false, reason: "not_found" }),
      checkPatientConsentForPurpose: async (pid) =>
        String(pid) === String(patientRevoked)
          ? { allowed: false, reason: "Bệnh nhân đã rút đồng ý sao lưu đám mây." }
          : { allowed: true, reason: null },
      enqueueDriveSync: (job) => queued.push(job),
      recordAuditLog: async () => {},
    },
  });

  assert.equal(report.healthy, true);
  assert.equal(report.driveResyncQueued, 1);
  assert.equal(report.driveSkippedConsent, 1);
  assert.equal(queued.length, 1);
  assert.equal(String(queued[0].fileRecordId), String(f1.doc._id));

  const u1 = await StoredMedicalFile.findById(f1.doc._id).lean();
  assert.equal(u1.syncStatus, "PENDING");
  assert.equal(u1.driveFileId, null);
  assert.equal(u1.integrityStatus, "DRIVE_RESYNC_QUEUED");

  const u2 = await StoredMedicalFile.findById(f2.doc._id).lean();
  assert.equal(u2.syncStatus, "SKIPPED_CONSENT");
  assert.equal(u2.driveFileId, null);
});

test("5. Khi mất/hỏng ở CẢ HAI NƠI (Local & Drive) → đánh dấu MISSING_BOTH, ghi AuditLog và phát CRITICAL SIEM alert", async () => {
  await StoredMedicalFile.deleteMany({});
  const { doc, localPath } = await createEncryptedStoredFile({
    fileName: "lost_everywhere.dcm",
    driveFileId: null,
    syncStatus: "PENDING",
  });
  fs.unlinkSync(localPath);

  const alerts = [];
  const audits = [];
  const report = await reconcileStorageInventory({
    heal: true,
    checkDrive: true,
    scanOrphans: false,
    deps: {
      sendSecuritySIEMAlert: async (payload) => alerts.push(payload),
      recordAuditLog: async (entry) => audits.push(entry),
    },
  });

  assert.equal(report.healthy, false);
  assert.equal(report.missingBoth, 1);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].severity, "CRITICAL");
  assert.equal(alerts[0].alertType, "MEDICAL_STORAGE_DATA_LOSS");
  assert.ok(audits.some((a) => a.action === "STORAGE_INTEGRITY_LOSS"));

  const status = await getStorageReconcileStatus();
  assert.equal(status.byIntegrity.MISSING_BOTH, 1);
});

test("6. Quét tệp mồ côi trên ổ đĩa: báo cáo chính xác và KHÔNG tự ý xóa tệp mồ côi", async () => {
  await StoredMedicalFile.deleteMany({});
  const orphanPath = path.join(tmpStorage, "pacs/2026/12/orphan_untracked.dcm");
  fs.mkdirSync(path.dirname(orphanPath), { recursive: true });
  fs.writeFileSync(orphanPath, Buffer.from("orphan-bytes"));

  const report = await reconcileStorageInventory({
    heal: true,
    checkDrive: false,
    scanOrphans: true,
    deps: { localRoot: tmpStorage },
  });

  assert.ok(report.orphanFilesCount >= 1);
  assert.ok(report.orphanSamples.some((p) => p.includes("orphan_untracked.dcm")));
  assert.equal(fs.existsSync(orphanPath), true, "Tệp mồ côi phải được giữ nguyên để quản trị viên xem xét");
});

test("7. Full-DB backup & restore (v3.5): khôi phục đầy đủ bảng lâm sàng đã bị xóa và chặn tệp sao lưu bị sửa checksum", async () => {
  const hosp = await Hospital.create({
    code: "BVRECON",
    name: "Bệnh viện Thần kinh NeuroScan Test",
    address: "Đà Nẵng",
    status: "active",
  });
  const adminUser = await User.create({
    email: "sysadmin.recon@test.local",
    passwordHash: "hash",
    role: "system_admin",
    isVerified: true,
    profile: { name: "IT Admin" },
  });
  const pat = await User.create({
    email: "pat.recon@test.local",
    passwordHash: "hash",
    role: "patient",
    hospitalId: hosp._id,
    isVerified: true,
    profile: { name: "BN Phục Hồi", medicalId: "BNREC01" },
  });
  const visit = await Visit.create({
    hospitalId: hosp._id,
    patientId: pat._id,
    reason: "Đau đầu mạn tính",
    status: "hoàn tất",
  });
  const emr = await MedicalRecord.create({
    hospitalId: hosp._id,
    patientId: pat._id,
    userId: pat._id,
    visitId: visit._id,
    patientName: "BN Phục Hồi",
    administrative: { fullName: "BN Phục Hồi" },
  });
  const img = await ImagingResult.create({
    hospitalId: hosp._id,
    visitId: visit._id,
    medicalId: "BNREC01",
    patientName: "BN Phục Hồi",
    imagingType: "MRI",
    orderDate: new Date(),
    reportDate: new Date(),
    procedure: "MRI Sọ não",
    findings: "Bình thường",
    conclusion: "Không thấy khối u",
    radiologist: "BS. CĐHA",
    isSigned: true,
  });

  const mkRes = () => ({
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  });

  // 1. Tạo bản sao lưu đầy đủ toàn hệ thống
  const bRes = mkRes();
  await backupHospitalData({ params: { id: String(hosp._id) }, user: { id: String(adminUser._id), role: "system_admin" } }, bRes);
  assert.equal(bRes.statusCode, 200);
  assert.ok(bRes.body.collectionsCount >= 18);
  const backupFileName = bRes.body.fileName;

  // 2. Giả lập xóa mất toàn bộ Visit, MedicalRecord và ImagingResult
  await Visit.deleteMany({});
  await MedicalRecord.deleteMany({});
  await ImagingResult.deleteMany({});
  assert.equal(await MedicalRecord.countDocuments({}), 0);
  assert.equal(await ImagingResult.countDocuments({}), 0);

  // 3. Khôi phục từ bản sao lưu → kiểm chứng toàn bộ bảng lâm sàng đã được khôi phục lại nguyên vẹn
  const rRes = mkRes();
  await restoreHospitalData(
    { params: { id: String(hosp._id) }, body: { fileName: backupFileName }, user: { id: String(adminUser._id), role: "system_admin" } },
    rRes
  );
  assert.equal(rRes.statusCode, 200);
  assert.equal(await Visit.countDocuments({ _id: visit._id }), 1);
  assert.equal(await MedicalRecord.countDocuments({ _id: emr._id }), 1);
  assert.equal(await ImagingResult.countDocuments({ _id: img._id }), 1);
  assert.equal(rRes.body.restoredStats.clinicalCollections.medicalRecords, 1);
  assert.equal(rRes.body.restoredStats.clinicalCollections.imagingResults, 1);

  // 4. Giả lập bản sao lưu bị chỉnh sửa nội dung làm lệch checksum từng bảng → bắt buộc từ chối 400 BACKUP_CHECKSUM_MISMATCH
  const fullPath = path.join(tmpBackups, backupFileName);
  const envData = readEncryptedBackup(fullPath);
  envData.payload.clinicalCollections.medicalRecords = []; // làm lệch với collectionChecksums.medicalRecords.count = 1
  const tamperedName = `backup_TAMPER_${Date.now()}.json`;
  writeEncryptedBackup(path.join(tmpBackups, tamperedName), envData.payload, envData.meta);

  const tamperRes = mkRes();
  await restoreHospitalData(
    { params: { id: String(hosp._id) }, body: { fileName: tamperedName }, user: { id: String(adminUser._id), role: "system_admin" } },
    tamperRes
  );
  assert.equal(tamperRes.statusCode, 400);
  assert.equal(tamperRes.body.code, "BACKUP_CHECKSUM_MISMATCH");
  // Dữ liệu hiện hữu trên DB không bị xóa khi checksum không khớp
  assert.equal(await MedicalRecord.countDocuments({ _id: emr._id }), 1);
});
