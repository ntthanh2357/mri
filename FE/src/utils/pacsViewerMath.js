/**
 * Pure PACS Workstation math & AI timeline helpers (Web + Native + Unit-testable).
 * - AI Tumor Timeline + Peak Slice finder
 * - Physical mm ruler estimation from DICOM PixelSpacing + ABC/2 tumor volume (cm³)
 * - Slice Image Quality & AI Uncertainty Gate
 * - Synchronized dual-viewport stack scroll mapping
 */

const normalizeUrlKey = (u) => String(u || '').split(/[?#]/)[0];

const normalizeConfidence = (raw) => {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1 ? Math.min(1, n / 100) : Math.min(1, n);
};

export const calculateAbc2VolumeCm3 = (d1Mm, d2Mm, d3Mm) => {
  const a = Number(d1Mm);
  const b = Number(d2Mm);
  const c = Number(d3Mm);
  if (![a, b, c].every(Number.isFinite) || a <= 0 || b <= 0 || c <= 0) return 0;
  return Math.round(((a * b * c) / 2000) * 100) / 100;
};

export const buildTumorTimeline = (slices = [], overlays = []) => {
  const byIdx = new Map();
  const byUrl = new Map();
  for (const ov of overlays || []) {
    if (typeof ov?.sliceIndex === 'number') byIdx.set(ov.sliceIndex, ov);
    const key = normalizeUrlKey(ov?.imageUrl);
    if (key) byUrl.set(key, ov);
  }

  let peakSliceIdx = -1;
  let peakScore = -1;
  let tumorSliceCount = 0;
  let lowConfidenceCount = 0;

  const items = (slices || []).map((slice, idx) => {
    const gIdx = typeof slice?.globalSliceIndex === 'number' ? slice.globalSliceIndex : idx;
    const ov = byIdx.get(gIdx) || byUrl.get(normalizeUrlKey(slice?.imageUrl)) || null;
    const cls = String(ov?.className || ov?.class_name || '').toLowerCase();
    const box = ov?.boundingBox || ov?.bounding_box || null;
    const hasTumor = Boolean(cls && cls !== 'notumor' && cls !== 'no_tumor' && cls !== 'normal');
    const conf = normalizeConfidence(ov?.confidence);
    const boxW = Number(box?.width ?? box?.w ?? 0);
    const boxH = Number(box?.height ?? box?.h ?? 0);
    const boxArea = boxW > 0 && boxH > 0 ? boxW * boxH : 0;

    if (hasTumor) {
      tumorSliceCount += 1;
      // Peak slice ưu tiên diện tích khung ROI lớn nhất, sau đó tới độ tin cậy AI
      const score = boxArea > 0 ? boxArea * 10 + conf : conf;
      if (score > peakScore) {
        peakScore = score;
        peakSliceIdx = idx;
      }
      if (conf > 0 && conf < 0.7) {
        lowConfidenceCount += 1;
      }
    }

    return {
      sliceIdx: idx,
      globalSliceIndex: gIdx,
      className: cls || null,
      hasTumor,
      confidence: conf,
      boxArea,
    };
  });

  return { items, peakSliceIdx, tumorSliceCount, lowConfidenceCount };
};

export const estimateRoiMeasurementsMm = ({
  box,
  naturalSize = { width: 512, height: 512 },
  pixelSpacing = [0.5, 0.5],
  sliceThickness = 3.0,
  tumorSliceCount = 1,
}) => {
  if (!box || typeof box !== 'object') {
    return { d1Mm: 0, d2Mm: 0, d3Mm: 0, volumeCm3: 0 };
  }
  const wNorm = Number(box.width ?? box.w ?? 0);
  const hNorm = Number(box.height ?? box.h ?? 0);
  if (!Number.isFinite(wNorm) || !Number.isFinite(hNorm) || wNorm <= 0 || hNorm <= 0) {
    return { d1Mm: 0, d2Mm: 0, d3Mm: 0, volumeCm3: 0 };
  }

  const natW = Number(naturalSize?.width) > 0 ? Number(naturalSize.width) : 512;
  const natH = Number(naturalSize?.height) > 0 ? Number(naturalSize.height) : 512;
  // Chuẩn DICOM (0028,0030) PixelSpacing = [rowSpacing (Y), columnSpacing (X)]
  const rowSpacingY = Array.isArray(pixelSpacing) && Number(pixelSpacing[0]) > 0 ? Number(pixelSpacing[0]) : 0.5;
  const colSpacingX = Array.isArray(pixelSpacing) && Number(pixelSpacing[1]) > 0 ? Number(pixelSpacing[1]) : rowSpacingY;
  const thickness = Number(sliceThickness) > 0 ? Number(sliceThickness) : 3.0;
  const zSlices = Math.max(1, Number(tumorSliceCount) || 1);

  const rawX = wNorm * natW * colSpacingX;
  const rawY = hNorm * natH * rowSpacingY;
  // Chuẩn RANO: d1 là đường kính lớn nhất, d2 là đường kính vuông góc
  const d1Mm = Math.round(Math.max(rawX, rawY) * 10) / 10;
  const d2Mm = Math.round(Math.min(rawX, rawY) * 10) / 10;
  const d3Mm = Math.round(zSlices * thickness * 10) / 10;
  const volumeCm3 = calculateAbc2VolumeCm3(d1Mm, d2Mm, d3Mm);

  return { d1Mm, d2Mm, d3Mm, volumeCm3 };
};

export const evaluateSliceQualityGate = (overlay, naturalSize = { width: 512, height: 512 }) => {
  const warnings = [];
  const natW = Number(naturalSize?.width) || 0;
  const natH = Number(naturalSize?.height) || 0;
  if ((natW > 0 && natW < 128) || (natH > 0 && natH < 128)) {
    warnings.push(`Độ phân giải lát cắt thấp (${natW}×${natH}px) — có thể làm giảm độ chính xác nhận diện AI.`);
  }

  const conf = normalizeConfidence(overlay?.confidence);
  const cls = String(overlay?.className || overlay?.class_name || '').toLowerCase();
  const isTumor = Boolean(cls && cls !== 'notumor' && cls !== 'no_tumor' && cls !== 'normal');
  if (isTumor && conf > 0 && conf < 0.7) {
    warnings.push(`Độ tin cậy AI thấp (${Math.round(conf * 100)}%) — BS CĐHA cần kiểm tra kỹ hoặc cân nhắc chụp bổ sung.`);
  }

  return {
    level: warnings.length > 0 ? 'warning' : 'ok',
    warnings,
  };
};

export const mapSyncedSliceIndex = (currentIdx, currentTotal, targetTotal) => {
  const cTotal = Math.max(1, Number(currentTotal) || 1);
  const tTotal = Math.max(1, Number(targetTotal) || 1);
  if (cTotal <= 1 || tTotal <= 1) return 0;
  const ratio = Math.min(1, Math.max(0, (Number(currentIdx) || 0) / (cTotal - 1)));
  return Math.round(ratio * (tTotal - 1));
};

const clamp = (val, min, max) => Math.min(max, Math.max(min, val));

export const applyWindowLevelDrag = (preset, dx = 0, dy = 0) => {
  const baseWw = Number(preset?.ww) || 80;
  const baseWl = Number(preset?.wl) || 40;
  const baseBr = Number(preset?.brightness) || 100;
  const baseCt = Number(preset?.contrast) || 105;
  const deltaX = Number.isFinite(Number(dx)) ? Number(dx) : 0;
  const deltaY = Number.isFinite(Number(dy)) ? Number(dy) : 0;

  const maxWw = Math.max(4000, baseWw * 4);
  const minWl = Math.min(-1000, -Math.abs(baseWl) * 2);
  const maxWl = Math.max(4000, Math.abs(baseWl) * 4);

  return {
    ...(preset || {}),
    id: 'custom_wl',
    label: 'Tùy chỉnh (W/L)',
    ww: Math.round(clamp(baseWw + deltaX * 0.6, 10, maxWw)),
    wl: Math.round(clamp(baseWl - deltaY * 0.5, minWl, maxWl)),
    contrast: Math.round(clamp(baseCt + deltaX * 0.45, 50, 240)),
    brightness: Math.round(clamp(baseBr - deltaY * 0.4, 40, 220)),
  };
};

/**
 * Tính nhãn hướng giải phẫu động cho HUD PACS Viewer theo chuẩn DICOM LPS
 * (ImageOrientationPatient = [rx, ry, rz, cx, cy, cz]), góc xoay (0/90/180/270) và lật ngang (flipH).
 * Không bao giờ xóa cảnh báo "(Ước lượng)" nếu thiếu vector IOP hợp lệ hoặc lát cắt nghiêng (oblique).
 */
const dominantLpsAxis = (vx, vy, vz) => {
  const ax = Math.abs(vx);
  const ay = Math.abs(vy);
  const az = Math.abs(vz);
  const maxVal = Math.max(ax, ay, az);
  if (maxVal < 1e-6) return { pos: null, neg: null, isOblique: true };
  const isOblique = maxVal < 0.85;
  if (ax >= ay && ax >= az) {
    return vx >= 0 ? { pos: 'L', neg: 'R', isOblique } : { pos: 'R', neg: 'L', isOblique };
  }
  if (ay >= ax && ay >= az) {
    return vy >= 0 ? { pos: 'P', neg: 'A', isOblique } : { pos: 'A', neg: 'P', isOblique };
  }
  return vz >= 0 ? { pos: 'S', neg: 'I', isOblique } : { pos: 'I', neg: 'S', isOblique };
};

export const computeOrientationLabel = ({
  rotationDeg = 0,
  flipH = false,
  seriesType = '',
  imageOrientationPatient = null,
  hasIop = false,
} = {}) => {
  let top = 'A';
  let right = 'L';
  let bottom = 'P';
  let left = 'R';
  let verifiedByIop = false;

  const validIop = Array.isArray(imageOrientationPatient)
    && imageOrientationPatient.length === 6
    && imageOrientationPatient.every((v) => Number.isFinite(Number(v)));

  if (validIop) {
    const [rx, ry, rz, cx, cy, cz] = imageOrientationPatient.map(Number);
    const rowAxis = dominantLpsAxis(rx, ry, rz);
    const colAxis = dominantLpsAxis(cx, cy, cz);
    if (rowAxis.pos && colAxis.pos) {
      right = rowAxis.pos;
      left = rowAxis.neg;
      bottom = colAxis.pos;
      top = colAxis.neg;
      verifiedByIop = !rowAxis.isOblique && !colAxis.isOblique;
    }
  } else {
    const st = String(seriesType || '').toUpperCase();
    if (st.includes('COR')) {
      top = 'S'; right = 'L'; bottom = 'I'; left = 'R';
    } else if (st.includes('SAG')) {
      top = 'S'; right = 'P'; bottom = 'I'; left = 'A';
    }
    verifiedByIop = Boolean(hasIop);
  }

  const steps = ((((Number(rotationDeg) || 0) % 360) + 360) % 360) / 90;
  const rotCount = Math.round(steps) % 4;
  for (let i = 0; i < rotCount; i++) {
    const prevTop = top;
    top = left;
    left = bottom;
    bottom = right;
    right = prevTop;
  }

  if (flipH) {
    const tmp = left;
    left = right;
    right = tmp;
  }

  const base = `${left} — ${right} | ${top} — ${bottom}`;
  return verifiedByIop ? base : `${base} (Ước lượng)`;
};

/**
 * Tạo biến đổi nghịch đảo cho nhãn chữ (tag) nằm trong khung ảnh đã xoay/lật
 * để chữ "AI: GLIOMA (94%)" luôn đứng thẳng và đọc rõ ở mọi góc xoay (0/90/180/270) và trạng thái flipH.
 * Ma trận cha (CSS/RN phải-sang-trái): M_parent = ScaleX(flipH) · Rotate(θ)
 * Ma trận nghịch đảo: M_child = Rotate(-θ) · ScaleX(flipH) => M_parent · M_child = I.
 */
export const buildRoiTagCounterTransform = ({ rotationDeg = 0, flipH = false } = {}) => {
  const normRot = ((Number(rotationDeg) || 0) % 360 + 360) % 360;
  const list = [];
  if (normRot !== 0) list.push({ rotate: `${-normRot}deg` });
  if (flipH) list.push({ scaleX: -1 });
  return list;
};

/** Chuẩn hóa FHIR R4 Resource ID hợp lệ ([A-Za-z0-9-.]{1,64}, không chứa dấu '/') */
const sanitizeFhirId = (raw, fallback = 'unknown') => {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9\-.]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
};

export const buildFhirDiagnosticBundle = ({
  studyId = '',
  studyUID = '',
  seriesUID = '',
  modality = 'MR',
  seriesCount = 1,
  patientName = 'Bệnh nhân',
  medicalId = 'N/A',
  seriesType = 'MRI',
  sliceCount = 1,
  aiClassName = null,
  aiConfidence = null,
  measurements = {},
  rano = {},
  conclusion = '',
  deidentify = false,
  issuedAt = new Date().toISOString(),
} = {}) => {
  const exportedPatientName = deidentify ? '[ANONYMIZED]' : String(patientName || 'Bệnh nhân');
  const exportedMedicalId = deidentify ? 'ANON' : String(medicalId || 'N/A');
  const safePatientId = deidentify ? 'ANON' : sanitizeFhirId(medicalId === 'N/A' ? '' : medicalId, 'unknown');
  const safeStudyId = sanitizeFhirId(studyId, 'local');
  const patRef = `Patient/${safePatientId}`;
  const studyRef = `ImagingStudy/${safeStudyId}`;
  const obsEntries = [];

  const addQtyObs = (id, code, display, value, unit) => {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return;
    obsEntries.push({
      fullUrl: `https://neuroscan.ai/fhir/Observation/${id}`,
      resource: {
        resourceType: 'Observation',
        id,
        status: 'final',
        category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'imaging' }] }],
        code: { coding: [{ system: 'https://neuroscan.ai/fhir/CodeSystem/rano', code, display }], text: display },
        subject: { reference: patRef },
        valueQuantity: { value: num, unit, system: 'http://unitsofmeasure.org', code: unit },
      },
    });
  };

  addQtyObs('obs-rano-d1', 'RANO-D1', 'Maximal tumor diameter (d1)', measurements.d1Mm, 'mm');
  addQtyObs('obs-rano-d2', 'RANO-D2', 'Perpendicular tumor diameter (d2)', measurements.d2Mm, 'mm');
  addQtyObs('obs-rano-d3', 'RANO-D3', 'Craniocaudal diameter (d3)', measurements.d3Mm, 'mm');
  addQtyObs('obs-rano-area', 'RANO-AREA', 'Bidimensional cross-product (d1 x d2)', measurements.crossProductMm2, 'mm2');
  addQtyObs('obs-abc2-vol', 'ABC2-VOLUME', 'Estimated tumor volume (ABC/2)', measurements.volumeCm3, 'cm3');

  if (rano?.category && rano.category !== 'N/A') {
    obsEntries.push({
      fullUrl: 'https://neuroscan.ai/fhir/Observation/obs-rano-category',
      resource: {
        resourceType: 'Observation',
        id: 'obs-rano-category',
        status: 'final',
        code: { coding: [{ system: 'https://neuroscan.ai/fhir/CodeSystem/rano', code: 'RANO-RESPONSE', display: 'RANO Response Assessment' }] },
        subject: { reference: patRef },
        valueCodeableConcept: {
          text: `${rano.category}${rano.changePercent != null ? ` (${rano.changePercent > 0 ? '+' : ''}${rano.changePercent}%)` : ''}`,
        },
        note: rano.isPseudoprogressionSuspected ? [{ text: 'Suspected pseudoprogression within 12 weeks post-radiotherapy.' }] : undefined,
      },
    });
  }

  const confPct = aiConfidence != null ? (Number(aiConfidence) <= 1 ? Math.round(Number(aiConfidence) * 100) : Math.round(Number(aiConfidence))) : null;
  const safeModality = String(modality || 'MR').toUpperCase() === 'CT' ? 'CT' : 'MR';
  const DICOM_UID_RE = /^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))*$/;
  const validSeriesUid = DICOM_UID_RE.test(String(seriesUID || '').trim())
    ? String(seriesUID).trim()
    : DICOM_UID_RE.test(String(studyUID || '').trim())
      ? `${String(studyUID).trim()}.1`
      : `2.25.${Math.abs(String(studyId || 'local').split('').reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) | 0), 7))}.1`;

  return {
    resourceType: 'Bundle',
    id: `neuroscan-fhir-${safeStudyId}`,
    type: 'collection',
    timestamp: issuedAt,
    meta: { profile: ['http://hl7.org/fhir/StructureDefinition/Bundle'] },
    entry: [
      {
        fullUrl: `https://neuroscan.ai/fhir/Patient/${safePatientId}`,
        resource: {
          resourceType: 'Patient',
          id: safePatientId,
          identifier: [{ system: 'https://neuroscan.ai/medical-id', value: exportedMedicalId }],
          name: [{ text: exportedPatientName }],
        },
      },
      {
        fullUrl: `https://neuroscan.ai/fhir/ImagingStudy/${safeStudyId}`,
        resource: {
          resourceType: 'ImagingStudy',
          id: safeStudyId,
          status: 'available',
          subject: { reference: patRef },
          started: issuedAt,
          numberOfSeries: Math.max(1, Number(seriesCount) || 1),
          numberOfInstances: Math.max(1, Number(sliceCount) || 1),
          modality: [{ system: 'http://dicom.nema.org/resources/ontology/DCM', code: safeModality }],
          series: [{ uid: validSeriesUid, modality: { code: safeModality }, description: String(seriesType || safeModality), numberOfInstances: Math.max(1, Number(sliceCount) || 1) }],
        },
      },
      ...obsEntries,
      {
        fullUrl: `https://neuroscan.ai/fhir/DiagnosticReport/report-${safeStudyId}`,
        resource: {
          resourceType: 'DiagnosticReport',
          id: `report-${safeStudyId}`,
          status: 'preliminary',
          category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'RAD', display: 'Radiology' }] }],
          code: { coding: [{ system: 'http://loinc.org', code: '24590-2', display: 'MR Brain' }], text: 'Brain MRI Diagnostic Report (NeuroScan AI)' },
          subject: { reference: patRef },
          issued: issuedAt,
          imagingStudy: [{ reference: studyRef }],
          result: obsEntries.map((e) => ({ reference: `Observation/${e.resource.id}` })),
          conclusion: [
            conclusion,
            aiClassName ? `AI Decision Support: ${String(aiClassName).toUpperCase()}${confPct != null ? ` (${confPct}%)` : ''}.` : '',
          ].filter(Boolean).join(' '),
        },
      },
    ],
  };
};

