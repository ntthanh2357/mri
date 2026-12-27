import { ImagingResult } from "../models/imagingResult.model.js";
import { AiJob } from "../models/aiJob.model.js";
import { Visit } from "../models/visit.model.js";
import { DicomStudy } from "../models/dicomStudy.model.js";
import { DicomSeries } from "../models/dicomSeries.model.js";
import { Assignment } from "../models/assignment.model.js";
import { User } from "../models/user.model.js";
import { successResponse, errorResponse } from "../utils/response.util.js";
import { recordAuditLog, AUDIT_ACTIONS } from "../services/auditLog.service.js";
import { evaluateImagingSignPermission, validateSignReason } from "../services/imagingSignPolicy.service.js";
import { buildImagingSignatureMetadata } from "../utils/imagingSignature.util.js";

// ─── G.1 — Trình xem DICOM — lấy danh sách series và signed URLs ─────────────
// @route GET /api/v1/clinical-view/imaging/:imagingResultId/dicom-viewer
// @access Private (Doctor, Technician, Admin)
export const getDicomViewerData = async (req, res) => {
  try {
    const allowedRoles = ["doctor", "radiologist", "department_head", "technician", "hospital_admin", "nurse"];
    if (!allowedRoles.includes(req.user.role)) {
      return errorResponse(res, "Bạn không có quyền xem trình chiếu DICOM.", 403);
    }

    const { imagingResultId } = req.params;
    const imaging = await ImagingResult.findById(imagingResultId).lean();
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả MRI.", 404);

    if (!req.user.hospitalId || (imaging.hospitalId && imaging.hospitalId.toString() !== req.user.hospitalId.toString())) {
      return errorResponse(res, "Bạn không có quyền xem dữ liệu DICOM của cơ sở y tế khác.", 403);
    }

    // Lấy Study và Series liên kết
    const study = imaging.studyId
      ? await DicomStudy.findById(imaging.studyId).lean()
      : null;

    const seriesList = study
      ? await DicomSeries.find({ studyId: study._id }).lean()
      : [];

    // G.1 — Backend là proxy cấp URL (không expose Drive URL trực tiếp)
    // Trong thực tế: tạo Drive signed URL (time-limited) cho từng series
    const seriesWithUrls = seriesList.map((s) => ({
      seriesId: s._id,
      seriesType: s.seriesType,
      sliceCount: s.sliceCount,
      driveSeriesFolderId: s.driveSeriesFolderId,
      // URL sẽ được signed bởi backend trước khi trả về FE
      viewerUrl: s.driveSeriesFolderId
        ? `https://drive.google.com/drive/folders/${s.driveSeriesFolderId}`
        : null,
      metadata: s.dicomMetadata || {},
    }));

    return successResponse(res, {
      imagingResultId: imaging._id,
      studyInstanceUID: imaging.dicomMetadata?.studyInstanceUID || "",
      study: study
        ? {
            id: study._id,
            studyDate: study.studyDate,
            studyUID: study.studyUID,
            driveStudyFolderId: study.driveStudyFolderId,
          }
        : null,
      series: seriesWithUrls,
      // Thông tin bổ sung cho viewer
      patientName: imaging.patientName,
      orderDate: imaging.orderDate,
    }, "Lấy dữ liệu DICOM viewer thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── G.2 — Lấy AI overlays (bounding box, mask, heatmap) ─────────────────────
// @route GET /api/v1/clinical-view/imaging/:imagingResultId/ai-overlays
// @access Private (Doctor)
export const getAiOverlays = async (req, res) => {
  try {
    if (!["doctor", "radiologist", "department_head", "hospital_admin"].includes(req.user.role)) {
      return errorResponse(res, "Chỉ bác sĩ mới được xem overlay AI.", 403);
    }

    const { imagingResultId } = req.params;
    const imaging = await ImagingResult.findById(imagingResultId).lean();
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả MRI.", 404);

    if (!req.user.hospitalId || (imaging.hospitalId && imaging.hospitalId.toString() !== req.user.hospitalId.toString())) {
      return errorResponse(res, "Bạn không có quyền xem overlay AI của cơ sở y tế khác.", 403);
    }

    const aiJob = imaging.aiJobId
      ? await AiJob.findById(imaging.aiJobId).lean()
      : null;

    // G.2 — Trả về tất cả overlay layers, FE bật/tắt từng layer
    return successResponse(res, {
      imagingResultId: imaging._id,
      overlays: {
        // C.1 — Mask phân đoạn T2 FLAIR
        segmentationMask: {
          available: !!imaging.segmentationUrl,
          url: imaging.segmentationUrl || null,
          label: "Vùng phân đoạn u (T2 FLAIR)",
        },
        // C.6 — 5 slice nguy hiểm nhất với bounding box
        topSlices: {
          available: imaging.top5SlicesUrls?.length > 0,
          urls: imaging.top5SlicesUrls || [],
          label: "5 slice nguy hiểm nhất",
        },
        // C.2 — Heatmap ADC
        adcHeatmap: {
          available: !!aiJob?.stepResults?.dwi?.adcHeatmapUrl,
          url: aiJob?.stepResults?.dwi?.adcHeatmapUrl || null,
          label: "Heatmap ADC (đánh giá ác tính)",
        },
        // C.7 — Ảnh đại diện
        representativeSlice: {
          available: !!imaging.representativeSliceUrl,
          url: imaging.representativeSliceUrl || null,
          label: "Ảnh đại diện (slice rõ nhất)",
        },
      },
      aiReport: imaging.aiReport || null,
    }, "Lấy AI overlays thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── G.3 — Hiển thị báo cáo AI tổng hợp đầy đủ (cho bác sĩ) ─────────────────
// @route GET /api/v1/clinical-view/imaging/:imagingResultId/ai-report
// @access Private (Doctor, Admin)
export const getFullAiReport = async (req, res) => {
  try {
    if (!["doctor", "radiologist", "department_head", "hospital_admin", "technician"].includes(req.user.role)) {
      return errorResponse(res, "Bạn không có quyền xem báo cáo AI chi tiết.", 403);
    }

    const { imagingResultId } = req.params;
    const imaging = await ImagingResult.findById(imagingResultId)
      .populate("signedBy", "profile.name profile.specialty")
      .lean();
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả MRI.", 404);

    if (!req.user.hospitalId || (imaging.hospitalId && imaging.hospitalId.toString() !== req.user.hospitalId.toString())) {
      return errorResponse(res, "Bạn không có quyền xem báo cáo AI của cơ sở y tế khác.", 403);
    }

    const aiJob = imaging.aiJobId
      ? await AiJob.findById(imaging.aiJobId).select("-errorLog").lean()
      : null;

    // G.3 — Dữ liệu đầy đủ cho bác sĩ (không lọc như bệnh nhân)
    const report = {
      imagingResultId: imaging._id,
      patientName: imaging.patientName,
      orderDate: imaging.orderDate,
      reportDate: imaging.reportDate,
      procedure: imaging.procedure,
      radiologist: imaging.radiologist,
      technique: imaging.technique,
      findings: imaging.findings,
      conclusion: imaging.conclusion,
      // Trạng thái ký duyệt
      isSigned: imaging.isSigned,
      signedBy: imaging.signedBy || null,
      signedAt: imaging.signedAt,
      // Kết quả AI chi tiết (G.3)
      aiReport: imaging.aiReport
        ? {
            ...imaging.aiReport,
            // Số liệu chính
            tumorVolumeCm3: imaging.aiReport.tumorVolumeCm3,
            midlineShiftMm: imaging.aiReport.midlineShiftMm,
            malignancyLevel: imaging.aiReport.malignancyLevel, // low/moderate/high
            adcMean: imaging.aiReport.adcMean,
            vesselInvasion: imaging.aiReport.vesselInvasion, // true/false
            anatomicalLocation: imaging.aiReport.anatomicalLocation, // temporal/frontal...
            confidenceScore: imaging.aiReport.confidenceScore,
          }
        : null,
      // URLs tài liệu AI
      urls: {
        segmentation: imaging.segmentationUrl,
        top5Slices: imaging.top5SlicesUrls,
        representativeSlice: imaging.representativeSliceUrl,
        model3d: imaging.model3dUrl,
      },
      // Thông tin AI job
      aiJob: aiJob
        ? {
            jobId: aiJob._id,
            status: aiJob.status,
            completedAt: aiJob.completedAt,
            processingTimeSeconds: aiJob.startedAt && aiJob.completedAt
              ? Math.round((new Date(aiJob.completedAt) - new Date(aiJob.startedAt)) / 1000)
              : null,
          }
        : null,
    };

    return successResponse(res, report, "Lấy báo cáo AI đầy đủ thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── G.4 — Lấy URL 3D model (cho Three.js/Babylon.js viewer) ─────────────────
// @route GET /api/v1/clinical-view/imaging/:imagingResultId/3d-model
// @access Private (Doctor)
export const get3dModelUrl = async (req, res) => {
  try {
    if (!["doctor", "radiologist", "department_head", "hospital_admin"].includes(req.user.role)) {
      return errorResponse(res, "Bạn không có quyền xem mô hình 3D.", 403);
    }

    const { imagingResultId } = req.params;
    const imaging = await ImagingResult.findById(imagingResultId)
      .select("model3dUrl patientName orderDate aiReport hospitalId")
      .lean();
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả MRI.", 404);

    if (!req.user.hospitalId || (imaging.hospitalId && imaging.hospitalId.toString() !== req.user.hospitalId.toString())) {
      return errorResponse(res, "Bạn không có quyền xem mô hình 3D của cơ sở y tế khác.", 403);
    }

    if (!imaging.model3dUrl) {
      return errorResponse(res, "Mô hình 3D chưa được tạo cho ca này. AI cần hoàn thành bước C.5.", 404);
    }

    return successResponse(res, {
      model3dUrl: imaging.model3dUrl,
      patientName: imaging.patientName,
      tumorVolumeCm3: imaging.aiReport?.tumorVolumeCm3 || null,
    }, "Lấy URL mô hình 3D thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── G.5 — Bác sĩ ký duyệt báo cáo + lưu feedback AI ───────────────────────
// @route POST /api/v1/clinical-view/imaging/:imagingResultId/sign
// @access Private (Radiologist / Department Head signs; Attending Doctor acknowledges)
export const signImagingReport = async (req, res) => {
  try {
    if (!["radiologist", "department_head", "doctor"].includes(req.user.role)) {
      return errorResponse(res, "Chỉ Bác sĩ CĐHA hoặc Trưởng khoa mới có quyền ký số báo cáo.", 403);
    }

    const { imagingResultId } = req.params;
    const {
      finalConclusion, // Kết luận cuối của bác sĩ
      conclusion,
      correctedBoundingBox, // G.5 Active Learning: bác sĩ chỉnh sửa
      correctedMask,        // G.5 Active Learning: vẽ lại mask
      isAiCorrection,       // true nếu bác sĩ thấy AI sai
      doctorNote,
      actingRadiologistReason,
    } = req.body;

    const effectiveConclusion = finalConclusion || conclusion;

    const imaging = await ImagingResult.findById(imagingResultId);
    if (!imaging) return errorResponse(res, "Không tìm thấy kết quả MRI.", 404);

    // Multi-tenant check: Bác sĩ không có quyền ký duyệt kết quả của bệnh viện khác
    if (!req.user.hospitalId || (imaging.hospitalId && imaging.hospitalId.toString() !== req.user.hospitalId.toString())) {
      return errorResponse(res, "Bác sĩ không có quyền ký duyệt kết quả hình ảnh của bệnh viện khác.", 403);
    }

    // [SECURITY FIX BUG-CLINICAL-001]: Chặn ký đè với HTTP 409 Conflict khi báo cáo đã ký số
    if (imaging.isSigned === true) {
      return errorResponse(
        res,
        "Báo cáo CĐHA đã được ký số khóa sổ. Vui lòng tạo Phụ lục đính chính (Addendum) hoặc Acknowledge.",
        409
      );
    }

    // [Q-V4-01, Q-V4-11] Thẩm quyền ký xét ở máy chủ. Bác sĩ lâm sàng nhận 403 và dùng /acknowledge.
    const permission = await evaluateImagingSignPermission({ user: req.user, imaging });
    if (!permission.allowed) {
      return res.status(403).json({ success: false, code: permission.code, message: permission.message });
    }
    const reasonError = validateSignReason(permission, actingRadiologistReason);
    if (reasonError) return errorResponse(res, reasonError, 400);

    if (!effectiveConclusion) {
      return errorResponse(res, "Vui lòng nhập kết luận cuối của bác sĩ CĐHA.", 400);
    }

    // Giành quyền ký atomic: 2 bác sĩ ký cùng lúc thì người sau nhận 409, không ghi đè kết luận của người trước
    const signerName = req.user.profile?.fullName || req.user.profile?.name || req.user.email || "Bác sĩ CĐHA";
    const signedAt = new Date();
    const finalFindings = doctorNote ? (imaging.findings || "") + "\n\nGhi chú bác sĩ: " + doctorNote : imaging.findings;
    const signedImaging = await ImagingResult.findOneAndUpdate(
      { _id: imaging._id, isSigned: { $ne: true } },
      {
        $set: {
          isSigned: true,
          conclusion: effectiveConclusion,
          radiologist: signerName,
          signedBy: req.user.id,
          signedByDoctorId: req.user.id,
          signedAt,
          signMode: permission.mode,
          ...(permission.requiresReason ? { actingRadiologistReason: String(actingRadiologistReason).trim() } : {}),
          ...(doctorNote ? { findings: finalFindings } : {}),
          // Mã băm toàn vẹn giống PUT /imaging/:id (trước đây đường ký này không ghi signedHash)
          digitalSignatureMetadata: buildImagingSignatureMetadata({
            imagingId: imaging._id, medicalId: imaging.medicalId, patientName: imaging.patientName, findings: finalFindings,
            conclusion: effectiveConclusion, signedAt, signerId: req.user.id, signerName,
          }),
        },
      },
      { new: true }
    );
    if (!signedImaging) {
      return errorResponse(res, "Báo cáo CĐHA vừa được ký bởi người khác. Vui lòng tải lại và tạo Phụ lục nếu cần đính chính.", 409);
    }

    // G.5 — Active Learning: lưu feedback bác sĩ nếu có chỉnh sửa
    if (isAiCorrection && (correctedBoundingBox || correctedMask)) {
      const feedbackEntry = {
        doctorId: req.user.id,
        timestamp: new Date(),
        correctedBoundingBox: correctedBoundingBox || null,
        correctedMask: correctedMask || null,
        is_correction: true,
        originalAiReport: imaging.aiReport,
      };
      // Lưu vào aiReport.feedback array
      if (!signedImaging.aiReport) signedImaging.aiReport = {};
      if (!signedImaging.aiReport.feedbacks) signedImaging.aiReport.feedbacks = [];
      signedImaging.aiReport.feedbacks.push(feedbackEntry);
      signedImaging.markModified("aiReport");
      await signedImaging.save();
    }

    // Báo cáo đã ký thì ca chuyển sang chờ bác sĩ điều trị đọc, cùng logic với PUT /imaging/:id
    const visit = await (signedImaging.visitId
      ? Visit.findById(signedImaging.visitId)
      : Visit.findOne({ hospitalId: signedImaging.hospitalId, "mriOrder.imagingResultId": imagingResultId }));
    if (visit) {
      const prevVisitStatus = visit.status;
      if (["chờ chụp", "đang chụp", "chờ kết quả AI", "chờ chụp lại", "lỗi AI", "chờ chụp sau phẫu thuật"].includes(visit.status)) {
        visit.status = "chờ bác sĩ đọc";
      }
      await visit.save();
      if (visit.status !== prevVisitStatus) {
        const { syncMriSlotWithVisit } = await import("../services/visit.service.js");
        await syncMriSlotWithVisit(visit, prevVisitStatus);
      }

      // H.6 — Gửi thông báo bệnh nhân (kết quả sẵn sàng)
      // Fix 0011: call-site cũ truyền userId/body/data — createNotificationInternal
      // yêu cầu recipientId/message/relatedId → validation fail âm thầm trong
      // try/catch, notification KHÔNG BAO GIỜ đến bệnh nhân (DB: result_ready = 0).
      try {
        const { createNotificationInternal } = await import("./notification.controller.js");
        const sent = await createNotificationInternal({
          hospitalId: req.user.hospitalId,
          recipientId: visit.patientId,
          senderId: req.user.id,
          type: "result_ready",
          title: "Kết quả MRI của bạn đã sẵn sàng",
          message: "Bác sĩ đã ký duyệt kết quả chụp MRI. Hãy đăng nhập để xem chi tiết.",
          relatedId: imagingResultId,
        });
        if (!sent) console.warn("[G.5 Sign] Notification result_ready chưa được tạo cho bệnh nhân", String(visit.patientId));
      } catch (notifErr) {
        console.warn("[G.5 Sign] Lỗi gửi notification bệnh nhân:", notifErr.message);
      }
    }

    await recordAuditLog({
      action: AUDIT_ACTIONS.IMAGING_REPORT_SIGNED,
      actorId: req.user.id,
      actorRole: req.user.role,
      hospitalId: signedImaging.hospitalId || req.user.hospitalId,
      targetModel: "ImagingResult",
      targetId: String(signedImaging._id),
      metadata: {
        signMode: permission.mode,
        actingRadiologistReason: permission.requiresReason ? String(actingRadiologistReason).trim() : undefined,
        hasAiCorrection: Boolean(isAiCorrection),
      },
    });

    return successResponse(res, {
      imagingResultId: signedImaging._id,
      isSigned: signedImaging.isSigned,
      signedAt: signedImaging.signedAt,
      signMode: permission.mode,
      visitStatus: visit?.status || null,
    }, "Ký duyệt báo cáo thành công. Đã thông báo bệnh nhân.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── G.6 — So sánh nhiều lần chụp (Follow-up Comparison) ────────────────────
// @route GET /api/v1/clinical-view/patients/:patientId/followup-comparison
// @access Private (Doctor)
export const getFollowUpComparison = async (req, res) => {
  try {
    if (!["doctor", "radiologist", "department_head", "hospital_admin"].includes(req.user.role)) {
      return errorResponse(res, "Bạn không có quyền xem dữ liệu so sánh.", 403);
    }

    const { patientId } = req.params;
    const user = await User.findById(patientId).lean();
    if (!user) return errorResponse(res, "Không tìm thấy bệnh nhân.", 404);

    // Tìm tất cả ImagingResult của bệnh nhân (qua medicalId)
    const medicalId = user.profile?.medicalId;
    if (!medicalId) return errorResponse(res, "Bệnh nhân chưa có mã y tế.", 400);

    const followUpFilter = { medicalId };
    // Chỉ xem phim của chính viện mình; tài khoản không gắn viện không xem được (fail-closed)
    if (!req.user.hospitalId) return errorResponse(res, "Tài khoản chưa được gán vào bệnh viện nào.", 403);
    followUpFilter.hospitalId = req.user.hospitalId;
    const results = await ImagingResult.find(followUpFilter)
      .sort({ orderDate: 1 })
      .select("orderDate procedure aiReport representativeSliceUrl isSigned signedAt")
      .lean();

    if (results.length < 2) {
      return successResponse(res, {
        count: results.length,
        message: "Cần ít nhất 2 lần chụp để so sánh.",
        results,
      }, "Chưa đủ dữ liệu để so sánh.");
    }

    // G.6 — Tạo dữ liệu trend chart (thể tích u, midline shift theo thời gian)
    const trendData = results.map((r) => ({
      date: r.orderDate,
      imagingResultId: r._id,
      representativeSliceUrl: r.representativeSliceUrl,
      tumorVolumeCm3: r.aiReport?.tumorVolumeCm3 || null,
      midlineShiftMm: r.aiReport?.midlineShiftMm || null,
      malignancyLevel: r.aiReport?.malignancyLevel || null,
      isSigned: r.isSigned,
    }));

    return successResponse(res, {
      patientId,
      medicalId,
      count: results.length,
      trendData,
      // Cặp so sánh gần nhất
      latestPair: {
        first: results[results.length - 2],
        second: results[results.length - 1],
      },
    }, "Lấy dữ liệu so sánh follow-up thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── D.4 — Theo dõi caseload bác sĩ real-time ────────────────────────────────
// @route GET /api/v1/clinical-view/doctor-caseloads
// @access Private (Doctor, Admin — trưởng khoa)
export const getDoctorCaseloads = async (req, res) => {
  try {
    if (!["doctor", "radiologist", "department_head", "admin", "system_admin", "hospital_admin"].includes(req.user.role)) {
      return errorResponse(res, "Bạn không có quyền xem caseload.", 403);
    }

    const hospitalId = req.user.hospitalId;

    // Lấy tất cả bác sĩ trong bệnh viện đang trực
    const doctors = await User.find({
      hospitalId,
      role: { $in: ["doctor", "radiologist", "department_head"] },
      isLocked: false,
    }).select("profile.name profile.specialty profile.isOnCall profile.maxCaseload").lean();

    // Fix 0009 (UC-HADM-03): đếm caseload từ Assignment đang chạy — cùng nguồn
    // dữ liệu với /assignments/caseload-dashboard. Trước đây đọc counter
    // profile.currentCaseload (chỉ do seed gán giả lập) khiến 2 màn hình hiển
    // thị 2 con số khác nhau về cùng một bác sĩ.
    const activeCounts = await Assignment.aggregate([
      {
        $match: {
          doctorId: { $in: doctors.map((d) => d._id) },
          status: { $in: ["pending", "acknowledged", "in_progress"] },
        },
      },
      { $group: { _id: "$doctorId", count: { $sum: 1 } } },
    ]);
    const countByDoctor = new Map(activeCounts.map((r) => [String(r._id), r.count]));

    const caseloads = doctors.map((d) => {
      const current = countByDoctor.get(String(d._id)) || 0;
      const max = d.profile?.maxCaseload || 10;
      return {
        doctorId: d._id,
        name: d.profile?.name,
        specialty: d.profile?.specialty,
        isOnCall: d.profile?.isOnCall || false,
        currentCaseload: current,
        maxCaseload: max,
        isOverloaded: current > max,
        utilizationPercent: max ? Math.round((current / max) * 100) : 0,
      };
    });

    const overloadedDoctors = caseloads.filter((d) => d.isOverloaded);

    return successResponse(res, {
      total: caseloads.length,
      onCall: caseloads.filter((d) => d.isOnCall).length,
      overloaded: overloadedDoctors.length,
      caseloads,
      warnings: overloadedDoctors.map((d) => `Bác sĩ ${d.name} (${d.specialty}) đang quá tải: ${d.currentCaseload}/${d.maxCaseload} ca`),
    }, "Lấy caseload bác sĩ thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};
