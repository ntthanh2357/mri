import React, { useState, useEffect } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import {
  BookOpen,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  Stethoscope,
  ShieldAlert,
  HeartHandshake,
  FileCheck2,
} from 'lucide-react';
import {
  TUMOR_TREATMENT_GUIDELINES,
  normalizeTumorClass,
  getTumorTreatmentGuideline,
  buildPersonalizedGuidelineNotes,
} from '../utils/tumorTreatmentGuidelines';

const TUMOR_TABS = [
  { key: 'glioma', label: 'Glioma' },
  { key: 'meningioma', label: 'Meningioma' },
  { key: 'pituitary', label: 'Tuyến yên' },
  { key: 'notumor', label: 'Không thấy u' },
];

const DETAIL_SECTIONS = [
  { key: 'protocol', label: 'Phác đồ & Cận lâm sàng' },
  { key: 'precautions', label: 'Hỗ trợ & Trường hợp đặc biệt' },
  { key: 'followup', label: 'Theo dõi & Nguồn kiểm chứng' },
];

/**
 * Thẻ CDSS Gợi ý phác đồ điều trị chuẩn NCCN / EANO / WHO CNS5 / Endocrine Society.
 * Chia 3 tab con gọn gàng: Phác đồ & CLS | Chăm sóc hỗ trợ & Trường hợp đặc biệt | Theo dõi & Nguồn.
 */
