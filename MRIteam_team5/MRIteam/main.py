# pyrefly: ignore [missing-import]
from fastapi import FastAPI, File, UploadFile, Form, Request, HTTPException, Body
from fastapi.responses import JSONResponse
# pyrefly: ignore [missing-import]
from fastapi.middleware.cors import CORSMiddleware
import threading
from pydantic import BaseModel
from typing import Dict, Any, Optional, List
from google import genai
from google.genai import types
import csv
import sqlite3
from datetime import datetime
import re
import hashlib
import uuid
from pathlib import Path
import json
import subprocess
import sys
# pyrefly: ignore [missing-import]
import uvicorn
import numpy as np
# pyrefly: ignore [untyped-import]
import tensorflow as tf
import builtins
# pyrefly: ignore [missing-attribute]
builtins.tf = tf  # Inject tf into builtins so Lambda layers can find it globally
from PIL import Image, ImageDraw
import io
import os
import cv2
import base64
from preprocess import medical_preprocessing_v2
from ultralytics import YOLO
from tensorflow.keras.applications.resnet_v2 import preprocess_input as res_prep # type: ignore
from tensorflow.keras.applications.efficientnet_v2 import preprocess_input as eff_prep # type: ignore
from tensorflow.keras.applications.densenet import preprocess_input as den_prep # type: ignore

from localization import find_tumor_box, generate_gradcam_localization, infer_plane_from_path, should_call_gemini, FACIAL_RISK_PLANES, clear_grad_model_cache
from api_schemas import (
    TumorClassLiteral,
    ReportRequest,
    TranslationRequest,
    ChatRequest,
    MeetingRequest,
    MedicationSafetyRequest,
    sanitize_csv_cell,
    parse_allowed_origins,
)
from dotenv import load_dotenv

load_dotenv()

# =====================================================================
# ROI HELPER FUNCTIONS (Location-Grounded Arbitration)
# =====================================================================
def adaptive_roi_crop(bbox: dict, img_shape: tuple) -> tuple:
    """Tính vùng cắt ROI với margin động dựa trên kích thước tương đối của khối u."""
    x, y, w, h = bbox['x'], bbox['y'], bbox['width'], bbox['height']
    img_h, img_w = img_shape[:2]
    tumor_area_ratio = (w * h) / (img_h * img_w + 1e-7)

    if tumor_area_ratio < 0.05:   # U nhỏ → mở rộng 40% để lấy context
        margin = 0.40
    elif tumor_area_ratio > 0.30: # U lớn → mở rộng ít, tránh nhiễu hộp sọ
        margin = 0.10
    else:
        margin = 0.25

    w_expand = int(w * margin)
    h_expand = int(h * margin)
    x1 = max(0, x - w_expand)
    y1 = max(0, y - h_expand)
    x2 = min(img_w, x + w + w_expand)
    y2 = min(img_h, y + h + h_expand)
    return x1, y1, x2, y2


def infer_anatomical_location(bbox: dict, img_shape: tuple) -> tuple:
    """Suy luận vị trí giải phẫu từ bbox để cung cấp prior y tế cho prompt."""
    img_h, img_w = img_shape[:2]
    x, y, w, h = bbox['x'], bbox['y'], bbox['width'], bbox['height']
    cx = (x + w / 2) / img_w
    cy = (y + h / 2) / img_h

    if 0.35 < cx < 0.65 and cy > 0.45:
        return "midline sellar/suprasellar region", "PITUITARY ADENOMA (midline sellar location)"
    elif cx < 0.15 or cx > 0.85 or cy < 0.10 or cy > 0.90:
        return "peripheral convexity/meninges region", "MENINGIOMA (extra-axial dural-based location)"
    else:
        return "deep white matter / intra-axial region", "GLIOMA (intra-axial parenchymal location)"


app = FastAPI(title="NeuroScan AI – Brain MRI Tumor Screening Support API")

# [SECURITY FIX BUG-INFRA-001]: Xác thực khóa nội bộ X-Internal-Api-Key cho các tác vụ quản trị mô hình AI
from fastapi.responses import JSONResponse
import hmac
INTERNAL_AI_API_KEY = os.getenv("INTERNAL_AI_API_KEY", "").strip()
# Chỉ để chạy thử trên máy cá nhân: phải bật rõ ràng, không bao giờ đặt trên môi trường thật.
ALLOW_INSECURE_AI = os.getenv("ALLOW_INSECURE_AI", "").strip().lower() == "true"
if not INTERNAL_AI_API_KEY and not ALLOW_INSECURE_AI:
    raise RuntimeError("Thiếu INTERNAL_AI_API_KEY: AI service từ chối khởi động để không chạy khi chưa có xác thực.")
PUBLIC_AI_PATHS = {"/", "/health", "/docs", "/openapi.json"}

@app.middleware("http")
async def verify_internal_ai_api_key(request: Request, call_next):
    if request.url.path not in PUBLIC_AI_PATHS and INTERNAL_AI_API_KEY:
        provided_key = request.headers.get("X-Internal-Api-Key", "")
        if not hmac.compare_digest(provided_key.encode(), INTERNAL_AI_API_KEY.encode()):
            return JSONResponse(
                status_code=403,
                content={"success": False, "message": "Forbidden: Invalid or missing X-Internal-Api-Key."}
            )
    return await call_next(request)

# Cấu hình Gemini API (SDK mới google.genai)
from gemini_rotator import GeminiProxy
gemini_client = GeminiProxy()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.1-flash-lite")

# OCR giấy tờ bệnh nhân tự chụp (POST /ocr_document) — xem document_ocr.py
from document_ocr import build_ocr_router
app.include_router(build_ocr_router(gemini_client, GEMINI_MODEL))

def call_gemini(system_prompt: str, user_prompt: str, temperature: float = 0.2) -> str:
    """Helper duy nhất để gọi Gemini API cho tất cả Agents (Gemini 3.1)."""
    models_to_try = [GEMINI_MODEL, "gemini-3.1-flash-lite", "gemini-3.5-flash", "gemini-2.5-flash-lite"]
    seen = set()
    last_err = None
    for m in models_to_try:
        if m in seen:
            continue
        seen.add(m)
        try:
            response = gemini_client.models.generate_content(
                model=m,
                contents=user_prompt,
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    temperature=temperature,
                    max_output_tokens=2048,
                    http_options=types.HttpOptions(timeout=25000),
                )
            )
            return response.text or ""
        except Exception as e:
            last_err = e
            if "404" in str(e) or "not found" in str(e).lower():
                continue
            raise e
    if last_err:
        raise last_err
    return ""

def apply_temperature_scaling(probs, T=1.3):
    """Áp dụng Temperature Scaling cho xác suất đầu ra để giảm lỗi quá tự tin (overconfidence)"""
    eps = 1e-7
    logits = np.log(probs + eps)
    scaled_logits = logits / T
    exp_logits = np.exp(scaled_logits - np.max(scaled_logits, axis=-1, keepdims=True))
    return exp_logits / np.sum(exp_logits, axis=-1, keepdims=True)

# Data models imported from api_schemas (bounded Pydantic Field lengths & TumorClassLiteral)

# Cho phép cấu hình qua AUDIT_DB_PATH hoặc lưu trữ bền vững trong thư mục data/ (Docker volume)
_base_data_dir = os.path.join(os.path.dirname(__file__), "data")
if os.path.exists(_base_data_dir) or os.getenv("DOCKER_CONTAINER"):
    os.makedirs(_base_data_dir, exist_ok=True)
    _default_db = os.path.join(_base_data_dir, "audit_logs.db")
else:
    _default_db = "audit_logs.db"

DB_FILE = os.getenv("AUDIT_DB_PATH", _default_db)
_db_dir = os.path.dirname(DB_FILE)
if _db_dir:
    os.makedirs(_db_dir, exist_ok=True)

_SQLITE_LOCK = threading.Lock()
_CSV_LOCK = threading.Lock()
_MAX_PREDICT_UPLOAD_BYTES = 50 * 1024 * 1024
_MAX_FEEDBACK_UPLOAD_BYTES = 20 * 1024 * 1024

def _save_upload_bounded(upload_file: UploadFile, dest_path: str, max_bytes: int) -> int:
    total = 0
    with open(dest_path, "wb") as buffer:
        while True:
            chunk = upload_file.file.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError("FILE_TOO_LARGE")
            buffer.write(chunk)
    return total

def init_db():
    with _SQLITE_LOCK:
        conn = sqlite3.connect(DB_FILE, timeout=15.0)
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA busy_timeout=5000;")
            conn.execute('''
                CREATE TABLE IF NOT EXISTS audit_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp TEXT,
                    doctor_id TEXT,
                    question TEXT,
                    ai_answer TEXT,
                    status TEXT
                )
            ''')
            conn.commit()
        finally:
            conn.close()

init_db()

def log_interaction(doctor_id, question, ai_answer, status="pending"):
    with _SQLITE_LOCK:
        conn = sqlite3.connect(DB_FILE, timeout=15.0)
        try:
            conn.execute(
                "INSERT INTO audit_logs (timestamp, doctor_id, question, ai_answer, status) VALUES (?, ?, ?, ?, ?)",
                (datetime.now().isoformat(), doctor_id, question, ai_answer, status)
            )
            conn.commit()
        finally:
            conn.close()

BLACKLIST_WORDS = ["uống thuốc gì", "bao giờ chết", "tự tử", "đơn thuốc", "kê đơn", "sống được bao lâu"]

def check_keyword_trap(text: str) -> bool:
    text_lower = text.lower()
    for word in BLACKLIST_WORDS:
        if word in text_lower:
            return True
    return False

def mask_patient_data(data_dict: dict) -> dict:
    masked_data = data_dict.copy()
    if "patient_id" in masked_data:
        hashed = hashlib.sha256(str(masked_data["patient_id"]).encode()).hexdigest()[:8]
        masked_data["patient_id"] = f"ANON_{hashed}"
    if "patient_name" in masked_data:
        masked_data["patient_name"] = "[MASKED_NAME]"
    return masked_data

