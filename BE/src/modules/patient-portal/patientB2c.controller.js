import { recordAuditLog } from "../../services/auditLog.service.js";
import { ImagingResult } from "../imaging/models/imagingResult.model.js";
import { Visit } from "../../models/visit.model.js";
import { User } from "../auth/models/user.model.js";
import { AiJob } from "../imaging/models/aiJob.model.js";
import { successResponse, errorResponse } from "../../utils/response.util.js";
import crypto from "crypto";
import { Hospital } from "../hospital/models/hospital.model.js";
import { createReportToken, verifyReportToken, loadReportImages, buildImagingReportPdf } from "../../services/reportPdf.service.js";
import { getPdfSigner } from "../../services/pdfSignature.service.js";
import { canPatientAccessImaging } from "../../utils/patientScope.util.js";

const ensureStaffSameHospital = (reqUser) => {
  if (!reqUser || reqUser.role === "patient") return true;
  // Single-Hospital v3.5: chặn system_admin/admin theo SoD, cho phép nhân viên bệnh viện
  return !["admin", "system_admin"].includes(reqUser.role);
};

// ─── H.1 — Xem ảnh kết quả MRI đại diện (cho bệnh nhân) ─────────────────────
// @route GET /api/v1/patient-b2c/imaging/:imagingResultId
// @access Private (Patient — chỉ xem kết quả của chính mình)
export const getPatientMriResult = async (req, res) => {
  try {
    const { imagingResultId } = req.params;

    // Lấy kết quả imaging (bypassPatientIsolation vì ImagingResult không có trường patientId trực tiếp)
    const imaging = await ImagingResult.findById(imagingResultId).setOptions({ bypassPatientIsolation: true }).lean();
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả MRI.", 404);

    // Kiểm tra quyền — bệnh nhân chỉ xem kết quả của mình; nhân viên chỉ xem kết quả cùng bệnh viện
    if (req.user.role === "patient") {
      const isMine = await canPatientAccessImaging(req.user, imaging);
      if (!isMine) return errorResponse(res, "Bạn không có quyền xem kết quả này.", 403);
    } else if (!ensureStaffSameHospital(req.user, imaging)) {
      return errorResponse(res, "Tài khoản Quản trị Hệ thống không có quyền truy cập kết quả lâm sàng bệnh nhân.", 403);
    }

    // H.1 — Trả về phiên bản đời thường cho bệnh nhân (không lộ AI chưa ký duyệt trước khi bác sĩ xác nhận)
    const canExposeFindings = req.user.role !== "patient" || Boolean(imaging.isSigned);
    const patientView = {
      id: imaging._id,
      orderDate: imaging.orderDate,
      procedure: imaging.procedure,
      reportDate: imaging.reportDate,
      radiologist: imaging.radiologist,
      // Ảnh đại diện & báo cáo AI chỉ trả cho bệnh nhân sau khi bác sĩ đã ký duyệt
      representativeSliceUrl: canExposeFindings ? (imaging.representativeSliceUrl || null) : null,
      aiSummary: canExposeFindings && imaging.aiReport
        ? {
            tumorVolumeCm3: imaging.aiReport.tumorVolumeCm3 || null,
            midlineShiftMm: imaging.aiReport.midlineShiftMm || null,
            malignancyLevel: imaging.aiReport.malignancyLevel || null,
            plainDescription: generatePatientFriendlyDescription(imaging.aiReport),
          }
        : null,
      // Kết luận bác sĩ đã ký
      conclusion: imaging.isSigned ? imaging.conclusion : null,
      isSigned: imaging.isSigned,
      signedAt: imaging.signedAt,
    };

    return successResponse(res, patientView, "Lấy kết quả MRI thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── H.2 — Tải báo cáo kết quả dạng PDF (URL download) ──────────────────────
// @route GET /api/v1/patient-b2c/imaging/:imagingResultId/report-pdf
// @access Private (Patient — chỉ tải kết quả của mình)
export const downloadPatientReport = async (req, res) => {
  try {
    const { imagingResultId } = req.params;

    const imaging = await ImagingResult.findById(imagingResultId).setOptions({ bypassPatientIsolation: true }).lean();
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả MRI.", 404);

    if (req.user.role === "patient") {
      const isMine = await canPatientAccessImaging(req.user, imaging);
      if (!isMine) return errorResponse(res, "Bạn không có quyền tải báo cáo này.", 403);
    } else if (!ensureStaffSameHospital(req.user, imaging)) {
      return errorResponse(res, "Tài khoản Quản trị Hệ thống không có quyền truy cập kết quả lâm sàng bệnh nhân.", 403);
    }

    if (!imaging.isSigned) {
      return errorResponse(res, "Báo cáo chưa được bác sĩ ký duyệt. Không thể tải PDF.", 400);
    }

    const filename = `ket_qua_${(imaging.imagingType || "mri").toLowerCase()}_${imaging._id}.pdf`;
    // File PDF đã lưu sẵn (nếu có) thì dùng luôn
    if (imaging.patientReportPdfUrl) {
      return successResponse(res, { pdfUrl: imaging.patientReportPdfUrl, filename, reportDate: imaging.reportDate }, "Tải báo cáo PDF thành công.");
    }
    // UC-PAT-08: tạo PDF khi tải — trả link ngắn hạn (10 phút) để web/app mở trực tiếp không cần header đăng nhập
    const token = createReportToken(imaging._id, req.user.id);
    return successResponse(res, {
      pdfPath: `/api/v1/patient-b2c/report-file/${token}`,
      filename,
      reportDate: imaging.reportDate,
    }, "Đã tạo liên kết tải báo cáo PDF.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// PDF đã ký của phim đã duyệt không đổi nữa: nhớ đệm vài bản gần nhất để tải lại không phải dựng + ký lại (ký số tốn CPU)
const REPORT_CACHE_MAX = 20;
const reportCache = new Map(); // khoá: mã phim + thời điểm ký + lần sửa cuối
const cachedReport = (key) => {
  const hit = reportCache.get(key);
  if (hit) { reportCache.delete(key); reportCache.set(key, hit); } // đưa lên mới nhất
  return hit;
};
const rememberReport = (key, pdf) => {
  reportCache.set(key, pdf);
  while (reportCache.size > REPORT_CACHE_MAX) reportCache.delete(reportCache.keys().next().value);
};

// ─── H.2b — Tải file PDF qua link ngắn hạn (token tạo ở H.2, đã kiểm tra quyền sở hữu + đã ký) ──
// @route GET /api/v1/patient-b2c/report-file/:token
// @access Public — chỉ hợp lệ với token còn hạn
export const streamImagingReportPdf = async (req, res) => {
  let payload;
  try {
    payload = verifyReportToken(req.params.token);
  } catch {
    return errorResponse(res, "Liên kết tải báo cáo đã hết hạn hoặc không hợp lệ. Vui lòng bấm tải lại.", 401);
  }
  try {
    const imaging = await ImagingResult.findById(payload.rid).setOptions({ bypassPatientIsolation: true }).lean();
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả chụp.", 404);
    if (!imaging.isSigned) return errorResponse(res, "Báo cáo chưa được bác sĩ ký duyệt. Không thể tải PDF.", 400);

    const cacheKey = `${imaging._id}:${new Date(imaging.signedAt || 0).getTime()}:${new Date(imaging.updatedAt || 0).getTime()}`;
    let pdf = cachedReport(cacheKey);
    if (!pdf) {
      const hospital = imaging.hospitalId ? await Hospital.findById(imaging.hospitalId).select("name").lean() : null;
      const images = await loadReportImages(imaging.images || []);
      pdf = await buildImagingReportPdf(imaging, { hospitalName: hospital?.name || "", images, signer: getPdfSigner() });
      rememberReport(cacheKey, pdf);
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="ket-qua-${(imaging.imagingType || "mri").toLowerCase()}-${imaging._id}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    return res.send(pdf);
  } catch (err) {
    console.error("[report-file] Lỗi tạo PDF:", err);
    return errorResponse(res, "Không tạo được báo cáo PDF lúc này. Vui lòng thử lại sau.", 500);
  }
};

// ─── H.3 — Chia sẻ kết quả qua QR code (tạo link chia sẻ có thời hạn) ────────
// @route POST /api/v1/patient-b2c/imaging/:imagingResultId/share-qr
// @access Private (Patient)
export const generateShareQr = async (req, res) => {
  try {
    const { imagingResultId } = req.params;
    const { expireDays = 30 } = req.body;

    const imaging = await ImagingResult.findById(imagingResultId).setOptions({ bypassPatientIsolation: true }).lean();
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả MRI.", 404);

    // Kiểm tra quyền bệnh nhân / nhân viên TRƯỚC khi kiểm tra trạng thái ký (chống oracle IDOR)
    if (req.user.role === "patient") {
      const isMine = await canPatientAccessImaging(req.user, imaging);
      if (!isMine) {
        return errorResponse(res, "Bạn không có quyền chia sẻ kết quả này.", 403);
      }
    } else if (!ensureStaffSameHospital(req.user, imaging)) {
      return errorResponse(res, "Tài khoản Quản trị Hệ thống không có quyền truy cập kết quả lâm sàng bệnh nhân.", 403);
    }

    if (!imaging.isSigned) {
      return errorResponse(res, "Kết quả chưa được bác sĩ ký duyệt. Không thể chia sẻ.", 400);
    }

    // H.3 — Tạo token chia sẻ ngẫu nhiên (không cần đăng nhập)
    const shareToken = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + Math.min(expireDays, 30));

    // Lưu token vào DB (cập nhật ImagingResult)
    await ImagingResult.findByIdAndUpdate(imagingResultId, {
      shareToken,
      shareTokenExpiresAt: expiresAt,
    }).setOptions({ bypassPatientIsolation: true });

    const baseUrl = process.env.FRONTEND_URL || "http://localhost:3000";
    const shareUrl = `${baseUrl}/shared-result/${shareToken}`;

    // Ghi AuditLog (chỉ log nếu có model AuditLog)
    try {
      await recordAuditLog({
        action: "H3_SHARE_QR_GENERATED",
        performedBy: req.user.id,
        targetId: imagingResultId,
        targetModel: "ImagingResult",
        note: `Tạo link chia sẻ QR, hết hạn ${expiresAt.toLocaleDateString("vi-VN")}`,
        hospitalId: req.user.hospitalId,
      });
    } catch { /* auditLog optional */ }

    return successResponse(res, {
      shareUrl,
      shareToken,
      expiresAt,
      // QR code data (FE sẽ dùng thư viện QR để render)
      qrData: shareUrl,
    }, "Tạo link chia sẻ QR thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── H.3 — Xem kết quả chia sẻ qua token (không cần đăng nhập) ──────────────
// @route GET /api/v1/patient-b2c/shared/:shareToken
// @access Public
export const viewSharedResult = async (req, res) => {
  try {
    const { shareToken } = req.params;

    const imaging = await ImagingResult.findOne({ shareToken }).setOptions({ bypassPatientIsolation: true }).lean();
    if (!imaging) return errorResponse(res, "Link chia sẻ không hợp lệ hoặc đã hết hạn.", 404);

    if (imaging.shareTokenExpiresAt && new Date() > imaging.shareTokenExpiresAt) {
      return errorResponse(res, "Link chia sẻ đã hết hạn.", 410);
    }

    // Trả về dữ liệu xem công khai (giới hạn trường)
    return successResponse(res, {
      procedure: imaging.procedure,
      orderDate: imaging.orderDate,
      reportDate: imaging.reportDate,
      radiologist: imaging.radiologist,
      conclusion: imaging.conclusion,
      representativeSliceUrl: imaging.representativeSliceUrl,
      isSigned: imaging.isSigned,
      signedAt: imaging.signedAt,
      shareTokenExpiresAt: imaging.shareTokenExpiresAt,
    }, "Xem kết quả chia sẻ thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── H.4 — Đặt lịch tái khám / chụp lại ────────────────────────────────────
// @route POST /api/v1/patient-b2c/book-followup
// @access Private (Patient)
export const bookFollowUp = async (req, res) => {
  try {
    const { preferredDate, reason, doctorId, hospitalId } = req.body;
    const patientId = req.user.id;

    if (!reason) return errorResponse(res, "Vui lòng nêu lý do tái khám.", 400);

    // [BUG-06 FIX]: Bệnh nhân B2C có hospitalId = null, cho phép chọn cơ sở khám từ body
    const targetHospitalId = req.user.hospitalId || hospitalId;
    if (!targetHospitalId) {
      return errorResponse(res, "Vui lòng chọn cơ sở y tế muốn đăng ký tái khám.", 400);
    }
    const { default: mongoose } = await import("mongoose");
    if (!mongoose.Types.ObjectId.isValid(String(targetHospitalId))) {
      return errorResponse(res, "Cơ sở y tế không hợp lệ.", 400);
    }
    const hospitalExists = await Hospital.exists({ _id: targetHospitalId });
    if (!hospitalExists) return errorResponse(res, "Không tìm thấy cơ sở y tế đã chọn.", 400);
    // Bác sĩ chọn phải là bác sĩ của đúng cơ sở đó (trước đây nhận mọi doctorId client gửi)
    if (doctorId) {
      const doctor = mongoose.Types.ObjectId.isValid(String(doctorId))
        ? await User.findOne({ _id: doctorId, hospitalId: targetHospitalId, role: { $in: ["doctor", "department_head", "radiologist"] }, isDeleted: { $ne: true } }).select("_id").setOptions({ bypassPatientIsolation: true }).lean()
        : null;
      if (!doctor) return errorResponse(res, "Bác sĩ đã chọn không thuộc cơ sở y tế này.", 400);
    }

    // Tạo Visit mới với trạng thái đặt lịch
    const newVisit = new Visit({
      hospitalId: targetHospitalId,
      patientId,
      doctorId: doctorId || null,
      date: preferredDate ? new Date(preferredDate) : null,
      reason: reason || "Tái khám định kỳ",
      visitType: "follow_up",
      status: "đang chờ",
      priority: "trung bình",
    });

    await newVisit.save();

    return successResponse(res, {
      visitId: newVisit._id,
      status: newVisit.status,
      date: newVisit.date,
      message: "Lịch tái khám đã được ghi nhận. Bệnh viện sẽ xác nhận và thông báo sớm.",
    }, "Đặt lịch tái khám thành công.", 201);
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── H.5 — Lịch sử các lần khám ─────────────────────────────────────────────
// @route GET /api/v1/patient-b2c/my-visits
// @access Private (Patient)
export const getMyVisits = async (req, res) => {
  try {
    const patientId = req.user.id;
    const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));

    const total = await Visit.countDocuments({ patientId });
    const visits = await Visit.find({ patientId })
      .populate("doctorId", "profile.name profile.specialty")
      .populate("mriOrder.imagingResultId", "procedure reportDate isSigned")
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean();

    // Batch-fetch AI jobs (khử N+1 query loop)
    const visitIds = visits.map((v) => v._id);
    const aiJobs = visitIds.length > 0
      ? await AiJob.find({ visitId: { $in: visitIds } })
          .setOptions({ bypassPatientIsolation: true })
          .select("visitId status progress currentStep completedAt")
          .sort({ createdAt: -1 })
          .lean()
      : [];
    const aiJobByVisitId = new Map();
    for (const job of aiJobs) {
      const key = String(job.visitId);
      if (!aiJobByVisitId.has(key)) aiJobByVisitId.set(key, job);
    }
    const enrichedVisits = visits.map((v) => ({
      ...v,
      aiJob: aiJobByVisitId.get(String(v._id)) || null,
    }));

    return successResponse(res, {
      visits: enrichedVisits,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum),
    }, "Lấy lịch sử khám thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── H.6 — Cập nhật FCM token (nhận push notification khi kết quả sẵn sàng) ──
// @route PUT /api/v1/patient-b2c/fcm-token
// @access Private (Patient — cập nhật token mỗi lần app mở)
export const updateFcmToken = async (req, res) => {
  try {
    const { fcmToken } = req.body;
    if (!fcmToken) return errorResponse(res, "Thiếu fcmToken.", 400);

    await User.findByIdAndUpdate(req.user.id, {
      "profile.fcmToken": fcmToken,
    });

    return successResponse(res, null, "Cập nhật FCM token thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── Hàm nội bộ — Tạo mô tả đời thường từ kết quả AI ─────────────────────────
function generatePatientFriendlyDescription(aiReport) {
  if (!aiReport) return "Chưa có kết quả phân tích AI.";

  const parts = [];

  if (aiReport.tumorVolumeCm3 != null) {
    parts.push(`Kích thước vùng bất thường phát hiện: khoảng ${aiReport.tumorVolumeCm3.toFixed(1)} cm³.`);
  }
  if (aiReport.midlineShiftMm != null && aiReport.midlineShiftMm > 0) {
    parts.push(`Có dấu hiệu lệch nhẹ cấu trúc não: ${aiReport.midlineShiftMm.toFixed(1)} mm.`);
  }
  if (aiReport.malignancyLevel) {
    const levelMap = {
      low: "mức thấp (ít đáng ngại)",
      moderate: "mức trung bình (cần theo dõi)",
      high: "mức cao (cần tham khảo bác sĩ sớm)",
    };
    parts.push(`Mức độ cần chú ý của bác sĩ: ${levelMap[aiReport.malignancyLevel] || aiReport.malignancyLevel}.`);
  }

  if (parts.length === 0) return "Kết quả phân tích đã hoàn thành. Vui lòng hỏi bác sĩ để biết thêm chi tiết.";
  parts.push("Đây là kết quả phân tích sơ bộ của hệ thống. Kết luận chính thức sẽ do bác sĩ xem xét và ký duyệt.");
  return parts.join(" ");
}
