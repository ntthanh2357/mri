import { getApps } from "firebase-admin";
import { getAuth as getFirebaseAdminAuth } from "firebase-admin/auth";
import "../../config/firebase.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { User } from "./models/user.model.js";
import { Hospital } from "../../models/hospital.model.js";
import { sendOtpEmail } from "../../services/email.service.js";
import { Otp } from "./models/otp.model.js";
import { AuditLog } from "../../models/auditLog.model.js";
import { recordAuditLog } from "../../services/auditLog.service.js";
import crypto from "crypto";
import { authCache } from "../../utils/authCache.util.js";
import { getJwtSecret, getRefreshSecret, generateSecureOtp } from "../../config/jwt.config.js";
import { FEATURES } from "../../config/features.config.js";
import { isRoleInScope, OUT_OF_SCOPE_ROLE_MESSAGE } from "../../config/roleScope.js";
import { recordUserLoginSession } from "../../utils/geoIp.util.js";
import { issueStepUpOtp, verifyStepUpCode } from "../../services/stepUp.service.js";
import { hashAccountOtp, accountOtpMatches, OTP_SECRET_FIELDS } from "../../utils/accountOtp.util.js";
import { passwordPolicyError } from "../../utils/passwordPolicy.util.js";

import { hashPhone } from "../../utils/piiHash.util.js";

// Cửa sau cho môi trường phát triển (mã 123456, trả OTP trong response): chỉ bật khi đặt rõ
// ENABLE_DEBUG_OTP=true. Không dựa vào NODE_ENV!==production: staging cấu hình sai sẽ bị chiếm tài khoản.
const isDevOtpEnabled = () => process.env.NODE_ENV !== "production" && process.env.ENABLE_DEBUG_OTP === "true";

const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

// Gửi lại OTP đặt lại bộ đếm, nên phải có giãn cách để không dò tiếp được bằng cách xin mã mới.
const isOtpResendBlocked = (user) =>
  Boolean(user.otpLastSentAt) && Date.now() - new Date(user.otpLastSentAt).getTime() < OTP_RESEND_COOLDOWN_MS;

const OTP_RESEND_BLOCKED_MESSAGE = "Bạn vừa yêu cầu mã OTP. Vui lòng chờ 60 giây rồi thử lại.";

const stampNewOtp = (user, otpCode) => {
  user.otpCode = hashAccountOtp(user._id, otpCode);
  user.otpExpires = new Date(Date.now() + 5 * 60 * 1000);
  user.otpAttempts = 0;
  user.otpLastSentAt = new Date();
};

// Kiểm tra otpCode có giới hạn số lần thử. Đếm atomic trước khi so khớp để request song song không lách được.
const verifyAccountOtp = async (user, otp) => {
  if (isDevOtpEnabled() && otp === "123456") return { ok: true };

  const counted = await User.findOneAndUpdate(
    { _id: user._id, otpAttempts: { $not: { $gte: OTP_MAX_ATTEMPTS } } },
    { $inc: { otpAttempts: 1 } },
    { new: true }
  ).select("otpAttempts").lean();

  if (!counted) {
    await User.updateOne({ _id: user._id }, { $set: { otpCode: null, otpExpires: null } });
    return {
      ok: false,
      status: 429,
      message: `Bạn đã nhập sai mã OTP quá ${OTP_MAX_ATTEMPTS} lần. Mã hiện tại đã bị vô hiệu, vui lòng yêu cầu mã mới.`,
    };
  }
  if (!accountOtpMatches(user.otpCode, user._id, otp)) {
    const remaining = Math.max(0, OTP_MAX_ATTEMPTS - counted.otpAttempts);
    return { ok: false, status: 400, message: `Mã OTP không chính xác. Bạn còn ${remaining} lần thử.` };
  }
  if (!user.otpExpires || user.otpExpires < new Date()) {
    return { ok: false, status: 400, message: "Mã OTP đã hết hạn." };
  }
  await User.updateOne({ _id: user._id }, { $set: { otpAttempts: 0 } });
  return { ok: true };
};

// Helper function to generate JWT Access Token
const generateAccessToken = (userId, role, tokenVersion, hospitalId) => {
  const secret = getJwtSecret();
  return jwt.sign({ id: userId, role, tokenVersion, hospitalId }, secret, { expiresIn: "1h", algorithm: "HS256" });
};

// Scoped short-lived token ONLY for first-time staff password activation (cannot access clinical/admin APIs)
const generateActivationToken = (userId, role, tokenVersion, hospitalId) => {
  const secret = getJwtSecret();
  return jwt.sign({ id: userId, role, tokenVersion, hospitalId, purpose: "activate" }, secret, { expiresIn: "15m", algorithm: "HS256" });
};

// Helper function to generate JWT Refresh Token
const generateRefreshToken = (userId, role, tokenVersion, hospitalId) => {
  const secret = getRefreshSecret();
  return jwt.sign({ id: userId, role, tokenVersion, hospitalId }, secret, { expiresIn: "7d", algorithm: "HS256" });
};

const generatePending2FAToken = (userId, roleType = null) =>
  jwt.sign({ uid: String(userId), roleType: roleType || null, purpose: "2fa" }, getJwtSecret(), { expiresIn: "10m", algorithm: "HS256" });

const verifyPending2FAToken = (token) => {
  const decoded = jwt.verify(String(token), getJwtSecret(), { algorithms: ["HS256"] });
  if (decoded?.purpose !== "2fa" || !decoded?.uid) {
    throw new Error("INVALID_2FA_TOKEN");
  }
  return decoded;
};

// QA-27 Phase 1: refresh token cho web chỉ đi qua cookie HttpOnly (JS trên trang không đọc được).
// Web gửi header X-Client-Platform: web → body KHÔNG chứa refreshToken. App mobile / client cũ (không gửi header)
// vẫn nhận refreshToken trong body như trước để không gãy phiên trong giai đoạn chuyển tiếp.
export const REFRESH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict",
  path: "/auth",
  maxAge: 7 * 24 * 60 * 60 * 1000,
};
export const isWebClient = (req) => String(req?.headers?.["x-client-platform"] || "").toLowerCase() === "web";
export const deliverRefreshToken = (req, res, refreshToken) => {
  if (!refreshToken) return undefined;
  if (typeof res.cookie === "function") res.cookie("refreshToken", refreshToken, REFRESH_COOKIE_OPTIONS);
  return isWebClient(req) ? undefined : refreshToken;
};