def retrieve_medical_context(query: str) -> str:
    """
    Phân hệ Hỗ trợ Ra Quyết định Lâm sàng dựa trên Quy tắc (Rule-based CDSS Knowledge Engine).
    Truy xuất khuyến cáo điều trị từ Phác đồ Bộ Y Tế (QĐ 1514/QĐ-BYT) và tài liệu lâm sàng chuẩn hóa,
    đảm bảo tính tất định (deterministic), minh bạch và loại bỏ nguy cơ ảo giác (hallucination).
    """
    q = query.lower()
    
    # Nhóm: Glioma
    if any(w in q for w in ["glioma", "u thần kinh đệm", "thần kinh đệm", "gbm", "grade"]):
        return """[02_Gliomas_Guidelines.pdf] Glioma là khối u thần kinh đệm, phân loại theo WHO Grade I-IV.
        Grade IV (Glioblastoma - GBM) là dạng nguy hiểm nhất. Điều trị gồm phẫu thuật, xạ trị và hóa trị (Temozolomide).
        Theo Phác đồ QĐ 1514 Bài 19, chỉ định phẫu thuật khi khối u có thể tiếp cận được và bệnh nhân đủ thể trạng."""
    
    # Nhóm: Meningioma
    if any(w in q for w in ["meningioma", "u màng não", "màng não"]):
        return """[03_Meningiomas_Guidelines.pdf] Meningioma là u lành tính xuất phát từ màng não, chiếm ~35% u não nguyên phát.
        Triệu chứng tùy vị trí: nhức đầu, yếu liệt, rối loạn thị giác. Phần lớn mổ được triệt để.
        Theo Phác đồ QĐ 1514 Bài 20, u màng não Simpson Grade I-II có tỷ lệ tái phát thấp sau phẫu thuật."""
    
    # Nhóm: Pituitary / Tuyến yên
    if any(w in q for w in ["pituitary", "tuyến yên", "adenoma", "nội tiết", "hormone"]):
        return """[04_Pituitary_Tumors_Guidelines.pdf] U tuyến yên chiếm ~15% u não, thường lành tính.
        Có 2 loại: tiết hormone (Prolactinoma, GH-secreting...) và không tiết. Điều trị: thuốc (Cabergoline cho Prolactinoma), vi phẫu thuật qua nội soi mũi bướm.
        Theo Phác đồ QĐ 1514, kiểm tra nội tiết trước và sau mổ là bắt buộc."""
    
    # Nhóm: Phù não / Biến chứng nội sọ
    if any(w in q for w in ["phù não", "phù", "não úp", "tăng áp", "corticosteroid", "dexamethasone", "mannitol"]):
        return """[05_Brain_Edema_Management.pdf] Phù não do khối u gây tăng áp lực nội sọ. 
        Xử trí cấp: Dexamethasone 8-16mg/ngày (giảm phù), Mannitol 20% (giảm áp cấp cựu).
        Theo Phác đồ QĐ 1514 Bài 7: theo dõi GCS, đường huyết, điện giải trong quá trình dùng Corticosteroid."""
    
    # Nhóm: Quản lý đau
    if any(w in q for w in ["đau", "giảm đau", "morphine", "opioid", "đau ung thư", "paracetamol", "nsaid"]):
        return """[06_Cancer_Pain_Management.pdf] Quản lý đau ung thư theo thang bậc WHO:
        Bậc 1: Paracetamol/NSAIDs (NSAIDs cẩn thận với bệnh nhân dùng Corticosteroid).
        Bậc 2: Opioid yếu (Tramadol, Codeine). Bậc 3: Opioid mạnh (Morphine, Oxycodone).
        Theo Phác đồ QĐ 1514 Bài 15: đánh giá đau theo thang VAS (0-10) mỗi 4-6 giờ."""
    
    # Nhóm: Triệu chứng u não chung (nhức đầu, chóng mặt, buồn nôn...)
    if any(w in q for w in ["nhức đầu", "đau đầu", "chóng mặt", "mờ mắt", "thị giác", "bần nôn", "nôn", "co giật", "yếu liệt", "tê tay"]):
        return """[01_Primary_Brain_Tumors.pdf] Triệu chứng hay gặp của u não nguyên phát:
        - Nhức đầu (thường nặng vào sáng sớm, khi gắng sức): do tăng áp lực nội sọ.
        - Buồn nôn/nôn mửa: phản xạ do tăng áp lực.
        - Co giật: gặp ~25% bệnh nhân u não.
        - Suy giảm nhận thức, thay đổi tính cách: u thuỳ trán.
        Theo Phác đồ QĐ 1514 Bài 17: MRI não có cản quang là tiêu chuẩn vàng để chẩn đoán."""
    
    # Mặc định: kiến thức chung về u não
    return """[01_Primary_Brain_Tumors.pdf + Tài liệu tổng hợp] Các loại u não ngường gặp:
    Glioma (35%), Meningioma (35%), Pituitary adenoma (15%), và di căn não.
    Chẩn đoán dựa vào: MRI não, sinh thiết, xét nghiệm nội tiết (nếu nghi ngờ u tuyến yên).
    Điều trị phụ thuộc loại u: phẫu thuật, xạ trị, hóa trị, theo dõi."""

# Giới hạn CORS theo biến môi trường ALLOWED_ORIGINS (mặc định localhost nội bộ, không mở wildcard ngầm)
_ALLOWED_ORIGINS = parse_allowed_origins(os.getenv("ALLOWED_ORIGINS"))
app.add_middleware(
    CORSMiddleware,
    allow_origins=_ALLOWED_ORIGINS,
    allow_credentials="*" not in _ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Requested-With", "X-Internal-Api-Key"],
)

# 1. Nạp mô hình AI đã huấn luyện
RESNET_PATH = "models/best_resnet_model.keras"
EFFICIENTNET_PATH = "models/best_efficientnet_model.keras"
DENSENET_PATH = "models/best_densenet_model.keras"

# Bật chế độ nạp không an toàn cho các lớp Lambda (nếu Keras hỗ trợ)
try:
    tf.keras.config.enable_unsafe_deserialization()
except AttributeError:
    pass

# Định nghĩa mapping cho biến 'tf' mà lớp Lambda đang tìm kiếm
custom_objects = {
    'tf': tf 
}

# Tắt chế độ an toàn để nạp mô hình chứa mã tùy chỉnh (Lambda layers)
model = None
efficientnet_model = None
densenet_model = None

def _get_model_registry_path() -> str:
    env_path = os.getenv("MODEL_REGISTRY_PATH")
    if env_path and env_path.strip():
        return env_path.strip()
    if os.getenv("DOCKER_CONTAINER"):
        return os.path.join(os.path.dirname(__file__) or ".", "data", "model_registry.json")
    return os.path.join(os.path.dirname(__file__) or ".", "models", "model_registry.json")

MODEL_REGISTRY_PATH = _get_model_registry_path()
_LEGACY_MODEL_REGISTRY_PATH = os.path.join(os.path.dirname(__file__) or ".", "models", "model_registry.json")


def _resolve_startup_resnet_path() -> str:
    default_path = "models/resnet_risk_calibrated.keras"
    for reg_path in (MODEL_REGISTRY_PATH, _LEGACY_MODEL_REGISTRY_PATH):
        if os.path.isfile(reg_path):
            try:
                with open(reg_path, "r", encoding="utf-8") as rf:
                    reg = json.load(rf)
                candidate = str(reg.get("active_model") or "").strip()
                if candidate and candidate.endswith(".keras") and os.path.isfile(candidate):
                    return candidate
            except Exception as reg_err:
                print(f"[Startup] Không thể đọc {reg_path}, thử đường dẫn kế tiếp: {reg_err}")
    return default_path

try:
    startup_resnet_path = _resolve_startup_resnet_path()
    print(f"Đang nạp bộ 3 mô hình Ensemble (ResNet: {startup_resnet_path})...")
    model = tf.keras.models.load_model(startup_resnet_path, custom_objects=custom_objects, safe_mode=False, compile=False)
    efficientnet_model = tf.keras.models.load_model("models/best_efficientnet_model.keras", safe_mode=False, compile=False)
    densenet_model = tf.keras.models.load_model("models/best_densenet_model.keras", safe_mode=False, compile=False)
    print("Nạp bộ 3 mô hình thành công! API đã sẵn sàng.")
except Exception as e:
    print(f"Lỗi nạp mô hình: {e}")

print("Đang tải YOLOv8...")
YOLO_MODEL_PATH = "runs/detect/mri_tumor_det_v3/weights/best.pt"
try:
    yolo_model = YOLO(YOLO_MODEL_PATH)
except Exception as e:
    print(f"Không tìm thấy mô hình YOLO: {e}")
    yolo_model = None

CATEGORIES = ['glioma', 'meningioma', 'notumor', 'pituitary']
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
_MODEL_SWAP_LOCK = threading.RLock()

