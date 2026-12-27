import { MriRoom } from "./models/mriRoom.model.js";
import { MriSlot } from "./models/mriSlot.model.js";
import { Visit } from "../../models/visit.model.js";
import { AiJob } from "../imaging/models/aiJob.model.js";
import { User } from "../auth/models/user.model.js";
import { createNotificationInternal } from "../../controllers/notification.controller.js";
import { successResponse, errorResponse } from "../../utils/response.util.js";
import { getDayRangeVN } from "../../utils/date.util.js";
import { resolvePatientNotificationEmail, sendMriRescheduleEmail } from "../../services/email.service.js";
import { recordAuditLog, AUDIT_ACTIONS } from "../../services/auditLog.service.js";

const fmtVN = (d) => new Date(d).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" });

/**
 * UC-REC-04 — Tìm khung giờ chụp trống gần nhất (không cần slot tạo sẵn).
 * Duyệt từng ngày (tối đa maxDays) và từng phòng MRI đang hoạt động theo giờ mở cửa,
 * bỏ qua giờ đã qua và các khung trùng với slot đã đặt / đang chụp.
 */
const findFreeWindow = async (hospitalId, fromDate, maxDays = 1, { dayStartMin = 0, dayEndMin = 1440, excludeRoomId = null, extraTakenByRoom = null } = {}) => {
  const roomQuery = { hospitalId, status: 'active' };
  if (excludeRoomId) roomQuery._id = { $ne: excludeRoomId };
  const rooms = await MriRoom.find(roomQuery).lean();
  if (!rooms.length) return null;
  const earliest = Math.max(Date.now(), new Date(fromDate).getTime());
  const dayRanges = Array.from({ length: maxDays }, (_, d) => {
    const { startOfDay } = getDayRangeVN(new Date(new Date(fromDate).getTime() + d * 86400000));
    return { startOfDay, dayEnd: startOfDay.getTime() + 86400000 };
  });
  const rangeStart = dayRanges[0].startOfDay;
  const rangeEnd = new Date(dayRanges[dayRanges.length - 1].dayEnd);
  const allTakenSlots = await MriSlot.find({
    hospitalId,
    roomId: { $in: rooms.map((r) => r._id) },
    startTime: { $gte: rangeStart, $lt: rangeEnd },
    status: { $in: ['booked', 'in_progress'] },
  }).select('roomId startTime endTime').lean();

  const slotsByRoom = new Map();
  for (const sl of allTakenSlots) {
    const key = String(sl.roomId);
    if (!slotsByRoom.has(key)) slotsByRoom.set(key, []);
    slotsByRoom.get(key).push(sl);
  }

  for (let d = 0; d < maxDays; d++) {
    const { startOfDay, dayEnd } = dayRanges[d];
    let best = null;
    for (const room of rooms) {
      const takenDb = (slotsByRoom.get(String(room._id)) || []).filter((t) => {
        const ts = new Date(t.startTime).getTime();
        return ts >= startOfDay.getTime() && ts < dayEnd;
      });
      const extraTaken = (extraTakenByRoom?.[String(room._id)] || []).filter((t) => {
        const ts = new Date(t.startTime).getTime();
        return ts >= startOfDay.getTime() && ts < dayEnd;
      });
      const taken = [...takenDb, ...extraTaken];
      // Phòng đã đủ số ca tối đa trong ngày thì bỏ qua
      if (taken.length >= (room.maxSlotsPerDay || 16)) continue;
      const toMin = (hhmm, fallback) => {
        const [hh, mm] = String(hhmm || fallback).split(":").map(Number);
        return hh * 60 + (mm || 0);
      };
      // Duyệt từ giờ mở cửa đến giờ đóng cửa (phòng cấp cứu có thể mở 00:00 – 24:00)
      const openMin = toMin(room.operatingHours?.start, "07:00");
      const closeMin = toMin(room.operatingHours?.end, "17:00");
      const dur = room.slotDurationMinutes || 30;
      for (let t = openMin; t + dur <= closeMin; t += dur) {
        const s = startOfDay.getTime() + t * 60000;
        const e = s + dur * 60000;
        if (s < earliest) continue;
        // Giới hạn khung giờ trong ngày (VD lịch dời cho bệnh nhân thường chỉ trong 07:00–20:00)
        if (t < dayStartMin || t + dur > dayEndMin) continue;
        if (taken.some((t) => s < new Date(t.endTime).getTime() && e > new Date(t.startTime).getTime())) continue;
        if (!best || s < best.start.getTime()) best = { room, start: new Date(s), end: new Date(e) };
        break;
      }
    }
    if (best) return best;
  }
  return null;
};