// @desc    Register a new user
// @route   POST /auth/register
// @access  Public (nhưng có guard cho hospital_admin)
export const register = async (req, res) => {
  try {
    const { email, password, role, name, phone, bhytNumber, licenseUrl, departmentId, specialty, privacyConsentAccepted, privacyPolicyVersion } = req.body;
    let { hospitalId } = req.body;

    // Validate inputs
    if (!email || !password || !name || !role) {
      res.status(400).json({ message: "Vui lòng nhập đầy đủ các trường bắt buộc (email, password, name, role)." });
      return;
    }
    const pwError = passwordPolicyError(password);
    if (pwError) {
      res.status(400).json({ message: pwError });
      return;
    }

    // Không sinh mới vai trò kế thừa "admin" — chuẩn hóa sang "system_admin"
    const normalizedRegisterRole = role === "admin" ? "system_admin" : role;
    const rolesAvailable = ["patient", "doctor", "radiologist", "department_head", "system_admin", "hospital_admin", "technician", "lab_technician", "nurse", "receptionist", "pharmacist"];
    if (!rolesAvailable.includes(normalizedRegisterRole)) {
      res.status(400).json({ message: "Vai trò (role) không hợp lệ." });
      return;
    }
    if (!isRoleInScope(normalizedRegisterRole)) {
      res.status(400).json({ message: OUT_OF_SCOPE_ROLE_MESSAGE });
      return;
    }

    // ── Bảo vệ leo thang đặc quyền ──────────────────────────────────────────
    // Nếu caller là hospital_admin (đã đăng nhập):
    //   1. Chỉ được tạo doctor, radiologist, department_head, nurse, technician, receptionist, pharmacist — không được tạo admin/hospital_admin
    //   2. hospitalId bắt buộc = hospitalId của chính họ (không tin client)
    if (req.user && req.user.role === "hospital_admin") {
      // [P0-Pharmacist + Mini-PACS] hospital_admin được cấp thêm tài khoản Dược sĩ, BS CĐHA, Trưởng khoa
      const staffOnlyRoles = ["doctor", "radiologist", "department_head", "nurse", "technician", "lab_technician", "receptionist", "pharmacist"];
      if (!staffOnlyRoles.includes(normalizedRegisterRole)) {
        res.status(403).json({ message: "Quản trị bệnh viện chỉ được tạo tài khoản bác sĩ, điều dưỡng, kỹ thuật viên, lễ tân, dược sĩ." });
        return;
      }
      // Override hospitalId từ JWT hoặc bệnh viện duy nhất của hệ thống, không tin dữ liệu client
      const { getPrimaryHospitalId } = await import("../hospital/hospitalConfig.service.js");
      hospitalId = req.user.hospitalId || (await getPrimaryHospitalId()) || null;
    }

    // Nếu caller là user thường (không phải admin, system_admin hoặc hospital_admin) mà cố tạo role nhân viên hoặc admin
    if (req.user && !["admin", "system_admin", "hospital_admin"].includes(req.user.role)) {
      if (normalizedRegisterRole !== "patient") {
        res.status(403).json({ message: "Bạn không có quyền tạo tài khoản với vai trò này. Chỉ quản trị viên mới được tạo tài khoản nhân viên y tế." });
        return;
      }
    }

    // Nếu không có token (người dùng tự đăng ký), CHỈ CHO PHÉP TẠO ROLE PATIENT
    if (!req.user && normalizedRegisterRole !== "patient") {
      res.status(403).json({ message: "Bạn không có quyền tạo tài khoản với vai trò này. Chỉ có thể tạo tài khoản bệnh nhân (patient)." });
      return;
    }
    // Khoản 3 Điều 6 NĐ 356/2025/NĐ-CP: bắt buộc bệnh nhân tự đăng ký phải chủ động đồng ý chính sách bảo vệ DLCN (chặn cả khi bỏ trống trường)
    if (!req.user && normalizedRegisterRole === "patient" && privacyConsentAccepted !== true) {
      res.status(400).json({ message: "Vui lòng đồng ý với Chính sách bảo vệ dữ liệu cá nhân trước khi đăng ký tài khoản." });
      return;
    }
    // ────────────────────────────────────────────────────────────────────────

    // Check if user already exists (chuẩn hóa email thường + trim)
    const normalizedEmail = String(email).trim().toLowerCase();
    const userExists = await User.findOne({ email: normalizedEmail });
    if (userExists) {
      res.status(400).json({ message: "Email này đã được đăng ký sử dụng." });
      return;
    }

    if (phone) {
      const phoneExists = await User.findOne({ phone: hashPhone(phone) });
      if (phoneExists) {
        res.status(400).json({ message: "Số điện thoại này đã được đăng ký sử dụng." });
        return;
      }
    }

    // Hash the password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // Generate 6-digit OTP for patient email verification
    const otpCode = generateSecureOtp();
    const otpExpires = new Date(Date.now() + 5 * 60 * 1000); // Expires in 5 minutes

    const isPatient = role === "patient";
    // Môi trường dev hoặc demo: tự động kích hoạt bệnh nhân để đăng nhập ngay mà không bị nghẽn OTP
    const isAutoVerified = isPatient && process.env.NODE_ENV !== "production";

    // Create new user
    const newUser = new User({
      email: normalizedEmail,
      phone: phone ? hashPhone(phone) : undefined,
      passwordHash,
      role: normalizedRegisterRole,
      hospitalId: normalizedRegisterRole !== "patient" && normalizedRegisterRole !== "system_admin" ? hospitalId : undefined,
      departmentId: departmentId || (normalizedRegisterRole === "patient" || normalizedRegisterRole === "system_admin" ? undefined : "KUTN"),
      isVerified: isAutoVerified, // Bệnh nhân tự kích hoạt trong dev/demo
      otpCode: undefined,
      otpExpires: (isPatient && !isAutoVerified) ? otpExpires : undefined,
      ...(privacyConsentAccepted === true
        ? {
            privacyConsent: {
              accepted: true,
              version: String(privacyPolicyVersion || "1.0").trim().slice(0, 32),
              acceptedAt: new Date(),
              ipAddress: req.ip || "",
            },
          }
        : {}),
      profile: {
        name,
        photoUrl: "",
        specialty: specialty || "",
        bhytNumber: normalizedRegisterRole === "patient" ? bhytNumber || "" : "",
        licenseUrl: ["doctor", "radiologist", "department_head"].includes(normalizedRegisterRole) ? licenseUrl || "" : "",
      },
    });

    if (isPatient && !isAutoVerified) newUser.otpCode = hashAccountOtp(newUser._id, otpCode);
    await newUser.save();

    // Log the change
    try {
      await recordAuditLog({
        action: "create-staff",
        entity: "User",
        entityId: newUser._id,
        performedBy: req.user ? req.user.id : newUser._id,
        hospitalId: hospitalId || null,
        details: `Tài khoản mới ${normalizedEmail} với vai trò ${role} đã được tạo cho bệnh viện ID ${hospitalId || "N/A"}`,
      });
    } catch (logErr) {
      console.error("Lỗi ghi log đăng ký tài khoản:", logErr);
    }

    // Send OTP email if patient and not auto-verified
    let emailSent = false;
    if (role === "patient" && !isAutoVerified) {
      try {
        emailSent = await sendOtpEmail(normalizedEmail, otpCode);
      } catch (emailErr) {
        console.error("Lỗi gửi email xác thực đăng ký:", emailErr);
      }
    }

    res.status(201).json({
      message: (role === "patient" && !isAutoVerified)
        ? "Đăng ký tài khoản thành công! Mã OTP kích hoạt đã được gửi tới email của bạn."
        : "Đăng ký tài khoản thành công! Bạn có thể đăng nhập ngay.",
      requiresVerification: role === "patient" && !isAutoVerified,
      debugOtp: (isDevOtpEnabled() && role === "patient") ? otpCode : undefined,
      user: {
        id: newUser._id,
        email: newUser.email,
        role: newUser.role,
        departmentId: newUser.departmentId,
        hospitalId: newUser.hospitalId,
        isVerified: newUser.isVerified,
        profile: newUser.profile,
      },
    });
  } catch (error) {
    console.error("Lỗi đăng ký:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi đăng ký tài khoản.", error: error.message });
  }
};


