import fs from "fs";
import path from "path";
import StoredMedicalFile from "../../models/storedMedicalFile.model.js";
import {
  readLocalBuffer,
  existsOnLocal,
  writeLocalFile,
  getLocalRoot,
} from "./localAdapter.js";
import {
  downloadEncryptedFile,
  checkDriveFileExists,
} from "./driveMirrorAdapter.js";
import { enqueueDriveSync } from "./pacsQueue.service.js";
import { resolveStoredLocalPath } from "./storageService.js";
import { decryptBuffer, computeSha256 } from "../../utils/cryptoStorage.util.js";
import { checkPatientConsentForPurpose } from "../../modules/emr/consentEnforcement.service.js";
import { sendSecuritySIEMAlert } from "../auditAlert.service.js";
import { recordAuditLog } from "../auditLog.service.js";

let isReconciling = false;
let lastReconcileReport = null;

const IGNORED_ORPHAN_DIRS = new Set([
  "chunks_staging",
  "ai-temp",
  "_triage_staging",
  "backups",
]);

/**
 * Kiểm tra tính toàn vẹn của 1 bản ghi tệp trên ổ đĩa cục bộ.
 * - Với tệp localEncrypted=true: giải mã AES-256-GCM (xác thực authTag chống sửa lén) rồi đối chiếu size & SHA-256 dữ liệu gốc.
 * - Với tệp đời cũ localEncrypted=false: đối chiếu trực tiếp size & SHA-256 trên bản rõ.
 */
export const verifyLocalFileIntegrity = async (file) => {
  const localPath = resolveStoredLocalPath(file);
  if (!localPath || !existsOnLocal(localPath)) {
    return { status: "missing", localPath: localPath || file?.localPath || null, reason: "Tệp không còn tồn tại trên ổ đĩa cục bộ." };
  }

  try {
    const rawBuffer = await readLocalBuffer(localPath);
    if (file.localEncrypted) {
      if (!file.encryptionIv || !file.encryptionAuthTag) {
        return { status: "corrupted", localPath, reason: "Thiếu metadata giải mã AES-256-GCM (IV/AuthTag)." };
      }
      let decrypted;
      try {
        decrypted = decryptBuffer(rawBuffer, file.encryptionIv, file.encryptionAuthTag);
      } catch (decErr) {
        return { status: "corrupted", localPath, reason: `Sai lệch xác thực AES-256-GCM (tệp có thể bị sửa/hỏng): ${decErr.message}` };
      }
      if (decrypted.length !== file.sizeBytes) {
        return { status: "corrupted", localPath, reason: `Sai lệch kích thước sau giải mã (DB: ${file.sizeBytes}, đĩa: ${decrypted.length}).` };
      }
      const actualSha = computeSha256(decrypted);
      if (actualSha !== file.sha256) {
        return { status: "corrupted", localPath, reason: `Sai lệch mã băm SHA-256 (DB: ${file.sha256}, đĩa: ${actualSha}).` };
      }
      return { status: "ok", localPath, sha256: actualSha };
    }

    // Dữ liệu bản rõ đời cũ (localEncrypted=false)
    if (rawBuffer.length !== file.sizeBytes) {
      return { status: "corrupted", localPath, reason: `Sai lệch kích thước tệp bản rõ (DB: ${file.sizeBytes}, đĩa: ${rawBuffer.length}).` };
    }
    const actualSha = computeSha256(rawBuffer);
    if (actualSha !== file.sha256) {
      return { status: "corrupted", localPath, reason: `Sai lệch mã băm SHA-256 tệp bản rõ (DB: ${file.sha256}, đĩa: ${actualSha}).` };
    }
    return { status: "ok", localPath, sha256: actualSha };
  } catch (err) {
    return { status: "corrupted", localPath, reason: `Không đọc được tệp cục bộ: ${err.message}` };
  }
};

/**
 * Quét tệp mồ côi trên thư mục lưu trữ cục bộ (chỉ lập danh sách cảnh báo, KHÔNG tự ý xóa).
 */
export const scanLocalOrphanFiles = async (knownFiles, { localRoot = getLocalRoot(), maxSamples = 50 } = {}) => {
  if (!localRoot || !fs.existsSync(localRoot)) {
    return { orphanCount: 0, samplePaths: [] };
  }

  const knownPaths = new Set();
  for (const f of knownFiles) {
    if (f.localPath) knownPaths.add(path.resolve(f.localPath));
    if (f.logicalPath) knownPaths.add(path.resolve(localRoot, f.logicalPath));
  }

  let orphanCount = 0;
  const samplePaths = [];

  const walk = (dir, depth = 0) => {
    if (depth > 8) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth === 0 && IGNORED_ORPHAN_DIRS.has(entry.name)) continue;
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const resolved = path.resolve(full);
        if (!knownPaths.has(resolved)) {
          orphanCount += 1;
          if (samplePaths.length < maxSamples) {
            samplePaths.push(path.relative(localRoot, resolved).replace(/\\/g, "/"));
          }
        }
      }
    }
  };

  walk(localRoot, 0);
  return { orphanCount, samplePaths };
};