// ─── A.1 — Lấy danh sách phòng MRI ───────────────────────────────────────────
export const getRooms = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) return errorResponse(res, "Bạn chưa được gán vào bệnh viện nào.", 403);

    const rooms = await MriRoom.find({ hospitalId }).sort({ name: 1 }).lean();
    return successResponse(res, rooms, "Lấy danh sách phòng MRI thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

const ADMIN_ROOM_ROLES = ["admin", "system_admin", "hospital_admin"];
const UPDATE_ROOM_ROLES = [...ADMIN_ROOM_ROLES, "technician"];
const ROOM_STATUSES = ["active", "maintenance", "inactive"];

// ─── A.1 — Tạo phòng MRI mới ─────────────────────────────────────────────────
export const createRoom = async (req, res) => {
  try {
    if (!ADMIN_ROOM_ROLES.includes(req.user.role)) {
      return errorResponse(res, "Chỉ admin mới có thể thêm phòng MRI.", 403);
    }
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) return errorResponse(res, "Bạn chưa được gán vào bệnh viện nào.", 403);

    const { name, modelMachine, location, maxSlotsPerDay, slotDurationMinutes, operatingHours, notes } = req.body;
    if (!name) return errorResponse(res, "Tên phòng MRI là bắt buộc.", 400);

    const room = new MriRoom({
      hospitalId,
      name,
      modelMachine: modelMachine || "",
      location: location || "",
      maxSlotsPerDay: maxSlotsPerDay || 16,
      slotDurationMinutes: slotDurationMinutes || 30,
      operatingHours: operatingHours || { start: "07:00", end: "17:00" },
      notes: notes || "",
    });
    await room.save();
    return successResponse(res, room, "Tạo phòng MRI thành công.", 201);
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── A.1 — Cập nhật phòng MRI ────────────────────────────────────────────────
export const updateRoom = async (req, res) => {
  try {
    if (!UPDATE_ROOM_ROLES.includes(req.user.role)) {
      return errorResponse(res, "Bạn không có quyền cập nhật phòng MRI.", 403);
    }
    const room = await MriRoom.findOne({ _id: req.params.id, hospitalId: req.user.hospitalId });
    if (!room) return errorResponse(res, "Không tìm thấy phòng MRI.", 404);

    if (req.body.status !== undefined && !ROOM_STATUSES.includes(req.body.status)) {
      return errorResponse(res, "Trạng thái phòng MRI không hợp lệ.", 400);
    }
    for (const numField of ["maxSlotsPerDay", "slotDurationMinutes"]) {
      if (req.body[numField] !== undefined && !(Number(req.body[numField]) > 0)) {
        return errorResponse(res, "Số ca mỗi ngày và thời lượng mỗi ca phải lớn hơn 0.", 400);
      }
    }

    const allowedFields = req.user.role === "technician"
      ? ["modelMachine", "location", "status", "maxSlotsPerDay", "slotDurationMinutes", "operatingHours", "notes"]
      : ["name", "modelMachine", "location", "status", "maxSlotsPerDay", "slotDurationMinutes", "operatingHours", "notes"];
    if (allowedFields.includes("name") && req.body.name !== undefined && !String(req.body.name).trim()) {
      return errorResponse(res, "Tên phòng MRI không được để trống.", 400);
    }
    if (req.body.operatingHours !== undefined) {
      const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
      const s = req.body.operatingHours?.start;
      const e = req.body.operatingHours?.end;
      if (!hhmm.test(String(s || "")) || !hhmm.test(String(e || "")) || s >= e) {
        return errorResponse(res, "Giờ hoạt động không hợp lệ (định dạng HH:mm và giờ mở < giờ đóng).", 400);
      }
    }

    const nextStatus = req.body.status;
    let plannedMoves = [];
    if (nextStatus && nextStatus !== room.status && ["maintenance", "inactive"].includes(nextStatus)) {
      const inProgressCount = await MriSlot.countDocuments({ hospitalId: room.hospitalId, roomId: room._id, status: "in_progress" });
      if (inProgressCount > 0) {
        return errorResponse(res, "Phòng đang có ca chụp diễn ra. Vui lòng hoàn tất hoặc giải phóng ca đang chụp trước khi chuyển trạng thái.", 400);
      }

      const upcomingBooked = await MriSlot.find({
        hospitalId: room.hospitalId,
        roomId: room._id,
        status: "booked",
        endTime: { $gte: new Date() },
      }).sort({ startTime: 1 });

      if (upcomingBooked.length > 0) {
        const extraTakenByRoom = {};
        for (const slot of upcomingBooked) {
          const fromMs = Math.max(Date.now(), new Date(slot.startTime).getTime());
          const win = await findFreeWindow(room.hospitalId, fromMs, 7, {
            excludeRoomId: room._id,
            extraTakenByRoom,
          });
          if (!win) {
            return errorResponse(
              res,
              `Phòng còn ${upcomingBooked.length} lịch hẹn sắp tới nhưng các phòng MRI khác không đủ chỗ trống để tự động dời. Vui lòng hủy hoặc dời lịch trước.`,
              409
            );
          }
          const rKey = String(win.room._id);
          extraTakenByRoom[rKey] = [...(extraTakenByRoom[rKey] || []), { startTime: win.start, endTime: win.end }];
          plannedMoves.push({ slot, win });
        }
      }
    }

    allowedFields.forEach(f => {
      if (req.body[f] !== undefined) {
        room[f] = f === "name" ? String(req.body[f]).trim() : req.body[f];
      }
    });

    await room.save();

    if (plannedMoves.length > 0) {
      const statusLabel = nextStatus === "maintenance" ? "Bảo trì" : "Ngừng hoạt động";
      for (const { slot, win } of plannedMoves) {
        const prevStart = slot.startTime;
        slot.roomId = win.room._id;
        slot.startTime = win.start;
        slot.endTime = win.end;
        slot.rescheduledFrom = prevStart;
        slot.rescheduledReason = `${room.name} chuyển sang ${statusLabel}`;
        await slot.save();

        if (slot.patientId) {
          try {
            await createNotificationInternal({
              hospitalId: room.hospitalId,
              recipientId: slot.patientId,
              senderId: req.user.id,
              type: "slot_rescheduled",
              title: "📅 Lịch chụp MRI đã được chuyển phòng",
              message: `Do ${room.name} chuyển sang ${statusLabel}, lịch chụp MRI của bạn được chuyển sang ${win.room.name} lúc ${fmtVN(win.start)}.`,
              relatedId: slot.visitId || slot._id,
            });
          } catch (notifErr) {
            console.warn("⚠️ Không thể gửi thông báo chuyển phòng MRI:", notifErr.message);
          }
        }
      }
    }

    const roomPayload = room.toObject ? room.toObject() : room;
    roomPayload.rescheduledCount = plannedMoves.length;
    return successResponse(
      res,
      roomPayload,
      plannedMoves.length > 0
        ? `Cập nhật phòng MRI thành công và đã tự động dời ${plannedMoves.length} lịch hẹn sang phòng đang hoạt động.`
        : "Cập nhật phòng MRI thành công."
    );
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── A.1 — Xóa (deactivate) phòng MRI ───────────────────────────────────────
export const deleteRoom = async (req, res) => {
  try {
    if (!ADMIN_ROOM_ROLES.includes(req.user.role)) {
      return errorResponse(res, "Chỉ admin mới có thể xóa phòng MRI.", 403);
    }
    const room = await MriRoom.findOne({ _id: req.params.id, hospitalId: req.user.hospitalId });
    if (!room) return errorResponse(res, "Không tìm thấy phòng MRI.", 404);

    // Kiểm tra có slot đang chụp hoặc sắp tới không
    const upcomingSlots = await MriSlot.countDocuments({
      hospitalId: room.hospitalId,
      roomId: room._id,
      $or: [
        { status: 'in_progress' },
        { startTime: { $gte: new Date() }, status: 'booked' }
      ]
    });
    if (upcomingSlots > 0) {
      return errorResponse(res, `Phòng này còn ${upcomingSlots} lịch hẹn sắp tới. Hủy hoặc dời lịch trước khi xóa.`, 400);
    }

    room.status = 'inactive';
    await room.save();
    return successResponse(res, null, "Đã tắt hoạt động phòng MRI.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── A.2 — Đặt lịch chụp tự động ────────────────────────────────────────────
export const autoScheduleSlot = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    const { visitId, preferredDate, priority = 5 } = req.body;

    if (!visitId) return errorResponse(res, "Thiếu ID lượt khám.", 400);

    const visit = await Visit.findOne({ _id: visitId, hospitalId });
    if (!visit) return errorResponse(res, "Không tìm thấy lượt khám.", 404);
    if (["hoàn tất", "đã đóng", "đã hủy", "no_show"].includes(visit.status)) {
      return errorResponse(res, `Lượt khám đã ở trạng thái "${visit.status}", không thể xếp phòng chụp MRI.`, 400);
    }

    const existingBooking = await MriSlot.findOne({
      hospitalId,
      visitId: visit._id,
      status: { $in: ['booked', 'in_progress'] },
    }).populate('roomId', 'name status').lean();
    if (existingBooking?.roomId?.status === 'active') {
      return successResponse(res, {
        slot: existingBooking,
        room: { id: existingBooking.roomId._id, name: existingBooking.roomId.name },
        startTime: existingBooking.startTime,
        endTime: existingBooking.endTime,
        action: 'already_booked',
      }, `Ca này đã được xếp vào ${existingBooking.roomId.name}.`);
    }

    // Tìm tất cả phòng active
    const rooms = await MriRoom.find({ hospitalId, status: 'active' }).lean();
    if (!rooms.length) return errorResponse(res, "Bệnh viện chưa có phòng MRI nào đang hoạt động.", 400);

    const { startOfDay: searchDate, endOfDay } = getDayRangeVN(preferredDate || new Date());

    // Batch-fetch toàn bộ slot trong ngày cho tất cả phòng active trong 1 truy vấn duy nhất (khử 2xN round-trips)
    const roomIds = rooms.map((r) => r._id);
    const allDaySlots = await MriSlot.find({
      roomId: { $in: roomIds },
      startTime: { $gte: searchDate, $lte: endOfDay },
      status: { $in: ['booked', 'in_progress'] }
    }).select('roomId startTime endTime').sort({ startTime: 1 }).lean();

    const slotsByRoomId = new Map();
    for (const s of allDaySlots) {
      const key = String(s.roomId);
      if (!slotsByRoomId.has(key)) slotsByRoomId.set(key, []);
      slotsByRoomId.get(key).push(s);
    }

    const candidateRooms = [];
    for (const room of rooms) {
      const roomSlots = slotsByRoomId.get(String(room._id)) || [];
      if (roomSlots.length < room.maxSlotsPerDay) {
        candidateRooms.push({ room, count: roomSlots.length, existingSlots: roomSlots });
      }
    }

    if (!candidateRooms.length) {
      return errorResponse(res, "Không có phòng MRI trống trong ngày đã chọn. Thử ngày khác.", 400);
    }

    candidateRooms.sort((a, b) => a.count - b.count);

    let bestRoom = null;
    let slotStart = null;
    let slotEnd = null;

    for (const { room, existingSlots } of candidateRooms) {

      // Tính giờ bắt đầu theo múi giờ chuẩn VN (GMT+7) dựa trên offset từ searchDate (00:00:00 GMT+7)
      // Tránh dùng Date.prototype.setHours vì setHours bị lệch theo múi giờ cục bộ của server runtime (UTC)
      const [startH, startM] = (room.operatingHours?.start || "07:00").split(":").map(Number);
      const [endH, endM] = (room.operatingHours?.end || "20:00").split(":").map(Number);
      const dayEndCloseMs = searchDate.getTime() + ((Number.isFinite(endH) ? endH : 20) * 60 + (Number.isFinite(endM) ? endM : 0)) * 60000;

      for (let i = 0; i < room.maxSlotsPerDay; i++) {
        const candidateStartMs = searchDate.getTime() + (startH * 60 + startM + i * room.slotDurationMinutes) * 60000;
        const candidateEndMs = candidateStartMs + room.slotDurationMinutes * 60000;
        if (candidateEndMs > dayEndCloseMs) break; // không đặt lịch vượt quá giờ đóng cửa phòng máy
        if (candidateStartMs < Date.now()) continue; // UC-REC-04: không đặt lịch vào giờ đã qua

        // Kiểm tra xem khung giờ này có bị trùng với slot nào đã đặt không (chống đè slot khi có ca hủy ở giữa)
        const isConflict = existingSlots.some(s => {
          const sStart = new Date(s.startTime).getTime();
          const sEnd = new Date(s.endTime).getTime();
          return candidateStartMs < sEnd && candidateEndMs > sStart;
        });

        if (!isConflict) {
          bestRoom = room;
          slotStart = new Date(candidateStartMs);
          slotEnd = new Date(candidateEndMs);
          break;
        }
      }

      if (bestRoom && slotStart) break;
    }

    if (!bestRoom || !slotStart) {
      return errorResponse(res, "Không còn khung giờ trống trong ngày đã chọn ở tất cả các phòng MRI.", 400);
    }

    const slot = new MriSlot({
      hospitalId,
      roomId: bestRoom._id,
      visitId: visit._id,
      patientId: visit.patientId,
      technicianId: visit.technicianId || null,
      startTime: slotStart,
      endTime: slotEnd,
      status: 'booked',
      priority: Number(priority),
    });
    await slot.save();

    // Cập nhật visit status và gắn slotId vào mriOrder
    if (!visit.mriOrder) visit.mriOrder = {};
    visit.mriOrder.slotId = slot._id;
    if (["đang chờ", "đang khám", "chờ chụp", "chờ chụp lại", "chờ chụp sau phẫu thuật"].includes(visit.status)) {
      if (visit.status === "đang chờ" || visit.status === "đang khám") {
        visit.status = 'chờ chụp';
      }
    }
    await visit.save();

    // Thông báo cho KTV (A.6 tiền đề)
    if (visit.technicianId) {
      try {
        await createNotificationInternal({
          hospitalId,
          recipientId: visit.technicianId,
          senderId: req.user.id,
          type: "mri_scheduled",
          title: "📅 Lịch chụp MRI mới",
          message: `Đã đặt lịch chụp MRI vào ${slotStart.toLocaleString('vi-VN')} tại ${bestRoom.name}.`,
          relatedId: slot._id,
        });
      } catch (notifErr) {
        console.warn("⚠️ Không thể gửi thông báo lịch MRI:", notifErr.message);
      }
    }

    return successResponse(res, {
      slot,
      room: { id: bestRoom._id, name: bestRoom.name },
      startTime: slotStart,
      endTime: slotEnd,
    }, "Đặt lịch chụp MRI thành công.", 201);
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── A.3 — Xem lịch phòng MRI theo tuần ────────────────────────────────────
export const getWeeklySchedule = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    if (!hospitalId) return errorResponse(res, "Bạn chưa được gán vào bệnh viện nào.", 403);

    const { weekStart, roomId } = req.query;
    if (weekStart && Number.isNaN(new Date(weekStart).getTime())) {
      return errorResponse(res, "Ngày bắt đầu tuần không hợp lệ.", 400);
    }

    const startDate = weekStart ? new Date(weekStart) : (() => {
      const now = new Date();
      const day = now.getDay();
      const diff = now.getDate() - (day === 0 ? 6 : day - 1); // Thứ 2
      const monday = new Date(now.setDate(diff));
      const { startOfDay } = getDayRangeVN(monday);
      return startOfDay;
    })();
    const endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + 7);

    const roomFilter = { hospitalId };
    if (roomId) roomFilter._id = roomId;
    const rooms = await MriRoom.find(roomFilter).lean();

    const slotFilter = {
      hospitalId,
      startTime: { $gte: startDate, $lt: endDate }
    };
    if (roomId) slotFilter.roomId = roomId;

    const slots = await MriSlot.find(slotFilter)
      .populate("patientId", "profile.name profile.fullName email")
      .populate("technicianId", "profile.name")
      .sort({ startTime: 1 })
      .lean();

    // Group slots theo roomId
    const schedule = rooms.map(room => ({
      room,
      slots: slots.filter(s => s.roomId.toString() === room._id.toString())
    }));

    return successResponse(res, { weekStart: startDate, schedule }, "Lấy lịch MRI tuần thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── A.4 — Xử lý cấp cứu (Emergency Override) ────────────────────────────────
// Xếp lịch khẩn nâng ca lên "khẩn cấp", và mức này được miễn cổng viện phí. Vì vậy chỉ bác sĩ mới được
// nâng ưu tiên; vai trò còn lại chỉ xếp lịch cho ca đã là cấp cứu và đã có chỉ định của bác sĩ.
const PRIORITY_ESCALATION_ROLES = ["doctor", "department_head", "radiologist"];
const checkEmergencySchedulingAllowed = (visit, user) => {
  if (PRIORITY_ESCALATION_ROLES.includes(user.role)) return null;
  if (visit.priority !== "khẩn cấp") {
    return "Ca này chưa được xác định là cấp cứu. Chỉ bác sĩ mới được nâng mức ưu tiên.";
  }
  if (!visit.mriOrder?.orderedAt) {
    return "Ca cấp cứu này chưa có chỉ định chụp MRI của bác sĩ.";
  }
  return null;
};

export const handleEmergencyOverride = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId;
    const { visitId, preferredDate } = req.body;

    if (!visitId) return errorResponse(res, "Thiếu ID lượt khám cấp cứu.", 400);

    const visit = await Visit.findOne({ _id: visitId, hospitalId });
    if (!visit) return errorResponse(res, "Không tìm thấy lượt khám.", 404);

    const guardError = checkEmergencySchedulingAllowed(visit, req.user);
    if (guardError) return errorResponse(res, guardError, 403);

    const now = new Date();

    // 1. Ca cấp cứu đã có lịch chụp thì không xếp thêm
    const alreadyBooked = await MriSlot.findOne({ hospitalId, visitId: visit._id, status: { $in: ['booked', 'in_progress'] } })
      .populate("roomId", "name").lean();
    if (alreadyBooked) {
      return successResponse(res, { slot: alreadyBooked, action: 'already_booked' }, "Ca cấp cứu này đã có lịch chụp MRI.");
    }

    // 2. Còn khung giờ trống trong ngày (tính theo giờ hoạt động thực tế của phòng máy) → đặt ngay, ưu tiên 1
    const window = await findFreeWindow(hospitalId, now, 1);
    if (window) {
      const slot = await MriSlot.create({
        hospitalId,
        roomId: window.room._id,
        visitId: visit._id,
        patientId: visit.patientId,
        startTime: window.start,
        endTime: window.end,
        status: 'booked',
        priority: 1,
      });
      if (!visit.mriOrder) visit.mriOrder = {};
      visit.mriOrder.slotId = slot._id;
      visit.status = 'chờ chụp';
      visit.priority = 'khẩn cấp';
      await visit.save();
      await recordAuditLog({
        action: AUDIT_ACTIONS.MRI_EMERGENCY_SCHEDULED,
        actorId: req.user.id,
        actorRole: req.user.role,
        hospitalId,
        targetModel: "Visit",
        targetId: String(visit._id),
        metadata: { action: "booked_empty_slot", slotId: String(slot._id) },
      });
      return successResponse(res, {
        slot: { ...slot.toObject(), roomId: { _id: window.room._id, name: window.room.name } },
        action: 'booked_empty_slot',
        message: `Đã xếp ca cấp cứu vào ${window.room.name} lúc ${fmtVN(window.start)}.`
      }, "Xử lý cấp cứu thành công.");
    }

    // 3. Hết chỗ trong ngày — chọn slot bệnh nhân thường gần nhất thuộc phòng đang hoạt động để nhường cho cấp cứu
    const activeRoomIds = await MriRoom.find({ hospitalId, status: 'active' }).distinct('_id');
    if (!activeRoomIds.length) {
      return errorResponse(res, "Bệnh viện hiện không có phòng MRI nào đang hoạt động để xếp lịch cấp cứu.", 400);
    }
    const normalSlot = await MriSlot.findOne({
      hospitalId,
      roomId: { $in: activeRoomIds },
      startTime: { $gte: now },
      status: 'booked',
      priority: { $gt: 1 } // Không phải cấp cứu
    }).sort({ startTime: 1 }).populate("patientId", "profile.name profile.fullName email").populate("roomId", "name");

    if (!normalSlot) {
      return errorResponse(res, "Phòng máy đã kín lịch và không có ca thường nào để dời. Liên hệ quản lý phòng máy.", 400);
    }

    // Gợi ý khung giờ trống mới cho bệnh nhân bị dời (tìm từ ngày hôm sau, tối đa 7 ngày)
    const { endOfDay: todayEnd } = getDayRangeVN(now);
    const suggestion = await findFreeWindow(hospitalId, new Date(todayEnd.getTime() + 1), 7, { dayStartMin: 7 * 60, dayEndMin: 20 * 60 });

    // Soạn bản nháp thông báo dời lịch (chưa gửi — lễ tân phải xác nhận)
    const draftNotification = {
      patientName: normalSlot.patientId?.profile?.name || normalSlot.patientId?.profile?.fullName || "Bệnh nhân",
      patientEmail: normalSlot.patientId?.email,
      originalSlotId: normalSlot._id,
      originalStartTime: normalSlot.startTime,
      roomName: normalSlot.roomId?.name || '',
      emergencyVisitId: visit._id,
      suggestedNewStartTime: suggestion?.start || null,
      suggestedRoomName: suggestion?.room?.name || null,
      message: `Kính gửi quý bệnh nhân, do có ca cấp cứu cần ưu tiên, lịch chụp MRI của bạn lúc ${fmtVN(normalSlot.startTime)} được dời sang ${suggestion ? fmtVN(suggestion.start) : 'thời điểm khác (lễ tân sẽ liên hệ)'}. Xin lỗi vì sự bất tiện này.`,
      requiresConfirmation: true, // Lễ tân phải bấm xác nhận
    };

    return successResponse(res, {
      action: 'requires_reschedule_confirmation',
      draftNotification,
      slotToReschedule: normalSlot,
    }, "Cần xác nhận dời lịch bệnh nhân thường. Lễ tân vui lòng xác nhận trước khi thông báo.", 202);
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── A.4 — Xác nhận dời lịch và đặt slot cho cấp cứu ───────────────────────
export const confirmReschedule = async (req, res) => {
  try {
    const { slotId, emergencyVisitId } = req.body;
    if (!slotId || !emergencyVisitId) {
      return errorResponse(res, "Thiếu slotId hoặc emergencyVisitId.", 400);
    }

    const slot = await MriSlot.findOne({ _id: slotId, hospitalId: req.user.hospitalId });
    if (!slot) return errorResponse(res, "Không tìm thấy slot.", 404);
    if (slot.status !== "booked" || !(Number(slot.priority) > 1)) {
      return errorResponse(res, "Chỉ có thể dời lịch slot bệnh nhân thường đang ở trạng thái đã đặt (booked).", 409);
    }
    const targetRoom = await MriRoom.findOne({ _id: slot.roomId, hospitalId: req.user.hospitalId }).select("name status").lean();
    if (!targetRoom || targetRoom.status !== "active") {
      return errorResponse(res, "Phòng máy của khung giờ này đang bảo trì hoặc ngừng hoạt động. Vui lòng bấm xếp lịch lại.", 409);
    }

    // Lưu lại thông tin slot cũ
    const originalVisitId = slot.visitId;
    const originalStartTime = slot.startTime;

    // Đặt slot cho ca cấp cứu
    const emergencyVisit = await Visit.findOne({ _id: emergencyVisitId, hospitalId: req.user.hospitalId });
    if (!emergencyVisit) return errorResponse(res, "Không tìm thấy lượt khám cấp cứu.", 404);
    const guardError = checkEmergencySchedulingAllowed(emergencyVisit, req.user);
    if (guardError) return errorResponse(res, guardError, 403);
    await recordAuditLog({
      action: AUDIT_ACTIONS.MRI_EMERGENCY_SCHEDULED,
      actorId: req.user.id,
      actorRole: req.user.role,
      hospitalId: req.user.hospitalId,
      targetModel: "Visit",
      targetId: String(emergencyVisit._id),
      metadata: { action: "rescheduled_slot", slotId: String(slot._id), displacedVisitId: originalVisitId ? String(originalVisitId) : null },
    });
    slot.visitId = emergencyVisitId;
    slot.patientId = emergencyVisit?.patientId;
    slot.priority = 1;
    slot.status = 'booked';
    slot.rescheduledFrom = originalStartTime;
    slot.rescheduledReason = "Nhường slot cho ca cấp cứu";
    await slot.save();

    if (emergencyVisit) {
      if (!emergencyVisit.mriOrder) emergencyVisit.mriOrder = {};
      emergencyVisit.mriOrder.slotId = slot._id;
      emergencyVisit.status = 'chờ chụp';
      emergencyVisit.priority = 'khẩn cấp';
      await emergencyVisit.save();
    }

    // UC-REC-04: tự động xếp lịch mới cho bệnh nhân bị dời rồi thông báo (in-app + email)
    let newSlot = null;
    let emailSent = false;
    if (originalVisitId) {
      try {
        const originalVisit = await Visit.findById(originalVisitId)
          .populate("patientId", "email profile.notificationEmail profile.email profile.name profile.fullName");
        const { endOfDay: todayEnd } = getDayRangeVN(new Date());
        const win = await findFreeWindow(req.user.hospitalId, new Date(todayEnd.getTime() + 1), 7, { dayStartMin: 7 * 60, dayEndMin: 20 * 60 });
        if (win && originalVisit) {
          newSlot = await MriSlot.create({
            hospitalId: req.user.hospitalId,
            roomId: win.room._id,
            visitId: originalVisit._id,
            patientId: originalVisit.patientId?._id || originalVisit.patientId,
            startTime: win.start,
            endTime: win.end,
            status: 'booked',
            priority: 5,
            rescheduledFrom: originalStartTime,
            rescheduledReason: "Dời lịch do nhường slot cho ca cấp cứu",
          });
        }
        if (originalVisit?.patientId) {
          const patientName = originalVisit.patientId.profile?.name || originalVisit.patientId.profile?.fullName || "Quý bệnh nhân";
          await createNotificationInternal({
            hospitalId: req.user.hospitalId,
            recipientId: originalVisit.patientId._id || originalVisit.patientId,
            senderId: req.user.id,
            type: "slot_rescheduled",
            title: "📅 Lịch chụp MRI đã được dời",
            message: newSlot
              ? `Do có ca cấp cứu cần ưu tiên, lịch chụp MRI lúc ${fmtVN(originalStartTime)} đã được dời sang ${fmtVN(newSlot.startTime)} (${win.room.name}).`
              : "Do có ca cấp cứu cần ưu tiên, lịch chụp MRI của bạn đã được dời. Lễ tân sẽ liên hệ để sắp xếp lại.",
            relatedId: originalVisitId,
          });
          emailSent = await sendMriRescheduleEmail({
            toEmail: resolvePatientNotificationEmail(originalVisit.patientId),
            patientName,
            oldTime: originalStartTime,
            newTime: newSlot?.startTime || null,
          });
        }
      } catch (notifErr) {
        console.warn("⚠️ Không thể xếp lại lịch / thông báo cho bệnh nhân bị dời:", notifErr.message);
      }
    }

    // Gửi thông báo tự động cho Kỹ thuật viên qua notification system
    if (slot.technicianId) {
      try {
        await createNotificationInternal({
          hospitalId: req.user.hospitalId,
          recipientId: slot.technicianId,
          senderId: req.user.id,
          type: "emergency_slot_override",
          title: "🚨 CA CẤP CỨU CHÈN LỊCH CHỤP MRI",
          message: `Slot chụp lúc ${slot.startTime.toLocaleString('vi-VN')} đã được điều phối cho ca cấp cứu khẩn cấp.`,
          relatedId: slot._id,
        });
      } catch (ktvErr) {
        console.warn("⚠️ Không thể gửi thông báo cho KTV:", ktvErr.message);
      }
    }

    return successResponse(
      res,
      { slot, newSlot, emailSent },
      newSlot
        ? `Đã nhường slot cho ca cấp cứu và dời bệnh nhân thường sang ${fmtVN(newSlot.startTime)}.`
        : "Đã nhường slot cho ca cấp cứu. Chưa tìm được khung giờ mới trong 7 ngày — vui lòng liên hệ bệnh nhân."
    );
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── A.5 — Giải phóng phòng sau khi chụp xong ────────────────────────────────
export const releaseRoom = async (req, res) => {
  try {
    if (!["technician", "radiologist", "doctor", "department_head", "hospital_admin"].includes(req.user?.role)) {
      return errorResponse(res, "Chỉ nhân viên phòng chụp MRI hoặc bác sĩ mới có quyền giải phóng buồng chụp.", 403);
    }

    const { slotId } = req.params;
    if (!req.user.hospitalId) {
      return errorResponse(res, "Không có quyền thao tác trên phòng chụp của bệnh viện.", 403);
    }

    const slot = await MriSlot.findById(slotId);
    if (!slot) return errorResponse(res, "Không tìm thấy slot.", 404);
    if (String(slot.hospitalId) !== String(req.user.hospitalId)) {
      return errorResponse(res, "Không có quyền thao tác trên phòng chụp của bệnh viện khác.", 403);
    }

    slot.status = 'completed';
    await slot.save();

    // Cập nhật trạng thái visit (chỉ chuyển 'chờ kết quả AI' khi thực sự có AiJob đang chạy/chờ)
    let movedToAi = false;
    if (slot.visitId) {
      const visit = await Visit.findById(slot.visitId);
      if (visit && visit.status === 'đang chụp') {
        let activeAiJob = null;
        if (visit.mriOrder?.requestAiAnalysis) {
          activeAiJob = await AiJob.findOne({
            visitId: visit._id,
            status: { $in: ['queued', 'running'] },
          })
            .select('_id')
            .lean();
        }
        movedToAi = Boolean(visit.mriOrder?.requestAiAnalysis && activeAiJob);
        visit.status = movedToAi ? 'chờ kết quả AI' : 'chờ bác sĩ đọc';
        await visit.save();
      }
    }

    return successResponse(res, { slot }, movedToAi ? "Đã giải phóng phòng MRI và chuyển trạng thái chờ AI." : "Đã giải phóng phòng MRI và chuyển trạng thái chờ bác sĩ đọc.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};

// ─── Lấy slots của một visit ─────────────────────────────────────────────────
export const getSlotsByVisit = async (req, res) => {
  try {
    if (!req.user?.hospitalId) {
      return errorResponse(res, "Không có quyền xem lịch chụp bệnh viện.", 403);
    }
    const { visitId } = req.params;
    const slots = await MriSlot.find({ visitId, hospitalId: req.user.hospitalId })
      .populate("roomId", "name location")
      .sort({ startTime: 1 })
      .lean();
    return successResponse(res, slots, "Lấy lịch chụp của lượt khám thành công.");
  } catch (err) {
    return errorResponse(res, "Lỗi máy chủ: " + err.message, 500);
  }
};
