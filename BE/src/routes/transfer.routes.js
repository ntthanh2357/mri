import { Router } from "express";
import { protect, checkRole, denyPlatformAdmin } from "../middlewares/auth.middleware.js";
import { FEATURES } from "../config/features.config.js";
import {
  checkSurgeryCapacity,
  createTransferRequest,
  sendTransferEmail,
  getTransfers,
  getTransferById,
  deleteTransfer,
} from "../controllers/transfer.controller.js";

const router = Router();
const outOfScope = (name) => (req, res, next) => (FEATURES.ENABLE_OUT_OF_SCOPE
  ? next()
  : res.status(404).json({ success: false, message: `Chức năng ${name} nằm ngoài phạm vi phiên bản hiện tại.` }));

// Toàn bộ API chuyển tuyến ngoại viện yêu cầu xác thực JWT; tài khoản CNTT (system_admin) không truy cập dữ liệu lâm sàng
router.use(protect);
router.use(denyPlatformAdmin);

// Danh sách & chi tiết phiếu chuyển tuyến ngoại viện
router.get("/", checkRole(["doctor", "department_head", "radiologist", "nurse", "hospital_admin", "receptionist"]), getTransfers);
router.get("/:id", checkRole(["doctor", "department_head", "radiologist", "nurse", "hospital_admin", "receptionist"]), getTransferById);

// Bác sĩ / Trưởng khoa / Quản trị bệnh viện tạo phiếu chuyển tuyến ngoại viện (UC-DOC-10)
router.post("/", checkRole(["doctor", "department_head", "hospital_admin"]), createTransferRequest);

// Lễ tân / Bác sĩ / Trưởng khoa / Quản trị bệnh viện gửi gói hồ sơ chuyển tuyến qua email
router.post("/:id/send-email", checkRole(["receptionist", "doctor", "department_head", "hospital_admin"]), sendTransferEmail);

// Hủy phiếu chuyển tuyến
router.delete("/:id", checkRole(["doctor", "department_head", "hospital_admin", "receptionist"]), deleteTransfer);

// Kiểm tra năng lực phẫu thuật (chỉ bật khi ENABLE_OUT_OF_SCOPE=true)
router.post("/check-capacity", outOfScope("Quản lý giường bệnh"), checkRole(["doctor", "department_head", "nurse", "hospital_admin", "receptionist"]), checkSurgeryCapacity);

export default router;
