import mongoose from "mongoose";
import { Visit } from "../models/visit.model.js";
import { User } from "../models/user.model.js";
import { Invoice } from "../models/invoice.model.js";
import { Hospital } from "../models/hospital.model.js";
import { buildServiceItems, hasVitals } from "../modules/billing/servicePricing.util.js";
import { createNotificationInternal } from "./notification.controller.js";
import { ConsentForm } from "../models/consentForm.model.js";
import { syncVisitVitals } from "../services/vitalSign.service.js";
import { ensureContrastConsentForVisit, CONTRAST_PROCEDURE, contrastConsentPending, contrastRiskBlockMessage, CONTRAST_UNSIGNED_MESSAGE } from "../services/contrastConsent.service.js";
import { getDayRangeVN } from "../utils/date.util.js";
import { checkPatientTenancy } from "../utils/tenancy.util.js";
import { buildVisitPrescriptionFilter } from "../utils/prescriptionScope.util.js";
import { resolvePatientNotificationEmail, sendVisitCreatedEmail } from "../services/email.service.js";
import {
  submitMriSafetyCheckService,
  requestMriRescanService,
  cancelMriOrderService,
  assertPaymentGateOpen,
  shouldEnforcePaymentGate,
  syncMriSlotWithVisit,
  parseEgfrInput, ensureMriInvoice } from "../services/visit.service.js";
import { Task } from "../models/task.model.js";
import { evaluateVitalSigns } from "../services/vitalsSafety.service.js";
import { evaluatePreScreening, sanitizePreScreening } from "../services/preScreening.service.js";
import { recordAuditLog, AUDIT_ACTIONS } from "../services/auditLog.service.js";
import { putFile } from "../services/storage/storageService.js";
import { getMriRoomBlockMessage } from "../services/mriRoomGuard.service.js";
import { MriSlot } from "../modules/hospital/models/mriSlot.model.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { HospitalBed } from "../modules/hospital/models/hospitalBed.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";
import { publishQueueEvent } from "../services/queueEvents.service.js";
import { allocateVisitQueueNumber, autoServePatientTicket } from "../services/queueTicket.service.js";
import { syncWorkflowTasks } from "./task.controller.js";


// @desc    Lấy danh sách nhân viên (Bác sĩ, Điều dưỡng) cho bệnh viện hiện tại
// @route   GET /api/v1/visits/staff
// @access  Private
export const getStaff = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) {
      return res.status(403).json({ message: "Bạn chưa được gán vào bệnh viện nào." });
    }

    const [doctorsList, nurses, dbTechnicians, radiologists] = await Promise.all([
      User.find({ hospitalId, role: { $in: ["doctor", "department_head"] } }).select("profile email role departmentId").lean(),

      User.find({ hospitalId, role: { $in: ["nurse", "receptionist"] } }).select("profile email role"),
      User.find({ hospitalId, role: "technician" }).select("profile email role"),
      User.find({ hospitalId, role: "radiologist" }).select("profile email role departmentId").lean(),
    ]);

    // [TIMEZONE FIX]: Tối ưu hóa gom nhóm theo múi giờ Việt Nam (Asia/Ho_Chi_Minh +07:00)
    const { startOfDay } = getDayRangeVN();

    const hospObjId = mongoose.Types.ObjectId.isValid(hospitalId)
      ? new mongoose.Types.ObjectId(hospitalId)
      : hospitalId;

    const queueAgg = await Visit.aggregate([
      {
        $match: {
          hospitalId: hospObjId,
          status: { $in: ["đang chờ", "đang khám"] },
          createdAt: { $gte: startOfDay },
          doctorId: { $ne: null }
        }
      },
      {
        $group: {
          _id: "$doctorId",
          queueSize: { $sum: 1 }
        }
      }
    ]);

    const queueMap = new Map(queueAgg.map(item => [item._id.toString(), item.queueSize]));

    const doctors = doctorsList.map(doc => ({
      ...doc,
      queueSize: queueMap.get(doc._id.toString()) || 0
    }));

    // Bác sĩ kiêm KTV nếu bệnh viện không có KTV chuyên biệt
    const technicians = dbTechnicians.length > 0 ? dbTechnicians : doctors;

    res.status(200).json({ doctors, nurses, technicians, radiologists });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};