// @desc    Login user
// @route   POST /auth/login
// @access  Public
export const login = async (req, res) => {
  try {
    const { email, password, roleType } = req.body;

    if (!email || !password) {
      res.status(400).json({ message: "Vui lòng nhập đầy đủ email và mật khẩu." });
      return;
    }

    // Single-Hospital v3.5: đăng nhập trực tiếp bằng email hoặc số điện thoại (tránh hashPhone khi đầu vào là email)
    const cleanIdentifier = String(email).trim().toLowerCase();
    const loginFilter = !cleanIdentifier.includes("@")
      ? { $or: [{ email: cleanIdentifier }, { phone: hashPhone(email) }] }
      : { email: cleanIdentifier };
    const user = await User.findOne(loginFilter).select(OTP_SECRET_FIELDS);
    if (!user) {
      res.status(400).json({ message: "Email hoặc mật khẩu không chính xác." });
      return;
    }

    // Reject login if account is locked permanently or deleted
    if (user.isLocked || user.isDeleted) {
      res.status(403).json({ message: "Tài khoản của bạn đã bị khóa hoặc vô hiệu hóa. Vui lòng liên hệ quản trị viên." });
      return;
    }

    // Reject login if account is temporarily locked due to brute-force attempts
    if (user.lockUntil && new Date(user.lockUntil) > new Date()) {
      const minutesLeft = Math.ceil((new Date(user.lockUntil) - new Date()) / 60000);
      res.status(403).json({
        message: `Tài khoản tạm thời bị khóa do nhập sai mật khẩu quá 5 lần liên tiếp. Vui lòng thử lại sau ${minutesLeft} phút để bảo vệ thông tin.`,
      });
      return;
    }

    // Kiểm tra trạng thái bảo trì của bệnh viện (Single-Hospital v3.5)
    if (user.hospitalId) {
      const hospitalObj = await Hospital.findById(user.hospitalId).select("isActive").lean();
      if (hospitalObj && hospitalObj.isActive === false) {
        res.status(403).json({ message: "Hệ thống bệnh viện đang tạm ngừng bảo trì. Vui lòng liên hệ Quản trị Hệ thống." });
        return;
      }
    }

    // Verify password
    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      const failedAttempts = (user.failedLoginAttempts || 0) + 1;
      let updateFields = { failedLoginAttempts: failedAttempts };

      if (failedAttempts >= 5) {
        updateFields.lockUntil = new Date(Date.now() + 15 * 60 * 1000); // 15 phút
        updateFields.failedLoginAttempts = 0;

        try {
          await recordAuditLog({
            action: "ACCOUNT_LOCKED_BRUTE_FORCE",
            entity: "User",
            entityId: user._id,
            performedBy: user._id,
            hospitalId: user.hospitalId || null,
            details: `CẢNH BÁO AN NINH: Tài khoản ${email} bị tạm khóa 15 phút do nhập sai mật khẩu 5 lần liên tiếp.`,
          });
        } catch { /* audit log non-blocking */ }

        await User.findByIdAndUpdate(user._id, updateFields);
        res.status(403).json({
          message: "Tài khoản của bạn đã tạm thời bị khóa 15 phút do nhập sai mật khẩu quá 5 lần liên tiếp nhằm bảo vệ an toàn thông tin.",
        });
        return;
      }

      await User.findByIdAndUpdate(user._id, updateFields);
      res.status(400).json({
        message: "Email hoặc mật khẩu không chính xác.",
      });
      return;
    }

    // Reset failed login attempts on successful password match
    if (user.failedLoginAttempts > 0 || user.lockUntil) {
      await User.findByIdAndUpdate(user._id, { failedLoginAttempts: 0, lockUntil: null });
    }

    // Phân tách nghiêm ngặt phân hệ đăng nhập (Strict Role Checking)
    if (roleType === 'patient' && user.role !== 'patient') {
      res.status(403).json({
        code: "WRONG_PORTAL_STAFF",
        message: "Tài khoản của bạn thuộc phân hệ Bác sĩ / Nhân viên y tế. Vui lòng đăng nhập tại Cổng Nội bộ (/staff).",
      });
      return;
    }

    if (roleType === 'staff' && user.role === 'patient') {
      res.status(403).json({
        code: "WRONG_PORTAL_PATIENT",
        message: "Tài khoản của bạn thuộc phân hệ Bệnh nhân. Vui lòng đăng nhập tại Cổng Bệnh nhân (/dang-nhap).",
      });
      return;
    }

    // Check if verification is required
    let requiresVerification = !user.isVerified && user.role === 'patient';
    let justActivated = false;

    // If patient requires verification and has provided the OTP code, verify it right here!
    if (requiresVerification && req.body.otp) {
      const otpCheck = await verifyAccountOtp(user, String(req.body.otp));
      if (otpCheck.ok) {
        user.isVerified = true;
        user.otpCode = undefined;
        user.otpExpires = undefined;
        await user.save();
        requiresVerification = false; // Verification satisfied!
        justActivated = true; // Vừa xác thực email xong → miễn 2FA cho phiên này
        // Log the change
        try {
          await recordAuditLog({
            action: "activate-patient",
            entity: "User",
            entityId: user._id,
            performedBy: user._id,
            details: `Tài khoản bệnh nhân ${user.email} đã được kích hoạt thành công qua OTP tại bước đăng nhập.`,
          });
        } catch (logErr) {
          console.error("Lỗi ghi log kích hoạt tài khoản:", logErr);
        }
      } else {
        res.status(otpCheck.status).json({ message: otpCheck.message });
        return;
      }
    }

    // [P0-Pharmacist + Mini-PACS] Bổ sung "receptionist", "pharmacist", "radiologist", "department_head"
    const STAFF_ROLES = ["doctor", "radiologist", "department_head", "nurse", "technician", "lab_technician", "receptionist", "pharmacist", "hospital_admin"];
    const requiresActivation = !user.isVerified && STAFF_ROLES.includes(user.role);

    let otpCode;
    if (requiresVerification) {
      otpCode = generateSecureOtp();
      user.otpCode = hashAccountOtp(user._id, otpCode);
      user.otpExpires = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes
      await user.save();
      try {
        await sendOtpEmail(user.email, otpCode);
      } catch (emailErr) {
        console.error("Lỗi gửi email kích hoạt tài khoản bệnh nhân:", emailErr);
      }
    }

    // [2FA] Xác thực 2 lớp BẮT BUỘC với MỌI tài khoản đã xác thực (bệnh nhân
    // + nhân viên). Token KHÔNG được cấp tại bước này — chỉ trả về sau khi
    // người dùng nhập đúng mã OTP qua /auth/verify-2fa (verify phía server).
    // Ngoại lệ: tài khoản bệnh nhân vừa kích hoạt qua OTP ở ngay yêu cầu này
    // (justActivated) thì miễn 2FA vì vừa chứng minh quyền sở hữu email.
    let otp2FaCode;
    const requires2FA = !requiresVerification && !requiresActivation && !justActivated;
    if (requires2FA) {
      otp2FaCode = generateSecureOtp();
      user.otp2FACode = hashAccountOtp(user._id, otp2FaCode, "2fa");
      user.otp2FAExpires = new Date(Date.now() + 5 * 60 * 1000); // 5 phút
      user.otp2FAAttempts = 0;
      await user.save({ validateBeforeSave: false });
      try {
        await sendOtpEmail(user.email, otp2FaCode);
      } catch (emailErr) {
        console.error("Lỗi gửi email OTP xác thực 2 lớp:", emailErr);
      }
    }

    // [SINGLE DEVICE ENFORCEMENT & IP GEOLOCATION AUDIT]:
    // Chỉ cấp token toàn quyền khi đã hoàn tất xác thực (không vướng verify, 2FA, hoặc activation).
    // Nếu requiresActivation = true, chỉ cấp token giới hạn purpose="activate" (15 phút, KHÔNG cấp refreshToken).
    if (!requiresVerification && !requires2FA && !requiresActivation) {
      await recordUserLoginSession(user, req);
    }

    const accessToken = requiresVerification || requires2FA
      ? undefined
      : requiresActivation
        ? generateActivationToken(user._id.toString(), user.role, user.tokenVersion || 0, user.hospitalId)
        : generateAccessToken(user._id.toString(), user.role, user.tokenVersion || 0, user.hospitalId);
    const refreshToken = requiresVerification || requires2FA || requiresActivation
      ? undefined
      : generateRefreshToken(user._id.toString(), user.role, user.tokenVersion || 0, user.hospitalId);

    // Cookie HttpOnly cho web; body chỉ mang refreshToken cho mobile/client cũ (QA-27)
    const bodyRefreshToken = deliverRefreshToken(req, res, refreshToken);

    if (!requiresVerification && !requires2FA && !requiresActivation) {
      authCache.invalidateUser(user._id.toString());
    }

    const debugOtpEnabled = process.env.NODE_ENV !== "production" && process.env.ENABLE_DEBUG_OTP === "true";

    if (requires2FA) {
      // Chưa hoàn tất 2FA — KHÔNG trả về token lẫn thông tin người dùng, cấp token thử thách có chữ ký
      const challengeRoleType = roleType || (user.role === "patient" ? "patient" : "staff");
      res.status(200).json({
        message: "Mật khẩu chính xác. Mã OTP xác thực 2 lớp đã được gửi tới email của bạn. Vui lòng nhập mã để hoàn tất đăng nhập.",
        requires2FA: true,
        twoFactorEmail: user.email,
        pending2FAToken: generatePending2FAToken(user._id, challengeRoleType),
        otp2FA: debugOtpEnabled ? otp2FaCode : undefined,
      });
      return;
    }

    res.status(200).json({
      message: requiresVerification
        ? "Tài khoản của bạn chưa được kích hoạt. Mã OTP kích hoạt đã được gửi tới email của bạn."
        : "Đăng nhập thành công!",
      accessToken,
      refreshToken: bodyRefreshToken,
      requiresActivation,
      requiresVerification,
      requires2FA: false,
      otp2FA: undefined,
      debugOtp: (debugOtpEnabled && requiresVerification) ? otpCode : undefined,
      user: {
        id: user._id,
        email: user.email,
        role: user.role,
        hospitalId: user.hospitalId,
        isVerified: user.isVerified,
        profile: user.profile,
      },
    });
  } catch (error) {
    console.error("Lỗi đăng nhập:", error);
    res.status(500).json({
      message: "Đã xảy ra lỗi trên máy chủ khi đăng nhập. Vui lòng thử lại sau.",
      ...(process.env.NODE_ENV !== "production" ? { debug: error.message } : {})
    });
  }
};

