import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * An toàn đa nền tảng cho LocalStorage & AsyncStorage:
 * Chống lỗi ReferenceError: localStorage is not defined khi chạy trên thiết bị di động / tablet Native (iOS/Android),
 * đồng thời cung cấp helper bất đồng bộ đọc được trên cả Web lẫn Native.
 */
export const safeStorage = {
  getItem: (key) => {
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        return window.localStorage.getItem(key);
      }
    } catch (e) {
      console.warn('[safeStorage] getItem error:', e);
    }
    return null;
  },
  getItemAsync: async (key) => {
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        return window.localStorage.getItem(key);
      }
      return await AsyncStorage.getItem(key);
    } catch (e) {
      console.warn('[safeStorage] getItemAsync error:', e);
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        const valStr = typeof value === 'string' ? value : JSON.stringify(value);
        window.localStorage.setItem(key, valStr);
      }
    } catch (e) {
      console.warn('[safeStorage] setItem error:', e);
    }
  },
  setItemAsync: async (key, value) => {
    try {
      const valStr = typeof value === 'string' ? value : JSON.stringify(value);
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        window.localStorage.setItem(key, valStr);
        return;
      }
      await AsyncStorage.setItem(key, valStr);
    } catch (e) {
      console.warn('[safeStorage] setItemAsync error:', e);
    }
  },
  removeItem: (key) => {
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        window.localStorage.removeItem(key);
      }
    } catch (e) {
      console.warn('[safeStorage] removeItem error:', e);
    }
  },
  removeItemAsync: async (key) => {
    try {
      if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        window.localStorage.removeItem(key);
        return;
      }
      await AsyncStorage.removeItem(key);
    } catch (e) {
      console.warn('[safeStorage] removeItemAsync error:', e);
    }
  },
};

export default safeStorage;
