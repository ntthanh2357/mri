# PHỤ LỤC C: MA TRẬN PHÂN QUYỀN RBAC VÀ TỪ ĐIỂN MÃ LỖI HỆ THỐNG (SINGLE-HOSPITAL v3.5)

---

## C.1. MA TRẬN PHÂN QUYỀN TRUY CẬP (ROLE-BASED ACCESS CONTROL MATRIX — SEPARATION OF DUTIES)

Hệ thống thiết lập ma trận phân quyền nghiêm ngặt cho mô hình **1 bệnh viện duy nhất** (ADR-0001), tách bạch tuyệt đối giữa **Quản trị Hệ thống CNTT (`system_admin`)** và **Quản trị Vận hành Bệnh viện (`hospital_admin`)** cùng các vai trò lâm sàng/bệnh nhân:

| Chức năng / Nhóm API | System Admin (`system_admin`, bí danh cũ `admin`) | Hospital Admin (`hospital_admin`) | Trưởng khoa (`department_head`) / BS CĐHA (`radiologist`) | Bác sĩ Khám (`doctor`) | KTV MRI (`technician`) / KTV XN (`lab_technician`) | Điều dưỡng (`nurse`) / Lễ tân (`receptionist`) / Dược sĩ (`pharmacist`) | Bệnh nhân (`patient`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Vận hành CNTT: Backup/Restore, SLA, AI MLOps, Hash-Chain Integrity** | **Full** | Không (`403`) | Không | Không | Không | Không | Không |
| **Quản trị Hồ sơ bệnh viện, Bảng giá, Chính sách & Quyền ký CĐHA** | Chỉ xem hồ sơ | **Full** | Không | Không | Không | Không | Không |
| **Tiếp đón, Đăng ký ca khám & Thu viện phí / PayOS / Hoàn tiền** | **Bị chặn (`403` SoD)** | Có (Duyệt hoàn tiền) | Không | Chỉ xem | Không | **Lễ tân / Điều dưỡng (Chính)** | Xem hóa đơn cá nhân |
| **Đo sinh hiệu, Sàng lọc & Chỉ định cận lâm sàng (MRI / XN)** | **Bị chặn (`403` SoD)** | Không | Có | **Có (Chính)** | Không | Điều dưỡng đo sinh hiệu | Tự khai an toàn MRI |
| **Bảng kiểm An toàn MRI, Upload DICOM/Lát cắt & Chạy AI** | **Bị chặn (`403` SoD)** | Không | Có (BS CĐHA duyệt ghi đè MR-conditional) | Chỉ định | **KTV MRI (Chính)** | Không | Không |
| **Ký số Phiếu Kết Quả CĐHA & Phản hồi Active Learning** | **Bị chặn (`403` SoD)** | Không | **Có (BS CĐHA / Trưởng khoa được cấp quyền)** | Không (chỉ xem) | Không | Không | Không |
| **Kê đơn thuốc & Cấp phát kho dược FEFO** | **Bị chặn (`403` SoD)** | Báo cáo dược | Có (Kê đơn) | **Có (Kê đơn)** | Không | **Dược sĩ (Cấp phát)** | Xem đơn của mình |
| **Xem Bệnh án EMR & Phiếu Kết Quả MRI đã ký** | **Bị chặn (`403` SoD)** | Kiểm toán lâm sàng | Có | Có | Theo phạm vi | Theo phạm vi | **Chỉ hồ sơ của mình** |
| **Giường bệnh nội trú (`ENABLE_OUT_OF_SCOPE=true`)** | **Bị chặn (`403` SoD)** | Có (khi bật cờ) | Có (khi bật cờ) | Có (khi bật cờ) | Không | Điều dưỡng (khi bật cờ) | Không |

---

## C.2. BẢNG MÃ LỖI HỆ THỐNG VÀ NGUYÊN TẮC XỬ LÝ (ERROR CODES DICTIONARY)

| Mã Lỗi (Code) | HTTP Status | Thông điệp Lâm sàng | Nguyên nhân Kỹ thuật | Hướng khắc phục chuẩn |
| :--- | :---: | :--- | :--- | :--- |
| `ERR_AUTH_EXPIRED` | 401 | Phiên làm việc đã hết hạn. | JWT Access Token quá thời hạn **1 giờ** (`expiresIn: "1h"`) hoặc bị thu hồi `tokenVersion`. | Hệ thống tự động gọi `POST /auth/refresh` (cookie HttpOnly 7 ngày) hoặc điều hướng về cổng đăng nhập tương ứng. |
| `ACTIVATION_REQUIRED` | 403 | Tài khoản nhân viên chưa kích hoạt. | Nhân viên đăng nhập lần đầu bằng token giới hạn `purpose: "activate"` (15 phút) cố gọi API ngoài `PUT /auth/password`. | Chuyển hướng bắt buộc sang màn đổi mật khẩu kích hoạt lần đầu. |
| `WRONG_PORTAL_STAFF` / `WRONG_PORTAL_PATIENT` | 403 | Sai cổng đăng nhập phân hệ. | Nhân viên đăng nhập ở cổng Bệnh nhân (`/`) hoặc Bệnh nhân đăng nhập ở cổng Nội bộ (`/staff`). | Điều hướng sang đúng cổng tương ứng. |
| `ERR_FORBIDDEN_ROLE` | 403 | Bạn không có thẩm quyền thực hiện thao tác này. | Vi phạm RBAC hoặc Separation of Duties (ví dụ `system_admin` gọi API lâm sàng/tài chính, hoặc `hospital_admin` gọi `/admin/backup`). | Dùng đúng vai trò được phân quyền theo bảng C.1. |
| `ERR_PATIENT_ISOLATION` | 403 / 404 | Từ chối truy cập hồ sơ bệnh nhân khác. | `patientIsolationPlugin` hoặc `canPatientAccessImaging` chặn hành vi đọc/sửa IDOR chéo giữa hai tài khoản bệnh nhân. | Chỉ truy vấn bản ghi thuộc chủ sở hữu hợp lệ; ghi nhật ký an ninh. |
| `ERR_MRI_CONTRAINDICATION` | 400 | Chống chỉ định tuyệt đối: Bệnh nhân mang máy tạo nhịp tim hoặc dị vật kim loại! | KTV tích chọn `hasPacemakerOrMetal: true` trong bảng kiểm. | Hủy ca chụp MRI và chuyển bác sĩ lâm sàng đổi phương án chẩn đoán. Ngoại lệ: thiết bị MR-conditional được Bác sĩ CĐHA xác nhận kèm lý do và giấy xác nhận (máy tạo nhịp bệnh nhân tự khai không có ngoại lệ). |
| `ERR_IMAGING_UNSIGNED` | 400 / 409 | Kết quả CĐHA chưa được bác sĩ ký duyệt. | Bệnh nhân tải PDF/chia sẻ QR hoặc hoàn tất lượt khám khi phim MRI chưa ký duyệt. | Chờ Bác sĩ CĐHA kiểm tra và ký xác nhận kết quả trước khi phát hành. |
| `ERR_INVOICE_NOT_PAID` | 402 | Ca chụp chưa hoàn thành đóng viện phí! | Ca bệnh không phải diện Cấp cứu hoặc duyệt nợ viện phí (`debtApproval`) và hóa đơn đang chờ thanh toán. | Hướng dẫn bệnh nhân qua quầy thu ngân hoặc quét mã VietQR/PayOS để thanh toán. |
| `MLOPS_QUALITY_GATE_FAILED` | 400 | Mô hình ứng viên không đạt cổng kiểm định lâm sàng. | `gate_passed === false` khi triển khai lại mô hình AI Active Learning tại `/retrain/deploy`. | Kiểm tra báo cáo độ nhạy/đặc hiệu trước khi xem xét ghi đè có kiểm soát (`force_deploy`). |
| `ERR_AI_SERVICE_UNAVAILABLE` | 503 | Dịch vụ AI đang bảo trì. Vui lòng đọc phim thủ công. | FastAPI AI Engine quá tải hoặc ngắt kết nối. | Hệ thống kích hoạt fallback an toàn, chuyển ca sang bác sĩ đọc trực tiếp không qua AI. |
