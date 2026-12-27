/**
 * ============================================================================
 * STAFF PORTAL — Không gian làm việc nội bộ (B2B) · NeuroScan AI
 * ============================================================================
 * Navigator riêng cho cổng nội bộ, gắn tại tiền tố URL /staff:
 *   /staff            → StaffLogin (đăng nhập nội bộ, 2 lớp bắt buộc)
 *   /staff/home       → Bảng điều khiển nhân viên (theo vai trò)
 *   /staff/...        → Các phân hệ lâm sàng nội bộ
 *
 * Tách khỏi AppNavigator (cổng bệnh nhân /) nhằm:
 *  - Không lộ giao diện nội bộ trên đường link phổ thông.
 *  - URL namespace độc lập, dễ áp đặt chính sách (WAF / VPN / IP allowlist
 *    cho /staff ở tầng hạ tầng khi triển khai thật).
 *  - Phiên nội bộ tự đóng sau 15 phút không tương tác.
 * ============================================================================
 */
import React, { useEffect } from 'react';
import { Platform, Alert } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { navigationRef, resetTo, flushPendingNavigation } from '../utils/navigationRef';
import { withRoleGuard, ROUTE_ROLE_GROUPS } from '../components/RoleGuard';
import { get, getToken } from '../services/api.service';
import performLogout from '../utils/logout';
import { installInactivityGuard, SESSION_IDLE_TIMEOUT_MS } from '../utils/inactivityGuard';

import StaffLoginScreen from '../screens/StaffLoginScreen';
import HomeScreen from '../screens/HomeScreen';
import ClinicDashboardScreen from '../screens/ClinicDashboardScreen';
import EMRDashboardScreen from '../screens/EMRDashboardScreen';
import AIAnalysisScreen from '../screens/AIAnalysisScreen';
import AdminBackofficeScreen from '../screens/AdminBackofficeScreen';
import PatientRecordsScreen from '../screens/PatientRecordsScreen';
import MyHealthScreen from '../screens/MyHealthScreen';
import ContrastConsentScreen from '../screens/ContrastConsentScreen';
import PrivacyPolicyScreen from '../screens/PrivacyPolicyScreen';
import QueueTicketScreen from '../screens/QueueTicketScreen';
import RecordShareScreen from '../screens/RecordShareScreen';
import SharedRecordScreen from '../screens/SharedRecordScreen';
import ScanRecordQrScreen from '../screens/ScanRecordQrScreen';
import RecordCopyReviewScreen from '../screens/RecordCopyReviewScreen';
import PatientDetailScreen from '../screens/PatientDetailScreen';
import FinancialsScreen from '../screens/FinancialsScreen';
import SupportScreen from '../screens/SupportScreen';
import MedicalRecordFormScreen from '../screens/MedicalRecordFormScreen';
import DocumentDetailScreen from '../screens/DocumentDetailScreen';
import RecordVaultScreen from '../screens/RecordVaultScreen';
import DocumentFormScreen from '../screens/DocumentFormScreen';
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
import TumorProgressScreen from '../screens/TumorProgressScreen';
import AssignmentOverrideScreen from '../screens/AssignmentOverrideScreen';

export const staffLinkingConfig = {
  prefixes: ['/'],
  config: {
    screens: {
      // Tiền tố 'staff/' nhúng trực tiếp vào path để React Navigation GHI đúng
      // URL /staff/* khi điều hướng (prefixes chỉ có tác dụng khi ĐỌC URL).
      StaffLogin: 'staff',
      Home: 'staff/home',
      ClinicDashboard: 'staff/clinic-dashboard',
      EMRDashboard: 'staff/emr-dashboard',
      AIAnalysis: 'staff/ai-analysis',
      AdminBackoffice: 'staff/admin-backoffice',
      PatientRecords: 'staff/patient-records',
      MyHealth: 'staff/my-health',
      ContrastConsent: 'staff/consents',
      QueueTicket: 'staff/queue-ticket',
      RecordShare: 'staff/chia-se-benh-an',
      ScanRecordQr: 'staff/quet-ma-benh-an',
      RecordCopyReview: 'staff/ban-sao-benh-an',
      SharedRecord: 'staff/xem-benh-an',
      PatientDetail: 'staff/patient-detail',
      Financials: 'staff/financials',
      Support: 'staff/support',
      MedicalRecordForm: 'staff/medical-record-form',
      DocumentDetail: 'staff/document-detail',
      RecordVault: 'staff/record-vault',
      DocumentForm: 'staff/document-form',
      ImagingHistory: 'staff/imaging-history',
      ImagingResult: 'staff/imaging-result',
      CreateImagingResult: 'staff/create-imaging-result',
      DicomViewer: 'staff/dicom-viewer',
      DoctorPatientList: 'staff/doctor-patient-list',
      NurseReception: 'staff/nurse-reception',
      NurseTriage: 'staff/nurse-triage',
      ActivateAccount: 'staff/activate-account',
      DoctorWorkQueue: 'staff/doctor-work-queue',
      MyAssignments: 'staff/my-assignments',
      HospitalOnboarding: 'staff/hospital-onboarding',
      StaffManagement: 'staff/staff-management',
      NursePatientDetail: 'staff/nurse-patient-detail',
      DrugManagement: 'staff/drug-management',
      PharmacyQueue: 'staff/pharmacy-queue',
      StaffScheduling: 'staff/staff-scheduling',
      SlaReport: 'staff/sla-report',
      ClinicalAudit: 'staff/clinical-audit',
      VerbalOrders: 'staff/y-lenh-mieng',
      FinanceApprovals: 'staff/duyet-tai-chinh',
      PeerReview: 'staff/peer-review',
      TaskBoard: 'staff/cong-viec-ca-truc',
      MriRooms: 'staff/phong-mri',
      EmergencyHistory: 'staff/lich-su-cap-cuu',
      ClinicalReports: 'staff/bao-cao-lam-sang',
      PharmacyOversight: 'staff/hau-kiem-duoc',
      SupportTicketsAdmin: 'staff/quan-tri-ho-tro',
      ComplianceCenter: 'staff/tuan-thu',
      PrivacyConsents: 'staff/du-lieu-ca-nhan',
      TumorProgress: 'staff/dien-tien-khoi-u',
      AssignmentOverride: 'staff/assignment-override',
    },
  },
};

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

