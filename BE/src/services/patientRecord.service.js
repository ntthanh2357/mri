import mongoose from "mongoose";
import { normalizeIdentityUpdate } from "./patientIdentity.service.js";
import { Visit } from "../models/visit.model.js";
import { PatientProfile } from "../models/patientProfile.model.js";
import { resolvePatientAccessScope } from "../utils/patientScope.util.js";
import storageService from "./storage/storageService.js";
// ── Patient Identity ──────────────────────────────────────────────────────────

/** Nhân viên xác nhận / từ chối thẻ BHYT bệnh nhân tự khai (sau khi kiểm tra thẻ thật tại quầy). */
export const reviewDeclaredBhyt = async (userId, action, staffId) => {
  if (!["verify", "reject"].includes(action)) throw { status: 400, message: "Thao tác không hợp lệ." };
  const profile = await PatientProfile.findOne({ userId });
  if (!profile || !profile.bhytDeclared?.cardNumberEnc) throw { status: 404, message: "Bệnh nhân chưa khai báo thẻ BHYT." };
  profile.bhytDeclared.status = action === "verify" ? "verified" : "rejected";
  profile.bhytDeclared.verifiedAt = new Date();
  profile.bhytDeclared.verifiedBy = staffId;
  await profile.save();
  return profile;
};

// Hồ sơ định danh theo đúng userId đã được controller kiểm tra quyền. Không qua bộ lọc tenancy vì
// bệnh nhân đăng ký cá nhân có hồ sơ không gắn viện, nhân viên sẽ không thấy rồi tạo trùng.
export const getOrCreateProfile = async (userId) => {
  let profile = await PatientProfile.findOne({ userId }).setOptions({ bypassPatientIsolation: true });
  if (!profile) {
    // Lấy hospitalId từ User để điền vào trường required của PatientProfile
    const { User } = await import("../models/user.model.js");
    const user = await User.findById(userId).select("hospitalId").lean();
    try {
      profile = await PatientProfile.create({ userId, hospitalId: user?.hospitalId || null });
    } catch (err) {
      // Hai request đầu tiên cùng tạo hồ sơ thì một bên trùng khóa userId: đọc lại bản vừa được tạo
      if (err.code !== 11000) throw err;
      profile = await PatientProfile.findOne({ userId }).setOptions({ bypassPatientIsolation: true });
    }
  }
  return profile;
};

export const updateProfile = async (userId, data) => {
  // UC-PAT-02: chuẩn hoá + kiểm tra định dạng, mã hoá CCCD/thẻ BHYT trước khi lưu
  const { update, errors } = normalizeIdentityUpdate(data);
  const firstError = Object.values(errors || {})[0];
  if (firstError) throw { status: 400, message: firstError, errors };

  const upsert = () => PatientProfile.findOneAndUpdate({ userId }, { $set: update }, { new: true, upsert: true }).setOptions({ bypassPatientIsolation: true });
  try {
    return await upsert();
  } catch (err) {
    // Hai request đầu tiên cùng tạo hồ sơ thì một bên trùng khóa userId: lần thử lại sẽ cập nhật bản đã có
    if (err.code === 11000) return upsert();
    throw err;
  }
};

// ── Visits ────────────────────────────────────────────────────────────────────

