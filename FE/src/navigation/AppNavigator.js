import React, { useEffect } from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { Platform, Alert } from 'react-native';
import { navigationRef, resetTo, flushPendingNavigation } from '../utils/navigationRef';
import { withRoleGuard, ROUTE_ROLE_GROUPS } from '../components/RoleGuard';
import { isStaffPortalPath } from '../utils/portalPath';
import { getToken } from '../services/api.service';
import performLogout from '../utils/logout';
import { installInactivityGuard, SESSION_IDLE_TIMEOUT_MS } from '../utils/inactivityGuard';
import StaffPortalNavigator from './StaffPortal';
import LandingScreen from '../screens/LandingScreen';
import WelcomeScreen from '../screens/WelcomeScreen';
import LoginScreen from '../screens/LoginScreen';
import RegisterScreen from '../screens/RegisterScreen';
import HomeScreen from '../screens/HomeScreen';
import ClinicDashboardScreen from '../screens/ClinicDashboardScreen';
import AIAnalysisScreen from '../screens/AIAnalysisScreen';
import PatientRecordsScreen from '../screens/PatientRecordsScreen';
import MyHealthScreen from '../screens/MyHealthScreen';
import ContrastConsentScreen from '../screens/ContrastConsentScreen';
import MriPrepScreen from '../screens/MriPrepScreen';
import MyInvoicesScreen from '../screens/MyInvoicesScreen';
import HealthChatScreen from '../screens/HealthChatScreen';
import RecordCopiesScreen from '../screens/RecordCopiesScreen';
import RecordCopyReviewScreen from '../screens/RecordCopyReviewScreen';
import QueueTicketScreen from '../screens/QueueTicketScreen';
import RecordShareScreen from '../screens/RecordShareScreen';
import SharedRecordScreen from '../screens/SharedRecordScreen';
import ScanRecordQrScreen from '../screens/ScanRecordQrScreen';
import PatientDetailScreen from '../screens/PatientDetailScreen';
import FinancialsScreen from '../screens/FinancialsScreen';
import SupportScreen from '../screens/SupportScreen';
import MedicalRecordFormScreen from '../screens/MedicalRecordFormScreen';
import DocumentDetailScreen from '../screens/DocumentDetailScreen';
import RecordVaultScreen from '../screens/RecordVaultScreen';
import DocumentFormScreen from '../screens/DocumentFormScreen';
import Colors from '../constants/colors';
import AdminBackofficeScreen from '../screens/AdminBackofficeScreen';
import EMRDashboardScreen from '../screens/EMRDashboardScreen';
import ImagingHistoryScreen from '../screens/ImagingHistoryScreen';
import ImagingResultScreen from '../screens/ImagingResultScreen';
import CreateImagingResultScreen from '../screens/CreateImagingResultScreen';
import DicomViewerScreen from '../screens/DicomViewerScreen';
import DoctorPatientListScreen from '../screens/DoctorPatientListScreen';
import NurseReceptionScreen from '../screens/NurseReceptionScreen';
import NurseTriageScreen from '../screens/NurseTriageScreen';
import ActivateAccountScreen from '../screens/ActivateAccountScreen';
import DoctorWorkQueueScreen from '../screens/DoctorWorkQueueScreen';
import MyAssignmentsScreen from '../screens/MyAssignmentsScreen';
import HospitalOnboardingScreen from '../screens/HospitalOnboardingScreen';

import StaffManagementScreen from '../screens/StaffManagementScreen';
import NursePatientDetailScreen from '../screens/NursePatientDetailScreen';
import DrugManagementScreen from '../screens/DrugManagementScreen';
import PharmacyQueueScreen from '../screens/PharmacyQueueScreen';
import StaffSchedulingScreen from '../screens/StaffSchedulingScreen';
import SlaReportScreen from '../screens/SlaReportScreen';
import ClinicalAuditScreen from '../screens/ClinicalAuditScreen';
import VerbalOrdersScreen from '../screens/VerbalOrdersScreen';
import FinanceApprovalsScreen from '../screens/FinanceApprovalsScreen';
import PeerReviewScreen from '../screens/PeerReviewScreen';
import TaskBoardScreen from '../screens/TaskBoardScreen';
import MriRoomsScreen from '../screens/MriRoomsScreen';
import EmergencyHistoryScreen from '../screens/EmergencyHistoryScreen';
import ClinicalReportsScreen from '../screens/ClinicalReportsScreen';
import PharmacyOversightScreen from '../screens/PharmacyOversightScreen';
import SupportTicketsAdminScreen from '../screens/SupportTicketsAdminScreen';
import ComplianceCenterScreen from '../screens/ComplianceCenterScreen';
import PrivacyConsentsScreen from '../screens/PrivacyConsentsScreen';
import PrivacyPolicyScreen from '../screens/PrivacyPolicyScreen';
import TumorProgressScreen from '../screens/TumorProgressScreen';
import AssignmentOverrideScreen from '../screens/AssignmentOverrideScreen';

