import { QueueTicket } from "../models/queueTicket.model.js";
import { QueueCounter } from "../models/queueCounter.model.js";
import "../models/user.model.js"; // đăng ký model User cho populate
import { Hospital } from "../models/hospital.model.js";
import { Visit } from "../models/visit.model.js";
import { acquireDistributedLock, releaseDistributedLock } from "../models/systemLock.model.js";
import { publishQueueEvent } from "./queueEvents.service.js";

/**
 * UC-PAT-03 — Lấy số tiếp đón online.
 * Luật gọi số: người lỡ lượt quay lại (lễ tân bấm "Đã tới") được chèn lên gọi ngay tiếp theo,
 * sau đó mới tới số kế tiếp theo thứ tự. Gọi mà vắng thì giữ số, không phải lấy lại — nên không có "khung tới muộn".
 */

export const AVG_SERVE_MINUTES = 10; // mặc định số phút tiếp nhận mỗi người; bệnh viện chỉnh ở Hospital.queueSettings
export const ACTIVE_STATUSES = ["waiting", "called", "missed", "arrived"];

const httpError = (status, message) => Object.assign(new Error(message), { status });

/** "YYYY-MM-DD" theo giờ Việt Nam. */
export const todayKey = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

const isLateArrival = (t, cursor) => t.status === "arrived" && t.number <= cursor;
const byArrival = (a, b) => new Date(a.arrivedAt || 0) - new Date(b.arrivedAt || 0) || a.number - b.number;

/** Số sẽ được gọi tiếp: người lỡ lượt đã quay lại (tới trước gọi trước) → số kế tiếp chưa gọi. */
export const pickNextTicket = (tickets, cursor) => {
  const late = tickets.filter((t) => isLateArrival(t, cursor)).sort(byArrival);
  if (late.length) return late[0];
  const next = tickets
    .filter((t) => ["waiting", "arrived"].includes(t.status) && t.number > cursor)
    .sort((a, b) => a.number - b.number);
  return next[0] || null;
};

/** Số đang gọi hiển thị: số vừa được gọi gần nhất (có thể là người lỡ lượt số nhỏ), chưa ai đang gọi thì lấy con trỏ. */
export const currentNumber = (tickets, cursor) => {
  const calling = tickets.filter((t) => t.status === "called").sort((a, b) => new Date(b.calledAt || 0) - new Date(a.calledAt || 0));
  return calling[0]?.number ?? cursor;
};

/** Thống kê cho bệnh nhân: số đang gọi, số người phía trước, giờ dự kiến tới lượt. */
export const ticketStats = (tickets, cursor, mine, now = new Date(), avgMinutes = AVG_SERVE_MINUTES) => {
  const stats = { current: currentNumber(tickets, cursor), ahead: null, estimatedAt: null };
  if (!mine) return stats;
  const lateQueue = tickets.filter((t) => isLateArrival(t, cursor)).sort(byArrival);
  let ahead = null;
  if (mine.status === "called") ahead = 0;
  else if (isLateArrival(mine, cursor)) ahead = lateQueue.findIndex((t) => String(t._id) === String(mine._id));
  else if (["waiting", "arrived"].includes(mine.status)) {
    ahead = lateQueue.length + tickets.filter((t) => ["waiting", "arrived"].includes(t.status) && t.number > cursor && t.number < mine.number).length;
  }
  if (ahead === null) return stats;
  return { ...stats, ahead, estimatedAt: new Date(now.getTime() + ahead * avgMinutes * 60000) };
};

/** Số phút tiếp nhận trung bình mỗi người: số nguyên 1–60. */
export const normalizeQueueSettings = (body = {}) => {
  const n = Number(body.avgServeMinutes);
  if (!Number.isInteger(n) || n < 1 || n > 60) return { settings: null, error: "Số phút mỗi người phải là số nguyên từ 1 đến 60." };
  return { settings: { avgServeMinutes: n }, error: null };
};

export const getQueueSettings = async (hospitalId) => {
  const h = await Hospital.findById(hospitalId).select("queueSettings").lean();
  return { avgServeMinutes: h?.queueSettings?.avgServeMinutes || AVG_SERVE_MINUTES };
};

export const saveQueueSettings = async (hospitalId, body) => {
  const { settings, error } = normalizeQueueSettings(body);
  if (error) throw httpError(400, error);
  await Hospital.updateOne({ _id: hospitalId }, { $set: { "queueSettings.avgServeMinutes": settings.avgServeMinutes } });
  publishQueueEvent(hospitalId, { type: "settings.updated" });
  return settings;
};

const loadDay = async (hospitalId, dateKey) => {
  const [tickets, counter] = await Promise.all([
    QueueTicket.find({ hospitalId, dateKey })
      .select("_id number status calledAt arrivedAt")
      .setOptions({ bypassPatientIsolation: true })
      .lean(),
    QueueCounter.findOne({ hospitalId, dateKey }).lean(),
  ]);
  return { tickets, cursor: counter?.cursor || 0 };
};