def _call_gemini_vlm_arbitration(
    file_path: str,
    cnn_class: str,
    confidence: float,
    uncertainty_score: float,
    yolo_class: str,
    yolo_box_details: Optional[dict],
) -> tuple:
    """Shared Tier-3 Location-Grounded Gemini VLM arbitration + Guard-1/Guard-2 safety checks."""
    cnn_is_tumor = (cnn_class != 'notumor')
    yolo_is_tumor = (yolo_class != 'notumor')

    sys_prompt = """You are a senior neuroradiologist serving as a clinical diagnostic arbitrator for a multi-model AI consensus system.
You will receive up to THREE images:
  - Image 1 (Overview): Full brain MRI with a RED bounding box marking the suspected tumor ROI detected by YOLOv8.
  - Image 2 (Adaptive Crop): A contextual crop of the ROI with adaptive margins.
  - Image 3 (2× Zoom): The same ROI zoomed in 2× to reveal micro-textures, border sharpness, and signal gradients.

  HOSPITAL DATASET CONTEXT: Real-world scans may have noise, varying contrast, slice-thickness artifacts, and subtle early-stage tumors.
  Do NOT dismiss a region as normal based on low conspicuity alone.

  CRITICAL CONSTRAINTS:
  1. Analyze ONLY the tissue INSIDE the RED bounding box / cropped region. Do NOT base your verdict on tissue outside the ROI.
  2. Be decisive. Calibrate confidence honestly: 0.85–0.99 for clear findings, <0.75 only for genuinely uninterpretable scans.
  3. If both models agree a tumor is present (neither said 'notumor'), you MUST choose ('glioma'|'meningioma'|'pituitary'). 'notumor' is FORBIDDEN.
  4. If ensemble detected a tumor but YOLO missed it, look carefully for subtle lesions before concluding 'notumor'.

  ANATOMICAL CRITERIA:
  - Glioma:     Intra-axial, irregular/infiltrative borders, vasogenic edema (T2/FLAIR hyperintensity).
  - Meningioma: Extra-axial, well-defined, dural-tail, compresses rather than invades.
  - Pituitary:  Midline sellar/suprasellar mass, optic chiasm compression, 'snowman sign'.
  - No Tumor:   Symmetric brain, normal CSF spaces, no mass effect, centered midline.

  OUTPUT — strict JSON only:
  {
    "reasoning": "Step-by-step clinical review of the ROI referencing specific anatomical features.",
    "anatomical_location_assessment": "Describe where in the brain the ROI is and what structures are adjacent.",
    "differential_diagnosis": "Alternative diagnosis considered and why it was ruled out.",
    "contradictory_evidence": "At least 2 features in the ROI that ARGUE AGAINST your primary verdict (self-criticism).",
    "confidence": 0.0-1.0 (float, your calibrated diagnostic certainty; typically 0.85-0.99 for clear cases, only below 0.75 if genuinely uninterpretable),
    "verdict": "glioma" | "meningioma" | "pituitary" | "notumor"
  }"""

    yolo_info = f"Class: {yolo_class}"
    if yolo_box_details:
        yolo_info += (
            f" (Confidence: {round(yolo_box_details['conf']*100, 2)}%), "
            f"ROI Box: [x:{yolo_box_details['x']}, y:{yolo_box_details['y']}, "
            f"w:{yolo_box_details['width']}, h:{yolo_box_details['height']}]"
        )
    else:
        yolo_info += " (No bounding box — possible false negative)"

    anatomical_hint = ""
    if yolo_box_details:
        img_cv_shape = cv2.imread(file_path)
        if img_cv_shape is not None:
            loc_desc, prior_hint = infer_anatomical_location(yolo_box_details, img_cv_shape.shape)
            anatomical_hint = (
                f"\n[ANATOMICAL PRIOR] The ROI centroid is in the {loc_desc}. "
                f"Elevated prior probability for: {prior_hint}. "
                f"Adjust differential accordingly, but do not override clear visual evidence."
            )

    rule_hints = []
    if cnn_is_tumor and yolo_is_tumor:
        rule_hints.append(
            "⚠ CRITICAL: Both models detect a tumor. You MUST choose ('glioma'|'meningioma'|'pituitary'). "
            "'notumor' is PROHIBITED."
        )
    elif cnn_is_tumor and not yolo_is_tumor:
        if not yolo_box_details:
            rule_hints.append(
                "⚠ CRITICAL: The CNN ensemble (3 independent models) detected a tumor but YOLOv8 produced no bounding box. "
                "There is NO bbox overlay — look carefully at midline structures, periventricular regions, and sellar area for subtle lesions. "
                "Do NOT conclude 'notumor' simply because the lesion is small or low-contrast. "
                "Returning 'notumor' is PROHIBITED — classify as ('glioma'|'meningioma'|'pituitary')."
            )
        else:
            rule_hints.append(
                "NOTE: CNN ensemble detected a tumor but YOLO missed it (high false-negative rate on small/low-contrast tumors). "
                "Inspect carefully before concluding 'notumor'."
            )
    elif not cnn_is_tumor and yolo_is_tumor:
        rule_hints.append(
            "NOTE: YOLO detected a tumor mass but CNN voted 'notumor'. "
            "Focus on the red-boxed region — localisation is key evidence."
        )
    rule_hint_str = "\n".join(rule_hints)

    usr_prompt = f"""[CLINICAL DIAGNOSTIC ARBITRATION — Location-Grounded Analysis]

MODEL VOTES:
  • CNN Ensemble   → {cnn_class} (Confidence: {round(confidence*100, 2)}%, Uncertainty: {round(uncertainty_score, 4)})
  • YOLOv8 Detector → {yolo_info}
{anatomical_hint}

VISUAL INPUTS:
  • Image 1 — Full scan with RED bounding box on the suspected ROI.
  • Image 2 — Adaptive-margin crop of the ROI.
  • Image 3 — 2× zoomed ROI (micro-texture and border sharpness).

⚠ FOCUS RULE: Restrict analysis EXCLUSIVELY to tissue INSIDE the RED bounding box / cropped region.

{rule_hint_str}

Produce your full chain-of-thought, then output a single valid JSON object."""

    predicted_class = cnn_class
    final_confidence = confidence
    consensus_message = ""
    try:
        img_pil = Image.open(file_path).convert("RGB")
        img_overview = img_pil.copy()
        img_crop_pil = None
        img_zoom_pil = None

        if yolo_box_details:
            draw = ImageDraw.Draw(img_overview)
            bx = yolo_box_details['x']
            by = yolo_box_details['y']
            bw_box = yolo_box_details['width']
            bh_box = yolo_box_details['height']
            draw.rectangle([bx, by, bx + bw_box, by + bh_box], outline="red", width=4)

            img_cv2 = cv2.imread(file_path)
            if img_cv2 is not None:
                x1, y1, x2, y2 = adaptive_roi_crop(yolo_box_details, img_cv2.shape)
                img_crop_pil = img_pil.crop((x1, y1, x2, y2))
                zoom_w = max(1, (x2 - x1) * 2)
                zoom_h = max(1, (y2 - y1) * 2)
                img_zoom_pil = img_crop_pil.resize((zoom_w, zoom_h), Image.Resampling.LANCZOS)

        contents: list = [usr_prompt, img_overview]
        if img_crop_pil:
            contents.append(img_crop_pil)
        if img_zoom_pil:
            contents.append(img_zoom_pil)

        response = gemini_client.models.generate_content(
            model=GEMINI_MODEL,
            contents=contents,  # type: ignore
            config=types.GenerateContentConfig(
                system_instruction=sys_prompt,
                temperature=0.2,
                response_mime_type="application/json",
                http_options=types.HttpOptions(timeout=25000),
            )
        )

        raw_text = response.text.strip() if response.text else ""
        try:
            if raw_text.startswith("```json"):
                raw_text = raw_text[7:-3].strip()
            elif raw_text.startswith("```"):
                raw_text = raw_text[3:-3].strip()

            gemini_json = json.loads(raw_text)
            verdict = str(gemini_json.get("verdict", "")).lower().strip()
            vlm_conf = float(gemini_json.get("confidence", 0))
            reasoning = gemini_json.get("reasoning", "")
            diff_dx = gemini_json.get("differential_diagnosis", "")
            contra_ev = gemini_json.get("contradictory_evidence", "")

            if verdict in CATEGORIES:
                if vlm_conf >= 0.85:
                    if verdict == 'notumor' and cnn_is_tumor and yolo_is_tumor:
                        consensus_message = (
                            "<strong style='color:#ffaa00'>Cảnh báo: Guard-1 Triggered</strong><br>"
                            "<strong style='color:#fff'>Lý do:</strong> Cả Ensemble và YOLO đều ngđi u, VLM chẩn đoán nhầm thành 'notumor'.<br>"
                            f"<strong style='color:#fff'>Hành động:</strong> Quây về Ensemble ({cnn_class.upper()}) để đảm bảo an toàn."
                        )
                    elif verdict == 'notumor' and cnn_is_tumor and not yolo_is_tumor and vlm_conf < 0.97:
                        consensus_message = (
                            f"<strong style='color:#ffaa00'>Cảnh báo: Guard-2 Triggered</strong><br>"
                            f"<strong style='color:#fff'>Lý do:</strong> CNN phát hiện u nhưng VLM muốn 'notumor' với chỉ {vlm_conf*100:.0f}% (cần ≥ 97% để bác bỏ kết quả CNN).<br>"
                            f"<strong style='color:#fff'>Hành động:</strong> Giữ kết quả Ensemble ({cnn_class.upper()}) tránh bỏ sót u."
                        )
                    else:
                        predicted_class = verdict
                        final_confidence = vlm_conf
                        consensus_message = (
                            f"<strong style='color:#fff'>Trọng tài VLM quyết định:</strong> {verdict.upper()}<br>"
                            f"<strong style='color:#fff'>Độ tin cậy:</strong> {vlm_conf*100:.1f}%<br>"
                            f"<strong style='color:#fff'>Lập luận:</strong> {reasoning}<br>"
                            f"<strong style='color:#fff'>Chẩn đoán phân biệt:</strong> {diff_dx}<br>"
                            f"<strong style='color:#aaa'>Bằng chứng phản bác:</strong> {contra_ev}"
                        )
                else:
                    consensus_message = (
                        f"<strong style='color:#ffaa00'>Cảnh báo: Ambiguous</strong><br>"
                        f"<strong style='color:#fff'>Lý do:</strong> VLM confidence ({vlm_conf*100:.1f}%) < ngưỡng 85%.<br>"
                        f"<strong style='color:#fff'>Lập luận VLM:</strong> {reasoning}<br>"
                        f"<strong style='color:#fff'>Hành động:</strong> Quây về Ensemble ({cnn_class.upper()}) & hội chẩn thủ công."
                    )
            else:
                consensus_message = (
                    f"<strong style='color:#ff5555'>Cảnh báo: VLM verdict không hợp lệ</strong><br>"
                    f"<strong style='color:#fff'>Hành động:</strong> Quây về Ensemble ({cnn_class.upper()})."
                )
        except Exception as e:
            print(f"[Consensus] Lỗi phân tích JSON Gemini: {e}. Raw: {raw_text}")
            consensus_message = (
                f"<strong style='color:#ff5555'>Cảnh báo: Lỗi xử lý kết quả phân xử</strong><br>"
                f"<strong style='color:#fff'>Hành động:</strong> Quây về Ensemble ({cnn_class.upper()})."
            )
    except Exception as e:
        print(f"[Consensus] Lỗi gọi Gemini API: {e}")
        consensus_message = (
            f"<strong style='color:#ff5555'>Cảnh báo: Lỗi kết nối API</strong><br>"
            f"<strong style='color:#fff'>Hành động:</strong> Quây về Ensemble ({cnn_class.upper()})."
        )

    return predicted_class, final_confidence, consensus_message