/**
 * Phục hồi bản chính từ bản sao mã hóa trên Google Drive, xác minh AES-GCM + SHA-256 trước khi ghi đĩa.
 */
const healLocalFromDrive = async (file, downloadFn) => {
  if (!(file.driveFileId && file.encryptionIv && file.encryptionAuthTag)) {
    return { healed: false, reason: "Không có bản sao mã hóa đầy đủ trên Google Drive để phục hồi." };
  }
  const encryptedBuffer = await downloadFn(file.driveFileId);
  const decrypted = decryptBuffer(encryptedBuffer, file.encryptionIv, file.encryptionAuthTag);
  if (decrypted.length !== file.sizeBytes || computeSha256(decrypted) !== file.sha256) {
    return { healed: false, reason: "Bản sao tải từ Google Drive không khớp kích thước hoặc mã băm SHA-256 gốc." };
  }

  const dir = path.posix.dirname(file.logicalPath || `restored/${file.fileId}`);
  const baseName = path.posix.basename(file.logicalPath || file.fileName || "file");
  const logicalPath = path.posix.join(dir, `healed_${Date.now()}_${file.fileId.slice(0, 8)}_${baseName}`);
  const written = await writeLocalFile(logicalPath, encryptedBuffer, { exclusive: true });

  const now = new Date();
  await StoredMedicalFile.updateMany(
    { driveFileId: file.driveFileId, encryptionIv: file.encryptionIv, sha256: file.sha256 },
    {
      $set: {
        localPath: written.localPath,
        logicalPath,
        localEncrypted: true,
        isEncrypted: true,
        integrityStatus: "HEALED_FROM_DRIVE",
        lastVerifiedAt: now,
        lastHealedAt: now,
        integrityError: null,
      },
    }
  );
  return { healed: true, localPath: written.localPath, logicalPath };
};

/**
 * Chạy đối chiếu & tự phục hồi hai chiều toàn kho tệp y khoa (Local ↔ Google Drive ↔ MongoDB).
 *
 * Kịch bản xử lý:
 *  1. Bản Local toàn vẹn + bản Drive còn → VERIFIED.
 *  2. Bản Local bị xóa/hỏng + bản Drive còn và khớp SHA-256 → Tự tải phục hồi về đĩa (HEALED_FROM_DRIVE).
 *  3. Bản Local toàn vẹn + bản Drive bị xóa/trashed → Kiểm tra consent Luật 91/2025, nếu cho phép thì chuyển PENDING & đẩy bù lên Drive (DRIVE_RESYNC_QUEUED).
 *  4. Mất hoặc hỏng ở cả hai nơi → Đánh dấu MISSING_BOTH / CORRUPTED, ghi AuditLog chuỗi băm và phát cảnh báo CRITICAL SIEM.
 *  5. Tệp mồ côi trên đĩa không có bản ghi DB → Thống kê cảnh báo (không tự xóa).
 */
