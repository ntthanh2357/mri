import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";

// Đơn thuốc và phiếu xét nghiệm phải gắn đúng lượt khám để tính tiền đúng ca.
// Client không gửi thì lấy lượt khám đang mở gần nhất của bệnh nhân.
const CLOSED_VISIT_STATUSES = ["hoàn tất", "đã đóng", "đã hủy", "no_show"];
const resolveVisitId = async (req, patientId) => {
  if (req.body?.visitId) return req.body.visitId;
  const open = await Visit.findOne({ patientId, status: { $nin: CLOSED_VISIT_STATUSES } }).sort({ createdAt: -1 }).select("_id").lean();
  return open?._id || null;
};
import { VitalSign } from "../models/vitalSign.model.js";
import { LabOrder } from "../models/labOrder.model.js";
import { Prescription } from "../models/prescription.model.js";
import { DischargePaper } from "../models/dischargePaper.model.js";
import { TransferForm } from "../models/transferForm.model.js";
import { MedicalRecord } from "../modules/emr/models/medicalRecord.model.js";
import { CareSheet } from "../modules/emr/models/careSheet.model.js";
import { Drug } from "../models/drug.model.js";
import { MedicineReminder } from "../models/medicineReminder.model.js";
import { successResponse, errorResponse } from "../utils/response.util.js";
import { hasRealEmail } from "../services/email.service.js";
import { checkPatientTenancy } from "../utils/tenancy.util.js";
import { resolvePatientAccessScope } from "../utils/patientScope.util.js";
import { actorDisplayName } from "../utils/actorName.util.js";
import { scheduleFor, getReminderTimes } from "../services/medicineReminder.service.js";
import { getDayRangeVN } from "../utils/date.util.js";
import { assessPrescriptionSafety } from "../modules/pharmacy/services/drugSafety.service.js";
import { ensurePrescriptionPendingInvoice } from "../modules/billing/prescriptionBilling.service.js";
import { FEATURES } from "../config/features.config.js";
import { normalizeTemperature, parseLooseVitalEntry } from "../services/vitalSign.service.js";
import crypto from "crypto";
import bcrypt from "bcryptjs";

import { inputErrorStatus } from "../utils/inputError.util.js";
import { hashPhone, hashCccd, isHashedPhone } from "../utils/piiHash.util.js";
const sanitizePatientPhone = (obj) => {
  if (!obj) return obj;
  if (isHashedPhone(obj.phone)) {
    obj.phone = obj.profile?.phoneLast4 ? `•••• ${obj.profile.phoneLast4}` : "";
  }
  return obj;
};
// SĐT có thể được lưu dạng 0xxx hoặc +84xxx → thử cả hai
const phoneHashVariants = (raw) => {
  const p = String(raw).replace(/[\s.-]/g, "");
  const local = p.startsWith("+84") ? "0" + p.slice(3) : p.startsWith("84") && p.length >= 11 ? "0" + p.slice(2) : p;
  const plain = [...new Set([p, local, "+84" + local.slice(1), "84" + local.slice(1)])];
  // Tài khoản đăng ký qua app lưu SĐT dạng băm; dữ liệu cũ / seed lưu dạng thường → so khớp cả hai
  return [...plain, ...plain.map(hashPhone)];
};