// @desc    Lễ tân tạo lượt khám mới
// @route   POST /api/v1/visits
// @access  Private (Receptionist)
export const createVisit = async (req, res) => {
  try {
    const { patientId, doctorId, nurseId, reason, visitType, priority, clinicRoom } = req.body;
    const hospitalId = req.user.hospitalId;

    if (!hospitalId) {
      return res.status(403).json({ message: "Bạn chưa được gán vào bệnh viện nào." });
    }

    if (!patientId || !doctorId || !nurseId) {
      return res.status(400).json({ message: "Vui lòng cung cấp bệnh nhân, bác sĩ và điều dưỡng." });
    }
    if (!String(reason || "").trim()) {
      return res.status(400).json({ message: "Vui lòng nhập lý do khám (bước 4) trước khi tạo lượt khám." });
    }

    // UC-REC-04: bệnh nhân phải có email để nhận thông báo lượt khám / dời lịch chụp / hoàn tiền (ca cấp cứu bổ sung sau)
    const patientDoc = await User.findOne({ _id: patientId, role: "patient" })
      .select("email profile.notificationEmail profile.email profile.name profile.fullName")
      .lean();
    if (!patientDoc) return res.status(404).json({ message: "Không tìm thấy bệnh nhân." });
    const notifyEmail = resolvePatientNotificationEmail(patientDoc);
    if (priority !== "khẩn cấp" && !notifyEmail) {
      return res.status(400).json({
        code: "PATIENT_EMAIL_REQUIRED",
        message: "Bệnh nhân chưa có email nhận thông báo. Vui lòng cập nhật email ở bước 1 trước khi tạo lượt khám.",
      });
    }

    // [TIMEZONE FIX]: Kiểm tra giới hạn bệnh nhân theo mốc ngày Việt Nam (GMT+7)
    const { startOfDay, endOfDay } = getDayRangeVN();

    // Một bệnh nhân chỉ có 1 lượt khám đang xử lý: còn lượt chưa kết thúc (bất kể ngày nào) thì không tạo thêm
    const openVisit = await Visit.findOne({
      hospitalId,
      patientId,
      isDeleted: { $ne: true },
      status: { $nin: ["hoàn tất", "đã đóng", "đã hủy", "no_show"] },
    }).sort({ createdAt: 1 }).populate("doctorId", "profile.name").lean();
    if (openVisit) {
      const ticket = openVisit.queueNumber ? ` (số ${openVisit.priority === "khẩn cấp" ? "CC-" : "#"}${String(openVisit.queueNumber).padStart(3, "0")})` : "";
      const at = new Date(openVisit.createdAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" });
      return res.status(409).json({
        code: "PATIENT_ALREADY_IN_QUEUE",
        message: `Bệnh nhân đang trong hàng chờ${ticket} — trạng thái "${openVisit.status}", tiếp nhận lúc ${at}${openVisit.doctorId?.profile?.name ? `, BS. ${openVisit.doctorId.profile.name}` : ""}. Không tạo thêm lượt khám — vui lòng tiếp tục xử lý lượt hiện tại.`,
        activeVisitId: openVisit._id,
      });
    }

    const [visitCountToday, hospital] = await Promise.all([
      Visit.countDocuments({
        hospitalId,
        createdAt: { $gte: startOfDay, $lte: endOfDay },
        isDeleted: { $ne: true }
      }),
      Hospital.findById(hospitalId)
    ]);

    const maxPatients = hospital?.pricing?.maxPatients ?? 50;
    if (visitCountToday >= maxPatients) {
      return res.status(400).json({ message: `Đã đạt số lượng bệnh nhân tối đa trong ngày (${maxPatients} bệnh nhân)!` });
    }

    // Cấp số thứ tự lượt khám nguyên tử theo bệnh viện + ngày (tránh trùng khi 2 quầy bấm cùng lúc)
    const nextQueueNumber = await allocateVisitQueueNumber(hospitalId, { startOfDay, endOfDay });

    const visit = new Visit({
      hospitalId,
      patientId,
      doctorId,
      nurseId,
      reason,
      visitType: visitType || "Ngoại trú",
      // UC-REC-03: cờ ưu tiên (Thường / Cấp cứu) + phòng khám + số thứ tự trong ngày
      priority: priority === "khẩn cấp" ? "khẩn cấp" : "trung bình",
      clinicRoom: String(clinicRoom || "Phòng khám Chuyên khoa Thần kinh").trim(),
      queueNumber: nextQueueNumber,
      status: "đang chờ"
    });

    await visit.save();

    // Mức "khẩn cấp" được miễn cổng viện phí. Không chặn ở tiếp nhận vì không được chậm cấp cứu, nhưng phải có vết để hậu kiểm.
    if (visit.priority === "khẩn cấp") {
      await recordAuditLog({
        action: AUDIT_ACTIONS.VISIT_EMERGENCY_FLAGGED,
        actorId: req.user.id,
        actorRole: req.user.role,
        hospitalId,
        targetModel: "Visit",
        targetId: String(visit._id),
        metadata: { reason: reason || "" },
      });
    }

    // ── Tạo task quy trình + tự động khép số thứ tự online + thông báo bác sĩ/điều dưỡng + tên bác sĩ (chạy song song) ──
    const patientName = patientDoc?.profile?.name || patientDoc?.profile?.fullName || "Bệnh nhân";
    const [, servedTicket, , , doctorDoc] = await Promise.all([
      import("./task.controller.js")
        .then(({ createTasksForVisit }) => createTasksForVisit(visit._id, hospitalId))
        .catch((taskErr) => {
          console.warn("⚠️ Không thể tự động tạo task quy trình:", taskErr.message);
          return null;
        }),
      autoServePatientTicket(patientId, hospitalId).catch((ticketErr) => {
        console.warn("⚠️ Không thể tự động cập nhật số thứ tự online thành served:", ticketErr.message);
        return null;
      }),
      createNotificationInternal({
        hospitalId,
        recipientId: doctorId,
        senderId: req.user.id,
        type: "new_visit",
        title: "🩺 Lượt khám mới",
        message: `Bệnh nhân ${patientName} đang ở hàng đợi của bạn. Lý do khám: "${reason || 'Kiểm tra thần kinh'}".`,
        relatedId: visit._id,
      }).catch((notifErr) => {
        console.warn("⚠️ Không thể gửi thông báo bác sĩ khi tạo lượt khám:", notifErr.message);
        return null;
      }),
      createNotificationInternal({
        hospitalId,
        recipientId: nurseId,
        senderId: req.user.id,
        type: "new_visit",
        title: "🏥 Phân công hỗ trợ khám",
        message: `Hỗ trợ bác sĩ khám bệnh nhân ${patientName}. Chuẩn bị đo sinh hiệu khi bệnh nhân vào phòng.`,
        relatedId: visit._id,
      }).catch((notifErr) => {
        console.warn("⚠️ Không thể gửi thông báo điều dưỡng khi tạo lượt khám:", notifErr.message);
        return null;
      }),
      User.findById(doctorId).select("profile.name").lean().catch(() => null),
    ]);

    // Email xác nhận số thứ tự (không chặn phản hồi nếu gửi lỗi / chưa cấu hình SMTP)
    const emailSent = await sendVisitCreatedEmail({
      toEmail: notifyEmail,
      patientName: patientDoc.profile?.name || patientDoc.profile?.fullName || "Quý bệnh nhân",
      queueNumber: visit.queueNumber,
      priority: visit.priority,
      clinicRoom: visit.clinicRoom,
      doctorName: doctorDoc?.profile?.name,
      createdAt: visit.createdAt,
    }).catch(() => false);

    publishQueueEvent(hospitalId, { type: "visit.created" });
    res.status(201).json({
      message: "Tạo lượt khám thành công",
      visit,
      emailSent,
      servedQueueTicketNumber: servedTicket?.number || null,
    });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Lấy danh sách công việc của tôi
// @route   GET /api/v1/visits/my-queue
// @access  Private (Doctor, Nurse, Technician, Receptionist)
export const getMyQueue = async (req, res) => {
  try {
    const { role, id, hospitalId } = req.user;
    
    if (!hospitalId) {
      return res.status(403).json({ message: "Bạn chưa được gán vào bệnh viện nào." });
    }

    let filter = { hospitalId };
    
    // [TIMEZONE FIX]: Chuẩn hóa mốc 00:00:00 theo múi giờ Việt Nam (Asia/Ho_Chi_Minh GMT+7)
    const { startOfDay } = getDayRangeVN();

    if (role === "doctor") {
      // Bác sĩ kiêm KTV: thấy lượt khám của mình HOẶC lượt khám MRI / Tumor Board
      filter.$or = [
        { doctorId: id },
        { 
          status: { $in: ["chờ chụp", "chờ chụp lại", "chờ chụp sau phẫu thuật", "đang chụp", "chờ kết quả AI", "lỗi AI", "chờ bác sĩ đọc", "chờ hội chẩn", "chờ nhập viện", "tái khám định kỳ", "hoàn tất"] },
          "mriOrder.orderedAt": { $exists: true }
        }
      ];
    } else if (role === "radiologist") {
      // Bác sĩ CĐHA (Khoa CĐHA): đọc phim MRI & kết quả AI, và ca chờ chụp có bảng kiểm chưa đạt cần xác nhận an toàn
      // Dùng $and để nhánh ?today=true bên dưới (ghi đè filter.$or) không làm mất giới hạn này
      filter.$and = [{ $or: [
        { status: { $in: ["đang chụp", "chờ kết quả AI", "lỗi AI", "chờ bác sĩ đọc", "chờ hội chẩn", "hoàn tất"] } },
        { status: { $in: MRI_WAITING_STATUSES }, "mriSafetyChecklist.isScreened": true, "mriSafetyChecklist.passed": false },
      ] }];
      filter["mriOrder.orderedAt"] = { $exists: true };
    } else if (role === "department_head") {
      // Trưởng khoa Ung thư Não: giám sát toàn khoa + hội chẩn Tumor Board + ca nguy kịch
      filter.$or = [
        { doctorId: id },
        { status: { $in: ["đang chờ", "đang khám", "chờ chụp", "chờ chụp lại", "chờ chụp sau phẫu thuật", "đang chụp", "chờ kết quả AI", "lỗi AI", "chờ bác sĩ đọc", "chờ hội chẩn", "chờ nhập viện", "tái khám định kỳ", "hoàn tất"] } }
      ];
    } else if (role === "nurse") {
      // Điều dưỡng kiêm Lễ tân: Thấy lượt khám đang chờ khám (vai trò ĐD) HOẶC tất cả trong ngày (vai trò Lễ tân)
      // [LOGIC-04 FIX] Thêm hospitalId vào cả hai mệnh đề của OR để tránh lấy dữ liệu chéo tenant
      filter.$or = [
        { nurseId: id, status: "đang chờ", hospitalId: req.user.hospitalId },
        { createdAt: { $gte: startOfDay }, hospitalId: req.user.hospitalId }
      ];
    } else if (role === "technician") {
      filter.hospitalId = req.user.hospitalId;
      filter.$or = [
        { technicianId: id },
        { 
          technicianId: { $in: [null, undefined] },
          status: { $in: ["chờ chụp", "chờ chụp lại", "chờ chụp sau phẫu thuật"] }
        }
      ];
      filter.status = { $in: ["chờ chụp", "chờ chụp lại", "chờ chụp sau phẫu thuật", "đang chụp", "chờ kết quả AI", "lỗi AI", "chờ bác sĩ đọc", "hoàn tất"] };
    }

    // Lễ tân hoặc Admin lấy hết theo hospitalId nhưng giới hạn trong ngày hôm nay để tránh quá tải
    if (["receptionist", "admin", "system_admin", "hospital_admin"].includes(role) || req.query.today === "true") {
      // Mọi lượt còn cần xử lý (bất kể ngày) + lượt đã kết thúc trong hôm nay
      const dayOr = [
        { createdAt: { $gte: startOfDay } },
        { status: { $nin: ["hoàn tất", "đã đóng", "đã hủy", "no_show"] } },
      ];
      if (filter.$or) {
        filter.$and = [...(filter.$and || []), { $or: filter.$or }, { $or: dayOr }];
        delete filter.$or;
      } else if (filter.$and) {
        filter.$and.push({ $or: dayOr });
      } else {
        filter.$or = dayOr;
      }
    }

    if (req.query.status) {
      filter.status = req.query.status;
    }

    const [visits, hospitalDoc] = await Promise.all([
      Visit.find(filter)
        .populate("patientId", "email profile")
        .populate("doctorId", "profile.name")
        .populate("nurseId", "profile.name")
        .populate("technicianId", "profile.name")
        .populate("invoiceId", "status totalAmount patientPayAmount paidAmount items paymentMethod billingType bhytInfo paidAt")
        .populate(
          "mriOrder.imagingResultId",
          "aiStatus isSigned imagingType aiReport.class_name aiReport.confidence aiReport.predicted_class aiReport.tumorType"
        )
        .sort({ createdAt: -1 })
        .lean(),
      hospitalId
        ? Hospital.findById(hospitalId).select("billingPolicy.partialPaymentDebtThreshold").lean()
        : Promise.resolve(null),
    ]);
    const partialPaymentDebtThreshold = Number(hospitalDoc?.billingPolicy?.partialPaymentDebtThreshold || 0);
    if (partialPaymentDebtThreshold > 0) {
      for (const v of visits) v.partialPaymentDebtThreshold = partialPaymentDebtThreshold;
    }

    // UC-PAT-06 + Lịch chụp + Hóa đơn MRI: gộp chung 1 Promise.all thay vì đợi nối tiếp
    const contrastVisitIds = visits.filter((v) => v.mriOrder?.withContrast).map((v) => v._id);
    const mriVisitIds = visits.filter((v) => v.mriOrder?.orderedAt).map((v) => v._id);
    if (contrastVisitIds.length || mriVisitIds.length) {
      const [consents, mriSlots, mriInvoices] = await Promise.all([
        contrastVisitIds.length
          ? ConsentForm.find({ visitId: { $in: contrastVisitIds }, hospitalId, procedureName: CONTRAST_PROCEDURE })
              .select("visitId patientChecklistAt patientSigned patientSignedAt patientSignature patientSignatureKind patientSignatureSvg riskLevel isBlockedByChecklist isDoctorOverridden doctorOverrideReason allergyChecklist")
              .lean()
          : Promise.resolve([]),
        mriVisitIds.length
          ? MriSlot.find({ visitId: { $in: mriVisitIds }, hospitalId, status: { $in: ["booked", "in_progress"] } })
              .sort({ startTime: -1 })
              .populate("roomId", "name status location")
              .select("visitId roomId startTime endTime status priority")
              .lean()
          : Promise.resolve([]),
        mriVisitIds.length
          ? Invoice.find({ visitId: { $in: mriVisitIds }, hospitalId, "items.type": "mri", status: { $ne: "hủy" } })
              .sort({ createdAt: -1 })
              .select("visitId status totalAmount patientPayAmount paidAmount items paymentMethod billingType bhytInfo paidAt")
              .lean()
          : Promise.resolve([]),
      ]);

      if (contrastVisitIds.length) {
        const byVisit = new Map(consents.map((c) => [String(c.visitId), c]));
        for (const v of visits) if (v.mriOrder?.withContrast) v.contrastConsent = byVisit.get(String(v._id)) || null;
      }

      if (mriVisitIds.length) {
        const slotByVisit = new Map();
        for (const s of mriSlots) {
          const key = String(s.visitId);
          if (!slotByVisit.has(key)) slotByVisit.set(key, s);
        }
        const mriInvByVisit = new Map();
        for (const inv of mriInvoices) {
          const key = String(inv.visitId);
          if (!mriInvByVisit.has(key)) mriInvByVisit.set(key, inv);
        }
        for (const v of visits) {
          if (!v.mriOrder?.orderedAt) continue;
          const key = String(v._id);
          v.mriSlot = slotByVisit.get(key) || null;
          // Ưu tiên hóa đơn MRI mới nhất (khớp assertPaymentGateOpen khi hóa đơn khám đã thu trước)
          const mriInv = mriInvByVisit.get(key);
          if (mriInv) v.invoiceId = mriInv;
        }
      }
    }

    res.status(200).json({ visits, billingPolicy: { partialPaymentDebtThreshold } });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Điều dưỡng gọi bệnh nhân vào phòng đo sinh hiệu / đánh dấu vắng mặt (UC-NUR-01)
// @route   PUT /api/v1/visits/:id/call-vitals   body: { action: "call" | "missed", room? }
// @access  Private (Nurse)
export const callPatientForVitals = async (req, res) => {
  try {
    const { action = "call", room } = req.body || {};
    if (!["call", "missed"].includes(action)) {
      return res.status(400).json({ message: "Hành động không hợp lệ." });
    }

    const visit = await Visit.findById(req.params.id);
    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám" });
    if (String(visit.hospitalId) !== String(req.user.hospitalId)) {
      return res.status(403).json({ message: "Không có quyền thao tác lượt khám này." });
    }
    if (visit.status !== "đang chờ" || visit.vitals?.measuredAt) {
      return res.status(400).json({ message: "Bệnh nhân này đã được đo sinh hiệu hoặc không còn ở hàng chờ tiếp đón." });
    }

    const call = visit.vitalsCall || {};
    if (action === "call") {
      visit.vitalsCall = {
        status: "called",
        callCount: (call.callCount || 0) + 1,
        room: String(room || call.room || "Phòng đo sinh hiệu").trim(),
        calledAt: new Date(),
        calledBy: req.user.id,
      };
    } else {
      visit.vitalsCall = { ...(call.toObject ? call.toObject() : call), status: "missed" };
    }
    await visit.save();

    if (action === "call") {
      try {
        await createNotificationInternal({
          hospitalId: visit.hospitalId,
          recipientId: visit.patientId,
          senderId: req.user.id,
          type: "other",
          title: "📣 Mời vào đo sinh hiệu",
          message: `Mời bạn vào ${visit.vitalsCall.room} để đo sinh hiệu (mạch, huyết áp, nhiệt độ, SpO2).`,
          relatedId: visit._id,
        });
      } catch (notifErr) {
        console.warn("⚠️ Không thể gửi thông báo gọi bệnh nhân:", notifErr.message);
      }
    }

    const populated = await Visit.findById(visit._id)
      .populate("patientId", "email profile")
      .populate("doctorId", "profile.name")
      .lean();
    publishQueueEvent(visit.hospitalId, { type: "visit.updated" });
    res.status(200).json({
      message: action === "call" ? "Đã gọi bệnh nhân vào đo sinh hiệu." : "Đã đánh dấu bệnh nhân vắng mặt.",
      visit: populated,
    });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Điều dưỡng ghi sàng lọc sơ bộ dị ứng & chống chỉ định cho bác sĩ (UC-NUR-03)
// @route   PUT /api/v1/visits/:id/pre-screening
// @access  Private (Nurse)
export const savePreScreening = async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id);
    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám" });
    if (String(visit.hospitalId) !== String(req.user.hospitalId)) {
      return res.status(403).json({ message: "Không có quyền thao tác lượt khám này." });
    }
    if (["đã đóng", "đã hủy"].includes(visit.status)) {
      return res.status(400).json({ message: "Lượt khám đã đóng, không thể sàng lọc." });
    }

    const data = sanitizePreScreening(req.body);
    const evaluation = evaluatePreScreening(data);
    const nurse = await User.findById(req.user.id).select("profile").lean();

    visit.preScreening = {
      ...data,
      screened: true,
      riskLevel: evaluation.riskLevel,
      flags: evaluation.flags,
      screenedAt: new Date(),
      screenedBy: req.user.id,
      screenedByName: nurse?.profile?.name || nurse?.profile?.fullName || "Điều dưỡng",
    };
    await visit.save();

    // Có nguy cơ → báo bác sĩ phụ trách ngay để chú ý khi khám / chỉ định cản quang
    if (evaluation.riskLevel !== "none" && visit.doctorId) {
      try {
        const patient = await User.findById(visit.patientId).select("profile").lean();
        await createNotificationInternal({
          hospitalId: visit.hospitalId,
          recipientId: visit.doctorId,
          senderId: req.user.id,
          type: "other",
          title: evaluation.riskLevel === "high" ? "⚠️ Cảnh báo chống chỉ định" : "Lưu ý dị ứng / tiền sử",
          message: `Bệnh nhân ${patient?.profile?.name || patient?.profile?.fullName || ""}: ${evaluation.flags.join("; ")}.`,
          relatedId: visit._id,
        });
      } catch (notifErr) {
        console.warn("⚠️ Không thể báo bác sĩ về kết quả sàng lọc:", notifErr.message);
      }
    }

    res.status(200).json({ message: "Đã lưu sàng lọc vào bệnh án.", preScreening: visit.preScreening });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Lấy kết quả sàng lọc gần nhất + lịch sử của 1 bệnh nhân (hiện trong bệnh án)
// @route   GET /api/v1/visits/pre-screening/latest?patientId=
// @access  Private (Nurse, Doctor, Technician, Hospital admin)
export const getPatientPreScreening = async (req, res) => {
  try {
    const raw = typeof req.query.patientId === "string" ? req.query.patientId.trim() : "";
    if (!raw) {
      return res.status(400).json({ message: "Thiếu hoặc sai mã bệnh nhân." });
    }
    // Nhận cả ObjectId lẫn mã y tế (BN...) như thẻ an toàn trên màn bệnh án gửi; kiểm tra quyền theo viện
    let patientId = raw;
    if (!mongoose.Types.ObjectId.isValid(raw)) {
      const patient = await checkPatientTenancy(raw, req.user);
      if (!patient) return res.status(404).json({ message: "Không tìm thấy bệnh nhân thuộc bệnh viện của bạn." });
      patientId = String(patient._id);
    }
    const visits = await Visit.find({
      hospitalId: req.user.hospitalId,
      patientId,
      "preScreening.screened": true,
    })
      .select("preScreening reason createdAt")
      .sort({ "preScreening.screenedAt": -1 })
      .limit(5)
      .lean();
    const history = visits.map((v) => ({ visitId: v._id, reason: v.reason, visitedAt: v.createdAt, ...v.preScreening }));
    res.status(200).json({ latest: history[0] || null, history });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Điều dưỡng cập nhật sinh hiệu (UC-NUR-02)
// @route   PUT /api/v1/visits/:id/vitals
// @access  Private (Nurse, Doctor, Admin)
export const updateVitals = async (req, res) => {
  try {
    const { vitals } = req.body;
    if (!vitals) {
      return res.status(400).json({ message: "Thiếu dữ liệu sinh hiệu (vitals)." });
    }

    const visit = await Visit.findById(req.params.id);

    if (!visit) {
      return res.status(404).json({ message: "Không tìm thấy lượt khám" });
    }
    
    if (!["admin", "system_admin"].includes(req.user.role) && visit.hospitalId.toString() !== req.user.hospitalId) {
      return res.status(403).json({ message: "Không có quyền thao tác" });
    }

    if (["hoàn tất", "đã đóng", "đã hủy", "no_show"].includes(visit.status)) {
      return res.status(409).json({
        message: `Lượt khám đang ở trạng thái "${visit.status}", không thể cập nhật sinh hiệu.`,
      });
    }

    // Lấy thông tin tuổi & giới tính của bệnh nhân để phân tầng ngưỡng an toàn (UC-NUR-02)
    const patientDoc = visit.patientId
      ? await User.findById(visit.patientId).select("profile age gender dateOfBirth").lean()
      : null;
    const patientContext = {
      age: req.body.age ?? req.body.patientAge ?? vitals.age ?? patientDoc?.profile?.age ?? patientDoc?.age,
      gender: req.body.gender ?? req.body.patientGender ?? vitals.gender ?? patientDoc?.profile?.gender ?? patientDoc?.gender,
      birthYear: req.body.birthYear ?? vitals.birthYear ?? patientDoc?.profile?.birthYear,
      dateOfBirth: req.body.dateOfBirth ?? req.body.dob ?? vitals.dateOfBirth ?? patientDoc?.profile?.dateOfBirth,
      ageMonths: req.body.ageMonths ?? vitals.ageMonths
    };

    // Đánh giá 5 chỉ số sinh tồn và kiểm tra vượt ngưỡng an toàn theo phân tầng độ tuổi/giới tính
    const evaluation = evaluateVitalSigns(vitals, patientContext);

    visit.vitals = {
      ...vitals,
      measuredAt: new Date(),
      isAbnormal: evaluation.isAbnormal,
      alerts: evaluation.alertMessages,
      alertDetails: evaluation.alerts,
      flags: evaluation.flags,
      patientContext: evaluation.patientContext
    };
    
    // Nâng mức độ ưu tiên nếu có chỉ số nguy kịch (SpO2 thấp hoặc mạch/HA quá bất thường)
    if (evaluation.isAbnormal) {
      if (['thấp', 'trung bình'].includes(visit.priority)) {
        visit.priority = 'cao';
      }
    }

    // Chỉ cập nhật trạng thái nếu bệnh nhân đang ở hàng chờ tiếp đón ban đầu và không bật cờ keepWaitingStatus
    if (visit.status === "đang chờ" && !req.body.keepWaitingStatus) {
      visit.status = "đang khám";
    }

    await visit.save();
    await syncWorkflowTasks({
      visitId: visit._id,
      hospitalId: visit.hospitalId,
      completeSteps: [1],
      activeStep: 2,
      actorId: req.user?.id,
    });

    // UC-PAT-12: chép sang VitalSign để bệnh nhân xem diễn biến (lỗi đồng bộ không chặn việc lưu lượt khám)
    try {
      await syncVisitVitals(visit, vitals);
    } catch (syncErr) {
      console.warn("⚠️ Không đồng bộ được sinh hiệu sang VitalSign:", syncErr.message);
    }

    publishQueueEvent(visit.hospitalId, { type: "visit.updated" });
    res.status(200).json({
      message: evaluation.isAbnormal
        ? "Cập nhật sinh hiệu thành công. CẢNH BÁO: Phát hiện chỉ số vượt ngưỡng an toàn!"
        : "Cập nhật sinh hiệu thành công",
      visit,
      evaluation,
      isAbnormal: evaluation.isAbnormal,
      alerts: evaluation.alerts,
      alertMessages: evaluation.alertMessages,
      flags: evaluation.flags
    });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Xem 1 lượt khám (màn phiếu khám lấy trạng thái đã đo sinh hiệu / đã chỉ định / đã lập phiếu thu)
// @route   GET /api/v1/visits/:id
// @access  Private (staff)
export const getVisitById = async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id).lean();
    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám" });
    const invoice = await Invoice.findOne({ visitId: visit._id, status: { $in: ["chờ thanh toán", "thanh toán một phần", "đã thanh toán"] } })
      .select("items totalAmount paidAmount patientPayAmount status").lean();
    // Danh sách viện phí dự kiến theo phiếu chỉ định & bảng giá (khi chưa lập phiếu thu)
    let feeItems = [];
    if (visit.serviceOrder?.services?.length) {
      const hospital = await Hospital.findById(visit.hospitalId).lean();
      feeItems = buildServiceItems(visit.serviceOrder.services, hospital?.pricing);
    }
    res.status(200).json({ visit, invoice, feeItems });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Lưu phiếu chỉ định dịch vụ cận lâm sàng (phải đo sinh hiệu trước) → trả về dòng viện phí theo bảng giá
// @route   PUT /api/v1/visits/:id/service-order
// @access  Private (Nurse, Doctor, Admin)
export const saveServiceOrder = async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id);
    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám" });
    if (["đã đóng", "đã hủy"].includes(visit.status)) {
      return res.status(400).json({ message: `Lượt khám đã ${visit.status}, không thể chỉ định thêm.` });
    }
    if (!hasVitals(visit)) {
      return res.status(400).json({ message: "Chưa nhập sinh hiệu cho lượt khám này. Vui lòng hoàn thành tab Khám bệnh trước khi chỉ định dịch vụ." });
    }
    const services = [...new Set((req.body.services || []).map((s) => String(s).trim()).filter(Boolean))];
    if (!services.length) return res.status(400).json({ message: "Vui lòng chỉ định ít nhất một dịch vụ." });
    if (!String(req.body.diagnosis || "").trim()) return res.status(400).json({ message: "Vui lòng nhập chẩn đoán lâm sàng sơ bộ cho phiếu chỉ định." });

    visit.serviceOrder = {
      services,
      diagnosis: String(req.body.diagnosis || "").trim(),
      priority: req.body.priority === "Cấp cứu" ? "Cấp cứu" : "Thường",
      orderedAt: new Date(),
      orderedBy: req.user.id,
    };
    await visit.save();

    const hospital = await Hospital.findById(visit.hospitalId).lean();
    const feeItems = buildServiceItems(services, hospital?.pricing);
    res.status(200).json({ message: "Đã lưu phiếu chỉ định.", serviceOrder: visit.serviceOrder, feeItems });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Hàm kiểm tra ngưỡng an toàn sinh hiệu mà không lưu (UC-NUR-02)
// @route   POST /api/v1/visits/check-vitals
// @access  Private (Nurse, Doctor, Receptionist, Admin)
export const checkVitalsSafety = async (req, res) => {
  try {
    const vitals = req.body.vitals || req.body;
    const patientContext = {
      age: req.body.age ?? req.body.patientAge ?? vitals.age,
      gender: req.body.gender ?? req.body.patientGender ?? vitals.gender,
      birthYear: req.body.birthYear ?? vitals.birthYear,
      dateOfBirth: req.body.dateOfBirth ?? req.body.dob ?? vitals.dateOfBirth,
      ageMonths: req.body.ageMonths ?? vitals.ageMonths
    };
    const evaluation = evaluateVitalSigns(vitals, patientContext);
    return res.status(200).json({
      success: true,
      evaluation,
      isAbnormal: evaluation.isAbnormal,
      alerts: evaluation.alerts,
      alertMessages: evaluation.alertMessages,
      flags: evaluation.flags,
      patientContext: evaluation.patientContext
    });
  } catch (error) {
    return res.status(500).json({ message: "Lỗi kiểm tra sinh hiệu", error: error.message });
  }
};

// @desc    Bác sĩ gọi bệnh nhân vào buồng khám (chuyển từ 'đang chờ' -> 'đang khám')
// @route   PUT /api/v1/visits/:id/start-exam
// @access  Private (Doctor, Department Head, Admin)
export const startExam = async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id);
    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám" });
    if (!["admin", "system_admin"].includes(req.user.role) && String(visit.hospitalId) !== String(req.user.hospitalId)) {
      return res.status(403).json({ message: "Không có quyền thao tác lượt khám này." });
    }
    if (visit.status === "đang chờ") {
      visit.status = "đang khám";
      await visit.save();
      await syncWorkflowTasks({
        visitId: visit._id,
        hospitalId: visit.hospitalId,
        completeSteps: [1],
        activeStep: 2,
        actorId: req.user?.id,
      });
    }
    res.status(200).json({ message: "Bắt đầu khám lâm sàng", visit });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// @desc    Bác sĩ ra y lệnh MRI
// @route   PUT /api/v1/visits/:id/mri-order
// @access  Private (Doctor, Department Head)
export const createMriOrder = async (req, res) => {
  try {
    const {
      technicianId,
      region,
      instructions,
      requestAiAnalysis,
      withContrast,
      clinicalScenario,
      protocolCode,
      priorStudyId,
      creatinineEgfr,
      slotId
    } = req.body;
    const visit = await Visit.findById(req.params.id);

    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám" });

    // Tenancy Check
    if (!["admin", "system_admin"].includes(req.user.role) && visit.hospitalId.toString() !== req.user.hospitalId) {
      return res.status(403).json({ message: "Không có quyền thao tác lượt khám này." });
    }

    if (technicianId) {
      const technician = await User.findOne({ _id: technicianId, hospitalId: req.user.hospitalId, role: { $in: ["technician", "doctor"] } });
      if (!technician) {
        return res.status(400).json({ message: "Kỹ thuật viên không hợp lệ hoặc không thuộc bệnh viện này." });
      }
    }

    // Ra lại chỉ định chỉ khi lượt khám còn đi được sang chờ chụp theo ma trận trạng thái
    const targetStatus = clinicalScenario === "post_op_72h" ? "chờ chụp sau phẫu thuật" : "chờ chụp";
    if (!MRI_WAITING_STATUSES.includes(visit.status) && !ALLOWED_TRANSITIONS[visit.status]?.includes(targetStatus)) {
      return res.status(400).json({ message: `Không thể ra y lệnh chụp MRI khi lượt khám đang ở trạng thái '${visit.status}'.` });
    }

    let resolvedEgfr;
    try {
      resolvedEgfr = parseEgfrInput(creatinineEgfr);
    } catch (err) {
      return res.status(400).json({ message: err.message });
    }
    if (withContrast && resolvedEgfr === null) {
      const { findLatestPatientEgfr } = await import("../services/visit.service.js");
      resolvedEgfr = await findLatestPatientEgfr(visit.hospitalId, visit.patientId);
    }

    let resolvedPriorStudyId = priorStudyId || null;
    if (!resolvedPriorStudyId && ["surveillance_rano", "post_op_72h"].includes(clinicalScenario)) {
      try {
        const { ImagingResult } = await import("../modules/imaging/models/imagingResult.model.js");
        const pUser = await User.findById(visit.patientId).select("profile.medicalId").lean();
        const priorVisits = await Visit.find({
          hospitalId: visit.hospitalId,
          patientId: visit.patientId,
          _id: { $ne: visit._id },
        }).select("_id").lean();
        const orClauses = [
          ...(pUser?.profile?.medicalId ? [{ medicalId: pUser.profile.medicalId }] : []),
          ...(priorVisits.length > 0 ? [{ visitId: { $in: priorVisits.map((pv) => pv._id) } }] : []),
        ];
        if (orClauses.length > 0) {
          const latest = await ImagingResult.findOne({
            hospitalId: visit.hospitalId,
            isSigned: true,
            $or: orClauses,
          }).sort({ reportDate: -1, createdAt: -1 }).select("_id").lean();
          resolvedPriorStudyId = latest?._id || null;
        }
      } catch {
        resolvedPriorStudyId = null;
      }
    }

    visit.technicianId = technicianId;
    visit.mriOrder = {
      region: region || "Sọ não",
      instructions: instructions || "",
      requestAiAnalysis: Boolean(requestAiAnalysis),
      withContrast: Boolean(withContrast),
      clinicalScenario: ["initial_diagnosis", "pre_op", "post_op_72h", "surveillance_rano"].includes(clinicalScenario)
        ? clinicalScenario
        : "initial_diagnosis",
      protocolCode: protocolCode || "BRAIN_TUMOR_STANDARD",
      mriStatus: "ordered",
      priorStudyId: resolvedPriorStudyId,
      creatinineEgfr: resolvedEgfr,
      slotId: slotId || null,
      orderedAt: new Date()
    };
    visit.status = targetStatus;
    // Chỉ định mới (vd. thêm cản quang) phải làm lại bảng kiểm an toàn, như khi yêu cầu chụp lại
    if (visit.mriSafetyChecklist?.isScreened) {
      visit.mriSafetyChecklist.isScreened = false;
      visit.mriSafetyChecklist.passed = false;
    }

    // ── [THỰC TẾ BV: NGHỊCH LÝ 1] Lập hóa đơn viện phí tạm tính khi ra y lệnh MRI ──
    // Hóa đơn khám đã thu → lập hóa đơn MRI riêng; lỗi lập hóa đơn không còn bị nuốt (xem ensureMriInvoice)
    await ensureMriInvoice(visit, { region, requestAiAnalysis });
    // ─────────────────────────────────────────────────────────────────────────────

    await visit.save();
    await syncWorkflowTasks({
      visitId: visit._id,
      hospitalId: visit.hospitalId,
      completeSteps: [1, 2, 3],
      activeStep: 4,
      actorId: req.user?.id,
    });
    if (withContrast) {
      try {
        await ensureContrastConsentForVisit(visit);
        await createNotificationInternal({
          hospitalId: visit.hospitalId,
          recipientId: visit.patientId,
          senderId: req.user.id,
          type: "other",
          title: "Phiếu đồng thuận cần ký",
          message: "Bác sĩ chỉ định chụp MRI có tiêm thuốc cản quang. Vui lòng trả lời câu hỏi sàng lọc và ký phiếu đồng thuận trên ứng dụng trước khi chụp.",
          relatedId: visit._id,
        });
      } catch (consentErr) {
        console.warn("⚠️ Không thể tạo phiếu đồng thuận cản quang:", consentErr.message);
      }
    }

    // ── Gửi thông báo tới Kỹ thuật viên chụp MRI ─────────────────────────────
    if (technicianId) {
      try {
        const patient = await User.findById(visit.patientId).lean();
        const patientName = patient?.profile?.name || patient?.profile?.fullName || "Bệnh nhân";

        await createNotificationInternal({
          hospitalId: visit.hospitalId,
          recipientId: technicianId,
          senderId: req.user.id,
          type: "mri_order",
          title: "🔬 Chỉ định chụp MRI mới",
          message: `Y lệnh chụp MRI vùng ${region || "Não bộ"} cho bệnh nhân ${patientName}. Hướng dẫn: "${instructions || 'Không có'}".`,
          relatedId: visit._id,
        });
      } catch (notifErr) {
        console.warn("⚠️ Không thể gửi thông báo cho KTV khi đặt lệnh MRI:", notifErr.message);
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    res.status(200).json({ message: "Đã ra y lệnh chụp MRI", visit });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// [BUG-10 FIX & NEURO-ONCOLOGY ENHANCEMENT]: Ma trận FSM chuyên biệt Neuro-Oncology
export const ALLOWED_TRANSITIONS = {
  'đang chờ': ['đang khám', 'tái khám định kỳ', 'no_show', 'đã hủy'],
  'đang khám': ['chờ chụp', 'chờ chụp sau phẫu thuật', 'chờ hội chẩn', 'chờ nhập viện', 'hoàn tất', 'đã hủy'],
  'chờ chụp': ['đang chụp', 'chờ chụp lại', 'đang khám', 'đã hủy'],
  'chờ chụp sau phẫu thuật': ['đang chụp', 'chờ kết quả AI', 'chờ bác sĩ đọc', 'đang khám', 'đã hủy'],
  'đang chụp': ['chờ kết quả AI', 'chờ bác sĩ đọc', 'chờ chụp lại', 'lỗi AI', 'đã hủy'],
  'chờ kết quả AI': ['chờ bác sĩ đọc', 'chờ chụp lại', 'lỗi AI', 'đã hủy'],
  'lỗi AI': ['chờ bác sĩ đọc', 'chờ kết quả AI', 'chờ chụp lại', 'đang khám', 'đã hủy'],
  'chờ chụp lại': ['đang chụp', 'đang khám', 'đã hủy'],
  'chờ bác sĩ đọc': ['hoàn tất', 'chờ hội chẩn', 'chờ nhập viện', 'chờ chụp lại', 'chờ chụp sau phẫu thuật', 'đang khám', 'đã hủy'],
  // ── Đặc thù Neuro-Oncology: Hội chẩn đa chuyên khoa Tumor Board (MTB), Nhập viện cấp cứu, MRI hậu phẫu 72h, Tái khám & No-show ──
  'chờ hội chẩn': ['hoàn tất', 'chờ nhập viện', 'chờ chụp lại', 'chờ chụp sau phẫu thuật', 'đang khám', 'đã hủy'],
  'chờ nhập viện': ['chờ chụp sau phẫu thuật', 'hoàn tất', 'đã đóng', 'đã hủy'],
  'tái khám định kỳ': ['chờ chụp', 'chờ chụp sau phẫu thuật', 'đang khám', 'hoàn tất', 'no_show', 'đã hủy'],
  'no_show': ['tái khám định kỳ', 'đã đóng', 'đã hủy'],
  'hoàn tất': ['đã đóng'],
  'đã đóng': [],
  'đã hủy': []
};

const ENTER_SCANNER_ROLES = ["technician", "radiologist", "doctor", "department_head"];
const MRI_WAITING_STATUSES = ["chờ chụp", "chờ chụp lại", "chờ chụp sau phẫu thuật"];
const VISIT_TYPE_EDITOR_ROLES = ["doctor", "department_head"];

// Phân quyền chuyển trạng thái lượt khám theo đúng thẩm quyền lâm sàng bệnh viện
const STATUS_TRANSITION_ROLES = {
  "đang khám": ["doctor", "department_head", "nurse", "hospital_admin", "admin"],
  "chờ chụp": ["doctor", "department_head", "radiologist", "technician", "hospital_admin", "admin"],
  "chờ chụp sau phẫu thuật": ["doctor", "department_head", "radiologist", "technician", "hospital_admin", "admin"],
  "đang chụp": ENTER_SCANNER_ROLES,
  "chờ kết quả AI": ["technician", "radiologist", "doctor", "department_head"],
  "lỗi AI": ["technician", "radiologist", "doctor", "department_head"],
  "chờ bác sĩ đọc": ["technician", "radiologist", "doctor", "department_head"],
  "chờ chụp lại": ["technician", "radiologist", "doctor", "department_head"],
  "hoàn tất": ["doctor", "department_head", "radiologist"],
  "chờ hội chẩn": ["doctor", "department_head", "radiologist"],
  "chờ nhập viện": ["doctor", "department_head", "radiologist"],
  "tái khám định kỳ": ["doctor", "department_head", "radiologist"],
  "đã đóng": ["receptionist", "nurse", "doctor", "department_head", "hospital_admin", "admin"],
  "no_show": ["receptionist", "nurse", "doctor", "department_head", "hospital_admin", "admin"],
  "đã hủy": ["doctor", "department_head", "radiologist", "technician", "hospital_admin", "admin"],
};

// @desc    Cập nhật trạng thái
// @route   PUT /api/v1/visits/:id/status
// @access  Private
export const updateStatus = async (req, res) => {
  try {
    const { status, visitType } = req.body;
    const visit = await Visit.findById(req.params.id);
    
    if (!visit) return res.status(404).json({ message: "Không tìm thấy lượt khám" });

    // Tenancy Check
    if (!["admin", "system_admin"].includes(req.user.role) && visit.hospitalId.toString() !== req.user.hospitalId) {
      return res.status(403).json({ message: "Không có quyền thao tác lượt khám này." });
    }

    let statusChanged = false;
    let oldStatus = visit.status;

    if (status && status !== visit.status) {
      const allowedRoles = STATUS_TRANSITION_ROLES[status];
      if (allowedRoles && !allowedRoles.includes(req.user.role)) {
        return res.status(403).json({
          message: `Vai trò '${req.user.role}' không có thẩm quyền chuyển lượt khám sang trạng thái '${status}'.`,
        });
      }
      const allowedNext = ALLOWED_TRANSITIONS[visit.status];
      if (allowedNext && !allowedNext.includes(status)) {
        return res.status(400).json({ 
          message: `Chuyển trạng thái không hợp lệ: Không thể chuyển từ '${visit.status}' sang '${status}'.` 
        });
      }
      // Chốt an toàn lâm sàng trước khi hoàn tất ca khám có chụp MRI
      if (status === "hoàn tất" && visit.mriOrder?.imagingResultId) {
        const linkedImg = await ImagingResult.findById(visit.mriOrder.imagingResultId)
          .select("isSigned criticalFinding")
          .lean();
        if (linkedImg && linkedImg.isSigned !== true) {
          return res.status(409).json({
            code: "ERR_IMAGING_UNSIGNED",
            message: "Chưa thể hoàn tất ca khám: kết quả phim MRI chưa được Bác sĩ CĐHA ký duyệt.",
          });
        }
        if (linkedImg?.criticalFinding?.isCritical && !linkedImg?.criticalFinding?.acknowledgedAt) {
          return res.status(409).json({
            code: "ERR_CRITICAL_FINDING_UNACKNOWLEDGED",
            message: "Chưa thể hoàn tất ca khám: Cảnh báo Đỏ CĐHA (Critical Finding) chưa được bác sĩ xác nhận tiếp nhận.",
          });
        }
      }
      // UC-REC-10: chỉ được đóng lượt khám khi đã thanh toán đủ công nợ, trả giường nội trú và hoàn tất y lệnh miệng
      if (status === "đã đóng") {
        const [unpaid, occupiedBed, pendingVerbalOrder] = await Promise.all([
          Invoice.findOne({
            visitId: visit._id,
            status: { $in: ["chờ thanh toán", "thanh toán một phần", "đang xử lý"] },
          }).lean(),
          HospitalBed.findOne({
            hospitalId: visit.hospitalId,
            currentVisitId: visit._id,
            status: "occupied",
          }).select("bedNumber roomNumber").lean(),
          MedicalRecord.exists({
            hospitalId: visit.hospitalId,
            patientId: visit.patientId,
            verbalOrders: { $elemMatch: { status: { $in: ["pending_readback", "readback_confirmed"] } } },
          }),
        ]);
        if (unpaid) {
          const owed = unpaid.patientPayAmount ?? (unpaid.totalAmount - (unpaid.bhytInfo?.bhytAmount || 0));
          const paidAmt = unpaid.status === "thanh toán một phần" ? Number(unpaid.paidAmount || 0) : 0;
          const remaining = Math.max(0, owed - paidAmt);
          return res.status(400).json({
            message: `Không thể đóng lượt khám: còn hóa đơn chưa hoàn tất thanh toán (${Math.round(remaining).toLocaleString("vi-VN")}đ, trạng thái: ${unpaid.status}). Vui lòng thu viện phí trước.`,
          });
        }
        if (occupiedBed) {
          return res.status(409).json({
            code: "ERR_BED_STILL_OCCUPIED",
            message: `Không thể đóng lượt khám: bệnh nhân vẫn đang sử dụng giường ${occupiedBed.bedNumber}. Vui lòng làm thủ tục trả giường trước.`,
          });
        }
        if (pendingVerbalOrder) {
          return res.status(409).json({
            code: "ERR_VERBAL_ORDER_PENDING",
            message: "Không thể đóng lượt khám: còn y lệnh miệng chưa hoàn tất đọc lại hoặc chưa được bác sĩ ký bổ sung.",
          });
        }
      }
      // UC-PAT-06: chụp có tiêm cản quang phải có chữ ký đồng thuận của bệnh nhân
      if (status === "đang chụp") {
        const contrastBlock = (await contrastConsentPending(visit)) ? CONTRAST_UNSIGNED_MESSAGE : await contrastRiskBlockMessage(visit);
        if (contrastBlock) return res.status(409).json({ message: contrastBlock });
      }
      // Đưa bệnh nhân vào từ trường là thao tác an toàn người bệnh: máy chủ tự kiểm tra, không tin FE.
      if (status === "đang chụp") {
        if (!ENTER_SCANNER_ROLES.includes(req.user.role)) {
          return res.status(403).json({ message: "Vai trò của bạn không được đưa bệnh nhân vào buồng chụp." });
        }
        if (visit.mriSafetyChecklist?.isScreened !== true || visit.mriSafetyChecklist?.passed !== true) {
          return res.status(409).json({
            code: "ERR_MRI_SAFETY_NOT_PASSED",
            message: "Chưa hoàn tất bảng kiểm an toàn MRI hoặc bảng kiểm chưa đạt. Không được đưa bệnh nhân vào buồng chụp.",
          });
        }
        await assertPaymentGateOpen(visit, req.user, req);
        const roomBlockMessage = await getMriRoomBlockMessage(visit);
        if (roomBlockMessage) {
          return res.status(409).json({ code: "ERR_MRI_ROOM_UNAVAILABLE", message: roomBlockMessage });
        }
      }
      oldStatus = visit.status;
      visit.status = status;
      statusChanged = true;
    }

    if (visitType && visitType !== visit.visitType) {
      // Nội trú được miễn cổng viện phí: chỉ bác sĩ mới được phân loại, không cho lễ tân tự mở cổng.
      if (!VISIT_TYPE_EDITOR_ROLES.includes(req.user.role)) {
        return res.status(403).json({ message: "Chỉ bác sĩ mới được thay đổi loại hình điều trị (Nội trú/Ngoại trú)." });
      }
      await recordAuditLog({
        action: AUDIT_ACTIONS.VISIT_TYPE_CHANGED,
        actorId: req.user.id,
        actorRole: req.user.role,
        hospitalId: visit.hospitalId,
        targetModel: "Visit",
        targetId: String(visit._id),
        metadata: { from: visit.visitType, to: visitType },
        req,
      });
      visit.visitType = visitType;
    }

    if (status === "hoàn tất") {
      try {
        const hospital = await Hospital.findById(visit.hospitalId);
        if (hospital) {
          const examFee = hospital?.pricing?.examFee ?? 150000;
          const mriFee = hospital?.pricing?.mriFee ?? 1500000;
          const aiFee = hospital?.pricing?.aiFee ?? 200000;

          // ── Tự động thêm tiền thuốc vào hóa đơn ────────────────────────────
          const { Prescription } = await import("../models/prescription.model.js");
          const { Drug } = await import("../models/drug.model.js");

          // [P1-7 FIX] Scope đơn thuốc theo visitId — trước đây chỉ lọc theo
          // bệnh nhân + createdAt nên đơn của lần khám trước bị tính vào ca này
          // và bị đánh isBilled = true (mất tiền thuốc của ca kia).
          const prescription = await Prescription.findOne(buildVisitPrescriptionFilter(visit));

          const drugItems = [];
          if (prescription && prescription.drugs && prescription.drugs.length > 0) {
            const escapeRegex = (s) => String(s || "").trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); const drugNames = prescription.drugs.map(d => new RegExp(`^${escapeRegex(d.name)}$`, "i"));
            const dbDrugs = await Drug.find({
              hospitalId: visit.hospitalId,
              name: { $in: drugNames }
            }).lean();

            for (const pDrug of prescription.drugs) {
              const pDrugRegex = new RegExp(`^${escapeRegex(pDrug.name)}$`, "i");
              const dbDrug = dbDrugs.find(d => pDrugRegex.test(d.name));

              const unitPrice = (dbDrug && dbDrug.price) || pDrug.price || pDrug.unitPrice || 0;
              const totalDrugPrice = unitPrice * pDrug.quantity;

              drugItems.push({
                description: `Thuốc: ${pDrug.name} (SL: ${pDrug.quantity} ${pDrug.unit || 'Viên'})`,
                amount: totalDrugPrice,
                type: "drug",
                drugId: dbDrug ? dbDrug._id : null,
                drugName: pDrug.name,
                quantity: pDrug.quantity,
                unitPrice,
                unit: pDrug.unit || dbDrug?.stock?.unit || 'Viên',
                dosage: pDrug.dosage || null,
              });
            }
          }

          let existingInvoice =
            (await Invoice.findOne({ visitId: visit._id, status: "chờ thanh toán" }).sort({ createdAt: -1 })) ||
            (await Invoice.findOne({ visitId: visit._id, status: { $ne: "hủy" } }).sort({ createdAt: -1 }));

          if (!existingInvoice) {
            // Trường hợp 1: Chưa từng có hóa đơn tạm tính -> Tạo hóa đơn hoàn chỉnh
            let items = [{ description: "Khám bệnh", amount: examFee, type: "exam" }];
            if (visit.mriOrder && visit.mriOrder.orderedAt && !visit.mriCancelReason) {
              items.push({ description: `Chụp MRI vùng ${visit.mriOrder.region || "Không xác định"}`, amount: mriFee, type: "mri" });
              if (visit.mriOrder.requestAiAnalysis) {
                items.push({ description: "Phân tích AI hỗ trợ sàng lọc", amount: aiFee, type: "ai" });
              }
            }
            items.push(...drugItems);

            const totalAmount = items.reduce((sum, item) => sum + item.amount, 0);

            const invoice = new Invoice({
              hospitalId: visit.hospitalId,
              patientId: visit.patientId,
              visitId: visit._id,
              items,
              totalAmount,
              status: "chờ thanh toán"
            });
            await invoice.save();
            visit.invoiceId = invoice._id;

            if (prescription && drugItems.length > 0) {
              prescription.invoiceId = invoice._id;
              if (!prescription.visitId) prescription.visitId = visit._id;
              await prescription.save();
            }
          } else if (existingInvoice.status === "chờ thanh toán") {
            // Trường hợp 2: Đã có hóa đơn tạm tính chờ thanh toán -> Đồng bộ thêm danh mục thuốc
            let modified = false;
            for (const dItem of drugItems) {
              const alreadyExists = existingInvoice.items.some(
                i => i.type === "drug" && (i.description === dItem.description || (i.drugName && dItem.drugName && i.drugName.toLowerCase() === dItem.drugName.toLowerCase()))
              );
              if (!alreadyExists) {
                existingInvoice.items.push(dItem);
                modified = true;
              }
            }
            if (modified) {
              const { releasePayOSLink, markInvoicePaidByPayOS, MONEY_IN_FLIGHT } = await import("../modules/billing/payosLink.util.js");
              const { reconcileBhytAfterTotalChange } = await import("../modules/billing/bhytApply.service.js");
              const released = await releasePayOSLink(existingInvoice, "Cập nhật đơn thuốc khi hoàn tất khám");
              if (released.status === "PAID" || MONEY_IN_FLIGHT.includes(released.status) || released.status === "UNKNOWN") {
                if (released.status === "PAID") {
                  await markInvoicePaidByPayOS(existingInvoice, "CompleteVisit", existingInvoice.orderCode, released.amountPaid);
                }
                const totalDrugAmount = drugItems.reduce((sum, item) => sum + item.amount, 0);
                if (drugItems.length > 0) {
                  const suppInv = await new Invoice({
                    hospitalId: visit.hospitalId,
                    patientId: visit.patientId,
                    visitId: visit._id,
                    items: drugItems,
                    totalAmount: totalDrugAmount,
                    status: "chờ thanh toán",
                  }).save();
                  if (prescription) {
                    prescription.invoiceId = suppInv._id;
                    if (!prescription.visitId) prescription.visitId = visit._id;
                    await prescription.save();
                  }
                }
              } else {
                existingInvoice.totalAmount = existingInvoice.items.reduce((sum, item) => sum + item.amount, 0);
                await existingInvoice.save();
                await reconcileBhytAfterTotalChange(existingInvoice);
              }
            }
            if (!visit.invoiceId) {
              visit.invoiceId = existingInvoice._id;
            }

            if (prescription && drugItems.length > 0) {
              prescription.invoiceId = existingInvoice._id;
              if (!prescription.visitId) prescription.visitId = visit._id;
              await prescription.save();
            }
          } else if (existingInvoice.status === "đã thanh toán" && drugItems.length > 0) {
            // Trường hợp 3: Hóa đơn trước đó đã thanh toán (tạm ứng MRI) -> Sinh hóa đơn bổ sung tiền thuốc
            const totalDrugAmount = drugItems.reduce((sum, item) => sum + item.amount, 0);
            const supplementaryInvoice = new Invoice({
              hospitalId: visit.hospitalId,
              patientId: visit.patientId,
              visitId: visit._id,
              items: drugItems,
              totalAmount: totalDrugAmount,
              status: "chờ thanh toán"
            });
            await supplementaryInvoice.save();

            if (prescription) {
              prescription.invoiceId = supplementaryInvoice._id;
              if (!prescription.visitId) prescription.visitId = visit._id;
              await prescription.save();
            }
          }
        }
      } catch (err) {
        console.error("Lỗi tự động đồng bộ hóa đơn khi ca khám hoàn tất:", err);
      }
    }

    await visit.save();

    // [TT 13/2025/TT-BYT & HIPAA]: Ghi nhận Hash-Chained Audit Log khi chuyển trạng thái FSM ca khám
    if (statusChanged) {
      await syncMriSlotWithVisit(visit, oldStatus);
      // Đồng bộ Kanban 8 bước khi ca khám hoàn tất / đóng / hủy:
      // - 'hoàn tất': hoàn thành bước lâm sàng, giữ bước 8 (Thanh toán & đóng ca) ở 'in_progress' nếu còn hóa đơn chưa thu;
      // - 'đã đóng': hoàn tất bước 8 và đóng nốt các bước còn treo;
      // - 'đã hủy' / 'no_show': bỏ qua tất cả bước còn mở để tránh báo quá hạn giả.
      if (visit.status === "hoàn tất") {
        const hasUnpaidInvoice = await Invoice.exists({
          hospitalId: visit.hospitalId,
          visitId: visit._id,
          status: { $in: ["chờ thanh toán", "thanh toán một phần", "đang xử lý"] },
        });
        await syncWorkflowTasks({
          visitId: visit._id,
          hospitalId: visit.hospitalId,
          completeSteps: hasUnpaidInvoice ? [1, 2] : [1, 2, 8],
          skipSteps: [3, 4, 5, 6, 7],
          activeStep: hasUnpaidInvoice ? 8 : null,
          actorId: req.user?.id,
        });
      } else if (visit.status === "đã đóng") {
        await syncWorkflowTasks({
          visitId: visit._id,
          hospitalId: visit.hospitalId,
          completeSteps: [8],
          skipSteps: [1, 2, 3, 4, 5, 6, 7],
          actorId: req.user?.id,
        });
      } else if (["đã hủy", "no_show"].includes(visit.status)) {
        await Task.updateMany(
          { hospitalId: visit.hospitalId, visitId: visit._id, status: { $in: ["pending", "in_progress"] } },
          { $set: { status: "skipped" } }
        );
      }
      try {
        const { recordAuditLog, AUDIT_ACTIONS } = await import("../services/auditLog.service.js");
        await recordAuditLog({
          action: AUDIT_ACTIONS.VISIT_STATUS_CHANGED || "VISIT_STATUS_CHANGED",
          entity: "Visit",
          entityId: visit._id,
          performedBy: req.user?._id || req.user?.id || "system",
          hospitalId: visit.hospitalId,
          details: `Chuyển trạng thái FSM ca khám từ '${oldStatus}' sang '${status}'. Lý do: ${req.body.reason || "Cập nhật tiến trình lâm sàng"}.`,
          payload: { from: oldStatus, to: status, reason: req.body.reason || "" }
        });
      } catch (auditErr) {
        console.warn("⚠️ Không thể ghi nhận AuditLog khi chuyển trạng thái Visit:", auditErr.message);
      }
    }
    
    res.status(200).json({ message: "Cập nhật trạng thái thành công", visit });
  } catch (error) {
    if (error.code === "ERR_INVOICE_NOT_PAID") {
      return res.status(error.statusCode).json({ code: error.code, message: error.message });
    }
    res.status(500).json({ message: "Lỗi máy chủ", error: error.message });
  }
};

// ─── [THỰC TẾ BV: NGHỊCH LÝ 3] BẢNG KIỂM AN TOÀN CHỤP MRI TRƯỚC BUỒNG MÁY ───────
// @desc    KTV hoặc Điều dưỡng kiểm tra an toàn MRI trước khi đưa bệnh nhân vào buồng chụp
// @route   POST /api/v1/visits/:id/mri-safety-check
// @access  Private (Technician, Nurse, Doctor, Admin)
export const submitMriSafetyCheck = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "Mã lượt khám không hợp lệ." });
    }
    const result = await submitMriSafetyCheckService({
      visitId: id,
      hospitalId: req.user.hospitalId,
      user: req.user,
      checklistData: req.body
    });

    let message = "Đã hoàn tất bảng kiểm an toàn MRI. Bệnh nhân đủ điều kiện vào buồng chụp.";
    if (result.contrastConsentPending) {
      message = "Đã lưu bảng kiểm an toàn MRI. Bệnh nhân chưa ký phiếu đồng thuận tiêm cản quang nên chưa thể bắt đầu chụp.";
    } else if (result.contrastBlocked) {
      message = "Đã lưu bảng kiểm an toàn MRI. Sàng lọc cản quang có nguy cơ cao, bác sĩ chưa xác nhận nên chưa thể bắt đầu chụp.";
    } else if (result.reviewReasonRequired) {
      message = "Đã lưu bảng kiểm. Trường hợp thai kỳ hoặc suy thận có cản quang: bác sĩ cần ghi lý do xác nhận (tối thiểu 10 ký tự) trước khi vào buồng chụp.";
    } else if (result.requiresDoctorReview) {
      message = "Đã lưu bảng kiểm. Trường hợp này cần bác sĩ xác nhận trước khi vào buồng chụp (thai kỳ hoặc suy thận có cản quang).";
    } else if (result.roomBlocked && result.roomBlockMessage) {
      message = result.roomBlockMessage;
    }

    return res.status(200).json({
      success: true,
      message,
      contrastConsentPending: result.contrastConsentPending,
      contrastBlocked: Boolean(result.contrastBlocked),
      requiresDoctorReview: Boolean(result.requiresDoctorReview),
      roomBlocked: Boolean(result.roomBlocked),
      roomBlockMessage: result.roomBlockMessage || null,
      paymentPending: Boolean(result.paymentPending),
      creatinineEgfr: result.creatinineEgfr ?? null,
      checklist: result.checklist,
      visit: result.visit
    });
  } catch (error) {
    if (error.checklist) {
      return res.status(error.statusCode || 400).json({
        success: false,
        message: error.message,
        checklist: error.checklist,
        visit: error.visit
      });
    }
    if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
    console.error("Lỗi bảng kiểm an toàn MRI:", error);
    return res.status(500).json({ success: false, message: "Lỗi máy chủ" });
  }
};

// @desc    Bác sĩ CĐHA tải giấy xác nhận thiết bị MR-conditional trước khi ghi đè chống chỉ định kim loại
// @route   POST /api/v1/visits/:id/mri-conditional-doc (multipart, trường "file": PDF hoặc ảnh)
// @access  Private (Radiologist)
export const uploadMriConditionalDoc = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "Mã lượt khám không hợp lệ." });
    }
    if (!req.file?.buffer?.length) {
      return res.status(400).json({ success: false, message: "Vui lòng chọn tệp PDF hoặc ảnh giấy xác nhận MR-conditional." });
    }
    const visit = await Visit.findOne({ _id: id, hospitalId: req.user.hospitalId });
    if (!visit) return res.status(404).json({ success: false, message: "Không tìm thấy lượt khám." });
    if (!MRI_WAITING_STATUSES.includes(visit.status)) {
      return res.status(409).json({ success: false, message: "Lượt khám này hiện không chờ chụp MRI." });
    }
    const ext = req.file.mimetype === "application/pdf" ? ".pdf" : req.file.mimetype === "image/png" ? ".png" : ".jpg";
    const saved = await putFile({
      category: "report",
      studyId: String(visit._id),
      fileName: `mr_conditional_${Date.now()}${ext}`,
      buffer: req.file.buffer,
      mimeType: req.file.mimetype,
      uploadedBy: req.user.id,
      hospitalId: visit.hospitalId,
      patientId: visit.patientId,
    });
    return res.status(201).json({ success: true, data: { fileId: saved.fileId, fileName: req.file.originalname || "giay-xac-nhan" } });
  } catch (error) {
    console.error("Lỗi tải giấy xác nhận MR-conditional:", error);
    return res.status(500).json({ success: false, message: "Lỗi máy chủ" });
  }
};

