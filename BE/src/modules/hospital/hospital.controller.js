import { Hospital } from "./models/hospital.model.js";
import { getPrimaryHospital, getPrimaryHospitalId, invalidatePrimaryHospitalCache } from "./hospitalConfig.service.js";
import { User } from "../auth/models/user.model.js";
import { AuditLog } from "../../models/auditLog.model.js";
import { recordAuditLog } from "../../services/auditLog.service.js";
import { authCache } from "../../utils/authCache.util.js";
import jwt from "jsonwebtoken";
import { getJwtSecret } from "../../config/jwt.config.js";
import { isValidObjectId } from "mongoose";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const removeVietnameseTones = (str) => {
  if (!str) return "";
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9-_]/g, "");
};

const LICENSE_MIME_TYPES = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const signHospitalLicenseToken = (hospitalId) =>
  jwt.sign({ hid: String(hospitalId), purpose: "hospital-license" }, getJwtSecret(), { expiresIn: "15m", algorithm: "HS256" });

export const buildHospitalLicenseViewUrl = (hospitalId, licenseFile, scope = "admin") => {
  if (!licenseFile) return null;
  if (/^https?:\/\//i.test(licenseFile)) return licenseFile;
  const lt = signHospitalLicenseToken(hospitalId);
  return scope === "onboarding"
    ? `/api/v1/hospital/onboarding/license?lt=${lt}`
    : `/admin/hospitals/${hospitalId}/license?lt=${lt}`;
};

// GET /api/v1/hospital/me — xem hồ sơ bệnh viện duy nhất của hệ thống
export const getMyHospital = async (req, res) => {
  try {
    let hospital = req.user.hospitalId ? await Hospital.findById(req.user.hospitalId).lean() : null;
    if (!hospital) {
      hospital = await getPrimaryHospital();
    }
    if (!hospital) {
      return res.status(404).json({ success: false, message: "Chưa khởi tạo hồ sơ bệnh viện trong hệ thống." });
    }
    res.status(200).json({
      success: true,
      hospital: {
        ...hospital,
        licenseViewUrl: buildHospitalLicenseViewUrl(hospital._id, hospital.licenseFile, "onboarding"),
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// PUT /api/v1/hospital/onboarding — hospital_admin cập nhật Hồ sơ Bệnh viện (Single-Hospital Profile)
export const submitOnboardingInfo = async (req, res) => {
  try {
    const {
      name, nameShort, taxCode,
      addressStreet, addressWard, addressDistrict, addressProvince,
      phone, contactEmail, website, fax,
      legalRepName, legalRepPosition, legalRepPhone, legalRepEmail,
      itName, itPhone, itEmail,
    } = req.body;

    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId());
    if (!hospitalId) {
      return res.status(404).json({ success: false, message: "Chưa khởi tạo hồ sơ bệnh viện trong hệ thống." });
    }

    const hospital = await Hospital.findById(hospitalId);
    if (!hospital) {
      return res.status(404).json({ success: false, message: "Không tìm thấy hồ sơ bệnh viện." });
    }

    // Validate required fields
    const missing = [];
    if (!name) missing.push("Tên bệnh viện (đầy đủ)");
    if (!phone) missing.push("Số điện thoại liên hệ");
    if (!contactEmail) missing.push("Email liên hệ");
    if (!addressStreet || !addressWard || !addressDistrict || !addressProvince) missing.push("Địa chỉ trụ sở");
    if (!legalRepName || !legalRepPosition || !legalRepPhone || !legalRepEmail) missing.push("Thông tin người đại diện");
    if (!itName || !itPhone || !itEmail) missing.push("Thông tin IT phụ trách");

    if (missing.length > 0) {
      return res.status(400).json({ success: false, message: `Thiếu các trường bắt buộc: ${missing.join(", ")}` });
    }

    // 1. Accents validation for hospital name
    const hasVietnameseTones = (str) =>
      /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ]/.test(str);
    if (!hasVietnameseTones(name)) {
      return res.status(400).json({ success: false, message: "Tên bệnh viện bắt buộc phải viết bằng tiếng Việt có dấu." });
    }

    // 2. Tax code validation
    if (!taxCode) {
      return res.status(400).json({ success: false, message: "Thiếu Mã số thuế." });
    } else if (!/^\d+$/.test(taxCode.toString().trim())) {
      return res.status(400).json({ success: false, message: "Mã số thuế phải là định dạng số." });
    }

    // 3. Email validations
    const validateEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (!validateEmail(contactEmail)) {
      return res.status(400).json({ success: false, message: "Email liên hệ không đúng định dạng." });
    }
    if (!validateEmail(legalRepEmail)) {
      return res.status(400).json({ success: false, message: "Email người đại diện không đúng định dạng." });
    }
    if (!validateEmail(itEmail)) {
      return res.status(400).json({ success: false, message: "Email IT không đúng định dạng." });
    }

    // 4. Vietnamese phone validation
    const validateVNPhone = (p) => {
      if (!p) return false;
      const cleaned = p.toString().replace(/[\s.-]/g, '');
      return /^(0|\+84)(3|5|7|8|9|2)\d{8,9}$/.test(cleaned);
    };
    if (!validateVNPhone(phone)) {
      return res.status(400).json({ success: false, message: "Số điện thoại liên hệ không hợp lệ (định dạng Việt Nam)." });
    }
    if (!validateVNPhone(legalRepPhone)) {
      return res.status(400).json({ success: false, message: "Số điện thoại người đại diện không hợp lệ (định dạng Việt Nam)." });
    }
    if (!validateVNPhone(itPhone)) {
      return res.status(400).json({ success: false, message: "Số điện thoại IT không hợp lệ (định dạng Việt Nam)." });
    }

    // 5. Website validation (optional)
    const validateURL = (url) => {
      if (!url) return true;
      try {
        const checkUrl = url.includes('://') ? url : 'http://' + url;
        const parsed = new URL(checkUrl);
        return parsed.hostname.includes('.');
      } catch {
        return false;
      }
    };
    if (website && !validateURL(website)) {
      return res.status(400).json({ success: false, message: "Website không đúng định dạng URL." });
    }

    const updated = await Hospital.findByIdAndUpdate(
      hospitalId,
      {
        name: name.trim(),
        nameShort: nameShort || '',
        taxCode: taxCode.toString().trim(),
        address: {
          street: addressStreet || '',
          ward: addressWard || '',
          district: addressDistrict || '',
          province: addressProvince || '',
        },
        phone,
        contactEmail: contactEmail.toLowerCase(),
        website: website || '',
        fax: fax || '',
        legalRep: {
          name: legalRepName,
          position: legalRepPosition,
          phone: legalRepPhone,
          email: legalRepEmail,
        },
        itContact: {
          name: itName,
          phone: itPhone,
          email: itEmail,
        },
        status: "active",
      },
      { new: true }
    ).lean();

    invalidatePrimaryHospitalCache();
    authCache.invalidateHospital(String(hospitalId));

    // Log the change
    await recordAuditLog({
      action: "update-hospital-info",
      entity: "Hospital",
      entityId: hospitalId,
      performedBy: req.user.id,
      hospitalId: hospitalId,
      details: `Bệnh viện ${name} cập nhật hồ sơ thông tin cơ sở.`,
    });

    res.status(200).json({ success: true, hospital: updated });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// POST /api/v1/hospital/onboarding/license — upload GPKD
export const uploadLicenseFile = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "Vui lòng chọn file GPKD (PDF hoặc ảnh)." });
    }

    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId());
    if (!hospitalId) {
      return res.status(404).json({ success: false, message: "Chưa khởi tạo hồ sơ bệnh viện trong hệ thống." });
    }

    // Bảo mật giấy phép bệnh viện (GPKD): lưu trữ nội bộ tại uploads/licenses và phát qua streamHospitalLicense có xác thực,
    // đồng thời sao lưu riêng tư lên Google Drive (KHÔNG đặt quyền công khai 'anyone').
    const uploadsDir = path.resolve(__dirname, "../../../uploads/licenses");
    if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
    const hospital = await Hospital.findById(hospitalId).select("name").lean();
    const hospitalName = hospital ? hospital.name : "Hospital";
    const fileExt = path.extname(req.file.originalname) || ".pdf";
    const sanitizedHospitalName = removeVietnameseTones(hospitalName);
    const filename = `${Date.now()}_GPKD_${sanitizedHospitalName}${fileExt.replace(/[^a-zA-Z0-9.]/g, "")}`;
    fs.writeFileSync(path.join(uploadsDir, filename), req.file.buffer);
    const fileUrl = `/uploads/licenses/${filename}`;

    // Bản sao lưu riêng tư lên Google Drive (best-effort, không công khai URL)
    try {
      const { getOrCreateLicensesParentFolder, uploadToDrive } = await import("../../config/googleDrive.js");
      const parentFolderId = await getOrCreateLicensesParentFolder();
      await uploadToDrive(req.file.buffer, `GPKD_${sanitizedHospitalName}${fileExt}`, req.file.mimetype, parentFolderId);
    } catch (driveErr) {
      console.warn("⚠️ Google Drive private mirror for license skipped:", driveErr.message);
    }

    await Hospital.findByIdAndUpdate(hospitalId, { licenseFile: fileUrl });
    invalidatePrimaryHospitalCache();
    res.status(200).json({
      success: true,
      licenseFile: fileUrl,
      licenseViewUrl: buildHospitalLicenseViewUrl(hospitalId, fileUrl, "onboarding"),
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// GET /admin/hospitals/:id/license & GET /api/v1/hospital/onboarding/license — xem/tải GPKD có xác thực
export const streamHospitalLicense = async (req, res) => {
  try {
    let hospitalId = req.params.id || req.user?.hospitalId || null;
    const lt = req.query?.lt;
    if (lt) {
      try {
        const decoded = jwt.verify(String(lt), getJwtSecret(), { algorithms: ["HS256"] });
        if (decoded?.purpose !== "hospital-license" || !decoded?.hid || !isValidObjectId(decoded.hid)) {
          return res.status(401).json({ success: false, message: "Liên kết giấy phép không hợp lệ." });
        }
        if (req.params.id && String(decoded.hid) !== String(req.params.id)) {
          return res.status(401).json({ success: false, message: "Liên kết giấy phép không hợp lệ." });
        }
        hospitalId = String(decoded.hid);
      } catch {
        return res.status(401).json({ success: false, message: "Liên kết giấy phép đã hết hạn hoặc không hợp lệ." });
      }
    } else {
      if (!req.user) {
        return res.status(401).json({ success: false, message: "Chưa đăng nhập." });
      }
      if (!hospitalId) {
        hospitalId = (await getPrimaryHospitalId())?.toString() || null;
      }
      if (!hospitalId || !isValidObjectId(hospitalId)) {
        return res.status(400).json({ success: false, message: "ID bệnh viện không hợp lệ." });
      }
      const isSysAdmin = ["admin", "system_admin"].includes(req.user.role);
      const isHospitalAdmin = req.user.role === "hospital_admin";
      if (!isSysAdmin && !isHospitalAdmin) {
        return res.status(403).json({ success: false, message: "Bạn không có quyền truy cập giấy phép hoạt động này." });
      }
    }

    const hospital = await Hospital.findById(hospitalId).select("licenseFile").lean();
    if (!hospital || !hospital.licenseFile) {
      return res.status(404).json({ success: false, message: "Không tìm thấy giấy phép hoạt động." });
    }

    if (/^https?:\/\//i.test(hospital.licenseFile)) {
      return res.redirect(hospital.licenseFile);
    }

    const uploadsDir = path.resolve(__dirname, "../../../uploads/licenses");
    const safeName = path.basename(String(hospital.licenseFile).split("?")[0]);
    if (!safeName || safeName === "." || safeName === ".." || safeName.includes("..")) {
      return res.status(400).json({ success: false, message: "Đường dẫn giấy phép không hợp lệ." });
    }

    const filePath = path.resolve(uploadsDir, safeName);
    if (!filePath.startsWith(uploadsDir + path.sep) || !fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, message: "Không tìm thấy tệp giấy phép trên máy chủ." });
    }

    const ext = path.extname(safeName).toLowerCase();
    const contentType = LICENSE_MIME_TYPES[ext] || "application/octet-stream";
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(safeName)}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Security-Policy", ext === ".pdf"
      ? "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'"
      : "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => {
      if (!res.headersSent) res.status(500).json({ success: false, message: "Không thể đọc tệp giấy phép." });
      else res.destroy();
    });
    stream.pipe(res);
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// GET /api/v1/hospital/staff — Lấy danh sách nhân viên của bệnh viện
export const getHospitalStaff = async (req, res) => {
  try {
    const rawStaff = await User.find({
      role: { $nin: ["patient", "admin", "system_admin"] },
      isDeleted: { $ne: true },
    })
      .select("email role departmentId profile.name profile.phone profile.specialty isActive isLocked isVerified canSignImaging createdAt phone")
      .sort({ createdAt: -1 })
      .lean();

    const staff = rawStaff.map((s) => ({
      ...s,
      phone: s.profile?.phone || (typeof s.phone === "string" && !/^[a-f0-9]{64}$/i.test(s.phone) ? s.phone : ""),
    }));

    res.status(200).json({ success: true, staff });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// PUT /api/v1/hospital/staff/:id/toggle-lock — Khóa/mở khóa tài khoản nhân viên của bệnh viện
export const toggleStaffLock = async (req, res) => {
  try {
    const { id } = req.params;
    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId());

    if (!id || !/^[a-f\d]{24}$/i.test(String(id))) {
      return res.status(400).json({ success: false, message: "ID nhân viên không hợp lệ." });
    }

    const staffMember = await User.findOne({
      _id: id,
      role: { $nin: ["patient", "admin", "system_admin"] },
      isDeleted: { $ne: true },
    });
    if (!staffMember) {
      return res.status(404).json({ success: false, message: "Không tìm thấy nhân viên thuộc bệnh viện." });
    }

    if (staffMember.role === "hospital_admin") {
      return res.status(400).json({ success: false, message: "Không thể khóa tài khoản quản trị bệnh viện." });
    }

    staffMember.isLocked = !staffMember.isLocked;
    staffMember.tokenVersion = (staffMember.tokenVersion || 0) + 1;
    await staffMember.save();
    authCache.invalidateUser(staffMember._id);

    // Log the change
    await recordAuditLog({
      action: "toggle-staff-lock",
      entity: "User",
      entityId: staffMember._id,
      performedBy: req.user.id,
      hospitalId: hospitalId,
      details: `Hospital Admin ${req.user.email} đã ${staffMember.isLocked ? "KHÓA" : "MỞ KHÓA"} tài khoản nhân sự ${staffMember.email}`,
    });

    const safeStaff = typeof staffMember.toObject === "function" ? staffMember.toObject() : { ...staffMember };
    delete safeStaff.passwordHash;
    delete safeStaff.loginHistory;
    delete safeStaff.otpCode;
    delete safeStaff.otpExpires;
    delete safeStaff.otp2FACode;
    delete safeStaff.otp2FAExpires;

    res.status(200).json({ success: true, message: `Đã ${staffMember.isLocked ? "khóa" : "mở khóa"} tài khoản thành công.`, staffMember: safeStaff });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// GET /api/v1/hospital/public/doctors — Public: Lấy danh sách bác sĩ của bệnh viện
// Không cần xác thực, dùng cho trang WelcomeScreen để hiển thị đội ngũ y tế
export const getPublicDoctors = async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 4, 10);
    const hospital = await getPrimaryHospital();

    const doctors = await User.find({
      role: "doctor",
      isLocked: { $ne: true },
      isDeleted: { $ne: true },
    })
      .select("profile.name profile.photoUrl departmentId")
      .limit(limit)
      .lean();

    const formatted = doctors.map((d) => ({
      id: d._id,
      name: d.profile?.name || "Bác sĩ",
      photoUrl: d.profile?.photoUrl || null,
      department: d.departmentId || "Chẩn đoán hình ảnh",
    }));

    return res.status(200).json({ success: true, doctors: formatted, hospital: hospital?.name || "NeuroScan AI" });
  } catch (error) {
    console.error("getPublicDoctors error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