export const listVisits = async (userId) => {
  const scope = await resolvePatientAccessScope({ _id: userId }, { role: "patient", id: userId });
  const emrPatientIds = [...new Set([...scope.patientIdStrings, ...scope.medicalIds])];

  // 2. Fetch all visits related to this patient (both manual and system, including linked hospital records)
  const visits = await Visit.find({
    $or: [
      { userId: { $in: scope.patientIds } },
      { patientId: { $in: scope.patientIds } }
    ],
    isDeleted: { $ne: true }
  })
  .setOptions({ bypassPatientIsolation: true })
  .populate("hospitalId", "name")
  .populate("doctorId", "profile.name")
  .sort({ createdAt: -1 })
  .lean();

  const invoiceIds = [...new Set(visits.map((v) => v.invoiceId).filter(Boolean).map(String))];
  const imagingIds = [...new Set(visits.map((v) => v.mriOrder?.imagingResultId).filter(Boolean).map(String))];

  // 3. Fetch related clinical entities, invoices & imaging results in parallel (eliminate N+1)
  const [prescriptions, dischargePapers, transferForms, labOrders, EMRRecords, invoices, imagingResults] = await Promise.all([
    mongoose.model("Prescription").find({ patient_id: { $in: scope.patientIds } }).setOptions({ bypassPatientIsolation: true }).lean(),
    mongoose.model("DischargePaper").find({ patient_id: { $in: scope.patientIds } }).setOptions({ bypassPatientIsolation: true }).lean(),
    mongoose.model("TransferForm").find({ patient_id: { $in: scope.patientIds } }).setOptions({ bypassPatientIsolation: true }).lean(),
    mongoose.model("LabOrder").find({ patient_id: { $in: scope.patientIds }, status: { $in: ["VERIFIED", "COMPLETED"] } }).setOptions({ bypassPatientIsolation: true }).lean(),
    emrPatientIds.length ? mongoose.model("MedicalRecord").find({ patientId: { $in: emrPatientIds } }).setOptions({ bypassPatientIsolation: true }).lean() : Promise.resolve([]),
    invoiceIds.length
      ? mongoose.model("Invoice").find({ _id: { $in: invoiceIds } }).setOptions({ bypassPatientIsolation: true }).select("invoiceNumber totalAmount amount status paymentMethod paidAt createdAt").lean().catch((err) => {
          console.error("Lỗi tải hóa đơn cho patient visit list:", err);
          return [];
        })
      : Promise.resolve([]),
    imagingIds.length
      ? mongoose.model("ImagingResult").find({ _id: { $in: imagingIds } }).setOptions({ bypassPatientIsolation: true }).select("isSigned imagingType procedure technique findings conclusion reportDate radiologist").lean().catch((err) => {
          console.error("Lỗi tải kết quả MRI cho patient visit list:", err);
          return [];
        })
      : Promise.resolve([]),
  ]);

  const emrIds = EMRRecords.map((e) => e._id).filter(Boolean);
  const allConsents = emrIds.length
    ? await mongoose.model("ConsentForm").find({ medicalRecordId: { $in: emrIds } }).setOptions({ bypassPatientIsolation: true }).select("medicalRecordId procedureName doctorSignature patientSignature risks doctorSigned patientSigned createdAt").lean().catch((err) => {
        console.error("Lỗi tải giấy cam đoan cho patient visit list:", err);
        return [];
      })
    : [];

  const invoiceById = new Map(invoices.map((inv) => [String(inv._id), inv]));
  const imagingById = new Map(imagingResults.map((img) => [String(img._id), img]));
  const consentsByEmrId = new Map();
  for (const c of allConsents) {
    const key = String(c.medicalRecordId);
    if (!consentsByEmrId.has(key)) consentsByEmrId.set(key, []);
    consentsByEmrId.get(key).push(c);
  }

  const compiledVisits = visits.map((visit) => {
    // If it's a manual visit, it already has documents array in DB
    if (visit.userId && !visit.patientId) {
      return {
        ...visit,
        date: visit.date || visit.createdAt,
        facility: visit.facility || "Cơ sở y tế",
        visitType: visit.visitType || "ngoai_tru"
      };
    }

    // It's a system visit (created by receptionist/hospital)
    const docList = [...(visit.documents || []).filter(d => !d.isDeleted)];

    // Check Vitals
    if (visit.vitals && (visit.vitals.pulse || visit.vitals.bloodPressure || visit.vitals.temperature || visit.vitals.spo2)) {
      docList.push({
        _id: "vital-" + visit._id,
        docKey: "mau_kham_benh",
        groupKey: "nhom1",
        label: "Phiếu thông tin khám bệnh",
        storageType: "manual",
        manualData: {
          mach: visit.vitals.pulse ? String(visit.vitals.pulse) : "",
          huyetAp: visit.vitals.bloodPressure || "",
          nhietDo: visit.vitals.temperature ? String(visit.vitals.temperature) : "",
          nhipTho: visit.vitals.respiratoryRate ? String(visit.vitals.respiratoryRate) : "",
          spo2: visit.vitals.spo2 ? String(visit.vitals.spo2) : ""
        },
        uploadedAt: visit.vitals.measuredAt || visit.updatedAt || visit.createdAt
      });
    }

    // Check Invoice
    if (visit.invoiceId) {
      const invoice = invoiceById.get(String(visit.invoiceId));
      if (invoice) {
        docList.push({
          _id: invoice._id,
          docKey: "phieu_thu_vien_phi",
          groupKey: "nhom1",
          label: "Phiếu thu viện phí",
          storageType: "manual",
          manualData: {
            soPhieu: invoice.invoiceNumber || `HD-${invoice._id.toString().substring(18)}`,
            tongChiPhi: String(invoice.totalAmount || invoice.amount || 0),
            danhSachDichVu: invoice.status === "đã thanh toán" ? "Đã thanh toán qua " + (invoice.paymentMethod || "Tiền mặt") : "Chưa thanh toán"
          },
          uploadedAt: invoice.paidAt || invoice.createdAt
        });
      }
    }

    // Check MRI Order / PACS
    if (visit.mriOrder && visit.mriOrder.region) {
      docList.push({
        _id: "order-" + visit._id,
        docKey: "phieu_chi_dinh",
        groupKey: "nhom2",
        label: "Phiếu chỉ định dịch vụ",
        storageType: "manual",
        manualData: {
          danhSachChiDinh: `Chụp MRI ${visit.mriOrder.region}`,
          chanDoan: visit.mriOrder.instructions || "Không có",
          khoa: visit.mriOrder.requestAiAnalysis ? "Có yêu cầu AI" : ""
        },
        uploadedAt: visit.mriOrder.orderedAt || visit.createdAt
      });

      if (visit.mriOrder.imagingResultId) {
        const imagingResult = imagingById.get(String(visit.mriOrder.imagingResultId));
        if (imagingResult && imagingResult.isSigned === true) {
          docList.push({
            _id: imagingResult._id,
            docKey: "mri",
            groupKey: "nhom3",
            label: `Kết quả ${imagingResult.imagingType || "MRI"}`,
            storageType: "manual",
            manualData: {
              chiDinh: imagingResult.procedure || '',
              kyThuat: imagingResult.technique || '',
              moTaHinhAnh: imagingResult.findings || '',
              ketLuan: imagingResult.conclusion || '',
              bacSiChuyenKhoa: imagingResult.radiologist || ''
            },
            uploadedAt: imagingResult.reportDate
          });
        }
      }
    }

    // Helper: check if two dates are close (within 24 hours)
    const isCloseDate = (d1, d2) => {
      if (!d1 || !d2) return false;
      const diffMs = Math.abs(new Date(d1).getTime() - new Date(d2).getTime());
      return diffMs <= 24 * 60 * 60 * 1000;
    };

    // Find Prescriptions created on the same day
    const matchingPrescriptions = prescriptions.filter(p => isCloseDate(p.createdAt, visit.createdAt));
    matchingPrescriptions.forEach(p => {
      docList.push({
        _id: p._id,
        docKey: "toa_thuoc",
        groupKey: "nhom2",
        label: "Toa thuốc",
        storageType: "manual",
        manualData: {
          chanDoan: p.diagnosis,
          bacSiDieuTri: p.doctor_name,
          danhSachThuoc: p.drugs.map(d => `${d.name} (${d.quantity} ${d.unit}) - ${d.usage}`).join('\n'),
          loiDan: p.note
        },
        uploadedAt: p.recorded_at || p.createdAt
      });
    });

    // Find Discharge Papers created on the same day
    const matchingDischarges = dischargePapers.filter(d => isCloseDate(d.createdAt, visit.createdAt));
    matchingDischarges.forEach(d => {
      docList.push({
        _id: d._id,
        docKey: "giay_ra_vien",
        groupKey: "nhom2",
        label: "Giấy ra viện",
        storageType: "manual",
        manualData: {
          soHoSo: d.hospitalNo || d.dischargeNo,
          vaoVienLuc: d.dateIn ? new Date(d.dateIn).toLocaleDateString('vi-VN') : "",
          raVienLuc: d.dateOut ? new Date(d.dateOut).toLocaleDateString('vi-VN') : "",
          chanDoan: d.diagnosis,
          phuongPhapDieuTri: d.treatment,
          ghiChu: d.note
        },
        uploadedAt: d.recorded_at || d.createdAt
      });
    });

    // Find Transfer Forms created on the same day
    const matchingTransfers = transferForms.filter(t => isCloseDate(t.createdAt, visit.createdAt));
    matchingTransfers.forEach(t => {
      docList.push({
        _id: t._id,
        docKey: "chuyen_tuyen",
        groupKey: "nhom2",
        label: "Phiếu chuyển tuyến TT01",
        storageType: "manual",
        manualData: {
          noiChuyenDen: t.transferTo,
          chanDoan: t.diagnosis,
          phuongPhapDaThucHien: t.treatment,
          dauHieuLamSang: t.patientStatus
        },
        uploadedAt: t.recorded_at || t.createdAt
      });
    });

    // Find Lab Orders created on the same day
    const matchingLabOrders = labOrders.filter(l => isCloseDate(l.ordered_at, visit.createdAt));
    matchingLabOrders.forEach(l => {
      docList.push({
        _id: l._id,
        docKey: l.category === "HUYET_HOC" ? "xet_nghiem_mau" : "hoa_sinh",
        groupKey: "nhom3",
        label: l.category === "HUYET_HOC" ? "Kết quả XN huyết học" : "Kết quả hóa sinh máu",
        storageType: "manual",
        manualData: {
          chiSoKhac: l.results.map(r => `${r.biomarker_name} (${r.biomarker_code}): ${r.value_result} ${r.unit} [KTC: ${r.reference_range_display}] ${r.is_abnormal ? '(Bất thường)' : ''}`).join('\n')
        },
        uploadedAt: l.resulted_at || l.ordered_at
      });
    });

    // Find EMR Medical Records created on the same day
    const matchingEMR = EMRRecords.filter(e => isCloseDate(e.createdAt, visit.createdAt));
    for (const emr of matchingEMR) {
      docList.push({
        _id: emr._id,
        docKey: "tom_tat_hsba",
        groupKey: "nhom1",
        label: "Tóm tắt hồ sơ bệnh án",
        storageType: "manual",
        manualData: {
          soHoSo: String(emr._id),
          mucDich: `Chẩn đoán: ${emr.diagnosis || ''}\nHướng điều trị: ${emr.treatmentPlan || ''}\nBác sĩ: ${emr.doctorInCharge || ''}`
        },
        uploadedAt: emr.createdAt
      });

      // Find Consents linked to this MedicalRecord
      const consents = consentsByEmrId.get(String(emr._id)) || [];
      consents.forEach(c => {
        docList.push({
          _id: c._id,
          docKey: "cam_ket_phau_thuat",
          groupKey: "nhom5",
          label: "Cam kết chấp thuận phẫu thuật",
          storageType: "manual",
          manualData: {
            loaiPhauThuat: "Chương trình/Phiên",
            chanDoan_pt: c.procedureName || "",
            bacSiPT_ten: c.doctorSignature || "",
            nguoiBenh_pt: c.patientSignature || "",
            tuVanVe: c.risks ? "Tai biến, biến chứng có thể xảy ra" : "",
            phautthuatVien_ky: c.doctorSigned ? c.doctorSignature : "",
            nguoiBenh_ky: c.patientSigned ? c.patientSignature : ""
          },
          uploadedAt: c.createdAt
        });
      });
    }

    return {
      ...visit,
      date: visit.createdAt,
      facility: visit.hospitalId?.name || "",
      visitType: "ngoai_tru",
      diagnosis: visit.reason || "",
      medicalId: visit.medicalId || scope.medicalIds?.[0] || "Chưa có",
      doctor: visit.doctorId?.profile?.name || "",
      documents: docList
    };
  });

  return compiledVisits;
};

