import { Router } from "express";
import {
  fetchUsers,
  lockUser,
  fetchDatasets,
  addDataset,
  fetchAuditLogs,
  fetchUserById,
  lockUserById,
  unlockUserById,
  deleteUser,
  fetchStats,
  updateDatasetPrice,
  anonymizeData,
  getAiFeedback,
  retrainAiModel,
  getAiRetrainStatus,
  deployAiRetrainedModel,
  rollbackAiRetrainedModel,
  getChatbotConfig,
  saveChatbotConfig,
  verifyAdminUser,
  getAiTrainingStats,
  getDashboardStats,
  updateHospitalPricing,
  getHospitalPolicies,
  updateHospitalPolicies,
  updateStaffImagingSignPermission,
  createUser,
  fetchHospitals,
  getHospitalById,
  createRevenueReport,
  getRevenueReports,
  getRevenueReportById,
  exportRevenueCSV,
  createDrugReport,
  getDrugReports,
  getDrugReportById,
  getSlaStatus,
  backupHospitalData,
  restoreHospitalData,
  downloadHospitalBackup,
  getAiModels,
  rollbackAiModel,
  createAnnouncement,
  getAnnouncements,
  repairHospitalDrive,
  checkAuditIntegrity,
  runEmrMigration,
  getStorageReconcileDashboard,
  triggerStorageReconcile,
} from "./admin.controller.js";
import { protect, checkRole, denyPlatformAdmin } from "../../middlewares/auth.middleware.js";
import { requireSystemAdmin, requireHospitalAdmin } from "../../middlewares/role.middleware.js";
import { streamHospitalLicense } from "./hospital.controller.js";

const router = Router();

// Endpoint xem/tải GPKD có xác thực (?lt= JWT ngắn hạn hoặc Bearer token System Admin)
router.get(
  "/hospitals/:id/license",
  (req, res, next) => (req.query?.lt ? next() : protect(req, res, () => requireSystemAdmin(req, res, next))),
  streamHospitalLicense
);

router.use(protect);

// ─── Existing routes (backward compat) ───────────────────────────────────────
router.get("/users", requireSystemAdmin, fetchUsers);
router.post("/users/lock", requireSystemAdmin, lockUser);
router.get("/datasets", requireSystemAdmin, fetchDatasets);
router.post("/datasets", requireSystemAdmin, addDataset);
// UC-HADM-13 — hospital_admin được xem audit log (controller tự scope theo hospitalId của bệnh viện);
// system_admin/admin giữ hành vi cũ (lọc ?hospitalId= tùy chọn)
router.get("/audit-logs", checkRole(["admin", "system_admin", "hospital_admin"]), fetchAuditLogs);

// ─── New routes (task 4.1) ────────────────────────────────────────────────────
router.get("/users/:id", requireSystemAdmin, fetchUserById);
router.put("/users/:id/lock", requireSystemAdmin, lockUserById);
router.put("/users/:id/unlock", requireSystemAdmin, unlockUserById);
router.delete("/users/:id", requireSystemAdmin, deleteUser);
router.put("/users/:id/verify", requireSystemAdmin, verifyAdminUser);
router.get("/stats", requireSystemAdmin, fetchStats);
router.put("/datasets/:id/price", requireSystemAdmin, updateDatasetPrice);
router.post("/anonymize", requireSystemAdmin, anonymizeData);
router.post("/users", requireSystemAdmin, createUser);
router.get("/hospitals", requireSystemAdmin, fetchHospitals);
router.get("/hospitals/:id", requireSystemAdmin, getHospitalById);
router.post("/hospitals/:id/setup-drive", requireSystemAdmin, repairHospitalDrive);

// ─── AI & Chatbot Management routes ──────────────────────────────────────────
router.get("/ai-feedback", requireSystemAdmin, getAiFeedback);
router.post("/ai-retrain", requireSystemAdmin, retrainAiModel);
router.get("/ai-retrain-status", requireSystemAdmin, getAiRetrainStatus);
router.post("/ai-retrain-deploy", requireSystemAdmin, deployAiRetrainedModel);
router.post("/ai-retrain-rollback", requireSystemAdmin, rollbackAiRetrainedModel);
router.get("/chatbot-config", requireSystemAdmin, getChatbotConfig);
router.post("/chatbot-config", requireSystemAdmin, saveChatbotConfig);
router.get("/ai-training-stats", requireSystemAdmin, getAiTrainingStats);

// ─── Hospital Operations Dashboard ───────────────────────────────────────────
router.get("/dashboard", denyPlatformAdmin, checkRole(["hospital_admin", "doctor", "technician", "nurse"]), getDashboardStats);
router.put("/hospital-pricing", requireHospitalAdmin, updateHospitalPricing);
router.get("/hospital-policies", requireHospitalAdmin, getHospitalPolicies);
router.put("/hospital-policies", requireHospitalAdmin, updateHospitalPolicies);
router.put("/staff/:id/imaging-sign-permission", requireHospitalAdmin, updateStaffImagingSignPermission);

// ─── Custom monthly reports (Revenue and Drug reports) ──────────────────────
router.post("/reports/revenue", denyPlatformAdmin, checkRole(["hospital_admin", "doctor"]), createRevenueReport);
router.get("/reports/revenue-export", denyPlatformAdmin, checkRole(["hospital_admin", "doctor"]), exportRevenueCSV);
router.get("/reports/revenue", denyPlatformAdmin, checkRole(["hospital_admin", "doctor"]), getRevenueReports);
router.get("/reports/revenue/:id", denyPlatformAdmin, checkRole(["hospital_admin", "doctor"]), getRevenueReportById);
router.post("/reports/drugs", denyPlatformAdmin, checkRole(["hospital_admin", "doctor"]), createDrugReport);
router.get("/reports/drugs", denyPlatformAdmin, checkRole(["hospital_admin", "doctor"]), getDrugReports);
router.get("/reports/drugs/:id", denyPlatformAdmin, checkRole(["hospital_admin", "doctor"]), getDrugReportById);

// ─── System Operations Routes (Single-Hospital IT Ops — system_admin only) ──
router.get("/monitoring/sla", requireSystemAdmin, getSlaStatus);
router.post("/backup", requireSystemAdmin, backupHospitalData);
router.get("/backup/download/:fileName", requireSystemAdmin, downloadHospitalBackup);
router.post("/restore", requireSystemAdmin, restoreHospitalData);
router.post("/hospitals/:id/backup", requireSystemAdmin, backupHospitalData);
router.get("/hospitals/:id/backup/download/:fileName", requireSystemAdmin, downloadHospitalBackup);
router.post("/hospitals/:id/restore", requireSystemAdmin, restoreHospitalData);
router.get("/ai-models", requireSystemAdmin, getAiModels);
router.post("/ai-models/rollback", requireSystemAdmin, rollbackAiModel);
router.post("/announcements", requireSystemAdmin, createAnnouncement);
router.get("/announcements", getAnnouncements);

// ─── Compliance & Audit Trail Verification (TT 13/2025 & HIPAA §164.312 — IT Ops only) ──
router.get("/compliance/audit-integrity", requireSystemAdmin, checkAuditIntegrity);
router.post("/compliance/migrate-emr", requireSystemAdmin, runEmrMigration);

// ─── Hybrid PACS Storage Reconciliation & Active Self-Healing (Local ↔ Drive ↔ DB — IT Ops only) ──
router.get("/storage/reconcile/status", requireSystemAdmin, getStorageReconcileDashboard);
router.post("/storage/reconcile", requireSystemAdmin, triggerStorageReconcile);

export default router;
