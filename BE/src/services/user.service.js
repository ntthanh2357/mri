import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { AuditLog } from "../models/auditLog.model.js";
import { recordAuditLog } from "./auditLog.service.js";
import { Dataset } from "../models/dataset.model.js";
import { Visit } from "../models/visit.model.js";
import { authCache } from "../utils/authCache.util.js";
import { isRoleInScope } from "../config/roleScope.js";

export const getAllUsers = async () => {
  // [P2-4] Tài khoản đã xóa mềm không còn xuất hiện trong danh sách quản trị
  return User.find({ isDeleted: { $ne: true } }, "-passwordHash").lean();
};

// Higher rank can lock/unlock strictly lower-rank roles only — never a peer or higher.
// admin > hospital_admin > (doctor/nurse/technician/pharmacist/receptionist/patient). Blocks admin-vs-admin,
// hospital_admin-vs-hospital_admin, and hospital_admin-vs-admin, including self-lock.
// [FIX 0022] bổ sung system_admin (ngang admin) + pharmacist/receptionist (rank staff)
// — trước đây 2 role này rơi về rank 0 do thiếu trong map.
const ROLE_RANK = {
  admin: 3,
  system_admin: 3,
  hospital_admin: 2,
  department_head: 1.5,
  doctor: 1,
  radiologist: 1,
  nurse: 1,
  technician: 1,
  lab_technician: 1,
  pharmacist: 1,
  receptionist: 1,
  cleaner: 1,
  patient: 0.5,
};

export const canModerateRole = (actorRole, targetRole) => {
  const actorRank = ROLE_RANK[actorRole] ?? 0;
  const targetRank = ROLE_RANK[targetRole] ?? 0;
  return actorRank > targetRank;
};

export const toggleUserLock = async (userId, isLocked, adminId, actorRole) => {
  const target = await User.findById(userId).select("role email hospitalId isDeleted").lean();
  if (!target) {
    throw new Error("User not found");
  }
  if (target.isDeleted) {
    throw new Error("Tài khoản đã bị xóa, không thể khóa/mở khóa.");
  }
  if (!canModerateRole(actorRole, target.role)) {
    throw new Error("Bạn không có quyền khóa/mở khóa tài khoản này.");
  }

  const user = await User.findByIdAndUpdate(
    userId,
    { isLocked, $inc: { tokenVersion: 1 } },
    { new: true }
  ).select("-passwordHash");

  if (user) {
    authCache.invalidateUser(userId);
    await recordAuditLog({
      action: isLocked ? "lock-user" : "unlock-user",
      entity: "User",
      entityId: userId,
      performedBy: adminId,
      hospitalId: user.hospitalId || null,
      details: `User ${user.email} ${isLocked ? "bị khóa" : "đã mở khóa"} bởi admin`,
    });
  }

  return user;
};

export const lockUserById = async (id, adminId, actorRole) => {
  const user = await User.findById(id).select("isLocked role email hospitalId").lean();

  if (!user) {
    throw new Error("User not found");
  }

  if (!canModerateRole(actorRole, user.role)) {
    throw new Error("Bạn không có quyền khóa tài khoản này.");
  }

  if (user.isLocked) {
    return User.findById(id)
      .select("-passwordHash -otpCode -otpExpires -tokenVersion")
      .lean();
  }

  const updatedUser = await User.findByIdAndUpdate(
    id,
    { isLocked: true, $inc: { tokenVersion: 1 } },
    { new: true }
  )
    .select("-passwordHash -otpCode -otpExpires -tokenVersion")
    .lean();

  authCache.invalidateUser(id);

  await recordAuditLog({
    action: "lock-user",
    entity: "User",
    entityId: id,
    performedBy: adminId,
    hospitalId: user.hospitalId || null,
    details: `User ${user.email} locked by admin`,
  });

  return updatedUser;
};

export const verifyAdminById = async (id, verified, adminId) => {
  const existing = await User.findById(id).select("role email isVerified hospitalId").lean();

  if (!existing || !["admin", "hospital_admin", "doctor"].includes(existing.role)) {
    throw new Error("Admin not found");
  }

  const updated = await User.findByIdAndUpdate(
    id,
    { isVerified: verified },
    { new: true }
  )
    .select("-passwordHash -otpCode -otpExpires -tokenVersion")
    .lean();

  await recordAuditLog({
    action: verified ? "verify-admin" : "unverify-admin",
    entity: "User",
    entityId: id,
    performedBy: adminId,
    hospitalId: existing.hospitalId || null,
    details: `Tài khoản ${existing.email} (${existing.role}) đã được duyệt/xác thực: ${verified ? "Thành công" : "Thu hồi"} bởi Admin`,
  });

  return updated;
};

