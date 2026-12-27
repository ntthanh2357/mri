import crypto from "crypto";
import { getJwtSecret } from "../config/jwt.config.js";

/**
 * Tệp trong /uploads là ảnh và tài liệu y khoa, nhưng thẻ <img> không gửi được Bearer token.
 * Vì vậy mỗi lần API trả về đường dẫn /uploads/..., máy chủ gắn thêm chữ ký có hạn dùng. Ai được API
 * trả dữ liệu thì mới có link, nên quyền đọc tệp đi theo đúng quyền đọc hồ sơ. Không có chữ ký thì 401.
 * DB chỉ lưu đường dẫn gốc: chữ ký được bỏ khỏi dữ liệu client gửi lên.
 */
// Thời hạn link tệp có chữ ký: mặc định 1 giờ (có thể chỉnh qua UPLOAD_URL_TTL_MS, tối đa 12 giờ)
const DEFAULT_TTL_MS = 60 * 60 * 1000;
export const UPLOAD_LINK_TTL_MS = (() => {
  const parsed = Number(process.env.UPLOAD_URL_TTL_MS);
  if (Number.isFinite(parsed) && parsed >= 5 * 60 * 1000 && parsed <= 12 * 60 * 60 * 1000) return parsed;
  return DEFAULT_TTL_MS;
})();

const uploadSecret = () => process.env.UPLOAD_URL_SECRET || getJwtSecret();

const normalizePath = (filePath) => {
  try {
    return decodeURIComponent(filePath);
  } catch {
    return filePath;
  }
};

const computeSignature = (filePath, expires) =>
  crypto.createHmac("sha256", uploadSecret()).update(`${normalizePath(filePath)}|${expires}`).digest("base64url");

export const signUploadPath = (filePath, now = Date.now()) => {
  const expires = now + UPLOAD_LINK_TTL_MS;
  return `${filePath}?exp=${expires}&sig=${computeSignature(filePath, expires)}`;
};

// Các trường metadata/nhãn do người dùng nhập KHÔNG BAO GIỜ được tự động ký (chống Multipart Signing Oracle)
const NON_URL_METADATA_KEYS = new Set([
  "label", "docKey", "groupKey", "filename", "fileName", "originalname", "originalName",
  "name", "fullName", "title", "note", "notes", "reason", "message", "description",
  "error", "diagnosis", "conclusion", "findings", "clinicalNote", "seriesName", "dicomZipFilename",
]);

const SINGLE_UPLOAD_PATH_RE = /^((?:https?:\/\/[^"/]+)?)(\/uploads\/[^"?#]+|\/api\/v1\/storage\/files\/[^"?#/]+)$/;

// Thu thập các đường dẫn tệp nội bộ CHƯA ĐƯỢC KÝ xuất hiện trong req.body (kể cả sau khi multer chạy)
const collectUnsignedRequestPaths = (value, signedSet, out, depth = 0) => {
  if (!value || depth > 8) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    const m = trimmed.match(SINGLE_UPLOAD_PATH_RE);
    if (m && !signedSet?.has(m[2])) out.add(m[2]);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUnsignedRequestPaths(item, signedSet, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      for (const k of Object.keys(value)) collectUnsignedRequestPaths(value[k], signedSet, out, depth + 1);
    }
  }
};

// Ký chọn lọc các giá trị URL trong JSON phản hồi (bỏ qua key metadata người dùng nhập và đường dẫn chưa ký từ multipart body)
const signTrustedResponseUrls = (value, blockedPaths, parentKey = "", now = Date.now()) => {
  if (typeof value === "string") {
    if (parentKey && NON_URL_METADATA_KEYS.has(parentKey)) return value;
    if (!value.includes("/uploads/") && !value.includes("/api/v1/storage/files/")) return value;
    const m = value.match(SINGLE_UPLOAD_PATH_RE);
    if (!m) return value;
    if (blockedPaths.has(m[2])) return value;
    return `${m[1]}${signUploadPath(m[2], now)}`;
  }
  if (Array.isArray(value)) {
    if (parentKey && NON_URL_METADATA_KEYS.has(parentKey)) return value;
    return value.map((item) => signTrustedResponseUrls(item, blockedPaths, "", now));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      out[key] = signTrustedResponseUrls(value[key], blockedPaths, key, now);
    }
    return out;
  }
  return value;
};

export const signUploadUrlsInResponse = (req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (body === undefined || body === null) return originalJson(body);
    let text;
    try {
      text = JSON.stringify(body);
    } catch {
      return originalJson(body);
    }
    const sendText = (payload) => {
      if (!res.get("Content-Type")) res.set("Content-Type", "application/json; charset=utf-8");
      return res.send(payload);
    };
    if (!text || !(text.includes("/uploads/") || text.includes("/api/v1/storage/files/"))) return sendText(text);

    const blockedPaths = new Set();
    if (req.body && typeof req.body === "object") {
      collectUnsignedRequestPaths(req.body, req.signedFilePaths, blockedPaths);
    }
    if (req.file?.originalname) {
      collectUnsignedRequestPaths(req.file.originalname, req.signedFilePaths, blockedPaths);
    }

    try {
      const parsed = JSON.parse(text);
      const signed = signTrustedResponseUrls(parsed, blockedPaths, "", Date.now());
      return sendText(JSON.stringify(signed));
    } catch {
      return sendText(text);
    }
  };
  next();
};

