import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  ScrollView,
  FlatList,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Pressable,
  useWindowDimensions,
} from 'react-native';
import { get } from '../services/api.service';
import ResponsiveLayout from '../components/ResponsiveLayout';
import PageContainer from '../components/layout/PageContainer';
import { StaffBanner, RECEPTION_IMAGES, BannerStats, PillTabs } from '../components/reception/ReceptionUI';
import { Users as TabAll, FlaskConical as TabLab, Eye as TabTrack, RefreshCw as BtnRefresh } from 'lucide-react';
import Layout from '../constants/layout';
import { Search } from 'lucide-react';
import styles from './DoctorPatientListScreen.styles';
import Colors from '../constants/colors';
import { initialsOf } from '../utils/initials';
import { can } from '../constants/clinicalPermissions';


// [BUG-03 FIX] Tính tuổi thật từ ngày sinh hoặc năm sinh
const calculateAge = (dob, birthYear) => {
  if (dob) {
    const birth = new Date(dob);
    if (!isNaN(birth.getTime())) {
      const today = new Date();
      let age = today.getFullYear() - birth.getFullYear();
      const m = today.getMonth() - birth.getMonth();
      if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
      return age > 0 ? String(age) : 'N/A';
    }
  }
  if (birthYear) {
    const age = new Date().getFullYear() - Number(birthYear);
    return age > 0 ? String(age) : 'N/A';
  }
  return 'N/A';
};

const PAGE_LIMIT = 20;

