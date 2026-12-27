# BÁO CÁO ĐỒ ÁN TỐT NGHIỆP KỸ SƯ CÔNG NGHỆ THÔNG TIN
# CHƯƠNG 5: ĐẶC TẢ KỸ THUẬT API RESTFUL VÀ CƠ CHẾ TÍCH HỢP

> **Đề tài:** NeuroScan AI – Nền tảng hỗ trợ sàng lọc u não trên ảnh MRI và quản lý hồ sơ bệnh án điện tử

---

## 5.1. QUY CHUẨN THIẾT KẾ VÀ XÁC THỰC BẢO MẬT (API STANDARDS & SECURITY)

Toàn bộ hệ thống API của **NeuroScan AI** được thiết kế tuân theo kiến trúc RESTful cấp độ 2 (Richardson Maturity Model Level 2) kết hợp các cơ chế bảo mật cấp độ doanh nghiệp:

1. **Giao thức và Định dạng dữ liệu:** Mọi kết nối đều bắt buộc sử dụng HTTPS mã hóa TLS 1.3, payload trao đổi dạng JSON (UTF-8), ngoại trừ luồng truyền tải ảnh y tế sử dụng `multipart/form-data` qua Multer Stream.
2. **Cơ chế Xác thực & Phân tách Nghĩa vụ Single-Hospital v3.5 (Authentication & Separation of Duties):**
   - Người dùng đăng nhập nhận được cặp `accessToken` (thời hạn 1 giờ, ký `HS256`) và `refreshToken` (thời hạn 7 ngày, Web dùng cookie `HttpOnly; SameSite=Strict`).
   - Nhân viên chưa kích hoạt (`!isVerified`) chỉ được cấp token giới hạn `purpose: "activate"` (15 phút, không có `refreshToken`), chỉ gọi được `PUT /auth/password` để đổi mật khẩu kích hoạt lần đầu.
   - Header bắt buộc cho mọi yêu cầu nghiệp vụ: `Authorization: Bearer <JWT_ACCESS_TOKEN>`.
   - Cấu trúc Payload của JWT Token chứa định danh tài khoản, vai trò, phiên bản thu hồi phiên và mã cơ sở y tế (không chứa `email`):
     ```json
     {
       "id": "6640abcde123456789012345",
       "role": "doctor",
       "tokenVersion": 1,
       "hospitalId": "664011112222333344445555",
       "iat": 1715424000,
       "exp": 1715427600
     }
     ```
3. **Phân quyền người dùng (RBAC & Separation of Duties):**
   - Middleware `requireSystemAdmin`, `requireHospitalAdmin`, `denyPlatformAdmin`, và `checkRole([...])` kiểm soát chặt chẽ thẩm quyền tại từng Endpoint.
   - `system_admin` (và bí danh kế thừa `admin`) chỉ được vận hành hạ tầng CNTT, bị chặn tuyệt đối (`403`) khỏi toàn bộ API lâm sàng và hóa đơn viện phí.
   - Bệnh nhân (`patient`) được cô lập nghiêm ngặt theo `userId` qua `patientIsolationPlugin` (chống IDOR).
4. **Phòng chống tấn công Algorithm Confusion:** Chặn đứng các token giả mạo khai báo `alg: "none"` hoặc tấn công hoán đổi khóa đối xứng/bất đối xứng.

---

## 5.2. ĐẶC TẢ CHI TIẾT CÁC NHÓM API NGHIỆP VỤ Y TẾ CỐT LÕI

### 5.2.1. Nhóm API Quản lý Ca khám & Máy trạng thái FSM (`/api/v1/visits`)

