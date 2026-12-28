import mongoose from "mongoose";
import { Task } from "../models/task.model.js";
import { Visit } from "../models/visit.model.js";
import { User } from "../models/user.model.js";
import { Hospital } from "../models/hospital.model.js";
import { createNotificationInternal } from "./notification.controller.js";
import { successResponse, errorResponse } from "../utils/response.util.js";
import { getDayRangeVN } from "../utils/date.util.js";
import { canUpdateTask, taskUpdateDenial, taskDenialMessage } from "../utils/taskPermission.util.js";

// ─── Định nghĩa 8 bước quy trình chuẩn theo spec I.2 ────────────────────────
const WORKFLOW_STEPS = [
  { stepNumber: 1, title: "Tiếp nhận bệnh nhân", roleRequired: "receptionist", defaultHours: 1 },
  { stepNumber: 2, title: "Khám lâm sàng ban đầu", roleRequired: "doctor", defaultHours: 2 },
  { stepNumber: 3, title: "Chỉ định MRI", roleRequired: "doctor", defaultHours: 1 },
  { stepNumber: 4, title: "Chụp MRI", roleRequired: "technician", defaultHours: 2 },
  { stepNumber: 5, title: "Xử lý AI", roleRequired: "auto", defaultHours: 0.1 },
  { stepNumber: 6, title: "Đọc & phân tích kết quả", roleRequired: "doctor", defaultHours: 4 },
  { stepNumber: 7, title: "Ký duyệt báo cáo", roleRequired: "doctor", defaultHours: 2 },
  { stepNumber: 8, title: "Thanh toán & đóng ca", roleRequired: "receptionist", defaultHours: 1 },
];

// ─── I.2 — Tự động tạo 8 task khi visit được tạo ─────────────────────────────
export const createTasksForVisit = async (visitId, hospitalId) => {
  try {
    const [visit, hospital] = await Promise.all([
      Visit.findById(visitId).select("patientId").lean(),
      Hospital.findById(hospitalId).select("aiThresholds").lean(),
    ]);
    if (!visit) return null;

    const taskDeadlines = hospital?.aiThresholds?.taskDeadlines || {};

    const now = new Date();
    let currentDeadline = new Date(now);

    const tasksToInsert = WORKFLOW_STEPS.map((step) => {
      let hours = step.defaultHours;
      if (step.stepNumber === 6 && taskDeadlines.readFilmHours) hours = taskDeadlines.readFilmHours;
      if (step.stepNumber === 7 && taskDeadlines.signReportHours) hours = taskDeadlines.signReportHours;

      currentDeadline = new Date(currentDeadline.getTime() + hours * 60 * 60 * 1000);

      return {
        hospitalId,
        visitId,
        patientId: visit.patientId,
        stepNumber: step.stepNumber,
        title: step.title,
        roleRequired: step.roleRequired,
        // Bước 1 tự động in_progress, các bước sau pending
        status: step.stepNumber === 1 ? 'in_progress' : 'pending',
        deadlineAt: currentDeadline,
        startedAt: step.stepNumber === 1 ? now : null,
      };
    });

    const createdTasks = await Task.insertMany(tasksToInsert);
    return createdTasks;
  } catch (err) {
    console.error("Lỗi createTasksForVisit:", err.message);
    return null;
  }
};

/**
 * Tự động đồng bộ tiến độ Kanban 8 bước quy trình theo sự kiện lâm sàng thực tế (idempotent, non-blocking).
 * - Chỉ cập nhật task còn mở (`pending` | `in_progress`), KHÔNG ghi đè bước đã `completed` để bảo toàn mốc SLA.
 * - `completeSteps`: danh sách bước (1..8) hoàn tất ở mốc hiện tại.
 * - `skipSteps`: danh sách bước không áp dụng (vd. không chụp MRI hoặc bỏ qua AI).
 * - `activeStep`: bước kế tiếp chuyển sang `in_progress` (kèm `startedAt` nếu chưa có).
 */
