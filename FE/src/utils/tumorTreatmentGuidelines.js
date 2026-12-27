/**
 * CDSS — Hệ thống gợi ý phác đồ điều trị & lưu ý lâm sàng theo từng loại khối u não
 * Nguồn tham chiếu kiểm chứng:
 * - NCCN Clinical Practice Guidelines in Oncology: Central Nervous System Cancers
 * - EANO (European Association of Neuro-Oncology) Guidelines on Diffuse Gliomas & Meningiomas
 * - WHO Classification of Tumours of the Central Nervous System (5th Edition, WHO CNS5)
 * - Endocrine Society & Pituitary Society Clinical Practice Guidelines
 * - RANO 2.0 (Response Assessment in Neuro-Oncology)
 *
 * Lưu ý pháp lý: Chỉ mang tính hỗ trợ quyết định lâm sàng (CDSS). Phác đồ cuối cùng bắt buộc do
 * Bác sĩ chuyên khoa & Hội đồng U não (MTB) quyết định dựa trên giải phẫu bệnh & toàn trạng bệnh nhân.
 */

const LEGAL_DISCLAIMER =
  'Gợi ý hỗ trợ tham khảo (CDSS) trích lọc từ hướng dẫn chuẩn quốc tế NCCN / EANO / WHO CNS5 / Endocrine Society. Không thay thế chẩn đoán giải phẫu bệnh hay chỉ định trực tiếp của Bác sĩ chuyên khoa.';

export const CLINICAL_GUIDELINE_REFERENCES = {
  NCCN_CNS: 'NCCN Clinical Practice Guidelines in Oncology: Central Nervous System Cancers',
  EANO_GLIOMA: 'EANO Guidelines on the Diagnosis and Treatment of Diffuse Gliomas of Adulthood',
  EANO_MENINGIOMA: 'EANO Guideline on the Diagnosis and Management of Meningiomas',
  WHO_CNS5: 'WHO Classification of Tumours of the Central Nervous System (5th Ed., WHO CNS5)',
  ENDOCRINE_PITUITARY: 'Endocrine Society & Pituitary Society Clinical Practice Guidelines (Pituitary Tumors & Apoplexy)',
  RANO_2: 'RANO 2.0: Response Assessment in Neuro-Oncology Criteria',
};

