import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Colors from '../constants/colors';
import performLogout from '../utils/logout';
import { portalLoginRoute } from '../utils/navigationRef';
import { isRateLimitError } from '../utils/apiErrors';
import { apiRequest } from '../utils/apiClient';

import AdminMetricsView from '../components/AdminMetricsView';
import AdminUsersView from '../components/AdminUsersView';
import AdminDatasetsView from '../components/AdminDatasetsView';
import AdminAuditLogsView from '../components/AdminAuditLogsView';
import SystemOpsView from '../components/SystemOpsView';
import AdminAIConfigView from '../components/AdminAIConfigView';

const TABS = [
  { key: 'metrics', label: 'Dashboard', icon: '📊' },
  { key: 'users', label: 'Người dùng', icon: '👥' },
  { key: 'datasets', label: 'Dataset', icon: '🗄️' },
  { key: 'audit-logs', label: 'Audit Logs', icon: '📋' },
  { key: 'system-ops', label: 'Vận hành', icon: '⚙️' },
  { key: 'ai-config', label: 'AI Config', icon: '🧠' },
];

const normalizeAdminTab = (tab) => (tab === 'saas-suite' ? 'system-ops' : tab);
const VALID_TAB_KEYS = new Set(TABS.map((t) => t.key));

const AdminBackofficeScreen = ({ navigation, route }) => {
  const paramTab = normalizeAdminTab(route?.params?.tab);
  const [activeTab, setActiveTab] = useState(VALID_TAB_KEYS.has(paramTab) ? paramTab : 'metrics');
  const [usersRoleFilter, setUsersRoleFilter] = useState('all');
  const [adminUser, setAdminUser] = useState(null);
  const [authorized, setAuthorized] = useState(null);

  useEffect(() => {
    if (VALID_TAB_KEYS.has(paramTab)) setActiveTab(paramTab);
  }, [paramTab]);

  useEffect(() => {
    let mounted = true;
    apiRequest('/auth/me')
      .then((data) => {
        if (!mounted) return;
        if (data?.user && ['admin', 'system_admin'].includes(data.user.role)) {
          setAdminUser(data.user);
          setAuthorized(true);
        } else {
          setAuthorized(false);
          navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
        }
      })
      .catch(async (err) => {
        if (!mounted || isRateLimitError(err)) return;
        console.error('Failed to fetch admin profile:', err);
        setAuthorized(false);
        await performLogout();
        navigation.reset({ index: 0, routes: [{ name: portalLoginRoute() }] });
      });
    return () => {
      mounted = false;
    };
  }, [navigation]);

  const handleLogout = async () => {
    await performLogout();
    navigation.reset({
      index: 0,
      routes: [{ name: portalLoginRoute() }],
    });
  };

  const handleSelectTab = (tab, opts = {}) => {
    if (tab === 'users' && opts?.roleFilter !== undefined) {
      setUsersRoleFilter(opts.roleFilter);
    }
    setActiveTab(tab);
  };

  const renderActiveView = () => {
    switch (activeTab) {
      case 'metrics':
        return <AdminMetricsView onSelectTab={handleSelectTab} />;
      case 'users':
        return <AdminUsersView initialRoleFilter={usersRoleFilter} />;
      case 'datasets':
        return <AdminDatasetsView />;
      case 'audit-logs':
        return <AdminAuditLogsView />;
      case 'system-ops':
        return <SystemOpsView />;
      case 'ai-config':
        return <AdminAIConfigView />;
      default:
        return null;
    }
  };

  const initials = adminUser?.profile?.name
    ? adminUser.profile.name.split(' ').filter(Boolean).map((w) => w[0]).join('').substring(0, 2).toUpperCase()
    : adminUser?.email
      ? adminUser.email.substring(0, 2).toUpperCase()
      : 'AD';

  if (authorized !== true) {
    return (
      <SafeAreaView style={styles.authGate}>
        <ActivityIndicator size="large" color={Colors.brandGreen} />
        <Text style={styles.authGateText}>Đang xác thực quyền Quản trị viên...</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={styles.logoBadge}>
            <Text style={styles.logoBadgeText}>🛡️</Text>
          </View>
          <View>
            <Text style={styles.headerTitle}>NeuroScan AI</Text>
            <Text style={styles.headerSubtitle}>Admin Console</Text>
          </View>
        </View>
        <View style={styles.headerRight}>
          <View style={styles.avatarWrap}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{initials}</Text>
            </View>
            <View style={styles.onlineDot} />
          </View>
          <TouchableOpacity onPress={handleLogout} style={styles.logoutBtn}>
            <Text style={styles.logoutText}>Thoát</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Tab bar */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabBar}
        contentContainerStyle={styles.tabBarContent}
      >
        {TABS.map((tab) => (
          <TouchableOpacity
            key={tab.key}
            onPress={() => setActiveTab(tab.key)}
            style={[styles.tabChip, activeTab === tab.key && styles.tabChipActive]}
          >
            <Text style={styles.tabIcon}>{tab.icon}</Text>
            <Text style={[styles.tabLabel, activeTab === tab.key && styles.tabLabelActive]}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity
          onPress={() => navigation.navigate('SupportTicketsAdmin')}
          style={[styles.tabChip, { borderWidth: 1, borderColor: '#CBD5E1' }]}
        >
          <Text style={styles.tabIcon}>💬</Text>
          <Text style={styles.tabLabel}>Hỗ trợ</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => navigation.navigate('ComplianceCenter')}
          style={[styles.tabChip, { borderWidth: 1, borderColor: '#CBD5E1' }]}
        >
          <Text style={styles.tabIcon}>🛡️</Text>
          <Text style={styles.tabLabel}>Tuân thủ</Text>
        </TouchableOpacity>
      </ScrollView>

      {/* Content */}
      <ScrollView style={styles.content} contentContainerStyle={styles.contentContainer}>
        {renderActiveView()}
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F3F7FC',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: Colors.black,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  logoBadge: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: Colors.brandGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoBadgeText: {
    fontSize: 16,
  },
  headerTitle: {
    color: Colors.white,
    fontWeight: 'bold',
    fontSize: 15,
  },
  headerSubtitle: {
    color: '#9ca3af',
    fontSize: 12,
    marginTop: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  avatarWrap: {
    position: 'relative',
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    color: Colors.white,
    fontSize: 12,
    fontWeight: 'bold',
  },
  onlineDot: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: Colors.success,
    borderWidth: 1.5,
    borderColor: Colors.black,
  },
  logoutBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  logoutText: {
    color: '#f87171',
    fontSize: 12,
    fontWeight: '700',
  },
  tabBar: {
    flexGrow: 0,
    backgroundColor: Colors.white,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
  },
  tabBarContent: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 8,
  },
  tabChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: Colors.background,
  },
  tabChipActive: {
    backgroundColor: Colors.brandGreen,
  },
  tabIcon: {
    fontSize: 12,
  },
  tabLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.secondary,
  },
  tabLabelActive: {
    color: Colors.white,
  },
  content: {
    flex: 1,
  },
  contentContainer: {
    padding: 12,
    paddingBottom: 40,
  },
  authGate: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#F3F7FC',
    padding: 24,
  },
  authGateText: {
    marginTop: 12,
    color: Colors.secondary,
    fontSize: 13,
    fontWeight: '600',
  },
});

export default AdminBackofficeScreen;
