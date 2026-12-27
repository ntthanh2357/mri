// Dựng dữ liệu gửi lên /emr/records từ form "Bệnh án Ung thư Não" (MedicalRecordFormScreen).
// Chỉ gửi trường người dùng đã nhập. Không gửi hình thức vào viện, khoa, đối tượng thanh toán, trạng thái:
// form không có các ô này. Giá trị cứng cũ ('Tự đến', 'Thần kinh', 'BHYT') sai danh mục làm lưu lên server
// luôn hỏng, và khi sửa sẽ ghi đè dữ liệu thật của bệnh án.
const GENDERS = ['Nam', 'Nữ', 'Khác'];
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const CHUYEN_KHOA_LABELS = {
  phauThuat: 'Phẫu thuật',
  xaTri: 'Xạ trị',
  hoaTri: 'Hóa trị',
};

export const serializeTreatmentPlan = (huongDieuTri = {}) => {
  if (!huongDieuTri || typeof huongDieuTri !== 'object') return '';
  if (typeof huongDieuTri.chuyenKhoa === 'string') {
    return huongDieuTri.chuyenKhoa.trim();
  }
  const parts = [];
  const nk = text(huongDieuTri.noiKhoaCapCuu);
  if (nk) parts.push(`Nội khoa cấp cứu: ${nk}`);
  const ck = huongDieuTri.chuyenKhoa && typeof huongDieuTri.chuyenKhoa === 'object' ? huongDieuTri.chuyenKhoa : {};
  const selectedCk = Object.entries(CHUYEN_KHOA_LABELS)
    .filter(([k]) => Boolean(ck[k]))
    .map(([, label]) => label);
  if (selectedCk.length > 0) parts.push(selectedCk.join(', '));
  const cs = text(huongDieuTri.chamSocGiamNhe);
  if (cs) parts.push(`Chăm sóc giảm nhẹ: ${cs}`);
  return parts.join(' | ');
};

export const parseTreatmentPlanToHuongDieuTri = (treatmentPlan = '', prev = {}) => {
  const prevCk = prev?.chuyenKhoa && typeof prev.chuyenKhoa === 'object' ? prev.chuyenKhoa : {};
  const next = {
    noiKhoaCapCuu: text(prev?.noiKhoaCapCuu),
    chuyenKhoa: {
      phauThuat: Boolean(prevCk.phauThuat),
      xaTri: Boolean(prevCk.xaTri),
      hoaTri: Boolean(prevCk.hoaTri),
    },
    chamSocGiamNhe: text(prev?.chamSocGiamNhe),
  };
  const raw = text(treatmentPlan);
  if (!raw) return next;

  const extra = [];
  for (const seg of raw.split('|').map((s) => s.trim()).filter(Boolean)) {
    if (/^Nội khoa cấp cứu\s*:/i.test(seg)) {
      next.noiKhoaCapCuu = seg.replace(/^Nội khoa cấp cứu\s*:/i, '').trim();
    } else if (/^Chăm sóc giảm nhẹ\s*:/i.test(seg)) {
      next.chamSocGiamNhe = seg.replace(/^Chăm sóc giảm nhẹ\s*:/i, '').trim();
    } else {
      const low = seg.toLowerCase();
      let matchedSpecialty = false;
      if (low.includes('phẫu thuật')) { next.chuyenKhoa.phauThuat = true; matchedSpecialty = true; }
      if (low.includes('xạ trị')) { next.chuyenKhoa.xaTri = true; matchedSpecialty = true; }
      if (low.includes('hóa trị')) { next.chuyenKhoa.hoaTri = true; matchedSpecialty = true; }
      if (!matchedSpecialty) extra.push(seg);
    }
  }
  if (extra.length > 0 && !next.noiKhoaCapCuu) {
    next.noiKhoaCapCuu = extra.join(' | ');
  }
  return next;
};

export const buildMedicalRecordPayload = (formData = {}, patientId) => {
  const h = formData.hanhChinh || {};
  const payload = { patientId };
  if (text(h.hoTen)) payload.patientName = text(h.hoTen);
  if (GENDERS.includes(text(h.gioiTinh))) payload.gender = text(h.gioiTinh);
  const age = String(h.tuoi ?? '').trim();
  if (age !== '' && Number.isFinite(Number(age))) payload.age = Number(age);
  if (text(formData.chanDoan?.xacDinh)) payload.diagnosis = text(formData.chanDoan.xacDinh);
  const plan = serializeTreatmentPlan(formData.huongDieuTri);
  if (plan) payload.treatmentPlan = plan;
  return payload;
};
