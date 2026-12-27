import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeTumorClass,
  getTumorTreatmentGuideline,
  inferTumorClassFromText,
  buildPersonalizedGuidelineNotes,
  TUMOR_TREATMENT_GUIDELINES,
} from '../utils/tumorTreatmentGuidelines.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
let failed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ PASS: ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`  ✖ FAIL: ${name}\n    ${e.message}`);
  }
};

console.log('\n=== FE TUMOR TREATMENT GUIDELINES (CDSS — NCCN/EANO) ===');

test('normalizeTumorClass chuẩn hóa đúng 4 lớp u não (Anh + Việt)', () => {
  assert.strictEqual(normalizeTumorClass('Glioma'), 'glioma');
  assert.strictEqual(normalizeTumorClass('u thần kinh đệm'), 'glioma');
  assert.strictEqual(normalizeTumorClass('Meningioma'), 'meningioma');
  assert.strictEqual(normalizeTumorClass('U màng não'), 'meningioma');
  assert.strictEqual(normalizeTumorClass('pituitary_tumor'), 'pituitary');
  assert.strictEqual(normalizeTumorClass('U tuyến yên'), 'pituitary');
  assert.strictEqual(normalizeTumorClass('No Tumor'), 'notumor');
  assert.strictEqual(normalizeTumorClass('unknown_xyz'), null);
});

test('inferTumorClassFromText nhận diện loại u từ chẩn đoán lâm sàng tiếng Việt', () => {
  assert.strictEqual(inferTumorClassFromText('Glioblastoma nghi ngờ độ IV thùy trán phải'), 'glioma');
  assert.strictEqual(inferTumorClassFromText('Theo dõi u màng não nền sọ Simpson II'), 'meningioma');
  assert.strictEqual(inferTumorClassFromText('U tuyến yên chèn ép giao thoa thị giác'), 'pituitary');
  assert.strictEqual(inferTumorClassFromText('Đau đầu thông thường, không thấy u'), 'notumor');
});

test('getTumorTreatmentGuideline trả đủ phác đồ thực tế (NCCN/EANO), xét nghiệm cần làm, theo dõi & cảnh báo đỏ cho từng loại u', () => {
  for (const key of ['glioma', 'meningioma', 'pituitary', 'notumor']) {
    const g = getTumorTreatmentGuideline(key);
    assert.ok(g, `Thiếu phác đồ cho ${key}`);
    assert.ok(g.title && g.source && g.disclaimer);
    assert.ok(Array.isArray(g.workup) && g.workup.length >= 1);
    assert.ok(Array.isArray(g.protocols) && g.protocols.length >= 1);
    assert.ok(Array.isArray(g.supportiveCare) && g.supportiveCare.length >= 1, `Thiếu supportiveCare cho ${key}`);
    assert.ok(Array.isArray(g.specialCases) && g.specialCases.length >= 1, `Thiếu specialCases cho ${key}`);
    assert.ok(Array.isArray(g.references) && g.references.length >= 1, `Thiếu references kiểm chứng cho ${key}`);
    assert.ok(Array.isArray(g.followUp) && g.followUp.length >= 1);
  }
  assert.ok(TUMOR_TREATMENT_GUIDELINES.glioma.protocols.some((p) => /60 Gy.*75 mg\/m²/i.test(p.detail)));
  assert.ok(TUMOR_TREATMENT_GUIDELINES.glioma.supportiveCare.some((s) => /PJP|CBC/i.test(s.detail)));
  assert.ok(TUMOR_TREATMENT_GUIDELINES.meningioma.protocols.some((p) => /12–16 Gy|59\.4–60 Gy/i.test(p.detail)));
  assert.ok(TUMOR_TREATMENT_GUIDELINES.pituitary.protocols.some((p) => /0\.25–0\.5 mg|xoang bướm/i.test(p.detail)));
  assert.ok(TUMOR_TREATMENT_GUIDELINES.pituitary.supportiveCare.some((s) => /Desmopressin|SIADH/i.test(s.detail)));
});

test('buildPersonalizedGuidelineNotes cá thể hóa đúng theo tuổi ≥70, KPS <60, thai kỳ, đái tháo đường, kích thước u d1Mm, eGFR <45 và dị ứng', () => {
  const elderlyGlioma = buildPersonalizedGuidelineNotes('glioma', { age: 74, d1Mm: 35, egfr: 38, allergies: ['Penicillin'], hasDiabetes: true });
  assert.ok(elderlyGlioma.some((n) => /40 Gy|cao tuổi/i.test(n.text)), 'Thiếu cảnh báo xạ trị giảm phân liều cho Glioma ≥70 tuổi');
  assert.ok(elderlyGlioma.some((n) => /eGFR/i.test(n.text)), 'Thiếu cảnh báo thận eGFR <45');
  assert.ok(elderlyGlioma.some((n) => /Penicillin/i.test(n.text)), 'Thiếu cảnh báo dị ứng thuốc');
  assert.ok(elderlyGlioma.some((n) => /Đái tháo đường|Dexamethasone/i.test(n.text)), 'Thiếu cảnh báo tăng đường huyết do Dexamethasone');

  const pregnantPituitary = buildPersonalizedGuidelineNotes('pituitary', { age: 29, isPregnant: true, d1Mm: 12 });
  assert.ok(pregnantPituitary.some((n) => /NGỪNG Cabergoline/i.test(n.text)), 'Thiếu cảnh báo ngừng Cabergoline khi mang thai');
  assert.ok(pregnantPituitary.some((n) => /Macroadenoma|thị trường/i.test(n.text)), 'Thiếu cảnh báo Macroadenoma ≥10mm');

  const smallMeningioma = buildPersonalizedGuidelineNotes('meningioma', { age: 52, d1Mm: 18 });
  assert.ok(smallMeningioma.some((n) => /< 30 mm|theo dõi chủ động/i.test(n.text)), 'Thiếu gợi ý theo dõi cho Meningioma <30mm');
});

test('ImagingResultScreen & EMRDashboardScreen tích hợp TumorTreatmentGuidelineCard', () => {
  const imgSrc = fs.readFileSync(path.join(__dirname, '../screens/ImagingResultScreen.js'), 'utf8');
  const emrSrc = fs.readFileSync(path.join(__dirname, '../screens/EMRDashboardScreen.jsx'), 'utf8');
  assert.ok(imgSrc.includes('TumorTreatmentGuidelineCard'), 'ImagingResultScreen chưa tích hợp TumorTreatmentGuidelineCard');
  assert.ok(emrSrc.includes('TumorTreatmentGuidelineCard'), 'EMRDashboardScreen chưa tích hợp TumorTreatmentGuidelineCard');
});

console.log(`\nSUMMARY: ${passed}/${passed + failed} TUMOR GUIDELINE TESTS PASSED`);
if (failed > 0) process.exit(1);

