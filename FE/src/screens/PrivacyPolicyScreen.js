import React from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ArrowLeft, ShieldCheck, AlertCircle, Lock, Globe, Clock, FileText } from 'lucide-react';
import Colors from '../constants/colors';

/*
 * BẢN NHÁP CHÍNH SÁCH BẢO VỆ DỮ LIỆU CÁ NHÂN (Phiên bản 1.0)
 * Soạn từ mã nguồn NeuroScan AI theo .vn-law-check/references/10-generate-policy.md.
 * Căn cứ pháp lý: Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 & Nghị định 356/2025/NĐ-CP (hiệu lực 01/01/2026),
 * Luật Khám bệnh, chữa bệnh số 15/2023/QH15, Thông tư 13/2025/TT-BYT, Luật Trí tuệ nhân tạo số 134/2025/QH15.
 * LƯU Ý CHO NGƯỜI PHÁT HÀNH: Xóa các comment căn cứ và điền đầy đủ mục [ĐIỀN: ...] / [KIỂM TRA: ...]
 * cùng rà soát của người có chuyên môn pháp lý trước khi đăng chính thức.
 */

export const PRIVACY_POLICY_VERSION = '1.0';
const LAST_UPDATED = '27/12/2026';

const DATA_ROWS = [
  {
    data: 'Họ tên, email, mật khẩu (lưu dạng băm bcrypt), số điện thoại (tùy chọn, lưu dạng băm)',
    when: 'Khi bạn đăng ký hoặc đăng nhập tài khoản bệnh nhân',
    purpose: 'Tạo tài khoản, xác thực đăng nhập/OTP, liên hệ lịch khám và trả kết quả',
  },
  {
    data: 'Hồ sơ bệnh án điện tử (EMR), phim chụp MRI/CT/DICOM, chẩn đoán, đơn thuốc, sinh hiệu, phiếu đồng thuận thuốc cản quang',
    when: 'Khi bạn khám chữa bệnh tại bệnh viện hoặc tải ảnh MRI lên hệ thống',
    purpose: 'Khám, chẩn đoán, điều trị và lưu trữ bệnh án điện tử theo quy định ngành y tế',
  },
  {
    data: 'Số CCCD (mã hóa AES-256-GCM / băm HMAC, chỉ hiển thị 4 số cuối), mã BHYT, thông tin người giám hộ',
    when: 'Khi tiếp đón tại quầy hoặc ký bản đồng thuận xử lý dữ liệu',
    purpose: 'Định danh chính xác hồ sơ y tế, đối chiếu bảo hiểm y tế và xác thực người ký đồng thuận',
  },
  {
    data: 'Thông tin hóa đơn viện phí (mã đơn hàng, số tiền, trạng thái thanh toán VietQR)',
    when: 'Khi bạn xem hoặc thanh toán hóa đơn viện phí trực tuyến',
    purpose: 'Tạo mã thanh toán VietQR và đối soát viện phí',
  },
  {
    data: 'Nội dung câu hỏi sức khỏe bạn nhập vào công cụ Hỏi đáp sức khỏe (AI)',
    when: 'Khi bạn chủ động gửi câu hỏi trong tính năng Hỏi đáp sức khỏe',
    purpose: 'Sinh câu trả lời tham khảo tự động bằng AI (không thay thế khám lâm sàng của bác sĩ)',
  },
  {
    data: 'Địa chỉ IP, thời điểm đăng nhập, vết truy cập/chỉnh sửa hồ sơ (Audit Log)',
    when: 'Khi bạn truy cập, đăng nhập hoặc gửi yêu cầu đồng thuận trên hệ thống',
    purpose: 'Bảo mật tài khoản, phòng chống truy cập trái phép và kiểm toán lâm sàng',
  },
];

