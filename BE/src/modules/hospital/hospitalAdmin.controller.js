// Hospital Executive Operations, Pricing, Policies & Sign-Off Permissions (hospital_admin)
import mongoose from "mongoose";
import { getPrimaryHospitalId, invalidatePrimaryHospitalCache } from "./hospitalConfig.service.js";
import { Visit } from "../../models/visit.model.js";
import { Invoice } from "../../models/invoice.model.js";
import { Hospital } from "./models/hospital.model.js";
import { User } from "../auth/models/user.model.js";
import { getDayRangeVN } from "../../utils/date.util.js";
import { recordAuditLog, AUDIT_ACTIONS } from "../../services/auditLog.service.js";
import { authCache } from "../../utils/authCache.util.js";


export const getDashboardStats = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId())?.toString();
    if (!hospitalId) {
      return res.status(404).json({ success: false, message: "Chưa khởi tạo hồ sơ bệnh viện trong hệ thống." });
    }

    // [TIMEZONE FIX]: Chuẩn hóa mốc ngày theo múi giờ Việt Nam (Asia/Ho_Chi_Minh GMT+7)
    const { startOfDay, endOfDay } = getDayRangeVN();
    const hospitalObjId = mongoose.Types.ObjectId.isValid(hospitalId)
      ? new mongoose.Types.ObjectId(String(hospitalId))
      : hospitalId;

    const [
      visitsTodayAgg,
      aiProcessedCount,
      revenueFacet,
      hospital,
      uniquePatientIdsRaw,
      totalScans,
      recentVisits,
    ] = await Promise.all([
      Visit.aggregate([
        { $match: { createdAt: { $gte: startOfDay, $lte: endOfDay } } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Visit.countDocuments({
        "mriOrder.requestAiAnalysis": true,
        status: { $in: ["chờ bác sĩ đọc", "hoàn tất", "đã đóng"] }
      }),
      Invoice.aggregate([
        {
          $match: {
            $or: [
              { status: "đã thanh toán", paidAt: { $gte: startOfDay, $lte: endOfDay } },
              { status: "thanh toán một phần", paidAmount: { $gt: 0 }, updatedAt: { $gte: startOfDay, $lte: endOfDay } },
            ],
          },
        },
        {
          $facet: {
            total: [
              {
                $group: {
                  _id: null,
                  totalRevenue: {
                    $sum: {
                      $max: [
                        0,
                        {
                          $subtract: [
                            {
                              $cond: [
                                { $eq: ["$status", "thanh toán một phần"] },
                                { $min: [{ $ifNull: ["$paidAmount", 0] }, { $ifNull: ["$totalAmount", 0] }] },
                                { $ifNull: ["$totalAmount", 0] },
                              ],
                            },
                            { $ifNull: ["$refundAmount", 0] },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            ],
            ai: [
              { $match: { status: "đã thanh toán" } },
              { $unwind: "$items" },
              { $match: { "items.isRefunded": { $ne: true }, "items.type": "ai" } },
              { $group: { _id: null, aiRevenue: { $sum: { $ifNull: ["$items.amount", 0] } } } },
            ],
          },
        },
      ]),
      Hospital.findById(hospitalId).select("pricing").lean(),
      Visit.distinct("patientId", {}),
      Visit.countDocuments({
        "mriOrder.imagingResultId": { $ne: null }
      }),
      Visit.find({})
        .sort({ updatedAt: -1 })
        .limit(5)
        .select("patientId doctorId mriOrder.region status updatedAt")
        .populate({ path: "patientId", select: "profile.name" })
        .populate({ path: "doctorId", select: "profile.name" })
        .lean(),
    ]);

    let totalPatientsToday = 0;
    const statusDistribution = {};
    for (const row of visitsTodayAgg) {
      if (row?._id != null) statusDistribution[row._id] = row.count;
      totalPatientsToday += row.count || 0;
    }

    const totalRevenue = revenueFacet?.[0]?.total?.[0]?.totalRevenue || 0;
    const aiRevenue = revenueFacet?.[0]?.ai?.[0]?.aiRevenue || 0;

    const pricing = hospital ? {
      examFee: hospital.pricing?.examFee ?? 150000,
      mriFee: hospital.pricing?.mriFee ?? 1500000,
      aiFee: hospital.pricing?.aiFee ?? 200000,
      maxPatients: hospital.pricing?.maxPatients ?? 50
    } : { examFee: 150000, mriFee: 1500000, aiFee: 200000, maxPatients: 50 };

    const uniquePatientIds = [...new Set(uniquePatientIdsRaw.filter(Boolean).map(String))];
    const totalPatients = uniquePatientIds.length;

    // 7. Demographics calculation (aggregation tránh tải full User docs)
    let adult = 0, senior = 0, pediatric = 0;
    if (uniquePatientIds.length > 0) {
      const patientObjectIds = uniquePatientIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      const [demoAgg] = patientObjectIds.length > 0
        ? await User.aggregate([
            { $match: { _id: { $in: patientObjectIds } } },
            {
              $project: {
                ageVal: {
                  $convert: {
                    input: {
                      $cond: [
                        { $gt: ["$profile.age", 0] },
                        "$profile.age",
                        { $cond: [{ $gt: ["$age", 0] }, "$age", 35] },
                      ],
                    },
                    to: "double",
                    onError: 35,
                    onNull: 35,
                  },
                },
              },
            },
            {
              $group: {
                _id: null,
                pediatric: { $sum: { $cond: [{ $lt: ["$ageVal", 18] }, 1, 0] } },
                senior: { $sum: { $cond: [{ $gte: ["$ageVal", 60] }, 1, 0] } },
                adult: {
                  $sum: {
                    $cond: [{ $and: [{ $gte: ["$ageVal", 18] }, { $lt: ["$ageVal", 60] }] }, 1, 0],
                  },
                },
              },
            },
          ])
        : [];
      pediatric = demoAgg?.pediatric || 0;
      senior = demoAgg?.senior || 0;
      adult = demoAgg?.adult || 0;
    }
    const totalDemographics = adult + senior + pediatric;
    const demographics = [
      { name: 'Người lớn (18–60)', value: totalDemographics > 0 ? Math.round((adult / totalDemographics) * 100) : 0, color: '#15803D' },
      { name: 'Người cao tuổi (60+)', value: totalDemographics > 0 ? Math.round((senior / totalDemographics) * 100) : 0, color: '#475569' },
      { name: 'Nhi khoa', value: totalDemographics > 0 ? Math.round((pediatric / totalDemographics) * 100) : 0, color: '#CBD5E1' }
    ];

    const recentActivity = recentVisits.map(v => {
      const formattedDate = v.updatedAt ? new Date(v.updatedAt) : new Date();
      const timeStr = `${formattedDate.getDate()}/${formattedDate.getMonth() + 1} ${formattedDate.getHours().toString().padStart(2, '0')}:${formattedDate.getMinutes().toString().padStart(2, '0')}`;
      return {
        id: v._id.toString().substring(18).toUpperCase(),
        patientName: v.patientId?.profile?.name || "Bệnh nhân",
        doctor: v.doctorId?.profile?.name || "Bác sĩ",
        scanType: v.mriOrder?.region || "Khám thần kinh",
        status: v.status,
        time: timeStr,
        isSuccess: ["hoàn tất", "đã đóng"].includes(v.status)
      };
    });

    res.status(200).json({
      success: true,
      totalPatientsToday,
      statusDistribution,
      aiProcessedCount,
      aiCorrectRate: 0,
      revenue: {
        totalRevenue,
        aiRevenue
      },
      pricing,
      totalPatients,
      totalScans,
      demographics,
      recentActivity
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// @desc    Update Hospital Pricing & Max Patients
// @route   PUT /api/v1/admin/hospital-pricing
// @access  Private (Admin)
export const updateHospitalPricing = async (req, res) => {
  try {
    const { examFee, mriFee, aiFee, maxPatients } = req.body;
    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId());

    if (!hospitalId) {
      return res.status(404).json({ success: false, message: "Chưa khởi tạo hồ sơ bệnh viện." });
    }

    const isBlank = (v) => v === null || (typeof v === "string" && v.trim() === "");
    let nextExamFee;
    let nextMriFee;
    let nextAiFee;
    let nextMaxPatients;

    if (examFee !== undefined) {
      const n = Number(examFee);
      if (isBlank(examFee) || !Number.isFinite(n) || n <= 0) {
        return res.status(400).json({ success: false, message: "Phí khám phải là số dương lớn hơn 0." });
      }
      nextExamFee = n;
    }
    if (mriFee !== undefined) {
      const n = Number(mriFee);
      if (isBlank(mriFee) || !Number.isFinite(n) || n <= 0) {
        return res.status(400).json({ success: false, message: "Phí chụp MRI phải là số dương lớn hơn 0." });
      }
      nextMriFee = n;
    }
    if (aiFee !== undefined) {
      const n = Number(aiFee);
      if (isBlank(aiFee) || !Number.isFinite(n) || n < 0) {
        return res.status(400).json({ success: false, message: "Phí phân tích AI phải là số không âm." });
      }
      nextAiFee = n;
    }
    if (maxPatients !== undefined) {
      const n = Number(maxPatients);
      if (isBlank(maxPatients) || !Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
        return res.status(400).json({ success: false, message: "Số bệnh nhân tối đa/ngày phải là số nguyên lớn hơn hoặc bằng 1." });
      }
      nextMaxPatients = n;
    }

    const hospital = await Hospital.findById(hospitalId);
    if (!hospital) {
      return res.status(404).json({ success: false, message: "Không tìm thấy bệnh viện" });
    }

    if (!hospital.pricing) hospital.pricing = {};
    if (nextExamFee !== undefined) hospital.pricing.examFee = nextExamFee;
    if (nextMriFee !== undefined) hospital.pricing.mriFee = nextMriFee;
    if (nextAiFee !== undefined) hospital.pricing.aiFee = nextAiFee;
    if (nextMaxPatients !== undefined) hospital.pricing.maxPatients = nextMaxPatients;

    await hospital.save();
    invalidatePrimaryHospitalCache();
    authCache.invalidateHospital(String(hospital._id));

    res.status(200).json({ success: true, message: "Cập nhật cấu hình bệnh viện thành công", pricing: hospital.pricing });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// Chính sách vận hành bệnh viện: ngưỡng nợ khi thanh toán một phần, ngoại lệ bác sĩ chỉ định ký CĐHA.
export const getHospitalPolicies = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId());
    const hospital = await Hospital.findById(hospitalId).select("billingPolicy imagingPolicy").lean();
    if (!hospital) return res.status(404).json({ success: false, message: "Không tìm thấy bệnh viện" });
    const radiologistCount = await User.countDocuments({
      role: "radiologist",
      isLocked: { $ne: true },
      isDeleted: { $ne: true },
    });
    res.status(200).json({
      success: true,
      data: {
        partialPaymentDebtThreshold: hospital.billingPolicy?.partialPaymentDebtThreshold ?? 0,
        allowOrderingDoctorSign: hospital.imagingPolicy?.allowOrderingDoctorSign === true,
        radiologistCount,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const updateHospitalPolicies = async (req, res) => {
  try {
    const { partialPaymentDebtThreshold, allowOrderingDoctorSign } = req.body || {};
    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId());
    const hospital = await Hospital.findById(hospitalId);
    if (!hospital) return res.status(404).json({ success: false, message: "Không tìm thấy bệnh viện" });

    const before = {
      partialPaymentDebtThreshold: hospital.billingPolicy?.partialPaymentDebtThreshold ?? 0,
      allowOrderingDoctorSign: hospital.imagingPolicy?.allowOrderingDoctorSign === true,
    };

    if (partialPaymentDebtThreshold !== undefined) {
      const threshold = Number(partialPaymentDebtThreshold);
      if (!Number.isFinite(threshold) || threshold < 0) {
        return res.status(400).json({ success: false, message: "Ngưỡng nợ phải là số tiền không âm." });
      }
      hospital.billingPolicy = { ...(hospital.billingPolicy?.toObject?.() || {}), partialPaymentDebtThreshold: threshold };
    }
    if (allowOrderingDoctorSign !== undefined) {
      hospital.imagingPolicy = { ...(hospital.imagingPolicy?.toObject?.() || {}), allowOrderingDoctorSign: allowOrderingDoctorSign === true };
    }
    await hospital.save();
    invalidatePrimaryHospitalCache();
    authCache.invalidateHospital(String(hospital._id));

    const after = {
      partialPaymentDebtThreshold: hospital.billingPolicy?.partialPaymentDebtThreshold ?? 0,
      allowOrderingDoctorSign: hospital.imagingPolicy?.allowOrderingDoctorSign === true,
    };
    await recordAuditLog({
      action: AUDIT_ACTIONS.HOSPITAL_POLICY_UPDATED,
      actorId: req.user.id,
      actorRole: req.user.role,
      hospitalId: hospital._id,
      targetModel: "Hospital",
      targetId: String(hospital._id),
      metadata: { before, after },
    });
    res.status(200).json({ success: true, message: "Đã cập nhật chính sách bệnh viện.", data: after });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// Cấp hoặc thu hồi quyền ký CĐHA của Trưởng khoa, sau khi viện đã đối chiếu phạm vi hành nghề.
export const updateStaffImagingSignPermission = async (req, res) => {
  try {
    const { canSignImaging, licenseNote } = req.body || {};
    const note = String(licenseNote || "").trim();
    if (typeof canSignImaging !== "boolean") {
      return res.status(400).json({ success: false, message: "Thiếu giá trị canSignImaging." });
    }
    if (canSignImaging && note.length < 10) {
      return res.status(400).json({ success: false, message: "Vui lòng ghi căn cứ cấp quyền (số giấy phép, phạm vi hành nghề), tối thiểu 10 ký tự." });
    }
    const staff = await User.findOne({ _id: req.params.id, role: "department_head", isDeleted: { $ne: true } });
    if (!staff) {
      return res.status(404).json({ success: false, message: "Không tìm thấy Trưởng khoa thuộc bệnh viện." });
    }
    staff.canSignImaging = canSignImaging;
    await staff.save();
    authCache.invalidateUser(String(staff._id));
    await recordAuditLog({
      action: AUDIT_ACTIONS.STAFF_IMAGING_SIGN_PERMISSION_CHANGED,
      actorId: req.user.id,
      actorRole: req.user.role,
      hospitalId: req.user.hospitalId,
      targetModel: "User",
      targetId: String(staff._id),
      metadata: { canSignImaging, licenseNote: note },
    });
    res.status(200).json({ success: true, message: canSignImaging ? "Đã cấp quyền ký CĐHA." : "Đã thu hồi quyền ký CĐHA.", data: { canSignImaging } });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── Hospital Profile Lookup (Single-Hospital IT Ops) ────────────────────────
// GET /admin/hospitals/:id