// ─── [THỰC TẾ BV: NGHỊCH LÝ 4] QUY TRÌNH YÊU CẦU CHỤP LẠI (RESCAN WORKFLOW) ─────
// @desc    KTV yêu cầu chụp lại do ảnh bị nhiễu động (Motion Artifact) hoặc lỗi kỹ thuật
// @route   POST /api/v1/visits/:id/mri-rescan
// @access  Private (Technician, Doctor, Admin)
export const requestMriRescan = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    if ((reason != null && typeof reason !== "string")) {
      return res.status(400).json({ success: false, message: "Lý do không hợp lệ." });
    }
    const visit = await requestMriRescanService({
      visitId: id,
      hospitalId: req.user.hospitalId,
      user: req.user,
      reason
    });

    return res.status(200).json({
      success: true,
      message: "Đã ghi nhận yêu cầu chụp lại MRI và chuyển ca về hàng chờ.",
      visit
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message || "Lỗi máy chủ", error: error.message });
  }
};

// ─── [THỰC TẾ BV: NGHỊCH LÝ 4] QUY TRÌNH HỦY CA CHỤP MRI (CANCELLATION WORKFLOW) ──
// @desc    Hủy ca chụp MRI do chống chỉ định hoặc bệnh nhân từ chối / hoảng sợ
// @route   POST /api/v1/visits/:id/mri-cancel
// @access  Private (Technician, Doctor, Admin)
export const cancelMriOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason, returnToDoctor } = req.body;
    if ((reason != null && typeof reason !== "string")) {
      return res.status(400).json({ success: false, message: "Lý do không hợp lệ." });
    }
    const visit = await cancelMriOrderService({
      visitId: id,
      hospitalId: req.user.hospitalId,
      user: req.user,
      reason,
      returnToDoctor: Boolean(returnToDoctor)
    });

    return res.status(200).json({
      success: true,
      message: returnToDoctor
        ? "Đã hủy chỉ định chụp MRI, gỡ phí MRI tạm tính và chuyển bệnh nhân về buồng khám bác sĩ."
        : "Đã hủy ca chụp MRI thành công.",
      visit
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: error.message || "Lỗi máy chủ", error: error.message });
  }
};

