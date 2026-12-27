/**
 * NeuroScan AI - Sliding Window Rate Limiter Middleware
 * Protects authentication, OTP verification, and patient queries from Brute-force & Credential Stuffing.
 * Zero-dependency, memory-safe, automatic eviction.
 */

const MAX_STORE_SIZE = 10000;

export class MemoryStore {
  constructor(maxSize = MAX_STORE_SIZE) {
    this.maxSize = maxSize;
    this.hits = new Map();
    // Cleanup expired entries every 2 minutes
    this.cleanupInterval = setInterval(() => this.cleanup(), 2 * 60 * 1000);
    if (this.cleanupInterval.unref) {
      this.cleanupInterval.unref(); // Don't block Node process exit
    }
  }

  getRecord(key) {
    return this.hits.get(key);
  }

  setRecord(key, record) {
    if (!this.hits.has(key) && this.hits.size >= this.maxSize) {
      this.cleanup();
      while (this.hits.size >= this.maxSize) {
        const oldestKey = this.hits.keys().next().value;
        if (oldestKey === undefined) break;
        this.hits.delete(oldestKey);
      }
    }
    this.hits.set(key, record);
  }

  cleanup() {
    const now = Date.now();
    for (const [key, record] of this.hits.entries()) {
      if (now > record.resetTime) {
        this.hits.delete(key);
      }
    }
  }

  reset() {
    this.hits.clear();
  }
}

const defaultStore = new MemoryStore();

/**
 * Khoá đếm theo người được cấp link tải (uid trong token, chưa kiểm chữ ký — chỉ để đếm; token giả bị từ chối ở bước kiểm sau,
 * rẻ, trước khi gửi file). Không tin IP vì IP lấy từ header X-Forwarded-For do client tự gửi.
 */
export const tokenUserKey = (prefix) => (req, ip) => {
  try {
    const part = String(req.params?.token || "").split(".")[1] || "";
    const uid = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))?.uid;
    return `${prefix}:${typeof uid === "string" && uid.length <= 64 ? uid : ip}`;
  } catch {
    return `${prefix}:${ip}`;
  }
};

export const createRateLimiter = ({
  windowMs = 60 * 1000, // 1 minute window
  maxRequests = 10,     // Max requests per window (per key)
  maxRequestsPerIp = 0, // Optional secondary IP ceiling across rotating emails/phones (anti password-spraying)
  message = "Bạn đã thực hiện quá nhiều yêu cầu. Vui lòng thử lại sau.",
  skip = () => false,
  keyGenerator = null, // (req, ip) => string — khoá đếm riêng; mặc định: IP + baseUrl (+ email)
}) => {
  const bumpBucket = (bucketKey, now) => {
    let rec = defaultStore.getRecord(bucketKey);
    if (!rec || now > rec.resetTime) {
      rec = { count: 1, resetTime: now + windowMs };
      defaultStore.setRecord(bucketKey, rec);
    } else {
      rec.count += 1;
    }
    return rec;
  };

  return (req, res, next) => {
    // Kích hoạt khi ở production hoặc khi có biến ENABLE_RATE_LIMIT=true
    const isRateLimitActive = process.env.NODE_ENV === "production" || process.env.ENABLE_RATE_LIMIT === "true";
    if (!isRateLimitActive || skip(req)) {
      return next();
    }

    // Chỉ dùng req.ip: Express giải X-Forwarded-For theo cấu hình "trust proxy" (src/index.js).
    // Không đọc thẳng header vì phần tử đầu do client tự đặt, đổi giá trị là thoát giới hạn.
    const ip = req.ip || req.socket?.remoteAddress || "unknown-ip";
    const routeKey = req.baseUrl || req.path || "";
    // Chống dò phân tán: kết hợp IP + tài khoản (email hoặc số điện thoại trong body)
    const account = req.body?.email || req.body?.phone;
    const accountIdentifier = account ? `:${String(account).toLowerCase().trim()}` : "";
    const key = keyGenerator ? String(keyGenerator(req, ip)) : `${ip}:${routeKey}${accountIdentifier}`;
    const now = Date.now();

    const record = bumpBucket(key, now);
    const ipRecord = maxRequestsPerIp > 0 ? bumpBucket(`ip_ceiling:${ip}:${routeKey}`, now) : null;

    const remainingKey = Math.max(0, maxRequests - record.count);
    const remainingIp = ipRecord ? Math.max(0, maxRequestsPerIp - ipRecord.count) : Number.POSITIVE_INFINITY;
    const exceededIp = Boolean(ipRecord && ipRecord.count > maxRequestsPerIp);
    const exceededKey = record.count > maxRequests;
    const activeRecord = exceededIp && !exceededKey ? ipRecord : record;
    const activeLimit = exceededIp && !exceededKey ? maxRequestsPerIp : maxRequests;
    const retryAfterSec = Math.ceil((activeRecord.resetTime - now) / 1000);

    res.setHeader("X-RateLimit-Limit", activeLimit);
    res.setHeader("X-RateLimit-Remaining", Math.min(remainingKey, remainingIp));
    res.setHeader("X-RateLimit-Reset", Math.ceil(activeRecord.resetTime / 1000));

    if (exceededKey || exceededIp) {
      res.setHeader("Retry-After", retryAfterSec);
      return res.status(429).json({
        success: false,
        status: "error",
        code: "RATE_LIMIT_EXCEEDED",
        message: `${message} Vui lòng thử lại sau ${retryAfterSec} giây.`,
        retryAfter: retryAfterSec,
      });
    }

    next();
  };
};

// 1. Giới hạn đăng nhập & OTP: tối đa 10 lần/phút/IP
// [FIX 0014] Bỏ qua 2 endpoint phiên làm việc ĐÃ XÁC THỰC khỏi giới hạn:
//  - GET /auth/me: FE gọi 3 lần mỗi lần chuyển màn hình → ngưỡng 10/phút/IP sẽ đá
//    user đang thao tác bình thường (429 → màn báo sai "Phiên hết hạn", dashboard
//    hiển thị 0 im lặng). Endpoint này đã được bảo vệ bằng JWT (middleware protect).
//  - POST /auth/refresh: làm mới token định kỳ, đã được bảo vệ bằng refreshToken hợp lệ.
// Rate limit chỉ mang ý nghĩa chống brute-force trên các route đoán mật khẩu/OTP:
// login, verify-2fa, resend-2fa, forgot-password, phone-login-*, firebase-login, sso —
// tất cả vẫn bị giới hạn như cũ.
export const authRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 10,
  maxRequestsPerIp: 30, // Dual-bucket: chặn password spraying khi kẻ tấn công xoay liên tục nhiều email/SĐT từ cùng 1 IP
  message: "Quá nhiều lần thử xác thực hoặc đăng nhập thất bại.",
  skip: (req) => {
    const p = (req.path || "").replace(/\/+$/, "");
    if (req.method === "GET" && p === "/me") return true;
    if (req.method === "POST" && p === "/refresh") return true;
    return false;
  },
});

// 2. Giới hạn tra cứu cổng bệnh nhân B2C: tối đa 30 lần/phút/IP
export const b2cRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  message: "Quá nhiều yêu cầu tra cứu từ địa chỉ IP của bạn.",
});

// Hàm hỗ trợ reset cho Unit Tests
export const resetRateLimiters = () => {
  defaultStore.reset();
};