const THIRD_PARTIES = [
  {
    party: 'Google Gemini API',
    data: 'Nội dung hỏi đáp sức khỏe bạn gửi; lát cắt MRI mặt phẳng ngang (axial, đã xóa EXIF và chặn ảnh có đường nét khuôn mặt sagittal/coronal bởi Privacy Guard, không kèm họ tên/CCCD) khi cần trọng tài VLM/định vị; ảnh chứng từ y tế khi dùng OCR; và thông số tổn thương tóm tắt khi sinh báo cáo nháp',
    reason: 'Hỗ trợ trả lời câu hỏi tham khảo, trọng tài chẩn đoán ảnh axial khi các mô hình AI nội bộ bất đồng, trích xuất văn bản chứng từ và tạo bản nháp mô tả lâm sàng cho bác sĩ',
  },
  {
    party: 'Google Firebase Authentication (chỉ trên Web)',
    data: 'Thông tin xác thực tài khoản Google (email, mã định danh phiên)',
    reason: 'Chỉ kích hoạt khi bạn chủ động bấm "Đăng nhập bằng Google"',
  },
  {
    party: 'Cổng thanh toán PayOS (VietQR)',
    data: 'Mã hóa đơn, số tiền thanh toán, mô tả giao dịch rút gọn',
    reason: 'Tạo mã QR thanh toán viện phí và nhận trạng thái giao dịch',
  },
  {
    party: 'Google Drive / Google Cloud Storage (sao lưu tùy chọn)',
    data: 'Bản sao tệp ảnh MRI/báo cáo đã mã hóa AES-256-GCM',
    reason: 'Sao lưu dự phòng phục hồi thảm họa — chỉ thực hiện khi bạn không từ chối mục đích sao lưu đám mây',
  },
];

const Section = ({ icon: Icon, title, children }) => (
  <View style={s.section}>
    <View style={s.sectionHeader}>
      {Icon ? <Icon size={18} color={Colors.brandGreen} /> : null}
      <Text style={s.sectionTitle}>{title}</Text>
    </View>
    {children}
  </View>
);

