import React from 'react';
import { Modal, View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Building2, X } from 'lucide-react-native';

export default function EdHandoffModal({ isOpen, onClose }) {
  if (!isOpen) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.box}>
          <View style={styles.header}>
            <View style={styles.titleRow}>
              <Building2 size={18} color="#2563EB" />
              <Text style={styles.title}>Bàn giao ISBAR từ Khoa Cấp cứu</Text>
            </View>
            <TouchableOpacity onPress={onClose}>
              <X size={18} color="#64748B" />
            </TouchableOpacity>
          </View>
          <Text style={styles.body}>
            Biểu mẫu bàn giao ISBAR trực tiếp từ Khoa Cấp cứu (ED) hiện khả dụng trên giao diện trình duyệt Web.
          </Text>
          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <Text style={styles.closeText}>Đóng</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  box: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 18,
    gap: 12,
  },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 15, fontWeight: '700', color: '#1E3A8A' },
  body: { fontSize: 13, color: '#334155', lineHeight: 19 },
  closeBtn: {
    alignSelf: 'flex-end',
    backgroundColor: '#0F172A',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  closeText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
});