export const createVisit = async (userId, data) => {
  const { date, facility, visitType, diagnosis, medicalId, doctor } = data;
  const visit = await Visit.create({
    userId,
    date: date ? new Date(date) : new Date(),
    facility,
    visitType,
    diagnosis: diagnosis || "",
    medicalId: medicalId || "",
    doctor: doctor || "",
    documents: [],
  });
  return visit;
};

export const getVisit = async (userId, visitId) => {
  const visit = await Visit.findOne({ _id: visitId, $or: [{ userId }, { patientId: userId }] }).lean();
  if (!visit) throw Object.assign(new Error("Không tìm thấy lượt khám."), { status: 404 });
  return visit;
};

export const updateVisit = async (userId, visitId, data) => {
  const visit = await Visit.findOne({ _id: visitId, $or: [{ userId }, { patientId: userId }] });
  if (!visit) throw Object.assign(new Error("Không tìm thấy lượt khám."), { status: 404 });

  // [TT 13/2025/TT-BYT & LUẬT 15/2023/QH15]: BẢO VỆ TÍNH BẤT BIẾN CA KHÁM ĐÃ HOÀN TẤT
  if (["hoàn tất", "đã đóng"].includes(visit.status)) {
    throw Object.assign(
      new Error("Không thể cập nhật lượt khám đã hoàn tất hoặc đã đóng viện phí theo quy chuẩn hồ sơ bệnh án."),
      { status: 400 }
    );
  }

  const allowed = ["date", "facility", "visitType", "diagnosis", "medicalId", "doctor"];
  allowed.forEach((key) => {
    if (data[key] !== undefined) {
      visit[key] = key === "date" ? new Date(data[key]) : data[key];
    }
  });

  await visit.save();
  return visit;
};