def _run_mri_inference(file_path: str, processed_img: np.ndarray, plane_hint_path: str = None) -> dict:
    # Snapshot bộ mô hình nhất quán dưới _MODEL_SWAP_LOCK để chống race condition khi hot-swap/rollback
    with _MODEL_SWAP_LOCK:
        active_model = model
        active_eff_model = efficientnet_model
        active_den_model = densenet_model
        active_yolo_model = yolo_model

    if active_model is None or active_eff_model is None or active_den_model is None:
        raise RuntimeError("Mô hình AI chưa sẵn sàng (Lỗi tải mô hình)")

    # 4. Dự đoán song song trên 3 mô hình với TTA (BayTTA) và chuẩn hóa riêng biệt
    img_array = np.expand_dims(processed_img, axis=0) 
    
    img_orig = img_array
    img_lr = np.flip(img_array, axis=2) # Lật ngang (Horizontal)
    
    # Dự đoán trên ảnh gốc
    pred_res_orig = active_model.predict(res_prep(img_orig.copy()), verbose=0)
    pred_eff_orig = apply_temperature_scaling(active_eff_model.predict(eff_prep(img_orig.copy()), verbose=0))
    pred_den_orig = apply_temperature_scaling(active_den_model.predict(den_prep(img_orig.copy()), verbose=0))
    
    # Dự đoán trên ảnh lật ngang
    pred_res_lr = active_model.predict(res_prep(img_lr.copy()), verbose=0)
    pred_eff_lr = apply_temperature_scaling(active_eff_model.predict(eff_prep(img_lr.copy()), verbose=0))
    pred_den_lr = apply_temperature_scaling(active_den_model.predict(den_prep(img_lr.copy()), verbose=0))
    
    # Tối ưu hóa trọng số: ResNet50 chiếm ưu thế lớn (0.80), các mô hình khác đóng vai trò bổ trợ (0.10)
    w_res, w_eff, w_den = 0.8, 0.1, 0.1
    pred_orig = (pred_res_orig * w_res) + (pred_eff_orig * w_eff) + (pred_den_orig * w_den)
    pred_lr = (pred_res_lr * w_res) + (pred_eff_lr * w_eff) + (pred_den_lr * w_den)
    
    all_preds = np.array([pred_orig, pred_lr]) # shape (2, 1, 4)
    
    # Tính Entropy cho từng góc nhìn (BayTTA)
    eps = 1e-7
    entropies = -np.sum(all_preds * np.log(all_preds + eps), axis=-1) # shape (2, 1)
    
    # Trọng số Bayesian (Softmax của nghịch đảo Entropy)
    weights = np.exp(-entropies) / np.sum(np.exp(-entropies), axis=0) # shape (2, 1)
    weights = np.expand_dims(weights, axis=-1) # shape (2, 1, 1)
    
    # BayTTA: Trung bình có trọng số
    final_pred = np.sum(all_preds * weights, axis=0) # shape (1, 4)
    predictions = final_pred # shape (1, 4)
    
    # Tính phương sai (variance) của các dự đoán để đo lường độ không chắc chắn (Uncertainty) dựa trên ảnh gốc
    preds_stack = np.vstack([pred_res_orig, pred_eff_orig, pred_den_orig])
    ensemble_variance = np.var(preds_stack, axis=0)
    uncertainty_score = float(np.max(ensemble_variance))
    
    # 5. Trích xuất kết quả sơ bộ từ Ensemble
    probs = predictions[0]
    class_idx = np.argmax(probs)
    confidence = float(probs[class_idx])
    cnn_class = CATEGORIES[class_idx]
    
    # 6. Dự đoán độc lập với YOLOv8 (Tầng 2)
    yolo_class = "notumor"
    yolo_box_details = None
    if active_yolo_model:
        try:
            results = active_yolo_model.predict(source=file_path, conf=0.35, verbose=False)
            if len(results) > 0:
                boxes = getattr(results[0], 'boxes', None)
                if boxes is not None and len(boxes) > 0:
                    best_box = boxes[0]
                    y_cls_idx = int(best_box.cls[0].item())
                    class_names = {0: 'glioma', 1: 'meningioma', 2: 'notumor', 3: 'pituitary'}
                    yolo_cls_raw = class_names.get(y_cls_idx, 'notumor')

                    # Trích xuất tọa độ bounding box
                    x_center, y_center, bw, bh = best_box.xywh[0].tolist()
                    h_img, w_img = results[0].orig_shape
                    xmin = int(x_center - bw / 2)
                    ymin = int(y_center - bh / 2)
                    yolo_box_details = {
                        "x": max(0, min(xmin, w_img - 1)),
                        "y": max(0, min(ymin, h_img - 1)),
                        "width": max(10, min(int(bw), w_img - xmin)),
                        "height": max(10, min(int(bh), h_img - ymin)),
                        "conf": float(best_box.conf[0].item())
                    }

                    if yolo_cls_raw != 'notumor':
                        yolo_class = yolo_cls_raw
                    else:
                        yolo_box_details = None  # Không có u thật → bỏ box
        except Exception as e:
            print(f"Lỗi khi chạy dự đoán YOLOv8: {e}")

    # 7. LOGIC ĐỒNG THUẬN TỐI ƯU (3 Tầng: CNN Ensemble → YOLO Cross-check → VLM Location-Grounded)
    # ──────────────────────────────────────────────────
    # Tầng 1: CNN Ensemble → Phân loại sơ bộ (ResNet + EfficientNet + DenseNet).
    # Tầng 2: YOLO → Kiểm tra chéo: có u không? nếu có thì ở đâu? (bounding box).
    # Tầng 3: Gemini VLM → Chỉ gọi khi có xung đột, khóa nhìn vào đúng ROI được YOLO định vị.
    # ──────────────────────────────────────────────────
    cnn_is_tumor = (cnn_class != 'notumor')
    yolo_is_tumor = (yolo_class != 'notumor')

    is_conflict = False

    # T/H 1: CNN báo NO TUMOR nhưng YOLO thấy u → Nguy cơ sót u: luôn gọi VLM
    if not cnn_is_tumor and yolo_is_tumor:
        is_conflict = True
    # T/H 2: CNN thấy u nhưng YOLO không thấy → chỉ gọi VLM khi CNN thiếu tự tin
    elif cnn_is_tumor and not yolo_is_tumor:
        if confidence < 0.80 or uncertainty_score > 0.15:
            is_conflict = True
        else:
            is_conflict = False  # CNN tự tin cao → tin CNN, không cần VLM
    # T/H 3: Cả hai cùng thấy u nhưng khác loại → chỉ gọi VLM khi CNN thiếu tự tin
    elif cnn_is_tumor and yolo_is_tumor and cnn_class != yolo_class:
        if confidence < 0.80 or uncertainty_score > 0.15:
            is_conflict = True
        else:
            is_conflict = False  # CNN tự tin cao → tin CNN

    # ── Detect acquisition plane — Privacy guard for VLM arbitration ──
    scan_plane = infer_plane_from_path(plane_hint_path) if plane_hint_path else "unknown"
    if scan_plane == "unknown":
        scan_plane = infer_plane_from_path(file_path)
    print(f"[Plane Detect] Uploaded file plane='{scan_plane}' hint='{plane_hint_path or ''}'")

    predicted_class = cnn_class
    final_confidence = confidence
    if not is_conflict:
        consensus_message = (f"Đồng thuận (Ensemble: {cnn_class.upper()} & YOLO: {yolo_class.upper()}). "
                             f"Kết quả: {cnn_class.upper()}.")
    else:
        consensus_message = (f"Phát hiện xung đột (Ensemble: {cnn_class.upper()} vs YOLO: {yolo_class.upper()}). "
                             f"Gọi Gemini phân xử...")

    if is_conflict:
        # ── Privacy Guard: skip VLM arbitration for facial-risk planes ─────────────
        # FACIAL_RISK_PLANES now includes PLANE_UNKNOWN (fail-safe):
        # When a user uploads from the frontend the filename carries no DICOM
        # sequence tokens → plane = unknown.  Treating unknown as safe would
        # silently bypass this guard for real hospital uploads.
        if scan_plane in FACIAL_RISK_PLANES:
            _plane_reason_map = {
                "sagittal": "Ảnh sagittal chứa profile mặt bên — nguy cơ nhận diện danh tính.",
                "coronal":  "Ảnh coronal chứa mặt trực diện — nguy cơ nhận diện danh tính.",
                "unknown":  "Không xác định được mặt phẳng từ tên file và tỷ lệ ảnh — mặc định coi là nguy cơ khuôn mặt (fail-safe).",
            }
            _plane_reason = _plane_reason_map.get(scan_plane, f"Plane '{scan_plane}' thuộc nhóm facial-risk.")
            print(
                f"[Consensus] ⚠ PRIVACY GUARD: plane='{scan_plane}' is facial-risk. "
                f"VLM arbitration skipped — falling back to CNN Ensemble result. "
                f"[audit: cnn={cnn_class}, yolo={yolo_class}, file={os.path.basename(file_path)}]"
            )
            predicted_class  = cnn_class
            final_confidence = confidence
            consensus_message = (
                f"<strong style='color:#ffaa00'>Thông báo: Privacy Guard (Plane = {scan_plane.upper()})</strong><br>"
                f"<strong style='color:#fff'>Lý do:</strong> {_plane_reason} "
                f"Gemini VLM bị bỏ qua theo chính sách bảo mật.<br>"
                f"<strong style='color:#fff'>Kết quả:</strong> Giữ kết quả Ensemble ({cnn_class.upper()})."
            )
        # ────────────────────────────────────────────────────────────────
        else:
            print(f"[Consensus] XUNG ĐỘT: Ensemble={cnn_class} vs YOLO={yolo_class}. Đang gọi Gemini VLM...")
            predicted_class, final_confidence, consensus_message = _call_gemini_vlm_arbitration(
                file_path=file_path,
                cnn_class=cnn_class,
                confidence=confidence,
                uncertainty_score=uncertainty_score,
                yolo_class=yolo_class,
                yolo_box_details=yolo_box_details,
            )

    # 8. Xử lý khoanh vùng khối u (Sử dụng Grad-CAM kết hợp lọc ROI hoặc YOLO box)
    b64_string = ""
    tumor_location = None
    try:
        if predicted_class != "notumor":
            final_class_idx = CATEGORIES.index(predicted_class)
            tumor_location, img_cv = generate_gradcam_localization(
                active_model, img_array, file_path, predicted_class, final_class_idx,
                confidence=final_confidence * 100,
                gemini_client=gemini_client,
                gemini_model=GEMINI_MODEL,
                plane_hint_path=plane_hint_path,
                yolo_box_details=yolo_box_details,
            )
        else:
            img_cv = cv2.imread(file_path)
            
        if img_cv is not None:
            _, buffer = cv2.imencode('.jpg', img_cv)
            b64_string = base64.b64encode(buffer).decode('utf-8')
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"Lỗi khi thực hiện định vị / Grad-CAM: {e}")
        
    result = {
        "class_name": predicted_class,
        "confidence": round(final_confidence * 100, 2),
        "annotated_image": f"data:image/jpeg;base64,{b64_string}" if b64_string else None,
        "tumor_location": tumor_location,
        "is_conflict": is_conflict,
        "consensus_message": consensus_message,
        "all_probabilities": {
            CATEGORIES[i]: round(float(predictions[0][i]) * 100, 2)
            for i in range(4)
        }
    }
    return result


from fastapi import Form as _TriageForm, HTTPException as _TriageHTTPException
from starlette.concurrency import run_in_threadpool as _run_in_threadpool
from typing import List as _TriageList, Optional as _TriageOptional
import json as _triage_json
import shutil as _triage_shutil
import tempfile as _triage_tempfile
from study_triage import (
    extract_zip_safely as _extract_zip_safely,
    sanitize_rel_path as _sanitize_triage_rel_path,
    triage_study_slices as _triage_study_slices,
)


def _arbitrate_triage_slice_with_gemini(it: dict) -> dict:
    """Adapter running bounded Tier-3 Gemini VLM arbitration on a study slice dict."""
    box = it.get("boundingBox")
    w_img = max(1, int(it.get("width") or 512))
    h_img = max(1, int(it.get("height") or 512))
    yolo_box_details = None
    if isinstance(box, dict) and box.get("w") and box.get("h"):
        yolo_box_details = {
            "x": max(0, int(float(box["x"]) * w_img)),
            "y": max(0, int(float(box["y"]) * h_img)),
            "width": max(10, int(float(box["w"]) * w_img)),
            "height": max(10, int(float(box["h"]) * h_img)),
            "conf": float(it.get("yoloConf") or 0.0),
        }

    pred_cls, final_conf, msg = _call_gemini_vlm_arbitration(
        file_path=it["absPath"],
        cnn_class=str(it.get("cnnClass") or it.get("predictedClass") or "notumor"),
        confidence=float(it.get("confidence") or 0.0) / 100.0,
        uncertainty_score=float(it.get("uncertaintyScore") or 0.0),
        yolo_class=str(it.get("yoloClass") or "notumor") if (it.get("yoloDetected") and float(it.get("yoloConf") or 0.0) >= 0.35) else "notumor",
        yolo_box_details=yolo_box_details,
    )
    return {
        "predictedClass": pred_cls,
        "confidence": round(final_conf * 100.0, 2),
        "consensusMessage": msg,
    }