export const findMyTicketToday = async (patientId, now = new Date()) => {
  const dateKey = todayKey(now);
  const active = await QueueTicket.findOne({ patientId, dateKey, status: { $in: ACTIVE_STATUSES } })
    .sort({ createdAt: -1 })
    .lean();
  if (active) return active;
  return QueueTicket.findOne({ patientId, dateKey }).sort({ createdAt: -1 }).lean();
};

export const takeTicket = async (patientId, hospitalId, now = new Date()) => {
  if (!hospitalId) throw httpError(400, "Vui lòng chọn bệnh viện.");
  const dateKey = todayKey(now);
  const lockKey = `take_ticket_${dateKey}_${String(patientId)}`;
  const lock = await acquireDistributedLock(lockKey, { ttlSeconds: 15 });
  if (!lock.acquired) throw httpError(409, "Đang xử lý yêu cầu lấy số của bạn, vui lòng đợi giây lát.");
  try {
    const existingAny = await QueueTicket.findOne({ patientId, dateKey, status: { $in: ACTIVE_STATUSES } }).sort({ createdAt: -1 });
    if (existingAny) {
      if (String(existingAny.hospitalId) === String(hospitalId)) return existingAny;
      throw httpError(409, "Bạn đang có số đang chờ ở một bệnh viện khác hôm nay. Vui lòng huỷ số cũ trước khi lấy số mới.");
    }
    let counter = null;
    for (let i = 0; i < 3; i++) {
      try {
        counter = await QueueCounter.findOneAndUpdate(
          { hospitalId, dateKey },
          { $inc: { lastNumber: 1 }, $setOnInsert: { cursor: 0, visitLastNumber: 0 } },
          { upsert: true, new: true }
        );
        break;
      } catch (err) {
        if (err?.code !== 11000 || i === 2) throw err;
      }
    }
    const ticket = await QueueTicket.create({ hospitalId, patientId, dateKey, number: counter.lastNumber });
    publishQueueEvent(hospitalId, { type: "ticket.taken", number: ticket.number, dateKey });
    return ticket;
  } finally {
    await releaseDistributedLock(lockKey, lock.holder);
  }
};

export const getMyTicket = async (patientId, hospitalId, now = new Date()) => {
  const dateKey = todayKey(now);
  const [ticket, { tickets, cursor }, hospital] = await Promise.all([
    QueueTicket.findOne({ patientId, hospitalId, dateKey }).sort({ createdAt: -1 }).lean(),
    loadDay(hospitalId, dateKey),
    Hospital.findById(hospitalId).select("name nameShort queueSettings").lean(),
  ]);
  const avgServeMinutes = hospital?.queueSettings?.avgServeMinutes || AVG_SERVE_MINUTES;
  const hospitalName = hospital?.name || hospital?.nameShort || "";
  const waiting = tickets.filter((t) => ["waiting", "arrived"].includes(t.status)).length;
  return {
    ticket,
    hospitalId: String(hospitalId),
    hospitalName,
    waiting,
    avgServeMinutes,
    ...ticketStats(tickets, cursor, ticket && ACTIVE_STATUSES.includes(ticket.status) ? ticket : null, now, avgServeMinutes),
  };
};

export const cancelMyTicket = async (patientId, hospitalId, now = new Date()) => {
  const ticket = await QueueTicket.findOneAndUpdate(
    { patientId, hospitalId, dateKey: todayKey(now), status: { $in: ACTIVE_STATUSES } },
    { $set: { status: "cancelled", cancelledAt: now } },
    { new: true }
  );
  if (!ticket) throw httpError(404, "Bạn không có số nào đang chờ.");
  publishQueueEvent(hospitalId, { type: "ticket.cancelled", number: ticket.number, dateKey: ticket.dateKey });
  return ticket;
};

// ── Lễ tân / điều dưỡng ──────────────────────────────────────────────────────

const PATIENT_FIELDS = "email phone profile.name profile.fullName profile.medicalId profile.phone profile.notificationEmail profile.email";

/** Cấp số thứ tự lượt khám tại quầy (Visit.queueNumber) nguyên tử theo bệnh viện + ngày. */
export const allocateVisitQueueNumber = async (hospitalId, { startOfDay, endOfDay }, now = new Date()) => {
  const dateKey = todayKey(now);
  const existingCounter = await QueueCounter.findOne({ hospitalId, dateKey }).select("visitLastNumber").lean();
  if (!existingCounter || !existingCounter.visitLastNumber) {
    const lastTicket = await Visit.findOne({
      hospitalId,
      createdAt: { $gte: startOfDay, $lte: endOfDay },
      queueNumber: { $ne: null },
    })
      .sort({ queueNumber: -1 })
      .select("queueNumber")
      .setOptions({ bypassPatientIsolation: true })
      .lean();
    if (lastTicket?.queueNumber > 0) {
      for (let i = 0; i < 2; i++) {
        try {
          await QueueCounter.findOneAndUpdate(
            { hospitalId, dateKey },
            { $max: { visitLastNumber: lastTicket.queueNumber }, $setOnInsert: { lastNumber: 0, cursor: 0 } },
            { upsert: true, new: true }
          );
          break;
        } catch (err) {
          if (err?.code !== 11000 || i === 1) throw err;
        }
      }
    }
  }
  for (let i = 0; i < 3; i++) {
    try {
      const counter = await QueueCounter.findOneAndUpdate(
        { hospitalId, dateKey },
        { $inc: { visitLastNumber: 1 }, $setOnInsert: { lastNumber: 0, cursor: 0 } },
        { upsert: true, new: true }
      );
      return counter.visitLastNumber;
    } catch (err) {
      if (err?.code !== 11000 || i === 2) throw err;
    }
  }
};

