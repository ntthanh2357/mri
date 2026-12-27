import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, ActivityIndicator, Switch } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import ResponsiveLayout from '../components/ResponsiveLayout';
import PageHeader, { HeaderAction } from '../components/layout/PageHeader';
import PageContainer from '../components/layout/PageContainer';
import Colors from '../constants/colors';
import { useAppDialog } from '../components/ui/AppDialog';
import { get, post } from '../services/api.service';
import { WorkButton, WorkCard, WorkField, ChoiceChips, EmptyNote, fmtDateTime, workStyles as w } from '../components/staff/WorkUI';

// Người bệnh xem, tạo và rút lại đồng ý xử lý dữ liệu cá nhân.

const PURPOSES = [
  { key: 'medicalCareAndEmr', label: 'Khám chữa bệnh và lưu hồ sơ bệnh án', locked: true },
  { key: 'aiAssistedAnalysis', label: 'AI hỗ trợ phân tích hình ảnh' },
  { key: 'cloudStorageBackup', label: 'Sao lưu hồ sơ lên hệ thống đám mây' },
  { key: 'scientificResearchAnonymized', label: 'Nghiên cứu khoa học, dữ liệu đã ẩn danh' },
];
const STATUS = { granted: 'Đang có hiệu lực', partially_revoked: 'Đã rút một phần', fully_revoked: 'Đã rút toàn bộ' };
const RELATIONSHIPS = ['Bản thân', 'Người giám hộ', 'Đại diện hợp pháp'].map((v) => ({ value: v, label: v }));
const REVOKE_TYPES = [{ value: 'partially', label: 'Rút một phần' }, { value: 'fully', label: 'Rút toàn bộ' }];
const DSAR_TYPES = [
  { value: 'export_data', label: 'Xuất bản sao dữ liệu (10 ngày)' },
  { value: 'rectify_data', label: 'Yêu cầu chỉnh sửa (10 ngày)' },
  { value: 'restrict_processing', label: 'Hạn chế xử lý (15 ngày)' },
  { value: 'delete_account', label: 'Yêu cầu xóa tài khoản/dữ liệu (20 ngày)' },
];
const DSAR_TYPE_LABEL = Object.fromEntries(DSAR_TYPES.map((t) => [t.value, t.label]));
const DSAR_STATUS_LABEL = {
  pending: 'Đã gửi · Chờ xác nhận (2 ngày làm việc)',
  acknowledged: 'Đã tiếp nhận · Đang xử lý',
  completed: 'Đã hoàn tất',
  rejected_legal_retention: 'Bảo lưu hồ sơ bệnh án theo luật định',
};
const defaultPurposes = { medicalCareAndEmr: true, aiAssistedAnalysis: false, cloudStorageBackup: false, scientificResearchAnonymized: false };

