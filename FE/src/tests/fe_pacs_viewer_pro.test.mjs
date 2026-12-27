import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildTumorTimeline,
  estimateRoiMeasurementsMm,
  calculateAbc2VolumeCm3,
  evaluateSliceQualityGate,
  mapSyncedSliceIndex,
  applyWindowLevelDrag,
  buildFhirDiagnosticBundle,
  computeOrientationLabel,
  buildRoiTagCounterTransform,
} from '../utils/pacsViewerMath.js';
import { resolveDicomHighBit } from '../utils/dicomParser.js';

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

console.log('\n=== FE PACS VIEWER PRO (TDD) ===');

test('buildTumorTimeline xác định đúng số lát có u, lát u lớn nhất (peakSliceIdx) và lát nghi ngờ', () => {
  const slices = [
    { sliceIndex: 1, globalSliceIndex: 0, imageUrl: '/u/s1.png' },
    { sliceIndex: 2, globalSliceIndex: 1, imageUrl: '/u/s2.png' },
    { sliceIndex: 3, globalSliceIndex: 2, imageUrl: '/u/s3.png' },
    { sliceIndex: 4, globalSliceIndex: 3, imageUrl: '/u/s4.png' },
  ];
  const overlays = [
    { sliceIndex: 0, className: 'notumor', confidence: 0.96, boundingBox: null },
    { sliceIndex: 1, className: 'glioma', confidence: 0.62, boundingBox: { x: 0.3, y: 0.3, width: 0.1, height: 0.1 } },
    { sliceIndex: 2, className: 'glioma', confidence: 0.94, boundingBox: { x: 0.25, y: 0.25, width: 0.25, height: 0.2 } },
    { sliceIndex: 3, className: 'notumor', confidence: 0.98, boundingBox: null },
  ];
  const res = buildTumorTimeline(slices, overlays);
  assert.strictEqual(res.items.length, 4);
  assert.strictEqual(res.tumorSliceCount, 2);
  assert.strictEqual(res.peakSliceIdx, 2);
  assert.strictEqual(res.lowConfidenceCount, 1);
  assert.strictEqual(res.items[0].hasTumor, false);
  assert.strictEqual(res.items[2].hasTumor, true);
});

test('estimateRoiMeasurementsMm quy đổi đúng khung ROI chuẩn hóa sang mm theo PixelSpacing và thể tích ABC/2', () => {
  const box = { x: 0.2, y: 0.2, width: 0.1, height: 0.08 }; // 51.2px x 40.96px trên ảnh 512x512
  const res = estimateRoiMeasurementsMm({
    box,
    naturalSize: { width: 512, height: 512 },
    pixelSpacing: [0.5, 0.5],
    sliceThickness: 3.0,
    tumorSliceCount: 5,
  });
  assert.strictEqual(res.d1Mm, 25.6);
  assert.strictEqual(res.d2Mm, 20.5);
  assert.strictEqual(res.d3Mm, 15.0);
  // ABC/2 = (25.6 * 20.5 * 15) / 2000 = 3.936 -> 3.94 cm3
  assert.strictEqual(res.volumeCm3, 3.94);

  // Kiểm chứng chuẩn DICOM (0028,0030) PixelSpacing = [rowSpacing (Y), colSpacing (X)] với ảnh bất đẳng hướng
  const aniso = estimateRoiMeasurementsMm({
    box: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 }, // 50px x 50px trên ảnh 500x500
    naturalSize: { width: 500, height: 500 },
    pixelSpacing: [0.4, 0.8], // Y=0.4mm -> 20mm, X=0.8mm -> 40mm
    sliceThickness: 2.0,
    tumorSliceCount: 2,
  });
  assert.strictEqual(aniso.d1Mm, 40.0);
  assert.strictEqual(aniso.d2Mm, 20.0);
});

test('calculateAbc2VolumeCm3 xử lý an toàn đầu vào 0 hoặc âm', () => {
  assert.strictEqual(calculateAbc2VolumeCm3(0, 20, 10), 0);
  assert.strictEqual(calculateAbc2VolumeCm3(-5, 20, 10), 0);
  assert.strictEqual(calculateAbc2VolumeCm3(20, 20, 20), 4);
});

