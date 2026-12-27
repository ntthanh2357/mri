import test from "node:test";
import assert from "node:assert/strict";
import { addBusinessDays, computeDsarDeadlines } from "../../modules/emr/models/dsarRequest.model.js";

test("addBusinessDays bỏ qua Thứ 7 và Chủ nhật đúng chuẩn (Thứ 6 + 2 ngày làm việc = Thứ 3)", () => {
  // 2026-12-25 là Thứ 6
  const friday = new Date("2026-12-25T09:00:00.000Z");
  const due = addBusinessDays(friday, 2);
  // Thứ 7 (26) & CN (27) bỏ qua → Thứ 2 (28) = +1, Thứ 3 (29) = +2
  assert.equal(due.toISOString().slice(0, 10), "2026-12-29");
});

test("computeDsarDeadlines trả đúng mốc thời hạn Điều 5 NĐ 356/2025/NĐ-CP", () => {
  const start = new Date("2026-12-21T08:00:00.000Z"); // Thứ 2
  const exp = computeDsarDeadlines("export_data", start);
  const rect = computeDsarDeadlines("rectify_data", start);
  const restr = computeDsarDeadlines("restrict_processing", start);
  const del = computeDsarDeadlines("delete_account", start);

  assert.equal(exp.acknowledgeDueAt.toISOString().slice(0, 10), "2026-12-23");
  assert.equal(exp.completionDays, 10);
  assert.equal(rect.completionDays, 10);
  assert.equal(restr.completionDays, 15);
  assert.equal(del.completionDays, 20);
  assert.equal(del.completionDueAt.getTime() - start.getTime(), 20 * 24 * 60 * 60 * 1000);
});