export const reconcileStorageInventory = async ({
  heal = true,
  checkDrive = true,
  scanOrphans = true,
  limit = 500,
  performedBy = null,
  deps = {},
} = {}) => {
  if (isReconciling) {
    return {
      skipped: true,
      message: "Đang có phiên đối chiếu kho dữ liệu khác đang chạy.",
      lastReport: lastReconcileReport,
    };
  }

  isReconciling = true;
  const startedAt = new Date();

  const checkDriveFn = deps.checkDriveFileExists || checkDriveFileExists;
  const downloadDriveFn = deps.downloadEncryptedFile || downloadEncryptedFile;
  const enqueueSyncFn = deps.enqueueDriveSync || enqueueDriveSync;
  const checkConsentFn = deps.checkPatientConsentForPurpose || checkPatientConsentForPurpose;
  const sendAlertFn = deps.sendSecuritySIEMAlert || sendSecuritySIEMAlert;
  const auditLogFn = deps.recordAuditLog || recordAuditLog;
  const localRoot = deps.localRoot || getLocalRoot();

  const summary = {
    startedAt: startedAt.toISOString(),
    completedAt: null,
    mode: heal ? "reconcile_and_heal" : "audit_only",
    totalChecked: 0,
    verifiedOk: 0,
    healedFromDrive: 0,
    driveResyncQueued: 0,
    driveSkippedConsent: 0,
    driveCheckUnavailable: 0,
    missingBoth: 0,
    corruptedUnrecoverable: 0,
    orphanFilesCount: 0,
    orphanSamples: [],
    incidents: [],
    healthy: true,
  };

  try {
    const files = await StoredMedicalFile.find({ category: { $ne: "ai_temp" } })
      .sort({ updatedAt: -1 })
      .limit(Math.max(1, Math.min(Number(limit) || 500, 5000)));

    summary.totalChecked = files.length;

    for (const file of files) {
      const now = new Date();
      const localCheck = await verifyLocalFileIntegrity(file);

      // ── NHÁNH 1: Bản Local toàn vẹn ──
      if (localCheck.status === "ok") {
        let driveMissing = false;
        let driveUnavailable = false;

        if (checkDrive && file.syncStatus === "SYNCED" && file.driveFileId) {
          const driveStatus = await checkDriveFn(file.driveFileId);
          if (driveStatus.exists === false) {
            driveMissing = true;
          } else if (driveStatus.exists === null) {
            driveUnavailable = true;
            summary.driveCheckUnavailable += 1;
          }
        }

        if (driveMissing) {
          // Kiểm tra lại quyền đồng ý sao lưu đám mây (Luật 91/2025/QH15) trước khi đẩy bù
          let cloudAllowed = true;
          let denyReason = null;
          if (file.patientId) {
            const decision = await checkConsentFn(file.patientId, "cloudStorageBackup");
            cloudAllowed = decision.allowed;
            denyReason = decision.reason;
          }

          if (!cloudAllowed) {
            file.driveFileId = null;
            file.syncStatus = "SKIPPED_CONSENT";
            file.syncError = denyReason;
            file.integrityStatus = "VERIFIED";
            file.lastVerifiedAt = now;
            file.integrityError = null;
            await file.save();
            summary.driveSkippedConsent += 1;
            summary.verifiedOk += 1;
            continue;
          }

          if (heal) {
            file.driveFileId = null;
            file.syncStatus = "PENDING";
            file.syncRetries = 0;
            file.syncError = "Bản sao Google Drive bị mất/xóa — đã đưa vào hàng đợi đồng bộ bù tự động từ bản Local toàn vẹn.";
            file.integrityStatus = "DRIVE_RESYNC_QUEUED";
            file.lastVerifiedAt = now;
            file.integrityError = null;
            await file.save();

            enqueueSyncFn({
              fileRecordId: file._id,
              relativeDir: path.posix.dirname(file.logicalPath || "pacs"),
              fileName: file.fileName,
              mimeType: file.mimeType,
              priority: 2,
            });
            summary.driveResyncQueued += 1;
            summary.incidents.push({
              fileId: file.fileId,
              fileName: file.fileName,
              issue: "DRIVE_COPY_DELETED",
              action: "QUEUED_RESYNC_FROM_LOCAL",
            });
            try {
              await auditLogFn({
                action: "STORAGE_DRIVE_RESYNC_QUEUED",
                entity: "StoredMedicalFile",
                entityId: file.fileId,
                performedBy: performedBy || "system-reconciler",
                hospitalId: file.hospitalId || null,
                details: `Phát hiện bản sao Drive của tệp ${file.fileName} bị mất; đã kích hoạt đồng bộ bù từ bản chính cục bộ.`,
              });
            } catch {}
          } else {
            summary.incidents.push({
              fileId: file.fileId,
              fileName: file.fileName,
              issue: "DRIVE_COPY_DELETED",
              action: "AUDIT_ONLY",
            });
          }
          continue;
        }

        file.integrityStatus = "VERIFIED";
        file.lastVerifiedAt = now;
        file.integrityError = driveUnavailable ? "Không kiểm tra được trạng thái Drive (ngoại tuyến tạm thời)." : null;
        await file.save();
        summary.verifiedOk += 1;
        continue;
      }

      // ── NHÁNH 2: Bản Local BỊ MẤT hoặc BỊ HỎNG/SỬA LÉN ──
      let healedOk = false;
      let healError = localCheck.reason;

      if (heal && file.driveFileId && file.encryptionIv && file.encryptionAuthTag) {
        try {
          const healResult = await healLocalFromDrive(file, downloadDriveFn);
          if (healResult.healed) {
            healedOk = true;
            summary.healedFromDrive += 1;
            summary.incidents.push({
              fileId: file.fileId,
              fileName: file.fileName,
              issue: localCheck.status === "missing" ? "LOCAL_DELETED" : "LOCAL_CORRUPTED",
              action: "HEALED_FROM_DRIVE",
              restoredPath: healResult.logicalPath,
            });
            try {
              await auditLogFn({
                action: "STORAGE_SELF_HEALED",
                entity: "StoredMedicalFile",
                entityId: file.fileId,
                performedBy: performedBy || "system-reconciler",
                hospitalId: file.hospitalId || null,
                details: `Tự phục hồi thành công tệp ${file.fileName} từ Google Drive sau khi phát hiện ${localCheck.reason}`,
              });
            } catch {}
          } else {
            healError = `${localCheck.reason} | Phục hồi Drive thất bại: ${healResult.reason}`;
          }
        } catch (err) {
          healError = `${localCheck.reason} | Lỗi tải bản sao Drive: ${err.message}`;
        }
      }

      if (!healedOk) {
        const finalStatus = localCheck.status === "missing" ? "MISSING_BOTH" : "CORRUPTED";
        file.integrityStatus = finalStatus;
        file.lastVerifiedAt = now;
        file.integrityError = healError;
        await file.save();

        if (finalStatus === "MISSING_BOTH") summary.missingBoth += 1;
        else summary.corruptedUnrecoverable += 1;

        summary.incidents.push({
          fileId: file.fileId,
          fileName: file.fileName,
          issue: finalStatus,
          action: "ALERT_CRITICAL",
          reason: healError,
        });

        try {
          await auditLogFn({
            action: "STORAGE_INTEGRITY_LOSS",
            entity: "StoredMedicalFile",
            entityId: file.fileId,
            performedBy: performedBy || "system-reconciler",
            hospitalId: file.hospitalId || null,
            details: `CẢNH BÁO MẤT/HỎNG DỮ LIỆU TỆP ${file.fileName} (${finalStatus}): ${healError}`,
          });
        } catch {}

        try {
          await sendAlertFn({
            alertType: "MEDICAL_STORAGE_DATA_LOSS",
            severity: "CRITICAL",
            title: `PHÁT HIỆN MẤT/HỎNG TỆP Y KHOA (${finalStatus})`,
            details: `Tệp "${file.fileName}" (fileId=${file.fileId}) không thể tự phục hồi: ${healError}`,
            affectedLogId: String(file._id),
          });
        } catch {}
      }
    }

    if (scanOrphans) {
      const allKnown = await StoredMedicalFile.find({}, "localPath logicalPath").lean();
      const orphanRes = await scanLocalOrphanFiles(allKnown, { localRoot });
      summary.orphanFilesCount = orphanRes.orphanCount;
      summary.orphanSamples = orphanRes.samplePaths;
    }

    summary.healthy = summary.missingBoth === 0 && summary.corruptedUnrecoverable === 0;
    summary.completedAt = new Date().toISOString();
    lastReconcileReport = summary;
    return summary;
  } finally {
    isReconciling = false;
  }
};

