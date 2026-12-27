import React from 'react';
import {
  Building2,
  CreditCard,
  FileText,
  ClipboardList,
  Pill,
  LogOut,
  Share2,
  Droplets,
  FlaskConical,
  Scan,
  Brain,
  PenTool,
} from 'lucide-react';

const ICON_MAP = {
  kham_benh: Building2,
  mau_kham_benh: Building2,
  vien_phi: CreditCard,
  phieu_thu_vien_phi: CreditCard,
  tom_tat_hsba: FileText,
  chi_dinh_dv: ClipboardList,
  phieu_chi_dinh: ClipboardList,
  toa_thuoc: Pill,
  giay_ra_vien: LogOut,
  chuyen_tuyen: Share2,
  huyet_hoc: Droplets,
  xet_nghiem_mau: Droplets,
  hoa_sinh: FlaskConical,
  ct_scan: Scan,
  mri: Brain,
  cam_ket_pt: PenTool,
  cam_ket_phau_thuat: PenTool,
};

export default function DocTypeIcon({ type, docType, size = 20, color = '#0891B2', style }) {
  const IconComponent = ICON_MAP[type || docType] || FileText;
  return <IconComponent size={size} color={color} style={style} />;
}
