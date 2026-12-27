// Vai trò quản trị hệ thống (CNTT); giữ "admin" làm bí danh tương thích ngược với tài khoản cũ trong DB.
export const SYSTEM_ADMIN_ROLES = ["system_admin", "admin"];

export const requireSystemAdmin = (req, res, next) => {
  if (!req.user || !SYSTEM_ADMIN_ROLES.includes(req.user.role)) {
    res.status(403).json({ message: "Yêu cầu quyền Quản trị viên Hệ thống (CNTT)." });
    return;
  }
  next();
};

// Phân tách trách nhiệm (Separation of Duties): system_admin/admin (CNTT) KHÔNG có quyền quản trị vận hành/tài chính bệnh viện.
export const requireHospitalAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== "hospital_admin") {
    res.status(403).json({ message: "Yêu cầu quyền Quản trị viên Bệnh viện (Ban Giám đốc)." });
    return;
  }
  next();
};

// Alias tương thích ngược cho các module cũ gọi requireAdmin (trỏ về Quản trị Hệ thống CNTT)
export const requireAdmin = requireSystemAdmin;
