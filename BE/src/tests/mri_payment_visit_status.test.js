import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncVisitAfterPayment, CLOSABLE_ON_PAYMENT_STATUSES } from "../modules/billing/prescriptionBilling.service.js";

const makeVisit = (status) => ({
  _id: "visit_1",
  status,
  invoiceId: null,
  savedCount: 0,
  async save() {
    this.savedCount += 1;
    return this;
  },
});

describe("Paying MRI / pre-completion invoice does not prematurely close Visit", () => {
  it("preserves active clinical and MRI waiting/scanning statuses when payment completes", async () => {
    const activeStatuses = [
      "đang chờ",
      "đang khám",
      "chờ chụp",
      "chờ chụp lại",
      "chờ chụp sau phẫu thuật",
      "đang chụp",
      "chờ kết quả AI",
      "lỗi AI",
      "chờ bác sĩ đọc",
      "chờ hội chẩn",
      "tái khám định kỳ",
    ];

    for (const status of activeStatuses) {
      assert.equal(CLOSABLE_ON_PAYMENT_STATUSES.includes(status), false);
      const visit = makeVisit(status);
      const closed = await syncVisitAfterPayment(visit, "inv_mri_123");
      assert.equal(closed, false, `Status '${status}' must not close on payment`);
      assert.equal(visit.status, status, `Status '${status}' must stay unchanged for KTV/doctor queue`);
      assert.equal(visit.invoiceId, "inv_mri_123");
      assert.equal(visit.savedCount, 1);
    }
  });

  it("closes visit to 'đã đóng' when visit is already in a closable status", async () => {
    for (const status of ["hoàn tất", "chờ nhập viện", "no_show"]) {
      const visit = makeVisit(status);
      const closed = await syncVisitAfterPayment(visit, "inv_final_456");
      assert.equal(closed, true);
      assert.equal(visit.status, "đã đóng");
      assert.equal(visit.invoiceId, "inv_final_456");
      assert.equal(visit.savedCount, 1);
    }
  });
});