#### 1. Lấy Hàng đợi Chụp / Khám của Nhân viên (Staff Work Queue)
- **Endpoint:** `GET /api/v1/visits/my-queue`
- **Quyền hạn:** `technician`, `doctor`, `radiologist`, `department_head`, `nurse`, `receptionist`, `hospital_admin` *(chặn `system_admin`/`admin` qua `denyPlatformAdmin`)*
- **Mô tả:** Trả về danh sách bệnh nhân đang chờ xử lý (`"chờ chụp"`, `"chờ chụp lại"`, `"đang khám"`, ...), đã tự động chuẩn hóa ngày theo giờ Việt Nam `Asia/Ho_Chi_Minh` (+07:00), populate thông tin bệnh nhân, bác sĩ chỉ định và trạng thái viện phí (`"đã thanh toán"`).
- **Phản hồi thành công (200 OK):**
  ```json
  {
    "success": true,
    "data": [
      {
        "_id": "664022223333444455556666",
        "status": "chờ chụp",
        "priority": "khẩn cấp",
        "patientId": {
          "fullName": "Nguyễn Văn An",
          "insuranceNumber": "DN4010123456789",
          "gender": "Nam",
          "dateOfBirth": "1980-05-12T00:00:00.000Z"
        },
        "doctorId": {
          "profile": { "fullName": "BS. CKI Trần Hoàng" }
        },
        "invoiceId": {
          "status": "đã thanh toán",
          "totalAmount": 1500000
        },
        "mriSafetyChecklist": {
          "isScreened": false,
          "passed": false
        }
      }
    ]
  }
  ```

#### 2. Nộp Bảng kiểm An toàn buồng chụp MRI (Submit Safety Checklist)
- **Endpoint:** `POST /api/v1/visits/:id/mri-safety-check`
- **Quyền hạn:** `technician`, `doctor`, `radiologist`, `department_head`
- **Mô tả:** Thẩm định 4 tiêu chí an toàn trước buồng máy; cả 4 câu bắt buộc trả lời Có/Không. Nếu có kim loại hoặc máy tạo nhịp tim, hệ thống từ chối với cảnh báo chống chỉ định (kiểm tra trước cổng viện phí `402`).
- **Ngoại lệ thiết bị MR-conditional:** chỉ Bác sĩ CĐHA (`radiologist`) được ghi đè, bắt buộc có lý do (tối thiểu 10 ký tự) và giấy xác nhận MR-conditional đã tải lên qua `POST /api/v1/visits/:id/mri-conditional-doc` (`mrConditionalDocFileId`). Hệ thống gửi thông báo trong ứng dụng tới mọi Trưởng khoa của viện và ghi nhật ký. Máy tạo nhịp do bệnh nhân tự khai không có ngoại lệ.
- **Cần bác sĩ xác nhận:** thai kỳ, hoặc suy thận khi có cản quang. Bác sĩ, Trưởng khoa hoặc Bác sĩ CĐHA xác nhận kèm lý do tối thiểu 10 ký tự.
- **Request Body mẫu:**
  ```json
  {
    "hasPacemakerOrMetal": false,
    "hasClaustrophobia": false,
    "hasKidneyDisease": false,
    "isPregnant": false,
    "metalDetails": "",
    "notes": "Bệnh nhân tỉnh táo, tiếp xúc tốt, không có dị vật từ tính"
  }
  ```
- **Phản hồi thành công (200 OK):** Chuyển trạng thái sang `"đang chụp"`, lưu vết người kiểm tra.
- **Phản hồi khi có chống chỉ định (400 Bad Request):**
  ```json
  {
    "success": false,
    "message": "CẢNH BÁO CHỐNG CHỈ ĐỊNH TUYỆT ĐỐI: Bệnh nhân mang máy tạo nhịp tim hoặc dị vật kim loại từ tính! Không được phép cho vào buồng chụp MRI."
  }
  ```

#### 3. Chuyển Đổi Trạng Thái Ca Khám Tuân Thủ FSM
- **Endpoint:** `PUT /api/v1/visits/:id/status`
- **Quyền hạn:** `doctor`, `radiologist`, `department_head`, `technician`, `nurse`, `receptionist`, `hospital_admin` *(chặn `system_admin`/`admin`; `receptionist` chỉ được đóng ca `"đã đóng"`, bị chặn hủy/hoàn tất)*
- **Request Body:** `{ "status": "chờ bác sĩ đọc" }`
- **Xử lý FSM:** Kiểm tra `ALLOWED_TRANSITIONS[currentStatus].includes(newStatus)`. Nếu vi phạm (nhảy cóc trạng thái), trả về `400 Bad Request` kèm thông điệp giải thích ma trận hợp lệ.

---

### 5.2.2. Nhóm API Hồ sơ Bệnh án EMR & Tuân Thủ TT 13/2025/TT-BYT (`/emr`)