// @desc    UC-REC-01 — Tạo hồ sơ bệnh nhân mới tại quầy tiếp đón (bệnh nhân đến khám lần đầu)
// @route   POST /api/patients
// @access  Private (Receptionist, Nurse, Hospital Admin, Admin)
export const createPatientAtDesk = async (req, res) => {
  try {
    const { getPrimaryHospitalId } = await import("../modules/hospital/hospitalConfig.service.js");
    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId()) || null;

    // Ca cấp cứu: bệnh nhân có thể bất tỉnh / chưa rõ danh tính → cho tạo hồ sơ tạm, bổ sung giấy tờ sau
    const emergency = req.body.emergency === true;
    const name = String(req.body.name || "").trim() || (emergency ? `Bệnh nhân cấp cứu chưa rõ danh tính (${new Date().toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })})` : "");
    const phone = String(req.body.phone || "").replace(/[\s.-]/g, "");
    const cccd = String(req.body.cccd || "").replace(/\s/g, "");
    const email = String(req.body.email || "").trim().toLowerCase();
    const { gender = "", address = "" } = req.body;
    const birthYear = req.body.birthYear ? Number(req.body.birthYear) : null;

    if (!name) return errorResponse(res, "Vui lòng nhập họ tên bệnh nhân.", 400);
    if (!emergency && !phone && !cccd) return errorResponse(res, "Vui lòng nhập ít nhất số điện thoại hoặc số CCCD để định danh bệnh nhân.", 400);
    // UC-REC-04: email bắt buộc để gửi thông báo lượt khám / dời lịch chụp / hoàn tiền (ca cấp cứu được bổ sung sau)
    if (!emergency && !email) return errorResponse(res, "Vui lòng nhập email của bệnh nhân để nhận thông báo lịch khám, dời lịch và hoàn tiền.", 400);
    if (email && !hasRealEmail(email)) return errorResponse(res, "Email không hợp lệ.", 400);
    if (phone && !/^(0|\+84)\d{9,10}$/.test(phone)) return errorResponse(res, "Số điện thoại không hợp lệ.", 400);
    if (cccd && !/^\d{12}$/.test(cccd)) return errorResponse(res, "Số CCCD phải gồm đúng 12 chữ số.", 400);
    if (birthYear && (birthYear < 1900 || birthYear > new Date().getFullYear())) return errorResponse(res, "Năm sinh không hợp lệ.", 400);

    // Chống tạo trùng hồ sơ
    if (phone && (await User.exists({ phone: { $in: phoneHashVariants(phone) } }))) {
      return errorResponse(res, "Số điện thoại này đã có hồ sơ. Hãy tìm kiếm bệnh nhân thay vì tạo mới.", 409);
    }
    if (cccd && (await User.exists({ "profile.cccdHash": hashCccd(cccd) }))) {
      return errorResponse(res, "Số CCCD này đã có hồ sơ. Hãy tìm kiếm bệnh nhân thay vì tạo mới.", 409);
    }
    // Email nhận thông báo có thể trùng với một tài khoản khác đã tồn tại (VD: email người nhà hoặc tài khoản test).
    // Nếu email chưa thuộc tài khoản nào → dùng luôn làm email đăng nhập; nếu đã có tài khoản khác dùng → chỉ lưu vào profile.notificationEmail
    // và giữ email đăng nhập dạng *.local duy nhất theo mã y tế để tránh lỗi trùng khóa unique.
    const emailTaken = email ? Boolean(await User.exists({ email })) : false;

    // Cấp mã y tế tiếp theo dạng BN### trong bệnh viện
    const lastWithId = await User.find({ hospitalId, role: "patient", "profile.medicalId": /^BN\d+$/ })
      .select("profile.medicalId").lean();
    const maxNo = lastWithId.reduce((m, u) => Math.max(m, Number(u.profile.medicalId.slice(2)) || 0), 0);
    const medicalId = `BN${String(maxNo + 1).padStart(3, "0")}`;

    // Tài khoản cổng bệnh nhân: email thật nếu chưa ai dùng, ngược lại dùng email nội bộ theo mã y tế
    const internalEmail = `${medicalId.toLowerCase()}.${String(hospitalId).slice(-6)}@benhnhan.neuroscan.local`;
    const loginEmail = email && !emailTaken ? email : internalEmail;
    const passwordHash = await bcrypt.hash(crypto.randomBytes(12).toString("hex"), 10);

    const patient = await User.create({
      email: loginEmail,
      phone: phone ? hashPhone(phone) : undefined,
      passwordHash,
      role: "patient",
      hospitalId,
      isVerified: Boolean(email && !emailTaken),
      profile: {
        name,
        medicalId,
        gender: ["Nam", "Nữ", "Khác"].includes(gender) ? gender : "",
        birthYear,
        address: String(address).trim(),
        notificationEmail: email || "",
        cccdHash: cccd ? hashCccd(cccd) : null,
        cccdLast4: cccd ? cccd.slice(-4) : "",
        phoneLast4: phone ? phone.slice(-4) : "",
        registeredAtDeskBy: req.user.id,
      },
    });

    const safe = sanitizePatientPhone(patient.toObject());
    delete safe.passwordHash;
    return successResponse(res, safe, `Đã tạo hồ sơ bệnh nhân mới — mã y tế ${medicalId}.`, 201);
  } catch (error) {
    console.error("Lỗi tạo hồ sơ bệnh nhân tại quầy:", error);
    return errorResponse(res, "Không thể tạo hồ sơ bệnh nhân: " + error.message, inputErrorStatus(res, error));
  }
};
export { checkPatientTenancy };

// @desc    UC-REC-04 — Cập nhật email nhận thông báo cho bệnh nhân (hồ sơ cũ / ca cấp cứu chưa có email)
// @route   PUT /api/patients/:patientId/email
// @access  Private (Receptionist, Nurse, Hospital Admin, Admin)
export const updatePatientEmail = async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    if (!hasRealEmail(email)) return errorResponse(res, "Email không hợp lệ.", 400);
    const patient = await User.findOne({ _id: req.params.patientId, role: "patient" });
    if (!patient) return errorResponse(res, "Không tìm thấy bệnh nhân.", 404);
    if (!patient.hospitalId) {
      const [{ Visit }, { QueueTicket }] = await Promise.all([
        import("../models/visit.model.js"),
        import("../models/queueTicket.model.js"),
      ]);
      const [hasVisit, hasTicket] = await Promise.all([
        Visit.exists({ patientId: patient._id }),
        QueueTicket.exists({ patientId: patient._id }),
      ]);
      if (!hasVisit && !hasTicket) {
        return errorResponse(res, "Bệnh nhân tự đăng ký chưa có lượt tiếp đón tại bệnh viện.", 403);
      }
    }
    const emailTakenByOther = Boolean(await User.exists({ email, _id: { $ne: patient._id } }));
    patient.profile = patient.profile || {};
    patient.profile.notificationEmail = email;
    if (!emailTakenByOther) {
      patient.email = email; // email chưa ai đăng ký → đồng bộ làm tên đăng nhập cổng bệnh nhân
    }
    await patient.save();
    return successResponse(
      res,
      {
        _id: patient._id,
        email: patient.email,
        notificationEmail: patient.profile.notificationEmail,
        profile: patient.profile,
      },
      "Đã cập nhật email nhận thông báo."
    );
  } catch (error) {
    return errorResponse(res, "Không thể cập nhật email: " + error.message, inputErrorStatus(res, error));
  }
};


// Giờ nhắc theo số lần/ngày: dùng giờ bệnh nhân tự đặt (UC-PAT-13), chưa đặt thì giờ cố định mặc định
export const generateRemindersForPrescription = async (prescription) => {
  const reminders = [];
  const { startOfDay: today } = getDayRangeVN();
  const prefs = await getReminderTimes(prescription.patient_id);

  for (const drug of prescription.drugs) {
    const durationDays = Math.max(drug.durationDays || 7, 1);
    const slots = scheduleFor(drug.timesPerDay || 2, prefs);
    const dosageText = `${drug.quantity} ${drug.unit}${drug.usage ? ` — ${drug.usage}` : ""}`;

    for (let day = 0; day < durationDays; day++) {
      const date = new Date(today);
      date.setDate(date.getDate() + day);
      for (const { slot, time } of slots) {
        reminders.push({
          hospitalId: prescription.hospitalId,
          patientId: prescription.patient_id,
          prescriptionId: prescription._id,
          drugName: drug.name,
          dosageText,
          date,
          time,
          slot,
        });
      }
    }
  }

  if (reminders.length > 0) {
    await MedicineReminder.insertMany(reminders);
  }
};