const PrivacyConsentsScreen = ({ navigation }) => {
  const { dialog, notify } = useAppDialog();
  const [consents, setConsents] = useState([]);
  const [dsarRequests, setDsarRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [creatingDsar, setCreatingDsar] = useState(false);
  const [dsarType, setDsarType] = useState('export_data');
  const [dsarReason, setDsarReason] = useState('');
  const [purposes, setPurposes] = useState(defaultPurposes);
  const [signerName, setSignerName] = useState('');
  const [relationship, setRelationship] = useState('Bản thân');
  const [nationalId, setNationalId] = useState('');
  const [revokingId, setRevokingId] = useState(null);
  const [revokeType, setRevokeType] = useState('fully');
  const [revokePurposes, setRevokePurposes] = useState(defaultPurposes);
  const [revokeReason, setRevokeReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [userHospitalId, setUserHospitalId] = useState(null);
  const [hospitals, setHospitals] = useState([]);
  const [selectedHospitalId, setSelectedHospitalId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, dsarRes] = await Promise.all([
        get('/emr/privacy-consents'),
        get('/emr/dsar-requests').catch(() => ({ data: [] })),
      ]);
      const rows = res?.data || res?.consents || [];
      setConsents(Array.isArray(rows) ? rows : []);
      const dsarRows = dsarRes?.data || [];
      setDsarRequests(Array.isArray(dsarRows) ? dsarRows : []);
    } catch (err) {
      notify('Không tải được dữ liệu', err.message || 'Vui lòng thử lại.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useFocusEffect(useCallback(() => { load(); }, [load]));
  useEffect(() => {
    get('/auth/me').then((res) => {
      setSignerName(res?.user?.profile?.fullName || res?.user?.profile?.name || '');
      const hId = res?.user?.hospitalId || null;
      setUserHospitalId(hId);
      if (!hId) {
        get('/api/v1/queue-tickets/hospitals')
          .then((hRes) => {
            const list = hRes?.data?.hospitals || [];
            setHospitals(list);
            if (list.length > 0) setSelectedHospitalId(list[0]._id);
          })
          .catch(() => {});
      }
    }).catch(() => {});
  }, []);

  const create = async () => {
    if (!signerName.trim()) {
      notify('Thiếu thông tin', 'Vui lòng nhập họ tên người ký.', 'error');
      return;
    }
    if (!userHospitalId && hospitals.length > 0 && !selectedHospitalId) {
      notify('Thiếu thông tin', 'Vui lòng chọn cơ sở y tế áp dụng.', 'error');
      return;
    }
    setBusy(true);
    try {
      await post('/emr/privacy-consents', {
        purposes,
        signerName: signerName.trim(),
        signerNationalId: nationalId.trim() || undefined,
        signerRelationship: relationship,
        hospitalId: userHospitalId || selectedHospitalId || undefined,
      });
      notify('Đã ghi nhận', 'Đã lưu đồng ý xử lý dữ liệu của bạn.', 'success');
      setCreating(false);
      setNationalId('');
      await load();
    } catch (err) {
      notify('Chưa lưu được', err.message || 'Vui lòng thử lại.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (consent) => {
    setBusy(true);
    try {
      await post(`/emr/privacy-consents/${consent._id}/revoke`, {
        revokeType,
        reason: revokeReason.trim() || undefined,
        purposes: revokeType === 'partially' ? revokePurposes : undefined,
      });
      notify('Đã rút đồng ý', 'Yêu cầu của bạn đã được ghi nhận.', 'success');
      setRevokingId(null);
      setRevokeReason('');
      await load();
    } catch (err) {
      notify('Chưa thực hiện được', err.message || 'Vui lòng thử lại.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const submitDsar = async () => {
    setBusy(true);
    try {
      await post('/emr/dsar-requests', {
        requestType: dsarType,
        reason: dsarReason.trim() || undefined,
      });
      notify(
        'Đã tiếp nhận yêu cầu',
        'Yêu cầu quyền dữ liệu của bạn đã được ghi nhận. Bệnh viện sẽ xác nhận trong 2 ngày làm việc theo Điều 5 NĐ 356/2025/NĐ-CP.',
        'success'
      );
      setCreatingDsar(false);
      setDsarReason('');
      await load();
    } catch (err) {
      notify('Chưa gửi được yêu cầu', err.message || 'Vui lòng thử lại.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ResponsiveLayout navigation={navigation} activeRoute="PrivacyConsents">
      <View style={w.root}>
        <PageHeader
          bar
          title="Dữ liệu cá nhân của tôi"
          subtitle="Bạn có quyền xem, rút lại đồng ý và gửi yêu cầu về dữ liệu bất cứ lúc nào."
          actions={<HeaderAction icon="refresh-cw" label="Tải lại" onPress={load} />}
        />
        <ScrollView>
          <PageContainer style={w.page}>
            {!creating ? (
              <View style={w.actions}>
                <WorkButton label="Tạo đồng ý mới" onPress={() => { setPurposes(defaultPurposes); setCreating(true); }} />
                <WorkButton label="Gửi yêu cầu xóa / xuất dữ liệu" variant="ghost" onPress={() => setCreatingDsar((v) => !v)} />
                <WorkButton label="Xem Chính sách bảo mật" variant="ghost" onPress={() => navigation.navigate('PrivacyPolicy')} />
              </View>
            ) : (
              <WorkCard>
                <Text style={w.title}>Đồng ý xử lý dữ liệu cá nhân</Text>
                <Text style={[w.body, { color: '#475569', marginBottom: 8 }]}>
                  Thông báo theo Luật Bảo vệ dữ liệu cá nhân 91/2025/QH15 & NĐ 356/2025/NĐ-CP: Hồ sơ sức khỏe, hình ảnh MRI/DICOM và số CCCD/BHYT là dữ liệu cá nhân nhạy cảm. Các mục đích tùy chọn (AI, sao lưu đám mây, nghiên cứu ẩn danh) được mặc định TẮT — bạn toàn quyền bật/tắt và rút lại đồng ý bất kỳ lúc nào.
                </Text>
                {PURPOSES.map((p) => (
                  <View key={p.key} style={[w.head, { alignItems: 'center' }]}>
                    <Text style={[w.body, { flex: 1, minWidth: 200 }]}>{p.label}{p.locked ? ' (bắt buộc để khám chữa bệnh)' : ''}</Text>
                    <Switch
                      value={purposes[p.key]}
                      disabled={p.locked}
                      accessibilityLabel={p.label}
                      onValueChange={(v) => setPurposes((prev) => ({ ...prev, [p.key]: v }))}
                    />
                  </View>
                ))}
                <WorkField label="Họ tên người ký" value={signerName} onChangeText={setSignerName} />
                {!userHospitalId && hospitals.length > 0 ? (
                  <ChoiceChips
                    label="Cơ sở y tế áp dụng *"
                    options={hospitals.map((h) => ({ value: h._id, label: h.name }))}
                    value={selectedHospitalId}
                    onChange={setSelectedHospitalId}
                  />
                ) : null}
                <ChoiceChips label="Quan hệ với người bệnh" options={RELATIONSHIPS} value={relationship} onChange={setRelationship} />
                <WorkField label="Số CCCD (không bắt buộc)" keyboardType="number-pad" value={nationalId} onChangeText={setNationalId} />
                <View style={w.actions}>
                  <WorkButton label="Xác nhận đồng ý" busy={busy} onPress={create} />
                  <WorkButton label="Hủy" variant="ghost" onPress={() => setCreating(false)} />
                </View>
              </WorkCard>
            )}

            {creatingDsar ? (
              <WorkCard>
                <Text style={w.title}>Yêu cầu quyền chủ thể dữ liệu (Điều 4 Luật 91/2025/QH15)</Text>
                <Text style={[w.body, { color: '#475569', marginBottom: 8 }]}>
                  Theo Điều 5 Nghị định 356/2025/NĐ-CP, bệnh viện xác nhận tiếp nhận trong 2 ngày làm việc và xử lý trong 10 ngày (xuất/chỉnh sửa), 15 ngày (hạn chế xử lý) hoặc 20 ngày (xóa dữ liệu).
                  Lưu ý: Hồ sơ bệnh án điện tử (EMR) và phim chụp MRI/CT bắt buộc lưu trữ 10–20 năm theo Luật Khám bệnh, chữa bệnh 15/2023/QH15 & Thông tư 13/2025/TT-BYT nên không thể xóa trước thời hạn luật định.
                </Text>
                <ChoiceChips label="Loại yêu cầu" options={DSAR_TYPES} value={dsarType} onChange={setDsarType} />
                <WorkField
                  label="Lý do hoặc ghi chú chi tiết (không bắt buộc)"
                  value={dsarReason}
                  onChangeText={setDsarReason}
                />
                <View style={w.actions}>
                  <WorkButton label="Gửi yêu cầu" busy={busy} onPress={submitDsar} />
                  <WorkButton label="Đóng" variant="ghost" onPress={() => setCreatingDsar(false)} />
                </View>
              </WorkCard>
            ) : null}

            {dsarRequests.length > 0 ? (
              <WorkCard>
                <Text style={w.title}>Lịch sử yêu cầu quyền dữ liệu (DSAR)</Text>
                {dsarRequests.map((reqItem) => (
                  <View key={reqItem._id} style={{ borderTopWidth: 1, borderTopColor: '#E2E8F0', paddingTop: 10, marginTop: 10, gap: 4 }}>
                    <View style={w.head}>
                      <Text style={[w.body, { fontWeight: '700' }]}>{DSAR_TYPE_LABEL[reqItem.requestType] || reqItem.requestType}</Text>
                      <Text style={reqItem.status === 'completed' ? w.status : w.statusAlert}>
                        {DSAR_STATUS_LABEL[reqItem.status] || reqItem.status}
                      </Text>
                    </View>
                    <Text style={w.meta}>Gửi lúc: {fmtDateTime(reqItem.createdAt)} · Hạn xác nhận: {fmtDateTime(reqItem.acknowledgeDueAt)} · Hạn xử lý: {fmtDateTime(reqItem.completionDueAt)}</Text>
                    {reqItem.reason ? <Text style={w.meta}>Nội dung: {reqItem.reason}</Text> : null}
                    {reqItem.legalRetentionNotice ? <Text style={w.meta}>{reqItem.legalRetentionNotice}</Text> : null}
                    {reqItem.resolutionNote ? <Text style={w.meta}>Phản hồi bệnh viện: {reqItem.resolutionNote}</Text> : null}
                  </View>
                ))}
              </WorkCard>
            ) : null}

            {loading ? <ActivityIndicator color={Colors.brandGreen} />
              : consents.length === 0 ? <EmptyNote text="Bạn chưa có bản đồng ý nào." />
                : consents.map((c) => (
                  <WorkCard key={c._id}>
                    <View style={w.head}>
                      <Text style={w.title}>Ký ngày {fmtDateTime(c.signedAt || c.createdAt)}</Text>
                      <Text style={c.consentStatus === 'granted' ? w.status : w.statusAlert}>{STATUS[c.consentStatus] || c.consentStatus}</Text>
                    </View>
                    {PURPOSES.map((p) => (
                      <Text key={p.key} style={w.meta}>{c.purposes?.[p.key] ? 'Đồng ý' : 'Không đồng ý'}: {p.label}</Text>
                    ))}
                    <Text style={w.meta}>Người ký: {c.signerName}{c.signerRelationship ? ` (${c.signerRelationship})` : ''}</Text>
                    {c.revokedAt ? <Text style={w.meta}>Rút ngày {fmtDateTime(c.revokedAt)}: {c.revocationReason}</Text> : null}
                    {c.consentStatus !== 'fully_revoked' ? (
                      revokingId === c._id ? (
                        <View style={{ gap: 8 }}>
                          <ChoiceChips label="Phạm vi rút" options={REVOKE_TYPES} value={revokeType} onChange={setRevokeType} />
                          {revokeType === 'partially' && PURPOSES.filter((p) => !p.locked).map((p) => (
                            <View key={p.key} style={[w.head, { alignItems: 'center' }]}>
                              <Text style={[w.body, { flex: 1, minWidth: 200 }]}>{p.label}</Text>
                              <Switch
                                value={!!revokePurposes[p.key]}
                                accessibilityLabel={p.label}
                                onValueChange={(v) => setRevokePurposes((prev) => ({ ...prev, [p.key]: v }))}
                              />
                            </View>
                          ))}
                          <WorkField label="Lý do" value={revokeReason} onChangeText={setRevokeReason} />
                          <View style={w.actions}>
                            <WorkButton label="Xác nhận rút đồng ý" variant="danger" busy={busy} onPress={() => revoke(c)} />
                            <WorkButton label="Hủy" variant="ghost" onPress={() => setRevokingId(null)} />
                          </View>
                        </View>
                      ) : (
                        <View style={w.actions}>
                          <WorkButton
                            label="Rút lại đồng ý"
                            variant="ghost"
                            onPress={() => {
                              setRevokeType('fully');
                              setRevokePurposes({ ...defaultPurposes, ...(c.purposes || {}), medicalCareAndEmr: true });
                              setRevokeReason('');
                              setRevokingId(c._id);
                            }}
                          />
                        </View>
                      )
                    ) : null}
                  </WorkCard>
                ))}
          </PageContainer>
        </ScrollView>
      </View>
      {dialog}
    </ResponsiveLayout>
  );
};

export default PrivacyConsentsScreen;
