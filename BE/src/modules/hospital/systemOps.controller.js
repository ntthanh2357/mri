// System Administration IT Ops, User Lifecycle, Datasets, Audit/Compliance, Backup/Restore, SLA & Announcements
import { isValidObjectId } from "mongoose";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import bcrypt from "bcryptjs";
import { buildHospitalLicenseViewUrl } from "./hospital.controller.js";
import { getPrimaryHospitalId, invalidatePrimaryHospitalCache } from "./hospitalConfig.service.js";
import { isRoleInScope, OUT_OF_SCOPE_ROLE_MESSAGE } from "../../config/roleScope.js";
import { passwordPolicyError } from "../../utils/passwordPolicy.util.js";
import { hashPhone } from "../../utils/piiHash.util.js";
import { writeEncryptedBackup, readEncryptedBackup, readBackupEnvelope, BACKUP_FORMAT } from "../../utils/encryptedBackup.util.js";
import { Visit } from "../../models/visit.model.js";
import { Invoice } from "../../models/invoice.model.js";
import { Hospital } from "./models/hospital.model.js";
import { User } from "../auth/models/user.model.js";
import { Announcement } from "../../models/announcement.model.js";
import { Notification } from "../../models/notification.model.js";
import { setupHospitalDriveStructure } from "../../config/googleDrive.js";
import { acquireDistributedLock, releaseDistributedLock } from "../../models/systemLock.model.js";
import {
  getAllUsers,
  toggleUserLock,
  getUserById,
  lockUserById as lockUserByIdService,
  unlockUserById as unlockUserByIdService,
  getSystemStats,
  verifyAdminById,
} from "../../services/user.service.js";
import { getDatasets, createDataset, updateDatasetPrice as updateDatasetPriceService } from "../../services/dataset.service.js";
import { getAuditLogs, anonymizeAuditLogs } from "../../services/audit.service.js";
import { recordAuditLog } from "../../services/auditLog.service.js";
import { authCache } from "../../utils/authCache.util.js";
import {
  reconcileStorageInventory,
  getStorageReconcileStatus,
} from "../../services/storage/storageReconcile.service.js";
import { uploadEncryptedFile } from "../../services/storage/driveMirrorAdapter.js";

const loadClinicalBackupModels = async () => {
  const [
    { MedicalRecord },
    { ImagingResult },
    { DicomStudy },
    { DicomSeries },
    { LabOrder },
    { Prescription },
    { VitalSign },
    { CareSheet },
    { Consultation },
    { ConsentForm },
    { DataPrivacyConsent },
    { DsarRequest },
    { StoredMedicalFile },
    { Drug },
    { DrugStockMovement },
  ] = await Promise.all([
    import("../emr/models/medicalRecord.model.js"),
    import("../imaging/models/imagingResult.model.js"),
    import("../imaging/models/dicomStudy.model.js"),
    import("../imaging/models/dicomSeries.model.js"),
    import("../laboratory/models/labOrder.model.js"),
    import("../pharmacy/models/prescription.model.js"),
    import("../emr/models/vitalSign.model.js"),
    import("../emr/models/careSheet.model.js"),
    import("../emr/models/consultation.model.js"),
    import("../emr/models/consentForm.model.js"),
    import("../emr/models/dataPrivacyConsent.model.js"),
    import("../emr/models/dsarRequest.model.js"),
    import("../../models/storedMedicalFile.model.js"),
    import("../pharmacy/models/drug.model.js"),
    import("../pharmacy/models/drugStockMovement.model.js"),
  ]);
  return {
    medicalRecords: MedicalRecord,
    imagingResults: ImagingResult,
    dicomStudies: DicomStudy,
    dicomSeries: DicomSeries,
    labOrders: LabOrder,
    prescriptions: Prescription,
    vitalSigns: VitalSign,
    careSheets: CareSheet,
    consultations: Consultation,
    consentForms: ConsentForm,
    dataPrivacyConsents: DataPrivacyConsent,
    dsarRequests: DsarRequest,
    storedMedicalFiles: StoredMedicalFile,
    drugs: Drug,
    drugStockMovements: DrugStockMovement,
  };
};