/**
 * Lấy trạng thái đối chiếu gần nhất + thống kê trực tiếp từ DB cho SystemOps Dashboard.
 */
export const getStorageReconcileStatus = async () => {
  const [countsAgg, syncAgg] = await Promise.all([
    StoredMedicalFile.aggregate([
      { $match: { category: { $ne: "ai_temp" } } },
      { $group: { _id: { $ifNull: ["$integrityStatus", "UNCHECKED"] }, count: { $sum: 1 } } },
    ]),
    StoredMedicalFile.aggregate([
      { $match: { category: { $ne: "ai_temp" } } },
      { $group: { _id: { $ifNull: ["$syncStatus", "PENDING"] }, count: { $sum: 1 } } },
    ]),
  ]);

  const byIntegrity = Object.fromEntries(countsAgg.map((x) => [x._id, x.count]));
  const bySync = Object.fromEntries(syncAgg.map((x) => [x._id, x.count]));
  const totalManaged = Object.values(byIntegrity).reduce((a, b) => a + b, 0);

  return {
    running: isReconciling,
    totalManaged,
    byIntegrity: {
      VERIFIED: byIntegrity.VERIFIED || 0,
      HEALED_FROM_DRIVE: byIntegrity.HEALED_FROM_DRIVE || 0,
      DRIVE_RESYNC_QUEUED: byIntegrity.DRIVE_RESYNC_QUEUED || 0,
      MISSING_BOTH: byIntegrity.MISSING_BOTH || 0,
      CORRUPTED: byIntegrity.CORRUPTED || 0,
      UNCHECKED: byIntegrity.UNCHECKED || 0,
    },
    bySync: {
      SYNCED: bySync.SYNCED || 0,
      PENDING: bySync.PENDING || 0,
      FAILED: bySync.FAILED || 0,
      SKIPPED_CONSENT: bySync.SKIPPED_CONSENT || 0,
    },
    lastReport: lastReconcileReport,
  };
};

export default {
  verifyLocalFileIntegrity,
  scanLocalOrphanFiles,
  reconcileStorageInventory,
  getStorageReconcileStatus,
};