test('evaluateSliceQualityGate cảnh báo độ phân giải thấp và độ tin cậy AI < 70%', () => {
  const ok = evaluateSliceQualityGate({ className: 'glioma', confidence: 0.92 }, { width: 512, height: 512 });
  assert.strictEqual(ok.level, 'ok');
  assert.strictEqual(ok.warnings.length, 0);

  const warn = evaluateSliceQualityGate({ className: 'meningioma', confidence: 0.58 }, { width: 96, height: 96 });
  assert.strictEqual(warn.level, 'warning');
  assert.strictEqual(warn.warnings.length, 2);
});

test('mapSyncedSliceIndex ánh xạ đồng bộ tỷ lệ lát cắt giữa 2 chuỗi xung khác số lát', () => {
  assert.strictEqual(mapSyncedSliceIndex(0, 10, 20), 0);
  assert.strictEqual(mapSyncedSliceIndex(9, 10, 20), 19);
  assert.strictEqual(mapSyncedSliceIndex(5, 11, 21), 10);
  assert.strictEqual(mapSyncedSliceIndex(0, 1, 5), 0);
});

test('applyWindowLevelDrag điều chỉnh WW/WL & brightness/contrast mượt trong biên an toàn', () => {
  const start = { ww: 80, wl: 40, brightness: 100, contrast: 105 };
  const dragged = applyWindowLevelDrag(start, 40, -20);
  assert.ok(dragged.ww > start.ww && dragged.contrast > start.contrast);
  assert.ok(dragged.wl > start.wl && dragged.brightness > start.brightness);
  // Kiểm tra kẹp biên cực đại không bị NaN hay âm
  const clamped = applyWindowLevelDrag(start, -9999, 9999);
  assert.ok(clamped.ww >= 10 && clamped.brightness >= 40 && clamped.contrast >= 50);
});

test('buildFhirDiagnosticBundle xuất đúng chuẩn HL7 FHIR R4 Bundle (ImagingStudy + Observation RANO/ABC2 + DiagnosticReport)', () => {
  const bundle = buildFhirDiagnosticBundle({
    studyId: 'STUDY_001',
    patientName: 'Nguyễn Minh Khang',
    medicalId: 'BNE2E001',
    seriesType: 'T1C+',
    sliceCount: 5,
    aiClassName: 'glioma',
    aiConfidence: 0.94,
    measurements: { d1Mm: 25.6, d2Mm: 20.5, d3Mm: 15.0, crossProductMm2: 524.8, volumeCm3: 3.94 },
    rano: { category: 'PD', changePercent: 25.0, isPseudoprogressionSuspected: false },
    conclusion: 'Nghi ngờ u thần kinh đệm thùy trán phải.',
  });
  assert.strictEqual(bundle.resourceType, 'Bundle');
  assert.strictEqual(bundle.type, 'collection');
  const types = bundle.entry.map((e) => e.resource.resourceType);
  assert.ok(types.includes('Patient'));
  assert.ok(types.includes('ImagingStudy'));
  assert.ok(types.includes('DiagnosticReport'));
  assert.ok(types.includes('Observation'));
  const volObs = bundle.entry.find((e) => e.resource?.code?.coding?.[0]?.code === 'ABC2-VOLUME');
  assert.strictEqual(volObs.resource.valueQuantity.value, 3.94);
  assert.strictEqual(volObs.resource.valueQuantity.unit, 'cm3');
  // Không bao giờ sinh ID chứa dấu '/' khi thiếu medicalId ('N/A')
  const naBundle = buildFhirDiagnosticBundle({ studyId: 'STUDY/01', medicalId: 'N/A' });
  const naStudy = naBundle.entry.find((e) => e.resource.resourceType === 'ImagingStudy').resource;
  assert.strictEqual(naStudy.subject.reference, 'Patient/unknown');
  assert.ok(!naStudy.id.includes('/'));

  // Kiểm chứng chuẩn DICOM UID hợp lệ (chỉ số và dấu chấm), modality CT và chế độ ẩn danh PHI
  const ctBundle = buildFhirDiagnosticBundle({
    studyId: '65a3f1234567890abcdef123',
    modality: 'CT',
    seriesCount: 2,
    patientName: 'Trần Văn A',
    medicalId: 'BN999',
    deidentify: true,
  });
  const ctStudy = ctBundle.entry.find((e) => e.resource.resourceType === 'ImagingStudy').resource;
  const ctPat = ctBundle.entry.find((e) => e.resource.resourceType === 'Patient').resource;
  assert.strictEqual(ctStudy.modality[0].code, 'CT');
  assert.strictEqual(ctStudy.numberOfSeries, 2);
  assert.match(ctStudy.series[0].uid, /^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))*$/);
  assert.strictEqual(ctPat.name[0].text, '[ANONYMIZED]');
  assert.strictEqual(ctStudy.subject.reference, 'Patient/ANON');
});