const computeCollectionDigest = (docs = []) => ({
  count: Array.isArray(docs) ? docs.length : 0,
  sha256: crypto.createHash("sha256").update(JSON.stringify(docs ?? [])).digest("hex"),
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


export const fetchUsers = async (req, res) => {
  try {
    const users = await getAllUsers();
    res.status(200).json({ success: true, users });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const lockUser = async (req, res) => {
  try {
    const { userId, isLocked } = req.body || {};
    if (!isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: "Mã người dùng không hợp lệ." });
    }
    const adminId = req.user.id;
    // [FIX 0022] truyền actorRole — service kiểm tra rank vai trò; thiếu param này
    // thì canModerateRole(undefined, ...) luôn false → mọi lock/unlock đều bị 403.
    const user = await toggleUserLock(userId, Boolean(isLocked), adminId, req.user.role);
    authCache.invalidateUser(userId);
    res.status(200).json({ success: true, user });
  } catch (error) {
    if (error.message.includes("không có quyền")) {
      res.status(403).json({ success: false, message: error.message });
    } else {
      res.status(500).json({ success: false, message: error.message });
    }
  }
};

export const fetchDatasets = async (req, res) => {
  try {
    const datasets = await getDatasets();
    res.status(200).json({ success: true, datasets });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const addDataset = async (req, res) => {
  try {
    const payload = req.body;
    const adminId = req.user.id;
    if (!String(payload?.name || "").trim()) {
      return res.status(400).json({ success: false, message: "Vui lòng nhập tên bộ dữ liệu." });
    }
    const dataset = await createDataset(payload, adminId);
    res.status(201).json({ success: true, dataset });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// UC-HADM-13 — Nhóm thao tác nhạy cảm lâm sàng để lọc nhanh nhật ký kiểm toán
export const CLINICAL_AUDIT_CATEGORIES = {
  break_glass: ["BREAK_GLASS_EMERGENCY_ACCESSED"],
  soft_delete: ["SOFT_DELETE_VISIT"],
  emr_edit: ["UPDATE_EMR_RECORD", "ADDENDUM_CREATED", "SIGN_EMR_RECORD", "RECORD_LOCKED"],
  refund: ["REFUND_REQUESTED", "REFUND_APPROVED", "REFUND_COMPLETED", "REFUND_REJECTED", "LARGE_REFUND_REVIEWED"],
  assignment: ["ASSIGNMENT_OVERRIDDEN"],
  // Khoa Dược — Dual-Sign, phát thuốc, hậu kiểm 24h, kho & danh mục (UC-PHA)
  pharmacy: [
    "PRESCRIPTION_VERIFIED",
    "PRESCRIPTION_REJECTED",
    "PRESCRIPTION_DISPENSED",
    "PRESCRIPTION_POST_HOC_REVIEWED",
    "DRUG_CATALOG_CREATED",
    "DRUG_CATALOG_UPDATED",
    "DRUG_CATALOG_DELETED",
    "DRUG_STOCK_ADJUSTED",
  ],
};

export const fetchAuditLogs = async (req, res) => {
  try {
    const userRole = req.user.role;

    // Single-Hospital v3.5: hospital_admin & system_admin xem nhật ký của cơ sở duy nhất
    // (không chặn 400 nếu tài khoản thiếu hospitalId, không bỏ sót bản ghi hospitalId: null)
    let scopeHospitalId = null;
    if (userRole === "hospital_admin") {
      scopeHospitalId = null;
    } else if (userRole === "admin" || userRole === "system_admin") {
      scopeHospitalId = req.query.hospitalId || null;
    } else {
      return res.status(403).json({ success: false, message: "Không có quyền xem audit logs." });
    }

    // Bộ lọc phía server (tương thích ngược: không truyền → trả về toàn bộ như cũ)
    const { category, action, from, to, limit, page } = req.query;
    const filters = {};
    if (category && CLINICAL_AUDIT_CATEGORIES[category]) {
      filters.actions = CLINICAL_AUDIT_CATEGORIES[category];
    }
    if (action) filters.action = String(action).trim();
    if (from) {
      const d = new Date(from);
      if (!isNaN(d.getTime())) filters.from = d;
    }
    if (to) {
      const d = new Date(to);
      if (!isNaN(d.getTime())) filters.to = d;
    }
    const parsedLimit = parseInt(limit, 10);
    filters.limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 1000) : 500;
    const parsedPage = parseInt(page, 10);
    filters.page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;

    const { logs, total } = await getAuditLogs(scopeHospitalId, filters);
    const totalPages = Math.max(1, Math.ceil(total / filters.limit));

    res.status(200).json({ success: true, logs, total, page: filters.page, limit: filters.limit, totalPages });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ─── 3.1 fetchUserById ────────────────────────────────────────────────────────
export const fetchUserById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      res.status(400).json({ success: false, message: "Invalid user ID" });
      return;
    }
    const user = await getUserById(id);
    if (!user) {
      res.status(404).json({ success: false, message: "User not found" });
      return;
    }
    res.status(200).json({ success: true, user });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ─── 3.2 lockUserById ────────────────────────────────────────────────────────
export const lockUserById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      res.status(400).json({ success: false, message: "Invalid user ID" });
      return;
    }
    const adminId = req.user.id;
    // [FIX 0022] truyền actorRole để service kiểm tra rank (trước đây luôn 403)
    const user = await lockUserByIdService(id, adminId, req.user.role);
    authCache.invalidateUser(id);
    res.status(200).json({ success: true, user });
  } catch (error) {
    if (error.message === "User not found") {
      res.status(404).json({ success: false, message: error.message });
    } else if (error.message.includes("không có quyền")) {
      // [FIX 0022] lỗi phân quyền là 403, không phải 500
      res.status(403).json({ success: false, message: error.message });
    } else {
      res.status(500).json({ success: false, message: error.message });
    }
  }
};

// ─── 3.3 unlockUserById ──────────────────────────────────────────────────────
export const unlockUserById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      res.status(400).json({ success: false, message: "Invalid user ID" });
      return;
    }
    const adminId = req.user.id;
    // [FIX 0022] truyền actorRole để service kiểm tra rank (trước đây luôn 403)
    const user = await unlockUserByIdService(id, adminId, req.user.role);
    authCache.invalidateUser(id);
    res.status(200).json({ success: true, user });
  } catch (error) {
    if (error.message === "User not found") {
      res.status(404).json({ success: false, message: error.message });
    } else if (error.message.includes("không có quyền")) {
      // [FIX 0022] lỗi phân quyền là 403, không phải 500
      res.status(403).json({ success: false, message: error.message });
    } else {
      res.status(500).json({ success: false, message: error.message });
    }
  }
};

// ─── 3.3b deleteUser ─────────────────────────────────────────────────────────
const CLOSED_VISIT_STATUSES = ["hoàn tất", "đã đóng", "đã hủy", "no_show"];

