import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import "./test_runner.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(__dirname, "..");
const FE_SRC = path.resolve(__dirname, "../../../FE/src");

describe("Sprint E — Operations, Scheduling, Reports, Pharmacy, LIS, Tasks & Native Crashes", () => {
  it("W5-05, W5-07, W5-21, W5-26: Schedule swap VN timezone normalization, collision & null-hospitalId guards, cross-platform StaffSchedulingScreen", () => {
    const schedCtrl = fs.readFileSync(path.join(BE_SRC, "controllers/schedule.controller.js"), "utf8");
    expect(schedCtrl).toContain("getDayRangeVN(targetDate)");
    expect(schedCtrl).toContain("date: { $gte: targetStart, $lte: targetEnd }");
    expect(schedCtrl).toContain("s === \"morning\" || s === \"sáng\"");
    expect(schedCtrl).toContain("!req.user.hospitalId || !swapRequest.hospitalId");

    const schedScreen = fs.readFileSync(path.join(FE_SRC, "screens/StaffSchedulingScreen.js"), "utf8");
    expect(schedScreen).toContain("const end1 = e1 <= s1 ? e1 + 1440 : e1;");
    expect(schedScreen).toContain("['hospital_admin', 'department_head', 'admin', 'system_admin']");
    expect(schedScreen).toContain("Platform.OS === 'web'");
  });

  it("W5-10, W5-23, W5-30: AI Performance class_name, Clinical Analytics structuredReport & SLA wait time", () => {
    const reportCtrl = fs.readFileSync(path.join(BE_SRC, "controllers/report.controller.js"), "utf8");
    expect(reportCtrl).toContain('"$aiReport.class_name"');
    expect(reportCtrl).toContain('"$aiReport.predicted_class"');
    expect(reportCtrl).toContain('"$aiReport.tumorType"');
    expect(reportCtrl).toContain('"$structuredReport.midlineShiftMm"');
    expect(reportCtrl).toContain('"$aiReport.midlineShiftMm"');
    expect(reportCtrl).toContain('"$structuredReport.lobe"');
    expect(reportCtrl).toContain('"$aiReport.anatomicalLocation"');
    expect(reportCtrl).toContain('"$aiReport.brainRegion"');
    expect(reportCtrl).toContain("const stageReadyMs = prevCompletedMs ?? new Date(t.createdAt).getTime();");
    expect(reportCtrl).toContain("(targetMs - stageReadyMs) / 60000");
  });

  it("W5-11, W5-12, W5-20, W5-27, W5-28: Transfer capacity bypassTenancy, live Assignment caseload, Kanban role mapping & Support note clear", () => {
    const transferCtrl = fs.readFileSync(path.join(BE_SRC, "controllers/transfer.controller.js"), "utf8");
    expect(transferCtrl).toContain("checkPatientTenancy(patient_id, req.user)");
    expect(transferCtrl).toContain("targetHospitalId: null");

    const assignCtrl = fs.readFileSync(path.join(BE_SRC, "controllers/assignment.controller.js"), "utf8");
    expect(assignCtrl).toContain('status: { $in: ["pending", "acknowledged", "in_progress"] }');
    expect(assignCtrl).toContain("getLiveCaseload");
    expect(assignCtrl).toContain("const safePage = Math.max(1, parseInt(page, 10) || 1);");

    const taskCtrl = fs.readFileSync(path.join(BE_SRC, "controllers/task.controller.js"), "utf8");
    expect(taskCtrl).toContain('["radiologist", "doctor"]');
    expect(taskCtrl).toContain('["lab_technician", "technician"]');
    expect(taskCtrl).toContain("await notifyNextRole(task, task.hospitalId)");

    const supportCtrl = fs.readFileSync(path.join(BE_SRC, "controllers/support.controller.js"), "utf8");
    expect(supportCtrl).toContain("if (note !== undefined) updateData.note = String(note);");
  });

  it("W5-13..19, W5-22, W5-25, W5-29: Pharmacy safety scoping, PrescriptionTab RBAC/categories, LIS status/critical banner & Audit integrity", () => {
    const drugSafety = fs.readFileSync(path.join(BE_SRC, "modules/pharmacy/services/drugSafety.service.js"), "utf8");
    expect(drugSafety).toContain("const medId = patient?.profile?.medicalId || patient?.medicalId;");
    expect(drugSafety).toContain("const effectiveHospitalId = hospitalId || patient?.hospitalId || null;");
    expect(drugSafety).toContain("hospitalId: effectiveHospitalId,");
    expect(drugSafety).toContain("if (aiRes.success && typeof aiConsultation.safety_score === \"number\")");

    const rxTab = fs.readFileSync(path.join(FE_SRC, "components/patientDetail/PrescriptionTab.jsx"), "utf8");
    expect(rxTab).toContain("can(currentUser?.role, 'prescriptionCreate')");
    expect(rxTab).toContain("ACUTE_EMERGENCY");
    expect(rxTab).toContain("TOLERATED_PREVIOUSLY");
    expect(rxTab).toContain("ALTERNATIVE_UNAVAILABLE");
    expect(rxTab).toContain("orDash(patient?.profile?.medicalId)");

    const drugMgmt = fs.readFileSync(path.join(FE_SRC, "screens/DrugManagementScreen.js"), "utf8");
    expect(drugMgmt).toContain("const canManageCatalog = isHospitalAdmin;");
    expect(drugMgmt).toContain("stockAction === 'set' ? qtyNum < 0 : qtyNum <= 0");

    const labTab = fs.readFileSync(path.join(FE_SRC, "components/patientDetail/LabOrdersTab.jsx"), "utf8");
    expect(labTab).toContain("hasCriticalValue");
    expect(labTab).toContain("Chờ bác sĩ duyệt kết quả");

    const auditScreen = fs.readFileSync(path.join(FE_SRC, "screens/ClinicalAuditScreen.js"), "utf8");
    expect(auditScreen).toContain("/admin/compliance/audit-integrity");
  });

  it("AUTH-06, AUTH-09, AUTH-17, AUTH-18, AUTH-19, AUTH-21: License upload path, onboarding active preserve, StaffManagement RN picker & AdminUsersView", () => {
    const hospCtrl = fs.readFileSync(path.join(BE_SRC, "modules/hospital/hospital.controller.js"), "utf8");
    expect(hospCtrl).toContain('import("../../config/googleDrive.js")');
    expect(hospCtrl).toContain('"../../../uploads/licenses"');
    expect(hospCtrl).toContain('status: "active"');
    expect(hospCtrl).toContain("!/^[a-f0-9]{64}$/i.test(s.phone)");

    const bedCtrl = fs.readFileSync(path.join(BE_SRC, "modules/hospital/hospitalBed.controller.js"), "utf8");
    expect(bedCtrl).toContain('["admin", "hospital_admin", "department_head"]');

    const staffMgmt = fs.readFileSync(path.join(FE_SRC, "screens/StaffManagementScreen.js"), "utf8");
    expect(staffMgmt).toContain("Platform.OS === 'web'");
    expect(staffMgmt).toContain("passwordPolicyError(newUserPassword)");

    const adminUsers = fs.readFileSync(path.join(FE_SRC, "components/AdminUsersView.jsx"), "utf8");
    expect(adminUsers).toContain("setShowCreateModal(true)");
    expect(adminUsers).toContain("cleanPhoneField");
  });
});