// ── Documents ─────────────────────────────────────────────────────────────────

export const addDocumentUpload = async (userId, visitId, { docKey, groupKey, label, fileBuffer, originalName, mimeType }) => {
  const visit = await Visit.findOne({ _id: visitId, $or: [{ userId }, { patientId: userId }] });
  if (!visit) throw Object.assign(new Error("Không tìm thấy lượt khám."), { status: 404 });

  // 1. Lưu bản chính vào Local-First Hybrid Storage (Tự động tính SHA-256 & sync Drive ngầm)
  let savedStorage = null;
  let fileUrl = "";
  try {
    savedStorage = await storageService.put({
      category: "patient_upload",
      studyId: visitId.toString(),
      fileName: originalName,
      buffer: fileBuffer,
      mimeType,
      patientId: userId,
      uploadedBy: userId,
    });
    fileUrl = `/api/v1/storage/files/${savedStorage.fileId}`;
  } catch (storageErr) {
    // Không còn đường dự phòng: trước đây đẩy BẢN RÕ lên thư mục Drive mang tên bệnh nhân, rồi GCS / thư mục /uploads.
    console.warn("⚠️ [Hybrid Storage] Lỗi lưu patient_upload:", storageErr.message);
    throw Object.assign(new Error("Không lưu được tài liệu vào kho lưu trữ. Vui lòng thử lại."), { status: 500 });
  }

  visit.documents.push({
    docKey,
    groupKey,
    label,
    storageType: "upload",
    fileUrl,
    fileId: savedStorage?.fileId || null,
    sha256: savedStorage?.sha256 || null,
    fileName: originalName,
    fileType: mimeType,
    uploadedAt: new Date(),
  });

  await visit.save();
  return visit;
};

