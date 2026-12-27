import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Building2 } from 'lucide-react-native';

export default function HospitalBedManagementView() {
  return (
    <View style={styles.card}>
      <View style={styles.iconWrap}>
        <Building2 size={24} color="#0F766E" />
      </View>
      <Text style={styles.title}>Sơ đồ Giường bệnh & Điều phối Cấp cứu</Text>
      <Text style={styles.desc}>
        Bảng điều phối sơ đồ giường Neuro-ICU, tiếp nhận bàn giao ISBAR và kích hoạt báo động nội viện chỉ khả dụng trên giao diện trình duyệt Web.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#CCFBF1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 15, fontWeight: '700', color: '#0F172A', textAlign: 'center' },
  desc: { fontSize: 13, color: '#475569', textAlign: 'center', lineHeight: 19 },
});