// checkPatientTenancy đã được chuẩn hóa và tách vào src/utils/tenancy.util.js

// Lấy danh sách bệnh nhân kèm thống kê (mô hình 1 bệnh viện, chống N+1 và hỗ trợ phân trang)
export const getPatients = async (req, res) => {
  try {
    const userRole = req.user?.role;
    if (["admin", "system_admin"].includes(userRole)) {
      return errorResponse(res, "Tài khoản Quản trị Hệ thống (CNTT) không được phép truy cập danh sách bệnh nhân lâm sàng.", 403);
    }

    // Nhân viên bệnh viện chỉ xem bệnh nhân đã lập hồ sơ tại bệnh viện (hospitalId != null),
    // bảo vệ quyền riêng tư của tài khoản tự đăng ký cổng sức khỏe cá nhân chưa đến khám.
    const query = { role: "patient", hospitalId: { $ne: null } };
    
    // [SECURITY FIX] Khắc phục ReDoS & bảo vệ triệt để ranh giới bệnh viện (Cross-tenant Isolation)
    if (req.query.search && req.query.search.trim()) {
      const escaped = req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const searchRegex = new RegExp(escaped, "i");
      const searchConditions = [
        { "profile.medicalId": searchRegex },
        { email: searchRegex },
        { "profile.notificationEmail": searchRegex },
        { "profile.phone": searchRegex },
        { "profile.name": searchRegex },
        { "profile.fullName": searchRegex }
      ];

      // UC-REC-01: SĐT và CCCD được lưu dạng băm → chỉ tra cứu khớp tuyệt đối
      const digits = req.query.search.replace(/[\s.+-]/g, "");

      // SĐT trong DB lưu dạng +84xxxxxxxxx → đổi số 0 đầu (hoặc 84) thành +84 rồi so khớp tiền tố,
      // nhờ vậy gõ "09", "0901"... là đã gợi ý được bệnh nhân
      if (/^\d{2,12}$/.test(digits)) {
        const rest = /^0/.test(digits) ? digits.slice(1) : /^84/.test(digits) ? digits.slice(2) : null;
        searchConditions.push({ phone: rest !== null ? new RegExp(`^\\+84${rest}`) : new RegExp(digits) });
      }

      if (/^\d{9,12}$/.test(digits)) {
        searchConditions.push({ phone: { $in: phoneHashVariants(req.query.search) } });
        searchConditions.push({ "profile.cccdHash": hashCccd(digits) });
      }

      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: searchConditions }];
        delete query.$or;
      } else {
        query.$or = searchConditions;
      }
    }

    // Phân trang: Mặc định lấy trang 1, 20 bản ghi (hỗ trợ all=true cho các màn hình tổng hợp)
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = req.query.all === "true" ? 100 : Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const [totalPatients, patients] = await Promise.all([
      User.countDocuments(query),
      User.find(query)
        .select("-passwordHash")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
    ]);

    if (patients.length === 0) {
      return res.status(200).json({
        success: true,
        message: "Lấy danh sách bệnh nhân thành công.",
        data: [],
        pagination: { total: totalPatients, page, limit, totalPages: Math.ceil(totalPatients / limit) || 1 }
      });
    }

    const patientIds = patients.map((p) => p._id);

    // TỐI ƯU HÓA N+1 & ESR INDEX (Mô hình 1 bệnh viện): gộp 2 lần quét LabOrder thành 1 lần $group duy nhất.
    const [labOrdersAgg, latestVitalsAgg] = await Promise.all([
      LabOrder.aggregate([
        { $match: { patient_id: { $in: patientIds } } },
        {
          $group: {
            _id: "$patient_id",
            total: { $sum: 1 },
            completed: {
              $sum: {
                $cond: [{ $in: ["$status", ["RESULTED", "VERIFIED", "COMPLETED"]] }, 1, 0]
              }
            }
          }
        }
      ]),
      VitalSign.aggregate([
        { $match: { patient_id: { $in: patientIds } } },
        { $sort: { recorded_at: -1 } },
        {
          $group: {
            _id: "$patient_id",
            pulse: { $first: "$pulse" },
            blood_pressure: { $first: "$blood_pressure" },
            spo2: { $first: "$spo2" },
            recorded_at: { $first: "$recorded_at" }
          }
        }
      ])
    ]);

    // Tạo bảng tra cứu Map O(1)
    const totalOrdersMap = new Map(labOrdersAgg.map(item => [item._id.toString(), item.total]));
    const completedOrdersMap = new Map(labOrdersAgg.map(item => [item._id.toString(), item.completed]));
    const latestVitalsMap = new Map(latestVitalsAgg.map(item => [item._id.toString(), item]));

    const enrichedPatients = patients.map((patient) => {
      const pIdStr = patient._id.toString();
      const safe = sanitizePatientPhone({ ...patient });
      return {
        ...safe,
        stats: {
          total_lab_orders: totalOrdersMap.get(pIdStr) || 0,
          completed_lab_orders: completedOrdersMap.get(pIdStr) || 0,
          last_vital: latestVitalsMap.get(pIdStr) || null,
        }
      };
    });

    return res.status(200).json({
      success: true,
      message: "Lấy danh sách bệnh nhân thành công.",
      data: enrichedPatients,
      pagination: {
        total: totalPatients,
        page,
        limit,
        totalPages: Math.ceil(totalPatients / limit) || 1
      }
    });
  } catch (error) {
    console.error("Lỗi lấy danh sách bệnh nhân:", error);
    return errorResponse(res, "Lỗi lấy danh sách bệnh nhân.", inputErrorStatus(res, error));
  }
};