export const TUMOR_TREATMENT_GUIDELINES = {
  glioma: {
    key: 'glioma',
    title: 'U thần kinh đệm (Glioma / Glioblastoma)',
    badge: 'Ưu tiên hội chẩn MTB',
    tone: { border: '#EF4444', bg: '#FEF2F2', text: '#991B1B', chipBg: '#FEE2E2' },
    source: 'NCCN CNS • EANO • WHO CNS5 • RANO 2.0',
    references: [
      CLINICAL_GUIDELINE_REFERENCES.NCCN_CNS,
      CLINICAL_GUIDELINE_REFERENCES.EANO_GLIOMA,
      CLINICAL_GUIDELINE_REFERENCES.WHO_CNS5,
      CLINICAL_GUIDELINE_REFERENCES.RANO_2,
    ],
    workup: [
      'Giải phẫu bệnh (sinh thiết hoặc bệnh phẩm sau mổ): tiêu chuẩn vàng xác định bản chất mô học & phân độ WHO (II–IV), vì MRI/AI chỉ mang tính định hướng.',
      'Xét nghiệm dấu ấn sinh học phân tử bắt buộc (WHO CNS5): đột biến IDH1/IDH2, đồng mất đoạn 1p/19q (phân biệt Oligodendroglioma vs Astrocytoma) và methyl hóa promoter MGMT (dự báo đáp ứng Temozolomide).',
      'MRI bó sợi thần kinh (DTI) / fMRI trước mổ nếu u gần vùng vận động hoặc ngôn ngữ nhằm hạn chế liệt/thất ngôn sau mổ.',
    ],
    protocols: [
      {
        stage: '1. Phẫu thuật (Bước nền tảng)',
        detail:
          'Vi phẫu lấy u tối đa an toàn (Maximal Safe Resection) có định vị thần kinh (Neuronavigation). Bắt buộc chụp MRI hậu phẫu sớm ≤ 72 giờ để đánh giá phần u tồn dư (EOR) trước khi biến đổi hậu phẫu gây nhiễu ảnh.',
      },
      {
        stage: '2. U độ ác cao (WHO III–IV / Glioblastoma, tuổi < 70, KPS ≥ 60)',
        detail:
          'Phác đồ chuẩn Stupp: Xạ trị phân liều 60 Gy / 30 buổi (2 Gy/ngày trong 6 tuần) kết hợp Temozolomide (TMZ) 75 mg/m²/ngày uống đồng thời → nghỉ 4 tuần → TMZ bổ trợ 150–200 mg/m²/ngày × 5 ngày mỗi chu kỳ 28 ngày × 6 chu kỳ (có thể cân nhắc kết hợp TTFields).',
      },
      {
        stage: '3. Người cao tuổi (≥ 70 tuổi) hoặc thể trạng yếu (KPS < 60)',
        detail:
          'Xạ trị giảm phân liều 40 Gy / 15 buổi (trong 3 tuần) giúp giảm gánh nặng điều trị mà hiệu quả tương đương 60 Gy. Phối hợp TMZ nếu MGMT methylated; nếu MGMT unmethylated ưu tiên xạ trị đơn thuần hoặc chăm sóc giảm nhẹ.',
      },
      {
        stage: '4. U độ thấp (WHO độ II, IDH-mutant)',
        detail:
          'Bệnh nhân trẻ, lấy hết u, nguy cơ thấp: theo dõi sát bằng MRI. Nhóm nguy cơ cao (tuổi > 40 hoặc còn u tồn dư): xạ trị kết hợp hóa trị (phác đồ PCV hoặc TMZ).',
      },
    ],
    supportiveCare: [
      {
        topic: 'Chống phù não (Dexamethasone)',
        detail:
          'Chỉ dùng khi có triệu chứng phù não / hiệu ứng choán chỗ (4–16 mg/ngày), dùng liều thấp nhất có hiệu quả trong thời gian ngắn nhất và giảm liều dần. Không dùng dự phòng thường quy; lưu ý tăng đường huyết (đặc biệt ở BN đái tháo đường), yếu cơ, loét dạ dày (kèm PPI nếu có nguy cơ).',
      },
      {
        topic: 'Thuốc chống động kinh (AED)',
        detail:
          'Không kê chống động kinh dự phòng thường quy cho bệnh nhân chưa từng co giật (nếu dùng quanh mổ thì giảm và cắt trong vòng 7 ngày sau mổ). Khi có cơn co giật, ưu tiên thuốc không cảm ứng men gan CYP450 (Levetiracetam, Lacosamide) để tránh tương tác làm giảm hiệu lực Corticoid và hóa chất.',
      },
      {
        topic: 'Theo dõi huyết học & Dự phòng PJP (khi dùng TMZ)',
        detail:
          'Temozolomide gây ức chế tủy xương (giảm tiểu cầu, giảm bạch cầu lympho): bắt buộc xét nghiệm Công thức máu (CBC) + Tiểu cầu hàng tuần khi xạ-hóa đồng thời và trước mỗi chu kỳ bổ trợ. Cân nhắc dự phòng viêm phổi Pneumocystis jirovecii (PJP) bằng TMP-SMX khi dùng TMZ kèm Corticoid kéo dài.',
      },
      {
        topic: 'Huyết khối tĩnh mạch sâu (VTE / DVT / PE)',
        detail:
          'Bệnh nhân Glioblastoma có nguy cơ huyết khối tĩnh mạch rất cao. Chỉ định dự phòng chống đông (LMWH) trong giai đoạn nằm viện/sau mổ/bất động; không dùng dự phòng thường quy cho bệnh nhân ngoại trú đi lại bình thường vì nguy cơ xuất huyết nội sọ.',
      },
    ],
    specialCases: [
      {
        caseName: 'Giả tiến triển (Pseudoprogression ≤ 12 tuần sau xạ trị + TMZ)',
        explanation:
          'Trong 12 tuần đầu sau xạ trị, phản ứng viêm và hoại tử bức xạ làm ổ ngấm thuốc trên MRI to lên giống như u tiến triển. Theo RANO, cần theo dõi lặp lại MRI trước khi vội kết luận thất bại phác đồ.',
      },
      {
        caseName: 'Phụ nữ có thai',
        explanation:
          'Chống chỉ định xạ trị và Temozolomide trong 3 tháng đầu (nguy cơ quái thai mức D); hạn chế tiêm Gadolinium trừ khi thật cần thiết. Cần hội chẩn đa chuyên khoa (Ngoại thần kinh – Ung bướu – Sản khoa) để cân nhắc thời điểm mổ và chấm dứt/giữ thai an toàn.',
      },
      {
        caseName: 'Suy thận (eGFR < 45) / Dị ứng thuốc cản quang',
        explanation:
          'Thận trọng tối đa khi tiêm thuốc cản quang Gadolinium (nguy cơ xơ hóa hệ thống nguồn gốc thận NSF khi eGFR < 30). Đánh giá tiền sử dị ứng và chức năng gan/thận trước mỗi chu kỳ hóa trị.',
      },
    ],
    followUp: [
      'Chụp MRI sọ não đánh giá đáp ứng theo tiêu chuẩn RANO: sau phẫu thuật ≤ 72 giờ, sau kết thúc xạ trị 4 tuần, và định kỳ mỗi 2–3 tháng.',
      'Theo dõi sát chỉ số toàn trạng KPS, chức năng thần kinh khu trú và công thức máu trong suốt liệu trình.',
    ],
    redFlags: [
      'Đau đầu dữ dội tăng nhanh, nôn vọt, lơ mơ, giãn đồng tử (tăng áp lực nội sọ / tụt kẹt não): xử trí chống phù não tích cực và hội chẩn ngoại thần kinh cấp cứu.',
      'Sốt cao kèm giảm bạch cầu hạt hoặc xuất huyết dưới da/niêm mạc khi đang dùng Temozolomide: ngừng thuốc và kiểm tra CBC khẩn.',
    ],
    summaryTemplate:
      'Gợi ý phác đồ Glioma (tham khảo NCCN/EANO/WHO CNS5): (1) Hội chẩn MTB chỉ định vi phẫu lấy u tối đa an toàn có định vị thần kinh + chụp MRI hậu phẫu ≤ 72h; (2) Giải phẫu bệnh & sinh học phân tử (IDH1/2, 1p/19q, MGMT); (3) Phác đồ Stupp (60 Gy/30 buổi + TMZ 75 mg/m²/ngày, sau đó TMZ 150–200 mg/m² × 6 chu kỳ; hoặc 40 Gy/15 buổi nếu ≥ 70 tuổi); (4) Theo dõi CBC/tiểu cầu, không dùng AED dự phòng nếu chưa co giật, theo dõi MRI theo RANO.',
    disclaimer: LEGAL_DISCLAIMER,
  },

  meningioma: {
    key: 'meningioma',
    title: 'U màng não (Meningioma)',
    badge: 'Đa số lành tính (WHO I)',
    tone: { border: '#D97706', bg: '#FFFBEB', text: '#92400E', chipBg: '#FEF3C7' },
    source: 'EANO Meningioma Guidelines • NCCN CNS • WHO CNS5',
    references: [
      CLINICAL_GUIDELINE_REFERENCES.EANO_MENINGIOMA,
      CLINICAL_GUIDELINE_REFERENCES.NCCN_CNS,
      CLINICAL_GUIDELINE_REFERENCES.WHO_CNS5,
    ],
    workup: [
      'MRI sọ não có tiêm thuốc cản quang: đánh giá dấu hiệu đuôi màng cứng (dural tail), mức độ phù não quanh u, và liên quan tới xoang tĩnh mạch dọc trên / nền sọ.',
      'Chụp mạch não (MRA/CTA/DSA) và cân nhắc nút mạch trước mổ nếu u nền sọ tăng sinh mạch lớn nhằm giảm mất máu trong mổ.',
      'Giải phẫu bệnh sau mổ phân độ WHO (Độ I lành tính ~80%, Độ II không điển hình ~15–20%, Độ III ác tính ~1–3%).',
    ],
    protocols: [
      {
        stage: '1. U nhỏ (< 30 mm), phát hiện tình cờ, không triệu chứng (nghi WHO I)',
        detail:
          'Ưu tiên theo dõi chủ động (Watchful Waiting) bằng MRI định kỳ, chưa cần phẫu thuật ngay nếu không gây phù não hay chèn ép dây thần kinh.',
      },
      {
        stage: '2. U có triệu chứng / kích thước ≥ 30 mm / lớn dần / gây phù não',
        detail:
          'Vi phẫu cắt bỏ toàn bộ khối u kèm phần màng cứng và xương bị xâm lấn (mục tiêu đạt mức cắt bỏ Simpson độ I–III) để giảm tối đa tỷ lệ tái phát.',
      },
      {
        stage: '3. Xạ phẫu (SRS) / Xạ trị phân liều (FSRT / IMRT)',
        detail:
          'Xạ phẫu SRS (Gamma Knife / CyberKnife) liều 12–16 Gy (1 buổi) cho u nhỏ < 30 mm ở nền sọ khó mổ hoặc u tồn dư; xạ trị phân liều 54 Gy (WHO độ I tồn dư) hoặc 59.4–60 Gy (WHO độ II không điển hình & WHO độ III ác tính).',
      },
    ],
    supportiveCare: [
      {
        topic: 'Chống phù não quanh u (Dexamethasone)',
        detail:
          'Chỉ dùng khi có triệu chứng do phù não hoặc chuẩn bị trước phẫu thuật; giảm liều nhanh sau mổ để tránh tăng đường huyết, nhiễm trùng vết mổ và loét dạ dày.',
      },
      {
        topic: 'Thuốc chống động kinh (AED)',
        detail:
          'Không khuyến cáo dùng chống động kinh dự phòng kéo dài ở bệnh nhân u màng não chưa từng co giật. Nếu có co giật, ưu tiên Levetiracetam.',
      },
    ],
    specialCases: [
      {
        caseName: 'U màng não ở phụ nữ có thai hoặc đang dùng nội tiết Progestin',
        explanation:
          'U màng não thường có thụ thể Progesterone nên có thể phát triển nhanh trong thai kỳ hoặc khi dùng thuốc chứa Progestin liều cao. Cần ngừng nội tiết Progestin nếu có thể; trong thai kỳ ưu tiên theo dõi sát, chỉ mổ khi có suy giảm thị lực/thần kinh nặng.',
      },
      {
        caseName: 'U xâm lấn xoang tĩnh mạch hoặc vùng nền sọ (xoang hang)',
        explanation:
          'Cố gắng cắt triệt để có thể gây tổn thương mạch máu/dây thần kinh sọ nặng nề → chiến lược thực tế là mổ giảm thể tích an toàn kết hợp xạ phẫu SRS phần tồn dư.',
      },
    ],
    followUp: [
      'WHO độ I: chụp MRI kiểm tra sau 3–6 tháng, sau đó mỗi năm trong 5 năm đầu (nếu ổn định giãn cách mỗi 2 năm).',
      'WHO độ II–III: theo dõi sát bằng MRI mỗi 3–6 tháng trong 3 năm đầu để phát hiện sớm tái phát.',
    ],
    redFlags: [
      'Giảm thị lực, thu hẹp thị trường hoặc nhìn đôi (u bờ xương bướm / vùng củ yên): cần đánh giá phẫu thuật giải ép sớm tránh mất thị lực vĩnh viễn.',
      'Yếu liệt chi tiến triển, rối loạn ngôn ngữ hoặc cơn động kinh mới khởi phát.',
    ],
    summaryTemplate:
      'Gợi ý phác đồ U màng não (tham khảo EANO/NCCN): (1) U nhỏ < 30 mm không triệu chứng: theo dõi chủ động bằng MRI định kỳ; (2) U có triệu chứng / ≥ 30 mm / lớn dần: vi phẫu cắt u tối đa an toàn (Simpson I–III) + giải phẫu bệnh WHO I–III; (3) Xạ phẫu SRS (12–16 Gy) cho u nền sọ/tồn dư nhỏ hoặc xạ trị phân liều 54–60 Gy nếu WHO II–III.',
    disclaimer: LEGAL_DISCLAIMER,
  },

  pituitary: {
    key: 'pituitary',
    title: 'U tuyến yên (Pituitary Adenoma / PitNET)',
    badge: 'Bắt buộc làm Bilan Nội tiết',
    tone: { border: '#7C3AED', bg: '#F5F3FF', text: '#5B21B6', chipBg: '#EDE9FE' },
    source: 'Endocrine Society • Pituitary Society • NCCN',
    references: [
      CLINICAL_GUIDELINE_REFERENCES.ENDOCRINE_PITUITARY,
      CLINICAL_GUIDELINE_REFERENCES.NCCN_CNS,
    ],
    workup: [
      'Bilan nội tiết đầy đủ TRƯỚC điều trị: Prolactin (lưu ý hiệu ứng Hook với u lớn), GH / IGF-1, Cortisol 8h sáng / ACTH, TSH / FT4, FSH / LH (và Testosterone/Estradiol) để xác định u tiết hay không tiết và tầm soát suy tuyến yên.',
      'Đo thị trường (Visual Field — Goldman/Humphrey) và khám đáy mắt nhằm phát hiện sớm bán manh thái dương hai bên do chèn ép giao thoa thị giác.',
      'MRI vùng hố yên lát cắt mỏng có tiêm cản quang đánh giá kích thước (< 10 mm Microadenoma vs ≥ 10 mm Macroadenoma) và mức xâm lấn xoang hang (phân độ Knosp).',
    ],
    protocols: [
      {
        stage: '1. U tiết Prolactin (Prolactinoma)',
        detail:
          'Điều trị nội khoa là lựa chọn ĐẦU TAY bằng thuốc đồng vận Dopamine: Cabergoline 0.25–0.5 mg × 2 lần/tuần (ưu tiên hơn Bromocriptine nhờ hiệu quả cao & ít tác dụng phụ hơn), chỉnh liều theo Prolactin máu. Phẫu thuật chỉ đặt ra khi kháng thuốc (≥ 2 mg/tuần không đáp ứng), không dung nạp hoặc đột quỵ tuyến yên.',
      },
      {
        stage: '2. U không tiết gây chèn ép thị giác hoặc U tiết GH (To đầu chi) / ACTH (Cushing)',
        detail:
          'Phẫu thuật nội soi lấy u qua đường xoang bướm (Transsphenoidal Surgery) là lựa chọn đầu tay nhằm giải ép giao thoa thị giác và bình thường hóa nội tiết.',
      },
      {
        stage: '3. U tồn dư hoặc tái phát sau phẫu thuật',
        detail:
          'Kết hợp xạ phẫu định vị (SRS / Gamma Knife) hoặc điều trị nội khoa bổ trợ (Somatostatin analogs như Octreotide/Lanreotide cho u tiết GH).',
      },
    ],
    supportiveCare: [
      {
        topic: 'Theo dõi Đái tháo nhạt trung ương (DI) sau mổ tuyến yên',
        detail:
          'Do tổn thương cuống yên gây thiếu ADH: biểu hiện đa niệu (> 300 mL/giờ trong 2 giờ liên tiếp), tỷ trọng nước tiểu thấp, tăng Natri máu. Xử trí: cho uống nước theo nhu cầu nếu tỉnh táo; dùng Desmopressin (DDAVP) nếu đa niệu nặng hoặc tăng Natri máu.',
      },
      {
        topic: 'Theo dõi SIADH (Hạ Natri máu muộn ngày 5–10 sau mổ)',
        detail:
          'Giải phóng ADH bất thường từ mô hậu yên tổn thương gây hạ Natri máu (đau đầu, buồn nôn, lú lẫn). Xử trí: hạn chế dịch, theo dõi điện giải đồ sát và không nâng Natri máu quá nhanh để tránh hủy myelin cầu não.',
      },
      {
        topic: 'Bù hormone tuyến yên suy giảm',
        detail:
          'Kiểm tra trục Thượng thận (Cortisol) và Tuyến giáp (FT4) sớm sau mổ; luôn bù Corticoid (Hydrocortisone) TRƯỚC khi bù hormone tuyến giáp Levothyroxine để tránh khởi phát cơn suy thượng thận cấp.',
      },
    ],
    specialCases: [
      {
        caseName: 'Phụ nữ mang thai bị Prolactinoma (Ngừng Cabergoline)',
        explanation:
          'Theo Endocrine Society, cần NGỪNG Cabergoline ngay khi xác định có thai đối với Microadenoma hoặc Macroadenoma khu trú (nguy cơ u lớn lên thấp). Chỉ cân nhắc duy trì thuốc khi Macroadenoma xâm lấn sát giao thoa thị giác. Theo dõi bằng đo thị trường định kỳ, KHÔNG theo dõi bằng xét nghiệm Prolactin máu (vì tăng sinh lý trong thai kỳ).',
      },
      {
        caseName: 'Đột quỵ tuyến yên (Pituitary Apoplexy — CẤP CỨU NỘI-NGOẠI KHOA)',
        explanation:
          'Chảy máu hoặc nhồi máu cấp trong khối u tuyến yên gây đau đầu sét đánh, sụp mi, liệt vận nhãn, mờ mắt đột ngột và tụt huyết áp do suy thượng thận cấp. Bắt buộc tiêm ngay Hydrocortisone 100–200 mg IV trước khi chờ hoàn tất phim, rồi hội chẩn phẫu thuật giải ép khẩn nếu giảm thị lực/tri giác.',
      },
    ],
    followUp: [
      'Đánh giá lại bilan nội tiết đầy đủ và đo thị trường sau mổ 6–12 tuần.',
      'Chụp MRI vùng hố yên kiểm tra sau 3–6 tháng, sau đó định kỳ mỗi năm.',
    ],
    redFlags: [
      'CẤP CỨU Đột quỵ tuyến yên: đau đầu dữ dội đột ngột + mờ mắt/sụp mi + tụt huyết áp → tiêm ngay Hydrocortisone 100–200 mg IV & chuyển phẫu thuật giải ép khẩn!',
      'Sau mổ tuyến yên: tiểu rất nhiều (> 300 mL/giờ) hoặc lơ mơ hạ Natri máu ngày 5–10 → kiểm tra điện giải đồ & áp lực thẩm thấu máu/niệu ngay.',
    ],
    summaryTemplate:
      'Gợi ý phác đồ U tuyến yên (tham khảo Endocrine Society/Pituitary Society): (1) Làm bilan nội tiết đầy đủ (Prolactin, GH/IGF-1, Cortisol/ACTH, TSH/FT4) & đo thị trường; (2) Prolactinoma: ưu tiên điều trị nội khoa Cabergoline 0.25–0.5 mg × 2 lần/tuần; (3) Chèn ép thị giác hoặc u tiết GH/ACTH: phẫu thuật nội soi qua xoang bướm + theo dõi DI/SIADH hậu phẫu; (4) Theo dõi nội tiết & MRI sau 3–6 tháng.',
    disclaimer: LEGAL_DISCLAIMER,
  },

  notumor: {
    key: 'notumor',
    title: 'Chưa ghi nhận khối choán chỗ (No Tumor)',
    badge: 'Không chỉ định can thiệp u',
    tone: { border: '#059669', bg: '#ECFDF5', text: '#065F46', chipBg: '#D1FAE5' },
    source: 'Hướng dẫn lâm sàng Thần kinh cơ bản',
    references: ['Hướng dẫn khám & phân loại đau đầu / triệu chứng thần kinh ngoại trú'],
    workup: [
      'Đối chiếu kỹ toàn bộ lát cắt phim gốc (T1C+, FLAIR, DWI) với triệu chứng lâm sàng để tìm nguyên nhân ngoài u não (đau đầu Migraine, căng cơ, rối loạn tiền đình, viêm xoang, bệnh mạch máu nhỏ hoặc đột quỵ sớm).',
    ],
    protocols: [
      {
        stage: 'Hướng xử trí lâm sàng',
        detail:
          'Không có chỉ định phẫu thuật, xạ trị hay hóa trị u não. Tập trung điều trị nội khoa đúng nguyên nhân triệu chứng và tư vấn tái khám.',
      },
    ],
    supportiveCare: [
      {
        topic: 'Giải thích rõ cho bệnh nhân',
        detail:
          'Trấn an tâm lý người bệnh dựa trên kết luận đã được Bác sĩ CĐHA ký số; hướng dẫn các dấu hiệu cảnh báo cần tái khám sớm.',
      },
    ],
    specialCases: [
      {
        caseName: 'Triệu chứng thần kinh nặng nhưng AI báo bình thường (Âm tính giả)',
        explanation:
          'AI sàng lọc có thể bỏ sót tổn thương nhỏ (< 5 mm), u vùng hố sau/tuyến yên nhỏ, hoặc tổn thương không phải u (nhồi máu não sớm, dị dạng mạch máu). Bác sĩ CĐHA luôn là người kiểm duyệt cuối cùng.',
      },
    ],
    followUp: [
      'Tái khám theo hẹn bác sĩ lâm sàng hoặc chụp kiểm tra lại nếu xuất hiện dấu hiệu thần kinh khu trú mới tiến triển.',
    ],
    redFlags: [
      'Đau đầu sét đánh, yếu liệt nửa người, nói khó, nhìn đôi hoặc co giật mới xuất hiện dù phim trước bình thường → đánh giá cấp cứu thần kinh ngay.',
    ],
    summaryTemplate:
      'Chưa ghi nhận tổn thương dạng khối u trên phim MRI hiện tại. Điều trị nội khoa theo nguyên nhân lâm sàng và tái khám khi có dấu hiệu thần kinh bất thường mới.',
    disclaimer: LEGAL_DISCLAIMER,
  },
};

