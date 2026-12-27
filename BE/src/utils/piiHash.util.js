import crypto from "crypto";

const hmacSha256 = (salt, value) =>
  crypto.createHmac("sha256", salt).update(String(value)).digest("hex");

/**
 * Băm số điện thoại bằng HMAC-SHA256 để tra cứu an toàn mà không lưu bản rõ.
 * Giữ nguyên fallback salt cũ để tương thích ngược dữ liệu đã lưu.
 */
export const hashPhone = (phone) => {
  const normalized = typeof phone === "string" ? phone.trim() : String(phone ?? "").trim();
  if (!normalized) return null;
  const salt = process.env.PHONE_SALT || "neuroscan_phone_salt";
  return hmacSha256(salt, normalized);
};

/** Băm số CCCD bằng HMAC-SHA256 phục vụ đối chiếu định danh bệnh nhân. */
export const hashCccd = (cccd) => {
  const normalized = typeof cccd === "string" ? cccd.trim() : String(cccd ?? "").trim();
  if (!normalized) return null;
  const salt = process.env.CCCD_SALT || "neuroscan_cccd_salt";
  return hmacSha256(salt, normalized);
};

/** Kiểm tra chuỗi có phải bản băm SHA-256 hex 64 ký tự hay không. */
export const isHashedPhone = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/i.test(value.trim());