// ─── [Q-BILLING-01] BẢO LÃNH NỢ VIỆN PHÍ (DEBT APPROVAL BY ADMIN) ────────────
const DEBT_APPROVAL_DEFAULT_HOURS = 48;
const DEBT_APPROVAL_MAX_HOURS = 7 * 24;

// @desc    Các ca chụp đang bị cổng viện phí chặn, để Ban Giám đốc xem xét bảo lãnh
// @route   GET /api/v1/visits/debt-candidates
// @access  Private (hospital_admin)
export const getDebtApprovalCandidates = async (req, res) => {
  try {
    const [visits, hospital] = await Promise.all([
      Visit.find({
        hospitalId: req.user.hospitalId,
        status: { $in: ["chờ chụp", "chờ chụp lại"] },
        invoiceId: { $ne: null },
      })
        .populate("patientId", "profile.name profile.fullName")
        .populate("invoiceId", "status totalAmount patientPayAmount paidAmount paymentMethod billingType bhytInfo")
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      Hospital.findById(req.user.hospitalId).select("billingPolicy").lean(),
    ]);
    const visitIds = visits.map((v) => v._id);
    const mriInvoices = visitIds.length
      ? await Invoice.find({ visitId: { $in: visitIds }, hospitalId: req.user.hospitalId, "items.type": "mri" })
          .sort({ createdAt: -1 })
          .select("visitId status totalAmount patientPayAmount paidAmount paymentMethod billingType bhytInfo")
          .lean()
      : [];
    const mriInvoiceByVisit = new Map();
    for (const inv of mriInvoices) {
      const k = String(inv.visitId);
      if (!mriInvoiceByVisit.has(k)) mriInvoiceByVisit.set(k, inv);
    }
    const partialDebtThreshold = Number(hospital?.billingPolicy?.partialPaymentDebtThreshold || 0);
    const data = visits
      .map((visit) => ({ visit, inv: mriInvoiceByVisit.get(String(visit._id)) || visit.invoiceId }))
      .filter(({ visit, inv }) => inv && shouldEnforcePaymentGate(visit, inv, { partialDebtThreshold }).enforce)
      .map(({ visit, inv }) => {
        const owed = inv.patientPayAmount ?? (inv.totalAmount - (inv.bhytInfo?.bhytAmount || 0));
        const paid = inv.status === "thanh toán một phần" ? Number(inv.paidAmount || 0) : 0;
        return {
          _id: visit._id,
          status: visit.status,
          patientName: visit.patientId?.profile?.name || visit.patientId?.profile?.fullName || "Bệnh nhân",
          invoiceStatus: inv.status,
          remainingOwed: Math.max(0, owed - paid),
        };
      });
    return res.status(200).json({ success: true, data });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Lỗi máy chủ" });
  }
};

