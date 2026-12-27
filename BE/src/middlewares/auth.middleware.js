import jwt from "jsonwebtoken";
import { User } from "../models/user.model.js";
import { Hospital } from "../models/hospital.model.js";
import { tenantStorage } from "./tenant.middleware.js";
import { authCache } from "../utils/authCache.util.js";
import { getJwtSecret } from "../config/jwt.config.js";
import { FEATURES } from "../config/features.config.js";

// protect và optionalProtect dùng CHUNG cache người dùng (authCache) → phải đọc cùng một bộ trường.
// Trước đây optionalProtect lưu bản rút gọn (không isDeleted/profile/emergencyDuty), protect đọc lại trong 60s:
// tài khoản đã xóa vẫn qua được kiểm tra, mất trạng thái trực cấp cứu và hồ sơ.
const AUTH_USER_FIELDS = "tokenVersion isLocked isDeleted hospitalId role departmentId profile emergencyDuty email";

export const protect = async (req, res, next) => {
  let token;

  // Check for Bearer token in headers
  if (req.headers.authorization && req.headers.authorization.startsWith("Bearer")) {
    try {
      token = req.headers.authorization.split(" ")[1];
      const secret = getJwtSecret();

      // [OWASP API2:2023 HARDENING]: Chống tấn công alg: none và Algorithm Confusion
      if (FEATURES.ENABLE_JWT_ALGORITHM_LOCK) {
        const unverified = jwt.decode(token, { complete: true });
        if (!unverified || !unverified.header || unverified.header.alg === "none" || !["HS256"].includes(unverified.header.alg)) {
          res.status(401).json({ message: "Thuật toán xác thực JWT không hợp lệ hoặc bị cấm (chống giả mạo alg:none)." });
          return;
        }
      }

      // Verify token
      const verifyOptions = FEATURES.ENABLE_JWT_ALGORITHM_LOCK ? { algorithms: ["HS256"] } : {};
      const decoded = jwt.verify(token, secret, verifyOptions);

      // Tầng đệm Auth Cache (In-Memory Fast Path): Tránh gọi DB lặp lại trên mọi request
      let user = authCache.getUserAuth(decoded.id);
      if (!user) {
        user = await User.findById(decoded.id).select(AUTH_USER_FIELDS).lean();
        if (user) {
          authCache.setUserAuth(decoded.id, user, 60000); // Cache 60s
        }
      }

      if (!user) {
        res.status(401).json({ message: "Người dùng không tồn tại hoặc tài khoản đã bị khóa." });
        return;
      }

      if (user.isLocked || user.isDeleted) {
        res.status(403).json({ message: "Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên." });
        return;
      }

      // Kiểm tra trạng thái hoạt động của cơ sở y tế (bỏ giới hạn gói thuê bao SaaS trong mô hình 1 bệnh viện)
      if (user.hospitalId) {
        let hospital = authCache.getHospitalAuth(user.hospitalId);
        if (!hospital) {
          hospital = await Hospital.findById(user.hospitalId).select("isActive").lean();
          if (hospital) {
            authCache.setHospitalAuth(user.hospitalId, hospital, 120000); // Cache 120s
          }
        }

        if (hospital && hospital.isActive === false) {
          res.status(403).json({ message: "Hệ thống bệnh viện đang tạm ngừng bảo trì. Vui lòng liên hệ Quản trị Hệ thống." });
          return;
        }
      }

      // Check token version
      const tokenVersionInJwt = decoded.tokenVersion !== undefined ? decoded.tokenVersion : 0;
      if (user.tokenVersion !== tokenVersionInJwt) {
        res.status(401).json({ message: "Phiên đăng nhập đã hết hạn hoặc đã bị đăng xuất trên các thiết bị khác." });
        return;
      }

      // Scoped activation token: tài khoản nhân viên chưa kích hoạt CHỈ được gọi PUT /auth/password hoặc GET /auth/me
      if (decoded.purpose === "activate") {
        const fullPath = `${req.baseUrl || ""}${req.path || ""}`.replace(/\/+$/, "");
        const allowedForActivation =
          (req.method === "PUT" && fullPath.endsWith("/auth/password")) ||
          (req.method === "GET" && fullPath.endsWith("/auth/me"));
        if (!allowedForActivation) {
          res.status(403).json({
            code: "ACTIVATION_REQUIRED",
            message: "Tài khoản nhân viên chưa kích hoạt. Vui lòng đổi mật khẩu lần đầu trước khi sử dụng hệ thống.",
          });
          return;
        }
      }

      // Add user info to request with full clinical profile & emergency duty status
      const hasActiveEmergencyShift = Boolean(
        user.emergencyDuty?.isAssigned &&
        (!user.emergencyDuty.expiresAt || new Date(user.emergencyDuty.expiresAt) > new Date())
      );

      req.user = {
        ...decoded,
        role: user.role || decoded.role,
        // JWT không chứa email; nhật ký kiểm toán dùng req.user.email (trước đây luôn "undefined")
        email: user.email || null,
        hospitalId: user.hospitalId ? user.hospitalId.toString() : null,
        departmentId: user.departmentId || null,
        department: user.departmentId || null,
        profile: user.profile || decoded.profile || {},
        specialty: user.profile?.specialty || null,
        emergencyDuty: user.emergencyDuty || null,
        isEmergencyDuty: hasActiveEmergencyShift,
        dutyRole: hasActiveEmergencyShift ? "emergency" : null
      };

      tenantStorage.run({
        hospitalId: req.user.hospitalId,
        role: req.user.role,
        userId: decoded.id
      }, () => {
        next();
      });
    } catch (error) {
      console.error("Lỗi xác thực token:", error);
      res.status(401).json({ message: "Token không hợp lệ hoặc đã hết hạn." });
      return;
    }
  }

  if (!token) {
    res.status(401).json({ message: "Không có quyền truy cập, thiếu token." });
    return;
  }
};

