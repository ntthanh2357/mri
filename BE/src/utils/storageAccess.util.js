const HOSPITAL_STAFF_ROLES = new Set([
  "hospital_admin",
  "department_head",
  "doctor",
  "radiologist",
  "nurse",
  "technician",
  "lab_technician",
  "pharmacist",
  "receptionist",
]);

/**
 * Quyết định quyền đọc tệp y tế trong /api/v1/storage/files/:fileId (Single-Hospital).
 *
 * Nguyên tắc:
 *  - Bệnh nhân: CHỈ tệp có patientId là chính mình (Anti-IDOR).
 *  - Quản trị Hệ thống (CNTT — system_admin / admin): từ chối tuyệt đối (Separation of Duties).
 *  - Nhân viên y tế thuộc bệnh viện: được đọc tệp lâm sàng của bệnh viện (kể cả khi hospitalId tùy chọn/null);
 *    nếu cả user và owner đều có hospitalId cụ thể thì vẫn đối chiếu khớp.
 */
export const canAccessStoredFile = (file, user, ownerHospitalIds = []) => {
  if (!file || !user?.id || !user?.role) return false;

  if (user.role === "patient") {
    return Boolean(file.patientId) && file.patientId.toString() === user.id.toString();
  }

  // Tài khoản Quản trị Hệ thống (CNTT) không truy cập dữ liệu & tệp y tế lâm sàng (Separation of Duties)
  if (user.role === "admin" || user.role === "system_admin") return false;

  if (!HOSPITAL_STAFF_ROLES.has(user.role)) return false;

  const validOwnerHospitals = (ownerHospitalIds || []).filter(Boolean).map(String);
  if (user.hospitalId && validOwnerHospitals.length > 0) {
    return validOwnerHospitals.includes(user.hospitalId.toString());
  }

  // Mô hình 1 bệnh viện: cho phép nhân viên y tế hợp lệ truy cập khi tệp có chủ sở hữu y tế
  return Boolean(file.patientId || file.uploadedBy || file.visitId);
};

export default canAccessStoredFile;
