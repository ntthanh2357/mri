// Hospital Revenue & Drug Monthly Reports + CSV Export (hospital_admin / doctor)
import { isValidObjectId } from "mongoose";
import { getPrimaryHospitalId } from "./hospitalConfig.service.js";
import { Invoice } from "../../models/invoice.model.js";
import { Hospital } from "./models/hospital.model.js";
import { RevenueReport } from "../../models/revenueReport.model.js";
import { DrugReport } from "../../models/drugReport.model.js";


export const createRevenueReport = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId());
    if (!hospitalId) {
      return res.status(404).json({ success: false, message: "Chưa khởi tạo hồ sơ bệnh viện trong hệ thống." });
    }
    const { month, year, totalAmount, dailyRecords } = req.body;
    if (!month || !year || totalAmount === undefined || !dailyRecords) {
      return res.status(400).json({ success: false, message: "Vui lòng điền đầy đủ các thông tin báo cáo." });
    }

    // ── Validate month và year ────────────────────────────────────────────────
    const monthNum = Number(month);
    const yearNum = Number(year);
    if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
      return res.status(400).json({ success: false, message: "Tháng báo cáo phải từ 1 đến 12." });
    }
    if (!Number.isInteger(yearNum) || yearNum < 2020 || yearNum > 2100) {
      return res.status(400).json({ success: false, message: "Năm báo cáo phải từ 2020 đến 2100." });
    }
    // ─────────────────────────────────────────────────────────────────────────

    const report = new RevenueReport({
      hospitalId,
      month: monthNum,
      year: yearNum,
      totalAmount: Number(totalAmount),
      dailyRecords,
      author: req.user.id
    });
    await report.save();
    res.status(201).json({ success: true, message: "Tạo báo cáo doanh thu thành công!", report });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const getRevenueReports = async (req, res) => {
  try {
    const reports = await RevenueReport.find({})
      .populate("author", "profile.name email")
      .sort({ createdAt: -1 });
    res.status(200).json({ success: true, reports });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const getRevenueReportById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "ID báo cáo không hợp lệ." });
    }
    const report = await RevenueReport.findById(id).populate("author", "profile.name email");
    if (!report) {
      return res.status(404).json({ success: false, message: "Không tìm thấy báo cáo." });
    }

    res.status(200).json({ success: true, report });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const exportRevenueCSV = async (req, res) => {
  try {
    const { month, year } = req.query;
    let query = { status: "đã thanh toán" };

    let safeMonth = null;
    let safeYear = null;
    if (year !== undefined && year !== "") {
      const parsedYear = Number(year);
      if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
        return res.status(400).json({ success: false, message: "Tham số năm (year) không hợp lệ (2000–2100)." });
      }
      safeYear = parsedYear;
    }
    if (month !== undefined && month !== "") {
      const parsedMonth = Number(month);
      if (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12) {
        return res.status(400).json({ success: false, message: "Tham số tháng (month) không hợp lệ (1–12)." });
      }
      safeMonth = parsedMonth;
    }

    if (safeMonth && safeYear) {
      const start = new Date(safeYear, safeMonth - 1, 1);
      const end = new Date(safeYear, safeMonth, 0, 23, 59, 59, 999);
      query.paidAt = { $gte: start, $lte: end };
    } else if (safeYear) {
      const start = new Date(safeYear, 0, 1);
      const end = new Date(safeYear, 11, 31, 23, 59, 59, 999);
      query.paidAt = { $gte: start, $lte: end };
    }

    const invoices = await Invoice.find(query)
      .populate("patientId", "profile.name profile.fullName email")
      .sort({ paidAt: 1 })
      .lean();

    // Chuẩn bị file CSV hỗ trợ tiếng Việt có dấu trong Excel (UTF-8 BOM)
    let csvContent = "\uFEFF";
    csvContent += "Mã hóa đơn,Tên bệnh nhân,Email,Phương thức thanh toán,Ngày thanh toán,Phí khám (VND),Phí chụp MRI (VND),Phí phân tích AI (VND),Tiền thuốc (VND),Phí khác (VND),Tổng cộng (VND)\n";

    let totalExam = 0;
    let totalMri = 0;
    let totalAi = 0;
    let totalDrug = 0;
    let totalOther = 0;
    let totalRevenue = 0;

    for (const invoice of invoices) {
      const patient = invoice.patientId;
      const patientName = patient?.profile?.fullName || patient?.profile?.name || "Bệnh nhân";
      const patientEmail = patient?.email || "";
      const paymentMethod = invoice.paymentMethod || "tiền mặt";
      const paidDate = invoice.paidAt ? new Date(invoice.paidAt).toLocaleDateString("vi-VN") : "";

      let exam = 0;
      let mri = 0;
      let ai = 0;
      let drug = 0;
      let other = 0;

      if (invoice.items && Array.isArray(invoice.items)) {
        for (const item of invoice.items) {
          if (item.isRefunded) continue;
          if (item.type === "exam") exam += item.amount;
          else if (item.type === "mri") mri += item.amount;
          else if (item.type === "ai") ai += item.amount;
          else if (item.type === "drug") drug += item.amount;
          else other += item.amount;
        }
      }

      const netAmount = Math.max(0, (Number(invoice.totalAmount) || 0) - (Number(invoice.refundAmount) || 0));

      totalExam += exam;
      totalMri += mri;
      totalAi += ai;
      totalDrug += drug;
      totalOther += other;
      totalRevenue += netAmount;

      // Ô bắt đầu bằng = + - @ bị Excel hiểu là công thức: thêm dấu nháy đơn trước, rồi bọc ngoặc kép
      const csvText = (value) => {
        const s = String(value ?? "");
        return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
      };
      const row = [
        invoice._id,
        csvText(patientName),
        csvText(patientEmail),
        csvText(paymentMethod),
        paidDate,
        exam,
        mri,
        ai,
        drug,
        other,
        netAmount
      ];
      csvContent += row.join(",") + "\n";
    }

    // Dòng tổng kết
    const summaryRow = [
      "TỔNG CỘNG",
      "",
      "",
      "",
      "",
      totalExam,
      totalMri,
      totalAi,
      totalDrug,
      totalOther,
      totalRevenue
    ];
    csvContent += summaryRow.join(",") + "\n";

    const filename = `Bao_cao_doanh_thu_${safeYear || "all"}_${safeMonth || "all"}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    return res.status(200).send(csvContent);

  } catch (error) {
    console.error("Lỗi exportRevenueCSV:", error);
    return res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const createDrugReport = async (req, res) => {
  try {
    const hospitalId = req.user.hospitalId || (await getPrimaryHospitalId());
    if (!hospitalId) {
      return res.status(404).json({ success: false, message: "Chưa khởi tạo hồ sơ bệnh viện trong hệ thống." });
    }
    const { month, year, items } = req.body;
    if (!month || !year || !items) {
      return res.status(400).json({ success: false, message: "Vui lòng điền đầy đủ các thông tin báo cáo." });
    }

    // ── Validate month và year ────────────────────────────────────────────────
    const monthNum = Number(month);
    const yearNum = Number(year);
    if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) {
      return res.status(400).json({ success: false, message: "Tháng báo cáo phải từ 1 đến 12." });
    }
    if (!Number.isInteger(yearNum) || yearNum < 2020 || yearNum > 2100) {
      return res.status(400).json({ success: false, message: "Năm báo cáo phải từ 2020 đến 2100." });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: "Danh sách thuốc không được để trống." });
    }
    // ─────────────────────────────────────────────────────────────────────────

    const report = new DrugReport({
      hospitalId,
      month: monthNum,
      year: yearNum,
      items,
      author: req.user.id
    });
    await report.save();
    res.status(201).json({ success: true, message: "Tạo báo cáo sử dụng thuốc thành công!", report });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const getDrugReports = async (req, res) => {
  try {
    const reports = await DrugReport.find({})
      .populate("author", "profile.name email")
      .sort({ createdAt: -1 });
    res.status(200).json({ success: true, reports });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

export const getDrugReportById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "ID báo cáo không hợp lệ." });
    }
    const report = await DrugReport.findById(id).populate("author", "profile.name email");
    if (!report) {
      return res.status(404).json({ success: false, message: "Không tìm thấy báo cáo." });
    }

    res.status(200).json({ success: true, report });
  } catch (error) {
    res.status(500).json({ success: false, message: "Lỗi máy chủ: " + error.message });
  }
};

// ─── System Operations: Monitoring & SLA Alerts (Single-Hospital) ────────────
