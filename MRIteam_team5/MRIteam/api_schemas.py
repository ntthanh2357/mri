# -*- coding: utf-8 -*-
"""
NeuroScan AI — Lightweight FastAPI Pydantic schemas, CORS parser & CSV formula sanitizer.
Kept free of TensorFlow/PyTorch imports so unit tests and CI validate schemas in milliseconds.
"""

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field

TUMOR_CLASSES = ("glioma", "meningioma", "notumor", "pituitary")
TumorClassLiteral = Literal["glioma", "meningioma", "notumor", "pituitary"]

DEFAULT_ALLOWED_ORIGINS: List[str] = [
    "http://localhost:3000",
    "http://localhost:5000",
    "http://localhost:8081",
    "http://localhost:19006",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:5000",
    "http://127.0.0.1:8081",
    "http://127.0.0.1:19006",
]

_CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def sanitize_csv_cell(value: Any, max_length: int = 512) -> str:
    """Neutralize spreadsheet formula injection (OWASP CSV Injection) and strip control breaks."""
    text = "" if value is None else str(value)
    text = text.replace("\x00", "").replace("\r", " ").replace("\n", " ").strip()
    if len(text) > max_length:
        text = text[:max_length]
    if text and text[0] in _CSV_FORMULA_PREFIXES:
        return f"'{text}"
    return text


def parse_allowed_origins(raw_env: Optional[str]) -> List[str]:
    """Parse comma-separated ALLOWED_ORIGINS env var; fall back to local dev origins (never implicit '*')."""
    if not raw_env or not raw_env.strip():
        return list(DEFAULT_ALLOWED_ORIGINS)
    origins = [origin.strip().rstrip("/") for origin in raw_env.split(",") if origin.strip()]
    return origins or list(DEFAULT_ALLOWED_ORIGINS)


class ReportRequest(BaseModel):
    resnet_data: Dict[str, Any]


class TranslationRequest(BaseModel):
    clinical_report: str = Field(..., min_length=1, max_length=20000)


class ChatRequest(BaseModel):
    doctor_id: str = Field(..., min_length=1, max_length=128)
    message: str = Field(..., min_length=1, max_length=10000)


class MeetingRequest(BaseModel):
    chat_logs: str = Field(..., min_length=1, max_length=60000)


class MedicationSafetyRequest(BaseModel):
    patient_info: Dict[str, Any]
    medications: List[Any] = Field(..., max_length=100)
    diagnosis: Optional[str] = Field("Bệnh lý thần kinh / U não", max_length=500)
    tumor_ai_result: Optional[Dict[str, Any]] = None