const PrivacyPolicyScreen = ({ navigation }) => {
  const handleBack = () => {
    if (navigation?.canGoBack?.()) {
      navigation.goBack();
    } else {
      navigation?.navigate?.('Landing');
    }
  };

  return (
    <SafeAreaView style={s.page}>
      <View style={s.topBar}>
        <TouchableOpacity
          style={s.backBtn}
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="Quay lại"
        >
          <ArrowLeft size={18} color="#0F172A" />
          <Text style={s.backText}>Quay lại</Text>
        </TouchableOpacity>
        <Text style={s.topTitle} numberOfLines={1}>Chính sách bảo vệ dữ liệu cá nhân</Text>
        <View style={{ width: 72 }} />
      </View>

      <ScrollView contentContainerStyle={s.scrollContent}>
        <View style={s.container}>
          {/* Banner Bản nháp — yêu cầu bắt buộc theo .vn-law-check/references/10-generate-policy.md */}
          <View style={s.draftBanner} accessibilityRole="alert">
            <AlertCircle size={18} color="#B45309" style={{ marginTop: 2 }} />
            <Text style={s.draftText}>
              <Text style={s.bold}>BẢN NHÁP</Text> được tạo từ mã nguồn hệ thống NeuroScan AI ngày {LAST_UPDATED}.
              Cần hoàn thiện các mục <Text style={s.bold}>[ĐIỀN: ...]</Text>, <Text style={s.bold}>[KIỂM TRA: ...]</Text> và
              nhờ người có chuyên môn pháp lý rà soát trước khi công bố chính thức.
            </Text>
          </View>

          <Text style={s.h1}>Chính sách bảo vệ dữ liệu cá nhân</Text>
          <Text style={s.meta}>
            Cập nhật lần cuối: {LAST_UPDATED} · Phiên bản: {PRIVACY_POLICY_VERSION}
          </Text>

          {/* Căn cứ: điểm b khoản 2 Điều 9 Luật 91/2025/QH15 — người dùng phải biết rõ bên kiểm soát dữ liệu khi đồng ý */}
          <Section icon={ShieldCheck} title="1. Chúng tôi là ai">
            <Text style={s.p}>
              <Text style={s.bold}>[ĐIỀN: Tên pháp nhân đầy đủ của bệnh viện / cơ sở y tế vận hành NeuroScan AI]</Text>{' '}
              (sau đây gọi là &ldquo;chúng tôi&rdquo;) là bên kiểm soát dữ liệu cá nhân thu thập qua hệ thống NeuroScan AI.
            </Text>
            <Text style={s.bullet}>• Mã số doanh nghiệp / Giấy phép hoạt động KCB: <Text style={s.placeholder}>[ĐIỀN: Mã số thuế / Số giấy phép hoạt động khám bệnh, chữa bệnh]</Text></Text>
            <Text style={s.bullet}>• Địa chỉ trụ sở: <Text style={s.placeholder}>[ĐIỀN: Số nhà, đường, phường/xã, quận/huyện, TP. Đà Nẵng]</Text></Text>
            <Text style={s.bullet}>• Điện thoại hỗ trợ: 0236 3650 676</Text>
            <Text style={s.bullet}>• Email tiếp nhận yêu cầu về dữ liệu cá nhân (DPO): <Text style={s.placeholder}>[ĐIỀN: Email chuyên trách bảo vệ dữ liệu cá nhân; hiện mã nguồn đang dùng support@neuroscan.com cho hỗ trợ chung]</Text></Text>
          </Section>

          {/* Căn cứ: Điều 9 khoản 2 điểm a và khoản 4 điểm a Luật 91/2025/QH15 — chỉ liệt kê dữ liệu có bằng chứng trong code */}
          <Section icon={FileText} title="2. Dữ liệu chúng tôi thu thập và mục đích">
            <Text style={s.p}>
              Chúng tôi chỉ thu thập các nhóm dữ liệu thực tế phục vụ vận hành tài khoản và khám chữa bệnh:
            </Text>
            <View style={s.table}>
              {DATA_ROWS.map((row, idx) => (
                <View key={idx} style={[s.tableCard, idx > 0 && s.tableDivider]}>
                  <Text style={s.tableHeading}>{row.data}</Text>
                  <Text style={s.tableLine}><Text style={s.bold}>Khi nào thu:</Text> {row.when}</Text>
                  <Text style={s.tableLine}><Text style={s.bold}>Mục đích:</Text> {row.purpose}</Text>
                </View>
              ))}
            </View>
            <Text style={s.p}>
              Chúng tôi không dùng dữ liệu của bạn cho mục đích khác ngoài danh mục trên nếu chưa xin sự đồng ý riêng của bạn.
            </Text>
          </Section>

          {/* Căn cứ: Điều 2 khoản 3 Luật 91/2025; khoản 1 Điều 4 & khoản 4 Điều 6 NĐ 356/2025/NĐ-CP */}
          <Section icon={Lock} title="3. Dữ liệu cá nhân nhạy cảm">
            <Text style={s.p}>
              Hồ sơ sức khỏe, kết quả khám, hình ảnh MRI/CT/DICOM, báo cáo chẩn đoán và thông tin định danh CCCD/BHYT là{' '}
              <Text style={s.bold}>dữ liệu cá nhân nhạy cảm</Text> theo quy định pháp luật.
            </Text>
            <Text style={s.p}>
              Trên màn hình quản lý đồng thuận (&ldquo;Dữ liệu cá nhân của tôi&rdquo;), các công tắc cho mục đích tùy chọn — gồm{' '}
              <Text style={s.bold}>AI hỗ trợ phân tích hình ảnh</Text>,{' '}
              <Text style={s.bold}>sao lưu hồ sơ đám mây</Text> và <Text style={s.bold}>nghiên cứu khoa học đã ẩn danh</Text> — đều
              được <Text style={s.bold}>mặc định TẮT (không tích sẵn)</Text> khi bạn tạo cam kết mới. Ngay khi bạn tắt hoặc rút lại đồng ý
              cho AI phân tích hình ảnh hay sao lưu đám mây, hệ thống tự động chặn chạy AI (phân tích tự động, hàng đợi PACS, sàng lọc Triage)
              và bỏ qua đồng bộ Google Drive cho hồ sơ của bạn.
            </Text>
            <Text style={s.p}>
              Lưu ý về trí tuệ nhân tạo (Luật Trí tuệ nhân tạo 134/2025/QH15): mọi kết quả phân tích MRI hoặc hỏi đáp từ AI đều được gắn nhãn rõ ràng là nội dung do AI hỗ trợ và chỉ mang tính tham khảo; bác sĩ chuyên khoa chịu trách nhiệm ký duyệt kết luận y khoa cuối cùng.
            </Text>
          </Section>

          {/* Căn cứ: Điều 7 khoản 6 Luật 91/2025 cấm mua bán dữ liệu cá nhân */}
          <Section icon={Globe} title="4. Bên thứ ba nhận dữ liệu">
            <View style={s.table}>
              {THIRD_PARTIES.map((tp, idx) => (
                <View key={idx} style={[s.tableCard, idx > 0 && s.tableDivider]}>
                  <Text style={s.tableHeading}>{tp.party}</Text>
                  <Text style={s.tableLine}><Text style={s.bold}>Dữ liệu chia sẻ:</Text> {tp.data}</Text>
                  <Text style={s.tableLine}><Text style={s.bold}>Lý do:</Text> {tp.reason}</Text>
                </View>
              ))}
            </View>
            <Text style={s.p}>Chúng tôi không bán dữ liệu cá nhân của bạn dưới bất kỳ hình thức nào.</Text>
          </Section>

          {/* Căn cứ: Điều 20 khoản 1 & Điều 14 khoản 1 điểm b Luật 91/2025; Luật 15/2023/QH15 & TT 13/2025/TT-BYT */}
          <Section icon={Globe} title="5. Lưu trữ và chuyển dữ liệu ra nước ngoài">
            <Text style={s.p}>
              Hệ thống lưu trữ hồ sơ chính tại máy chủ do cơ sở y tế quản lý (<Text style={s.placeholder}>[ĐIỀN: quốc gia / hạ tầng đặt máy chủ cơ sở dữ liệu MongoDB và kho tệp]</Text>).
              Khi bạn sử dụng các dịch vụ của Google nêu ở Mục 4 (Gemini AI, đăng nhập Google Firebase, hoặc bản sao mã hóa trên Google Drive), dữ liệu được truyền đến máy chủ của Google đặt ngoài Việt Nam. Đây là hoạt động <Text style={s.bold}>chuyển dữ liệu cá nhân xuyên biên giới</Text> theo Điều 20 Luật 91/2025/QH15.
            </Text>
            <Text style={s.p}>
              <Text style={s.bold}>Thời hạn lưu trữ:</Text> đối với dữ liệu tài khoản thông thường, chúng tôi lưu giữ trong thời gian{' '}
              <Text style={s.placeholder}>[ĐIỀN: ví dụ đến khi bạn yêu cầu xóa tài khoản hoặc X tháng sau lần hoạt động cuối]</Text>, sau đó xóa hoặc khử nhận dạng.
              Riêng hồ sơ bệnh án điện tử (EMR), phim chụp MRI/CT và chứng từ chuyên môn y tế bắt buộc lưu trữ tối thiểu <Text style={s.bold}>10 năm</Text> (hồ sơ khám chữa bệnh nội/ngoại trú), <Text style={s.bold}>15 năm</Text> (tai nạn lao động/sinh hoạt) hoặc <Text style={s.bold}>20 năm</Text> (trường hợp tử vong) theo Luật Khám bệnh, chữa bệnh 15/2023/QH15 và Thông tư 13/2025/TT-BYT nên không thể xóa trước thời hạn luật định.
            </Text>
          </Section>

          {/* Căn cứ: Điều 9 khoản 4 điểm d Luật 91/2025; khoản 3 Điều 6 NĐ 356/2025 */}
          <Section icon={Lock} title="6. Cookie và bộ nhớ trình duyệt">
            <Text style={s.p}>
              Trên phiên bản web, NeuroScan AI chỉ sử dụng <Text style={s.bold}>cookie kỹ thuật cần thiết</Text> để hệ thống hoạt động:
            </Text>
            <Text style={s.bullet}>• Cookie <Text style={s.bold}>refreshToken</Text> (HttpOnly, SameSite=Strict, đường dẫn /auth, hiệu lực 7 ngày): dùng để duy trì phiên đăng nhập an toàn mà mã JavaScript trình duyệt không thể đọc được.</Text>
            <Text style={s.bullet}>• Bộ nhớ trình duyệt cục bộ: lưu trạng thái phiên làm việc và tùy chọn giao diện.</Text>
            <Text style={s.p}>
              Hệ thống hiện <Text style={s.bold}>không</Text> bật cookie quảng cáo, không gắn pixel theo dõi hành vi bên thứ ba và không chạy Google Analytics.
            </Text>
          </Section>

          {/* Căn cứ: Điều 4 khoản 1, Điều 10 khoản 2 Luật 91/2025; Điều 5 khoản 2, 3, 4 NĐ 356/2025 */}
          <Section icon={Clock} title="7. Quyền của bạn và thời hạn xử lý">
            <Text style={s.p}>Bạn có đầy đủ các quyền của chủ thể dữ liệu cá nhân:</Text>
            <Text style={s.bullet}>• Biết chúng tôi đang xử lý dữ liệu cá nhân nào của bạn.</Text>
            <Text style={s.bullet}>• Đồng ý, không đồng ý hoặc rút lại sự đồng ý bất cứ lúc nào.</Text>
            <Text style={s.bullet}>• Xem, chỉnh sửa hoặc yêu cầu chỉnh sửa dữ liệu.</Text>
            <Text style={s.bullet}>• Yêu cầu cung cấp, xóa, hạn chế xử lý hoặc phản đối việc xử lý dữ liệu.</Text>
            <Text style={s.bullet}>• Khiếu nại, tố cáo, khởi kiện và yêu cầu bồi thường theo quy định pháp luật.</Text>

            <Text style={[s.p, { marginTop: 10 }]}>
              <Text style={s.bold}>Cách gửi yêu cầu:</Text> gửi trực tiếp tại mục &ldquo;Dữ liệu cá nhân của tôi&rdquo; trong tài khoản của bạn hoặc gửi email tới{' '}
              <Text style={s.placeholder}>[ĐIỀN: Email tiếp nhận yêu cầu về dữ liệu cá nhân]</Text>. Thời hạn xử lý theo Điều 5 Nghị định 356/2025/NĐ-CP:
            </Text>
            <Text style={s.bullet}>• <Text style={s.bold}>2 ngày làm việc:</Text> xác nhận đã tiếp nhận yêu cầu và hướng dẫn thủ tục.</Text>
            <Text style={s.bullet}>• <Text style={s.bold}>10 ngày</Text> (15 ngày nếu cần bên xử lý dữ liệu hoặc bên thứ ba cùng thực hiện): cho xem, chỉnh sửa hoặc cung cấp dữ liệu.</Text>
            <Text style={s.bullet}>• <Text style={s.bold}>15 ngày</Text> (20 ngày nếu cần bên xử lý hoặc bên thứ ba ngừng xử lý): xử lý yêu cầu rút lại đồng ý, hạn chế hoặc phản đối xử lý.</Text>
            <Text style={s.bullet}>• <Text style={s.bold}>20 ngày</Text> (30 ngày nếu cần bên xử lý hoặc bên thứ ba cùng xóa): xóa dữ liệu (trừ dữ liệu bệnh án bắt buộc lưu trữ theo luật khám chữa bệnh).</Text>
            <Text style={s.p}>
              Yêu cầu phức tạp có thể được gia hạn một lần theo đúng giới hạn của Nghị định 356/2025/NĐ-CP và chúng tôi sẽ thông báo lý do cho bạn.
            </Text>
          </Section>

          {/* Căn cứ: khoản 2 Điều 24 Luật 91/2025/QH15 — áp dụng vì bệnh viện có thể tiếp nhận bệnh nhi (hồ sơ có trường năm sinh/ngày sinh) */}
          <Section icon={ShieldCheck} title="8. Dữ liệu cá nhân của trẻ em">
            <Text style={s.p}>
              Với người bệnh là trẻ em, cha mẹ hoặc người đại diện theo pháp luật thực hiện các quyền về dữ liệu cá nhân thay cho trẻ.
              Việc công bố hoặc tiết lộ thông tin về đời sống riêng tư của trẻ từ đủ 7 tuổi trở lên cần có sự đồng ý của cả trẻ và cha mẹ hoặc người đại diện theo pháp luật.
            </Text>
          </Section>

          {/* Căn cứ: Điều 23 khoản 1 Luật 91/2025/QH15 — chậm nhất 72 giờ kể từ khi phát hiện */}
          <Section icon={AlertCircle} title="9. Khi xảy ra sự cố về dữ liệu cá nhân">
            <Text style={s.p}>
              Nếu xảy ra sự cố rò rỉ, mất hoặc truy cập trái phép dữ liệu cá nhân, chúng tôi thông báo cho cơ quan chuyên trách bảo vệ dữ liệu cá nhân chậm nhất trong vòng{' '}
              <Text style={s.bold}>72 giờ</Text> kể từ khi phát hiện theo quy định pháp luật.{' '}
              <Text style={s.placeholder}>[KIỂM TRA: xác nhận cơ sở y tế có cam kết thông báo trực tiếp cho người bệnh bị ảnh hưởng hay không trước khi đưa vào bản chính thức]</Text>
            </Text>
          </Section>

          <Section icon={FileText} title="10. Thay đổi chính sách">
            <Text style={s.p}>
              Khi thay đổi mục đích xử lý, loại dữ liệu thu thập hoặc bên thứ ba tiếp nhận, chúng tôi sẽ thông báo rõ ràng trên hệ thống, cập nhật số phiên bản chính sách và xin lại sự đồng ý của bạn khi cần thiết.
            </Text>
          </Section>

          <View style={s.footerActions}>
            <TouchableOpacity style={s.primaryBtn} onPress={handleBack} accessibilityRole="button">
              <Text style={s.primaryBtnText}>Đã hiểu · Quay lại</Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const s = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  topBar: {
    height: 56,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 4,
    ...(Platform.OS === 'web' ? { cursor: 'pointer' } : {}),
  },
  backText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#0F172A',
  },
  topTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    flex: 1,
    textAlign: 'center',
  },
  scrollContent: {
    paddingVertical: 24,
    paddingHorizontal: 16,
  },
  container: {
    width: '100%',
    maxWidth: 860,
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 24,
    gap: 20,
  },
  draftBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 12,
    padding: 14,
  },
  draftText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 20,
    color: '#92400E',
  },
  h1: {
    fontSize: 26,
    fontWeight: '800',
    color: '#0B2A55',
    letterSpacing: -0.3,
  },
  meta: {
    fontSize: 13,
    color: '#64748B',
    marginTop: -12,
  },
  section: {
    gap: 8,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  sectionTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#0F172A',
  },
  p: {
    fontSize: 14,
    lineHeight: 22,
    color: '#334155',
  },
  bullet: {
    fontSize: 14,
    lineHeight: 22,
    color: '#334155',
    paddingLeft: 8,
  },
  bold: {
    fontWeight: '700',
    color: '#0F172A',
  },
  placeholder: {
    fontWeight: '600',
    color: '#B45309',
    backgroundColor: '#FEF3C7',
  },
  table: {
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    overflow: 'hidden',
    marginVertical: 4,
  },
  tableCard: {
    padding: 12,
    gap: 4,
  },
  tableDivider: {
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  tableHeading: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0B2A55',
  },
  tableLine: {
    fontSize: 13,
    lineHeight: 20,
    color: '#334155',
  },
  footerActions: {
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    alignItems: 'flex-start',
  },
  primaryBtn: {
    backgroundColor: Colors.brandGreen,
    paddingVertical: 12,
    paddingHorizontal: 22,
    borderRadius: 10,
    ...(Platform.OS === 'web' ? { cursor: 'pointer' } : {}),
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
});

export default PrivacyPolicyScreen;