// Lấy chi tiết 1 bệnh nhân theo ID — chỉ cho phép khi cùng viện hoặc có phiếu chuyển viện hợp lệ
export const getPatientById = async (req, res) => {
  try {
    let { patientId } = req.params;
    const patient = await checkPatientTenancy(patientId, req.user);
    if (patient) patientId = String(patient._id); // nhận cả mã y tế (BN...) lẫn _id: truy vấn dữ liệu bằng _id thật
    if (!patient) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc bạn không có quyền truy cập hồ sơ (vi phạm ranh giới bệnh viện và chưa có phiếu chuyển tuyến).", 403);
    }
    const { passwordHash, ...safePatient } = patient.toObject();
    sanitizePatientPhone(safePatient);
    return successResponse(res, safePatient, "Lấy thông tin bệnh nhân thành công.");
  } catch (error) {
    console.error("Lỗi lấy chi tiết bệnh nhân:", error);
    return errorResponse(res, "Lỗi lấy chi tiết bệnh nhân.", inputErrorStatus(res, error));
  }
};


// Bộ ghép kết quả sinh hóa/huyết học từ phiếu nhập tay trong Visit.documents (DocumentFormScreen)
const MANUAL_LAB_FIELDS = {
  hoa_sinh: [
    ["ure", "Urê", "mmol/L", "2.5 - 7.5"],
    ["glucose", "Glucose", "mmol/L", "3.9 - 6.4"],
    [["creatininNam", "creatinine"], "Creatinin (Nam)", "μmol/L", "62 - 120"],
    ["creatininNu", "Creatinin (Nữ)", "μmol/L", "53 - 100"],
    ["acidUric", "Acid Uric", "μmol/L", "150 - 420"],
    ["bilirubinTP", "Bilirubin TP", "μmol/L", "<= 17"],
    ["proteinTP", "Protein TP", "g/L", "65 - 82"],
    ["albumin", "Albumin", "g/L", "35 - 50"],
    ["cholesterol", "Cholesterol", "mmol/L", "3.9 - 5.2"],
    ["triglycerid", "Triglycerid", "mmol/L", "< 1.7"],
    [["hdlCho", "hdl"], "HDL-cholesterol", "mmol/L", "> 1.0"],
    [["ldlCho", "ldl"], "LDL-cholesterol", "mmol/L", "< 3.4"],
    [["naPlus", "na"], "Na+", "mmol/L", "135 - 145"],
    [["kPlus", "k"], "K+", "mmol/L", "3.5 - 5.0"],
    ["clMinus", "Cl-", "mmol/L", "98 - 106"],
    ["ast", "AST (GOT)", "U/L", "<= 37"],
    ["alt", "ALT (GPT)", "U/L", "<= 40"],
    ["ggt", "GGT", "U/L", "<= 55"],
  ],
  xet_nghiem_mau: [
    [["hongCau", "rbc"], "Hồng cầu (RBC)", "T/L", "4.0 - 5.8"],
    [["hemoglobin", "hgb"], "Hemoglobin (Hb)", "g/L", "120 - 165"],
    [["hematocrit", "hct"], "Hematocrit", "%", "36 - 48"],
    [["bachCau", "wbc"], "Bạch cầu (WBC)", "G/L", "4.0 - 10.0"],
    [["tieuCau", "plt"], "Tiểu cầu (PLT)", "G/L", "150 - 400"],
  ],
};

const manualLabResultsFromDoc = (docKey, manualData = {}) => {
  const specs = MANUAL_LAB_FIELDS[docKey] || [];
  const rows = [];
  for (const [fieldSpec, name, unit, ref] of specs) {
    const keys = Array.isArray(fieldSpec) ? fieldSpec : [fieldSpec];
    let val;
    for (const key of keys) {
      const candidate = manualData[key];
      if (candidate !== undefined && candidate !== null && String(candidate).trim() !== "") {
        val = candidate;
        break;
      }
    }
    if (val !== undefined) {
      const parsed = Number(String(val).replace(",", "."));
      rows.push({
        biomarker_code: keys[0].toUpperCase(),
        biomarker_name: name,
        value_result: Number.isFinite(parsed) ? parsed : String(val).trim(),
        unit,
        reference_range_display: ref,
        is_abnormal: false,
      });
    }
  }
  return rows;
};

const hasMatchingVitalSnapshot = (existingList, cand) => {
  const ts = new Date(cand.recorded_at).getTime();
  return existingList.some((v) => {
    const vTs = new Date(v.recorded_at).getTime();
    if (!Number.isFinite(ts) || !Number.isFinite(vTs) || Math.abs(ts - vTs) > 2 * 60 * 1000) return false;
    const samePulse = cand.pulse !== undefined && v.pulse === cand.pulse;
    const sameBp =
      cand.blood_pressure &&
      v.blood_pressure &&
      v.blood_pressure.systolic === cand.blood_pressure.systolic &&
      v.blood_pressure.diastolic === cand.blood_pressure.diastolic;
    return samePulse || sameBp;
  });
};

