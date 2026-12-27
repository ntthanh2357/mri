import { DataPrivacyConsent } from "./models/dataPrivacyConsent.model.js";

/**
 * Thực thi kỹ thuật quyền đồng ý / thu hồi đồng ý xử lý dữ liệu cá nhân nhạy cảm
 * theo Điều 9, 10 Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15 & Điều 6 NĐ 356/2025/NĐ-CP.
 */

const OBJECT_ID_REGEX = /^[a-f\d]{24}$/i;

const PURPOSE_DENY_REASONS = {
  aiAssistedAnalysis:
    "Bệnh nhân chưa đồng ý hoặc đã thu hồi quyền cho phép AI hỗ trợ phân tích hình ảnh (Luật 91/2025/QH15).",
  cloudStorageBackup:
    "Bệnh nhân chưa đồng ý hoặc đã thu hồi quyền sao lưu hồ sơ lên hệ thống đám mây (Luật 91/2025/QH15).",
  scientificResearchAnonymized:
    "Bệnh nhân chưa đồng ý hoặc đã thu hồi quyền sử dụng dữ liệu ẩn danh cho nghiên cứu khoa học (Luật 91/2025/QH15).",
};

/**
 * Đánh giá bản ghi DataPrivacyConsent mới nhất cho một mục đích tùy chọn.
 * - Không có bản ghi nào → cho phép mặc định để không làm gián đoạn luồng lâm sàng cũ.
 * - Bản ghi mới nhất là `fully_revoked` → từ chối mọi mục đích tùy chọn.
 * - Bản ghi mới nhất tắt riêng `purposes[purposeKey] === false` → từ chối đúng mục đích đó.
 */
export const evaluateConsentDecision = (latestConsent, purposeKey) => {
  if (!latestConsent) {
    return { allowed: true, status: "no_record", reason: null };
  }

  if (latestConsent.consentStatus === "fully_revoked") {
    return {
      allowed: false,
      status: "fully_revoked",
      reason:
        PURPOSE_DENY_REASONS[purposeKey] ||
        "Bệnh nhân đã thu hồi toàn bộ đồng ý xử lý dữ liệu tùy chọn (Luật 91/2025/QH15).",
    };
  }

  if (latestConsent.purposes && latestConsent.purposes[purposeKey] === false) {
    return {
      allowed: false,
      status: latestConsent.consentStatus || "denied",
      reason:
        PURPOSE_DENY_REASONS[purposeKey] ||
        `Bệnh nhân đã từ chối hoặc rút đồng ý cho mục đích ${purposeKey} (Luật 91/2025/QH15).`,
    };
  }

  return {
    allowed: true,
    status: latestConsent.consentStatus || "granted",
    reason: null,
  };
};

/**
 * Kiểm tra xem bệnh nhân có cho phép xử lý dữ liệu cho `purposeKey` hay không.
 * Hỗ trợ tra cứu theo `patientId` (ưu tiên) hoặc fallback `medicalId`.
 */
export const checkPatientConsentForPurpose = async (
  patientId,
  purposeKey,
  { medicalId = null, ConsentModel = DataPrivacyConsent } = {}
) => {
  const pidStr = patientId ? String(patientId).trim() : "";
  const medStr = medicalId ? String(medicalId).trim() : "";

  let query = null;
  if (pidStr && OBJECT_ID_REGEX.test(pidStr)) {
    query = { patientId: pidStr };
  } else if (medStr) {
    query = { medicalId: medStr };
  } else {
    return { allowed: true, status: "no_patient_ref", reason: null };
  }

  const latestConsent = await ConsentModel.findOne(query, null, { bypassPatientIsolation: true })
    .sort({ createdAt: -1, _id: -1 })
    .lean();

  return evaluateConsentDecision(latestConsent, purposeKey);
};

export const hasPatientConsentFor = async (patientId, purposeKey, options = {}) => {
  const decision = await checkPatientConsentForPurpose(patientId, purposeKey, options);
  return decision.allowed;
};

export default {
  evaluateConsentDecision,
  checkPatientConsentForPurpose,
  hasPatientConsentFor,
};

