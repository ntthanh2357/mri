import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";

const HOSPITAL_STAFF_ROLES = [
  "hospital_admin",
  "department_head",
  "doctor",
  "radiologist",
  "nurse",
  "technician",
  "lab_technician",
  "pharmacist",
  "receptionist",
];

/**
 * Kiểm tra quyền truy cập hồ sơ bệnh nhân trong mô hình 1 Bệnh viện (Single-Hospital).
 * - Chặn tuyệt đối tài khoản CNTT (system_admin / admin) truy cập hồ sơ lâm sàng (Separation of Duties).
 * - Chặn tuyệt đối IDOR/BOLA giữa các bệnh nhân: bệnh nhân chỉ được truy xuất đúng hồ sơ của chính mình.
 * - Nhân viên y tế tại bệnh viện được truy cập bệnh nhân đã đăng ký hồ sơ tại viện hoặc đã có lượt khám (Visit).
 */
export const checkPatientTenancy = async (patientId, userOrHospitalId, roleArg, userIdArg) => {
  if (!patientId) return null;

  let userRole = roleArg;
  let userId = userIdArg;

  if (userOrHospitalId && typeof userOrHospitalId === "object") {
    userRole = userOrHospitalId.role;
    userId = userOrHospitalId.id || userOrHospitalId._id || userOrHospitalId.userId;
  }

  let patient = null;
  if (mongoose.Types.ObjectId.isValid(patientId)) {
    patient = await User.findById(patientId);
  }
  if (!patient) {
    patient = await User.findOne({ "profile.medicalId": patientId });
  }
  if (!patient || patient.role !== "patient") return null;

  // 1. Tài khoản Quản trị Hệ thống (CNTT) tuyệt đối không truy cập hồ sơ lâm sàng bệnh nhân
  if (userRole === "admin" || userRole === "system_admin") {
    return null;
  }

  // 2. Chính bệnh nhân tự truy xuất hồ sơ của mình
  if (userId && patient._id.toString() === userId.toString()) {
    return patient;
  }

  // 2.1. Chặn tuyệt đối IDOR giữa các bệnh nhân
  if (userRole === "patient") {
    return null;
  }

  // 3. Chỉ nhân viên y tế hợp lệ mới được truy cập hồ sơ bệnh nhân (fail-closed nếu thiếu role)
  if (!userRole || !HOSPITAL_STAFF_ROLES.includes(userRole)) {
    return null;
  }

  // 4. Bệnh nhân đã có hồ sơ tại bệnh viện
  if (patient.hospitalId) {
    return patient;
  }

  // 5. Bệnh nhân tự đăng ký qua cổng bệnh nhân (hospitalId == null):
  // chỉ cho phép nhân viên truy cập khi bệnh nhân đã có ít nhất 1 lượt khám (Visit) tại viện
  const activeVisit = await Visit.findOne({ patientId: patient._id }).lean();
  if (activeVisit) {
    return patient;
  }

  return null;
};

export default checkPatientTenancy;