// Lấy lịch sử sinh hiệu bệnh nhân (sắp xếp tăng dần theo thời gian)
export const getPatientVitals = async (req, res) => {
  try {
    let { patientId } = req.params;
    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    const scope = await resolvePatientAccessScope(patientExists, req.user);
    const qOpts = scope.isSelfPatient ? { bypassPatientIsolation: true } : {};

    const vitals = await VitalSign.find({ patient_id: { $in: scope.patientIds } })
      .setOptions(qOpts)
      .sort({ recorded_at: 1 })
      .lean();

    const merged = [...vitals];
    const seenVisitIds = new Set(vitals.map((v) => (v.visit_id ? String(v.visit_id) : null)).filter(Boolean));

    // Đồng bộ bổ sung các lượt đo từ Visit.vitals hoặc phiếu khám lưu trong Visit.documents mà chưa có bản ghi VitalSign
    const visitFilter = scope.isSelfPatient
      ? { $or: [{ patientId: { $in: scope.patientIds } }, { userId: { $in: scope.patientIds } }], isDeleted: { $ne: true } }
      : { patientId: { $in: scope.patientIds }, isDeleted: { $ne: true } };

    const visits = await Visit.find(visitFilter)
      .setOptions(qOpts)
      .select("_id patientId vitals documents createdAt updatedAt")
      .lean();

    for (const v of visits) {
      const vIdStr = String(v._id);
      if (v.vitals && !seenVisitIds.has(vIdStr)) {
        const entry = parseLooseVitalEntry(v.vitals, {
          id: `visit-${vIdStr}`,
          visitId: v._id,
          patientId: v.patientId || patientExists._id,
          recordedAt: v.vitals.measuredAt || v.updatedAt || v.createdAt,
          source: "visit",
        });
        if (entry) {
          merged.push(entry);
          seenVisitIds.add(vIdStr);
        }
      }

      for (const doc of v.documents || []) {
        if (doc?.isDeleted || doc?.docKey !== "mau_kham_benh" || !doc.manualData) continue;
        const entry = parseLooseVitalEntry(doc.manualData, {
          id: `doc-${String(doc._id || vIdStr)}`,
          visitId: v._id,
          patientId: v.patientId || patientExists._id,
          recordedAt: doc.uploadedAt || v.createdAt,
          source: "document",
        });
        if (entry && !hasMatchingVitalSnapshot(merged, entry)) {
          merged.push(entry);
        }
      }
    }

    // Gộp thêm sinh hiệu từ Phiếu chăm sóc EMR (nếu có lượt đo chỉ lưu trong CareSheet hoặc đo từng phần)
    const emrPatientCodes = [...new Set([...scope.patientIdStrings, ...scope.medicalIds])];
    if (emrPatientCodes.length > 0) {
      const emrQuery = scope.isSelfPatient
        ? { patientId: { $in: emrPatientCodes } }
        : { patientId: { $in: emrPatientCodes }, ...(req.user?.hospitalId ? { hospitalId: req.user.hospitalId } : {}) };
      const emrRecords = await MedicalRecord.find(emrQuery).setOptions(qOpts).select("_id hospitalId").lean();
      if (emrRecords.length > 0) {
        const sheets = await CareSheet.find({ medicalRecordId: { $in: emrRecords.map((r) => r._id) } })
          .setOptions(qOpts)
          .select("_id pulse bloodPressure temperature respiratoryRate spo2 createdAt")
          .lean();
        for (const cs of sheets) {
          const entry = parseLooseVitalEntry(cs, {
            id: `caresheet-${String(cs._id)}`,
            patientId: patientExists._id,
            recordedAt: cs.createdAt,
            source: "care_sheet",
          });
          if (entry && !hasMatchingVitalSnapshot(merged, entry)) {
            merged.push(entry);
          }
        }
      }
    }

    merged.sort((a, b) => new Date(a.recorded_at) - new Date(b.recorded_at));
    return successResponse(res, merged, "Lấy lịch sử sinh hiệu thành công.");
  } catch (error) {
    console.error("Lỗi lấy lịch sử sinh hiệu:", error);
    return errorResponse(res, "Lỗi lấy lịch sử sinh hiệu.", inputErrorStatus(res, error));
  }
};

// Ghi nhận chỉ số sinh hiệu mới
export const addPatientVitals = async (req, res) => {
  try {
    let { patientId } = req.params;
    const { pulse, blood_pressure, spo2, weight, height, recorded_at, temperature } = req.body;

    if (!pulse || !blood_pressure || !spo2) {
      return errorResponse(res, "Thiếu thông tin mạch, huyết áp hoặc SpO2.", 400);
    }

    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (patientExists) patientId = String(patientExists._id); // nhận cả mã y tế (BN...) lẫn _id: truy vấn dữ liệu bằng _id thật
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    // Tự động tính chỉ số BMI nếu có cân nặng và chiều cao
    let bmi = null;
    if (weight && height) {
      bmi = Number((weight / Math.pow(height / 100, 2)).toFixed(2));
    }

    const newVital = new VitalSign({
      patient_id: patientId, visit_id: req.body?.visitId || null, hospitalId: req.user?.hospitalId || null,
      pulse,
      blood_pressure,
      spo2,
      weight,
      height,
      bmi,
      temperature: normalizeTemperature(temperature),
      recorded_at: recorded_at || new Date()
    });

    await newVital.save();
    return successResponse(res, newVital, "Ghi nhận sinh hiệu mới thành công.", 201);
  } catch (error) {
    console.error("Lỗi thêm sinh hiệu mới:", error);
    return errorResponse(res, "Lỗi thêm sinh hiệu mới.", inputErrorStatus(res, error));
  }
};

// Lấy danh sách phiếu xét nghiệm của bệnh nhân (sắp xếp giảm dần theo ngày tạo)
export const getPatientLabOrders = async (req, res) => {
  try {
    let { patientId } = req.params;
    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    const scope = await resolvePatientAccessScope(patientExists, req.user);
    const qOpts = scope.isSelfPatient ? { bypassPatientIsolation: true } : {};

    const orders = await LabOrder.find({ patient_id: { $in: scope.patientIds } })
      .setOptions(qOpts)
      .sort({ ordered_at: -1 })
      .lean();

    const visitFilter = scope.isSelfPatient
      ? { $or: [{ patientId: { $in: scope.patientIds } }, { userId: { $in: scope.patientIds } }], isDeleted: { $ne: true } }
      : { patientId: { $in: scope.patientIds }, isDeleted: { $ne: true } };

    const visits = await Visit.find(visitFilter)
      .setOptions(qOpts)
      .select("_id documents createdAt updatedAt")
      .lean();

    const merged = [...orders];
    for (const v of visits) {
      for (const doc of v.documents || []) {
        if (doc?.isDeleted || !["hoa_sinh", "xet_nghiem_mau"].includes(doc?.docKey)) continue;
        const rows = manualLabResultsFromDoc(doc.docKey, doc.manualData || {});
        if (rows.length === 0) continue;
        const docTime = doc.uploadedAt || v.createdAt || new Date();
        const cat = doc.docKey === "hoa_sinh" ? "HOA_SINH" : "HUYET_HOC";
        merged.push({
          _id: `doclab-${String(doc._id || v._id)}`,
          visitId: v._id,
          patient_id: patientExists._id,
          barcode: doc.manualData?.barcode || `MANUAL-${String(doc._id || v._id).slice(-6).toUpperCase()}`,
          patient_gender: patientExists?.profile?.gender || "",
          category: cat,
          status: "VERIFIED",
          ordered_at: docTime,
          resulted_at: docTime,
          verified_at: docTime,
          results: rows,
          source: "manual_doc",
        });
      }
    }

    merged.sort((a, b) => new Date(b.ordered_at || b.createdAt || 0) - new Date(a.ordered_at || a.createdAt || 0));
    const isPatientCaller = req.user?.role === "patient" || scope.isSelfPatient;
    const sanitized = isPatientCaller
      ? merged.map((o) => (
          ["VERIFIED", "COMPLETED"].includes(o?.status)
            ? o
            : {
                ...o,
                results: [],
                resulted_at: null,
                hasCriticalValue: false,
                criticalValues: [],
              }
        ))
      : merged;
    return successResponse(res, sanitized, "Lấy danh sách phiếu xét nghiệm thành công.");
  } catch (error) {
    console.error("Lỗi lấy danh sách phiếu xét nghiệm:", error);
    return errorResponse(res, "Lỗi lấy danh sách phiếu xét nghiệm.", inputErrorStatus(res, error));
  }
};