const isValidSignature = (filePath, expires, provided) => {
  const expected = Buffer.from(computeSignature(filePath, expires));
  const actual = Buffer.from(provided);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};

const SIGNED_FILE_SUFFIX = /((?:\/uploads\/|\/api\/v1\/storage\/files\/)[^?#]*)\?exp=(\d+)&sig=([\w-]+)$/;

const INTERNAL_FILE_URL = /^(?:https?:\/\/[^/?#]+)?(\/uploads\/[^?#]+|\/api\/v1\/storage\/files\/[^/?#]+)$/i;

// mentioned: mọi đường dẫn tệp nội bộ xuất hiện NGUYÊN GIÁ TRỊ trong body (đã ký hay chưa)
const stripSignature = (value, verifiedPaths, mentioned) => {
  if (typeof value === "string") {
    if (value.startsWith("data:") || (!value.includes("/uploads/") && !value.includes("/api/v1/storage/files/"))) {
      return value;
    }
    const stripped = value.replace(SIGNED_FILE_SUFFIX, (_, filePath, exp, sig) => {
      const expires = Number(exp);
      if (expires >= Date.now() && isValidSignature(filePath, expires, sig)) verifiedPaths.add(filePath);
      return filePath;
    });
    const internal = stripped.trim().match(INTERNAL_FILE_URL);
    if (internal) mentioned.add(internal[1]);
    return stripped;
  }
  if (Array.isArray(value)) return value.map((item) => stripSignature(item, verifiedPaths, mentioned));
  if (value && typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      for (const key of Object.keys(value)) value[key] = stripSignature(value[key], verifiedPaths, mentioned);
    }
  }
  return value;
};

/**
 * Chống "signing oracle": phản hồi tự ký mọi giá trị là đường dẫn tệp (signUploadUrlsInResponse), nên trước đây
 * client gửi một đường dẫn tùy ý (vd. đặt tên hồ sơ = "/uploads/<tệp người khác>") là nhận lại link đã ký và tải được tệp.
 * Đường dẫn tệp nội bộ trong body chỉ hợp lệ khi kèm chữ ký còn hạn do chính máy chủ cấp cho người gọi.
 * Link hết hạn (trang mở quá 12 giờ) cũng bị từ chối: tải lại trang để nhận link mới.
 */
export const stripUploadSignatures = (req, res, next) => {
  req.signedFilePaths = new Set();
  const mentioned = new Set();
  if (req.body && typeof req.body === "object") req.body = stripSignature(req.body, req.signedFilePaths, mentioned);
  for (const filePath of mentioned) {
    if (!req.signedFilePaths.has(filePath)) {
      return res.status(403).json({
        success: false,
        code: "UPLOAD_LINK_INVALID",
        message: "Liên kết tệp không hợp lệ hoặc đã hết hạn, vui lòng tải lại trang.",
      });
    }
  }
  next();
};

/**
 * Ảnh client gửi để máy chủ tự đọc từ đĩa thì không đi qua kiểm tra chữ ký của route tệp.
 * Vì vậy tệp trong hệ thống phải là link đã ký mà API cấp cho người gọi. URL bên ngoài giữ nguyên để
 * loadImageBuffer kiểm tra SSRF. Trả 403 vì 401 sẽ bị hiểu nhầm là hết phiên đăng nhập.
 */
export const resolveClientImageUrl = (req, imageUrl) => {
  const value = typeof imageUrl === "string" ? imageUrl.trim() : "";
  const internal = value.match(INTERNAL_FILE_URL);
  if (!internal) return value;
  if (!req.signedFilePaths?.has(internal[1])) {
    const err = new Error("Liên kết ảnh không hợp lệ hoặc đã hết hạn, vui lòng tải lại trang.");
    err.statusCode = 403;
    throw err;
  }
  return internal[1];
};

// Tệp lưu trong kho hoặc preview tạm: có link đã ký thì không cần token, không có thì đi qua đăng nhập như thường
export const allowSignedPath = (buildPath, protect) => (req, res, next) => {
  if (!req.query?.sig) return protect(req, res, next);
  return checkSignature(buildPath(req), req, res, () => {
    req.signedFileAccess = true;
    next();
  });
};

export const allowSignedStorageFile = (protect) =>
  allowSignedPath((req) => `/api/v1/storage/files/${req.params.fileId}`, protect);

// Gắn tại mount "/uploads" nên req.path là phần sau /uploads
export const requireSignedUpload = (req, res, next) => checkSignature(`/uploads${req.path}`, req, res, next);

const checkSignature = (filePath, req, res, next) => {
  const expires = Number(req.query?.exp);
  const provided = String(req.query?.sig || "");
  if (!Number.isFinite(expires) || !provided) {
    return res.status(401).json({ success: false, message: "Thiếu chữ ký truy cập tệp." });
  }
  if (expires < Date.now()) {
    return res.status(401).json({ success: false, code: "UPLOAD_LINK_EXPIRED", message: "Liên kết tệp đã hết hạn, vui lòng tải lại trang." });
  }
  if (!isValidSignature(filePath, expires, provided)) {
    return res.status(401).json({ success: false, message: "Chữ ký truy cập tệp không hợp lệ." });
  }
  res.setHeader("Cache-Control", "private, max-age=3600");
  next();
};
