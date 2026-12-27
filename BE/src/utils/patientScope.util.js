import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { Visit } from "../models/visit.model.js";
import { hasRealEmail } from "../services/email.service.js";

/**
 * Xác định phạm vi hồ sơ bệnh nhân được phép truy xuất cho một yêu cầu đã qua checkPatientTenancy.
 * - Với nhân viên y tế: chỉ đúng `_id` và `medicalId` của bệnh nhân được cấp quyền.
 * - Với bệnh nhân tự xem hồ sơ của chính mình: gộp thêm các hồ sơ bệnh nhân tại viện (tạo ở quầy tiếp đón)
 *   có cùng email nhận thông báo trùng email đăng nhập thật, hoặc cùng số điện thoại / CCCD đã băm.
 */
export const resolvePatientAccessScope = async (patientDoc, reqUser, { UserModel = User } = {}) => {
  const baseIds = patientDoc?._id ? [patientDoc._id] : [];
  const baseMedicalIds = patientDoc?.profile?.medicalId ? [patientDoc.profile.medicalId] : [];
  const isSelfPatient = Boolean(
    reqUser?.role === "patient" &&
    patientDoc?._id &&
    String(reqUser.id || reqUser._id) === String(patientDoc._id)
  );

  if (!isSelfPatient) {
    return {
      isSelfPatient: false,
      patientIds: baseIds,
      patientIdStrings: baseIds.map(String),
      medicalIds: baseMedicalIds,
    };
  }

  let selfUser = null;
  if (mongoose.Types.ObjectId.isValid(String(patientDoc._id))) {
    selfUser = await UserModel.findById(patientDoc._id)
      .setOptions({ bypassPatientIsolation: true })
      .select("email phone profile.cccdHash profile.medicalId")
      .lean();
  }

  const orConds = [];
  const loginEmail = String(selfUser?.email || reqUser?.email || "").trim().toLowerCase();
  if (loginEmail && hasRealEmail(loginEmail)) {
    orConds.push({ "profile.notificationEmail": loginEmail, hospitalId: { $ne: null } });
  }
  if (selfUser?.phone) {
    orConds.push({ phone: selfUser.phone });
  }
  if (selfUser?.profile?.cccdHash) {
    orConds.push({ "profile.cccdHash": selfUser.profile.cccdHash });
  }

  const siblingDocs = orConds.length > 0
    ? await UserModel.find({
        _id: { $ne: patientDoc._id },
        role: "patient",
        isDeleted: { $ne: true },
        $or: orConds,
      })
        .setOptions({ bypassPatientIsolation: true })
        .select("_id profile.medicalId")
        .lean()
    : [];

  const idMap = new Map();
  const medSet = new Set(baseMedicalIds);
  for (const id of baseIds) idMap.set(String(id), id);
  if (selfUser?.profile?.medicalId) medSet.add(selfUser.profile.medicalId);
  for (const s of siblingDocs) {
    idMap.set(String(s._id), s._id);
    if (s?.profile?.medicalId) medSet.add(s.profile.medicalId);
  }

  return {
    isSelfPatient: true,
    patientIds: [...idMap.values()],
    patientIdStrings: [...idMap.keys()],
    medicalIds: [...medSet],
  };
};

/**
 * Kiểm tra quyền bệnh nhân xem/tải kết quả chẩn đoán hình ảnh thông qua:
 * 1) visitId gắn trực tiếp trên ImagingResult hoặc mriOrder.imagingResultId trên Visit của bệnh nhân (hỗ trợ B2C chưa có medicalId),
 * 2) hoặc medicalId thuộc scope hồ sơ bệnh nhân cùng bệnh viện sở hữu kết quả.
 */
export const canPatientAccessImaging = async (
  reqUser,
  imaging,
  { UserModel = User, VisitModel = Visit, resolvedUser = null, resolvedScope = null } = {}
) => {
  if (!reqUser || !imaging) return false;
  const user =
    resolvedUser ||
    (await UserModel.findById(reqUser.id || reqUser._id).setOptions({ bypassPatientIsolation: true }).lean());
  if (!user) return false;
  const scope = resolvedScope || (await resolvePatientAccessScope(user, reqUser, { UserModel }));

  const visitMatch = [];
  if (imaging.visitId) visitMatch.push({ _id: imaging.visitId });
  if (imaging._id) visitMatch.push({ "mriOrder.imagingResultId": imaging._id });
  if (visitMatch.length > 0) {
    const viaVisitOrOrder = await VisitModel.exists({
      $and: [
        { $or: visitMatch },
        { $or: [{ patientId: { $in: scope.patientIds } }, { userId: { $in: scope.patientIds } }] },
      ],
    }).setOptions({ bypassPatientIsolation: true });
    if (viaVisitOrOrder) return true;
  }

  const medId = String(imaging.medicalId || "").trim();
  if (!medId || !scope.medicalIds.includes(medId)) return false;
  if (!imaging.hospitalId) return true;
  if (user.hospitalId && String(user.hospitalId) === String(imaging.hospitalId)) return true;
  const hasHospitalVisit = await VisitModel.exists({
    hospitalId: imaging.hospitalId,
    $or: [{ patientId: { $in: scope.patientIds } }, { userId: { $in: scope.patientIds } }],
  }).setOptions({ bypassPatientIsolation: true });
  if (hasHospitalVisit) return true;
  if (!user.hospitalId && String(user.profile?.medicalId || "").trim() === medId) return true;
  return false;
};