// Tạo phiếu chỉ định xét nghiệm mới
export const createPatientLabOrder = async (req, res) => {
  try {
    let { patientId } = req.params;
    const { category, barcode, patient_gender } = req.body;

    if (!category || !barcode) {
      return errorResponse(res, "Thiếu thông tin phân loại xét nghiệm hoặc mã vạch barcode.", 400);
    }

    // Xác thực bệnh nhân có tồn tại và thuộc cùng bệnh viện
    const patient = await checkPatientTenancy(patientId, req.user);
    if (patient) patientId = String(patient._id); // nhận cả mã y tế (BN...) lẫn _id: truy vấn dữ liệu bằng _id thật
    if (!patient) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    // Kiểm tra barcode trùng lặp
    const resolvedHospitalId = req.user?.hospitalId || patient?.hospitalId || null;
    const existingOrder = await LabOrder.findOne(resolvedHospitalId ? { barcode, hospitalId: resolvedHospitalId } : { barcode });
    if (existingOrder) {
      return errorResponse(res, "Mã vạch barcode đã được sử dụng cho một phiếu khác.", 400);
    }

    // Giới tính từ body, nếu không có thì từ hồ sơ bệnh nhân; chưa có thì để trống (không tự gán)
    const genderToUse = ["Nam", "Nữ"].includes(patient_gender) ? patient_gender : (["Nam", "Nữ"].includes(patient?.profile?.gender) ? patient.profile.gender : null);

    const newOrder = new LabOrder({
      patient_id: patientId,
      visitId: await resolveVisitId(req, patientId),
      patient_gender: genderToUse,
      hospitalId: resolvedHospitalId,
      barcode,
      category,
      status: "PENDING",
      results: []
    });

    await newOrder.save();
    return successResponse(res, newOrder, "Tạo chỉ định xét nghiệm mới thành công.", 201);
  } catch (error) {
    console.error("Lỗi tạo chỉ định xét nghiệm:", error);
    return errorResponse(res, "Lỗi tạo chỉ định xét nghiệm.", inputErrorStatus(res, error));
  }
};

// Lấy danh sách đơn thuốc của bệnh nhân
export const getPatientPrescriptions = async (req, res) => {
  try {
    let { patientId } = req.params;
    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    const scope = await resolvePatientAccessScope(patientExists, req.user);
    const items = await Prescription.find({ patient_id: { $in: scope.patientIds } })
      .setOptions(scope.isSelfPatient ? { bypassPatientIsolation: true } : {})
      .sort({ recorded_at: -1 });
    return successResponse(res, items, "Lấy danh sách đơn thuốc thành công.");
  } catch (error) {
    console.error("Lỗi lấy danh sách đơn thuốc:", error);
    return errorResponse(res, "Lỗi lấy danh sách đơn thuốc.", inputErrorStatus(res, error));
  }
};