import linkingConfig from './linking';

const Stack = createNativeStackNavigator();

const GuardedClinicDashboard = withRoleGuard(ClinicDashboardScreen, ROUTE_ROLE_GROUPS.HOSPITAL_ADMIN);
const GuardedAdminBackoffice = withRoleGuard(AdminBackofficeScreen, ROUTE_ROLE_GROUPS.SYSTEM_ADMIN);
const GuardedFinancials = withRoleGuard(FinancialsScreen, ROUTE_ROLE_GROUPS.HOSPITAL_ADMIN);
const GuardedClinicalAudit = withRoleGuard(ClinicalAuditScreen, ROUTE_ROLE_GROUPS.CLINICAL_AUDIT);
const GuardedStaffManagement = withRoleGuard(StaffManagementScreen, ROUTE_ROLE_GROUPS.HOSPITAL_ADMIN);
const GuardedComplianceCenter = withRoleGuard(ComplianceCenterScreen, ROUTE_ROLE_GROUPS.COMPLIANCE_CENTER);
const GuardedEMRDashboard = withRoleGuard(EMRDashboardScreen, ROUTE_ROLE_GROUPS.EMR_DASHBOARD);
const GuardedDoctorWorkQueue = withRoleGuard(DoctorWorkQueueScreen, ROUTE_ROLE_GROUPS.DOCTOR_WORK_QUEUE);
const GuardedNurseReception = withRoleGuard(NurseReceptionScreen, ROUTE_ROLE_GROUPS.NURSE_RECEPTION);
const GuardedPharmacyQueue = withRoleGuard(PharmacyQueueScreen, ROUTE_ROLE_GROUPS.PHARMACY_QUEUE);