#### 1. Xem Chi Tiết Bệnh Án Nội Viện
- **Endpoint:** `GET /emr/records/:id`
- **Quyền hạn:** Nhân viên lâm sàng (`doctor`, `radiologist`, `department_head`, `nurse`, `technician`, `lab_technician`, `pharmacist`, `hospital_admin`; chặn `system_admin`/`admin` qua `denyPlatformAdmin`). Bệnh nhân xem hồ sơ của mình qua nhóm API Cổng Bệnh nhân (`/api/v1/patient-b2c/*`, `/api/v1/patient-records/*`).

#### 2. Ký Cam Đoan Thủ Thuật / Cản Quang (Sign Consent)
- **Endpoint:** `PUT /emr/consents/:consentId/sign`
- **Bảo vệ chống mạo danh:** Không chấp nhận tham số `role` từ request body. Bác sĩ/nhân viên ký dựa trên `req.user.role`; bệnh nhân ký xác nhận dựa trên quyền sở hữu `req.user.id === consent.patientId`.

#### 3. Bổ Sung Phụ Lục Bệnh Án Bất Biến (Append-Only Addendum)
- **Endpoint:** `POST /emr/records/:id/addendum`
- **Mô tả:** Khi hồ sơ bệnh án EMR đã khóa/ký hoặc bệnh nhân đã hoàn tất khám, hệ thống nghiêm cấm chỉnh sửa bản ghi gốc. Mọi thông tin bổ sung bắt buộc tạo bản ghi Addendum kèm dấu thời gian và danh tính người bổ sung.

---

### 5.2.3. Nhóm API Mini-PACS & Chẩn Đoán Hình Ảnh (`/api/v1/imaging` & `/api/v1/imaging-results`)

#### 1. Kỹ Thuật Viên Nộp Ảnh Cắt Lớp & File DICOM (Upload via Binary Stream)
- **Endpoint:** `POST /api/v1/imaging-results` & `POST /api/v1/imaging/upload`
- **Content-Type:** `multipart/form-data`
- **Payload:**
  - `visitId`: ObjectId
  - `requestAiAnalysis`: `"true"` hoặc `"false"`
  - `keySlices`: 1 - 3 file ảnh lát cắt tiêu biểu (`.png`, `.jpg`, `.webp`)
  - `dicomArchive`: 1 file nén series DICOM gốc (`.zip`)
- **Cơ chế xử lý:** Multer Stream ghi trực tiếp xuống ổ đĩa máy chủ (Zero RAM Buffering), kích hoạt ngầm tác vụ phân tích MAICS AI Engine (bảo vệ bởi khóa nội bộ `X-Internal-Api-Key`).

#### 2. Bác Sĩ CĐHA Ký Duyệt Kết Quả (Sign & Finalize Result)
- **Endpoint:** `PUT /api/v1/imaging/:id`
- **Quyền hạn:** `radiologist`, `department_head` *(được cấp `canSignImaging`)*, `doctor`
- **Request Body mẫu:**
  ```json
  {
    "findings": "Khối choán chỗ vùng thùy trán phải, ranh giới rõ, kích thước 28x32mm, ngấm thuốc đối quang từ viền không đều. Có phù não nhẹ xung quanh.",
    "conclusion": "Theo dõi U màng não (Meningioma) thùy trán phải độ I (WHO Grade I)."
  }
  ```
- **Xử lý:**
  - Gán `radiologist = req.user.profile.fullName`.
  - Đóng dấu toàn vẹn nội bộ (`internal_hash` + `isSigned = true`, `signedAt = new Date()`, `signedByDoctorId = req.user.id`); báo cáo PDF xuất cho bệnh nhân ký số PAdES (`pdfSignature.service.js`).
  - Chuyển trạng thái ca khám sang `"hoàn tất"`.

---

### 5.2.4. Nhóm API Chuyển Tuyến Ngoại Viện (`/api/v1/transfers`)

> Nhóm API quản lý buồng giường (`/api/v1/hospital-beds`) được đặt sau cờ `ENABLE_OUT_OF_SCOPE=false`.

