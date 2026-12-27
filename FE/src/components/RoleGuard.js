import React, { useEffect, useState } from 'react';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import { defaultRouteForRole, portalLoginRoute, resetTo } from '../utils/navigationRef';
import { getShellState, ensureShellUser } from '../utils/shellStore';
import { safeStorage } from '../utils/safeStorage';
import Colors from '../constants/colors';

export const ROUTE_ROLE_GROUPS = {
  SYSTEM_ADMIN: ['admin', 'system_admin'],
  HOSPITAL_ADMIN: ['hospital_admin'],
  CLINICAL_AUDIT: ['hospital_admin', 'department_head'],
  COMPLIANCE_CENTER: ['admin', 'system_admin', 'hospital_admin'],
  EMR_DASHBOARD: ['hospital_admin', 'department_head', 'doctor', 'radiologist', 'lab_technician', 'nurse', 'receptionist', 'pharmacist'],
  DOCTOR_WORK_QUEUE: ['hospital_admin', 'department_head', 'doctor', 'radiologist', 'technician', 'nurse', 'receptionist'],
  NURSE_RECEPTION: ['hospital_admin', 'department_head', 'nurse', 'receptionist'],
  PHARMACY_QUEUE: ['hospital_admin', 'department_head', 'pharmacist'],
};

/**
 * Pure access decision helper for route-level RoleGuard (testable in Node without RN runtime).
 * Returns `{ allowed: true, redirectTo: null }` when role is permitted,
 * or `{ allowed: false, redirectTo }` redirecting unauthenticated callers to portal login
 * and unauthorized authenticated callers to their role's default landing route.
 */
export function evaluateRoleAccess(role, allowedRoles = [], loginFallback = null) {
  if (!role) {
    return { allowed: false, redirectTo: loginFallback || portalLoginRoute() };
  }
  if (!Array.isArray(allowedRoles) || allowedRoles.length === 0) {
    return { allowed: true, redirectTo: null };
  }
  if (allowedRoles.includes(role)) {
    return { allowed: true, redirectTo: null };
  }
  return { allowed: false, redirectTo: defaultRouteForRole(role) };
}

const readCachedRoleSync = () => {
  const shellRole = getShellState()?.user?.role;
  if (shellRole) return shellRole;
  try {
    const raw = safeStorage.getItem('user');
    return raw ? JSON.parse(raw)?.role || null : null;
  } catch {
    return null;
  }
};

const RoleGuard = ({ allowedRoles, navigation, children }) => {
  const initialRole = readCachedRoleSync();
  const initialEval = initialRole ? evaluateRoleAccess(initialRole, allowedRoles) : null;
  const [status, setStatus] = useState(
    initialEval?.allowed ? 'allowed' : initialEval ? 'denied' : 'checking'
  );

  useEffect(() => {
    let active = true;

    const enforce = (role) => {
      if (!active) return;
      const decision = evaluateRoleAccess(role, allowedRoles);
      if (decision.allowed) {
        setStatus('allowed');
      } else {
        setStatus('denied');
        if (navigation?.reset) {
          navigation.reset({ index: 0, routes: [{ name: decision.redirectTo }] });
        } else {
          resetTo(decision.redirectTo);
        }
      }
    };

    const syncRole = readCachedRoleSync();
    if (syncRole) {
      enforce(syncRole);
      return () => { active = false; };
    }

    (async () => {
      try {
        const storedRaw = await safeStorage.getItemAsync?.('user');
        const storedRole = storedRaw ? JSON.parse(storedRaw)?.role || null : null;
        if (storedRole) {
          enforce(storedRole);
          return;
        }
      } catch {
        // fallback to server session check below
      }
      try {
        const verifiedUser = await ensureShellUser();
        enforce(verifiedUser?.role || null);
      } catch {
        enforce(null);
      }
    })();

    return () => { active = false; };
  }, [allowedRoles, navigation]);

  if (status !== 'allowed') {
    return (
      <View style={styles.guardFallback}>
        <ActivityIndicator size="large" color={Colors.brandGreen || '#067A5E'} />
      </View>
    );
  }

  return children;
};

/**
 * HOC wraps a screen component at module scope so React Navigation keeps a stable component reference
 * (no inline render functions, no remounts, zero UI flash for unauthorized roles).
 */
export function withRoleGuard(Component, allowedRoles) {
  const GuardedScreen = (props) => (
    <RoleGuard allowedRoles={allowedRoles} navigation={props.navigation}>
      <Component {...props} />
    </RoleGuard>
  );
  GuardedScreen.displayName = `RoleGuard(${Component.displayName || Component.name || 'Screen'})`;
  return GuardedScreen;
}

const styles = StyleSheet.create({
  guardFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F8FAFC',
  },
});

export default RoleGuard;