export const syncWorkflowTasks = async ({
  visitId,
  hospitalId,
  completeSteps = [],
  skipSteps = [],
  activeStep = null,
  actorId = null,
  session = null,
} = {}) => {
  if (!visitId || !hospitalId) return null;
  try {
    const now = new Date();
    const baseFilter = { hospitalId, visitId };
    const opts = session ? { session } : {};

    const toComplete = [...new Set(completeSteps.map(Number).filter((n) => n >= 1 && n <= 8))];
    const toSkip = [...new Set(skipSteps.map(Number).filter((n) => n >= 1 && n <= 8 && !toComplete.includes(n)))];

    if (toComplete.length > 0) {
      const completeUpdate = {
        $set: {
          status: "completed",
          completedAt: now,
          ...(actorId && mongoose.Types.ObjectId.isValid(String(actorId)) ? { completedByUserId: actorId } : {}),
        },
      };
      // Bảo đảm startedAt không null để báo cáo SLA tính được thời gian thực hiện
      await Task.updateMany(
        { ...baseFilter, stepNumber: { $in: toComplete }, status: { $in: ["pending", "in_progress"] }, startedAt: null },
        { $set: { startedAt: now } },
        opts
      );
      await Task.updateMany(
        { ...baseFilter, stepNumber: { $in: toComplete }, status: { $in: ["pending", "in_progress"] } },
        completeUpdate,
        opts
      );
    }

    if (toSkip.length > 0) {
      await Task.updateMany(
        { ...baseFilter, stepNumber: { $in: toSkip }, status: { $in: ["pending", "in_progress"] } },
        { $set: { status: "skipped" } },
        opts
      );
    }

    const nextStep = Number(activeStep);
    if (nextStep >= 1 && nextStep <= 8) {
      await Task.updateOne(
        { ...baseFilter, stepNumber: nextStep, status: "pending" },
        { $set: { status: "in_progress", startedAt: now } },
        opts
      );
    }
    return true;
  } catch (err) {
    console.warn("⚠️ Không thể tự động đồng bộ Task quy trình:", err.message);
    return false;
  }
};