const StaffPortalNavigator = () => {
  // LỚP GIÁM SÁT CỔNG NỘI BỘ:
  // Token bệnh nhân (nếu deep-link /staff/* khi đang đăng nhập cổng phổ thông)
  // sẽ bị tước ngay và đẩy về màn đăng nhập nội bộ — nhân viên mới được vào.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = await getToken();
        if (!token || cancelled) return;
        const data = await get('/auth/me');
        const role = (data && (data.user?.role || data.role)) || null;
        if (!cancelled && role === 'patient') {
          // Tước phiên bệnh nhân khỏi cổng nội bộ: hủy cả phía BE (cookie
          // HttpOnly) lẫn token local, không chỉ xóa local.
          await performLogout();
          resetTo('StaffLogin');
          Alert.alert(
            'Truy cập bị từ chối',
            'Tài khoản Bệnh nhân không thể truy cập Cổng nội bộ. Vui lòng đăng nhập bằng tài khoản Nhân viên Y tế.',
            [{ text: 'Đã hiểu' }]
          );
        }
      } catch (e) {
        // Chưa đăng nhập / token hết hạn → StaffLogin sẽ hướng dẫn đăng nhập nội bộ
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Phiên nội bộ: tự đóng sau 15 phút không tương tác (chung chuẩn với cổng bệnh nhân)
  useEffect(() => {
    if (Platform.OS !== 'web') return;

    return installInactivityGuard({
      timeoutMs: SESSION_IDLE_TIMEOUT_MS,
      hasActiveSession: async () => Boolean(await getToken()),
      onTimeout: async () => {
        try { await performLogout(); } catch (e) { /* bỏ qua */ }
        resetTo('StaffLogin');
        Alert.alert(
          'Phiên nội bộ đã đóng',
          'Phiên làm việc của bạn đã tự động đóng sau 15 phút không tương tác để bảo mật dữ liệu bệnh án.',
          [{ text: 'Đăng nhập lại' }]
        );
      },
    });
  }, []);

  return (
    <NavigationContainer ref={navigationRef} linking={staffLinkingConfig} onReady={flushPendingNavigation}>
      <Stack.Navigator
        initialRouteName="StaffLogin"
        screenOptions={{
          headerStyle: { backgroundColor: '#0B0F17' },
          headerTintColor: '#22D3EE',
          headerTitleStyle: { fontWeight: 'bold' },
          headerBackTitle: 'Quay lại',
        }}
      >
        <Stack.Screen name="StaffLogin" component={StaffLoginScreen} options={{ headerShown: false, title: 'NeuroScan AI — Cổng Nội Bộ' }} />
        <Stack.Screen name="Home" component={HomeScreen} options={{ title: 'NeuroScan AI — Nội bộ', headerShown: false }} />
        <Stack.Screen name="ClinicDashboard" component={GuardedClinicDashboard} options={{ title: 'Phòng khám', headerShown: false }} />
        <Stack.Screen name="EMRDashboard" component={GuardedEMRDashboard} options={{ title: 'EMR Management', headerShown: false }} />
        <Stack.Screen name="AIAnalysis" component={AIAnalysisScreen} options={{ title: 'Phân tích AI', headerShown: false }} />
        <Stack.Screen name="AdminBackoffice" component={GuardedAdminBackoffice} options={{ title: 'Admin Backoffice', headerShown: false }} />
        <Stack.Screen name="PatientRecords" component={PatientRecordsScreen} options={{ title: 'Hồ sơ bệnh nhân', headerShown: false }} />
        <Stack.Screen name="MyHealth" component={MyHealthScreen} options={{ title: 'Sức khỏe của tôi', headerShown: false }} />
        <Stack.Screen name="ContrastConsent" component={ContrastConsentScreen} options={{ title: 'Phiếu đồng thuận', headerShown: false }} />
        <Stack.Screen name="QueueTicket" component={QueueTicketScreen} options={{ title: 'Lấy số khám', headerShown: false }} />
        <Stack.Screen name="RecordShare" component={RecordShareScreen} options={{ title: 'Chia sẻ bệnh án', headerShown: false }} />
        <Stack.Screen name="ScanRecordQr" component={ScanRecordQrScreen} options={{ title: 'Quét mã bệnh án', headerShown: false }} />
        <Stack.Screen name="RecordCopyReview" component={RecordCopyReviewScreen} options={{ title: 'Yêu cầu bản sao bệnh án', headerShown: false }} />
        <Stack.Screen name="SharedRecord" component={SharedRecordScreen} options={{ title: 'Bệnh án được chia sẻ', headerShown: false }} />
        <Stack.Screen name="PatientDetail" component={PatientDetailScreen} options={{ title: 'Chi tiết bệnh án', headerShown: false }} />
        <Stack.Screen name="Financials" component={GuardedFinancials} options={{ title: 'Tài chính', headerShown: false }} />
        <Stack.Screen name="Support" component={SupportScreen} options={{ title: 'Hỗ trợ kỹ thuật', headerShown: false }} />
        <Stack.Screen name="MedicalRecordForm" component={MedicalRecordFormScreen} options={{ title: 'Bệnh án Ung thư Não', headerShown: false }} />
        <Stack.Screen name="DocumentDetail" component={DocumentDetailScreen} options={{ headerShown: false }} />
        <Stack.Screen name="RecordVault" component={RecordVaultScreen} options={{ title: 'Khai báo bệnh án', headerShown: false }} />
        <Stack.Screen name="DocumentForm" component={DocumentFormScreen} options={{ headerShown: false }} />
        <Stack.Screen name="ImagingHistory" component={ImagingHistoryScreen} options={{ title: 'Lịch sử phim chụp', headerShown: false }} />
        <Stack.Screen name="ImagingResult" component={ImagingResultScreen} options={{ title: 'Chi tiết phim chụp', headerShown: false }} />
        <Stack.Screen name="CreateImagingResult" component={CreateImagingResultScreen} options={{ title: 'Nhập kết quả phim chụp', headerShown: false }} />
        <Stack.Screen name="DicomViewer" component={DicomViewerScreen} options={{ title: 'Xem ảnh DICOM (PACS)', headerShown: false }} />
        <Stack.Screen name="DoctorPatientList" component={DoctorPatientListScreen} options={{ title: 'Danh sách bệnh nhân', headerShown: false }} />
        <Stack.Screen name="NurseReception" component={GuardedNurseReception} options={{ title: 'Điều dưỡng & Tiếp đón', headerShown: false }} />
        <Stack.Screen name="NurseTriage" component={NurseTriageScreen} options={{ title: 'Tiếp nhận', headerShown: false }} />
        <Stack.Screen name="ActivateAccount" component={ActivateAccountScreen} options={{ headerShown: false }} />
        <Stack.Screen name="DoctorWorkQueue" component={GuardedDoctorWorkQueue} options={{ headerShown: false }} />
        <Stack.Screen name="MyAssignments" component={MyAssignmentsScreen} options={{ title: 'Phân công của tôi', headerShown: false }} />
        <Stack.Screen name="HospitalOnboarding" component={HospitalOnboardingScreen} options={{ headerShown: false }} />
        <Stack.Screen name="StaffManagement" component={GuardedStaffManagement} options={{ headerShown: false }} />
        <Stack.Screen name="NursePatientDetail" component={NursePatientDetailScreen} options={{ headerShown: false }} />
        <Stack.Screen name="DrugManagement" component={DrugManagementScreen} options={{ title: 'Quản lý kho thuốc', headerShown: false }} />
        <Stack.Screen name="PharmacyQueue" component={GuardedPharmacyQueue} options={{ title: 'Hàng đợi Khoa Dược', headerShown: false }} />
        <Stack.Screen name="StaffScheduling" component={StaffSchedulingScreen} options={{ title: 'Lịch làm việc nhân sự', headerShown: false }} />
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

export default StaffPortalNavigator;