const TumorTreatmentGuidelineCard = ({
  detectedTumor = null,
  patientContext = null,
  onApplyTemplate = null,
  defaultExpanded = false,
}) => {
  const initialKey = normalizeTumorClass(detectedTumor) || 'glioma';
  const [selectedKey, setSelectedKey] = useState(initialKey);
  const [detailTab, setDetailTab] = useState('protocol');
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    const norm = normalizeTumorClass(detectedTumor);
    if (norm) setSelectedKey(norm);
  }, [detectedTumor]);

  const g = getTumorTreatmentGuideline(selectedKey) || TUMOR_TREATMENT_GUIDELINES.glioma;
  const personalizedNotes = buildPersonalizedGuidelineNotes(selectedKey, patientContext || {});

  return (
    <View style={[styles.card, { borderColor: g.tone.border, backgroundColor: '#FFFFFF' }]}>
      <TouchableOpacity
        style={[styles.header, { backgroundColor: g.tone.bg }]}
        onPress={() => setExpanded((v) => !v)}
        accessibilityLabel="Mở hoặc thu gọn gợi ý phác đồ điều trị theo loại khối u"
      >
        <View style={{ flex: 1, gap: 3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <BookOpen size={15} color={g.tone.text} />
            <Text style={[styles.title, { color: g.tone.text }]}>
              CDSS Gợi ý Phác đồ Điều trị: {g.title}
            </Text>
          </View>
          <Text style={styles.sourceText}>
            Nguồn chuẩn: {g.source} • {g.badge}
          </Text>
        </View>
        <View style={styles.expandPill}>
          <Text style={[styles.expandText, { color: g.tone.text }]}>
            {expanded ? 'Thu gọn' : 'Xem phác đồ & lưu ý'}
          </Text>
          {expanded ? <ChevronUp size={14} color={g.tone.text} /> : <ChevronDown size={14} color={g.tone.text} />}
        </View>
      </TouchableOpacity>

      {expanded && (
        <View style={styles.body}>
          {/* Chọn nhanh 4 loại u để bác sĩ đối chiếu */}
          <View style={styles.tabRow}>
            {TUMOR_TABS.map((t) => {
              const active = t.key === selectedKey;
              return (
                <TouchableOpacity
                  key={t.key}
                  onPress={() => setSelectedKey(t.key)}
                  style={[styles.tabChip, active && { backgroundColor: g.tone.text, borderColor: g.tone.text }]}
                >
                  <Text style={[styles.tabChipText, active && { color: '#FFFFFF' }]}>{t.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Lưu ý cá thể hóa theo hồ sơ bệnh nhân đang mở */}
          {personalizedNotes.length > 0 && (
            <View style={styles.personalBox}>
              <Text style={styles.personalTitle}>Lưu ý cá thể hóa theo hồ sơ bệnh nhân này</Text>
              {personalizedNotes.map((n, idx) => (
                <Text
                  key={idx}
                  style={[
                    styles.personalText,
                    n.level === 'danger' && { color: '#991B1B', fontWeight: '700' },
                    n.level === 'warning' && { color: '#92400E', fontWeight: '600' },
                  ]}
                >
                  • {n.text}
                </Text>
              ))}
            </View>
          )}

          {/* 3 tab con để xem đầy đủ chi tiết mà không làm dài màn hình */}
          <View style={styles.subTabRow}>
            {DETAIL_SECTIONS.map((sec) => {
              const active = detailTab === sec.key;
              return (
                <TouchableOpacity
                  key={sec.key}
                  onPress={() => setDetailTab(sec.key)}
                  style={[styles.subTabBtn, active && styles.subTabBtnActive]}
                >
                  <Text style={[styles.subTabText, active && styles.subTabTextActive]}>{sec.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {detailTab === 'protocol' && (
            <View style={{ gap: 10 }}>
              <View style={styles.section}>
                <View style={styles.sectionHead}>
                  <Stethoscope size={13} color="#0369A1" />
                  <Text style={styles.sectionTitle}>Cận lâm sàng & Xác định phân độ cần làm</Text>
                </View>
                {g.workup.map((item, idx) => (
                  <Text key={idx} style={styles.bulletText}>• {item}</Text>
                ))}
              </View>

              <View style={styles.section}>
                <View style={styles.sectionHead}>
                  <CheckCircle2 size={13} color="#059669" />
                  <Text style={styles.sectionTitle}>Phác đồ điều trị chuẩn theo phân tầng</Text>
                </View>
                {g.protocols.map((p, idx) => (
                  <View key={idx} style={styles.protocolBox}>
                    <Text style={styles.protocolStage}>{p.stage}</Text>
                    <Text style={styles.protocolDetail}>{p.detail}</Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {detailTab === 'precautions' && (
            <View style={{ gap: 10 }}>
              {g.supportiveCare?.length > 0 && (
                <View style={styles.section}>
                  <View style={styles.sectionHead}>
                    <HeartHandshake size={13} color="#0F766E" />
                    <Text style={styles.sectionTitle}>Điều trị hỗ trợ & Theo dõi tác dụng phụ</Text>
                  </View>
                  {g.supportiveCare.map((sc, idx) => (
                    <View key={idx} style={styles.supportBox}>
                      <Text style={styles.protocolStage}>{sc.topic}</Text>
                      <Text style={styles.protocolDetail}>{sc.detail}</Text>
                    </View>
                  ))}
                </View>
              )}

              {g.specialCases?.length > 0 && (
                <View style={styles.section}>
                  <View style={styles.sectionHead}>
                    <ShieldAlert size={13} color="#B45309" />
                    <Text style={styles.sectionTitle}>Các trường hợp đặc biệt cần lưu ý (kèm giải thích)</Text>
                  </View>
                  {g.specialCases.map((sp, idx) => (
                    <View key={idx} style={styles.specialCaseBox}>
                      <Text style={styles.specialCaseTitle}>{sp.caseName}</Text>
                      <Text style={styles.protocolDetail}>{sp.explanation}</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          )}

          {detailTab === 'followup' && (
            <View style={{ gap: 10 }}>
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>Lịch theo dõi & Đánh giá đáp ứng (Follow-up)</Text>
                {g.followUp.map((item, idx) => (
                  <Text key={idx} style={styles.bulletText}>• {item}</Text>
                ))}
              </View>

              {g.redFlags?.length > 0 && (
                <View style={styles.redFlagBox}>
                  <View style={styles.sectionHead}>
                    <AlertTriangle size={13} color="#B91C1C" />
                    <Text style={[styles.sectionTitle, { color: '#991B1B' }]}>Cảnh báo đỏ (Xử trí cấp cứu)</Text>
                  </View>
                  {g.redFlags.map((rf, idx) => (
                    <Text key={idx} style={styles.redFlagText}>• {rf}</Text>
                  ))}
                </View>
              )}

              {g.references?.length > 0 && (
                <View style={styles.refBox}>
                  <View style={styles.sectionHead}>
                    <FileCheck2 size={13} color="#334155" />
                    <Text style={styles.sectionTitle}>Nguồn tài liệu y khoa kiểm chứng</Text>
                  </View>
                  {g.references.map((ref, idx) => (
                    <Text key={idx} style={styles.refText}>[{idx + 1}] {ref}</Text>
                  ))}
                </View>
              )}
            </View>
          )}

          {typeof onApplyTemplate === 'function' && (
            <TouchableOpacity
              style={styles.applyBtn}
              onPress={() => onApplyTemplate(g.summaryTemplate, g)}
            >
              <ClipboardCopy size={13} color="#FFFFFF" />
              <Text style={styles.applyBtnText}>Áp dụng tóm tắt phác đồ vào Kết luận / Đề nghị</Text>
            </TouchableOpacity>
          )}

          <Text style={styles.disclaimerText}>{g.disclaimer}</Text>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
    marginVertical: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  title: {
    fontSize: 13,
    fontWeight: '800',
  },
  sourceText: {
    fontSize: 11,
    color: '#475569',
    fontWeight: '600',
  },
  expandPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.85)',
  },
  expandText: {
    fontSize: 11,
    fontWeight: '700',
  },
  body: {
    padding: 12,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  tabRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  tabChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
  },
  tabChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#334155',
  },
  subTabRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    paddingBottom: 8,
  },
  subTabBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: '#F1F5F9',
  },
  subTabBtnActive: {
    backgroundColor: '#0F172A',
  },
  subTabText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
  },
  subTabTextActive: {
    color: '#FFFFFF',
  },
  section: {
    gap: 5,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0F172A',
  },
  bulletText: {
    fontSize: 12,
    color: '#334155',
    lineHeight: 18,
    paddingLeft: 4,
  },
  protocolBox: {
    backgroundColor: '#F8FAFC',
    borderLeftWidth: 3,
    borderLeftColor: '#0F766E',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
  },
  supportBox: {
    backgroundColor: '#F0FDFA',
    borderLeftWidth: 3,
    borderLeftColor: '#0D9488',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
  },
  specialCaseBox: {
    backgroundColor: '#FFFBEB',
    borderLeftWidth: 3,
    borderLeftColor: '#D97706',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
  },
  specialCaseTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400E',
    marginBottom: 2,
  },
  protocolStage: {
    fontSize: 12,
    fontWeight: '800',
    color: '#0F172A',
    marginBottom: 2,
  },
  protocolDetail: {
    fontSize: 12,
    color: '#334155',
    lineHeight: 18,
  },
  redFlagBox: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 8,
    padding: 9,
    gap: 4,
  },
  redFlagText: {
    fontSize: 12,
    color: '#7F1D1D',
    lineHeight: 17,
  },
  refBox: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 8,
    padding: 9,
    gap: 3,
  },
  refText: {
    fontSize: 11,
    color: '#475569',
    lineHeight: 16,
  },
  applyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#0F766E',
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 7,
  },
  applyBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  disclaimerText: {
    fontSize: 11,
    color: '#64748B',
    fontStyle: 'italic',
    lineHeight: 16,
  },
  personalBox: {
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#93C5FD',
    borderRadius: 8,
    padding: 9,
    gap: 4,
  },
  personalTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#1E3A8A',
  },
  personalText: {
    fontSize: 12,
    color: '#1E40AF',
    lineHeight: 17,
  },
});

export default TumorTreatmentGuidelineCard;
