import { Invoice } from "./models/invoice.model.js";
import { getPayOSLink, setLinkStatus, markInvoicePaidByPayOS, payosConfigured } from "./payosLink.util.js";

// Đối soát nền: hỏi PayOS các mã VietQR gần đây chưa "đã trả" — bắt tiền về khi màn QR đã đóng / webhook không tới
const LOOKBACK_HOURS = 48;
const RECONCILE_BATCH_LIMIT = 50;
const RECONCILE_CONCURRENCY = 5;

const reconcileSingleInvoice = async (invoice, since) => {
  let sawPaid = false;
  let paidCount = 0;
  for (const link of invoice.payosLinks.filter((l) => l.createdAt >= since && l.status !== "PAID" && l.status !== "UNDERPAID")) {
    const remote = await getPayOSLink(link.orderCode);
    if (remote.status === "PAID") {
      sawPaid = true;
      const result = await markInvoicePaidByPayOS(invoice, "Reconcile", link.orderCode, remote.amountPaid);
      if (result === true) paidCount += 1;
    } else {
      setLinkStatus(invoice, link.orderCode, remote.status);
    }
  }
  if (!sawPaid && invoice.isModified()) await invoice.save();
  return paidCount;
};

export const runPayOSReconcileJob = async () => {
  if (!payosConfigured()) return;
  try {
    const since = new Date(Date.now() - LOOKBACK_HOURS * 3600 * 1000);
    // Job chạy ngoài ngữ cảnh người dùng → bỏ qua plugin tenancy (chỉ đọc mã đơn & cập nhật đúng hóa đơn của mã đó)
    const invoices = await Invoice.find({
      payosLinks: { $elemMatch: { createdAt: { $gte: since }, status: { $ne: "PAID" } } },
    })
      .sort({ updatedAt: 1 })
      .limit(RECONCILE_BATCH_LIMIT)
      ;

    let paid = 0;
    for (let i = 0; i < invoices.length; i += RECONCILE_CONCURRENCY) {
      const chunk = invoices.slice(i, i + RECONCILE_CONCURRENCY);
      const results = await Promise.allSettled(chunk.map((inv) => reconcileSingleInvoice(inv, since)));
      for (const r of results) {
        if (r.status === "fulfilled") paid += r.value;
      }
    }
    if (paid) console.log(`[PayOS Reconcile] Ghi nhận ${paid} khoản VietQR về muộn.`);
  } catch (err) {
    console.warn("[PayOS Reconcile] Lỗi đối soát:", err.message);
  }
};