export const addDocumentManual = async (userId, visitId, { docKey, groupKey, label, manualData }) => {
  const visit = await Visit.findOne({ _id: visitId, $or: [{ userId }, { patientId: userId }] });
  if (!visit) throw Object.assign(new Error("Không tìm thấy lượt khám."), { status: 404 });

  const existing = visit.documents.find((d) => d.docKey === docKey);
  if (existing) {
    existing.manualData = manualData;
    existing.storageType = "manual";
    existing.uploadedAt = new Date();
  } else {
    visit.documents.push({
      docKey,
      groupKey,
      label,
      storageType: "manual",
      manualData,
      uploadedAt: new Date(),
    });
  }

  // Đồng bộ sinh hiệu sang VitalSign nếu tài liệu là phiếu khám bệnh
  if (docKey === "mau_kham_benh") {
    try {
      const pulse = Number(manualData.mach);
      const bpStr = manualData.huyetAp || "";
      const bpParts = bpStr.split("/");
      const systolic = bpParts[0] ? Number(bpParts[0].trim()) : null;
      const diastolic = bpParts[1] ? Number(bpParts[1].trim()) : null;
      const spo2 = Number(manualData.spo2);
      const weight = manualData.canNang ? Number(manualData.canNang) : null;
      const height = manualData.chieuCao ? Number(manualData.chieuCao) : null;

      if (!isNaN(pulse) && pulse > 0 && !isNaN(systolic) && systolic > 0 && !isNaN(diastolic) && diastolic > 0 && !isNaN(spo2) && spo2 > 0) {
        let bmi = null;
        if (weight && height && !isNaN(weight) && !isNaN(height)) {
          bmi = Number((weight / Math.pow(height / 100, 2)).toFixed(2));
        }

        const { VitalSign } = await import("../models/vitalSign.model.js");
        const newVital = new VitalSign({
          patient_id: userId,
          pulse,
          blood_pressure: { systolic, diastolic },
          spo2,
          weight: weight || undefined,
          height: height || undefined,
          bmi: bmi || undefined,
          recorded_at: new Date(),
        });
        await newVital.save();
        console.log("Automatically synced VitalSign from mau_kham_benh Patient document.");
      }
    } catch (e) {
      console.warn("Lỗi đồng bộ sinh hiệu từ mau_kham_benh:", e);
    }
  }

  await visit.save();
  return visit;
};

