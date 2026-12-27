import { AppState, Platform } from 'react-native';
import { get, registerLogoutListener } from '../api/client.js';
import { safeStorage } from './safeStorage.js';

const POLL_MS = 15000;
const USER_FRESH_MS = 30000;
const SKIP_EMERGENCY_ROLES = new Set(['patient', 'admin', 'system_admin']);

const isShellHidden = () => {
  if (Platform.OS === 'web' && typeof document !== 'undefined' && document.hidden) return true;
  if (AppState?.currentState && AppState.currentState !== 'active') return true;
  return false;
};

const isAuthOrForbiddenError = (err) => {
  const status = err?.status;
  if (status === 401 || status === 403) return true;
  const msg = String(err?.message || '').toLowerCase();
  return msg.includes('401') || msg.includes('403') || msg.includes('hết hạn') || msg.includes('khóa') || msg.includes('không có quyền');
};

const readStoredRole = () => {
  try {
    return JSON.parse(safeStorage.getItem('user') || 'null')?.role || null;
  } catch {
    return null;
  }
};

let state = {
  user: null,
  userFetchedAt: 0,
  notifications: [],
  unreadCount: 0,
  activeEmergency: null,
};

const listeners = new Set();
let refCount = 0;
let pollTimer = null;
let appStateSub = null;
let visibilityListener = null;
let userFetchPromise = null;
let emergencyStopped = false;
let notifStopped = false;

const emit = () => {
  const snap = { ...state };
  listeners.forEach((fn) => {
    try { fn(snap); } catch (_) {}
  });
};

export const getShellState = () => ({ ...state });

export const setShellUser = (updatedUser) => {
  if (!updatedUser) return;
  state = { ...state, user: updatedUser, userFetchedAt: Date.now() };
  try {
    safeStorage.setItem('user', JSON.stringify(updatedUser));
  } catch {}
  emit();
};

export const clearShellEmergency = () => {
  if (!state.activeEmergency) return;
  state = { ...state, activeEmergency: null };
  emit();
};

export const fetchShellEmergencyAlerts = async () => {
  if (emergencyStopped || refCount === 0 || isShellHidden()) return;
  const role = state.user?.role || readStoredRole();
  if (!role || SKIP_EMERGENCY_ROLES.has(role)) {
    if (role && SKIP_EMERGENCY_ROLES.has(role)) emergencyStopped = true;
    return;
  }
  try {
    const res = await get('/api/v1/emergency/alerts?recentHours=24');
    if (res && res.success && Array.isArray(res.data) && res.data.length > 0) {
      const first = res.data[0];
      const pName = first.patientId?.profile?.name || first.patientId?.profile?.fullName || first.patientName || 'Bệnh nhân cấp cứu';
      const locStr = first.location?.roomNumber ? `[${first.location.roomNumber} - ${first.location.bedNumber}]` : '';
      const mId = first.patientId?.profile?.patientId || first.isbarHandoff?.hisPatientCode || locStr || 'Cấp cứu';
      const reasonStr = first.clinicalSeverity?.reasonNotes || first.isbarHandoff?.situation || first.triggerReason || first.reason || 'Cần ưu tiên xử trí khẩn cấp!';
      state = {
        ...state,
        activeEmergency: {
          ...first,
          patientName: pName,
          medicalId: mId,
          reason: reasonStr,
        },
      };
    } else if (state.activeEmergency !== null) {
      state = { ...state, activeEmergency: null };
    }
    emit();
  } catch (err) {
    if (isAuthOrForbiddenError(err)) {
      emergencyStopped = true;
    }
  }
};

export const refreshShellNotifications = async () => {
  if (notifStopped || refCount === 0 || isShellHidden()) return;
  try {
    const res = await get('/api/v1/notifications');
    if (res && res.success) {
      state = {
        ...state,
        notifications: res.data?.notifications || [],
        unreadCount: res.data?.unreadCount || 0,
      };
      emit();
    }
  } catch (err) {
    if (isAuthOrForbiddenError(err)) {
      notifStopped = true;
    }
  }
};

export const ensureShellUser = async (passedUser = null, fetchUserFn = null) => {
  if (passedUser && passedUser.role) {
    const isNewRole = state.user?.role !== passedUser.role;
    setShellUser(passedUser);
    if (isNewRole && !SKIP_EMERGENCY_ROLES.has(passedUser.role)) {
      emergencyStopped = false;
      fetchShellEmergencyAlerts();
    }
    return passedUser;
  }

  if (state.user && (Date.now() - state.userFetchedAt) < USER_FRESH_MS) {
    return state.user;
  }

  if (userFetchPromise) return userFetchPromise;

  const runner = typeof fetchUserFn === 'function' ? fetchUserFn : () => get('/auth/me');
  userFetchPromise = (async () => {
    try {
      const data = await runner();
      if (data?.user) {
        emergencyStopped = SKIP_EMERGENCY_ROLES.has(data.user.role);
        notifStopped = false;
        setShellUser(data.user);
        if (!emergencyStopped && refCount > 0) {
          fetchShellEmergencyAlerts();
        }
        return data.user;
      }
      return state.user;
    } catch {
      return state.user;
    } finally {
      userFetchPromise = null;
    }
  })();

  return userFetchPromise;
};

const runPollTick = () => {
  if (refCount === 0 || isShellHidden()) return;
  refreshShellNotifications();
  fetchShellEmergencyAlerts();
};

const startPollingIfNeeded = () => {
  if (pollTimer) return;
  runPollTick();
  pollTimer = setInterval(runPollTick, POLL_MS);

  if (Platform.OS === 'web' && typeof document !== 'undefined' && !visibilityListener) {
    visibilityListener = () => {
      if (!document.hidden) runPollTick();
    };
    document.addEventListener('visibilitychange', visibilityListener);
  }
  if (AppState?.addEventListener && !appStateSub) {
    appStateSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') runPollTick();
    });
  }
};

const stopPollingIfIdle = () => {
  if (refCount > 0) return;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (visibilityListener && Platform.OS === 'web' && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityListener);
    visibilityListener = null;
  }
  if (appStateSub) {
    try { appStateSub.remove?.(); } catch {}
    appStateSub = null;
  }
};

export const subscribeShellStore = (listener) => {
  listeners.add(listener);
  refCount += 1;
  if (refCount === 1) {
    startPollingIfNeeded();
  }
  try { listener({ ...state }); } catch {}

  return () => {
    listeners.delete(listener);
    refCount = Math.max(0, refCount - 1);
    stopPollingIfIdle();
  };
};

export const clearShellStore = () => {
  emergencyStopped = false;
  notifStopped = false;
  userFetchPromise = null;
  state = {
    user: null,
    userFetchedAt: 0,
    notifications: [],
    unreadCount: 0,
    activeEmergency: null,
  };
  emit();
};

registerLogoutListener(clearShellStore);

