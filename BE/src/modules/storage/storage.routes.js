import { Router } from "express";
import os from "os";
import path from "path";
import multer from "multer";
import { protect, checkRole, denyPlatformAdmin } from "../../middlewares/auth.middleware.js";
import { allowSignedStorageFile } from "../../middlewares/uploadSignature.middleware.js";
import {
  streamStoredFile,
  getStoredFileMetadata,
  initChunkedUpload,
  uploadChunkPart,
  completeChunkedUpload,
  getStorageAndAiQueueStatus,
} from "./storage.controller.js";

const router = Router();
const chunkUploadMiddleware = multer({
  dest: path.join(os.tmpdir(), "neuroscan_chunks"),
  limits: { fileSize: 16 * 1024 * 1024 },
}).single("file");

// Toàn bộ route yêu cầu xác thực JWT
// Thẻ <Image> không gửi được Bearer token nên route xem tệp nhận thêm link có chữ ký
router.get("/files/:fileId", allowSignedStorageFile(protect), streamStoredFile);

router.use(protect);

// Quan sát trạng thái Hàng đợi Đồng bộ Drive & Hàng đợi AI (chỉ nhân sự kỹ thuật / quản trị, chặn bệnh nhân)
router.get(
  "/queue-status",
  checkRole(["technician", "doctor", "radiologist", "department_head", "hospital_admin", "admin", "system_admin"]),
  getStorageAndAiQueueStatus
);

// API Băm nhỏ tệp tin PACS/DICOM (Native Chunked Upload - Zero-RAM-Spike; chặn system_admin/admin)
router.post(
  "/chunked/init",
  denyPlatformAdmin,
  checkRole(["technician", "doctor", "radiologist", "department_head", "hospital_admin"]),
  initChunkedUpload
);
router.post(
  "/chunked/part",
  denyPlatformAdmin,
  checkRole(["technician", "doctor", "radiologist", "department_head", "hospital_admin"]),
  chunkUploadMiddleware,
  uploadChunkPart
);
router.post(
  "/chunked/complete",
  denyPlatformAdmin,
  checkRole(["technician", "doctor", "radiologist", "department_head", "hospital_admin"]),
  completeChunkedUpload
);

// Stream và lấy Metadata tệp y tế
router.get("/files/:fileId/metadata", getStoredFileMetadata);

export default router;