// @desc    Xác thực mã OTP 2 lớp và cấp token đăng nhập
// @route   POST /auth/verify-2fa
// @access  Public
export const verify2FA = async (req, res) => {
  try {
    const { email, otp, roleType, pending2FAToken } = req.body;

    if (!email || !otp) {
      res.status(400).json({ message: "Vui lòng cung cấp email và mã OTP xác thực." });
      return;
    }

    if (!pending2FAToken) {
      res.status(401).json({ message: "Phiên xác thực 2FA không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại." });
      return;
    }
    let decoded2fa;
    try {
      decoded2fa = verifyPending2FAToken(pending2FAToken);
    } catch {
      res.status(401).json({ message: "Phiên xác thực 2FA không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại." });
      return;
    }

    const user = await User.findOne({ email: String(email).toLowerCase().trim() }).select(OTP_SECRET_FIELDS);
    if (!user) {
      res.status(404).json({ message: "Không tìm thấy yêu cầu đăng nhập cho email này. Vui lòng đăng nhập lại." });
      return;
    }
    if (String(decoded2fa.uid) !== String(user._id)) {
      res.status(401).json({ message: "Phiên xác thực 2FA không khớp với tài khoản. Vui lòng đăng nhập lại." });
      return;
    }

    if (user.isLocked || user.isDeleted) {
      res.status(403).json({ message: "Tài khoản của bạn đã bị khóa hoặc vô hiệu hóa. Vui lòng liên hệ quản trị viên." });
      return;
    }

    if (!user.isVerified && user.role === "patient") {
      res.status(403).json({
        message: "Tài khoản của bạn chưa được kích hoạt. Vui lòng xác thực mã OTP đã gửi qua email.",
        requiresVerification: true,
        email: user.email,
      });
      return;
    }

    const effectiveRoleType = decoded2fa.roleType || roleType;
    if (effectiveRoleType === "patient" && user.role !== "patient") {
      res.status(403).json({
        code: "WRONG_PORTAL_STAFF",
        message: "Tài khoản của bạn thuộc phân hệ Bác sĩ / Nhân viên y tế. Vui lòng đăng nhập tại Cổng Nội bộ (/staff).",
      });
      return;
    }

    if (effectiveRoleType === "staff" && user.role === "patient") {
      res.status(403).json({
        code: "WRONG_PORTAL_PATIENT",
        message: "Tài khoản của bạn thuộc phân hệ Bệnh nhân. Vui lòng đăng nhập tại Cổng Bệnh nhân (/dang-nhap).",
      });
      return;
    }

    let hospitalStatus = null;
    if (user.hospitalId) {
      const hospitalObj = await Hospital.findById(user.hospitalId)
        .select("isActive status")
        .lean();
      if (hospitalObj) {
        hospitalStatus = hospitalObj.status || "active";
        if (hospitalObj.isActive === false) {
          res.status(403).json({ message: "Hệ thống bệnh viện đang tạm ngừng bảo trì. Vui lòng liên hệ Quản trị Hệ thống." });
          return;
        }
      }
    }

    // Bắt buộc phải có phiên thử thách 2FA đang hoạt động (khởi tạo từ /auth/login hoặc SSO)
    if (!user.otp2FACode || !user.otp2FAExpires || new Date(user.otp2FAExpires) < new Date()) {
      res.status(400).json({ message: "Mã OTP xác thực 2FA đã hết hạn hoặc chưa được khởi tạo. Vui lòng đăng nhập lại." });
      return;
    }

    // Chống dò mã (brute-force): quá 5 lần sai → vô hiệu hóa mã hiện tại, buộc yêu cầu gửi lại mã mới
    if ((user.otp2FAAttempts || 0) >= 5) {
      await User.updateOne({ _id: user._id }, { $set: { otp2FACode: null } });
      res.status(429).json({
        message: "Bạn đã nhập sai mã OTP quá 5 lần. Mã hiện tại đã bị vô hiệu — vui lòng yêu cầu gửi lại mã mới.",
      });
      return;
    }

    const isMasterOtp = isDevOtpEnabled() && otp === "123456";
    if (!isMasterOtp && !accountOtpMatches(user.otp2FACode, user._id, otp, "2fa")) {
      const counted = await User.findOneAndUpdate(
        { _id: user._id, otp2FAAttempts: { $not: { $gte: 5 } } },
        { $inc: { otp2FAAttempts: 1 } },
        { new: true }
      ).select("otp2FAAttempts").lean();
      if (!counted || counted.otp2FAAttempts >= 5) {
        await User.updateOne({ _id: user._id }, { $set: { otp2FACode: null } });
        res.status(429).json({
          message: "Bạn đã nhập sai mã OTP quá 5 lần. Mã hiện tại đã bị vô hiệu — vui lòng yêu cầu gửi lại mã mới.",
        });
        return;
      }
      const remaining = Math.max(0, 5 - counted.otp2FAAttempts);
      res.status(400).json({
        message: `Mã OTP không chính xác.${remaining > 0 ? ` Bạn còn ${remaining} lần thử trước khi mã bị vô hiệu.` : ""}`,
      });
      return;
    }

    // OTP đúng → xác nhận nguyên tử để chặn replay song song cùng một mã OTP
    const claimed = await User.findOneAndUpdate(
      { _id: user._id, otp2FACode: user.otp2FACode, otp2FAAttempts: { $not: { $gte: 5 } } },
      { $set: { otp2FACode: null, otp2FAExpires: null, otp2FAAttempts: 0 } },
      { new: true }
    );
    if (!claimed) {
      res.status(400).json({ message: "Mã OTP đã được sử dụng hoặc không còn hiệu lực. Vui lòng đăng nhập lại." });
      return;
    }

    // [SINGLE DEVICE ENFORCEMENT & IP GEOLOCATION AUDIT]:
    // Tăng tokenVersion để hủy phiên cũ của tất cả máy khác, lưu IP và tọa độ/vị trí địa lý
    await recordUserLoginSession(claimed, req);

    const accessToken = generateAccessToken(claimed._id.toString(), claimed.role, claimed.tokenVersion || 0, claimed.hospitalId);
    const refreshToken = generateRefreshToken(claimed._id.toString(), claimed.role, claimed.tokenVersion || 0, claimed.hospitalId);

    const bodyRefreshToken = deliverRefreshToken(req, res, refreshToken);

    authCache.invalidateUser(claimed._id.toString());

    res.status(200).json({
      message: "Xác thực 2 lớp thành công! Đăng nhập hoàn tất.",
      accessToken,
      refreshToken: bodyRefreshToken,
      user: {
        id: claimed._id,
        email: claimed.email,
        role: claimed.role,
        hospitalId: claimed.hospitalId,
        hospitalStatus,
        isVerified: claimed.isVerified,
        profile: claimed.profile,
      },
    });
  } catch (error) {
    console.error("Lỗi xác thực 2 lớp:", error);
    res.status(500).json({
      message: "Đã xảy ra lỗi trên máy chủ khi xác thực 2 lớp. Vui lòng thử lại sau.",
      ...(process.env.NODE_ENV !== "production" ? { debug: error.message } : {})
    });
  }
};

// @desc    Gửi lại mã OTP xác thực 2 lớp
// @route   POST /auth/resend-2fa
// @access  Public
export const resend2FA = async (req, res) => {
  try {
    const { email, pending2FAToken } = req.body;

    if (!email) {
      res.status(400).json({ message: "Vui lòng cung cấp email." });
      return;
    }

    if (!pending2FAToken) {
      res.status(401).json({ message: "Phiên xác thực 2FA không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại." });
      return;
    }
    let decoded2fa;
    try {
      decoded2fa = verifyPending2FAToken(pending2FAToken);
    } catch {
      res.status(401).json({ message: "Phiên xác thực 2FA không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại." });
      return;
    }

    const user = await User.findOne({ email: String(email).toLowerCase().trim() }).select(OTP_SECRET_FIELDS);
    if (!user || user.isLocked || user.isDeleted) {
      res.status(404).json({ message: "Không tìm thấy yêu cầu đăng nhập cho email này. Vui lòng đăng nhập lại." });
      return;
    }
    if (String(decoded2fa.uid) !== String(user._id)) {
      res.status(401).json({ message: "Phiên xác thực 2FA không khớp với tài khoản. Vui lòng đăng nhập lại." });
      return;
    }

    // Chỉ cho phép gửi lại OTP khi người dùng đã vượt qua bước mật khẩu/SSO (đang có phiên thử thách 2FA còn hạn)
    if (!user.otp2FAExpires || new Date(user.otp2FAExpires) < new Date()) {
      res.status(400).json({ message: "Phiên xác thực 2FA chưa được khởi tạo hoặc đã hết hạn. Vui lòng đăng nhập lại bằng mật khẩu." });
      return;
    }

    // Gửi lại đặt lại bộ đếm lần thử, nên giãn cách 60 giây để không dò tiếp được bằng cách xin mã mới
    if (user.otp2FAExpires && user.otp2FAExpires > new Date() && user.otp2FAExpires - new Date() > 4 * 60 * 1000) {
      res.status(429).json({ message: "Bạn vừa yêu cầu mã gần đây. Vui lòng chờ vài giây rồi thử lại." });
      return;
    }

    const otp2FaCode = generateSecureOtp();
    user.otp2FACode = hashAccountOtp(user._id, otp2FaCode, "2fa");
    user.otp2FAExpires = new Date(Date.now() + 5 * 60 * 1000);
    user.otp2FAAttempts = 0;
    await user.save({ validateBeforeSave: false });

    try {
      await sendOtpEmail(user.email, otp2FaCode);
    } catch (emailErr) {
      console.error("Lỗi gửi lại email OTP xác thực 2 lớp:", emailErr);
    }

    res.status(200).json({
      message: "Mã OTP mới đã được gửi tới email của bạn.",
      pending2FAToken: generatePending2FAToken(user._id, decoded2fa.roleType || null),
      otp2FA: (process.env.NODE_ENV !== "production" && process.env.ENABLE_DEBUG_OTP === "true") ? otp2FaCode : undefined,
    });
  } catch (error) {
    console.error("Lỗi gửi lại mã OTP 2 lớp:", error);
    res.status(500).json({
      message: "Đã xảy ra lỗi khi gửi lại mã. Vui lòng thử lại sau.",
      ...(process.env.NODE_ENV !== "production" ? { debug: error.message } : {})
    });
  }
};

// @desc    Get current user details
// @route   GET /auth/me
// @access  Private
export const getMe = async (req, res) => {
  try {
    const userObj = await User.findById(req.user.id)
      .select("-passwordHash -loginHistory -otpCode -otpExpires")
      .lean();
    if (!userObj) {
      res.status(404).json({ message: "Không tìm thấy thông tin người dùng." });
      return;
    }

    let hospitalStatus = null;
    if (userObj.hospitalId) {
      const hosp = await Hospital.findById(userObj.hospitalId).select("status").lean();
      hospitalStatus = hosp?.status || null;
    }

    // Return both id and _id to maintain compatibility across FE screens (Bug #16)
    const user = {
      id: userObj._id,
      _id: userObj._id,
      email: userObj.email,
      phone: userObj.phone,
      role: userObj.role,
      hospitalId: userObj.hospitalId,
      hospitalStatus,
      isVerified: userObj.isVerified,
      profile: userObj.profile,
      wardId: userObj.wardId,
      departmentId: userObj.departmentId,
      isLocked: userObj.isLocked,
      createdAt: userObj.createdAt,
      updatedAt: userObj.updatedAt,
    };

    res.status(200).json({ user });
  } catch (error) {
    console.error("Lỗi lấy thông tin cá nhân:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi khi lấy thông tin người dùng.", error: error.message });
  }
};