const DoctorPatientListScreen = ({ navigation }) => {
  const { width } = useWindowDimensions();
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState('ALL');
  const [patients, setPatients] = useState([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalPatients, setTotalPatients] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [user, setUser] = useState(null);
  const wide = width >= Layout.wide;

  useEffect(() => {
    get('/auth/me').then(r => setUser(r.user)).catch(() => {});
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(search.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchPatients = async (targetPage = page, searchText = debouncedSearch) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ page: String(targetPage), limit: String(PAGE_LIMIT) });
      if (searchText) qs.set('search', searchText);
      const res = await get(`/api/patients?${qs.toString()}`);
      if (res && res.success && res.data) {
        const dbList = res.data.map(p => {
          const stats = p.stats || {};
          const totalOrders = stats.total_lab_orders || 0;
          const completedOrders = stats.completed_lab_orders || 0;
          const lastVital = stats.last_vital;

          let status = 'Chưa theo dõi';
          let statusCode = 'NONE';
          let badgeColor = '#F1F5F9';
          let textColor = '#94A3B8';
          if (lastVital) {
            status = 'Đang theo dõi';
            statusCode = 'TRACKING';
            badgeColor = '#EFF6FF';
            textColor = '#0369A1';
          }
          if (completedOrders > 0) {
            status = 'Có kết quả XN';
            statusCode = 'XN';
            badgeColor = Colors.brandGreenSoft;
            textColor = Colors.brandGreen;
          }

          const age = calculateAge(p.profile?.dob, p.profile?.birthYear);
          const recorded = lastVital ? new Date(lastVital.recorded_at) : null;
          return {
            id: p.profile?.medicalId || `NS-${p._id.substring(18).toUpperCase()}`,
            dbId: p._id,
            name: p.profile?.name || p.email,
            gender: p.profile?.gender || '',
            genderAge: [p.profile?.gender, age !== 'N/A' ? `${age} tuổi` : null].filter(Boolean).join(', '),
            phone: /^[a-f0-9]{32,}$/i.test(p.phone || '') ? (p.profile?.phoneLast4 ? `•••• ${p.profile.phoneLast4}` : '') : (p.phone || ''),
            labText: totalOrders > 0 ? `${completedOrders}/${totalOrders} phiếu có kết quả` : 'Chưa có phiếu',
            vitalText: recorded ? `${recorded.getDate()}/${recorded.getMonth() + 1}` : 'Chưa đo',
            statusCode,
            status,
            badgeColor,
            textColor,
          };
        });
        setPatients(dbList);
        const pag = res.pagination || {};
        setTotalPages(Math.max(1, Number(pag.totalPages) || 1));
        setTotalPatients(Number(pag.total) ?? dbList.length);
      } else {
        setError(res?.message || 'Không thể tải danh sách bệnh nhân.');
      }
    } catch (err) {
      console.error('Fetch patients error:', err);
      setError('Lỗi kết nối đến máy chủ.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPatients(page, debouncedSearch);
  }, [page, debouncedSearch]);

  const filtered = useMemo(() => patients.filter(p => {
    if (activeFilter === 'XN') return p.statusCode === 'XN';
    if (activeFilter === 'TRACKING') return p.statusCode === 'TRACKING';
    return true;
  }), [patients, activeFilter]);

  const totalCount = totalPatients || patients.length;
  const xnCount = useMemo(() => patients.filter(p => p.statusCode === 'XN').length, [patients]);
  const trackingCount = useMemo(() => patients.filter(p => p.statusCode === 'TRACKING').length, [patients]);

  // Phim: chỉ vai trò BE cho đọc/nhập (KTV xét nghiệm, dược sĩ không có quyền phim — trước đây bấm vào bị 403)
  const canReadFilms = can(user?.role, 'imagingStaffRead');
  const canCreateFilm = can(user?.role, 'imagingCreate');
  const openDetail = (patient) => navigation.navigate('PatientDetail', { patientId: patient.dbId, activeRoute: 'DoctorPatientList' });
  const openFilms = (patient) => navigation.navigate('ImagingHistory', { patientMedicalId: patient.id, patientName: patient.name });
  const newFilm = (patient) => navigation.navigate('CreateImagingResult', { patientInfo: { id: patient.id, name: patient.name, gender: patient.gender } });

  return (
    <ResponsiveLayout navigation={navigation} user={user} activeRoute="DoctorPatientList">
      <View style={styles.container}>
        <ScrollView contentInsetAdjustmentBehavior="automatic">
          <PageContainer style={styles.page}>
            <View style={styles.bannerBlock}>
              <StaffBanner
                image={RECEPTION_IMAGES.doctorDesk}
                tone="navy"
                eyebrow="Bệnh nhân phụ trách"
                title="Bệnh nhân"
                subtitle="Tình trạng xét nghiệm và sinh hiệu gần nhất của từng bệnh nhân — mở hồ sơ, xem phim hoặc nhập phim mới."
                right={(
                  <BannerStats items={[
                    { icon: TabAll, value: totalCount, label: 'Bệnh nhân' },
                    { icon: TabLab, value: xnCount, label: 'Có kết quả XN' },
                    { icon: TabTrack, value: trackingCount, label: 'Đang theo dõi' },
                  ]} />
                )}
              >
                <View style={styles.bannerBtns}>
                  <TouchableOpacity style={styles.bannerGhost} onPress={() => fetchPatients(page, debouncedSearch)}>
                    <BtnRefresh size={15} color="#FFFFFF" />
                    <Text style={styles.bannerGhostText}>Làm mới</Text>
                  </TouchableOpacity>
                </View>
              </StaffBanner>
              <PillTabs
                tabs={[
                  { key: 'ALL', label: 'Tất cả', icon: TabAll, count: totalCount },
                  { key: 'XN', label: 'Có kết quả XN', icon: TabLab, count: xnCount },
                  { key: 'TRACKING', label: 'Đang theo dõi', icon: TabTrack, count: trackingCount },
                ]}
                value={activeFilter}
                onChange={setActiveFilter}
              />
            </View>
            <View style={styles.searchContainer}>
              <Search size={16} color={Colors.secondary} />
              <TextInput
                style={styles.searchInput}
                placeholder="Tìm theo tên hoặc mã y tế…"
                placeholderTextColor={Colors.secondary}
                value={search}
                onChangeText={setSearch}
              />
            </View>

            {loading ? (
              <View style={styles.stateBox}>
                <ActivityIndicator size="large" color={Colors.brandGreen} />
                <Text style={styles.stateText}>Đang tải danh sách bệnh nhân…</Text>
              </View>
            ) : error ? (
              <View style={styles.stateBox}>
                <Text style={styles.stateError}>{error}</Text>
                <TouchableOpacity style={styles.retryBtn} onPress={() => fetchPatients(page, debouncedSearch)} accessibilityRole="button">
                  <Text style={styles.retryBtnText}>Tải lại</Text>
                </TouchableOpacity>
              </View>
            ) : filtered.length === 0 ? (
              <View style={styles.stateBox}>
                <Text style={styles.stateTitle}>Không tìm thấy bệnh nhân nào</Text>
                <Text style={styles.stateText}>{search ? 'Thử tìm bằng tên khác hoặc mã y tế.' : 'Chưa có bệnh nhân trong nhóm này.'}</Text>
              </View>
            ) : wide ? (
              <View style={styles.table}>
                <View style={[styles.tr, styles.thead]}>
                  <Text style={[styles.th, styles.cName]}>Bệnh nhân</Text>
                  <Text style={[styles.th, styles.cInfo]}>Giới tính, tuổi</Text>
                  <Text style={[styles.th, styles.cPhone]}>Điện thoại</Text>
                  <Text style={[styles.th, styles.cLab]}>Xét nghiệm</Text>
                  <Text style={[styles.th, styles.cVital]}>Sinh hiệu gần nhất</Text>
                  <Text style={[styles.th, styles.cStatus]}>Tình trạng</Text>
                  <Text style={[styles.th, styles.cActions, styles.thRight]}>Thao tác</Text>
                </View>
                <FlatList
                  data={filtered}
                  keyExtractor={(item) => String(item.id)}
                  scrollEnabled={false}
                  initialNumToRender={12}
                  maxToRenderPerBatch={12}
                  windowSize={7}
                  renderItem={({ item: patient }) => (
                    <Pressable
                      onPress={() => openDetail(patient)}
                      accessibilityRole="button"
                      accessibilityLabel={`Mở hồ sơ ${patient.name}`}
                      style={({ hovered }) => [styles.tr, styles.trBody, hovered && styles.trHover]}
                    >
                      <View style={[styles.cName, styles.nameCell]}>
                        <View style={styles.avatar}><Text style={styles.avatarText}>{initialsOf(patient.name)}</Text></View>
                        <View style={styles.grow}>
                          <Text style={styles.patientName} numberOfLines={2}>{patient.name}</Text>
                          <Text style={styles.cellSub}>{patient.id}</Text>
                        </View>
                      </View>
                      <Text style={[styles.cellText, styles.cInfo]}>{patient.genderAge || '—'}</Text>
                      <Text style={[styles.cellNum, styles.cPhone]}>{patient.phone || '—'}</Text>
                      <Text style={[styles.cellText, styles.cLab]}>{patient.labText}</Text>
                      <Text style={[styles.cellNum, styles.cVital]}>{patient.vitalText}</Text>
                      <View style={styles.cStatus}>
                        <View style={[styles.statusBadge, { backgroundColor: patient.badgeColor }]}>
                          <Text style={[styles.statusText, { color: patient.textColor }]}>{patient.status}</Text>
                        </View>
                      </View>
                      <View style={[styles.cActions, styles.rowActions]}>
                        {canReadFilms ? (
                          <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={() => openFilms(patient)} accessibilityRole="button">
                            <Text style={styles.btnSecondaryText}>Phim MRI/CT</Text>
                          </TouchableOpacity>
                        ) : null}
                        {canCreateFilm ? (
                          <TouchableOpacity style={[styles.btn, styles.btnGhost]} onPress={() => newFilm(patient)} accessibilityRole="button">
                            <Text style={styles.btnGhostText}>Nhập phim</Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    </Pressable>
                  )}
                />
              </View>
            ) : (
              <FlatList
                data={filtered}
                keyExtractor={(item) => String(item.id)}
                scrollEnabled={false}
                initialNumToRender={12}
                maxToRenderPerBatch={12}
                windowSize={7}
                contentContainerStyle={styles.list}
                renderItem={({ item: patient }) => (
                  <View style={styles.card}>
                    <Pressable onPress={() => openDetail(patient)} accessibilityRole="button" style={styles.cardTop}>
                      <View style={styles.avatar}><Text style={styles.avatarText}>{initialsOf(patient.name)}</Text></View>
                      <View style={styles.grow}>
                        <Text style={styles.patientName}>{patient.name}</Text>
                        <Text style={styles.cellSub}>{[patient.id, patient.genderAge].filter(Boolean).join(', ')}</Text>
                      </View>
                      <View style={[styles.statusBadge, { backgroundColor: patient.badgeColor }]}>
                        <Text style={[styles.statusText, { color: patient.textColor }]}>{patient.status}</Text>
                      </View>
                    </Pressable>
                    <Text style={styles.cardMeta}>Xét nghiệm: {patient.labText}. Sinh hiệu: {patient.vitalText}.</Text>
                    <View style={styles.cardActions}>
                      <TouchableOpacity style={[styles.btn, styles.btnPrimary]} onPress={() => openDetail(patient)} accessibilityRole="button">
                        <Text style={styles.btnPrimaryText}>Mở hồ sơ</Text>
                      </TouchableOpacity>
                      {canReadFilms ? (
                        <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={() => openFilms(patient)} accessibilityRole="button">
                          <Text style={styles.btnSecondaryText}>Phim MRI/CT</Text>
                        </TouchableOpacity>
                      ) : null}
                      {canCreateFilm ? (
                        <TouchableOpacity style={[styles.btn, styles.btnGhost]} onPress={() => newFilm(patient)} accessibilityRole="button">
                          <Text style={styles.btnGhostText}>Nhập phim</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  </View>
                )}
              />
            )}
            {!loading && !error && totalPages > 1 ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14, paddingVertical: 10, paddingHorizontal: 14, backgroundColor: '#FFFFFF', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0' }}>
                <TouchableOpacity
                  style={[styles.btn, styles.btnGhost, page <= 1 && { opacity: 0.45 }]}
                  disabled={page <= 1}
                  onPress={() => setPage((p) => Math.max(1, p - 1))}
                  accessibilityRole="button"
                >
                  <Text style={styles.btnGhostText}>← Trang trước</Text>
                </TouchableOpacity>
                <Text style={{ fontSize: 13, fontWeight: '600', color: Colors.slateMuted }}>
                  Trang {page} / {totalPages} (Tổng {totalCount} bệnh nhân)
                </Text>
                <TouchableOpacity
                  style={[styles.btn, styles.btnGhost, page >= totalPages && { opacity: 0.45 }]}
                  disabled={page >= totalPages}
                  onPress={() => setPage((p) => Math.min(totalPages, p + 1))}
                  accessibilityRole="button"
                >
                  <Text style={styles.btnGhostText}>Trang sau →</Text>
                </TouchableOpacity>
              </View>
            ) : null}
          </PageContainer>
        </ScrollView>
      </View>
    </ResponsiveLayout>
  );
};

export default DoctorPatientListScreen;
