import { Router } from "express";
import { protect, checkRole, denyPlatformAdmin } from "../middlewares/auth.middleware.js";
import { requireSystemAdmin } from "../middlewares/role.middleware.js";
import {
  createPatientFolderStructure,
  runDailyWeeklyBackup,
  checkDriveCapacity,
  cleanupOrphanFiles
} from "../controllers/driveStorage.controller.js";

const router = Router();
router.use(protect);

// SoD: thư mục bệnh nhân thuộc luồng lâm sàng/bệnh viện; tác vụ sao lưu/dung lượng/dọn rác Drive thuộc Quản trị Hệ thống (IT)
router.post("/patient-folders", denyPlatformAdmin, checkRole(["hospital_admin", "doctor", "technician"]), createPatientFolderStructure);
router.post("/run-backup", requireSystemAdmin, runDailyWeeklyBackup);
router.get("/capacity-check", requireSystemAdmin, checkDriveCapacity);
router.post("/cleanup-orphans", requireSystemAdmin, cleanupOrphanFiles);

export default router;
