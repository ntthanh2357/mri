import { SupportTicket } from "../models/supportTicket.model.js";
import { User } from "../models/user.model.js";
import { AuditLog } from "../models/auditLog.model.js";

import { inputErrorStatus } from "../utils/inputError.util.js";
// ─── 1. Tạo ticket hỗ trợ ───────────────────────────────────────────────────
export const createTicket = async (req, res) => {
  try {
    const { topic, message, priority } = req.body;

    if (!topic || !message || typeof topic !== "string" || typeof message !== "string") {
      return res.status(400).json({
        success: false,
        message: "Vui lòng cung cấp chủ đề và nội dung mô tả vấn đề.",
      });
    }

    const ticket = await SupportTicket.create({
      userId: req.user.id,
      hospitalId: req.user.hospitalId || null,
      topic: topic.trim(),
      message: message.trim(),
      priority: priority || "medium",
      status: "open",
    });

    await ticket.populate("userId", "profile.name email role");

    return res.status(201).json({
      success: true,
      message: "Yêu cầu hỗ trợ đã được ghi nhận! Đội kỹ thuật sẽ liên hệ lại trong tối đa 2 giờ.",
      ticket,
    });
  } catch (error) {
    console.error("createTicket error:", error);
    return res.status(inputErrorStatus(res, error)).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── 2. Lấy danh sách ticket của user hiện tại ──────────────────────────────
export const getMyTickets = async (req, res) => {
  try {
    const tickets = await SupportTicket.find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    return res.status(200).json({ success: true, tickets });
  } catch (error) {
    console.error("getMyTickets error:", error);
    return res.status(inputErrorStatus(res, error)).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── 3. Lấy tất cả ticket (Admin) ───────────────────────────────────────────
export const getAllTickets = async (req, res) => {
  try {
    const { status, hospitalId } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (hospitalId) filter.hospitalId = hospitalId;

    const tickets = await SupportTicket.find(filter)
      .populate("userId", "profile.name email role")
      .populate("hospitalId", "name code")
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    return res.status(200).json({ success: true, tickets });
  } catch (error) {
    console.error("getAllTickets error:", error);
    return res.status(inputErrorStatus(res, error)).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── 4. Cập nhật trạng thái ticket (Admin) ──────────────────────────────────
export const updateTicketStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, note } = req.body;

    if (!id || !/^[a-f\d]{24}$/i.test(String(id))) {
      return res.status(400).json({ success: false, message: "ID ticket không hợp lệ." });
    }

    if (!["open", "in_progress", "resolved", "closed"].includes(status)) {
      return res.status(400).json({ success: false, message: "Trạng thái không hợp lệ." });
    }

    const updateData = { status };
    if (note !== undefined) updateData.note = String(note);
    if (status === "resolved") {
      updateData.resolvedAt = new Date();
      updateData.resolvedBy = req.user.id;
    }

    const ticket = await SupportTicket.findByIdAndUpdate(id, updateData, { new: true }).lean();
    if (!ticket) {
      return res.status(404).json({ success: false, message: "Không tìm thấy ticket." });
    }

    return res.status(200).json({ success: true, ticket });
  } catch (error) {
    console.error("updateTicketStatus error:", error);
    return res.status(inputErrorStatus(res, error)).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── 5. Metrics hệ thống thực từ DB ─────────────────────────────────────────
// Trả về số liệu thực từ MongoDB, không cần server giám sát phần cứng
export const getSystemMetrics = async (req, res) => {
  try {
    // [BUG-SA-06 FIX]: system_admin hoặc admin tổng không bị ép theo hospitalId null
    const isSystemAdmin = req.user.role === 'system_admin' || (req.user.role === 'admin' && !req.user.hospitalId);
    if (!isSystemAdmin && !req.user.hospitalId) {
      return res.status(403).json({ success: false, message: "Tài khoản chưa được gán vào bệnh viện nào." });
    }
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    // Separation of Duties: system_admin chỉ nhận chỉ số vận hành CNTT, không đọc trực tiếp dữ liệu lâm sàng
    const [activeAccountsCount, openTicketsCount, auditLogsTodayCount] = await Promise.all([
      User.countDocuments({ isLocked: false, isDeleted: { $ne: true } }),
      SupportTicket.countDocuments({ status: "open" }),
      AuditLog.countDocuments({ createdAt: { $gte: today } }).catch(() => 0),
    ]);

    const mem = process.memoryUsage();
    return res.status(200).json({
      success: true,
      metrics: {
        activeStaff: activeAccountsCount,
        openSupportTickets: openTicketsCount,
        auditLogsToday: auditLogsTodayCount,
        uptimeSeconds: Math.round(process.uptime()),
        memoryUsageMb: Math.round(mem.rss / (1024 * 1024)),
        lastUpdated: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("getSystemMetrics error:", error);
    return res.status(inputErrorStatus(res, error)).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};