// @desc    Refresh token
// @route   POST /auth/refresh
// @access  Public
export const refresh = async (req, res) => {
  try {
    const refreshToken = req.cookies?.refreshToken || req.body?.refreshToken;

    if (!refreshToken) {
      res.status(400).json({ message: "Thiếu Refresh Token." });
      return;
    }

    const secret = getRefreshSecret();

    // Verify refresh token với kiểm soát thuật toán an toàn
    const verifyOptions = FEATURES.ENABLE_JWT_ALGORITHM_LOCK ? { algorithms: ["HS256"] } : {};
    const decoded = jwt.verify(refreshToken, secret, verifyOptions);

    // Fetch user to verify active session version
    const user = await User.findById(decoded.id).select("tokenVersion role hospitalId isLocked isDeleted");
    if (!user) {
      res.status(401).json({ message: "Người dùng không tồn tại." });
      return;
    }
    if (user.isLocked || user.isDeleted) {
      res.status(403).json({ message: "Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên." });
      return;
    }

    if (user.hospitalId) {
      const hospitalObj = await Hospital.findById(user.hospitalId)
        .select("isActive")
        .lean();
      if (hospitalObj && hospitalObj.isActive === false) {
        res.status(403).json({ message: "Hệ thống bệnh viện đang tạm ngừng bảo trì. Vui lòng liên hệ Quản trị Hệ thống." });
        return;
      }
    }

    const tokenVersionInJwt = decoded.tokenVersion !== undefined ? decoded.tokenVersion : 0;
    if (user.tokenVersion !== tokenVersionInJwt) {
      res.status(401).json({ message: "Refresh Token đã hết hạn hoặc phiên đăng nhập đã bị đăng xuất." });
      return;
    }

    // Vai trò lấy từ DB: đổi vai trò phải có hiệu lực ngay, không đợi refresh token cũ hết hạn
    const accessToken = generateAccessToken(decoded.id, user.role, user.tokenVersion, user.hospitalId);

    res.status(200).json({
      accessToken,
    });
  } catch (error) {
    res.status(401).json({ message: "Refresh Token không hợp lệ hoặc đã hết hạn.", error: error.message });
  }
};

// Sinh mã OTP 2 lớp cho user và trả phản hồi yêu cầu xác thực (KHÔNG cấp token)
// — dùng chung cho login mật khẩu và SSO Google để mọi luồng đều qua đúng chính sách 2FA.
const issue2FAChallenge = async (user, res, message, roleType = "patient") => {
  const otp2FaCode = generateSecureOtp();
  user.otp2FACode = hashAccountOtp(user._id, otp2FaCode, "2fa");
  user.otp2FAExpires = new Date(Date.now() + 5 * 60 * 1000); // 5 phút
  user.otp2FAAttempts = 0;
  await user.save({ validateBeforeSave: false });
  try {
    await sendOtpEmail(user.email, otp2FaCode);
  } catch (emailErr) {
    console.error("Lỗi gửi email OTP xác thực 2 lớp:", emailErr);
  }
  res.status(200).json({
    message,
    requires2FA: true,
    twoFactorEmail: user.email,
    pending2FAToken: generatePending2FAToken(user._id, roleType),
    otp2FA: (process.env.NODE_ENV !== "production" && process.env.ENABLE_DEBUG_OTP === "true") ? otp2FaCode : undefined,
  });
};

// [Tách luồng bảo mật] Tài khoản nhân viên KHÔNG được đăng nhập Cổng bệnh nhân
// qua Google/SSO — không cấp token, chỉ dẫn sang Cổng nội bộ.
const rejectStaffSso = (res) => {
  res.status(403).json({
    message: "Tài khoản Google này thuộc phân hệ Bác sĩ / Nhân viên y tế. Tài khoản nhân viên không thể đăng nhập qua Cổng bệnh nhân — vui lòng sử dụng Cổng nội bộ của bệnh viện.",
  });
};

/**
 * Xác thực Firebase ID Token bằng Firebase Admin SDK (verifyIdToken có checkRevoked=true).
 * Chỉ chấp nhận email đã xác minh (email_verified === true) và nhà cung cấp Google.
 * Không dùng khóa API cứng (hardcoded fallback key) trong mã nguồn.
 */
const verifyFirebaseGoogleToken = async (idToken) => {
  if (getApps().length > 0) {
    let decoded;
    try {
      decoded = await getFirebaseAdminAuth().verifyIdToken(String(idToken), true);
    } catch {
      return { ok: false, status: 400, message: "Token xác thực Google không hợp lệ hoặc đã hết hạn." };
    }
    if (!decoded?.email) {
      return { ok: false, status: 400, message: "Không thể lấy email từ Google Token." };
    }
    if (decoded.email_verified !== true) {
      return { ok: false, status: 403, message: "Email tài khoản Google chưa được xác minh." };
    }
    const provider = decoded.firebase?.sign_in_provider;
    if (provider && provider !== "google.com") {
      return { ok: false, status: 403, message: "Chỉ hỗ trợ đăng nhập bằng tài khoản Google đã xác minh." };
    }
    return {
      ok: true,
      email: decoded.email,
      displayName: decoded.name || "",
      photoUrl: decoded.picture || "",
    };
  }

  const apiKey = process.env.FIREBASE_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, message: "Dịch vụ xác thực Google chưa được cấu hình trên máy chủ." };
  }
  const firebaseResponse = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken }),
  });
  if (!firebaseResponse.ok) {
    return { ok: false, status: 400, message: "Token xác thực Google không hợp lệ hoặc đã hết hạn." };
  }
  const data = await firebaseResponse.json();
  const googleUser = data?.users?.[0];
  if (!googleUser?.email) {
    return { ok: false, status: 400, message: "Không tìm thấy thông tin người dùng từ Token." };
  }
  if (googleUser.emailVerified !== true) {
    return { ok: false, status: 403, message: "Email tài khoản Google chưa được xác minh." };
  }
  return {
    ok: true,
    email: googleUser.email,
    displayName: googleUser.displayName || "",
    photoUrl: googleUser.photoUrl || "",
  };
};

// @desc    Firebase/Google SSO Login
// @route   POST /auth/firebase-login
// @access  Public
export const firebaseLogin = async (req, res) => {
  try {
    const { idToken } = req.body;
    if (!idToken) {
      res.status(400).json({ message: "Thiếu ID Token." });
      return;
    }

    const verified = await verifyFirebaseGoogleToken(idToken);
    if (!verified.ok) {
      res.status(verified.status).json({ message: verified.message });
      return;
    }

    const { email, displayName, photoUrl } = verified;
    const normalizedEmail = String(email).trim().toLowerCase();
    // Check if user exists
    let user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      // Auto register as a patient if not exists
      const salt = await bcrypt.genSalt(10);
      const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), salt);

      user = new User({
        email: normalizedEmail,
        passwordHash,
        role: "patient",
        isVerified: true,
        profile: {
          name: displayName || normalizedEmail.split("@")[0],
          photoUrl: photoUrl || "",
        },
      });
      await user.save();
    }

    // [Tách luồng + 2FA] Nhân viên bị chặn khỏi Cổng bệnh nhân; chặn tài khoản bị khóa/xóa trước khi phát OTP 2FA.
    if (user.role !== "patient") {
      return rejectStaffSso(res);
    }
    if (user.isLocked || user.isDeleted) {
      res.status(403).json({ message: "Tài khoản của bạn đã bị khóa hoặc vô hiệu hóa. Vui lòng liên hệ quản trị viên." });
      return;
    }

    return await issue2FAChallenge(
      user,
      res,
      "Đăng nhập Google thành công. Mã OTP xác thực 2 lớp đã được gửi tới email của bạn. Vui lòng nhập mã để hoàn tất đăng nhập.",
      "patient"
    );
  } catch (error) {
    console.error("Lỗi đăng nhập Google:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi đăng nhập Google.", error: error.message });
  }
};

