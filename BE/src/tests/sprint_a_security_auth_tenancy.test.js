// Hồi quy Sprint A: bảo mật, phiên đăng nhập, phân quyền, cách ly đa viện (kiểm tra mã nguồn + route).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import emrRoutes from "../modules/emr/emr.routes.js";
import reportRoutes from "../routes/report.routes.js";
import invoiceRoutes from "../modules/billing/invoice.routes.js";
import mriRoomRoutes from "../modules/hospital/mriRoom.routes.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

const routeAllows = (router, method, p, role) => {
  const handlers = [];
  let found = false;
  for (const layer of router.stack) {
    if (!layer.route) handlers.push(layer.handle);
    else if (layer.route.path === p && layer.route.methods[method]) {
      handlers.push(...layer.route.stack.map((s) => s.handle));
      found = true;
      break;
    }
  }
  if (!found) return null;
  let blocked = false;
  const res = { status() { blocked = true; return this; }, json() { return this; } };
  for (const h of handlers) {
    if (!/allowedRoles|platform|denyPlatform/i.test(h.toString())) continue;
    h({ user: { role } }, res, () => {});
    if (blocked) return false;
  }
  return true;
};

describe("Sprint A: auth / tenancy / phân quyền", () => {
  test("AUTH-01: verify2FA kiểm tra phiên thử thách, roleType, bệnh viện và đếm lần thử nguyên tử", () => {
    const src = read("modules/auth/auth.controller.js");
    const v = src.slice(src.indexOf("export const verify2FA"), src.indexOf("export const resend2FA"));
    for (const s of ["roleType", "isDeleted", "otp2FAExpires", "$not: { $gte: 5 }", "isActive"]) expect(v.includes(s)).toBe(true);
    const r = src.slice(src.indexOf("export const resend2FA"), src.indexOf("export const getMe"));
    expect(r.includes("otp2FAExpires")).toBe(true);
    expect(r.includes("isDeleted")).toBe(true);
  });

  test("AUTH-05, AUTH-16: không còn setUserAuth rút gọn; refresh kiểm tra bệnh viện; clearCookie đủ thuộc tính", () => {
    const src = read("modules/auth/auth.controller.js");
    expect(src.includes("authCache.setUserAuth")).toBe(false);
    const rf = src.slice(src.indexOf("export const refresh"), src.indexOf("export const refresh") + 2500);
    expect(rf.includes("isActive")).toBe(true);
    expect(src.includes('res.clearCookie("refreshToken", { path: "/auth" })')).toBe(false);
  });

  test("AUTH-13: middleware chặn khi bệnh viện đang bảo trì (isActive=false); cập nhật hồ sơ/khóa người dùng xóa cache", () => {
    expect(read("middlewares/auth.middleware.js").includes("Hệ thống bệnh viện đang tạm ngừng bảo trì")).toBe(true);
    const hospCtrl = read("modules/hospital/hospital.controller.js");
    const sysOps = read("modules/hospital/systemOps.controller.js");
    expect(hospCtrl.includes("authCache.invalidateHospital")).toBe(true);
    expect(hospCtrl.includes("invalidatePrimaryHospitalCache")).toBe(true);
    expect(sysOps.includes("authCache.invalidateUser")).toBe(true);
  });

  test("AUTH-14: báo cáo và xuất doanh thu chặn tài khoản nền tảng", () => {
    for (const role of ["admin", "system_admin"]) {
      expect(routeAllows(reportRoutes, "get", "/revenue", role)).toBe(false);
      expect(routeAllows(mriRoomRoutes, "get", "/schedule/weekly", role)).toBe(false);
      expect(routeAllows(mriRoomRoutes, "post", "/schedule/auto", role)).toBe(false);
      expect(routeAllows(mriRoomRoutes, "put", "/slots/:slotId/release", role)).toBe(false);
      expect(routeAllows(mriRoomRoutes, "get", "/visit/:visitId/slots", role)).toBe(false);
    }
    expect(routeAllows(mriRoomRoutes, "post", "/", "system_admin")).toBe(true);
    expect(routeAllows(mriRoomRoutes, "post", "/", "hospital_admin")).toBe(true);
  });

  test("AUTH-15: hospital_admin không ghi/ký bệnh án, không Break-Glass", () => {
    const hasRole = (r) => !!emrRoutes.stack.find((l) => l.route && l.route.path === "/records/:id/sign");
    expect(hasRole()).toBe(true);
    expect(routeAllows(emrRoutes, "put", "/records/:id/sign", "hospital_admin")).toBe(false);
    expect(routeAllows(emrRoutes, "post", "/records/:id/addendum", "hospital_admin")).toBe(false);
    expect(routeAllows(emrRoutes, "put", "/records/:id/sign", "doctor")).toBe(true);
    const ctl = read("modules/emr/emr.controller.js");
    expect(ctl.includes('["doctor", "department_head", "hospital_admin"].includes(user.role) && breakGlassReason')).toBe(false);
    expect(ctl.includes("signerNationalIdMasked")).toBe(true);
  });

  test("BILL-08: PayOS và stuck-processing có phân quyền", () => {
    expect(routeAllows(invoiceRoutes, "post", "/:visitId/payos", "cleaner")).toBe(false);
    expect(routeAllows(invoiceRoutes, "post", "/:visitId/payos", "system_admin")).toBe(false);
    expect(routeAllows(invoiceRoutes, "post", "/:visitId/payos", "patient")).toBe(true);
    expect(routeAllows(invoiceRoutes, "get", "/stuck-processing", "admin")).toBe(false);
  });

  test("AUTH-03, W5-04: DICOM bypassTenancy cho bệnh nhân; hủy ca trực kiểm tra viện", () => {
    const d = read("modules/imaging/dicom.controller.js");
    expect((d.match(/setOptions\(imagingQuery \|\| \{\}\)/g) || []).length >= 2).toBe(true);
    expect(read("controllers/schedule.controller.js").includes("Bạn không thể hủy lịch trực thuộc bệnh viện khác")).toBe(true);
  });
});

