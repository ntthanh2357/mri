import "dotenv/config";
import mongoose from "mongoose";
import { connectDB } from "../src/config/db.js";
import { reconcileStorageInventory } from "../src/services/storage/storageReconcile.service.js";

const args = new Set(process.argv.slice(2));
const heal = args.has("--heal");
const checkDrive = !args.has("--no-drive");
const scanOrphans = !args.has("--no-orphans");

async function verifyStorage() {
  console.log("===============================================================================");
  console.log("🏥 ĐỐI CHIẾU & TỰ PHỤC HỒI KHO LƯU TRỮ HYBRID PACS (LOCAL AES-256-GCM ↔ DRIVE)");
  console.log(`   Chế độ: ${heal ? "ĐỐI CHIẾU + TỰ PHỤC HỒI (--heal)" : "CHỈ KIỂM TRA (thêm --heal để tự phục hồi)"}`);
  console.log("===============================================================================\n");

  await connectDB();

  const report = await reconcileStorageInventory({
    heal,
    checkDrive,
    scanOrphans,
    limit: 5000,
    performedBy: "cli-verify-storage",
  });

  console.log("===============================================================================");
  console.log("📋 BẢNG BÁO CÁO NGHIỆM THU TOÀN VẸN & ĐỐI CHIẾU DỮ LIỆU");
  console.log("===============================================================================");
  console.log(`• Tổng số tệp y khoa đã quét        : ${report.totalChecked}`);
  console.log(`• Bản chính Local toàn vẹn (AES/SHA): ${report.verifiedOk}`);
  console.log(`• Đã tự phục hồi từ Google Drive    : ${report.healedFromDrive}`);
  console.log(`• Đã xếp hàng đồng bộ bù lên Drive  : ${report.driveResyncQueued}`);
  console.log(`• Bỏ qua Drive do bệnh nhân rút đồng ý: ${report.driveSkippedConsent}`);
  console.log(`• Mất ở cả Local và Drive (CRITICAL): ${report.missingBoth}`);
  console.log(`• Hỏng/Lệch hash không cứu được     : ${report.corruptedUnrecoverable}`);
  console.log(`• Tệp mồ côi trên đĩa (chỉ báo cáo) : ${report.orphanFilesCount}`);
  console.log("===============================================================================");

  if (report.incidents.length > 0) {
    console.log("\nChi tiết sự cố / hành động phục hồi:");
    for (const inc of report.incidents) {
      console.log(`  - [${inc.issue}] ${inc.fileName} (${inc.fileId}) → ${inc.action}${inc.reason ? ` (${inc.reason})` : ""}`);
    }
  }

  if (report.healthy) {
    console.log("\n🎉 KẾT LUẬN: HỆ THỐNG LƯU TRỮ ĐẠT CHUẨN TOÀN VẸN 100%!");
  } else {
    console.warn("\n⚠️ CẢNH BÁO: Có tệp bị mất/hỏng ở cả hai nơi; kiểm tra SIEM & bản sao lưu CSDL ngay!");
  }

  await mongoose.disconnect();
  process.exit(report.healthy ? 0 : 1);
}

verifyStorage().catch((err) => {
  console.error("Lỗi script verifyStorage:", err);
  process.exit(1);
});