#### 1. Gửi Hồ Sơ Chuyển Tuyến Qua Email (Referral Package)
- **Endpoint:** `POST /api/v1/transfers/:id/send-email`
- **Quyền hạn:** `receptionist`, `doctor`, `department_head`, `hospital_admin` *(chặn `system_admin`/`admin` qua `denyPlatformAdmin`)*
- **Payload (tùy chọn):** `{ "overrideEmail": "nguoinhan@benhvien.vn" }` — mặc định gửi tới email người nhận đã lưu trên phiếu, nếu không có thì tới email của người bệnh.
- **Mô tả:** Gửi email "Hồ sơ chuyển viện <số phiếu> — <tên người bệnh>" kèm báo cáo AI dạng HTML và các tệp có sẵn trên máy chủ; tệp lớn (DICOM nén) gửi dưới dạng đường dẫn tải về có ký xác thực.

#### 2. API chấp nhận/xem chéo liên viện SaaS — đã gỡ bỏ ở v3.5
- Trong kiến trúc Single-Hospital v3.5, các route `incoming`, `accept`, `reject`, `cross-view` đã được gỡ bỏ hoàn toàn khỏi `transfer.routes.js` (trả `404 Not Found`). Mọi chuyển tuyến ra cơ sở ngoài đều dùng quy trình đóng gói gửi email ở mục 1.

---

### 5.2.5. Nhóm API Tài Chính, Viện Phí & PayOS Webhook (`/api/v1/invoices`)

#### 1. Khởi Tạo Giao Dịch Thanh Toán VietQR / PayOS
- **Endpoint:** `POST /api/v1/invoices/visit/:visitId/payos` & `POST /api/v1/invoices/:visitId/payos`
- **Quyền hạn:** `receptionist`, `nurse`, `hospital_admin` *(chặn `system_admin`/`admin` qua `denyPlatformAdmin`)*
- **Mô tả:** Kết nối PayOS tạo mã thanh toán VietQR động chuẩn NAPAS 24/7 với số tiền viện phí người bệnh phải trả.

#### 2. Xử Lý Webhook Đối Soát PayOS (PayOS HMAC Webhook Handler)
- **Endpoint:** `POST /api/v1/invoices/payos-webhook` (Public - Thẩm định chữ ký)
- **Xác thực:** Kiểm tra mã băm HMAC-SHA256 checksum từ Header của PayOS.
- **Xử lý Idempotent:** Cập nhật trạng thái `invoice.status = "đã thanh toán"`, đẩy ca khám vào hàng đợi KTV phòng chụp.

#### 3. Hoàn Tiền Viện Phí & Quy Trình Duyệt 2 Cấp
- **Endpoint:** `PUT /api/v1/invoices/:id/refund`, `POST /api/v1/invoices/:id/refund/request|approve|reject`, `PUT /api/v1/invoices/:id/refund/large-review`
- **Quyền hạn:** `receptionist`, `hospital_admin` *(chặn `system_admin`/`admin`)*
- **Xử lý đối ứng:** Hoàn tiền đúng số thực trả (`paidAmount`), tự động hoàn kho thuốc đối ứng nếu hóa đơn gồm đơn thuốc.

---

### 5.2.6. Nhóm API Vận Hành CNTT & Kiểm Định Chuỗi Băm (`/admin/*` — `requireSystemAdmin`)

#### 1. Xác Thực Tính Toàn Vẹn Chuỗi Băm (Verify Tamper-Evident Hash Chain)
- **Endpoint:** `GET /admin/compliance/audit-integrity`
- **Quyền hạn:** Chỉ `system_admin` *(và bí danh kế thừa `admin`; chặn `hospital_admin` theo Separation of Duties)*
- **Mô tả:** Rà soát toàn bộ chuỗi băm mật mã `AuditLog`.
- **Các endpoint Vận hành CNTT Single-Hospital đi kèm:**
  - `GET /admin/monitoring/sla` — Giám sát SLA dịch vụ & DB
  - `POST /admin/backup` · `GET /admin/backup/download/:fileName` · `POST /admin/restore` — Sao lưu/khôi phục mã hóa AES-256-GCM
  - `GET /admin/ai-models` · `POST /admin/ai-models/rollback` · `POST /admin/ai-retrain-deploy` — Quản trị mô hình AI & cổng kiểm định chất lượng MLOps
- **Phản hồi mẫu `audit-integrity` (200 OK):**
  ```json
  {
    "success": true,
    "status": "VERIFIED_INTEGRITY",
    "totalRecords": 1584,
    "latestSequenceNumber": 1583,
    "tamperDetected": false
  }
  ```