export const listToday = async (hospitalId, now = new Date()) => {
  const dateKey = todayKey(now);
  const [tickets, counter, settings] = await Promise.all([
    QueueTicket.find({ hospitalId, dateKey }).populate("patientId", PATIENT_FIELDS).sort({ number: 1 }).lean(),
    QueueCounter.findOne({ hospitalId, dateKey }).lean(),
    getQueueSettings(hospitalId),
  ]);
  const cursor = counter?.cursor || 0;
  const next = pickNextTicket(tickets, cursor);
  return { tickets, current: currentNumber(tickets, cursor), cursor, nextNumber: next?.number || null, settings };
};

export const callNext = async (hospitalId, now = new Date()) => {
  const dateKey = todayKey(now);
  // Thử vài lần phòng khi 2 quầy bấm gọi cùng lúc trúng cùng 1 số
  for (let attempt = 0; attempt < 3; attempt++) {
    const { tickets, cursor } = await loadDay(hospitalId, dateKey);
    const next = pickNextTicket(tickets, cursor);
    if (!next) throw httpError(404, "Không còn số nào đang chờ.");
    const called = await QueueTicket.findOneAndUpdate(
      { _id: next._id, hospitalId, status: next.status },
      { $set: { status: "called", calledAt: now }, $inc: { callCount: 1 } },
      { new: true }
    ).populate("patientId", PATIENT_FIELDS);
    if (!called) continue;
    if (called.number > cursor) await QueueCounter.updateOne({ hospitalId, dateKey }, { $max: { cursor: called.number } });
    publishQueueEvent(hospitalId, { type: "ticket.called", number: called.number, dateKey });
    return called;
  }
  throw httpError(409, "Số vừa được quầy khác gọi, vui lòng bấm gọi lại.");
};

const transition = async (hospitalId, id, from, set, message, eventType) => {
  const ticket = await QueueTicket.findOneAndUpdate(
    { _id: id, hospitalId, status: { $in: from } },
    { $set: set },
    { new: true }
  ).populate("patientId", PATIENT_FIELDS);
  if (!ticket) throw httpError(409, message);
  publishQueueEvent(hospitalId, { type: eventType, number: ticket.number, dateKey: ticket.dateKey });
  return ticket;
};

export const markMissed = (hospitalId, id, now = new Date()) =>
  transition(hospitalId, id, ["called"], { status: "missed", missedAt: now }, "Chỉ đánh dấu vắng được số đang gọi.", "ticket.missed");

export const markArrived = (hospitalId, id, now = new Date()) =>
  transition(hospitalId, id, ["waiting", "missed"], { status: "arrived", arrivedAt: now }, "Số này không ở trạng thái chờ hoặc vắng.", "ticket.arrived");

export const markServed = (hospitalId, id, now = new Date()) =>
  transition(hospitalId, id, ["called", "arrived"], { status: "served", servedAt: now }, "Chỉ tiếp nhận được số đang gọi hoặc đã có mặt.", "ticket.served");

/**
 * Tự động đánh dấu số thứ tự online hôm nay của bệnh nhân là đã phục vụ (`served`)
 * khi Lễ tân tạo lượt khám (Visit), đồng bộ con trỏ hàng đợi và phát sự kiện SSE.
 * Trả về ticket đã đóng hoặc `null` nếu bệnh nhân đến khám trực tiếp không lấy số online.
 */
export const autoServePatientTicket = async (patientId, hospitalId, now = new Date()) => {
  if (!patientId || !hospitalId) return null;
  const dateKey = todayKey(now);
  const ticket = await QueueTicket.findOneAndUpdate(
    { patientId, hospitalId, dateKey, status: { $in: ["waiting", "called", "arrived"] } },
    { $set: { status: "served", servedAt: now } },
    { sort: { createdAt: -1 }, new: true }
  );
  if (!ticket) return null;
  await QueueCounter.updateOne(
    { hospitalId, dateKey },
    { $max: { cursor: ticket.number } }
  ).catch(() => {});
  publishQueueEvent(hospitalId, { type: "ticket.served", number: ticket.number, dateKey });
  return ticket;
};