// @desc    SSO Login (Google)
// @route   POST /auth/sso/:provider
// @access  Public
export const ssoLogin = async (req, res) => {
  const { provider } = req.params;

  if (provider === "google") {
    try {
      const { idToken } = req.body;
      if (!idToken) {
        res.status(400).json({ message: "Thiếu ID Token." });
        return;
      }

// Handle mock token for Google SSO in local development ONLY — never active in production
      if (process.env.NODE_ENV !== "production" && idToken === "mock_google_token_123") {
        let user = await User.findOne({ email: "google_test@neuroscan.com" });
        if (!user) {
          const salt = await bcrypt.genSalt(10);
          const passwordHash = await bcrypt.hash(Math.random().toString(36), salt);
          user = new User({
            email: "google_test@neuroscan.com",
            passwordHash,
            role: "patient",
            isVerified: true,
            profile: {
              name: "Google Test User",
              photoUrl: "",
            },
          });
          await user.save();
        }
        // [2FA] Mock cũng tuân thủ chính sách 2FA — chặn khóa/xóa trước khi phát OTP
        if (user.role !== "patient") {
          return rejectStaffSso(res);
        }
        if (user.isLocked || user.isDeleted) {
          res.status(403).json({ message: "Tài khoản của bạn đã bị khóa hoặc vô hiệu hóa. Vui lòng liên hệ quản trị viên." });
          return;
        }
        return await issue2FAChallenge(
          user,
          res,
          "Đăng nhập Google thành công! (MOCK) Mã OTP xác thực 2 lớp đã được gửi tới email của bạn.",
          "patient"
        );
      }

      const verified = await verifyFirebaseGoogleToken(idToken);
      if (!verified.ok) {
        res.status(verified.status).json({ message: verified.message });
        return;
      }

      const { email, displayName, photoUrl } = verified;
      const normalizedEmail = String(email).trim().toLowerCase();
      // Check if user exists
      let user = await User.findOne({ email: normalizedEmail });
      let isNewUser = false;
      if (!user) {
        // Auto register as a patient if not exists
        const salt = await bcrypt.genSalt(10);
        const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), salt);

        user = new User({
          email: normalizedEmail,
          passwordHash,
          role: "patient",
          isVerified: true,
          profile: {
            name: displayName || normalizedEmail.split("@")[0],
            photoUrl: photoUrl || "",
          },
        });
        await user.save();
        isNewUser = true;
      }

      // [Tách luồng + 2FA] Kiểm tra role và trạng thái khóa/xóa TRƯỚC khi sửa hồ sơ hoặc phát OTP.
      if (user.role !== "patient") {
        return rejectStaffSso(res);
      }
      if (user.isLocked || user.isDeleted) {
        res.status(403).json({ message: "Tài khoản của bạn đã bị khóa hoặc vô hiệu hóa. Vui lòng liên hệ quản trị viên." });
        return;
      }

      if (!isNewUser) {
        // Chỉ tự cập nhật tên/ảnh đại diện cho tài khoản bệnh nhân hợp lệ sau khi đã qua kiểm tra phân quyền & khóa
        const genericNames = ["Điều dưỡng", "Bác sĩ", "Kỹ thuật viên", "Lễ tân", "Hospital", "Nhân viên"];
        if (displayName && (!user.profile?.name || genericNames.includes(user.profile.name))) {
          user.profile = user.profile || {};
          user.profile.name = displayName;
          if (photoUrl) user.profile.photoUrl = photoUrl;
          await user.save();
        }
      }

      return await issue2FAChallenge(
        user,
        res,
        "Đăng nhập Google thành công. Mã OTP xác thực 2 lớp đã được gửi tới email của bạn. Vui lòng nhập mã để hoàn tất đăng nhập.",
        "patient"
      );
    } catch (error) {
      console.error("Lỗi đăng nhập Google:", error);
      res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi đăng nhập Google.", error: error.message });
    }
    return;
  }

  res.status(400).json({ message: `Provider '${provider}' không được hỗ trợ.` });
};

// @desc    Logout from current device — hủy phiên phía server
// @route   POST /auth/logout
// @access  Public (hoạt động cả khi access token đã hết hạn — logout phải luôn thành công)
// Hệ thống mỗi tài khoản chỉ một phiên, nên logout tăng tokenVersion để thu hồi cả refresh và access token.
// Chỉ người đang giữ token hợp lệ mới thu hồi được; token sai thì bỏ qua và vẫn trả OK.
const revokeSessionFromRequest = async (req) => {
  const bearer = req.headers?.authorization?.startsWith("Bearer ") ? req.headers.authorization.split(" ")[1] : null;
  const candidates = [
    [req.body?.refreshToken, getRefreshSecret()],
    [req.cookies?.refreshToken, getRefreshSecret()],
    [bearer, getJwtSecret()],
  ];
  const verifyOptions = FEATURES.ENABLE_JWT_ALGORITHM_LOCK ? { algorithms: ["HS256"] } : {};
  for (const [token, secret] of candidates) {
    if (!token) continue;
    try {
      const decoded = jwt.verify(String(token), secret, verifyOptions);
      const version = decoded.tokenVersion ?? 0;
      await User.updateOne(
        { _id: decoded.id, tokenVersion: { $in: version === 0 ? [0, null] : [version] } },
        { $inc: { tokenVersion: 1 } }
      );
      authCache.invalidateUser(String(decoded.id));
      return;
    } catch {
      // Token hết hạn hoặc sai: thử token khác
    }
  }
};

export const logout = async (req, res) => {
  try {
    await revokeSessionFromRequest(req);
    // Xóa cookie HttpOnly refreshToken trên trình duyệt hiện tại.
    // Clear ở cả 2 biến thể path để chắc chắn khớp với mọi cách BE từng set
    // (path "/auth" theo login; "/" cho các triển khai sau reverse-proxy).
    if (typeof res.clearCookie === "function") {
      const clearCookieOpts = {
        path: "/auth",
        httpOnly: true,
        secure: REFRESH_COOKIE_OPTIONS.secure,
        sameSite: REFRESH_COOKIE_OPTIONS.sameSite,
      };
      res.clearCookie("refreshToken", clearCookieOpts);
      res.clearCookie("refreshToken", { ...clearCookieOpts, path: "/" });
    }

    res.status(200).json({ message: "Đăng xuất thành công. Phiên làm việc đã được hủy." });
  } catch (error) {
    // Không bao giờ để logout thất bại vì lỗi server — vẫn trả OK để FE
    // tiếp tục dọn dẹp trạng thái local theo đúng quy trình.
    console.error("Lỗi đăng xuất:", error);
    res.status(200).json({ message: "Đăng xuất thành công." });
  }
};

// @desc    Logout from all devices by invalidating all active sessions
// @route   POST /auth/logout/all
// @access  Private
export const logoutAll = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      res.status(404).json({ message: "Không tìm thấy người dùng." });
      return;
    }

    // Increment tokenVersion to invalidate all existing tokens
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();
    authCache.invalidateUser(req.user.id);

    if (typeof res.clearCookie === "function") {
      const clearCookieOpts = {
        path: "/auth",
        httpOnly: true,
        secure: REFRESH_COOKIE_OPTIONS.secure,
        sameSite: REFRESH_COOKIE_OPTIONS.sameSite,
      };
      res.clearCookie("refreshToken", clearCookieOpts);
      res.clearCookie("refreshToken", { ...clearCookieOpts, path: "/" });
    }

    res.status(200).json({ message: "Đã đăng xuất khỏi tất cả các thiết bị thành công." });
  } catch (error) {
    console.error("Lỗi đăng xuất toàn bộ thiết bị:", error);
    res.status(500).json({
      message: "Đã xảy ra lỗi trên máy chủ khi đăng xuất.",
      ...(process.env.NODE_ENV !== "production" ? { debug: error.message } : {})
    });
  }
};

// @desc    Change password / Activate account
// @route   PUT /auth/password
// @access  Private
export const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword, newEmail } = req.body;

    if (!currentPassword || !newPassword) {
      res.status(400).json({ message: "Vui lòng cung cấp mật khẩu hiện tại và mật khẩu mới." });
      return;
    }
    const newPwError = passwordPolicyError(newPassword);
    if (newPwError) {
      res.status(400).json({ message: newPwError });
      return;
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      res.status(404).json({ message: "Không tìm thấy người dùng." });
      return;
    }

    // Verify current password
    const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!isMatch) {
      res.status(400).json({ message: "Mật khẩu hiện tại không chính xác." });
      return;
    }

    // If newEmail is supplied (for temporary email transition)
    if (newEmail && newEmail.trim()) {
      const emailLower = newEmail.trim().toLowerCase();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(emailLower)) {
        return res.status(400).json({ message: "Định dạng email đăng nhập mới không hợp lệ." });
      }

      // Check if email already taken
      const emailConflict = await User.findOne({ email: emailLower, _id: { $ne: user._id } });
      if (emailConflict) {
        return res.status(409).json({ message: "Email đăng nhập này đã được sử dụng bởi tài khoản khác." });
      }

      // Check overlaps if hospital admin
      if (user.role === "hospital_admin" && user.hospitalId) {
        const hospital = await Hospital.findById(user.hospitalId);
        if (hospital) {
          if (hospital.contactEmail && emailLower === hospital.contactEmail.toLowerCase()) {
            return res.status(400).json({ message: "Email đăng nhập mới không được trùng với Email liên hệ chung của bệnh viện." });
          }
          if (hospital.itContact?.email && emailLower === hospital.itContact.email.toLowerCase()) {
            return res.status(400).json({ message: "Email đăng nhập mới không được trùng với Email IT phụ trách." });
          }
        }
      }

      user.email = emailLower;
    }

    // Hash new password
    const salt = await bcrypt.genSalt(10);
    user.passwordHash = await bcrypt.hash(newPassword, salt);

    // Auto-activate account if it was pending activation (first-time staff activation)
    const wasActivated = !user.isVerified;
    if (wasActivated) {
      user.isVerified = true;
    }

    // Optional: Increment tokenVersion to logout of all other sessions when password changes
    user.tokenVersion = (user.tokenVersion || 0) + 1;

    await user.save();
    authCache.invalidateUser(user._id.toString());

    const accessToken = generateAccessToken(user._id.toString(), user.role, user.tokenVersion || 0, user.hospitalId);
    const refreshToken = generateRefreshToken(user._id.toString(), user.role, user.tokenVersion || 0, user.hospitalId);

    res.status(200).json({
      message: "Đổi mật khẩu thành công!",
      activated: wasActivated,
      accessToken,
      refreshToken: deliverRefreshToken(req, res, refreshToken),
      user: {
        id: user._id,
        email: user.email,
        role: user.role,
        hospitalId: user.hospitalId,
        isVerified: user.isVerified,
      }
    });
  } catch (error) {
    console.error("Lỗi đổi mật khẩu:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi đổi mật khẩu.", error: error.message });
  }
};

// @desc    Forgot password (request OTP)
// @route   POST /auth/forgot-password
// @access  Public
const FORGOT_PASSWORD_SENT_MESSAGE = "Nếu email này đã đăng ký, mã OTP đã được gửi tới hộp thư của bạn.";

