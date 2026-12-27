import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { CheckCircle2, Clock } from 'lucide-react';

/**
 * Component: Con dấu Chữ ký số Điện tử Bác sĩ Chẩn đoán Hình ảnh
 * Tuân thủ Thông tư 13/2025/TT-BYT (thay TT 46/2018) & Luật Giao dịch điện tử 20/2023/QH15
 */
const DigitalSignatureBadge = ({ isSigned, radiologist, signedAt, doctorCchn, digitalSignatureMetadata }) => {
  if (isSigned) {
    const formattedDate = signedAt 
      ? new Date(signedAt).toLocaleString('vi-VN', {
          day: '2-digit', month: '2-digit', year: 'numeric',
          hour: '2-digit', minute: '2-digit', second: '2-digit'
        })
      : 'Vừa ký';

    const pki = digitalSignatureMetadata || {};
    const hasRealCa = Boolean(pki.certificateSerial) && Boolean(pki.caProvider) && pki.caProvider !== 'NONE';

    return (
      <View style={styles.signedContainer}>
        <View style={styles.stampHeader}>
          <CheckCircle2 size={16} color="#059669" />
          <Text style={styles.stampTitle}>
            {hasRealCa ? 'ĐÃ KÝ SỐ ĐIỆN TỬ BỞI BÁC SĨ CĐHA' : 'ĐÃ KÝ XÁC THỰC NỘI BỘ BỞI BÁC SĨ CĐHA (SHA-256)'}
          </Text>
        </View>
        <Text style={styles.stampText}>
          Bác sĩ ký duyệt: <Text style={styles.stampBold}>{radiologist || 'Bác sĩ CĐHA'}</Text>
        </Text>
        {Boolean(doctorCchn) && (
          <Text style={styles.stampText}>
            Chứng chỉ hành nghề: <Text style={styles.stampBold}>{doctorCchn}</Text>
          </Text>
        )}
        {/* Chỉ hiện khi có chứng thư thật — không mặc định tên nhà cung cấp CA */}
        {hasRealCa && (
          <Text style={styles.stampText}>
            Chứng thư số: <Text style={styles.stampBold}>{pki.caProvider} ({pki.certificateSerial})</Text>
          </Text>
        )}
        {Boolean(pki.signedHash) && (
          <Text style={styles.stampHash}>
            Mã băm toàn vẹn: {pki.signedHash.slice(0, 16)}...{pki.signedHash.slice(-8)} (SHA-256)
          </Text>
        )}
        <Text style={styles.stampTimestamp}>
          {hasRealCa ? 'Thời điểm ký số' : 'Thời điểm ký xác thực'}: {formattedDate}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.pendingContainer}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
        <Clock size={14} color="#D97706" />
        <Text style={styles.pendingText}>
          Đang chờ Bác sĩ Chẩn đoán hình ảnh thẩm định và ký duyệt
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  signedContainer: {
    backgroundColor: '#ECFDF5',
    borderWidth: 1.5,
    borderColor: '#059669',
    borderRadius: 10,
    padding: 12,
    marginVertical: 10,
  },
  stampHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  stampTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#059669',
    letterSpacing: 0.5,
  },
  stampText: {
    fontSize: 12,
    color: '#1E293B',
    marginTop: 2,
  },
  stampBold: {
    fontWeight: '700',
    color: '#0F172A',
  },
  stampTimestamp: {
    fontSize: 11,
    color: '#64748B',
    fontStyle: 'italic',
    marginTop: 4,
  },
  stampHash: {
    fontSize: 10,
    color: '#047857',
    marginTop: 3,
    backgroundColor: '#D1FAE5',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    alignSelf: 'flex-start',
  },
  pendingContainer: {
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#F59E0B',
    borderRadius: 8,
    padding: 10,
    marginVertical: 10,
  },
  pendingText: {
    fontSize: 12,
    color: '#92400E',
    fontWeight: '600',
    textAlign: 'center',
  },
});

export default DigitalSignatureBadge;
