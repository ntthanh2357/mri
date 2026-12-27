import { VitalSign } from "../models/vitalSign.model.js";

/**
 * UC-PAT-12 — Gộp sinh hiệu về một nguồn (VitalSign) để bệnh nhân xem biểu đồ diễn biến.
 * Số đo điều dưỡng nhập ở lượt khám (visit.vitals: huyết áp dạng chuỗi "120/80") được chép sang;
 * mỗi lượt khám giữ đúng 1 bản ghi (visit_id), sửa số đo thì cập nhật bản ghi đó.
 */

const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));

/** Tách chuỗi huyết áp "120/80" → { systolic, diastolic } hoặc null. */
export const parseBloodPressurePair = (raw) => {
  const m = String(raw || "").match(/^\s*(\d{2,3})\s*\/\s*(\d{2,3})\s*$/);
  if (!m) return null;
  const systolic = Number(m[1]);
  const diastolic = Number(m[2]);
  return Number.isFinite(systolic) && Number.isFinite(diastolic) ? { systolic, diastolic } : null;
};

/** Thân nhiệt hợp lý 30–45 °C; ngoài khoảng (nhập nhầm) → null để không làm méo biểu đồ. */
export const normalizeTemperature = (t) => {
  const n = num(t);
  return Number.isFinite(n) && n >= 30 && n <= 45 ? n : null;
};

/** visit.vitals → dữ liệu VitalSign; null nếu thiếu chỉ số bắt buộc (mạch, huyết áp, SpO₂). */
export const vitalFromVisit = (vitals) => {
  if (!vitals) return null;
  const bp = parseBloodPressurePair(vitals.bloodPressure);
  const pulse = num(vitals.pulse);
  const spo2 = num(vitals.spo2);
  if (!bp || !Number.isFinite(pulse) || !Number.isFinite(spo2)) return null;
  const weightVal = num(vitals.weight ?? vitals.canNang);
  const heightVal = num(vitals.height ?? vitals.chieuCao);
  const weight = Number.isFinite(weightVal) && weightVal > 0 ? weightVal : undefined;
  const height = Number.isFinite(heightVal) && heightVal > 0 ? heightVal : undefined;
  const bmi = weight && height ? Number((weight / Math.pow(height / 100, 2)).toFixed(2)) : undefined;
  return {
    pulse,
    blood_pressure: bp,
    spo2,
    temperature: normalizeTemperature(vitals.temperature),
    ...(weight !== undefined ? { weight } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(bmi !== undefined ? { bmi } : {}),
  };
};

/**
 * Chuẩn hoá bản ghi sinh hiệu từ nguồn phụ (Visit.vitals, CareSheet, mau_kham_benh)
 * kể cả khi chỉ mới đo một phần (vd. huyết áp + mạch mà chưa nhập SpO₂).
 * Trả null nếu không có chỉ số sinh hiệu hợp lệ nào.
 */
export const parseLooseVitalEntry = (raw, meta = {}) => {
  if (!raw || typeof raw !== "object") return null;
  const bp = parseBloodPressurePair(raw.bloodPressure ?? raw.huyetAp) ||
    (Number.isFinite(num(raw.blood_pressure?.systolic)) && Number.isFinite(num(raw.blood_pressure?.diastolic))
      ? { systolic: num(raw.blood_pressure.systolic), diastolic: num(raw.blood_pressure.diastolic) }
      : null);
  const pulseVal = num(raw.pulse ?? raw.mach);
  const spo2Val = num(raw.spo2);
  const tempVal = normalizeTemperature(raw.temperature ?? raw.nhietDo);
  const weightVal = num(raw.weight ?? raw.canNang);
  const heightVal = num(raw.height ?? raw.chieuCao);
  const respVal = num(raw.respiratoryRate ?? raw.nhipTho);

  const pulse = Number.isFinite(pulseVal) && pulseVal > 0 ? pulseVal : undefined;
  const spo2 = Number.isFinite(spo2Val) && spo2Val > 0 ? spo2Val : undefined;
  const weight = Number.isFinite(weightVal) && weightVal > 0 ? weightVal : undefined;
  const height = Number.isFinite(heightVal) && heightVal > 0 ? heightVal : undefined;
  const respiratory_rate = Number.isFinite(respVal) && respVal > 0 ? respVal : undefined;
  const bmi = Number.isFinite(num(raw.bmi))
    ? Number(num(raw.bmi).toFixed(2))
    : weight && height
      ? Number((weight / Math.pow(height / 100, 2)).toFixed(2))
      : undefined;

  if (!bp && pulse === undefined && spo2 === undefined && tempVal === null && respiratory_rate === undefined) {
    return null;
  }

  return {
    _id: meta.id,
    patient_id: meta.patientId,
    visit_id: meta.visitId || null,
    ...(bp ? { blood_pressure: bp } : {}),
    ...(pulse !== undefined ? { pulse } : {}),
    ...(spo2 !== undefined ? { spo2 } : {}),
    ...(tempVal !== null ? { temperature: tempVal } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(bmi !== undefined ? { bmi } : {}),
    ...(respiratory_rate !== undefined ? { respiratory_rate } : {}),
    recorded_at: meta.recordedAt || new Date(),
    source: meta.source || "visit",
  };
};

/** Chép sinh hiệu của lượt khám sang VitalSign (1 bản ghi/lượt khám). Trả bản ghi hoặc null. */
export const syncVisitVitals = async (visit, rawVitals = null) => {
  const baseVitals = visit?.vitals?.toObject ? visit.vitals.toObject() : (visit?.vitals || {});
  const mergedVitals = rawVitals ? { ...baseVitals, ...rawVitals } : visit?.vitals;
  const data = vitalFromVisit(mergedVitals);
  if (!data || !visit.patientId) return null;
  const patientId = visit.patientId._id || visit.patientId;

  let row = await VitalSign.findOne({ hospitalId: visit.hospitalId, visit_id: visit._id });
  if (!row) {
    // Kế thừa cân nặng/chiều cao gần nhất để vẫn có BMI
    const latest = await VitalSign.findOne({ hospitalId: visit.hospitalId, patient_id: patientId }).sort({ recorded_at: -1 }).lean();
    row = new VitalSign({
      hospitalId: visit.hospitalId,
      patient_id: patientId,
      visit_id: visit._id,
      weight: latest?.weight,
      height: latest?.height,
      bmi: latest?.bmi,
      recorded_at: visit.vitals?.measuredAt || visit.createdAt || new Date(), // số đo cũ: lấy ngày của lượt khám
    });
  }
  Object.assign(row, data);
  if (Number(row.weight) > 0 && Number(row.height) > 0) {
    row.bmi = Number((Number(row.weight) / Math.pow(Number(row.height) / 100, 2)).toFixed(2));
  }
  await row.save();
  return row;
};