test('computeOrientationLabel cập nhật nhãn giải phẫu động theo góc xoay, lật ngang, mặt phẳng và vector IOP chuẩn LPS', () => {
  assert.strictEqual(computeOrientationLabel({ rotationDeg: 0, flipH: false, seriesType: 'T2_FLAIR', imageOrientationPatient: [1, 0, 0, 0, 1, 0] }), 'R — L | A — P');
  assert.strictEqual(computeOrientationLabel({ rotationDeg: 0, flipH: true, seriesType: 'T2_FLAIR', imageOrientationPatient: [1, 0, 0, 0, 1, 0] }), 'L — R | A — P');
  assert.strictEqual(computeOrientationLabel({ rotationDeg: 90, flipH: false, seriesType: 'T2_FLAIR', imageOrientationPatient: [1, 0, 0, 0, 1, 0] }), 'P — A | R — L');
  assert.strictEqual(computeOrientationLabel({ rotationDeg: 0, flipH: false, seriesType: 'T2_CORONAL', hasIop: false }), 'R — L | S — I (Ước lượng)');
  // Chống nhầm lẫn trái/phải lâm sàng: ảnh đảo chiều LR theo vector IOP [-1,0,0, 0,1,0]
  assert.strictEqual(computeOrientationLabel({ rotationDeg: 0, flipH: false, seriesType: 'T1_FLAIR', imageOrientationPatient: [-1, 0, 0, 0, 1, 0] }), 'L — R | A — P');
  // Ảnh Sagittal thật theo IOP [0,1,0, 0,0,-1] dù seriesType không chứa chữ SAG
  assert.strictEqual(computeOrientationLabel({ rotationDeg: 0, flipH: false, seriesType: 'T1_FLAIR', imageOrientationPatient: [0, 1, 0, 0, 0, -1] }), 'A — P | S — I');
  // Lát cắt nghiêng (oblique) phải giữ cảnh báo (Ước lượng)
  assert.strictEqual(computeOrientationLabel({ rotationDeg: 0, flipH: false, seriesType: 'T1_FLAIR', imageOrientationPatient: [0.7, 0.7, 0, 0, 0, -1] }), 'R — L | S — I (Ước lượng)');
  // Kết hợp xoay 90° + lật ngang màn hình: sau xoay 90° là P—A | R—L, lật ngang thành A—P | R—L
  assert.strictEqual(computeOrientationLabel({ rotationDeg: 90, flipH: true, seriesType: 'T2_FLAIR', imageOrientationPatient: [1, 0, 0, 0, 1, 0] }), 'A — P | R — L');
});

test('DicomWebViewer đặt scaleX trước rotate trong canvasTransforms để khớp thứ tự tính computeOrientationLabel', () => {
  const src = fs.readFileSync(path.join(__dirname, '../components/DicomWebViewer.js'), 'utf8');
  const idxFlip = src.indexOf('if (flipH) list.push({ scaleX: -1 });');
  const idxRot = src.indexOf('if (rotationDeg) list.push({ rotate: `${rotationDeg}deg` });');
  assert.ok(idxFlip > 0 && idxRot > 0 && idxFlip < idxRot, 'Trong CSS/RN transform (phải-sang-trái), scaleX phải đặt trước rotate để xoay trước rồi lật ngang màn hình');
  assert.ok(src.includes('roiTagCounterTransform'), 'Thiếu counter-transform giữ thẳng chữ nhãn AI ROI');
  assert.ok(src.includes('panOffset') && src.includes('panDragRef'), 'Thiếu kéo Pan X/Y khi phóng to Zoom > 100%');
  assert.ok(src.includes('deidentifyExport') && src.includes('Share.share'), 'Thiếu công tắc Ẩn danh PHI và xuất FHIR R4 trên Mobile');
});

