import mongoose from "mongoose";
import { Invoice } from "../models/invoice.model.js";
import { AiJob } from "../models/aiJob.model.js";
import { ImagingResult } from "../models/imagingResult.model.js";
import { Visit } from "../models/visit.model.js";
import { MriSlot } from "../models/mriSlot.model.js";
import { Assignment } from "../models/assignment.model.js";
import { Task } from "../models/task.model.js";
import { successResponse, errorResponse } from "../utils/response.util.js";

// ─── W.5 — Báo cáo Năng suất & Thời gian Chờ Khám (SLA) — UC-HADM-12 ────────
// @route GET /api/v1/reports/sla?days=30
// @access Private (Hospital_admin, Admin)
// Thống kê thời gian chờ trung bình của bệnh nhân qua từng khâu của hành
// trình khám (Tiếp đón → Khám & Chỉ định → Chụp MRI & AI → Đọc phim & Ký
// duyệt → Thanh toán) và tỷ lệ ca hoàn thành đúng hạn (SLA).
// Nguồn dữ liệu: Task Kanban 8 bước (tạo tự động theo visit) — mỗi task ghi
// createdAt (lúc bước mở ra), startedAt (nhân sự bắt tay làm), completedAt
// (chốt bước) và deadlineAt (hạn SLA từng bước).
const SLA_STAGE_MAP = [
  { key: "tiep_don", label: "Tiếp đón & Xác thực BHYT", stepNumbers: [1] },
  { key: "kham", label: "Khám lâm sàng & Chỉ định MRI", stepNumbers: [2, 3] },
  { key: "chup_mri", label: "Chụp MRI & Xử lý AI", stepNumbers: [4, 5] },
  { key: "doc_phim", label: "Đọc phim & Ký duyệt hồ sơ", stepNumbers: [6, 7] },
  { key: "thanh_toan", label: "Thanh toán viện phí", stepNumbers: [8] },
];

