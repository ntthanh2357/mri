/**
 * Single-Hospital Architecture — Seam 5 Tests (FE Role Menus, Navigation, SystemOps & SaaS Removal)
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(SRC, rel));

let passed = 0;
let failed = 0;

const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✖ FAIL: ${name}\n    → ${err.message}`);
  }
};

console.log('\n=== SEAM 5: Single-Hospital FE Menus, SystemOps & SaaS Subtraction ===');

test('Dead multi-hospital SaaS views and legacy SystemAdmin shim are removed', () => {
  for (const dead of [
    'components/AdminHospitalsView.jsx',
    'components/AdminHospitalsView.native.jsx',
    'components/AdminSaaSSuiteView.jsx',
    'components/AdminSaaSSuiteView.native.jsx',
    'screens/SystemAdminScreen.js',
    'screens/SystemAdminScreen.styles.js',
  ]) {
    assert.strictEqual(exists(dead), false, `Deleted SaaS file still exists: ${dead}`);
  }
});

test('SystemOpsView (web + native) keeps IT ops tools and removes SaaS subscriptions & tenant isolation', () => {
  for (const rel of ['components/SystemOpsView.jsx', 'components/SystemOpsView.native.jsx']) {
    const src = read(rel);
    assert.ok(src.includes('/admin/monitoring/sla'), `${rel} missing SLA endpoint`);
    assert.ok(src.includes('/admin/backup'), `${rel} missing single-hospital backup endpoint`);
    assert.ok(src.includes('/admin/restore'), `${rel} missing single-hospital restore endpoint`);
    assert.ok(src.includes('/admin/ai-models'), `${rel} missing AI models endpoint`);
    assert.ok(src.includes('/admin/announcements'), `${rel} missing announcements endpoint`);
    assert.ok(!src.includes('/admin/tenants/verify-isolation'), `${rel} still calls tenant isolation`);
    assert.ok(!src.includes('/subscription'), `${rel} still references SaaS subscription`);
  }
});

test('AdminBackofficeScreen (web + native) uses system-ops tab and excludes hospitals tab', () => {
  for (const rel of ['screens/AdminBackofficeScreen.jsx', 'screens/AdminBackofficeScreen.native.jsx']) {
    const src = read(rel);
    assert.ok(src.includes('SystemOpsView'), `${rel} must render SystemOpsView`);
    assert.ok(src.includes("'system-ops'"), `${rel} must define system-ops tab`);
    assert.ok(!src.includes('AdminHospitalsView'), `${rel} must not reference AdminHospitalsView`);
    assert.ok(!src.includes("tab === 'hospitals'") && !src.includes("case 'hospitals'"), `${rel} still handles hospitals tab`);
  }
});

test('ResponsiveLayout separates system_admin (IT) and hospital_admin (Hospital Ops) menus cleanly', () => {
  const layout = read('components/ResponsiveLayout.js');
  const hospStart = layout.indexOf("case 'hospital_admin':");
  const sysStart = layout.indexOf("case 'admin':");
  const defaultStart = layout.indexOf('default:', sysStart);

  const hospMenu = layout.slice(hospStart, sysStart);
  const sysMenu = layout.slice(sysStart, defaultStart);

  // system_admin menu: IT ops only, no hospitals tab, no clinical/financial menus
  assert.ok(sysMenu.includes("tab: 'system-ops'"), 'system_admin menu must point to system-ops');
  assert.ok(!sysMenu.includes("tab: 'hospitals'"), 'system_admin menu must not have hospitals tab');
  assert.ok(!sysMenu.includes("route: 'Financials'"), 'system_admin menu must not include Financials');
  assert.ok(!sysMenu.includes("route: 'EMRDashboard'"), 'system_admin menu must not include EMRDashboard');

  // hospital_admin menu: hospital operations & finance, no AdminBackoffice
  assert.ok(hospMenu.includes("route: 'Financials'"), 'hospital_admin menu must include Financials');
  assert.ok(hospMenu.includes("route: 'HospitalOnboarding'"), 'hospital_admin menu must include Hospital Info');
  assert.ok(!hospMenu.includes("route: 'AdminBackoffice'"), 'hospital_admin menu must not include AdminBackoffice');
});

test('No login or redirect screen routes hospital_admin via SaaS provisioned onboarding status', () => {
  for (const rel of [
    'screens/LoginScreen.js',
    'screens/WelcomeScreen.js',
    'screens/LandingScreen.js',
    'screens/StaffLoginScreen.js',
    'screens/HomeScreen.js',
    'screens/ActivateAccountScreen.js',
  ]) {
    const src = read(rel);
    assert.ok(!src.includes("hospitalStatus === 'provisioned'"), `${rel} still has provisioned onboarding redirect`);
    assert.ok(!src.includes("hStatus === 'provisioned'"), `${rel} still checks hStatus === 'provisioned'`);
  }
});

test('AdminUsersView (web + native) removes multi-hospital name input and hides legacy admin role in create form', () => {
  for (const rel of ['components/AdminUsersView.jsx', 'components/AdminUsersView.native.jsx']) {
    const src = read(rel);
    assert.ok(!src.includes('newHospitalName'), `${rel} still asks for multi-hospital name`);
    const optsStart = src.indexOf('const CREATE_ROLE_OPTIONS = [');
    const optsEnd = src.indexOf('];', optsStart);
    const optsBlock = src.slice(optsStart, optsEnd);
    assert.ok(optsBlock.includes("value: 'system_admin'"), `${rel} must expose system_admin role`);
    assert.ok(optsBlock.includes("value: 'hospital_admin'"), `${rel} must expose hospital_admin role`);
    assert.ok(!optsBlock.includes("value: 'admin'"), `${rel} must hide legacy admin role from creation`);
  }
});

test('ComplianceCenterScreen no longer fetches removed SaaS subscription-dashboard', () => {
  const src = read('screens/ComplianceCenterScreen.js');
  assert.ok(!src.includes('/admin/subscription-dashboard'), 'ComplianceCenterScreen must not call removed subscription-dashboard');
  assert.ok(!src.includes('Google Drive chưa được kích hoạt'), 'ComplianceCenterScreen must not show stale disabled-Drive message');
  assert.ok(src.includes("navigation.navigate('AdminBackoffice', { tab: 'system-ops' })"), 'ComplianceCenterScreen must link system_admin to SystemOpsView');
  assert.ok(src.includes('/api/v1/drive-storage/capacity-check'), 'ComplianceCenterScreen must retain storage capacity check');
  assert.ok(src.includes('/admin/compliance/audit-integrity'), 'ComplianceCenterScreen must retain audit integrity check');
});

test('Phase 4: Admin shared hooks neutralize CSV formula injection, manage timers safely, and Admin views meet WCAG 2.1 AA', () => {
  const auditHook = read('hooks/admin/useAdminAuditLogs.js');
  assert.ok(auditHook.includes("if (/^[=+\\-@\\t\\r]/.test(s)) s = `'${s}`;"), 'useAdminAuditLogs must neutralize CSV formula injection');
  assert.ok(read('components/AdminAuditLogsView.jsx').includes('buildAuditLogsCsv'), 'Web AdminAuditLogsView must share buildAuditLogsCsv');
  assert.ok(read('components/AdminAuditLogsView.native.jsx').includes('buildAuditLogsCsv'), 'Native AdminAuditLogsView must share buildAuditLogsCsv');

  const opsHook = read('hooks/admin/useSystemOps.js');
  assert.ok(opsHook.includes('clearTimeout'), 'useSystemOps must clear timers on unmount');
  assert.ok(read('components/SystemOpsView.jsx').includes('useManagedTimers'), 'Web SystemOpsView must use useManagedTimers');
  assert.ok(read('components/SystemOpsView.native.jsx').includes('useManagedTimers'), 'Native SystemOpsView must use useManagedTimers');

  for (const rel of [
    'components/AdminUsersView.jsx',
    'components/AdminAuditLogsView.jsx',
    'components/AdminMetricsView.jsx',
    'components/SystemOpsView.jsx',
  ]) {
    const src = read(rel);
    assert.ok(!/\btext-slate-400\b/.test(src), `${rel} still has low-contrast text-slate-400`);
    assert.ok(!/\btext-\[(?:9|9\.5|10|10\.5)px\]/.test(src), `${rel} still has sub-11px micro text`);
  }
  assert.ok(read('components/AdminUsersView.jsx').includes('role="dialog"') && read('components/AdminUsersView.jsx').includes("e.key === 'Escape'"), 'AdminUsersView modal needs dialog role & Escape close');
  assert.ok(read('components/AdminAuditLogsView.jsx').includes('role="dialog"') && read('components/AdminAuditLogsView.jsx').includes("e.key === 'Escape'"), 'AdminAuditLogsView modal needs dialog role & Escape close');

  for (const rel of [
    'components/AdminUsersView.native.jsx',
    'components/AdminAuditLogsView.native.jsx',
    'screens/ClinicalAuditScreen.js',
    'screens/DoctorPatientListScreen.js',
    'screens/DoctorWorkQueueScreen.js',
  ]) {
    assert.ok(read(rel).includes('<FlatList'), `${rel} must virtualize dynamic list with FlatList`);
  }
});

console.log(`\nSUMMARY: ${passed}/${passed + failed} SEAM 5 SINGLE-HOSPITAL FE TESTS PASSED${failed ? ` (${failed} failed)` : ' (100%)'}`);
process.exit(failed ? 1 : 0);