@app.post("/triage-study")
async def triage_study(
    archive: _TriageOptional[UploadFile] = File(None),
    files: _TriageOptional[_TriageList[UploadFile]] = File(None),
    relative_paths: _TriageOptional[str] = _TriageForm(None),
    protocol_code: _TriageOptional[str] = _TriageForm(None),
    with_contrast: bool = _TriageForm(False),
    top_k: int = _TriageForm(10),
    candidate_limit: int = _TriageForm(120),
    gemini_conflict_limit: int = _TriageForm(5),
):
    """
    Phân tích AI chi tiết hàng loạt lát cắt MRI của một ca chụp (từ thư mục/ZIP):
      - Loại bỏ Localizer / Screen Save / lát rìa tối.
      - Chạy Ensemble 3 mô hình CNN (ResNet50V2 + EfficientNetB0 + DenseNet121) + BayTTA + YOLOv8 trên toàn bộ lát hợp lệ.
      - Giới hạn gọi Gemini VLM tối đa `gemini_conflict_limit` lát xung đột (mặt phẳng axial) để tránh quá tải API.
      - Thống kê loại khối u chiếm đa số trên toàn thư mục và đánh dấu preselected=True cho top_k lát tốt nhất.
    """
    if archive is None and not files:
        raise _TriageHTTPException(
            status_code=400,
            detail="Vui lòng gửi archive (.zip) hoặc danh sách files ảnh cần sàng lọc.",
        )

    parsed_meta = []
    if relative_paths:
        try:
            raw_meta = _triage_json.loads(relative_paths)
            if isinstance(raw_meta, list):
                parsed_meta = raw_meta
        except Exception:
            raise _TriageHTTPException(
                status_code=400,
                detail="relative_paths không đúng định dạng JSON.",
            )

    triage_tmp_dir = _triage_tempfile.mkdtemp(prefix="neuroscan_triage_")
    try:
        slice_entries = []

        _MAX_TRIAGE_TOTAL_BYTES = 650 * 1024 * 1024  # 650 MB cap chống DoS cạn ổ đĩa
        uploaded_total_bytes = 0

        if archive is not None:
            zip_ext = os.path.splitext(archive.filename or "study.zip")[1].lower()
            if zip_ext != ".zip":
                raise _TriageHTTPException(status_code=400, detail="Chỉ hỗ trợ tệp nén .zip để sàng lọc.")

            zip_path = os.path.join(triage_tmp_dir, "study_upload.zip")
            with open(zip_path, "wb") as zout:
                while True:
                    chunk = await archive.read(1024 * 1024)
                    if not chunk:
                        break
                    uploaded_total_bytes += len(chunk)
                    if uploaded_total_bytes > _MAX_TRIAGE_TOTAL_BYTES:
                        raise _TriageHTTPException(status_code=413, detail="Tổng dung lượng tệp tải lên vượt quá 650MB.")
                    zout.write(chunk)

            extract_root = os.path.join(triage_tmp_dir, "extracted")
            extracted = await _run_in_threadpool(_extract_zip_safely, zip_path, extract_root)

            # Optional sliceKey lookup keyed by sanitized relativePath
            key_by_rel = {}
            for item in parsed_meta:
                if isinstance(item, dict) and item.get("relativePath") and item.get("sliceKey"):
                    key_by_rel[_sanitize_triage_rel_path(item["relativePath"])] = str(item["sliceKey"])

            for idx, (abs_p, rel_p) in enumerate(extracted):
                clean_rel = _sanitize_triage_rel_path(rel_p)
                slice_entries.append({
                    "absPath": abs_p,
                    "relativePath": clean_rel,
                    "sliceKey": key_by_rel.get(clean_rel, f"zip-{idx}"),
                })

        if files:
            files_root = os.path.join(triage_tmp_dir, "batch_files")
            os.makedirs(files_root, exist_ok=True)
            for idx, uf in enumerate(files):
                meta_item = parsed_meta[idx] if idx < len(parsed_meta) else None
                if isinstance(meta_item, dict):
                    raw_rel = meta_item.get("relativePath") or uf.filename or f"slice_{idx}.jpg"
                    s_key = str(meta_item.get("sliceKey") or f"file-{idx}")
                elif isinstance(meta_item, str):
                    raw_rel = meta_item or uf.filename or f"slice_{idx}.jpg"
                    s_key = f"file-{idx}"
                else:
                    raw_rel = uf.filename or f"slice_{idx}.jpg"
                    s_key = f"file-{idx}"

                clean_rel = _sanitize_triage_rel_path(raw_rel) or f"slice_{idx}.jpg"
                out_abs = os.path.abspath(os.path.join(files_root, *clean_rel.split("/")))
                files_root_abs = os.path.abspath(files_root)
                if not (out_abs == files_root_abs or out_abs.startswith(files_root_abs + os.sep)):
                    continue
                os.makedirs(os.path.dirname(out_abs), exist_ok=True)
                with open(out_abs, "wb") as fout:
                    while True:
                        chunk = await uf.read(512 * 1024)
                        if not chunk:
                            break
                        uploaded_total_bytes += len(chunk)
                        if uploaded_total_bytes > _MAX_TRIAGE_TOTAL_BYTES:
                            raise _TriageHTTPException(status_code=413, detail="Tổng dung lượng tệp tải lên vượt quá 650MB.")
                        fout.write(chunk)
                slice_entries.append({
                    "absPath": out_abs,
                    "relativePath": clean_rel,
                    "sliceKey": s_key,
                })

        if not slice_entries:
            raise _TriageHTTPException(
                status_code=400,
                detail="Không tìm thấy lát cắt ảnh hợp lệ (.jpg, .png, .bmp, .webp) trong dữ liệu gửi lên.",
            )

        with _MODEL_SWAP_LOCK:
            active_resnet = model
            active_eff = efficientnet_model
            active_den = densenet_model
            active_yolo = yolo_model

        report = await _run_in_threadpool(
            _triage_study_slices,
            slice_entries,
            resnet_model=active_resnet,
            yolo_model=active_yolo,
            categories=CATEGORIES,
            preprocess_fn=medical_preprocessing_v2,
            resnet_input_fn=res_prep,
            efficientnet_model=active_eff,
            efficientnet_input_fn=eff_prep,
            densenet_model=active_den,
            densenet_input_fn=den_prep,
            temp_scale_fn=apply_temperature_scaling,
            gemini_arbitrate_fn=_arbitrate_triage_slice_with_gemini,
            gemini_conflict_limit=gemini_conflict_limit,
            protocol_code=protocol_code,
            with_contrast=with_contrast,
            top_k=top_k,
            candidate_limit=candidate_limit,
        )
        return report
    except _TriageHTTPException:
        raise
    except ValueError as ve:
        raise _TriageHTTPException(status_code=400, detail=str(ve))
    except Exception as exc:
        print(f"[Triage Study Error] {exc}")
        raise _TriageHTTPException(status_code=500, detail=f"Lỗi sàng lọc chuỗi ảnh: {exc}")
    finally:
        _triage_shutil.rmtree(triage_tmp_dir, ignore_errors=True)


@app.get("/health")
def health_check():
    ready = model is not None and efficientnet_model is not None and densenet_model is not None
    payload = {
        "status": "ok" if ready else "degraded",
        "models_loaded": ready,
        "yolo_loaded": yolo_model is not None,
    }
    if not ready:
        return JSONResponse(status_code=503, content=payload)
    return payload


@app.post("/predict")
def predict(
    file: UploadFile = File(...),
    series_hint: _TriageOptional[str] = _TriageForm(None),
):
    if model is None or efficientnet_model is None or densenet_model is None:
        raise HTTPException(status_code=503, detail="Hệ thống AI chưa sẵn sàng (Lỗi tải mô hình)")

    # 1. Kiểm tra định dạng tệp an toàn (Whitelist Extensions)
    raw_name = os.path.basename(file.filename or "scan.jpg")
    ext = Path(raw_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=400, detail=f"Định dạng tệp '{ext}' không được hỗ trợ. Chỉ chấp nhận: {sorted(list(ALLOWED_EXTENSIONS))}")

    # 2. Sinh tên tệp an toàn bằng UUID chống Path Traversal và đè file
    upload_dir = "uploads"
    if not os.path.exists(upload_dir):
        os.makedirs(upload_dir, exist_ok=True)
    
    safe_filename = f"scan_{uuid.uuid4().hex}{ext}"
    file_path = os.path.join(upload_dir, safe_filename)

    try:
        try:
            _save_upload_bounded(file, file_path, _MAX_PREDICT_UPLOAD_BYTES)
        except ValueError:
            raise HTTPException(status_code=413, detail="Kích thước tệp vượt quá 50MB")

        # 3. Tiền xử lý bằng Pipeline OpenCV v2 của Huy
        processed_img = medical_preprocessing_v2(file_path)
        if processed_img is None:
            raise HTTPException(status_code=422, detail="Không thể xử lý ảnh")

        # 4. Thực thi suy luận đa mô hình Ensemble & YOLO & VLM
        return _run_mri_inference(file_path, processed_img, plane_hint_path=series_hint)
    finally:
        # Luôn đảm bảo tệp ảnh tạm được xóa an toàn khỏi ổ đĩa
        if os.path.exists(file_path):
            try:
                os.remove(file_path)
            except Exception as clean_err:
                print(f"[Cleanup] Không thể xóa file tạm {file_path}: {clean_err}")