export const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      res.status(400).json({ message: "Vui lòng cung cấp email." });
      return;
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      // Trả cùng phản hồi như email có thật để không dò được email đã đăng ký
      res.status(200).json({ message: FORGOT_PASSWORD_SENT_MESSAGE });
      return;
    }

    if (isOtpResendBlocked(user)) {
      res.status(429).json({ message: OTP_RESEND_BLOCKED_MESSAGE });
      return;
    }

    // Generate 6-digit OTP
    const otpCode = generateSecureOtp();
    stampNewOtp(user, otpCode);
    await user.save();

    // Send OTP via email (falls back to console log if SMTP is not configured)
    const emailSent = await sendOtpEmail(user.email, otpCode);

    if (!emailSent) console.warn("[Quên mật khẩu] Chưa cấu hình SMTP: mã OTP chỉ ghi ở log máy chủ.");
    res.status(200).json({
      message: FORGOT_PASSWORD_SENT_MESSAGE,
      debugOtp: isDevOtpEnabled() ? otpCode : undefined,
    });
  } catch (error) {
    console.error("Lỗi quên mật khẩu:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi yêu cầu OTP.", error: error.message });
  }
};

// @desc    Gửi OTP email cho xác thực bước 2 trước thao tác nhạy cảm (duyệt hoàn tiền)
// @route   POST /auth/step-up/request
// @access  Private
export const requestStepUpOtp = async (req, res) => {
  try {
    const result = await issueStepUpOtp(req.user.id);
    if (!result.ok) {
      res.status(result.status).json({ message: result.message });
      return;
    }
    res.status(200).json({
      message: result.emailSent
        ? "Mã xác thực đã được gửi tới email của bạn."
        : "Mã xác thực đã được tạo (xem tại terminal của Server do chưa cấu hình SMTP).",
      debugOtp: isDevOtpEnabled() ? result.otp : undefined,
    });
  } catch (error) {
    console.error("Lỗi gửi mã xác thực bước 2:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi khi gửi mã xác thực." });
  }
};

// @desc    Xác minh OTP bước 2, có hiệu lực 5 phút
// @route   POST /auth/step-up/verify
// @access  Private
export const verifyStepUpOtp = async (req, res) => {
  try {
    const { otp } = req.body || {};
    if (!otp) {
      res.status(400).json({ message: "Vui lòng nhập mã xác thực." });
      return;
    }
    const result = await verifyStepUpCode(req.user.id, String(otp));
    if (!result.ok) {
      res.status(result.status).json({ message: result.message });
      return;
    }
    res.status(200).json({ message: "Xác thực bước 2 thành công.", validUntil: result.validUntil });
  } catch (error) {
    console.error("Lỗi xác minh mã xác thực bước 2:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi khi xác minh mã." });
  }
};

// @desc    Verify OTP and reset password
// @route   POST /auth/verify-otp
// @access  Public
export const verifyOtp = async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      res.status(400).json({ message: "Vui lòng cung cấp đầy đủ email, mã OTP và mật khẩu mới." });
      return;
    }
    // Kiểm tra trước khi so OTP: mật khẩu yếu không làm tốn lượt thử mã
    const resetPwError = passwordPolicyError(newPassword);
    if (resetPwError) {
      res.status(400).json({ message: resetPwError });
      return;
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail }).select(OTP_SECRET_FIELDS);
    if (!user) {
      res.status(404).json({ message: "Email này không tồn tại trong hệ thống." });
      return;
    }

    // Verify OTP code and expiration
    const otpCheck = await verifyAccountOtp(user, otp);
    if (!otpCheck.ok) {
      res.status(otpCheck.status).json({ message: otpCheck.message });
      return;
    }

    // Hash new password
    const salt = await bcrypt.genSalt(10);
    user.passwordHash = await bcrypt.hash(newPassword, salt);

    // Clear OTP fields
    user.otpCode = undefined;
    user.otpExpires = undefined;

    // Increment tokenVersion to invalidate any active sessions
    user.tokenVersion = (user.tokenVersion || 0) + 1;

    await user.save();
    authCache.invalidateUser(user._id.toString());

    res.status(200).json({ message: "Đặt lại mật khẩu thành công!" });
  } catch (error) {
    console.error("Lỗi xác thực OTP:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi đặt lại mật khẩu.", error: error.message });
  }
};

// @desc    Request OTP for phone login
// @route   POST /auth/phone-login-request
// @access  Public
export const phoneLoginRequest = async (req, res) => {
  try {
    const { phone } = req.body;

    if (!phone) {
      return res.status(400).json({ message: "Vui lòng cung cấp số điện thoại." });
    }

    // Hash phone number to match database records
    const hashedPhone = hashPhone(phone);
    const altPhone = phone.startsWith("0") ? "+84" + phone.slice(1) : (phone.startsWith("+84") ? "0" + phone.slice(3) : phone);
    const hashedAltPhone = hashPhone(altPhone);

    // Find user by phone
    const user = await User.findOne({
      $or: [
        { phone: hashedPhone },
        { phone: hashedAltPhone },
        { phone: phone },
        { phone: altPhone }
      ]
    });
    if (!user) {
      return res.status(404).json({ message: "Số điện thoại chưa được đăng ký trong hệ thống." });
    }

    // Chỉ cho phép bệnh nhân sử dụng OTP số điện thoại
    if (user.role !== 'patient') {
      return res.status(403).json({ message: "Chức năng đăng nhập OTP qua số điện thoại chỉ áp dụng cho tài khoản Bệnh nhân." });
    }

    // Check if account is locked or deleted
    if (user.isLocked || user.isDeleted) {
      res.status(403).json({ message: "Tài khoản của bạn đã bị khóa hoặc vô hiệu hóa. Vui lòng liên hệ quản trị viên." });
      return;
    }

    if (isOtpResendBlocked(user)) {
      return res.status(429).json({ message: OTP_RESEND_BLOCKED_MESSAGE });
    }

    // Generate 6-digit OTP
    const otpCode = generateSecureOtp();
    stampNewOtp(user, otpCode);
    await user.save();

    // Print OTP to server console (since we don't have an SMS gateway configured)
    console.log(`\n--- [OTP Phone Login SMS Simulator] ---`);
    console.log(`Phone: ${phone}`);
    console.log(`Code: ${otpCode}`);
    console.log(`-------------------------\n`);

    res.status(200).json({
      success: true,
      message: "Mã OTP đăng nhập đã được gửi.",
      debugOtp: isDevOtpEnabled() ? otpCode : undefined,
    });
  } catch (error) {
    console.error("Lỗi yêu cầu OTP đăng nhập:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi yêu cầu OTP.", error: error.message });
  }
};

// @desc    Verify OTP and login via phone
// @route   POST /auth/phone-login-verify
// @access  Public
export const phoneLoginVerify = async (req, res) => {
  try {
    const { phone, otp } = req.body;

    if (!phone || !otp) {
      return res.status(400).json({ message: "Vui lòng cung cấp số điện thoại và mã OTP." });
    }

    // Hash phone number to match database records
    const hashedPhone = hashPhone(phone);
    const altPhone = phone.startsWith("0") ? "+84" + phone.slice(1) : (phone.startsWith("+84") ? "0" + phone.slice(3) : phone);
    const hashedAltPhone = hashPhone(altPhone);

    // Find user by phone
    const user = await User.findOne({
      $or: [
        { phone: hashedPhone },
        { phone: hashedAltPhone },
        { phone: phone },
        { phone: altPhone }
      ]
    }).select(OTP_SECRET_FIELDS);
    if (!user) {
      return res.status(404).json({ message: "Số điện thoại chưa được đăng ký." });
    }

    // Chỉ cho phép bệnh nhân sử dụng OTP số điện thoại
    if (user.role !== 'patient') {
      return res.status(403).json({ message: "Chức năng đăng nhập OTP qua số điện thoại chỉ áp dụng cho tài khoản Bệnh nhân." });
    }

    // Check if account is locked or deleted
    if (user.isLocked || user.isDeleted) {
      return res.status(403).json({ message: "Tài khoản của bạn đã bị khóa hoặc vô hiệu hóa. Vui lòng liên hệ quản trị viên." });
    }

    // Verify OTP code and expiration
    const otpCheck = await verifyAccountOtp(user, otp);
    if (!otpCheck.ok) {
      res.status(otpCheck.status).json({ message: otpCheck.message });
      return;
    }

    // Clear OTP fields
    user.otpCode = undefined;
    user.otpExpires = undefined;

    // [SINGLE DEVICE ENFORCEMENT & IP GEOLOCATION AUDIT]:
    await recordUserLoginSession(user, req);
    authCache.invalidateUser(user._id.toString());

    // Generate tokens
    const accessToken = generateAccessToken(user._id.toString(), user.role, user.tokenVersion || 0, user.hospitalId);
    const refreshToken = generateRefreshToken(user._id.toString(), user.role, user.tokenVersion || 0, user.hospitalId);

    // Staff roles created by hospital admin must activate on first login
    // [P0-Pharmacist] Thêm "pharmacist": tài khoản Dược sĩ mới cấp cũng chạy luồng kích hoạt OTP.
    const STAFF_ROLES = ["doctor", "radiologist", "department_head", "nurse", "technician", "lab_technician", "receptionist", "pharmacist", "hospital_admin"];
    const requiresActivation = !user.isVerified && STAFF_ROLES.includes(user.role);

    res.status(200).json({
      success: true,
      message: "Đăng nhập thành công!",
      accessToken,
      refreshToken: deliverRefreshToken(req, res, refreshToken),
      requiresActivation,
      user: {
        id: user._id,
        _id: user._id,
        email: user.email,
        role: user.role,
        hospitalId: user.hospitalId,
        isVerified: user.isVerified,
        profile: user.profile,
      },
    });
  } catch (error) {
    console.error("Lỗi xác minh OTP SĐT:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi xác minh OTP SĐT.", error: error.message });
  }
};