export const deleteVisit = async (userId, visitId, currentUser) => {
  const visit = await Visit.findOne({ _id: visitId, $or: [{ userId }, { patientId: userId }] });
  if (!visit) throw Object.assign(new Error("Không tìm thấy lượt khám."), { status: 404 });

  // Theo Luật Khám bệnh, chữa bệnh: Không được xóa lượt khám đã hoàn tất điều trị hoặc đã thanh toán viện phí
  if (['hoàn tất', 'đã đóng'].includes(visit.status)) {
    throw Object.assign(new Error("Không thể hủy lượt khám đã hoàn tất hoặc đã đóng viện phí theo quy chế hồ sơ bệnh án."), { status: 400 });
  }

  const oldStatus = visit.status;
  visit.isDeleted = true;
  visit.deletedAt = new Date();
  visit.deletedBy = currentUser?.id || currentUser?._id;
  visit.status = "đã hủy";
  await visit.save();

  // Ghi vết kiểm toán (Audit Trail) tuân thủ Thông tư 13/2025/TT-BYT & HIPAA
  try {
    const { recordAuditLog } = await import("./auditLog.service.js");
    await recordAuditLog({
      action: "SOFT_DELETE_VISIT",
      entity: "Visit",
      entityId: visitId.toString(),
      performedBy: (currentUser?.id || currentUser?._id || userId || "system").toString(),
      hospitalId: visit.hospitalId || currentUser?.hospitalId || null,
      details: `Hủy lượt khám (Soft Delete) tuân thủ TT 13/2025/TT-BYT. Trạng thái ca khám cũ: ${oldStatus}`,
    });
  } catch (auditErr) {
    console.warn("Lỗi ghi audit log khi hủy lượt khám:", auditErr.message);
  }

  return visit;
};

export const deleteDocument = async (userId, visitId, docId, currentUser) => {
  const visit = await Visit.findOne({ _id: visitId, $or: [{ userId }, { patientId: userId }] });
  if (!visit) throw Object.assign(new Error("Không tìm thấy lượt khám."), { status: 404 });

  // Theo Thông tư 13/2025/TT-BYT: Không được xóa tài liệu y tế thuộc ca khám đã hoàn tất hoặc đã đóng viện phí
  if (['hoàn tất', 'đã đóng'].includes(visit.status)) {
    throw Object.assign(new Error("Không thể xóa tài liệu thuộc lượt khám đã hoàn tất hoặc đã đóng viện phí theo quy chế hồ sơ bệnh án."), { status: 400 });
  }

  const doc = visit.documents.id(docId);
  if (!doc) throw Object.assign(new Error("Không tìm thấy tài liệu."), { status: 404 });

  // [EHR IMMUTABILITY]: Soft Delete tài liệu, không xóa vật lý khỏi hệ thống
  doc.isDeleted = true;
  doc.deletedAt = new Date();
  doc.deletedBy = currentUser?.id || currentUser?._id;

  await visit.save();

  // Ghi vết kiểm toán (Audit Trail)
  try {
    const { recordAuditLog } = await import("./auditLog.service.js");
    await recordAuditLog({
      action: "SOFT_DELETE_DOCUMENT",
      entity: "Document",
      entityId: docId.toString(),
      performedBy: (currentUser?.id || currentUser?._id || userId || "system").toString(),
      hospitalId: visit.hospitalId || currentUser?.hospitalId || null,
      details: `Xóa mềm tài liệu y khoa '${doc.label || doc.docKey}' thuộc ca khám ${visitId} theo TT 13/2025/TT-BYT.`,
    });
  } catch (auditErr) {
    console.warn("Lỗi ghi audit log khi xóa tài liệu:", auditErr.message);
  }

  return visit;
};