/**
 * [P2-4] Xóa mềm + ẩn danh hóa theo Luật 91/2025/QH15.
 * - Không xóa cứng: giữ ObjectId để Visit/Invoice/Prescription/ImagingResult/EMR
 *   không bị mồ côi và còn dấu vết pháp lý.
 * - Chặn khi còn hồ sơ đang hoạt động (lượt khám chưa đóng, hóa đơn chưa thu).
 * - Ẩn danh PII, vô hiệu hóa đăng nhập (isLocked + tokenVersion).
 */
export const deleteUser = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      res.status(400).json({ success: false, message: "ID người dùng không hợp lệ" });
      return;
    }
    const user = await User.findById(id);
    if (!user) {
      res.status(404).json({ success: false, message: "Không tìm thấy người dùng" });
      return;
    }
    if (user.isDeleted) {
      res.status(409).json({ success: false, message: "Tài khoản này đã được xóa trước đó." });
      return;
    }
    if (String(req.user.id) === String(id)) {
      res.status(400).json({ success: false, message: "Không thể tự xóa tài khoản đang đăng nhập." });
      return;
    }
    if (user.role === "admin" && user.email === "admin@neuroscan.com") {
      res.status(403).json({ success: false, message: "Không thể xóa tài khoản Quản trị viên hệ thống cấp cao." });
      return;
    }
    if (user.role === "system_admin") {
      res.status(403).json({ success: false, message: "Không thể xóa tài khoản quản trị nền tảng (system_admin)." });
      return;
    }

    // Chặn xóa khi còn hồ sơ đang hoạt động → tránh mất người chịu trách nhiệm pháp lý
    const [activeVisits, unpaidInvoices] = await Promise.all([
      Visit.countDocuments({
        $or: [{ patientId: id }, { doctorId: id }, { nurseId: id }, { technicianId: id }],
        status: { $nin: CLOSED_VISIT_STATUSES },
      }),
      Invoice.countDocuments({ patientId: id, status: { $in: ["chờ thanh toán", "đang xử lý"] } }),
    ]);
    if (activeVisits > 0 || unpaidInvoices > 0) {
      return res.status(409).json({
        success: false,
        message: `Không thể xóa: người dùng còn ${activeVisits} lượt khám đang hoạt động và ${unpaidInvoices} hóa đơn chưa tất toán. Vui lòng đóng hồ sơ trước.`,
        activeVisits,
        unpaidInvoices,
      });
    }

    const anonymizedEmail = `deleted_${id}@anonymized.local`;
    await User.findByIdAndUpdate(id, {
      $set: {
        isDeleted: true,
        deletedAt: new Date(),
        deletedBy: req.user.id || req.user._id || null,
        isLocked: true,
        email: anonymizedEmail,
        passwordHash: "!deleted-account-no-login!",
        "profile.name": "Người dùng đã xóa",
        "profile.fullName": "",
        "profile.photoUrl": "",
        "profile.licenseUrl": "",
        "profile.address": "",
        "profile.medicalId": "",
        "profile.cccdHash": null,
        "profile.cccdLast4": "",
        "profile.phoneLast4": "",
        "profile.fcmToken": null,
        "profile.specialty": "",
        "profile.isOnCall": false,
        lastLoginIp: "",
        lastLoginLocation: {},
        loginHistory: [],
      },
      $unset: { phone: 1, otpCode: 1, otpExpires: 1, otp2FACode: 1, otp2FAExpires: 1 },
      $inc: { tokenVersion: 1 },
    });
    authCache.invalidateUser(id);

    await recordAuditLog({
      action: "soft-delete-user",
      entity: "User",
      entityId: id,
      performedBy: req.user.id || req.user._id || null,
      hospitalId: user.hospitalId || null,
      details: `Xóa mềm & ẩn danh tài khoản ${user.role} (${user.email}). Giữ ObjectId để bảo toàn hồ sơ liên quan.`,
    });

    res.status(200).json({ success: true, message: `Đã xóa mềm và ẩn danh người dùng ${user.email}.` });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// ─── 3.4 fetchStats ──────────────────────────────────────────────────────────
export const fetchStats = async (req, res) => {
  try {
    const stats = await getSystemStats();
    res.status(200).json({ success: true, stats });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Verify / Approve Hospital Clinic Admin (Manager) Account
// @route   PUT /api/v1/admin/users/:id/verify
// @access  Private (Global Admin only)
export const verifyAdminUser = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      res.status(400).json({ success: false, message: "Invalid ID" });
      return;
    }
    const { verified } = req.body;
    if (typeof verified !== "boolean") {
      res.status(400).json({ success: false, message: "Field 'verified' must be a boolean" });
      return;
    }
    const adminId = req.user.id;
    const user = await verifyAdminById(id, verified, adminId);
    authCache.invalidateUser(id);
    res.status(200).json({ success: true, user });
  } catch (error) {
    if (error.message === "Admin not found") {
      res.status(404).json({ success: false, message: error.message });
    } else {
      res.status(500).json({ success: false, message: error.message });
    }
  }
};