export const normalizeTumorClass = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('glioma') || s.includes('glioblastoma') || s.includes('gbm') || s.includes('thần kinh đệm') || s.includes('sao bào')) {
    return 'glioma';
  }
  if (s.includes('meningioma') || s.includes('màng não')) {
    return 'meningioma';
  }
  if (s.includes('pituitary') || s.includes('tuyến yên') || s.includes('hố yên') || s.includes('prolactinoma')) {
    return 'pituitary';
  }
  if (s === 'notumor' || s === 'no_tumor' || s === 'no tumor' || s === 'normal' || s.includes('không thấy u') || s.includes('không u') || s.includes('bình thường')) {
    return 'notumor';
  }
  return null;
};

export const inferTumorClassFromText = (text) => normalizeTumorClass(text);

export const getTumorTreatmentGuideline = (tumorKeyOrText) => {
  const key = normalizeTumorClass(tumorKeyOrText);
  return key ? TUMOR_TREATMENT_GUIDELINES[key] : null;
};

/**
 * Cá thể hóa lưu ý CDSS dựa trên dữ liệu thật của bệnh nhân đang mở
 * (Tuổi, KPS, kích thước u d1Mm, eGFR, dị ứng thuốc, thai kỳ, đái tháo đường).
 */
export const buildPersonalizedGuidelineNotes = (tumorKeyOrText, ctx = {}) => {
  const key = normalizeTumorClass(tumorKeyOrText);
  if (!key) return [];
  const notes = [];
  const age = Number(ctx?.age);
  const kps = Number(ctx?.kps);
  const d1Mm = Number(ctx?.d1Mm);
  const egfr = Number(ctx?.egfr);
  const isPregnant = Boolean(ctx?.isPregnant);
  const hasDiabetes = Boolean(ctx?.hasDiabetes);
  const allergies = Array.isArray(ctx?.allergies)
    ? ctx.allergies.filter(Boolean).map(String)
    : typeof ctx?.allergies === 'string' && ctx.allergies.trim()
    ? [ctx.allergies.trim()]
    : [];

  if (isPregnant) {
    notes.push({
      level: 'danger',
      text:
        key === 'pituitary'
          ? 'Bệnh nhân đang mang thai: theo Endocrine Society cần NGỪNG Cabergoline ngay với Microadenoma/Macroadenoma khu trú, theo dõi bằng đo thị trường định kỳ (không dựa vào Prolactin máu), tránh Gadolinium nếu không bắt buộc.'
          : 'Bệnh nhân đang mang thai: CHỐNG CHỈ ĐỊNH xạ trị và Temozolomide trong 3 tháng đầu (nguy cơ quái thai); tránh tiêm Gadolinium trừ khi tối cần thiết và bắt buộc hội chẩn Ngoại thần kinh – Sản khoa.',
    });
  }

  if (key === 'glioma' && ((Number.isFinite(age) && age >= 70) || (Number.isFinite(kps) && kps > 0 && kps < 60))) {
    notes.push({
      level: 'warning',
      text: `Bệnh nhân cao tuổi / thể trạng giảm (${Number.isFinite(age) && age >= 70 ? `${age} tuổi ≥ 70` : `KPS ${kps} < 60`}): theo NCCN/EANO cân nhắc xạ trị giảm phân liều 40 Gy / 15 buổi kết hợp TMZ (nếu MGMT methylated) thay vì Stupp chuẩn 60 Gy / 30 buổi.`,
    });
  }

  if (key === 'meningioma' && Number.isFinite(d1Mm) && d1Mm > 0) {
    if (d1Mm < 30) {
      notes.push({
        level: 'info',
        text: `Khối u nhỏ (${d1Mm} mm < 30 mm): nếu không triệu chứng thần kinh và không phù não, ưu tiên theo dõi chủ động (Watchful Waiting) bằng MRI định kỳ hoặc cân nhắc SRS 12–16 Gy nếu u tiến triển.`,
      });
    } else {
      notes.push({
        level: 'warning',
        text: `Khối u kích thước lớn (${d1Mm} mm ≥ 30 mm): nguy cơ hiệu ứng choán chỗ cao — ưu tiên hội chẩn vi phẫu cắt u tối đa an toàn (Simpson I–III).`,
      });
    }
  }

  if (key === 'pituitary' && Number.isFinite(d1Mm) && d1Mm >= 10) {
    notes.push({
      level: 'warning',
      text: `Macroadenoma (${d1Mm} mm ≥ 10 mm): bắt buộc đo thị trường đánh giá chèn ép giao thoa thị giác và làm bilan nội tiết tầm soát suy tuyến yên trước phẫu thuật.`,
    });
  }

  if (hasDiabetes) {
    notes.push({
      level: 'warning',
      text: 'Bệnh nhân có tiền sử Đái tháo đường: theo dõi đường huyết mao mạch sát nếu phải dùng Dexamethasone chống phù não (nguy cơ tăng đường huyết nặng / nhiễm toan ceton).',
    });
  }

  if (Number.isFinite(egfr) && egfr > 0 && egfr < 45) {
    notes.push({
      level: 'danger',
      text: `Chức năng thận giảm (eGFR = ${egfr} mL/phút < 45): thận trọng tối đa khi chỉ định thuốc cản quang Gadolinium (nguy cơ NSF, đặc biệt khi eGFR < 30) và hiệu chỉnh liều thuốc thải trừ qua thận.`,
    });
  }

  if (allergies.length > 0) {
    notes.push({
      level: 'danger',
      text: `Tiền sử dị ứng đã ghi nhận (${allergies.join(', ')}): kiểm tra kỹ tương tác & chống chỉ định trước khi dùng thuốc cản quang, Dexamethasone hoặc hóa chất.`,
    });
  }

  return notes;
};