export const optionalProtect = async (req, res, next) => {
  let token;
  if (req.headers.authorization && req.headers.authorization.startsWith("Bearer")) {
    try {
      token = req.headers.authorization.split(" ")[1];
      const secret = getJwtSecret();
      const verifyOptions = FEATURES.ENABLE_JWT_ALGORITHM_LOCK ? { algorithms: ["HS256"] } : {};
      const decoded = jwt.verify(token, secret, verifyOptions);

      let user = authCache.getUserAuth(decoded.id);
      if (!user) {
        user = await User.findById(decoded.id).select(AUTH_USER_FIELDS).lean();
        if (user) {
          authCache.setUserAuth(decoded.id, user, 60000);
        }
      }

      if (decoded.purpose !== "activate" && user && !user.isLocked && !user.isDeleted) {
        const tokenVersionInJwt = decoded.tokenVersion !== undefined ? decoded.tokenVersion : 0;
        if (user.tokenVersion === tokenVersionInJwt) {
          req.user = decoded;
          req.user.role = user.role || decoded.role;
          req.user.hospitalId = user.hospitalId ? user.hospitalId.toString() : null;
          req.user.email = user.email || null;
        }
      }
    } catch (error) {
      // Ignored for optional protect
    }
  }
  
  if (req.user) {
    tenantStorage.run({
      hospitalId: req.user.hospitalId || null,
      role: req.user.role,
      userId: req.user.id
    }, () => {
      next();
    });
  } else {
    next();
  }
};

// Tài khoản Quản trị Hệ thống / CNTT (system_admin và bí danh cũ admin) không truy cập dữ liệu lâm sàng
// của bệnh nhân (Separation of Duties). Đặt sau protect ở các router lâm sàng.
export const PLATFORM_ADMIN_ROLES = ["system_admin", "admin"];
export const denyPlatformAdmin = (req, res, next) => {
  if (PLATFORM_ADMIN_ROLES.includes(req.user?.role)) {
    return res.status(403).json({ success: false, message: "Tài khoản Quản trị Hệ thống (CNTT) không được phép truy cập hồ sơ bệnh án lâm sàng." });
  }
  return next();
};

export const checkRole = (...roles) => {
  const allowedRoles = roles.flat().filter(Boolean);
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      res.status(403).json({ message: "Quyền truy cập bị từ chối, thiếu vai trò người dùng." });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ message: "Quyền truy cập bị từ chối, bạn không có quyền thực hiện hành động này." });
      return;
    }

    next();
  };
};