export const unlockUserById = async (id, adminId, actorRole) => {
  const existing = await User.findById(id).select("isLocked isDeleted role email hospitalId").lean();
  if (!existing) {
    throw new Error("User not found");
  }
  if (existing.isDeleted) {
    throw new Error("Tài khoản đã bị xóa, không thể mở khóa.");
  }
  if (!canModerateRole(actorRole, existing.role)) {
    throw new Error("Bạn không có quyền mở khóa tài khoản này.");
  }

  // Idempotent: already unlocked — return user without creating AuditLog
  if (!existing.isLocked) {
    return User.findById(id)
      .select("-passwordHash -otpCode -otpExpires -tokenVersion")
      .lean();
  }

  // Lock is active — unlock and audit
  const updated = await User.findByIdAndUpdate(
    id,
    { isLocked: false, $inc: { tokenVersion: 1 } },
    { new: true }
  )
    .select("-passwordHash -otpCode -otpExpires -tokenVersion")
    .lean();

  authCache.invalidateUser(id);

  await recordAuditLog({
    action: "unlock-user",
    entity: "User",
    entityId: id,
    performedBy: adminId,
    hospitalId: existing.hospitalId || null,
    details: `User ${existing.email} unlocked by admin`,
  });

  return updated;
};

export const getUserById = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) return null;
  return User.findById(id)
    .select("-passwordHash -otpCode -otpExpires -tokenVersion")
    .lean();
};

