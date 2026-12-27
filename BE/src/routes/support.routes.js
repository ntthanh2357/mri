import { Router } from "express";
import {
  createTicket,
  getMyTickets,
  getAllTickets,
  updateTicketStatus,
  getSystemMetrics,
} from "../controllers/support.controller.js";
import { protect, checkRole } from "../middlewares/auth.middleware.js";
import { requireSystemAdmin } from "../middlewares/role.middleware.js";

const router = Router();

// Tất cả route yêu cầu đăng nhập
router.use(protect);

// ─── Ticket Routes ────────────────────────────────────────────────────────────
// Người dùng gửi và xem ticket của mình
router.post("/tickets", createTicket);
router.get("/tickets", getMyTickets);

// Admin xem tất cả tickets và cập nhật trạng thái
router.get("/tickets/all", requireSystemAdmin, getAllTickets);
router.put("/tickets/:id/status", requireSystemAdmin, updateTicketStatus);

// ─── System Metrics ───────────────────────────────────────────────────────────
// Metrics hệ thống (chỉ kỹ thuật CNTT — tuân thủ Separation of Duties)
router.get("/system-metrics", requireSystemAdmin, getSystemMetrics);

export default router;