const PatientAppNavigator = () => {
// Trên web, ResponsiveLayout tự vẽ sidebar/back nav cho desktop nên ẩn header mặc định.
// Trên mobile (Expo), không có nav chrome nào khác nên bật header gốc để có nút quay lại.
const isNativeMobile = Platform.OS !== 'web';
  useEffect(() => {
    if (Platform.OS !== 'web') return;

    return installInactivityGuard({
      timeoutMs: SESSION_IDLE_TIMEOUT_MS,
      hasActiveSession: async () => Boolean(await getToken()),
      onTimeout: async () => {
        console.log('Session timed out due to inactivity.');
        await performLogout();
        resetTo('Welcome');
        Alert.alert(
          'Phiên làm việc đã đóng',
          'Phiên làm việc của bạn đã tự động đóng sau 15 phút không tương tác để bảo mật thông tin bệnh án.',
          [{ text: 'Đăng nhập lại' }]
        );
      },
    });
  }, []);

  return (
    <NavigationContainer ref={navigationRef} linking={linkingConfig} onReady={flushPendingNavigation}>
      <Stack.Navigator
        initialRouteName="Landing"
        screenOptions={{
          headerStyle: { backgroundColor: '#0891B2' },
          headerTintColor: '#FFFFFF',
          headerTitleStyle: { fontWeight: 'bold' },
        }}
      >
        <Stack.Screen name="Landing" component={LandingScreen} options={{ headerShown: false }} />
        <Stack.Screen name="Welcome" component={WelcomeScreen} options={{ headerShown: false, title: 'NeuroScan AI — Cổng Bệnh nhân' }} />
        <Stack.Screen name="Login" component={LoginScreen} options={{ headerShown: false, title: 'NeuroScan AI — Đăng nhập' }} />
        <Stack.Screen name="Register" component={RegisterScreen} options={{ headerShown: false, title: 'NeuroScan AI — Đăng ký' }} />
        <Stack.Screen name="Home" component={HomeScreen} options={{ title: 'NeuroScan AI', headerShown: false }} />
        <Stack.Screen name="ClinicDashboard" component={GuardedClinicDashboard} options={{ title: 'Phòng khám', headerShown: false }} />
        <Stack.Screen name="EMRDashboard" component={GuardedEMRDashboard} options={{ title: 'EMR Management', headerShown: false }} />
        <Stack.Screen name="AIAnalysis" component={AIAnalysisScreen} options={{ title: 'Phân tích AI', headerShown: false }} />
        <Stack.Screen name="AdminBackoffice" component={GuardedAdminBackoffice} options={{ title: 'Admin Backoffice', headerShown: false }} />
        <Stack.Screen name="PatientRecords" component={PatientRecordsScreen} options={{ title: 'Hồ sơ bệnh nhân', headerShown: false }} />
        <Stack.Screen name="MyHealth" component={MyHealthScreen} options={{ title: 'Sức khỏe của tôi', headerShown: false }} />
        <Stack.Screen name="ContrastConsent" component={ContrastConsentScreen} options={{ title: 'Phiếu đồng thuận', headerShown: false }} />
        <Stack.Screen name="MriPrep" component={MriPrepScreen} options={{ title: 'Chuẩn bị chụp MRI', headerShown: false }} />
        <Stack.Screen name="MyInvoices" component={MyInvoicesScreen} options={{ title: 'Hóa đơn viện phí', headerShown: false }} />
        <Stack.Screen name="HealthChat" component={HealthChatScreen} options={{ title: 'Hỏi đáp sức khỏe', headerShown: false }} />
        <Stack.Screen name="RecordCopies" component={RecordCopiesScreen} options={{ title: 'Bản sao bệnh án', headerShown: false }} />
        <Stack.Screen name="RecordCopyReview" component={RecordCopyReviewScreen} options={{ title: 'Yêu cầu bản sao bệnh án', headerShown: false }} />
        <Stack.Screen name="QueueTicket" component={QueueTicketScreen} options={{ title: 'Lấy số khám', headerShown: false }} />
        <Stack.Screen name="RecordShare" component={RecordShareScreen} options={{ title: 'Chia sẻ bệnh án', headerShown: false }} />
        <Stack.Screen name="SharedRecord" component={SharedRecordScreen} options={{ title: 'Bệnh án được chia sẻ', headerShown: false }} />
        <Stack.Screen name="ScanRecordQr" component={ScanRecordQrScreen} options={{ title: 'Quét mã bệnh án', headerShown: false }} />
        <Stack.Screen name="PatientDetail" component={PatientDetailScreen} options={{ title: 'Chi tiết bệnh án', headerShown: false }} />
        <Stack.Screen name="Financials" component={GuardedFinancials} options={{ title: 'Tài chính', headerShown: false }} />
        <Stack.Screen name="Support" component={SupportScreen} options={{ title: 'Hỗ trợ kỹ thuật', headerShown: false }} />
        <Stack.Screen name="MedicalRecordForm" component={MedicalRecordFormScreen} options={{ title: 'Bệnh án Ung thư Não', headerShown: false }} />
        <Stack.Screen name="DocumentDetail" component={DocumentDetailScreen} options={{ title: 'Chi tiết tài liệu', headerShown: false }} />
        <Stack.Screen name="RecordVault" component={RecordVaultScreen} options={{ title: 'Khai báo bệnh án', headerShown: false }} />
        <Stack.Screen name="DocumentForm" component={DocumentFormScreen} options={{ title: 'Biểu mẫu tài liệu', headerShown: false }} />
        <Stack.Screen name="ImagingHistory" component={ImagingHistoryScreen} options={{ title: 'Lịch sử phim chụp', headerShown: false }} />
        <Stack.Screen name="ImagingResult" component={ImagingResultScreen} options={{ title: 'Chi tiết phim chụp', headerShown: false }} />
        <Stack.Screen name="CreateImagingResult" component={CreateImagingResultScreen} options={{ title: 'Nhập kết quả phim chụp', headerShown: false }} />
        <Stack.Screen name="DicomViewer" component={DicomViewerScreen} options={{ title: 'Xem ảnh DICOM (PACS)', headerShown: false }} />
        <Stack.Screen name="DoctorPatientList" component={DoctorPatientListScreen} options={{ title: 'Danh sách bệnh nhân', headerShown: false }} />
        <Stack.Screen name="NurseReception" component={GuardedNurseReception} options={{ title: 'Điều dưỡng & Tiếp đón', headerShown: isNativeMobile }} />
        <Stack.Screen name="NurseTriage" component={NurseTriageScreen} options={{ title: 'Tiếp nhận', headerShown: isNativeMobile }} />
        <Stack.Screen name="ActivateAccount" component={ActivateAccountScreen} options={{ title: 'Kích hoạt tài khoản', headerShown: isNativeMobile }} />
        <Stack.Screen name="DoctorWorkQueue" component={GuardedDoctorWorkQueue} options={{ title: 'Hàng đợi khám', headerShown: false }} />
        <Stack.Screen name="MyAssignments" component={MyAssignmentsScreen} options={{ title: 'Phân công của tôi', headerShown: false }} />
        <Stack.Screen name="HospitalOnboarding" component={HospitalOnboardingScreen} options={{ title: 'Thông tin bệnh viện', headerShown: false }} />
        <Stack.Screen name="StaffManagement" component={GuardedStaffManagement} options={{ title: 'Quản lý tài khoản', headerShown: isNativeMobile }} />
        <Stack.Screen name="NursePatientDetail" component={NursePatientDetailScreen} options={{ title: 'Chi tiết bệnh nhân', headerShown: false }} />
        <Stack.Screen name="DrugManagement" component={DrugManagementScreen} options={{ title: 'Quản lý kho thuốc', headerShown: isNativeMobile }} />
        <Stack.Screen name="PharmacyQueue" component={GuardedPharmacyQueue} options={{ title: 'Hàng đợi Khoa Dược', headerShown: isNativeMobile }} />
        <Stack.Screen name="StaffScheduling" component={StaffSchedulingScreen} options={{ title: 'Lịch làm việc nhân sự', headerShown: isNativeMobile }} />
        <Stack.Screen name="SlaReport" component={SlaReportScreen} options={{ title: 'Năng suất & Thời gian Chờ', headerShown: false }} />
        <Stack.Screen name="ClinicalAudit" component={GuardedClinicalAudit} options={{ title: 'Nhật ký Kiểm toán Lâm sàng', headerShown: false }} />
        <Stack.Screen name="VerbalOrders" component={VerbalOrdersScreen} options={{ title: 'Y lệnh miệng chờ xử lý', headerShown: false }} />
        <Stack.Screen name="FinanceApprovals" component={FinanceApprovalsScreen} options={{ title: 'Duyệt hoàn tiền và bảo lãnh', headerShown: false }} />
        <Stack.Screen name="PeerReview" component={PeerReviewScreen} options={{ title: 'Bình duyệt phim lần 2', headerShown: false }} />
        <Stack.Screen name="TaskBoard" component={TaskBoardScreen} options={{ title: 'Công việc ca trực', headerShown: false }} />
        <Stack.Screen name="MriRooms" component={MriRoomsScreen} options={{ title: 'Phòng máy MRI', headerShown: false }} />
        <Stack.Screen name="EmergencyHistory" component={EmergencyHistoryScreen} options={{ title: 'Lịch sử cấp cứu', headerShown: false }} />
        <Stack.Screen name="ClinicalReports" component={ClinicalReportsScreen} options={{ title: 'Báo cáo vận hành và lâm sàng', headerShown: false }} />
        <Stack.Screen name="PharmacyOversight" component={PharmacyOversightScreen} options={{ title: 'Hậu kiểm dược', headerShown: false }} />
        <Stack.Screen name="SupportTicketsAdmin" component={SupportTicketsAdminScreen} options={{ title: 'Yêu cầu hỗ trợ', headerShown: false }} />
        <Stack.Screen name="ComplianceCenter" component={GuardedComplianceCenter} options={{ title: 'Tuân thủ và dữ liệu', headerShown: false }} />
        <Stack.Screen name="PrivacyConsents" component={PrivacyConsentsScreen} options={{ title: 'Dữ liệu cá nhân của tôi', headerShown: false }} />
        <Stack.Screen name="PrivacyPolicy" component={PrivacyPolicyScreen} options={{ title: 'Chính sách bảo vệ dữ liệu cá nhân', headerShown: false }} />
        <Stack.Screen name="TumorProgress" component={TumorProgressScreen} options={{ title: 'Diễn tiến khối u', headerShown: false }} />
        <Stack.Screen name="AssignmentOverride" component={AssignmentOverrideScreen} options={{ title: 'Điều chuyển Phân công Ca', headerShown: false }} />
      </Stack.Navigator>
    </NavigationContainer>
  );
};

/**
 * ============================================================================
 * PORTAL GATE — Điều phối 2 cổng theo đường dẫn (chỉ áp dụng trên Web)
 * ============================================================================
 *  /        → Cổng Bệnh nhân (B2C, phổ thông): AppNavigator gốc
 *  /staff/* → Cổng Nội bộ (B2B, riêng tư): StaffPortalNavigator
 *
 * Trên app di động (native) vẫn dùng một ứng dụng duy nhất (không khái niệm URL)
 * nên giữ nguyên navigator hợp nhất của AppNavigator.
 * Lưu ý: chỉ đọc pathname MỘT lần khi mount (reload trang để đổi cổng — chuẩn
 * với mô hình 2 portal độc lập, tránh lẫn state giữa hai vùng tên URL).
 * ============================================================================
 */
const AppNavigator = () => {
  const isStaffPortal =
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    isStaffPortalPath(window.location.pathname);

  if (isStaffPortal) {
    return <StaffPortalNavigator />;
  }
  return <PatientAppNavigator />;
};

export default AppNavigator;