export const getSlaReport = async (req, res) => {
  try {
    if (!["hospital_admin", "department_head"].includes(req.user.role)) {
      return errorResponse(res, "Chỉ Quản trị viên bệnh viện mới xem được báo cáo năng suất & SLA.", 403);
    }
    const hospitalId = req.user.hospitalId;
    const scopeFilter = hospitalId ? { hospitalId } : {};

    let days = parseInt(req.query.days, 10);
    if (!Number.isFinite(days) || days < 1) days = 30;
    if (days > 365) days = 365;
    const to = new Date();
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);

    const tasks = await Task.find({
      ...scopeFilter,
      createdAt: { $gte: from, $lte: to },
    })
      .select("visitId stepNumber status startedAt completedAt deadlineAt createdAt")
      .lean();

    // Nhóm task theo lượt khám trước để tính thời gian chờ của từng chặng kể từ mốc xong bước trước
    const byVisit = new Map();
    for (const t of tasks) {
      const vid = String(t.visitId);
      if (!byVisit.has(vid)) byVisit.set(vid, []);
      byVisit.get(vid).push(t);
    }

    // ── 1. Thời gian qua từng khâu (map 8 bước Kanban → 5 khâu nghiệp vụ) ──
    const stageStats = SLA_STAGE_MAP.map((stage) => {
      const stageTasks = tasks.filter((t) => stage.stepNumbers.includes(t.stepNumber));
      const completed = stageTasks.filter((t) => t.status === "completed" && t.completedAt);
      const inProgress = stageTasks.filter((t) => t.status === "in_progress");

      const waitMinutes = completed.map((t) => {
        const targetMs = new Date(t.startedAt || t.completedAt).getTime();
        const siblings = byVisit.get(String(t.visitId)) || [];
        let prevCompletedMs = null;
        for (const other of siblings) {
          if (other.stepNumber < t.stepNumber && other.completedAt) {
            const doneMs = new Date(other.completedAt).getTime();
            if (doneMs <= targetMs && (prevCompletedMs === null || doneMs > prevCompletedMs)) {
              prevCompletedMs = doneMs;
            }
          }
        }
        const stageReadyMs = prevCompletedMs ?? new Date(t.createdAt).getTime();
        return Math.max(0, (targetMs - stageReadyMs) / 60000);
      });
      const activeMinutes = completed
        .filter((t) => t.startedAt)
        .map((t) => Math.max(0, (new Date(t.completedAt) - new Date(t.startedAt)) / 60000));
      const withDeadline = completed.filter((t) => t.deadlineAt);
      const slaMet = withDeadline.filter((t) => new Date(t.completedAt) <= new Date(t.deadlineAt));

      return {
        key: stage.key,
        label: stage.label,
        stepNumbers: stage.stepNumbers,
        completedCount: completed.length,
        inProgressCount: inProgress.length,
        avgWaitMinutes: waitMinutes.length
          ? Math.round(waitMinutes.reduce((s, v) => s + v, 0) / waitMinutes.length)
          : null,
        avgActiveMinutes: activeMinutes.length
          ? Math.round(activeMinutes.reduce((s, v) => s + v, 0) / activeMinutes.length)
          : null,
        longestWaitMinutes: waitMinutes.length ? Math.round(Math.max(...waitMinutes)) : null,
        slaMetCount: slaMet.length,
        slaTotalWithDeadline: withDeadline.length,
        slaRatePercentage: withDeadline.length
          ? Math.round((slaMet.length / withDeadline.length) * 100)
          : null,
      };
    });

    // ── 2. Hành trình end-to-end theo visit (toàn bộ 8 bước) ──────────────
    let completedVisits = 0;
    let inProgressVisits = 0;
    let onTimeCompletedVisits = 0;
    const endToEndMinutes = [];
    for (const visitTasks of byVisit.values()) {
      const completedTasks = visitTasks.filter((t) => t.status === "completed" && t.completedAt);
      const isCompleted = visitTasks.length >= 8 && completedTasks.length === visitTasks.length;
      const anyActive = visitTasks.some((t) => ["pending", "in_progress"].includes(t.status));

      if (isCompleted) {
        completedVisits++;
        const first = Math.min(...visitTasks.map((t) => new Date(t.createdAt).getTime()));
        const last = Math.max(...completedTasks.map((t) => new Date(t.completedAt).getTime()));
        endToEndMinutes.push(Math.max(0, (last - first) / 60000));
        const late = completedTasks.some(
          (t) => t.deadlineAt && new Date(t.completedAt) > new Date(t.deadlineAt)
        );
        if (!late) onTimeCompletedVisits++;
      } else if (anyActive) {
        inProgressVisits++;
      }
    }

    const measuredStages = stageStats.filter((s) => s.avgWaitMinutes != null);
    const slowestStage =
      measuredStages.length > 0
        ? measuredStages.reduce((a, b) => (b.avgWaitMinutes > a.avgWaitMinutes ? b : a))
        : null;

    return successResponse(res, {
      timeframe: { from, to, days },
      totalTasksAnalyzed: tasks.length,
      stages: stageStats,
      journeys: {
        totalVisits: byVisit.size,
        completedVisits,
        inProgressVisits,
        onTimeCompletedVisits,
        slaRatePercentage: completedVisits > 0
          ? Math.round((onTimeCompletedVisits / completedVisits) * 100)
          : null,
        avgEndToEndMinutes: endToEndMinutes.length
          ? Math.round(endToEndMinutes.reduce((s, v) => s + v, 0) / endToEndMinutes.length)
          : null,
        slowestStage: slowestStage
          ? { key: slowestStage.key, label: slowestStage.label, avgWaitMinutes: slowestStage.avgWaitMinutes }
          : null,
      },
    }, "Lấy báo cáo năng suất & SLA thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── W.1 — Báo cáo doanh thu theo ngày/tuần/tháng ───────────────────────────
// @route GET /api/v1/reports/revenue
// @access Private (Hospital_admin, Admin)
export const getRevenueReport = async (req, res) => {
  try {
    if (!["hospital_admin", "department_head"].includes(req.user.role)) {
      return errorResponse(res, "Chỉ admin mới xem được báo cáo doanh thu.", 403);
    }
    const hospitalId = req.user.hospitalId;
    const hospitalObjId = mongoose.Types.ObjectId.isValid(hospitalId)
      ? new mongoose.Types.ObjectId(String(hospitalId))
      : hospitalId;
    const { from, to, groupBy = 'day' } = req.query;

    const startDate = from ? new Date(from) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const endDate = to ? new Date(to) : new Date();

    const [facetResult] = await Invoice.aggregate([
      {
        $match: {
          hospitalId: hospitalObjId,
          $or: [
            { status: "đã thanh toán", paidAt: { $gte: startDate, $lte: endDate } },
            { status: "thanh toán một phần", paidAmount: { $gt: 0 }, updatedAt: { $gte: startDate, $lte: endDate } },
          ],
        },
      },
      {
        $project: {
          status: 1,
          netAmount: {
            $max: [
              0,
              {
                $subtract: [
                  {
                    $cond: [
                      { $eq: ["$status", "thanh toán một phần"] },
                      { $min: [{ $ifNull: ["$paidAmount", 0] }, { $ifNull: ["$totalAmount", 0] }] },
                      { $ifNull: ["$totalAmount", 0] },
                    ],
                  },
                  { $ifNull: ["$refundAmount", 0] },
                ],
              },
            ],
          },
          pm: { $toLower: { $trim: { input: { $ifNull: ["$paymentMethod", ""] } } } },
          items: { $ifNull: ["$items", []] },
        },
      },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                totalInvoicesCount: { $sum: 1 },
                totalRevenue: { $sum: "$netAmount" },
                cash: { $sum: { $cond: [{ $in: ["$pm", ["tiền mặt", "cash"]] }, "$netAmount", 0] } },
                payos: { $sum: { $cond: [{ $in: ["$pm", ["vietqr", "payos"]] }, "$netAmount", 0] } },
                bhyt: {
                  $sum: {
                    $cond: [{ $gte: [{ $indexOfBytes: ["$pm", "bhyt"] }, 0] }, "$netAmount", 0],
                  },
                },
              },
            },
          ],
          services: [
            { $match: { status: "đã thanh toán" } },
            { $unwind: "$items" },
            {
              $match: {
                "items.isRefunded": { $ne: true },
                "items.type": { $in: ["exam", "mri", "ai", "drug"] },
              },
            },
            {
              $group: {
                _id: "$items.type",
                total: { $sum: { $ifNull: ["$items.amount", 0] } },
              },
            },
          ],
        },
      },
    ]);

    const summary = facetResult?.summary?.[0] || {};
    const totalInvoicesCount = summary.totalInvoicesCount || 0;
    const totalRevenue = summary.totalRevenue || 0;
    const cash = summary.cash || 0;
    const payos = summary.payos || 0;
    const bhyt = summary.bhyt || 0;
    const transfer = Math.max(0, totalRevenue - cash - payos - bhyt);

    const svcMap = Object.fromEntries((facetResult?.services || []).map((s) => [s._id, s.total || 0]));
    const examRevenue = svcMap.exam || 0;
    const mriRevenue = svcMap.mri || 0;
    const aiRevenue = svcMap.ai || 0;
    const drugRevenue = svcMap.drug || 0;
    const paymentMethods = { cash, transfer, payos, bhyt };

    return successResponse(res, {
      timeframe: { from: startDate, to: endDate },
      totalInvoicesCount,
      totalRevenue,
      breakdownByService: { examRevenue, mriRevenue, aiRevenue, drugRevenue },
      breakdownByPaymentMethod: paymentMethods,
    }, "Lấy báo cáo doanh thu thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── W.2 — Báo cáo hoạt động & hiệu suất AI ─────────────────────────────────
// @route GET /api/v1/reports/ai-performance
// @access Private (Hospital_admin, Admin)
export const getAiPerformanceReport = async (req, res) => {
  try {
    if (!["hospital_admin", "department_head"].includes(req.user.role)) {
      return errorResponse(res, "Chỉ admin xem được báo cáo AI.", 403);
    }
    const hospitalId = req.user.hospitalId;
    const hospitalObjId = mongoose.Types.ObjectId.isValid(hospitalId)
      ? new mongoose.Types.ObjectId(String(hospitalId))
      : hospitalId;

    const [jobStatsAgg, tumorDistAgg] = await Promise.all([
      AiJob.aggregate([
        { $match: { hospitalId: hospitalObjId } },
        {
          $group: {
            _id: null,
            totalJobs: { $sum: 1 },
            completedJobs: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            failedJobs: { $sum: { $cond: [{ $eq: ["$status", "failed"] }, 1, 0] } },
            avgDurationSec: {
              $avg: {
                $cond: [
                  {
                    $and: [
                      { $eq: ["$status", "completed"] },
                      { $ne: ["$startedAt", null] },
                      { $ne: ["$completedAt", null] },
                    ],
                  },
                  {
                    $max: [
                      0,
                      { $divide: [{ $subtract: ["$completedAt", "$startedAt"] }, 1000] },
                    ],
                  },
                  null,
                ],
              },
            },
          },
        },
      ]),
      ImagingResult.aggregate([
        { $match: { hospitalId: hospitalObjId, aiReport: { $ne: null } } },
        {
          $project: {
            tumorLabel: {
              $toLower: {
                $convert: {
                  input: {
                    $ifNull: [
                      "$aiReport.class_name",
                      { $ifNull: ["$aiReport.predicted_class", { $ifNull: ["$aiReport.tumorType", ""] }] },
                    ],
                  },
                  to: "string",
                  onError: "",
                  onNull: "",
                },
              },
            },
          },
        },
        {
          $group: {
            _id: null,
            glioma: { $sum: { $cond: [{ $gte: [{ $indexOfBytes: ["$tumorLabel", "glioma"] }, 0] }, 1, 0] } },
            meningioma: { $sum: { $cond: [{ $gte: [{ $indexOfBytes: ["$tumorLabel", "meningioma"] }, 0] }, 1, 0] } },
            pituitary: { $sum: { $cond: [{ $gte: [{ $indexOfBytes: ["$tumorLabel", "pituitary"] }, 0] }, 1, 0] } },
            total: { $sum: 1 },
          },
        },
      ]),
    ]);

    const jStat = jobStatsAgg[0] || {};
    const totalJobs = jStat.totalJobs || 0;
    const completedJobs = jStat.completedJobs || 0;
    const failedJobs = jStat.failedJobs || 0;

    // 0012: không ép thành công 100% khi chưa có job nào — trả null để FE hiển thị "—"
    const successRate = totalJobs > 0 ? Math.round((completedJobs / totalJobs) * 100) : null;
    const averageProcessingTimeSeconds =
      jStat.avgDurationSec != null ? Math.round(jStat.avgDurationSec) : null;

    const tDist = tumorDistAgg[0] || {};
    const glioma = tDist.glioma || 0;
    const meningioma = tDist.meningioma || 0;
    const pituitary = tDist.pituitary || 0;
    const noTumor = Math.max(0, (tDist.total || 0) - glioma - meningioma - pituitary);
    const tumorTypesCount = { glioma, meningioma, pituitary, no_tumor: noTumor };

    return successResponse(res, {
      totalJobsProcessed: totalJobs,
      completedJobs,
      failedJobs,
      successRatePercentage: successRate,
      averageProcessingTimeSeconds,
      tumorDistribution: tumorTypesCount,
    }, "Lấy báo cáo hoạt động AI thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── W.3 — Báo cáo vận hành khoa & phòng MRI ─────────────────────────────────
// @route GET /api/v1/reports/department-operation
// @access Private (Hospital_admin, Admin)
export const getDepartmentOperationReport = async (req, res) => {
  try {
    if (!["hospital_admin", "department_head"].includes(req.user.role)) {
      return errorResponse(res, "Chỉ admin xem được báo cáo vận hành.", 403);
    }
    const hospitalId = req.user.hospitalId;

    const [totalSlots, completedSlots, totalAssignments, overdueAssignments] = await Promise.all([
      MriSlot.countDocuments({ hospitalId }),
      MriSlot.countDocuments({ hospitalId, status: 'completed' }),
      Assignment.countDocuments({ hospitalId }),
      Assignment.countDocuments({ hospitalId, isOverdue: true }),
    ]);

    return successResponse(res, {
      mriSlotMetrics: {
        totalSlotsScheduled: totalSlots,
        completedSlots,
        utilizationRate: totalSlots > 0 ? Math.round((completedSlots / totalSlots) * 100) : 0,
      },
      assignmentMetrics: {
        totalAssignments,
        overdueAssignments,
        onTimeRate: totalAssignments > 0 ? Math.round(((totalAssignments - overdueAssignments) / totalAssignments) * 100) : 100,
      }
    }, "Lấy báo cáo vận hành khoa thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── W.4 — Dashboard thống kê lâm sàng tổng hợp ─────────────────────────────
// @route GET /api/v1/reports/clinical-analytics
// @access Private (Hospital_admin, Doctor, Admin)
export const getClinicalAnalyticsDashboard = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;

    if (!["hospital_admin", "department_head", "doctor", "radiologist"].includes(req.user.role)) {
      return errorResponse(res, "Bạn không có quyền xem dashboard thống kê lâm sàng.", 403);
    }

    const hospitalObjId = mongoose.Types.ObjectId.isValid(hospitalId)
      ? new mongoose.Types.ObjectId(String(hospitalId))
      : hospitalId;

    const [statsAgg] = await ImagingResult.aggregate([
      { $match: { hospitalId: hospitalObjId } },
      {
        $project: {
          aiClass: {
            $toLower: {
              $convert: {
                input: {
                  $ifNull: [
                    "$aiReport.class_name",
                    { $ifNull: ["$aiReport.predicted_class", { $ifNull: ["$aiReport.tumorType", ""] }] },
                  ],
                },
                to: "string",
                onError: "",
                onNull: "",
              },
            },
          },
          malignancyScore: {
            $convert: { input: "$aiReport.malignancyScore", to: "double", onError: 0, onNull: 0 },
          },
          malignancyLevel: "$aiReport.malignancyLevel",
          enhancementPattern: "$structuredReport.enhancementPattern",
          midlineShift: {
            $convert: {
              input: {
                $ifNull: ["$structuredReport.midlineShiftMm", { $ifNull: ["$aiReport.midlineShiftMm", 0] }],
              },
              to: "double",
              onError: 0,
              onNull: 0,
            },
          },
          region: {
            $toLower: {
              $convert: {
                input: {
                  $ifNull: [
                    "$structuredReport.lobe",
                    { $ifNull: ["$aiReport.anatomicalLocation", { $ifNull: ["$aiReport.brainRegion", ""] }] },
                  ],
                },
                to: "string",
                onError: "",
                onNull: "",
              },
            },
          },
        },
      },
      {
        $project: {
          isHighMalignancy: {
            $or: [
              { $gt: ["$malignancyScore", 0.7] },
              { $eq: ["$malignancyLevel", "high"] },
              { $eq: ["$enhancementPattern", "ring_enhancing"] },
              { $gte: [{ $indexOfBytes: ["$aiClass", "glioma"] }, 0] },
            ],
          },
          isMidlineShift: { $gt: ["$midlineShift", 5] },
          regionBucket: {
            $switch: {
              branches: [
                {
                  case: {
                    $or: [
                      { $gte: [{ $indexOfBytes: ["$region", "frontal"] }, 0] },
                      { $gte: [{ $indexOfBytes: ["$region", "trán"] }, 0] },
                    ],
                  },
                  then: "frontal",
                },
                {
                  case: {
                    $or: [
                      { $gte: [{ $indexOfBytes: ["$region", "temporal"] }, 0] },
                      { $gte: [{ $indexOfBytes: ["$region", "thái dương"] }, 0] },
                    ],
                  },
                  then: "temporal",
                },
                {
                  case: {
                    $or: [
                      { $gte: [{ $indexOfBytes: ["$region", "parietal"] }, 0] },
                      { $gte: [{ $indexOfBytes: ["$region", "đỉnh"] }, 0] },
                    ],
                  },
                  then: "parietal",
                },
                {
                  case: {
                    $or: [
                      { $gte: [{ $indexOfBytes: ["$region", "occipital"] }, 0] },
                      { $gte: [{ $indexOfBytes: ["$region", "chẩm"] }, 0] },
                    ],
                  },
                  then: "occipital",
                },
                {
                  case: {
                    $or: [
                      { $gte: [{ $indexOfBytes: ["$region", "cerebell"] }, 0] },
                      { $gte: [{ $indexOfBytes: ["$region", "tiểu não"] }, 0] },
                    ],
                  },
                  then: "cerebellum",
                },
                {
                  case: {
                    $or: [
                      { $gte: [{ $indexOfBytes: ["$region", "stem"] }, 0] },
                      { $gte: [{ $indexOfBytes: ["$region", "thân não"] }, 0] },
                    ],
                  },
                  then: "brainstem",
                },
              ],
              default: "other",
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          totalCases: { $sum: 1 },
          highMalignancyCount: { $sum: { $cond: ["$isHighMalignancy", 1, 0] } },
          midlineShiftCasesCount: { $sum: { $cond: ["$isMidlineShift", 1, 0] } },
          frontal: { $sum: { $cond: [{ $eq: ["$regionBucket", "frontal"] }, 1, 0] } },
          temporal: { $sum: { $cond: [{ $eq: ["$regionBucket", "temporal"] }, 1, 0] } },
          parietal: { $sum: { $cond: [{ $eq: ["$regionBucket", "parietal"] }, 1, 0] } },
          occipital: { $sum: { $cond: [{ $eq: ["$regionBucket", "occipital"] }, 1, 0] } },
          cerebellum: { $sum: { $cond: [{ $eq: ["$regionBucket", "cerebellum"] }, 1, 0] } },
          brainstem: { $sum: { $cond: [{ $eq: ["$regionBucket", "brainstem"] }, 1, 0] } },
          other: { $sum: { $cond: [{ $eq: ["$regionBucket", "other"] }, 1, 0] } },
        },
      },
    ]);

    const agg = statsAgg || {};
    const totalCases = agg.totalCases || 0;
    const highMalignancyCount = agg.highMalignancyCount || 0;
    const midlineShiftCasesCount = agg.midlineShiftCasesCount || 0;
    const regionDistribution = {
      frontal: agg.frontal || 0,
      temporal: agg.temporal || 0,
      parietal: agg.parietal || 0,
      occipital: agg.occipital || 0,
      cerebellum: agg.cerebellum || 0,
      brainstem: agg.brainstem || 0,
      other: agg.other || 0,
    };

    return successResponse(res, {
      totalAnalyzedCases: totalCases,
      highMalignancyCount,
      highMalignancyRatePercentage: totalCases > 0 ? Math.round((highMalignancyCount / totalCases) * 100) : 0,
      midlineShiftCasesCount,
      brainRegionDistribution: regionDistribution,
    }, "Lấy dashboard thống kê lâm sàng thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};