// Thêm đơn thuốc mới
export const addPatientPrescription = async (req, res) => {
  try {
    let { patientId } = req.params;
    const { doctor_name, diagnosis, drugs, note, overrideCategory, overrideReason, requestAi, aiConsultation, visitId } = req.body;

    if (!diagnosis || !drugs || !Array.isArray(drugs) || drugs.length === 0) {
      return errorResponse(res, "Thiếu thông tin chẩn đoán hoặc danh sách thuốc.", 400);
    }
    const badDrug = drugs.find((d) => !d || !(Number.isFinite(Number(d.quantity)) && Number(d.quantity) > 0));
    if (badDrug) {
      return errorResponse(res, `Số lượng thuốc${badDrug?.name ? ` ${badDrug.name}` : ""} phải lớn hơn 0.`, 400);
    }

    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (patientExists) patientId = String(patientExists._id); // nhận cả mã y tế (BN...) lẫn _id: truy vấn dữ liệu bằng _id thật
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    // ── Kiểm tra an toàn dược lâm sàng tự động tại Backend (Enforce Safety Check) ──
    const safetyCheck = await assessPrescriptionSafety({
      patientId,
      hospitalId: req.user?.hospitalId || patientExists?.hospitalId || null,
      medications: drugs,
      diagnosis,
      requestAi: Boolean(requestAi)
    });

    // Nếu có cảnh báo mức CRITICAL hoặc HIGH mà bác sĩ không nhập lý do ghi đè hợp lệ (tối thiểu 15 ký tự, không lặp ký tự vô nghĩa)
    const hasSevereWarning = safetyCheck.warnings && safetyCheck.warnings.some(
      w => w.severity === "CRITICAL" || w.severity === "HIGH"
    );

    const cleanOverride = (overrideReason || "").trim();
    const isRepetitive = /(.)\1{4,}/.test(cleanOverride);
    const words = cleanOverride.split(/\s+/).filter(w => w.length > 1);
    const isMeaningful = cleanOverride.length >= 15 && !isRepetitive && words.length >= 3;

    if (hasSevereWarning && !isMeaningful) {
      return res.status(422).json({
        success: false,
        requiresOverride: true,
        message: "Đơn thuốc có tương tác hoặc chống chỉ định lâm sàng nghiêm trọng. Bác sĩ bắt buộc phải chọn nhóm lý do và cung cấp giải trình chuyên môn có ý nghĩa (tối thiểu 15 ký tự, từ 3 từ có nghĩa trở lên, không lặp ký tự vô nghĩa) trước khi ký duyệt.",
        safetyCheck: {
          safetyScore: safetyCheck.safetyScore,
          status: safetyCheck.status,
          evaluationCoverage: safetyCheck.evaluationCoverage,
          warnings: safetyCheck.warnings,
          aiConsultation: aiConsultation || safetyCheck.aiConsultation
        }
      });
    }

    // Kiểm tra thẩm quyền khai báo Cấp Cứu (ACUTE_EMERGENCY):
    // Chỉ Bác sĩ Khoa Cấp Cứu / Hồi Sức Tích Cực (ICU), Bác sĩ trực cấp cứu, hoặc Quản trị viên mới được kích hoạt
    if (overrideCategory === "ACUTE_EMERGENCY") {
      const userDept = (req.user?.department || req.user?.profile?.department || "").toUpperCase();
      const userSpecialty = (req.user?.specialty || req.user?.profile?.specialty || "").toUpperCase();
      const isEmergencyContext = 
        userDept.includes("CẤP CỨU") || userDept.includes("EMERGENCY") || userDept.includes("ICU") || userDept.includes("HỒI SỨC") ||
        userSpecialty.includes("EMERGENCY") || userSpecialty.includes("CẤP CỨU") ||
        ["admin", "system_admin", "department_head", "hospital_admin"].includes(req.user?.role) ||
        req.user?.isEmergencyDuty === true || req.user?.dutyRole === "emergency" || req.user?.profile?.isEmergencyDuty === true;

      if (!isEmergencyContext) {
        return res.status(403).json({
          success: false,
          message: "Thẩm quyền từ chối: Nhóm lý do 'ACUTE_EMERGENCY' chỉ áp dụng cho Bác sĩ thuộc Khoa Cấp Cứu / Hồi Sức Tích Cực (ICU) hoặc Bác sĩ trong ca trực cấp cứu được phân công. Vui lòng chọn nhóm lý do lâm sàng khác hoặc xin ý kiến Dược sĩ lâm sàng."
        });
      }
    }

    const hasCriticalWarning = safetyCheck.warnings && safetyCheck.warnings.some(w => w.severity === "CRITICAL");
    const isEmergencyBypass = overrideCategory === "ACUTE_EMERGENCY";
    const requirePharmacyDualSign = FEATURES.ENABLE_OUT_OF_SCOPE && hasCriticalWarning && !isEmergencyBypass;
    const newItem = new Prescription({
      patient_id: patientId, visitId: await resolveVisitId(req, patientId), hospitalId: req.user?.hospitalId || null,
      doctorId: req.user?.id || null,
      doctor_name: actorDisplayName(req.user),
      diagnosis,
      drugs,
      note: note || "",
      dispenseStatus: requirePharmacyDualSign ? "AWAITING_PHARMACY_VERIFICATION" : "PENDING_DISPENSE",
      clinicalSafety: {
        safetyScore: safetyCheck.safetyScore,
        status: safetyCheck.status,
        evaluationCoverage: safetyCheck.evaluationCoverage,
        warnings: safetyCheck.warnings,
        aiConsultation: aiConsultation || safetyCheck.aiConsultation,
        isOverridden: hasSevereWarning && isMeaningful,
        overrideCategory: overrideCategory || (hasSevereWarning ? "CLINICAL_DISCRETION" : ""),
        overrideReason: cleanOverride,
        overriddenBy: cleanOverride ? actorDisplayName(req.user) : "",
        overriddenAt: cleanOverride ? new Date() : null,
        requiresDualSign: requirePharmacyDualSign,
        dualSignStatus: requirePharmacyDualSign ? "PENDING_PHARMACY_VERIFICATION" : "NONE"
      }
    });

    await newItem.save();

    // Chuyển tiếp liền mạch Bác sĩ kê đơn → Hóa đơn chờ thanh toán (Thu ngân / Khoa Dược) ngay khi lưu đơn
    try {
      await ensurePrescriptionPendingInvoice(newItem);
    } catch (invSyncErr) {
      console.warn("⚠️ Không thể tự động đồng bộ hóa đơn tạm tính khi lưu đơn thuốc:", invSyncErr.message);
    }

    // Việc khấu trừ kho thuốc sẽ được thực hiện khi thanh toán hóa đơn thực tế (ở invoice.controller.js).
    // Khi mô-đun quầy Dược mở rộng đang tắt (ENABLE_OUT_OF_SCOPE=false), tự động sinh lịch nhắc uống thuốc ngay khi bác sĩ lưu đơn.
    try {
      if (!FEATURES.ENABLE_OUT_OF_SCOPE) {
        const hasReminders = await MedicineReminder.exists({
          prescriptionId: newItem._id,
          ...(newItem.hospitalId ? { hospitalId: newItem.hospitalId } : {}),
        });
        if (!hasReminders) {
          await generateRemindersForPrescription(newItem);
        }
      }
    } catch (remErr) {
      console.warn("⚠️ Không thể tự động tạo lịch nhắc uống thuốc khi lưu đơn:", remErr.message);
    }

    return successResponse(res, newItem, "Thêm đơn thuốc mới thành công.", 201);
  } catch (error) {
    console.error("Lỗi thêm đơn thuốc:", error);
    return errorResponse(res, "Lỗi thêm đơn thuốc.", inputErrorStatus(res, error));
  }
};