export const getSystemStats = async () => {
  const now = new Date();
  const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const monthBuckets = Array.from({ length: 12 }, (_, idx) => {
    const i = 11 - idx;
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
    const label = `T${d.getMonth() + 1}/${String(d.getFullYear()).substring(2)}`;
    return { key: `m${idx}`, start, end, label };
  });
  const scanWindowStart = monthBuckets[0].start;
  const scanWindowEnd = monthBuckets[11].end;
  const scanGroupExpr = Object.fromEntries(
    monthBuckets.map((b) => [
      b.key,
      { $sum: { $cond: [{ $and: [{ $gte: ["$createdAt", b.start] }, { $lte: ["$createdAt", b.end] }] }, 1, 0] } },
    ])
  );
  // Vai trò ngoài phạm vi (vệ sinh, dược sĩ) không tính vào số nhân sự khi phạm vi đồ án đang thu hẹp
  const staffRoles = ["admin", "system_admin", "hospital_admin", "department_head", "radiologist", "technician", "lab_technician", "nurse", "receptionist", "pharmacist", "cleaner"].filter(isRoleInScope);

  const [
    totalUsers,
    totalDoctors,
    totalDatasets,
    totalAuditLogs,
    pendingDoctors,
    totalAiScans,
    monthlyScansAgg,
    usersThisMonth,
    usersLastMonth,
    patientsCount,
    staffCount,
    recentAuditLogs,
  ] = await Promise.all([
    User.countDocuments({ isDeleted: { $ne: true } }),
    User.countDocuments({ role: "doctor", isDeleted: { $ne: true } }),
    Dataset.countDocuments(),
    AuditLog.countDocuments(),
    User.countDocuments({ role: "doctor", isVerified: false, isDeleted: { $ne: true } }),
    Visit.countDocuments({ "mriOrder.requestAiAnalysis": true }),
    Visit.aggregate([
      {
        $match: {
          "mriOrder.requestAiAnalysis": true,
          createdAt: { $gte: scanWindowStart, $lte: scanWindowEnd },
        },
      },
      { $group: { _id: null, ...scanGroupExpr } },
    ]),
    User.countDocuments({ isDeleted: { $ne: true }, createdAt: { $gte: startOfThisMonth } }),
    User.countDocuments({ isDeleted: { $ne: true }, createdAt: { $gte: startOfLastMonth, $lt: startOfThisMonth } }),
    User.countDocuments({ role: "patient", isDeleted: { $ne: true } }),
    User.countDocuments({ role: { $in: staffRoles }, isDeleted: { $ne: true } }),
    AuditLog.find({}).sort({ createdAt: -1 }).limit(6).lean(),
  ]);

  const scanRow = monthlyScansAgg[0] || {};
  const monthlyScans = monthBuckets.map((b) => ({
    label: b.label,
    value: scanRow[b.key] || 0,
  }));

  const userGrowth = usersLastMonth > 0 ? ((usersThisMonth - usersLastMonth) / usersLastMonth * 100) : (usersThisMonth > 0 ? 100 : 0);

  const lastMonthScan = monthlyScans[11]?.value || 0;
  const prevMonthScan = monthlyScans[10]?.value || 0;
  const scanGrowth = prevMonthScan > 0 ? ((lastMonthScan - prevMonthScan) / prevMonthScan * 100) : (lastMonthScan > 0 ? 100 : 0);

  const userDistribution = {
    patient: patientsCount,
    doctor: totalDoctors,
    staff: staffCount,
    total: patientsCount + totalDoctors + staffCount
  };

  const userIds = recentAuditLogs.map(l => l.performedBy).filter(id => mongoose.Types.ObjectId.isValid(id));
  const users = await User.find({ _id: { $in: userIds } }).select("profile.name email").lean();
  const userMap = new Map(users.map(u => [u._id.toString(), u]));

  const recentActivities = recentAuditLogs.map(log => {
    const user = userMap.get(log.performedBy);
    const userName = user?.profile?.name || user?.email || log.performedBy || "Hệ thống";
    const formattedDate = log.createdAt ? new Date(log.createdAt) : new Date();
    const diffMs = new Date() - formattedDate;
    const diffMins = Math.max(0, Math.floor(diffMs / 60000));
    let timeStr = `${diffMins} phút trước`;
    if (diffMins >= 60) {
      const diffHours = Math.floor(diffMins / 60);
      timeStr = `${diffHours} giờ trước`;
      if (diffHours >= 24) {
        timeStr = `${formattedDate.getDate()}/${formattedDate.getMonth() + 1}`;
      }
    }
    return {
      action: log.details || `${log.action} bởi ${userName}`,
      time: timeStr,
      type: log.action
    };
  });

  // Phân bổ độ tin cậy AI thật từ ImagingResult.aiReport.confidence (chuẩn hóa thang 0..100)
  const aiConfidenceDistribution = { bucket90: 0, bucket80: 0, bucket70: 0, bucket60: 0, under60: 0 };
  try {
    const { ImagingResult } = await import("../modules/imaging/models/imagingResult.model.js");
    const confRows = await ImagingResult.aggregate([
      { $match: { "aiReport.confidence": { $type: "number" } } },
      {
        $project: {
          pct: {
            $cond: [
              { $lte: ["$aiReport.confidence", 1] },
              { $multiply: ["$aiReport.confidence", 100] },
              "$aiReport.confidence",
            ],
          },
        },
      },
      {
        $group: {
          _id: {
            $switch: {
              branches: [
                { case: { $gte: ["$pct", 90] }, then: "bucket90" },
                { case: { $gte: ["$pct", 80] }, then: "bucket80" },
                { case: { $gte: ["$pct", 70] }, then: "bucket70" },
                { case: { $gte: ["$pct", 60] }, then: "bucket60" },
              ],
              default: "under60",
            },
          },
          count: { $sum: 1 },
        },
      },
    ]);
    for (const row of confRows) {
      if (row?._id && Object.prototype.hasOwnProperty.call(aiConfidenceDistribution, row._id)) {
        aiConfidenceDistribution[row._id] = row.count;
      }
    }
  } catch { /* non-blocking if collection empty or mocked */ }

  // Phân tách trách nhiệm (Separation of Duties): system_admin chỉ nhận chỉ số hạ tầng/tài khoản/AI/Audit, KHÔNG đọc doanh thu viện phí
  return {
    totalUsers,
    totalDoctors,
    totalDatasets,
    totalAuditLogs,
    pendingDoctors,
    totalAiScans,
    aiConfidenceDistribution,
    userDistribution,
    monthlyScans,
    recentActivities,
    userGrowth,
    scanGrowth,
  };
};
