import { PAPER_BLANK, SHORT_BLANK } from '../../utils/paperFields';
import React from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import Colors from '../../constants/colors';
import { FlaskConical, Droplets, Edit2 } from 'lucide-react';

// Khớp BE /api/lis/receiver: KTV xét nghiệm nhập; bác sĩ nhập tay khi máy LIS không gửi được
const LAB_RESULT_ENTRY_ROLES = ['doctor', 'department_head', 'lab_technician'];
// Người nhập kết quả không tự duyệt (khớp BE verifyLisResults)
const enteredByMe = (order, user) => Boolean(order?.resulted_by) && String(order.resulted_by) === String(user?._id || user?.id || '');

const LabOrdersTab = ({
  isDesktop,
  labOrders = [],
  selectedOrder,
  setSelectedOrder,
  currentUser,
  handleCreateLabOrder,
  patient,
  isEditingLab,
  setIsEditingLab,
  getAbnormalDirection,
  renderManualLabForm,
  advanceLabOrder,
  labActionBusy = false,
  styles,
}) => {
  return (
    <View style={isDesktop ? styles.desktopRow : styles.mobileColumn}>
      {/* Cột trái: Danh sách phiếu xét nghiệm & Tạo phiếu mới */}
      <View style={isDesktop ? styles.sideCol : styles.fullWidth}>
        <View style={styles.card}>
          <Text style={styles.cardTitleText}>Phiếu chỉ định ({labOrders.length})</Text>
          <Text style={styles.cardSubtitleText}>Chọn phiếu xét nghiệm để xem kết quả chi tiết</Text>
          
          <View style={styles.labOrdersList}>
            {labOrders.map((order) => {
              const isSelected = selectedOrder?._id === order._id;
              const date = new Date(order.ordered_at);
              return (
                <TouchableOpacity
                  key={order._id}
                  style={[styles.orderItem, isSelected && styles.selectedOrderItem]}
                  onPress={() => setSelectedOrder(order)}
                >
                  <View style={styles.orderItemHeader}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      {order.category === 'HOA_SINH' ? (
                        <FlaskConical size={14} color={isSelected ? Colors.brandGreen : '#0284C7'} />
                      ) : (
                        <Droplets size={14} color={isSelected ? Colors.brandGreen : '#B91C1C'} />
                      )}
                      <Text style={[styles.orderCategoryText, isSelected && styles.selectedOrderText]}>
                        {order.category === 'HOA_SINH' ? 'Hóa sinh máu' : 'Huyết học'}
                      </Text>
                    </View>
                    <View style={[styles.statusBadgeSmall, ['VERIFIED', 'COMPLETED'].includes(order.status) ? styles.badgeSuccess : styles.badgePending]}>
                      <Text style={styles.badgeTextSmall}>
                        {['VERIFIED', 'COMPLETED'].includes(order.status)
                          ? 'Đã trả KQ'
                          : order.status === 'RESULTED'
                            ? 'Chờ duyệt'
                            : order.status === 'REJECTED'
                              ? 'Từ chối mẫu'
                              : ['COLLECTED', 'PROCESSING'].includes(order.status)
                                ? 'Đang XN'
                                : 'Chờ lấy mẫu'}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.orderBarcodeText}>Mã vạch: {order.barcode || '—'}</Text>
                  <Text style={styles.orderDateText}>
                    Yêu cầu: {String(date.getHours()).padStart(2, '0')}:{String(date.getMinutes()).padStart(2, '0')} - {String(date.getDate()).padStart(2, '0')}/{String(date.getMonth() + 1).padStart(2, '0')}
                  </Text>
                </TouchableOpacity>
              );
            })}

            {labOrders.length === 0 && (
              <Text style={styles.emptyText}>Chưa có chỉ định xét nghiệm nào.</Text>
            )}
          </View>

          {/* Bác sĩ/Điều dưỡng/KTV XN có quyền chỉ định xét nghiệm mới */}
          {['doctor', 'department_head', 'nurse', 'lab_technician', 'technician'].includes(currentUser?.role) && (
            <View style={styles.createOrderActions}>
              <Text style={styles.actionSectionTitle}>Yêu cầu xét nghiệm mới</Text>
              <View style={styles.buttonRow}>
                <TouchableOpacity
                  disabled={labActionBusy}
                  style={[styles.actionBtnOutline, { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderColor: Colors.brandGreen }, labActionBusy && { opacity: 0.6 }]}
                  onPress={() => handleCreateLabOrder('HOA_SINH')}
                >
                  <FlaskConical size={14} color={Colors.brandGreen} />
                  <Text style={[styles.actionBtnOutlineText, { color: Colors.brandGreen }]}>Hóa Sinh</Text>
                </TouchableOpacity>
                
                <TouchableOpacity
                  disabled={labActionBusy}
                  style={[styles.actionBtnOutline, { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderColor: '#B91C1C' }, labActionBusy && { opacity: 0.6 }]}
                  onPress={() => handleCreateLabOrder('HUYET_HOC')}
                >
                  <Droplets size={14} color="#B91C1C" />
                  <Text style={[styles.actionBtnOutlineText, { color: '#B91C1C' }]}>Huyết Học</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </View>

      {/* Cột phải: Chi tiết phiếu kết quả & LIS Simulator */}
      <View style={isDesktop ? styles.mainCol : styles.fullWidth}>
        {selectedOrder ? (
          <View>
            {/* Bảng kết quả xét nghiệm chuẩn Y tế */}
            <View style={styles.labReportSheet}>
              {/* Tiêu đề biểu mẫu */}
              <View style={styles.reportHeader}>
                <View style={styles.reportHeaderLeft}>
                  <Text style={styles.hospitalName}>SỞ Y TẾ: {SHORT_BLANK}</Text>
                  <Text style={styles.hospitalSub}>CƠ SỞ KCB: {PAPER_BLANK}</Text>
                </View>
                <View style={styles.reportHeaderRight}>
                  <Text style={styles.departmentName}>KHOA XÉT NGHIỆM CHI NHÁNH 1</Text>
                  <Text style={styles.barcodeLabel}>Barcode: {selectedOrder.barcode || '—'}</Text>
                </View>
              </View>

              <Text style={styles.reportTitle}>PHIẾU KẾT QUẢ XÉT NGHIỆM</Text>
              <Text style={styles.reportSubtitle}>
                Chuyên khoa: {selectedOrder.category === 'HOA_SINH' ? 'Hóa sinh máu' : 'Huyết học tế bào'}
              </Text>

              {/* Thông tin hành chính bệnh nhân trên phiếu */}
              <View style={styles.reportDemographics}>
                <View style={styles.demoRow}>
                  <Text style={styles.demoLabel}>Họ tên bệnh nhân:</Text>
                  <Text style={styles.demoVal}>{patient?.profile?.name || 'N/A'}</Text>
                  
                  <Text style={styles.demoLabel}>Giới tính:</Text>
                  <Text style={styles.demoVal}>{selectedOrder.patient_gender || patient?.profile?.gender || '—'}</Text>
                </View>
                <View style={styles.demoRow}>
                  <Text style={styles.demoLabel}>Số điện thoại:</Text>
                  <Text style={styles.demoVal}>
                    {(() => {
                      const rawPhone = patient?.profile?.phone || patient?.phone || '';
                      if (typeof rawPhone === 'string' && /^[a-f0-9]{64}$/i.test(rawPhone.trim())) {
                        return patient?.profile?.phoneLast4 ? `•••• ${patient.profile.phoneLast4}` : 'Chưa cập nhật';
                      }
                      return rawPhone || (patient?.profile?.phoneLast4 ? `•••• ${patient.profile.phoneLast4}` : 'Chưa cập nhật');
                    })()}
                  </Text>

                  <Text style={styles.demoLabel}>Thời gian chỉ định:</Text>
                  <Text style={styles.demoVal}>
                    {new Date(selectedOrder.ordered_at).toLocaleString('vi-VN')}
                  </Text>
                </View>
                {selectedOrder.resulted_at && (
                  <View style={styles.demoRow}>
                    <Text style={styles.demoLabel}>Thời gian trả kết quả:</Text>
                    <Text style={[styles.demoVal, { color: Colors.success, fontWeight: 'bold' }]}>
                      {new Date(selectedOrder.resulted_at).toLocaleString('vi-VN')}
                    </Text>
                  </View>
                )}
              </View>

              {selectedOrder.status === 'PENDING' && ['nurse', 'technician', 'lab_technician', 'doctor', 'department_head', 'hospital_admin'].includes(currentUser?.role) && (
                <TouchableOpacity disabled={labActionBusy} style={[styles.saveManualBtn, labActionBusy && { opacity: 0.6 }]} onPress={() => advanceLabOrder(selectedOrder, 'collect', 'Đã ghi nhận lấy mẫu.')}>
                  <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>Ghi nhận đã lấy mẫu</Text>
                </TouchableOpacity>
              )}
              {selectedOrder.status === 'RESULTED' && ['doctor', 'department_head'].includes(currentUser?.role) && enteredByMe(selectedOrder, currentUser) && (
                <Text style={styles.emptyText}>Bạn đã nhập kết quả phiếu này nên không tự duyệt được. Cần bác sĩ khác duyệt.</Text>
              )}
              {selectedOrder.status === 'RESULTED' && ['doctor', 'department_head'].includes(currentUser?.role) && !enteredByMe(selectedOrder, currentUser) && (
                <TouchableOpacity disabled={labActionBusy} style={[styles.saveManualBtn, labActionBusy && { opacity: 0.6 }]} onPress={() => advanceLabOrder(selectedOrder, 'verify', 'Đã duyệt kết quả xét nghiệm.')}>
                  <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>Duyệt kết quả xét nghiệm</Text>
                </TouchableOpacity>
              )}
              {selectedOrder.status === 'RESULTED' && !isEditingLab && LAB_RESULT_ENTRY_ROLES.includes(currentUser?.role) && (
                <TouchableOpacity
                  style={[styles.editLabResultsBtn, { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: '#ECFEFF', borderWidth: 1, borderColor: Colors.brandGreen }]}
                  onPress={() => setIsEditingLab(true)}
                >
                  <Edit2 size={14} color={Colors.brandGreen} />
                  <Text style={[styles.editLabResultsBtnText, { color: Colors.brandGreen }]}>Chỉnh sửa kết quả xét nghiệm</Text>
                </TouchableOpacity>
              )}

              {(selectedOrder.hasCriticalValue || (selectedOrder.results || []).some((r) => r.is_critical)) && (
                <View style={{ backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#DC2626', borderRadius: 8, padding: 10, marginBottom: 12 }}>
                  <Text style={{ color: '#991B1B', fontWeight: '700', fontSize: 12 }}>
                    ⚠️ CẢNH BÁO GIÁ TRỊ NGUY KỊCH (CRITICAL VALUE): Cần thông báo bác sĩ điều trị xử trí ngay.
                  </Text>
                </View>
              )}

              {/* Bảng kết quả chi tiết */}
              {(currentUser?.role === 'patient' ? ['VERIFIED', 'COMPLETED'] : ['RESULTED', 'VERIFIED', 'COMPLETED']).includes(selectedOrder.status) && !isEditingLab ? (
                <View style={styles.tableContainer}>
                  <View style={styles.tableRowHeader}>
                    <Text style={[styles.colHeader, { flex: 2.2 }]}>Tên chỉ số xét nghiệm</Text>
                    <Text style={[styles.colHeader, { flex: 1.2 }]}>Trị số kết quả</Text>
                    <Text style={[styles.colHeader, { flex: 0.8 }]}>Đơn vị</Text>
                    <Text style={[styles.colHeader, { flex: 1.8 }]}>Khoảng tham chiếu</Text>
                    <Text style={[styles.colHeader, { flex: 0.8, textAlign: 'center' }]}>Cảnh báo</Text>
                  </View>
                  
                  {selectedOrder.results.map((res, index) => {
                    const direction = getAbnormalDirection(res);
                    return (
                      <View
                        key={index}
                        style={[
                          styles.tableRow,
                          res.is_abnormal && styles.tableRowAbnormal,
                          index === selectedOrder.results.length - 1 && styles.lastTableRow
                        ]}
                      >
                        <Text style={[styles.colCell, { flex: 2.2 }, res.is_abnormal && styles.textAbnormalBold]}>
                          {res.biomarker_name} ({res.biomarker_code})
                        </Text>
                        <Text style={[styles.colCell, { flex: 1.2 }, res.is_abnormal && styles.textAbnormalBold]}>
                          {res.value_result}
                        </Text>
                        <Text style={[styles.colCell, { flex: 0.8 }, res.is_abnormal && styles.textAbnormalBold]}>
                          {res.unit}
                        </Text>
                        <Text style={[styles.colCell, { flex: 1.8 }, styles.textMuted]}>
                          {res.reference_range_display || '—'}
                        </Text>
                        <View style={[styles.colCell, { flex: 0.8, alignItems: 'center', justifyContent: 'center' }]}>
                          {res.is_abnormal && (
                            <View style={styles.alertIndicator}>
                              <Text style={styles.alertIndicatorText}>{direction}</Text>
                            </View>
                          )}
                        </View>
                      </View>
                    );
                  })}
                </View>
              ) : LAB_RESULT_ENTRY_ROLES.includes(currentUser?.role) && !['VERIFIED', 'COMPLETED'].includes(selectedOrder.status) ? (
                renderManualLabForm()
              ) : (
                <View style={styles.pendingReportBox}>
                  <ActivityIndicator size="small" color={Colors.brandGreen} style={{ marginBottom: 12 }} />
                  <Text style={styles.pendingReportText}>Đang chờ kết quả từ phòng xét nghiệm LIS...</Text>
                  <Text style={styles.pendingReportSubText}>
                    Hệ thống sẽ tự động cập nhật ngay khi phòng xét nghiệm trả kết quả.
                  </Text>
                </View>
              )}

              <View style={styles.signatureRow}>
                <Text style={styles.signatureTitle}>TRƯỞNG KHOA XÉT NGHIỆM</Text>
                <Text style={styles.signatureSigned}>
                  {['VERIFIED', 'COMPLETED'].includes(selectedOrder.status) ? 'Đã phê duyệt điện tử' : 'Chờ bác sĩ duyệt kết quả'}
                </Text>
              </View>
            </View>
          </View>
        ) : (
          <View style={styles.noOrderSelectedCard}>
            <Text style={styles.noOrderSelectedText}>Chọn phiếu xét nghiệm ở menu bên trái để xem báo cáo chi tiết.</Text>
          </View>
        )}
      </View>
    </View>
  );
};

export default LabOrdersTab;