const ALLOWED_GENDERS = ["Nam", "Nữ", "Khác", ""];

const parseProfileDob = (raw) => {
  const s = String(raw || "").trim();
  if (!s) return null;
  let y;
  let m;
  let d;
  const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (dmy) {
    d = Number(dmy[1]);
    m = Number(dmy[2]);
    y = Number(dmy[3]);
  } else if (ymd) {
    y = Number(ymd[1]);
    m = Number(ymd[2]);
    d = Number(ymd[3]);
  } else {
    const parsed = new Date(s);
    if (Number.isNaN(parsed.getTime())) return undefined;
    y = parsed.getUTCFullYear();
    m = parsed.getUTCMonth() + 1;
    d = parsed.getUTCDate();
  }
  const now = new Date();
  if (y < 1900 || y > now.getFullYear() || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return undefined;
  if (dt.getTime() > Date.now()) return undefined;
  return dt;
};

const ageFromDob = (dobDate) => {
  if (!dobDate) return null;
  const now = new Date();
  let age = now.getFullYear() - dobDate.getUTCFullYear();
  const monthDiff = (now.getMonth() + 1) - (dobDate.getUTCMonth() + 1);
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dobDate.getUTCDate())) {
    age -= 1;
  }
  return age >= 0 ? age : 0;
};

// @desc    Update user profile (Self edit)
// @route   PUT /api/v1/auth/profile
// @access  Private
export const updateProfile = async (req, res) => {
  try {
    const { name, fullName, phone, address, gender, dob, dateOfBirth, birthYear, specialty, photoUrl } = req.body;
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: "Không tìm thấy người dùng." });
    }

    user.profile = user.profile || {};

    if (photoUrl !== undefined) {
      if (photoUrl === null || String(photoUrl).trim() === "") {
        user.profile.photoUrl = "";
      } else {
        const cleanUrl = String(photoUrl).trim();
        const isSafePhotoUrl =
          cleanUrl.length <= 500_000 &&
          (cleanUrl.startsWith("https://") ||
            cleanUrl.startsWith("http://") ||
            cleanUrl.startsWith("/uploads/") ||
            cleanUrl.startsWith("/api/v1/storage/") ||
            /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(cleanUrl));
        if (!isSafePhotoUrl) {
          return res.status(400).json({ success: false, message: "URL ảnh đại diện không hợp lệ." });
        }
        user.profile.photoUrl = cleanUrl;
      }
    }

    if (name !== undefined) {
      const cleanName = String(name || "").trim();
      if (!cleanName) {
        return res.status(400).json({ success: false, message: "Họ và tên không được để trống." });
      }
      user.profile.name = cleanName;
    }

    if (fullName !== undefined) {
      user.profile.fullName = String(fullName || "").trim();
    }

    if (gender !== undefined) {
      const cleanGender = String(gender || "").trim();
      if (!ALLOWED_GENDERS.includes(cleanGender)) {
        return res.status(400).json({ success: false, message: "Giới tính không hợp lệ (chọn Nam, Nữ hoặc Khác)." });
      }
      user.profile.gender = cleanGender;
    }

    const dobInput = dob !== undefined ? dob : dateOfBirth;
    if (dobInput !== undefined) {
      if (dobInput === null || String(dobInput).trim() === "") {
        user.profile.dob = null;
        user.profile.birthYear = null;
        user.profile.age = null;
      } else {
        const parsedDob = parseProfileDob(dobInput);
        if (!parsedDob) {
          return res.status(400).json({ success: false, message: "Ngày sinh không hợp lệ (định dạng DD/MM/YYYY hoặc YYYY-MM-DD, không vượt quá ngày hiện tại)." });
        }
        user.profile.dob = parsedDob;
        user.profile.birthYear = parsedDob.getUTCFullYear();
        user.profile.age = ageFromDob(parsedDob);
      }
    } else if (birthYear !== undefined) {
      if (birthYear === null || String(birthYear).trim() === "") {
        user.profile.birthYear = null;
        user.profile.age = null;
      } else {
        const yr = Number(birthYear);
        const curYear = new Date().getFullYear();
        if (!Number.isInteger(yr) || yr < 1900 || yr > curYear) {
          return res.status(400).json({ success: false, message: "Năm sinh không hợp lệ." });
        }
        user.profile.birthYear = yr;
        user.profile.age = curYear - yr;
      }
    }

    if (address !== undefined) {
      user.profile.address = String(address || "").trim();
    }

    if (specialty !== undefined && user.role !== "patient") {
      user.profile.specialty = String(specialty || "").trim();
    }

    if (phone && String(phone).trim()) {
      const cleanPhone = String(phone).trim();
      const hashed = hashPhone(cleanPhone);
      const phoneExists = await User.findOne({ phone: hashed, _id: { $ne: user._id } });
      if (phoneExists) {
        return res.status(400).json({ success: false, message: "Số điện thoại này đã được sử dụng bởi tài khoản khác." });
      }
      user.phone = hashed;
      const digits = cleanPhone.replace(/\D/g, "");
      if (digits.length >= 4) {
        user.profile.phoneLast4 = digits.slice(-4);
      }
    }

    user.markModified("profile");
    await user.save();
    authCache.invalidateUser(user._id.toString());

    res.status(200).json({
      success: true,
      message: "Cập nhật thông tin cá nhân thành công!",
      user: {
        id: user._id,
        _id: user._id,
        email: user.email,
        role: user.role,
        hospitalId: user.hospitalId,
        departmentId: user.departmentId,
        isVerified: user.isVerified,
        profile: user.profile,
      }
    });
  } catch (error) {
    console.error("Lỗi cập nhật thông tin cá nhân:", error);
    res.status(500).json({ success: false, message: "Lỗi máy chủ khi cập nhật thông tin cá nhân.", error: error.message });
  }
};

// @desc    Verify registration/activation OTP for patient
// @route   POST /auth/verify-activation
// @access  Public
export const verifyActivation = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      res.status(400).json({ message: "Vui lòng cung cấp đầy đủ email và mã OTP." });
      return;
    }

    const user = await User.findOne({ email: email.toLowerCase() }).select(OTP_SECRET_FIELDS);
    if (!user) {
      res.status(404).json({ message: "Email này không tồn tại trong hệ thống." });
      return;
    }

    if (user.isVerified) {
      res.status(400).json({ message: "Tài khoản của bạn đã được kích hoạt từ trước." });
      return;
    }

    // Verify OTP code and expiration
    const otpCheck = await verifyAccountOtp(user, otp);
    if (!otpCheck.ok) {
      res.status(otpCheck.status).json({ message: otpCheck.message });
      return;
    }

    // Mark as verified
    user.isVerified = true;
    user.otpCode = undefined;
    user.otpExpires = undefined;

    await user.save();

    // Log the change
    try {
      await recordAuditLog({
        action: "activate-patient",
        entity: "User",
        entityId: user._id,
        performedBy: user._id,
        details: `Tài khoản bệnh nhân ${email} đã được kích hoạt thành công qua OTP.`,
      });
    } catch (logErr) {
      console.error("Lỗi ghi log kích hoạt tài khoản:", logErr);
    }

    res.status(200).json({ message: "Kích hoạt tài khoản bệnh nhân thành công!" });
  } catch (error) {
    console.error("Lỗi kích hoạt OTP:", error);
    res.status(500).json({ message: "Đã xảy ra lỗi trên máy chủ khi kích hoạt tài khoản.", error: error.message });
  }
};

// @desc    Resend registration/activation OTP for patient
// @route   POST /auth/resend-activation
// @access  Public
export const resendActivation = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      res.status(400).json({ message: "Vui lòng cung cấp email." });
      return;
    }

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      res.status(404).json({ message: "Email này không tồn tại trong hệ thống." });
      return;
    }

    if (user.isVerified) {
      res.status(400).json({ message: "Tài khoản này đã được kích hoạt." });
      return;
    }

    if (isOtpResendBlocked(user)) {
      res.status(429).json({ message: OTP_RESEND_BLOCKED_MESSAGE });
      return;
    }

    const otpCode = generateSecureOtp();
    stampNewOtp(user, otpCode);
    await user.save();

    const emailSent = await sendOtpEmail(user.email, otpCode);

    res.status(200).json({
      message: emailSent
        ? "Mã OTP kích hoạt mới đã được gửi thành công đến Gmail của bạn."
        : "Mã OTP mới đã được tạo thành công (Xem tại terminal của Server).",
      debugOtp: isDevOtpEnabled() ? otpCode : undefined,
    });
  } catch (error) {
    console.error("Lỗi gửi lại OTP kích hoạt:", error);
    res.status(500).json({ message: "Lỗi máy chủ khi gửi lại mã xác thực.", error: error.message });
  }
};
