import { Router } from "express";
import { protect, checkRole, denyPlatformAdmin } from "../../middlewares/auth.middleware.js";
import {
  getRooms,
  createRoom,
  updateRoom,
  deleteRoom,
  autoScheduleSlot,
  getWeeklySchedule,
  handleEmergencyOverride,
  confirmReschedule,
  releaseRoom,
  getSlotsByVisit
} from "./mriRoom.controller.js";

const router = Router();
router.use(protect);

// [SECURITY FIX BUG-MRI-001]: Bắt buộc kiểm tra vai trò trên toàn bộ các route phòng chụp MRI
// Hardware room CRUD giữ system_admin/admin theo MRI-ROOM-RBAC; mọi route gắn lịch/lượt khám bệnh nhân chặn tài khoản nền tảng.
const MRI_VIEW_ROLES = ["technician", "radiologist", "doctor", "department_head", "nurse", "receptionist", "hospital_admin"];
const MRI_OPS_ROLES = ["technician", "radiologist", "doctor", "department_head", "nurse", "hospital_admin"];
const MRI_STRICT_OPS_ROLES = ["technician", "radiologist", "doctor", "department_head", "hospital_admin"];

router.get("/", checkRole([...MRI_VIEW_ROLES, "admin", "system_admin"]), getRooms);
router.post("/", checkRole(["admin", "system_admin", "hospital_admin"]), createRoom);
router.put("/:id", checkRole(["admin", "system_admin", "hospital_admin", "technician"]), updateRoom);
router.delete("/:id", checkRole(["admin", "system_admin", "hospital_admin"]), deleteRoom);

router.post("/schedule/auto", denyPlatformAdmin, checkRole(MRI_OPS_ROLES), autoScheduleSlot);
router.get("/schedule/weekly", denyPlatformAdmin, checkRole(MRI_VIEW_ROLES), getWeeklySchedule);
router.post("/schedule/emergency-override", denyPlatformAdmin, checkRole([...MRI_STRICT_OPS_ROLES, "receptionist"]), handleEmergencyOverride);
router.post("/schedule/confirm-reschedule", denyPlatformAdmin, checkRole([...MRI_OPS_ROLES, "receptionist"]), confirmReschedule);
router.put("/slots/:slotId/release", denyPlatformAdmin, checkRole(MRI_STRICT_OPS_ROLES), releaseRoom);
router.get("/visit/:visitId/slots", denyPlatformAdmin, checkRole(MRI_VIEW_ROLES), getSlotsByVisit);

export default router;