// ─── 3.6 updateDatasetPrice ──────────────────────────────────────────────────
export const updateDatasetPrice = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      res.status(400).json({ success: false, message: "Invalid dataset ID" });
      return;
    }
    const { price } = req.body;
    if (typeof price !== "number" || price < 0 || price > 999_999_999) {
      res.status(400).json({ success: false, message: "Price must be a number in range [0, 999999999]" });
      return;
    }
    const adminId = req.user.id;
    const dataset = await updateDatasetPriceService(id, price, adminId);
    res.status(200).json({ success: true, dataset });
  } catch (error) {
    if (error.message === "INVALID_ID") {
      res.status(400).json({ success: false, message: "Invalid dataset ID" });
    } else if (error.message === "INVALID_PRICE") {
      res.status(400).json({ success: false, message: "Invalid price value" });
    } else if (error.message === "NOT_FOUND") {
      res.status(404).json({ success: false, message: "Dataset not found" });
    } else {
      res.status(500).json({ success: false, message: error.message });
    }
  }
};

// ─── 3.7 anonymizeData ───────────────────────────────────────────────────────
export const anonymizeData = async (req, res) => {
  try {
    const adminId = req.user.id;
    const { modifiedCount } = await anonymizeAuditLogs(adminId);
    res.status(200).json({ success: true, modifiedCount });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const createUser = async (req, res) => {
  try {
    const { email, password, role, name, phone, departmentId, specialty } = req.body;
    const adminId = req.user.id;

    if (!email || !password || !name || !role) {
      return res.status(400).json({ success: false, message: "Vui lòng nhập đầy đủ các trường bắt buộc (email, mật khẩu, họ tên, vai trò)." });
    }
    const pwError = passwordPolicyError(password);
    if (pwError) return res.status(400).json({ success: false, message: pwError });

    // Vai trò hợp lệ khi Phòng CNTT tạo tài khoản mới (chuẩn hóa bí danh cũ "admin" -> "system_admin")
    const normalizedRole = role === "admin" ? "system_admin" : role;
    const rolesAvailable = ["patient", "doctor", "radiologist", "department_head", "system_admin", "hospital_admin", "technician", "lab_technician", "nurse", "receptionist", "pharmacist", "cleaner"];
    if (!rolesAvailable.includes(normalizedRole)) {
      return res.status(400).json({ success: false, message: "Vai trò không hợp lệ." });
    }
    if (!isRoleInScope(normalizedRole)) {
      return res.status(400).json({ success: false, message: OUT_OF_SCOPE_ROLE_MESSAGE });
    }

    const normalizedEmail = String(email || "").trim().toLowerCase();
    const userExists = await User.findOne({ email: normalizedEmail });
    if (userExists) {
      return res.status(400).json({ success: false, message: "Email này đã được đăng ký sử dụng." });
    }

    // Mô hình 1 bệnh viện: nhân sự bệnh viện tự động gắn vào hồ sơ bệnh viện duy nhất (không tạo trùng bệnh viện mới)
    let resolvedHospitalId = undefined;
    if (["hospital_admin", "department_head", "doctor", "radiologist", "nurse", "technician", "lab_technician", "receptionist", "pharmacist", "cleaner"].includes(normalizedRole)) {
      resolvedHospitalId = (await getPrimaryHospitalId()) || req.user.hospitalId || undefined;
    }

    // Hash the password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const cleanPhone = typeof phone === "string" && phone.trim() ? phone.trim() : undefined;
    const hashedPhone = cleanPhone ? hashPhone(cleanPhone) : undefined;
    if (hashedPhone) {
      const phoneExists = await User.findOne({ phone: hashedPhone }).lean();
      if (phoneExists) {
        return res.status(400).json({ success: false, message: "Số điện thoại này đã được đăng ký sử dụng." });
      }
    }
    const newUser = new User({
      email: normalizedEmail,
      phone: hashedPhone,
      passwordHash,
      role: normalizedRole,
      hospitalId: resolvedHospitalId,
      departmentId: departmentId || (normalizedRole === "patient" || normalizedRole === "system_admin" ? undefined : "KUTN"),
      isVerified: true, // Accounts created by system admin are verified by default
      profile: {
        name,
        phoneLast4: cleanPhone ? cleanPhone.slice(-4) : "",
        photoUrl: "",
        specialty: specialty || "",
      },
    });

    await newUser.save();

    // Create Audit Log
    await recordAuditLog({
      action: "create-user",
      entity: "User",
      entityId: newUser._id,
      performedBy: adminId,
      hospitalId: resolvedHospitalId || null,
      details: `Đã tạo tài khoản mới ${normalizedEmail} với vai trò ${normalizedRole} bởi Quản trị Hệ thống`,
    });

    res.status(201).json({
      success: true,
      message: "Tạo tài khoản thành công!",
      user: {
        _id: newUser._id,       // MongoDB ObjectId — dùng cho FE fetchUserById
        id: newUser._id,        // Alias để tương thích FE cũ
        email: newUser.email,
        role: newUser.role,
        hospitalId: newUser.hospitalId,
        isVerified: newUser.isVerified,
        profile: newUser.profile,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const fetchHospitals = async (req, res) => {
  try {
    const rawHospitals = await Hospital.find()
      .select("name nameShort code status contactEmail phone licenseFile createdAt isActive")
      .lean();
    const hospitals = rawHospitals.map((h) => ({
      ...h,
      licenseViewUrl: buildHospitalLicenseViewUrl(h._id, h.licenseFile, "admin"),
    }));
    res.status(200).json({ success: true, hospitals });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get AI Training Stats (approved vs corrected)
// @route   GET /api/v1/admin/ai-training-stats

export const getHospitalById = async (req, res) => {
  try {
    const id = req.params.id || (await getPrimaryHospitalId())?.toString();
    if (!id || !isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "ID không hợp lệ." });
    }
    const hospital = await Hospital.findById(id).lean();
    if (!hospital) {
      return res.status(404).json({ success: false, message: "Không tìm thấy bệnh viện." });
    }
    res.status(200).json({
      success: true,
      hospital: {
        ...hospital,
        licenseViewUrl: buildHospitalLicenseViewUrl(hospital._id, hospital.licenseFile, "admin"),
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Re-setup Google Drive folder structure for the hospital
// @route   POST /api/v1/admin/hospitals/:id/setup-drive
// @access  Private (System Admin)
export const repairHospitalDrive = async (req, res) => {
  try {
    const id = req.params.id || (await getPrimaryHospitalId())?.toString();
    if (!id || !isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "ID không hợp lệ." });
    }

    const hospital = await Hospital.findById(id);
    if (!hospital) {
      return res.status(404).json({ success: false, message: "Không tìm thấy bệnh viện." });
    }

    const driveInfo = await setupHospitalDriveStructure(hospital.name.trim());

    hospital.driveFolderId = driveInfo.mainFolderId;
    hospital.driveFolderUrl = driveInfo.mainFolderUrl;
    hospital.subFolders = driveInfo.subFolders;
    await hospital.save();
    invalidatePrimaryHospitalCache();

    res.status(200).json({
      success: true,
      message: `Đã khởi tạo lại cấu trúc Google Drive cho bệnh viện "${hospital.name}" thành công.`,
      driveFolderUrl: driveInfo.mainFolderUrl,
      subFolders: driveInfo.subFolders,
    });
  } catch (error) {
    console.error("Lỗi khi setup Drive cho bệnh viện:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};



export const getSlaStatus = async (req, res) => {
  try {
    const hospitals = await Hospital.find().select("name code isActive status createdAt").lean();
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    // Mô hình 1 bệnh viện: đếm toàn bộ lượt khám và hóa đơn hôm nay (gồm cả bản ghi hospitalId: null)
    const [visitsTodayTotal, invoicesTodayTotal] = await Promise.all([
      Visit.countDocuments({ createdAt: { $gte: today } }),
      Invoice.countDocuments({ createdAt: { $gte: today } }),
    ]);

    const slaMetrics = hospitals.map((h, idx) => {
      const visitCount = idx === 0 ? visitsTodayTotal : 0;
      const invoiceCount = idx === 0 ? invoicesTodayTotal : 0;

      // Tính trạng thái vận hành dựa trên isActive và status (không còn subscription SaaS)
      const isOnline = h.isActive !== false && h.status !== "maintenance";
      const uptime = isOnline ? 99.9 : 0.0;

      const estimatedLatencyMs = isOnline
        ? Math.round(200 + visitCount * 15)
        : 0;

      const status = !isOnline
        ? "offline"
        : estimatedLatencyMs > 3000
        ? "warning"
        : "healthy";

      return {
        hospitalId: h._id,
        name: h.name,
        code: h.code,
        uptime,
        latencyMs: estimatedLatencyMs,
        status,
        activeIncidents: status === "warning" ? 1 : 0,
        visitsTodayCount: visitCount,
        invoicesTodayCount: invoiceCount,
        lastChecked: now,
      };
    });

    res.status(200).json({ success: true, slaMetrics });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── System Operations: Encrypted Backup & Restore (Single-Hospital) ─────────
export const backupHospitalData = async (req, res) => {
  try {
    const id = req.params.id || (await getPrimaryHospitalId())?.toString();
    if (!id || !isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "Không tìm thấy hồ sơ bệnh viện để sao lưu." });
    }

    const hospital = await Hospital.findById(id).lean();
    if (!hospital) {
      return res.status(404).json({ success: false, message: "Không tìm thấy bệnh viện." });
    }

    const [visits, users, invoices] = await Promise.all([
      Visit.find({}).setOptions({ bypassPatientIsolation: true }).lean(),
      User.find({}).lean(),
      Invoice.find({}).setOptions({ bypassPatientIsolation: true }).lean(),
    ]);

    const clinicalModels = await loadClinicalBackupModels();
    const clinicalEntries = await Promise.all(
      Object.entries(clinicalModels).map(async ([key, Model]) => {
        const docs = await Model.find({}).setOptions({ bypassPatientIsolation: true }).lean();
        return [key, docs];
      })
    );
    const clinicalCollections = Object.fromEntries(clinicalEntries);

    const safeUsers = users.map((u) => {
      const { passwordHash, ...safeUser } = u; // Exclude passwords for safety
      return safeUser;
    });

    const collectionChecksums = {
      visits: computeCollectionDigest(visits),
      users: computeCollectionDigest(safeUsers),
      invoices: computeCollectionDigest(invoices),
      ...Object.fromEntries(
        Object.entries(clinicalCollections).map(([key, docs]) => [key, computeCollectionDigest(docs)])
      ),
    };

    const backupData = {
      hospital,
      visits,
      users: safeUsers,
      invoices,
      clinicalCollections,
      collectionChecksums,
      timestamp: new Date(),
      version: "3.5-single-hospital-full",
    };

    const backupDir = process.env.STORAGE_BACKUP_DIR
      ? path.resolve(process.env.STORAGE_BACKUP_DIR)
      : path.resolve(__dirname, "../../../secure_backups");
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    
    const fileName = `backup_${hospital.code}_${Date.now()}.json`;
    const filePath = path.join(backupDir, fileName);
    // Mã hóa AES-256-GCM: tệp tải về không đọc được nếu không có FILE_ENCRYPTION_KEY
    writeEncryptedBackup(filePath, backupData, {
      hospitalId: String(hospital._id),
      hospitalCode: hospital.code,
      kind: "hospital-full",
      collectionsCount: Object.keys(collectionChecksums).length,
    });

    // Thử đồng bộ bản sao mã hóa lên Google Drive (không làm hỏng luồng backup cục bộ nếu chưa cấu hình Drive)
    let driveMirrorSynced = false;
    if (process.env.DRIVE_ROOT_FOLDER_ID || process.env.GOOGLE_DRIVE_PARENT_FOLDER_ID) {
      try {
        const now = new Date();
        const encBuf = fs.readFileSync(filePath);
        await uploadEncryptedFile(
          encBuf,
          `backups/${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}`,
          `${fileName}.enc`,
          "application/json"
        );
        driveMirrorSynced = true;
      } catch (mirrorErr) {
        console.warn("[Backup] Bản sao mã hóa đã lưu cục bộ an toàn; đẩy bù Google Drive lỗi:", mirrorErr.message);
      }
    }

    const totalDocuments = Object.values(collectionChecksums).reduce((sum, item) => sum + (item.count || 0), 0);

    await recordAuditLog({
      action: "backup-hospital",
      entity: "Hospital",
      entityId: id,
      performedBy: req.user.id,
      hospitalId: id,
      details: `Đã sao lưu mã hóa toàn bộ ${Object.keys(collectionChecksums).length} bảng dữ liệu (${totalDocuments} bản ghi) của ${hospital.name}. File: ${fileName}${driveMirrorSynced ? " (đã đồng bộ Drive)" : ""}`,
    });

    res.status(200).json({
      success: true,
      message: `Sao lưu dữ liệu bệnh viện ${hospital.name} thành công an toàn (${Object.keys(collectionChecksums).length} bảng, ${totalDocuments} bản ghi).`,
      fileName,
      downloadUrl: `/admin/backup/download/${fileName}`,
      collectionsCount: Object.keys(collectionChecksums).length,
      totalDocuments,
      driveMirrorSynced,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const downloadHospitalBackup = async (req, res) => {
  try {
    const id = req.params.id || (await getPrimaryHospitalId())?.toString();
    const { fileName } = req.params;
    if (!id || !isValidObjectId(id) || !fileName || typeof fileName !== "string") {
      return res.status(400).json({ success: false, message: "ID bệnh viện hoặc tên file không hợp lệ." });
    }

    const safeName = path.basename(fileName);
    if (safeName !== fileName || !/^backup_[A-Za-z0-9_-]+_\d+\.json$/.test(safeName)) {
      return res.status(400).json({ success: false, message: "Tên file không hợp lệ hoặc chứa ký tự nguy hiểm." });
    }

    const backupDir = process.env.STORAGE_BACKUP_DIR
      ? path.resolve(process.env.STORAGE_BACKUP_DIR)
      : path.resolve(__dirname, "../../../secure_backups");
    const filePath = path.resolve(backupDir, safeName);
    if (!filePath.startsWith(backupDir + path.sep) || !fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, message: "Không tìm thấy file sao lưu trên hệ thống." });
    }

    const envelope = readBackupEnvelope(filePath);
    const ownerId = envelope?.format === BACKUP_FORMAT ? envelope.meta?.hospitalId : envelope?.hospital?._id?.toString();
    if (ownerId && String(ownerId) !== id) {
      return res.status(403).json({ success: false, message: "Tệp sao lưu không khớp với hồ sơ bệnh viện hiện tại." });
    }

    res.download(filePath, safeName);
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi tải tệp sao lưu: " + error.message });
  }
};

export const restoreHospitalData = async (req, res) => {
  try {
    const id = req.params.id || (await getPrimaryHospitalId())?.toString();
    const { fileName } = req.body;

    if (!id || !isValidObjectId(id) || !fileName || typeof fileName !== "string") {
      return res.status(400).json({ success: false, message: "ID bệnh viện hoặc tên file không hợp lệ." });
    }

    // Sanitize fileName — chỉ cho phép đúng mẫu tên tệp sao lưu trong thư mục backups, chặn path traversal
    const safeName = path.basename(fileName);
    if (safeName !== fileName || !/^backup_[A-Za-z0-9_-]+_\d+\.json$/.test(safeName)) {
      return res.status(400).json({ success: false, message: "Tên file không hợp lệ." });
    }

    const hospital = await Hospital.findById(id);
    if (!hospital) {
      return res.status(404).json({ success: false, message: "Không tìm thấy bệnh viện." });
    }

    const backupDir = process.env.STORAGE_BACKUP_DIR
      ? path.resolve(process.env.STORAGE_BACKUP_DIR)
      : path.resolve(__dirname, "../../../secure_backups");
    const filePath = path.resolve(backupDir, safeName);
    if (!filePath.startsWith(backupDir + path.sep) || !fs.existsSync(filePath)) {
      return res.status(404).json({ success: false, message: "Không tìm thấy file sao lưu trên hệ thống." });
    }

    // Đọc và parse file backup
    let backupData;
    try {
      backupData = readEncryptedBackup(filePath).payload;
    } catch {
      return res.status(400).json({ success: false, message: "File sao lưu bị hỏng hoặc không đúng định dạng JSON." });
    }

    // Validate: file backup phải thuộc đúng bệnh viện này
    if (!backupData.hospital || backupData.hospital._id?.toString() !== id) {
      return res.status(400).json({
        success: false,
        message: `File backup thuộc về bệnh viện khác (${backupData.hospital?.name || "Không xác định"}). Không thể restore cho bệnh viện "${hospital.name}".`
      });
    }

    // Validate: đối chiếu mã băm SHA-256 từng collection trước khi chạm vào CSDL (chống khôi phục tệp hỏng/bị sửa)
    if (backupData.collectionChecksums && typeof backupData.collectionChecksums === "object") {
      const checkMap = {
        visits: backupData.visits,
        users: backupData.users,
        invoices: backupData.invoices,
        ...(backupData.clinicalCollections || {}),
      };
      for (const [colKey, expected] of Object.entries(backupData.collectionChecksums)) {
        if (!expected || typeof expected !== "object" || !expected.sha256) continue;
        const actual = computeCollectionDigest(checkMap[colKey] || []);
        if (actual.count !== expected.count || actual.sha256 !== expected.sha256) {
          return res.status(400).json({
            success: false,
            code: "BACKUP_CHECKSUM_MISMATCH",
            message: `Phát hiện sai lệch mã băm SHA-256 ở bảng "${colKey}" — từ chối khôi phục dữ liệu không toàn vẹn.`,
          });
        }
      }
    }

    const restoreLock = await acquireDistributedLock(`hospital_restore_${id}`, { ttlSeconds: 120 });
    if (!restoreLock.acquired) {
      return res.status(409).json({
        success: false,
        message: "Đang có tiến trình khôi phục dữ liệu cho bệnh viện này. Vui lòng chờ hoàn tất.",
      });
    }

    try {
      const restoredStats = { visits: 0, users: 0, usersUpdated: 0, usersCreated: 0, invoices: 0, clinicalCollections: {} };
      const warnings = [];

      // ── 1. Restore Visits (đồng bộ phạm vi toàn bệnh viện khớp backupHospitalData) ──
      await Visit.deleteMany({});
      if (Array.isArray(backupData.visits) && backupData.visits.length > 0) {
        const visitsToInsert = backupData.visits.map((v) => ({
          ...v,
          _id: v._id,
          hospitalId: v.hospitalId ?? id,
        }));
        await Visit.insertMany(visitsToInsert, { ordered: false });
        restoredStats.visits = visitsToInsert.length;
      }

      // ── 2. Restore Invoices (đồng bộ phạm vi toàn bệnh viện khớp backupHospitalData) ──
      await Invoice.deleteMany({});
      if (Array.isArray(backupData.invoices) && backupData.invoices.length > 0) {
        const invoicesToInsert = backupData.invoices.map((inv) => ({
          ...inv,
          hospitalId: inv.hospitalId ?? id,
        }));
        await Invoice.insertMany(invoicesToInsert, { ordered: false });
        restoredStats.invoices = invoicesToInsert.length;
      }

      // ── 3. Restore Users (giữ nguyên hospitalId của system_admin & bệnh nhân tự đăng ký, tránh E11000) ──
      if (Array.isArray(backupData.users) && backupData.users.length > 0) {
        const emailsToRestore = backupData.users.map((u) => u.email).filter(Boolean);
        const existingUsers = await User.find({ email: { $in: emailsToRestore } }).lean();
        const existingUsersMap = new Map(existingUsers.map((u) => [u.email, u]));

        for (const u of backupData.users) {
          if (!u.email) continue;
          const existing = existingUsersMap.get(u.email);
          const preservedHospitalId =
            ["system_admin", "admin"].includes(u.role)
              ? null
              : u.hospitalId !== undefined
              ? u.hospitalId
              : existing?.hospitalId ?? null;
          if (existing) {
            await User.findOneAndUpdate(
              { _id: existing._id },
              {
                role: u.role,
                hospitalId: preservedHospitalId,
                isVerified: u.isVerified ?? existing.isVerified,
                isLocked: u.isLocked ?? false,
                profile: u.profile ?? existing.profile,
              }
            );
            authCache.invalidateUser(existing._id.toString());
            restoredStats.usersUpdated++;
          } else {
            // Mỗi tài khoản tạo lại nhận một mật khẩu tạm ngẫu nhiên mật mã riêng biệt (không dùng Math.random() dùng chung)
            const perUserTempPw = `NeuroRestore@${crypto.randomBytes(24).toString("base64url")}`;
            const perUserTempHash = await bcrypt.hash(perUserTempPw, 10);
            await User.create({
              _id: u._id,
              email: u.email,
              passwordHash: perUserTempHash,
              role: u.role,
              hospitalId: preservedHospitalId,
              isVerified: u.isVerified ?? false,
              isLocked: u.isLocked ?? false,
              profile: u.profile ?? {},
              tokenVersion: 0,
            });
            restoredStats.usersCreated++;
            warnings.push(`Tài khoản ${u.email} được tạo lại với mật khẩu tạm — yêu cầu đặt lại mật khẩu.`);
          }
          restoredStats.users++;
        }
      }

      // ── 3b. Restore Clinical Collections (nếu bản sao lưu v3.5+ có đầy đủ bảng lâm sàng) ──
      if (backupData.clinicalCollections && typeof backupData.clinicalCollections === "object") {
        const clinicalModels = await loadClinicalBackupModels();
        for (const [key, Model] of Object.entries(clinicalModels)) {
          const docs = backupData.clinicalCollections[key];
          if (!Array.isArray(docs)) continue;
          await Model.deleteMany({}).setOptions({ bypassPatientIsolation: true });
          if (docs.length > 0) {
            await Model.insertMany(docs, { ordered: false });
          }
          restoredStats.clinicalCollections[key] = docs.length;
        }
      }

      // ── 4. AuditLog ───────────────────────────────────────────────────────────
      await recordAuditLog({
        action: "restore-hospital",
        entity: "Hospital",
        entityId: id,
        performedBy: req.user.id,
        hospitalId: id,
        details: `Khôi phục thành công: ${restoredStats.visits} lượt khám, ${restoredStats.users} tài khoản (${restoredStats.usersUpdated} cập nhật / ${restoredStats.usersCreated} tạo mới), ${restoredStats.invoices} hóa đơn từ file: ${safeName}`,
      });

      res.status(200).json({
        success: true,
        message: `Khôi phục dữ liệu bệnh viện "${hospital.name}" thành công!`,
        restoredStats,
        warnings: warnings.length > 0 ? warnings : undefined,
      });
    } finally {
      await releaseDistributedLock(restoreLock.lockKey, restoreLock.holder);
    }
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── Storage Reconciliation & Self-Healing (Local ↔ Google Drive ↔ DB) ───────
export const getStorageReconcileDashboard = async (req, res) => {
  try {
    const status = await getStorageReconcileStatus();
    return res.status(200).json({ success: true, ...status });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Lỗi đọc trạng thái đối chiếu kho lưu trữ: " + error.message });
  }
};

export const triggerStorageReconcile = async (req, res) => {
  try {
    const { heal = true, checkDrive = true, scanOrphans = true, limit = 500 } = req.body || {};
    const report = await reconcileStorageInventory({
      heal: Boolean(heal),
      checkDrive: Boolean(checkDrive),
      scanOrphans: Boolean(scanOrphans),
      limit: Math.max(1, Math.min(Number(limit) || 500, 2000)),
      performedBy: req.user?.id || "system-admin",
    });
    const status = await getStorageReconcileStatus();
    return res.status(200).json({
      success: true,
      message: report.skipped
        ? report.message
        : report.healthy
          ? `Đối chiếu hoàn tất (${report.totalChecked} tệp): toàn vẹn 100%, đã tự phục hồi ${report.healedFromDrive} tệp từ Drive và xếp hàng đồng bộ bù ${report.driveResyncQueued} tệp.`
          : `Cảnh báo: phát hiện ${report.missingBoth + report.corruptedUnrecoverable} tệp mất/hỏng không thể tự phục hồi; đã phát cảnh báo SIEM.`,
      report,
      status,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Lỗi đối chiếu & tự phục hồi kho lưu trữ: " + error.message });
  }
};



export const createAnnouncement = async (req, res) => {
  try {
    const { title, content, type } = req.body;
    if (!title || !content) {
      return res.status(400).json({ success: false, message: "Vui lòng cung cấp tiêu đề và nội dung thông báo." });
    }

    const ann = new Announcement({
      title,
      content,
      type: type || 'info',
      author: req.user.id
    });

    await ann.save();

    // Log the announcement
    await recordAuditLog({
      action: "create-announcement",
      entity: "Announcement",
      entityId: ann._id,
      performedBy: req.user.id,
      details: `Admin đăng thông báo khẩn cấp hệ thống: ${title}`,
    });

    // Fan-out Notification tới toàn bộ nhân sự đang hoạt động trong bệnh viện
    let deliveredCount = 0;
    const primaryHospId = await getPrimaryHospitalId();
    const recipients = await User.find(
      { isLocked: { $ne: true }, isDeleted: { $ne: true }, role: { $ne: "patient" } },
      "_id hospitalId"
    ).lean();
    if (recipients.length > 0) {
      const knownTypes = Notification.schema.path("type")?.enumValues || [];
      const notifType = knownTypes.includes("announcement") ? "announcement" : "other";
      const docs = recipients.map((u) => ({
        hospitalId: u.hospitalId || primaryHospId || null,
        recipientId: u._id,
        senderId: req.user.id,
        type: notifType,
        title: `Thông báo hệ thống: ${title}`,
        message: content,
        relatedId: ann._id,
      }));
      try {
        const inserted = await Notification.insertMany(docs, { ordered: false });
        deliveredCount = inserted.length;
      } catch (bulkErr) {
        deliveredCount = bulkErr?.insertedDocs?.length ?? bulkErr?.result?.insertedCount ?? 0;
        console.warn("⚠️ Lỗi fan-out một phần thông báo hệ thống:", bulkErr.message);
      }
    }

    res.status(201).json({
      success: true,
      message: `Tạo thông báo khẩn cấp thành công! Đã gửi tới ${deliveredCount} tài khoản nhân sự.`,
      announcement: ann,
      deliveredCount,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const getAnnouncements = async (req, res) => {
  try {
    const announcements = await Announcement.find()
      .sort({ createdAt: -1 })
      .limit(10)
      .lean();
    res.status(200).json({ success: true, announcements });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const checkAuditIntegrity = async (req, res) => {
  try {
    const { verifyAuditChainIntegrity } = await import("../../services/auditLog.service.js");
    const rawLimit = Number(req.query.limit);
    const result = await verifyAuditChainIntegrity(Number.isFinite(rawLimit) && rawLimit > 0 ? { tailLimit: rawLimit } : null);
    const { brokenHospitalId, ...publicResult } = result || {};
    res.status(200).json({ success: true, ...publicResult });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const runEmrMigration = async (req, res) => {
  try {
    const { migrateLegacyEMR } = await import("../../scripts/migrate_legacy_emr.js");
    const result = await migrateLegacyEMR();
    res.status(200).json({ success: true, message: "Chuẩn hóa dữ liệu EMR thành công.", ...result });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};