// Lấy danh sách giấy ra viện của bệnh nhân
export const getPatientDischargePapers = async (req, res) => {
  try {
    let { patientId } = req.params;
    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    const scope = await resolvePatientAccessScope(patientExists, req.user);
    const items = await DischargePaper.find({ patient_id: { $in: scope.patientIds } })
      .setOptions(scope.isSelfPatient ? { bypassPatientIsolation: true } : {})
      .sort({ recorded_at: -1 });
    return successResponse(res, items, "Lấy danh sách giấy ra viện thành công.");
  } catch (error) {
    console.error("Lỗi lấy danh sách giấy ra viện:", error);
    return errorResponse(res, "Lỗi lấy danh sách giấy ra viện.", inputErrorStatus(res, error));
  }
};

// Thêm giấy ra viện mới
export const addPatientDischargePaper = async (req, res) => {
  try {
    let { patientId } = req.params;
    const { doctor_name, dischargeNo, hospitalNo, dateIn, dateOut, diagnosis, treatment, note } = req.body;
    // Cùng điều kiện màn hình đang bắt buộc: chẩn đoán và phương pháp điều trị
    if (typeof diagnosis !== "string" || !diagnosis.trim() || typeof treatment !== "string" || !treatment.trim()) {
      return errorResponse(res, "Vui lòng nhập Chẩn đoán và Phương pháp điều trị.", 400);
    }

    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (patientExists) patientId = String(patientExists._id); // nhận cả mã y tế (BN...) lẫn _id: truy vấn dữ liệu bằng _id thật
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    const newItem = new DischargePaper({
      patient_id: patientId, visitId: req.body?.visitId || null, hospitalId: req.user?.hospitalId || null,
      doctor_name: actorDisplayName(req.user),
      dischargeNo: dischargeNo || "",
      hospitalNo: hospitalNo || "",
      dateIn: dateIn ? new Date(dateIn) : null,
      dateOut: dateOut ? new Date(dateOut) : null,
      diagnosis: diagnosis || "",
      treatment: treatment || "",
      note: note || ""
    });

    await newItem.save();
    return successResponse(res, newItem, "Thêm giấy ra viện thành công.", 201);
  } catch (error) {
    console.error("Lỗi thêm giấy ra viện:", error);
    return errorResponse(res, "Lỗi thêm giấy ra viện.", inputErrorStatus(res, error));
  }
};

// Lấy danh sách phiếu chuyển tuyến của bệnh nhân
export const getPatientTransferForms = async (req, res) => {
  try {
    let { patientId } = req.params;
    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    const scope = await resolvePatientAccessScope(patientExists, req.user);
    const items = await TransferForm.find({ patient_id: { $in: scope.patientIds } })
      .setOptions(scope.isSelfPatient ? { bypassPatientIsolation: true } : {})
      .sort({ recorded_at: -1 });
    return successResponse(res, items, "Lấy danh sách phiếu chuyển tuyến thành công.");
  } catch (error) {
    console.error("Lỗi lấy danh sách phiếu chuyển tuyến:", error);
    return errorResponse(res, "Lỗi lấy danh sách phiếu chuyển tuyến.", inputErrorStatus(res, error));
  }
};

// Thêm phiếu chuyển tuyến mới
const TRANSFER_FORM_CONTENT_FIELDS = ["transferNo", "hospitalNo", "transferTo", "dateIn", "dateOut", "clinicalSummary", "labSummary", "diagnosis", "treatment", "drugsUsed", "patientStatus", "reason", "reasonDetail", "treatmentDirection", "transferTime", "isOneYearValid", "transportation", "escort"];
export const addPatientTransferForm = async (req, res) => {
  try {
    let { patientId } = req.params;
    const fields = req.body;
    // Cùng điều kiện màn hình đang bắt buộc: nơi chuyển đến và chẩn đoán
    if (typeof fields?.transferTo !== "string" || !fields.transferTo.trim() || typeof fields?.diagnosis !== "string" || !fields.diagnosis.trim()) {
      return errorResponse(res, "Vui lòng nhập nơi chuyển tuyến đến và chẩn đoán bệnh.", 400);
    }

    const patientExists = await checkPatientTenancy(patientId, req.user);
    if (patientExists) patientId = String(patientExists._id); // nhận cả mã y tế (BN...) lẫn _id: truy vấn dữ liệu bằng _id thật
    if (!patientExists) {
      return errorResponse(res, "Không tìm thấy bệnh nhân hoặc không có quyền truy cập.", 403);
    }

    // Chỉ nhận trường nội dung của giấy chuyển tuyến. Bệnh nhân, viện, viện nhận, trạng thái, người duyệt do máy chủ
    // đặt: trước đây `...req.body` ghi đè được các trường này (phiếu "còn hiệu lực" mở quyền xem hồ sơ xuyên viện).
    const content = Object.fromEntries(TRANSFER_FORM_CONTENT_FIELDS.filter((k) => fields[k] !== undefined).map((k) => [k, fields[k]]));
    let visitId = null;
    if (fields.visitId) {
      const visit = mongoose.Types.ObjectId.isValid(String(fields.visitId))
        ? await Visit.findOne({ _id: fields.visitId, patientId }).select("_id").lean()
        : null;
      if (!visit) return errorResponse(res, "Lượt khám không thuộc bệnh nhân này.", 400);
      visitId = visit._id;
    }
    const { getPrimaryHospitalId } = await import("../modules/hospital/hospitalConfig.service.js");
    const newItem = new TransferForm({
      ...content,
      patient_id: patientId,
      visitId,
      hospitalId: req.user?.hospitalId || (await getPrimaryHospitalId()) || null,
      doctor_name: actorDisplayName(req.user),
    });

    await newItem.save();
    return successResponse(res, newItem, "Thêm phiếu chuyển tuyến thành công.", 201);
  } catch (error) {
    console.error("Lỗi thêm phiếu chuyển tuyến:", error);
    return errorResponse(res, "Lỗi thêm phiếu chuyển tuyến.", inputErrorStatus(res, error));
  }
};
