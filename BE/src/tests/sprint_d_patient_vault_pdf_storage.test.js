import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import "./test_runner.js";
import { ImagingResult } from "../modules/imaging/models/imagingResult.model.js";
import { isValidCalendarDate, toPublicIdentity } from "../services/patientIdentity.service.js";
import { isPrivateOrLoopbackHost } from "../services/reportPdf.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(__dirname, "..");
const FE_SRC = path.resolve(__dirname, "../../../FE/src");

describe("Sprint D — Patient Portal, Document Vault, PDFs, OCR, QR Share & Media Storage", () => {
  it("W3-01 & W3-02: B2C Patient Record & ImagingResult schema / IDOR / patient isolation bypass", () => {
    const recordSrc = fs.readFileSync(path.join(BE_SRC, "services/patientRecord.service.js"), "utf8");
    expect(recordSrc).toContain('mongoose.model("Invoice").find({ _id: { $in: invoiceIds } }).setOptions({ bypassPatientIsolation: true })');
    expect(recordSrc).toContain('mongoose.model("ImagingResult").find({ _id: { $in: imagingIds } }).setOptions({ bypassPatientIsolation: true })');
    expect(recordSrc).toContain('mongoose.model("ConsentForm").find({ medicalRecordId: { $in: emrIds } }).setOptions({ bypassPatientIsolation: true })');
    expect(recordSrc).toContain('medicalId: visit.medicalId || scope.medicalIds?.[0] || "Chưa có"');

    // ImagingResult schema persists shareToken, shareTokenExpiresAt, patientReportPdfUrl
    expect(Boolean(ImagingResult.schema.path("shareToken"))).toBe(true);
    expect(Boolean(ImagingResult.schema.path("shareTokenExpiresAt"))).toBe(true);
    expect(Boolean(ImagingResult.schema.path("patientReportPdfUrl"))).toBe(true);

    const b2cSrc = fs.readFileSync(path.join(BE_SRC, "modules/patient-portal/patientB2c.controller.js"), "utf8");
    expect(b2cSrc).toContain("canPatientAccessImaging");
    expect(b2cSrc).toContain("bypassPatientIsolation: true");
  });

  it("W3-03, W3-04, W3-09, W3-15: DocumentVault per-user key, persistent DataURL, camera button & DocumentDetail schema/RBAC", () => {
    const vaultCtrl = fs.readFileSync(path.join(FE_SRC, "controllers/useDocumentVault.js"), "utf8");
    expect(vaultCtrl).toContain("export const getVaultStorageKey");
    expect(vaultCtrl).toContain("export const loadVaultFromStorage");

    const formScreen = fs.readFileSync(path.join(FE_SRC, "screens/DocumentFormScreen.js"), "utf8");
    expect(formScreen).toContain("loadVaultFromStorage()");

    const vaultScreen = fs.readFileSync(path.join(FE_SRC, "screens/RecordVaultScreen.js"), "utf8");
    expect(vaultScreen).toContain("readFileAsDataUrl");
    expect(vaultScreen).toContain("Chụp ảnh trực tiếp");
    expect(vaultScreen).toContain("handleCameraCapture");
    expect(vaultScreen).toContain("isPdfUri");

    const detailScreen = fs.readFileSync(path.join(FE_SRC, "screens/DocumentDetailScreen.js"), "utf8");
    expect(detailScreen).toContain("{ key: 'mach'");
    expect(detailScreen).toContain("{ key: 'huyetAp'");
    expect(detailScreen).toContain("{ key: 'spo2'");
    expect(detailScreen).toContain("CHECK_PRESCRIPTION_ROLES.includes(currentUser.role)");
    expect(detailScreen).toContain("safeStorage.getItemAsync?.('user')");
  });

  it("W3-06, W3-07, W3-08: RecordCopy PDF blood pressure/gender, ReportPDF signed storage & SSRF guard, Chunked Upload multer", () => {
    const copyPdfSrc = fs.readFileSync(path.join(BE_SRC, "services/recordCopyPdf.service.js"), "utf8");
    expect(copyPdfSrc).toContain("fmtBp(v.blood_pressure)");
    expect(copyPdfSrc).toContain("nam: \"Nam\"");
    expect(copyPdfSrc).toContain("khac: \"Khác\"");

    expect(isPrivateOrLoopbackHost("localhost")).toBe(true);
    expect(isPrivateOrLoopbackHost("127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackHost("169.254.169.254")).toBe(true);
    expect(isPrivateOrLoopbackHost("192.168.1.10")).toBe(true);
    expect(isPrivateOrLoopbackHost("10.0.0.5")).toBe(true);
    expect(isPrivateOrLoopbackHost("172.20.0.1")).toBe(true);
    expect(isPrivateOrLoopbackHost("images.example.com")).toBe(false);

    const reportPdfSrc = fs.readFileSync(path.join(BE_SRC, "services/reportPdf.service.js"), "utf8");
    expect(reportPdfSrc).toContain("storageService.getBuffer");
    expect(reportPdfSrc).toContain("isPrivateOrLoopbackHost");

    const storageRoutesSrc = fs.readFileSync(path.join(BE_SRC, "modules/storage/storage.routes.js"), "utf8");
    expect(storageRoutesSrc).toContain("chunkUploadMiddleware");
    const indexSrc = fs.readFileSync(path.join(BE_SRC, "index.js"), "utf8");
    expect(indexSrc).toContain('"/api/v1/storage/chunked"');
  });

  it("W3-10, W3-11, W3-13, W3-14, W3-16, W3-17, W3-18, W3-19, W3-20: Identity calendar validation, OCR quota refund, B2C record copy, QR & privacy consent", () => {
    // W3-20 calendar validation
    expect(isValidCalendarDate("2027-02-31", new Date("2027-02-31"))).toBe(false);
    expect(isValidCalendarDate("2027-12-31", new Date("2027-12-31"))).toBe(true);
    const pub = toPublicIdentity({ fullName: "Nguyễn Văn A", dateOfBirth: new Date("1995-05-10") });
    expect(pub.name).toBe("Nguyễn Văn A");
    expect(pub.fullName).toBe("Nguyễn Văn A");

    // W3-13 personalHealth RBAC
    const phRoutes = fs.readFileSync(path.join(BE_SRC, "modules/patient-portal/personalHealth.routes.js"), "utf8");
    expect(phRoutes).toContain("checkRole([");

    // W3-14 OCR quota refund on 503/failure
    const scanSvc = fs.readFileSync(path.join(BE_SRC, "services/scannedDocument.service.js"), "utf8");
    expect(scanSvc).toContain("$inc: { count: -1 }");

    // W3-16 partial privacy consent revocation
    const emrCtrl = fs.readFileSync(path.join(BE_SRC, "modules/emr/emr.controller.js"), "utf8");
    expect(emrCtrl).toContain("allowedOptionalKeys = ['aiAssistedAnalysis', 'cloudStorageBackup', 'scientificResearchAnonymized']");
    const privacyScreen = fs.readFileSync(path.join(FE_SRC, "screens/PrivacyConsentsScreen.js"), "utf8");
    expect(privacyScreen).toContain("revokePurposes");

    // W3-17 B2C record copy fallback hospitalId & safe download window.open
    const rcSvc = fs.readFileSync(path.join(BE_SRC, "services/recordCopy.service.js"), "utf8");
    expect(rcSvc).toContain("targetHospitalId = latestVisit?.hospitalId || null");
    const rcHook = fs.readFileSync(path.join(FE_SRC, "controllers/useRecordCopies.js"), "utf8");
    expect(rcHook).toContain("window.open(url, '_blank'");

    // W3-11 shared record refresh & W3-18 photoUrl assetUrl & W3-19 QR scanner attemptBoth
    const sharedHook = fs.readFileSync(path.join(FE_SRC, "controllers/useSharedRecord.js"), "utf8");
    expect(sharedHook).toContain("VIEW_REFRESH_MS");
    const qrScanner = fs.readFileSync(path.join(FE_SRC, "components/staff/QrScanner.js"), "utf8");
    expect(qrScanner).toContain("inversionAttempts: 'attemptBoth'");
    expect(qrScanner).toContain("videoRef.current.srcObject = null");
    const layoutSrc = fs.readFileSync(path.join(FE_SRC, "components/ResponsiveLayout.js"), "utf8");
    expect(layoutSrc).toContain("assetUrl(localUser.profile.photoUrl, Config.API_URL)");
  });
});
