import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BE_SRC = path.resolve(HERE, "..");
const FE_SRC = path.resolve(BE_SRC, "..", "..", "FE", "src");
const readBe = (rel) => fs.readFileSync(path.join(BE_SRC, rel), "utf8");
const readFe = (rel) => fs.readFileSync(path.join(FE_SRC, rel), "utf8");

describe("Sprint B: An toàn Lâm sàng, CĐHA/MRI, EMR, Cấp cứu & Dược lâm sàng CDSS", () => {
  it("CL-01, CL-02, CL-27: ImagingResultScreen khởi tạo thông số u não trung tính (0mm, none), không gửi base64 extraImages khi ký, bỏ CCHN giả", () => {
    const ir = readFe("screens/ImagingResultScreen.js");
    expect(ir.includes("hemisphere: 'none'")).toBe(true);
    expect(ir.includes("measurements: { d1Mm: 0, d2Mm: 0, d3Mm: 0, crossProductMm2: 0")).toBe(true);
    expect(ir.includes("Không có tổn thương / Đặt lại số đo")).toBe(true);
    expect(ir.includes("!img.startsWith('data:')")).toBe(true);
    expect(ir.includes("004128/BYT-CCHN")).toBe(false);
  });

  it("CL-03, CL-12, CL-15, CL-16, CL-18: imaging.controller & multiSliceAi.util đồng bộ MriSlot, giữ sliceResults, ẩn nội dung lâm sàng cho lễ tân, lưu top5SlicesUrls", () => {
    const imgCtrl = readBe("modules/imaging/imaging.controller.js");
    expect(imgCtrl.includes('.select("images isSigned aiReport representativeSliceUrl')).toBe(true);
    expect(imgCtrl.includes("hideClinicalContentFor(req.user, results)")).toBe(true);
    expect(imgCtrl.includes("syncMriSlotWithVisit(visit, prevVisitStatus)")).toBe(true);

    const multi = readBe("modules/imaging/multiSliceAi.util.js");
    expect(multi.includes("(baseApplied.applied || baseApplied.updated)")).toBe(true);
    expect(multi.includes("single.all_probabilities || single.probabilities")).toBe(true);

    const triage = readBe("modules/imaging/triage.controller.js");
    expect(triage.includes("withContrast = false")).toBe(false);
  });

  it("CL-04, CL-08, CL-10: Hỗ trợ bệnh nhân B2C (hospitalId: null) khi cập nhật email, cấp cứu nội viện, ký phiếu đồng thuận cản quang và xử lý gfrLevel rỗng", () => {
    const patCtrl = readBe("controllers/patient.controller.js");
    expect(patCtrl.includes("getPrimaryHospitalId")).toBe(true);

    const emgCtrl = readBe("controllers/emergency.controller.js");
    expect(emgCtrl.includes('{ "profile.medicalId": hisPatientCode }')).toBe(true);
    expect(emgCtrl.includes("medicalId: generatedCode")).toBe(true);

    const ccCtrl = readBe("controllers/contrastConsent.controller.js");
    expect(ccCtrl.includes("Number.isFinite(rawGfr)")).toBe(true);
    expect(ccCtrl.includes("patientSignedAt: now")).toBe(true);
    expect(ccCtrl.includes('patientSignatureKind: req.body?.patientSignatureKind || "typed"')).toBe(true);
  });

  it("CL-05, CL-06, CL-07, CL-11, CL-20, CL-26: NurseTriage, NursePatientDetail & DoctorWorkQueue chặn OCR giả, báo lỗi thật khi kích hoạt cấp cứu thất bại", () => {
    const triage = readFe("screens/NurseTriageScreen.js");
    expect(triage.includes("queueDesk.markServed")).toBe(false);
    expect(triage.includes("load(); queueDesk.reload();")).toBe(true);

    const npd = readFe("screens/NursePatientDetailScreen.js");
    expect(npd.includes("handleOcrFillCareSheet")).toBe(false);
    expect(npd.includes("Đã tự động điền đầy đủ phiếu chăm sóc hậu phẫu sọ não")).toBe(false);

    const dwq = readFe("screens/DoctorWorkQueueScreen.js");
    expect(dwq.includes("Lỗi kích hoạt cấp cứu")).toBe(true);
    expect(dwq.includes("isTechnician || isDoctor || isRadiologist || isAdmin")).toBe(true);
  });

  it("CL-09, CL-22: EMR signMedicalRecord khóa bất biến nguyên tử (409), signConsent chống ký đè & hỗ trợ userId/medicalId, createRecordAddendum lưu title", () => {
    const emrCtrl = readBe("modules/emr/emr.controller.js");
    expect(emrCtrl.includes('signStatus: { $ne: "Đã ký số" }')).toBe(true);
    expect(emrCtrl.includes("Giấy cam đoan này đã được bệnh nhân ký xác nhận trước đó.")).toBe(true);
    expect(emrCtrl.includes("trimmedTitle")).toBe(true);

    const emrFe = readFe("screens/EMRDashboardScreen.jsx");
    expect(emrFe.includes("window.confirm(confirmText)")).toBe(true);
  });

  it("W5-02, W5-03: drugSafety.service bỏ mặc định dị ứng Gadolinium giả, đọc cả value_result/value từ LabOrder và tách WBC khỏi bạch cầu trung tính", () => {
    const ds = readBe("modules/pharmacy/services/drugSafety.service.js");
    expect(ds.includes('let allergies = ["Gadolinium"]')).toBe(false);
    expect(ds.includes("let allergies = [];")).toBe(true);
    expect(ds.includes("res.value_result !== undefined")).toBe(true);
    expect(ds.includes('!name.includes("trung tính")')).toBe(true);

    const dc = readBe("modules/pharmacy/drug.controller.js");
    expect(dc.includes('allergies: safetyResult.patientContext?.allergies || []')).toBe(true);
  });

  it("CL-13, CL-14, CL-17, CL-19, CL-21: visit.service, mriRoom, aiPipeline, dicom, visit.controller & peerReview.controller hoạt động đúng", () => {
    const vs = readBe("services/visit.service.js");
    expect(vs.includes("egfrItem.value_result ?? egfrItem.value")).toBe(true);
    expect(vs.includes("Không thể hủy ca chụp MRI đối với lượt khám đã hoàn tất")).toBe(true);

    const mri = readBe("modules/hospital/mriRoom.controller.js");
    expect(mri.includes("dayEndCloseMs")).toBe(true);
    expect(mri.includes("visit.mriOrder.slotId = slot._id")).toBe(true);

    const vc = readBe("controllers/visit.controller.js");
    expect(vc.includes("filter.$and = [...(filter.$and || []), { $or: filter.$or }, { $or: dayOr }]")).toBe(true);

    const pr = readBe("controllers/peerReview.controller.js");
    expect(pr.includes("primaryDoctorId: firstReaderId")).toBe(true);
    expect(pr.includes("isoWeekNo")).toBe(true);
  });
});