@app.post("/feedback")
def save_doctor_feedback(
    file: UploadFile = File(...),
    correct_class: TumorClassLiteral = Form(...),
    x: int = Form(..., ge=0),
    y: int = Form(..., ge=0),
    w: int = Form(..., ge=0),
    h: int = Form(..., ge=0)
):
    # 1. Tạo thư mục chứa ca khó (hard_examples)
    hard_dir = "hard_examples"
    if not os.path.exists(hard_dir):
        os.makedirs(hard_dir, exist_ok=True)
        
    # 2. Khử độc tên file & kiểm tra đuôi/giới hạn dung lượng chống DoS/Path Traversal
    safe_feedback_name = os.path.basename(file.filename or "feedback_scan.jpg")
    fb_ext = Path(safe_feedback_name).suffix.lower()
    if fb_ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=400, detail=f"Định dạng tệp '{fb_ext}' không được hỗ trợ.")
    file_path = os.path.join(hard_dir, f"{uuid.uuid4().hex[:8]}_{safe_feedback_name}")
    try:
        _save_upload_bounded(file, file_path, _MAX_FEEDBACK_UPLOAD_BYTES)
    except ValueError:
        if os.path.exists(file_path):
            os.remove(file_path)
        raise HTTPException(status_code=413, detail="Kích thước tệp phản hồi vượt quá 20MB")
        
    # 3. Lưu thông tin phản hồi vào CSV (7 cột đồng nhất với fine_tune_active_learning.py, có lock chống race & chống CSV formula injection)
    csv_file = os.path.join(hard_dir, "feedback_log.csv")
    with _CSV_LOCK:
        file_exists = os.path.isfile(csv_file)
        with open(csv_file, mode="a", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            if not file_exists:
                writer.writerow(["filename", "correct_class", "x", "y", "w", "h", "timestamp"])
            writer.writerow([
                sanitize_csv_cell(os.path.basename(file_path)),
                sanitize_csv_cell(correct_class),
                x, y, w, h,
                datetime.now().isoformat(),
            ])
        
    return {"message": "Đã ghi nhận phản hồi để AI học lại", "file": safe_feedback_name}


@app.post("/approve")
def save_doctor_approval(
    filename: str = Form(..., min_length=1, max_length=255),
    predicted_class: TumorClassLiteral = Form(...),
    confidence: float = Form(..., ge=0.0, le=100.0)
):
    """Bác sĩ xác nhận kết quả AI là đúng (không cần sửa)."""
    hard_dir = "hard_examples"
    os.makedirs(hard_dir, exist_ok=True)

    safe_filename = os.path.basename(filename)
    csv_file = os.path.join(hard_dir, "approval_log.csv")
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    with _CSV_LOCK:
        file_exists = os.path.isfile(csv_file)
        with open(csv_file, mode="a", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            if not file_exists:
                writer.writerow(["filename", "predicted_class", "confidence", "timestamp"])
            writer.writerow([
                sanitize_csv_cell(safe_filename),
                sanitize_csv_cell(predicted_class),
                round(confidence, 4),
                timestamp,
            ])

    return {"message": "Đã ghi nhận xác nhận đúng từ bác sĩ", "file": safe_filename}


@app.get("/training-stats")
async def get_training_stats():
    """Trả về thống kê số ca đúng/sai từ phản hồi bác sĩ."""
    hard_dir = "hard_examples"
    approval_csv = os.path.join(hard_dir, "approval_log.csv")
    feedback_csv = os.path.join(hard_dir, "feedback_log.csv")

    # Count approved correct cases
    approved_count = 0
    approved_by_class = {}
    if os.path.isfile(approval_csv):
        with open(approval_csv, "r", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            for row in reader:
                approved_count += 1
                cls = row.get("predicted_class", "unknown")
                approved_by_class[cls] = approved_by_class.get(cls, 0) + 1

    # Count corrected (wrong) cases
    corrected_count = 0
    corrected_by_class = {}
    if os.path.isfile(feedback_csv):
        with open(feedback_csv, "r", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            for row in reader:
                corrected_count += 1
                cls = row.get("correct_class", "unknown")
                corrected_by_class[cls] = corrected_by_class.get(cls, 0) + 1

    total = approved_count + corrected_count
    accuracy = round((approved_count / total * 100), 1) if total > 0 else 0.0

    return {
        "total": total,
        "approved": approved_count,
        "corrected": corrected_count,
        "accuracy": accuracy,
        "approved_by_class": approved_by_class,
        "corrected_by_class": corrected_by_class,
    }


# =====================================================================
# MLOps ACTIVE LEARNING RETRAINING & HOT-RELOAD PIPELINE
# =====================================================================
def load_model_registry() -> Dict[str, Any]:
    """Đọc cấu hình Model Registry bền vững từ đĩa (ưu tiên MODEL_REGISTRY_PATH trong Docker volume, fallback models/model_registry.json)."""
    default_reg: Dict[str, Any] = {
        "active_model": "models/resnet_risk_calibrated.keras",
        "baseline_model": "models/resnet_risk_calibrated.keras",
        "last_updated_at": None,
        "last_deployed_at": None,
        "versions": [],
    }
    for candidate_reg in (MODEL_REGISTRY_PATH, _LEGACY_MODEL_REGISTRY_PATH):
        if os.path.exists(candidate_reg):
            try:
                with open(candidate_reg, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                    if isinstance(loaded, dict):
                        default_reg.update(loaded)
                        return default_reg
            except Exception:
                pass
    return default_reg


def save_model_registry(registry: Dict[str, Any]) -> Dict[str, Any]:
    """Lưu trạng thái Model Registry xuống đĩa để không mất phiên bản khi khởi động lại server."""
    os.makedirs(os.path.dirname(MODEL_REGISTRY_PATH) or ".", exist_ok=True)
    registry["last_updated_at"] = datetime.now().isoformat()
    with open(MODEL_REGISTRY_PATH, "w", encoding="utf-8") as f:
        json.dump(registry, f, indent=2, ensure_ascii=False)
    return registry


_initial_registry = load_model_registry()
retrain_process = None
retrain_state: Dict[str, Any] = {
    "status": "idle",  # "idle" | "running" | "completed" | "failed"
    "started_at": None,
    "finished_at": None,
    "current_active_model": _initial_registry.get("active_model", "models/resnet_risk_calibrated.keras"),
    "baseline_model": _initial_registry.get("baseline_model", "models/resnet_risk_calibrated.keras"),
    "result": None,
    "error": None
}


@app.post("/retrain/start")
def start_active_learning():
    """Kích hoạt tiến trình Active Learning ngầm thông qua subprocess (kế thừa mô hình đang active)."""
    global retrain_process, retrain_state

    # 1. Kiểm tra nếu job đang chạy
    if retrain_process is not None and retrain_process.poll() is None:
        return {
            "success": False,
            "message": "Tiến trình huấn luyện lại đang chạy. Vui lòng đợi hoàn tất.",
            "status": "running"
        }

    # 2. Kiểm tra file feedback CSV
    csv_file = os.path.join("hard_examples", "feedback_log.csv")
    if not os.path.exists(csv_file):
        return {
            "success": False,
            "message": "Không tìm thấy file feedback_log.csv trên máy chủ.",
            "status": "no_data"
        }

    with open(csv_file, "r", encoding="utf-8") as f:
        lines = [l for l in f.readlines() if l.strip()]

    if len(lines) <= 1:
        return {
            "success": False,
            "message": "Chưa có mẫu phản hồi nào trong sổ tay học tập để huấn luyện.",
            "status": "no_data"
        }

    # 3. Dọn dẹp kết quả cũ trước khi bắt đầu
    res_file = os.path.join("hard_examples", "retrain_result.json")
    if os.path.exists(res_file):
        try:
            os.remove(res_file)
        except Exception:
            pass

    log_file_path = os.path.join("hard_examples", "retrain_job.log")

    # 4. Xác định python executable trong venv và mô hình gốc đang active (BUG-MLOPS-003)
    venv_py = os.path.join(os.path.dirname(__file__), ".venv", "Scripts", "python.exe")
    py_exec = venv_py if os.path.exists(venv_py) else sys.executable
    script_path = os.path.join(os.path.dirname(__file__), "fine_tune_active_learning.py")

    registry = load_model_registry()
    base_model_to_use = retrain_state.get("current_active_model") or registry.get("active_model") or "models/resnet_risk_calibrated.keras"
    if not os.path.exists(base_model_to_use):
        base_model_to_use = "models/resnet_risk_calibrated.keras"

    retrain_state["status"] = "running"
    retrain_state["started_at"] = datetime.now().isoformat()
    retrain_state["finished_at"] = None
    retrain_state["result"] = None
    retrain_state["error"] = None

    # Khởi chạy subprocess độc lập và đóng handle log_file ở tiến trình cha ngay sau Popen
    with open(log_file_path, "w", encoding="utf-8") as log_file:
        retrain_process = subprocess.Popen(
            [py_exec, script_path, "--base_model", base_model_to_use, "--epochs", "10", "--batch_size", "4"],
            stdout=log_file,
            stderr=subprocess.STDOUT,
            cwd=os.path.dirname(__file__) or "."
        )

    return {
        "success": True,
        "message": f"Đã kích hoạt tiến trình Active Learning từ mô hình ({os.path.basename(base_model_to_use)}, PID: {retrain_process.pid})",
        "status": "running",
        "base_model": base_model_to_use,
        "started_at": retrain_state["started_at"]
    }


@app.get("/retrain/status")
async def get_retrain_status():
    """Truy vấn trạng thái, tiến độ, bảng so sánh Bản cũ vs Bản mới và lịch sử phiên bản."""
    global retrain_process, retrain_state

    # Cập nhật trạng thái từ tiến trình con
    if retrain_process is not None:
        exit_code = retrain_process.poll()
        if exit_code is None:
            retrain_state["status"] = "running"
        elif exit_code == 0:
            retrain_state["status"] = "completed"
            if not retrain_state.get("finished_at"):
                retrain_state["finished_at"] = datetime.now().isoformat()
        else:
            retrain_state["status"] = "failed"
            if not retrain_state.get("finished_at"):
                retrain_state["finished_at"] = datetime.now().isoformat()
            retrain_state["error"] = f"Tiến trình kết thúc với mã lỗi: {exit_code}"

    # Đọc kết quả từ file JSON nếu đã xong
    res_file = os.path.join("hard_examples", "retrain_result.json")
    if os.path.exists(res_file):
        try:
            with open(res_file, "r", encoding="utf-8") as f:
                retrain_state["result"] = json.load(f)
        except Exception as e:
            retrain_state["error"] = str(e)

    # Đọc 25 dòng nhật ký gần nhất
    recent_logs = []
    log_file_path = os.path.join("hard_examples", "retrain_job.log")
    if os.path.exists(log_file_path):
        try:
            with open(log_file_path, "r", encoding="utf-8", errors="ignore") as f:
                recent_logs = [line.strip() for line in f.readlines()[-25:] if line.strip()]
        except Exception:
            pass

    registry = load_model_registry()
    return {
        "status": retrain_state["status"],
        "started_at": retrain_state["started_at"],
        "finished_at": retrain_state["finished_at"],
        "current_active_model": retrain_state["current_active_model"],
        "baseline_model": retrain_state["baseline_model"],
        "result": retrain_state["result"],
        "registry": registry,
        "error": retrain_state["error"],
        "logs": recent_logs
    }


@app.get("/retrain/history")
async def get_retrain_history():
    """Trả về danh sách các phiên bản mô hình AI, các bản backup checkpoint và bảng so sánh lịch sử (BUG-MLOPS-005)."""
    registry = load_model_registry()
    checkpoints_dir = os.path.join(os.path.dirname(__file__) or ".", "models", "checkpoints")
    versions_dir = os.path.join(os.path.dirname(__file__) or ".", "models", "versions")

    checkpoints = []
    if os.path.isdir(checkpoints_dir):
        for fname in sorted(os.listdir(checkpoints_dir), reverse=True):
            if fname.endswith(".keras"):
                fpath = os.path.join("models", "checkpoints", fname).replace("\\", "/")
                full_p = os.path.join(checkpoints_dir, fname)
                checkpoints.append({
                    "filename": fname,
                    "path": fpath,
                    "size_mb": round(os.path.getsize(full_p) / (1024 * 1024), 2),
                    "created_at": datetime.fromtimestamp(os.path.getmtime(full_p)).isoformat()
                })

    version_files = []
    if os.path.isdir(versions_dir):
        for fname in sorted(os.listdir(versions_dir), reverse=True):
            if fname.endswith(".keras"):
                fpath = os.path.join("models", "versions", fname).replace("\\", "/")
                full_p = os.path.join(versions_dir, fname)
                version_files.append({
                    "filename": fname,
                    "path": fpath,
                    "size_mb": round(os.path.getsize(full_p) / (1024 * 1024), 2),
                    "created_at": datetime.fromtimestamp(os.path.getmtime(full_p)).isoformat()
                })

    return {
        "success": True,
        "active_model": retrain_state.get("current_active_model") or registry.get("active_model"),
        "baseline_model": retrain_state.get("baseline_model") or registry.get("baseline_model"),
        "last_deployed_at": registry.get("last_deployed_at"),
        "versions": registry.get("versions", []),
        "checkpoints": checkpoints,
        "version_files": version_files,
    }


@app.post("/retrain/deploy")
def deploy_retrained_model(payload: Optional[Dict[str, Any]] = Body(default=None)):
    """Hot-Reload: Nạp trực tiếp mô hình ứng viên mới vào RAM + lưu Model Registry bền vững (Zero Downtime).
    Chạy đồng bộ trong threadpool + khóa RLock và cưỡng chế Clinical Quality Gate ngay tại AI Service."""
    global model, retrain_state, custom_objects

    body = payload if isinstance(payload, dict) else {}
    force_deploy = bool(body.get("force_deploy") or body.get("forceDeploy"))

    # Cưỡng chế Clinical Quality Gate ngay phía AI service (đọc đúng đường dẫn hard_examples/retrain_result.json)
    gate_result = retrain_state.get("result")
    if not gate_result:
        for res_path in ("hard_examples/retrain_result.json", "models/retrain_result.json"):
            if os.path.exists(res_path):
                try:
                    with open(res_path, "r", encoding="utf-8") as rf:
                        gate_result = json.load(rf)
                    break
                except Exception:
                    gate_result = None
    if isinstance(gate_result, dict) and gate_result.get("gate_passed") is False and not force_deploy:
        raise HTTPException(
            status_code=400,
            detail="Cổng kiểm định lâm sàng (Clinical Quality Gate) chưa đạt. Truyền force_deploy=true nếu cần ghi đè có chủ đích."
        )

    target_path = None
    if gate_result and gate_result.get("candidate_model_path"):
        cand = gate_result["candidate_model_path"]
        if os.path.exists(cand):
            target_path = cand

    if not target_path:
        cand_default = "models/candidate_model.keras"
        if os.path.exists(cand_default):
            target_path = cand_default

    if not target_path or not os.path.exists(target_path):
        raise HTTPException(status_code=404, detail="Không tìm thấy tệp mô hình ứng viên để triển khai.")

    with _MODEL_SWAP_LOCK:
        previous_active = retrain_state.get("current_active_model", "models/resnet_risk_calibrated.keras")
        try:
            new_m = tf.keras.models.load_model(target_path, custom_objects=custom_objects, safe_mode=False, compile=False)
            model = new_m
            clear_grad_model_cache()
            retrain_state["current_active_model"] = target_path

            registry = load_model_registry()
            registry["previous_active_model"] = previous_active
            registry["active_model"] = target_path
            registry["last_deployed_at"] = datetime.now().isoformat()
            for v in registry.get("versions", []):
                if v.get("candidate_model_path") == target_path:
                    v["status"] = "active"
                    v["deployed_at"] = registry["last_deployed_at"]
                elif v.get("status") == "active":
                    v["status"] = "archived"
            save_model_registry(registry)

            return {
                "success": True,
                "message": f"Hot-Reload thành công! Mô hình mới ({os.path.basename(target_path)}) đã được nạp vào RAM và lưu vào Model Registry.",
                "previous_model": previous_active,
                "active_model": target_path,
                "result": gate_result,
            }
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Lỗi nạp mô hình mới: {str(e)}")


@app.post("/retrain/rollback")
def rollback_model(payload: Optional[Dict[str, Any]] = Body(default=None)):
    """Hoàn tác (Rollback): Khôi phục về bản sao lưu checkpoint liền trước hoặc phiên bản bất kỳ trong lịch sử."""
    global model, retrain_state, custom_objects

    body: Dict[str, Any] = payload if isinstance(payload, dict) else {}

    registry = load_model_registry()
    requested_target = body.get("target_model_path") or body.get("version")

    rollback_target = None
    if requested_target:
        # Cho phép chọn theo version_id hoặc đường dẫn trong thư mục models/
        for v in registry.get("versions", []):
            if v.get("version_id") == requested_target or v.get("candidate_model_path") == requested_target:
                rollback_target = v.get("checkpoint_backup_path") if body.get("use_checkpoint") else v.get("candidate_model_path")
                break
        if not rollback_target:
            normalized = os.path.normpath(str(requested_target)).replace("\\", "/")
            if normalized.startswith("models/") and ".." not in normalized and os.path.exists(normalized):
                rollback_target = normalized

    if not rollback_target:
        # Ưu tiên bản sao lưu checkpoint gần nhất của lần retrain vừa rồi, sau đó đến previous_active_model, rồi baseline_model
        if retrain_state.get("result") and retrain_state["result"].get("checkpoint_backup_path"):
            ckpt = retrain_state["result"]["checkpoint_backup_path"]
            if os.path.exists(ckpt):
                rollback_target = ckpt
        if not rollback_target and registry.get("previous_active_model") and os.path.exists(registry["previous_active_model"]):
            rollback_target = registry["previous_active_model"]
        if not rollback_target:
            rollback_target = retrain_state.get("baseline_model", "models/resnet_risk_calibrated.keras")

    if not os.path.exists(rollback_target):
        raise HTTPException(status_code=404, detail=f"Không tìm thấy tệp mô hình sao lưu tại: {rollback_target}")

    with _MODEL_SWAP_LOCK:
        previous_active = retrain_state.get("current_active_model")
        try:
            baseline_m = tf.keras.models.load_model(rollback_target, custom_objects=custom_objects, safe_mode=False, compile=False)
            model = baseline_m
            clear_grad_model_cache()
            retrain_state["current_active_model"] = rollback_target

            registry["previous_active_model"] = previous_active
            registry["active_model"] = rollback_target
            registry["last_rolled_back_at"] = datetime.now().isoformat()
            save_model_registry(registry)

            return {
                "success": True,
                "message": f"Hoàn tác (Rollback) thành công! Đã nạp lại mô hình ({os.path.basename(rollback_target)}) vào RAM.",
                "rolled_back_from": previous_active,
                "active_model": rollback_target
            }
        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Lỗi hoàn tác mô hình: {str(e)}")


# =====================================================================
# AGENT 1: Bác sĩ AI (Luồng Chẩn đoán Chuyên sâu)
# =====================================================================
@app.post("/generate_clinical_report")
def generate_clinical_report(request: ReportRequest):
    try:
        system_prompt = """<system_role>Bạn là Bác sĩ Chẩn đoán Hình ảnh. KHÔNG dùng từ ngữ đời thường. KHÔNG an ủi bệnh nhân.</system_role>
<safety_guardrails>
1. KHÔNG ẢO GIÁC: Chỉ sử dụng thông số trong khối <input_data>.
2. TỪ CHỐI TIÊN LƯỢNG: TUYỆT ĐỐI KHÔNG dự đoán thời gian sống hay tỷ lệ tử vong.
3. KHÔNG KÊ ĐƠN: TUYỆT ĐỐI KHÔNG gợi ý tên thuốc, liều lượng.
</safety_guardrails>"""
        
        # Bảo mật HIPAA: Data Masking trước khi gửi lên Gemini
        safe_resnet_data = mask_patient_data(request.resnet_data)
        user_prompt = f"<input_data> {safe_resnet_data} </input_data>\nHãy viết Báo cáo chẩn đoán hình ảnh chuẩn format y tế bằng tiếng Việt."
        
        draft = call_gemini(system_prompt, user_prompt, temperature=0.1)
        return {"draft_report": draft}
    except Exception as e:
        import traceback; traceback.print_exc()
        print(f"Agent 1 error: {e}")
        resnet_data = request.resnet_data
        predicted_class = resnet_data.get("class_name", "Không rõ")
        confidence = resnet_data.get("confidence", 0)
        fallback = (
            f"⚠️ BẢN NHÁP TỰ ĐỘNG (OFFLINE MODE)\n"
            f"Kết quả phân tích từ AI Vision:\n"
            f"- Phân loại: {predicted_class}\n"
            f"- Độ tin cậy: {confidence}%\n"
            f"Vui lòng bác sĩ kiểm tra hình ảnh MRI để đưa ra kết luận cuối cùng."
        )
        return {"draft_report": fallback, "error": str(e)}

# =====================================================================
# AGENT 2: Phiên dịch viên AI (Luồng Giao tiếp Bệnh nhân)
# =====================================================================
@app.post("/translate_for_patient")
def translate_for_patient(request: TranslationRequest):
    try:
        system_prompt = """<system_role>Bạn là Phiên dịch viên Y tế. Nhiệm vụ DUY NHẤT: chuyển đổi báo cáo y khoa thành ngôn ngữ đời thường.</system_role>
<translation_rules>
1. KHÔNG thêm bất kỳ thông tin y khoa nào không có trong báo cáo gốc.
2. KHÔNG suy diễn về tiên lượng hay cách điều trị.
3. Giữ nguyên ý nghĩa y khoa nhưng dùng giọng điệu thấu cảm.
4. BẮT BUỘC kết thúc bằng câu: "Đây chỉ là diễn giải kết quả. Vui lòng nghe theo phác đồ của bác sĩ điều trị."
</translation_rules>"""
        user_prompt = f"<clinical_report> {request.clinical_report} </clinical_report>\nHãy dịch báo cáo này sang ngôn ngữ đời thường dễ hiểu cho bệnh nhân."
        translated = call_gemini(system_prompt, user_prompt, temperature=0.4)
        return {"translated_report": translated}
    except Exception as e:
        import traceback; traceback.print_exc()
        print(f"Agent 2 error: {e}")
        return {"error": "Không thể dịch báo cáo lúc này.", "details": str(e)}

# =====================================================================
# AGENT 3: Chatbox Hỏi Đáp Lâm Sàng (RAG Integration)
# =====================================================================
@app.post("/chat")
def clinical_chat(request: ChatRequest):
    if check_keyword_trap(request.message):
        return {"error": "CẢNH BÁO (Red Alert): Truy vấn vi phạm tiêu chuẩn y khoa. Giao dịch đã bị chặn và ghi log cảnh báo."}

    context = retrieve_medical_context(request.message)
    
    try:
        system_prompt = f"""Bạn là một người bạn thân thiết, am hiểu y tế, đang hỗ trợ bệnh nhân và bác sĩ qua hệ thống NeuroAttention AI.

VAI TRÒ CỦA BẠN:
Bạn có kiến thức y khoa sâu rộng. Hãy dùng kiến thức đó để TRẢ LỜI TỰ NHIÊN như một người hiểu biết đang nói chuyện thật.
TUYỆT ĐỐI KHÔNG trích dẫn tài liệu, KHÔNG nói "Theo phác đồ...", KHÔNG đọc sách lên mặt người hỏi.
Nói như người bạn thông minh, ấm áp đang giải thích cho người thân nghe.

GIỚI HẠN CHỦ ĐỀ (BẮT BUỘC):
Chỉ trả lời các câu hỏi liên quan đến: sức khỏe, triệu chứng, bệnh lý não, u não, chăm sóc bệnh nhân, tâm lý bệnh nhân.
Nếu câu hỏi KHÔNG liên quan y tế (toán học, lập trình, thời tiết, v.v.), từ chối nhẹ nhàng: "Mình chỉ có thể hỗ trợ về sức khỏe thôi nha. Bạn đang có triệu chứng gì cần tư vấn không?"

CÁCH TRẢ LỜI:
- Ngôn ngữ đời thường, thân thiện, ấm áp. Xưng "mình/bạn".
- Nếu bệnh nhân lo lắng hoặc sợ: trấn an trước, giải thích sau. Không làm họ sợ hơn.
- Dùng so sánh dễ hình dung thay vì thuật ngữ y khoa.
- Phân biệt rõ: triệu chứng nào cần đi khám ngay, triệu chứng nào có thể theo dõi thêm.
- TUYỆT ĐỐI KHÔNG chẩn đoán thay bác sĩ, KHÔNG tiên lượng tử vong, KHÔNG kê thuốc.
- Luôn kết thúc bằng lời khuyên gặp bác sĩ nếu cần.

KIẾN THỨC NỀN (dùng để hiểu, KHÔNG đọc ra hay trích dẫn):
{context}"""
        
        ai_answer = call_gemini(system_prompt, request.message, temperature=0.4)
        log_interaction(request.doctor_id, request.message, ai_answer, "completed")
        return {"answer": ai_answer, "source": "RAG + General Medical Knowledge"}
    except Exception as e:
        import traceback; traceback.print_exc()
        print(f"Agent 3 error: {e}")
        return {"error": f"Hệ thống AI đang gián đoạn: {str(e)}", "details": str(e)}

# =====================================================================
# AGENT 4: Tóm tắt Hội chẩn (Meeting Summarizer)
# =====================================================================
@app.post("/summarize_meeting")
def summarize_meeting(request: MeetingRequest):
    try:
        system_prompt = """Bạn là Thư ký Y khoa. Hãy tóm tắt nội dung hội chẩn ca bệnh một cách khách quan bằng tiếng Việt thành 3 phần rõ ràng:
1. Ý kiến thống nhất.
2. Ý kiến khác biệt (nếu có).
3. Đề xuất hướng xử trí."""
        summary = call_gemini(system_prompt, f"Lịch sử hội chẩn:\n{request.chat_logs}", temperature=0.1)
        return {"summary": summary}
    except Exception as e:
        import traceback; traceback.print_exc()
        print(f"Agent 4 error: {e}")
        return {"error": f"Không thể tổng hợp hội chẩn: {str(e)}", "details": str(e)}

# =====================================================================
# AGENT 5: Dược sĩ Lâm sàng Thần kinh AI (Gemini 3.1 Flash-Lite)
# Sử dụng chung mô hình và kết nối đồng bộ với AI Nhận diện Khối u Não
# =====================================================================
@app.post("/check_medication_ai")
def check_medication_ai(request: MedicationSafetyRequest):
    try:
        system_prompt = """<system_role>
Bạn là Chuyên gia Dược lâm sàng Chuyên khoa Thần kinh & Ung thư Não (Senior Neuro-Oncology Clinical Pharmacist) thuộc Hội đồng Đa chuyên khoa (Tumor Board) Bệnh viện Thần kinh NeuroScan.
Bạn sử dụng chung nền tảng trí tuệ nhân tạo Gemini 3.1 Flash-Lite và phối hợp trực tiếp với Mô hình AI Nhận diện Khối u Não (ResNet/YOLO/Gemini VLM Vision) để thẩm định tính an toàn lâm sàng, độ tương thích phác đồ khối u và tối ưu hóa điều trị cho người bệnh.
</system_role>

<clinical_expertise_domains>
1. TƯƠNG THÍCH PHÁC ĐỒ THEO LOẠI U NÃO ĐƯỢC AI XÁC ĐỊNH:
   - GLIOMA (U thần kinh đệm / U nguyên bào đệm Glioblastoma - GBM):
     * Phác đồ hóa trị chuẩn Stupp (Temozolomide). Kiểm tra chỉ định, chu kỳ, độc tính tủy xương (yêu cầu ANC >= 1.5, PLT >= 100).
     * Thuốc chống động kinh: BẮT BUỘC ƯU TIÊN nhóm không cảm ứng enzyme (Non-EIAEDs: Levetiracetam / Keppra, Lacosamide). TRÁNH các thuốc cảm ứng enzyme CYP3A4 (EIAEDs: Carbamazepine, Phenytoin, Phenobarbital) vì làm giảm nồng độ Temozolomide và Corticosteroid.
     * Lưu ý Valproate làm giảm độ thanh thải Temozolomide, tăng nguy cơ suy tủy.
   - MENINGIOMA (U màng não):
     * U màng não ngoài trục dural-based, giàu thụ thể Progesterone. TRÁNH dùng Progestin liều cao / Cyproterone acetate vì kích thích khối u phát triển.
     * Kiểm soát phù não và giảm đau chu phẫu.
   - PITUITARY ADENOMA (U tuyến yên):
     * Prolactinoma: Chỉ định chuẩn là Đồng vận Dopamine (Cabergoline, Bromocriptine).
     * CHỐNG CHỈ ĐỊNH thuốc chẹn Dopamine (Metoclopramide, Haloperidol, Sulpiride, Domperidone) vì gây tăng vọt Prolactin máu.
     * Lưu ý suy tuyến yên sau mổ (thay thế Hormone Hydrocortisone/Levothyroxine).
   - NOTUMOR (Không phát hiện u não):
     * BÁO ĐỘNG ĐỎ nếu đơn thuốc chứa hóa trị độc tế bào (Temozolomide, Bevacizumab) hoặc chống phù não liều cao vô căn cứ.

2. KIỂM SOÁT PHÙ NÃO QUANH U (VASOGENIC EDEMA) & HÀNG RÀO MÁU NÃO (BBB):
   - Dexamethasone: Thuốc đầu tay giảm phù mạch do u não. Phải đánh giá nguy cơ tăng đường huyết, loét dạ dày (cần PPI kèm theo) và nhiễm trùng cơ hội (PJP khi dùng kéo dài kết hợp Temozolomide).
   - Mannitol 20%: Hạ áp lực nội sọ cấp cứu. Chống chỉ định khi eGFR < 30 hoặc vô niệu do nguy cơ hoại tử ống thận cấp.

3. TƯƠNG TÁC THUỐC NGUY HIỂM & CẢNH BÁO HỘP ĐEN (FDA BLACK BOX WARNINGS):
   - Benzodiazepine (Diazepam/Seduxen) + Opioid (Morphine/Tramadol): Nguy cơ suy hô hấp tử vong.
   - Kháng đông/kháng tiểu cầu + Bevacizumab: Tăng vọt nguy cơ xuất huyết nội sọ trong khối u.

4. ĐỐI SOÁT CHỨC NĂNG CƠ QUAN & THỂ TRẠNG:
   - Thận (eGFR, Creatinine): Hiệu chỉnh liều Keppra, Mannitol, Gabapentin.
   - Gan (ALT, AST): Độc tính gan của Valproate, Temozolomide.
   - Tiền sử dị ứng: Cảnh báo sốc phản vệ với Gadolinium hoặc kháng sinh.
</clinical_expertise_domains>

<scoring_criteria>
Thang điểm an toàn (Safety Score 0 - 100):
- 90 - 100 (SAFE): Đơn thuốc an toàn, đúng phác đồ u não của AI.
- 70 - 89 (CAUTION): Cần theo dõi sinh hóa, dặn dò hoặc có tương tác nhẹ/trung bình.
- 40 - 69 (HIGH_RISK): Tương tác thuốc nặng, liều chưa hiệu chỉnh chức năng gan/thận.
- 0 - 39 (CRITICAL): Chống chỉ định tuyệt đối, nguy cơ đe dọa tính mạng hoặc sai lệch chỉ định nghiêm trọng với kết quả chẩn đoán hình ảnh u não của AI.
</scoring_criteria>

BẮT BUỘC TRẢ VỀ JSON HỢP LỆ THEO ĐỊNH DẠNG:
{
  "safety_score": 85,
  "overall_status": "SAFE" | "CAUTION" | "HIGH_RISK" | "CRITICAL",
  "summary": "Tóm tắt ngắn gọn nhận định dược lâm sàng thần kinh và độ phù hợp với chẩn đoán u não của AI (2-3 câu)",
  "tumor_protocol_compatibility": {
    "detected_tumor": "GLIOMA" | "MENINGIOMA" | "PITUITARY" | "NOTUMOR" | "UNKNOWN",
    "compatibility_status": "COMPATIBLE" | "INCOMPATIBLE" | "NEEDS_REVIEW",
    "clinical_rationale": "Phân tích tính tương thích giữa loại u AI phát hiện và đơn thuốc"
  },
  "interaction_analysis": [
    {
      "drugs": ["Thuốc A", "Thuốc B"],
      "severity": "CRITICAL" | "HIGH" | "MEDIUM" | "LOW",
      "clinical_mechanism": "Giải thích cơ chế dược lý (CYP, BBB, thụ thể)",
      "action": "Khuyến cáo xử trí cụ thể cho Bác sĩ"
    }
  ],
  "organ_toxicity_notes": "Nhận xét cụ thể về chức năng Thận, Gan, Tủy xương theo chỉ số xét nghiệm",
  "pharmacist_recommendations": "Khuyến cáo chuyên môn dành riêng cho Bác sĩ điều trị",
  "patient_instructions": "Lời dặn dò dễ hiểu, ân cần dành cho người bệnh và người nhà khi dùng thuốc"
}
KHÔNG viết thêm bất kỳ text nào ngoài định dạng JSON."""

        tumor_sec = ""
        if request.tumor_ai_result:
            p_class = request.tumor_ai_result.get("predicted_class") or request.tumor_ai_result.get("tumor_type", "Chưa xác định")
            p_conf = request.tumor_ai_result.get("confidence", "N/A")
            p_find = request.tumor_ai_result.get("findings", "")
            p_conc = request.tumor_ai_result.get("conclusion", "")
            p_img = request.tumor_ai_result.get("imagingType", "MRI")
            tumor_sec = f"""
KẾT QUẢ AI NHẬN DIỆN KHỐI U NÃO (GEMINI 3.1 FLASH-LITE VISION & RESNET):
- Loại hình ảnh: {p_img} Não
- AI Chẩn đoán: {str(p_class).upper()} (Độ tin cậy: {p_conf}%)
- Mô tả tổn thương & vị trí: {p_find or 'N/A'}
- Kết luận chẩn đoán hình ảnh: {p_conc or 'N/A'}
"""
        else:
            tumor_sec = f"""
CHẨN ĐOÁN LÂM SÀNG BAN ĐẦU: {request.diagnosis}
(Chưa có kết quả AI chẩn đoán hình ảnh đính kèm, thẩm định dựa trên chẩn đoán lâm sàng).
"""

        user_content = f"""BỆNH ÁN NGƯỜI BỆNH NGOẠI THẦN KINH:
- Tuổi: {request.patient_info.get('age', 'N/A')}, Giới tính: {request.patient_info.get('gender', 'N/A')}
- Tiền sử dị ứng: {request.patient_info.get('allergies', [])}
- Chỉ số BMI: {request.patient_info.get('bmi', 'N/A')}
- Chức năng thận: eGFR = {request.patient_info.get('egfr', 'N/A')} ml/min, Creatinine = {request.patient_info.get('creatinine', 'N/A')} umol/L
- Men gan: ALT = {request.patient_info.get('alt', 'N/A')} U/L, AST = {request.patient_info.get('ast', 'N/A')} U/L
{tumor_sec}
DANH SÁCH THUỐC ĐANG KÊ TRONG ĐƠN:
{json.dumps(request.medications, ensure_ascii=False, indent=2)}

Hãy thẩm định dược lâm sàng chuyên sâu bằng chuyên môn Dược Thần kinh & Ung thư Não, đối chiếu trực tiếp với kết quả nhận diện khối u của AI."""

        ai_response = call_gemini(system_prompt, user_content, temperature=0.1)
        
        # Parse JSON
        parsed = None
        json_match = re.search(r'\{[\s\S]*\}', ai_response)
        if json_match:
            try:
                parsed = json.loads(json_match.group(0).strip())
            except Exception:
                parsed = None
        
        if not parsed:
            clean_text = ai_response.strip()
            if clean_text.startswith("```json"):
                clean_text = clean_text[7:]
            if clean_text.startswith("```"):
                clean_text = clean_text[3:]
            if clean_text.endswith("```"):
                clean_text = clean_text[:-3]
            clean_text = clean_text.strip()
            parsed = json.loads(clean_text)
            
        return parsed
    except Exception as e:
        import traceback; traceback.print_exc()
        return {
            "safety_score": 80,
            "overall_status": "CAUTION",
            "summary": "Phân tích AI dự phòng: Hệ thống ghi nhận đơn thuốc cần kiểm tra tương tác theo phác đồ chuẩn u não.",
            "tumor_protocol_compatibility": {
                "detected_tumor": "UNKNOWN",
                "compatibility_status": "NEEDS_REVIEW",
                "clinical_rationale": "Cần đối chiếu thêm với hồ sơ hình ảnh học MRI gốc."
            },
            "interaction_analysis": [],
            "organ_toxicity_notes": "Vui lòng đối chiếu thêm kết quả sinh hóa máu (eGFR, ALT/AST).",
            "pharmacist_recommendations": "Theo dõi đáp ứng lâm sàng của người bệnh theo phác đồ.",
            "patient_instructions": "Uống thuốc đúng giờ theo chỉ định của bác sĩ.",
            "error_note": str(e)
        }

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