test('buildRoiTagCounterTransform triệt tiêu chính xác ma trận xoay + lật về ma trận đơn vị I trên mọi góc 0/90/180/270 × flipH', () => {
  const applyTransforms = (vec, list) => {
    // CSS/RN áp dụng từ phải sang trái
    let [x, y] = vec;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const t = list[i];
      if (t.scaleX === -1) {
        x = -x;
      } else if (typeof t.rotate === 'string') {
        const deg = Number(t.rotate.replace('deg', ''));
        const rad = (deg * Math.PI) / 180;
        const c = Math.round(Math.cos(rad));
        const s = Math.round(Math.sin(rad));
        const nx = c * x - s * y;
        const ny = s * x + c * y;
        x = nx;
        y = ny;
      }
    }
    return [x === 0 ? 0 : x, y === 0 ? 0 : y];
  };

  for (const rotationDeg of [0, 90, 180, 270]) {
    for (const flipH of [false, true]) {
      const parent = [];
      if (flipH) parent.push({ scaleX: -1 });
      if (rotationDeg) parent.push({ rotate: `${rotationDeg}deg` });
      const child = buildRoiTagCounterTransform({ rotationDeg, flipH });
      // M_parent * (M_child * v) phải bằng chính v
      const e1 = applyTransforms(applyTransforms([1, 0], child), parent);
      const e2 = applyTransforms(applyTransforms([0, 1], child), parent);
      assert.deepStrictEqual(e1, [1, 0], `e1 failed for rot=${rotationDeg}, flipH=${flipH}`);
      assert.deepStrictEqual(e2, [0, 1], `e2 failed for rot=${rotationDeg}, flipH=${flipH}`);
    }
  }
});

test('DicomWebViewer tích hợp đầy đủ Cine Loop, Xoay/Lật, Heatmap Opacity, Tumor Timeline, Auto-Measure ABC/2, Sync Scroll, Hotkeys, W/L Drag & FHIR R4', () => {
  const src = fs.readFileSync(path.join(__dirname, '../components/DicomWebViewer.js'), 'utf8');
  for (const token of [
    'buildTumorTimeline',
    'estimateRoiMeasurementsMm',
    'calculateAbc2VolumeCm3',
    'evaluateSliceQualityGate',
    'mapSyncedSliceIndex',
    'applyWindowLevelDrag',
    'buildFhirDiagnosticBundle',
    'studyUID:',
    'seriesUID:',
    'modality:',
    'seriesCount:',
    'cinePlaying',
    'heatmapOpacity',
    'Tới lát u lớn nhất',
    'Tự đo từ khung ROI (mm)',
    'Thể tích u (ABC/2)',
    'Xuất FHIR R4',
    'rotationDeg',
    'flipH',
  ]) {
    assert.ok(src.includes(token), `Thiếu tích hợp ${token} trong DicomWebViewer.js`);
  }
});

test('resolveDicomHighBit tránh lỗi Number(null)===0 và giữ đúng MSB-aligned highBit', () => {
  // Missing/null/empty highBit must default to bitsStored - 1 (not 0)
  assert.strictEqual(resolveDicomHighBit({ bitsAllocated: 16, bitsStored: 12, highBit: null }), 11);
  assert.strictEqual(resolveDicomHighBit({ bitsAllocated: 16, bitsStored: 12, highBit: undefined }), 11);
  assert.strictEqual(resolveDicomHighBit({ bitsAllocated: 16, bitsStored: 12, highBit: '' }), 11);
  assert.strictEqual(resolveDicomHighBit({ bitsAllocated: 16, bitsStored: 16, highBit: null }), 15);
  // Explicit MSB-aligned 12-bit stored in 16-bit container (highBit=15 -> shiftRight=4)
  assert.strictEqual(resolveDicomHighBit({ bitsAllocated: 16, bitsStored: 12, highBit: 15 }), 15);
  // Out-of-range clamp
  assert.strictEqual(resolveDicomHighBit({ bitsAllocated: 16, bitsStored: 12, highBit: 99 }), 15);
  assert.strictEqual(resolveDicomHighBit({ bitsAllocated: 16, bitsStored: 12, highBit: 3 }), 11);
});

test('DicomViewerScreen áp dụng giới hạn 100MB/tệp trước khi đọc arrayBuffer', () => {
  const viewerScreenSrc = fs.readFileSync(path.join(__dirname, '../screens/DicomViewerScreen.js'), 'utf8');
  assert.ok(viewerScreenSrc.includes('MAX_LOCAL_FILE_BYTES = 100 * 1024 * 1024'), 'Thiếu hằng số giới hạn 100 MB/tệp');
  assert.ok(
    viewerScreenSrc.indexOf('MAX_LOCAL_FILE_BYTES') < viewerScreenSrc.indexOf('parseLocalDicomOrImageFile('),
    'Giới hạn 100 MB phải được kiểm tra trước khi gọi parseLocalDicomOrImageFile'
  );
});

console.log(`\nSUMMARY: ${passed}/${passed + failed} PACS VIEWER PRO TESTS PASSED`);
if (failed > 0) process.exit(1);