// @desc    Ban Giám đốc / Hospital Admin phê duyệt bảo lãnh nợ viện phí để qua cổng MRI
// @route   POST /api/v1/visits/:id/debt-approval
// @access  Private (hospital_admin)
export const approveVisitDebt = async (req, res) => {
  try {
    if (req.user?.role !== "hospital_admin") {
      return res.status(403).json({
        success: false,
        message: "Chỉ Ban Giám đốc bệnh viện (hospital_admin) mới có thẩm quyền phê duyệt bảo lãnh nợ viện phí.",
      });
    }

    const { id } = req.params;
    const { reason, maxAmount, expiresInHours = DEBT_APPROVAL_DEFAULT_HOURS } = req.body || {};
    const reasonText = String(reason || "").trim();
    if (reasonText.length < 10) {
      return res.status(400).json({
        success: false,
        message: "Lý do phê duyệt bảo lãnh nợ phải có tối thiểu 10 ký tự.",
      });
    }

    const limit = Number(maxAmount);
    if (!Number.isFinite(limit) || limit <= 0) {
      return res.status(400).json({ success: false, message: "Hạn mức bảo lãnh (maxAmount) phải là số tiền lớn hơn 0." });
    }
    const hours = Number(expiresInHours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > DEBT_APPROVAL_MAX_HOURS) {
      return res.status(400).json({
        success: false,
        message: `Thời hạn bảo lãnh phải lớn hơn 0 và không quá ${DEBT_APPROVAL_MAX_HOURS} giờ.`,
      });
    }

    const visit = await Visit.findById(id);
    if (!visit) {
      return res.status(404).json({ success: false, message: "Không tìm thấy lượt khám." });
    }
    if (String(visit.hospitalId) !== String(req.user.hospitalId)) {
      return res.status(403).json({ success: false, message: "Không có quyền bảo lãnh nợ cho lượt khám thuộc bệnh viện khác." });
    }

    const expirationDate = new Date(Date.now() + hours * 60 * 60 * 1000);

    visit.debtApproval = {
      isApproved: true,
      approvedBy: req.user.id || req.user._id,
      approvedByName: req.user.profile?.fullName || req.user.profile?.name || req.user.email || "Hospital Admin",
      approvedAt: new Date(),
      expiresAt: expirationDate,
      maxAmount: limit,
      reason: reasonText,
    };

    await visit.save();

    await recordAuditLog({
      action: AUDIT_ACTIONS.DEBT_APPROVAL_GRANTED,
      actorId: req.user.id || req.user._id,
      actorRole: req.user.role,
      hospitalId: visit.hospitalId,
      targetModel: "Visit",
      targetId: String(visit._id),
      metadata: {
        reason: reasonText,
        maxAmount: visit.debtApproval.maxAmount,
        expiresAt: visit.debtApproval.expiresAt,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      message: "Đã phê duyệt bảo lãnh nợ viện phí cho lượt khám.",
      debtApproval: visit.debtApproval,
      visit,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Lỗi máy chủ" });
  }
};