// ─── I.1 — Kanban Board theo vai trò ──────────────────────────────────────────
// @route GET /api/v1/tasks/kanban
// @access Private
export const getKanbanBoard = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) return errorResponse(res, "Bạn chưa được gán vào bệnh viện nào.", 403);

    const { role, userId, date } = req.query;

    const filter = { hospitalId };

    // Bác sĩ/KTV/Lễ tân chỉ xem task thuộc vai trò mình (hoặc gán trực tiếp)
    // ?role= chỉ là bộ lọc cho nhóm quản lý; người khác không được tự nâng phạm vi xem bằng tham số này.
    const LEAD_ROLES = ["admin", "system_admin", "hospital_admin", "department_head"];
    const userRole = LEAD_ROLES.includes(req.user.role) && typeof role === "string" && role ? role : req.user.role;
    if (!LEAD_ROLES.includes(userRole)) {
      const roleAliases = userRole === "radiologist"
        ? ["radiologist", "doctor"]
        : userRole === "lab_technician"
          ? ["lab_technician", "technician"]
          : [userRole];
      filter.$or = [
        { roleRequired: { $in: roleAliases } },
        { assignedToUserId: req.user.id }
      ];
    } else if (userId) {
      filter.assignedToUserId = userId;
    }

    if (date) {
      if (typeof date !== "string" || Number.isNaN(new Date(date).getTime())) {
        return errorResponse(res, "Ngày không hợp lệ.", 400);
      }
      const { startOfDay: searchDate, endOfDay } = getDayRangeVN(date);
      filter.createdAt = { $gte: searchDate, $lte: endOfDay };
    }

    const tasks = await Task.find(filter)
      .populate("visitId", "patientId status priority reason")
      .populate("patientId", "profile.name profile.fullName email")
      .populate("assignedToUserId", "profile.name profile.fullName")
      .sort({ deadlineAt: 1, stepNumber: 1 });

    // Group theo 3 cột Kanban: pending / in_progress / completed
    const kanban = {
      pending: tasks.filter(t => t.status === 'pending'),
      in_progress: tasks.filter(t => t.status === 'in_progress'),
      completed: tasks.filter(t => t.status === 'completed'),
    };

    return successResponse(res, kanban, "Lấy mảng Kanban board thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── I.2 — Cập nhật trạng thái task & kích hoạt task kế tiếp ───────────────
// @route PUT /api/v1/tasks/:id/status
// @access Private

// [P2-6] Quy tắc quyền nằm ở utils/taskPermission.util.js (FE dùng bản sao để chỉ hiện nút cho người được phép).
// Trước đây mọi nhân viên cùng viện đều tick hoàn tất được bước của người khác (lễ tân "ký duyệt báo cáo" thay bác sĩ).
export { canUpdateTask };

export const updateTaskStatus = async (req, res) => {
  try {
    if (!req.params.id || !/^[a-f\d]{24}$/i.test(String(req.params.id))) {
      return errorResponse(res, "ID task không hợp lệ.", 400);
    }
    const task = await Task.findOne({
      _id: req.params.id,
      hospitalId: req.user.hospitalId
    });
    if (!task) return errorResponse(res, "Không tìm thấy task.", 404);

    const { status, notes } = req.body;
    if (!['pending', 'in_progress', 'completed', 'cancelled', 'skipped'].includes(status)) {
      return errorResponse(res, "Trạng thái task không hợp lệ.", 400);
    }
    const oldStatus = task.status;

    const denial = taskUpdateDenial(task, req.user);
    if (denial) return errorResponse(res, taskDenialMessage(task, denial), 403);

    task.status = status;
    if (notes) task.notes = notes;

    if (status === 'in_progress' && !task.startedAt) {
      task.startedAt = new Date();
      task.assignedToUserId = req.user.id;
    }

    if (status === 'completed') {
      task.completedAt = new Date();
      task.completedByUserId = req.user.id;
    }

    if (status === 'completed' || status === 'skipped') {
      // Kích hoạt task kế tiếp (stepNumber + 1)
      const nextTask = await Task.findOne({
        visitId: task.visitId,
        stepNumber: task.stepNumber + 1,
        status: 'pending'
      });
      if (nextTask) {
        nextTask.status = 'in_progress';
        nextTask.startedAt = new Date();
        await nextTask.save();

        // Gửi notification cho vai trò tiếp theo
        try {
          await notifyNextRole(nextTask, req.user.hospitalId);
        } catch (notifErr) {
          console.warn("⚠️ Không thể gửi thông báo task kế tiếp:", notifErr.message);
        }
      }
    }

    await task.save();

    // [P2-6] Lưu vết ai đổi trạng thái bước nào — phục vụ đối soát trách nhiệm
    try {
      const { recordAuditLog } = await import("../services/auditLog.service.js");
      await recordAuditLog({
        action: "TASK_STATUS_CHANGED",
        entity: "Task",
        entityId: task._id.toString(),
        performedBy: (req.user.id || req.user._id || "system").toString(),
        hospitalId: task.hospitalId,
        details: `Người dùng ${req.user.profile?.name || req.user.email || req.user.id} (${req.user.role}) chuyển task bước ${task.stepNumber} "${task.title}" sang ${status}.`,
        payload: { from: oldStatus, to: status, notes: notes || "" },
      });
    } catch (auditErr) {
      console.warn("Không ghi được audit log task:", auditErr.message);
    }

    return successResponse(res, { task }, "Cập nhật trạng thái task thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── I.3 — Cron Job kiểm tra task quá hạn (Deadline Alert) ────────────────────
// @route POST /api/v1/tasks/check-deadlines
// @access Private (Admin)
export const checkTaskDeadlines = async (req, res) => {
  try {
    const now = new Date();
    // Tìm các task chưa completed nhưng đã qua deadline
    const overdueTasks = await Task.find({
      hospitalId: req.user.hospitalId,
      status: { $in: ['pending', 'in_progress'] },
      deadlineAt: { $lt: now },
      isOverdue: false,
    }).populate("visitId", "patientId status priority");

    const updated = [];
    for (const task of overdueTasks) {
      task.isOverdue = true;
      task.overdueAlertSentAt = now;
      await task.save();
      updated.push(task);

      // Gửi cảnh báo nhắc nhở (I.3)
      if (task.assignedToUserId) {
        await createNotificationInternal({
          hospitalId: task.hospitalId,
          recipientId: task.assignedToUserId,
          senderId: req.user.id,
          type: "deadline_warning",
          title: "⏰ CẢNH BÁO QUÁ HẠN TASK",
          message: `Task "${task.title}" (Bước ${task.stepNumber}) đã quá hạn xử lý. Vui lòng hoàn thành ngay.`,
          relatedId: task._id,
        });
      } else {
        await notifyNextRole(task, task.hospitalId);
      }
    }

    return successResponse(res, { overdueCount: updated.length, updated }, `Đã kiểm tra và gắn cờ ${updated.length} task quá hạn.`);
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── I.4 — Dashboard tổng quan ca trực (Shift Overview) ──────────────────────
// @route GET /api/v1/tasks/shift-overview
// @access Private (Doctor, Admin, Receptionist)
export const getShiftOverviewDashboard = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) return errorResponse(res, "Bạn chưa được gán vào bệnh viện nào.", 403);

    const { startOfDay: todayStart, endOfDay: todayEnd } = getDayRangeVN();

    // Thống kê Visit trong ngày
    const totalVisitsToday = await Visit.countDocuments({
      hospitalId,
      createdAt: { $gte: todayStart, $lte: todayEnd }
    });

    const activeVisits = await Visit.countDocuments({
      hospitalId,
      status: { $nin: ['hoàn tất', 'đã đóng'] }
    });

    const emergencyVisits = await Visit.countDocuments({
      hospitalId,
      priority: 'khẩn cấp',
      status: { $nin: ['hoàn tất', 'đã đóng'] }
    });

    // Thống kê Task quá hạn
    const overdueTasksCount = await Task.countDocuments({
      hospitalId,
      status: { $in: ['pending', 'in_progress'] },
      deadlineAt: { $lt: new Date() }
    });

    // Thống kê phân bổ theo vai trò — [FIX BUG-TENANT-001]: Ép kiểu ObjectId cho aggregate($match)
    const matchHospitalId = mongoose.Types.ObjectId.isValid(hospitalId)
      ? new mongoose.Types.ObjectId(String(hospitalId))
      : hospitalId;
    const pendingByRole = await Task.aggregate([
      { $match: { hospitalId: matchHospitalId, status: { $in: ['pending', 'in_progress'] } } },
      { $group: { _id: "$roleRequired", count: { $sum: 1 } } }
    ]);

    return successResponse(res, {
      totalVisitsToday,
      activeVisits,
      emergencyVisits,
      overdueTasksCount,
      pendingByRole: pendingByRole.reduce((acc, curr) => {
        acc[curr._id] = curr.count;
        return acc;
      }, {}),
      updatedAt: new Date(),
    }, "Lấy dashboard tổng quan ca trực thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── Internal — Gửi thông báo cho role tiếp theo ─────────────────────────────
async function notifyNextRole(task, hospitalId) {
  const { User } = await import("../models/user.model.js");
  const users = await User.find({
    hospitalId,
    role: task.roleRequired === 'auto' ? 'doctor' : task.roleRequired,
    isLocked: false
  }, "_id");

  const notifs = users.map(u =>
    createNotificationInternal({
      hospitalId,
      recipientId: u._id,
      senderId: u._id,
      type: "task_new",
      title: `📌 Task mới: ${task.title}`,
      message: `Đã đến bước ${task.stepNumber}: ${task.title}. Vui lòng xử lý.`,
      relatedId: task._id,
    }).catch(err => console.warn("Lỗi gửi notif task:", err.message))
  );

  await Promise.allSettled(notifs);
}
